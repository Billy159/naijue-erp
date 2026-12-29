import { PostgresBuyingScoutStore } from "../../../adapters/postgres/src/buying-scout-store.ts";
import { createBuyingScoutHttpPlugin } from "./buying-scout-http.ts";
import { createHash, randomUUID } from "node:crypto";
import { promisify } from "node:util";
import { brotliCompress, constants as zlibConstants, gzip } from "node:zlib";
import Fastify, { type FastifyInstance } from "fastify";

import { BoundedPostgresPool, type PostgresPoolDriverFactory } from "../../../adapters/postgres/src/bounded-pool.ts";
import { MvccDomainCache } from "../../../adapters/postgres/src/mvcc-domain-cache.ts";
import {
  createSourceConfirmedApplicationReadAuthorization,
  createSourceConfirmedPostgresReadAuthorization,
} from "../../../adapters/postgres/src/source-confirmed-read-authorization.ts";
import { createDbRuntimeSession, createDbMaintenanceCapabilities, verifyDatabaseSchemaReady } from "../../../adapters/postgres/src/db-runtime-session.ts";
import { createSourceConfirmedTransferQueryAuthorization } from "../../../packages/application/src/transfer-query-service.ts";
import { installRequestDiagnostics, observeRequestStage, requestDiagnostic } from "./request-diagnostics.ts";
import { registerAuthRoutes } from "./routes/auth-routes.ts";
import { registerInventoryRoutes } from "./routes/inventory-routes.ts";
import { registerProductRoutes } from "./routes/product-routes.ts";
import { registerSalesRoutes } from "./routes/sales-routes.ts";
import { registerTransferRoutes } from "./routes/transfer-routes.ts";
import { registerPurchaseRoutes } from "./routes/purchase-routes.ts";
import { registerStocktakeRoutes } from "./routes/stocktake-routes.ts";
import { registerLabelPrintingRoutes } from "./routes/label-printing-routes.ts";
import { registerReplenishmentRoutes } from "./routes/replenishment-routes.ts";
import { registerDispatchReferenceRoutes } from "./routes/dispatch-reference-routes.ts";
import { PostgresProductChatgptImageStore } from "../../../adapters/postgres/src/product-chatgpt-image-store.ts";
import { createProductChatgptImageHttpPlugin } from "./product-chatgpt-image-http.ts";
import { PostgresProductColorPhotoStore } from "../../../adapters/postgres/src/product-color-photo-store.ts";
import { PostgresCatalogBootstrapReader } from "../../../adapters/postgres/src/catalog-bootstrap-reader.ts";
import { SharpProductImageCodec } from "../../../adapters/media/src/sharp-product-image-codec.ts";
import { createCatalogBootstrapHttpPlugin } from "./catalog-bootstrap-http.ts";
import { createProductColorPhotoHttpPlugin, createProductColorPhotoMediaUploadHandler } from "./product-color-photo-http.ts";
import { registerSettingsRoutes } from "./routes/settings-routes.ts";
import { registerFinanceRoutes } from "./routes/finance-routes.ts";
import { registerPayrollRoutes } from "./routes/payroll-routes.ts";
import { registerSalesPerformanceRoutes } from "./routes/sales-performance-routes.ts";
import type {
  PostgresApplicationApi,
  PostgresApplicationApiOptions,
  ProductMediaConfiguration,
} from "./routes/types.ts";

export {
  createSourceConfirmedApplicationReadAuthorization,
  type PostgresApplicationApi,
  type PostgresApplicationApiOptions,
};

function exactHttpsOrigin(value: unknown): value is string {
  if (typeof value !== "string") return false;
  try {
    const url = new URL(value);
    return url.protocol === "https:" && url.origin === value && !url.username && !url.password;
  } catch {
    return false;
  }
}

const brotliAsync = promisify(brotliCompress);
const gzipAsync = promisify(gzip);

function negotiateCompression(acceptEncoding: string | string[] | undefined): "br" | "gzip" | null {
  const raw = Array.isArray(acceptEncoding) ? acceptEncoding.join(",") : acceptEncoding;
  if (!raw) return null;
  let br = false, gz = false;
  for (const token of raw.split(",")) {
    const [encRaw = "", ...params] = token.trim().toLowerCase().split(";");
    const qParam = params.find(p => p.trim().startsWith("q="));
    if (qParam && Number(qParam.trim().slice(2)) === 0) continue;
    if (encRaw === "br") br = true;
    else if (encRaw === "gzip") gz = true;
  }
  return br ? "br" : gz ? "gzip" : null;
}

export function installDynamicCompression(app: FastifyInstance): void {
  const compressedCache = new Map<string, Buffer>();
  app.addHook("onSend", async (request, reply, payload) => {
    if (request.method === "HEAD" || (typeof payload !== "string" && !Buffer.isBuffer(payload)) || reply.hasHeader("content-encoding")) return payload;
    const ct = String(reply.getHeader("content-type") ?? "");
    if (ct && !/^(?:application\/json|text\/)/i.test(ct)) return payload;
    const buf = Buffer.isBuffer(payload) ? payload : Buffer.from(payload, "utf8");
    if (buf.byteLength < 1024) return payload;
    const prevVary = String(reply.getHeader("vary") ?? "");
    if (!/\baccept-encoding\b/i.test(prevVary)) reply.header("Vary", prevVary ? `${prevVary}, Accept-Encoding` : "Accept-Encoding");
    const enc = negotiateCompression(request.headers["accept-encoding"]);
    if (!enc) return payload;
    const cacheable = buf.byteLength <= 524_288;
    const cKey = cacheable ? `${enc}:${buf.byteLength}:${createHash("sha1").update(buf).digest("base64")}` : "";
    let compressed = cacheable ? compressedCache.get(cKey) : undefined;
    if (compressed) { compressedCache.delete(cKey); compressedCache.set(cKey, compressed); }
    else {
      compressed = enc === "br"
        ? await brotliAsync(buf, { params: { [zlibConstants.BROTLI_PARAM_QUALITY]: 4, [zlibConstants.BROTLI_PARAM_SIZE_HINT]: buf.byteLength } })
        : await gzipAsync(buf, { level: 6 });
      if (cacheable) {
        if (compressedCache.size >= 256) { const oldest = compressedCache.keys().next().value; if (oldest !== undefined) compressedCache.delete(oldest); }
        compressedCache.set(cKey, compressed);
      }
    }
    if (compressed.byteLength >= buf.byteLength) return payload;
    reply.header("Content-Encoding", enc);
    reply.removeHeader("content-length");
    return compressed;
  });
}

export async function createPostgresApplicationApi(
  options: PostgresApplicationApiOptions,
  createDriver?: PostgresPoolDriverFactory,
  media?: ProductMediaConfiguration,
): Promise<PostgresApplicationApi> {
  if (!options || typeof options !== "object" || !options.documentCommands || !options.currentForms) {
    throw new TypeError("Exact35 native document commands and current forms required");
  }
  const authConfig = options?.authentication;
  const work = authConfig?.work;
  const capacity = options?.capacityAdmission;
  if (!exactHttpsOrigin(authConfig?.trustedOrigin) || typeof authConfig?.now !== "function" || !authConfig.policy
    || typeof work?.passwordGate?.run !== "function" || typeof work?.loginAdmission?.acquire !== "function"
    || typeof capacity?.acquire !== "function" || typeof capacity?.close !== "function") {
    throw new TypeError("PostgreSQL API requires explicit HTTPS origin, authentication, password work, login admission and capacity admission");
  }

  const ownedPool = new BoundedPostgresPool(options.postgres, createDriver, observeRequestStage);
  let app: FastifyInstance | undefined;
  let closing = false;
  try {
    const issuer = createDbRuntimeSession(ownedPool, {
      database: options.postgres.target.database,
      user: options.postgres.target.user,
      port: options.postgres.target.port,
    });
    const pool = issuer.pool;
    const maintenanceProof = createDbMaintenanceCapabilities(pool, issuer.runtime27);

    const checkAdmission = async (signal?: AbortSignal): Promise<boolean> => {
      if (closing || signal?.aborted) return false;
      const client = await pool.connect();
      let began = false;
      let rollbackAttempted = false;
      try {
        await client.query("BEGIN ISOLATION LEVEL READ COMMITTED");
        began = true;
        await issuer.runtime27.assertReady(client, "DOCUMENT_COMMAND");
        rollbackAttempted = true;
        await client.query("ROLLBACK");
        began = false;
        return !closing && !signal?.aborted;
      } finally {
        try {
          if (began && !rollbackAttempted) {
            rollbackAttempted = true;
            await client.query("ROLLBACK");
          }
        } finally {
          client.release(began ? true : undefined);
        }
      }
    };
    const readiness = async (signal?: AbortSignal): Promise<boolean> => {
      try { return await checkAdmission(signal); } catch { return false; }
    };
    await checkAdmission();
    await verifyDatabaseSchemaReady(pool);

    const mvccCache = createDriver === undefined ? new MvccDomainCache(256, 200) : undefined;
    const policies = options.authorization.mode === "source-confirmed-native"
      ? Object.freeze({ ...createSourceConfirmedPostgresReadAuthorization(pool, mvccCache), transfers: createSourceConfirmedTransferQueryAuthorization() })
      : options.authorization;
    const extensions = options.nativeReadExtensions ? createSourceConfirmedApplicationReadAuthorization(pool, mvccCache) : null;

    app = Fastify({ logger: false, trustProxy: false, bodyLimit: 65_536, genReqId: request => requestDiagnostic(request)?.requestId ?? randomUUID() });
    installRequestDiagnostics(app);
    installDynamicCompression(app);
    app.addHook("onClose", async () => {
      closing = true;
      try { capacity.close(); } finally { await ownedPool.dispose(); }
    });

    const auth = registerAuthRoutes(app, pool, authConfig, capacity, createDriver === undefined ? 250 : 0);
    if (mvccCache) {
      app.addHook("onSend", async (request, _reply, payload) => {
        if (requestDiagnostic(request.raw)?.operation === "WRITE") {
          mvccCache.invalidateFastStamps();
          auth.clearSessionCache();
        }
        return payload;
      });
    }
    app.register(createCatalogBootstrapHttpPlugin({
      authenticate: auth.authenticate,
      reader: new PostgresCatalogBootstrapReader(pool, issuer.ordinaryRead, mvccCache),
    }));
    registerSettingsRoutes(app, { pool, options, auth, issuer, maintenanceProof, extensions });
    const colorPhotoOptions = media !== undefined ? {
      authenticate: auth.authenticateTransfer,
      store: new PostgresProductColorPhotoStore(pool, mvccCache),
      codec: new SharpProductImageCodec(),
      mediaRoot: media.root,
    } : null;
    const productMedia = registerProductRoutes(app, { pool, options, auth, capacity, issuer, maintenanceProof, policies, extensions, media, colorPhotoUpload: colorPhotoOptions ? createProductColorPhotoMediaUploadHandler(colorPhotoOptions) : null, mvccCache });
    app.register(createBuyingScoutHttpPlugin({
      authenticate: auth.authenticateTransfer, store: new PostgresBuyingScoutStore(pool),
      productMedia, authorization: policies.products,
      ...(media ? { mediaRoot: media.root, codec: new SharpProductImageCodec() } : {}),
    }));
    registerInventoryRoutes(app, { pool, authenticate: auth.authenticate, authorization: policies.inventory, issuer, outputSpool: options.inventoryOutputSpool, mvccCache });
    registerSalesRoutes(app, { pool, auth, authorization: policies.sales, issuer, now: authConfig.now, currentForms: options.currentForms, documentCommands: options.documentCommands, mvccCache });
    registerSalesPerformanceRoutes(app, { pool, auth, appOrigin: authConfig.trustedOrigin, mvccCache });
    const transferDependencies = registerTransferRoutes(app, { pool, auth, authorization: policies.transfers, issuer, now: authConfig.now, documentCommands: options.documentCommands, mvccCache });
    registerFinanceRoutes(app, { pool, auth, now: authConfig.now, mvccCache });
    registerPayrollRoutes(app, { pool, auth });
    registerPurchaseRoutes(app, { pool, auth, issuer, now: authConfig.now, documentCommands: options.documentCommands, mvccCache });
    registerStocktakeRoutes(app, { pool, auth, issuer, now: authConfig.now, documentCommands: options.documentCommands });
    registerLabelPrintingRoutes(app, { pool, auth, issuer, now: authConfig.now, mvccCache });
    registerReplenishmentRoutes(app, { pool, auth, now: authConfig.now, mvccCache });
    registerDispatchReferenceRoutes(app, { pool, auth, now: authConfig.now, transferDependencies, mvccCache });
    if (media !== undefined) {
      app.register(createProductChatgptImageHttpPlugin({
        authenticate: auth.authenticateTransfer, store: new PostgresProductChatgptImageStore(pool),
        codec: new SharpProductImageCodec(), mediaRoot: media.root,
      }));
    }
    if (colorPhotoOptions !== null) {
      app.register(createProductColorPhotoHttpPlugin(colorPhotoOptions));
    }

    await app.ready();
    const readyApp = app;
    return Object.freeze({
      app: readyApp,
      readiness,
      close: () => { closing = true; return readyApp.close(); },
      get postgresBackgroundFailureCount() { return ownedPool.backgroundFailureCount; },
      trustedOrigin: authConfig.trustedOrigin,
    });
  } catch (error) {
    const failures: unknown[] = [error];
    try { capacity.close(); } catch (closeError) { failures.push(closeError); }
    try { await app?.close(); } catch (closeError) { failures.push(closeError); }
    try { await ownedPool.dispose(); } catch (disposeError) { if (!failures.includes(disposeError)) failures.push(disposeError); }
    if (failures.length > 1) throw new AggregateError(failures, "PostgreSQL API construction failed; resource cleanup is not confirmed");
    throw error;
  }
}

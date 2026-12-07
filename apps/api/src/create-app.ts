import { randomUUID } from "node:crypto";
import Fastify, { type FastifyInstance } from "fastify";
import { BoundedPostgresPool, type PostgresPoolDriverFactory } from "../../../adapters/postgres/src/pg-core.ts";
import { createSourceConfirmedApplicationReadAuthorization, createSourceConfirmedPostgresReadAuthorization, type SourceConfirmedApplicationReadAuthorization } from "../../../adapters/postgres/src/settings-readers.ts";
import { createRuntime27CommandIssuer, createRuntime27MaintenanceCapabilities, verifyDatabaseSchemaReady } from "../../../adapters/postgres/src/document-command-helpers.ts";
import { createSourceConfirmedTransferQueryAuthorization } from "../../../packages/application/src/transfer-query-service.ts";
import { installRequestDiagnostics, observeRequestStage, requestDiagnostic } from "./request-diagnostics.ts";
import { registerAuthRoutes, registerInventoryRoutes, registerProductRoutes, registerSalesRoutes, registerSettingsRoutes, registerTransferRoutes, type PostgresApplicationApi, type PostgresApplicationApiOptions, type PostgresDocumentCommandsCapability, type PostgresReadApi, type PostgresReadApiAuthorization, type PostgresReadApiExplicitAuthorization, type PostgresReadApiNativeAuthorization, type PostgresReadApiOptions, type ProductMediaConfiguration } from "./routes.ts";
export { createSourceConfirmedApplicationReadAuthorization, type SourceConfirmedApplicationReadAuthorization, type PostgresApplicationApi, type PostgresApplicationApiOptions, type PostgresDocumentCommandsCapability, type PostgresReadApi, type PostgresReadApiAuthorization, type PostgresReadApiExplicitAuthorization, type PostgresReadApiNativeAuthorization, type PostgresReadApiOptions, type ProductMediaConfiguration };

function exactHttpsOrigin(v: unknown): v is string {
  if (typeof v !== "string") return false;
  try { const u = new URL(v); return u.protocol === "https:" && u.origin === v && !u.username && !u.password; } catch { return false; }
}
export async function createPostgresRuntime35ApplicationApi(options: PostgresApplicationApiOptions, createDriver?: PostgresPoolDriverFactory, media?: ProductMediaConfiguration): Promise<PostgresApplicationApi> {
  if (!options || typeof options !== "object" || !options.documentCommands || !options.currentForms) throw new TypeError("Exact35 native document commands and current forms required");
  const authConfig = options.authentication, work = authConfig?.work, capacity = options.capacityAdmission;
  if (!exactHttpsOrigin(authConfig?.trustedOrigin) || typeof authConfig?.now !== "function" || !authConfig.policy || typeof work?.passwordGate?.run !== "function" || typeof work?.loginAdmission?.acquire !== "function" || typeof capacity?.acquire !== "function" || typeof capacity?.close !== "function")
    throw new TypeError("PostgreSQL API requires explicit HTTPS origin, authentication, password work, login admission and capacity admission");
  const ownedPool = new BoundedPostgresPool(options.postgres, createDriver, observeRequestStage);
  let app: FastifyInstance | undefined, closing = false;
  try {
    const issuer = createRuntime27CommandIssuer(ownedPool, { database: options.postgres.target.database, user: options.postgres.target.user, port: options.postgres.target.port }, "WHOLE_V2");
    const pool = issuer.pool, maintenanceProof = createRuntime27MaintenanceCapabilities(pool, issuer.runtime27);
    const checkAdmission = async (signal?: AbortSignal): Promise<boolean> => {
      if (closing || signal?.aborted) return false;
      const client = await pool.connect(); let began = false, rb = false;
      try {
        await client.query("BEGIN ISOLATION LEVEL READ COMMITTED"); began = true;
        await issuer.runtime27.assertReady(client, "DOCUMENT_COMMAND");
        rb = true; await client.query("ROLLBACK"); began = false;
        return !closing && !signal?.aborted;
      } finally { try { if (began && !rb) { rb = true; await client.query("ROLLBACK"); } } finally { client.release(began ? true : undefined); } }
    };
    const readiness = async (signal?: AbortSignal): Promise<boolean> => { try { return await checkAdmission(signal); } catch { return false; } };
    await checkAdmission(); await verifyDatabaseSchemaReady(pool);
    const policies = options.authorization.mode === "source-confirmed-native" ? Object.freeze({ ...createSourceConfirmedPostgresReadAuthorization(pool), transfers: createSourceConfirmedTransferQueryAuthorization() }) : options.authorization;
    const extensions = options.nativeReadExtensions ? createSourceConfirmedApplicationReadAuthorization(pool) : null;
    app = Fastify({ logger: false, trustProxy: false, bodyLimit: 65_536, genReqId: r => requestDiagnostic(r)?.requestId ?? randomUUID() });
    installRequestDiagnostics(app);
    app.addHook("onClose", async () => { closing = true; try { capacity.close(); } finally { await ownedPool.dispose(); } });
    const auth = registerAuthRoutes(app, pool, authConfig, capacity);
    registerSettingsRoutes(app, { pool, options, auth, issuer, maintenanceProof, extensions });
    registerProductRoutes(app, { pool, options, auth, capacity, issuer, maintenanceProof, policies, extensions, media });
    registerInventoryRoutes(app, { pool, authenticate: auth.authenticate, authorization: policies.inventory, issuer, outputSpool: options.inventoryOutputSpool });
    registerSalesRoutes(app, { pool, auth, authorization: policies.sales, issuer, now: authConfig.now, currentForms: options.currentForms, documentCommands: options.documentCommands });
    registerTransferRoutes(app, { pool, auth, authorization: policies.transfers, issuer, now: authConfig.now, documentCommands: options.documentCommands });
    await app.ready(); const readyApp = app;
    return Object.freeze({ app: readyApp, readiness, close: () => { closing = true; return readyApp.close(); }, get postgresBackgroundFailureCount() { return ownedPool.backgroundFailureCount; }, trustedOrigin: authConfig.trustedOrigin });
  } catch (error) {
    const failures: unknown[] = [error];
    try { capacity.close(); } catch (e) { failures.push(e); }
    try { await app?.close(); } catch (e) { failures.push(e); }
    try { await ownedPool.dispose(); } catch (e) { if (!failures.includes(e)) failures.push(e); }
    if (failures.length > 1) throw new AggregateError(failures, "PostgreSQL API construction failed; resource cleanup is not confirmed");
    throw error;
  }
}

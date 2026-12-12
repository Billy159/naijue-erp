import { AsyncLocalStorage } from "node:async_hooks";
import { randomUUID } from "node:crypto";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import type { PgPool } from "../../../../adapters/postgres/src/pg-transactions.ts";
import { PostgresProductQueryReader } from "../../../../adapters/postgres/src/product-query-reader.ts";
import { PostgresProductManagementQueryReader } from "../../../../adapters/postgres/src/product-management-query-reader.ts";
import { PostgresProductDetailsQueryReader, isProductImageFileRefRetained } from "../../../../adapters/postgres/src/product-details-query-reader.ts";
import { Ordinary27ProductWarehouseStockReader } from "../../../../adapters/postgres/src/ordinary27-product-warehouse-stock-reader.ts";
import { PostgresMaintenanceCommandUnitOfWork } from "../../../../adapters/postgres/src/maintenance-command-unit-of-work.ts";
import { PostgresProductMaintenanceUnitOfWork } from "../../../../adapters/postgres/src/product-maintenance-store.ts";
import { createOrdinary27ProductCapacityFactory } from "../../../../adapters/postgres/src/ordinary27-product-capacity.ts";
import type { Runtime27CommandIssuer, Runtime27MaintenanceCapabilities } from "../../../../adapters/postgres/src/runtime27-command-issuer.ts";
import { PrivateProductMediaStage } from "../../../../adapters/media/src/product-media-stage.ts";
import { PrivateControlledProductMedia } from "../../../../adapters/media/src/controlled-product-media.ts";
import { SharpProductImageCodec } from "../../../../adapters/media/src/sharp-product-image-codec.ts";
import type { InventoryQueryAuthorization } from "../../../../packages/application/src/inventory-query-contracts.ts";
import type { ProductQueryAuthorization } from "../../../../packages/application/src/product-query-ports.ts";
import type { ProductMaintenanceTransaction, ProductMaintenanceUnitOfWork } from "../../../../packages/application/src/product-maintenance-ports.ts";
import { authorizeProductMaintenance } from "../../../../packages/application/src/product-maintenance-service.ts";
import { activeProductRead } from "../../../../packages/application/src/product-query-validation.ts";
import { requireDomain } from "../../../../packages/domain/src/errors.ts";
import type { CapacityAdmission } from "../capacity-admission.ts";
import type { PostgresApplicationApiOptions, ProductMediaConfiguration } from "./types.ts";
import type { SourceConfirmedApplicationReadAuthorization } from "../../../../adapters/postgres/src/source-confirmed-read-authorization.ts";
import type { RegisteredAuthRoutes } from "./auth-routes.ts";
import { createProductQueryHttpPlugin } from "../product-query-http.ts";
import { createProductManagementQueryHttpPlugin } from "../product-management-query-http.ts";
import { createProductDetailsQueryHttpPlugin } from "../product-details-query-http.ts";
import { createProductMaintenanceHttpPlugin } from "../product-maintenance-http.ts";
import { createProductMediaHttpPlugin } from "../product-media-http.ts";

export interface ProductRoutesOptions {
  readonly pool: PgPool;
  readonly options: PostgresApplicationApiOptions;
  readonly auth: RegisteredAuthRoutes;
  readonly capacity: CapacityAdmission;
  readonly issuer: Runtime27CommandIssuer | null;
  readonly maintenanceProof: Runtime27MaintenanceCapabilities | null;
  readonly policies: { readonly inventory: InventoryQueryAuthorization; readonly products: ProductQueryAuthorization };
  readonly extensions: SourceConfirmedApplicationReadAuthorization | null;
  readonly media?: ProductMediaConfiguration | undefined;
  readonly colorPhotoUpload?: ((request: FastifyRequest, reply: FastifyReply) => Promise<unknown>) | null;
}

export function registerProductRoutes(app: FastifyInstance, input: ProductRoutesOptions): void {
  const { pool, options, auth, capacity, issuer, maintenanceProof, policies, extensions, media } = input;
  const { authenticate } = auth;
  const now = options.authentication.now;

  if (issuer && options.productMaintenance && media === undefined) {
    const driver = new PostgresMaintenanceCommandUnitOfWork(pool);
    const productCapacity = createOrdinary27ProductCapacityFactory(pool, issuer.runtime27);
    app.register(createProductMaintenanceHttpPlugin({
      authenticate,
      dependencies: {
        unitOfWork: new PostgresProductMaintenanceUnitOfWork(driver, { ordinary27Capacity: productCapacity, deletionGuard: null }),
        now,
        newId: () => randomUUID(),
        media: options.productMedia,
      },
    }));
  }

  const productReader = issuer
    ? new PostgresProductQueryReader(pool, null, null, issuer.ordinaryRead)
    : new PostgresProductQueryReader(pool, null, null);
  let productMedia = options.productMedia;

  if (media !== undefined) {
    if (!issuer || !maintenanceProof) throw new TypeError("Private media requires the exact35 runtime");
    const driver = new PostgresMaintenanceCommandUnitOfWork(pool);
    const originalWork = new PostgresProductMaintenanceUnitOfWork(driver, {
      deletionGuard: null,
      ordinary27Capacity: createOrdinary27ProductCapacityFactory(pool, issuer.runtime27),
      mediaWriteCapability: maintenanceProof.productMediaWrite,
      imageColorSwapCapability: maintenanceProof.imageColorSwap,
    });
    const currentWork = new AsyncLocalStorage<{ tx: ProductMaintenanceTransaction; active: boolean }>();
    const unitOfWork: ProductMaintenanceUnitOfWork = {
      seasonContract: "product-season-array-v1",
      transaction: fn => originalWork.transaction(async tx => {
        const scope = { tx, active: true };
        try { return await currentWork.run(scope, () => fn(tx)); } finally { scope.active = false; }
      }),
    };
    const stage = new PrivateProductMediaStage({
      ...media,
      codec: new SharpProductImageCodec(),
      now: () => new Date(now()),
      async isRetainedUpload(uploadId, signal) {
        return isProductImageFileRefRetained(pool, issuer.ordinaryRead, `staged-product-media:${uploadId}`, signal);
      },
      async authorize(request, signal) {
        activeProductRead(signal);
        const action = request.productId === null ? "CREATE" : "EDIT";
        if (request.purpose === "CONSUME") {
          const scope = currentWork.getStore();
          requireDomain(scope?.active, "PRODUCT_MEDIA_NOT_READY", "Original active product transaction required");
          await authorizeProductMaintenance(scope.tx.evidence, request.actor, action);
        } else {
          await originalWork.transaction(async tx => {
            await authorizeProductMaintenance(tx.evidence, request.actor, action);
            if (request.productId !== null) {
              const product = await tx.load(request.productId);
              requireDomain(product !== undefined, "PRODUCT_NOT_FOUND", "Product unavailable");
              requireDomain(product.product.deletedAt === null, "PRODUCT_DELETED", "Deleted product is read-only");
            }
          });
        }
        activeProductRead(signal);
      },
    });
    const controlledMedia = new PrivateControlledProductMedia({
      deliveryOrigin: options.authentication.trustedOrigin,
      basePath: "/api",
      privateRoots: { [media.rootKey]: media.root },
      publicRoots: media.publicRoots,
      manifests: stage.createManifestResolver(),
      authorization: policies.products,
      reader: productReader,
    });
    productMedia = controlledMedia;
    app.register(createProductMaintenanceHttpPlugin({
      authenticate,
      dependencies: { unitOfWork, now, newId: () => randomUUID(), newImageId: () => randomUUID(), imageStage: stage, media: controlledMedia },
    }));
    app.register(createProductMediaHttpPlugin({ authenticate, provider: controlledMedia, imageStage: stage, capacityAdmission: capacity, colorPhotoUpload: input.colorPhotoUpload ?? null }));
  }

  app.register(createProductQueryHttpPlugin({
    authenticate,
    dependencies: { authorization: policies.products, reader: productReader, media: productMedia },
  }));

  if (extensions) {
    app.register(createProductManagementQueryHttpPlugin({
      authenticate,
      dependencies: {
        authorization: extensions.productManagement,
        reader: issuer ? new PostgresProductManagementQueryReader(pool, null, null, issuer.ordinaryRead) : new PostgresProductManagementQueryReader(pool),
      },
    }));
    if (issuer) {
      app.register(createProductDetailsQueryHttpPlugin({
        authenticate,
        dependencies: {
          authorization: extensions.productDetails,
          reader: new PostgresProductDetailsQueryReader(pool, null, issuer.ordinaryRead),
          stockReader: new Ordinary27ProductWarehouseStockReader(pool, policies.inventory, issuer.ordinaryRead),
        },
      }));
    }
  }

  if (options.productManagementRead) {
    app.register(createProductManagementQueryHttpPlugin({
      authenticate,
      dependencies: { authorization: options.productManagementRead.authorization, reader: new PostgresProductManagementQueryReader(pool) },
    }));
  }
}

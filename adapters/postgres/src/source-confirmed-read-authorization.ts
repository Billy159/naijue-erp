import { loadActiveAccountIdentitySnapshot } from "./account-identity.ts";
import { runRepeatableReadSnapshot, type PgClient, type PgPool, type PgQuery, type PgQueryResult } from "./pg-transactions.ts";
import { acquireReadClient, awaitRead } from "../../../packages/application/src/read-resource.ts";
import type { ActorContext } from "../../../packages/application/src/ports.ts";
import type { InventoryQueryAuthorization, InventoryReadScope } from "../../../packages/application/src/inventory-query-contracts.ts";
import { checkedInventoryActor } from "../../../packages/application/src/inventory-query-service.ts";
import { checkedInventoryScope } from "../../../packages/application/src/inventory-query-validation.ts";
import type { SalesQueryAuthorization } from "../../../packages/application/src/sales-query-ports.ts";
import { activeSalesRead } from "../../../packages/application/src/sales-query-validation.ts";
import type { ProductQueryAuthorization } from "../../../packages/application/src/product-query-ports.ts";
import { activeProductRead, parseProductImageQuery, parseProductQuery } from "../../../packages/application/src/product-query-validation.ts";
import type { StoreSettingsReadAuthorization } from "../../../packages/application/src/store-settings-read-ports.ts";
import type { ProductManagementQueryAuthorization } from "../../../packages/application/src/product-management-query-ports.ts";
import type { CatalogueSettingsReadAuthorization } from "../../../packages/application/src/catalogue-settings-read-ports.ts";
import type { DictionaryReadAuthorization } from "../../../packages/application/src/dictionary-read-ports.ts";
import type { PartyReadAuthorization } from "../../../packages/application/src/party-read-service.ts";
import type { ProductDetailsQueryAuthorization } from "../../../packages/application/src/product-details-query-ports.ts";
import { DomainError, requireDomain } from "../../../packages/domain/src/errors.ts";
import { hasAnyStaffRole, isSalespersonOnly, type StaffRole } from "../../../packages/domain/src/roles.ts";
import { entityId } from "../../../packages/domain/src/values.ts";
import type { EntityId } from "../../../packages/domain/src/values.ts";

export type PgReadAuthorizationResult = PgQueryResult;
export type PgReadAuthorizationClient = PgClient;
export type PgReadAuthorizationPool = PgPool;

export interface SourceConfirmedPostgresReadAuthorization {
  readonly inventory: InventoryQueryAuthorization;
  readonly sales: SalesQueryAuthorization;
  readonly products: ProductQueryAuthorization;
}
export const NATIVE_READ_MAX_AUTHORIZED_WAREHOUSES = 1000;
type Role = StaffRole;
export interface CurrentIdentity { readonly accountId: EntityId<"account">; readonly role: Role; readonly roles: readonly Role[]; readonly hallId: EntityId<"hall"> | null }
type Query = (sql: string, values?: unknown[]) => Promise<PgReadAuthorizationResult>;

function denied(): never { throw new DomainError("FORBIDDEN", "Current account is not authorized for business reads"); }
function activeInventoryRead(signal: AbortSignal): void {
  if (signal.aborted) throw new DomainError("INVENTORY_READ_ABORTED", "Inventory read no longer active");
}
function nativeId<K extends "account" | "staff" | "hall" | "warehouse">(kind: K, value: unknown): EntityId<K> {
  if (typeof value !== "string") denied();
  try { return entityId(kind, value); } catch { return denied(); }
}

export async function readActiveAccountIdentity(query: PgQuery, actor: ActorContext, tag = "read-authorization:identity"): Promise<CurrentIdentity> {
  const identity = await loadActiveAccountIdentitySnapshot(query, actor.accountId, {
    tag,
    expectedHallId: actor.hallId,
    requireActorHallMatch: true,
    requireNativeHallMatch: true,
    requireHallWhenSalesperson: true,
  });
  return Object.freeze({
    accountId: identity.accountId,
    role: identity.primaryRole,
    roles: identity.roles,
    hallId: identity.hallId,
  });
}

export async function sourceConfirmedReadIdentityOn(client: Pick<PgReadAuthorizationClient, "query">, actor: ActorContext, signal: AbortSignal): Promise<CurrentIdentity> {
  if (signal.aborted) denied();
  const identity = await readActiveAccountIdentity((sql, values) => client.query(sql, values), checkedInventoryActor(actor));
  if (signal.aborted || ("role" in actor && actor.role !== identity.role && !identity.roles.includes(actor.role as Role))) denied();
  return identity;
}

async function allInventoryWarehouses(query: Query): Promise<InventoryReadScope> {
  const rows = (await query(`/* read-authorization:warehouses */ SELECT w.id, w.hall_id, w.name, h.id AS native_hall_id
    FROM naijue_erp.warehouse w LEFT JOIN naijue_erp.hall h ON h.id = w.hall_id
    ORDER BY w.name COLLATE "C", w.id LIMIT $1`, [NATIVE_READ_MAX_AUTHORIZED_WAREHOUSES + 1])).rows;
  requireDomain(rows.length <= NATIVE_READ_MAX_AUTHORIZED_WAREHOUSES, "INVENTORY_READ_TOO_LARGE", "Authorized warehouse scope exceeds the technical read bound");
  const warehouses = rows.map(row => {
    const id = nativeId("warehouse", row.id); const hallId = nativeId("hall", row.hall_id);
    if (nativeId("hall", row.native_hall_id) !== hallId || typeof row.name !== "string" || row.name.trim().length === 0) denied();
    return { id, hallId, label: row.name };
  });
  return checkedInventoryScope({ hallIds: [...new Set(warehouses.map(row => row.hallId))], warehouses });
}

export function createSourceConfirmedPostgresReadAuthorization(
  pool: PgReadAuthorizationPool,
  mvccCache?: import("./mvcc-domain-cache.ts").MvccDomainCache,
): SourceConfirmedPostgresReadAuthorization {
  if (typeof pool?.connect !== "function") throw new TypeError("Native read authorization requires an explicit trusted PostgreSQL pool");
  function snapshot<T>(actor: ActorContext, signal: AbortSignal, active: (signal: AbortSignal) => void,
    work: (identity: CurrentIdentity, query: Query) => Promise<T>): Promise<T> {
    return runRepeatableReadSnapshot(pool, {
      assertActive: () => active(signal),
      label: "Native read authorization",
      checkAfterQuery: true,
    }, async query => {
      const identity = await readActiveAccountIdentity(query, actor);
      return work(identity, query);
    });
  }
  async function fastIdentity(actor: ActorContext, signal: AbortSignal, active: (signal: AbortSignal) => void): Promise<CurrentIdentity> {
    active(signal);
    const key = `authz:id:${actor.accountId}:${actor.hallId ?? ""}:${"role" in actor ? String(actor.role) : ""}`;
    const id = await (mvccCache
      ? mvccCache.memoizeEphemeral(key, () => snapshot(actor, signal, active, async resolved => resolved))
      : snapshot(actor, signal, active, async resolved => resolved));
    active(signal);
    return id;
  }
  return Object.freeze({
    inventory: Object.freeze<InventoryQueryAuthorization>({ async authorize(actor, intent, signal) {
      const trusted = checkedInventoryActor(actor);
      if (intent?.kind !== "inventory" && intent?.kind !== "candidates") throw new TypeError("Unsupported inventory read intent");
      if (mvccCache) {
        activeInventoryRead(signal);
        const key = `authz:inv:${trusted.accountId}:${trusted.hallId ?? ""}`;
        const res = await mvccCache.memoizeEphemeral(key, () => snapshot(trusted, signal, activeInventoryRead, async (identity, query) => {
          const scope = await allInventoryWarehouses(query);
          if (hasAnyStaffRole(identity, "ADMIN", "WAREHOUSE")) return scope;
          return Object.freeze({ ...scope, hideSupplier: true as const, hideYear: true as const, ...(hasAnyStaffRole(identity, "FINANCE") ? { allowCrossHallSales: true as const } : {}) });
        }));
        activeInventoryRead(signal);
        return res;
      }
      return snapshot(trusted, signal, activeInventoryRead, async (identity, query) => {
        const scope = await allInventoryWarehouses(query);
        const canSeeSupplyChain = hasAnyStaffRole(identity, "ADMIN", "WAREHOUSE");
        if (canSeeSupplyChain) return scope;
        return Object.freeze({
          ...scope,
          hideSupplier: true as const, hideYear: true as const,
          ...(hasAnyStaffRole(identity, "FINANCE") ? { allowCrossHallSales: true as const } : {}),
        });
      });
    } }),
    sales: Object.freeze<SalesQueryAuthorization>({ async authorize(actor, intent, signal) {
      const trusted = checkedInventoryActor(actor);
      if (!["list", "detail", "history"].includes(intent?.kind)) throw new TypeError("Unsupported sales read intent");
      const identity = await fastIdentity(trusted, signal, activeSalesRead);
      if (!isSalespersonOnly(identity)) return Object.freeze({ kind: "all" as const });
      if (identity.hallId === null) denied();
      return Object.freeze({ kind: "restricted" as const, clauses: Object.freeze([Object.freeze({ hallId: identity.hallId }), Object.freeze({ createdByAccountId: identity.accountId })]) });
    } }),
    products: Object.freeze<ProductQueryAuthorization>({ async authorize(actor, intent, signal) {
      const trusted = checkedInventoryActor(actor);
      if (!["basics", "specifications", "images", "image"].includes(intent?.kind)) throw new TypeError("Unsupported product read intent");
      const target = intent.kind === "image" ? parseProductImageQuery(intent.parameters) : parseProductQuery(intent.parameters);
      const identity = await fastIdentity(trusted, signal, activeProductRead);
      return Object.freeze({ productId: target.productId,
        ...(intent.kind === "basics" && !hasAnyStaffRole(identity, "ADMIN", "WAREHOUSE") ? { hideSupplier: true as const, hideYear: true as const } : {}) });
    } })
  });
}

export interface SourceConfirmedApplicationReadAuthorization {
  readonly settings: StoreSettingsReadAuthorization;
  readonly productManagement: ProductManagementQueryAuthorization;
  readonly catalogueSettings: CatalogueSettingsReadAuthorization;
  readonly dictionary: DictionaryReadAuthorization;
  readonly party: PartyReadAuthorization;
  readonly productDetails: ProductDetailsQueryAuthorization;
}

export function createSourceConfirmedApplicationReadAuthorization(
  pool: PgReadAuthorizationPool,
  mvccCache?: import("./mvcc-domain-cache.ts").MvccDomainCache,
): SourceConfirmedApplicationReadAuthorization {
  if (typeof pool?.connect !== "function") throw new TypeError("Explicit shared native read pool required");
  const allowed = (condition: unknown): void => requireDomain(condition, "FORBIDDEN", "Current native read authority unavailable");
  async function currentUncached(actor: ActorContext, signal: AbortSignal): Promise<CurrentIdentity> {
    allowed(!signal.aborted);
    entityId("account", actor.accountId);
    if (actor.hallId !== null) entityId("hall", actor.hallId);
    const cancelled = () => new Error("Current read authority check cancelled");
    const client = await acquireReadClient(pool, signal, cancelled);
    let released = false;
    const release = (error?: Error) => { if (!released) { released = true; client.release(error); } };
    try {
      allowed(!signal.aborted);
      const identity = await readActiveAccountIdentity(
        (sql, values) => awaitRead(client.query(sql, values), signal, cancelled, () => release(cancelled())),
        actor,
        "application-read:identity",
      );
      allowed(!signal.aborted);
      if ("role" in actor) allowed(actor.role === identity.role || identity.roles.includes(actor.role as Role));
      return identity;
    } finally { release(); }
  }
  async function current(actor: ActorContext, signal: AbortSignal): Promise<CurrentIdentity> {
    allowed(!signal.aborted);
    entityId("account", actor.accountId);
    if (actor.hallId !== null) entityId("hall", actor.hallId);
    if (!mvccCache) return currentUncached(actor, signal);
    const key = `app-authz:${actor.accountId}:${actor.hallId ?? ""}:${"role" in actor ? String(actor.role) : ""}`;
    const identity = await mvccCache.memoizeEphemeral(key, () => currentUncached(actor, signal));
    allowed(!signal.aborted);
    if ("role" in actor) allowed(actor.role === identity.role || identity.roles.includes(actor.role as Role));
    return identity;
  }
  return Object.freeze({
    settings: Object.freeze<StoreSettingsReadAuthorization>({
      async authorize(actor, intent, signal) {
        allowed((intent.kind === "stores" || intent.kind === "warehouses") && (intent.operation === "list" || intent.operation === "detail"));
        const identity = await current(actor, signal);
        allowed(hasAnyStaffRole(identity, "ADMIN", "WAREHOUSE"));
        return { kind: intent.kind, operation: intent.operation, scope: { kind: "ALL" }, references: "REFERENCES", targetId: intent.operation === "detail" ? intent.parameters.id : null };
      },
    }),
    productManagement: Object.freeze<ProductManagementQueryAuthorization>({
      async authorize(actor, intent, signal) {
        allowed(intent.kind === "list" || intent.kind === "candidates");
        const identity = await current(actor, signal);
        return { kind: "all", totalStock: "all-warehouses", ...(!hasAnyStaffRole(identity, "ADMIN", "WAREHOUSE") ? { hideSupplier: true as const, hideYear: true as const } : {}) };
      },
    }),
    catalogueSettings: Object.freeze<CatalogueSettingsReadAuthorization>({
      async authorize(actor, intent, signal) {
        allowed(intent.kind === "categories" ? intent.operation === "tree" : (intent.kind === "colors" || intent.kind === "fits") && intent.operation === "list");
        await current(actor, signal);
        return intent.kind === "categories" ? { kind: "categories", operation: "tree", productCounts: "ALL" } : { kind: intent.kind, operation: "list" };
      },
    }),
    dictionary: Object.freeze<DictionaryReadAuthorization>({
      async authorize(actor, intent, signal) {
        allowed((intent.kind === "size-groups" || intent.kind === "seasons" || intent.kind === "barcode-schemes")
          && (intent.operation === "list" || (intent.kind === "barcode-schemes" && intent.operation === "detail")));
        await current(actor, signal);
        return { kind: intent.kind, targetId: intent.operation === "detail" ? intent.parameters.schemeId : null };
      },
    }),
    party: Object.freeze<PartyReadAuthorization>({
      async authorize(actor, intent, signal) {
        allowed((intent.kind === "CUSTOMER" || intent.kind === "SUPPLIER") && ["LIST", "DETAIL", "CANDIDATES"].includes(intent.operation));
        const identity = await current(actor, signal);
        allowed(hasAnyStaffRole(identity, "ADMIN", "WAREHOUSE", "FINANCE") || (intent.kind === "CUSTOMER" && intent.operation === "CANDIDATES"));
        return { kind: intent.kind, operation: intent.operation, targetId: intent.operation === "DETAIL" ? intent.id : null };
      },
    }),
    productDetails: Object.freeze<ProductDetailsQueryAuthorization>({
      async authorize(actor, intent, signal) {
        allowed(["prices", "barcodes", "stock"].includes(intent.kind));
        const identity = await current(actor, signal);
        return { kind: intent.kind, productId: entityId("product", intent.parameters.productId),
          ...(intent.kind === "prices" && !hasAnyStaffRole(identity, "ADMIN", "WAREHOUSE") ? { hideConfidentialPrices: true as const } : {}) };
      },
    }),
  });
}

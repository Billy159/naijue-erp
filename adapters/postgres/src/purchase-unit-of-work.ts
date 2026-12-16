import { parseDocumentSkuSelection } from "../../../packages/application/src/document-specification.ts";
import type { DocumentSpecificationResolution } from "../../../packages/application/src/document-specification.ts";
import type {
  PurchaseAuditRow, PurchaseCurrentIdentity, PurchaseDocument, PurchaseReceiptRow, PurchaseResponsibleStaffFact,
  PurchaseResult, PurchaseSkuFact, PurchaseSupplierFact, PurchaseTransaction, PurchaseUnitOfWork,
  PurchaseWarehouseFact, StoredPurchase,
} from "../../../packages/application/src/purchase-ports.ts";
import { requestHash } from "../../../packages/application/src/request-hash.ts";
import type { RuntimeDocumentNumberInput } from "../../../packages/application/src/runtime-document-number.ts";
import type { DocumentInventoryAnchor } from "../../../packages/domain/src/document-inventory-effects.ts";
import type { DocumentStatus, PurchaseHeaderRow, PurchaseLineRow } from "../../../packages/domain/src/documents.ts";
import { requireDomain } from "../../../packages/domain/src/errors.ts";
import { effectiveOperationalRole, hasAnyStaffRole, tryNormalizeStaffRoles } from "../../../packages/domain/src/roles.ts";
import type { InventoryBalanceRow, InventoryLedgerRow } from "../../../packages/domain/src/inventory.ts";
import { businessDate, entityId } from "../../../packages/domain/src/values.ts";
import type { EntityId, EntityKind, Version } from "../../../packages/domain/src/values.ts";
import {
  auditJson, booleanValue, integerValue, jsonObject, moneyFromSql, moneyToSql, nullableString, quantityFromSql,
  stringValue, versionFromSql, versionToSql,
} from "./codec.ts";
import { PostgresPostingBalances } from "./inventory-posting-balances.ts";
import { readPublishedDocumentInventoryAnchor } from "./published-document-inventory-anchor-reader.ts";
import { resolveNativeDocumentSpecifications } from "./native-document-specification.ts";
import { assertRuntimeDocumentNumber, reserveRuntimeDocumentNumber } from "./runtime-document-number.ts";
import { checkedRuntime27CommandCapability, type Runtime27CommandCapability } from "./runtime27-command-capability.ts";
import type { PgSalesClient, PgSalesPool, PgSalesResult } from "./sales-unit-of-work.ts";
import { createStandardCatalogue27TransactionProof } from "./standard-catalogue-completeness27.ts";

const id = <K extends EntityKind>(kind: K, value: unknown): EntityId<K> => entityId(kind, stringValue(value));
const nullableId = <K extends EntityKind>(kind: K, value: unknown): EntityId<K> | null => value === null ? null : id(kind, value);
const stamp = (column: string): string => `to_char(${column} AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`;
function choice<T extends string>(value: unknown, choices: readonly T[]): T {
  requireDomain(typeof value === "string" && choices.includes(value as T), "INVALID_DATABASE_VALUE", "Unexpected persisted enum");
  return value as T;
}

function decodeHeader(row: Record<string, unknown>): PurchaseHeaderRow {
  return {
    id: id("purchase", row.id), number: stringValue(row.number),
    businessType: choice(row.business_type, ["PURCHASE", "RETURN"] as const),
    businessDate: businessDate(stringValue(row.business_date)),
    supplierId: id("supplier", row.supplier_id), warehouseId: id("warehouse", row.warehouse_id),
    status: choice(row.status, ["DRAFT", "APPROVED", "VOID"] as const),
    version: versionFromSql(row.version), totalAmount: moneyFromSql(row.total_amount),
    responsibleStaffId: nullableId("staff", row.responsible_staff_id), note: nullableString(row.note),
    createdByAccountId: nullableId("account", row.created_by_account_id),
    createdByStaffId: nullableId("staff", row.created_by_staff_id),
    approvedByStaffId: nullableId("staff", row.approved_by_staff_id),
    createdHallId: nullableId("hall", row.created_hall_id),
    createdAt: nullableString(row.created_at), updatedAt: nullableString(row.updated_at),
    approvedByAccountId: nullableId("account", row.approved_by_account_id), approvedAt: nullableString(row.approved_at),
  };
}
function decodeLine(row: Record<string, unknown>): PurchaseLineRow {
  return {
    id: id("purchaseLine", row.id), purchaseId: id("purchase", row.purchase_id), lineNo: integerValue(row.line_no),
    skuId: id("sku", row.sku_id), quantity: quantityFromSql(row.quantity),
    unitPrice: moneyFromSql(row.unit_price), lineAmount: moneyFromSql(row.line_amount),
    isCurrent: booleanValue(row.is_current),
    snapshot: {
      productCode: nullableString(row.product_code_snapshot), productName: nullableString(row.product_name_snapshot),
      colorName: nullableString(row.color_name_snapshot), fitName: nullableString(row.fit_name_snapshot),
      sizeName: nullableString(row.size_name_snapshot), barcode: nullableString(row.barcode_snapshot),
    },
  };
}
function decodeResult(value: unknown): PurchaseResult {
  const row = jsonObject(value);
  requireDomain(Array.isArray(row.ledgerEntryIds), "INVALID_DATABASE_VALUE", "Receipt ledger identities must be an array");
  return {
    operationId: id("operation", row.operationId), purchaseId: id("purchase", row.purchaseId),
    version: versionFromSql(row.version), status: choice(row.status, ["DRAFT", "APPROVED", "VOID"] as const),
    ledgerEntryIds: row.ledgerEntryIds.map(v => id("ledger", v)),
  };
}

export class PostgresPurchaseUnitOfWork implements PurchaseUnitOfWork {
  private readonly pool: PgSalesPool;
  private readonly runtime27: Runtime27CommandCapability | undefined;
  private readonly enforceNegativeStockPolicy: boolean;
  constructor(pool: PgSalesPool, options?: { readonly runtime27?: Runtime27CommandCapability; readonly enforceNegativeStockPolicy?: boolean }) {
    this.pool = pool;
    if (options?.runtime27 !== undefined) this.runtime27 = checkedRuntime27CommandCapability(options.runtime27);
    this.enforceNegativeStockPolicy = options?.enforceNegativeStockPolicy === true;
  }
  async transaction<T>(work: (tx: PurchaseTransaction) => Promise<T>): Promise<T> {
    const client = await this.pool.connect();
    let tx: PostgresPurchaseTransaction | undefined;
    let began = false; let commitAttempted = false; let discard: Error | undefined;
    try {
      tx = new PostgresPurchaseTransaction(client, this.pool, this.runtime27, this.enforceNegativeStockPolicy);
      await client.query("BEGIN ISOLATION LEVEL READ COMMITTED"); began = true;
      if (this.runtime27) await this.runtime27.assertReady(client, "DOCUMENT_COMMAND");
      const value = await work(tx);
      tx.assertPostingComplete();
      tx.close();
      if (this.runtime27) await this.runtime27.assertReady(client, "DOCUMENT_COMMAND");
      commitAttempted = true; await client.query("COMMIT"); return value;
    } catch (error) {
      tx?.close();
      if (!began || commitAttempted) discard = error instanceof Error ? error : new Error("PostgreSQL transaction failed");
      if (began && !commitAttempted) {
        try { await client.query("ROLLBACK"); }
        catch (rollbackError) {
          discard = rollbackError instanceof Error ? rollbackError : new Error("PostgreSQL rollback failed");
          throw new AggregateError([error, rollbackError], "PostgreSQL transaction and rollback failed; connection discarded");
        }
      }
      throw error;
    } finally { client.release(discard); }
  }
}

class PostgresPurchaseTransaction implements PurchaseTransaction {
  private active = true;
  private loaded: {
    readonly id: EntityId<"purchase">; readonly version: Version | null; readonly stockBasis: StoredPurchase["stockBasis"];
    readonly status?: DocumentStatus;
    readonly responsibleStaffId?: EntityId<"staff"> | null;
    readonly creation?: Pick<PurchaseHeaderRow, "createdByAccountId" | "createdByStaffId" | "createdHallId" | "createdAt">;
  } | undefined;
  private receiptKey: string | undefined;
  private receiptActor: EntityId<"account"> | undefined;
  private identityLoaded = false;
  private identity: PurchaseCurrentIdentity | undefined;
  private anchorRead = false;
  private anchor: DocumentInventoryAnchor | undefined;
  private balancesLocked = false;
  private readonly balances: PostgresPostingBalances;
  private readonly previousLines = new Map<EntityId<"purchaseLine">, PurchaseLineRow>();
  private readonly lockedProducts = new Set<string>();
  private readonly skuFacts = new Map<EntityId<"sku">, PurchaseSkuFact | null>();
  private readonly client: PgSalesClient;
  private readonly pool: PgSalesPool;
  private readonly runtime27: Runtime27CommandCapability | undefined;
  private readonly standardCatalogue: ReturnType<typeof createStandardCatalogue27TransactionProof> | undefined;
  readonly getWarehouseAllowNegativeStock?: (warehouseId: EntityId<"warehouse">) => Promise<boolean>;

  constructor(client: PgSalesClient, pool: PgSalesPool, runtime27?: Runtime27CommandCapability, enforceNegativeStockPolicy = false) {
    this.client = client; this.pool = pool; this.runtime27 = runtime27;
    if (enforceNegativeStockPolicy) {
      this.getWarehouseAllowNegativeStock = async (warehouseId: EntityId<"warehouse">): Promise<boolean> => {
        requireDomain(this.active && this.loaded && this.balancesLocked, "TRANSACTION_SCOPE", "Lock balances before negative-stock policy lookup");
        const rows = (await this.query(
          "/* purchase:negative-stock-policy */ SELECT h.allow_negative_stock FROM naijue_erp.warehouse w JOIN naijue_erp.hall h ON h.id = w.hall_id WHERE w.id = $1::uuid LIMIT 2",
          [warehouseId],
        )).rows;
        return rows.length === 1 && rows[0]!.allow_negative_stock === true;
      };
    }
    this.standardCatalogue = runtime27 ? createStandardCatalogue27TransactionProof(client, runtime27, () => requireDomain(this.active, "TRANSACTION_CLOSED", "Transaction closed")) : undefined;
    this.balances = runtime27
      ? PostgresPostingBalances.forRuntime27(client, runtime27, () => requireDomain(this.active, "TRANSACTION_CLOSED", "Transaction closed"))
      : new PostgresPostingBalances((sql, values) => this.query(sql, values));
  }
  assertPostingComplete(): void {
    requireDomain(this.active, "TRANSACTION_CLOSED", "Transaction closed");
    this.balances.assertLiveComplete();
  }
  close(): void { this.active = false; }
  private query(sql: string, values: unknown[] = []): Promise<PgSalesResult> {
    requireDomain(this.active, "TRANSACTION_CLOSED", "Transaction handle closed");
    return this.client.query(sql, values);
  }
  private assertNumberScope(input: RuntimeDocumentNumberInput): void {
    requireDomain(this.active && input.kind === "PURCHASE" && input.actorAccountId === this.receiptActor
      && this.loaded?.id === input.documentId && this.loaded.version === null,
    "TRANSACTION_SCOPE", "Number allocation requires the original actor and new purchase target");
  }
  async reserveRuntimeDocumentNumber(input: RuntimeDocumentNumberInput): Promise<string> {
    this.assertNumberScope(input);
    const number = await reserveRuntimeDocumentNumber((sql, values) => this.query(sql, values), input);
    this.assertNumberScope(input); return number;
  }
  async assertRuntimeDocumentNumber(input: RuntimeDocumentNumberInput & { readonly number: string }): Promise<void> {
    this.assertNumberScope(input);
    await assertRuntimeDocumentNumber((sql, values) => this.query(sql, values), input);
    this.assertNumberScope(input);
  }
  async resolveDocumentSkus(input: DocumentSpecificationResolution): Promise<readonly EntityId<"sku">[]> {
    const bound = () => requireDomain(this.active && input.scope.kind === "PURCHASE" && input.scope.actor.accountId === this.receiptActor
      && input.scope.documentId === this.loaded?.id, "TRANSACTION_SCOPE", "Specification resolution requires bound purchase SAVE");
    bound(); await this.getCurrentPurchaseIdentity(input.scope.actor.accountId);
    const selections = input.selections.map(parseDocumentSkuSelection);
    const specProductIds = new Set<string>();
    const existingSkuIds: EntityId<"sku">[] = [];
    for (const selected of selections) {
      if (selected.spec) specProductIds.add(selected.spec.productId);
      else existingSkuIds.push(entityId("sku", selected.skuId));
    }
    if (specProductIds.size > 0) {
      requireDomain(this.runtime27 && this.standardCatalogue, "NATIVE_CATALOGUE_FACTS_UNAVAILABLE", "Runtime27 catalogue authority required");
    }
    const existingProductIds = existingSkuIds.length > 0
      ? (await this.query("SELECT DISTINCT product_id FROM naijue_erp.sku WHERE id = ANY($1::uuid[])", [[...new Set(existingSkuIds)]])).rows.map(r => id("product", r.product_id))
      : [];
    const allProductIds = [...new Set([...specProductIds, ...existingProductIds])].sort();
    for (const pid of allProductIds) {
      if (specProductIds.has(pid)) {
        await this.query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))", [`naijue:product:${pid}`]);
        await this.query("SELECT id FROM naijue_erp.product WHERE id = $1::uuid FOR UPDATE", [pid]);
        this.lockedProducts.add(pid);
      } else if (!this.lockedProducts.has(pid)) {
        await this.query("SELECT pg_advisory_xact_lock_shared(hashtextextended($1, 0))", [`naijue:product:${pid}`]);
        await this.query("SELECT id FROM naijue_erp.product WHERE id = $1::uuid FOR SHARE", [pid]);
        this.lockedProducts.add(pid);
      }
    }
    if (specProductIds.size === 0) {
      if (this.standardCatalogue) await this.standardCatalogue.assertExistingSkus(existingSkuIds);
      bound(); return existingSkuIds;
    }
    return resolveNativeDocumentSpecifications({ pool: this.pool, client: this.client, runtime: this.runtime27!, catalogue: this.standardCatalogue!, assertBound: bound }, input);
  }
  async getCurrentPurchaseSnapshots(skuIds: readonly EntityId<"sku">[]) {
    requireDomain(this.loaded !== undefined, "TRANSACTION_SCOPE", "Load purchase before snapshots");
    const ids = [...new Set(skuIds.map(v => entityId("sku", v)))].sort();
    requireDomain(ids.length > 0 && ids.length <= 200, "INVALID_LINES", "Bounded SKU selection required");
    if (this.standardCatalogue) await this.standardCatalogue.assertExistingSkus(ids);
    const rows = (await this.query(`SELECT s.id, p.product_code, p.name AS product_name,
      c.name AS color_name, f.name AS fit_name, sz.name AS size_name
      FROM naijue_erp.sku s JOIN naijue_erp.product p ON p.id = s.product_id
      JOIN naijue_erp.product_category pc ON pc.id = p.category_id
      JOIN naijue_erp.color c ON c.id = s.color_id JOIN naijue_erp.fit f ON f.id = s.fit_id
      JOIN naijue_erp.size sz ON sz.id = s.size_id
      WHERE s.id = ANY($1::uuid[]) AND p.deleted_at IS NULL AND pc.deleted_at IS NULL AND c.deleted_at IS NULL AND f.deleted_at IS NULL
      ORDER BY p.id, pc.id, c.id, f.id, sz.id, s.id FOR SHARE OF p, pc, c, f, sz, s`, [ids])).rows;
    requireDomain(rows.length === ids.length, "SKU_UNAVAILABLE", "包含不可用的商品规格");
    const mains = new Map<EntityId<"sku">, string>();
    const mainRows = (await this.query(`SELECT sku_id, barcode FROM naijue_erp.sku_barcode
      WHERE sku_id = ANY($1::uuid[]) AND enabled AND barcode_kind = 'MAIN' ORDER BY sku_id, id FOR SHARE`, [ids])).rows;
    for (const r of mainRows) {
      const sid = id("sku", r.sku_id);
      if (!mains.has(sid) && typeof r.barcode === "string" && r.barcode.length > 0) mains.set(sid, r.barcode);
    }
    const out = new Map<EntityId<"sku">, PurchaseLineRow["snapshot"]>();
    for (const r of rows) {
      const sid = id("sku", r.id);
      out.set(sid, Object.freeze({
        productCode: stringValue(r.product_code), productName: stringValue(r.product_name),
        colorName: stringValue(r.color_name), fitName: stringValue(r.fit_name),
        sizeName: stringValue(r.size_name), barcode: mains.get(sid) ?? null,
      }));
    }
    return out;
  }
  async getCurrentPurchaseIdentity(accountId: EntityId<"account">): Promise<PurchaseCurrentIdentity | undefined> {
    requireDomain(this.active && this.receiptActor === accountId && this.loaded !== undefined, "TRANSACTION_SCOPE", "Bind actor and target first");
    if (this.identityLoaded) return this.identity;
    const rows = (await this.query(`/* purchase-authorization:identity */ SELECT a.id AS account_id, a.staff_id, a.login_enabled,
      s.role, s.roles, s.employment_status, s.hall_id FROM naijue_erp.user_account a JOIN naijue_erp.staff s ON s.id = a.staff_id
      WHERE a.id = $1::uuid FOR SHARE OF a, s`, [accountId])).rows;
    requireDomain(rows.length <= 1, "FORBIDDEN", "Ambiguous identity");
    const row = rows[0];
    if (!row) { this.identityLoaded = true; return undefined; }
    const hallId = nullableId("hall", row.hall_id);
    const halls = hallId === null ? [] : (await this.query("SELECT id, enabled FROM naijue_erp.hall WHERE id = $1::uuid FOR SHARE", [hallId])).rows;
    const hallEnabled = hallId === null ? null : halls.length === 1 && booleanValue(halls[0]!.enabled);
    const roles = tryNormalizeStaffRoles(row.roles) ?? tryNormalizeStaffRoles([row.role]);
    const effectiveRole = effectiveOperationalRole({ role: stringValue(row.role), roles: roles ?? undefined }) ?? stringValue(row.role);
    this.identity = Object.freeze({
      accountId: id("account", row.account_id), staffId: id("staff", row.staff_id),
      loginEnabled: booleanValue(row.login_enabled), role: effectiveRole,
      employmentStatus: stringValue(row.employment_status), hallId, hallEnabled,
    });
    this.identityLoaded = true;
    return this.identity;
  }
  async getReceipt(actor: EntityId<"account">, requestKey: string): Promise<PurchaseReceiptRow | undefined> {
    const identity = JSON.stringify([actor, requestKey]);
    requireDomain(this.receiptKey === undefined || this.receiptKey === identity, "TRANSACTION_SCOPE", "One command key per transaction");
    this.receiptKey = identity; this.receiptActor = actor;
    await this.query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))", [`naijue:receipt:${identity}`]);
    const row = (await this.query(`SELECT id, actor_account_id, request_key, request_hash, action, target_type, target_id, status, result_data,
      ${stamp("completed_at")} AS completed_at FROM naijue_erp.operation_receipt WHERE actor_account_id = $1 AND request_key = $2`, [actor, requestKey])).rows[0];
    if (!row) return undefined;
    requireDomain(row.target_type === "PURCHASE", "IDEMPOTENCY_CONFLICT", "The original actor/key belongs to another document kind");
    return {
      id: id("operation", row.id), actorAccountId: id("account", row.actor_account_id), requestKey: stringValue(row.request_key),
      requestHash: stringValue(row.request_hash), action: choice(row.action, ["SAVE", "APPROVE", "UNAPPROVE", "VOID"] as const),
      targetPurchaseId: id("purchase", row.target_id), status: choice(row.status, ["COMMITTED"] as const),
      result: decodeResult(row.result_data), completedAt: stringValue(row.completed_at),
    };
  }
  async getPurchase(purchaseId: EntityId<"purchase">): Promise<StoredPurchase | undefined> {
    requireDomain(this.loaded === undefined, "TRANSACTION_SCOPE", "Load one purchase per command");
    await this.query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))", [`naijue:purchase:${purchaseId}`]);
    const row = (await this.query(`SELECT id, number, business_type, to_char(business_date, 'YYYY-MM-DD') AS business_date,
      supplier_id, warehouse_id, status, version, total_amount::text, note, responsible_staff_id,
      created_by_account_id, created_by_staff_id, created_hall_id, ${stamp("created_at")} AS created_at, ${stamp("updated_at")} AS updated_at,
      approved_by_account_id, approved_by_staff_id, ${stamp("approved_at")} AS approved_at, stock_basis
      FROM naijue_erp.purchase_header WHERE id = $1 FOR UPDATE`, [purchaseId])).rows[0];
    if (!row) { this.loaded = { id: purchaseId, version: null, stockBasis: "RUNTIME_LEDGER" }; return undefined; }
    const header = decodeHeader(row);
    const stockBasis = choice(row.stock_basis, ["RUNTIME_LEDGER", "CUTOFF_HISTORY"] as const);
    this.loaded = { id: purchaseId, version: header.version, stockBasis, status: header.status, responsibleStaffId: header.responsibleStaffId, creation: { createdByAccountId: header.createdByAccountId, ...(header.createdByStaffId === undefined ? {} : { createdByStaffId: header.createdByStaffId }), createdHallId: header.createdHallId, createdAt: header.createdAt } };
    const lines = (await this.query(`SELECT id, purchase_id, line_no, sku_id, quantity::text, unit_price::text, line_amount::text,
      product_code_snapshot, product_name_snapshot, color_name_snapshot, fit_name_snapshot, size_name_snapshot, barcode_snapshot, is_current
      FROM naijue_erp.purchase_line WHERE purchase_id = $1 ORDER BY line_no, id`, [purchaseId])).rows.map(decodeLine);
    for (const ln of lines) this.previousLines.set(ln.id, structuredClone(ln));
    return { document: { header, lines }, stockBasis };
  }
  async getWarehouseFact(warehouseId: EntityId<"warehouse">): Promise<PurchaseWarehouseFact | undefined> {
    const row = (await this.query(`SELECT w.id, w.enabled, h.enabled AS hall_enabled FROM naijue_erp.warehouse w
      JOIN naijue_erp.hall h ON h.id = w.hall_id WHERE w.id = $1::uuid FOR SHARE OF w, h`, [warehouseId])).rows[0];
    return row ? { id: id("warehouse", row.id), enabled: booleanValue(row.enabled), hallEnabled: booleanValue(row.hall_enabled) } : undefined;
  }
  async getSupplierFact(supplierId: EntityId<"supplier">): Promise<PurchaseSupplierFact | undefined> {
    const row = (await this.query("SELECT id, enabled FROM naijue_erp.supplier WHERE id = $1::uuid FOR SHARE", [supplierId])).rows[0];
    return row ? { id: id("supplier", row.id), enabled: booleanValue(row.enabled) } : undefined;
  }
  async getResponsibleStaffFact(staffId: EntityId<"staff">): Promise<PurchaseResponsibleStaffFact | undefined> {
    const row = (await this.query("SELECT id, role, employment_status FROM naijue_erp.staff WHERE id = $1::uuid FOR SHARE", [staffId])).rows[0];
    return row ? { id: id("staff", row.id), role: stringValue(row.role), employmentStatus: stringValue(row.employment_status) } : undefined;
  }
  async prefetchSkuFacts(skuIds: readonly EntityId<"sku">[]): Promise<void> {
    const missing = [...new Set(skuIds.map(v => entityId("sku", v)))].filter(sid => !this.skuFacts.has(sid)).sort();
    if (missing.length === 0) return;
    const productRows = (await this.query("SELECT DISTINCT product_id FROM naijue_erp.sku WHERE id = ANY($1::uuid[]) ORDER BY product_id", [missing])).rows;
    const unlockedProducts = productRows.map(r => id("product", r.product_id)).filter(pid => !this.lockedProducts.has(pid)).sort();
    for (const pid of unlockedProducts) {
      await this.query("SELECT pg_advisory_xact_lock_shared(hashtextextended($1, 0))", [`naijue:product:${pid}`]);
      await this.query("SELECT id FROM naijue_erp.product WHERE id = $1::uuid FOR SHARE", [pid]);
      this.lockedProducts.add(pid);
    }
    const rows = (await this.query(`SELECT s.id,
      (p.deleted_at IS NULL AND pc.deleted_at IS NULL AND c.deleted_at IS NULL AND f.deleted_at IS NULL) AS retainable,
      EXISTS (SELECT 1 FROM naijue_erp.size_group_member m WHERE m.size_group_id = p.size_group_id AND m.size_id = s.size_id) AS in_size_group,
      (s.enabled AND p.enabled AND c.enabled AND f.enabled
        AND EXISTS (SELECT 1 FROM naijue_erp.size_group_member m WHERE m.size_group_id = p.size_group_id AND m.size_id = s.size_id)) AS enabled
      FROM naijue_erp.sku s JOIN naijue_erp.product p ON p.id = s.product_id
      JOIN naijue_erp.product_category pc ON pc.id = p.category_id
      JOIN naijue_erp.color c ON c.id = s.color_id JOIN naijue_erp.fit f ON f.id = s.fit_id
      WHERE s.id = ANY($1::uuid[]) ORDER BY p.id, pc.id, c.id, f.id, s.id FOR SHARE OF p, pc, c, f, s`, [missing])).rows;
    for (const sid of missing) this.skuFacts.set(sid, null);
    for (const row of rows) {
      const sid = id("sku", row.id);
      if (booleanValue(row.retainable)) {
        this.skuFacts.set(sid, { id: sid, enabled: booleanValue(row.enabled), inSizeGroup: booleanValue(row.in_size_group) });
      }
    }
  }
  async getSkuFact(skuId: EntityId<"sku">): Promise<PurchaseSkuFact | undefined> {
    const sid = entityId("sku", skuId);
    if (!this.skuFacts.has(sid)) await this.prefetchSkuFacts([sid]);
    return this.skuFacts.get(sid) ?? undefined;
  }
  async lockBalances(keys: readonly { readonly warehouseId: EntityId<"warehouse">; readonly skuId: EntityId<"sku"> }[]): Promise<void> {
    requireDomain(this.loaded && !this.balancesLocked && keys.length > 0, "TRANSACTION_SCOPE", "Lock complete posting set once");
    this.balancesLocked = true; await this.balances.lock(keys);
  }
  async getBalance(warehouseId: EntityId<"warehouse">, skuId: EntityId<"sku">): Promise<InventoryBalanceRow | undefined> {
    requireDomain(this.active && this.balancesLocked, "TRANSACTION_SCOPE", "Lock balances before read");
    return this.balances.get(warehouseId, skuId);
  }
  async getDocumentInventoryAnchor(kind: "SALES" | "TRANSFER" | "PURCHASE", documentId: EntityId<"sales"> | EntityId<"transfer"> | EntityId<"purchase">): Promise<DocumentInventoryAnchor | undefined> {
    requireDomain(this.active && kind === "PURCHASE" && this.loaded?.id === documentId, "TRANSACTION_SCOPE", "Anchor must belong to the loaded purchase document");
    if (!this.anchorRead) {
      const anchor = await readPublishedDocumentInventoryAnchor((sql, values) => this.query(sql, values), "PURCHASE", documentId);
      requireDomain(this.active, "TRANSACTION_CLOSED", "Anchor read must remain on its original transaction");
      this.anchor = anchor;
      this.anchorRead = true;
    }
    return structuredClone(this.anchor);
  }
  async assertAbsentBalanceIsPublishedZero(warehouseId: EntityId<"warehouse">, skuId: EntityId<"sku">): Promise<void> {
    requireDomain(this.active && this.loaded && this.balancesLocked, "TRANSACTION_SCOPE", "Lock balances first");
    await this.balances.assertZero(warehouseId, skuId);
  }
  async putBalance(row: InventoryBalanceRow): Promise<void> { await this.balances.put(row); }
  async listPurchaseLedger(purchaseId: EntityId<"purchase">): Promise<readonly InventoryLedgerRow[]> {
    requireDomain(this.loaded?.id === purchaseId, "TRANSACTION_SCOPE", "Ledger must match loaded purchase");
    return (await this.query(`SELECT l.id, l.operation_id, l.event_kind, l.warehouse_id, l.sku_id, l.quantity_delta::text,
      pl.purchase_id, l.source_purchase_line_id, l.source_document_version, l.reverses_entry_id,
      l.baseline_anchor_operation_id, to_char(l.business_date, 'YYYY-MM-DD') AS business_date, ${stamp("l.posted_at")} AS posted_at
      FROM naijue_erp.inventory_ledger l JOIN naijue_erp.purchase_line pl ON pl.id = l.source_purchase_line_id
      WHERE pl.purchase_id = $1 ORDER BY l.source_document_version, l.id`, [purchaseId])).rows.map(row => ({
      id: id("ledger", row.id), operationId: id("operation", row.operation_id),
      eventKind: choice(row.event_kind, ["APPROVE", "UNAPPROVE"] as const),
      warehouseId: id("warehouse", row.warehouse_id), skuId: id("sku", row.sku_id),
      quantityDelta: quantityFromSql(row.quantity_delta),
      source: { kind: "PURCHASE", purchaseId: id("purchase", row.purchase_id), purchaseLineId: id("purchaseLine", row.source_purchase_line_id), endpoint: "PURCHASE_WAREHOUSE" },
      sourceDocumentVersion: versionFromSql(row.source_document_version),
      reversesEntryId: nullableId("ledger", row.reverses_entry_id),
      ...(row.baseline_anchor_operation_id ? { baselineAnchorOperationId: id("operation", row.baseline_anchor_operation_id) } : {}),
      businessDate: businessDate(stringValue(row.business_date)), postedAt: stringValue(row.posted_at),
    }));
  }
  async appendLedger(input: InventoryLedgerRow): Promise<void> {
    const row: InventoryLedgerRow = structuredClone(input);
    requireDomain(row.source.kind === "PURCHASE" && row.source.purchaseId === this.loaded?.id, "TRANSACTION_SCOPE", "Only loaded purchase may post");
    const transition = this.balances.prepareLiveAppend(row);
    const written = await this.query(`INSERT INTO naijue_erp.inventory_ledger (id, operation_id, event_kind, warehouse_id, sku_id, quantity_delta,
      source_purchase_line_id, endpoint, source_document_version, reverses_entry_id, business_date, posted_at, quantity_before, quantity_after${row.baselineAnchorOperationId == null ? "" : ", baseline_anchor_operation_id"})
      VALUES ($1,$2,$3,$4,$5,$6,$7,'PURCHASE_WAREHOUSE',$8,$9,$10,$11,$12::bigint,$13::bigint${row.baselineAnchorOperationId == null ? "" : ",$14::uuid"})`,
    [row.id, row.operationId, row.eventKind, row.warehouseId, row.skuId, row.quantityDelta.toString(), row.source.purchaseLineId,
      versionToSql(row.sourceDocumentVersion), row.reversesEntryId, row.businessDate, row.postedAt,
      transition.quantityBefore.toString(), transition.quantityAfter.toString(), ...(row.baselineAnchorOperationId == null ? [] : [row.baselineAnchorOperationId])]);
    requireDomain(written.rowCount === 1, "INVENTORY_INTEGRITY_FAILED", "Purchase inventory effect was not appended");
    this.balances.didAppendLive(transition);
  }
  async putRuntimePurchase(document: PurchaseDocument): Promise<void> {
    const h = document.header; const loaded = this.loaded;
    requireDomain(loaded?.id === h.id, "TRANSACTION_SCOPE", "Purchase must be read before write");
    requireDomain(h.version === (loaded.version === null ? 1 : loaded.version + 1), "VERSION_CONFLICT", "Purchase version mismatch");
    if (h.responsibleStaffId !== null) {
      const responsible = await this.query("SELECT id, role, roles, employment_status FROM naijue_erp.staff WHERE id = $1::uuid FOR SHARE", [h.responsibleStaffId]);
      requireDomain(responsible.rows.length === 1, "RESPONSIBLE_STAFF_UNAVAILABLE", "负责人不存在");
      if (h.status === "DRAFT" && (loaded.version === null || loaded.status === "DRAFT")) {
        const respRow = responsible.rows[0]!;
        const respRoles = tryNormalizeStaffRoles(respRow.roles) ?? tryNormalizeStaffRoles([respRow.role]);
        requireDomain(hasAnyStaffRole({ role: stringValue(respRow.role), roles: respRoles ?? undefined }, "ADMIN", "WAREHOUSE"), "INVALID_RESPONSIBLE_STAFF", "进货单负责人只能是管理员或仓库人员");
        const isNewOrChanged = loaded.version === null || h.responsibleStaffId !== loaded.responsibleStaffId;
        if (isNewOrChanged) {
          requireDomain(stringValue(respRow.employment_status) === "在职", "INVALID_RESPONSIBLE_STAFF", "所选负责人已离职，请重新选择在职管理员或仓库人员");
        }
      }
    }
    const cols = "id, number, business_type, business_date, supplier_id, warehouse_id, status, version, total_amount, note, created_by_account_id, created_hall_id, created_at, updated_at, approved_by_account_id, approved_at, responsible_staff_id";
    const vals: unknown[] = [h.id, h.number, h.businessType, h.businessDate, h.supplierId, h.warehouseId, h.status, versionToSql(h.version),
      moneyToSql(h.totalAmount), h.note, h.createdByAccountId, h.createdHallId, h.createdAt, h.updatedAt, h.approvedByAccountId, h.approvedAt, h.responsibleStaffId];
    const written = loaded.version === null
      ? await this.query(`INSERT INTO naijue_erp.purchase_header (${cols}, stock_basis) VALUES (${vals.map((_, i) => `$${i + 1}`).join(",")}, 'RUNTIME_LEDGER') ON CONFLICT (id) DO NOTHING`, vals)
      : await this.query(`UPDATE naijue_erp.purchase_header SET ${cols.split(", ").slice(1).map((c, i) => `${c} = $${i + 2}`).join(", ")} WHERE id = $1 AND version = $18 AND stock_basis = '${loaded.stockBasis}'`, [...vals, versionToSql(loaded.version)]);
    requireDomain(written.rowCount === 1, "VERSION_CONFLICT", "Purchase compare-and-swap failed");

    const changed = document.lines.filter(l => {
      requireDomain(l.purchaseId === h.id, "FOREIGN_LINE_ID", "Line owner mismatch");
      const prev = this.previousLines.get(l.id);
      return prev === undefined || requestHash(prev) !== requestHash(l);
    });
    const freedIds = changed.filter(l => this.previousLines.get(l.id)?.isCurrent).map(l => l.id);
    if (freedIds.length > 0) {
      await this.query("UPDATE naijue_erp.purchase_line SET is_current = false WHERE purchase_id = $1 AND id = ANY($2::uuid[]) AND is_current", [h.id, freedIds]);
    }
    for (const l of changed) {
      const prev = this.previousLines.get(l.id);
      if (!l.isCurrent) {
        requireDomain(prev !== undefined && prev.isCurrent && requestHash({ ...prev, isCurrent: false }) === requestHash(l),
          "FOREIGN_LINE_ID", "Retired purchase line must match previous line");
        continue;
      }
      const s = l.snapshot;
      const row = prev !== undefined
        ? await this.query(`UPDATE naijue_erp.purchase_line SET line_no=$3, sku_id=$4, quantity=$5, unit_price=$6, line_amount=$7,
            product_code_snapshot=$8, product_name_snapshot=$9, color_name_snapshot=$10, fit_name_snapshot=$11,
            size_name_snapshot=$12, barcode_snapshot=$13, is_current=true
            WHERE id=$1 AND purchase_id=$2`,
          [l.id, l.purchaseId, l.lineNo, l.skuId, l.quantity.toString(), moneyToSql(l.unitPrice), moneyToSql(l.lineAmount),
            s.productCode, s.productName, s.colorName, s.fitName, s.sizeName, s.barcode])
        : await this.query(`INSERT INTO naijue_erp.purchase_line (id,purchase_id,line_no,sku_id,quantity,unit_price,line_amount,
            product_code_snapshot,product_name_snapshot,color_name_snapshot,fit_name_snapshot,size_name_snapshot,barcode_snapshot,is_current)
            VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,true) ON CONFLICT (id) DO NOTHING`,
          [l.id, l.purchaseId, l.lineNo, l.skuId, l.quantity.toString(), moneyToSql(l.unitPrice), moneyToSql(l.lineAmount),
            s.productCode, s.productName, s.colorName, s.fitName, s.sizeName, s.barcode]);
      requireDomain(row.rowCount === 1, "FOREIGN_LINE_ID", "Purchase line belongs to another document");
    }
  }
  async appendAudit(row: PurchaseAuditRow): Promise<void> {
    requireDomain(row.purchaseId === this.loaded?.id, "TRANSACTION_SCOPE", "Audit target mismatch");
    await this.query(`INSERT INTO naijue_erp.audit_change (id,operation_id,actor_account_id,object_type,object_id,action,occurred_at,old_version,new_version,before_values,after_values)
      VALUES ($1,$2,$3,'PURCHASE',$4,$5,$6,$7,$8,$9::jsonb,$10::jsonb)`,
    [row.id, row.operationId, row.actorAccountId, row.purchaseId, row.action, row.occurredAt,
      row.before?.header.version ?? null, versionToSql(row.after.header.version), row.before === null ? null : auditJson(row.before), auditJson(row.after)]);
  }
  async insertReceipt(row: PurchaseReceiptRow): Promise<void> {
    requireDomain(this.receiptKey === JSON.stringify([row.actorAccountId, row.requestKey]) && row.targetPurchaseId === this.loaded?.id, "TRANSACTION_SCOPE", "Receipt target mismatch");
    await this.query(`INSERT INTO naijue_erp.operation_receipt (id,actor_account_id,request_key,request_hash,action,target_type,target_id,status,result_data,completed_at)
      VALUES ($1,$2,$3,$4,$5,'PURCHASE',$6,$7,$8::jsonb,$9)`,
    [row.id, row.actorAccountId, row.requestKey, row.requestHash, row.action, row.targetPurchaseId, row.status, JSON.stringify(row.result), row.completedAt]);
  }
}

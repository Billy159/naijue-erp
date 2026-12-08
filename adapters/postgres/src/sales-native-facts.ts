import { historicalCustomerExclusionEnabled } from "./party-read-reader.ts";
import type { HistoricalCustomerExclusionCapability } from "./party-read-reader.ts";
import type { SalesDocument, SalesDraft, SalesLineRow } from "../../../packages/domain/src/documents.ts";
import type { EntityId, EntityKind } from "../../../packages/domain/src/values.ts";
import { entityId, minorAmount, version } from "../../../packages/domain/src/values.ts";
import { requireDomain } from "../../../packages/domain/src/errors.ts";
import { SALES_NATIVE_FACT_MAX_LINES, SALES_NATIVE_FACT_QUERY_BATCH_SIZE } from "../../../packages/application/src/sales-native-facts.ts";
import type { NativeSalesReferenceFacts, NativeSalesReferenceMode } from "../../../packages/application/src/sales-native-facts.ts";
import type { PgSalesResult } from "./sales-unit-of-work.ts";
import { booleanValue, moneyFromSql, stringValue } from "./codec.ts";

export type NativeSalesFactQuery = (sql: string, values?: unknown[]) => Promise<PgSalesResult>;
export interface NativeCatalogueCompletenessVerifier {
  assertComplete(context: { readonly productIds: readonly EntityId<"product">[]; readonly query: NativeSalesFactQuery }): Promise<void>;
}
const id = <K extends EntityKind>(kind: K, value: unknown): EntityId<K> => entityId(kind, stringValue(value));
const unique = <T extends string>(values: readonly T[]): T[] => [...new Set(values)].sort();
const label = (value: unknown): string => { const result = stringValue(value); requireDomain(result.trim().length > 0, "INVALID_DATABASE_VALUE", "Native snapshot label is missing"); return result; };
function amount(value: unknown) {
  if (value === null) return null; const result = moneyFromSql(value);
  requireDomain(result >= 0n, "INVALID_DATABASE_VALUE", "Native product price is negative"); return result;
}
import { DEFAULT_CUSTOMER_PRICE_TIER, isCustomerPriceTier } from "../../../packages/application/src/customer-pricing.ts";
import { CATALOGUE_PRICE_KEYS } from "../../../packages/application/src/catalogue-price-input.ts";
const PRICE_COLUMNS = CATALOGUE_PRICE_KEYS.map(field => `${field}::text`).join(", ");
function one(rows: readonly Record<string, unknown>[]): Record<string, unknown> {
  requireDomain(rows.length === 1, "SALES_REFERENCE_UNAVAILABLE", "Native sales reference is missing or ambiguous"); return rows[0]!;
}
function exactMap<K extends EntityKind>(kind: K, rows: readonly Record<string, unknown>[], wanted: readonly EntityId<K>[]): Map<EntityId<K>, Record<string, unknown>> {
  const result = new Map(rows.map(row => [id(kind, row.id), row]));
  requireDomain(rows.length === wanted.length && result.size === wanted.length && wanted.every(value => result.has(value)),
    "SALES_REFERENCE_UNAVAILABLE", "Native target fact set is incomplete or inconsistent"); return result;
}

/** Pure input checks are shared by cache hits and the original database loader.
 * Only reference primitives form the key; money/quantity/snapshot labels are
 * deliberately left to the original pure rules on every invocation. */
export function checkedNativeSalesFactInput(input: SalesDraft | SalesDocument, mode?: NativeSalesReferenceMode): { readonly document: SalesDraft | SalesDocument; readonly referenceKey: string } {
  const document = structuredClone(input), h = document.header;
  if ("version" in h) version(h.version);
  for (const line of document.lines) requireDomain(typeof line.isCurrent === "boolean", "INVALID_LINE", "Explicit current line flag required");
  const current = document.lines.filter(line => line.isCurrent);
  // Fact hydration is bounded independently of the demo's three editable payment
  // slots. Imported ordinary documents retain every original occurrence; shared
  // account/method references are deduplicated and locked in bounded batches.
  requireDomain(current.length > 0 && current.length <= SALES_NATIVE_FACT_MAX_LINES && document.settlements.length <= SALES_NATIVE_FACT_MAX_LINES,
    "NATIVE_SALES_FACTS_TOO_LARGE", "Native fact request exceeds the technical current-document bound");
  id("sales", h.id); if (h.hallId !== null || mode !== "RETAIN_HISTORICAL_UNKNOWN_HALL_SAVE") id("hall", h.hallId);
  id("warehouse", h.warehouseId); id("customer", h.customerId);
  if (h.salespersonId !== null) id("staff", h.salespersonId);
  const lineIds = new Set<string>();
  for (const line of current) {
    id("salesLine", line.id); id("sku", line.skuId);
    requireDomain(line.salesId === h.id && !lineIds.has(line.id), "TRANSACTION_SCOPE", "Native facts require unique owned actual sales lines");
    lineIds.add(line.id);
    if (line.snapshot.barcode !== null) stringValue(line.snapshot.barcode);
  }
  const settlementIds = new Set<string>();
  for (const row of document.settlements) {
    id("settlement", row.id); id("paymentAccount", row.paymentAccountId);
    if (row.paymentMethodId !== null) id("paymentMethod", row.paymentMethodId);
    requireDomain(row.salesId === h.id && !settlementIds.has(row.id), "TRANSACTION_SCOPE", "Native facts require unique owned settlements");
    settlementIds.add(row.id);
  }
  const ordered = (rows: unknown[][]): string[] => rows.map(row => JSON.stringify(row)).sort();
  return { document, referenceKey: JSON.stringify([h.id, "version" in h ? h.version : null, h.hallId, h.warehouseId, h.customerId, h.salespersonId,
    ordered(current.map(line => [line.id, line.salesId, line.skuId, line.isCurrent, line.snapshot.barcode])),
    ordered(document.settlements.map(row => [row.id, row.salesId, row.paymentAccountId, row.paymentMethodId]))]) };
}

/** Owned by one bound sales transaction. No pool, BEGIN/COMMIT, independent cache,
 * identity grant or document mutation. Every query is through its original client. */
export interface NativeSalesHistoricalCustomers { readonly target: object; readonly capability: HistoricalCustomerExclusionCapability }
export class PostgresNativeSalesFacts {
  private readonly query: NativeSalesFactQuery;
  private readonly excludeHistoricalCustomers: boolean;
  private readonly checkScope: (salesId: EntityId<"sales">) => void;
  private readonly retained: () => readonly Pick<SalesLineRow, "id" | "skuId" | "snapshot">[];
  private readonly verifier: NativeCatalogueCompletenessVerifier["assertComplete"] | undefined;
  private readonly getActorRole: (() => string | null) | undefined;
  constructor(query: NativeSalesFactQuery, checkScope: (salesId: EntityId<"sales">) => void,
    retained: () => readonly Pick<SalesLineRow, "id" | "skuId" | "snapshot">[], verifier?: NativeCatalogueCompletenessVerifier, historicalCustomers?: NativeSalesHistoricalCustomers, getActorRole?: () => string | null) {
    this.excludeHistoricalCustomers = historicalCustomers === undefined ? false : historicalCustomerExclusionEnabled(historicalCustomers.target, historicalCustomers.capability);
    this.query = query; this.checkScope = checkScope; this.retained = retained;
    this.verifier = verifier?.assertComplete.bind(verifier);
    this.getActorRole = getActorRole;
  }
  private async targets<K extends EntityKind>(kind: K, wanted: readonly EntityId<K>[], columns: string, table: string): Promise<Map<EntityId<K>, Record<string, unknown>>> {
    const rows: Record<string, unknown>[] = [];
    for (let start = 0; start < wanted.length; start += SALES_NATIVE_FACT_QUERY_BATCH_SIZE) {
      const batch = wanted.slice(start, start + SALES_NATIVE_FACT_QUERY_BATCH_SIZE);
      const result = await this.query(`/* native-sales-facts:${table} */ SELECT ${columns} FROM naijue_erp.${table}
        WHERE id = ANY($1::uuid[]) ORDER BY id FOR SHARE`, [[...batch]]);
      requireDomain(result.rows.length <= batch.length, "INVALID_DATABASE_VALUE", "Native fact query exceeded its target batch"); rows.push(...result.rows);
    }
    return exactMap(kind, rows, wanted);
  }
  async load(input: SalesDraft | SalesDocument, mode?: NativeSalesReferenceMode): Promise<NativeSalesReferenceFacts> {
    const { document } = checkedNativeSalesFactInput(input, mode); const h = document.header; this.checkScope(h.id);
    requireDomain(this.verifier, "NATIVE_CATALOGUE_FACTS_UNAVAILABLE", "A real validated product-input completeness verifier is required");
    const current = document.lines.filter(line => line.isCurrent);
    const schema = one((await this.query("/* native-sales-facts:schema */ SELECT EXISTS (SELECT 1 FROM naijue_erp.schema_migration WHERE version = 10) AS installed")).rows);
    requireDomain(schema.installed === true, "NATIVE_CATALOGUE_FACTS_UNAVAILABLE", "Current native sales schema including the original-method snapshot has not been installed");
    const hall = h.hallId === null ? null : one((await this.query("/* native-sales-facts:hall */ SELECT id, enabled, default_customer_id FROM naijue_erp.hall WHERE id = $1::uuid FOR SHARE", [h.hallId])).rows);
    const warehouse = one((await this.query("/* native-sales-facts:warehouse */ SELECT id, hall_id, enabled FROM naijue_erp.warehouse WHERE id = $1::uuid FOR SHARE", [h.warehouseId])).rows);
    const customer = one((await this.query(`/* native-sales-facts:customer */ SELECT id, enabled, price_tier, credit_limit::text AS credit_limit FROM naijue_erp.customer WHERE id = $1::uuid${this.excludeHistoricalCustomers ? " AND NOT naijue_erp.is_exact_historical_customer_only(customer.id)" : ""} FOR SHARE`, [h.customerId])).rows);
    const customerTier = customer.price_tier === undefined ? DEFAULT_CUSTOMER_PRICE_TIER : customer.price_tier;
    requireDomain(isCustomerPriceTier(customerTier), "INVALID_DATABASE_VALUE", "Invalid customer price_tier");
    const customerCreditLimit = customer.credit_limit === undefined || customer.credit_limit === null ? null : amount(customer.credit_limit);
    let existingBalance = amount("0.00")!;
    if (customerCreditLimit !== null) {
      // Early non-locking balance read for rich application-level CREDIT_LIMIT_EXCEEDED errors.
      // Authoritative serialized enforcement happens in the Postgres BEFORE UPDATE OF status trigger
      // AFTER inventory locks are acquired, keeping lock order identical across APPROVE and UNAPPROVE.
      const balanceRow = (await this.query(`/* native-sales-facts:credit-balance */ SELECT ROUND((
        COALESCE((SELECT SUM(op.net_receivable) FROM naijue_erp.finance_opening_party op WHERE op.party_kind = 'CUSTOMER' AND op.party_id = $1::uuid), 0)
        + COALESCE((SELECT SUM(sh.net_due - COALESCE((
            SELECT SUM(CASE ss.direction WHEN 'RECEIVE' THEN ss.amount ELSE -ss.amount END)
            FROM naijue_erp.sales_settlement ss WHERE ss.sales_id = sh.id
          ), 0)) FROM naijue_erp.sales_header sh
          WHERE sh.customer_id = $1::uuid AND sh.id <> $2::uuid AND sh.status = 'APPROVED'), 0)
        + COALESCE((SELECT SUM(
            CASE d.doc_kind
              WHEN 'PAYMENT' THEN (d.total_amount + d.discount_amount)
              WHEN 'RECEIPT' THEN -(d.total_amount + d.discount_amount)
              WHEN 'PARTY_ADJUST' THEN CASE WHEN d.adjust_direction IN ('RECEIVABLE_UP', 'PAYABLE_DOWN') THEN d.total_amount ELSE -d.total_amount END
              WHEN 'EXPENSE' THEN -(d.total_amount - COALESCE((SELECT SUM(fs.amount) FROM naijue_erp.finance_document_settlement fs WHERE fs.document_id = d.id), 0))
              ELSE 0
            END
          ) FROM naijue_erp.finance_document d
          WHERE d.status = 'APPROVED' AND d.party_kind = 'CUSTOMER' AND d.party_id = $1::uuid
            AND d.doc_kind IN ('PAYMENT', 'RECEIPT', 'PARTY_ADJUST', 'EXPENSE')), 0)
      )::numeric, 2)::text AS balance`, [h.customerId, h.id])).rows[0];
      const rawBalance = typeof balanceRow?.balance === "string" ? balanceRow.balance.trim() : "0.00";
      const balMatch = /^(-?)(0|[1-9]\d*)\.(\d{2})$/.exec(rawBalance);
      if (!balMatch) throw new Error("INVALID_CUSTOMER_BALANCE");
      const balMinor = BigInt(balMatch[2]!) * 100n + BigInt(balMatch[3]!);
      existingBalance = minorAmount((balMatch[1] === "-" ? -balMinor : balMinor).toString());
    }
    let salesperson: NativeSalesReferenceFacts["salesperson"] = null;
    if (h.salespersonId !== null) {
      const row = one((await this.query("/* native-sales-facts:staff */ SELECT id, employment_status FROM naijue_erp.staff WHERE id = $1::uuid FOR SHARE", [h.salespersonId])).rows);
      requireDomain(row.id === h.salespersonId, "INVALID_DATABASE_VALUE", "Mismatched native staff target");
      salesperson = Object.freeze({ id: id("staff", row.id), employmentStatus: stringValue(row.employment_status) });
    }
    const accountIds = unique(document.settlements.map(row => id("paymentAccount", row.paymentAccountId)));
    const accountRows = await this.targets("paymentAccount", accountIds, "id, payment_method_id, enabled", "payment_account");
    const methodIds = unique([...accountRows.values()].map(row => id("paymentMethod", row.payment_method_id)));
    const methods = await this.targets("paymentMethod", methodIds, "id, enabled", "payment_method");
    const skuIds = unique(current.map(row => row.skuId));
    // Discover only associations without row locks, then match maintenance's
    // global catalogue order: every product (stable ID), then every SKU.
    // The unlocked discovery is not a fact: revalidate it under both locks.
    const discoveredRows: Record<string, unknown>[] = [];
    for (let start = 0; start < skuIds.length; start += SALES_NATIVE_FACT_QUERY_BATCH_SIZE) {
      const batch = skuIds.slice(start, start + SALES_NATIVE_FACT_QUERY_BATCH_SIZE);
      const result = await this.query(`/* native-sales-facts:sku-products */ SELECT id, product_id FROM naijue_erp.sku
        WHERE id = ANY($1::uuid[]) ORDER BY id`, [[...batch]]);
      requireDomain(result.rows.length <= batch.length, "INVALID_DATABASE_VALUE", "Native association query exceeded its target batch");
      discoveredRows.push(...result.rows);
    }
    const discovered = exactMap("sku", discoveredRows, skuIds);
    const productIds = unique([...discovered.values()].map(row => id("product", row.product_id)));
    const products = await this.targets("product", productIds, `id, product_code, name, size_group_id, enabled, ${PRICE_COLUMNS}`, "product");
    const skuRows = await this.targets("sku", skuIds, "id, product_id, color_id, fit_id, size_id, enabled", "sku");
    for (const [skuId, row] of skuRows) requireDomain(row.product_id === discovered.get(skuId)!.product_id,
      "SALES_REFERENCE_UNAVAILABLE", "Native SKU association changed while obtaining catalogue locks");
    const colorIds = unique([...skuRows.values()].map(row => id("color", row.color_id)));
    const fitIds = unique([...skuRows.values()].map(row => id("fit", row.fit_id)));
    const sizeIds = unique([...skuRows.values()].map(row => id("size", row.size_id)));
    const colors = await this.targets("color", colorIds, "id, name, enabled", "color");
    const fits = await this.targets("fit", fitIds, "id, name, enabled", "fit");
    const sizes = await this.targets("size", sizeIds, "id, name", "size");
    const coordinates = unique([...skuRows.values()].map(row => JSON.stringify([id("sizeGroup", products.get(id("product", row.product_id))!.size_group_id), id("size", row.size_id)])));
    const membership = new Set<string>();
    for (let start = 0; start < coordinates.length; start += SALES_NATIVE_FACT_QUERY_BATCH_SIZE) {
      const batch = coordinates.slice(start, start + SALES_NATIVE_FACT_QUERY_BATCH_SIZE).map(value => JSON.parse(value) as [string, string]);
      const rows = (await this.query(`/* native-sales-facts:membership */ SELECT size_group_id, size_id FROM naijue_erp.size_group_member
        WHERE (size_group_id, size_id) IN (SELECT * FROM unnest($1::uuid[], $2::uuid[])) ORDER BY size_group_id, size_id FOR SHARE`,
        [batch.map(row => row[0]), batch.map(row => row[1])])).rows;
      requireDomain(rows.length <= batch.length, "INVALID_DATABASE_VALUE", "Membership facts exceeded bounded coordinate targets");
      for (const row of rows) {
        const key = JSON.stringify([id("sizeGroup", row.size_group_id), id("size", row.size_id)]);
        requireDomain(!membership.has(key) && coordinates.includes(key), "INVALID_DATABASE_VALUE", "Unexpected or repeated native membership target"); membership.add(key);
      }
    }
    requireDomain(membership.size === coordinates.length, "SKU_UNAVAILABLE", "Native SKU size is outside its product group");
    // Real verifier must query persisted creation/import evidence here, on this
    // original transaction. Schema version or nullable values alone are not proof.
    await this.verifier(Object.freeze({ productIds: Object.freeze([...productIds]), query: this.query })); this.checkScope(h.id);
    // Business rule: sales reference_price (and discount basis) always uses retail_price
    // so the UI column stays "参考零售价" for all customers; fall back to tier price only if retail_price is absent.
    const effectiveTier = this.getActorRole?.() === "SALESPERSON" ? DEFAULT_CUSTOMER_PRICE_TIER : customerTier;
    const productFacts = [...products].map(([productId, row]) => {
      for (const field of CATALOGUE_PRICE_KEYS) amount(row[field]);
      const retailPrice = amount(row.retail_price);
      const tierPrice = effectiveTier !== "retail_price" ? amount(row[effectiveTier]) : null;
      return Object.freeze({ id: productId, enabled: booleanValue(row.enabled), referencePrice: retailPrice ?? tierPrice, minimumPrice: amount(row.minimum_price) });
    });
    const rawCodes = unique(current.flatMap(line => line.snapshot.barcode === null ? [] : [stringValue(line.snapshot.barcode)]));
    const barcodes: NativeSalesReferenceFacts["barcodes"][number][] = [];
    for (let start = 0; start < rawCodes.length; start += SALES_NATIVE_FACT_QUERY_BATCH_SIZE) {
      const batch = rawCodes.slice(start, start + SALES_NATIVE_FACT_QUERY_BATCH_SIZE);
      const rows = (await this.query(`/* native-sales-facts:barcodes */ SELECT barcode, sku_id, enabled FROM naijue_erp.sku_barcode
        WHERE barcode = ANY($1::text[]) ORDER BY barcode COLLATE "C", id FOR SHARE`, [[...batch]])).rows;
      requireDomain(rows.length <= batch.length, "INVALID_DATABASE_VALUE", "Raw barcode query exceeded its exact targets");
      const seen = new Set<string>();
      for (const row of rows) { const raw = stringValue(row.barcode); requireDomain(batch.includes(raw) && !seen.has(raw), "INVALID_DATABASE_VALUE", "Unexpected or repeated raw barcode fact"); seen.add(raw);
        barcodes.push(Object.freeze({ raw, skuId: id("sku", row.sku_id), enabled: booleanValue(row.enabled) })); }
    }
    this.checkScope(h.id);
    requireDomain((hall?.id ?? null) === h.hallId && warehouse.id === h.warehouseId && customer.id === h.customerId,
      "INVALID_DATABASE_VALUE", "Mismatched native header reference targets");
    const rawRole = this.getActorRole?.();
    const actorRole = rawRole === "ADMIN" || rawRole === "WAREHOUSE" || rawRole === "SALESPERSON" ? rawRole : undefined;
    return Object.freeze({ salesId: h.id,
      ...(actorRole ? { actorRole } : {}),
      hall: hall === null ? null : Object.freeze({ id: id("hall", hall.id), enabled: booleanValue(hall.enabled), defaultCustomerId: hall.default_customer_id === null || hall.default_customer_id === undefined ? null : id("customer", hall.default_customer_id) }),
      warehouse: Object.freeze({ id: id("warehouse", warehouse.id), hallId: id("hall", warehouse.hall_id), enabled: booleanValue(warehouse.enabled) }),
      customer: Object.freeze({ id: id("customer", customer.id), enabled: booleanValue(customer.enabled), priceTier: customerTier, creditLimit: customerCreditLimit, existingBalance }), salesperson,
      paymentAccounts: Object.freeze([...accountRows].map(([accountId, row]) => { const methodId = id("paymentMethod", row.payment_method_id); return Object.freeze({ id: accountId,
        enabled: booleanValue(row.enabled), methodId, methodEnabled: booleanValue(methods.get(methodId)!.enabled) }); })),
      skus: Object.freeze([...skuRows].map(([skuId, row]) => { const productId = id("product", row.product_id), product = products.get(productId)!;
        const color = colors.get(id("color", row.color_id))!, fit = fits.get(id("fit", row.fit_id))!, size = sizes.get(id("size", row.size_id))!;
        return Object.freeze({ id: skuId, productId, enabled: booleanValue(row.enabled) && booleanValue(product.enabled) && booleanValue(color.enabled) && booleanValue(fit.enabled),
          snapshot: Object.freeze({ productCode: label(product.product_code), productName: label(product.name), colorName: label(color.name), fitName: label(fit.name), sizeName: label(size.name) }) }); })),
      products: Object.freeze(productFacts), barcodes: Object.freeze(barcodes),
      retainedLines: Object.freeze(this.retained().map(row => Object.freeze({ id: row.id, skuId: row.skuId, snapshot: Object.freeze({ ...row.snapshot }) })))
    });
  }
}

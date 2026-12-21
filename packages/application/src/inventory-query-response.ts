import { DomainError } from "../../domain/src/errors.ts";
import { sizeGroupLabelRank } from "../../domain/src/size-group-order.ts";
import { Buffer } from "node:buffer";
import type { InventoryCandidatePage, InventoryCandidateQuery, InventoryQuery, InventoryQueryCandidate, InventoryQueryColorFit, InventoryQueryPage, InventoryPageRows, InventoryFilterTotal, InventoryQueryProduct, InventoryQueryRow, InventoryReadScope, InventoryReadSnapshot, InventorySelection, InventoryStockCell, InventoryStockTotal, InventoryOutputFrame, InventoryOutputSummary } from "./inventory-query-contracts.ts";
import { equalTotal, exactInteger, idValue, numberValue, record, rejectInventoryResponse as reject, stockTotal, sumTotals, textValue, yearValue } from "./inventory-query-validation.ts";
import type { EntityKind } from "../../domain/src/values.ts";
import { INVENTORY_BARCODE_MAX_CHARS, INVENTORY_MATRIX_CHUNK_MAX_UNITS, INVENTORY_PRODUCT_MAX_SIZES, INVENTORY_PRODUCT_MAX_VARIANTS, INVENTORY_TEXT_MAX_CHARS } from "./inventory-query-contracts.ts";

const ABSENT_CELL: InventoryStockCell = Object.freeze({ state: "known", skuId: null, quantity: "0" });
const ZERO_TOTAL: InventoryStockTotal = Object.freeze({ knownQuantity: "0", completeness: "complete", unknownCells: 0 });
function compareUtf8(a: string, b: string): number {
  if (a === b) return 0;
  for (let i = 0; i < a.length; i++) if (a.charCodeAt(i) >= 0x80) return Buffer.compare(Buffer.from(a), Buffer.from(b));
  for (let i = 0; i < b.length; i++) if (b.charCodeAt(i) >= 0x80) return Buffer.compare(Buffer.from(a), Buffer.from(b));
  return a < b ? -1 : 1;
}
function list(value: unknown, max: number): unknown[] { if (!Array.isArray(value) || value.length > max) reject(); return value; }
function selection(kind: EntityKind, value: unknown): InventorySelection { const row = record(value, ["id", "label"], [], reject); return Object.freeze({ id: idValue(kind, row.id, reject), label: textValue(row.label, reject) }); }
function cachedSelection(cache: Map<string, InventorySelection>, kind: EntityKind, value: unknown): InventorySelection {
  if (!value || typeof value !== "object" || Array.isArray(value) || Object.getPrototypeOf(value) !== Object.prototype) reject();
  const row = value as Record<string, unknown>, keys = Object.keys(row);
  if (keys.length !== 2 || !Object.hasOwn(row, "id") || !Object.hasOwn(row, "label")) return selection(kind, value);
  if (typeof row.id === "string" && typeof row.label === "string") { const c = cache.get(row.id); if (c !== undefined && c.label === row.label) return c; }
  const checked = Object.freeze({ id: idValue(kind, row.id, reject), label: textValue(row.label, reject) }); if (!cache.has(checked.id)) cache.set(checked.id, checked); return checked;
}
function cachedId(cache: Map<string, string>, kind: EntityKind, value: unknown): string {
  if (typeof value === "string") { const c = cache.get(value); if (c !== undefined) return c; }
  const checked = idValue(kind, value, reject); cache.set(checked, checked); return checked;
}
function selectionList(kind: EntityKind, value: unknown, cache?: Map<string, InventorySelection>): readonly InventorySelection[] {
  const items = list(value, INVENTORY_PRODUCT_MAX_SIZES), result: InventorySelection[] = new Array(items.length), seen = new Set<string>();
  for (let i = 0; i < items.length; i++) { const item = cache ? cachedSelection(cache, kind, items[i]) : selection(kind, items[i]); if (seen.has(item.id)) reject(); seen.add(item.id); result[i] = item; }
  return Object.freeze(result);
}
function sizeRecord(value: unknown, sizeIds: readonly string[], sizeIdSet: ReadonlySet<string>): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value) || Object.getPrototypeOf(value) !== Object.prototype) reject();
  const row = value as Record<string, unknown>, keys = Object.keys(row);
  if (keys.length > sizeIds.length) reject();
  for (let i = 0; i < sizeIds.length; i++) if (!Object.hasOwn(row, sizeIds[i]!)) reject();
  if (keys.length !== sizeIds.length) for (let i = 0; i < keys.length; i++) if (!sizeIdSet.has(keys[i]!)) reject();
  return row;
}
function fastStockTotal(value: unknown): InventoryStockTotal {
  if (!value || typeof value !== "object" || Array.isArray(value) || Object.getPrototypeOf(value) !== Object.prototype) reject();
  const row = value as Record<string, unknown>;
  if (Object.keys(row).length === 3 && Object.hasOwn(row, "knownQuantity") && Object.hasOwn(row, "completeness") && Object.hasOwn(row, "unknownCells") && row.knownQuantity === "0" && row.unknownCells === 0 && row.completeness === "complete") return ZERO_TOTAL;
  return stockTotal(value);
}
function totalsBySize(value: unknown, sizeIds: readonly string[], sizeIdSet: ReadonlySet<string>): Readonly<Record<string, InventoryStockTotal>> {
  const row = sizeRecord(value, sizeIds, sizeIdSet), out: Record<string, InventoryStockTotal> = {};
  for (let i = 0; i < sizeIds.length; i++) { const sid = sizeIds[i]!; out[sid] = fastStockTotal(row[sid]); }
  return Object.freeze(out);
}
function checkedTotal(total: InventoryStockTotal, sum: bigint, unknownCells = 0): InventoryStockTotal {
  if (sum === 0n && unknownCells === 0) { if (total.knownQuantity !== "0" || total.unknownCells !== 0 || total.completeness !== "complete") reject(); return total; }
  if (total.unknownCells !== unknownCells || total.completeness !== (unknownCells === 0 ? "complete" : "incomplete") || total.knownQuantity !== sum.toString()) reject();
  return total;
}
function cell(value: unknown, budget: MatrixBudget): InventoryStockCell {
  if (!value || typeof value !== "object" || Array.isArray(value) || Object.getPrototypeOf(value) !== Object.prototype) reject();
  const row = value as Record<string, unknown>, keys = Object.keys(row);
  if (row.state === "known") {
    if (keys.length !== 3 || !Object.hasOwn(row, "skuId") || !Object.hasOwn(row, "quantity")) { record(value, ["state", "skuId", "quantity"], [], reject); }
    if (row.skuId === null) { if (row.quantity !== "0") reject(); return ABSENT_CELL; }
    if (row.quantity !== "0") exactInteger(row.quantity, true);
    return Object.freeze({ state: "known", skuId: cachedId(budget.skuIds, "sku", row.skuId), quantity: row.quantity as string });
  }
  if (row.state === "unknown") {
    if (keys.length !== 2 || !Object.hasOwn(row, "skuId")) { record(value, ["state", "skuId"], [], reject); }
    return Object.freeze({ state: "unknown", skuId: cachedId(budget.skuIds, "sku", row.skuId) });
  }
  reject();
}
interface MatrixBudget { units: number; readonly skuCoordinates: Map<string, string>; readonly skuIds: Map<string, string>; readonly sizeCache: Map<string, InventorySelection>; readonly colorCache: Map<string, InventorySelection>; readonly fitCache: Map<string, InventorySelection>; readonly scopeWarehouseIndex: Map<string, { readonly index: number; readonly label: string; readonly selection: InventorySelection }>; }
function createBudget(scope: InventoryReadScope): MatrixBudget {
  return { units: 0, skuCoordinates: new Map(), skuIds: new Map(), sizeCache: new Map(), colorCache: new Map(), fitCache: new Map(), scopeWarehouseIndex: new Map(scope.warehouses.map((w, i) => [w.id, { index: i, label: w.label, selection: Object.freeze({ id: w.id, label: w.label }) }] as const)) };
}
function spend(budget: MatrixBudget, units: number): void { budget.units += units; if (budget.units > INVENTORY_MATRIX_CHUNK_MAX_UNITS) reject(); }
function product(value: unknown, scope: InventoryReadScope, query: InventoryQuery, budget: MatrixBudget, activeLabels?: readonly string[]): InventoryQueryProduct {
  const row = record(value, ["id", "code", "name", "categoryLabel", "supplierLabel", "seasonLabel", "sizeGroup", "sizes", "colorFits", "sizeTotals", "total"], ["systemCode", "retailPrice"], reject);
  const systemCode = Object.hasOwn(row, "systemCode") ? (row.systemCode === null ? null : typeof row.systemCode === "string" && row.systemCode.length <= INVENTORY_TEXT_MAX_CHARS && !row.systemCode.includes("\u0000") ? row.systemCode : reject()) : undefined;
  const retailPrice = Object.hasOwn(row, "retailPrice") ? (row.retailPrice === null ? null : textValue(row.retailPrice, reject, false, 64)) : undefined;
  spend(budget, 1); const id = idValue("product", row.id, reject); if (query.filter.productIds.length && !query.filter.productIds.includes(id)) reject();
  const sizes = selectionList("size", row.sizes, budget.sizeCache); if (sizes.length === 0) reject(); spend(budget, sizes.length);
  const sizeIds = sizes.map(size => size.id), sizeIdSet = new Set(sizeIds), productSizeSums = sizeIds.map(() => 0n), productSizeUnknown = sizeIds.map(() => 0); let productSum = 0n, productUnknown = 0;
  const variants = new Set<string>(), scopeWarehouseIndex = budget.scopeWarehouseIndex, colorWarehouseOrder = new Map<string, readonly string[]>();
  const colorFits = list(row.colorFits, INVENTORY_PRODUCT_MAX_VARIANTS).map(item => {
    spend(budget, 1); const group = record(item, ["color", "fit", "rows", "sizeTotals", "total"], ["skus"], reject);
    const color = cachedSelection(budget.colorCache, "color", group.color), fit = cachedSelection(budget.fitCache, "fit", group.fit);
    if (query.filter.fitIds.length && !query.filter.fitIds.some(id => id === fit.id)) reject();
    if (query.filter.colorIds?.length && !query.filter.colorIds.some(id => id === color.id)) reject();
    const variant = `${id}:${color.id}:${fit.id}`; if (variants.has(variant)) reject(); variants.add(variant);
    const warehouses = list(group.rows, scope.warehouses.length), coordinates = new Map<string, string>();
    const variantSizeSums = sizeIds.map(() => 0n), variantSizeUnknown = sizeIds.map(() => 0); let variantSum = 0n, variantUnknown = 0, lastWarehouseIndex = -1, lastLabelIndex = -1;
    const rowWarehouseIds: string[] = [];
    const rows = warehouses.map((item): InventoryQueryRow => {
      const row = record(item, ["warehouse", "cells", "total"], [], reject), whObj = record(row.warehouse, ["id", "label"], [], reject);
      const authorized = typeof whObj.id === "string" ? scopeWarehouseIndex.get(whObj.id) : undefined;
      if (!authorized || authorized.index <= lastWarehouseIndex || whObj.label !== authorized.label) reject();
      const warehouse = authorized.selection; lastWarehouseIndex = authorized.index;
      if (activeLabels) { let n = lastLabelIndex + 1; while (n < activeLabels.length && activeLabels[n] !== warehouse.label) n++; if (n >= activeLabels.length) reject(); lastLabelIndex = n; }
      rowWarehouseIds.push(warehouse.id);
      const rawCells = sizeRecord(row.cells, sizeIds, sizeIdSet); spend(budget, 1 + sizes.length);
      const cells: Record<string, InventoryStockCell> = {}; let rowSum = 0n, rowUnknown = 0;
      for (let sizeIndex = 0; sizeIndex < sizes.length; sizeIndex++) {
        const sid = sizeIds[sizeIndex]!, value = cell(rawCells[sid], budget), identity = value.skuId ?? "absent", coordinate = `${variant}:${sid}`;
        const prevCoord = coordinates.get(sid); if (prevCoord !== undefined) { if (prevCoord !== identity) reject(); } else coordinates.set(sid, identity);
        if (value.skuId !== null) { const previous = budget.skuCoordinates.get(value.skuId); if (previous !== undefined && previous !== coordinate) reject(); budget.skuCoordinates.set(value.skuId, coordinate); }
        if (value.state === "unknown") { rowUnknown++; variantSizeUnknown[sizeIndex] = variantSizeUnknown[sizeIndex]! + 1; }
        else if (value.quantity !== "0") { const exact = BigInt(value.quantity); rowSum += exact; variantSizeSums[sizeIndex] = variantSizeSums[sizeIndex]! + exact; }
        cells[sid] = value;
      }
      const total = checkedTotal(fastStockTotal(row.total), rowSum, rowUnknown); variantSum += rowSum; variantUnknown += rowUnknown;
      return Object.freeze({ warehouse, cells: Object.freeze(cells), total });
    });
    const prevColorWarehouses = colorWarehouseOrder.get(color.id);
    if (prevColorWarehouses) { if (prevColorWarehouses.length !== rowWarehouseIds.length || prevColorWarehouses.some((wid, idx) => wid !== rowWarehouseIds[idx])) reject(); }
    else colorWarehouseOrder.set(color.id, rowWarehouseIds);
    let skus: readonly { readonly sizeId: string; readonly skuId: string; readonly mainBarcode?: string | null }[] | undefined;
    if (Object.hasOwn(group, "skus")) {
      const seenSkuSizes = new Set<string>();
      skus = Object.freeze(list(group.skus, sizes.length).map(entry => {
        const pair = record(entry, ["sizeId", "skuId"], ["mainBarcode"], reject);
        const sizeId = typeof pair.sizeId === "string" && sizeIdSet.has(pair.sizeId) ? pair.sizeId : idValue("size", pair.sizeId, reject);
        const skuId = cachedId(budget.skuIds, "sku", pair.skuId);
        const mainBarcode = Object.hasOwn(pair, "mainBarcode") ? (pair.mainBarcode === null ? null : typeof pair.mainBarcode === "string" && pair.mainBarcode.length > 0 && pair.mainBarcode.length <= INVENTORY_BARCODE_MAX_CHARS && !pair.mainBarcode.includes("\u0000") ? pair.mainBarcode : reject()) : undefined;
        if (!sizeIdSet.has(sizeId) || seenSkuSizes.has(sizeId)) reject(); seenSkuSizes.add(sizeId);
        const coordinate = `${variant}:${sizeId}`; if (coordinates.has(sizeId) && coordinates.get(sizeId) !== skuId) reject();
        const previous = budget.skuCoordinates.get(skuId); if (previous !== undefined && previous !== coordinate) reject(); budget.skuCoordinates.set(skuId, coordinate);
        return Object.freeze({ sizeId, skuId, ...(mainBarcode !== undefined ? { mainBarcode } : {}) });
      }));
    }
    const sizeTotals = totalsBySize(group.sizeTotals, sizeIds, sizeIdSet);
    for (let index = 0; index < sizeIds.length; index++) { const sizeId = sizeIds[index]!; checkedTotal(sizeTotals[sizeId]!, variantSizeSums[index]!, variantSizeUnknown[index]!); productSizeSums[index] = productSizeSums[index]! + variantSizeSums[index]!; productSizeUnknown[index] = productSizeUnknown[index]! + variantSizeUnknown[index]!; }
    const total = checkedTotal(fastStockTotal(group.total), variantSum, variantUnknown); productSum += variantSum; productUnknown += variantUnknown;
    return Object.freeze({ color, fit, rows: Object.freeze(rows), sizeTotals, total, ...(skus ? { skus } : {}) }) satisfies InventoryQueryColorFit;
  });
  const sizeTotals = totalsBySize(row.sizeTotals, sizeIds, sizeIdSet);
  for (let index = 0; index < sizeIds.length; index++) checkedTotal(sizeTotals[sizeIds[index]!]!, productSizeSums[index]!, productSizeUnknown[index]!);
  const total = checkedTotal(fastStockTotal(row.total), productSum, productUnknown);
  return Object.freeze({ id, code: textValue(row.code, reject), name: textValue(row.name, reject), categoryLabel: textValue(row.categoryLabel, reject, true), supplierLabel: scope.hideSupplier ? "" : textValue(row.supplierLabel, reject, true), seasonLabel: textValue(row.seasonLabel, reject, true), ...(systemCode !== undefined ? { systemCode } : {}), ...(retailPrice !== undefined ? { retailPrice } : {}), sizeGroup: selection("sizeGroup", row.sizeGroup), sizes, colorFits: Object.freeze(colorFits), sizeTotals, total });
}
function envelope(value: unknown): { row: Record<string, unknown>; readReference: string; readiness: "ready" } {
  const row = record(value, ["readReference", "readiness", "data"], [], reject), readReference = textValue(row.readReference, reject, false, 200);
  if (!/^[A-Za-z0-9._:-]{1,200}$/.test(readReference) || (row.readiness !== "ready" && row.readiness !== "incomplete")) reject();
  if (row.readiness !== "ready") throw new DomainError("INVENTORY_NOT_READY", "Complete inventory scope is not ready for publication");
  return { row, readReference, readiness: "ready" };
}
function pageLength(total: number, page: number, size: number): number { return Math.min(size, Math.max(0, total - (page - 1) * size)); }
function orderedScopeLabels(labels: readonly string[], scope: InventoryReadScope): void { let i = 0; for (const l of labels) { while (i < scope.warehouses.length && scope.warehouses[i]!.label !== l) i++; if (i >= scope.warehouses.length) reject(); i++; } }
export function checkedInventorySnapshot(value: unknown, query: InventoryQuery, scope: InventoryReadScope): InventoryReadSnapshot<InventoryQueryPage>;
export function checkedInventorySnapshot(value: unknown, query: InventoryQuery, scope: InventoryReadScope, rowsOnly: true): InventoryReadSnapshot<InventoryPageRows>;
export function checkedInventorySnapshot(value: unknown, query: InventoryQuery, scope: InventoryReadScope, rowsOnly = false): InventoryReadSnapshot<InventoryPageRows> {
  const { row: envelopeRow, readReference, readiness } = envelope(value);
  const row = record(envelopeRow.data, ["page", "pageSize", "exactTotalProducts", "products", "warehouseLabels", "readReference", ...(rowsOnly ? [] : ["allMatchesTotal"])], rowsOnly ? ["allMatchesTotal"] : [], reject);
  if (row.page !== query.page || row.pageSize !== query.pageSize || row.readReference !== readReference) reject();
  const exactTotalProducts = numberValue(row.exactTotalProducts, 0, reject);
  if (query.filter.productIds.length && exactTotalProducts > query.filter.productIds.length) reject();
  const warehouseLabels = list(row.warehouseLabels, scope.warehouses.length).map(label => textValue(label, reject)); orderedScopeLabels(warehouseLabels, scope);
  const budget = createBudget(scope), products = list(row.products, query.pageSize).map(value => product(value, scope, query, budget, warehouseLabels));
  if (products.length !== pageLength(exactTotalProducts, query.page, query.pageSize) || new Set(products.map(row => row.id)).size !== products.length) reject();
  for (let i = 1; i < products.length; i++) {
    const previous = products[i - 1]!, current = products[i]!;
    const groupOrder = sizeGroupLabelRank(previous.sizeGroup.label) - sizeGroupLabelRank(current.sizeGroup.label);
    const codeOrder = groupOrder === 0 ? compareUtf8(previous.code, current.code) : groupOrder;
    if (codeOrder > 0 || (codeOrder === 0 && previous.id >= current.id)) reject();
  }
  const page = { page: query.page, pageSize: query.pageSize, exactTotalProducts, products: Object.freeze(products), warehouseLabels: Object.freeze(warehouseLabels), readReference };
  if (rowsOnly && !Object.hasOwn(row, "allMatchesTotal")) return Object.freeze({ readReference, readiness, data: Object.freeze(page) });
  const allMatchesTotal = stockTotal(row.allMatchesTotal), pageTotal = sumTotals(products.map(row => row.total));
  if (exactTotalProducts === 0 || products.length === exactTotalProducts) equalTotal(allMatchesTotal, pageTotal);
  return Object.freeze({ readReference, readiness, data: Object.freeze({ ...page, allMatchesTotal }) });
}
export function checkedInventoryTotalSnapshot(value: unknown): InventoryReadSnapshot<InventoryFilterTotal> {
  const { row, readReference, readiness } = envelope(value), data = record(row.data, ["allMatchesTotal"], [], reject);
  return Object.freeze({ readReference, readiness, data: Object.freeze({ allMatchesTotal: stockTotal(data.allMatchesTotal) }) });
}
export async function* checkedInventoryOutputFrames(values: AsyncIterable<unknown>, query: InventoryQuery, scope: InventoryReadScope): AsyncIterable<InventoryOutputFrame> {
  let summary: InventoryOutputSummary | undefined, completion: Extract<InventoryOutputFrame, { kind: "complete" }> | undefined, completed = false, count = 0, sum = 0n, unknown = 0, previous: { groupRank: number; code: string; id: string } | undefined;
  const ids = new Set<string>(), budget = createBudget(scope);
  for await (const value of values) {
    if (completed) reject();
    const kind = record(value, ["kind"], ["readReference", "exactTotalProducts", "warehouseLabels", "allMatchesTotal", "product", "emittedProducts"], reject).kind;
    if (!summary) {
      const row = record(value, ["kind", "readReference", "exactTotalProducts", "warehouseLabels", "allMatchesTotal"], [], reject), reference = textValue(row.readReference, reject, false, 200);
      if (kind !== "summary" || !/^[A-Za-z0-9._:-]{1,200}$/.test(reference)) reject();
      const exactTotalProducts = numberValue(row.exactTotalProducts, 0, reject); if (query.filter.productIds.length && exactTotalProducts > query.filter.productIds.length) reject();
      const labels = list(row.warehouseLabels, scope.warehouses.length).map(v => textValue(v, reject)); orderedScopeLabels(labels, scope);
      summary = Object.freeze({ kind: "summary", readReference: reference, exactTotalProducts, warehouseLabels: Object.freeze(labels), allMatchesTotal: stockTotal(row.allMatchesTotal) });
      yield summary; continue;
    }
    if (kind === "product") {
      const row = record(value, ["kind", "product"], [], reject); if (count % 100 === 0) budget.units = 0;
      const current = product(row.product, scope, query, budget, summary.warehouseLabels); if (ids.has(current.id) || ++count > summary.exactTotalProducts) reject(); ids.add(current.id);
      const currentGroupRank = sizeGroupLabelRank(current.sizeGroup.label);
      if (previous) {
        const groupOrder = previous.groupRank - currentGroupRank;
        const order = groupOrder === 0 ? compareUtf8(previous.code, current.code) : groupOrder;
        if (order > 0 || order === 0 && previous.id >= current.id) reject();
      }
      previous = { groupRank: currentGroupRank, code: current.code, id: current.id }; sum += BigInt(current.total.knownQuantity); unknown += current.total.unknownCells; if (!Number.isSafeInteger(unknown)) reject(); yield Object.freeze({ kind: "product", product: current }); continue;
    }
    const row = record(value, ["kind", "readReference", "exactTotalProducts", "emittedProducts", "allMatchesTotal"], [], reject);
    if (kind !== "complete" || row.readReference !== summary.readReference || row.exactTotalProducts !== summary.exactTotalProducts || row.emittedProducts !== count || count !== summary.exactTotalProducts || sum.toString() !== summary.allMatchesTotal.knownQuantity || unknown !== summary.allMatchesTotal.unknownCells) reject();
    equalTotal(stockTotal(row.allMatchesTotal), summary.allMatchesTotal); completed = true;
    completion = Object.freeze({ kind: "complete", readReference: summary.readReference, exactTotalProducts: count, emittedProducts: count, allMatchesTotal: summary.allMatchesTotal });
  }
  if (!summary || !completion) reject(); yield completion;
}
export function checkedCandidateSnapshot(value: unknown, query: InventoryCandidateQuery, scope: InventoryReadScope): InventoryReadSnapshot<InventoryCandidatePage> {
  const { row: envelopeRow, readReference, readiness } = envelope(value), row = record(envelopeRow.data, ["items", "exactTotal", "page"], [], reject);
  if (row.page !== query.page) reject(); const exactTotal = numberValue(row.exactTotal, 0, reject);
  const items = list(row.items, 20).map((item): InventoryQueryCandidate => {
    const required = query.kind === "product" ? ["id", "label", "code", "name"] : query.kind === "category" ? ["id", "label", "parentId", "depth"] : ["id", "label"];
    const candidate = record(item, required, query.kind === "category" ? ["disabled", "parentLabel"] : ["disabled"], reject);
    const id = query.kind === "year" ? yearValue(candidate.id, reject) : idValue(query.kind, candidate.id, reject), label = textValue(candidate.label, reject);
    if (query.kind === "warehouse" && !scope.warehouses.some(warehouse => warehouse.id === id && warehouse.label === label)) reject();
    if (Object.hasOwn(candidate, "disabled") && typeof candidate.disabled !== "boolean") reject();
    if (query.kind === "category") {
      if (candidate.depth !== 0 && candidate.depth !== 1) reject();
      const parentId = candidate.parentId === null ? null : idValue("category", candidate.parentId, reject);
      if (parentId === id || (parentId === null) !== (candidate.depth === 0) || Object.hasOwn(candidate, "parentLabel") !== (parentId !== null)) reject();
    }
    return Object.freeze({ id, label, ...(query.kind === "product" ? { code: textValue(candidate.code, reject), name: textValue(candidate.name, reject) } : {}), ...(query.kind === "category" ? { parentId: candidate.parentId === null ? null : idValue("category", candidate.parentId, reject) } : {}), ...(Object.hasOwn(candidate, "disabled") ? { disabled: candidate.disabled as boolean } : {}), ...(Object.hasOwn(candidate, "parentLabel") ? { parentLabel: textValue(candidate.parentLabel, reject) } : {}), ...(Object.hasOwn(candidate, "depth") ? { depth: candidate.depth as 0 | 1 } : {}) });
  });
  if (items.length !== pageLength(exactTotal, query.page, 20) || new Set(items.map(item => item.id)).size !== items.length || (query.kind === "warehouse" && exactTotal > scope.warehouses.length)) reject();
  return Object.freeze({ readReference, readiness, data: Object.freeze({ items: Object.freeze(items), exactTotal, page: query.page }) });
}

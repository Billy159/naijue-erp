import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { parseInventoryCandidateQuery } from "../packages/application/src/inventory-query-validation.ts";
import { parsePurchaseListQuery, parsePurchaseTotalsQuery } from "../packages/application/src/purchase-service.ts";
import { parseTransferListQuery } from "../packages/application/src/transfer-query-validation.ts";
import { parseSalesListQuery } from "../packages/application/src/sales-query-validation.ts";
import { parseOrdinarySalesTotalsQuery, parseOrdinaryTransferTotalsQuery } from "../packages/application/src/ordinary-document-query.ts";
import { emptyPurchaseFilter } from "../apps/web/src/purchases/contracts.ts";
import { emptyTransferFilter } from "../apps/web/src/transfers/contracts.ts";
import { transferParameters } from "../apps/web/src/transfers/model.ts";
import { emptySalesFilter } from "../apps/web/src/sales/contracts.ts";
import { salesParameters } from "../apps/web/src/sales/model.ts";

const PRODUCT_A = "11111111-1111-4111-8111-111111111111";
const PRODUCT_B = "22222222-2222-4222-8222-222222222222";
const REV = "a".repeat(64);

test("purchase, transfer, and sales list/totals queries accept valid productIds and reject invalid ones", () => {
  const purchase = parsePurchaseListQuery({ filter: { productIds: [PRODUCT_A, PRODUCT_B] }, page: 1, pageSize: 20 });
  assert.deepEqual(purchase.filter.productIds, [PRODUCT_A, PRODUCT_B]);
  const purchaseTotals = parsePurchaseTotalsQuery({ filter: { productIds: [PRODUCT_A] } });
  assert.deepEqual(purchaseTotals.filter.productIds, [PRODUCT_A]);
  assert.throws(() => parsePurchaseListQuery({ filter: { productIds: ["not-a-uuid"] }, page: 1, pageSize: 20 }));

  const baseTransferFilter = { startDate: null, endDate: null, statuses: [], fromWarehouseIds: [], toWarehouseIds: [], number: null };
  const transferWithProducts = parseTransferListQuery({ filter: { ...baseTransferFilter, productIds: [PRODUCT_A] }, page: 1, pageSize: 20 });
  assert.deepEqual(transferWithProducts.filter.productIds, [PRODUCT_A]);
  const transferTotals = parseOrdinaryTransferTotalsQuery({ filter: { ...baseTransferFilter, productIds: [PRODUCT_A] }, expectedRevision: REV });
  assert.deepEqual(transferTotals.filter.productIds, [PRODUCT_A]);
  assert.throws(() => parseTransferListQuery({ filter: { ...baseTransferFilter, productIds: [PRODUCT_A, PRODUCT_A] }, page: 1, pageSize: 20 }));
  assert.throws(() => parseTransferListQuery({ filter: { ...baseTransferFilter, productIds: ["bad"] }, page: 1, pageSize: 20 }));

  const baseSalesFilter = { startDate: null, endDate: null, statuses: [], businessTypes: [], hallIds: [], salespersonIds: [], customerIds: [], warehouseIds: [], number: null };
  const salesWithProducts = parseSalesListQuery({ filter: { ...baseSalesFilter, productIds: [PRODUCT_A, PRODUCT_B] }, page: 1, pageSize: 20 });
  assert.deepEqual(salesWithProducts.filter.productIds, [PRODUCT_A, PRODUCT_B]);
  const salesTotals = parseOrdinarySalesTotalsQuery({ filter: { ...baseSalesFilter, productIds: [PRODUCT_B] }, expectedRevision: REV });
  assert.deepEqual(salesTotals.filter.productIds, [PRODUCT_B]);
  assert.throws(() => parseSalesListQuery({ filter: { ...baseSalesFilter, productIds: ["bad"] }, page: 1, pageSize: 20 }));
});

test("frontend document filter drafts include products and serialize to productIds", () => {
  assert.deepEqual(emptyPurchaseFilter().products, []);
  const transferDraft = { ...emptyTransferFilter(), products: [{ id: PRODUCT_A, label: "026MS2133001" }] };
  assert.deepEqual(transferParameters(transferDraft, 20).filter.productIds, [PRODUCT_A]);

  const salesDraft = { ...emptySalesFilter(), products: [{ id: PRODUCT_A, label: "026MS2133001" }, { id: PRODUCT_B, label: "663ER5598351" }] };
  assert.deepEqual(salesParameters(salesDraft, 20).filter.productIds, [PRODUCT_A, PRODUCT_B]);
});

test("stocktake navigation and route access are hidden for all roles", () => {
  const html = readFileSync(new URL("../apps/web/src/app/runtime.html", import.meta.url), "utf8");
  assert.match(html, /data-route="stocktake"\s+hidden/);

  const host = readFileSync(new URL("../apps/web/src/app/runtime/common/runtime-host.tsx", import.meta.url), "utf8");
  assert.match(host, /if\s*\(base === 'stocktake' \|\| base\.startsWith\('stocktake\/'\)\)\s*return false;/);
});

test("inventory product candidate query accepts includeDisabled for product kind only", () => {
  const allowed = parseInventoryCandidateQuery({ kind: "product", search: "026", page: 1, pageSize: 20, selectedIds: [], categoryIds: [], includeDisabled: true });
  assert.equal(allowed.includeDisabled, true);
  assert.throws(() => parseInventoryCandidateQuery({ kind: "warehouse", search: "", page: 1, pageSize: 20, selectedIds: [], categoryIds: [], includeDisabled: true }));
});

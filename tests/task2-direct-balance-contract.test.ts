import assert from "node:assert/strict";
import test from "node:test";
import { checkedInventorySnapshot } from "../packages/application/src/inventory-query-response.ts";
import { parseInventoryQuery } from "../packages/application/src/inventory-query-validation.ts";
import { inventoryResponse } from "../apps/web/src/transport/response-validation.ts";
import { projectInventoryColors } from "../apps/web/src/inventory/display-projection.ts";
import { yintaiProductRows } from "../apps/web/src/inventory/yintai-workbook.ts";
import { inventoryId, inventoryParameters, inventoryScope } from "./support/synthetic-inventory-query.ts";

const prodId = inventoryId("product", 2001);
const groupId = inventoryId("sizeGroup", 2002);
const sizeS = { id: inventoryId("size", 2003), label: "165/S" };
const sizeM = { id: inventoryId("size", 2004), label: "170/M" };
const sizeL = { id: inventoryId("size", 2005), label: "175/L" };
const colorBlue = { id: inventoryId("color", 2006), label: "深藏青" };
const fitA = { id: inventoryId("fit", 2007), label: "A版" };
const fitB = { id: inventoryId("fit", 2008), label: "B版" };
const skuAS = inventoryId("sku", 2009);
const skuAM = inventoryId("sku", 2010);
const skuAL = inventoryId("sku", 2011);
const skuBS = inventoryId("sku", 2012);
const skuBM = inventoryId("sku", 2013);
const skuBL = inventoryId("sku", 2014);

const twoWarehouseScope = {
  ...inventoryScope,
  warehouses: [
    ...inventoryScope.warehouses,
    { id: inventoryId("warehouse", 2999), hallId: inventoryScope.hallIds[0]!, label: "全零省略仓" },
  ],
};

function makeCompactSnapshot() {
  const wh0 = twoWarehouseScope.warehouses[0]!;
  // wh1 is all-zero across all fits -> omitted from rows!
  // wh0 has A: S=+2, M=0, L=0; B: S=-2, M=0, L=0 (cross-fit offsetting 0 warehouse!)
  const pageData = {
    page: 1 as const,
    pageSize: 100 as const,
    exactTotalProducts: 1,
    warehouseLabels: twoWarehouseScope.warehouses.map(w => w.label),
    allMatchesTotal: { knownQuantity: "0", completeness: "complete" as const, unknownCells: 0 },
    readReference: "inventory:task2-test-ref",
    products: [{
      id: prodId,
      code: "510XF5395661",
      name: "精纺羊毛西服",
      categoryLabel: "西服",
      supplierLabel: "测试供应商",
      seasonLabel: "冬",
      sizeGroup: { id: groupId, label: "男装上装" },
      sizes: [sizeS, sizeM, sizeL],
      colorFits: [
        {
          color: colorBlue,
          fit: fitA,
          rows: [{
            warehouse: { id: wh0.id, label: wh0.label },
            cells: {
              [sizeS.id]: { state: "known" as const, skuId: skuAS, quantity: "2" },
              [sizeM.id]: { state: "known" as const, skuId: skuAM, quantity: "0" },
              [sizeL.id]: { state: "known" as const, skuId: skuAL, quantity: "0" },
            },
            total: { knownQuantity: "2", completeness: "complete" as const, unknownCells: 0 },
          }],
          sizeTotals: {
            [sizeS.id]: { knownQuantity: "2", completeness: "complete" as const, unknownCells: 0 },
            [sizeM.id]: { knownQuantity: "0", completeness: "complete" as const, unknownCells: 0 },
            [sizeL.id]: { knownQuantity: "0", completeness: "complete" as const, unknownCells: 0 },
          },
          total: { knownQuantity: "2", completeness: "complete" as const, unknownCells: 0 },
          skus: [{ sizeId: sizeS.id, skuId: skuAS }, { sizeId: sizeM.id, skuId: skuAM }, { sizeId: sizeL.id, skuId: skuAL }],
        },
        {
          color: colorBlue,
          fit: fitB,
          rows: [{
            warehouse: { id: wh0.id, label: wh0.label },
            cells: {
              [sizeS.id]: { state: "known" as const, skuId: skuBS, quantity: "-2" },
              [sizeM.id]: { state: "known" as const, skuId: skuBM, quantity: "0" },
              [sizeL.id]: { state: "known" as const, skuId: skuBL, quantity: "0" },
            },
            total: { knownQuantity: "-2", completeness: "complete" as const, unknownCells: 0 },
          }],
          sizeTotals: {
            [sizeS.id]: { knownQuantity: "-2", completeness: "complete" as const, unknownCells: 0 },
            [sizeM.id]: { knownQuantity: "0", completeness: "complete" as const, unknownCells: 0 },
            [sizeL.id]: { knownQuantity: "0", completeness: "complete" as const, unknownCells: 0 },
          },
          total: { knownQuantity: "-2", completeness: "complete" as const, unknownCells: 0 },
          skus: [{ sizeId: sizeS.id, skuId: skuBS }, { sizeId: sizeM.id, skuId: skuBM }, { sizeId: sizeL.id, skuId: skuBL }],
        },
      ],
      sizeTotals: {
        [sizeS.id]: { knownQuantity: "0", completeness: "complete" as const, unknownCells: 0 },
        [sizeM.id]: { knownQuantity: "0", completeness: "complete" as const, unknownCells: 0 },
        [sizeL.id]: { knownQuantity: "0", completeness: "complete" as const, unknownCells: 0 },
      },
      total: { knownQuantity: "0", completeness: "complete" as const, unknownCells: 0 },
    }],
  };
  return pageData;
}

test("Task 2 GREEN: compact non-zero warehouse rows preserve negatives, cross-fit offsetting 0 warehouse, -/0, and Yintai export", () => {
  const query = parseInventoryQuery(inventoryParameters());
  const data = makeCompactSnapshot();
  assert.ok(data.warehouseLabels.length >= 2, "Baseline scope must have >=2 warehouses");
  assert.equal(data.products[0]!.colorFits[0]!.rows.length, 1, "All-zero warehouses are omitted from rows");

  const snap = checkedInventorySnapshot({ readReference: data.readReference, readiness: "ready", data }, query, twoWarehouseScope);
  assert.equal(snap.data.allMatchesTotal.knownQuantity, "0");
  assert.equal(snap.data.allMatchesTotal.unknownCells, 0);

  const webPage = inventoryResponse(structuredClone(data), {
    filter: { products: [], categories: [], warehouses: [], suppliers: [], fits: [], seasons: [] },
    page: 1,
    pageSize: 100,
  });
  // Merged color view preserves cross-fit offsetting 0 warehouse and all member size 0 cells
  const projected = projectInventoryColors(webPage.products[0]!);
  assert.equal(projected.length, 1);
  assert.equal(projected[0]!.rows.length, 1);
  assert.deepEqual(projected[0]!.rows[0]!.cells[sizeS.id]!.state, "known");
  assert.equal((projected[0]!.rows[0]!.cells[sizeS.id] as { quantity: string }).quantity, "0");
  assert.equal((projected[0]!.rows[0]!.cells[sizeM.id] as { quantity: string }).quantity, "0");
  assert.equal(projected[0]!.rows[0]!.cells[sizeL.id]!.state, "known");
  assert.equal((projected[0]!.rows[0]!.cells[sizeL.id] as { quantity: string }).quantity, "0");

  // Yintai export omits zero-stock SKUs and keeps non-zero SKUs
  const barcodes = new Map([[skuAS, "565395661001"], [skuAM, "565395661002"], [skuBS, "565395661003"]]);
  const exported = [...yintaiProductRows(webPage.products[0]!, { systemCode: "SYS-1", retailPrice: "1999", barcodes })];
  assert.equal(exported.length, 2);
  assert.deepEqual(exported.map(r => [r[0], r[7], r[8]]), [
    ["565395661001", "165/S", "2"],
    ["565395661003", "165/S", "-2"],
  ]);
});

test("Task 2 RED->GREEN reverse verification: dropping a non-zero warehouse row is rejected by both backend and web validators", () => {
  const query = parseInventoryQuery(inventoryParameters());
  const broken = makeCompactSnapshot();
  // Drop the non-zero warehouse row from Fit B (tampering)
  broken.products[0]!.colorFits[1]!.rows = [];
  assert.throws(
    () => checkedInventorySnapshot({ readReference: broken.readReference, readiness: "ready", data: broken }, query, twoWarehouseScope),
    /INVALID_INVENTORY_RESPONSE|inventory/i,
  );
  assert.throws(
    () => inventoryResponse(structuredClone(broken), {
      filter: { products: [], categories: [], warehouses: [], suppliers: [], fits: [], seasons: [] },
      page: 1,
      pageSize: 100,
    }),
  );
});

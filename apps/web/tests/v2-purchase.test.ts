import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import type { CurrentFormSku } from '../../../packages/application/src/current-form-ports.ts';
import { entityId } from '../../../packages/domain/src/values.ts';
import { canAccessRoute } from '../src/v2/app/route-registry-core.ts';
import { createPurchaseHttpClient, PurchaseCommandError } from '../src/purchases/http-client.ts';
import { buildSupplierChoice, inferSupplierCity } from '../src/v2/pages/purchase/adapters.ts';
import {
  applyPurchaseProductLoadedToRow,
  applyPurchaseScanHit, restorePurchaseRow,
  canReplaceRowProduct,
  computePurchaseSummary,
  convertRowsForBusinessType,
  countRowsSignCells,
  detectProductReplacementMergeConflict,
  formatPurchaseTableMoney,
  hasNegativePurchaseUnitPriceMismatch,
  normalizePurchaseCellInput,
  parsePurchaseRowUnitPriceToMinor,
  parsePurchaseSubRouteHash,
  prepareRowForProductReplacement,
  replaceRowSpec,
  resolveRowSkuId,
  validateAndCollectPurchaseLines,
  type PurchaseRowState,
} from '../src/v2/pages/purchase/model.ts';

const ID_PROD_1 = entityId('product', '00000000-0000-4000-8000-000000000001');
const ID_PROD_2 = entityId('product', '00000000-0000-4000-8000-000000000002');
const ID_SG_TOP = entityId('sizeGroup', '00000000-0000-4000-8000-000000000010');
const ID_SG_PANTS = entityId('sizeGroup', '00000000-0000-4000-8000-000000000011');
const ID_COLOR_BLACK = entityId('color', '00000000-0000-4000-8000-000000000020');
const ID_COLOR_WHITE = entityId('color', '00000000-0000-4000-8000-000000000021');
const ID_COLOR_RED = entityId('color', '00000000-0000-4000-8000-000000000022');
const ID_FIT_STD = entityId('fit', '00000000-0000-4000-8000-000000000030');
const ID_FIT_SLIM = entityId('fit', '00000000-0000-4000-8000-000000000031');
const ID_SIZE_M = entityId('size', '00000000-0000-4000-8000-000000000040');
const ID_SIZE_L = entityId('size', '00000000-0000-4000-8000-000000000041');
const ID_SKU_BM = entityId('sku', '00000000-0000-4000-8000-000000000101');
const ID_SKU_BL = entityId('sku', '00000000-0000-4000-8000-000000000102');
const ID_SKU_WM = entityId('sku', '00000000-0000-4000-8000-000000000103');
const ID_SKU_WL = entityId('sku', '00000000-0000-4000-8000-000000000104');
const ID_SKU_RM = entityId('sku', '00000000-0000-4000-8000-000000000105');

function makeSku(overrides: { id: CurrentFormSku['id']; colorId: CurrentFormSku['colorId']; colorName: string; fitId: CurrentFormSku['fitId']; fitName: string; sizeId: CurrentFormSku['sizeId']; sizeName: string }): CurrentFormSku {
  return { productId: ID_PROD_1, productCode: 'NJ001', productName: '纯棉短袖', sizeGroupId: ID_SG_TOP, skuCode: 'SKU-NJ001', barcodeAvailability: 'UNAVAILABLE', ...overrides };
}

function makeRow(overrides: Partial<PurchaseRowState> = {}): PurchaseRowState {
  return {
    key: 'r1', productId: ID_PROD_1, productCode: 'NJ001', productName: '纯棉短袖', sizeGroupId: ID_SG_TOP,
    colorId: ID_COLOR_BLACK, colorName: '黑色', fitId: ID_FIT_STD, fitName: '标准', unitPrice: '125.50',
    cells: { [ID_SIZE_M]: { skuId: ID_SKU_BM, quantity: '3' }, [ID_SIZE_L]: { skuId: ID_SKU_BL, quantity: '2' } },
    skuBySize: { [ID_SIZE_M]: ID_SKU_BM, [ID_SIZE_L]: ID_SKU_BL },
    ...overrides,
  };
}

test('BigInt money and mixed purchase/return summary keeps exact minor precision without drift', () => {
  const rows: PurchaseRowState[] = [
    makeRow({ key: 'in-row', unitPrice: '199.99', cells: { [ID_SIZE_M]: { skuId: ID_SKU_BM, quantity: '1000000000' } } }),
    makeRow({ key: 'ret-row', unitPrice: '199.99', cells: { [ID_SIZE_L]: { skuId: ID_SKU_BL, quantity: '-500000000' } } }),
  ];
  const summary = computePurchaseSummary(rows, 'PURCHASE');
  assert.equal(summary.styles, 1);
  assert.equal(summary.inQty, 1_000_000_000n);
  assert.equal(summary.retQty, 500_000_000n);
  assert.equal(summary.netQty, 500_000_000n);
  assert.equal(summary.netAmount, 500_000_000n * 19999n);
  assert.equal(summary.hasInvalid, false);
});

test('RETURN mode auto-normalizes positive input to negative, clears zero, and flips existing positive rows', () => {
  assert.equal(normalizePurchaseCellInput('0', 'PURCHASE'), '');
  assert.equal(normalizePurchaseCellInput('-0', 'RETURN'), '');
  assert.equal(normalizePurchaseCellInput('05', 'PURCHASE'), '5');
  assert.equal(normalizePurchaseCellInput('5', 'RETURN'), '-5');
  assert.equal(normalizePurchaseCellInput('-3', 'RETURN'), '-3');
  assert.equal(normalizePurchaseCellInput('-', 'RETURN'), '-');

  const flipped = convertRowsForBusinessType([makeRow({ cells: { [ID_SIZE_M]: { skuId: ID_SKU_BM, quantity: '4' }, [ID_SIZE_L]: { skuId: ID_SKU_BL, quantity: '-2' } } })], 'RETURN');
  assert.equal(flipped.flippedCount, 1);
  assert.equal(flipped.rows[0]!.cells[ID_SIZE_M]!.quantity, '-4');
  assert.equal(flipped.rows[0]!.cells[ID_SIZE_L]!.quantity, '-2');
  assert.deepEqual(countRowsSignCells(flipped.rows), { positiveCount: 0, negativeCount: 2 });

  const restored = convertRowsForBusinessType(flipped.rows, 'PURCHASE');
  assert.equal(restored.flippedCount, 2);
  assert.equal(restored.rows[0]!.cells[ID_SIZE_M]!.quantity, '4');
  assert.equal(restored.rows[0]!.cells[ID_SIZE_L]!.quantity, '2');
  assert.deepEqual(countRowsSignCells(restored.rows), { positiveCount: 2, negativeCount: 0 });
});

test('inline product replacement guards size group and strips stale skuId/lineId and empty ghost cells', () => {
  const rowWithQty = makeRow({
    sizeGroupId: ID_SG_TOP,
    cells: {
      [ID_SIZE_M]: { skuId: ID_SKU_BM, lineId: 'old-line-1', quantity: '3' },
      [ID_SIZE_L]: { skuId: ID_SKU_BL, lineId: 'old-line-2', quantity: '' },
    },
  });
  assert.equal(canReplaceRowProduct(rowWithQty, { id: ID_PROD_2, code: 'NJ200', name: '牛仔裤', sizeGroupId: ID_SG_PANTS }, 'PURCHASE').allowed, false);
  assert.equal(canReplaceRowProduct(rowWithQty, { id: ID_PROD_2, code: 'NJ999', name: '无码', sizeGroupId: null }, 'PURCHASE').allowed, false);
  assert.equal(canReplaceRowProduct(rowWithQty, { id: ID_PROD_2, code: 'NJ002', name: '长袖', sizeGroupId: ID_SG_TOP }, 'PURCHASE').allowed, true);

  const swapped = prepareRowForProductReplacement(rowWithQty, { id: ID_PROD_2, code: 'NJ002', name: '长袖', sizeGroupId: ID_SG_TOP }, 'PURCHASE');
  assert.deepEqual(swapped.cells, { [ID_SIZE_M]: { quantity: '3' } });
  assert.equal(swapped.cells[ID_SIZE_M]?.skuId, undefined);
  assert.equal(swapped.cells[ID_SIZE_M]?.lineId, undefined);
  assert.equal(Object.hasOwn(swapped.cells, ID_SIZE_L), false);

  const clearedRow = makeRow({ sizeGroupId: ID_SG_TOP, cells: { [ID_SIZE_M]: { skuId: ID_SKU_BM, lineId: 'old-line-1', quantity: '' } } });
  const crossSwapped = prepareRowForProductReplacement(clearedRow, { id: ID_PROD_2, code: 'NJ200', name: '牛仔裤', sizeGroupId: ID_SG_PANTS }, 'PURCHASE');
  assert.deepEqual(crossSwapped.cells, {});
});

test('inline color/fit change prompts merge on matching price & sign, fills merged skuId, and keeps distinct prices separate', () => {
  const skus: CurrentFormSku[] = [
    makeSku({ id: ID_SKU_BM, colorId: ID_COLOR_BLACK, colorName: '黑色', fitId: ID_FIT_STD, fitName: '标准', sizeId: ID_SIZE_M, sizeName: '170/M' }),
    makeSku({ id: ID_SKU_BL, colorId: ID_COLOR_BLACK, colorName: '黑色', fitId: ID_FIT_STD, fitName: '标准', sizeId: ID_SIZE_L, sizeName: '175/L' }),
    makeSku({ id: ID_SKU_WM, colorId: ID_COLOR_WHITE, colorName: '白色', fitId: ID_FIT_STD, fitName: '标准', sizeId: ID_SIZE_M, sizeName: '170/M' }),
    makeSku({ id: ID_SKU_WL, colorId: ID_COLOR_WHITE, colorName: '白色', fitId: ID_FIT_STD, fitName: '标准', sizeId: ID_SIZE_L, sizeName: '175/L' }),
  ];

  // Target row only has M in skuBySize (e.g. came from scan); merging black L must resolve white L skuId from skus
  const samePriceRows: PurchaseRowState[] = [
    makeRow({ key: 'r1', colorId: ID_COLOR_BLACK, colorName: '黑色', unitPrice: '100', cells: { [ID_SIZE_M]: { skuId: ID_SKU_BM, quantity: '2' }, [ID_SIZE_L]: { skuId: ID_SKU_BL, quantity: '4' } } }),
    makeRow({ key: 'r2', colorId: ID_COLOR_WHITE, colorName: '白色', unitPrice: '100.00', skuBySize: { [ID_SIZE_M]: ID_SKU_WM }, cells: { [ID_SIZE_M]: { skuId: ID_SKU_WM, quantity: '3' } } }),
  ];
  const promptRes = replaceRowSpec(samePriceRows, 'r1', 'color', ID_COLOR_WHITE, skus, 'PURCHASE', false);
  assert.equal(promptRes.status, 'needs-merge');
  assert.equal(promptRes.movingQuantity, '6');

  const mergedRes = replaceRowSpec(samePriceRows, 'r1', 'color', ID_COLOR_WHITE, skus, 'PURCHASE', true);
  assert.equal(mergedRes.status, 'updated');
  assert.equal(mergedRes.rows?.length, 1);
  assert.equal(mergedRes.rows?.[0]?.cells[ID_SIZE_M]?.quantity, '5');
  assert.equal(mergedRes.rows?.[0]?.cells[ID_SIZE_L]?.quantity, '4');
  assert.equal(mergedRes.rows?.[0]?.cells[ID_SIZE_L]?.skuId, ID_SKU_WL);
  assert.equal(resolveRowSkuId(mergedRes.rows![0]!, ID_SIZE_L, skus), ID_SKU_WL);

  const diffPriceRows: PurchaseRowState[] = [
    makeRow({ key: 'r1', colorId: ID_COLOR_BLACK, colorName: '黑色', unitPrice: '80.00', cells: { [ID_SIZE_M]: { skuId: ID_SKU_BM, quantity: '2' } } }),
    makeRow({ key: 'r2', colorId: ID_COLOR_WHITE, colorName: '白色', unitPrice: '100.00', cells: { [ID_SIZE_M]: { skuId: ID_SKU_WM, quantity: '3' } } }),
  ];
  const directRes = replaceRowSpec(diffPriceRows, 'r1', 'color', ID_COLOR_WHITE, skus, 'PURCHASE', false);
  assert.equal(directRes.status, 'updated');
  assert.equal(directRes.rows?.length, 2);
});

test('barcode scan adds new row with default price, increments existing matching row, and decrements in RETURN mode', () => {
  const sku = { id: ID_SKU_WM, productId: ID_PROD_1, productCode: 'NJ001', productName: '纯棉短袖', sizeGroupId: ID_SG_TOP, colorId: ID_COLOR_WHITE, colorName: '白色', fitId: ID_FIT_STD, fitName: '标准', sizeId: ID_SIZE_M, sizeName: '170/M' };
  const first = applyPurchaseScanHit({ rows: [], businessType: 'PURCHASE', sku, defaultPrice: '88.50', delta: 1n });
  assert.equal(first.ok, true);
  if (!first.ok) return;
  assert.equal(first.rows[0]!.unitPrice, '88.50');
  assert.equal(first.after, '1');

  const second = applyPurchaseScanHit({ rows: first.rows, businessType: 'PURCHASE', sku, defaultPrice: '88.50', delta: 1n });
  assert.equal(second.ok, true);
  if (!second.ok) return;
  assert.equal(second.before, '1');
  assert.equal(second.after, '2');

  const retScan = applyPurchaseScanHit({ rows: [], businessType: 'RETURN', sku, defaultPrice: '88.50', delta: -1n });
  assert.equal(retScan.ok, true);
  if (!retScan.ok) return;
  assert.equal(retScan.after, '-1');

  // Manually edited price on a single existing row must be preserved when scanning another size of the same spec
  const skuL = { ...sku, id: ID_SKU_WL, sizeId: ID_SIZE_L, sizeName: '175/L' };
  const editedRows = [{ ...second.rows[0]!, unitPrice: '95.00' }];
  const mergedEdited = applyPurchaseScanHit({ rows: editedRows, businessType: 'PURCHASE', sku: skuL, defaultPrice: '88.50', delta: 1n });
  assert.equal(mergedEdited.ok, true);
  if (!mergedEdited.ok) return;
  assert.equal(mergedEdited.rows.length, 1);
  assert.equal(mergedEdited.unitPrice, '95.00');
  assert.equal(mergedEdited.rows[0]!.cells[ID_SIZE_L]!.quantity, '1');

  // When two different-price rows exist for the same spec, scan prefers the exact default-price row
  const twoPriceRows = [
    makeRow({ key: 'p1', colorId: ID_COLOR_WHITE, colorName: '白色', unitPrice: '95.00', cells: { [ID_SIZE_M]: { skuId: ID_SKU_WM, quantity: '2' } } }),
    makeRow({ key: 'p2', colorId: ID_COLOR_WHITE, colorName: '白色', unitPrice: '88.50', cells: { [ID_SIZE_M]: { skuId: ID_SKU_WM, quantity: '1' } } }),
  ];
  const matchedDefault = applyPurchaseScanHit({ rows: twoPriceRows, businessType: 'PURCHASE', sku: skuL, defaultPrice: '88.50', delta: 1n });
  assert.equal(matchedDefault.ok, true);
  if (!matchedDefault.ok) return;
  assert.equal(matchedDefault.rows.length, 2);
  assert.equal(matchedDefault.rowKey, 'p2');
});

test('validation produces inline field/row/extra-column errors and enforces ungrouped & lineId reuse', () => {
  const missingRes = validateAndCollectPurchaseLines({
    businessDate: '', businessType: 'PURCHASE', supplier: null, warehouse: null, responsible: null,
    requireResponsible: true, sizeGroupBlocked: false,
    rows: [makeRow({ key: 'bad-row', colorId: '', fitId: '', unitPrice: '', cells: {} })],
  });
  assert.equal(missingRes.ok, false);
  assert.equal(missingRes.fieldErrors.businessDate, '请选择单据日期');
  assert.equal(missingRes.fieldErrors.supplier, '请选择供应商');
  assert.equal(missingRes.fieldErrors.warehouse, '请选择仓库');
  assert.equal(missingRes.fieldErrors.responsible, '请选择负责人');
  assert.equal(missingRes.rowErrors['bad-row']?.color, '请选择颜色');
  assert.equal(missingRes.rowErrors['bad-row']?.fit, '请选择版型');
  assert.equal(missingRes.rowErrors['bad-row']?.qty, '请填写数量');
  assert.equal(missingRes.rowErrors['bad-row']?.extra?.unitPrice, '请填写单价');

  const ungroupedRes = validateAndCollectPurchaseLines({
    businessDate: '2026-12-14', businessType: 'PURCHASE', supplier: { id: 'sup-1', name: 'A厂' }, warehouse: { id: 'wh-1', name: '多立方总仓' },
    responsible: { id: 'st-1', name: '张三' }, requireResponsible: false, sizeGroupBlocked: false, rows: [makeRow({ ungrouped: true })],
  });
  assert.equal(ungroupedRes.ok, false);
  assert.match(ungroupedRes.bannerError ?? '', /未配置尺码组/);

  const validRes = validateAndCollectPurchaseLines({
    businessDate: '2026-12-14', businessType: 'RETURN', supplier: { id: 'sup-1', name: 'A厂' }, warehouse: { id: 'wh-1', name: '多立方总仓' },
    responsible: { id: 'st-1', name: '张三' }, requireResponsible: false, sizeGroupBlocked: false,
    rows: [makeRow({ unitPrice: '50', cells: { [ID_SIZE_M]: { skuId: ID_SKU_BM, lineId: 'pl-old', quantity: '-2' } } })],
  });
  assert.equal(validRes.ok, true);
  assert.equal(validRes.lines?.[0]?.lineId, 'pl-old');
  assert.equal(validRes.lines?.[0]?.quantity, '-2');
  assert.equal(validRes.lines?.[0]?.unitPrice, '50.00');
});

test('applyPurchaseProductLoadedToRow auto-selects single color/fit and fills default price', () => {
  const initialRow = makeRow({ key: 'r-new', colorId: '', colorName: '', fitId: '', fitName: '', unitPrice: '', cells: {}, skuBySize: {} });
  const skus = [makeSku({ id: ID_SKU_RM, colorId: ID_COLOR_RED, colorName: '红色', fitId: ID_FIT_SLIM, fitName: '修身', sizeId: ID_SIZE_M, sizeName: '170/M' })];
  const loaded = applyPurchaseProductLoadedToRow([initialRow], 'r-new', { id: ID_PROD_1, code: 'NJ001', name: '纯棉短袖', sizeGroupId: ID_SG_TOP }, skus, { purchasePrice: '68.00', supplier: { id: 'sup-1', name: '杭州衣厂' } });
  assert.equal(loaded.resolvedReady, true);
  assert.equal(loaded.rows[0]!.colorId, ID_COLOR_RED);
  assert.equal(loaded.rows[0]!.fitId, ID_FIT_SLIM);
  assert.equal(loaded.rows[0]!.unitPrice, '68.00');
  assert.equal(loaded.rows[0]!.defaultSupplier?.id, 'sup-1');
});

test('purchase route hash parser supports view, legacy edit, create, list and role access matches ADMIN/WAREHOUSE only', () => {
  assert.deepEqual(parsePurchaseSubRouteHash('#purchase'), { mode: 'list' });
  assert.deepEqual(parsePurchaseSubRouteHash('#purchase/new'), { mode: 'create' });
  assert.deepEqual(parsePurchaseSubRouteHash('#purchase/view/p-123'), { mode: 'view', id: 'p-123' });
  assert.deepEqual(parsePurchaseSubRouteHash('#purchase/edit/p-456'), { mode: 'view', id: 'p-456' });
  assert.deepEqual(parsePurchaseSubRouteHash('#purchase/view/%E0%A4%A'), { mode: 'list' });

  assert.equal(canAccessRoute('purchase', { role: 'ADMIN' }), true);
  assert.equal(canAccessRoute('purchase', { role: 'WAREHOUSE' }), true);
  assert.equal(canAccessRoute('purchase', { role: 'SALESPERSON' }), false);
  assert.equal(canAccessRoute('purchase', { role: 'FINANCE' }), false);
  assert.equal(canAccessRoute('purchase', { role: 'FINANCE', roles: ['FINANCE', 'WAREHOUSE'] }), true);
});

test('supplier city inference displays city/hub instead of code and falls back cleanly', () => {
  assert.equal(inferSupplierCity('001欧奕成 普宁雅艇服饰'), '普宁');
  assert.equal(inferSupplierCity('108王慧 番禺桦润 广州润合时装有限公司'), '广州');
  assert.equal(inferSupplierCity('305程相杨 桐乡穆硕服饰 屠甸'), '桐乡');
  assert.equal(inferSupplierCity('325张黄忠 屠甸鸿运来服饰'), '桐乡');
  assert.equal(inferSupplierCity('310郭小娟 濮院浙江兰博基尼服饰'), '濮院');
  assert.equal(inferSupplierCity('586浙江傲哥服饰'), '浙江');
  assert.equal(inferSupplierCity('000上期结存'), undefined);

  const choice = buildSupplierChoice({ id: 'sup-1', name: '001欧奕成 普宁雅艇服饰', code: 'AC-06-0001' });
  assert.equal(choice.meta, '普宁');
  assert.match(choice.search, /普宁/);
  assert.match(choice.search, /AC-06-0001/);

  const noCityChoice = buildSupplierChoice({ id: 'sup-0', name: '000上期结存', code: 'AC-06-0000' });
  assert.equal('meta' in noCityChoice, false);
});

test('scan/saved empty rows are skipped on save without blocking, while product-swap retry keeps overwritePrice', () => {
  const skuM = makeSku({ id: ID_SKU_BM, colorId: ID_COLOR_BLACK, colorName: '黑色', fitId: ID_FIT_STD, fitName: '常规', sizeId: ID_SIZE_M, sizeName: '170/M' });
  const scanned = applyPurchaseScanHit({ rows: [], businessType: 'PURCHASE', sku: skuM, defaultPrice: '80.00', delta: 1n });
  assert.equal(scanned.ok, true);
  if (!scanned.ok) return;
  assert.equal(scanned.rows[0]!.allowEmptyOnSave, true);

  // Clearing the scanned row's quantity (like clicking Delete in scan pane) does not block saving another valid row
  const clearedScanRow = { ...scanned.rows[0]!, cells: { [ID_SIZE_M]: { skuId: ID_SKU_BM, quantity: '' } } };
  const validRow = makeRow({ key: 'valid-row', unitPrice: '60.00', cells: { [ID_SIZE_L]: { skuId: ID_SKU_BL, quantity: '2' } } });
  const mixedRes = validateAndCollectPurchaseLines({
    businessDate: '2026-12-14', businessType: 'PURCHASE', supplier: { id: 'sup-1', name: 'A厂' }, warehouse: { id: 'wh-1', name: '多立方总仓' },
    responsible: { id: 'st-1', name: '张三' }, requireResponsible: true, sizeGroupBlocked: false,
    rows: [clearedScanRow, validRow],
  });
  assert.equal(mixedRes.ok, true);
  assert.equal(mixedRes.lines?.length, 1);

  // If ALL rows are cleared scan/saved rows, validation still requires at least one non-zero line
  const allClearedRes = validateAndCollectPurchaseLines({
    businessDate: '2026-12-14', businessType: 'PURCHASE', supplier: { id: 'sup-1', name: 'A厂' }, warehouse: { id: 'wh-1', name: '多立方总仓' },
    responsible: { id: 'st-1', name: '张三' }, requireResponsible: true, sizeGroupBlocked: false,
    rows: [clearedScanRow],
  });
  assert.equal(allClearedRes.ok, false);
  assert.match(allClearedRes.bannerError ?? '', /至少添加/);

  // Product swap sets pendingOverwritePrice so retrying after network error still overwrites old unitPrice
  const oldRow = makeRow({ key: 'swap-row', unitPrice: '199.00', cells: { [ID_SIZE_M]: { skuId: ID_SKU_BM, quantity: '3' } } });
  const swapped = prepareRowForProductReplacement(oldRow, { id: ID_PROD_2, code: 'NJ002', name: '新款夹克', sizeGroupId: ID_SG_TOP }, 'PURCHASE');
  assert.equal(swapped.pendingOverwritePrice, true);
  const failedRetryRow = { ...swapped, skuPhase: 'error' as const };
  const newSku = { ...makeSku({ id: ID_SKU_RM, colorId: ID_COLOR_RED, colorName: '红色', fitId: ID_FIT_SLIM, fitName: '修身', sizeId: ID_SIZE_M, sizeName: '170/M' }), productId: ID_PROD_2, productCode: 'NJ002', productName: '新款夹克' };
  const loadedAfterRetry = applyPurchaseProductLoadedToRow([failedRetryRow], 'swap-row', { id: ID_PROD_2, code: 'NJ002', name: '新款夹克', sizeGroupId: ID_SG_TOP }, [newSku], { purchasePrice: '75.00', supplier: null });
  assert.equal(loadedAfterRetry.rows[0]!.unitPrice, '75.00');
  assert.equal(loadedAfterRetry.rows[0]!.pendingOverwritePrice, false);
});

test('formatPurchaseTableMoney formats thousand-grouped 2-decimal amounts without yen symbol', () => {
  assert.equal(formatPurchaseTableMoney('175800'), '1,758.00');
  assert.equal(formatPurchaseTableMoney('-19900'), '-199.00');
  assert.equal(formatPurchaseTableMoney('0'), '0.00');
  assert.equal(formatPurchaseTableMoney('123456789'), '1,234,567.89');
  assert.equal(formatPurchaseTableMoney('-100000050'), '-1,000,000.50');
});

test('detectProductReplacementMergeConflict catches duplicate product+color+fit+price after inline product swap', () => {
  const existingRow = makeRow({
    key: 'existing-row',
    productId: ID_PROD_2,
    productCode: 'NJ002',
    productName: '新款夹克',
    colorId: ID_COLOR_RED,
    colorName: '红色',
    fitId: ID_FIT_SLIM,
    fitName: '修身',
    unitPrice: '75.00',
    cells: { [ID_SIZE_M]: { skuId: ID_SKU_RM, quantity: '2' } },
  });
  const swappedRow = makeRow({
    key: 'swap-row',
    productId: ID_PROD_2,
    productCode: 'NJ002',
    productName: '新款夹克',
    colorId: ID_COLOR_RED,
    colorName: '红色',
    fitId: ID_FIT_SLIM,
    fitName: '修身',
    unitPrice: '75.00',
    cells: { [ID_SIZE_M]: { skuId: ID_SKU_RM, quantity: '3' } },
  });
  const conflict = detectProductReplacementMergeConflict([existingRow, swappedRow], 'swap-row', 'PURCHASE');
  assert.ok(conflict);
  assert.equal(conflict.conflictRowKey, 'existing-row');
  assert.equal(conflict.movingQuantity, '3');

  // Distinct unit price stays separate
  const distinctPriceRow = { ...swappedRow, unitPrice: '80.00' };
  assert.equal(detectProductReplacementMergeConflict([existingRow, distinctPriceRow], 'swap-row', 'PURCHASE'), null);
});

test('purchase V2 audit guardrails: table money without yen, 1440/1280 layout, warehouse hall enrichment, and focus restore', () => {
  const dir = path.resolve(import.meta.dirname, '../src/v2/pages/purchase');
  const listSrc = fs.readFileSync(path.join(dir, 'PurchaseListV2.tsx'), 'utf8');
  const drawerSrc = fs.readFileSync(path.join(dir, 'PurchaseDetailDrawerV2.tsx'), 'utf8');
  const pageSrc = fs.readFileSync(path.join(dir, 'PurchasePageV2.tsx'), 'utf8');
  const adaptersSrc = fs.readFileSync(path.join(dir, 'adapters.ts'), 'utf8');
  const cssSrc = fs.readFileSync(path.join(dir, 'purchase.css'), 'utf8');

  assert.ok(listSrc.includes('formatPurchaseTableMoney(r.totalAmount)'), 'PurchaseListV2 table amount column must omit yen');
  assert.ok(listSrc.includes('formatExactMoney(activeTotals.data.totalAmount)'), 'PurchaseListV2 footer summary must keep yen');
  assert.ok(!listSrc.includes("header: '仓库'"), 'PurchaseListV2 must NOT re-add warehouse column (#149)');
  assert.ok(drawerSrc.includes('formatPurchaseTableMoney(stat.amount.toString())') && drawerSrc.includes('formatPurchaseTableMoney(minor.toString())'), 'PurchaseDetailDrawerV2 table columns must omit yen');
  assert.ok(drawerSrc.includes('formatExactMoney(netAmountRaw)'), 'PurchaseDetailDrawerV2 footer must keep yen');
  assert.ok(drawerSrc.includes('detectProductReplacementMergeConflict'), 'PurchaseDetailDrawerV2 must check merge conflict on inline product replacement');
  assert.ok(adaptersSrc.includes("role === 'WAREHOUSE'") && adaptersSrc.includes("kind: 'salesperson'"), 'purchase adapters must enrich hallName for WAREHOUSE role without 403');
  const uiDrawerSrc = fs.readFileSync(path.resolve(dir, '../../ui/Drawer.tsx'), 'utf8');
  assert.ok(uiDrawerSrc.includes('useDrawerFocusReturn') && uiDrawerSrc.includes('target.focus({ preventScroll: true })'), 'UiDrawer must restore trigger focus on close');
  assert.ok(cssSrc.includes('--pu-table-min-w') && cssSrc.includes('nj-mx-action-divider') && cssSrc.includes('.pu-list-table'), 'purchase.css must fix 1440px drawer width, action divider, and 1280px list layout');
});

test('Bug 6 & Bug 7 V2 purchase guards: blocks pure-negative PURCHASE in form while decoding negativeStock 409 and sending confirmNegativeStock on APPROVE', async () => {
  const pureNegPurchase = validateAndCollectPurchaseLines({
    businessDate: '2026-12-15',
    businessType: 'PURCHASE',
    supplier: { id: 'sup-1', name: 'A厂' },
    warehouse: { id: 'wh-1', name: '多立方总仓' },
    responsible: { id: 'st-1', name: '张三' },
    requireResponsible: true,
    sizeGroupBlocked: false,
    rows: [makeRow({ unitPrice: '80.00', cells: { [ID_SIZE_M]: { skuId: ID_SKU_BM, quantity: '-3' } } })],
  });
  assert.equal(pureNegPurchase.ok, false);
  assert.match(pureNegPurchase.bannerError ?? '', /普通采购单至少需要一条正数入库明细/);

  const mixedPurchase = validateAndCollectPurchaseLines({
    businessDate: '2026-12-15',
    businessType: 'PURCHASE',
    supplier: { id: 'sup-1', name: 'A厂' },
    warehouse: { id: 'wh-1', name: '多立方总仓' },
    responsible: { id: 'st-1', name: '张三' },
    requireResponsible: true,
    sizeGroupBlocked: false,
    rows: [makeRow({ unitPrice: '80.00', cells: { [ID_SIZE_M]: { skuId: ID_SKU_BM, quantity: '5' }, [ID_SIZE_L]: { skuId: ID_SKU_BL, quantity: '-2' } } })],
  });
  assert.equal(mixedPurchase.ok, true);
  assert.equal(mixedPurchase.lines?.length, 2);

  const sentBodies: Record<string, unknown>[] = [];
  let callIndex = 0;
  const client = createPurchaseHttpClient({
    origin: 'https://erp.example.com',
    basePath: '/api',
    async fetch(url, init) {
      sentBodies.push(JSON.parse(String(init.body ?? '{}')) as Record<string, unknown>);
      callIndex += 1;
      if (callIndex === 1) {
        return new Response(JSON.stringify({
          error: {
            code: 'NEGATIVE_STOCK_CONFIRMATION_REQUIRED',
            message: '审核后将产生负库存，需二次确认',
            negativeStock: {
              allowNegativeStock: true,
              shortages: [{
                warehouseId: '00000000-0000-4000-8000-000000000201',
                skuId: ID_SKU_BM,
                currentQuantity: '2',
                deltaQuantity: '-5',
                afterQuantity: '-3',
              }],
            },
          },
        }), { status: 409, headers: { 'Content-Type': 'application/json' } });
      }
      return new Response(JSON.stringify({
        operationId: '00000000-0000-4000-8000-000000000901',
        purchaseId: '00000000-0000-4000-8000-000000000301',
        version: 2,
        status: 'APPROVED',
        ledgerEntryIds: ['00000000-0000-4000-8000-000000000801'],
      }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    },
  });

  await assert.rejects(
    () => client.transition('APPROVE', 'rk-1', '00000000-0000-4000-8000-000000000301', 1, new AbortController().signal),
    (err: unknown) => {
      assert.ok(err instanceof PurchaseCommandError);
      assert.equal(err.code, 'NEGATIVE_STOCK_CONFIRMATION_REQUIRED');
      assert.equal(err.negativeStock?.allowNegativeStock, true);
      assert.equal(err.negativeStock?.shortages[0]?.afterQuantity, '-3');
      return true;
    },
  );
  assert.equal(Object.hasOwn(sentBodies[0]!, 'confirmNegativeStock'), false);

  const approved = await client.transition('APPROVE', 'rk-2', '00000000-0000-4000-8000-000000000301', 1, new AbortController().signal, { confirmNegativeStock: true });
  assert.equal(approved.status, 'APPROVED');
  assert.equal(sentBodies[1]!.confirmNegativeStock, true);
});

test('negative unit price input on purchase return/negative-qty rows computes negative amount and saves positive unitPrice, while positive-qty rows reject negative price', () => {
  const negRow = makeRow({ unitPrice: '-300', cells: { [ID_SIZE_M]: { skuId: ID_SKU_BM, quantity: '-2' } } });
  assert.equal(hasNegativePurchaseUnitPriceMismatch(negRow, 'RETURN'), false);
  assert.equal(parsePurchaseRowUnitPriceToMinor(negRow, 'RETURN'), 30000n);
  const retSummary = computePurchaseSummary([negRow], 'RETURN');
  assert.equal(retSummary.hasInvalid, false);
  assert.equal(retSummary.netAmount, -60000n);

  const retValidated = validateAndCollectPurchaseLines({
    businessDate: '2026-12-16',
    businessType: 'RETURN',
    supplier: { id: 'sup-1', name: 'A厂' },
    warehouse: { id: 'wh-1', name: '多立方总仓' },
    responsible: { id: 'st-1', name: '张三' },
    requireResponsible: true,
    sizeGroupBlocked: false,
    rows: [negRow],
  });
  assert.equal(retValidated.ok, true);
  assert.equal(retValidated.lines?.[0]?.quantity, '-2');
  assert.equal(retValidated.lines?.[0]?.unitPrice, '300.00');

  const badPosRow = makeRow({ unitPrice: '-300', cells: { [ID_SIZE_M]: { skuId: ID_SKU_BM, quantity: '2' } } });
  assert.equal(hasNegativePurchaseUnitPriceMismatch(badPosRow, 'PURCHASE'), true);
  assert.equal(parsePurchaseRowUnitPriceToMinor(badPosRow, 'PURCHASE'), null);
  const posSummary = computePurchaseSummary([badPosRow], 'PURCHASE');
  assert.equal(posSummary.hasInvalid, true);
  const posValidated = validateAndCollectPurchaseLines({
    businessDate: '2026-12-16',
    businessType: 'PURCHASE',
    supplier: { id: 'sup-1', name: 'A厂' },
    warehouse: { id: 'wh-1', name: '多立方总仓' },
    responsible: { id: 'st-1', name: '张三' },
    requireResponsible: true,
    sizeGroupBlocked: false,
    rows: [badPosRow],
  });
  assert.equal(posValidated.ok, false);
  assert.equal(posValidated.rowErrors[badPosRow.key]?.extra?.unitPrice, '退货请先将数量改为负数');
});

test('purchase row undo after rescanning the same SKU merges quantities and preserves the saved line', () => {
  const sku = { id: ID_SKU_WM, productId: ID_PROD_1, productCode: 'NJ001', productName: '纯棉短袖', sizeGroupId: ID_SG_TOP, colorId: ID_COLOR_WHITE, colorName: '白色', fitId: ID_FIT_STD, fitName: '标准', sizeId: ID_SIZE_M, sizeName: '170/M' };
  for (const businessType of ['PURCHASE', 'RETURN'] as const) {
    const delta = businessType === 'RETURN' ? -1n : 1n;
    const scan = () => applyPurchaseScanHit({ rows: [], businessType, sku, defaultPrice: '88.50', delta });
    const original = scan(), fresh = scan();
    assert.ok(original.ok && fresh.ok);
    const deleted = { ...original.rows[0]!, cells: { [ID_SIZE_M]: { skuId: sku.id, lineId: 'saved', quantity: String(delta * 4n) } } };
    const restored = restorePurchaseRow(fresh.rows, deleted, 0, businessType);
    assert.ok(restored.ok);
    assert.equal(restored.rows.length, 1);
    assert.deepEqual(restored.rows[0]!.cells[ID_SIZE_M], { skuId: sku.id, lineId: 'saved', quantity: String(delta * 5n) });
    assert.equal(restorePurchaseRow(fresh.rows, { ...deleted, unitPrice: '90.00' }, 0, businessType).ok, false);
  }
});

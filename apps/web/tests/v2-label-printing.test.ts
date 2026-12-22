import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { canAccessRoute } from '../src/v2/app/route-registry-core.ts';
import { buildLocalPrintHelperScript, CURRENT_WIN_HELPER_VERSION } from '../src/components/local-print-bridge.ts';
import type { LabelProductWorkspace, LabelSizeDefaultGroup } from '../src/labels/api.ts';
import { STANDARD_SIZE_PRESETS } from '../src/labels/size-reference.ts';
import {
  MAX_PRINT_BATCH_SKUS,
  applyExcelReferenceToDefaultDraft,
  applyStandardPresetToDraft,
  buildEffectiveSizeDraft,
  buildOverrideSaveItems,
  bumpAllActiveQtyByTwo,
  canManageLabelTemplates,
  computeMatrixSummary,
  countConfiguredDefaultSizes,
  detectActiveSizeScheme,
  detectEffectiveSizeScheme,
  formatEffectiveSizePreview,
  formatFitColumnHeading,
  formatLabelPrintingRouteHash,
  formatOverridePreviewText,
  getDefaultModelPlaceholder,
  isExplicitLabelClearToken,
  isSizeDraftDirty,
  isValidQtyText,
  parseLabelPrintingRouteHash,
  pickSampleForTemplate,
  resolveFitGroupDefaultDraft,
  sortLabelPrintBatchItems,
} from '../src/v2/pages/labels/labels-core.ts';

function makeSampleWorkspace(overrides?: Partial<LabelProductWorkspace>): LabelProductWorkspace {
  return {
    productId: 'prod-1',
    productCode: 'JWY-2026-001',
    productName: '精纺羊毛西服',
    categoryName: '男装西服',
    garmentScope: 'TOP',
    sizeGroupId: 'sg-men-top',
    sizeGroupName: '男装上衣',
    retailPrice: '1280.00',
    labelKind: 'PRICE_TAG',
    template: null,
    sizes: [
      { sizeId: 'sz-170', sizeCode: '170', sizeName: '170/M', displayOrder: 1 },
      { sizeId: 'sz-175', sizeCode: '175', sizeName: '175/L', displayOrder: 2 },
      { sizeId: 'sz-180', sizeCode: '180', sizeName: '180/XL', displayOrder: 3 },
    ],
    rows: [
      {
        colorId: 'c-black',
        colorName: '黑色',
        fitId: 'f-a',
        fitName: 'A版',
        cells: [
          { skuId: 'sku-1', sizeId: 'sz-170', mainBarcode: '6900000000001', offlineModel: '170/88A', offlineSpec: '48', mappingSource: 'GROUP_DEFAULT' },
          { skuId: 'sku-2', sizeId: 'sz-175', mainBarcode: null, offlineModel: '175/92A', offlineSpec: '50', mappingSource: 'GROUP_DEFAULT' },
          { skuId: 'sku-3', sizeId: 'sz-180', mainBarcode: '6900000000003', offlineModel: '180/96A', offlineSpec: '52', mappingSource: 'GROUP_DEFAULT' },
        ],
      },
    ],
    fits: [{ fitId: 'f-a', fitName: 'A版' }],
    fitSizeMappings: [],
    ...overrides,
  };
}

test('v2 label printing enforces role permissions for ADMIN, WAREHOUSE, SALESPERSON, FINANCE, and multi-role accounts', () => {
  assert.equal(canAccessRoute('label-printing', { role: 'ADMIN' }), true);
  assert.equal(canAccessRoute('label-printing', { role: 'WAREHOUSE' }), true);
  assert.equal(canAccessRoute('label-printing', { role: 'SALESPERSON' }), false);
  assert.equal(canAccessRoute('label-printing', { role: 'FINANCE' }), false);
  assert.equal(canAccessRoute('label-printing', { role: 'FINANCE', roles: ['FINANCE', 'WAREHOUSE'] }), true);

  assert.equal(canManageLabelTemplates({ role: 'ADMIN' }), true);
  assert.equal(canManageLabelTemplates({ role: 'WAREHOUSE' }), true);
  assert.equal(canManageLabelTemplates({ role: 'SALESPERSON' }), false);
  assert.equal(canManageLabelTemplates({ role: 'FINANCE' }), false);
  assert.equal(canManageLabelTemplates({ role: 'SALESPERSON', roles: ['SALESPERSON', 'WAREHOUSE'] }), true);
  assert.equal(canManageLabelTemplates(null), false);
});

test('v2 label printing route hash parses and formats productId and labelKind cleanly', () => {
  assert.deepEqual(parseLabelPrintingRouteHash('#label-printing'), { productId: null, labelKind: null });
  assert.deepEqual(parseLabelPrintingRouteHash('#label-printing?productId=p-100'), { productId: 'p-100', labelKind: null });
  assert.deepEqual(
    parseLabelPrintingRouteHash('#label-printing?productId=p-100&kind=CARE_LABEL'),
    { productId: 'p-100', labelKind: 'CARE_LABEL' },
  );
  assert.deepEqual(parseLabelPrintingRouteHash('#label-printing?productId=p-1&kind=UNKNOWN'), { productId: 'p-1', labelKind: null });

  assert.equal(formatLabelPrintingRouteHash({ productId: null, labelKind: 'PRICE_TAG' }), '#label-printing');
  assert.equal(formatLabelPrintingRouteHash({ productId: 'p-100', labelKind: 'PRICE_TAG' }), '#label-printing?productId=p-100');
  assert.equal(
    formatLabelPrintingRouteHash({ productId: 'p-100', labelKind: 'CARE_LABEL' }),
    '#label-printing?productId=p-100&kind=CARE_LABEL',
  );
});

test('price tag mode blocks missing-barcode SKUs while preserving qtyMap across PRICE_TAG <-> CARE_LABEL toggle', () => {
  const ws = makeSampleWorkspace();
  // User entered qty on all 3 SKUs while in CARE_LABEL mode (sku-2 has no mainBarcode)
  const qtyMap = { 'sku-1': '3', 'sku-2': '5', 'sku-3': '2' };

  const careSummary = computeMatrixSummary(ws, 'CARE_LABEL', qtyMap);
  assert.equal(careSummary.activeSkuSet.size, 3);
  assert.equal(careSummary.missingBarcodeCount, 0);
  assert.equal(careSummary.skippedWithQtyCount, 0);
  assert.equal(careSummary.selectedSkuCount, 3);
  assert.equal(careSummary.totalSelectedQty, 10);

  // Switch back to PRICE_TAG with the exact same qtyMap preserved
  const priceSummary = computeMatrixSummary(ws, 'PRICE_TAG', qtyMap);
  assert.equal(priceSummary.activeSkuSet.has('sku-1'), true);
  assert.equal(priceSummary.activeSkuSet.has('sku-2'), false);
  assert.equal(priceSummary.activeSkuSet.has('sku-3'), true);
  assert.equal(priceSummary.missingBarcodeCount, 1);
  assert.equal(priceSummary.skippedWithQtyCount, 1);
  assert.equal(priceSummary.selectedSkuCount, 2);
  assert.equal(priceSummary.totalSelectedQty, 5);
  assert.deepEqual(priceSummary.printableItems, [
    { skuId: 'sku-1', quantity: 3 },
    { skuId: 'sku-3', quantity: 2 },
  ]);

  // +2 bump in PRICE_TAG mode skips missing-barcode sku-2 without erasing its stored care-label qty
  const bumped = bumpAllActiveQtyByTwo(priceSummary.activeSkuSet, qtyMap);
  assert.equal(bumped.ok, true);
  if (bumped.ok) {
    assert.equal(bumped.next['sku-1'], '5');
    assert.equal(bumped.next['sku-2'], '5');
    assert.equal(bumped.next['sku-3'], '4');
  }
});

test('quantity validation and 2000-SKU batch limit guard work accurately', () => {
  assert.equal(isValidQtyText(''), true);
  assert.equal(isValidQtyText('0'), true);
  assert.equal(isValidQtyText('1000000'), true);
  assert.equal(isValidQtyText('1000001'), false);
  assert.equal(isValidQtyText('-1'), false);
  assert.equal(isValidQtyText('1.5'), false);
  assert.equal(isValidQtyText('abc'), false);

  const cells = Array.from({ length: MAX_PRINT_BATCH_SKUS + 1 }, (_, i) => ({
    skuId: `sku-${i}`,
    sizeId: 'sz-170',
    mainBarcode: `690000${String(i).padStart(7, '0')}`,
    offlineModel: '170/88A',
    offlineSpec: '48',
    mappingSource: 'GROUP_DEFAULT' as const,
  }));
  const ws = makeSampleWorkspace({
    rows: [{ colorId: 'c1', colorName: '黑', fitId: 'f1', fitName: 'A版', cells }],
  });
  const qtyAll: Record<string, string> = {};
  for (let i = 0; i < MAX_PRINT_BATCH_SKUS; i++) qtyAll[`sku-${i}`] = '1';

  const atLimit = computeMatrixSummary(ws, 'PRICE_TAG', qtyAll);
  assert.equal(atLimit.selectedSkuCount, MAX_PRINT_BATCH_SKUS);
  assert.equal(atLimit.exceedsBatchLimit, false);

  qtyAll[`sku-${MAX_PRINT_BATCH_SKUS}`] = '1';
  const overLimit = computeMatrixSummary(ws, 'PRICE_TAG', qtyAll);
  assert.equal(overLimit.selectedSkuCount, MAX_PRINT_BATCH_SKUS + 1);
  assert.equal(overLimit.exceedsBatchLimit, true);

  const bumpBlocked = bumpAllActiveQtyByTwo(overLimit.activeSkuSet, {});
  assert.equal(bumpBlocked.ok, false);
});

test('all 9 standard presets and women garmentScope guard work with 杰威亚标准对照 copy', () => {
  assert.equal(STANDARD_SIZE_PRESETS.length, 9);

  // Verify Men Alpha & Men Knit Chest presets
  const alphaRes = applyStandardPresetToDraft(
    'MEN_TOP_ALPHA',
    'A版',
    [{ sizeId: 's1', sizeName: '170/M' }, { sizeId: 's2', sizeName: '175/L' }],
    {},
  );
  assert.equal(alphaRes.filled, 2);
  assert.deepEqual(alphaRes.next['s1'], { offlineModel: '170/88A', offlineSpec: 'M' });
  assert.deepEqual(alphaRes.next['s2'], { offlineModel: '175/92A', offlineSpec: 'L' });

  const knitRes = applyStandardPresetToDraft(
    'MEN_KNIT_CHEST',
    'B版',
    [{ sizeId: 'k1', sizeName: '105' }, { sizeId: 'k2', sizeName: '110' }],
    {},
  );
  assert.equal(knitRes.filled, 2);
  assert.deepEqual(knitRes.next['k1'], { offlineModel: '165/88B', offlineSpec: '105' });

  // Women group with ALL scope must be blocked
  const womenGroup: LabelSizeDefaultGroup = {
    sizeGroupId: 'sg-women',
    sizeGroupName: '女装尺码组',
    sizes: [
      { sizeId: 'w1', sizeCode: '160', sizeName: '160/M', displayOrder: 1 },
      { sizeId: 'w2', sizeCode: '165', sizeName: '165/L', displayOrder: 2 },
    ],
    fits: [{ fitId: 'fa', fitName: 'A版' }],
    mappings: [],
  };
  const blocked = applyExcelReferenceToDefaultDraft(womenGroup, 'fa', 'ALL', {});
  assert.equal(blocked.blocked, true);
  assert.match(blocked.message, /仅上装.*仅裤装/);

  // Women group with TOP scope fills only empty rows and uses 杰威亚标准对照
  const topFilled = applyExcelReferenceToDefaultDraft(womenGroup, 'fa', 'TOP', {
    w1: { offlineModel: '160/84A', offlineSpec: 'CUSTOM' },
  });
  assert.equal(topFilled.blocked, false);
  if (!topFilled.blocked) {
    assert.equal(topFilled.filled, 1);
    assert.deepEqual(topFilled.next['w1'], { offlineModel: '160/84A', offlineSpec: 'CUSTOM' });
    assert.deepEqual(topFilled.next['w2'], { offlineModel: '165/88A', offlineSpec: 'L' });
    assert.match(topFilled.message, /杰威亚标准对照/);
    assert.doesNotMatch(topFilled.message, /奈爵|杰卫亚/);
  }
});

test('draft dirty detection, sample selection, and override preview work accurately', () => {
  assert.equal(
    isSizeDraftDirty(['s1'], { s1: { offlineModel: '170/88A', offlineSpec: '48' } }, { s1: { offlineModel: '170/88A', offlineSpec: '48' } }),
    false,
  );
  assert.equal(
    isSizeDraftDirty(['s1'], { s1: { offlineModel: '170/88A', offlineSpec: '48' } }, { s1: { offlineModel: '170/92B', offlineSpec: '48' } }),
    true,
  );

  const wsNoFirstBc = makeSampleWorkspace({
    rows: [
      {
        colorId: 'c1',
        colorName: '藏青',
        fitId: 'f1',
        fitName: 'A版',
        cells: [
          { skuId: 's-no', sizeId: 'sz-170', mainBarcode: null, offlineModel: '170/88A', offlineSpec: '48', mappingSource: 'GROUP_DEFAULT' },
          { skuId: 's-ok', sizeId: 'sz-175', mainBarcode: '6900000000999', offlineModel: '175/92A', offlineSpec: '50', mappingSource: 'GROUP_DEFAULT' },
        ],
      },
    ],
  });
  assert.equal(pickSampleForTemplate(wsNoFirstBc, 'PRICE_TAG').mainBarcode, '6900000000999');
  assert.equal(pickSampleForTemplate(wsNoFirstBc, 'CARE_LABEL').sizeName, '170/M');

  assert.equal(
    formatOverridePreviewText('', '', { offlineModel: '170/88A', offlineSpec: '48', overrideModel: '170/90A', overrideSpec: '' }, '170/M'),
    '（沿用默认号型）(48)',
  );
  // Bug 13 regression: one-size (均码 / 无尺码) automatically suppresses group-default height/chest offlineModel, and explicit '-' / '无' clear tokens blank out either field
  assert.equal(
    formatOverridePreviewText('', '均码', { offlineModel: '175/96A', offlineSpec: '50', overrideModel: '', overrideSpec: '' }, '175/L'),
    '均码',
  );
  assert.equal(
    formatOverridePreviewText('-', '50', { offlineModel: '175/96A', offlineSpec: '50', overrideModel: '', overrideSpec: '' }, '175/L'),
    '50',
  );
  assert.equal(
    formatOverridePreviewText('无', '无', { offlineModel: '175/96A', offlineSpec: '50', overrideModel: '', overrideSpec: '' }, '175/L'),
    '（不打印号型规格）',
  );
  assert.equal(isExplicitLabelClearToken('-'), true);
  assert.equal(isExplicitLabelClearToken('无'), true);
  assert.equal(isExplicitLabelClearToken('均码'), false);

  // Scrambled row.cells from DB must still follow workspace.sizes displayOrder in both computeMatrixSummary and pickSampleForTemplate
  const scrambledWs = makeSampleWorkspace({
    sizes: [
      { sizeId: 'sz-160', sizeCode: '201', sizeName: '160/XS', displayOrder: 0 },
      { sizeId: 'sz-180', sizeCode: '205', sizeName: '180/XL', displayOrder: 4 },
      { sizeId: 'sz-205', sizeCode: '210', sizeName: '205/6XL', displayOrder: 9 },
    ],
    rows: [
      {
        colorId: 'c1',
        colorName: '上青色',
        fitId: 'f1',
        fitName: 'A版',
        cells: [
          { skuId: 'sku-205', sizeId: 'sz-205', mainBarcode: '95133001515510', offlineModel: '205/116A', offlineSpec: '62', mappingSource: 'GROUP_DEFAULT' },
          { skuId: 'sku-180', sizeId: 'sz-180', mainBarcode: '95133001515505', offlineModel: '180/96A', offlineSpec: '52', mappingSource: 'GROUP_DEFAULT' },
          { skuId: 'sku-160', sizeId: 'sz-160', mainBarcode: '95133001515501', offlineModel: '160/80A', offlineSpec: '44', mappingSource: 'GROUP_DEFAULT' },
        ],
      },
    ],
  });
  const orderedSummary = computeMatrixSummary(scrambledWs, 'PRICE_TAG', { 'sku-205': '2', 'sku-180': '2', 'sku-160': '2' });
  assert.deepEqual(orderedSummary.printableItems.map(x => x.skuId), ['sku-160', 'sku-180', 'sku-205']);
  const firstSample = pickSampleForTemplate(scrambledWs, 'PRICE_TAG');
  assert.equal(firstSample.sizeName, '160/XS');
  assert.equal(firstSample.offlineModel, '160/80A');
  assert.equal(firstSample.offlineSpec, '44');

  // Fit heading, default group configured counter, and active size scheme detection helpers
  assert.equal(formatFitColumnHeading('A版'), 'A版当前生效');
  assert.equal(formatFitColumnHeading('B型'), 'B型当前生效');
  assert.equal(formatFitColumnHeading('标准'), '标准版型当前生效');
  assert.equal(formatFitColumnHeading(''), '当前生效');
  const menSizes = [
    { sizeId: 's160', sizeName: '160/XS' },
    { sizeId: 's165', sizeName: '165/S' },
    { sizeId: 'sfree', sizeName: '无尺码' },
  ];
  assert.equal(detectActiveSizeScheme(menSizes, 'A版', {}), 'GROUP_DEFAULT');
  const alphaDraft = applyStandardPresetToDraft('MEN_TOP_ALPHA', 'A版', menSizes, {}).next;
  assert.equal(detectActiveSizeScheme(menSizes, 'A版', alphaDraft), 'MEN_TOP_ALPHA');
  assert.equal(
    detectActiveSizeScheme(menSizes, 'A版', { ...alphaDraft, s160: { offlineModel: '160/82A', offlineSpec: 'XS' } }),
    'CUSTOM',
  );

  // WYSIWYG effective-draft helpers: group-default resolution, scheme detection, and save payload diffing
  const groupDef = {
    s160: { offlineModel: '160/80A', offlineSpec: '44' },
    s165: { offlineModel: '165/84A', offlineSpec: '46' },
    sfree: { offlineModel: '', offlineSpec: '无尺码' },
  };
  assert.equal(detectEffectiveSizeScheme(menSizes, 'A版', groupDef, groupDef), 'GROUP_DEFAULT');
  const alphaEffective = applyStandardPresetToDraft('MEN_TOP_ALPHA', 'A版', menSizes, { ...groupDef }).next;
  assert.equal(detectEffectiveSizeScheme(menSizes, 'A版', alphaEffective, groupDef), 'MEN_TOP_ALPHA');
  assert.equal(
    detectEffectiveSizeScheme(menSizes, 'A版', { ...groupDef, s160: { offlineModel: '160/80A', offlineSpec: '' } }, groupDef),
    'CUSTOM',
  );
  const saveSame = buildOverrideSaveItems(menSizes, groupDef, groupDef);
  assert.equal(saveSame.allMatchDefault, true);
  const saveCleared = buildOverrideSaveItems(
    menSizes,
    { ...groupDef, s160: { offlineModel: '160/80A', offlineSpec: '' }, s165: { offlineModel: '165/86A', offlineSpec: '46' } },
    groupDef,
  );
  assert.equal(saveCleared.allMatchDefault, false);
  assert.deepEqual(saveCleared.items[0], { sizeId: 's160', offlineModel: '', offlineSpec: '-' });
  assert.deepEqual(saveCleared.items[1], { sizeId: 's165', offlineModel: '165/86A', offlineSpec: '' });
  assert.deepEqual(saveCleared.items[2], { sizeId: 'sfree', offlineModel: '', offlineSpec: '' });
  assert.equal(formatEffectiveSizePreview('160/80A', '44', '160/XS'), '160/80A(44)');
  assert.equal(formatEffectiveSizePreview('160/80A', '', '160/XS'), '160/80A');
  assert.equal(formatEffectiveSizePreview('', '', '160/XS'), '160/XS');

  const resolvedDef = resolveFitGroupDefaultDraft(
    makeSampleWorkspace({
      sizeGroupId: 'sg-men-top',
      garmentScope: 'TOP',
      sizes: [{ sizeId: 'sz-170', sizeCode: '170', sizeName: '170/M', displayOrder: 1 }],
    }),
    [{
      sizeGroupId: 'sg-men-top',
      sizeGroupName: '男装上衣',
      sizes: [{ sizeId: 'sz-170', sizeCode: '170', sizeName: '170/M', displayOrder: 1 }],
      fits: [{ fitId: 'f-a', fitName: 'A版' }],
      mappings: [
        { fitId: null, garmentScope: 'ALL', sizeId: 'sz-170', offlineModel: '170/88A', offlineSpec: '48' },
        { fitId: 'f-a', garmentScope: 'TOP', sizeId: 'sz-170', offlineModel: '170/90A', offlineSpec: '48T' },
      ],
    }],
    'f-a',
  );
  assert.deepEqual(resolvedDef['sz-170'], { offlineModel: '170/90A', offlineSpec: '48T' });
  const effBase = buildEffectiveSizeDraft(
    makeSampleWorkspace({
      sizes: [{ sizeId: 'sz-170', sizeCode: '170', sizeName: '170/M', displayOrder: 1 }],
      fitSizeMappings: [{
        fitId: 'f-a',
        fitName: 'A版',
        items: [{ sizeId: 'sz-170', sizeName: '170/M', offlineModel: '170/88A', offlineSpec: '48', overrideModel: '', overrideSpec: '', isOverridden: false, sampleBarcode: null }],
      }],
    }),
    'f-a',
  );
  assert.deepEqual(effBase['sz-170'], { offlineModel: '170/88A', offlineSpec: '48' });
  assert.equal(
    countConfiguredDefaultSizes({
      sizeGroupId: 'sg-1',
      sizeGroupName: '男装上衣尺码',
      sizes: [
        { sizeId: 's1', sizeCode: '201', sizeName: '160/XS', displayOrder: 0 },
        { sizeId: 's2', sizeCode: '202', sizeName: '165/S', displayOrder: 1 },
        { sizeId: 's3', sizeCode: '900', sizeName: '无尺码', displayOrder: 2 },
      ],
      fits: [],
      mappings: [
        { sizeId: 's1', fitId: null, garmentScope: 'ALL', offlineModel: '160/80A', offlineSpec: '44' },
        { sizeId: 's1', fitId: 'f1', garmentScope: 'ALL', offlineModel: '160/84B', offlineSpec: '44' },
        { sizeId: 's2', fitId: null, garmentScope: 'ALL', offlineModel: '', offlineSpec: '' },
      ],
    }),
    1,
  );
});

test('v2 label printing guards: registered route, zero legacy controls/brand names, and intact print safety state machine', () => {
  const root = process.cwd();
  const labelsDir = path.join(root, 'apps/web/src/v2/pages/labels');
  const files = fs.readdirSync(labelsDir).filter(f => f.endsWith('.ts') || f.endsWith('.tsx'));
  assert.ok(files.length >= 6);

  for (const file of files) {
    const src = fs.readFileSync(path.join(labelsDir, file), 'utf8');
    assert.doesNotMatch(src, /\bwindow\.confirm\s*\(/, `${file} must not use native window.confirm`);
    assert.doesNotMatch(src, /<select\b/, `${file} must not use native <select>`);
    // Guard against stale brand names in UI copy (storage key naijue_lbl_batch is an internal compatibility key)
    const stripped = src.replace(/naijue_lbl_batch|naijue-erp/g, '');
    assert.doesNotMatch(stripped, /奈爵|杰卫亚/, `${file} must not contain stale brand names`);
  }

  const registrySrc = fs.readFileSync(path.join(root, 'apps/web/src/v2/app/registry.ts'), 'utf8');
  assert.match(registrySrc, /key:\s*'label-printing'/);

  const modalSrc = fs.readFileSync(path.join(labelsDir, 'LabelPrintModalV2.tsx'), 'utf8');
  for (const token of [
    'setLabelPrintActive(true)',
    'setLabelPrintActive(false)',
    'beforeunload',
    'sessionStorage',
    'reconcileAttemptedJobs',
    'checkLabelBridgeCompletedJobs',
    'uncertainSkuIds',
    'expectedTemplateId',
    'expectedSha256',
    'expectedVersion',
    'openLocalPrinterPreferences',
    'selfUpdateLocalPrintHelper',
    'downloadBtwFileToBrowser',
  ]) {
    assert.ok(modalSrc.includes(token), `LabelPrintModalV2 must retain ${token}`);
  }

  const pageSrc = fs.readFileSync(path.join(labelsDir, 'LabelPrintingPageV2.tsx'), 'utf8');
  assert.ok(pageSrc.includes('registerLeaveGuard'), 'LabelPrintingPageV2 must register V2 leave guard');
  assert.ok(pageSrc.includes('UiProductPicker'), 'LabelPrintingPageV2 must reuse UiProductPicker');
  // Regression guards from independent read-only audit:
  assert.doesNotMatch(pageSrc, /useEffect\([^)]*onRouteChange\s*\(/s, 'LabelPrintingPageV2 must not call onRouteChange inside useEffect (breaks browser back/reset)');
  assert.ok(pageSrc.includes('请先在上方表格中填写打印张数') && !pageSrc.includes('请先在下方表格中填写打印张数'), 'LabelPrintingPageV2 footer hint must point to the matrix above it');
  assert.ok(modalSrc.includes('errorMsg || uncertainSkuIds.length > 0'), 'LabelPrintModalV2 must keep uncertainSkuIds recovery UI visible even if errorMsg is cleared');
  assert.match(modalSrc, /selfUpdateLocalPrintHelper\(bridge\)[\s\S]*?applyBridgeStatus\(st\)/, 'LabelPrintModalV2 must auto-pick default printer via pickPreferredLabelPrinter after self-update');
  assert.match(modalSrc, /api\.resolvePrintBatch\([\s\S]*?ctrl\.signal\s*,?\s*\)/, 'LabelPrintModalV2 must pass ctrl.signal to api.resolvePrintBatch inside print loop');

  for (const drawerFile of ['ProductTemplateDrawerV2.tsx', 'SizeDefaultsDrawerV2.tsx']) {
    const dSrc = fs.readFileSync(path.join(labelsDir, drawerFile), 'utf8');
    assert.doesNotMatch(dSrc, /\{\s*value:\s*''\s*,\s*label:/, `${drawerFile} must use non-empty sentinel values for UiSelect choices`);
  }

  // Visual & layout regression guards from audit:
  const cssSrc = fs.readFileSync(path.join(labelsDir, 'labels.css'), 'utf8');
  assert.doesNotMatch(cssSrc, /#[0-9a-fA-F]{3,8}\b/, 'labels.css must not hardcode raw hex color values; use --nj-* tokens');
  assert.match(cssSrc, /\.lbl-drawer-stack\s*\{[^}]*overflow-y:\s*auto/s, 'drawer body stack must scroll vertically so 11+ sizes are never clipped');
  assert.match(cssSrc, /\.lbl-drawer-stack\s*\{[^}]*padding:/s, 'drawer body stack must keep standard inner padding');
  assert.match(cssSrc, /\.lbl-drawer-stack\s*>\s*\*\s*\{[^}]*flex-shrink:\s*0/s, 'drawer stack children must not shrink inside flex scroll container');
  assert.match(cssSrc, /\.lbl-width-chip:not\(\.is-active\)/, 'inactive width chip hover must not override active chip text color');
  assert.ok(modalSrc.includes('sortLabelPrintBatchItems'), 'LabelPrintModalV2 must preserve deterministic size order');
  const tplDrawerSrc = fs.readFileSync(path.join(labelsDir, 'ProductTemplateDrawerV2.tsx'), 'utf8');
  assert.ok(tplDrawerSrc.includes('特例配置'), 'ProductTemplateDrawerV2 must act as the focused 特例配置 drawer');
  assert.ok(tplDrawerSrc.includes('GROUP_DEFAULT'), 'ProductTemplateDrawerV2 must include size-group default in the scheme selector');
  assert.ok(tplDrawerSrc.includes('编辑特例'), 'ProductTemplateDrawerV2 must default to read-only table with 编辑特例 button in footer');
  assert.ok(!tplDrawerSrc.includes('完成编辑'), 'ProductTemplateDrawerV2 must use clean 2-state 编辑特例 -> 取消/保存 flow without 完成编辑');
  assert.ok(!tplDrawerSrc.includes('填 - 清空'), 'ProductTemplateDrawerV2 must use WYSIWYG blank clearing instead of - sentinel instructions');
  assert.ok(!tplDrawerSrc.includes('value=""'), 'ProductTemplateDrawerV2 must not render an empty-value UiSelect that looks unfilled');
  assert.ok(!tplDrawerSrc.includes('模板配置'), 'Template management must live directly on LabelPrintingPageV2, not inside the override drawer');
  assert.ok(pageSrc.includes('特例配置'), 'LabelPrintingPageV2 must expose 特例配置 drawer entry');
  assert.ok(pageSrc.includes('打开模板') && pageSrc.includes('重新上传'), 'LabelPrintingPageV2 must label template actions 打开模板 and 重新上传');
  assert.ok(!pageSrc.includes('查看模板'), 'LabelPrintingPageV2 must omit removed 查看模板 button');
  assert.ok(pageSrc.includes('uploadBarTenderEdit') && pageSrc.includes('lastSyncedSha256'), 'LabelPrintingPageV2 must auto-upload debounced BarTender saves');
  assert.ok(pageSrc.includes('handleUploadTemplate') && pageSrc.includes('handleConfirmDeleteTemplate'), 'LabelPrintingPageV2 must manage template upload/replace/delete inline');
  assert.ok(pageSrc.includes('workspaceMatchesKind'), 'LabelPrintingPageV2 must gate upload/missing-template actions on workspaceMatchesKind');
  assert.ok(pageSrc.includes("activeTemplate ? (activeTemplate.careWidth ?? '') : pendingCareWidth"), 'LabelPrintingPageV2 must not let stale pendingCareWidth override an existing null-width template');
  assert.ok(pageSrc.includes('careWidth: template.careWidth ?? null') && pageSrc.includes('careWidth: editSession.careWidth ?? null'), 'LabelPrintingPageV2 must preserve careWidth in LabelBarTenderEditSession across BarTender local edits');
  assert.ok(pageSrc.includes('const nextWidth = rawVal === UNSET_CARE_WIDTH ? \'\' : rawVal.trim()') && pageSrc.includes('careWidth: nextWidth || null'), 'LabelPrintingPageV2 careWidth dropdown must allow selecting 未标注 to clear care_width');
  assert.doesNotMatch(pageSrc, /placeholder="0"/, 'Matrix quantity inputs must default to blank instead of placeholder 0');
  assert.ok(modalSrc.includes('showProductCol'), 'LabelPrintModalV2 must hide redundant product column on single-product batches');
  assert.ok(modalSrc.includes('allVisibleCompleted') && modalSrc.includes('再次打印'), 'LabelPrintModalV2 must remain clickable for re-printing after a batch completes');
  assert.match(modalSrc, /reconcileAttemptedJobs\(ctrl\.signal,\s*printedCounts,\s*activeSessionId\)[\s\S]*?if\s*\(isReprint\)/, 'LabelPrintModalV2 must reconcile attempted jobs before resetting counts for re-print');
  assert.doesNotMatch(pageSrc, /setInterval\([\s\S]*?pollLabelBarTenderEdit/, 'LabelPrintingPageV2 must use non-overlapping setTimeout polling for BarTender auto-upload');
  assert.doesNotMatch(tplDrawerSrc, /readDefaultSizeMappings\(\)\.catch/, 'ProductTemplateDrawerV2 must not swallow readDefaultSizeMappings failures');
  assert.match(cssSrc, /\.lbl-matrix-surface\s*\{[^}]*border-bottom:\s*0/, 'Matrix frame must sit flush against bottom footer bar matching Inventory');
  assert.match(cssSrc, /\.lbl-drawer\s+\.nj-select\.arco-select:not\(\.nj-select--inline\)\s+\.arco-select-view/, 'Drawer selects must use unified V2 white-bordered form surface');
  const defaultsDrawerSrc = fs.readFileSync(path.join(labelsDir, 'SizeDefaultsDrawerV2.tsx'), 'utf8');
  assert.ok(defaultsDrawerSrc.includes('尺码组+版型+上下装'), 'SizeDefaultsDrawerV2 footer must document garmentScope priority');

  // Verify deterministic print batch sorting & contextual default model placeholders
  const sorted = sortLabelPrintBatchItems(
    [
      { skuId: 's3', productCode: 'A', colorName: '黑', fitName: 'A版', sizeName: '180/XL' },
      { skuId: 's1', productCode: 'A', colorName: '黑', fitName: 'A版', sizeName: '160/XS' },
      { skuId: 's2', productCode: 'A', colorName: '黑', fitName: 'A版', sizeName: '170/M' },
    ],
    [{ skuId: 's1' }, { skuId: 's2' }, { skuId: 's3' }],
  );
  assert.deepEqual(sorted.map(x => x.skuId), ['s1', 's2', 's3']);
  assert.equal(getDefaultModelPlaceholder('女装尺码组', 'TOP', '160/M'), '如 160/84A');
  assert.equal(getDefaultModelPlaceholder('女装尺码组', 'BOTTOM', '160/M'), '如 160/68A');
  assert.equal(getDefaultModelPlaceholder('女装尺码组', 'TOP', '无尺码'), '可留空');
  assert.equal(getDefaultModelPlaceholder('男装上衣', 'TOP', '175/L'), '如 175/92A');

  const docModal = 'apps/web/src/v2/pages/labels/DocumentLabelModalHostV2.tsx';
  const docModalSrc = fs.readFileSync(path.join(root, docModal), 'utf8');
  assert.ok(docModalSrc.includes('LabelPrintModalV2'), `${docModal} must use LabelPrintModalV2`);
  assert.ok(!docModalSrc.includes("from '../../../app/runtime/labels/label-print-modal.tsx'"), `${docModal} should not import legacy LabelPrintModal`);
  for (const retiredDuplicate of [
    'apps/web/src/v2/pages/transfer/TransferLabelModalV2.tsx',
    'apps/web/src/v2/pages/purchase/PurchaseLabelModalV2.tsx',
    'apps/web/src/v2/pages/sales/SalesLabelModalV2.tsx',
  ]) {
    assert.equal(fs.existsSync(path.join(root, retiredDuplicate)), false, `${retiredDuplicate} must stay deleted in favor of DocumentLabelModalHostV2`);
  }

  // Regression guard: Windows print helper v16 split-box & dual-inline care-label model/spec/color patching
  assert.ok(CURRENT_WIN_HELPER_VERSION >= 16, 'CURRENT_WIN_HELPER_VERSION must be >= 16 for split-box care-label patching');
  assert.ok(modalSrc.includes('modelText: selectedItem.offlineModel') && modalSrc.includes('specText: selectedItem.offlineSpec'), 'LabelPrintModalV2 preview must pass separate modelText and specText');
  assert.ok(modalSrc.includes('modelText: it.offlineModel') && modalSrc.includes('specText: it.offlineSpec'), 'LabelPrintModalV2 print must pass separate modelText and specText');
  const winBat = buildLocalPrintHelperScript('windows', 'https://1n5635n614.goho.co').content;
  const marker = '::NAIJUE_B64_START::\r\n';
  const b64Idx = winBat.indexOf(marker);
  assert.ok(b64Idx > 0, 'Windows helper .bat must embed base64 PowerShell payload');
  const ps1 = Buffer.from(winBat.slice(b64Idx + marker.length).replace(/\s+/g, ''), 'base64').toString('utf8');
  assert.ok(ps1.includes(`version=${CURRENT_WIN_HELPER_VERSION};`), 'Windows helper /health must report CURRENT_WIN_HELPER_VERSION');
  assert.ok(ps1.includes(`if($targetVer -le ${CURRENT_WIN_HELPER_VERSION})`), 'Windows helper /self-update guard must match CURRENT_WIN_HELPER_VERSION');
  for (const psToken of ['Resolve-BtSplitSize', 'Test-BtBoilerplate', '1000000', 'DataSource|Position', '$splitModelObjs', '$splitSpecObjs', '$splitColorObjs', '$stTrim -ceq [string]$splitColorObjs[$curTextIdx]', '$hasDualInline', "PSObject.Properties['modelText']", "PSObject.Properties['specText']"]) {
    assert.ok(ps1.includes(psToken), `Windows helper PS1 must contain ${psToken}`);
  }
  // Verify balanced braces and valid regex escape sequences inside generated PS1
  assert.ok(ps1.includes("'^[ \\t]*\\d{3}/\\d{2,3}[A-Za-z][ \\t]*$'"), 'PS1 $reModelBox must preserve literal regex backslashes');
  assert.ok(ps1.includes("'(^|[\\r\\n])([ \\t]*号型[ \\t]*[-:：;][ \\t]*)\\S[^\\r\\n]*'"), 'PS1 $reSizeModelOnly must preserve literal regex backslashes');
  const capsuleSrc = fs.readFileSync(path.join(labelsDir, 'LabelHelperCapsuleV2.tsx'), 'utf8');
  assert.ok(capsuleSrc.includes('可升级'), 'LabelHelperCapsuleV2 must surface upgrade badge when helper is outdated');
});

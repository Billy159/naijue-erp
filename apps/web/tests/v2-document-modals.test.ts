import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import {
  DOCUMENT_HISTORY_ACTION_LABELS,
  formatDocumentHistoryTime,
  formatDocumentHistoryVersionChange,
  isValidDocumentLabelQuantity,
  mergeDocumentLabelLines,
} from '../src/v2/ui/document-modal-core.ts';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');

test('history keeps the support ID on the version tooltip only', () => {
  const src = fs.readFileSync(path.join(repoRoot, 'apps/web/src/v2/ui/document-modals.tsx'), 'utf8');
  assert.doesNotMatch(src, /操作单号|dataIndex: 'operationId'/);
  assert.ok(src.includes('title={r.operationId ? `操作记录号：${r.operationId}` : undefined}'));
});

test('mergeDocumentLabelLines aggregates by skuId, strips return minus sign, and flags >1,000,000 or non-integer quantities', () => {
  const merged = mergeDocumentLabelLines([
    { skuId: 'sku-1', productCode: 'A01', productName: '夹克', colorName: '藏青', fitName: 'A版', sizeName: '175/L', quantity: '3' },
    { skuId: 'sku-1', productCode: 'A01', productName: '夹克', colorName: '藏青', fitName: 'A版', sizeName: '175/L', quantity: '-2' },
    { skuId: 'sku-2', productCode: 'A01', productName: '夹克', colorName: '藏青', fitName: 'A版', sizeName: '180/XL', quantity: '0' },
    { skuId: 'sku-3', productCode: 'A01', productName: '夹克', colorName: '藏青', fitName: 'A版', sizeName: '185/2XL', quantity: '  ' },
  ]);
  assert.equal(merged.overLimit, false);
  assert.deepEqual(merged.rows, [
    {
      skuId: 'sku-1',
      productCode: 'A01',
      productName: '夹克',
      colorName: '藏青',
      fitName: 'A版',
      sizeName: '175/L',
      quantity: 5,
      rawQtyText: '5',
    },
  ]);

  const over = mergeDocumentLabelLines([
    { skuId: 'sku-9', productCode: 'B02', productName: '长裤', colorName: '黑', fitName: '标准', sizeName: '34', quantity: '600000' },
    { skuId: 'sku-9', productCode: 'B02', productName: '长裤', colorName: '黑', fitName: '标准', sizeName: '34', quantity: '400001' },
  ]);
  assert.equal(over.overLimit, true);
  assert.equal(over.rows[0]?.quantity, 0);
  assert.equal(over.rows[0]?.rawQtyText, '1000001');

  const invalid = mergeDocumentLabelLines([
    { skuId: 'sku-x', productCode: 'B02', productName: '长裤', colorName: '黑', fitName: '标准', sizeName: '34', quantity: '1.5' },
  ]);
  assert.equal(invalid.overLimit, true);
  assert.equal(invalid.rows.length, 0);
});

test('isValidDocumentLabelQuantity accepts empty or 0..1,000,000 integers and rejects malformed inputs', () => {
  assert.equal(isValidDocumentLabelQuantity(''), true);
  assert.equal(isValidDocumentLabelQuantity('   '), true);
  assert.equal(isValidDocumentLabelQuantity('0'), true);
  assert.equal(isValidDocumentLabelQuantity('1'), true);
  assert.equal(isValidDocumentLabelQuantity('1000000'), true);
  assert.equal(isValidDocumentLabelQuantity('1000001'), false);
  assert.equal(isValidDocumentLabelQuantity('-1'), false);
  assert.equal(isValidDocumentLabelQuantity('12.3'), false);
});

test('document history formatters render canonical Beijing timestamps, action labels, and version transitions', () => {
  assert.equal(DOCUMENT_HISTORY_ACTION_LABELS.CREATE, '创建');
  assert.equal(DOCUMENT_HISTORY_ACTION_LABELS.SAVE, '保存修改');
  assert.equal(DOCUMENT_HISTORY_ACTION_LABELS.APPROVE, '审核');
  assert.equal(DOCUMENT_HISTORY_ACTION_LABELS.UNAPPROVE, '弃审');
  assert.equal(DOCUMENT_HISTORY_ACTION_LABELS.VOID, '删除');

  assert.equal(formatDocumentHistoryTime(null), '—');
  assert.equal(formatDocumentHistoryTime('not-a-date'), 'not-a-date');
  assert.equal(formatDocumentHistoryTime('2026-05-01T01:02:03.000Z', 'beijing-second'), '2026-05-01 09:02:03');
  assert.match(formatDocumentHistoryTime('2026-05-01T01:02:03.000Z', 'local-minute'), /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/);

  assert.equal(formatDocumentHistoryVersionChange(null, 1), '→ v1');
  assert.equal(formatDocumentHistoryVersionChange(2, 3), 'v2 → v3');
});

test('V2 document modals stay canonicalized without duplicate per-page history, batch, label, or slip-bridge implementations', () => {
  const retiredFiles = [
    'apps/web/src/v2/pages/transfer/TransferHistoryModalV2.tsx',
    'apps/web/src/v2/pages/sales/SalesHistoryModalV2.tsx',
    'apps/web/src/v2/pages/purchase/PurchaseHistoryModalV2.tsx',
    'apps/web/src/v2/pages/transfer/TransferBatchDialogs.tsx',
    'apps/web/src/v2/pages/sales/SalesBatchDialogs.tsx',
    'apps/web/src/v2/pages/purchase/PurchaseBatchDialogsV2.tsx',
    'apps/web/src/v2/pages/transfer/TransferLabelModalV2.tsx',
    'apps/web/src/v2/pages/sales/SalesLabelModalV2.tsx',
    'apps/web/src/v2/pages/purchase/PurchaseLabelModalV2.tsx',
  ];
  for (const rel of retiredFiles) {
    assert.equal(fs.existsSync(path.join(repoRoot, rel)), false, `${rel} must remain deleted in favor of canonical V2 document modals`);
  }

  for (const slipModal of [
    'apps/web/src/v2/pages/transfer/TransferSlipPrintModalV2.tsx',
    'apps/web/src/v2/pages/purchase/PurchaseSlipPrintModalV2.tsx',
    'apps/web/src/v2/pages/sales/SalesSlipPrintModalV2.tsx',
  ]) {
    const src = fs.readFileSync(path.join(repoRoot, slipModal), 'utf8');
    assert.ok(src.includes('UiSlipPrintModalShell'), `${slipModal} must delegate bridge & layout settings to UiSlipPrintModalShell`);
    assert.ok(!src.includes('probeLocalPrintBridge'), `${slipModal} must not duplicate local-print-bridge lifecycle`);
    assert.ok(!src.includes('sendToLocalPrintBridge'), `${slipModal} must not duplicate local-print-bridge dispatch`);
  }

  for (const scanPane of [
    'apps/web/src/v2/pages/transfer/TransferScanPaneV2.tsx',
    'apps/web/src/v2/pages/purchase/PurchaseScanPaneV2.tsx',
    'apps/web/src/v2/pages/sales/SalesScanPaneV2.tsx',
  ]) {
    const src = fs.readFileSync(path.join(repoRoot, scanPane), 'utf8');
    assert.ok(src.includes('playScanErrorBeep'), `${scanPane} must use canonical playScanErrorBeep`);
    assert.ok(!src.includes('function playErrorBeep'), `${scanPane} must not define local duplicate playErrorBeep`);
  }
});

test('delete replaces void: web UI contains no 作废 copy and status choices exclude VOID', () => {
  const docsSrc = fs.readFileSync(path.join(repoRoot, 'apps/web/src/v2/ui/Documents.tsx'), 'utf8');
  assert.match(docsSrc, /return \['DRAFT','APPROVED'\]\.map/);
  const offenders: string[] = [];
  const walk = (dir: string): void => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) { walk(full); continue; }
      if (!/\.(ts|tsx|css)$/.test(entry.name) || /\.test\.ts$/.test(entry.name)) continue;
      if (fs.readFileSync(full, 'utf8').includes('作废')) offenders.push(path.relative(repoRoot, full));
    }
  };
  walk(path.join(repoRoot, 'apps/web/src'));
  assert.deepEqual(offenders, [], `Found retired 作废 copy in web source: ${offenders.join(', ')}`);
});

test('UiPagination allows clicking page 1 to recover when external current exceeds total pages', async () => {
  const { JSDOM } = createRequire(import.meta.url)('jsdom');
  const bundle = await build({
    stdin: {
      contents: `
        export { createRoot } from 'react-dom/client';
        export { createElement } from 'react';
        export { UiPagination } from './apps/web/src/v2/ui/list.tsx';
      `,
      resolveDir: repoRoot,
      loader: 'tsx',
    },
    bundle: true,
    write: false,
    format: 'iife',
    globalName: 'uiPaginationTest',
    jsx: 'automatic',
    define: { 'process.env.NODE_ENV': '"production"' },
    loader: { '.css': 'empty' },
  });

  const dom = new JSDOM('<div id="root"></div>', {
    url: 'https://erp.invalid/v2/',
    pretendToBeVisual: true,
    runScripts: 'outside-only',
  });
  const w = dom.window as unknown as Window & typeof globalThis;
  const doc = w.document;
  const mod = (w as unknown as { eval: (code: string) => any }).eval(bundle.outputFiles[0]!.text + '\nuiPaginationTest');
  const clickedPages: number[] = [];
  const root = mod.createRoot(doc.getElementById('root')!);
  try {
    root.render(mod.createElement(mod.UiPagination, {
      total: 20,
      current: 2,
      pageSize: 20,
      onPageChange: (next: number) => clickedPages.push(next),
      onPageSizeChange: () => {},
    }));
    for (let i = 0; i < 60 && !doc.querySelector('.arco-pagination-item'); i++) await delay(10);
    const pageOneItem = Array.from(doc.querySelectorAll<HTMLElement>('.arco-pagination-item')).find(el => el.textContent?.trim() === '1');
    assert.ok(pageOneItem, 'page 1 item should render');
    pageOneItem.click();
    await delay(10);
    assert.deepEqual(clickedPages, [1], 'clicking page 1 when external current=2 exceeds pages=1 must emit onPageChange(1)');
  } finally {
    root.unmount();
    dom.window.close();
  }
});

test('sales and transfer drawers preserve notice across auto re-edit after existing-draft approve rejection and clear on switch', () => {
  for (const rel of [
    'apps/web/src/v2/pages/sales/SalesDetailDrawerV2.tsx',
    'apps/web/src/v2/pages/transfer/TransferDetailDrawerV2.tsx',
  ]) {
    const src = fs.readFileSync(path.join(repoRoot, rel), 'utf8');
    const continueIdx = src.indexOf('const continueSavedApprove = useCallback');
    assert.ok(continueIdx > 0, `${rel} must define continueSavedApprove`);
    const approveNewIdx = src.indexOf('const approveNewlyCreated = useCallback', continueIdx);
    const continueSlice = src.slice(continueIdx, approveNewIdx);
    assert.equal(
      (continueSlice.match(/preserveInitialNoticeRef\.current = true;/g) ?? []).length,
      3,
      `${rel} continueSavedApprove must preserve notice across all 3 auto re-edit branches (stale draft, changed, rejected)`,
    );
    assert.ok(
      src.includes('if (!p.visible) {\n      preserveInitialNoticeRef.current = false;\n      return;\n    }'),
      `${rel} must clear preserveInitialNoticeRef when drawer closes`,
    );
  }
});

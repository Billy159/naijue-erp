import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import test from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { build } from 'esbuild';

for (const kind of ['purchase', 'purchase-return', 'transfer', 'sales']) test(`${kind} scan confirms each hit, honors mute and undoes only the latest hit once`, async () => {
  const { JSDOM } = createRequire(import.meta.url)('jsdom');
  const bundle = await build({
    stdin: {
      resolveDir: import.meta.dirname, loader: 'tsx',
      contents: `
        import { createRoot } from 'react-dom/client';
        import { useState } from 'react';
        import { SalesScanEditablePaneV2 } from '../src/v2/pages/sales/SalesScanPaneV2.tsx';
        import { V2SalesMatrixSession } from '../src/v2/pages/sales/session.ts';
        import { TransferScanEditablePaneV2 } from '../src/v2/pages/transfer/TransferScanPaneV2.tsx';
        import { TransferProposalSession } from '../src/current-form/transfer-proposal.ts';
        import { PurchaseScanEditablePaneV2 } from '../src/v2/pages/purchase/PurchaseScanPaneV2.tsx';
        export { playScanErrorBeep } from '../src/v2/ui/scan-feedback.tsx';
        export const rowsRef = { current: [] };
        const sku = { id: 'sku', productId: 'product', productCode: 'A01', productName: '夹克',
          sizeGroupId: 'g', colorId: 'c', fitId: 'f', sizeId: 'm', sizeName: 'M' };
        const scope = { identity: { role: "ADMIN", roles: ["ADMIN"] }, active: true, signal: new AbortController().signal };
        export const barcodeQueries = [];
        async function readBarcode(query) {
          barcodeQueries.push(query);
          return { state: 'FOUND', barcode: query.barcode, sku };
        }
        function Harness() {
          const [rows, setRows] = useState(rowsRef.current);
          return <PurchaseScanEditablePaneV2 scope={scope} rowsRef={rowsRef} rows={rows}
            currentForm={{ readBarcode }}
            businessType={"${kind}" === "purchase-return" ? "RETURN" : "PURCHASE"} sizeGroups={new Map()} sizeNames={{}} netQtyText="0"
            onScanGuardChange={() => {}} onRememberSizeName={() => {}} onResolveProductDefault={async () => '10.00'}
            onApplyRows={next => { rowsRef.current = next; setRows(next); }} />;
        }
        export const root = createRoot(document.getElementById('root'));
        export let reads = 0;
        export const session = new TransferProposalSession(scope, {
          readProductSkus: async () => { if (++reads > 1) throw Error('offline'); return { page: 1, pageSize: 20, exactTotal: 1n, items: [sku] }; },
          readBarcode,
        });
        export const sales = new V2SalesMatrixSession(scope, {
          readBarcode,
        });
        sales.setHeader({ orderDiscount: '2.00' });
        root.render('${kind}' === 'sales'
          ? <SalesScanEditablePaneV2 session={sales} controller={sales.createScanner('IN')} direction="IN" busy={false} onClose={() => {}} />
          : '${kind}' === 'transfer'
          ? <TransferScanEditablePaneV2 session={session} controller={session.createScanner()} busy={false} onClose={() => {}} />
          : <Harness />);
      `,
    },
    bundle: true, write: false, format: 'iife', globalName: 'scanTest', jsx: 'automatic',
    define: { 'process.env.NODE_ENV': '"production"' }, loader: { '.css': 'empty' },
  });
  const dom = new JSDOM('<div id="root"></div>', { url: 'https://erp.invalid/', pretendToBeVisual: true, runScripts: 'outside-only' });
  const w = dom.window;
  w.structuredClone = structuredClone;
  w.HTMLElement.prototype.scrollIntoView = () => {};
  const tones: number[] = [];
  let contexts = 0;
  w.AudioContext = class {
    constructor() { contexts++; }
    currentTime = 0;
    createOscillator() {
      return { frequency: { setValueAtTime: (hz: number) => tones.push(hz), linearRampToValueAtTime() {} }, connect() {}, start() {}, stop() {} };
    }
    createGain() {
      return { gain: { setValueAtTime() {}, linearRampToValueAtTime() {}, exponentialRampToValueAtTime() {} }, connect() {} };
    }
  };
  const app = w.eval(bundle.outputFiles[0]!.text + '\nscanTest');
  const waitFor = async (ready: () => boolean) => {
    for (let i = 0; i < 100 && !ready(); i++) await delay(10);
    assert.ok(ready(), w.document.body.textContent);
  };
  const input = () => w.document.querySelector('input[aria-label$="扫码条码输入"]');
  const quantity = () => kind === 'sales'
    ? app.sales.getSnapshot().draft.rows[0]?.sizeQuantities.m
    : kind === 'transfer'
    ? app.session.getSnapshot().draft.lines[0]?.quantity
    : app.rowsRef.current[0]?.cells.m.quantity;
  const undo = () => w.document.querySelector('.td-scan-card.is-success button');
  const scan = async (qty: string, getQty = quantity) => {
    Object.getOwnPropertyDescriptor(w.HTMLInputElement.prototype, 'value')!.set!.call(input(), '12345');
    input().dispatchEvent(new w.Event('input', { bubbles: true }));
    input().dispatchEvent(new w.KeyboardEvent('keydown', { key: 'Enter', keyCode: 13, bubbles: true }));
    await waitFor(() => getQty() === qty && undo() && !undo().disabled);
  };
  try {
    await waitFor(() => !!input());
    const first = kind === 'sales' || kind === 'purchase-return' ? '-1' : '1';
    await scan(first);
    assert.equal(app.barcodeQueries.length, 1);
    assert.equal(app.barcodeQueries[0].includeProductSkus, true);
    app.playScanErrorBeep();
    assert.deepEqual(tones, [880, 220]);
    assert.equal(contexts, 1);
    const toggle = w.document.querySelector('button[aria-pressed="true"]');
    toggle.click();
    await waitFor(() => toggle.getAttribute('aria-pressed') === 'false');
    assert.equal(w.localStorage.getItem('nj.erp.scanSoundMuted'), '1');
    if (kind === 'sales') {
      assert.equal(app.sales.getSnapshot().draft.orderDiscount, '0.00');
      undo().click();
      await waitFor(() => !undo());
      assert.equal(app.sales.getSnapshot().draft.rows.length, 0);
      assert.equal(app.sales.getSnapshot().draft.orderDiscount, '2.00');
      await scan(first);
    }
    await scan(first === '-1' ? '-2' : '2');
    app.playScanErrorBeep();
    assert.deepEqual(tones, [880, 220]);
    const button = undo();
    button.click();
    button.click();
    await waitFor(() => !undo());
    assert.equal(quantity(), first);
    assert.match(w.document.body.textContent, /已撤销刚才扫入的 1 件/);
    if (kind === 'transfer') {
      await scan('2');
      app.session.setQuantity('sku', '5');
      await waitFor(() => undo()?.disabled);
      undo().click();
      assert.equal(quantity(), '5');
      app.session.removeLine('sku');
      await scan('1');
      undo().click();
      await waitFor(() => !undo());
      assert.equal(app.session.getSnapshot().draft.lines.length, 0);
      const { rowId } = await app.session.addPendingRowDirect({ id: 'product', code: 'A01', name: '夹克', sizeGroupId: 'g' });
      const group = { id: 'g', sizes: [{ id: 'm' }, { id: 'l' }] };
      assert.ok(app.session.setPendingRowSizeQuantity(rowId, group, 'l', '4'));
      const prior = app.session.getSnapshot();
      const restore = app.session.deleteRowWithUndo({ pendingId: rowId });
      assert.equal(app.session.getSnapshot().pendingRows.length, 0);
      assert.equal(restore(), true);
      assert.equal(app.session.getSnapshot().pendingRows[0], prior.pendingRows[0]);
      assert.equal(app.reads, 1);
      const restored = app.session.getSnapshot();
      await scan('1');
      const promoted = app.session.getSnapshot();
      assert.equal(promoted.pendingRows.length, 0);
      assert.equal(Object.values<any>(promoted.matrixQuantities)[0].quantity, '4');
      undo().click();
      await waitFor(() => !undo());
      const remaining = app.session.getSnapshot();
      for (const key of ['draft', 'matrixQuantities', 'pendingRows']) assert.equal(remaining[key], restored[key]);
      assert.equal(remaining.pendingRows[0].sizeQuantities.l, '4');
      await scan('1');
      const groupBefore = app.session.getSnapshot();
      const restoreGroup = app.session.deleteRowWithUndo({ group: JSON.stringify(['product', 'c', 'f', 'g']) });
      assert.equal(app.session.getSnapshot().draft.lines.length, 0);
      assert.equal(Object.keys(app.session.getSnapshot().matrixQuantities).length, 0);
      assert.equal(restoreGroup(), true);
      assert.deepEqual(app.session.getSnapshot().draft.lines, groupBefore.draft.lines);
      assert.deepEqual(app.session.getSnapshot().matrixQuantities, groupBefore.matrixQuantities);
      assert.equal(app.reads, 1);
    }
    w.Storage.prototype.setItem = () => { throw new Error('storage blocked'); };
    toggle.click();
    await waitFor(() => toggle.getAttribute('aria-pressed') === 'true');
    app.playScanErrorBeep();
    assert.deepEqual(tones, [880, 220, 220]);
  } finally {
    app.root.unmount();
    w.close();
  }
});

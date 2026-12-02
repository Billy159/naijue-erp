/** Real new/edit sales views: inline entry only, per user 2026-10-29. Synthetic component test, no browser or PG. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createRequire } from 'node:module';
import { build } from 'esbuild';
import { JSDOM } from 'jsdom';
const here = path.dirname(fileURLToPath(import.meta.url)), require = createRequire(import.meta.url);
test('sales new/edit views preserve inline entry without an independent scan workspace', async (t) => {
    const dom = new JSDOM('<div id="root"></div>', { url: 'https://sales-scan.synthetic.test', pretendToBeVisual: true }), saved = new Map();
    for (const k of ['window', 'document', 'navigator', 'HTMLElement', 'HTMLInputElement', 'HTMLTextAreaElement', 'Element', 'SVGElement', 'Node', 'Event', 'MouseEvent', 'KeyboardEvent', 'MutationObserver', 'getComputedStyle', 'requestAnimationFrame', 'cancelAnimationFrame']) {
        saved.set(k, Object.getOwnPropertyDescriptor(globalThis, k));
        Object.defineProperty(globalThis, k, { configurable: true, value: k === 'requestAnimationFrame' || k === 'cancelAnimationFrame' ? dom.window[k].bind(dom.window) : dom.window[k] });
    }
    dom.window.matchMedia = () => ({ matches: false, addListener() { }, removeListener() { }, addEventListener() { }, removeEventListener() { } });
    globalThis.IS_REACT_ACT_ENVIRONMENT = true;
    globalThis.ResizeObserver = class {
        observe() { }
        unobserve() { }
        disconnect() { }
    };
    const { act, createElement: h, StrictMode } = require('react'), { createRoot } = require('react-dom/client'), temp = await mkdtemp(path.join(here, '.sales-scan-'));
    let root;
    const tick = () => new Promise(r => setImmediate(r));
    const until = async (predicate) => { for (let i = 0; i < 100; i++) {
        await act(async () => { await new Promise(r => setTimeout(r, 10)); });
        if (predicate())
            return;
    } assert.ok(predicate(), 'actual Portal/control was not ready'); };
    try {
        const output = path.join(temp, 'entry.mjs');
        await build({ stdin: { resolveDir: here, loader: 'tsx', contents: "export {default as NewPage} from './sales-new-page.tsx';export {default as EditPage} from './sales-edit-page.tsx';export {default as ReadPage} from './sales-detail-page.tsx';export {SalesProposalForm} from './proposal-form.tsx';export {DocumentScan} from '../../../components/document-scan.tsx';export {SalesProposalSession} from '../../../current-form/sales-proposal.ts';export {ReadContext} from '../../../loading/read-scope.ts';" }, outfile: output, bundle: true, platform: 'node', format: 'esm', jsx: 'automatic', loader: { '.css': 'empty' }, external: ['react', 'react-dom', 'react-dom/*'], banner: { js: "import {createRequire} from 'node:module';const require=createRequire(import.meta.url);" }, plugins: [{ name: 'unrelated-read-controls', setup(b) { b.onLoad({ filter: /source-controls\.tsx$/ }, () => ({ loader: 'tsx', contents: 'export const SourceDate=()=>null;export const SourceSingle=()=>null;' })); b.onLoad({ filter: /proposal-picker\.tsx$/ }, () => ({ loader: 'tsx', contents: 'export const ProposalReference=()=>null;export const ProposalPopup=()=>null;export const ProposalTrigger=p=>p.children;' })); b.onLoad({ filter: /sales-write-recovery\.tsx$/ }, () => ({ loader: 'tsx', contents: 'export const WriteRecovery=()=>null;' })); } }] });
        const api = await import(pathToFileURL(output).href), id = n => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
        const hall = { id: id(1), name: 'Hall', code: null, hallId: id(1), hallName: 'Hall', paymentMethodId: null, paymentMethodName: null }, warehouse = { ...hall, id: id(2), name: 'Warehouse' }, staff = { ...hall, id: id(3) }, sku = { id: id(4), skuCode: 'SCAN-SKU', productId: id(5), productCode: 'SCAN-P', productName: 'Synthetic', colorId: id(6), colorName: '白', fitId: id(7), fitName: 'Y', sizeId: id(8), sizeName: 'M', sizeGroupId: id(9), barcodeAvailability: 'UNAVAILABLE' };
        const page = items => ({ page: 1, pageSize: 20, exactTotal: BigInt(items.length), items }), found = barcode => ({ state: 'FOUND', barcode, binding: { id: id(10), kind: 'MAIN' }, sku });
        const buttons = () => [...document.querySelectorAll('button')], button = name => buttons().find(x => x.textContent.trim() === name || x.getAttribute('aria-label') === name);
        const click = async (name) => { assert.ok(button(name), 'missing ' + name); await act(async () => { button(name).click(); await tick(); }); };
        const input = () => document.querySelector('.document-scan-input input');
        const submit = async (value) => { await until(() => input()); await act(async () => { Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input(), value); input().dispatchEvent(new Event('input', { bubbles: true })); }); await act(async () => { input().closest('form').dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })); await tick(); }); };
        async function fixture(existing = false, mode = 'SALE', detail = null, readPage = false) {
            const context = new api.ReadContext({ accountId: id(99), sessionRevision: 's', permissionRevision: 'p' }), scope = context.createScope('sales-scanner'), requests = [];
            const session = new api.SalesProposalSession(scope, { async readSalesReferences(q) { return page(q.kind === 'hall' ? [hall] : q.kind === 'warehouse' ? [warehouse] : [staff]); }, async readProducts() { return page([]); }, async readProductSkus() { return page([]); }, readBarcode(q, signal) { return new Promise(resolve => requests.push({ q, signal, resolve })); } });
            session.setHeader({ businessDate: '2026-10-31', note: 'raw note' });
            await session.openPicker('hall');
            await session.select(hall.id);
            await session.openPicker('warehouse');
            await session.select(warehouse.id);
            await session.openPicker('salesperson');
            await session.select(staff.id);
            session.closePicker();
            session.setBusinessMode(mode);
            let saves = 0;
            const editorState = { preparing: false, notice: null, command: { write: { phase: 'idle' }, editor: detail ? { detail } : null } }, sub = () => () => { }, model = { subscribe: sub, getSnapshot: () => ({ phase: 'ready', proposal: session, preparing: false, notice: null }), original: { document: { header: { number: 'SYN-EXISTING', businessType: mode === 'RETURN_EXCHANGE' ? 'RETURN' : 'SALE' } } }, async initialize() { }, hasDirtyDraft: true, async save() { saves++; return false; } };
            const snapshot = model.getSnapshot();
            model.getSnapshot = () => snapshot;
            const createState = { preparing: false, notice: null }, owner = { proposal: session, scope, ordinary: readPage, reader: { async readDetail() { return detail; } }, currentEmployee: { id: null }, presentation: { businessChoice: mode, salespersonDefault: { attempted: true, touched: true, notice: null } }, create: { subscribe: sub, getSnapshot: () => createState, async save() { saves++; } }, editor: { subscribe: sub, getSnapshot: () => editorState, canLeave: () => true, commands: { hasUnresolvedWrite: false, hasDirtyDraft: true }, async openExisting() { return true; }, prepareExistingDocument: () => model, discardEditor: () => true } };
            root = createRoot(document.getElementById('root'));
            await act(async () => root.render(h(readPage ? require('react').Fragment : StrictMode, null, h(readPage ? api.ReadPage : existing ? api.EditPage : api.NewPage, { session: owner, scope, view: {}, navigate() { }, onCommitted() { }, onDiscarded() { }, denied(e) { throw e; }, productReader: {}, ...(existing ? { id: id(50) } : {}), ...(readPage ? { existingEdit: true, principal: { role: 'ADMIN', accountId: id(99), hallId: hall.id } } : {}) }))));
            await until(() => button(readPage ? '返回列表' : detail ? '返回单据' : '保存'));
            return { context, scope, session, requests, get saves() { return saves; }, async settle(index, result) { await act(async () => { requests[index].resolve(result ?? found(requests[index].q.barcode)); await tick(); }); }, async close() { await act(async () => root.unmount()); root = null; context.clear(); } };
        }
        await t.test('legacy mixed document opens read-only with both original signed rows', async () => {
            const detail = { document: { header: { id: id(50), number: 'SYN-LEGACY', status: 'DRAFT', businessType: 'EXCHANGE', businessDate: '2026-10-31', note: 'legacy', orderDiscount: '0', grossAmount: '1000', netDue: '1000' }, lines: ['-1', '2'].map((quantity, index) => ({ id: id(60 + index), skuId: id(70 + index), quantity, snapshot: { productCode: 'OLD-' + index, productName: 'Legacy', colorName: '白色', fitName: 'A', sizeName: 'M' }, referencePrice: '1000', discountTenths: null, dealPrice: '1000', lineAmount: index ? '2000' : '-1000', isGift: false })), settlements: [] }, referenceNames: { hallName: 'TEST', salespersonName: null, customerName: 'TEST', warehouseName: 'TEST' }, settlementNames: [] };
            const before = structuredClone(detail), f = await fixture(true, 'RETURN_EXCHANGE', detail);
            try {
                assert.match(document.querySelector('[role="status"]').textContent, /旧版换货记录/);
                assert.equal(button('保存'), undefined);
                assert.equal(button('审核'), undefined);
                assert.deepEqual([...document.querySelectorAll('.sale-lines-table tbody tr td:nth-child(5)')].map(cell => cell.textContent), ['退回 -1', '换出 2']);
                assert.deepEqual(detail, before);
                assert.equal(f.saves, 0);
            }
            finally {
                await f.close();
            }
        });
        await t.test('normal detail only offers reads for exchange, while pure returns retain actions', async () => {
            for (const [businessType, status, quantities, retired] of [['EXCHANGE', 'DRAFT', ['-1', '2'], true], ['EXCHANGE', 'APPROVED', ['-1', '2'], true], ['RETURN', 'DRAFT', ['-1', '1'], true], ['RETURN', 'DRAFT', ['-1'], false]]) {
                const detail = { stockBasis: 'RUNTIME_LEDGER', document: { header: { id: id(50), number: 'SYN-DETAIL', status, businessType, businessDate: '2026-10-31', hallId: hall.id, note: 'original signed quantities', orderDiscount: '0', grossAmount: '1000', netDue: '1000' }, lines: quantities.map((quantity, index) => ({ id: id(60 + index), skuId: id(70 + index), quantity, snapshot: { productCode: 'OLD-' + index, productName: 'Synthetic', colorName: '白色', fitName: 'A', sizeName: 'M' }, referencePrice: '1000', discountTenths: null, dealPrice: '1000', lineAmount: index ? '1000' : '-1000', isGift: false })), settlements: [] }, referenceNames: { hallName: 'TEST', salespersonName: null, customerName: 'TEST', warehouseName: 'TEST' }, settlementNames: [] };
                const before = structuredClone(detail), f = await fixture(true, 'RETURN_EXCHANGE', detail, true);
                try {
                    assert.equal(button('修改'), undefined, 'read-only entry has no second edit button');
                    assert.equal(!!button('审核'), !retired);
                    assert.equal(!!button('作废'), !retired);
                    assert.equal(button('弃审'), undefined);
                    assert.match(document.querySelector('.sale-lines-table tbody').textContent, /退[回货] -1/);
                    if (retired)
                        assert.match(document.body.textContent, /旧版换货记录只能查看/);
                    else
                        assert.doesNotMatch(document.querySelector('.sale-summary').textContent, /换出/);
                    assert.deepEqual(detail, before);
                    assert.equal(f.saves, 0);
                }
                finally {
                    await f.close();
                }
            }
        });
        for (const existing of [false, true])
            for (const mode of ['SALE', 'RETURN_EXCHANGE'])
                await t.test(`${existing ? 'existing' : 'new'} ${mode}`, async () => {
                    const f = await fixture(existing, mode);
                    try {
                        assert.equal(buttons().some(b => /扫码/.test(b.textContent) || /扫码/.test(b.getAttribute('aria-label') ?? '')), false, 'sales uses inline entry, never an independent scanner entry');
                        assert.equal(document.querySelector('.document-scan-drawer'), null);
                        assert.ok(document.querySelector('.sale-lines-table'), 'original inline line table remains');
                        assert.ok(document.querySelector('input[aria-label="本行数量"]'), 'original inline quantity remains');
                        assert.equal(document.querySelector('input[aria-label="备注"]').value, 'raw note');
                        assert.equal(f.requests.length, 0, 'rendering a sales document must not invoke barcode lookup');
                        assert.equal(button('保存').disabled, false);
                        await click('保存');
                        assert.equal(f.saves, 1, 'original new/edit save handler remains reachable');
                        assert.equal(f.session.getSnapshot().draft.note, 'raw note');
                        assert.equal(f.requests.length, 0);
                    }
                    finally {
                        await f.close();
                    }
                });
    }
    finally {
        if (root)
            await act(async () => root.unmount());
        await rm(temp, { recursive: true, force: true });
        dom.window.close();
        for (const [k, d] of saved)
            d ? Object.defineProperty(globalThis, k, d) : delete globalThis[k];
        delete globalThis.ResizeObserver;
        delete globalThis.IS_REACT_ACT_ENVIRONMENT;
    }
});

import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { fileURLToPath, pathToFileURL } from 'node:url';
import path from 'node:path';
import { build } from 'esbuild';
import { JSDOM } from 'jsdom';
// Targeted synthetic lifecycle/quantity tests. Geometry below is a declared test
// double; it supplies NO browser measurement, visual, HTTP, PG or performance proof.
const here = path.dirname(fileURLToPath(import.meta.url));
const temp = await mkdtemp(path.join(here, '.test-'));
const dom = new JSDOM('<!doctype html><body class="inventory-workbench"><div id="root"></div><dialog id="gold-drawer"><div id="gold-drawer-content"></div></dialog></body>', { url: 'https://synthetic.test/', pretendToBeVisual: true });
for (const key of ['window', 'document', 'HTMLElement', 'HTMLInputElement', 'HTMLDialogElement', 'HTMLTextAreaElement', 'HTMLSelectElement', 'HTMLButtonElement', 'HTMLIFrameElement', 'Node', 'Event', 'MouseEvent', 'KeyboardEvent', 'Element', 'SVGElement', 'MutationObserver', 'ShadowRoot', 'getComputedStyle', 'requestAnimationFrame', 'cancelAnimationFrame', 'localStorage'])
    Object.defineProperty(globalThis, key, { configurable: true, value: dom.window[key] });
Object.defineProperty(globalThis, 'navigator', { configurable: true, value: dom.window.navigator });
globalThis.pageXOffset = 0;
globalThis.pageYOffset = 0;
window.scrollTo = () => { };
globalThis.innerWidth = 1470;
globalThis.innerHeight = 724;
globalThis.IS_REACT_ACT_ENVIRONMENT = true;
window.matchMedia = q => ({ matches: false, media: q, addListener() { }, removeListener() { }, addEventListener() { }, removeEventListener() { } });
class ResizeObserver {
    observe() { }
    unobserve() { }
    disconnect() { }
}
globalThis.ResizeObserver = window.ResizeObserver = ResizeObserver;
Object.defineProperty(HTMLElement.prototype, 'clientWidth', { configurable: true, get() { return this.id === 'iw-results' ? 1200 : 300; } });
Object.defineProperty(HTMLElement.prototype, 'clientHeight', { configurable: true, get() { return 400; } });
HTMLElement.prototype.getBoundingClientRect = function () { let width = 300; if (this.tagName === 'TH')
    width = [300, 116, 152][this.cellIndex] ?? (this.cellIndex === this.parentElement.children.length - 1 ? 70 : 76); const height = this.tagName === 'TR' ? (this.dataset.probeRow?.startsWith('["meta"') ? 54 : 36) : this.tagName === 'H3' ? 32 : 32; return { x: 0, y: 0, top: 0, left: 0, right: width, bottom: height, width, height, toJSON() { return this; } }; };
HTMLElement.prototype.scrollTo = function ({ top = 0, left = 0 }) { this.scrollTop = top; this.scrollLeft = left; };
HTMLDialogElement.prototype.showModal = function () { this.open = true; };
HTMLDialogElement.prototype.close = function () { this.open = false; this.dispatchEvent(new Event('close')); };
globalThis.URL.createObjectURL = () => 'blob:synthetic-output';
globalThis.URL.revokeObjectURL = () => { };
window.HTMLAnchorElement.prototype.click = function () { };
window.HTMLCanvasElement.prototype.getContext = () => ({ measureText: text => ({ width: String(text).length * 7 }) });
let root;
try {
    const output = path.join(temp, 'entry.mjs');
    await build({ stdin: { contents: "export {createElement,useState,act} from 'react';export {createRoot} from 'react-dom/client';export {InventoryPage} from './page.tsx';export {ProductList} from '../products/list.tsx';export {HttpQueryError} from '../../../transport/http-query.ts';export {CandidateSelect} from './candidates.tsx';export {ProductFilter} from '../products/filters.tsx';export {ReadContext} from '../../../loading/read-scope.ts';", resolveDir: here, sourcefile: 'entry.tsx', loader: 'tsx' }, outfile: output, bundle: true, platform: 'browser', format: 'esm', external: ['react', 'react-dom', 'react-dom/*'], banner: { js: "import {createRequire} from 'node:module';const require=createRequire(import.meta.url);" }, jsx: 'automatic', plugins: [{ name: 'source-css-test-only', setup(b) { b.onResolve({ filter: /\.css(?:\?inline)?$/ }, args => ({ path: args.path, namespace: 'test-css' })); b.onLoad({ filter: /.*/, namespace: 'test-css' }, () => ({ contents: 'export default "";', loader: 'js' })); } }], logLevel: 'warning' });
    const { createElement: h, useState, act, createRoot, HttpQueryError, CandidateSelect, ProductFilter, InventoryPage, ProductList, ReadContext } = await import(pathToFileURL(output));
    const uid = n => '10000000-0000-4000-8000-' + String(n).padStart(12, '0');
    const context = new ReadContext({ accountId: uid(1), sessionRevision: '1', permissionRevision: '1' }), host = document.getElementById('root');
    const settle = async () => act(async () => { await new Promise(r => setTimeout(r, 50)); });
    const click = async (el) => { assert.ok(el, 'native click target exists'); await act(async () => el.click()); await settle(); };
    const pending = [], notices = [];
    const notify = text => notices.push(text);
    for (const family of ['inventory', 'products']) {
        const scope = context.createScope('copy-' + family);
        const value = [{ id: uid(2), label: '0012' }];
        const common = { kind: 'product', value, scope, notify, reader: {}, productReader: {} };
        root = createRoot(host);
        await act(async () => root.render(family === 'products'
            ? h(ProductFilter, { ...common, change() { }, denied() { } })
            : h(CandidateSelect, { ...common, categoryIds: [], onChange() { }, onAccessFailure() { } })));
        const button = host.firstElementChild.shadowRoot.querySelector('.inv-tag-copy');
        const writes = [];
        for (const clipboard of [undefined, { writeText: async () => { throw new DOMException('Denied', 'NotAllowedError'); } }, { writeText: async (code) => writes.push(code) }]) {
            Object.defineProperty(navigator, 'clipboard', { configurable: true, value: clipboard });
            const before = notices.length;
            await click(button);
            assert.deepEqual(notices.slice(before), [writes.length ? '已复制款号' : '复制失败，请手动复制款号 0012']);
        }
        assert.deepEqual(writes, ['0012']);
        await act(async () => root.unmount());
        root = null;
        scope.dispose();
    }
    {
        const scope = context.createScope('product-search-pages'), reads = [], denied = [];
        const reader = { readCandidates: read => new Promise((resolve, reject) => reads.push({ read, resolve, reject })) };
        const productReader = { readProductBasics: async () => null, readProductImages: async () => null, readProductSpecifications: async () => null };
        root = createRoot(host);
        await act(async () => root.render(h(ProductFilter, { kind: 'product', value: null, scope, reader, productReader, change() { }, denied: error => denied.push(error) })));
        const shadow = host.firstElementChild.shadowRoot, input = shadow.querySelector('input');
        await click(shadow.querySelector('.arco-select-view'));
        assert.match(shadow.textContent, /最近搜索/);
        assert.equal(reads.length, 0);
        const search = async (text) => {
            await act(async () => {
                Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, text);
                input.dispatchEvent(new Event('input', { bubbles: true }));
            });
            await act(async () => { await new Promise(resolve => setTimeout(resolve, 230)); });
        };
        const list = () => shadow.querySelector('.inv-menu-list');
        const retry = () => list().querySelector('[role=alert] button');
        await search('EMPTY');
        assert.doesNotMatch(list().textContent, /没有匹配/);
        await act(async () => reads.at(-1).reject(Error('first page')));
        assert.match(list().textContent, /读取失败.*重试/);
        assert.doesNotMatch(list().textContent, /没有匹配/);
        await click(retry());
        assert.equal(reads.at(-1).read.parameters.page, 1);
        await act(async () => reads.at(-1).resolve({ items: [], exactTotal: 0, page: 1 }));
        assert.match(list().textContent, /没有匹配商品/);
        assert.equal(retry(), null);
        await search('MULTI');
        const item = i => ({ id: uid(30 + i), code: 'CODE' + i, name: '合成', label: '合成' });
        const first = Array.from({ length: 20 }, (_, i) => item(i));
        await act(async () => reads.at(-1).resolve({ items: first, exactTotal: 21, page: 1 }));
        const codes = () => [...list().querySelectorAll('.inv-option-code')].map(el => el.textContent);
        const before = codes();
        assert.ok(before.includes('CODE0'));
        await act(async () => list().querySelector('.arco-select-popup-inner').dispatchEvent(new Event('scroll')));
        assert.equal(reads.at(-1).read.parameters.page, 2);
        await act(async () => reads.at(-1).reject(Error('second page')));
        assert.deepEqual(codes(), before);
        assert.doesNotMatch(list().textContent, /没有匹配/);
        await click(retry());
        assert.equal(reads.at(-1).read.parameters.page, 2);
        await act(async () => reads.at(-1).resolve({ items: [item(20)], exactTotal: 21, page: 2 }));
        assert.ok(codes().includes('CODE20'));
        assert.equal(retry(), null);
        await search('RESTRICTED');
        const forbidden = new HttpQueryError('forbidden', 'FORBIDDEN', 403);
        await act(async () => reads.at(-1).reject(forbidden));
        assert.deepEqual(denied, [forbidden]);
        assert.equal(scope.active, false);
        await act(async () => root.unmount());
        root = null;
        scope.dispose();
    }
    console.log('PASS product search empty/error/retry/paging and inventory/product copy success, denied and unavailable.');
    for (const family of ['inventory', 'products'])
        for (const initial of [null, [{ id: uid(3), label: 'OLD' }]]) {
            const scope = context.createScope('paste-' + family + String(initial)), reads = [];
            let selected = initial, reset;
            const reader = { readCandidates: read => new Promise((resolve, reject) => { reads.push({ read, resolve, reject }); pending.push({ read, resolve, reject }); }) };
            function Harness() { const [value, setValue] = useState(initial), [revision, setRevision] = useState(0); selected = value; reset = () => { setValue(null); setRevision(n => n + 1); }; return family === 'inventory' ? h(CandidateSelect, { notify, kind: 'product', value, intentRevision: revision, categoryIds: [], scope, reader, productReader: {}, onAccessFailure() { }, onChange: setValue }) : h(ProductFilter, { notify, kind: 'product', value, intentRevision: revision, scope, reader, productReader: {}, denied() { }, change: setValue }); }
            root = createRoot(host);
            await act(async () => root.render(h(Harness)));
            await settle();
            const shadow = host.firstElementChild.shadowRoot, input = shadow.querySelector('input');
            const paste = new Event('paste', { bubbles: true, cancelable: true });
            Object.defineProperty(paste, 'clipboardData', { value: { getData: () => 'NEW1 NEW2' } });
            await act(async () => input.dispatchEvent(paste));
            await settle();
            assert.equal(reads.length, 2);
            await act(async () => reset());
            const before = notices.length;
            await act(async () => { for (const [i, r] of reads.entries())
                r.resolve({ page: 1, pageSize: 20, exactTotal: 1, items: [{ id: uid(10 + i), label: 'NEW' + (i + 1), code: 'NEW' + (i + 1), name: '新款' }] }); });
            await settle();
            assert.equal(selected, null, family + ' reset including null→null invalidates old paste');
            assert.equal(notices.length, before);
            await act(async () => root.unmount());
            root = null;
            scope.dispose();
        }
    for (const family of ['inventory', 'products']) {
        const scope = context.createScope('replacement-' + family), reads = [];
        let value = null, reset, revision = 0;
        const reader = { readCandidates: read => new Promise((resolve, reject) => reads.push({ read, resolve, reject })) };
        function Harness() { const [selected, setSelected] = useState(null), [intent, setIntent] = useState(0); value = selected; reset = () => setIntent(++revision); return family === 'inventory' ? h(CandidateSelect, { notify, kind: 'product', value: selected, intentRevision: intent, categoryIds: [], scope, reader, productReader: {}, onAccessFailure() { }, onChange: setSelected }) : h(ProductFilter, { notify, kind: 'product', value: selected, intentRevision: intent, scope, reader, productReader: {}, denied() { }, change: setSelected }); }
        root = createRoot(host);
        await act(async () => root.render(h(Harness)));
        await settle();
        const input = host.firstElementChild.shadowRoot.querySelector('input');
        const send = async (text) => { const event = new Event('paste', { bubbles: true, cancelable: true }); Object.defineProperty(event, 'clipboardData', { value: { getData: () => text } }); await act(async () => input.dispatchEvent(event)); await settle(); };
        await send('A1 A2 A3 A4 A5');
        assert.equal(reads.length, 4);
        await act(async () => reset());
        await send('B1 B2');
        assert.equal(reads.length, 4, 'old uncooperative reads hold permits');
        await act(async () => { for (const [i, r] of reads.slice().entries())
            r.resolve({ page: 1, pageSize: 20, exactTotal: 1, items: [{ id: uid(20 + i), code: r.read.parameters.search, name: '旧款', label: '旧' }] }); });
        await settle();
        assert.equal(reads.length, 6, 'cancelled A5 was never dispatched, only B requests replace it');
        await act(async () => { reads[4].resolve({ page: 1, pageSize: 20, exactTotal: 1, items: [{ id: uid(40), code: 'B1', name: '新', label: '新' }] }); reads[5].resolve({ page: 1, pageSize: 20, exactTotal: 1, items: [{ id: uid(41), code: 'B2', name: '新', label: '新' }] }); });
        await settle();
        assert.deepEqual(value.map(x => x.label), ['B1', 'B2']);
        await send(Array.from({ length: 201 }, (_, i) => 'X' + i).join(' '));
        assert.equal(reads.length, 6, 'overbudget paste starts zero requests');
        await act(async () => root.unmount());
        root = null;
        scope.dispose();
    }
    for (const family of ['inventory', 'products'])
        for (const ending of ['selection', 'search', 'close', 'scope', 'unmount', 'category'])
            for (const outcome of ['success', 'failure']) {
                if (ending === 'category' && family === 'products')
                    continue;
                const scope = context.createScope('intent-' + family + ending + outcome), reads = [];
                let value = null, replace, categories;
                const reader = { readCandidates: read => new Promise((resolve, reject) => reads.push({ read, resolve, reject })) };
                function Harness() { const [selected, setSelected] = useState(null), [ids, setIds] = useState([]); value = selected; replace = () => setSelected([{ id: uid(90), label: '手动新选' }]); categories = () => setIds([uid(91)]); return family === 'inventory' ? h(CandidateSelect, { notify, kind: 'product', value: selected, categoryIds: ids, scope, reader, productReader: {}, onAccessFailure() { }, onChange: setSelected }) : h(ProductFilter, { notify, kind: 'product', value: selected, scope, reader, productReader: {}, denied() { }, change: setSelected }); }
                root = createRoot(host);
                await act(async () => root.render(h(Harness)));
                await settle();
                const shadow = host.firstElementChild.shadowRoot, input = shadow.querySelector('input');
                await click(shadow.querySelector('.arco-select-view'));
                const event = new Event('paste', { bubbles: true, cancelable: true });
                Object.defineProperty(event, 'clipboardData', { value: { getData: () => 'C1 C2' } });
                await act(async () => input.dispatchEvent(event));
                await settle();
                const old = reads.filter(x => ['C1', 'C2'].includes(x.read.parameters.search));
                assert.equal(old.length, 2);
                const priorNotices = notices.length;
                if (ending === 'selection')
                    await act(async () => replace());
                else if (ending === 'category')
                    await act(async () => categories());
                else if (ending === 'search')
                    await act(async () => { Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, 'fresh'); input.dispatchEvent(new Event('input', { bubbles: true })); });
                else if (ending === 'close') {
                    await act(async () => { input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', keyCode: 27, which: 27, bubbles: true })); });
                }
                else if (ending === 'scope')
                    await act(async () => scope.dispose());
                else {
                    await act(async () => root.unmount());
                    root = null;
                }
                await act(async () => { for (const [i, r] of old.entries()) {
                    if (outcome === 'failure')
                        r.reject(Error('old failure'));
                    else
                        r.resolve({ page: 1, pageSize: 20, exactTotal: 1, items: [{ id: uid(50 + i), code: 'C' + (i + 1), name: '旧', label: '旧' }] });
                } });
                await settle();
                assert.deepEqual(value, ending === 'selection' ? [{ id: uid(90), label: '手动新选' }] : null, family + ending + outcome);
                assert.equal(notices.length, priorNotices, 'old failure/miss must not notify');
                if (root) {
                    await act(async () => root.unmount());
                    root = null;
                }
                scope.dispose();
            }
    for (const family of ['inventory', 'products']) {
        const scope = context.createScope('real-page-reset-' + family), reads = [], reader = { readCandidates: read => new Promise(resolve => reads.push({ read, resolve })), readInventory: async () => new Promise(() => { }), readList: async (read) => ({ page: read.parameters.page, pageSize: read.parameters.pageSize, exactTotal: 0, items: [] }) };
        root = createRoot(host);
        await act(async () => root.render(family === 'inventory' ? h(InventoryPage, { scope, reader, productReader: {}, outputReader: {}, ledgerReader: {}, ledgerDialog: document.querySelector('dialog'), onAccessFailure() { }, onViewProduct() { }, createWorkbook: async () => new Uint8Array() }) : h(ProductList, { scope, reader, productReader: {}, onAccessFailure() { }, openEditor() { } })));
        await settle();
        const outer = host.querySelector(family === 'inventory' ? '#inventory-arco-select' : '#product-arco-search'), shadow = outer.firstElementChild.shadowRoot, input = shadow.querySelector('input'), event = new Event('paste', { bubbles: true, cancelable: true });
        Object.defineProperty(event, 'clipboardData', { value: { getData: () => 'PAGE1 PAGE2' } });
        await act(async () => input.dispatchEvent(event));
        await settle();
        assert.equal(reads.length, 2);
        await click([...host.querySelectorAll('button')].find(x => x.textContent === '重置'));
        const oldHistory = localStorage.getItem('inventory-search:' + scope.identity.accountId);
        await act(async () => { for (const [i, r] of reads.entries())
            r.resolve({ page: 1, pageSize: 20, exactTotal: 1, items: [{ id: uid(70 + i), code: 'PAGE' + (i + 1), label: '旧', name: '旧' }] }); });
        await settle();
        assert.equal(shadow.querySelectorAll('.inv-tag').length, 0, family + ' actual page reset prevents old chips');
        assert.equal(localStorage.getItem('inventory-search:' + scope.identity.accountId), oldHistory);
        await act(async () => root.unmount());
        root = null;
        scope.dispose();
    }
    for (const family of ['inventory', 'products'])
        for (const extra of [1, 2]) {
            const maximum = family === 'inventory' ? 100 : 200, count = maximum + extra, scope = context.createScope('selection-budget-' + family + extra), items = Array.from({ length: count }, (_, i) => ({ id: uid(100 + i), label: '预算候选' + i }));
            let value = null;
            const reader = { readCandidates: async (read) => ({ page: read.parameters.page, pageSize: 20, exactTotal: count, items: items.slice((read.parameters.page - 1) * 20, read.parameters.page * 20) }) };
            function Harness() { const [selected, setSelected] = useState(null); value = selected; return family === 'inventory' ? h(CandidateSelect, { notify, kind: 'warehouse', value: selected, categoryIds: [], scope, reader, productReader: {}, onAccessFailure() { }, onChange: setSelected }) : h(ProductFilter, { notify, kind: 'supplier', value: selected, scope, reader, productReader: {}, denied() { }, change: setSelected }); }
            root = createRoot(host);
            await act(async () => root.render(h(Harness)));
            await settle();
            const shadow = host.firstElementChild.shadowRoot;
            await click(shadow.querySelector('.arco-tree-select-view'));
            const item = [...shadow.querySelectorAll('.arco-tree-node')].find(node => node.querySelector('.arco-tree-node-title')?.textContent === '预算候选0'), prior = notices.length;
            await click(item.querySelector('.arco-checkbox'));
            if (extra === 1)
                assert.equal(value.length, maximum);
            else {
                assert.equal(value, null);
                assert.equal(notices.length, prior + 1);
                assert.match(notices.at(-1), new RegExp('最多' + maximum + '项'));
            }
            await act(async () => root.unmount());
            root = null;
            scope.dispose();
        }
    for (const family of ['inventory', 'products']) {
        const scope = context.createScope('real-page-notices-' + family), reads = [], reader = { readCandidates: read => new Promise((resolve, reject) => reads.push({ read, resolve, reject })), readInventory: async () => new Promise(() => { }), readList: async (read) => ({ page: read.parameters.page, pageSize: read.parameters.pageSize, exactTotal: 0, items: [] }) };
        root = createRoot(host);
        await act(async () => root.render(family === 'inventory' ? h(InventoryPage, { notify, scope, reader, productReader: {}, outputReader: {}, ledgerReader: {}, ledgerDialog: document.querySelector('dialog'), onAccessFailure() { }, onViewProduct() { }, createWorkbook: async () => new Uint8Array() }) : h(ProductList, { notify, scope, reader, productReader: {}, onAccessFailure() { }, openEditor() { } })));
        await settle();
        const input = host.querySelector(family === 'inventory' ? '#inventory-arco-select' : '#product-arco-search').firstElementChild.shadowRoot.querySelector('input');
        const send = async (text) => { const event = new Event('paste', { bubbles: true, cancelable: true }); Object.defineProperty(event, 'clipboardData', { value: { getData: () => text } }); await act(async () => input.dispatchEvent(event)); await settle(); };
        const before = notices.length;
        await send('MATCH MISSED');
        assert.equal(reads.length, 2);
        await act(async () => { reads.find(r => r.read.parameters.search === 'MATCH').resolve({ page: 1, pageSize: 20, exactTotal: 1, items: [{ id: uid(115), code: 'MATCH', label: '合成', name: '合成' }] }); reads.find(r => r.read.parameters.search === 'MISSED').resolve({ page: 1, pageSize: 20, exactTotal: 0, items: [] }); });
        assert.match(notices[before] ?? '', /1 个款号未匹配/);
        await send(Array.from({ length: 201 }, (_, i) => 'L' + i).join(' '));
        assert.equal(reads.length, 2);
        assert.match(notices[before + 1] ?? '', /最多/);
        await send('FAILED1 FAILED2');
        await act(async () => { for (const r of reads.slice(2))
            r.reject(Error('合成读取失败')); });
        assert.match(notices[before + 2] ?? '', /读取失败/);
        await act(async () => root.unmount());
        root = null;
        scope.dispose();
    }
    console.log('PASS: B06 real input paste ignores late responses after controlled reset, including null→null.');
}
finally {
    if (root)
        root.unmount();
    dom.window.close();
    await rm(temp, { recursive: true, force: true });
}

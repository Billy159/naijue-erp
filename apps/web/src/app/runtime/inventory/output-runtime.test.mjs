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
    await build({ stdin: { contents: "export {createElement,StrictMode,act} from 'react';export {createRoot} from 'react-dom/client';export {InventoryOutput} from './output.tsx';export {ReadContext} from '../../../loading/read-scope.ts';export {createInventoryOutputReader} from '../../../inventory/output-adapter.ts';", resolveDir: here, sourcefile: 'entry.tsx', loader: 'tsx' }, outfile: output, bundle: true, platform: 'browser', format: 'esm', external: ['react', 'react-dom', 'react-dom/*'], banner: { js: "import {createRequire} from 'node:module';const require=createRequire(import.meta.url);" }, jsx: 'automatic', plugins: [{ name: 'source-css-test-only', setup(b) { b.onResolve({ filter: /\.css(?:\?inline)?$/ }, args => ({ path: args.path, namespace: 'test-css' })); b.onLoad({ filter: /.*/, namespace: 'test-css' }, () => ({ contents: 'export default "";', loader: 'js' })); } }], logLevel: 'warning' });
    const { createElement: h, StrictMode, act, createRoot, InventoryOutput, ReadContext, createInventoryOutputReader } = await import(pathToFileURL(output));
    const uid = n => '10000000-0000-4000-8000-' + String(n).padStart(12, '0');
    const context = new ReadContext({ accountId: uid(1), sessionRevision: '1', permissionRevision: '1' });
    const host = document.getElementById('root'), reads = [];
    const pending = kind => read => new Promise((resolve, reject) => reads.push({ kind, read, resolve, reject }));
    const settle = async (ms = 25) => act(async () => { await new Promise(r => setTimeout(r, ms)); });
    const click = async (el) => { assert.ok(el, 'click target'); await act(async () => el.click()); };
    const button = text => [...host.querySelectorAll('button')].find(x => x.textContent.trim() === text);
    const latest = kind => reads.filter(x => x.kind === kind).at(-1);
    const count = kind => reads.filter(x => x.kind === kind).length;
    const qty = value => ({ knownQuantity: value, completeness: 'complete', unknownCells: 0 });
    const filter = { products: [], categories: [], warehouses: [], suppliers: [], fits: [], seasons: [] };
    const settings = { category: true, supplier: false, fit: false, sizeGroup: false, season: false, subtotal: true, total: true, sizeDescription: true };
    const identity = { accountId: uid(1), sessionRevision: '1', permissionRevision: '1' };
    const product = { id: uid(2), code: '0001', name: '合成商品', categoryLabel: '', supplierLabel: '', seasonLabel: '', sizeGroup: { id: uid(3), label: '上装' }, sizes: [{ id: uid(4), label: 'S' }], colorFits: [{ color: { id: uid(5), label: '蓝' }, fit: { id: uid(6), label: 'A' }, rows: [{ warehouse: { id: uid(7), label: '合成仓' }, cells: { [uid(4)]: { state: 'known', skuId: uid(8), quantity: '9007199254740993' } }, total: qty('9007199254740993') }], sizeTotals: { [uid(4)]: qty('9007199254740993') }, total: qty('9007199254740993') }], sizeTotals: { [uid(4)]: qty('9007199254740993') }, total: qty('9007199254740993') };
    const summary = { readReference: 'SYNTHETIC-STREAM', exactTotalProducts: 1, warehouseLabels: ['合成仓'], allMatchesTotal: qty('9007199254740993') };
    const frames = [{ kind: 'summary', ...summary }, { kind: 'product', product }, { kind: 'complete', readReference: summary.readReference, exactTotalProducts: 1, emittedProducts: 1, allMatchesTotal: summary.allMatchesTotal }];
    const encode = rows => new TextEncoder().encode(rows.map(x => JSON.stringify(x)).join('\n') + '\n');
    let network, posts = 0, cancelled = 0, downloads = 0, closed = 0;
    window.HTMLAnchorElement.prototype.click = function () { downloads++; };
    const reader = createInventoryOutputReader({ origin: 'https://synthetic.test', basePath: '/api', fetch: async () => { posts++; return new Response(new ReadableStream({ start(controller) { network = controller; controller.enqueue(encode(frames.slice(0, 2))); }, cancel() { cancelled++; } }), { headers: { 'content-type': 'application/x-ndjson' } }); } });
    const scope = context.createScope('source-output-stream');
    const options = { scope, reader, filter, settings, kind: 'export', onAccessFailure() { }, close() { closed++; }, createWorkbook: async () => new Uint8Array([1]) };
    root = createRoot(host);
    await act(async () => root.render(h(StrictMode, null, h(InventoryOutput, options))));
    await settle();
    assert.equal(posts, 0);
    await act(async () => document.querySelector('.iw-export-dialog form').dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })));
    await settle();
    assert.equal(posts, 0);
    assert.equal(downloads, 0);
    assert.match(document.querySelector('.iw-export-error').textContent, /导出失败了/);
    await act(async () => root.unmount());
    root = null;
    const rows = [];
    const consume = async (input, title, signal) => { assert.equal(title, '库存状况'); for await (const row of input) {
        assert.equal(signal.aborted, false);
        rows.push(row);
    } return new Uint8Array([1, 2, 3]); };
    root = createRoot(host);
    await act(async () => root.render(h(StrictMode, null, h(InventoryOutput, { ...options, createWorkbook: consume }))));
    await act(async () => document.querySelector('.iw-export-dialog form').dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })));
    await settle();
    assert.equal(posts, 1);
    assert.equal(rows.length, 0);
    assert.equal(downloads, 0);
    await act(async () => network.enqueue(encode(frames.slice(2))));
    await settle();
    assert.equal(rows.length, 0);
    assert.equal(downloads, 0);
    await act(async () => network.close());
    await settle();
    assert.equal(rows.flat().includes('9007199254740993'), true);
    assert.equal(downloads, 1);
    assert.equal(closed, 1);
    await act(async () => root.unmount());
    root = null;
    root = createRoot(host);
    await act(async () => root.render(h(InventoryOutput, { ...options, createWorkbook: consume })));
    await act(async () => document.querySelector('.iw-export-dialog form').dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })));
    await settle();
    assert.equal(posts, 2);
    await act(async () => root.unmount());
    root = null;
    await settle();
    assert.equal(cancelled, 1);
    assert.equal(downloads, 1);
    assert.equal(closed, 1);
    const budgetScope = context.createScope('output-budget'), beforeDownloads = downloads, beforeClosed = closed;
    root = createRoot(host);
    await act(async () => root.render(h(InventoryOutput, { ...options, scope: budgetScope, reader: { async *streamOutput() { yield { kind: 'summary', ...summary }; yield { kind: 'product', product }; yield { kind: 'complete', ...summary }; } }, createWorkbook: async (input) => { for await (const row of input) { } return new Uint8Array(8 * 1024 * 1024 + 1); } })));
    await act(async () => document.querySelector('.iw-export-dialog form').dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })));
    await settle();
    assert.match(document.querySelector('.iw-export-error').textContent, /超过当前浏览器导出预算/);
    assert.equal(downloads, beforeDownloads);
    assert.equal(closed, beforeClosed);
    await act(async () => root.unmount());
    root = null;
    budgetScope.dispose();
    scope.dispose();
    console.log('PASS: source output action-only; host must exhaust validated async rows; no row/download at complete-before-EOF; precise full output after EOF; unmount cancels current network and prevents late download. Synthetic DOM/HTTP only.');
}
finally {
    if (root)
        root.unmount();
    dom.window.close();
    await rm(temp, { recursive: true, force: true });
}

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
    await build({ stdin: { contents: "export {createElement,StrictMode,act} from 'react';export {createRoot} from 'react-dom/client';export {ProductList} from './list.tsx';export {ProductDetail,SpecsBody} from './detail.tsx';export {ReadContext} from '../../../loading/read-scope.ts';", resolveDir: here, sourcefile: 'entry.tsx', loader: 'tsx' }, outfile: output, bundle: true, platform: 'browser', format: 'esm', external: ['react', 'react-dom', 'react-dom/*'], banner: { js: "import {createRequire} from 'node:module';const require=createRequire(import.meta.url);" }, jsx: 'automatic', plugins: [{ name: 'source-css-test-only', setup(b) { b.onResolve({ filter: /\.css(?:\?inline)?$/ }, args => ({ path: args.path, namespace: 'test-css' })); b.onLoad({ filter: /.*/, namespace: 'test-css' }, () => ({ contents: 'export default "";', loader: 'js' })); } }], logLevel: 'warning' });
    const { createElement: h, StrictMode, act, createRoot, ProductList, ProductDetail, SpecsBody, ReadContext } = await import(pathToFileURL(output));
    const uid = n => '10000000-0000-4000-8000-' + String(n).padStart(12, '0');
    const context = new ReadContext({ accountId: uid(1), sessionRevision: '1', permissionRevision: '1' });
    const host = document.getElementById('root'), reads = [];
    const pending = kind => read => new Promise((resolve, reject) => reads.push({ kind, read, resolve, reject }));
    const settle = async (ms = 25) => act(async () => { await new Promise(r => setTimeout(r, ms)); });
    const click = async (el) => { assert.ok(el, 'click target'); await act(async () => el.click()); };
    const button = text => [...host.querySelectorAll('button')].find(x => x.textContent.trim() === text);
    const latest = kind => reads.filter(x => x.kind === kind).at(-1);
    const count = kind => reads.filter(x => x.kind === kind).length;
    // Explicit synthetic document-scroll model. JSDOM supplies no layout or wheel proof.
    const scrolling = document.documentElement;
    Object.defineProperty(document, 'scrollingElement', { configurable: true, value: scrolling });
    const writes = [];
    window.scrollTo = ({ left = 0, top = 0 }) => { scrolling.scrollLeft = left; scrolling.scrollTop = top; writes.push({ left, top }); };
    const scope = context.createScope('document-scroll-product', uid(2)), counts = { base: 0, barcodes: 0, prices: 0 };
    const prices = Object.fromEntries(['purchase_price', 'retail_price', 'wholesale5_price', 'wholesale6_price', 'wholesale7_price', 'wholesale8_price', 'wholesale9_price', 'wholesale10_price', 'minimum_price'].map(key => [key, null]));
    const reader = { base: { read: async () => { counts.base++; return { productId: uid(2), code: 'TEST001', name: 'Synthetic scroll target', categoryLabel: null, yearLabel: null, seasonLabel: null, supplierLabel: null, systemCode: null, retailPrice: null }; } }, barcodes: { read: async () => { counts.barcodes++; return { kind: 'SKU_PAGE', productId: uid(2), version: 1, page: 1, pageSize: 50, totalSkus: 28, defaultScheme: { state: 'NOT_SET' }, items: Array.from({ length: 28 }, (_, i) => ({ skuId: uid(100 + i), skuCode: 'SYNTHETIC-' + i, skuEnabled: true, colorId: uid(3), colorLabel: '合成蓝', fitId: uid(4), fitLabel: '合成A', sizeId: uid(200 + i), sizeLabel: String(i), bindingCount: 0, main: null, disabledMainCount: 0, confirmedOldCount: 0, firstConfirmedOld: null })) }; } }, prices: { read: async () => { counts.prices++; return { productId: uid(2), version: 1, prices }; } } };
    let dictionaryFetches = 0;
    const http = { origin: 'https://synthetic.test', basePath: '/api', fetch: async () => { dictionaryFetches++; throw new Error('NOT_SET must not query a dictionary'); } };
    root = createRoot(host);
    await act(async () => root.render(h(StrictMode, null, h(ProductDetail, { scope, http, product: { id: uid(2), label: 'TEST001' }, reader, onAccessFailure() { }, onOpenInventory() { }, close() { } }))));
    await settle();
    assert.equal(writes.length, 0, 'mount never resets a different route scroll');
    await click(button('条码'));
    await settle();
    assert.equal(host.querySelectorAll('.pc-barcode-table tr').length, 29);
    assert.equal(counts.barcodes, 1);
    const table = host.querySelector('.pc-barcode-table');
    table.scrollLeft = 122;
    table.dispatchEvent(new Event('scroll', { bubbles: true }));
    scrolling.scrollTop = 500;
    scrolling.scrollLeft = 7;
    await click(button('价格'));
    await settle();
    assert.equal(host.querySelector('.pc-barcode-table'), null);
    assert.equal(scrolling.scrollTop, 0);
    scrolling.scrollTop = 80;
    await click(button('条码'));
    await settle();
    assert.equal(scrolling.scrollTop, 500);
    assert.equal(scrolling.scrollLeft, 7);
    assert.equal(host.querySelector('.pc-barcode-table').scrollLeft, 122);
    assert.equal(host.querySelector('.pc-barcode-table').scrollTop, 0);
    assert.equal(host.querySelectorAll('.pc-barcode-table tr').length, 29);
    assert.equal(counts.barcodes, 1);
    assert.equal(counts.prices, 1);
    await click(button('价格'));
    await settle();
    assert.equal(scrolling.scrollTop, 80);
    assert.equal(host.querySelector('.pc-barcode-table'), null);
    await click(button('条码'));
    await settle();
    assert.equal(scrolling.scrollTop, 500);
    assert.equal(dictionaryFetches, 0, 'NOT_SET has no default-scheme dictionary query');
    const staleButton = button('价格'), beforeAbort = writes.length;
    await act(async () => scope.dispose());
    await settle();
    await click(staleButton);
    await settle();
    assert.equal(writes.length, beforeAbort);
    assert.equal(host.textContent, '');
    await act(async () => root.unmount());
    root = null;
    assert.equal(writes.length, beforeAbort);
    console.log('PASS: same-target document position500 and independent table horizontal122 retained across heavy DOM release; per-tab price80 restored; barcode28+header and query count1 retained; initial mount/aborted scope/unmount do not write document scroll. Synthetic scroll model only; QF actual wheel/layout finding remains open.');
}
finally {
    if (root)
        root.unmount();
    dom.window.close();
    await rm(temp, { recursive: true, force: true });
}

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
    await build({ stdin: { contents: "export {createElement,StrictMode,act} from 'react';export {createRoot} from 'react-dom/client';export {EditorStock} from './editor-stock.tsx';export {ProductDetail} from './detail.tsx';export {ReadContext} from '../../../loading/read-scope.ts';export {HttpQueryError} from '../../../transport/http-query.ts';", resolveDir: here, sourcefile: 'entry.tsx', loader: 'tsx' }, outfile: output, bundle: true, platform: 'browser', format: 'esm', external: ['react', 'react-dom', 'react-dom/*'], banner: { js: "import {createRequire} from 'node:module';const require=createRequire(import.meta.url);" }, jsx: 'automatic', plugins: [{ name: 'source-css-test-only', setup(b) { b.onResolve({ filter: /\.css(?:\?inline)?$/ }, args => ({ path: args.path, namespace: 'test-css' })); b.onLoad({ filter: /.*/, namespace: 'test-css' }, () => ({ contents: 'export default "";', loader: 'js' })); } }], logLevel: 'warning' });
    const { createElement: h, StrictMode, act, createRoot, EditorStock, ProductDetail, ReadContext, HttpQueryError } = await import(pathToFileURL(output));
    const uid = n => '10000000-0000-4000-8000-' + String(n).padStart(12, '0'), context = new ReadContext({ accountId: uid(1), sessionRevision: '1', permissionRevision: '1' }), host = document.getElementById('root'), calls = [];
    const settle = async () => act(async () => { await new Promise(resolve => setTimeout(resolve, 25)); });
    const click = async (text) => { const button = [...host.querySelectorAll('button')].find(x => x.textContent.trim() === text); assert.ok(button, text); await act(async () => button.click()); };
    const result = (read, quantity) => ({ kind: 'PRODUCT_STOCK_OVERVIEW_V1', productId: uid(2), warehouseMode: read.parameters.warehouseMode, coverage: 'AUTHORIZED_SUBSET', total: quantity === null ? { state: 'UNKNOWN', quantity: null } : { state: 'KNOWN', quantity }, counts: { unknownWarehouses: quantity === null ? 1 : 0 }, items: [{ warehouseId: uid(3), warehouseName: '合成仓', state: quantity === null ? 'UNKNOWN' : 'KNOWN', quantity }] });
    const reader = { readOverview: read => new Promise((resolve, reject) => calls.push({ read, resolve, reject })) }, scope = context.createScope('editor-stock-activation', uid(2));
    let denied = 0;
    const props = { scope, product: { id: uid(2), label: '合成商品' }, reader, denied() { denied++; }, open: undefined };
    root = createRoot(host);
    const render = async (active) => { await act(async () => root.render(h(StrictMode, null, h(EditorStock, { ...props, active })))); await settle(); };
    const finish = async (quantity) => { const call = calls.at(-1); await act(async () => call.resolve(result(call.read, quantity))); await settle(); };
    await render(false);
    assert.equal(calls.length, 0);
    await render(true);
    assert.equal(calls.length, 1);
    await finish('5');
    assert.match(host.textContent, /当前可查看库存：5/);
    await render(true);
    assert.equal(calls.length, 1);
    await render(false);
    await render(true);
    assert.equal(calls.length, 2);
    assert.match(host.textContent, /正在刷新库存，暂显示上次结果/);
    assert.match(host.textContent, /当前可查看库存：5/);
    await finish('7');
    assert.match(host.textContent, /当前可查看库存：7/);
    assert.doesNotMatch(host.textContent, /正在刷新库存/);
    await click('查看全部仓库');
    assert.equal(calls.length, 3);
    assert.equal(calls.at(-1).read.parameters.warehouseMode, 'ALL');
    await finish('7');
    await render(false);
    await render(true);
    assert.equal(calls.length, 4);
    assert.equal(calls.at(-1).read.parameters.warehouseMode, 'ALL');
    await act(async () => calls.at(-1).reject(new Error('synthetic refresh failure')));
    await settle();
    assert.match(host.textContent, /本次读取失败，仍显示上次库存/);
    assert.match(host.textContent, /当前可查看库存：7/);
    await render(false);
    await render(true);
    await finish(null);
    assert.match(host.textContent, /当前可查看库存：未知/);
    assert.doesNotMatch(host.textContent, /全仓为 0|库存：0/);
    await render(false);
    await render(true);
    const late = calls.at(-1);
    await render(false);
    assert.equal(late.read.signal.aborted, true);
    await act(async () => late.resolve(result(late.read, '99')));
    await settle();
    assert.equal(host.textContent, '');
    await render(true);
    assert.notEqual(calls.at(-1), late);
    await finish('8');
    assert.match(host.textContent, /库存：8/);
    await render(false);
    await render(true);
    await act(async () => calls.at(-1).reject(new HttpQueryError('forbidden', 'FORBIDDEN', 403)));
    await settle();
    assert.equal(denied, 1);
    assert.equal(scope.active, false);
    assert.doesNotMatch(host.textContent, /合成仓|库存：8/);
    await act(async () => root.unmount());
    root = null;
    let baseReads = 0;
    const detailCalls = [], detailScope = context.createScope('detail-stock-activation', uid(2)), basic = { productId: uid(2), code: 'SYN', name: '合成商品', categoryLabel: null, yearLabel: null, seasonLabel: null, supplierLabel: null, systemCode: null, retailPrice: null };
    const detailOptions = { scope: detailScope, product: { id: uid(2), label: '合成商品' }, reader: { base: { read: async () => { baseReads++; return basic; } }, stock: { readOverview: read => new Promise((resolve, reject) => detailCalls.push({ read, resolve, reject })) } }, http: { origin: 'https://synthetic.test', basePath: '/api', fetch: async () => { throw Error('unexpected network'); } }, onAccessFailure() { }, close() { } };
    root = createRoot(host);
    await act(async () => root.render(h(StrictMode, null, h(ProductDetail, detailOptions))));
    await settle();
    assert.equal(baseReads, 1);
    await click('库存');
    await settle();
    assert.equal(detailCalls.length, 1);
    await act(async () => detailCalls[0].resolve(result(detailCalls[0].read, '5')));
    await settle();
    await click('基础资料');
    await settle();
    assert.equal(baseReads, 1, 'non-stock successful basics keep original lazy cache');
    await click('库存');
    await settle();
    assert.equal(detailCalls.length, 2);
    await act(async () => detailCalls[1].resolve(result(detailCalls[1].read, '7')));
    await settle();
    assert.match(host.textContent, /库存：7/);
    await act(async () => root.unmount());
    root = null;
    detailScope.dispose();
    console.log('PASS T12: actual EditorStock/Stock reactivation5→7; one request per activation, no active rerender duplicates; ALL retained; refresh error labels old7; UNKNOWN not zero; cancel/late ignored; denial clears old data; non-stock basics read once. Synthetic DOM/readers only, no real inventory/browser/performance proof.');
}
finally {
    if (root)
        await (await import('react')).act(async () => root.unmount());
    dom.window.close();
    await rm(temp, { recursive: true, force: true });
}

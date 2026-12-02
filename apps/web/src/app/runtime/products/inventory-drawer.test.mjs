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
let root, dispose;
try {
    const output = path.join(temp, 'entry.mjs');
    await build({ stdin: { contents: "export {createElement,StrictMode,act} from 'react';export {createRoot} from 'react-dom/client';export {openInventoryProductDrawer} from './inventory-drawer.tsx';export {ProductDetail,SpecsBody} from './detail.tsx';export {ReadContext} from '../../../loading/read-scope.ts';", resolveDir: here, sourcefile: 'entry.tsx', loader: 'tsx' }, outfile: output, bundle: true, platform: 'browser', format: 'esm', external: ['react', 'react-dom', 'react-dom/*'], banner: { js: "import {createRequire} from 'node:module';const require=createRequire(import.meta.url);" }, jsx: 'automatic', plugins: [{ name: 'synthetic-focus-lock', setup(b) { b.onResolve({ filter: /^react-focus-lock$/ }, () => ({ path: 'focus-lock', namespace: 'synthetic-focus-lock' })); b.onLoad({ filter: /.*/, namespace: 'synthetic-focus-lock' }, () => ({ contents: 'export default function SyntheticFocusLock(p){return p.children}', loader: 'js' })); } }, { name: 'source-css-test-only', setup(b) { b.onResolve({ filter: /\.css(?:\?inline)?$/ }, args => ({ path: args.path, namespace: 'test-css' })); b.onLoad({ filter: /.*/, namespace: 'test-css' }, () => ({ contents: 'export default "";', loader: 'js' })); } }], logLevel: 'warning' });
    const { createElement: h, StrictMode, act, createRoot, openInventoryProductDrawer, ProductDetail, SpecsBody, ReadContext } = await import(pathToFileURL(output));
    const uid = n => '10000000-0000-4000-8000-' + String(n).padStart(12, '0');
    const context = new ReadContext({ accountId: uid(1), sessionRevision: '1', permissionRevision: '1' });
    const host = document.getElementById('root'), reads = [];
    const pending = kind => read => new Promise((resolve, reject) => reads.push({ kind, read, resolve, reject }));
    const settle = async (ms = 25) => act(async () => { await new Promise(r => setTimeout(r, ms)); });
    const click = async (el) => { assert.ok(el, 'click target'); await act(async () => el.click()); };
    const button = text => [...host.querySelectorAll('button')].find(x => x.textContent.trim() === text);
    const latest = kind => reads.filter(x => x.kind === kind).at(-1);
    const count = kind => reads.filter(x => x.kind === kind).length;
    host.innerHTML = '<button id="inventory-view">查看</button><div id="iw-results" tabindex="0"></div>';
    const anchor = document.getElementById('inventory-view'), viewport = document.getElementById('iw-results');
    anchor.focus();
    viewport.scrollTop = 500;
    viewport.scrollLeft = 122;
    const parent = context.createScope('inventory-drawer-parent');
    let closed = 0;
    const reader = { readProductBasics: pending('base'), readProductSpecifications: pending('specs'), readProductImages: pending('images'), readProductImage: pending('original') };
    const options = { parent, product: { id: uid(2), label: 'TEST001' }, reader, onAccessFailure() { }, anchor, viewport, onClosed() { closed++; } };
    await act(async () => { dispose = openInventoryProductDrawer(options); });
    await settle(40);
    let drawer = document.querySelector('.pc-product-drawer');
    assert.ok(drawer);
    assert.equal(locationHash(), '');
    assert.equal(count('base'), 1);
    assert.equal(count('specs'), 0);
    assert.equal(count('images'), 0);
    assert.equal(count('original'), 0);
    assert.equal(document.querySelectorAll('.pc-product-drawer [role=tab]').length, 3);
    assert.match(drawer.textContent, /只读/);
    await act(async () => latest('base').resolve({ productId: uid(2), code: 'TEST001', name: '合成上衣', categoryLabel: '原分类', yearLabel: '2026', seasonLabel: null, supplierLabel: null, systemCode: '000012', retailPrice: null }));
    await settle();
    assert.equal(drawer.querySelectorAll('.pc-base-grid .field').length, 9);
    assert.match(drawer.textContent, /000012/);
    assert.equal(drawer.querySelector('.ui-required'), null);
    assert.equal(drawer.querySelector('input,select,textarea'), null);
    // Declared short-viewport layout model from QF2-S394-SCROLL-01. JSDOM
    // has no native layout; reading scrollTop persists the browser-like clamp.
    globalThis.innerHeight = 300;
    Object.defineProperty(window, 'innerHeight', { configurable: true, value: 300 });
    const content = drawer.querySelector('.arco-tabs-content');
    assert.ok(content);
    let contentTop = 0;
    Object.defineProperty(content, 'clientHeight', { configurable: true, get: () => 187 });
    Object.defineProperty(content, 'scrollHeight', { configurable: true, get: () => content.querySelector('.pc-base-grid') ? 348 : 269 });
    const clamped = () => Math.min(contentTop, Math.max(0, content.scrollHeight - content.clientHeight));
    Object.defineProperty(content, 'scrollTop', { configurable: true, get() { contentTop = clamped(); return contentTop; }, set(value) { contentTop = Math.max(0, Math.min(value, content.scrollHeight - content.clientHeight)); } });
    const baseTop = 160.65573120117188, specsTop = 81.96720886230469;
    content.scrollTop = baseTop;
    const tab = text => [...document.querySelectorAll('.pc-product-drawer [role=tab]')].find(x => x.textContent === text);
    await click(tab('规格'));
    await settle();
    assert.equal(count('specs'), 1);
    await act(async () => latest('specs').resolve({ productId: uid(2), sizeGroup: { id: uid(3), label: '全组' }, colors: [{ id: uid(4), label: '黑色' }], fits: [{ id: uid(5), label: '原A版' }], sizes: [{ id: uid(6), label: 'S' }, { id: uid(7), label: 'M' }], skus: [{ id: uid(8), colorId: uid(4), fitId: uid(5), sizeId: uid(6) }] }));
    await settle();
    assert.match(drawer.textContent, /全组/);
    assert.match(drawer.textContent, /原A版/);
    assert.doesNotMatch(drawer.textContent, /编辑颜色|编辑版型|选择尺码组/);
    assert.equal(drawer.querySelector('.pc-base-grid'), null);
    assert.equal(content.scrollTop, 0, 'first specs visit must not inherit the clamped base offset');
    content.scrollTop = specsTop;
    await click(tab('基础资料'));
    await settle();
    assert.equal(content.scrollTop, baseTop, 'taller base restores its pre-clamp offset');
    assert.equal(drawer.querySelector('.pc-spec-stack'), null);
    assert.equal(count('base'), 1);
    assert.equal(count('specs'), 1);
    await click(tab('规格'));
    await settle();
    assert.equal(content.scrollTop, specsTop, 'specs retains its independent nonzero offset');
    assert.equal(drawer.querySelector('.pc-base-grid'), null);
    assert.equal(count('base'), 1);
    assert.equal(count('specs'), 1);
    await click(tab('基础资料'));
    await settle();
    assert.equal(content.scrollTop, baseTop);
    await click(tab('规格'));
    await settle();
    assert.equal(content.scrollTop, specsTop);
    await click(tab('图片'));
    await settle();
    assert.equal(count('images'), 1);
    assert.equal(count('specs'), 1);
    await act(async () => latest('images').resolve({ productId: uid(2), images: [{ id: uid(9), label: '原主图', thumbnailUrl: 'https://synthetic.test/thumb.png', role: 'MAIN' }] }));
    await settle();
    assert.match(drawer.textContent, /点击图片查看大图/);
    assert.match(drawer.textContent, /暂无图片/);
    assert.equal(drawer.querySelector('.pc-spec-stack'), null);
    assert.equal(count('original'), 0);
    await click(drawer.querySelector('.pc-arco-photo-preview'));
    assert.equal(count('original'), 1);
    assert.equal(latest('original').read.parameters.imageId, uid(9));
    await act(async () => latest('original').resolve({ productId: uid(2), imageId: uid(9), url: 'https://synthetic.test/original.png' }));
    await settle(40);
    assert.ok(document.querySelector('.arco-image-preview'));
    await act(async () => document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', keyCode: 27, bubbles: true })));
    await settle(40);
    assert.ok(document.querySelector('.pc-product-drawer'));
    assert.equal(closed, 0);
    assert.equal(parent.active, true);
    await act(async () => document.querySelector('.arco-drawer-wrapper').dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', keyCode: 27, bubbles: true })));
    await settle(400);
    assert.equal(document.querySelector('.pc-product-drawer'), null);
    assert.equal(document.querySelector('[data-inventory-product-drawer]'), null);
    assert.equal(closed, 1);
    assert.equal(document.activeElement, anchor);
    assert.equal(viewport.scrollTop, 500);
    assert.equal(viewport.scrollLeft, 122);
    assert.equal(parent.active, true);
    await act(async () => { dispose = openInventoryProductDrawer(options); });
    await settle();
    const late = latest('base');
    await act(async () => parent.dispose());
    await settle();
    assert.equal(late.read.signal.aborted, true);
    assert.equal(document.querySelector('.pc-product-drawer'), null);
    await act(async () => late.resolve({ productId: uid(2), code: 'LATE', name: 'LATE', categoryLabel: null, yearLabel: null, seasonLabel: null, supplierLabel: null, systemCode: null, retailPrice: null }));
    await settle();
    assert.doesNotMatch(document.body.textContent, /LATE/);
    assert.equal(closed, 1);
    assert.equal(locationHash(), '');
    console.log('PASS: inventory source Drawer3tabs/no route navigation/9 readonly fields; first-visit target-only reads, cached specs, inactive heavy DOM release; short1470x300 shared-content base160.6557/specs81.9672 independent offsets across clamp; original images action-only and Esc first closes preview then drawer; close restores anchor and inventory500/122; parent abort cancels and ignores late result. Synthetic DOM with focus-lock test double only; no browser/focus-trap/layout/HTTP/business PASS.');
    const basics = { productId: uid(2), code: 'TEST001', name: '合成上衣', categoryLabel: '原分类', yearLabel: '2026', seasonLabel: null, supplierLabel: '供应商合成秘密', systemCode: '000012', retailPrice: null };
    for (const role of ['ADMIN', 'WAREHOUSE', 'SALESPERSON']) {
        const roleContext = new ReadContext({ accountId: uid(1), sessionRevision: role, permissionRevision: role, role }), scope = roleContext.createScope('product-supplier-' + role), visible = role !== 'SALESPERSON';
        await act(async () => { dispose = openInventoryProductDrawer({ ...options, parent: scope, reader: { ...reader, readProductBasics: async () => basics } }); });
        await settle(40);
        const pane = document.querySelector('.pc-product-drawer .pc-base-grid');
        assert.match(pane.textContent, /合成上衣/);
        assert.equal(pane.textContent.includes('供应商'), visible);
        assert.equal(pane.querySelectorAll('.field').length, visible ? 9 : 8);
        await act(async () => dispose());
        await settle();
        dispose = null;
        root = createRoot(host);
        await act(async () => root.render(h(ProductDetail, { scope, http: {}, product: options.product, reader: { base: { read: async () => basics } }, onAccessFailure() { }, onOpenInventory() { }, close() { } })));
        await settle();
        const full = host.querySelector('.pc-base-grid');
        assert.match(full.textContent, /合成上衣/);
        assert.equal(full.textContent.includes('供应商'), visible);
        assert.equal(full.querySelectorAll('.field').length, visible ? 9 : 8);
        await act(async () => root.unmount());
        root = null;
        roleContext.clear();
    }
    console.log('PASS: supplier metadata is absent from salesperson readonly product drawer/full page only; admin and warehouse retain it.');
    function locationHash() { return window.location.hash; }
}
finally {
    if (dispose)
        await dispose();
    if (root)
        root.unmount();
    dom.window.close();
    await rm(temp, { recursive: true, force: true });
}

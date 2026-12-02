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
    const product = { id: uid(2), label: 'TEST001' };
    const basics = { productId: uid(2), code: 'TEST001', name: '合成上衣', categoryLabel: null, yearLabel: null, seasonLabel: null, supplierLabel: null, systemCode: null, retailPrice: null };
    // First entry into Photos before Specs, for both production surfaces.
    for (const isDrawer of [true, false]) {
        const progressive = context.createScope('progressive-photos-' + isDrawer, uid(2));
        const key = isDrawer ? 'drawer' : 'detail', specKey = key + '-late-specs', imagesKey = key + '-late-images', originalKey = key + '-late-original';
        const specRead = pending(specKey), imagesRead = pending(imagesKey), originalRead = pending(originalKey);
        const baseRead = async () => basics;
        if (isDrawer)
            await act(async () => { dispose = openInventoryProductDrawer({ product, parent: progressive, anchor: null, viewport: null, onAccessFailure() { }, reader: { readProductBasics: baseRead, readProductSpecifications: specRead, readProductImages: imagesRead, readProductImage: originalRead } }); });
        else {
            root = createRoot(host);
            await act(async () => root.render(h(ProductDetail, { scope: progressive, http: {}, product, reader: { base: { read: baseRead }, specs: { read: specRead }, images: { read: imagesRead, readImage: originalRead } }, onAccessFailure() { }, onOpenInventory() { }, close() { } })));
        }
        await settle(45);
        const pane = isDrawer ? document.querySelector('.pc-product-drawer') : host;
        await click([...pane.querySelectorAll('[role=tab]')].find(x => x.textContent.trim() === '图片'));
        await settle();
        assert.equal(count(imagesKey), 1);
        assert.equal(count(specKey), 1);
        await act(async () => latest(imagesKey).resolve({ productId: uid(2), images: [
                { id: uid(91), label: '已授权主图', thumbnailUrl: 'https://synthetic.test/main.png', role: 'MAIN' },
                { id: uid(92), label: '已授权色图', thumbnailUrl: 'https://synthetic.test/color.png', role: 'COLOR', colorId: uid(4) },
            ] }));
        await settle();
        assert.equal(pane.querySelectorAll('.pc-arco-photo-preview').length, 2);
        assert.match(pane.textContent, /颜色图（尚未分组）/);
        assert.doesNotMatch(pane.textContent, /未对应当前颜色|暂无当前颜色/);
        assert.equal(count(originalKey), 0, 'loaded thumbnails do not fetch originals');
        await act(async () => latest(specKey).reject(new Error('SYNTHETIC_SPECS_RETRY')));
        await settle();
        assert.match(pane.textContent, /颜色图（尚未分组）/);
        assert.equal(pane.querySelectorAll('.pc-arco-photo-preview').length, 2);
        await click([...pane.querySelectorAll('button')].find(x => x.textContent.trim() === '重试'));
        await settle();
        assert.equal(count(specKey), 2);
        assert.equal(count(imagesKey), 1, 'spec retry does not refetch images');
        await act(async () => latest(specKey).resolve({ productId: uid(2), sizeGroup: null, colors: [{ id: uid(4), label: '常规墨黑' }], fits: [], sizes: [], skus: [] }));
        await settle();
        assert.doesNotMatch(pane.textContent, /尚未分组|未对应当前颜色/);
        const matched = pane.querySelector('.pc-color-photo-cell');
        assert.match(matched.textContent, /常规墨黑/);
        assert.equal(matched.querySelector('img').alt, '已授权色图');
        assert.equal(count(originalKey), 0);
        await click(matched.querySelector('.pc-arco-photo-preview'));
        await settle();
        assert.equal(count(originalKey), 1);
        assert.equal(latest(originalKey).read.parameters.imageId, uid(92));
        await act(async () => progressive.dispose());
        await settle();
        assert.equal(latest(originalKey).read.signal.aborted, true);
        if (isDrawer)
            dispose = null;
        else {
            await act(async () => root.unmount());
            root = null;
        }
    }
    console.log('PASS: both product photo tabs show authorized thumbnails before specs, keep photos on specs rejection/retry, regroup by exact color ID, and request originals only on click with scope cancellation.');
}
finally {
    if (dispose)
        await dispose();
    if (root)
        root.unmount();
    dom.window.close();
    await rm(temp, { recursive: true, force: true });
}

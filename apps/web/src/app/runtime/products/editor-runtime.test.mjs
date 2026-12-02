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
let root, releaseEditor;
try {
    const output = path.join(temp, 'entry.mjs');
    await build({ stdin: { contents: "export {createElement,useState,StrictMode,act} from 'react';export {createRoot} from 'react-dom/client';export {ProductEditor} from './editor.tsx';export {mountProductEditor} from './editor-entry.tsx';export {useEditorMedia} from './editor-media.tsx';export {EditorBarcodes} from './editor-barcodes.tsx';export {createProductMaintenanceHttpClientV2} from '../../../products/product-maintenance-http-client.ts';export {ProductMaintenanceError} from '../../../products/product-editor-contracts.ts';export {ProductDetail,SpecsBody} from './detail.tsx';export {ReadContext} from '../../../loading/read-scope.ts';export {createReplicaPreviewTransport} from '../../runtime-preview-transport.ts';export {createReadyPageMounts} from '../common/ready-pages.tsx';export {createReplicaSession} from '../common/session.ts';", resolveDir: here, sourcefile: 'entry.tsx', loader: 'tsx' }, outfile: output, bundle: true, platform: 'browser', format: 'esm', external: ['react', 'react-dom', 'react-dom/*'], banner: { js: "import {createRequire} from 'node:module';const require=createRequire(import.meta.url);" }, jsx: 'automatic', plugins: [{ name: 'source-css-test-only', setup(b) { b.onResolve({ filter: /\.css(?:\?inline)?$/ }, args => ({ path: args.path, namespace: 'test-css' })); b.onLoad({ filter: /.*/, namespace: 'test-css' }, () => ({ contents: 'export default "";', loader: 'js' })); } }], logLevel: 'warning' });
    const { createElement: h, useState, StrictMode, act, createRoot, ProductEditor, mountProductEditor, useEditorMedia, EditorBarcodes, createProductMaintenanceHttpClientV2, ProductMaintenanceError, ProductDetail, SpecsBody, ReadContext, createReplicaPreviewTransport, createReadyPageMounts, createReplicaSession } = await import(pathToFileURL(output));
    const uid = n => '10000000-0000-4000-8000-' + String(n).padStart(12, '0');
    const context = new ReadContext({ accountId: uid(1), sessionRevision: '1', permissionRevision: '1' });
    const host = document.getElementById('root'), reads = [];
    const categoryCaption = () => {
        const shadow = host.querySelector('#pc-detail-category').firstElementChild.shadowRoot;
        const value = shadow.querySelector('.arco-cascader-view-value');
        return (value.style.display === 'none' ? shadow.querySelector('.arco-cascader-view-value-mirror') : value).textContent.replaceAll(' ', ' ');
    };
    const pending = kind => read => new Promise((resolve, reject) => reads.push({ kind, read, resolve, reject }));
    const settle = async (ms = 25) => act(async () => { await new Promise(r => setTimeout(r, ms)); });
    const click = async (el) => { assert.ok(el, 'click target'); await act(async () => el.click()); };
    const button = text => [...host.querySelectorAll('button')].find(x => x.textContent.trim() === text);
    const latest = kind => reads.filter(x => x.kind === kind).at(-1);
    const count = kind => reads.filter(x => x.kind === kind).length;
    const prices = Object.fromEntries(['purchase_price', 'retail_price', 'wholesale5_price', 'wholesale6_price', 'wholesale7_price', 'wholesale8_price', 'wholesale9_price', 'wholesale10_price', 'minimum_price'].map(k => [k, k === 'retail_price' ? '0.00' : null]));
    const detail = { productId: uid(2), version: 7, deletedAt: null, values: { productCode: '0012', name: '合成商品', categoryId: uid(3), supplierId: uid(4), seasonIds: null, sizeGroupId: uid(5), year: 2025, systemItemCode: '000012', thickness: '合成旧厚薄值', collarPantsType: '合成旧领型值', defaultBarcodeSchemeId: null, enabled: true, prices }, skus: [{ id: uid(6), expectedVersion: 3, skuCode: '000-OLD', colorId: uid(7), fitId: uid(8), sizeId: uid(9), enabled: true }, { id: uid(10), expectedVersion: 2, skuCode: '停用原码', colorId: uid(7), fitId: uid(8), sizeId: uid(11), enabled: false }], barcodes: [{ id: uid(12), barcode: '0000001234', colorId: uid(7), fitId: uid(8), sizeId: uid(9), kind: 'MAIN', schemeId: null, enabled: false }], references: { categoryPath: [{ id: uid(3), name: '上衣' }], supplier: { id: uid(4), name: '供应商', enabled: true }, seasons: [], sizeGroup: { id: uid(5), name: '完整上衣组' }, defaultBarcodeScheme: null } };
    let key = 0, groupReads = 0;
    const executed = [], saved = [], recovery = [], resolved = [], receipts = [];
    const scope = context.createScope('synthetic-source-editor', uid(2));
    const capability = { loadStyles: () => { throw new Error('must not load old UI'); }, newRequestKey: () => uid(100 + (++key)), allowedActions: ['CREATE', 'EDIT', 'DELETE'], onRecoveryRequired: (...args) => recovery.push(args), recovery: { read: () => null, resolved: (...args) => resolved.push(args) }, reader: { contractVersion: 2, readDetail: pending('detail'), readCandidates: pending('candidate') }, client: { contractVersion: 2, execute: command => new Promise((resolve, reject) => executed.push({ command, resolve, reject })), receipt: command => new Promise((resolve, reject) => receipts.push({ command, resolve, reject })) }, productReader: { readProductSpecifications: pending('specifications') }, dictionaryReader: { readSizeGroups: async () => { groupReads++; return { page: 1, pageSize: 20, total: 1, items: [{ id: uid(5), name: '完整上衣组', sizes: [{ id: uid(9), name: 'S' }, { id: uid(11), name: 'M' }, { id: uid(13), name: 'L 未有SKU' }] }] }; } }, media: { readImages: pending('media'), readOriginal: pending('original') }, stock: { readOverview: pending('stock') } };
    const options = { parent: scope, productId: uid(2), capability, http: { origin: 'https://synthetic.test' }, onAccessFailure() { }, onCanLeaveChange() { }, onClose() { }, onSaved: id => saved.push(id) };
    // A normal edit sends no existing-SKU generation intent. Explicit selection is scoped to missing, enabled SKU only.
    for (const explicit of [false, true]) {
        const own = context.createScope('explicit-barcode-' + explicit, uid(2)), commands = [];
        const extra = { id: uid(991), expectedVersion: 1, skuCode: 'MISSING', colorId: uid(7), fitId: uid(8), sizeId: uid(992), enabled: true };
        const selectedDetail = { ...detail, skus: [...detail.skus, extra] };
        const cap = { ...capability, newRequestKey: () => uid(explicit ? 994 : 993), onRecoveryRequired() { }, recovery: { read: () => null, resolved() { } }, reader: { ...capability.reader, readDetail: async () => selectedDetail }, productReader: { readProductSpecifications: async () => ({ productId: uid(2), colors: [], fits: [], sizeGroup: { id: uid(5), label: '组' }, sizes: [], skus: [] }) }, client: { ...capability.client, execute: async (command) => { commands.push(command); throw new ProductMaintenanceError('conflict', 'PRODUCT_BARCODE_HISTORICAL_MAPPING_REQUIRED', 'rejected', 409); } } };
        root = createRoot(host);
        await act(async () => root.render(h(ProductEditor, { ...options, parent: own, capability: cap })));
        await settle();
        assert.equal(categoryCaption(), '上衣', 'edit preserves the saved category label before candidate reads');
        for (const [id, text] of [['thickness', '合成旧厚薄值'], ['shape', '合成旧领型值']])
            assert.equal(host.querySelector('#pc-detail-' + id).firstElementChild.shadowRoot.querySelector('.arco-select-view-value').textContent, text, 'unknown saved text is still displayed');
        await click(button('条码'));
        const boxes = [...host.querySelectorAll('input[aria-label^="补生成主码"]')];
        assert.equal(boxes.length, 3);
        assert.equal(boxes[0].disabled, true, 'stopped main is preserved');
        assert.equal(boxes[1].disabled, true, 'inactive SKU cannot be selected');
        assert.equal(boxes[2].disabled, false, 'enabled SKU with no main may be selected');
        if (explicit)
            await click(boxes[2]);
        await click(button('保存'));
        await settle();
        assert.equal(commands.length, 1);
        assert.equal(Object.hasOwn(commands[0], 'generateBarcodeSkuIds'), explicit);
        if (explicit)
            assert.deepEqual(commands[0].generateBarcodeSkuIds, [uid(991)]);
        assert.match(host.textContent, /历史.*映射/, 'definite missing mapping shown to user');
        await act(async () => root.unmount());
        root = null;
        own.dispose();
    }
    // MANUAL-MAIN-EDIT-BEGIN: existing SKU, independent narrow EDIT and exact recovery.
    for (const outcome of ['saved', 'uncertain']) {
        const own = context.createScope('manual-main-' + outcome, uid(2)), requests = [], savedMain = [], schemeId = uid(901), valid = { ...detail, values: { ...detail.values, systemItemCode: null, defaultBarcodeSchemeId: schemeId }, references: { ...detail.references, defaultBarcodeScheme: { id: schemeId, name: '合成方案', ruleVersion: 'SYNTHETIC', status: 'CURRENT' } }, skus: [detail.skus[0], detail.skus[1], { ...detail.skus[0], id: uid(903), sizeId: uid(904) }], barcodes: [{ ...detail.barcodes[0], sizeId: uid(904) }] };
        let readVersion = 7;
        const response = (value, status = 200) => new Response(JSON.stringify(value), { status, headers: { 'content-type': 'application/json' } }), client = createProductMaintenanceHttpClientV2({ origin: 'https://synthetic.test', basePath: '/api', fetch: (url, init) => new Promise((resolve, reject) => requests.push({ url, command: init.body ? JSON.parse(init.body) : null, resolve, reject })) });
        const cap = { ...capability, newRequestKey: () => uid(905), client, recovery: { read: () => null, resolved() { } }, onRecoveryRequired() { }, reader: { ...capability.reader, readDetail: async () => ({ ...valid, version: readVersion }) }, productReader: { readProductSpecifications: async () => ({ productId: uid(2), colors: [], fits: [], sizeGroup: null, sizes: [], skus: [] }) } };
        root = createRoot(host);
        await act(async () => root.render(h(ProductEditor, { ...options, parent: own, capability: cap, onSaved: id => savedMain.push(id) })));
        await settle();
        await click(button('条码'));
        await settle();
        let buttons = [...host.querySelectorAll('button')].filter(x => x.textContent.trim() === '指定主条码');
        assert.equal(buttons.length, 3);
        assert.equal(buttons[0].disabled, false);
        assert.equal(buttons[1].disabled, true, 'disabled SKU');
        assert.equal(buttons[2].disabled, true, 'existing even disabled MAIN');
        await click(button('基础资料'));
        let name = host.querySelector('input[aria-label="商品名称"]');
        await act(async () => { Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(name, '未保存'); name.dispatchEvent(new Event('input', { bubbles: true })); });
        await click(button('条码'));
        buttons = [...host.querySelectorAll('button')].filter(x => x.textContent.trim() === '指定主条码');
        assert.equal(buttons[0].disabled, true, 'other draft cannot be silently lost');
        await act(async () => root.unmount());
        root = null;
        own.dispose();
        const own2 = context.createScope('manual-main-clean-' + outcome, uid(2));
        root = createRoot(host);
        await act(async () => root.render(h(ProductEditor, { ...options, parent: own2, capability: cap, onSaved: id => savedMain.push(id) })));
        await settle();
        await click(button('条码'));
        await settle();
        await click([...host.querySelectorAll('button')].find(x => x.textContent.trim() === '指定主条码'));
        const input = document.querySelector('input[aria-label="主条码"]');
        await act(async () => { Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, '001234567890'); input.dispatchEvent(new Event('input', { bubbles: true })); });
        await click([...document.querySelectorAll('.pc-arco-modal button')].find(x => x.textContent.trim() === '确定'));
        await settle();
        assert.equal(requests.length, 1);
        const original = requests[0].command;
        assert.deepEqual(original, { action: 'EDIT', requestKey: uid(905), id: uid(2), expectedVersion: 7, mainBarcodeAdditions: [{ skuId: uid(6), barcode: '001234567890', schemeId }] });
        assert.match(requests[0].url, /products\/v2\/commands$/);
        if (outcome === 'uncertain') {
            await act(async () => requests[0].reject(Error('synthetic lost')));
            await settle();
            assert.match(host.textContent, /保存结果尚未确认/);
            await click(button('查回结果'));
            await settle();
            await act(async () => requests[1].resolve(response({ error: { code: 'RECEIPT_NOT_FOUND', message: 'missing' } }, 404)));
            await settle();
            await click(button('按原请求重试'));
            await settle();
            assert.deepEqual(requests[2].command, original);
        }
        readVersion = 8;
        await act(async () => requests.at(-1).resolve(response({ operationId: uid(906), kind: 'PRODUCT', targetId: uid(2), version: 8 })));
        await settle();
        assert.deepEqual(savedMain, [uid(2)]);
        assert.equal(valid.values.systemItemCode, null);
        assert.equal(valid.values.defaultBarcodeSchemeId, schemeId);
        await act(async () => root.unmount());
        root = null;
        own2.dispose();
    }
    const missingSchemeScope = context.createScope('manual-main-no-scheme', uid(2));
    root = createRoot(host);
    await act(async () => root.render(h(ProductEditor, { ...options, parent: missingSchemeScope, capability: { ...capability, reader: { ...capability.reader, readDetail: async () => ({ ...detail, barcodes: [] }) } } })));
    await settle();
    await click(button('条码'));
    await settle();
    assert.equal([...host.querySelectorAll('button')].find(x => x.textContent.trim() === '指定主条码').disabled, true, 'no existing default scheme cannot start');
    await act(async () => root.unmount());
    root = null;
    missingSchemeScope.dispose();
    const restoreScope = context.createScope('manual-main-restored', uid(2)), restoreCommand = { action: 'EDIT', id: uid(2), expectedVersion: 7, requestKey: uid(907), mainBarcodeAdditions: [{ skuId: uid(6), barcode: '001234567890', schemeId: uid(901) }] }, restoreCalls = [], restoreSaved = [];
    const restoreCap = { ...capability, recovery: { read: () => restoreCommand, resolved() { } }, onRecoveryRequired() { }, client: { ...capability.client, execute: async () => assert.fail('no automatic replay'), receipt: async (command) => { restoreCalls.push(command); return { requestKey: command.requestKey, action: 'EDIT', status: 'COMMITTED', completedAt: '2026-12-01T00:00:00Z', result: { operationId: uid(908), kind: 'PRODUCT', targetId: uid(2), version: 8 } }; } }, reader: { ...capability.reader, readDetail: async () => ({ ...detail, version: 8 }) } };
    root = createRoot(host);
    await act(async () => root.render(h(ProductEditor, { ...options, parent: restoreScope, capability: restoreCap, onSaved: id => restoreSaved.push(id) })));
    await settle();
    assert.match(host.textContent, /保存结果尚未确认/);
    await click(button('查回结果'));
    await settle();
    assert.deepEqual(JSON.parse(JSON.stringify(restoreCalls)), [restoreCommand]);
    assert.deepEqual(restoreSaved, [uid(2)]);
    await act(async () => root.unmount());
    root = null;
    restoreScope.dispose();
    console.log('PASS manual MAIN existing SKU narrow EDIT, disabled/existing MAIN/dirty blocked, null item code preserved, actual client exact-key uncertain recovery and receipt readback; synthetic DOM/HTTP.');
    // MANUAL-MAIN-EDIT-END
    // F07-NONVERSION-CONFLICT-BEGIN: actual HTTP error parser drives the real editor DOM.
    for (const scenario of ['barcode', 'barcode-media', 'version-media', 'uncertain-media']) {
        const own = context.createScope('f07-' + scenario, uid(2)), requests = [], staged = [], notified = [];
        let detailReads = 0, readVersion = 7, ownKeys = 0;
        const response = (value, status = 200) => new Response(JSON.stringify(value), { status, headers: { 'content-type': 'application/json' } });
        const client = createProductMaintenanceHttpClientV2({ origin: 'https://synthetic.test', basePath: '/api', fetch: (url, init) => new Promise((resolve, reject) => requests.push({ url, command: init.body ? JSON.parse(init.body) : null, resolve, reject })) });
        const cap = { ...capability, newRequestKey: () => uid(870 + (++ownKeys)), onRecoveryRequired() { }, recovery: { read: () => null, resolved() { } }, client, reader: { ...capability.reader, readDetail: async () => { detailReads++; return { ...detail, version: readVersion }; } }, productReader: { readProductSpecifications: async () => ({ productId: uid(2), colors: [{ id: uid(7), label: '原黑色' }], fits: [{ id: uid(8), label: '原版型' }], sizeGroup: { id: uid(5), label: '完整上衣组' }, sizes: [{ id: uid(9), label: 'S' }, { id: uid(11), label: 'M' }], skus: [] }) }, media: { ...capability.media, readImages: async () => ({ productId: uid(2), version: readVersion, images: [] }) }, mediaUpload: async (input) => { staged.push(input); return { uploadId: uid(860), mime: 'image/png', byteSize: '9', expiresAt: '2026-11-01T00:00:00Z' }; } };
        root = createRoot(host);
        await act(async () => root.render(h(ProductEditor, { ...options, parent: own, capability: cap, onSaved: id => notified.push(id) })));
        await settle();
        const input = async (label, value) => act(async () => { const el = document.querySelector('input[aria-label="' + label + '"]'); assert.ok(el, label); Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(el, value); el.dispatchEvent(new Event('input', { bubbles: true })); });
        await input('商品名称', 'F07保留名称');
        await click(button('价格'));
        await input('零售价', '15.20');
        if (scenario.includes('media')) {
            await click(button('图片'));
            await settle();
            const file = host.querySelector('input[type="file"]');
            assert.ok(file, 'real gallery upload input');
            Object.defineProperty(file, 'files', { configurable: true, value: [new dom.window.File(['synthetic'], 'f07.png', { type: 'image/png' })] });
            await act(async () => file.dispatchEvent(new Event('change', { bubbles: true })));
            await settle();
            assert.equal(staged.length, 1);
        }
        await click(button('条码'));
        await click(button('补充历史 / 兼容条码'));
        await input('历史 / 兼容条码', 'F07-OCCUPIED');
        await click([...document.querySelectorAll('.pc-arco-modal button')].find(x => x.textContent.trim() === '确定'));
        await click(button('保存'));
        await settle();
        assert.equal(requests.length, 1);
        const first = requests[0].command;
        assert.equal(first.values.name, 'F07保留名称');
        assert.equal(first.values.thickness, '合成旧厚薄值');
        assert.equal(first.values.collarPantsType, '合成旧领型值');
        assert.equal(first.barcodes.at(-1).barcode, 'F07-OCCUPIED');
        assert.equal(first.expectedVersion, 7);
        if (staged.length) {
            assert.equal(first.requestKey, staged[0].commandKey);
            assert.equal(first.imageChanges[0].uploadId, uid(860));
        }
        if (scenario === 'uncertain-media') {
            await act(async () => requests[0].reject(new Error('synthetic transport lost')));
            await settle();
            assert.match(host.textContent, /保存结果尚未确认/);
            assert.equal(button('保存').disabled, true);
            assert.equal(button('补充历史 / 兼容条码').disabled, true);
            assert.equal(detailReads, 1);
            await click(button('查回结果'));
            await settle();
            assert.match(requests[1].url, new RegExp(first.requestKey + '$'));
            await act(async () => requests[1].resolve(response({ error: { code: 'RECEIPT_NOT_FOUND', message: 'synthetic' } }, 404)));
            await settle();
            await click(button('按原请求重试'));
            await settle();
            assert.deepEqual(requests[2].command, first, 'uncertain retry keeps immutable original body and key');
            assert.equal(staged.length, 1);
            readVersion = 8;
            await act(async () => requests[2].resolve(response({ operationId: uid(861), kind: 'PRODUCT', targetId: uid(2), version: 8 })));
            await settle();
        }
        else {
            const version = scenario === 'version-media';
            readVersion = version ? 9 : 7;
            await act(async () => requests[0].resolve(response({ error: { code: version ? 'VERSION_CONFLICT' : 'BARCODE_CONFLICT', message: 'synthetic rejected' } }, 409)));
            await settle();
            assert.match(host.querySelector('h1').textContent, /F07保留名称/);
            if (version) {
                assert.equal(button('保存').disabled, true);
                assert.equal(detailReads, 2);
                assert.match(host.textContent, /版本存在冲突/);
                await click(button('放弃修改并载入最新资料'));
                await click([...document.querySelectorAll('dialog[open] footer button')].find(x => x.textContent.trim() === '取消'));
                assert.match(host.querySelector('h1').textContent, /F07保留名称/);
                assert.equal(button('保存').disabled, true);
                await click(button('放弃修改并载入最新资料'));
                await click([...document.querySelectorAll('dialog[open] footer button')].find(x => x.textContent.trim() === '确定'));
                await settle();
                assert.match(host.querySelector('h1').textContent, /合成商品/);
                await click(button('条码'));
                assert.doesNotMatch(host.textContent, /F07-OCCUPIED/);
                await click(button('保存'));
                await settle();
                assert.equal(requests[1].command.expectedVersion, 9);
                assert.equal(Object.hasOwn(requests[1].command, 'imageChanges'), false, 'discard remount clears old staged media');
                assert.notEqual(requests[1].command.requestKey, first.requestKey);
            }
            else {
                assert.equal(button('保存').disabled, false, 'definite BARCODE_CONFLICT must remain correctable');
                assert.doesNotMatch(host.textContent, /版本存在冲突/);
                assert.equal(detailReads, 1, 'nonversion rejection does not fetch a replacement baseline');
                await click(button('价格'));
                assert.equal(host.querySelector('input[aria-label="零售价"]').value, '15.20');
                await click(button('条码'));
                assert.match(host.textContent, /F07-OCCUPIED/);
                await click(button('查看'));
                await click([...document.querySelectorAll('.pc-arco-modal button')].find(x => x.textContent.trim() === '移除'));
                await click([...document.querySelectorAll('.pc-arco-modal button')].find(x => x.textContent.trim() === '关闭'));
                await click(button('保存'));
                await settle();
                const corrected = requests[1].command;
                assert.equal(corrected.expectedVersion, 7);
                assert.equal(corrected.values.name, 'F07保留名称');
                assert.equal(corrected.values.prices.retail_price, '15.20');
                assert.deepEqual(corrected.barcodes, detail.barcodes);
                if (staged.length) {
                    assert.deepEqual(corrected.imageChanges, first.imageChanges);
                    assert.equal(corrected.requestKey, staged[0].commandKey);
                    assert.equal(staged.length, 1);
                }
                else
                    assert.notEqual(corrected.requestKey, first.requestKey);
                readVersion = 8;
                await act(async () => requests[1].resolve(response({ operationId: uid(862), kind: 'PRODUCT', targetId: uid(2), version: 8 })));
                await settle();
                assert.deepEqual(notified, [uid(2)]);
            }
        }
        await act(async () => root.unmount());
        root = null;
        own.dispose();
    }
    console.log('PASS F07 actual HTTP parser -> editor: definite barcode conflict corrected with draft/version retained; staged uploadId/prepared commandKey reused once; exact VERSION_CONFLICT explicitly discarded before reload; uncertain locks edits and retries immutable original. Synthetic HTTP/DOM, no PG.');
    // F07-NONVERSION-CONFLICT-END
    // R1-DEFAULT-FIT: candidate visibility cannot authorize a global default identity.
    for (const mode of ['visible-A', 'visible-5', 'ambiguous', 'missing', 'EDIT', 'restored-CREATE']) {
        const own = context.createScope('server-default-' + mode);
        let reads = 0;
        const retained = { action: 'CREATE', requestKey: uid(803), values: { ...detail.values, seasonIds: [] }, skus: [], barcodes: [], skuSelection: { colorIds: [uid(7)], fitIds: [uid(804)] } };
        const cap = { ...capability, reader: { ...capability.reader, readDetail: async () => detail, readCandidates: async (read) => { reads++; return { ...read.parameters, total: 1, items: [{ id: uid(801), name: 'A版（标准）', code: mode === 'visible-A' ? 'A' : '5' }] }; } }, recovery: { read: () => mode === 'restored-CREATE' ? retained : null, resolved() { } } };
        root = createRoot(host);
        await act(async () => root.render(h(ProductEditor, { ...options, parent: own, productId: mode === 'EDIT' ? uid(2) : null, capability: cap })));
        await settle();
        await click(button('规格'));
        assert.equal(reads, 0, 'candidate list is never used to mint default A');
        assert.doesNotMatch(host.querySelectorAll('.pc-spec-values')[1].textContent, /A版（标准）/);
        if (!['EDIT', 'restored-CREATE'].includes(mode)) {
            assert.equal(host.querySelectorAll('.pc-spec-values')[1].textContent, '未设置');
            assert.equal(button('保存').disabled, false);
            assert.doesNotMatch(host.textContent, /服务端确认唯一有效的A版/);
        }
        await act(async () => root.unmount());
        root = null;
        own.dispose();
    }
    console.log('PASS R1 unselected fit stays empty for server-side verified default; visible candidate A/5 never authorizes default; existing and restored non-A preserved. Synthetic DOM only.');
    // R1-DEFAULT-FIT-END
    // SOURCE582-PARTIAL-RECOVERY-BEGIN: command SKU presence never proves baseline completeness.
    const partialScope = context.createScope('partial-restored-edit', uid(2)), partialSaved = [], partialCommand = { action: 'EDIT', id: uid(2), expectedVersion: 7, requestKey: uid(980), values: detail.values, skus: [detail.skus[0]], barcodes: detail.barcodes, skuSelection: { colorIds: [uid(7)], fitIds: [uid(8)] } };
    let partialExecutions = 0;
    const partialCap = { ...capability, onRecoveryRequired() { }, reader: { ...capability.reader, readDetail: pending('partial-recovery-detail') }, recovery: { read: () => partialCommand, resolved() { } }, client: { ...capability.client, execute() { partialExecutions++; throw Error('restored command must not be replayed'); }, receipt: async () => ({ requestKey: partialCommand.requestKey, action: 'EDIT', status: 'COMMITTED', completedAt: '2026-10-26T00:00:00Z', result: { operationId: uid(981), kind: 'PRODUCT', targetId: uid(2), version: 8 } }) } };
    root = createRoot(host);
    await act(async () => root.render(h(ProductEditor, { ...options, parent: partialScope, capability: partialCap, onSaved: id => partialSaved.push(id) })));
    await settle();
    assert.equal(count('partial-recovery-detail'), 0);
    assert.equal(partialCommand.skus.length, 1);
    await click(button('查回结果'));
    await settle();
    const oldA = detail.skus[0], oldB = { ...detail.skus[1], enabled: true };
    await act(async () => latest('partial-recovery-detail').resolve({ ...detail, version: 8, skus: [oldA, oldB] }));
    await settle();
    assert.doesNotMatch(host.textContent, /本次新增规格中|未生成主码的规格/, 'old B absent from partial command is not proven new');
    assert.deepEqual(partialSaved, [uid(2)], 'confirmed saved product remains navigable without a complete prior baseline');
    assert.equal(partialExecutions, 0);
    assert.equal(partialCommand.requestKey, uid(980));
    await act(async () => root.unmount());
    root = null;
    partialScope.dispose();
    console.log('PASS: SOURCE582 partial restored EDIT A command with same-version A/B readback never labels old B as newly added; original key/no execute/view preserved. Synthetic only.');
    // SOURCE582-PARTIAL-RECOVERY-END
    // Explicit existing-SKU refill must be checked against exact-version readback, not treated as a fresh SKU.
    for (const scenario of ['missing', 'present', 'later-version']) {
        const own = context.createScope('refill-readback-' + scenario, uid(2)), saved = [];
        let readsCount = 0;
        const pendingReads = [];
        const missingSku = { id: uid(985), expectedVersion: 1, skuCode: 'EXISTING-MISSING', colorId: uid(7), fitId: uid(8), sizeId: uid(986), enabled: true };
        const before = { ...detail, skus: [...detail.skus, missingSku] };
        const cap = { ...capability, newRequestKey: () => uid(987), onRecoveryRequired() { }, recovery: { read: () => null, resolved() { } }, reader: { ...capability.reader, readDetail: () => { readsCount++; return readsCount === 1 ? Promise.resolve(before) : new Promise(resolve => pendingReads.push(resolve)); } }, productReader: { readProductSpecifications: async () => ({ productId: uid(2), colors: [], fits: [], sizeGroup: { id: uid(5), label: '组' }, sizes: [], skus: [] }) }, client: { ...capability.client, execute: async (command) => { assert.deepEqual(command.generateBarcodeSkuIds, [uid(985)]); return { operationId: uid(988), kind: 'PRODUCT', targetId: uid(2), version: 8 }; } } };
        root = createRoot(host);
        await act(async () => root.render(h(ProductEditor, { ...options, parent: own, capability: cap, onSaved: id => saved.push(id) })));
        await settle();
        await click(button('条码'));
        const box = [...host.querySelectorAll('input[aria-label^="补生成主码"]')].find(x => !x.disabled);
        await click(box);
        await click(button('保存'));
        await settle();
        assert.deepEqual(saved, [], 'receipt alone is not readback');
        const generated = { ...detail.barcodes[0], id: uid(989), barcode: '555395661504207', sizeId: uid(986), enabled: true };
        await act(async () => pendingReads[0]({ ...before, version: scenario === 'later-version' ? 9 : 8, barcodes: [...before.barcodes, ...(scenario === 'present' ? [generated] : [])] }));
        await settle();
        if (scenario === 'missing') {
            assert.deepEqual(saved, []);
            assert.match(host.textContent, /EXISTING-MISSING/);
            assert.match(host.textContent, /补码/);
        }
        else
            assert.deepEqual(saved, [uid(2)]);
        await act(async () => root.unmount());
        root = null;
        own.dispose();
    }
    // SOURCE580-BARCODE-FEEDBACK-BEGIN: authoritative same-version save readback only.
    for (const scenario of ['manual-non7', 'reference-code-unknown', 'other-scheme', 'new-disabled-main', 'all-main', 'disabled-new-sku', 'later-version']) {
        const feedbackScope = context.createScope('barcode-feedback-' + scenario, uid(2)), feedbackSaved = [], manual = scenario === 'manual-non7' ? 'ERP-X9' : '1234567', feedbackCommand = { action: 'EDIT', id: uid(2), expectedVersion: 7, requestKey: uid(970), values: { ...detail.values, systemItemCode: manual, defaultBarcodeSchemeId: scenario === 'other-scheme' ? uid(971) : '0e70e45e-1a51-4d44-afe8-0002cf3fb7ef' }, skus: detail.skus, barcodes: detail.barcodes, skuSelection: { colorIds: [uid(7)], fitIds: [uid(8)] } };
        let feedbackExecutes = 0, feedbackReject;
        const feedbackCap = { ...capability, reader: { ...capability.reader, readDetail: pending('feedback-detail') }, onRecoveryRequired() { }, newRequestKey: () => feedbackCommand.requestKey, recovery: { read: () => null, resolved() { } }, client: { ...capability.client, execute() { feedbackExecutes++; return new Promise((_resolve, reject) => { feedbackReject = reject; }); }, receipt: async () => ({ requestKey: feedbackCommand.requestKey, action: 'EDIT', status: 'COMMITTED', completedAt: '2026-10-26T00:00:00Z', result: { operationId: uid(973), kind: 'PRODUCT', targetId: uid(2), version: 8 } }) } };
        root = createRoot(host);
        await act(async () => root.render(h(ProductEditor, { ...options, parent: feedbackScope, capability: feedbackCap, onSaved: id => feedbackSaved.push(id) })));
        await settle();
        await act(async () => latest('feedback-detail').resolve({ ...detail, values: feedbackCommand.values }));
        await settle();
        await click(button('保存'));
        await act(async () => feedbackReject(new ProductMaintenanceError('network', 'PRODUCT_OUTCOME_UNKNOWN', 'uncertain')));
        await settle();
        assert.doesNotMatch(host.textContent, /没有主条码/, 'unknown save outcome is never generation failure');
        await click(button('查回结果'));
        await settle();
        assert.doesNotMatch(host.textContent, /没有主条码/, 'receipt without detail cannot decide missing MAIN');
        const addedSku = { ...detail.skus[0], id: uid(974), skuCode: 'NEW-WHITE-S', sizeId: uid(975), enabled: scenario !== 'disabled-new-sku' }, newMain = { ...detail.barcodes[0], id: uid(976), barcode: '5Y1234567001202', sizeId: uid(975), kind: 'MAIN', enabled: scenario !== 'new-disabled-main' }, hasMain = scenario === 'new-disabled-main' || scenario === 'all-main';
        const actual = { ...detail, version: scenario === 'later-version' ? 9 : 8, values: feedbackCommand.values, skus: [...detail.skus, addedSku], barcodes: [...detail.barcodes, ...(hasMain ? [newMain] : [])] };
        await act(async () => latest('feedback-detail').resolve(actual));
        await settle();
        assert.equal(feedbackExecutes, 1);
        assert.equal(feedbackCommand.requestKey, uid(970));
        if (hasMain || scenario === 'disabled-new-sku' || scenario === 'later-version') {
            assert.deepEqual(feedbackSaved, [uid(2)]);
            assert.doesNotMatch(host.textContent, /没有主条码/);
        }
        else {
            assert.deepEqual(feedbackSaved, []);
            assert.match(host.textContent, /商品资料和规格已保存/);
            assert.match(host.textContent, /1 项/);
            assert.match(host.textContent, /NEW-WHITE-S/);
            if (scenario === 'reference-code-unknown')
                assert.match(host.textContent, /当前商品详情未提供具体未生成原因/);
            if (scenario === 'other-scheme')
                assert.match(host.textContent, /所选条码方案/);
            await click(button('查看已保存商品'));
            assert.deepEqual(feedbackSaved, [uid(2)]);
        }
        assert.equal(actual.barcodes[0].barcode, detail.barcodes[0].barcode);
        assert.equal(actual.barcodes[0].enabled, false);
        await act(async () => root.unmount());
        root = null;
        feedbackScope.dispose();
    }
    console.log('PASS: SOURCE580 exact-version actual new SKU/MAIN difference; unknown/receipt-only never missing; manual/non2026/provenance-unknown feedback; disabled MAIN counts as retained, disabled newSKU not generated target; later-version cannot attribute; no rewrite/key change. Synthetic only.');
    // SOURCE580-BARCODE-FEEDBACK-END
    // BARCODE-567-SAVE-ORDER-BEGIN: optional default scheme read never blocks a valid CREATE.
    let orderingKeys = 0, orderingExecutes = 0;
    const orderingWrites = [];
    const orderingScope = context.createScope('default-save-order'), orderingCap = { ...capability, allowedActions: ['CREATE'], newRequestKey: () => { orderingKeys++; return uid(999); }, barcodeSchemeReader: { readBarcodeScheme: pending('ordering-scheme') }, reader: { ...capability.reader, readCandidates: async (read) => ({ page: 1, pageSize: 20, total: 1, items: [{ id: read.parameters.kind === 'years' ? '2026' : read.parameters.kind === 'categories' ? uid(3) : read.parameters.kind === 'suppliers' ? uid(4) : uid(5), name: '选择' + read.parameters.kind, parentId: null }] }) }, client: { ...capability.client, execute: command => new Promise((resolve, reject) => { orderingExecutes++; orderingWrites.push({ command, resolve, reject }); }) } };
    root = createRoot(host);
    await act(async () => root.render(h(ProductEditor, { ...options, parent: orderingScope, productId: null, capability: orderingCap })));
    await settle();
    assert.equal(button('保存').disabled, false, 'optional scheme read does not block save');
    assert.equal(orderingKeys, 0);
    assert.equal(orderingExecutes, 0);
    await act(async () => latest('ordering-scheme').reject(new Error('dictionary down')));
    await settle();
    assert.equal(button('保存').disabled, false, 'failed default read must not permanently lock save');
    assert.equal(button('重试读取2026方案'), undefined);
    assert.equal(button('保存').disabled, false);
    await click(button('条码'));
    assert.equal(button('查看方案').disabled, false);
    assert.equal(orderingKeys, 0);
    assert.equal(orderingExecutes, 0);
    const setOrderingInput = async (label, value) => act(async () => { const input = host.querySelector('input[aria-label="' + label + '"]'); Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, value); input.dispatchEvent(new Event('input', { bubbles: true })); });
    await click(button('基础资料'));
    await setOrderingInput('款号', 'RACE567');
    await setOrderingInput('商品名称', '合法CREATE时序');
    await setOrderingInput('系统货号', '7'.repeat(45));
    assert.equal(host.querySelector('input[aria-label="系统货号"]').hasAttribute('maxlength'), false);
    const orderingChoice = async (id, category = false) => { const shadow = host.querySelector(id).firstElementChild.shadowRoot; await click(shadow.querySelector(category ? '.arco-cascader-view' : '.arco-select-view')); await settle(); const item = shadow.querySelector(category ? '.arco-cascader-list-item-label' : '.arco-select-option'); assert.ok(item, id); await click(item); await settle(); };
    await orderingChoice('#pc-detail-category', true);
    await orderingChoice('#pc-detail-year');
    await orderingChoice('#pc-detail-supplier');
    await click(button('规格'));
    await orderingChoice('#pc-detail-group');
    for (const caption of ['编辑颜色', '编辑版型']) {
        await click(button(caption));
        await settle(60);
        await click(document.querySelector('.pc-spec-picker .arco-select-view'));
        const sourceItem = document.querySelector('.pc-arco-modal [role=option] .arco-select-option');
        assert.ok(sourceItem, caption);
        await click(sourceItem);
        await click([...document.querySelectorAll('.pc-arco-modal button')].find(x => x.textContent.trim() === '确定'));
        await settle();
    }
    await click(button('条码'));
    await settle();
    assert.equal(host.querySelectorAll('tbody tr[data-draft-spec]').length, 3, 'new product uses actual complete dictionary sizes before SAVE');
    assert.equal(orderingExecutes, 0, 'preview never executes product command');
    assert.equal(orderingKeys, 0, 'preview never reserves command/SKU/barcode IDs');
    await click(button('保存'));
    assert.equal(orderingExecutes, 1, host.textContent);
    assert.equal(orderingKeys, 1);
    const orderedCommand = orderingWrites[0].command;
    assert.equal(orderedCommand.values.systemItemCode, '7'.repeat(45));
    assert.deepEqual(JSON.parse(JSON.stringify(orderedCommand.skus)), [], 'display tuples do not become submitted fake SKUs');
    assert.deepEqual(JSON.parse(JSON.stringify(orderedCommand.barcodes)), [], 'draft preview cannot fabricate allocated barcodes');
    assert.equal(orderedCommand.values.defaultBarcodeSchemeId, '9c584ada-9d42-4159-9e51-208577657021');
    assert.equal(button('保存').disabled, true);
    assert.match(host.textContent, /正在保存/);
    assert.equal(button('查看方案').disabled, false);
    assert.equal(orderedCommand.values.defaultBarcodeSchemeId, '9c584ada-9d42-4159-9e51-208577657021', 'late optional default cannot rewrite submitted command');
    await act(async () => orderingWrites[0].reject(new ProductMaintenanceError('network', 'PRODUCT_OUTCOME_UNKNOWN', 'uncertain')));
    await settle();
    assert.match(host.textContent, /保存结果尚未确认/);
    assert.equal(orderingWrites[0].command, orderedCommand);
    assert.equal(orderingKeys, 1);
    assert.equal(orderedCommand.values.defaultBarcodeSchemeId, '9c584ada-9d42-4159-9e51-208577657021');
    assert.equal(button('查看方案').disabled, false);
    await act(async () => root.unmount());
    root = null;
    orderingScope.dispose();
    console.log('PASS: SOURCE567 valid CREATE uses approved category default even without optional label metadata; complete-group preview preserved; late default cannot rewrite original pending or unknown command. Synthetic only.');
    // BARCODE-567-SAVE-ORDER-END
    // BARCODE-2026-DEFAULT-BEGIN: declared real-reader contract, synthetic responses only.
    const scheme2026 = '0e70e45e-1a51-4d44-afe8-0002cf3fb7ef', schemeRow = { id: scheme2026, name: '2026年条码方案', barcodeType: 'Code128', ruleDescription: '已确认说明', codeLength: 15, ruleVersion: 'NATIVE_SOURCE_RETAINED_V1', status: 'CURRENT', applicability: null };
    const schemeCap = { ...capability, allowedActions: [], onRecoveryRequired() { }, barcodeSchemeReader: { readBarcodeScheme: pending('default-2026') }, reader: { ...capability.reader, readDetail: pending('scheme-edit-detail') }, productReader: { readProductSpecifications: pending('scheme-specs') } };
    const mountScheme = async (name, productId = null) => { const own = context.createScope(name, productId); root = createRoot(host); await act(async () => root.render(h(ProductEditor, { ...options, parent: own, productId, capability: schemeCap }))); await settle(); return own; };
    const scheme2023 = '9c584ada-9d42-4159-9e51-208577657021';
    const priorRow = { ...schemeRow, id: scheme2023, name: '2023年条码方案', status: 'HISTORICAL', codeLength: 14 };
    const newSchemeScope = await mountScheme('current2023-new');
    assert.equal(latest('default-2026').read.parameters.schemeId, scheme2023);
    await act(async () => latest('default-2026').resolve(priorRow));
    await settle();
    await click(button('条码'));
    assert.equal(button('查看方案').disabled, false);
    const schemeShadow = host.querySelector('#pc-detail-scheme').firstElementChild.shadowRoot;
    assert.match(schemeShadow.textContent, /2023年条码方案/);
    const clearScheme = schemeShadow.querySelector('[class$="-clear-icon"]');
    assert.ok(clearScheme);
    await click(clearScheme);
    await settle();
    assert.equal(button('查看方案').disabled, true);
    await click(button('基础资料'));
    await click(button('条码'));
    assert.equal(button('查看方案').disabled, true, 'explicit user clear survives tab roundtrip');
    await act(async () => root.unmount());
    root = null;
    newSchemeScope.dispose();
    const selectedScope = await mountScheme('manual-choice-before-default');
    const delayedDefault = latest('default-2026');
    await click(button('条码'));
    const manualShadow = host.querySelector('#pc-detail-scheme').firstElementChild.shadowRoot;
    await click(manualShadow.querySelector('.arco-select-view'));
    await settle();
    await act(async () => latest('candidate').resolve({ page: 1, pageSize: 20, total: 1, items: [{ id: uid(992), name: '用户选择历史方案' }] }));
    await settle();
    const manualOption = [...manualShadow.querySelectorAll('.arco-select-option')].find(x => x.textContent === '用户选择历史方案');
    assert.ok(manualOption);
    await click(manualOption);
    await act(async () => delayedDefault.resolve(schemeRow));
    await settle();
    assert.match(manualShadow.textContent, /用户选择历史方案/);
    assert.doesNotMatch(manualShadow.querySelector('.arco-select-view').textContent, /2026年条码方案/);
    await act(async () => root.unmount());
    root = null;
    selectedScope.dispose();
    const countBeforeEdit = count('default-2026'), existingSchemeScope = await mountScheme('existing-scheme-not-overwritten', uid(2));
    await act(async () => latest('scheme-edit-detail').resolve(detail));
    await settle();
    await click(button('条码'));
    assert.equal(count('default-2026'), countBeforeEdit, 'existing unknown scheme is not replaced');
    assert.equal(button('查看方案').disabled, true);
    await act(async () => root.unmount());
    root = null;
    existingSchemeScope.dispose();
    const lateSchemeScope = await mountScheme('current2026-cancel');
    const lateScheme = latest('default-2026');
    await act(async () => lateSchemeScope.dispose());
    assert.equal(lateScheme.read.signal.aborted, true);
    await act(async () => lateScheme.resolve(schemeRow));
    await settle();
    assert.equal(host.textContent, '');
    await act(async () => root.unmount());
    root = null;
    const restoredSchemeCommand = { action: 'CREATE', requestKey: uid(990), values: { ...detail.values, seasonIds: [], defaultBarcodeSchemeId: uid(991) }, skus: [], barcodes: [], skuSelection: { colorIds: [uid(7)], fitIds: [uid(8)] } }, restoredSchemeScope = context.createScope('default-must-not-replace-original-create');
    const beforeRestore = count('default-2026');
    root = createRoot(host);
    await act(async () => root.render(h(ProductEditor, { ...options, parent: restoredSchemeScope, productId: null, capability: { ...schemeCap, recovery: { ...schemeCap.recovery, read: () => restoredSchemeCommand } } })));
    await settle();
    assert.equal(count('default-2026'), beforeRestore, 'retained CREATE command excludes automatic default');
    await act(async () => root.unmount());
    root = null;
    restoredSchemeScope.dispose();
    console.log('PASS: exact verified 2023 native ID defaults for ordinary new form; manual override survives optional read; existing unknown retained; abort drops late default. Synthetic only.');
    const supplementScope = context.createScope('supplement-only-real-sku');
    let supplementDraft = [];
    const supplementOptions = { active: true, canSupplement: false, skus: detail.skus, barcodes: detail.barcodes, draft: [], names: new Map(), change: rows => { supplementDraft = rows; } };
    root = createRoot(host);
    await act(async () => root.render(h(EditorBarcodes, supplementOptions)));
    assert.equal(button('补充历史 / 兼容条码').disabled, true);
    await act(async () => root.render(h(EditorBarcodes, { ...supplementOptions, canSupplement: true, skus: [{ ...detail.skus[0], id: null }] })));
    assert.equal(button('补充历史 / 兼容条码').disabled, true);
    await act(async () => root.render(h(EditorBarcodes, { ...supplementOptions, canSupplement: true, skus: [detail.skus[0]] })));
    await click(button('补充历史 / 兼容条码'));
    await settle();
    assert.match(document.body.textContent, /回商品页保存后才会生效，原来的主条码不会变。/);
    const rawOld = '0001234567890123 ', oldInput = document.querySelector('input[aria-label="历史 / 兼容条码"]');
    await act(async () => { Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(oldInput, rawOld); oldInput.dispatchEvent(new Event('input', { bubbles: true })); });
    await click([...document.querySelectorAll('button')].find(x => x.textContent.trim() === '确定'));
    assert.equal(supplementDraft[0].barcode, rawOld);
    assert.deepEqual([supplementDraft[0].colorId, supplementDraft[0].fitId, supplementDraft[0].sizeId], [detail.skus[0].colorId, detail.skus[0].fitId, detail.skus[0].sizeId]);
    assert.equal(supplementDraft[0].kind, 'CONFIRMED_OLD');
    assert.equal(supplementDraft[0].schemeId, null);
    assert.equal(detail.barcodes[0].barcode, '0000001234');
    assert.equal(detail.barcodes[0].kind, 'MAIN');
    await act(async () => root.unmount());
    root = null;
    supplementScope.dispose();
    // BARCODE-2026-DEFAULT-END
    // UI-CAPABILITY-465-BEGIN: complete editor surface without product write authority.
    let noWriteExecutes = 0, noWriteUploads = 0, noWriteKeys = 0, noWriteGuard = null, noWriteDiscard = null;
    const noWrite = { ...capability, allowedActions: [], onRecoveryRequired() { }, productReader: { readProductSpecifications: pending('no-write-specifications') }, media: { ...capability.media, readImages: pending('no-write-media') }, newRequestKey: () => { noWriteKeys++; return uid(800); }, client: { ...capability.client, execute: async () => { noWriteExecutes++; throw Error('unexpected ungranted write'); }, receipt: async () => { throw new ProductMaintenanceError('not-found', 'RECEIPT_NOT_FOUND', 'read'); } }, mediaUpload: async () => { noWriteUploads++; throw Error('unexpected ungranted media stage'); }, reader: { ...capability.reader, readDetail: pending('no-write-detail') } };
    const noWriteNew = context.createScope('no-write-new');
    root = createRoot(host);
    await act(async () => root.render(h(ProductEditor, { ...options, parent: noWriteNew, productId: null, capability: noWrite, onCanLeaveChange: guard => { noWriteGuard = guard; }, onCanDiscardChange: guard => { noWriteDiscard = guard; } })));
    await settle();
    assert.equal(noWriteDiscard(), false, 'clean CREATE needs no discard confirmation');
    assert.equal(host.querySelectorAll('[role=tab]').length, 6);
    assert.ok(host.querySelector('.pc-form-grid'));
    assert.equal(button('保存').disabled, true);
    assert.match(host.textContent, /当前未提供商品保存能力/);
    const noWriteName = host.querySelector('input[aria-label="商品名称"]');
    await act(async () => { Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(noWriteName, '未接写入仍保留的草稿'); noWriteName.dispatchEvent(new Event('input', { bubbles: true })); });
    assert.equal(noWriteGuard(), false);
    assert.equal(noWriteDiscard(), true, 'local draft is safely discardable without write permission');
    for (const text of ['规格', '价格', '图片', '条码', '库存']) {
        await click(button(text));
        assert.equal(host.querySelectorAll('[role=tab]').length, 6);
        assert.equal(button('保存').disabled, true);
        if (text === '图片')
            assert.equal(host.querySelector('input[type=file]'), null, 'no product action must prevent media stage UI even when uploader object exists');
    }
    await click(button('基础资料'));
    assert.equal(host.querySelector('input[aria-label="商品名称"]').value, '未接写入仍保留的草稿');
    await click(button('保存'));
    assert.equal(noWriteExecutes, 0);
    assert.equal(noWriteUploads, 0);
    assert.equal(noWriteKeys, 0);
    await act(async () => root.unmount());
    root = null;
    noWriteNew.dispose();
    const noWriteEdit = context.createScope('no-write-edit', uid(2));
    root = createRoot(host);
    await act(async () => root.render(h(ProductEditor, { ...options, parent: noWriteEdit, capability: noWrite, onCanLeaveChange: guard => { noWriteGuard = guard; } })));
    await settle();
    assert.ok(host.querySelector('.pc-form-grid'), 'existing edit keeps full fields while baseline loading');
    assert.equal(host.querySelector('fieldset.pc-editor-body').disabled, true);
    assert.match(host.textContent, /正在读取资料/);
    await act(async () => latest('no-write-detail').reject(new Error('maintenance detail not connected')));
    await settle();
    assert.equal(host.querySelectorAll('[role=tab]').length, 6);
    assert.ok(host.querySelector('input[aria-label="商品名称"]'));
    assert.equal(host.querySelector('fieldset.pc-editor-body').disabled, true);
    assert.match(host.textContent, /资料读取失败/);
    const blockedMediaReads = count('no-write-media');
    await click(button('图片'));
    await settle(100);
    assert.match(host.textContent, /尚未取得商品资料，暂不能读取图片/);
    assert.doesNotMatch(host.textContent, /读取已取消/, 'unstarted metadata must not look like a cancelled image read');
    assert.equal(count('no-write-media'), blockedMediaReads);
    assert.equal(host.querySelector('fieldset.pc-editor-body').disabled, true);
    assert.equal([...host.querySelectorAll('button')].filter(x => x.textContent.trim() === '重试').length, 1, 'only real parent read retry is offered');
    assert.equal(button('重试').matches(':disabled'), false);
    await click(button('库存'));
    await settle(100);
    await click(button('图片'));
    await settle(100);
    assert.doesNotMatch(host.textContent, /读取已取消/);
    assert.equal(count('no-write-media'), blockedMediaReads);
    await click(button('重试'));
    await act(async () => latest('no-write-detail').resolve(detail));
    await settle();
    await click(button('基础资料'));
    assert.equal(host.querySelector('input[aria-label="商品名称"]').value, detail.values.name);
    assert.equal(host.querySelector('fieldset.pc-editor-body').disabled, false);
    assert.equal(button('保存').disabled, true);
    assert.equal(button('删除商品'), undefined);
    await click(button('图片'));
    await settle();
    await act(async () => latest('no-write-media').reject(new Error('actual metadata read failed')));
    await settle();
    assert.match(host.querySelector('fieldset.pc-editor-body').textContent, /资料读取失败/, 'a started image read failure must remain visible');
    const imageRetry = [...host.querySelectorAll('fieldset.pc-editor-body button')].find(x => x.textContent.trim() === '重试');
    assert.ok(imageRetry);
    assert.equal(imageRetry.matches(':disabled'), false);
    await click(imageRetry);
    await act(async () => latest('no-write-media').resolve({ productId: uid(2), version: 7, images: [] }));
    await settle();
    assert.ok(host.querySelector('.pc-arco-photos'));
    assert.equal(host.querySelector('input[type=file]'), null);
    assert.equal(noWriteExecutes, 0);
    assert.equal(noWriteUploads, 0);
    await act(async () => root.unmount());
    root = null;
    noWriteEdit.dispose();
    const retainedNoWrite = { action: 'EDIT', id: uid(2), expectedVersion: 7, requestKey: uid(810), values: detail.values, skus: detail.skus, barcodes: detail.barcodes, skuSelection: { colorIds: [uid(7)], fitIds: [uid(8)] } };
    const noWriteRecoveryScope = context.createScope('no-write-recovery', uid(2));
    root = createRoot(host);
    await act(async () => root.render(h(ProductEditor, { ...options, parent: noWriteRecoveryScope, onCanDiscardChange: guard => { noWriteDiscard = guard; }, capability: { ...noWrite, recovery: { ...noWrite.recovery, read: () => retainedNoWrite } } })));
    await settle();
    assert.equal(noWriteDiscard(), false, 'uncertain original command cannot be discarded');
    assert.equal(host.querySelector('input[aria-label="商品名称"]').value, detail.values.name);
    assert.equal(button('查回结果').disabled, false);
    await click(button('查回结果'));
    await settle();
    assert.equal(noWriteDiscard(), false, 'not-found receipt does not free a retained original command');
    assert.equal(button('按原请求重试').disabled, true);
    await click(button('按原请求重试'));
    assert.equal(noWriteExecutes, 0);
    assert.equal(noWriteKeys, 0);
    assert.equal(retainedNoWrite.requestKey, uid(810));
    await act(async () => root.unmount());
    root = null;
    noWriteRecoveryScope.dispose();
    console.log('PASS: UI465 empty actions keeps CREATE six tabs/local dirty draft; EDIT full locked fields/read error/retry/authoritative values; save/delete/media stage blocked; original unknown receipt remains readable and exact-key replay blocked without action. Synthetic only.');
    // UI-CAPABILITY-465-END
    // All preceding independent owners are disposed. Isolate the legacy flow's absolute read-count assertions.
    reads.length = 0;
    groupReads = 0;
    recovery.length = 0;
    root = createRoot(host);
    await act(async () => root.render(h(StrictMode, null, h(ProductEditor, options))));
    await settle();
    assert.equal(count('detail'), 1);
    assert.equal(count('candidate'), 0);
    assert.equal(count('specifications'), 0);
    assert.equal(count('media'), 0);
    assert.equal(executed.length, 0);
    await act(async () => latest('detail').resolve(detail));
    await settle();
    assert.equal(host.querySelector('input[aria-label="款号"]').value, '0012');
    assert.equal(host.querySelector('input[aria-label="系统货号"]').value, '000012');
    const nameInput = host.querySelector('input[aria-label="商品名称"]');
    await act(async () => { Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(nameInput, '跨页签草稿'); nameInput.dispatchEvent(new Event('input', { bubbles: true })); });
    await click(button('价格'));
    assert.equal(host.querySelectorAll('.pc-price-table tbody tr').length, 9);
    assert.equal(host.querySelector('input[aria-label="零售价"]').value, '0.00');
    await click(button('库存'));
    assert.equal(count('stock'), 1);
    await act(async () => latest('stock').resolve({ kind: 'PRODUCT_STOCK_OVERVIEW_V1', productId: uid(2), warehouseMode: 'NON_ZERO', coverage: 'AUTHORIZED_SUBSET', total: { state: 'UNKNOWN', quantity: null }, counts: { unknownWarehouses: 1 }, items: [] }));
    await settle();
    assert.match(host.textContent, /当前可查看库存：未知/);
    await click(button('基础资料'));
    assert.equal(host.querySelector('.pc-stock-overview'), null);
    assert.equal(host.querySelector('input[aria-label="商品名称"]').value, '跨页签草稿');
    await click(button('规格'));
    await settle();
    assert.equal(count('specifications'), 1);
    await act(async () => latest('specifications').resolve({ productId: uid(2), colors: [{ id: uid(7), label: '原黑色' }], fits: [{ id: uid(8), label: '原版型' }], sizeGroup: { id: uid(5), label: '完整上衣组' }, sizes: [{ id: uid(9), label: 'S' }, { id: uid(11), label: 'M' }], skus: [] }));
    await settle();
    assert.match(host.textContent, /原黑色/);
    assert.match(host.textContent, /L 未有SKU/);
    assert.equal(executed.length, 0);
    assert.equal(groupReads, 1);
    await click(button('基础资料'));
    assert.equal(host.querySelector('.pc-spec-stack'), null);
    await click(button('规格'));
    await settle();
    assert.equal(groupReads, 1, 'full group read retained by stable lightweight owner');
    await click(button('图片'));
    await settle();
    assert.equal(count('media'), 1);
    assert.equal(count('specifications'), 1);
    await act(async () => latest('media').resolve({ productId: uid(2), version: 7, images: [] }));
    await settle();
    assert.ok(host.querySelector('.pc-arco-photos'));
    await click(button('价格'));
    assert.equal(host.querySelector('.pc-arco-photos'), null);
    await click(button('图片'));
    await settle();
    assert.equal(count('media'), 1, 'image metadata retained on tab return');
    await click(button('条码'));
    assert.match(host.textContent, /0000001234/);
    assert.match(host.textContent, /停用/);
    await click(button('保存'));
    assert.equal(executed.length, 1);
    const first = executed[0].command;
    assert.equal(first.action, 'EDIT');
    assert.equal(first.values.thickness, '合成旧厚薄值');
    assert.equal(first.values.collarPantsType, '合成旧领型值');
    assert.deepEqual(JSON.parse(JSON.stringify(first.skus)), detail.skus);
    assert.deepEqual(JSON.parse(JSON.stringify(first.barcodes)), detail.barcodes);
    assert.equal(first.values.seasonIds, null);
    assert.equal(first.values.systemItemCode, '000012');
    assert.equal(Object.hasOwn(first, 'skuSelection'), false);
    await act(async () => executed[0].reject(new ProductMaintenanceError('network', 'PRODUCT_OUTCOME_UNKNOWN', 'uncertain')));
    await settle();
    assert.match(host.textContent, /保存结果尚未确认/);
    assert.equal(button('保存').disabled, true);
    await click(button('查回结果'));
    assert.equal(receipts.length, 1);
    assert.deepEqual(receipts[0].command, first);
    await act(async () => receipts[0].reject(new ProductMaintenanceError('not-found', 'RECEIPT_NOT_FOUND', 'read')));
    await settle();
    await click(button('按原请求重试'));
    assert.equal(executed.length, 2);
    assert.deepEqual(executed[1].command, first);
    assert.equal(key, 1);
    await act(async () => executed[1].resolve({ operationId: uid(30), kind: 'PRODUCT', targetId: uid(2), version: 8 }));
    await settle();
    assert.deepEqual(saved, [], 'receipt alone cannot navigate before authoritative readback');
    assert.equal(count('detail'), 2);
    assert.equal(latest('detail').read.parameters.productId, uid(2));
    await act(async () => latest('detail').reject(new Error('readback unavailable')));
    await settle();
    assert.ok(button('重新读取商品'));
    assert.equal(executed.length, 2);
    await click(button('重新读取商品'));
    await act(async () => latest('detail').resolve(detail));
    await settle();
    assert.deepEqual(saved, [], 'older version7 cannot confirm receipt8');
    assert.equal(executed.length, 2);
    await click(button('重新读取商品'));
    await act(async () => latest('detail').resolve({ ...detail, version: 8 }));
    await settle();
    assert.deepEqual(saved, [uid(2)]);
    assert.equal(key, 1);
    assert.equal(resolved.length, 1);
    await act(async () => root.unmount());
    root = null;
    scope.dispose();
    assert.equal(recovery.length, 0);
    // Ordinary EDIT submits exactly once; confirmation uses only its returned target/version.
    const directScope = context.createScope('ordinary-product-save', uid(2)), directWrites = [], directSaved = [];
    const directCap = { ...capability, reader: { ...capability.reader, readDetail: pending('ordinary-detail') }, client: { ...capability.client, execute: command => new Promise((resolve, reject) => directWrites.push({ command, resolve, reject })) } };
    root = createRoot(host);
    await act(async () => root.render(h(StrictMode, null, h(ProductEditor, { ...options, parent: directScope, capability: directCap, onSaved: id => directSaved.push(id) }))));
    await settle();
    await act(async () => latest('ordinary-detail').resolve(detail));
    await settle();
    await click(button('保存'));
    await click(button('保存'));
    assert.equal(directWrites.length, 1);
    assert.equal(Object.hasOwn(directWrites[0].command, 'skuSelection'), false);
    await act(async () => directWrites[0].resolve({ operationId: uid(31), kind: 'PRODUCT', targetId: uid(2), version: 8 }));
    await settle();
    assert.deepEqual(directSaved, []);
    assert.doesNotMatch(host.textContent, /保存已确认/);
    assert.equal(latest('ordinary-detail').read.parameters.productId, uid(2));
    await act(async () => latest('ordinary-detail').resolve({ ...detail, version: 8 }));
    await settle();
    assert.deepEqual(directSaved, [uid(2)]);
    assert.equal(directWrites.length, 1);
    await act(async () => root.unmount());
    root = null;
    directScope.dispose();
    // F07 above replaces the obsolete generic-rejection read race: only exact version conflicts now start baseline reads.
    // T11-REJECTION-DRAFT-BEGIN: explicit rejection never adopts a fetched baseline without discard confirmation.
    const rejectedScope = context.createScope('rejected-draft-retained', uid(2)), rejectedWrites = [];
    let rejectedGuard = null;
    const rejectedCap = { ...capability, reader: { ...capability.reader, readDetail: pending('rejected-detail') }, client: { ...capability.client, execute: command => new Promise((resolve, reject) => rejectedWrites.push({ command, resolve, reject })) } };
    root = createRoot(host);
    await act(async () => root.render(h(ProductEditor, { ...options, parent: rejectedScope, capability: rejectedCap, onCanLeaveChange: guard => { rejectedGuard = guard; } })));
    await settle();
    await act(async () => latest('rejected-detail').resolve(detail));
    await settle();
    const editInput = async (label, value) => act(async () => { const input = document.querySelector('input[aria-label="' + label + '"]'); Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, value); input.dispatchEvent(new Event('input', { bubbles: true })); });
    await editInput('商品名称', '拒绝后保留名称');
    await click(button('价格'));
    await editInput('零售价', '15.20');
    await click(button('条码'));
    await click(button('补充历史 / 兼容条码'));
    await settle();
    const rejectedBarcode = '0001234567890123 ';
    await editInput('历史 / 兼容条码', rejectedBarcode);
    await click([...document.querySelectorAll('button')].find(x => x.textContent.trim() === '确定'));
    await click(button('保存'));
    await act(async () => rejectedWrites[0].reject(new ProductMaintenanceError('invalid-request', 'INVALID_PRODUCT_MAINTENANCE', 'rejected')));
    await settle();
    assert.equal(count('rejected-detail'), 1, 'ordinary rejection never starts a baseline read');
    assert.equal(button('保存').disabled, false);
    assert.equal(rejectedGuard(), false);
    assert.match(host.querySelector('h1').textContent, /拒绝后保留名称/);
    await click(button('价格'));
    assert.equal(host.querySelector('input[aria-label="零售价"]').value, '15.20');
    await click(button('保存'));
    assert.equal(rejectedWrites.length, 2);
    assert.equal(rejectedWrites[1].command.expectedVersion, 7);
    assert.equal(rejectedWrites[1].command.values.name, '拒绝后保留名称');
    assert.equal(rejectedWrites[1].command.barcodes.at(-1).barcode, rejectedBarcode);
    await act(async () => rejectedWrites[1].reject(new ProductMaintenanceError('conflict', 'VERSION_CONFLICT', 'rejected')));
    await settle();
    assert.equal(button('保存').disabled, true);
    await act(async () => latest('rejected-detail').reject(new Error('baseline read failed')));
    await settle();
    assert.match(host.querySelector('h1').textContent, /拒绝后保留名称/);
    assert.equal(rejectedGuard(), false);
    await click(button('重新读取基准'));
    await act(async () => latest('rejected-detail').resolve({ ...detail, version: 9, values: { ...detail.values, name: '权威新名称' } }));
    await settle();
    assert.match(host.querySelector('h1').textContent, /拒绝后保留名称/);
    await click(button('放弃修改并载入最新资料'));
    await click([...document.querySelectorAll('dialog[open] footer button')].find(x => x.textContent.trim() === '取消'));
    assert.match(host.querySelector('h1').textContent, /拒绝后保留名称/);
    assert.equal(rejectedGuard(), false);
    await click(button('放弃修改并载入最新资料'));
    await click([...document.querySelectorAll('dialog[open] footer button')].find(x => x.textContent.trim() === '确定'));
    await settle();
    assert.match(host.querySelector('h1').textContent, /权威新名称/);
    assert.equal(rejectedGuard(), true);
    assert.equal(button('保存').disabled, false);
    await click(button('保存'));
    assert.equal(rejectedWrites.length, 3);
    assert.equal(rejectedWrites[2].command.expectedVersion, 9);
    assert.deepEqual(JSON.parse(JSON.stringify(rejectedWrites[2].command.barcodes)), detail.barcodes);
    await act(async () => root.unmount());
    root = null;
    rejectedScope.dispose();
    console.log('PASS: T11 ordinary rejection retains name/price/raw draft/version/dirty; conflict read failure/retry/cancel preserve; explicit discard reloads version9 without merging old barcode draft. Synthetic only.');
    // T11-REJECTION-DRAFT-END
    // Closing during committed readback discards its late result without another save.
    const lateScope = context.createScope('late-confirmation', uid(2)), lateSaved = [], lateWrites = [];
    const lateCap = { ...directCap, reader: { ...directCap.reader, readDetail: pending('late-confirm') }, client: { ...directCap.client, execute: async (command) => { lateWrites.push(command); return { operationId: uid(32), kind: 'PRODUCT', targetId: uid(2), version: 8 }; } } };
    root = createRoot(host);
    await act(async () => root.render(h(ProductEditor, { ...options, parent: lateScope, capability: lateCap, onSaved: id => lateSaved.push(id) })));
    await settle();
    await act(async () => latest('late-confirm').resolve(detail));
    await settle();
    await click(button('保存'));
    await settle();
    const lateRead = latest('late-confirm');
    await act(async () => lateScope.dispose());
    await act(async () => lateRead.resolve({ ...detail, version: 8 }));
    await settle();
    assert.deepEqual(lateSaved, []);
    assert.equal(lateRead.read.signal.aborted, true);
    assert.equal(lateWrites.length, 1);
    await act(async () => root.unmount());
    root = null;
    // Restored CREATE confirms the newly assigned native target, not the empty draft ID.
    const createdScope = context.createScope('created-product-confirm', null), createdSaved = [], createdId = uid(900), createCommand = { action: 'CREATE', requestKey: uid(901), values: { ...detail.values, seasonIds: [], defaultBarcodeSchemeId: uid(903) }, skus: [], barcodes: [], skuSelection: { colorIds: [uid(7)], fitIds: [uid(8)] } };
    const createCap = { ...capability, reader: { ...capability.reader, readDetail: pending('created-detail') }, recovery: { read: () => createCommand, resolved() { } }, client: { ...capability.client, execute() { throw new Error('must not replay committed CREATE'); }, receipt: async () => ({ requestKey: createCommand.requestKey, action: 'CREATE', status: 'COMMITTED', completedAt: '2026-10-25T00:00:00Z', result: { operationId: uid(902), kind: 'PRODUCT', targetId: createdId, version: 1 } }) } };
    root = createRoot(host);
    await act(async () => root.render(h(ProductEditor, { ...options, parent: createdScope, productId: null, capability: createCap, onSaved: id => createdSaved.push(id) })));
    await settle();
    assert.equal(count('created-detail'), 0);
    assert.equal(host.querySelector('input[aria-label="款号"]').value, createCommand.values.productCode);
    assert.equal(host.querySelector('input[aria-label="商品名称"]').value, createCommand.values.name);
    assert.equal(button('保存').disabled, true);
    await click(button('查回结果'));
    await settle();
    assert.equal(latest('created-detail').read.parameters.productId, createdId);
    await act(async () => latest('created-detail').resolve({ ...detail, productId: createdId, version: 1, values: { ...detail.values, seasonIds: [], defaultBarcodeSchemeId: uid(903) }, skus: [], barcodes: [], references: { ...detail.references, defaultBarcodeScheme: { id: uid(903), name: '合成选定方案', ruleVersion: 'SYNTHETIC_V1', status: 'CURRENT' } } }));
    await settle();
    assert.deepEqual(createdSaved, []);
    assert.match(host.textContent, /暂无规格\/条码/);
    assert.match(host.textContent, /不影响不依赖扫码的业务/);
    await click(button('查看已保存商品'));
    assert.deepEqual(createdSaved, [createdId]);
    await act(async () => root.unmount());
    root = null;
    createdScope.dispose();
    // Restored EDIT displays exact retained inputs/tuples without fabricating an aggregate.
    const retainedScope = context.createScope('retained-edit-view', uid(2)), beforeRetainedReads = count('detail'), beforeRetainedSpecs = count('specifications');
    root = createRoot(host);
    await act(async () => root.render(h(ProductEditor, { ...options, parent: retainedScope, capability: { ...capability, recovery: { read: () => first, resolved() { } } } })));
    await settle();
    assert.equal(count('detail'), beforeRetainedReads);
    assert.equal(host.querySelector('input[aria-label="商品名称"]').value, first.values.name);
    assert.equal(button('保存').disabled, true);
    await click(button('价格'));
    assert.equal(host.querySelector('input[aria-label="零售价"]').value, '0.00');
    await click(button('条码'));
    await settle();
    assert.equal(host.querySelectorAll('.pc-barcode-table tbody tr').length, 2);
    assert.equal(count('specifications'), beforeRetainedSpecs);
    assert.match(host.textContent, /0000001234/);
    await act(async () => root.unmount());
    root = null;
    retainedScope.dispose();
    // The real mount receives a page scope with no entity; it must bind EDIT recovery to productId.
    const routeParent = context.createScope('normal-product-route-parent'), mountHost = document.createElement('div'), beforeBoundRead = count('detail');
    host.append(mountHost);
    assert.equal(routeParent.entityId, null);
    await act(async () => { releaseEditor = mountProductEditor(mountHost, { ...options, parent: routeParent, capability: { ...capability, recovery: { read: () => first, resolved() { } } } }); });
    await settle();
    assert.equal(count('detail'), beforeBoundRead);
    assert.equal(mountHost.querySelector('input[aria-label="商品名称"]').value, first.values.name);
    assert.match(mountHost.textContent, /保存结果尚未确认/);
    await act(async () => releaseEditor());
    releaseEditor = null;
    assert.equal(routeParent.active, true, 'leaf disposal must not dispose shell route scope');
    assert.equal(mountHost.textContent, '');
    routeParent.dispose();
    assert.equal(routeParent.active, false);
    mountHost.remove();
    // Barcode owner retains page and scroll while its inactive heavy table is released.
    const manySkus = Array.from({ length: 52 }, (_, index) => ({ id: uid(500 + index), expectedVersion: 1, skuCode: 'SYN-' + index, colorId: uid(600 + index), fitId: uid(8), sizeId: uid(9), enabled: true }));
    function BarcodeOwner() { const [active, setActive] = useState(true); return h('div', null, h('button', { onClick: () => setActive(!active) }, '切换条码DOM'), h(EditorBarcodes, { active, skus: manySkus, barcodes: [], draft: [], names: new Map(), change() { } })); }
    root = createRoot(host);
    await act(async () => root.render(h(StrictMode, null, h(BarcodeOwner))));
    await settle();
    await click(host.querySelector('button[aria-label="第2页"]'));
    assert.equal(host.querySelectorAll('.pc-barcode-table tbody tr').length, 2);
    const barcodeTable = host.querySelector('.pc-barcode-table');
    barcodeTable.scrollLeft = 122;
    await act(async () => barcodeTable.dispatchEvent(new Event('scroll', { bubbles: true })));
    await click(button('切换条码DOM'));
    assert.equal(host.querySelector('.pc-barcode-table'), null);
    await click(button('切换条码DOM'));
    assert.equal(host.querySelectorAll('.pc-barcode-table tbody tr').length, 2);
    assert.equal(host.querySelector('.pc-barcode-table').scrollLeft, 122);
    assert.equal(host.querySelector('[aria-current="page"]').textContent, '2');
    await act(async () => root.unmount());
    root = null;
    // Restored uncertain DELETE must not read a possibly deleted product before its original receipt.
    const scope2 = context.createScope('synthetic-restored-editor', uid(2)), original = { action: 'DELETE', id: uid(2), expectedVersion: 7, requestKey: uid(200) };
    const before = count('detail');
    const retained = { ...capability, recovery: { read: () => original, resolved() { } } };
    root = createRoot(host);
    await act(async () => root.render(h(ProductEditor, { ...options, parent: scope2, capability: retained })));
    await settle();
    assert.equal(count('detail'), before);
    assert.match(host.textContent, /保存结果尚未确认/);
    await act(async () => root.unmount());
    root = null;
    scope2.dispose();
    assert.deepEqual(JSON.parse(JSON.stringify(recovery.at(-1)[0])), original);
    // Confirmed DELETE closes once and never reads the removed product's detail.
    const deletedScope = context.createScope('confirmed-delete-close', uid(2));
    let deleteClosed = 0;
    const deletedBefore = count('detail'), savedBeforeDelete = saved.length;
    root = createRoot(host);
    await act(async () => root.render(h(ProductEditor, { ...options, parent: deletedScope, capability: retained, onClose() { deleteClosed++; } })));
    await settle();
    await click(button('查回结果'));
    const deleteReceipt = receipts.at(-1);
    await act(async () => deleteReceipt.resolve({ requestKey: original.requestKey, action: 'DELETE', status: 'COMMITTED', completedAt: '2026-10-25T00:00:00Z', result: { operationId: uid(910), kind: 'PRODUCT', targetId: uid(2), version: 8 } }));
    await settle();
    assert.equal(deleteClosed, 1);
    assert.equal(count('detail'), deletedBefore);
    assert.equal(saved.length, savedBeforeDelete);
    await act(async () => root.unmount());
    root = null;
    deletedScope.dispose();
    // Media operations use actual returned image versions and the one root stage key.
    const mediaScope = context.createScope('synthetic-media-editor', uid(2));
    const staging = [], revoked = [];
    let gallery;
    URL.revokeObjectURL = url => revoked.push(url);
    let blobIndex = 0;
    URL.createObjectURL = () => `blob:synthetic-${++blobIndex}`;
    const mediaCap = { ...capability, mediaUpload: input => new Promise((resolve, reject) => staging.push({ input, resolve, reject })) };
    const mediaOptions = { scope: mediaScope, productId: uid(2), version: 7, capability: mediaCap, controller: { reserveRequestKey: () => uid(300) }, active: true, locked: false, changed() { }, denied() { } };
    function Gallery() { gallery = useEditorMedia(mediaOptions); return gallery.render([{ id: uid(7), label: '原黑色' }]); }
    root = createRoot(host);
    await act(async () => root.render(h(StrictMode, null, h(Gallery))));
    await settle();
    await act(async () => latest('media').resolve({ productId: uid(2), version: 6, images: [{ id: uid(50), version: 4, role: null, colorId: null, displayOrder: 0, mime: 'image/png', byteSize: '12', createdAt: '2026-10-25T00:00:00Z', createdByAccountId: null, thumbnailUrl: 'https://synthetic.test/thumb', thumbnailState: 'READY' }] }));
    await settle();
    assert.equal(count('original'), 0);
    assert.ok(button('重新读取图片资料'));
    await click(button('重新读取图片资料'));
    await act(async () => latest('media').resolve({ productId: uid(2), version: 7, images: [{ id: uid(50), version: 4, role: null, colorId: null, displayOrder: 0, mime: 'image/png', byteSize: '12', createdAt: '2026-10-25T00:00:00Z', createdByAccountId: null, thumbnailUrl: 'https://synthetic.test/thumb', thumbnailState: 'READY' }] }));
    await settle();
    assert.equal(button('重新读取图片资料'), undefined);
    const file = new File(['synthetic'], 'image.png', { type: 'image/png' });
    await act(async () => { const input = host.querySelector('input[type=file]'); assert.ok(input); Object.defineProperty(input, 'files', { configurable: true, value: [file] }); input.dispatchEvent(new Event('change', { bubbles: true })); });
    await settle();
    assert.equal(staging.length, 1);
    assert.equal(staging[0].input.commandKey, uid(300));
    assert.equal(staging[0].input.productId, uid(2));
    assert.equal(gallery.pending, true);
    assert.equal(gallery.changes.length, 0);
    await act(async () => staging[0].reject(new Error('synthetic upload failure')));
    await settle();
    assert.match(host.textContent, /synthetic upload failure/);
    await click(button('重试上传'));
    assert.equal(staging.length, 2);
    assert.equal(staging[1].input.uploadKey, staging[0].input.uploadKey);
    assert.equal(staging[1].input.commandKey, staging[0].input.commandKey);
    await act(async () => staging[1].resolve({ uploadId: uid(51), mime: 'image/png', byteSize: '9', expiresAt: '2026-10-26T00:00:00Z' }));
    await settle();
    assert.equal(gallery.pending, false);
    assert.deepEqual(gallery.changes, [{ action: 'ADD', uploadId: uid(51), role: 'MAIN', colorId: null, displayOrder: 1 }]);
    assert.match(host.textContent, /未分类图片/);
    await act(async () => root.unmount());
    root = null;
    await settle();
    assert.equal(revoked.length, 1);
    mediaScope.dispose();
    const schemeViewScope = context.createScope('scheme-name-view', uid(2)), schemeRequests = [];
    const schemeHttp = { origin: 'https://synthetic.test', basePath: '/api', fetch: async (url, init) => { schemeRequests.push(JSON.parse(init.body)); return new Response(JSON.stringify({ id: uid(903), name: '按真实ID读取的历史方案', barcodeType: 'CODE128', ruleDescription: 'declared synthetic', codeLength: 14, ruleVersion: 'historical', status: 'HISTORICAL', applicability: null }), { status: 200, headers: { 'content-type': 'application/json' } }); } };
    root = createRoot(host);
    await act(async () => root.render(h(ProductDetail, { scope: schemeViewScope, http: schemeHttp, product: { id: uid(2), label: '商品' }, reader: { base: { read: async () => null }, barcodes: { read: async () => ({ kind: 'SKU_PAGE', productId: uid(2), version: 7, page: 1, pageSize: 50, totalSkus: 0, defaultScheme: { state: 'AVAILABLE', schemeId: uid(903) }, items: [] }) } }, onAccessFailure: error => { throw error; }, onOpenInventory() { }, close() { } })));
    await settle();
    assert.equal(schemeRequests.length, 0);
    await click(button('条码'));
    await settle(100);
    assert.deepEqual(schemeRequests, [{ schemeId: uid(903) }]);
    assert.match(host.textContent, /按真实ID读取的历史方案/);
    await act(async () => root.unmount());
    root = null;
    schemeViewScope.dispose();
    console.log('PASS actual ProductDetail barcode tab: lazy exact scheme ID name read, no substitute current scheme');
    const preview = createReplicaPreviewTransport(), offlineSession = createReplicaSession(preview.http), routes = [];
    await act(async () => offlineSession.auth.resolveSession());
    let offlineKeys = 0;
    const offlinePages = createReadyPageMounts({ session: offlineSession, previewProductCreate: true, routes: { products: true, productFullPage: true, productMediaReady: true, barcodeSchemes: true, maintenance: preview.maintenance }, newRequestKey: () => uid(++offlineKeys), inventory: {}, catalogue: { onChanged() { } } }, route => { routes.push(route); }, async () => { });
    const waitFor = async (pred) => { for (let i = 0; i < 35; i++) {
        if (pred())
            return;
        await settle(25);
    } assert.ok(pred(), host.textContent); };
    const changeValue = async (input) => { await act(async () => { const [element, value] = input; Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(element, value); element.dispatchEvent(new Event('input', { bubbles: true })); }); };
    const chooseSpec = async (caption, remove = false) => {
        await click(button(caption));
        const modal = document.querySelector('.pc-arco-modal');
        await click(modal.querySelector('.pc-spec-picker .arco-select-view'));
        const selector = '[role=option][aria-selected="' + String(remove) + '"]';
        await waitFor(() => modal.querySelector(selector));
        await click(modal.querySelector(selector + ' .arco-select-option'));
        await click([...modal.querySelectorAll('button')].find(x => x.textContent.trim() === '确定'));
    };
    const pick = async (id, text, category = false) => {
        const shadow = host.querySelector(id).firstElementChild.shadowRoot;
        await click(shadow.querySelector(category ? '.arco-cascader-view' : '.arco-select-view'));
        const find = text => [...shadow.querySelectorAll(category ? '.arco-cascader-list-item-label' : '.arco-select-option')].find(row => row.textContent.trim() === text);
        if (category && text === '西裤') {
            await waitFor(() => find('西服'));
            await click(find('西服'));
            await settle();
        }
        await waitFor(() => find(text));
        await click(find(text));
        await settle();
    };
    try {
        for (const [category, caption, categoryId, scheme, withPhoto] of [
            ['西裤', '西服 / 西裤', '00000000-0000-4000-8000-000000002340', scheme2026, true],
            ['T恤', 'T恤', '00000000-0000-4000-8000-000000002301', scheme2023, false],
        ]) {
            const own = offlineSession.reads.createScope('offline-new-' + category);
            let page;
            await act(async () => { page = await offlinePages.mount(host, 'products/new', own); });
            try {
                await waitFor(() => button('保存') && !button('保存').disabled);
                assert.equal(host.querySelector('#pc-detail-category').firstElementChild.shadowRoot.querySelector('.arco-cascader-view-input').placeholder, '选择商品分类', 'empty selection shows the regular placeholder');
                assert.doesNotMatch(host.textContent, /当前未提供商品保存能力|未选版型时|正在读取新建商品的2026/);
                for (const [label, value] of [['款号', withPhoto ? 'D-SUIT' : 'D-OTHER'], ['商品名称', category + '测试'], ['系统货号', 'TEST08']])
                    await changeValue([host.querySelector('input[aria-label="' + label + '"]'), value]);
                await pick('#pc-detail-category', category, true);
                assert.equal(categoryCaption(), caption, 'Cascader field shows names, not the category ID');
                await pick('#pc-detail-year', '2026');
                await pick('#pc-detail-supplier', '示例供应商 · 华成服饰');
                await pick('#pc-detail-thickness', '常规');
                await pick('#pc-detail-shape', withPhoto ? '正常裤脚' : '圆领');
                const assertMissing = async (label, tab) => {
                    const callsBefore = preview.calls().filter(call => call.path === '/products/v2/commands').length;
                    await click(button('保存'));
                    await settle();
                    assert.equal(host.querySelector('#pc-editor-error').textContent, '请补全必填资料：' + label + '。未发送保存请求。');
                    assert.equal(host.querySelector('[role=tab][aria-selected=true]').textContent, tab);
                    assert.equal(preview.calls().filter(call => call.path === '/products/v2/commands').length, callsBefore);
                };
                await click(button('规格'));
                assert.equal(host.querySelectorAll('.pc-spec-section h3>.ui-required').length, 3);
                await pick('#pc-detail-group', '男装上衣尺码');
                const groupShadow = host.querySelector('#pc-detail-group').firstElementChild.shadowRoot;
                assert.ok(groupShadow.querySelector('[aria-required=true]'));
                await chooseSpec('编辑颜色');
                if (withPhoto)
                    await assertMissing('版型（规格页）', '规格');
                await chooseSpec('编辑版型');
                if (withPhoto) {
                    await chooseSpec('编辑颜色', true);
                    await assertMissing('颜色（规格页）', '规格');
                    await chooseSpec('编辑颜色');
                    await click(groupShadow.querySelector('.arco-select-clear-icon'));
                    await assertMissing('尺码组（规格页）', '规格');
                    await pick('#pc-detail-group', '男装上衣尺码');
                }
                await click(button('条码'));
                await waitFor(() => host.querySelector('#pc-detail-scheme').firstElementChild.shadowRoot.textContent.includes(scheme === scheme2026 ? '2026' : '2023'));
                const schemeShadow = host.querySelector('#pc-detail-scheme').firstElementChild.shadowRoot;
                assert.ok(schemeShadow.querySelector('[aria-required=true]'));
                assert.match(host.querySelector('#pc-detail-scheme').closest('.field').querySelector('.pc-field-caption').textContent, /主条码默认方案.*\*/);
                if (withPhoto) {
                    await click(schemeShadow.querySelector('.arco-select-clear-icon'));
                    await assertMissing('主条码默认方案（条码页）', '条码');
                    await pick('#pc-detail-scheme', '2026年条码方案');
                }
                await click(button('基础资料'));
                assert.equal(categoryCaption(), caption, 'breadcrumb survives leaving and returning to the base tab');
                if (withPhoto) {
                    await click(button('图片'));
                    await waitFor(() => host.querySelector('input[type=file]'));
                    const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGP4//8/AAX+Av4N70a4AAAAAElFTkSuQmCC', 'base64');
                    await act(async () => { const input = host.querySelector('input[type=file]'); Object.defineProperty(input, 'files', { configurable: true, value: [new File([png], 'actual.png', { type: 'image/png' })] }); input.dispatchEvent(new Event('change', { bubbles: true })); });
                    await waitFor(() => preview.calls().some(call => call.path === '/products/media/uploads' && call.phase === 'completed') && !host.textContent.includes('正在准备图片'));
                }
                await click(button('保存'));
                await waitFor(() => button('查看已保存商品') || routes.length > (withPhoto ? 0 : 1));
                if (button('查看已保存商品'))
                    await click(button('查看已保存商品'));
                await waitFor(() => !!routes.at(-1)?.startsWith('products/view/'));
                const productId = routes.at(-1).split('/').at(-1);
                const req = async (path, body) => (await preview.http.fetch(preview.http.origin + '/api' + path, { method: 'POST', credentials: 'same-origin', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })).json();
                const saved = await req('/products/maintenance/v2/detail/query', { productId });
                assert.equal(saved.values.categoryId, categoryId, 'the command still saves the original category ID');
                assert.equal(saved.values.defaultBarcodeSchemeId, scheme);
                assert.equal(saved.values.thickness, '常规');
                assert.equal(saved.values.collarPantsType, withPhoto ? '22' : '01', 'display labels retain original Demo codes including leading zero');
                const photos = await req('/products/images/query', { productId });
                assert.equal(photos.images.length, Number(withPhoto));
                if (withPhoto)
                    assert.match(photos.images[0].thumbnailUrl, /^data:image\/png;base64,/);
            }
            finally {
                await act(async () => { page?.dispose(); own.dispose(); });
            }
        }
    }
    finally {
        await act(async () => { offlinePages.dispose(); offlineSession.dispose(); });
    }
    console.log('PASS actual offline product route: real category selection -> 2026 / 2023 persistence, PNG stage + V2 CREATE + source image readback.');
    console.log('PASS: source six-tab editor target-only load, original identity/code/disabled/barcode/UNKNOWN preservation, nine exact prices, active stock DOM release, v17 original command, uncertain receipt then exact-key retry, version-confirmed result callback/read-only retry and ordinary single execute; restored CREATE/EDIT exact drafts/new target; late readback ignored and DELETE closes without detail, barcode page/scroll retention, restored DELETE no premature detail; full group incl missing SKU member; media action-only upload failure/exact-key retry/staged ADD and blob cleanup. Synthetic DOM/commands only.');
}
finally {
    releaseEditor?.();
    if (root)
        root.unmount();
    dom.window.close();
    await rm(temp, { recursive: true, force: true });
}

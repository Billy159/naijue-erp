/** Actual ProductEditor enabled catalogue branch + original COLOR service.
 * Synthetic DOM/UoW only. No browser, PG or production authorization claim. */
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { build } from 'esbuild';
import { JSDOM } from 'jsdom';
import { createProductEntryServiceHost, REF } from '../../../../../../tests/support/product-entry-service-host-fixture.mjs';
const here = path.dirname(fileURLToPath(import.meta.url)), temp = await mkdtemp(path.join(here, '.color-enabled-'));
const dom = new JSDOM('<!doctype html><body><main id="host"></main></body>', { url: 'https://synthetic-product-entry.invalid/', pretendToBeVisual: true });
for (const key of ['window', 'document', 'HTMLElement', 'HTMLInputElement', 'HTMLDialogElement', 'HTMLTextAreaElement', 'HTMLSelectElement', 'HTMLButtonElement', 'HTMLIFrameElement', 'HTMLFormElement', 'Node', 'Event', 'MouseEvent', 'KeyboardEvent', 'Element', 'SVGElement', 'MutationObserver', 'ShadowRoot', 'getComputedStyle', 'requestAnimationFrame', 'cancelAnimationFrame'])
    Object.defineProperty(globalThis, key, { configurable: true, value: dom.window[key] });
Object.defineProperty(globalThis, 'navigator', { configurable: true, value: dom.window.navigator });
globalThis.innerWidth = 1470;
globalThis.innerHeight = 724;
globalThis.pageXOffset = 0;
globalThis.pageYOffset = 0;
window.scrollTo = () => { };
window.matchMedia = media => ({ matches: false, media, addListener() { }, removeListener() { }, addEventListener() { }, removeEventListener() { } });
class ResizeObserver {
    observe() { }
    unobserve() { }
    disconnect() { }
}
globalThis.ResizeObserver = window.ResizeObserver = ResizeObserver;
window.HTMLCanvasElement.prototype.getContext = () => ({ measureText: text => ({ width: String(text).length * 7 }) });
globalThis.IS_REACT_ACT_ENVIRONMENT = true;
let root, service, context, pageScope, commandScope, owner, renderError = null;
try {
    const output = path.join(temp, 'editor.mjs');
    await build({ stdin: { contents: "export {createElement,act} from 'react';export {createRoot} from 'react-dom/client';export {ProductEditor} from './editor.tsx';export {ReadContext} from '../../../loading/read-scope.ts';export {createProductMaintenanceHttpClientV2,createProductMaintenanceHttpReaderV2} from '../../../products/product-maintenance-http-client.ts';export {createCatalogueMaintenanceHttpClient} from '../../../product-settings/catalogue-maintenance-http-client.ts';export {CatalogueEditorController} from '../../../product-settings/catalogue-maintenance-state.ts';export {createCatalogueSettingsHttpReader} from '../../../product-settings/colors/http-reader.ts';export {createDictionaryHttpReader} from '../../../product-settings/size-groups/http-reader.ts';export {createProductHttpReader} from '../../../transport/product-http-reader.ts';", resolveDir: here, sourcefile: 'editor-test.tsx', loader: 'tsx' }, outfile: output, bundle: true, platform: 'browser', format: 'esm', jsx: 'automatic', external: ['react', 'react-dom', 'react-dom/*'], banner: { js: "import {createRequire} from 'node:module';const require=createRequire(import.meta.url);" }, plugins: [{ name: 'nonvisual-css', setup(b) { b.onResolve({ filter: /\.css(?:\?inline)?$/ }, a => ({ path: a.path, namespace: 'css' })); b.onLoad({ filter: /.*/, namespace: 'css' }, () => ({ contents: 'export default "";', loader: 'js' })); } }], logLevel: 'warning' });
    const v = await import(pathToFileURL(output).href), { createElement: h, act } = v;
    const host = document.getElementById('host');
    const settle = async () => { for (let i = 0; i < 5; i++)
        await act(async () => new Promise(resolve => setTimeout(resolve, 20))); if (renderError)
        throw renderError; };
    const click = async (element) => { assert.ok(element, 'required click target'); await act(async () => element.click()); await settle(); };
    const button = (text, container = document) => [...container.querySelectorAll('button')].find(button => button.textContent.trim() === text);
    const input = async (selector, value) => { const element = document.querySelector(selector); assert.ok(element, selector); await act(async () => { Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(element, value); element.dispatchEvent(new Event('input', { bubbles: true })); }); await settle(); };
    const modal = title => [...document.querySelectorAll('.pc-arco-modal')].find(modal => modal.querySelector('.arco-modal-title')?.textContent.trim() === title);
    const teardown = async () => { if (root) {
        await act(async () => root.unmount());
        root = null;
    } owner?.dispose(); owner = null; pageScope?.dispose(); commandScope?.dispose(); context?.clear(); if (service) {
        await service.close();
        service = null;
    } };
    const mount = async (allowedActions) => {
        renderError = null;
        service = await createProductEntryServiceHost({ syntheticOnly: true, productWrite: true, colorWrite: true, mediaStage: false });
        context = new v.ReadContext({ accountId: REF.account, sessionRevision: 'color-enabled', permissionRevision: '1' });
        pageScope = context.createScope('actual-product-editor');
        commandScope = context.createScope('borrowed-color-owner');
        let keys = 0;
        const key = () => `SYN-COLOR-ENABLED-${++keys}`, denied = () => { throw Error('unexpected access failure'); }, color = { kind: 'COLOR', client: v.createCatalogueMaintenanceHttpClient(service.http, 'COLOR'), allowedActions, newRequestKey: key, onRecoveryRequired() { } };
        owner = new v.CatalogueEditorController({ ...color, scope: commandScope, onAccessFailure: denied });
        const dictionary = v.createDictionaryHttpReader(service.http);
        let leave = null;
        const capability = { loadStyles: async () => { }, allowedActions: ['CREATE'], reader: v.createProductMaintenanceHttpReaderV2(service.http), client: v.createProductMaintenanceHttpClientV2(service.http), newRequestKey: key, onRecoveryRequired() { }, productReader: v.createProductHttpReader(service.http), dictionaryReader: dictionary, barcodeSchemeReader: dictionary, catalogueMaintenance: { colors: color } };
        const catalogueOptions = { scope: pageScope, http: service.http, maintenance: { COLOR: color }, commandOwners: { COLOR: owner }, catalogue: v.createCatalogueSettingsHttpReader(service.http), dictionaries: dictionary, categoryControlCss: '', mountEmpty: () => () => { }, onChanged() { }, onAccessFailure: denied, onCanLeaveChange() { } };
        root = v.createRoot(host, { onUncaughtError: error => { renderError = error; } });
        await act(async () => root.render(h(v.ProductEditor, { parent: pageScope, productId: null, capability, http: service.http, catalogueOptions, onAccessFailure: denied, onCanLeaveChange: guard => { leave = guard; }, onClose() { }, onSaved() { throw Error('color maintenance must not save product'); } })));
        await settle();
        await click(button('规格', host));
        await click(button('编辑颜色', host));
        assert.ok(modal('选择颜色'), 'actual editor branch must render with real catalogueOptions/capability');
        return () => leave;
    };
    // RED on0122: CREATE capability currently becomes boolean then reads .allowedActions.
    const leave = await mount(['CREATE']);
    let edit = modal('选择颜色');
    assert.equal(button('新增颜色', edit).disabled, false, 'real CREATE action enables footer create');
    assert.ok(service.snapshot().calls.some(call => call.path === '/products/maintenance/candidates/query'));
    await click(edit.querySelector('.pc-spec-picker .arco-select-view'));
    await click([...edit.querySelectorAll('[role=option]')].find(option => option.textContent.includes('上青色'))?.querySelector('.arco-select-option'));
    assert.match(edit.querySelector('.pc-spec-picker .arco-input-tag-inner').textContent, /上青色/);
    await click(button('新增颜色', edit));
    assert.ok(modal('新增颜色'));
    await input('#pc-dict-name input', 'SYNTHETIC CANCELLED');
    await click(button('取消', modal('新增颜色')));
    edit = modal('选择颜色');
    assert.match(edit.querySelector('.pc-spec-picker .arco-input-tag-inner').textContent, /上青色/, 'child Cancel preserves existing modal choices');
    assert.equal(service.snapshot().state.writes, 0);
    await click(button('新增颜色', edit));
    await input('#pc-dict-name input', 'SYNTHETIC ENABLED COLOR');
    await input('#pc-dict-code input', '122');
    await click(button('保存', modal('新增颜色')));
    edit = modal('选择颜色');
    assert.ok(edit, 'committed original catalogue write returns to color selection');
    assert.match(edit.querySelector('.pc-spec-picker .arco-input-tag-inner').textContent, /SYNTHETIC ENABLED COLOR/);
    const actual = service.snapshot();
    assert.equal(actual.state.colors.size, 2);
    assert.equal(actual.state.products.size, 0);
    assert.equal(actual.state.receipts.size, 1);
    assert.equal(actual.calls.filter(call => call.path === '/catalogue/colors/commands').length, 1, 'one actual service CREATE, not fake callback');
    assert.ok(actual.calls.some(call => call.path === '/catalogue-settings-read/by-id' && call.status === 200), 'the committed color is read back through the exact directory lookup');
    await click(button('确定', edit));
    assert.match(host.querySelector('.pc-spec-values').textContent, /上青色/);
    assert.match(host.querySelector('.pc-spec-values').textContent, /SYNTHETIC ENABLED COLOR/);
    assert.equal(leave()(), false, 'confirmed color choices belong to unsaved product draft');
    assert.equal(service.snapshot().state.products.size, 0);
    await teardown();
    // Existing capability without CREATE must remain visible but disabled, never dereference boolean.
    await mount(['EDIT']);
    edit = modal('选择颜色');
    const disabled = button('新增颜色', edit);
    assert.equal(disabled.disabled, true);
    assert.match(disabled.title, /未获新增颜色权限/);
    await click(disabled);
    assert.equal(modal('新增颜色'), undefined);
    assert.equal(service.snapshot().state.writes, 0);
    assert.equal(service.snapshot().calls.filter(call => call.path.endsWith('/commands')).length, 0);
    await teardown();
    console.log('PASS actual ProductEditor enabled COLOR create/cancel/readback/select and no-CREATE denial. Synthetic DOM/service/UoW only; no browser/PG/production proof.');
}
finally {
    if (root)
        root.unmount();
    owner?.dispose();
    pageScope?.dispose();
    commandScope?.dispose();
    context?.clear();
    if (service)
        await service.close();
    dom.window.close();
    await rm(temp, { recursive: true, force: true });
}

import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { fileURLToPath, pathToFileURL } from 'node:url';
import path from 'node:path';
import { build } from 'esbuild';
import { JSDOM } from 'jsdom';
// Mount the real control with only synthetic reads. Geometry is verified separately in Chrome.
const here = path.dirname(fileURLToPath(import.meta.url));
const temp = await mkdtemp(path.join(here, '.dropdown-test-'));
const dom = new JSDOM('<main id="host"></main>', { url: 'https://synthetic.test/', pretendToBeVisual: true });
for (const key of ['window', 'document', 'HTMLElement', 'HTMLInputElement', 'Element', 'Node', 'ShadowRoot', 'Event', 'MouseEvent', 'KeyboardEvent', 'SVGElement', 'MutationObserver', 'getComputedStyle', 'requestAnimationFrame', 'cancelAnimationFrame'])
    Object.defineProperty(globalThis, key, { configurable: true, value: dom.window[key] });
Object.defineProperty(globalThis, 'navigator', { configurable: true, value: dom.window.navigator });
globalThis.IS_REACT_ACT_ENVIRONMENT = true;
globalThis.innerWidth = 1440;
globalThis.innerHeight = 900;
globalThis.pageXOffset = 0;
globalThis.pageYOffset = 0;
window.matchMedia = query => ({ matches: false, media: query, addListener() { }, removeListener() { }, addEventListener() { }, removeEventListener() { } });
globalThis.ResizeObserver = window.ResizeObserver = class {
    observe() { }
    unobserve() { }
    disconnect() { }
};
HTMLElement.prototype.scrollTo = function () { };
let root, scope;
try {
    const output = path.join(temp, 'entry.mjs');
    await build({ stdin: { contents: "export {act,useState,createElement} from 'react';export {createRoot} from 'react-dom/client';export {EditorChoice} from './editor-fields.tsx';export {ReadContext} from '../../../loading/read-scope.ts';", resolveDir: here, loader: 'tsx' }, outfile: output, bundle: true, platform: 'browser', format: 'esm', external: ['react', 'react-dom', 'react-dom/*'], jsx: 'automatic', banner: { js: "import {createRequire} from 'node:module';const require=createRequire(import.meta.url);" }, plugins: [{ name: 'synthetic-css-only', setup(b) { b.onResolve({ filter: /\.css(?:\?inline)?$/ }, args => ({ path: args.path, namespace: 'css' })); b.onLoad({ filter: /.*/, namespace: 'css' }, () => ({ contents: 'export default "";', loader: 'js' })); } }], logLevel: 'warning' });
    const { act, useState, createElement: h, createRoot, EditorChoice, ReadContext } = await import(pathToFileURL(output));
    const context = new ReadContext({ accountId: '10000000-0000-4000-8000-000000000001', sessionRevision: '1', permissionRevision: '1' });
    const host = document.getElementById('host'), calls = [], picked = [];
    const row = (id, name, parentId = null) => ({ id, name, parentId, code: null, version: null });
    const answer = (index, result) => act(async () => calls[index].resolve(result));
    const fail = index => act(async () => calls[index].reject(Error('synthetic failure')));
    const settle = async (ms = 20) => act(async () => { await new Promise(resolve => setTimeout(resolve, ms)); });
    const click = async (el) => { assert.ok(el, 'click must have a real DOM target'); await act(async () => el.click()); await settle(); };
    const popup = shadow => shadow.querySelector('#portal').textContent;
    const mount = async ({ label, kind, categoryRows, initial = '' }) => {
        if (root) {
            await act(async () => root.unmount());
            scope.dispose();
        }
        scope = context.createScope(kind);
        root = createRoot(host);
        const reader = { contractVersion: 2, readCandidates: read => new Promise((resolve, reject) => calls.push({ read, resolve, reject })) };
        function Scene() {
            const [value, setValue] = useState(initial);
            return h(EditorChoice, { label, kind, scope, reader, categoryRows, value, labels: new Map([['legacy', '已停用旧值']]), change: ids => { picked.push(ids); setValue(ids[0] ?? ''); }, denied: error => { throw error; } });
        }
        await act(async () => root.render(h(Scene)));
        await settle();
        return host.querySelector('.pc-arco-host > div').shadowRoot;
    };
    const thickness = await mount({ label: '厚薄', kind: 'thicknesses', initial: 'legacy' });
    assert.match(thickness.querySelector('.arco-select-view-value').textContent, /已停用旧值/);
    assert.equal(calls.length, 0, 'do not read unopened selectors');
    await click(thickness.querySelector('.arco-select-view'));
    assert.equal(calls.length, 1);
    assert.equal(thickness.querySelector('[role=status]').textContent, '正在读取…');
    await answer(0, { page: 1, pageSize: 20, total: 0, items: [] });
    assert.match(popup(thickness), /暂无厚薄选项/);
    assert.doesNotMatch(popup(thickness), /已停用旧值/, 'retained value is not fabricated as a new candidate');
    assert.equal(thickness.querySelector('.arco-empty-image'), null, 'empty choices use the compact state, not the giant illustration');
    await click(thickness.querySelector('.arco-select-clear-icon'));
    assert.deepEqual(picked.at(-1), []);
    assert.equal(thickness.querySelector('.arco-select-view-input').placeholder, '选择厚薄');
    const shape = await mount({ label: '领型 / 裤型', kind: 'collar-pants-types' });
    await click(shape.querySelector('.arco-select-view'));
    await fail(1);
    assert.match(shape.querySelector('[role=alert]').textContent, /读取失败/);
    assert.doesNotMatch(popup(shape), /暂无.*选项/);
    await click(shape.querySelector('.pc-option-action'));
    assert.deepEqual(calls[2].read.parameters, calls[1].read.parameters);
    await answer(2, { page: 1, pageSize: 20, total: 0, items: [] });
    assert.match(popup(shape), /暂无领型 \/ 裤型选项/);
    assert.equal(shape.querySelector('[role=alert]'), null);
    const remote = await mount({ label: '商品分类', kind: 'categories' });
    await click(remote.querySelector('.arco-cascader-view'));
    await answer(3, { page: 1, pageSize: 20, total: 21, items: [row('root', '甲类')] });
    const next = remote.querySelector('.pc-option-footer button');
    assert.equal(next.textContent, '下一页');
    await act(async () => next.focus());
    await click(next);
    assert.deepEqual({ ...calls[4].read.parameters }, { kind: 'categories', search: '', page: 2, pageSize: 20 });
    assert.equal(remote.querySelector('.pc-option-footer button'), next, 'loading retains the exact focused button');
    assert.equal(remote.activeElement, next);
    assert.equal(next.getAttribute('aria-disabled'), 'true');
    await click(next);
    assert.equal(calls.length, 5, 'pending button cannot re-submit its read');
    await fail(4);
    assert.equal(remote.querySelector('.pc-option-footer button'), next, 'retry preserves portal focus');
    assert.equal(next.textContent, '重试');
    assert.equal(remote.activeElement, next);
    await click(next);
    assert.deepEqual(calls[5].read.parameters, calls[4].read.parameters, 'retry preserves failed page, not silently page 1');
    await answer(5, { page: 2, pageSize: 20, total: 21, items: [row('new', '乙类')] });
    assert.match(popup(remote), /乙类/);
    const local = await mount({ label: '商品分类', kind: 'categories', categoryRows: [row('parent', '西服'), row('child', '西裤', 'parent'), row('short', 'T恤')] });
    await click(local.querySelector('.arco-cascader-view'));
    assert.match(popup(local), /西服/);
    assert.equal(calls.length, 6, 'complete category trees never read paged fallback on open');
    const input = local.querySelector('.arco-cascader-view-input');
    await act(async () => { Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, '西裤'); input.dispatchEvent(new Event('input', { bubbles: true })); });
    await settle();
    assert.match(popup(local), /西服\s*\/\s*西裤/);
    assert.doesNotMatch(popup(local), /T恤/);
    assert.equal(calls.length, 6, 'complete category search is local and never reuses the older remote page');
    console.log('PASS: real editor retains legacy values, has compact loading/empty/failure states, retries exact failed request/page, and searches a full category tree locally.');
}
finally {
    if (root)
        await (await import('react')).act(async () => root.unmount());
    scope?.dispose();
    dom.window.close();
    await rm(temp, { recursive: true, force: true });
}

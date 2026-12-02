import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { build } from 'esbuild';
import { JSDOM } from 'jsdom';
const here = path.dirname(fileURLToPath(import.meta.url)), temp = await mkdtemp(path.join(here, '.reference-search-'));
const dom = new JSDOM('<div id="root"></div>', { url: 'https://references.test', pretendToBeVisual: true });
for (const key of ['window', 'document', 'HTMLElement', 'HTMLInputElement', 'HTMLButtonElement', 'Node', 'Event', 'MouseEvent', 'KeyboardEvent', 'Element', 'SVGElement', 'MutationObserver', 'ShadowRoot', 'getComputedStyle', 'requestAnimationFrame', 'cancelAnimationFrame', 'localStorage'])
    Object.defineProperty(globalThis, key, { configurable: true, value: dom.window[key] });
Object.defineProperty(globalThis, 'navigator', { configurable: true, value: dom.window.navigator });
dom.window.matchMedia = media => ({ matches: false, media, addListener() { }, removeListener() { }, addEventListener() { }, removeEventListener() { } });
globalThis.IS_REACT_ACT_ENVIRONMENT = true;
globalThis.innerWidth = 1400;
const { act, createElement: h } = await import('react'), { createRoot } = await import('react-dom/client');
let root;
const deep = (selector, node = document) => [...node.querySelectorAll(selector), ...[...node.querySelectorAll('*')].flatMap(el => el.shadowRoot ? deep(selector, el.shadowRoot) : [])];
const settle = async () => act(async () => { await new Promise(r => setTimeout(r, 50)); });
try {
    const output = path.join(temp, 'entry.mjs');
    await build({ stdin: { contents: "export {Pagination} from '../common/ui/pagination.tsx';export {readDisplayPreferences,saveDisplayPreferences} from './display-preferences.ts';", resolveDir: here, loader: 'tsx' }, outfile: output, bundle: true, platform: 'node', format: 'esm', jsx: 'automatic', external: ['react', 'react-dom', 'react-dom/*'], banner: { js: "import {createRequire} from 'node:module';const require=createRequire(import.meta.url);" }, plugins: [{ name: 'css', setup(b) { b.onResolve({ filter: /\.css(?:\?inline)?$/ }, a => ({ path: a.path, namespace: 'css' })); b.onLoad({ filter: /.*/, namespace: 'css' }, () => ({ loader: 'js', contents: 'export default "";' })); } }] });
    const { Pagination, readDisplayPreferences, saveDisplayPreferences } = await import(pathToFileURL(output).href), host = document.getElementById('root');
    const calls = [];
    const props = { page: 1, size: 20, total: 200, change: n => calls.push(n) };
    root = createRoot(host);
    await act(async () => root.render(h(Pagination, props)));
    const input = host.querySelector('input[aria-label="目标页码"]');
    const enter = async (raw, keyboard = {}) => { await act(async () => { Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, raw); input.dispatchEvent(new Event('input', { bubbles: true })); }); await act(async () => input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true, ...keyboard }))); };
    for (const keyboard of [{ isComposing: true }, { keyCode: 229 }]) {
        await enter('3', keyboard);
        assert.deepEqual(calls, [], 'IME confirmation leaves the page unchanged');
    }
    await enter('99');
    assert.equal(calls.at(-1), 10);
    assert.equal(input.value, '10');
    await enter('0');
    assert.equal(calls.at(-1), 1);
    const count = calls.length;
    await enter('abc');
    assert.equal(calls.length, count);
    await act(async () => root.render(h(Pagination, { ...props, busy: true })));
    await enter('3');
    assert.equal(calls.length, count, 'busy Enter must not submit concurrent paging');
    await act(async () => root.render(h(Pagination, { ...props, total: 0, documentNavigation: true })));
    assert.equal(host.querySelector('[aria-label="上一页"]')?.disabled, true);
    assert.equal(host.querySelector('[aria-label="下一页"]')?.disabled, true);
    assert.match(host.textContent, /第 1 \/ 1 页/);
    assert.match(host.textContent, /当前第 0–0/);
    await act(async () => root.render(h(Pagination, { ...props, total: 0 })));
    assert.equal(host.querySelector('[aria-label="下一页"]'), null, 'other shared callers keep their existing empty-page layout');
    await act(async () => root.unmount());
    root = null;
    const original = readDisplayPreferences('A');
    saveDisplayPreferences('A', { ...original, fit: !original.fit, query: 'should not persist' });
    assert.equal(readDisplayPreferences('A').fit, !original.fit);
    assert.equal(readDisplayPreferences('B').fit, original.fit);
    assert.equal(localStorage.getItem('naijue:inventory-display:v1:A').includes('query'), false);
    localStorage.setItem('naijue:inventory-display:v1:A', '{"fit":"wrong","category":false}');
    assert.equal(readDisplayPreferences('A').fit, original.fit);
    assert.equal(readDisplayPreferences('A').category, false);
    localStorage.setItem('naijue:inventory-display:v1:A', 'invalid');
    assert.deepEqual(readDisplayPreferences('A'), original);
    console.log('PASS actual Pagination DOM boundary/clamp/busy, display preference whitelist/account separation/invalid storage');
}
finally {
    if (root)
        await act(async () => root.unmount());
    dom.window.close();
    await rm(temp, { recursive: true, force: true });
}

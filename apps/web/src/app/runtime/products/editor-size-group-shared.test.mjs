/** Isolated synthetic DOM only. Does not prove real host/API/DB/browser connection. */
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { build } from 'esbuild';
import { JSDOM } from 'jsdom';
const here = path.dirname(fileURLToPath(import.meta.url)), temp = await mkdtemp(path.join(here, '.group-shared-'));
const dom = new JSDOM('<div id="host"></div>', { url: 'https://synthetic.invalid', pretendToBeVisual: true });
for (const key of ['window', 'document', 'HTMLElement', 'HTMLInputElement', 'HTMLDialogElement', 'HTMLTextAreaElement', 'HTMLSelectElement', 'HTMLButtonElement', 'HTMLIFrameElement', 'HTMLFormElement', 'Node', 'Event', 'MouseEvent', 'KeyboardEvent', 'Element', 'SVGElement', 'MutationObserver', 'ShadowRoot', 'getComputedStyle', 'requestAnimationFrame', 'cancelAnimationFrame', 'localStorage'])
    Object.defineProperty(globalThis, key, { configurable: true, value: dom.window[key] });
Object.defineProperty(globalThis, 'navigator', { configurable: true, value: dom.window.navigator });
dom.window.matchMedia = media => ({ matches: false, media, addListener() { }, removeListener() { }, addEventListener() { }, removeEventListener() { } });
globalThis.pageXOffset = 0;
globalThis.pageYOffset = 0;
globalThis.innerWidth = 1470;
globalThis.innerHeight = 724;
dom.window.scrollTo = () => { };
class ResizeObserver {
    observe() { }
    unobserve() { }
    disconnect() { }
}
globalThis.ResizeObserver = dom.window.ResizeObserver = ResizeObserver;
dom.window.HTMLCanvasElement.prototype.getContext = () => ({ measureText: text => ({ width: String(text).length * 7 }) });
globalThis.IS_REACT_ACT_ENVIRONMENT = true;
let root;
try {
    const output = path.join(temp, 'test.mjs');
    await build({ stdin: { contents: "export {createElement,act} from 'react';export {createRoot} from 'react-dom/client';export {EditorSizeGroupSource,GroupMembers} from './editor-size-group.tsx';export {DraftEditorBarcodes} from './editor-draft-barcodes.tsx';export {ReadContext} from '../../../loading/read-scope.ts';", resolveDir: here, sourcefile: 'test.tsx', loader: 'tsx' }, outfile: output, bundle: true, platform: 'browser', format: 'esm', jsx: 'automatic', external: ['react', 'react-dom', 'react-dom/*'], banner: { js: "import {createRequire} from 'node:module';const require=createRequire(import.meta.url);" }, plugins: [{ name: 'test-css', setup(b) { b.onResolve({ filter: /\.css(?:\?inline)?$/ }, a => ({ path: a.path, namespace: 'css' })); b.onLoad({ filter: /.*/, namespace: 'css' }, () => ({ loader: 'js', contents: 'export default "";' })); } }], logLevel: 'warning' });
    const { createElement: h, act, createRoot, EditorSizeGroupSource, GroupMembers, DraftEditorBarcodes, ReadContext } = await import(pathToFileURL(output).href);
    const host = document.getElementById('host'), context = new ReadContext({ accountId: 'acct', sessionRevision: '1', permissionRevision: '1' }), scope = context.createScope('editor');
    const requests = [];
    const reader = { readSizeGroups(read) { return new Promise(resolve => requests.push({ read, resolve })); } };
    const names = new Map([['c', '色'], ['f', '型']]);
    root = createRoot(host);
    const mount = (id, tab, own = scope) => act(async () => root.render(h(EditorSizeGroupSource, { key: own.routeInstanceId + ':' + id, scope: own, reader, id, name: '合成', active: true, denied() { assert.fail('not a denial'); } }, read => tab === 'specs' ? h(GroupMembers, { read, active: true }, children => h('section', null, children)) : h(DraftEditorBarcodes, { read, active: true, groupId: id, colorIds: ['c'], fitIds: ['f'], names }))));
    const reply = (i, id, name, { more = false } = {}) => act(async () => { const { read, resolve } = requests[i]; resolve({ page: read.parameters.page, pageSize: 100, total: more ? 101 : 1, items: [{ id, name: '同名组', sizes: [{ id: 'size-' + id, name, displayOrder: 0 }] }] }); });
    await mount('A', 'specs');
    assert.equal(requests.length, 1);
    await mount('A', 'barcodes');
    assert.equal(requests.length, 1, 'both tabs share an in-flight read');
    await reply(0, 'foreign', '不能显示', { more: true });
    assert.equal(requests.length, 2, 'a same-name group does not replace the exact ID');
    assert.equal(requests[1].read.parameters.page, 2);
    await reply(1, 'A', '合成尺码A');
    assert.match(host.textContent, /合成尺码A/);
    assert.equal(host.querySelectorAll('tr[data-draft-spec]').length, 1);
    await mount('A', 'specs');
    assert.equal(requests.length, 2, 'both tabs share the verified result');
    assert.match(host.textContent, /合成尺码A/);
    await mount('B', 'specs');
    assert.equal(requests.length, 3);
    assert.doesNotMatch(host.textContent, /合成尺码A/);
    await mount('A', 'barcodes');
    assert.ok(requests[2].read.signal.aborted, 'changing selected group cancels prior read');
    assert.equal(requests.length, 4, 'changing back does not reuse an invalidated group');
    await reply(2, 'B', '合成尺码B');
    assert.doesNotMatch(host.textContent, /合成尺码B/);
    await act(async () => context.replaceIdentity({ accountId: 'acct', sessionRevision: '1', permissionRevision: '2' }));
    assert.ok(requests[3].read.signal.aborted, 'permission changes abort');
    const next = context.createScope('next-editor');
    await mount('A', 'specs', next);
    assert.equal(requests.length, 5, 'new authorization does not reuse the old read');
    assert.equal(requests[4].read.identity.permissionRevision, '2');
    await act(async () => root.unmount());
    root = null;
    assert.ok(requests[4].read.signal.aborted, 'editor closes cancel');
    console.log('PASS tabs share paginated exact-ID read/result; wrong IDs ignored; group changes, permission changes and closure abort.');
}
finally {
    if (root)
        await root.unmount();
    dom.window.close();
    await rm(temp, { recursive: true, force: true });
}

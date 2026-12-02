import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { fileURLToPath, pathToFileURL } from 'node:url';
import path from 'node:path';
import { build } from 'esbuild';
import { JSDOM } from 'jsdom';
const here = path.dirname(fileURLToPath(import.meta.url));
const temp = await mkdtemp(path.join(here, '.test-'));
const dom = new JSDOM('<!doctype html><body><div id="root"></div></body>', { url: 'https://synthetic.test/', pretendToBeVisual: true });
for (const key of ['window', 'document', 'HTMLElement', 'HTMLInputElement', 'HTMLIFrameElement', 'Node', 'Element', 'SVGElement', 'Event', 'MouseEvent', 'MutationObserver', 'getComputedStyle', 'requestAnimationFrame', 'cancelAnimationFrame', 'navigator'])
    Object.defineProperty(globalThis, key, { configurable: true, value: dom.window[key] });
window.matchMedia = () => ({ matches: false, addListener() { }, removeListener() { } });
globalThis.ResizeObserver = window.ResizeObserver = class {
    observe() { }
    unobserve() { }
    disconnect() { }
};
globalThis.IS_REACT_ACT_ENVIRONMENT = true;
let root, act;
try {
    const outfile = path.join(temp, 'entry.mjs');
    await build({ stdin: { contents: "export {act,createElement} from 'react';export {createRoot} from 'react-dom/client';export {InlineCatalogueEntry} from './inline-catalogue.tsx';export {SpecSelection} from './editor-fields.tsx';export {ReadContext} from '../../../loading/read-scope.ts';", resolveDir: here, loader: 'tsx' }, outfile, bundle: true, platform: 'browser', format: 'esm', external: ['react', 'react-dom', 'react-dom/*'], banner: { js: "import {createRequire} from 'node:module';const require=createRequire(import.meta.url);" }, jsx: 'automatic', plugins: [{ name: 'synthetic-style', setup(b) {
                    b.onResolve({ filter: /\.css(?:\?inline)?$/ }, args => ({ path: args.path, namespace: 'test-css' }));
                    b.onLoad({ filter: /.*/, namespace: 'test-css' }, () => ({ contents: 'export default "";', loader: 'js' }));
                } }] });
    const mod = await import(pathToFileURL(outfile));
    act = mod.act;
    const host = document.getElementById('root'), h = mod.createElement;
    const id = n => '10000000-0000-4000-8000-' + String(n).padStart(12, '0');
    const context = new mod.ReadContext({ accountId: id(1), sessionRevision: '1', permissionRevision: '1' });
    const modal = () => document.querySelector('.arco-modal');
    const click = async (text) => { const node = [...modal().querySelectorAll('button')].find(b => b.textContent === text); assert.ok(node, text); await act(async () => node.click()); };
    const input = async (name, value) => { const node = modal().querySelector('input[name="' + name + '"]'); assert.ok(node, name); await act(async () => { Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(node, value); node.dispatchEvent(new Event('input', { bubbles: true })); }); };
    for (const kind of ['COLOR', 'FIT'])
        for (const final of ['renamed', 'disabled', 'denied']) {
            const targetId = id(3), operationId = id(4), family = kind === 'COLOR' ? 'colors' : 'fits', label = kind === 'COLOR' ? '颜色' : '版型';
            const scope = context.createScope(kind + final), reads = [], changes = [], saves = [];
            let writes = 0, denials = 0, candidates = 0;
            const authoritative = { id: targetId, version: 3, code: 'NEW', name: '当前已改名', enabled: final === 'renamed' };
            const reader = { async readCandidates(query) { candidates++; if (candidates === 1)
                    return { kind: family, page: 1, pageSize: 100, total: 0, items: [] }; return { kind: family, page: 1, pageSize: 100, total: 0, items: [] }; } };
            const options = { scope, onChanged: k => changes.push(k), onAccessFailure(kind) { assert.equal(kind, 'forbidden'); denials++; }, catalogue: { async readById(read) { reads.push(read.parameters); assert.equal(read.entityId, null); assert.ok(!read.signal.aborted); if (reads.length === 1)
                        return { item: null }; if (reads.length === 2)
                        return { item: { ...authoritative, version: 0 } }; if (final === 'denied')
                        throw Object.assign(Error('synthetic forbidden'), { kind: 'forbidden' }); return { item: authoritative }; } } };
            const capability = { kind, allowedActions: ['CREATE'], newRequestKey: () => id(5), onRecoveryRequired() { }, client: { kind, async execute(command) { writes++; assert.equal(command.values.code, kind === 'COLOR' ? 'OLD' : '5'); return { operationId, kind, targetId, version: 1 }; }, async receipt() { assert.fail('known commit must not query old receipt'); } } };
            root = mod.createRoot(host);
            await act(async () => root.render(h(mod.SpecSelection, { scope, reader, kind: family, denied() { }, value: [], labels: new Map(), close() { }, save: (ids, names) => saves.push({ ids, names }), create: (close, accept) => h(mod.InlineCatalogueEntry, { options, scope, capability, close, guard() { }, accept }) })));
            await click('新增' + label);
            await input('name', '旧名称');
            await input('code', kind === 'COLOR' ? 'OLD' : '5');
            await click('保存');
            assert.match(modal().textContent, /尚未读回/);
            const candidateReads = candidates;
            await click('重新读取资料');
            assert.match(modal().textContent, /尚未读回/);
            assert.equal(candidates, candidateReads);
            await click('重新读取资料');
            assert.equal(writes, 1);
            assert.deepEqual(changes, [kind]);
            assert.deepEqual(reads, Array(3).fill({ kind: family, id: targetId }));
            if (final === 'denied') {
                assert.equal(denials, 1);
                assert.equal(scope.active, false);
                assert.equal(candidates, candidateReads);
            }
            else {
                assert.equal(scope.active, true);
                assert.equal(candidates, candidateReads + 1);
                if (final === 'disabled')
                    assert.match(modal().textContent, /现已停用，未加入已选/);
                await click('确定');
                assert.deepEqual(saves[0].ids, final === 'disabled' ? [] : [targetId]);
                if (final === 'renamed')
                    assert.equal(saves[0].names.get(targetId), '当前已改名');
            }
            await act(async () => root.unmount());
            root = null;
            scope.dispose();
        }
}
finally {
    if (root)
        await act(async () => root.unmount());
    dom.window.close();
    await rm(temp, { recursive: true, force: true });
}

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
    await build({ stdin: { contents: "export {createElement,useState,act} from 'react';export {createRoot} from 'react-dom/client';export {CandidateSelect} from '../inventory/candidates.tsx';export {ProductFilter} from './filters.tsx';export {parseProductManagementCandidateQuery} from '../../../../../../packages/application/src/product-management-query-validation.ts';export {ReadContext} from '../../../loading/read-scope.ts';", resolveDir: here, sourcefile: 'entry.tsx', loader: 'tsx' }, outfile: output, bundle: true, platform: 'browser', format: 'esm', external: ['react', 'react-dom', 'react-dom/*'], banner: { js: "import {createRequire} from 'node:module';const require=createRequire(import.meta.url);" }, jsx: 'automatic', plugins: [{ name: 'source-css-test-only', setup(b) { b.onResolve({ filter: /\.css(?:\?inline)?$/ }, args => ({ path: args.path, namespace: 'test-css' })); b.onLoad({ filter: /.*/, namespace: 'test-css' }, () => ({ contents: 'export default "";', loader: 'js' })); } }], logLevel: 'warning' });
    const { createElement: h, useState, act, createRoot, CandidateSelect, ProductFilter, parseProductManagementCandidateQuery, ReadContext } = await import(pathToFileURL(output));
    const uid = n => '10000000-0000-4000-8000-' + String(n).padStart(12, '0');
    const context = new ReadContext({ accountId: uid(1), sessionRevision: '1', permissionRevision: '1' }), host = document.getElementById('root');
    const settle = async () => act(async () => { await new Promise(r => setTimeout(r, 50)); });
    const click = async (el) => { assert.ok(el, 'native click target exists'); await act(async () => el.click()); await settle(); };
    const payloads = [];
    for (const kind of ['product', 'category', 'year', 'season', 'supplier', 'fit', 'thickness', 'shape']) {
        const id = kind === 'year' ? '2026' : ['thickness', 'shape'].includes(kind) ? '原值' : uid(3), scope = context.createScope('filter-contract-' + kind);
        let failOnce = false;
        const reader = { readCandidates: async (read) => { payloads.push(read.parameters); parseProductManagementCandidateQuery(JSON.parse(JSON.stringify(read.parameters))); if (failOnce) {
                failOnce = false;
                throw Error('synthetic retry');
            } return { page: read.parameters.page, pageSize: 20, exactTotal: 0, items: [] }; } };
        root = createRoot(host);
        await act(async () => root.render(h(ProductFilter, { kind, value: [{ id, label: '旧标签' }], scope, reader, productReader: {}, denied() { }, change() { } })));
        await settle();
        const shadow = host.firstElementChild.shadowRoot;
        await click(shadow.querySelector(kind === 'product' ? '.arco-select-view' : '.arco-tree-select-view'));
        const input = shadow.querySelector('input');
        await act(async () => { Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, 'second'); input.dispatchEvent(new Event('input', { bubbles: true })); });
        await act(async () => { await new Promise(r => setTimeout(r, 230)); });
        const search = payloads.filter(x => x.kind === kind && x.search === 'second');
        assert.ok(search.length, kind + ' sends search');
        assert.deepEqual(search.at(-1).selectedIds, [], kind + ' browse/search must not become lookup');
        parseProductManagementCandidateQuery(JSON.parse(JSON.stringify(search.at(-1))));
        assert.match(shadow.querySelector('#root').textContent, /旧标签/);
        failOnce = true;
        await act(async () => { Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, 'retry'); input.dispatchEvent(new Event('input', { bubbles: true })); });
        await act(async () => { await new Promise(r => setTimeout(r, 230)); });
        const retry = [...shadow.querySelectorAll('button')].find(x => x.textContent === '重试');
        assert.ok(retry, kind + ' exposes failed query retry');
        await click(retry);
        const retried = payloads.filter(x => x.kind === kind && x.search === 'retry');
        assert.equal(retried.length, 2);
        assert.deepEqual(retried[1].selectedIds, []);
        if (kind !== 'product') {
            await act(async () => { Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, ''); input.dispatchEvent(new Event('input', { bubbles: true })); });
            await act(async () => { await new Promise(r => setTimeout(r, 230)); });
            assert.deepEqual(payloads.at(-1).selectedIds, []);
            assert.equal(payloads.at(-1).search, '');
        }
        assert.match(shadow.querySelector('#root').textContent, /旧标签/);
        await act(async () => root.unmount());
        root = null;
        scope.dispose();
    }
    // B13 actual followup: asynchronous remote tree replaces an unrelated browse tree.
    for (const family of ['products', 'inventory']) {
        const categoryScope = context.createScope('b13-late-tree-' + family), categoryReads = [];
        const parent = { id: uid(337), label: '衬衫', parentId: null }, children = [{ id: uid(332), label: '短袖衬衫', parentId: parent.id }, { id: uid(344), label: '长袖衬衫', parentId: parent.id }];
        const categoryReader = { readCandidates: read => new Promise(resolve => categoryReads.push({ read, resolve })) };
        root = createRoot(host);
        await act(async () => root.render(family === 'products' ? h(ProductFilter, { kind: 'category', value: null, scope: categoryScope, reader: categoryReader, productReader: {}, denied() { }, change() { } }) : h(CandidateSelect, { kind: 'category', value: null, categoryIds: [], scope: categoryScope, reader: categoryReader, productReader: {}, onAccessFailure() { }, onChange() { } })));
        await settle();
        const shadow = host.firstElementChild.shadowRoot;
        await click(shadow.querySelector('.arco-tree-select-view'));
        await act(async () => categoryReads[0].resolve({ page: 1, pageSize: 20, exactTotal: 1, items: [{ id: uid(300), label: '旧树其他分类', parentId: null }] }));
        await settle();
        assert.ok([...shadow.querySelectorAll('#root .arco-input-tag-tag')].every(tag => tag.textContent.trim().length > 0), family + ' all-selected trigger must not contain a white empty overflow Tag');
        const input = shadow.querySelector('input');
        const type = async (text) => { await act(async () => { Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, text); input.dispatchEvent(new Event('input', { bubbles: true })); }); await act(async () => { await new Promise(r => setTimeout(r, 250)); }); };
        await type('衬衫');
        const request = categoryReads.at(-1);
        assert.equal(request.read.parameters.search, '衬衫');
        await act(async () => request.resolve({ page: 1, pageSize: 20, exactTotal: 3, items: [children[0], parent, children[1]] }));
        await act(async () => { await new Promise(r => setTimeout(r, 150)); });
        assert.match(shadow.querySelector('#portal').textContent, /匹配 3 项/);
        const titles = () => [...shadow.querySelectorAll('.arco-tree-node-title')].map(node => node.textContent);
        assert.ok(titles().includes('衬衫'), family + ' asynchronous server search root visible');
        const parentNode = [...shadow.querySelectorAll('.arco-tree-node')].find(node => node.querySelector('.arco-tree-node-title')?.textContent === '衬衫'), expand = parentNode.querySelector('[aria-label="expand button"]');
        if (expand)
            await click(expand);
        assert.ok(titles().includes('短袖衬衫'));
        assert.ok(titles().includes('长袖衬衫'));
        assert.equal(categoryReads.length, 2, 'remote mode adds no duplicate HTTP');
        await type('');
        const browse = categoryReads.at(-1);
        assert.equal(browse.read.parameters.search, '');
        await act(async () => browse.resolve({ page: 1, pageSize: 20, exactTotal: 1, items: [{ id: uid(300), label: '旧树其他分类', parentId: null }] }));
        await settle();
        assert.ok(titles().includes('旧树其他分类'));
        assert.equal(categoryReads.length, 3);
        await act(async () => root.unmount());
        root = null;
        categoryScope.dispose();
    }
    // B13 QF followup: click child label while search text is nonempty.
    for (const family of ['products', 'inventory'])
        for (const initial of [null, []]) {
            const scope = context.createScope('search-label-' + family + String(initial)), parent = { id: uid(337), label: '衬衫', parentId: null }, child = { id: uid(332), label: '短袖衬衫', parentId: uid(337) }, otherChild = { id: uid(344), label: '长袖衬衫', parentId: uid(337) }, all = [...Array.from({ length: 47 }, (_, i) => ({ id: uid(500 + i), label: '其他分类' + i, parentId: null })), parent, child, otherChild];
            let selected = initial;
            const reader = { readCandidates: async (read) => { await new Promise(r => setTimeout(r, 5)); const items = read.parameters.search ? [child, parent, otherChild] : all; return { page: read.parameters.page, pageSize: 20, exactTotal: items.length, items: items.slice((read.parameters.page - 1) * 20, read.parameters.page * 20) }; } };
            function Harness() { const [value, setValue] = useState(initial); selected = value; return family === 'products' ? h(ProductFilter, { kind: 'category', value, scope, reader, productReader: {}, denied() { }, change: setValue }) : h(CandidateSelect, { kind: 'category', value, categoryIds: [], scope, reader, productReader: {}, onAccessFailure() { }, onChange: setValue }); }
            root = createRoot(host);
            await act(async () => root.render(h(Harness)));
            await settle();
            const shadow = host.firstElementChild.shadowRoot;
            await click(shadow.querySelector('.arco-tree-select-view'));
            const input = shadow.querySelector('input');
            await act(async () => { Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, '衬衫'); input.dispatchEvent(new Event('input', { bubbles: true })); });
            await act(async () => { await new Promise(r => setTimeout(r, 260)); });
            const parentNode = [...shadow.querySelectorAll('.arco-tree-node')].find(node => node.querySelector('.arco-tree-node-title')?.textContent === '衬衫'), expand = parentNode.querySelector('[aria-label="expand button"]');
            if (expand)
                await click(expand);
            await click([...shadow.querySelectorAll('.arco-tree-node-title')].find(node => node.textContent === '短袖衬衫'));
            await settle();
            assert.equal(selected?.length, 1, family + ' All is standalone: child click selects only the child');
            assert.equal(selected.some(x => x.id === child.id), true);
            assert.equal(input.value, '');
            await act(async () => root.unmount());
            root = null;
            scope.dispose();
        }
    // Main search has 50 rows including child hits but not their actual roots
    // in page 1. Verify through two authenticated readers without widening matches.
    for (const family of ['inventory', 'products']) {
        const active = { id: uid(795), label: '皮革服装', parentId: null }, blocked = { id: uid(796), label: '未开放根', parentId: null, disabled: true };
        const missing = { id: uid(797), label: '同名候选', parentId: null }, lookalike = { ...missing, id: uid(798) };
        const child = { id: uid(791), label: 'PU服装', parentId: active.id, parentLabel: active.label };
        const child2 = { id: uid(792), label: '可选子项', parentId: blocked.id, parentLabel: blocked.label };
        const child3 = { id: uid(793), label: '同名父项的子项', parentId: missing.id, parentLabel: missing.label };
        const first = [child, child2, child3, ...Array.from({ length: 17 }, (_, i) => ({ id: uid(800 + i), label: '普通分类' + i, parentId: null }))];
        const scope = context.createScope('parent-proof-' + family), requests = [], probes = new Map();
        let selected = null;
        const reader = { readCandidates: read => {
                requests.push(read);
                const key = read.parameters.selectedIds[0] ?? read.parameters.search;
                if (key) {
                    return new Promise(resolve => probes.set(key, resolve));
                }
                return Promise.resolve({ page: read.parameters.page, pageSize: 20, exactTotal: 50, items: first });
            } };
        function Harness() {
            const [value, setValue] = useState(null);
            selected = value;
            return family === 'inventory' ? h(CandidateSelect, { kind: 'category', value, scope, categoryIds: [], reader, productReader: {}, onAccessFailure() { }, onChange: setValue }) :
                h(ProductFilter, { kind: 'category', value, scope, reader, productReader: {}, denied() { }, change: setValue });
        }
        root = createRoot(host);
        await act(async () => root.render(h(Harness)));
        await settle();
        const shadow = host.firstElementChild.shadowRoot;
        await click(shadow.querySelector('.arco-tree-select-view'));
        await settle();
        const node = label => [...shadow.querySelectorAll('.arco-tree-node')].find(row => row.querySelector('.arco-tree-node-title')?.textContent === label);
        const disabled = label => node(label).classList.contains('arco-tree-node-disabled');
        assert.ok(disabled(active.label));
        assert.ok(disabled(blocked.label));
        assert.ok(disabled(missing.label));
        assert.match(shadow.querySelector('.inv-filter-tools').textContent, /匹配 50 项/);
        const response = row => ({ page: 1, pageSize: 20, exactTotal: 1, items: [row] });
        const probe = row => probes.get(family === 'inventory' ? row.label : row.id);
        await act(async () => { probe(active)(response(active)); probe(blocked)(response(blocked)); probe(missing)(response(lookalike)); });
        await settle();
        assert.equal(disabled(active.label), false, family + ' confirmed parent is enabled');
        assert.equal(disabled(blocked.label), true);
        assert.equal(disabled(missing.label), true);
        assert.match(shadow.querySelector('.inv-filter-tools').textContent, /匹配 50 项/);
        assert.equal(requests.length, 4);
        assert.ok(requests.every(read => read.identity.accountId === scope.identity.accountId));
        const expand = node(blocked.label).querySelector('[aria-label="expand button"]');
        if (expand)
            await click(expand);
        assert.equal(disabled(child2.label), false, family + ' a disabled parent does not disable independently validated children');
        await click(node(child2.label).querySelector('.arco-tree-node-title'));
        assert.deepEqual(selected?.map(item => item.id), [child2.id]);
        await click(node(active.label).querySelector('.arco-tree-node-title'));
        assert.ok(selected?.some(item => item.id === active.id));
        assert.ok(!selected?.some(item => item.id === missing.id || item.id === blocked.id));
        await act(async () => root.unmount());
        root = null;
        scope.dispose();
    }
    console.log('PASS: child-first category catalogue verifies exact enabled root separately, preserves true disabled and wrong-ID placeholders, child choice and 50-result paging.');
    console.log('PASS: B13 eight real controls search with selectedIds empty, real parser accepts and old labels remain.');
}
finally {
    if (root)
        root.unmount();
    dom.window.close();
    await rm(temp, { recursive: true, force: true });
}

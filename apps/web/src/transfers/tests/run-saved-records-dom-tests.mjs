import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { build } from 'esbuild';
import { JSDOM } from 'jsdom';
const here = path.dirname(fileURLToPath(import.meta.url)), temporary = await mkdtemp(path.join(here, '.saved-records-dom-')), dom = new JSDOM('<div id="root"></div><button id="outside">SYN outside</button>', { url: 'https://synthetic.test/', pretendToBeVisual: true });
for (const k of ['window', 'document', 'navigator', 'HTMLElement', 'HTMLInputElement', 'HTMLIFrameElement', 'Element', 'SVGElement', 'Node', 'Event', 'MouseEvent', 'KeyboardEvent', 'MutationObserver', 'getComputedStyle'])
    Object.defineProperty(globalThis, k, { configurable: true, value: dom.window[k] });
globalThis.IS_REACT_ACT_ENVIRONMENT = true;
globalThis.ResizeObserver = class {
    observe() { }
    unobserve() { }
    disconnect() { }
};
globalThis.requestAnimationFrame = dom.window.requestAnimationFrame.bind(dom.window);
globalThis.cancelAnimationFrame = dom.window.cancelAnimationFrame.bind(dom.window);
dom.window.matchMedia = () => ({ matches: false, addListener() { }, removeListener() { }, addEventListener() { }, removeEventListener() { } });
HTMLElement.prototype.scrollIntoView = () => { };
let root, cleanup, fetches = 0;
const originalFetch = globalThis.fetch;
globalThis.fetch = () => { fetches++; throw Error('Unexpected IO'); };
try {
    const output = path.join(temporary, 'entry.mjs');
    await build({ stdin: { resolveDir: here, contents: "export{act,createElement,StrictMode}from'react';export{createRoot}from'react-dom/client';export{TransferSavedRecords}from'../saved-records.tsx';export{detail,uuid}from'./fixtures.ts';", loader: 'tsx' }, outfile: output, bundle: true, platform: 'node', format: 'esm', jsx: 'automatic', external: ['react', 'react/*', 'react-dom', 'react-dom/*'], loader: { '.css': 'empty' }, banner: { js: "import{createRequire}from'node:module';const require=createRequire(import.meta.url);" }, logLevel: 'warning' });
    const { act, createElement: h, StrictMode, createRoot, TransferSavedRecords, detail, uuid } = await import(pathToFileURL(output).href);
    cleanup = act;
    const host = document.getElementById('root');
    root = createRoot(host);
    const data = detail();
    data.document.lines = Array.from({ length: 83 }, (_, i) => ({ ...data.document.lines[0], id: uuid(1000 + i), lineNo: i + 1, skuId: data.document.lines[0].skuId, quantity: i === 0 ? '9007199254740993' : '1', snapshot: { ...data.document.lines[0].snapshot, productCode: 'SAVED-' + i, productName: 'SYN 历史快照 ' + i, barcode: i === 0 ? null : i === 1 ? '' : i === 2 ? '000001234567890123' : 'SYN-BC-' + i } }));
    const render = async (value) => { await act(async () => root.render(h(StrictMode, null, h(TransferSavedRecords, { data: value })))); await act(async () => new Promise(r => setTimeout(r, 20))); };
    const toggle = () => host.querySelector('.transfer-record-snapshots > button');
    const rows = () => Array.from(host.querySelectorAll('tbody tr:not(.arco-table-empty-row)'));
    const click = async (e) => { assert.ok(e, 'Target exists'); await act(async () => { e.focus(); e.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true })); }); };
    const enter = async (e) => { assert.ok(e); await act(async () => { e.focus(); e.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', keyCode: 13, bubbles: true, cancelable: true })); }); };
    await render(data);
    assert.equal(rows().length, 0, 'Disclosure remains lazy');
    assert.equal(host.querySelector('.arco-pagination'), null);
    await click(toggle());
    assert.ok(host.querySelector('.arco-table'), 'Saved-records actual path must use shared real Arco Table');
    assert.equal(rows().length, 40);
    assert.equal(new Set(rows().map(r => r.querySelector('strong').textContent)).size, 40, 'Same SKU actual lines remain separate');
    assert.match(rows()[0].textContent, /9,007,199,254,740,993/);
    assert.equal(rows()[0].querySelectorAll('td')[4].getAttribute('title'), '9,007,199,254,740,993', 'Full exact quantity remains on the actual Arco td without an extra span');
    assert.equal(rows()[0].querySelectorAll('td')[5].textContent, '未记录');
    assert.equal(rows()[1].querySelectorAll('td')[5].textContent, '', 'Empty barcode differs from null');
    assert.equal(rows()[2].querySelectorAll('td')[5].textContent, '000001234567890123');
    assert.match(rows()[0].textContent, /SYN 历史快照 0/);
    assert.doesNotMatch(host.querySelector('table').textContent, /TEST 当前商品|TEST 当前红色/);
    await render({ ...data, stockBasis: 'CUTOFF_HISTORY' });
    assert.match(host.querySelector('time').closest('p').textContent, /历史截止导入记录，不代表本系统运行期库存过账/, 'History origin remains explicit in the existing metadata paragraph');
    assert.equal(rows().length, 40);
    const originalRows = new Map(rows().map(row => [row.querySelector('strong').textContent, row]));
    const swapped = { ...data, document: { ...data.document, lines: [data.document.lines[1], data.document.lines[0], ...data.document.lines.slice(2)] } };
    await render(swapped);
    assert.ok(rows()[1] === originalRows.get('SAVED-0'), 'Row identity follows line.id, not same SKU or array index');
    const next = host.querySelector('nav[aria-label="保存记录分页"] [aria-label="下一页"]');
    assert.ok(host.querySelector('.arco-pagination'));
    await enter(next);
    assert.equal(rows().length, 40);
    assert.equal(rows()[0].querySelector('strong').textContent, 'SAVED-40');
    assert.ok(document.activeElement === next, 'Page step retains actual Arco li focus');
    const button = toggle();
    await click(button);
    assert.equal(rows().length, 0);
    assert.ok(document.activeElement === button);
    await click(button);
    assert.equal(rows()[0].querySelector('strong').textContent, 'SAVED-40', 'Disclosure keeps owned page');
    const nextAgain = host.querySelector('nav[aria-label="保存记录分页"] [aria-label="下一页"]');
    await enter(nextAgain);
    assert.equal(rows().length, 3);
    assert.equal(rows()[2].querySelector('strong').textContent, 'SAVED-82');
    assert.equal(host.querySelector('nav[aria-label="保存记录分页"] .arco-pagination-jumper > span').textContent, '3');
    const outside = document.getElementById('outside');
    outside.focus();
    await render({ ...swapped, document: { ...swapped.document, header: { ...swapped.document.header, updatedAt: '2026-10-20T20:35:00.000000Z' } } });
    assert.ok(document.activeElement === outside, 'Passive refresh must not steal newer focus');
    const smaller = { ...data, document: { ...data.document, lines: data.document.lines.slice(0, 2) } };
    await render(smaller);
    assert.equal(rows().length, 2, 'Same-document data shrink clamps page to a real page');
    const other = detail(2);
    await render(other);
    assert.equal(rows().length, 0, 'Different document owner starts collapsed with no old rows');
    await click(toggle());
    assert.equal(rows().length, 2);
    assert.equal(host.querySelector('nav[aria-label="保存记录分页"] .arco-pagination-jumper > span').textContent, '1');
    assert.doesNotMatch(host.querySelector('table').textContent, /SYN 历史快照/);
    await render({ ...other, document: { ...other.document, lines: [] } });
    assert.equal(rows().length, 0);
    assert.match(host.textContent, /本单没有保存明细/);
    assert.equal(host.querySelector('.arco-pagination'), null, 'Empty records must not display1/0');
    assert.equal(fetches, 0);
    const bounds = [];
    for (const size of [40, 83, 2000]) {
        const bounded = detail(size);
        bounded.document.lines = Array.from({ length: size }, (_, i) => ({ ...data.document.lines[0], id: uuid(20000 + i), lineNo: i + 1, snapshot: { ...data.document.lines[0].snapshot, productCode: 'SYN-BOUND-' + i } }));
        await render(bounded);
        assert.equal(rows().length, 0);
        await click(toggle());
        const nodes = host.querySelectorAll('*').length;
        assert.equal(rows().length, 40);
        assert.ok(nodes < 1000, 'Saved-record subtree has a fixed DOM bound independent of total actual lines');
        bounds.push({ actualLines: size, mountedRows: rows().length, nodes });
    }
    console.log('PASS SavedRecords bounded DOM', JSON.stringify(bounds));
    const stalePager = host.querySelector('[aria-label="下一页"]');
    await act(async () => root.render(null));
    if (stalePager)
        stalePager.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    assert.equal(host.childElementCount, 0);
    assert.equal(fetches, 0);
    console.log('PASS focused SavedRecords: actual Arco Table+Pagination;40 actual rows, duplicate SKU independent line keys, exact string quantity, barcode null/empty/leading zeros, snapshot/current separation, page/disclosure/newer focus, shrink/target/unmount cleanup, no IO.');
}
finally {
    if (root)
        await cleanup(async () => root.unmount());
    globalThis.fetch = originalFetch;
    dom.window.close();
    await rm(temporary, { recursive: true, force: true });
}

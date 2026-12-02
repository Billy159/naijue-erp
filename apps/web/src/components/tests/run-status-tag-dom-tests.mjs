import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { build } from 'esbuild';
import { JSDOM } from 'jsdom';
const here = path.dirname(fileURLToPath(import.meta.url)), tmp = await mkdtemp(path.join(here, '.status-tag-dom-')), dom = new JSDOM('<div id="root"></div>', { url: 'https://synthetic.test/', pretendToBeVisual: true });
for (const k of ['window', 'document', 'navigator', 'HTMLElement', 'HTMLInputElement', 'Element', 'SVGElement', 'Node', 'Event', 'MouseEvent', 'MutationObserver', 'getComputedStyle'])
    Object.defineProperty(globalThis, k, { configurable: true, value: dom.window[k] });
globalThis.IS_REACT_ACT_ENVIRONMENT = true;
globalThis.ResizeObserver = class {
    observe() { }
    unobserve() { }
    disconnect() { }
};
globalThis.requestAnimationFrame = dom.window.requestAnimationFrame.bind(dom.window);
globalThis.cancelAnimationFrame = dom.window.cancelAnimationFrame.bind(dom.window);
let root, cleanup;
try {
    const out = path.join(tmp, 'entry.mjs');
    await build({ stdin: { resolveDir: here, contents: "export{act,createElement}from'react';export{createRoot}from'react-dom/client';export{SalesDetailHeader}from'../../sales/detail-header.tsx';", loader: 'tsx' }, outfile: out, bundle: true, platform: 'node', format: 'esm', external: ['react', 'react/*', 'react-dom', 'react-dom/*'], jsx: 'automatic', loader: { '.css': 'empty' }, banner: { js: "import{createRequire}from'node:module';const require=createRequire(import.meta.url);" }, logLevel: 'warning' });
    const { act, createElement: h, createRoot, SalesDetailHeader } = await import(pathToFileURL(out).href);
    cleanup = act;
    root = createRoot(document.getElementById('root'));
    for (const [status, semantic, label] of [['DRAFT', 'pending', '未审核'], ['APPROVED', 'effective', '已审核'], ['VOID', 'void', '已作废']]) {
        await act(async () => root.render(h(SalesDetailHeader, { status, close() { } })));
        const tag = document.querySelector('[data-document-status]');
        assert.ok(tag.classList.contains('arco-tag'), 'Document state must be actual Arco Tag');
        assert.equal(tag.getAttribute('data-document-status'), semantic);
        assert.equal(tag.textContent, label);
        assert.equal(tag.querySelector('button'), null, 'Status tag is passive, not authority');
        assert.ok(document.querySelector('.sale-muted').textContent.includes('已保存'), 'Save/readonly remains a separate fact');
    }
    const adapterOut = path.join(tmp, 'adapters.mjs');
    await build({ stdin: { resolveDir: here, contents: "export{SalesStatusTag}from'../../sales/sales-status-tag.tsx';export{TransferStatusTag}from'../../transfers/transfer-status-tag.tsx';", loader: 'tsx' }, outfile: adapterOut, bundle: true, platform: 'node', format: 'esm', external: ['react', 'react/*', 'react-dom', 'react-dom/*'], jsx: 'automatic', loader: { '.css': 'empty' }, banner: { js: "import{createRequire}from'node:module';const require=createRequire(import.meta.url);" }, logLevel: 'warning' });
    const { SalesStatusTag, TransferStatusTag } = await import(pathToFileURL(adapterOut).href);
    for (const status of ['DRAFT', 'APPROVED', 'VOID']) {
        await act(async () => root.render(h('div', null, h(SalesStatusTag, { status }), h(TransferStatusTag, { status }))));
        const tags = Array.from(document.querySelectorAll('.arco-tag'));
        assert.equal(tags.length, 2);
        assert.equal(tags[0].getAttribute('data-document-status'), status === 'DRAFT' ? 'pending' : status === 'APPROVED' ? 'effective' : 'void');
        assert.equal(tags[1].getAttribute('data-document-status'), status, 'Transfer domain status is retained instead of replaced by sales presentation codes');
        assert.equal(tags[0].textContent, tags[1].textContent);
        assert.ok(tags.every(e => !e.hasAttribute('tabindex') && !e.querySelector('button')));
    }
    console.log('PASS actual SalesDetailHeader and six domain adapter states: real Arco Tag, original labels/data vocabularies, passive state separate from saved/readonly.');
}
finally {
    if (root)
        await cleanup(async () => root.unmount());
    dom.window.close();
    await rm(tmp, { recursive: true, force: true });
}

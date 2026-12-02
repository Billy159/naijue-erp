/** Actual transfer detail route and workspace; inert fixture transport, no server or writes. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createRequire } from 'node:module';
import { build } from 'esbuild';
import { JSDOM } from 'jsdom';
const here = path.dirname(fileURLToPath(import.meta.url)), require = createRequire(import.meta.url);
test('transfer page reuses a single validated view read after a confirmed approval, including read-only retry', async () => {
    const dir = await mkdtemp(path.join(tmpdir(), 'transfer-post-commit-')), dom = new JSDOM('<div id="root"></div>', { pretendToBeVisual: true });
    let root;
    for (const key of ['window', 'document', 'HTMLElement', 'HTMLDialogElement', 'Event'])
        Object.defineProperty(globalThis, key, { configurable: true, value: dom.window[key] });
    Object.defineProperty(globalThis, 'navigator', { configurable: true, value: dom.window.navigator });
    globalThis.IS_REACT_ACT_ENVIRONMENT = true;
    dom.window.HTMLDialogElement.prototype.showModal = function () { this.open = true; };
    dom.window.HTMLDialogElement.prototype.close = function () { this.open = false; };
    const { act, createElement: h } = await import('react'), { createRoot } = await import('react-dom/client');
    try {
        const out = path.join(dir, 'page.mjs');
        await build({ stdin: { contents: "export {default as Transfer} from './transfers-detail-page.tsx';export {ReadContext} from '../../../loading/read-scope.ts';export {TransferCommandWorkspace} from '../../../transfers/commands/controller.ts';export {detail,result,uuid} from '../../../transfers/commands/fixtures.test-support.ts';", resolveDir: here, loader: 'tsx' }, outfile: out, bundle: true, format: 'esm', platform: 'node', jsx: 'automatic', banner: { js: "import {createRequire} from 'node:module';const require=createRequire(import.meta.url);" }, plugins: [{ name: 'inert-viz', setup(b) {
                        b.onResolve({ filter: /^react(?:-dom)?(?:\/.*)?$/ }, a => ({ path: require.resolve(a.path), external: true }));
                        b.onLoad({ filter: /\/transfer-proposal-form\.tsx$/ }, () => ({ loader: 'tsx', contents: 'export const TransferProposalForm=()=>null;' }));
                        b.onLoad({ filter: /\/transfers-view\.tsx$/ }, () => ({ loader: 'tsx', contents: 'export const TransferReadBody=p=><div data-read-body><span>{p.data.document.header.version}</span><span>{p.data.categorySummary?.items[0]?.categoryName}</span>{p.actions}</div>;' }));
                        b.onLoad({ filter: /\/document-output\.tsx$/ }, () => ({ loader: 'tsx', contents: 'export const DocumentOutputActions=()=>null;' }));
                    } }] });
        const { Transfer, ReadContext, TransferCommandWorkspace, detail, result, uuid } = await import(pathToFileURL(out).href);
        const context = new ReadContext({ accountId: 'TEST', sessionRevision: '1', permissionRevision: '1' }), owner = context.createScope('workspace'), id = uuid(1), scope = context.createScope('route', id);
        let baseReads = 0, viewReads = 0, commands = 0;
        const initially = { ...detail(), stockBasis: 'CUTOFF_HISTORY' };
        const reader = { readDetail: async () => { baseReads++; return initially; } };
        const workspace = new TransferCommandWorkspace({ scope: owner, documentListProfile: 'source-confirmed-ordinary-documents-v1', reader, client: { execute: async (command) => { commands++; return result(command); }, receipt: async () => { throw Error('unexpected receipt'); } }, newRequestKey: () => 'TEST.transfer:approve', onAccessFailure: () => { } });
        const session = { scope: owner, workspace, ordinary: true, selection: { row: null }, reader, readViewedDetail: async () => { viewReads++; if (viewReads === 1)
                return initially; if (viewReads === 2)
                throw Error('fixture readback failure'); return { ...detail('APPROVED', 3), stockBasis: 'CUTOFF_HISTORY', categorySummary: { basis: 'CURRENT', metric: 'PRODUCT_COUNT', categoryCount: '1', hasMore: false, items: [{ categoryId: uuid(123), categoryName: '实时分类', value: '1' }] } }; } };
        const host = document.getElementById('root'), view = { reload: false };
        root = createRoot(host);
        await act(async () => root.render(h(Transfer, { scope, id, session, view, existingEdit: true, productReader: {}, denied: () => { }, navigate() { } })));
        const button = text => [...host.querySelectorAll('button')].find(b => b.textContent === text), click = async (text) => { assert.ok(button(text), text); await act(async () => button(text).click()); };
        assert.equal(viewReads, 1);
        assert.equal(baseReads, 0);
        await click('审核');
        const confirm = host.querySelector('dialog [data-confirm-action]');
        assert.ok(confirm);
        await act(async () => confirm.click());
        assert.equal(commands, 1);
        assert.equal(baseReads, 1, 'preserves the original pre-action full read');
        assert.equal(viewReads, 2);
        assert.equal(host.querySelector('[data-read-body]'), null, 'old details are hidden when the committed detail is unresolved');
        await click('重新读取单据');
        assert.equal(commands, 1);
        assert.equal(viewReads, 3, 'only the retry reads; no follow-up display request');
        assert.equal(baseReads, 1);
        assert.match(host.querySelector('[data-read-body]').textContent, /3实时分类/);
        assert.equal(view.reload, true);
        await act(async () => root.unmount());
        root = null;
        context.clear();
    }
    finally {
        if (root)
            await act(async () => root.unmount());
        dom.window.close();
        await rm(dir, { recursive: true, force: true });
    }
});

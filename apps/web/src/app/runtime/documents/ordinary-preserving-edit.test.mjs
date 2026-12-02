import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { build } from 'esbuild';
import { JSDOM } from 'jsdom';
const here = path.dirname(fileURLToPath(import.meta.url)), temp = await mkdtemp(path.join(here, '.ordinary-edit-'));
const dom = new JSDOM('<div id="root"></div>', { url: 'https://ordinary.test', pretendToBeVisual: true });
for (const key of ['window', 'document', 'HTMLElement', 'HTMLInputElement', 'Node', 'Event', 'MouseEvent', 'Element'])
    Object.defineProperty(globalThis, key, { configurable: true, value: dom.window[key] });
Object.defineProperty(globalThis, 'navigator', { configurable: true, value: dom.window.navigator });
globalThis.IS_REACT_ACT_ENVIRONMENT = true;
const { act, createElement } = await import('react'), { createRoot } = await import('react-dom/client');
let root;
try {
    const out = path.join(temp, 'edit.mjs');
    await build({ stdin: { contents: "export {default as EditDocument} from './sales-edit-page.tsx';export {SalesEditorSession} from '../../../sales/commands/editor-session.ts';export {ReadContext} from '../../../loading/read-scope.ts';export {detail,result,receipt,uuid} from '../../../sales/commands/fixtures.test-support.ts';", resolveDir: here, loader: 'tsx' }, outfile: out, bundle: true, external: ['react', 'react-dom', 'react-dom/*'], platform: 'browser', banner: { js: "import { createRequire } from 'node:module'; const require = createRequire(import.meta.url);" }, format: 'esm', jsx: 'automatic', loader: { '.css': 'empty' }, logLevel: 'warning', plugins: [{ name: 'unselected-proposal-ui', setup(b) { b.onLoad({ filter: /proposal-form\.tsx$/ }, () => ({ loader: 'tsx', contents: 'export const SalesProposalForm=()=>null;export const salesPaymentSummary=()=>null;' })); } }] });
    const api = await import(pathToFileURL(out).href), d = api.detail();
    const source = { ...d, stockBasis: 'CUTOFF_HISTORY', document: { ...d.document, lines: d.document.lines.map(row => ({ ...row, pricingRule: null, isGift: null, zeroConfirmed: null, allocatedDiscount: null })), settlements: Array.from({ length: 16 }, (_, n) => ({ ...d.document.settlements[0], id: api.uuid(500 + n), lineNo: n + 1, paymentMethodId: null, amount: String(90071992547409930n + BigInt(n)), direction: n % 2 ? 'REFUND' : 'RECEIVE' })) }, settlementNames: Array.from({ length: 16 }, (_, n) => ({ ...d.settlementNames[0], settlementId: api.uuid(500 + n), methodNameSnapshot: null })) };
    const accountId = d.document.header.createdByAccountId, scope = new api.ReadContext({ accountId, sessionRevision: '1', permissionRevision: '1' }).createScope('ordinary-dom'), sent = [];
    let committed = 0;
    const editor = new api.SalesEditorSession({ scope, documentListProfile: 'source-confirmed-ordinary-documents-v1', principal: { accountId, staffId: d.document.header.salespersonId, hallId: d.document.header.hallId, loginName: 'TEST', role: 'ADMIN', authVersion: 1 }, reader: { readDetail: async () => source }, client: { execute: async (command) => { sent.push(command); return api.result(command); }, receipt: async (command) => api.receipt(command) }, newRequestKey: () => 'ordinary:dom', onAccessFailure: () => { } });
    assert.equal(editor.canUseExistingProposal, false, 'fixture has no existing reader/preparation; use the actual capability getter');
    root = createRoot(document.getElementById('root'));
    await act(async () => { root.render(createElement(api.EditDocument, { id: d.document.header.id, session: { editor, ordinary: true }, scope, onCommitted: () => committed++, onDiscarded: () => { }, navigate: () => { }, denied: () => { } })); await Promise.resolve(); });
    assert.equal(editor.canUseExistingProposal, false, 'after opening, absent preparation capability must not be advertised');
    assert.equal(document.querySelectorAll('.sale-payment-read').length, 16);
    assert.match(document.body.textContent, /当前可保留全部原始事实修改备注/);
    const note = document.querySelector('input[aria-label="备注"]');
    assert.ok(note);
    assert.equal(document.querySelectorAll('input').length, 1, 'no default-filled financial controls');
    await act(async () => { const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set; setter.call(note, 'memo preserved'); note.dispatchEvent(new window.Event('input', { bubbles: true })); });
    await act(async () => { [...document.querySelectorAll('button')].find(b => b.textContent === '保存').click(); await Promise.resolve(); });
    assert.equal(committed, 1);
    assert.equal(sent.length, 1);
    assert.deepEqual(sent[0].draft.settlements, source.document.settlements);
    assert.deepEqual(sent[0].draft.lines, source.document.lines);
    assert.equal(sent[0].draft.header.note, 'memo preserved');
    await act(async () => editor.dispose());
    console.log('PASS ordinary common edit route renders all16 facts and memo SAVE preserves nullable economics and methods');
}
finally {
    if (root)
        await act(async () => root.unmount());
    dom.window.close();
    await rm(temp, { recursive: true, force: true });
}

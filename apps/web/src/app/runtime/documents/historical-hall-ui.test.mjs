import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { build } from 'esbuild';
import { JSDOM } from 'jsdom';
const here = path.dirname(fileURLToPath(import.meta.url)), temp = await mkdtemp(path.join(here, '.hall-ui-'));
const dom = new JSDOM('<div id="root"></div>', { url: 'https://hall.test/', pretendToBeVisual: true });
for (const key of ['window', 'document', 'HTMLElement', 'HTMLInputElement', 'HTMLDialogElement', 'HTMLTextAreaElement', 'HTMLSelectElement', 'HTMLButtonElement', 'Node', 'Event', 'MouseEvent', 'KeyboardEvent', 'Element', 'SVGElement', 'MutationObserver', 'ShadowRoot', 'getComputedStyle', 'requestAnimationFrame', 'cancelAnimationFrame', 'innerWidth', 'innerHeight', 'pageXOffset', 'pageYOffset'])
    Object.defineProperty(globalThis, key, { configurable: true, value: dom.window[key] });
Object.defineProperty(globalThis, 'navigator', { configurable: true, value: dom.window.navigator });
globalThis.IS_REACT_ACT_ENVIRONMENT = true;
dom.window.HTMLDialogElement.prototype.showModal = function () { this.open = true; };
dom.window.HTMLDialogElement.prototype.close = function () { this.open = false; this.dispatchEvent(new dom.window.Event('close')); };
dom.window.matchMedia = query => ({ matches: false, media: query, addListener() { }, removeListener() { }, addEventListener() { }, removeEventListener() { } });
globalThis.ResizeObserver = class {
    observe() { }
    unobserve() { }
    disconnect() { }
};
dom.window.ResizeObserver = globalThis.ResizeObserver;
const { act, createElement } = await import('react'), { createRoot } = await import('react-dom/client');
let root;
try {
    const out = path.join(temp, 'entry.mjs');
    await build({ stdin: { contents: "export {default as EditDocument} from './sales-edit-page.tsx';export {default as ReadDocument} from './sales-detail-page.tsx';export {SalesReadBody} from './sales-read-body.tsx';export {SalesEditorSession} from '../../../sales/commands/editor-session.ts';export {ReadContext} from '../../../loading/read-scope.ts';export {detail,result,receipt,uuid} from '../../../sales/commands/fixtures.test-support.ts';export {buildHistoricalSalesHallEvidence} from '../../../../../../packages/application/src/historical-sales-hall-evidence.ts';", resolveDir: here, loader: 'tsx' }, outfile: out, bundle: true, external: ['react', 'react-dom', 'react-dom/*'], platform: 'browser', banner: { js: "import { createRequire } from 'node:module'; const require = createRequire(import.meta.url);" }, format: 'esm', jsx: 'automatic', loader: { '.css': 'empty' }, logLevel: 'warning', plugins: [{ name: 'unselected-proposal-ui', setup(b) { b.onLoad({ filter: /proposal-form\.tsx$/ }, () => ({ loader: 'tsx', contents: 'export const SalesProposalForm=()=>null;export const salesPaymentSummary=()=>null;' })); } }] });
    const api = await import(pathToFileURL(out).href), d = api.detail(), host = document.getElementById('root');
    root = createRoot(host);
    const proof = (originalHallId, warehouseHallId) => api.buildHistoricalSalesHallEvidence({ originalHallId, warehouseId: d.document.header.warehouseId, warehouseHallId, warehouseVersion: warehouseHallId === null ? null : 3, capturedAt: warehouseHallId === null ? null : '2026-11-05T03:00:00Z' });
    const source = { ...d, stockBasis: 'CUTOFF_HISTORY', historicalHallEvidence: proof(null, null), historicalHallDiffersFromCurrent: false, referenceNames: { ...d.referenceNames, hallName: null }, document: { ...d.document, header: { ...d.document.header, hallId: null } } };
    const show = async (detail) => act(async () => root.render(createElement(api.SalesReadBody, { detail, actions: null, viewSku: () => { throw Error('Unknown hall may not read SKU'); } })));
    await show(source);
    assert.match(host.textContent, /营业厅待核/);
    assert.ok(host.querySelector('button[data-document-product]').disabled);
    assert.equal(host.querySelector('[data-hall-evidence]').getAttribute('data-hall-evidence'), 'PENDING_REVIEW');
    const derived = { ...source, historicalHallEvidence: proof(null, api.uuid(11)), referenceNames: { ...source.referenceNames, hallName: '合成推定厅' }, document: { ...source.document, header: { ...source.document.header, hallId: api.uuid(11) } } };
    await show(derived);
    assert.match(host.textContent, /按仓所属厅推定/);
    assert.match(host.textContent, /并非原始记录/);
    assert.match(host.textContent, /原单营业厅编号未记录/);
    const conflict = { ...derived, historicalHallEvidence: proof(api.uuid(99), api.uuid(11)), document: { ...derived.document, header: { ...derived.document.header, hallId: api.uuid(99) } } };
    await show(conflict);
    assert.match(host.textContent, /保留原厅，归属差异待核/);
    await show({ ...derived, historicalHallDiffersFromCurrent: true, document: { ...derived.document, header: { ...derived.document.header, hallId: api.uuid(98) } } });
    assert.match(host.textContent, /已调整，与导入取值不同/);
    assert.match(host.textContent, /以下为保留的导入依据/);
    const accountId = d.document.header.createdByAccountId, scope = new api.ReadContext({ accountId, sessionRevision: '1', permissionRevision: '1' }).createScope('hall-dom'), sent = [], reads = [];
    const hall = { id: api.uuid(77), name: '明确选择厅', code: null, hallId: api.uuid(77), hallName: '明确选择厅', paymentMethodId: null, paymentMethodName: null }, warehouse = { ...hall, id: api.uuid(78), name: '明确选择仓' };
    const reader = { readSalesReferences: async (q) => { reads.push(q); return { page: q.page, pageSize: 20, exactTotal: 1n, items: q.kind === 'hall' ? [hall] : [warehouse] }; }, readSavedEditSkuBatch: async () => { throw Error('No hall must never start a SKU read'); } };
    let committed = 0;
    const editor = new api.SalesEditorSession({ scope, documentListProfile: 'source-confirmed-ordinary-documents-v1', principal: { accountId, staffId: api.uuid(90), hallId: api.uuid(11), loginName: 'TEST', role: 'ADMIN', authVersion: 1 }, existingReader: reader, existingPreparation: { prepareExisting: async () => { throw Error('Metadata path must not prepare SKUs'); } }, reader: { readDetail: async () => source }, client: { execute: async (c) => { sent.push(c); return api.result(c); }, receipt: async (c) => api.receipt(c) }, newRequestKey: () => 'hall:dom', onAccessFailure: () => { } });
    await act(async () => { root.render(createElement(api.EditDocument, { id: d.document.header.id, session: { editor, ordinary: true }, scope, onCommitted: () => committed++, onDiscarded: () => { }, navigate: () => { }, denied: () => { } })); await Promise.resolve(); });
    assert.ok(host.querySelector('input[aria-label="备注"]'));
    assert.equal(reads.length, 0);
    assert.equal(editor.canUseExistingProposal, false);
    assert.equal(sent.length, 0);
    const button = text => [...document.querySelectorAll('button')].find(row => row.textContent.trim() === text);
    const click = async (target) => { assert.ok(target); await act(async () => { target.click(); await Promise.resolve(); }); };
    const note = host.querySelector('input[aria-label="备注"]');
    await act(async () => { Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set.call(note, '保留原值备注'); note.dispatchEvent(new window.Event('input', { bubbles: true })); });
    await click(button('调整营业厅 / 出库仓'));
    assert.equal(reads.length, 0, 'opening chooser does not infer or auto-read a hall');
    assert.equal(button('采用所选厅仓').disabled, true);
    await click(button('取消'));
    assert.equal(editor.getSnapshot().input.note, '保留原值备注');
    assert.equal(editor.getSnapshot().command.editor.draft.header.hallId, null);
    await click(button('调整营业厅 / 出库仓'));
    await click(document.querySelector('[aria-label="选择调整后的营业厅"]'));
    assert.equal(reads[0].kind, 'hall');
    await click(button('明确选择厅'));
    await click(document.querySelector('[aria-label="选择调整后的出库仓"]'));
    assert.equal(reads[1].hallId, hall.id);
    await click(button('明确选择仓'));
    await click(button('采用所选厅仓'));
    assert.equal(sent.length, 0, 'adopting explicit pair is not a save');
    assert.match(host.textContent, /待保存营业厅编号/);
    assert.equal(editor.getSnapshot().input.note, '保留原值备注');
    await click(button('保存'));
    assert.equal(committed, 1);
    assert.equal(sent.length, 1);
    assert.equal(sent[0].draft.header.hallId, hall.id);
    assert.equal(sent[0].draft.header.warehouseId, warehouse.id);
    assert.equal(sent[0].draft.header.note, '保留原值备注');
    assert.deepEqual(sent[0].draft.lines, source.document.lines);
    assert.deepEqual(sent[0].draft.settlements, source.document.settlements);
    assert.equal(Object.hasOwn(sent[0], 'historicalHallEvidence'), false);
    assert.equal(source.document.header.hallId, null);
    assert.equal(source.historicalHallEvidence.selected_hall_id, null);
    await act(async () => editor.dispose());
    const deniedScope = new api.ReadContext({ accountId, sessionRevision: '2', permissionRevision: '2' }).createScope('unknown-hall-salesperson'), principal = { accountId, staffId: api.uuid(90), hallId: null, loginName: 'TEST', role: 'SALESPERSON', authVersion: 1 };
    const deniedEditor = new api.SalesEditorSession({ scope: deniedScope, documentListProfile: 'source-confirmed-ordinary-documents-v1', principal, reader: { readDetail: async () => source }, client: { execute: async () => { throw Error('No unknown-hall write is authorized'); }, receipt: async () => { throw Error('No operation exists'); } }, newRequestKey: () => 'must-not-send', onAccessFailure: () => { } });
    await act(async () => { root.render(createElement(api.ReadDocument, { id: d.document.header.id, principal, session: { editor: deniedEditor, ordinary: true, reader: { readDetail: async () => source }, current: reader }, scope: deniedScope, existingEdit: true, view: {}, navigate: () => { }, denied: () => { } })); await new Promise(resolve => setTimeout(resolve, 20)); });
    assert.equal(button('修改'), undefined, 'null principal hall and null historical hall must not match');
    assert.equal(button('审核'), undefined);
    assert.equal(button('作废'), undefined);
    await act(async () => deniedEditor.dispose());
    console.log('PASS DOM: pending/derived/conflict/adjusted readback, no unknown-hall SKU/default, cancel keeps note/null, explicit same-hall selection preserves source and saves once.');
}
finally {
    if (root)
        await act(async () => root.unmount());
    dom.window.close();
    await rm(temp, { recursive: true, force: true });
}

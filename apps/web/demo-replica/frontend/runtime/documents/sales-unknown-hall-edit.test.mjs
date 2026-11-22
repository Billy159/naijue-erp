import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtemp, rm } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { build } from 'esbuild';
import { JSDOM } from 'jsdom';

for (const adjustHall of [false, true]) test(
  `ordinary historical sales editor saves the date ${adjustHall ? 'with an explicitly selected hall and warehouse' : 'while preserving an unknown hall'}`, async () => {
  const here = path.dirname(fileURLToPath(import.meta.url));
  const dir = await mkdtemp(path.join(here, '.synthetic-sale-date-'));
  const dom = new JSDOM('<div id="root"></div>', { url: 'https://synthetic.test/', pretendToBeVisual: true });
  for (const key of ['window', 'document', 'HTMLElement', 'Element', 'Node', 'Event', 'MouseEvent', 'MutationObserver', 'getComputedStyle', 'requestAnimationFrame', 'cancelAnimationFrame']) {
    Object.defineProperty(globalThis, key, { configurable: true, value: key === 'window' ? dom.window : dom.window[key] });
  }
  Object.defineProperty(globalThis, 'navigator', { configurable: true, value: dom.window.navigator });
  dom.window.HTMLDialogElement.prototype.showModal = function () { this.open = true; };
  dom.window.HTMLDialogElement.prototype.close = function () { this.open = false; };
  dom.window.matchMedia = () => ({ matches: false, addListener() {}, removeListener() {}, addEventListener() {}, removeEventListener() {} });
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  let root, session, act;
  try {
    const outfile = path.join(dir, 'entry.mjs');
    await build({
      stdin: { resolveDir: here, loader: 'tsx', contents: `
        export {act,createElement} from 'react';
        export {createRoot} from 'react-dom/client';
        export {default as EditDocument} from './sales-edit-page.tsx';
        export {SalesEditorSession} from '../../../../src/sales/commands/editor-session.ts';
        export {ReadContext} from '../../../../src/loading/read-scope.ts';
        export {detail,result,receipt} from '../../../../src/sales/commands/fixtures.test-support.ts';
        export {draftFromSalesDetail} from '../../../../src/sales/commands/validation.ts';
      ` },
      outfile, bundle: true, platform: 'node', format: 'esm', jsx: 'automatic', loader: { '.css': 'text' },
      external: ['react', 'react/*', 'react-dom', 'react-dom/*'],
      banner: { js: "import{createRequire}from'node:module';const require=createRequire(import.meta.url);" },
      logLevel: 'silent',
    });
    const lib = await import(pathToFileURL(outfile).href);
    ({ act } = lib);
    const original = lib.detail(), header = original.document.header, source = { ...original, stockBasis: 'CUTOFF_HISTORY',
      document: { ...original.document, header: { ...header, hallId: null } } };
    const accountId = header.createdByAccountId, scope = new lib.ReadContext({ accountId, sessionRevision: '1', permissionRevision: '1' }).createScope('TEST-SALES');
    const hall = { id: header.hallId, hallId: header.hallId, name: '测试营业厅' };
    const warehouse = { id: '00000000-0000-4000-8000-000000000091', hallId: hall.id, name: '测试出库仓' };
    const commands = [], navigations = [], referenceQueries = [];
    let commits = 0, keys = 0;
    session = new lib.SalesEditorSession({ scope, documentListProfile: 'source-confirmed-ordinary-documents-v1',
      principal: { accountId, staffId: header.salespersonId, hallId: header.hallId, loginName: 'SYNTHETIC', role: 'ADMIN', authVersion: 1 },
      reader: { readDetail: async () => source },
      existingReader: { readSalesReferences: async query => {
        referenceQueries.push(query);
        const item = query.kind === 'hall' ? hall : warehouse;
        return { page: query.page, pageSize: query.pageSize, exactTotal: 1n, items: [item] };
      } },
      onAccessFailure() {}, newRequestKey: () => `SYNTHETIC:date:${++keys}`,
      client: { execute: async command => { commands.push(command); return lib.result(command); }, receipt: async command => lib.receipt(command) } });
    const host = document.querySelector('#root');
    root = lib.createRoot(host);
    await act(async () => root.render(lib.createElement(lib.EditDocument, { id: header.id, session: { editor: session, ordinary: true }, scope,
      onDiscarded() {}, onCommitted: () => { commits++; }, denied() {}, navigate: route => navigations.push(route) })));
    const form = host.querySelector('.sales-command-editor');
    assert.ok(form, 'Must mount the shared ordinary document editor, not the preserving/read-only body');
    const input = form.querySelector('input[aria-label="单据日期"]'), save = [...form.querySelectorAll('button')].find(b => b.textContent === '保存');
    assert.equal(input.value, header.businessDate);
    assert.equal(input.disabled, false);
    assert.equal(save.disabled, true);
    assert.equal(form.querySelector('input[aria-label="备注"]').disabled, false);
    assert.equal(form.querySelector('input[aria-label$=" 数量"]').disabled, true);
    assert.equal(form.querySelector('input[aria-label^="收退金额"]').disabled, true);
    assert.equal([...form.querySelectorAll('button')].some(b => ['审核','作废','改选营业厅和仓库'].includes(b.textContent)), false);
    const update = async value => act(async () => {
      Object.getOwnPropertyDescriptor(dom.window.HTMLInputElement.prototype, 'value').set.call(input, value);
      input.dispatchEvent(new dom.window.Event('input', { bubbles: true }));
    });
    await update('');
    assert.equal(session.hasDirtyDraft, true);
    await act(async () => save.click());
    assert.equal(keys, 0);
    assert.deepEqual(commands, []);
    await update('2026-10-22');
    const click = async label => {
      const button = [...document.querySelectorAll('button')].find(b => b.textContent === label || b.getAttribute('aria-label') === label);
      assert.ok(button, `expected button ${label}`);
      await act(async () => button.click());
    };
    assert.ok([...form.querySelectorAll('button')].some(b => b.textContent === '调整营业厅 / 出库仓'));
    assert.deepEqual(referenceQueries, [], 'mount never selects original references');
    if (adjustHall) {
      await click('调整营业厅 / 出库仓');
      await click('选择调整后的营业厅');
      await click(hall.name);
      await click('选择调整后的出库仓');
      await click(warehouse.name);
      await click('采用所选厅仓');
      assert.deepEqual(referenceQueries.map(({kind,hallId}) => [kind,hallId]), [['hall',null],['warehouse',hall.id]]);
      assert.deepEqual(commands, [], 'manual selection still requires Save');
    }
    await act(async () => save.click());
    const draft = lib.draftFromSalesDetail(source);
    assert.deepEqual(commands, [{ action: 'SAVE', requestKey: 'SYNTHETIC:date:1', expectedVersion: header.version,
      draft: { ...draft, header: { ...draft.header, businessDate: '2026-10-22',
        ...(adjustHall ? { hallId: hall.id, warehouseId: warehouse.id } : {}) } } }]);
    assert.equal(commits, 1);
    assert.deepEqual(navigations, ['sales/view/' + header.id]);
  } finally {
    if (root) await act(async () => root.unmount());
    session?.dispose();
    dom.window.close();
    await rm(dir, { recursive: true, force: true });
  }
});

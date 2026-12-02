import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { build } from 'esbuild';
import { JSDOM } from 'jsdom';
const here = path.dirname(fileURLToPath(import.meta.url)), temp = await mkdtemp(path.join(here, '.acceptance-controls-'));
const dom = new JSDOM('<div id="root"></div>', { url: 'https://synthetic-controls.invalid', pretendToBeVisual: true });
for (const key of ['window', 'document', 'HTMLElement', 'HTMLInputElement', 'HTMLButtonElement', 'HTMLFormElement', 'HTMLIFrameElement', 'Node', 'Event', 'MouseEvent', 'KeyboardEvent', 'Element', 'SVGElement', 'MutationObserver', 'ShadowRoot', 'getComputedStyle', 'requestAnimationFrame', 'cancelAnimationFrame'])
    Object.defineProperty(globalThis, key, { configurable: true, value: dom.window[key] });
Object.defineProperty(globalThis, 'navigator', { configurable: true, value: dom.window.navigator });
globalThis.innerWidth = 1440;
globalThis.innerHeight = 1000;
globalThis.pageXOffset = dom.window.pageXOffset;
globalThis.pageYOffset = dom.window.pageYOffset;
globalThis.IS_REACT_ACT_ENVIRONMENT = true;
dom.window.matchMedia = media => ({ matches: false, media, addListener() { }, removeListener() { }, addEventListener() { }, removeEventListener() { } });
const { act, createElement: h } = await import('react'), { createRoot } = await import('react-dom/client');
const out = path.join(temp, 'entry.mjs');
await build({ stdin: { contents: "export {SalesProposalForm} from './proposal-form.tsx';export {SalesProposalSession} from '../../../current-form/sales-proposal.ts';export {createCurrentFormHttpReader} from '../../../current-form/http-reader.ts';export {SalesProposalForm as SourceSalesProposalForm} from '../../../current-form/sales-proposal-form.tsx';export {ReadScope} from '../../../loading/read-scope.ts';export {LatestQuery} from '../../../loading/latest-query.ts';export {TransfersList,newTransferListViewState,checkedWarehouseSelection} from './transfers-list.tsx';export {SourceMulti} from './source-controls.tsx';export {ChangeOwnPasswordDialogView} from '../common/account-change-dialog.tsx';", resolveDir: here, loader: 'tsx' }, outfile: out, bundle: true, platform: 'node', format: 'esm', jsx: 'automatic', external: ['react', 'react-dom', 'react-dom/*'], banner: { js: "import{createRequire}from'node:module';const require=createRequire(import.meta.url);" }, plugins: [{ name: 'css-only-no-control-substitutes', setup(b) { b.onResolve({ filter: /\.css(?:\?inline)?$/ }, a => ({ path: a.path, namespace: 'css' })); b.onLoad({ filter: /.*/, namespace: 'css' }, () => ({ loader: 'js', contents: 'export default "";' })); } }] });
const api = await import(pathToFileURL(out).href), host = document.getElementById('root');
let root = null;
const settle = async () => { for (let n = 0; n < 2; n++)
    await act(async () => { await new Promise(r => setTimeout(r, 15)); }); };
const mount = async (Component, props) => { if (root)
    await act(async () => root.unmount()); root = createRoot(host); await act(async () => root.render(h(Component, props))); await settle(); };
const deep = (selector, node = document) => [...node.querySelectorAll(selector), ...[...node.querySelectorAll('*')].flatMap(n => n.shadowRoot ? deep(selector, n.shadowRoot) : [])];
const id = n => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const hall = { id: id(1), name: 'SYNTHETIC HALL', code: null, hallId: null, hallName: null, paymentMethodId: null, paymentMethodName: null };
const scope = () => new api.ReadScope({ accountId: id(90), sessionRevision: 'test', permissionRevision: 'test' }, 'acceptance-controls', null, () => { });
const reader = { readSalesReferences: async (q) => ({ page: 1, pageSize: 20, exactTotal: q.kind === 'hall' ? 1n : 0n, items: q.kind === 'hall' ? [hall] : [] }), readProducts: async () => ({ page: 1, pageSize: 20, exactTotal: 0n, items: [] }), readProductSkus: async () => ({ page: 1, pageSize: 20, exactTotal: 0n, items: [] }) };
const form = async () => { const s = scope(), session = new api.SalesProposalSession(s, reader); await mount(api.SalesProposalForm, { scope: s, session, productReader: {}, denied(e) { throw e; }, busy: false, actions: null }); return { s, session }; };
test('C12 empty quantity is blank/disabled while underlying incoming/outgoing defaults remain -1/1', async () => { const v = await form(); try {
    assert.equal(host.querySelector('input[aria-label="本行数量"]').value, '');
    assert.equal(host.querySelector('input[aria-label="本行数量"]').disabled, true);
    assert.equal(v.session.getSnapshot().entries.OUT[0].quantity, '1');
    assert.equal(v.session.getSnapshot().entries.IN[0].quantity, '-1');
    assert.equal(v.session.getSnapshot().draft.lines.length, 0);
}
finally {
    await act(async () => v.s.dispose());
} });
test('C12 initial receipt is locally editable0.00 before hall, without inventing a settlement', async () => { const v = await form(); try {
    const input = host.querySelector('input[aria-label="第1笔收款金额"]');
    assert.equal(input.value, '0.00');
    assert.equal(input.disabled, false);
    assert.equal(v.session.getSnapshot().draft.settlements.length, 0);
    assert.equal(v.session.saveProposal(null), null);
    assert.equal(v.session.canScan, false);
}
finally {
    await act(async () => v.s.dispose());
} });
test('C12 pre-hall amount is local intent only and every save prerequisite remains enforced', async () => { const s = scope(), session = new api.SalesProposalSession(s, reader); try {
    assert.equal(session.updateSignedSettlement(null, '12.34'), true);
    const row = session.getSnapshot().draft.settlements[0];
    assert.equal(row.amount, '12.34');
    assert.equal(row.method, null);
    assert.equal(row.account, null);
    assert.equal(session.getSnapshot().draft.hall, null);
    assert.equal(session.saveProposal(null), null);
    await act(async () => assert.equal(session.addSettlement(), false, 'additional rows still require hall'));
    await session.openPaymentPicker(row.key, 'paymentMethod');
    assert.equal(session.getSnapshot().picker?.kind, 'paymentMethod', 'shared method is selectable before hall');
    session.closePicker();
    await session.openPaymentPicker(row.key, 'paymentAccount');
    assert.equal(session.getSnapshot().picker, null, 'account picker still requires hall and method');
    await session.openPicker('hall');
    assert.equal(await session.select(hall.id), true);
    assert.equal(session.getSnapshot().draft.settlements[0].amount, '12.34');
    assert.equal(session.saveProposal(null), null, 'hall alone cannot authorize unknown method/account, missing SKU or unbalanced payment');
}
finally {
    s.dispose();
} });
const emptyResult = q => ({ page: q.page, pageSize: q.pageSize, exactTotal: '0', items: [], historyCoverage: 'NOT_PUBLISHED', totals: { totalQuantity: '0' } });
const listHarness = async (references) => { const s = scope(), requests = [], list = new api.LatestQuery({ scope: s, execute: async (r) => { requests.push(r.parameters); return emptyResult(r.parameters); } }), categoryDetails = new api.LatestQuery({ scope: s, execute: async () => { throw Error('unexpected category read'); } }), view = api.newTransferListViewState(), warehouse = { id: id(2), name: 'SYNTHETIC W', hallId: hall.id, hallName: hall.name, enabled: true, hallEnabled: true }; const session = { scope: s, list, categoryDetails, references: references ?? { readWarehouses: async () => ({ page: 1, pageSize: 20, exactTotal: '1', items: [warehouse] }) } }; await mount(api.TransfersList, { session, view, canCreate: false, open() { }, denied(e) { throw e; } }); return { s, list, categoryDetails, requests }; };
test('C12 empty transfer footer explicitly exposes disabled page1/1 without invalid1–0 arithmetic', async () => { const v = await listHarness(); try {
    const nav = host.querySelector('nav[aria-label="调拨单列表分页"], [role="navigation"][aria-label="调拨单列表分页"]');
    assert.ok(nav, 'original transfer consumes explicit document pager');
    for (const label of ['上一页', '下一页', '第1页'])
        assert.equal(nav.querySelector(`[aria-label="${label}"]`).disabled, true, label);
    assert.match(nav.textContent, /第 1 \/ 1 页/);
    assert.doesNotMatch(host.textContent, /当前第 1–0/);
    assert.match(host.textContent, /当前第 0–0/);
}
finally {
    await act(async () => { v.list.dispose(); v.categoryDetails.dispose(); v.s.dispose(); });
} });
test('C12 transfer RESET restores both actual original warehouse All tags after removing one', async () => {
    const v = await listHarness();
    try {
        const from = deep('[aria-label="调出仓库，多选"]')[0];
        assert.ok(from); // Arco retains a removed tag during its CSS exit transition; that node is not a selected tag.
        const currentTag = () => from.querySelector('.arco-tag:not(.zoomIn-exit)');
        assert.match(currentTag().textContent, /全部仓库/);
        const remove = currentTag().querySelector('.arco-tag-close-btn');
        assert.ok(remove, 'real Arco original tag close');
        await act(async () => remove.dispatchEvent(new MouseEvent('click', { bubbles: true })));
        await settle();
        assert.equal(currentTag(), null, 'original All tag was actually removed; exit clone is not a selection');
        await act(async () => host.querySelector('form').dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })));
        await settle();
        const reset = [...host.querySelectorAll('button')].find(n => n.textContent === '重置');
        await act(async () => reset.click());
        await settle();
        for (const label of ['调出仓库，多选', '调入仓库，多选'])
            assert.match(deep(`[aria-label="${label}"]`)[0].querySelector('.arco-tag:not(.zoomIn-exit)')?.textContent ?? '', /全部仓库/, label);
        assert.deepEqual(v.requests.at(-1).filter.fromWarehouseIds, []);
        assert.deepEqual(v.requests.at(-1).filter.toWarehouseIds, []);
    }
    finally {
        await act(async () => { v.list.dispose(); v.categoryDetails.dispose(); v.s.dispose(); });
    }
});
test('C12 own-password uses existing shared Arco input carrier for all3 fields (native focus styling remains browser scope)', async () => { await mount(api.ChangeOwnPasswordDialogView, { visible: true, submitting: false, fields: { currentPassword: '', newPassword: '', confirmation: '' }, errors: {}, onCancel() { }, onSubmit() { assert.fail('no password submit'); }, onFieldChange() { }, onAfterOpen() { } }); const inputs = [...document.querySelectorAll('input[data-account-password]')]; assert.equal(inputs.length, 3); for (const input of inputs) {
    assert.ok(input.closest('.iw-arco-input'), 'missing existing scoped inner-input CSS carrier for ' + input.dataset.accountPassword);
    assert.equal(input.type, 'password');
    assert.equal(input.value, '');
    assert.equal(input.disabled, false);
} });
test('C12 amount input edits signed intent before hall; placeholders/disabled scoped pickers and busy remain correct', async () => { const v = await form(); try {
    const input = host.querySelector('input[aria-label="第1笔收款金额"]');
    await act(async () => { Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, '-5.25'); input.dispatchEvent(new Event('input', { bubbles: true })); });
    assert.equal(v.session.getSnapshot().draft.settlements[0].direction, 'REFUND');
    assert.equal(v.session.getSnapshot().draft.settlements[0].amount, '5.25');
    assert.equal(v.session.saveProposal(null), null);
    const method = deep('[aria-label="第1笔支付方式"]')[0], account = deep('[aria-label="第1笔资金账户"]')[0];
    assert.equal(method.querySelector('input').placeholder, '支付方式');
    assert.equal(account.querySelector('input').placeholder, '资金账户');
    assert.equal(method.getAttribute('aria-disabled'), 'false', 'shared method is editable before hall');
    assert.equal(account.getAttribute('aria-disabled'), 'true', 'account remains hall-and-method scoped');
    const mode = deep('[aria-label="业务类型"]')[0];
    assert.equal(mode.querySelector('input').placeholder, '请选择');
    await act(async () => root.render(h(api.SalesProposalForm, { scope: v.s, session: v.session, productReader: {}, denied(e) { throw e; }, busy: true, actions: null })));
    assert.equal(host.querySelector('input[aria-label="第1笔收款金额"]').disabled, true);
    assert.equal(deep('[aria-label="第1笔支付方式"]')[0].getAttribute('aria-disabled'), 'true', 'busy still disables shared method');
    assert.equal(deep('[aria-label="第1笔资金账户"]')[0].getAttribute('aria-disabled'), 'true');
}
finally {
    await act(async () => v.s.dispose());
} });
test('C12 selected product still shows original OUT1/IN-1 defaults; inline entry and invalid SKU SAVE remain', async () => { const s = scope(), product = { id: id(4), code: 'SYNTHETIC-P', name: 'SYNTHETIC product', retailPrice: '10.00', minimumPriceAvailability: 'UNAVAILABLE', sizeGroupId: id(5) }, session = new api.SalesProposalSession(s, { ...reader, readProducts: async () => ({ page: 1, pageSize: 20, exactTotal: 1n, items: [product] }) }); try {
    await session.openPicker('hall');
    await session.select(hall.id);
    let key = session.getSnapshot().entries.OUT[0].key;
    await session.openEntryPicker('OUT', 'product', key);
    assert.equal(await session.select(product.id), true);
    await mount(api.SalesProposalForm, { scope: s, session, productReader: {}, denied(e) { throw e; }, busy: false, actions: null });
    let input = host.querySelector(`tr[data-entry-row="${key}"] input[aria-label="本行数量"]`);
    assert.equal(input.value, '1');
    assert.equal(input.disabled, false);
    assert.equal(session.saveProposal(null), null, 'product alone is not a complete actual SKU');
    assert.equal([...host.querySelectorAll('button')].some(n => n.textContent.includes('扫码')), false, 'sales has no independent scan workspace');
    await act(async () => { assert.equal(session.setBusinessMode('RETURN_EXCHANGE'), true); });
    const entry = session.getSnapshot().entries.IN.find(e => e.product);
    input = host.querySelector(`tr[data-entry-row="${entry.key}"] input[aria-label="本行数量"]`);
    assert.equal(input.value, '-1');
    assert.equal(session.saveProposal(null), null);
}
finally {
    await act(async () => s.dispose());
} });
test('C12 parent reset retires actual pending SourceMulti success/rejection and still accepts a new choice', async (t) => { for (const outcome of ['success', 'rejection'])
    await t.test(outcome, async () => { let resolveAll, rejectAll, reads = 0; const changed = [], failures = [], items = [{ id: id(7), label: 'SYNTHETIC W1' }, { id: id(8), label: 'SYNTHETIC W2' }]; const props = { resetKey: 0, label: '仓库', allLabel: '全部仓库', selected: [], items, search() { }, change: value => changed.push(value), failure: e => failures.push(e), loadAll: () => { reads++; return reads === 1 ? new Promise((resolve, reject) => { resolveAll = resolve; rejectAll = reject; }) : Promise.resolve(items); } }; await mount(api.SourceMulti, props); const uncheck = async (label) => { const control = deep('[aria-label="仓库，多选"]')[0]; await act(async () => { control.querySelector('input').dispatchEvent(new MouseEvent('mousedown', { bubbles: true })); control.querySelector('input').click(); }); await settle(); const node = deep('.arco-tree-node').find(n => n.textContent.includes(label)); assert.ok(node, 'actual Arco tree node'); const check = node.querySelector('input[type="checkbox"]'); assert.ok(check); assert.equal(check.checked, true); await act(async () => check.click()); await settle(); }; await uncheck('SYNTHETIC W1'); assert.equal(reads, 1); await act(async () => root.render(h(api.SourceMulti, { ...props, resetKey: 1 }))); await settle(); await act(async () => outcome === 'success' ? resolveAll(items) : rejectAll(new Error('late original full-range failure'))); await settle(); assert.deepEqual(changed, [], 'old result must not change reset selection'); assert.deepEqual(failures, [], 'old failure must not invalidate new state'); const current = deep('[aria-label="仓库，多选"]')[0]; assert.match(current.querySelector('.arco-tag:not(.zoomIn-exit)').textContent, /全部仓库/); assert.equal(current.getAttribute('aria-disabled'), 'false'); assert.equal(deep('[role="alert"]').some(n => n.textContent.includes('完整筛选项')), false); await uncheck('SYNTHETIC W2'); assert.equal(reads, 2); assert.deepEqual(changed.map(rows => rows.map(row => row.id)), [[id(7)]], 'new legitimate full selection still works after reset'); }); });
test('C12 warehouse All-minus-one retains full original21-row scope across2candidate pages', async () => { const warehouses = Array.from({ length: 21 }, (_, i) => ({ id: id(200 + i), name: 'SYNTHETIC W' + String(i + 1).padStart(2, '0'), hallId: hall.id, hallName: hall.name, enabled: true, hallEnabled: true })), reads = []; const v = await listHarness({ readWarehouses: async (read) => { reads.push(read.parameters); return { page: read.parameters.page, pageSize: 20, exactTotal: '21', items: warehouses.slice((read.parameters.page - 1) * 20, read.parameters.page * 20) }; } }); try {
    const control = deep('[aria-label="调出仓库，多选"]')[0];
    await act(async () => { control.querySelector('input').dispatchEvent(new MouseEvent('mousedown', { bubbles: true })); control.querySelector('input').click(); });
    await settle();
    const node = deep('.arco-tree-node').find(n => n.textContent.includes('SYNTHETIC W01'));
    assert.ok(node, 'first original candidate loaded');
    const check = node.querySelector('input[type="checkbox"]');
    assert.equal(check.checked, true);
    await act(async () => check.click());
    await settle();
    assert.ok(reads.some(q => q.page === 2), 'original full-range pagination actually read page2');
    await act(async () => host.querySelector('form').dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })));
    await settle();
    const from = v.requests.at(-1).filter.fromWarehouseIds;
    assert.deepEqual([...from].sort(), warehouses.slice(1).map(w => w.id).sort(), 'must retain page2 actual warehouse; never silently narrow to loaded page1');
}
finally {
    await act(async () => { v.list.dispose(); v.categoryDetails.dispose(); v.s.dispose(); });
} });
test('C12 original warehouse full-range scope aborts on reset or unmount and discards late page2', async (t) => { for (const action of ['reset', 'unmount'])
    await t.test(action, async () => { const warehouses = Array.from({ length: 21 }, (_, i) => ({ id: id(300 + i), name: 'SYNTHETIC R' + String(i + 1).padStart(2, '0'), hallId: hall.id, hallName: hall.name, enabled: true, hallEnabled: true })); let finishPage2, fullSignal; const v = await listHarness({ readWarehouses: async (read) => { if (read.parameters.page === 2) {
            fullSignal = read.signal;
            return new Promise(resolve => { finishPage2 = () => resolve({ page: 2, pageSize: 20, exactTotal: '21', items: warehouses.slice(20) }); });
        } return { page: 1, pageSize: 20, exactTotal: '21', items: warehouses.slice(0, 20) }; } }); try {
        const control = deep('[aria-label="调出仓库，多选"]')[0];
        await act(async () => { control.querySelector('input').dispatchEvent(new MouseEvent('mousedown', { bubbles: true })); control.querySelector('input').click(); });
        await settle();
        const check = deep('.arco-tree-node').find(n => n.textContent.includes('SYNTHETIC R01')).querySelector('input[type="checkbox"]');
        await act(async () => check.click());
        await settle();
        assert.equal(typeof finishPage2, 'function', 'original full-range read reaches deferred page2');
        assert.equal(fullSignal.aborted, false);
        await act(async () => { if (action === 'reset')
            [...host.querySelectorAll('button')].find(n => n.textContent === '重置').click();
        else {
            root.unmount();
            root = null;
        } });
        await settle();
        assert.equal(fullSignal.aborted, true, 'only retiring owner scope aborts this full read');
        await act(async () => finishPage2());
        await settle();
        if (action === 'reset') {
            assert.deepEqual(v.requests.at(-1).filter.fromWarehouseIds, []);
            const current = deep('[aria-label="调出仓库，多选"]')[0];
            assert.match(current.querySelector('.arco-tag:not(.zoomIn-exit)').textContent, /全部仓库/);
            assert.equal(deep('[role="alert"]').some(n => n.textContent.includes('完整筛选项')), false);
        }
        else
            assert.equal(host.childElementCount, 0, 'late result never remounts discarded route');
    }
    finally {
        await act(async () => { v.list.dispose(); v.categoryDetails.dispose(); v.s.dispose(); });
    } }); });
test('C12 warehouse projection keeps actual facts and rejects missing or duplicate identities intact', () => { const known = [{ id: id(1), name: 'ACTUAL SOURCE', hallId: hall.id, hallName: hall.name, enabled: true, hallEnabled: true }]; assert.equal(api.checkedWarehouseSelection([{ id: id(1), label: 'NOT AN AUTHORITATIVE NAME' }], known)[0], known[0]); assert.throws(() => api.checkedWarehouseSelection([{ id: id(999) }], known), /完整仓库筛选项/); assert.throws(() => api.checkedWarehouseSelection([{ id: id(1) }, { id: id(1) }], known), /完整仓库筛选项/); });
test('C12 invalid amount text, first-hall selection, hall-change confirmation and disposal do not relax native validation', async () => { for (const raw of ['', '-', '0.', '-0.', '1.230', '-5.25']) {
    const s = scope(), otherHall = { ...hall, id: id(20), hallId: id(20), name: 'SYNTHETIC OTHER' }, session = new api.SalesProposalSession(s, { ...reader, readSalesReferences: async (q) => ({ page: 1, pageSize: 20, exactTotal: 2n, items: q.kind === 'hall' ? [hall, otherHall] : [] }) });
    try {
        assert.equal(session.updateSignedSettlement(null, raw), true);
        const original = session.getSnapshot().draft.settlements[0];
        assert.equal(original.amount, raw.startsWith('-') ? raw.slice(1) : raw);
        assert.equal(original.direction, raw.startsWith('-') ? 'REFUND' : 'RECEIVE');
        assert.equal(session.saveProposal(null), null);
        await session.openPicker('hall');
        assert.equal(await session.select(hall.id), true);
        assert.equal(session.getSnapshot().draft.settlements[0].amount, original.amount);
        await session.openPicker('hall');
        const before = session.getSnapshot().draft;
        assert.equal(session.hallChangeRequiresReset(otherHall.id), true);
        assert.equal(await session.select(otherHall.id), false);
        assert.equal(session.getSnapshot().draft, before);
        const confirm = session.prepareHallChange(otherHall.id);
        assert.ok(confirm);
        assert.equal(confirm(), true);
        assert.equal(session.getSnapshot().draft.hall.id, otherHall.id);
        assert.deepEqual(session.getSnapshot().draft.settlements, []);
        s.dispose();
        const disposed = session.getSnapshot();
        assert.equal(session.updateSignedSettlement(null, '99'), false);
        assert.equal(session.getSnapshot(), disposed);
    }
    finally {
        s.dispose();
    }
} });
test('C12 empty transfer document pager cannot dispatch a request', async () => { const v = await listHarness(); try {
    const nav = host.querySelector('[role="navigation"]'), count = v.requests.length;
    for (const b of nav.querySelectorAll('button'))
        await act(async () => b.click());
    await settle();
    assert.equal(v.requests.length, count);
}
finally {
    await act(async () => { v.list.dispose(); v.categoryDetails.dispose(); v.s.dispose(); });
} });
test('C12 password error and disabled states remain Arco-owned with scoped error border only', async () => { await mount(api.ChangeOwnPasswordDialogView, { visible: true, submitting: true, fields: { currentPassword: '', newPassword: '', confirmation: '' }, errors: { currentPassword: 'empty current', newPassword: 'empty new', confirmation: 'empty confirmation' }, onCancel() { }, onSubmit() { assert.fail('no submit'); }, onFieldChange() { }, onAfterOpen() { } }); const inputs = [...document.querySelectorAll('input[data-account-password]')]; assert.equal(inputs.length, 3); for (const input of inputs) {
    assert.equal(input.disabled, true);
    assert.equal(input.getAttribute('aria-invalid'), 'true');
    assert.ok(input.closest('.arco-input-inner-wrapper-error'));
    assert.equal(input.value, '');
} const css = await readFile(path.join(here, '../common/account-password.css'), 'utf8'); assert.match(css, /\.account-password-modal\.iw-arco-controls \.account-password-field \.iw-arco-input\.arco-input-group-wrapper \.arco-input-inner-wrapper-error\{border-color:rgb\(var\(--danger-6\)\)\}/); });
test('NEW isolated DOM: both actual forms select shared method before hall, account waits, HTTP 401/403 retires scope', async () => {
    const reference = (n, name, more = {}) => ({ id: id(n), name, code: null, hallId: null, hallName: null, paymentMethodId: null, paymentMethodName: null, ...more });
    const cash = reference(31, 'SYNTHETIC CASH'), nativeHall = reference(32, 'SYNTHETIC HALL', { hallId: id(32), hallName: 'SYNTHETIC HALL' }), account = reference(33, 'SYNTHETIC ACCOUNT', { paymentMethodId: cash.id, paymentMethodName: cash.name });
    const open = async (label, replica) => { const control = deep('[aria-label="' + label + '"]')[0]; assert.ok(control, label); assert.equal(control.getAttribute('aria-disabled'), 'false'); await act(async () => { if (replica) {
        const input = control.querySelector('input');
        input.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
        input.click();
    }
    else
        control.click(); }); await settle(); };
    const choose = async (text) => { const option = deep('.arco-select-option,[role=option]').find(x => x.textContent.trim() === text); assert.ok(option, text); await act(async () => option.click()); await settle(); };
    for (const replica of [true, false])
        for (const deniedStatus of [401, 403]) {
            const s = scope(), calls = [], methodLabel = replica ? '第1笔支付方式' : '付款方式 1', accountLabel = replica ? '第1笔资金账户' : '资金账户 1', hallLabel = replica ? '营业厅' : '选择营业厅';
            let denied = false, access = 0;
            const wire = api.createCurrentFormHttpReader({ origin: 'https://synthetic-prehall.invalid', basePath: '/api', fetch: async (url, init) => {
                    assert.equal(url, 'https://synthetic-prehall.invalid/api/current-form/sales-references/query');
                    const q = JSON.parse(init.body);
                    calls.push(q);
                    if (denied)
                        return Response.json({ error: { code: deniedStatus === 401 ? 'UNAUTHENTICATED' : 'FORBIDDEN', message: 'SYNTHETIC' } }, { status: deniedStatus });
                    assert.ok(['paymentMethod', 'hall', 'paymentAccount'].includes(q.kind));
                    const items = q.kind === 'paymentMethod' ? [cash] : q.kind === 'hall' ? [nativeHall] : [account];
                    return Response.json({ page: q.page, pageSize: 20, exactTotal: '1', items, ...(q.kind === 'paymentAccount' ? { recommendationAvailability: 'UNAVAILABLE' } : {}) });
                } });
            const session = new api.SalesProposalSession(s, wire, () => { access++; });
            try {
                await mount(replica ? api.SalesProposalForm : api.SourceSalesProposalForm, replica ? { scope: s, session, productReader: {}, denied() { assert.fail('unexpected outer denial'); }, busy: false, actions: null } : { scope: s, session, close() { assert.fail('unexpected close'); } });
                assert.equal(calls.length, 0);
                assert.equal(deep('[aria-label="' + accountLabel + '"]')[0].getAttribute('aria-disabled'), 'true');
                await open(methodLabel, replica);
                assert.deepEqual(calls[0], { kind: 'paymentMethod', hallId: null, search: '', page: 1, pageSize: 20 });
                await choose(cash.name);
                assert.equal(session.getSnapshot().draft.settlements[0].method.id, cash.id);
                const enterAmount = async () => { const amount = host.querySelector('input[aria-label="第1笔收款金额"]'); assert.equal(amount.disabled, false, 'never simulate input through a disabled control'); await act(async () => { Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(amount, '12.34'); amount.dispatchEvent(new Event('input', { bubbles: true })); }); await settle(); };
                assert.equal(host.querySelector('input[aria-label="第1笔收款金额"]').disabled, false, 'both forms accept local amount intent before hall');
                await enterAmount();
                assert.equal(session.getSnapshot().draft.hall, null);
                assert.equal(session.getSnapshot().draft.settlements[0].account, null);
                await act(async () => assert.equal(session.addSettlement(), false, 'additional rows still require hall'));
                assert.equal(deep('[aria-label="' + accountLabel + '"]')[0].getAttribute('aria-disabled'), 'true');
                assert.equal(calls.length, 1);
                await act(async () => assert.equal(session.saveProposal(null), null));
                await open(hallLabel, replica);
                await choose(nativeHall.name);
                assert.equal(session.getSnapshot().draft.settlements[0].method.id, cash.id);
                assert.equal(session.getSnapshot().draft.settlements[0].amount, '12.34', 'both forms preserve actual prehall amount input');
                await open(accountLabel, replica);
                assert.deepEqual(calls.at(-1), { kind: 'paymentAccount', hallId: nativeHall.id, paymentMethodId: cash.id, search: '', page: 1, pageSize: 20 });
                await choose(account.name);
                assert.equal(session.getSnapshot().draft.settlements[0].account.id, account.id);
                await act(async () => assert.equal(session.saveProposal(null), null, 'no fabricated customer/warehouse/SKU or save authority'));
                denied = true;
                await open(methodLabel, replica);
                assert.equal(s.active, false);
                assert.equal(session.getSnapshot().disposed, true);
                assert.equal(access, 1);
                assert.deepEqual(session.getSnapshot().draft.settlements, []);
            }
            finally {
                await act(async () => s.dispose());
            }
        }
});
test('NEW Source amount before method is signed local intent only; account/add/save and disposed edits remain guarded', async () => {
    const s = scope(), calls = [];
    const noRead = async (kind, q) => { calls.push({ kind, q }); assert.fail('local amount must not read ' + kind); };
    const session = new api.SalesProposalSession(s, { readSalesReferences: q => noRead('references', q), readProducts: q => noRead('products', q), readProductSkus: q => noRead('skus', q) });
    try {
        await mount(api.SourceSalesProposalForm, { scope: s, session, close() { assert.fail('no close'); } });
        const input = host.querySelector('input[aria-label="第1笔收款金额"]');
        assert.equal(input.disabled, false);
        assert.equal(input.value, '0.00');
        assert.equal(session.getSnapshot().draft.settlements.length, 0);
        const enter = async (value) => { assert.equal(input.disabled, false); await act(async () => { Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, value); input.dispatchEvent(new Event('input', { bubbles: true })); }); };
        await enter('-5.25');
        let row = session.getSnapshot().draft.settlements[0];
        assert.equal(row.direction, 'REFUND');
        assert.equal(row.amount, '5.25');
        assert.equal(row.method, null);
        assert.equal(row.account, null);
        assert.equal(session.getSnapshot().draft.hall, null);
        assert.equal(deep('[aria-label="资金账户 1"]')[0].getAttribute('aria-disabled'), 'true');
        assert.equal(host.querySelector('[data-rf-add]').disabled, true);
        await act(async () => { await session.openPaymentPicker(row.key, 'paymentAccount'); assert.equal(session.addSettlement(), false); assert.equal(session.saveProposal(null), null); });
        assert.equal(session.getSnapshot().picker, null);
        assert.deepEqual(calls, [], 'typing must not fetch or submit');
        await enter('not-money');
        assert.equal(session.getSnapshot().draft.settlements[0].amount, 'not-money');
        await act(async () => assert.equal(session.saveProposal(null), null));
        assert.deepEqual(calls, []);
        await act(async () => s.dispose());
        assert.equal(session.updateSignedSettlement(row.key, '99.00'), false);
        assert.equal(session.saveProposal(null), null);
        assert.deepEqual(session.getSnapshot().draft.settlements, []);
    }
    finally {
        await act(async () => s.dispose());
    }
});
test('NEW Source Escape focus is local: restores input, never steals user focus, never revives unmounted or cancelled requests', async () => {
    for (const action of ['restore', 'move-focus', 'unmount', 'dispose']) {
        const s = scope();
        let release, signal;
        const gate = new Promise(resolve => { release = resolve; });
        const session = new api.SalesProposalSession(s, { ...reader, readSalesReferences: async (q, abortSignal) => { signal = abortSignal; await gate; return { page: 1, pageSize: 20, exactTotal: 1n, items: [hall] }; } });
        const outside = document.createElement('button');
        outside.textContent = 'SYN outside focus';
        document.body.append(outside);
        try {
            await mount(api.SourceSalesProposalForm, { scope: s, session, close() { assert.fail('no close'); } });
            const trigger = host.querySelector('[role=combobox][aria-label="选择营业厅"]'), input = trigger.querySelector('input');
            await act(async () => trigger.click());
            await settle();
            assert.equal(trigger.getAttribute('aria-expanded'), 'true');
            assert.equal(document.activeElement, input);
            // IME Escape must not dismiss this owner.
            await act(async () => input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', isComposing: true, bubbles: true, cancelable: true })));
            assert.equal(trigger.getAttribute('aria-expanded'), 'true');
            await act(async () => {
                input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
                if (action === 'move-focus')
                    outside.focus();
                if (action === 'unmount') {
                    root.unmount();
                    root = null;
                }
                if (action === 'dispose')
                    s.dispose();
            });
            await settle();
            if (action === 'restore')
                assert.equal(document.activeElement, input, 'closed original input regains focus');
            if (action === 'move-focus')
                assert.equal(document.activeElement, outside, 'user focus wins over queued restoration');
            if (action === 'unmount')
                assert.equal(input.isConnected, false);
            if (action === 'dispose')
                assert.equal(session.getSnapshot().disposed, true);
            assert.equal(session.getSnapshot().picker, null);
            assert.equal(session.getSnapshot().draft.hall, null);
            assert.equal(signal.aborted, true, 'Escape aborts actual scoped candidate request');
            const activeAfterClose = document.activeElement;
            await act(async () => release());
            await settle();
            assert.equal(document.activeElement, activeAfterClose, 'late result cannot steal focus');
            assert.equal(session.getSnapshot().picker, null);
            assert.equal(session.getSnapshot().draft.hall, null);
            if (action === 'restore' || action === 'move-focus')
                assert.equal(host.querySelector('[role=combobox][aria-label="选择营业厅"]').getAttribute('aria-expanded'), 'false');
            else
                assert.equal(host.querySelector('[role=combobox][aria-label="选择营业厅"]'), null);
        }
        finally {
            await act(async () => s.dispose());
            outside.remove();
        }
    }
});
test('NEW Source retry focus never steals user focus or survives unmount/disposal/late response', async () => {
    for (const action of ['restore', 'move-focus', 'unmount', 'dispose']) {
        const s = scope();
        let count = 0, release;
        const gate = new Promise(resolve => { release = resolve; });
        const wire = api.createCurrentFormHttpReader({ origin: 'https://synthetic-retry.invalid', basePath: '/api', fetch: async (url, init) => { assert.equal(url, 'https://synthetic-retry.invalid/api/current-form/sales-references/query'); assert.equal(JSON.parse(init.body).kind, 'hall'); if (++count === 1)
                return Response.json({ error: { code: 'SERVICE_UNAVAILABLE', message: 'SYNTHETIC' } }, { status: 503 }); await gate; return Response.json({ page: 1, pageSize: 20, exactTotal: '1', items: [hall] }); } });
        const session = new api.SalesProposalSession(s, wire), outside = document.createElement('button');
        outside.textContent = 'SYN retry outside';
        document.body.append(outside);
        try {
            await mount(api.SourceSalesProposalForm, { scope: s, session, close() { assert.fail('no close'); } });
            const trigger = host.querySelector('[role=combobox][aria-label="选择营业厅"]'), input = trigger.querySelector('input');
            await act(async () => trigger.click());
            await settle();
            const retry = [...trigger.closest('.ui-single-host').querySelectorAll('button')].find(el => el.textContent === '重试');
            assert.ok(retry);
            retry.focus();
            await act(async () => { retry.click(); if (action === 'move-focus')
                outside.focus(); if (action === 'unmount') {
                root.unmount();
                root = null;
            } if (action === 'dispose')
                s.dispose(); });
            await settle();
            assert.equal(retry.isConnected, false);
            if (action === 'restore')
                assert.equal(document.activeElement === input, true);
            if (action === 'move-focus')
                assert.equal(document.activeElement === outside, true);
            if (action === 'unmount')
                assert.equal(input.isConnected, false);
            if (action === 'dispose')
                assert.equal(session.getSnapshot().disposed, true);
            const active = document.activeElement;
            await act(async () => release());
            await settle();
            assert.equal(document.activeElement === active, true, 'late retry does not change focus');
            assert.equal(session.getSnapshot().draft.hall, null);
        }
        finally {
            await act(async () => s.dispose());
            outside.remove();
        }
    }
});
test('NEW Source pending retry restoration is retired when a newer picker snapshot replaces it', async () => {
    const s = scope();
    let count = 0, release;
    const gate = new Promise(resolve => { release = resolve; });
    const wire = api.createCurrentFormHttpReader({ origin: 'https://synthetic-newer.invalid', basePath: '/api', fetch: async (url, init) => { assert.equal(url, 'https://synthetic-newer.invalid/api/current-form/sales-references/query'); const q = JSON.parse(init.body); if (q.kind === 'paymentMethod')
            return Response.json({ page: 1, pageSize: 20, exactTotal: '0', items: [] }); assert.equal(q.kind, 'hall'); if (++count === 1)
            return Response.json({ error: { code: 'SERVICE_UNAVAILABLE', message: 'SYNTHETIC' } }, { status: 503 }); await gate; return Response.json({ page: 1, pageSize: 20, exactTotal: '1', items: [hall] }); } });
    const session = new api.SalesProposalSession(s, wire);
    try {
        await mount(api.SourceSalesProposalForm, { scope: s, session, close() { assert.fail('no close'); } });
        const trigger = host.querySelector('[role=combobox][aria-label="选择营业厅"]'), input = trigger.querySelector('input');
        await act(async () => trigger.click());
        await settle();
        const retry = [...trigger.closest('.ui-single-host').querySelectorAll('button')].find(el => el.textContent === '重试');
        assert.ok(retry);
        await act(async () => retry.focus());
        await act(async () => { retry.click(); void session.openPaymentPicker(null, 'paymentMethod'); });
        await settle();
        assert.equal(session.getSnapshot().picker.kind, 'paymentMethod');
        assert.equal(document.activeElement === input, false, 'old retry must not restore after newer state');
        const active = document.activeElement;
        await act(async () => release());
        await settle();
        assert.equal(session.getSnapshot().picker.kind, 'paymentMethod');
        assert.equal(document.activeElement === active, true);
        assert.equal(session.getSnapshot().draft.hall, null);
    }
    finally {
        await act(async () => s.dispose());
    }
});
test.after(async () => { if (root)
    await act(async () => root.unmount()); dom.window.close(); await rm(temp, { recursive: true, force: true }); });

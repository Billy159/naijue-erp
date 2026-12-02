const shadowAll = (selector, root = document) => [...root.querySelectorAll(selector), ...[...root.querySelectorAll('*')].flatMap(node => node.shadowRoot ? shadowAll(selector, node.shadowRoot) : [])];
const selectView = host => host?.querySelector('.arco-select-view') ?? (host?.shadowRoot?.querySelector('.arco-select-view')) ?? (host && shadowAll('.arco-select-view', host)[0]);
import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';
const source = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../../../..'), require = createRequire(path.join(source, 'package.json')), { build } = require('esbuild'), { JSDOM } = require('jsdom');
const dom = new JSDOM('<!doctype html><div id="page"></div>', { url: 'https://payments.synthetic.invalid', pretendToBeVisual: true });
for (const key of ['window', 'document', 'HTMLElement', 'HTMLIFrameElement', 'HTMLTextAreaElement', 'HTMLSelectElement', 'HTMLButtonElement', 'HTMLInputElement', 'Node', 'Event', 'MouseEvent', 'KeyboardEvent', 'Element', 'SVGElement', 'MutationObserver', 'ShadowRoot', 'getComputedStyle', 'requestAnimationFrame', 'cancelAnimationFrame'])
    Object.defineProperty(globalThis, key, { configurable: true, value: dom.window[key] });
Object.defineProperty(globalThis, 'navigator', { configurable: true, value: dom.window.navigator });
globalThis.IS_REACT_ACT_ENVIRONMENT = true;
dom.window.matchMedia = media => ({ media, matches: false, addListener() { }, removeListener() { }, addEventListener() { }, removeEventListener() { }, dispatchEvent() { return true; } });
const folder = await mkdtemp(path.join(tmpdir(), 'erp-payments-runtime-'));
const built = await build({ stdin: { contents: `export {act,createElement,StrictMode} from 'react';export {createRoot} from 'react-dom/client';export {PaymentsRuntime,hasPendingPaymentReadback} from './apps/web/src/app/runtime/settings/payments-page.tsx';export {ReadContext} from './apps/web/src/loading/read-scope.ts';export {createPaymentSettingsWorkspace} from './apps/web/src/payment-settings/controller.ts';export {PaymentClientError} from './apps/web/src/payment-settings/contracts.ts';`, resolveDir: source, loader: 'tsx' }, outfile: path.join(folder, 'entry.mjs'), bundle: true, metafile: true, platform: 'browser', format: 'esm', jsx: 'automatic', loader: { '.css': 'empty' }, plugins: [{ name: 'project-react', setup(api) { api.onResolve({ filter: /\.css(?:\?inline)?$/ }, args => ({ path: args.path, namespace: 'test-css' })); api.onLoad({ filter: /.*/, namespace: 'test-css' }, () => ({ contents: 'export default "";', loader: 'js' })); api.onResolve({ filter: /^(react|react-dom)(\/.*)?$/ }, args => ({ path: require.resolve(args.path), external: true })); } }], banner: { js: `import {createRequire} from 'node:module';const require=createRequire(${JSON.stringify(path.join(source, 'package.json'))});` }, logLevel: 'warning' });
assert.equal(Object.keys(built.metafile.inputs).some(file => /apps\/web\/src\/(application\/|payment-settings\/.*\.tsx)/.test(file)), false);
const { act, createElement: h, StrictMode, createRoot, PaymentsRuntime, hasPendingPaymentReadback, ReadContext, createPaymentSettingsWorkspace, PaymentClientError } = await import(pathToFileURL(path.join(folder, 'entry.mjs')).href), root = createRoot(document.getElementById('page')), uuid = n => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const methods = [{ kind: 'methods', id: uuid(1), name: '合成方式一', enabled: true, version: 2 }, { kind: 'methods', id: uuid(2), name: '合成方式二', enabled: true, version: 3 }], halls = Array.from({ length: 21 }, (_, i) => ({ id: uuid(20 + i), name: `合成厅${i + 1}` })), account = { kind: 'accounts', id: uuid(100), name: '合成资金账户', enabled: true, version: 4, paymentMethod: { id: methods[0].id, name: methods[0].name }, halls: [halls[0], halls[20]] };
let context, workspace, serial = 0, calls = [], directories = [], commands = [], receipts = [], keys = 0, detailReads = [], failReadback = false;
const settle = (ms = 25) => act(async () => { await new Promise(resolve => setTimeout(resolve, ms)); }), button = text => shadowAll('button').find(node => node.textContent.trim() === text), modal = () => document.querySelector('.bs-modal');
async function click(node) { assert.ok(node, 'click target'); await act(async () => node.click()); await settle(); }
async function input(node, value) { assert.ok(node); await act(async () => { Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(node, value); node.dispatchEvent(new Event('input', { bubbles: true })); }); await settle(); }
async function fresh() {
    await act(async () => root.render(null));
    context?.clear();
    context = new ReadContext({ accountId: 'SYNTHETIC', sessionRevision: String(++serial), permissionRevision: '1' });
    calls = [];
    directories = [];
    commands = [];
    receipts = [];
    keys = 0;
    detailReads = [];
    failReadback = false;
    const saved = { methods: null, accounts: null };
    workspace = createPaymentSettingsWorkspace({ scope: context.createScope('session'), newRequestKey: () => `payment-key-${++keys}`, writesEnabled: () => true, onAccessFailure() { }, client: { async execute(kind, command) { commands.push(command); throw new PaymentClientError('network', 'NETWORK_ERROR', 'uncertain'); }, async receipt(kind, original) { receipts.push(original); const result = { operationId: uuid(900), kind: kind === 'methods' ? 'PAYMENT_METHOD' : 'PAYMENT_ACCOUNT', targetId: original.action === 'CREATE' ? uuid(901) : original.id, version: original.action === 'CREATE' ? 1 : original.expectedVersion + 1 }; saved[kind] = { kind, id: result.targetId, name: original.values.name, enabled: original.values.enabled, version: result.version, ...(kind === 'accounts' ? { paymentMethod: methods.find(row => row.id === original.values.paymentMethodId), halls: halls.filter(row => original.values.hallIds.includes(row.id)) } : {}) }; return { requestKey: original.requestKey, action: original.action, status: 'COMMITTED', completedAt: '2026-10-25T00:00:00Z', result }; } } });
    const reader = { supportsPaymentMethodFilter: true, async readList(kind, read) { const q = read.parameters; calls.push({ kind, q }); const rows = [...(kind === 'methods' ? methods : [account]), ...(saved[kind] ? [saved[kind]] : [])].filter(row => row.name.includes(q.search) && (!q.paymentMethodId || row.paymentMethod?.id === q.paymentMethodId)); return { items: rows, total: rows.length, page: q.page, pageSize: q.pageSize }; }, async readDetail(kind, read) { detailReads.push({ kind, id: read.parameters.id }); if (failReadback)
            return saved[kind] ? { ...saved[kind], version: undefined } : null; return saved[kind]?.id === read.parameters.id ? saved[kind] : kind === 'methods' ? methods[0] : account; } };
    const directory = { async read(kind, q) { directories.push({ kind, q }); const rows = kind === 'halls' ? halls : methods; return { items: rows.slice((q.page - 1) * q.pageSize, q.page * q.pageSize).map(row => ({ id: row.id, name: row.name })), total: rows.length, page: q.page, pageSize: q.pageSize }; } };
    await act(async () => root.render(h(StrictMode, null, h(PaymentsRuntime, { scope: context.createScope('payment-route'), reader, directory, workspace, canPrepare: true, onAccessFailure() { } }))));
    await settle(60);
}
test('arrow navigation preserves the active payment read and selection until activation', async () => {
    await fresh();
    const list = document.querySelector('[role="tablist"]');
    const [methods, accounts] = list.querySelectorAll('[role="tab"]');
    assert.ok(list.getAttribute('aria-label'));
    for (const tab of [methods, accounts]) {
        const panel = document.getElementById(tab.getAttribute('aria-controls'));
        assert.equal(panel.getAttribute('aria-labelledby'), tab.id);
        assert.equal(panel.hidden, tab === accounts);
    }
    await act(async () => {
        methods.focus();
        methods.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true, cancelable: true }));
    });
    assert.equal(document.activeElement, accounts);
    assert.deepEqual([methods.tabIndex, accounts.tabIndex], [-1, 0]);
    assert.equal(methods.getAttribute('aria-selected'), 'true');
    assert.equal(calls.some(call => call.kind === 'accounts'), false);
    await click(accounts);
    const selected = document.querySelector('[role="tab"][aria-selected="true"]');
    assert.equal(document.activeElement, selected);
    assert.equal(selected.textContent, '资金账户');
    assert.equal(document.getElementById(selected.getAttribute('aria-controls')).hidden, false);
});
test('payment tabs and payment-method directory are lazy; method filter uses server query and total', async () => {
    await fresh();
    assert.equal(calls.every(call => call.kind === 'methods'), true);
    assert.equal(directories.length, 0);
    await click([...document.querySelectorAll('[role="tab"]')].find(node => node.textContent === '资金账户'));
    assert.equal(calls.at(-1).kind, 'accounts');
    assert.equal(directories.length, 0);
    await click(selectView(document.querySelector('.bs-filter .runtime-settings-select')));
    const count = calls.length;
    await click(shadowAll('.arco-select-option').find(node => node.textContent.trim() === '合成方式二'));
    assert.equal(calls.length, count);
    await click(button('查询'));
    assert.equal(calls.at(-1).q.paymentMethodId, methods[1].id);
    assert.match(document.body.textContent, /共 0 条/);
    await click(button('重置'));
    assert.equal(calls.at(-1).q.paymentMethodId, null);
    assert.match(document.body.textContent, /共 1 条/);
});
test('D01 account form hides halls; CREATE sends empty and EDIT preserves original halls through receipt/detail', async () => {
    await fresh();
    await click([...document.querySelectorAll('[role="tab"]')].find(node => node.textContent === '资金账户'));
    await click(button('新增资金账户'));
    await settle(60);
    assert.equal(modal().querySelector('[aria-label="适用营业厅"]'), null);
    await input(modal().querySelector('input[aria-label="账户名称"]'), '全厅新账户');
    await click(selectView(modal().querySelector('[role="group"][aria-label="所属收款方式"]')));
    await click(shadowAll('.arco-select-option').find(node => node.textContent.trim() === '合成方式一'));
    assert.equal(directories.some(row => row.kind === 'halls'), false);
    await click(button('保存'));
    const original = commands[0];
    assert.deepEqual(original.values.hallIds, []);
    await click(button('查结果'));
    await settle(60);
    assert.equal(receipts[0], original);
    assert.equal(workspace.getSnapshot().accounts, null);
    await click(button('编辑'));
    await settle(60);
    assert.equal(modal().querySelector('[aria-label="适用营业厅"]'), null);
    const editor = workspace.getSnapshot().accounts;
    assert.deepEqual(editor.record.halls.map(row => row.id), [halls[0].id, halls[20].id]);
    await input(modal().querySelector('input[aria-label="账户名称"]'), '保留旧关联');
    await act(async () => editor.update({ halls: [] }));
    await click(button('保存'));
    assert.deepEqual(commands[1].values.hallIds, [halls[0].id, halls[20].id]);
    assert.equal(commands[1].expectedVersion, 4);
    await click(button('查结果'));
    await settle(60);
    assert.equal(workspace.getSnapshot().accounts, null);
    assert.equal(commands.length, 2);
    assert.equal(keys, 2);
});
test('payment committed unversioned detail keeps confirmed state and retries reads only', async () => {
    await fresh();
    await click(button('新增收款方式'));
    await settle(60);
    await input(modal().querySelector('input[aria-label="名称"]'), '已确认收款方式');
    await click(button('保存'));
    failReadback = true;
    await click(button('查结果'));
    await settle(60);
    assert.equal(workspace.getSnapshot().methods.getSnapshot().write.phase, 'committed');
    assert.match(modal().textContent, /暂时看不到最新资料/);
    assert.equal(commands.length, 1);
    await click(button('取消'));
    assert.equal(workspace.getSnapshot().methods.getSnapshot().write.phase, 'committed');
    assert.equal(hasPendingPaymentReadback(workspace), true);
    await click([...document.querySelectorAll('[role="tab"]')].find(node => node.textContent === '资金账户'));
    assert.equal(document.querySelector('[role="tab"][aria-selected="true"]').textContent, '收款方式');
    failReadback = false;
    await click(button('重试'));
    await settle(60);
    assert.equal(workspace.getSnapshot().methods, null);
    assert.equal(hasPendingPaymentReadback(workspace), false);
    assert.equal(commands.length, 1);
    assert.equal(keys, 1);
    assert.ok(detailReads.some(row => row.id === uuid(901)));
    assert.match(document.body.textContent, /已确认收款方式/);
});
test('payment method and fund account dirty Cancel, close icon and Escape dismiss directly without writes', async () => {
    await fresh();
    for (const [kind, label, field] of [['methods', '收款方式', '名称'], ['accounts', '资金账户', '账户名称']]) {
        await click([...document.querySelectorAll('[role="tab"]')].find(node => node.textContent === label));
        for (const mode of ['cancel', 'icon', 'escape']) {
            await click(button('新增' + label));
            await settle(60);
            const editor = workspace.getSnapshot()[kind];
            await input(modal().querySelector('input[aria-label="' + field + '"]'), '未保存' + label);
            if (mode === 'cancel')
                await click(button('取消'));
            else if (mode === 'icon')
                await click(modal().querySelector('.arco-modal-close-icon'));
            else {
                await act(async () => modal().querySelector('input').dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', keyCode: 27, bubbles: true })));
                await settle();
            }
            assert.equal(modal() === null, true, 'modal dismissed');
            assert.equal(workspace.getSnapshot()[kind], null);
            assert.equal(editor.getSnapshot().draft, null);
            assert.equal(commands.length, 0);
            assert.equal(keys, 0);
            assert.equal(button('继续填写') === undefined, true, 'no extra popup leave action');
            assert.equal(button('放弃本次填写') === undefined, true, 'no extra popup leave action');
        }
    }
});
test.after(async () => { await act(async () => root.unmount()); context?.clear(); dom.window.close(); await rm(folder, { recursive: true, force: true }); });

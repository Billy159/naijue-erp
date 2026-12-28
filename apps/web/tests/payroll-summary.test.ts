import assert from 'node:assert/strict';
import test from 'node:test';
import { createRequire } from 'node:module';
import { build } from 'esbuild';

test('payroll separates payment from edit and scopes progress to store and account', async () => {
  const { JSDOM } = createRequire(import.meta.url)('jsdom');
  const bundle = await build({
    stdin: { resolveDir: import.meta.dirname, loader: 'tsx', contents: `
      import '@arco-design/web-react/es/_util/react-19-adapter';
      import { createRoot } from 'react-dom/client';
      import { PayrollSummaryTabV2 } from '../src/v2/pages/finance/PayrollSummaryTabV2.tsx';
      export const root = createRoot(document.getElementById('root'));
      root.render(<PayrollSummaryTabV2 client={window.client} month="2026-11" cache={{summaries:new Map(),revision:0}} invalidate={()=>{}} />);
    ` },
    bundle: true, write: false, format: 'iife', globalName: 'payrollTest', jsx: 'automatic',
    define: { 'process.env.NODE_ENV': '"production"' }, loader: { '.css': 'empty' },
  });
  const w = new JSDOM('<div id="root"></div>', { url: 'https://erp.invalid/', pretendToBeVisual: true, runScripts: 'outside-only' }).window;
  w.ResizeObserver = class { observe() {} disconnect() {} unobserve() {} };
  const splits = ['A店 / B店', 'A店', '总部公司', '仓库', ''].map((storeNamesSummary, i) => ({
    employeeId: '00000000-0000-0000-0000-00000000000' + i, employeeName: '员工' + i, storeNamesSummary,
    public5733Minor: 800000, public6385Minor: 0, private4203Minor: 0, private4861Minor: 20000, private6877Minor: 80000,
    otherPrivateMinor: 0, payableMinor: 900000, bankRemark: '备注内容', paidAccounts: [] as string[], isManualOverride: true,
  }));
  const calls: string[] = [];
  let fail = false;
  w.client = { post: async (path: string, body: { employeeId: string; accounts: string[]; paid: boolean; public6385Minor: number }) => {
    if (path === 'monthly-summary/query') return { splits, printRows: splits };
    calls.push(path);
    if (fail) throw Error('模拟失败');
    if (path === 'payment-override/save') { assert.equal(body.public6385Minor, 10000); return {}; }
    const row = splits.find(r => r.employeeId === body.employeeId)!;
    row.paidAccounts = body.paid ? [...row.paidAccounts, ...body.accounts] : row.paidAccounts.filter(a => !body.accounts.includes(a));
    return { paidAccounts: row.paidAccounts };
  }};
  const app = w.eval(bundle.outputFiles[0]!.text + '\npayrollTest');
  const el = (selector: string) => w.document.querySelector(selector);
  const text = (selector: string) => el(selector)?.textContent ?? '';
  const wait = async (ready: () => boolean) => {
    for (let i = 0; i < 200 && !ready(); i++) await new Promise(resolve => setTimeout(resolve, 10));
    assert.ok(ready(), w.document.body.textContent);
  };
  const double = (item: HTMLElement) => item.dispatchEvent(new w.MouseEvent('dblclick', { bubbles: true, detail: 2 }));
  const select = async (index: number, label: string) => {
    const control = w.document.querySelectorAll('.payroll-summary-actions .arco-select')[index];
    control.click();
    const option = () => [...w.document.querySelectorAll('.arco-select-option')].find(o => o.textContent.trim() === label);
    await wait(() => !!option());
    option().click();
  };
  const progress = () => text('.payroll-summary-progress');
  const total = () => text('.payroll-summary-total-row');
  try {
    await wait(() => progress().includes('0/15'));
    await select(0, '仓库');
    await wait(() => total().includes('3人') && progress().includes('27,000'));
    await select(0, 'B店');
    await wait(() => total().includes('1人') && progress().includes('9,000'));
    const amount = el('.payroll-money.is-manual');
    amount.click();
    double(amount);
    await wait(() => !!el('.payroll-inline-inp'));
    el('.payroll-inline-inp').dispatchEvent(new w.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    await wait(() => !el('.payroll-inline-inp'));
    assert.equal(calls.length, 0);
    double(el('.payroll-cell'));
    await wait(() => !!el('.payroll-inline-inp'));
    el('.payroll-inline-inp').value = '100';
    el('.payroll-inline-inp').dispatchEvent(new w.KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    await wait(() => calls[0] === 'payment-override/save');
    el('[aria-label*="工行4861、农行6877"]').click();
    await wait(() => progress().includes('2/3') && progress().includes('8,000'));
    assert.deepEqual([...splits[0]!.paidAccounts], ['PRIVATE_4861', 'PRIVATE_6877']);
    await select(1, '对公5733');
    await wait(() => progress().includes('0/1') && total().includes('8,000'));
    el('.nj-switch').click();
    fail = true;
    el('.payroll-paid-toggle').click();
    await wait(() => w.document.body.textContent.includes('模拟失败') && !!el('.payroll-paid-toggle'));
    fail = false;
    el('.payroll-acc-chip').click();
    await wait(() => text('.payroll-summary-table').includes('已全部付清'));
    assert.equal(calls.at(-1), 'payment-paid/toggle');
    assert.ok(progress().includes('全部已付'));
  } finally { app.root.unmount(); w.close(); }
});

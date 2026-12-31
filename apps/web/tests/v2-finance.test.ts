import { createFinanceHttpClient, FinanceHttpError, formatSignedBalance } from '../src/finance/client.ts';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import type { FinanceDocumentDetail, FinanceReferencesResult, FundAccountLedgerEntry } from '../../../packages/application/src/finance-ports.ts';
import { resolveV2Hash } from '../src/v2/app/route-registry-core.ts';
import {
  FINANCE_V2_ROUTE_SPECS,
  buildBookkeepingDraftPayload,
  buildDebtFinalDirection,
  classifyDebtDisplay,
  clearPendingDebtKey,
  clearPendingDocKey,
  computeDebtPreviewAfter,
  computePaymentOffsetPreview,
  computeQuickFillDebtAmount,
  computeWholeDayPagination,
  copyEditorAsNew,
  detailToEditor,
  editorDirtySnapshot,
  parsePayrollHash,
  formatPayrollHash,
  readPayrollSummaryFilters,
  readPayrollStaffFilters,
  readPayrollRailSearch,
  writePayrollFilters,
  formatAccountsHash,
  formatBookkeepingHash,
  formatExactMoney,
  formatExactQuantity,
  formatPlainMoneyExact,
  formatReconciliationHash,
  formatYuanExact,
  getOrCreatePendingDebtKey,
  getOrCreatePendingDocKey,
  groupLedgerEntriesByDay,
  makeBlankEditor,
  monthDateRange,
  parseAccountsHash,
  parseBookkeepingHash,
  parseExactInt,
  parseExactMoneyMinor,
  parseReconciliationHash,
  resolveCrossModuleHash,
  resolveSingleFilterChange,
  shiftMonthKey,
  shouldHideRetiredZeroProfitRow,
  toMinorBig,
  transitionBookkeepingCreateKind,
} from '../src/v2/pages/finance/finance-v2-core.ts';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');

test('payroll resolves tab hashes and canonicalizes path aliases', () => {
  for (const [suffix, tab] of [
    ['', 'sheet'], ['?tab=sheet', 'sheet'], ['?tab=summary', 'summary'], ['?tab=staff', 'staff'],
    ['/summary', 'summary'], ['/staff', 'staff'], ['/staff?tab=summary', 'summary'],
    ['/unknown', 'sheet'], ['?tab=invalid', 'sheet'], ['/summary?tab=', 'sheet'],
  ] as const) {
    const hash = '#finance/payroll' + suffix;
    const canonical = '#finance/payroll' + (tab === 'sheet' ? '' : '?tab=' + tab);
    assert.deepEqual(parsePayrollHash(hash), { tab });
    assert.equal(formatPayrollHash({ tab }), canonical);
    const resolved = resolveV2Hash(hash, FINANCE_V2_ROUTE_SPECS);
    assert.ok(resolved.kind === 'v2');
    assert.equal(resolved.entry.key, 'finance/payroll');
    assert.deepEqual(resolved.routeState, { tab });
    assert.equal(resolved.canonicalHash, canonical);
  }
});

test('payroll session filters round-trip independently and reject malformed values', () => {
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'sessionStorage');
  const data = new Map<string, string>();
  const summary = { store: 'A店', account: 'public5733Minor', unpaidOnly: true } as const;
  const staff = { storeFilter: '12345678-ABCD-0000-1234-0123456789ab', statusFilter: 'LEFT', keyword: '小王' } as const;
  const defaults = () => {
    assert.deepEqual(readPayrollSummaryFilters('A'), { store: '', account: '', unpaidOnly: false });
    assert.deepEqual(readPayrollStaffFilters('A'), { storeFilter: '', statusFilter: 'ACTIVE', keyword: '' });
  };
  try {
    Object.defineProperty(globalThis, 'sessionStorage', { configurable: true, value: {
      getItem: (key: string) => data.get(key) ?? null,
      setItem: (key: string, value: string) => data.set(key, value),
    } });
    defaults();
    writePayrollFilters('A', 'summary', summary);
    writePayrollFilters('A', 'staff', staff);
    assert.deepEqual(readPayrollSummaryFilters('A'), summary);
    assert.deepEqual(readPayrollStaffFilters('A'), staff);
    writePayrollFilters('A', 'railSearch', { railSearch: '仓库' });
    assert.equal(readPayrollRailSearch('A'), '仓库');
    assert.equal(readPayrollRailSearch('B'), '');
    assert.equal(readPayrollSummaryFilters('B').store, '');
    assert.equal(readPayrollStaffFilters('B').keyword, '');
    for (const storeFilter of ['__WAREHOUSE__', '', 'bad-id', '12345678-ABCD-0000-1234-0123456789ab!']) {
      writePayrollFilters('B', 'staff', { ...staff, storeFilter });
      assert.deepEqual(readPayrollStaffFilters('B'), { ...staff, storeFilter: storeFilter === '__WAREHOUSE__' ? storeFilter : '' });
    }
    assert.deepEqual(readPayrollStaffFilters('A'), staff);
    for (const [a, b] of [
      ['{', '{'], ['null', '[]'], ['{}', '{}'],
      [JSON.stringify({ ...summary, account: 'constructor' }), JSON.stringify({ ...staff, statusFilter: 'left' })],
      [JSON.stringify({ ...summary, unpaidOnly: 'false' }), JSON.stringify({ ...staff, keyword: 1 })],
      [JSON.stringify({ ...summary, store: false }), JSON.stringify({ ...staff, storeFilter: null })],
    ] as const) {
      data.set('nj_payroll_summary_filters:A', a);
      data.set('nj_payroll_staff_filters:A', b);
      defaults();
    }
    Object.defineProperty(globalThis, 'sessionStorage', { configurable: true, get() { throw Error('blocked'); } });
    writePayrollFilters('A', 'summary', summary);
    defaults();
  } finally {
    if (previous) Object.defineProperty(globalThis, 'sessionStorage', previous);
    else Reflect.deleteProperty(globalThis, 'sessionStorage');
  }
});

test('finance keeps error classification while translating server and transport failures', async () => {
  const client = (fetch: () => Promise<Response>) => createFinanceHttpClient({ origin: 'https://example.test', basePath: '/api', fetch });
  for (const [status, message, expected] of [
    [403, 'Access denied', '当前账号无权访问此财务功能'],
    [503, 'Authentication capacity is temporarily unavailable', '当前系统繁忙，请稍后再试。'],
    [409, '  单据已作废  ', '单据已作废'],
  ] as const) {
    const api = client(async () => Response.json({ error: { code: 'TEST', message } }, { status }));
    await assert.rejects(api.readReferences(), e => e instanceof FinanceHttpError && e.status === status && e.code === 'TEST' && e.message === expected);
  }
  const offline = client(async () => { throw new TypeError('Failed to fetch'); });
  await assert.rejects(offline.readReferences(), e => e instanceof FinanceHttpError && e.kind === 'network' && e.message === '网络连接中断，请检查网络后重试');
});

test('reconciliation labels net receivables from the company perspective', () => {
  assert.equal(formatSignedBalance('-12500.00').text, '应付 ¥12,500.00');
  assert.equal(formatSignedBalance('12500.00').text, '应收 ¥12,500.00');
  assert.equal(formatSignedBalance('0').text, '已结清');
});

test('V2 finance routes: parses all bookkeeping sub-routes and enforces ADMIN/FINANCE-only access', () => {
  assert.deepEqual(parseBookkeepingHash('#finance'), { tab: 'expenses', docId: null, createKind: null });
  assert.deepEqual(parseBookkeepingHash('#finance/bookkeeping'), { tab: 'expenses', docId: null, createKind: null });
  assert.deepEqual(parseBookkeepingHash('#finance/bookkeeping/expenses'), { tab: 'expenses', docId: null, createKind: null });
  assert.deepEqual(parseBookkeepingHash('#finance/bookkeeping/receipts'), { tab: 'receipts', docId: null, createKind: null });
  assert.deepEqual(parseBookkeepingHash('#finance/bookkeeping/transfers'), { tab: 'transfers', docId: null, createKind: null });
  assert.deepEqual(parseBookkeepingHash('#finance/bookkeeping/new/expense'), { tab: 'expenses', docId: null, createKind: 'EXPENSE' });
  assert.deepEqual(parseBookkeepingHash('#finance/bookkeeping/new/payment'), { tab: 'expenses', docId: null, createKind: 'PAYMENT' });
  assert.deepEqual(parseBookkeepingHash('#finance/bookkeeping/new/receipt'), { tab: 'receipts', docId: null, createKind: 'RECEIPT' });
  assert.deepEqual(parseBookkeepingHash('#finance/bookkeeping/new/income'), { tab: 'receipts', docId: null, createKind: 'OTHER_INCOME' });
  assert.deepEqual(parseBookkeepingHash('#finance/bookkeeping/doc/doc%2042'), { tab: 'expenses', docId: 'doc 42', createKind: null });
  assert.deepEqual(parseBookkeepingHash('#finance/bookkeeping/doc/%E0%A4%A'), { tab: 'expenses', docId: null, createKind: null });

  assert.equal(formatBookkeepingHash({ tab: 'expenses', docId: null, createKind: null }), '#finance/bookkeeping');
  assert.deepEqual(parseReconciliationHash('#finance/reconciliation'), { tab: 'summary', partyKind: null, partyId: null });
  assert.deepEqual(parseReconciliationHash('#finance/reconciliation/debts'), { tab: 'debts', partyKind: null, partyId: null });
  assert.deepEqual(parseReconciliationHash('#finance/reconciliation/party/SUPPLIER/S-1'), { tab: 'summary', partyKind: 'SUPPLIER', partyId: 'S-1' });
  assert.deepEqual(parseReconciliationHash('#finance/reconciliation/party/CUSTOMER/C%202'), { tab: 'summary', partyKind: 'CUSTOMER', partyId: 'C 2' });
  assert.equal(formatReconciliationHash({ tab: 'summary', partyKind: 'SUPPLIER', partyId: 'S-1' }), '#finance/reconciliation/party/SUPPLIER/S-1');
  assert.equal(formatReconciliationHash({ tab: 'debts', partyKind: null, partyId: null }), '#finance/reconciliation/debts');
  assert.deepEqual(parseAccountsHash('#finance/accounts'), { accountId: null });
  assert.deepEqual(parseAccountsHash('#finance/accounts/ledger/ACC%201'), { accountId: 'ACC 1' });
  assert.equal(formatAccountsHash({ accountId: 'ACC 1' }), '#finance/accounts/ledger/ACC%201');

  let seq = 0;
  const kA1 = getOrCreatePendingDocKey('acc-A', 'DOC:new:sig1', () => `rk-${++seq}`);
  const kA2 = getOrCreatePendingDocKey('acc-A', 'DOC:new:sig1', () => `rk-${++seq}`);
  const kB1 = getOrCreatePendingDocKey('acc-B', 'DOC:new:sig1', () => `rk-${++seq}`);
  assert.equal(kA1, kA2);
  assert.notEqual(kA1, kB1);
  clearPendingDocKey('acc-A', 'DOC:new:sig1');
  clearPendingDocKey('acc-B', 'DOC:new:sig1');
  assert.equal(formatBookkeepingHash({ tab: 'receipts', docId: null, createKind: null }), '#finance/bookkeeping/receipts');
  assert.equal(formatBookkeepingHash({ tab: 'transfers', docId: null, createKind: null }), '#finance/bookkeeping/transfers');
  assert.equal(formatBookkeepingHash({ tab: 'expenses', docId: null, createKind: 'PAYMENT' }), '#finance/bookkeeping/new/payment');
  assert.equal(formatBookkeepingHash({ tab: 'expenses', docId: 'd/1', createKind: null }), '#finance/bookkeeping/doc/d%2F1');

  for (const hash of ['#finance', '#finance/bookkeeping/receipts', '#finance/bookkeeping/doc/abc', '#finance/profit', '#finance/reconciliation', '#finance/accounts']) {
    const resolved = resolveV2Hash(hash, FINANCE_V2_ROUTE_SPECS);
    assert.equal(resolved.kind, 'v2', `${hash} must resolve to V2 finance route`);
  }

  for (const spec of FINANCE_V2_ROUTE_SPECS) {
    assert.equal(spec.canAccess({ role: 'ADMIN' }), true, `ADMIN should access ${spec.key}`);
    assert.equal(spec.canAccess({ role: 'FINANCE' }), true, `FINANCE should access ${spec.key}`);
    assert.equal(spec.canAccess({ role: 'WAREHOUSE' }), false, `WAREHOUSE must be blocked from ${spec.key}`);
    assert.equal(spec.canAccess({ role: 'SALESPERSON' }), false, `SALESPERSON must be blocked from ${spec.key}`);
    assert.equal(spec.canAccess({ role: 'WAREHOUSE', roles: ['WAREHOUSE', 'FINANCE'] }), true, `Multi-role FINANCE+WAREHOUSE should access ${spec.key}`);
  }
});

test('BigInt money, discount offset, quick-fill debt, and debt preview formulas preserve exact cents', () => {
  // Large values beyond safe float precision for cents
  assert.equal(parseExactMoneyMinor('90071992547409.99'), 9007199254740999n);
  assert.equal(formatExactMoney(9007199254740999n), '90,071,992,547,409.99');
  assert.equal(parseExactInt('9007199254740993'), 9007199254740993n);
  assert.equal(parseExactInt('-58'), -58n);
  assert.equal(parseExactInt('0'), 0n);
  assert.equal(parseExactInt('12.5'), null);
  assert.equal(parseExactInt(null), null);
  assert.equal(formatExactQuantity('1250'), '1,250');
  assert.equal(formatExactQuantity('-58'), '-58');
  assert.equal(formatExactQuantity('0'), '0');
  assert.equal(formatExactQuantity(null), '');
  assert.equal(formatYuanExact('-123456.7', true), '-¥123,456.70');
  assert.equal(formatYuanExact('123456.7', true), '+¥123,456.70');
  assert.equal(parseExactMoneyMinor('12.345'), null);

  // Payment/Receipt + discount = offset; red-letter locks discount to 0
  const normalOffset = computePaymentOffsetPreview(toMinorBig('980.50'), '19.50');
  assert.equal(normalOffset.isNegative, false);
  assert.equal(normalOffset.discountMinor, 1950n);
  assert.equal(normalOffset.offsetTotalMinor, 100000n);

  const redLetter = computePaymentOffsetPreview(toMinorBig('-500.00'), '20.00');
  assert.equal(redLetter.isNegative, true);
  assert.equal(redLetter.discountMinor, 0n);
  assert.equal(redLetter.offsetTotalMinor, -50000n);

  // Quick-fill full debt deducts valid discount so payment + discount === exact debt
  assert.deepEqual(computeQuickFillDebtAmount(-100000n, '15.25'), { amount: '984.75', keepDiscount: true });
  assert.deepEqual(computeQuickFillDebtAmount(-100000n, '1000.00'), { amount: '1000.00', keepDiscount: false });

  // Debt +应收 / -应付 direction and preview (including subtracting origSignedMinor on edit)
  assert.equal(classifyDebtDisplay('RECEIVABLE_UP').isReceivable, true);
  assert.equal(classifyDebtDisplay('PAYABLE_UP').isReceivable, false);
  assert.equal(
    buildDebtFinalDirection({ debtSide: 'PAYABLE', includeInProfit: true, partyKind: 'CUSTOMER' }),
    'RECEIVABLE_DOWN',
  );
  assert.equal(
    buildDebtFinalDirection({ debtSide: 'RECEIVABLE', includeInProfit: true, partyKind: 'SUPPLIER' }),
    'PAYABLE_DOWN',
  );

  // New payable debt against existing +1000.00 receivable -> +700.00 receivable
  assert.equal(
    computeDebtPreviewAfter({
      partyNetReceivable: '1000.00',
      debtSide: 'PAYABLE',
      debtAmount: '300.00',
      sameEditingParty: false,
      origSignedMinor: 0n,
    }),
    '+¥1,000.00 - ¥300.00 = +¥700.00（应收）',
  );

  // Editing existing -200.00 payable debt (current balance -200.00) to -250.00 -> base becomes 0.00, result -250.00
  assert.equal(
    computeDebtPreviewAfter({
      partyNetReceivable: '-200.00',
      debtSide: 'PAYABLE',
      debtAmount: '250.00',
      sameEditingParty: true,
      origSignedMinor: -20000n,
    }),
    '¥0.00 - ¥250.00 = -¥250.00（应付）',
  );
});

test('Whole-day pagination and daily ledger grouping preserve exact totals and page count', () => {
  // Backend says 4 whole-day pages for 210 entries at pageSize 200 (naive ceil would be 2!)
  assert.deepEqual(computeWholeDayPagination(210, 4, 200, 3), {
    syntheticTotal: 800,
    effectivePages: 4,
    safePage: 3,
  });
  assert.deepEqual(computeWholeDayPagination(0, 0, 200, 1), {
    syntheticTotal: 0,
    effectivePages: 0,
    safePage: 1,
  });

  const entries: FundAccountLedgerEntry[] = [
    { businessDate: '2026-12-01', sourceKind: 'SALES_DAILY', documentId: null, number: '日汇总', counterpartyOrSummary: '门店销货', delta: '1200.50', inflow: '1200.50', outflow: '0.00', runningBalance: '5200.50' },
    { businessDate: '2026-12-01', sourceKind: 'EXPENSE', documentId: 'e1', number: 'FY-001', counterpartyOrSummary: '快递费', delta: '-100.25', inflow: '0.00', outflow: '100.25', runningBalance: '5100.25' },
    { businessDate: '2026-12-02', sourceKind: 'PAYMENT', documentId: 'p1', number: 'FK-001', counterpartyOrSummary: '供应商A', delta: '-500.00', inflow: '0.00', outflow: '500.00', runningBalance: '4600.25' },
  ];
  const days = groupLedgerEntriesByDay(entries);
  assert.equal(days.length, 2);
  assert.equal(days[0]!.inflowMinor, 120050n);
  assert.equal(days[0]!.outflowMinor, 10025n);
  assert.equal(days[0]!.netMinor, 110025n);
  assert.equal(days[0]!.closingBalanceMinor, 510025n);
  assert.equal(days[1]!.netMinor, -50000n);
  assert.equal(days[1]!.closingBalanceMinor, 460025n);
});

test('Bookkeeping copy-as-new clears amounts/disabled refs and historical WAREHOUSE/paymentMethodId preserved on edit', () => {
  const refs: FinanceReferencesResult = {
    halls: [{ id: 'h1', name: '银泰店', enabled: false }],
    accounts: [
      { id: 'a1', name: '工行5733', enabled: true, paymentMethodId: 'pm-new', paymentMethodName: '银行卡', group: 'BANK_PUBLIC', currentBalance: '5000.00' },
      { id: 'a-old', name: '旧现金', enabled: false, paymentMethodId: 'pm-old', paymentMethodName: '现金', group: 'WECHAT_ALIPAY_CASH', currentBalance: '0.00' },
    ],
    categories: [
      { id: 'c1', kind: 'EXPENSE', code: '0101', name: '房租', parentId: null, parentName: null, statGroup: 'MALL_RENT_COMM', includeInProfit: true, description: null, isLeaf: true, enabled: false, version: 1 },
    ],
    recentExpenseCategoryIds: [],
    parties: [],
  };

  // New OTHER_INCOME must never pre-select a category
  const blankInc = makeBlankEditor('OTHER_INCOME', refs);
  assert.equal(blankInc.lines[0]?.categoryId, '');

  const detail: FinanceDocumentDetail = {
    id: 'doc-1',
    number: 'FY-2026-001',
    docKind: 'EXPENSE',
    businessDate: '2026-10-01',
    status: 'APPROVED',
    originKind: 'NATIVE',
    sourceNumber: null,
    partyKind: null,
    partyId: null,
    partyName: null,
    partyCurrentNetReceivable: null,
    adjustDirection: null,
    scopeKind: 'WAREHOUSE',
    hallId: null,
    hallName: null,
    fromAccountId: null,
    fromAccountName: null,
    toAccountId: null,
    toAccountName: null,
    totalAmount: '300.00',
    discountAmount: '0.00',
    excludeFromProfit: false,
    note: '仓库水电',
    creatorName: '管理员',
    createdAt: '2026-10-01T00:00:00Z',
    updatedAt: '2026-10-01T00:00:00Z',
    version: 2,
    lines: [{ id: 'l1', lineNo: 1, categoryId: 'c1', categoryCode: '0101', categoryName: '房租', statGroup: 'MALL_RENT_COMM', amount: '300.00', purpose: '10月' }],
    settlements: [{ id: 's1', lineNo: 1, paymentAccountId: 'a1', paymentAccountName: '工行5733', paymentMethodId: 'pm-historical', paymentMethodName: '历史方式', amount: '300.00' }],
  };

  const editing = { ...detailToEditor(detail), mode: 'EDIT' as const };
  const built = buildBookkeepingDraftPayload(editing, refs);
  assert.equal(built.ok, true);
  if (built.ok) {
    assert.equal(built.values.scopeKind, 'WAREHOUSE', 'Editing historical WAREHOUSE expense must preserve WAREHOUSE');
    assert.equal(built.values.settlements[0]?.paymentMethodId, 'pm-historical', 'Unchanged settlement account must preserve original paymentMethodId');
  }
  const changedMethod = { ...editing, settlements: [{ ...editing.settlements[0]!, paymentMethodId: 'pm-new' }] };
  assert.notEqual(editorDirtySnapshot(changedMethod), editorDirtySnapshot(editing), 'Explicit paymentMethodId change must mark form dirty');

  // Copy as new clears amounts, resets date, flags disabled category, and explicitly informs user when historical WAREHOUSE scope migrates to HQ
  const copied = copyEditorAsNew(editing, refs);
  assert.equal(copied.id, null);
  assert.equal(copied.scopeMode, 'HQ');
  assert.equal(copied.originalScopeKind, null);
  assert.equal(copied.lines[0]?.amount, '');
  assert.equal(copied.lines[0]?.categoryId, '');
  assert.equal(copied.lines[0]?.clearedDisabledRef, true);
  assert.ok(copied.copyWarning?.includes('费用项目已停用'));
  assert.ok(copied.copyWarning?.includes('原单归属历史总仓，新单已按现行口径归入总部公共'));
  const enabledRefs: FinanceReferencesResult = {
    ...refs,
    categories: [{ ...refs.categories[0]!, enabled: true }],
  };
  const copiedClean = copyEditorAsNew(editing, enabledRefs);
  assert.equal(copiedClean.copyWarning, '复制提示：原单归属历史总仓，新单已按现行口径归入总部公共');
  const copiedAttempt = buildBookkeepingDraftPayload(copied, refs);
  assert.equal(copiedAttempt.ok, false);
});

test('Cross-module links route to /v2/ paths and gate PURCHASE/PRODUCT_EDIT by canViewPurchase', () => {
  assert.equal(resolveCrossModuleHash('SALES', 'SO-1', false), '#sales/view/SO-1');
  assert.equal(resolveCrossModuleHash('PURCHASE', 'PO-1', false), null);
  assert.equal(resolveCrossModuleHash('PURCHASE', 'PO-1', true), '#purchase/view/PO-1');
  assert.equal(resolveCrossModuleHash('PRODUCT_EDIT', 'P-1', false), null);
  assert.equal(resolveCrossModuleHash('PRODUCT_EDIT', 'P-1', true), '#products/edit/P-1');
  assert.equal(resolveCrossModuleHash('PAYMENT', 'FK-1', false), '#finance/bookkeeping/doc/FK-1');
  assert.deepEqual(monthDateRange('2026-02'), { from: '2026-02-01', to: '2026-02-28' });
  assert.deepEqual(monthDateRange('2024-02'), { from: '2024-02-01', to: '2024-02-29' });
  assert.equal(shiftMonthKey('2026-01', -1), '2025-12');
  assert.equal(shiftMonthKey('2026-12', 1), '2027-01');
  assert.equal(shouldHideRetiredZeroProfitRow({ enabled: false, netSales: '0.00', operatingExpense: '0.00' }), true);
  assert.equal(shouldHideRetiredZeroProfitRow({ enabled: false, netSales: '5098.00', operatingExpense: '0.00' }), false);
  assert.equal(shouldHideRetiredZeroProfitRow({ enabled: false, netSales: '0.00', operatingExpense: '5260.00' }), false);
  assert.equal(shouldHideRetiredZeroProfitRow({ enabled: true, netSales: '0.00', operatingExpense: '0.00' }), false);

  // Two-option single-select filter: A -> click B switches to B; A -> click 全选 enters ALL; 全部 -> 取消全选 clears to empty ALL
  assert.deepEqual(resolveSingleFilterChange('PRIMARY', false, ['PRIMARY', 'SECONDARY'], ['PRIMARY', 'SECONDARY'], false), { value: 'SECONDARY', selectAllMode: false });
  assert.deepEqual(resolveSingleFilterChange('SECONDARY', false, ['PRIMARY', 'SECONDARY'], ['SECONDARY', 'PRIMARY'], false), { value: 'PRIMARY', selectAllMode: false });
  assert.deepEqual(resolveSingleFilterChange('PRIMARY', false, ['PRIMARY', 'SECONDARY'], ['PRIMARY', 'SECONDARY'], true), { value: '', selectAllMode: true });
  assert.deepEqual(resolveSingleFilterChange('', false, ['PRIMARY', 'SECONDARY'], ['PRIMARY', 'SECONDARY'], true), { value: '', selectAllMode: true });
  assert.deepEqual(resolveSingleFilterChange('', true, ['PRIMARY', 'SECONDARY'], [], true), { value: '', selectAllMode: false });
  assert.deepEqual(resolveSingleFilterChange('', true, ['PRIMARY', 'SECONDARY'], ['PRIMARY'], false), { value: 'PRIMARY', selectAllMode: false });
  assert.deepEqual(resolveSingleFilterChange('PRIMARY', false, ['PRIMARY', 'SECONDARY'], [], false), { value: '', selectAllMode: false });
  // Linked shrink to 2 accounts & 3+ choices selectAll -> click item
  assert.deepEqual(resolveSingleFilterChange('acc1', false, ['acc1', 'acc2'], ['acc1', 'acc2'], false), { value: 'acc2', selectAllMode: false });
  assert.deepEqual(resolveSingleFilterChange('acc1', false, ['acc1', 'acc2'], ['acc1', 'acc2'], true), { value: '', selectAllMode: true });
  assert.deepEqual(resolveSingleFilterChange('', true, ['a', 'b', 'c'], ['a', 'c'], false), { value: 'b', selectAllMode: false });
  assert.deepEqual(resolveSingleFilterChange('', false, ['only'], ['only'], true), { value: 'only', selectAllMode: false });
});

test('V2 finance pages adhere to clean V2 UI boundaries, copy hygiene, and uncertain-write/leave guards', () => {
  const dir = path.join(ROOT, 'apps/web/src/v2/pages/finance');
  const files = fs.readdirSync(dir);
  const allSrc = files.map(f => ({ f, src: fs.readFileSync(path.join(dir, f), 'utf8') }));

  for (const { f, src } of allSrc) {
    assert.ok(!src.includes('finance.css'), `${f} must not import legacy finance.css`);
    assert.ok(!src.includes('FinanceDrawer'), `${f} must use V2 UiDrawer instead of legacy FinanceDrawer`);
    assert.ok(!src.includes('FinanceDateInput'), `${f} must use V2 UiDateRange/UiDatePicker`);
    assert.ok(!src.includes('FinanceSearchSelect'), `${f} must use V2 UiSelect`);
    assert.ok(!src.includes('FinanceSegmented'), `${f} must use public V2 UiSegmented instead of hand-rolled segmented buttons`);
    assert.ok(!src.includes('FinanceAmountInput'), `${f} must use public V2 UiMoneyInput instead of hand-rolled amount input`);
    assert.ok(!src.includes('FinanceWideSelect'), `${f} must use public V2 UiSelect(popupMatchWidth={false}) directly`);
    assert.ok(!src.includes('fin-v2-tag'), `${f} must use public V2 UiStatusTag instead of hand-rolled fin-v2-tag`);
    assert.ok(!src.includes('fin-v2-btn-soft'), `${f} must use standard V2 UiButton instead of hand-rolled fin-v2-btn-soft`);
    assert.ok(!src.includes('fin-v2-dir-pill'), `${f} must not render repeating [应付]/[应收] pills in balance cells`);
    assert.ok(!src.includes('fin-v2-sub-pill'), `${f} must use UiStatusTag or fin-v2-inline-meta instead of hand-rolled fin-v2-sub-pill`);
    assert.ok(!src.includes('fin-v2-drawer-sticky-seg'), `${f} must not render sticky divider bar inside drawer`);
    assert.ok(!src.includes('fin-v2-box'), `${f} must use clean white drawer sections instead of nested gray boxes`);
    assert.ok(!src.includes('fin-v2-table--grid'), `${f} must follow clean V2 horizontal-row table style without vertical grid lines`);
    assert.ok(!src.includes('折让'), `${f} must use 抹零 only (never 折让)`);
    assert.ok(!src.includes('总部公摊'), `${f} must use 总部公共 (never 总部公摊)`);
    const copy = ['PayrollStaffTabV2.tsx', 'PayrollSummaryTabV2.tsx'].includes(f) ? src.replaceAll('工行奈爵对公 6385', '') : src;
    assert.ok(!copy.includes('奈爵'), `${f} must not contain 奈爵 branding`);
  }

  const bkSrc = fs.readFileSync(path.join(dir, 'FinanceBookkeepingPageV2.tsx'), 'utf8');
  const rcSrc = fs.readFileSync(path.join(dir, 'FinanceReconciliationPageV2.tsx'), 'utf8');
  const accSrc = fs.readFileSync(path.join(dir, 'FinanceAccountsPageV2.tsx'), 'utf8');
  const profitSrc = fs.readFileSync(path.join(dir, 'FinanceProfitPageV2.tsx'), 'utf8');
  const bkDrawerSrc = fs.readFileSync(path.join(dir, 'FinanceBookkeepingDrawerV2.tsx'), 'utf8');
  const debtDrawerSrc = fs.readFileSync(path.join(dir, 'FinanceDebtDrawerV2.tsx'), 'utf8');
  const sharedSrc = fs.readFileSync(path.join(dir, 'finance-v2-shared.tsx'), 'utf8');
  const cssSrc = fs.readFileSync(path.join(dir, 'finance-v2.css'), 'utf8');
  const uiControlsCss = fs.readFileSync(path.join(ROOT, 'apps/web/src/v2/ui/controls.css'), 'utf8');
  const registrySrc = fs.readFileSync(path.join(ROOT, 'apps/web/src/v2/app/registry.ts'), 'utf8');

  for (const page of [bkSrc, rcSrc, accSrc, profitSrc]) {
    assert.equal(page.split('筛选条件已修改，点击「查询」更新列表').length, page.split('>查询</UiButton>').length);
    assert.doesNotMatch(page, /onPressEnter=/);
  }
  assert.ok(rcSrc.includes('renderBalance(r.openingNetReceivable)') && rcSrc.includes('renderBalance(r.closingNetReceivable)'));
  for (const label of ['导出明细 Excel', '导出汇总 Excel', '导出记录 Excel']) assert.ok(rcSrc.includes(label));
  assert.ok(accSrc.includes('导出流水 Excel') && accSrc.includes('导出余额表 Excel'));
  assert.ok(profitSrc.includes('导出明细 Excel'));
  assert.ok(!sharedSrc.includes('${count}个'), 'Payment method choices must not render noisy count suffixes like 19个');
  assert.ok(!sharedSrc.includes('ACCOUNT_GROUP_SHORT_LABELS'), 'Fund account dropdown choices must not render guessed group badges like 对公银行/微信/现金');
  assert.ok(sharedSrc.includes('UiFilterSelect') && sharedSrc.includes('FinanceSingleFilterSelect') && sharedSrc.includes('FinanceAccountPairFieldsV2'), 'Shared finance module must provide UiFilterSelect wrapper and separated payment-method/account fields');
  assert.ok(bkSrc.includes('registerLeaveGuard'), 'Bookkeeping V2 must register V2 leave guard');
  assert.ok(bkSrc.includes('getOrCreatePendingDocKey(accountScope,'), 'Bookkeeping idempotency keys must be persisted per account scope');
  assert.ok(
    bkSrc.indexOf('导出 Excel') < bkSrc.indexOf('+ 转账')
      && bkSrc.indexOf('+ 转账') < bkSrc.indexOf('+ 收入')
      && bkSrc.indexOf('+ 收入') < bkSrc.indexOf('+ 支出'),
    'Bookkeeping header buttons must be ordered: 导出 Excel -> + 转账 -> + 收入 -> + 支出',
  );
  assert.ok(bkSrc.includes('FinanceSingleFilterSelect') && bkSrc.includes('allLabel="全部类型"') && bkSrc.includes('allLabel="全部归属"') && bkSrc.includes('allLabel="全部方式"') && bkSrc.includes('allLabel="全部资金账户"') && !bkSrc.includes('<UiSegmented'), 'Bookkeeping list must align all filter dropdowns with TransferListV2 UiFilterSelect');
  assert.ok(rcSrc.includes('registerLeaveGuard'), 'Reconciliation V2 must register V2 leave guard');
  assert.ok(rcSrc.includes('onRowClick={openPartyFromRow}'), 'Reconciliation summary table must support row-click into party ledger');
  assert.ok(rcSrc.includes('onRouteChangeRef') && rcSrc.includes('pendingRetailSyncKeyRef'), 'Reconciliation route sync must keep stable callback identity across parent rerenders and reconcile retail deep-links');
  assert.ok(rcSrc.includes('FinanceSingleFilterSelect') && rcSrc.includes('<UiSwitch') && rcSrc.includes('label="隐藏已结清"') && rcSrc.includes('label="只看欠款变动（隐藏现结）"'), 'Reconciliation must use UiFilterSelect and UiSwitch toggles');
  assert.ok(rcSrc.includes('hasCashSettledEntries') && rcSrc.includes('只看欠款变动（隐藏现结）'), 'Reconciliation ledger must gate cash-settled filter by relevance with plain Chinese copy');
  assert.ok(
    rcSrc.includes("['序号', '日期', '单据类型', '单据编号', '数量', '归属', '备注'")
      && rcSrc.indexOf("{ key: 'number', header: '单据编号'") < rcSrc.indexOf("{ key: 'qty', header: '数量'")
      && rcSrc.indexOf("{ key: 'qty', header: '数量'") < rcSrc.indexOf("{ key: 'scope', header: '归属'"),
    'Reconciliation ledger table and Excel export must include 数量 column immediately to the right of 单据编号',
  );
  assert.ok(accSrc.includes('onRouteChangeRef'), 'Accounts route sync must keep stable callback identity across parent rerenders');
  assert.ok(accSrc.includes('<UiFilterSelect') && accSrc.includes('allLabel="全部账户分组"') && accSrc.includes('FinanceSingleFilterSelect') && accSrc.includes('allLabel="全部方式"') && accSrc.includes('<UiSegmented') && accSrc.includes('<UiSwitch') && accSrc.includes('label="隐藏无动账零余额"'), 'Accounts must align all filter controls with UiFilterSelect, UiSegmented, and UiSwitch');
  assert.ok(accSrc.includes("e.sourceKind !== 'PURCHASE'"), 'Fund ledger PURCHASE bridge rows must not link to #purchase/view/<bridge_id>');
  assert.ok(accSrc.includes('totalPages: ledger.totalPages'), 'Fund ledger pagination must pass native totalPages to UiPagination');
  assert.ok(accSrc.includes('ledgerSourceTone') && accSrc.includes('day.entries.length > 1 || hasExpanded'), 'Fund ledger must distinguish payment vs transfer tones and suppress redundant single-entry daily subtotals');
  assert.ok(profitSrc.includes('<UiWarehousePicker') && profitSrc.includes('<UiSwitch') && profitSrc.includes('FinanceMonthPickerV2') && profitSrc.includes('fin-v2-profit-bridge') && profitSrc.includes('allStoreExpMinor') && profitSrc.includes('companySalesCount'), 'Profit V2 must use standard UiWarehousePicker, UiSwitch, FinanceMonthPickerV2, company-level reconciliation bridge, and consistent company-wide KPI sub-metrics');
  assert.ok(!profitSrc.includes('快捷周期'), 'Profit V2 must not render redundant 快捷周期 bar');
  assert.ok(profitSrc.includes('`${item.documentId}-${idx}`') && profitSrc.includes('`${item.salesId}-${idx}`'), 'Profit drilldown tables must use index-unique row keys');
  assert.ok(bkDrawerSrc.includes('data-finance-uncertain="true"') && bkDrawerSrc.includes('FinanceAccountPairFieldsV2') && bkDrawerSrc.includes('<UiWarehousePicker') && bkDrawerSrc.includes('fin-v2-settle-panel') && !bkDrawerSrc.includes('allowClear={false}'), 'Bookkeeping drawer must lock uncertain writes, use separated FinanceAccountPairFieldsV2 + settle panel + UiWarehousePicker, and avoid stripping UiFilterInput wrapper');
  assert.ok(!bkDrawerSrc.includes('popupMatchWidth={false} popupMinWidth={400}') && !debtDrawerSrc.includes('popupMatchWidth={false} popupMinWidth={400}'), 'Party dropdowns inside drawers must not overflow the viewport edge');
  assert.ok(!bkDrawerSrc.includes('>关闭<') && !debtDrawerSrc.includes('>关闭<') && !profitSrc.includes('>关闭<'), 'Drawers must not duplicate bottom 关闭 button when top-right × is present');
  assert.ok(!bkDrawerSrc.includes('只读查看') && !debtDrawerSrc.includes('只读查看'), 'View-only drawers must not render noisy 只读查看 alert banner');
  assert.ok(debtDrawerSrc.includes('data-finance-uncertain="true"') && debtDrawerSrc.includes('<UiSwitch') && !debtDrawerSrc.includes('<UiCheckbox') && !debtDrawerSrc.includes('allowClear={false}'), 'Debt drawer must lock uncertain writes, use UiSwitch instead of UiCheckbox, and avoid stripping UiFilterInput wrapper');
  for (const { f, src } of allSrc) {
    const modalTags = src.match(/<UiModal\b[^>]*>/g) ?? [];
    for (const tag of modalTags) {
      assert.ok(tag.includes('unmountOnExit'), `${f} <UiModal> must pass unmountOnExit`);
    }
  }
  assert.ok(uiControlsCss.includes('.nj-modal-wrap.arco-modal-wrapper') && uiControlsCss.includes('z-index: 1100'), 'v2/ui/controls.css must globally elevate UiModal above UiDrawer (1001)');
  assert.ok(!/(#[0-9a-fA-F]{3,8}|rgba?\()/i.test(cssSrc), 'finance-v2.css must use --nj-* tokens only with zero hardcoded color literals');
  assert.ok(cssSrc.includes('.fin-v2-pos { color: var(--nj-color-success-text)') && cssSrc.includes('.fin-v2-neg { color: var(--nj-color-error-text)'), 'finance-v2.css must strictly use V2 UI spec green and red tokens');
  assert.ok(cssSrc.includes('.fin-v2-field > .nj-segmented:not(.nj-segmented--block)') && cssSrc.includes('align-self: flex-start'), 'finance-v2.css must prevent non-block UiSegmented inside form fields from stretching');
  assert.ok(cssSrc.includes('.fin-v2-settle-panel') && cssSrc.includes('.fin-v2-pair-row') && cssSrc.includes('.fin-v2-grid-party'), 'finance-v2.css must define settle panel, separated pair row, and party grid layout');
  assert.ok(cssSrc.includes('.arco-input.nj-filter-control'), 'finance-v2.css must style bare drawer UiFilterInput white with border');
  assert.ok(cssSrc.includes('.fin-v2-drawer--form') && cssSrc.includes('.fin-v2-drawer--debt') && cssSrc.includes('.fin-v2-drawer--drill'), 'finance-v2.css must clamp drawer widths on <=1439px viewports');
  assert.ok(!cssSrc.includes('.nj-status-tag i { display: none; }'), 'finance-v2.css must keep standard V2 UiStatusTag dots');
  assert.ok(!cssSrc.includes('.nj-native-table th { height: 34px; padding-top: 0; padding-bottom: 0; font-size:'), 'finance-v2.css must not shrink table headers below standard 13px');
  assert.ok(registrySrc.includes('FINANCE_V2_ROUTES'), 'registry.ts must register FINANCE_V2_ROUTES');
});

test('Finance prelaunch audit sweep: plain table money, clean view sheet, create-kind transition, account-scoped debt keys, AbortController, and export locks', () => {
  // Plain table money strips ¥ while keeping thousand separators and 2 decimals
  assert.equal(formatPlainMoneyExact('107000'), '107,000.00');
  assert.equal(formatPlainMoneyExact('-1000.5'), '-1,000.50');
  assert.equal(formatPlainMoneyExact('0'), '0.00');
  assert.equal(formatPlainMoneyExact('88.1', true), '+88.10');

  // Blank create-mode docKind switch keeps date/note cleanly without spurious dirty diffs
  const blankExp = makeBlankEditor('EXPENSE', null);
  const switchedPay = transitionBookkeepingCreateKind(blankExp, 'PAYMENT', null);
  assert.equal(switchedPay.docKind, 'PAYMENT');
  assert.equal(switchedPay.businessDate, blankExp.businessDate);
  assert.equal(switchedPay.unpaidCredit, false);
  const switchedBack = transitionBookkeepingCreateKind(switchedPay, 'EXPENSE', null);
  assert.equal(switchedBack.docKind, 'EXPENSE');
  assert.equal(switchedBack.lines.length, 1);

  // pendingDebtKeys are isolated per accountScope (principal.accountId)
  const store = new Map<string, string>();
  const prevSessionDesc = Object.getOwnPropertyDescriptor(globalThis, 'sessionStorage');
  try {
    Object.defineProperty(globalThis, 'sessionStorage', {
      configurable: true,
      writable: true,
      value: {
        getItem: (k: string) => store.get(k) ?? null,
        setItem: (k: string, v: string) => { store.set(k, v); },
        removeItem: (k: string) => { store.delete(k); },
      },
    });
    let seq = 0;
    const mk = () => `rk-${++seq}`;
    const k1 = getOrCreatePendingDebtKey('acc-A', 'slot-1', mk);
    const k2 = getOrCreatePendingDebtKey('acc-B', 'slot-1', mk);
    assert.notEqual(k1, k2, 'Different accounts must not share pending debt idempotency keys');
    assert.equal(getOrCreatePendingDebtKey('acc-A', 'slot-1', mk), k1);
    clearPendingDebtKey('acc-A', 'slot-1');
    assert.equal(getOrCreatePendingDebtKey('acc-B', 'slot-1', mk), k2, 'Clearing acc-A must preserve acc-B key');
  } finally {
    if (prevSessionDesc) {
      Object.defineProperty(globalThis, 'sessionStorage', prevSessionDesc);
    } else {
      Reflect.deleteProperty(globalThis, 'sessionStorage');
    }
  }

  const dir = path.join(ROOT, 'apps/web/src/v2/pages/finance');
  const cssSrc = fs.readFileSync(path.join(dir, 'finance-v2.css'), 'utf8');
  const bkSrc = fs.readFileSync(path.join(dir, 'FinanceBookkeepingPageV2.tsx'), 'utf8');
  const bkDrawerSrc = fs.readFileSync(path.join(dir, 'FinanceBookkeepingDrawerV2.tsx'), 'utf8');
  const accSrc = fs.readFileSync(path.join(dir, 'FinanceAccountsPageV2.tsx'), 'utf8');
  const rcSrc = fs.readFileSync(path.join(dir, 'FinanceReconciliationPageV2.tsx'), 'utf8');
  const profitSrc = fs.readFileSync(path.join(dir, 'FinanceProfitPageV2.tsx'), 'utf8');

  assert.match(cssSrc, /\.fin-v2-drawer--form \.fin-v2-drawer-body,\s*\.fin-v2-drawer--debt \.fin-v2-drawer-body\s*\{\s*overflow-y:\s*auto;\s*\}/, 'Form and debt drawer bodies must allow vertical scrolling');
  assert.ok(cssSrc.includes('white-space: nowrap; flex-shrink: 0;'), 'Finance pagination total label must not wrap');
  assert.ok(bkDrawerSrc.includes('<UiDescriptions') && bkDrawerSrc.includes('fin-v2-view-sheet') && bkDrawerSrc.includes('isViewMode ? renderViewModeContent() :'), 'Bookkeeping view mode must render clean read-only descriptions without form controls or red stars');
  assert.ok(bkSrc.includes('handleSwitchCreateKind') && bkSrc.includes('formatPlainMoneyExact') && bkSrc.includes('formatSignedYuan'), 'Bookkeeping must sync baseline/hash on create-kind switch, strip ¥ from table amounts, and keep ¥ in footer summary');
  assert.ok(accSrc.includes('if (jumpMethodId)') && accSrc.includes('placeholder="搜索账户 / 尾号"') && accSrc.includes('formatPlainMoneyExact') && accSrc.includes('formatYuanExact'), 'Fund accounts must filter main table by jumpMethodId, shorten placeholder, strip ¥ from table cells, and keep ¥ in KPI/footer');
  assert.ok(rcSrc.includes('placeholder="选择单位直达明细"') && rcSrc.includes('getOrCreatePendingDebtKey(accountScope,') && rcSrc.includes('formatPlainMoneyExact'), 'Reconciliation must shorten party-jump placeholder, scope pending debt keys by account, and strip ¥ from summary table');
  assert.ok(!profitSrc.includes('useWarehouseHistory') && !profitSrc.includes('recentIds') && profitSrc.includes('formatPlainMoneyExact') && profitSrc.includes('formatYuanExact'), 'Profit report must never use warehouse recent history, must strip ¥ from table cells, and keep ¥ in KPI/bridge');
  const sharedSrc = fs.readFileSync(path.join(dir, 'finance-v2-shared.tsx'), 'utf8');
  assert.ok(sharedSrc.includes('new AbortController()') && sharedSrc.includes('useAbortableRef') && sharedSrc.includes('useMemo(() => ({ ref, abort, next }), [abort, next])') && sharedSrc.includes('useExportGuard') && sharedSrc.includes('setExporting(false)'), 'finance-v2-shared must implement memoized AbortController and exporting guard hooks (prevent unstable ref render loops)');
  for (const [name, src] of [['bookkeeping', bkSrc], ['accounts', accSrc], ['reconciliation', rcSrc], ['profit', profitSrc]] as const) {
    assert.ok(src.includes('useAbortableRef()'), `${name} page must wire useAbortableRef cancellation`);
    assert.ok(src.includes('useExportGuard('), `${name} page must guard all exports with useExportGuard`);
  }
});

import { annualBook, fixedBook, timesheetBook, WAREHOUSE_FIXED_NAMES } from "../../../packages/domain/src/warehouse-payroll.ts";
import { recalculateMatrix } from "../src/v2/pages/finance/payroll-formula.ts";

test("fixed warehouse salary preserves cents, includes adjustments and leaves missing salaries blank", () => {
  const amounts = new Map([[WAREHOUSE_FIXED_NAMES[0]!, 100.12], [WAREHOUSE_FIXED_NAMES[7]!, 28.88]]);
  const cells = fixedBook(amounts).sheets.payroll.cellData;
  cells[2]![2] = { v: -5 };
  const result = recalculateMatrix(cells);
  assert.equal(result[2]?.[3]?.v, 95.12);
  assert.equal(result[3]?.[3]?.v, "");
  assert.equal(result[10]?.[3]?.v, 124);
});

test("warehouse time blocks count the last day once across leap, short and full months", () => {
  for (const [month, days] of [["2024-02",29],["2025-02",28],["2026-04",30],["2026-10",31]] as const) {
    const cells = timesheetBook(month).sheets.payroll.cellData;
    const last = days + 3;
    assert.equal(cells[last]?.[0]?.v, days+"日");
    for (const row of [2,14,last]) {
      cells[row]![1] = { v: 8.5 }; cells[row]![2] = { v: 12 };
      cells[row]![3] = { v: 13 }; cells[row]![4] = { v: 17 };
    }
    const result = recalculateMatrix(cells);
    assert.equal(result[last+1]?.[5]?.v, 7.5);
    assert.equal(result[last+2]?.[5]?.v, 22.5);
  }
});

test("warehouse annual sheets leave future pay blank and round only filled months", () => {
  for (const hourly of [true,false]) {
    const sheet = annualBook('2026',hourly).sheets.payroll, net = hourly ? 7 : 15;
    assert.equal(sheet.columnCount,hourly ? 8 : net+2);
    const cells = sheet.cellData;
    if (hourly) {
      assert.deepEqual(Object.values(cells[0]!).map(c=>c.v), ['月份','考勤','','计时','','','调整','实付工资']);
      assert.deepEqual(Object.values(cells[1]!).map(c=>c.v), ['','出勤天数','月休','工时','时薪','计时金额','应补/扣','']);
      assert.ok(Object.values(cells).every(row => Object.keys(row).length === 8));
    }
    assert.equal(cells[0]?.[net]?.v,'实付工资');
    assert.equal(cells[1]?.[net]?.v,'');
    assert.ok(sheet.mergeData.every(m => m.startColumn > 0));
    assert.equal(recalculateMatrix(cells)[13]?.[net]?.v,'');
    cells[12]![3] = { v:7.2 };
    if (hourly) assert.equal(recalculateMatrix(cells)[12]?.[5]?.v,'');
    cells[12]![4] = { v:11 };
    if (hourly) cells[12]![6] = { v:-1 };
    const result = recalculateMatrix(cells);
    assert.equal(result[12]?.[net]?.v,hourly ? 79 : 19);
    assert.equal(result[14]?.[net]?.v,result[12]?.[net]?.v);
  }
});

import { gridColumns, gridSpans, payrollSnapshot, timeBand } from '../src/v2/pages/finance/payroll-formula.ts';
import { warehouseBook } from '../../../packages/domain/src/warehouse-payroll.ts';

test('both warehouse grids collapse blank headers and trim only trailing timesheet columns', () => {
  const fixed = fixedBook(new Map()).sheets.payroll;
  assert.equal(gridSpans(fixed.cellData,[0,1,2,3],fixed.mergeData,false).hasSubHeader,false);
  assert.equal(fixed.cellData[10]?.[1]?.f,'=SUM(B3:B10)');
  const rows = [['旧表'],['上班时间','',1,'','小计'],['上午','上班','9:00'],['','下班'],['','小计',0],['合计上班时间'],['原图备注','','','','',0]];
  const sheet = warehouseBook('计时出勤表',rows.map(row=>row.concat(Array(22-row.length).fill('')))).sheets.payroll;
  const {matrix,timesheet}=payrollSnapshot(sheet.cellData);
  assert.equal(timesheet,true);
  assert.deepEqual(rows.map((_,r)=>timeBand(matrix[r]!,r)),['time-title','time-date','time-punch','time-punch','time-sub','time-total','time-note']);
  for (const history of [true,false]) {
    const {visibleCols}=gridColumns(matrix,rows.map((_,r)=>r),timesheet,true,history);
    assert.deepEqual(visibleCols,[0,1,2,3,4,5]);
    const spans=gridSpans(matrix,visibleCols,sheet.mergeData,timesheet);
    assert.equal(spans.hasSubHeader,true);
    assert.equal(spans.mergeStart.get('0:0')?.colSpan,6);
  }
});

test('hourly history keeps original net and excludes the source remark from all rows',()=>{
  const row = ['2026-01',20,2,...Array(8).fill(''),12,20,240,'',-10,'',5,235,'原备注'];
  const sheet = annualBook('2026',true,[row],1).sheets.payroll;
  assert.deepEqual(Object.values(sheet.cellData[2]!).map(c=>c.v),['2026-01',20,2,12,20,240,-5,235]);
  assert.equal(recalculateMatrix(sheet.cellData)[3]?.[7]?.v,235);
});

import { parseTimesheetPaste } from "../../../packages/domain/src/warehouse-payroll.ts";
const pasteAttendance = (text: string) => parseTimesheetPaste(text, "2026-04", "王姐");

test("timesheet TSV converts handwritten hours and computes live formulas", () => {
  const result = pasteAttendance("日期\t上午上班\t上午下班\t下午上班\t下午下班\t备注\n1\t8.05\t12.10\t1.00\t6.20\t");
  assert.equal(result.daysCount, 1);
  assert.deepEqual(result.warnings, []);
  assert.equal(result.totalHours, 9.41);
  const raw = result.workbook.sheets.payroll.cellData;
  assert.equal(raw[0]?.[0]?.v, "多立方员工2026年04月份临时工计时出勤记录 王姐");
  assert.match(String(raw[4]?.[2]?.f ?? ""), /^=IF\(C3>0/);
  assert.equal(raw[8]?.[2]?.f, "=ROUND(C5+C8,2)");
  assert.equal(raw[26]?.[14]?.f, "=ROUND(SUM(N9,N18,N27),2)");
  const cells = recalculateMatrix(raw);
  assert.deepEqual(Array.from({length:8}, (_,i) => cells[i+1]?.[2]?.v),
    [1,"8:05","12:10",4.08,"13:00","18:20",5.33,9.41]);
  assert.equal(cells[26]?.[14]?.v, 9.41);
});

test("timesheet Markdown keeps notes in their blocks without adjusting totals", () => {
  const result = pasteAttendance(`| 日期 | 上午上班 | 上午下班 | 下午上班 | 下午下班 | 备注 |
|---|---|---|---|---|---|
| 1 | 8：10 | 12:10 | | | +15分钟 |
| 12日 | | | 12:30 | 6:30 | 扣一小时接孩子 |`);
  assert.equal(result.daysCount, 2);
  assert.equal(result.totalHours, 10);
  assert.deepEqual(result.warnings, [{day:1,reason:"+15分钟"},{day:12,reason:"扣一小时接孩子"}]);
  const cells = result.workbook.sheets.payroll.cellData;
  assert.equal(cells[9]?.[2]?.v, "+15分钟");
  assert.equal(cells[18]?.[2]?.v, "扣一小时接孩子");
});

test("timesheet CSV flags incomplete, invalid, reversed, zero and excessive shifts", () => {
  const result = pasteAttendance("1,8:00,,,,\n2,,,13:60,17:00,\n3,10:00,9:00,,,\n4,,,2:00,2:00,\n5,6:00,12:00,13:00,20:00,\n31,8:00,12:00,,,");
  assert.deepEqual(result.warnings.map(w => w.day), [1,2,3,4,5]);
  assert.match(result.warnings[0]!.reason,/缺少/);
  assert.match(result.warnings[1]!.reason,/无效/);
  assert.equal(result.totalHours, 13);
  assert.equal(result.daysCount, 5);
  assert.equal(pasteAttendance("[{").daysCount, 0);
});

test("timesheet JSON aligns all 3 blocks and sums cumulative hours in O27", () => {
  const result = pasteAttendance(JSON.stringify([1,11,12,22,23,30].map((day,i) =>
    ({day,amIn:"6:00",amOut:(7+i)+":00",pmIn:"1:00",pmOut:"2:00",note:""}))));
  const cells = recalculateMatrix(result.workbook.sheets.payroll.cellData);
  for (const [row,first,last,lastCol,hours] of [[1,1,11,12,5],[10,12,22,12,9],[19,23,30,9,13]] as const) {
    assert.equal(cells[row]?.[2]?.v,first);
    assert.equal(cells[row]?.[lastCol]?.v,last);
    assert.equal(cells[row]?.[13]?.v,"小计");
    assert.equal(cells[row+7]?.[13]?.v,hours);
  }
  assert.equal(cells[19]?.[14]?.v,"累计上班时间");
  assert.equal(cells[26]?.[14]?.v,27);
  assert.equal(result.totalHours,27);
});

test("annualBook preserves unit-rate headers and auto-calculates future fulltime rows from attendance", () => {
  const sheet = annualBook('2026', false, [['2026-10',29,2,4050,400,'',928,50,1000,'',6428,6,19,114,6542,-1879.77,-449.1,'',4213,'']], 11, '陈建华 仓库年度工资',
    { base: 4050, noRest: 400, mealPerDay: 32, phone: 50, social: 1000, hourly: 19 }).sheets.payroll;
  assert.equal(sheet.cellData[1]?.[3]?.v, '基本工资 4050元');
  assert.equal(sheet.cellData[1]?.[6]?.v, '伙食补贴 32元/天');
  assert.equal(sheet.cellData[1]?.[12]?.v, '时薪 19元/时');
  sheet.cellData[3]![1] = { v: 29 };
  sheet.cellData[3]![2] = { v: 2 };
  const calc = recalculateMatrix(sheet.cellData);
  assert.equal(calc[3]?.[3]?.v, 4050);
  assert.equal(calc[3]?.[6]?.v, 928);
  assert.equal(calc[3]?.[10]?.v, 6428);
  sheet.cellData[3]![1] = { v: 25 };
  const partial = recalculateMatrix(sheet.cellData);
  assert.equal(partial[3]?.[3]?.v, 3616.07);
  assert.equal(partial[3]?.[6]?.v, 800);
});

test("timesheet long note rows span full width and redundant Excel day-fraction totals in note rows are stripped", () => {
  const rows = [
    ['多立方员工2026年10月份临时工计时出勤记录 汪文花'],
    ['上班时间', '', 1, 2, '小计', '累计上班时间'],
    ['上午', '上班', '8:30', '', '/', '/'],
    ['', '下班', '12:10', '', '/', '/'],
    ['', '小计', 3.67, 0, 3.67, ''],
    ['每日合计工时', '', 9.08, 0, 35.22, 108.08],
    ['备注', '', '', '-40分', '', '4.50347222222222'],
    ['原图备注：扣120分钟搞卫生；累计上班时间为打卡时长，未扣此项。', '', '', '', '', ''],
    ['每日合计工时', '', 0, 0, 0, 0],
    ['备注', '', '', '-8.85', '请假', '0'],
  ];
  const sheet = warehouseBook('仓库计时出勤表', rows).sheets.payroll;
  const { matrix, timesheet } = payrollSnapshot(sheet.cellData);
  assert.equal(timesheet, true);
  // 4.50347222222222 * 24 ≈ 108.08 matches row above and is cleared, while genuine remarks remain intact
  assert.equal(matrix[6]?.[5]?.v, '');
  assert.equal(matrix[6]?.[3]?.v, '-40分');
  assert.equal(matrix[9]?.[5]?.v, '');
  assert.equal(matrix[9]?.[3]?.v, '-8.85');
  assert.equal(matrix[9]?.[4]?.v, '请假');

  const { visibleCols } = gridColumns(matrix, rows.map((_, r) => r), true, false, true);
  const spans = gridSpans(matrix, visibleCols, sheet.mergeData, true);
  // Standalone long note row spans the full visible table width instead of stretching column 0
  assert.equal(spans.mergeStart.get('7:0')?.colSpan, visibleCols.length);
  assert.equal(spans.mergeCovered.has('7:1'), true);
  // Regular '备注' row stays unmerged so column-aligned remarks stay under their columns
  assert.equal(spans.mergeStart.has('6:0'), false);

  const roSrc = fs.readFileSync(path.join(ROOT, 'apps/web/src/v2/pages/finance/PayrollReadOnlyGrid.tsx'), 'utf8');
  assert.ok(roSrc.includes('c === 0 && !timesheet && !(span?.colSpan && span.colSpan > 1)'), 'Read-only timesheet grid must not freeze column 0 over subsequent columns');
});

test('Hefei mall payroll template includes 岗位津贴（店长补贴） under 基础薪资 and stays visible when hiding empty cols', async () => {
  const { makePayrollWorkbook } = await import('../src/v2/pages/finance/payroll-formula.ts');
  const hefeiBook = makePayrollWorkbook('mall', { includePositionAllowance: true }) as {
    sheets: { payroll: { columnCount: number; cellData: Record<string, Record<string, { v?: unknown }>>; mergeData: Array<{ startColumn: number; endColumn: number }> } };
  };
  const defaultBook = makePayrollWorkbook('mall') as {
    sheets: { payroll: { columnCount: number; cellData: Record<string, Record<string, { v?: unknown }>>; mergeData: Array<{ startColumn: number; endColumn: number }> } };
  };

  const hf = hefeiBook.sheets.payroll;
  const def = defaultBook.sheets.payroll;
  assert.equal(hf.columnCount, def.columnCount + 1);
  assert.equal(hf.cellData['0']?.['2']?.v, '基础薪资');
  assert.equal(hf.cellData['1']?.['2']?.v, '底薪');
  assert.equal(hf.cellData['1']?.['3']?.v, '其他薪资');
  assert.equal(hf.cellData['1']?.['4']?.v, '岗位津贴（店长补贴）');
  assert.equal(hf.cellData['1']?.['5']?.v, '社保补贴/扣款');
  assert.deepEqual(hf.mergeData[1], { startRow: 0, endRow: 0, startColumn: 2, endColumn: 4 });
  assert.equal(def.cellData['1']?.['4']?.v, '社保补贴/扣款');
  assert.deepEqual(def.mergeData[1], { startRow: 0, endRow: 0, startColumn: 2, endColumn: 3 });

  const matrix = { ...hf.cellData, '2': { '0': { v: '刘淑玲' }, '1': { v: 8 }, '2': { v: 560 }, '3': { v: 240 }, '21': { v: 1361 } } };
  const { visibleCols } = gridColumns(matrix, [0, 1, 2], false, true, false);
  assert.ok(visibleCols.includes(4), '岗位津贴（店长补贴） column must stay visible even when empty under hideEmptyCols');
  assert.ok(!visibleCols.includes(12), 'Empty non-core column 高温补贴 remains hidden');

  const pageSrc = fs.readFileSync(path.join(ROOT, 'apps/web/src/v2/pages/finance/FinancePayrollPageV2.tsx'), 'utf8');
  assert.match(pageSrc, /includePositionAllowance=\{isMall && inferWarehouseCity\(currentStore\?\.name \?\? ''\) === '合肥'\}/);
});

test('insertPayrollColumn inherits group merges, shifts formulas, and deletePayrollColumn preserves group titles', async () => {
  const { makePayrollWorkbook, insertPayrollColumn, deletePayrollColumn } = await import('../src/v2/pages/finance/payroll-formula.ts');
  const book = makePayrollWorkbook('mall') as {
    sheets: { payroll: { cellData: Record<string, Record<string, { v?: unknown; f?: string; s?: unknown }>>; mergeData: Array<{ startRow: number; endRow: number; startColumn: number; endColumn: number }> } };
  };
  const baseMatrix = {
    ...book.sheets.payroll.cellData,
    '2': { '0': { v: '刘淑玲' }, '2': { v: 560 }, '3': { v: 240 }, '4': { v: 266 }, '5': { f: '=SUM(C3:E3)', v: 1066 } },
  };
  const baseMerges = book.sheets.payroll.mergeData;

  // Insert on right of 其他薪资 (col 3 -> atCol 4, anchorCol 3): extends 基础薪资 (2..4) and shifts SUM(C3:E3) -> SUM(C3:F3)
  const inserted = insertPayrollColumn(baseMatrix, baseMerges, 4, '岗位津贴（店长补贴）', 3);
  assert.equal(inserted.matrix['0']?.['2']?.v, '基础薪资');
  assert.equal(inserted.matrix['0']?.['4']?.v, '');
  assert.equal(inserted.matrix['1']?.['4']?.v, '岗位津贴（店长补贴）');
  assert.equal(inserted.matrix['1']?.['5']?.v, '社保补贴/扣款');
  assert.equal(inserted.matrix['2']?.['6']?.f, '=SUM(C3:F3)');
  assert.deepEqual(inserted.merges[1], { startRow: 0, endRow: 0, startColumn: 2, endColumn: 4 });
  assert.deepEqual(inserted.merges[2], { startRow: 0, endRow: 0, startColumn: 7, endColumn: 8 });

  // Delete leftmost col of 基础薪资 (col 2): preserves 基础薪资 title on col 2 and shrinks merge to 2..3
  const deleted = deletePayrollColumn(inserted.matrix, inserted.merges, 2);
  assert.equal(deleted.matrix['0']?.['2']?.v, '基础薪资');
  assert.equal(deleted.matrix['1']?.['2']?.v, '其他薪资');
  assert.deepEqual(deleted.merges[1], { startRow: 0, endRow: 0, startColumn: 2, endColumn: 3 });

  // Verify PayrollUniverSheet handles Cmd+Z/Y via single window handler (no double-fire) and triggers onSheetChange on undo/redo
  const sheetSrc = fs.readFileSync(path.join(ROOT, 'apps/web/src/v2/pages/finance/PayrollUniverSheet.tsx'), 'utf8');
  assert.equal((sheetSrc.match(/\bundo\(\);/g) ?? []).length, 1, 'undo() must be invoked in a single keydown handler');
  assert.equal((sheetSrc.match(/\bredo\(\);/g) ?? []).length, 1, 'redo() must be invoked in a single keydown handler');
  assert.match(sheetSrc, /const undo = useCallback\(\(\) => \{[\s\S]*?onSheetChangeRef\.current\?\.\(\);[\s\S]*?\}, \[\]\);/);
  assert.match(sheetSrc, /const redo = useCallback\(\(\) => \{[\s\S]*?onSheetChangeRef\.current\?\.\(\);[\s\S]*?\}, \[\]\);/);
});

test('finance exports use the accepted response filters and are disabled during each list or detail request', () => {
  const page = (name: string) => fs.readFileSync(path.join(ROOT, 'apps/web/src/v2/pages/finance', 'Finance' + name + 'PageV2.tsx'), 'utf8');
  for (const name of ['Bookkeeping', 'Accounts', 'Reconciliation', 'Profit']) {
    const src = page(name);
    assert.match(src, /setResult\(\{ (?:data|report: re[sp]), applied: requested/);
    assert.doesNotMatch(src, /setApplied\(/);
    assert.match(src, /disabled=\{[^}]*loading \|\| exporting/);
  }
  assert.match(page('Bookkeeping'), /docKinds: result.queryKinds, status: 'ALL', dateFrom: applied.dateFrom/);
  assert.match(page('Profit'), /经营利润表_\$\{applied.dateFrom/);
  assert.match(page('Accounts'), /!ledger \|\| ledgerLoading \|\| exporting/);
  assert.match(page('Reconciliation'), /!statement \|\| stmtLoading \|\| exporting/);
  assert.match(page('Reconciliation'), /!debtPageData \|\| debtListLoading \|\| exporting/);
  assert.match(page('Reconciliation'), /setDebtResult\(\{ debtPageData: res, debtApplied: debtRequested/);
});

test('profit keeps A export and dirty hint while B loads or fails, then accepts B on retry', async () => {
  const { createRequire } = await import('node:module');
  const { JSDOM } = createRequire(import.meta.url)('jsdom');
  const { build } = await import('esbuild');
  const bundle = await build({
    stdin: { resolveDir: import.meta.dirname, loader: 'tsx', contents: `
      import { createRoot } from 'react-dom/client';
      import { FinanceProfitPageV2 } from '../src/v2/pages/finance/FinanceProfitPageV2.tsx';
      export const root = createRoot(document.getElementById('root'));
      const http = { origin: 'https://erp.invalid', basePath: '/api', fetch: window.fetch };
      root.render(<FinanceProfitPageV2 principal={{role:'ADMIN',roles:['ADMIN']}} session={{ http }} />);
    ` },
    bundle: true, write: false, format: 'iife', globalName: 'profitTest', jsx: 'automatic',
    define: { 'process.env.NODE_ENV': '"production"' }, loader: { '.css': 'empty' },
  });
  const dom = new JSDOM('<div id="root"></div>', { url: 'https://erp.invalid/', pretendToBeVisual: true, runScripts: 'outside-only' });
  const w = dom.window;
  w.eval('const RealDate = Date; window.Date = class extends RealDate { constructor(...args) { super(...(args.length ? args : [2026, 5, 15])); } }');
  w.ResizeObserver = class { observe() {} disconnect() {} unobserve() {} };
  const pending: Array<(r: Response) => void> = [];
  w.fetch = (url: string) => url.includes('/profit/query')
    ? new Promise<Response>(resolve => pending.push(resolve)) : Promise.resolve(Response.json({ halls: [] }));
  const app = w.eval(bundle.outputFiles[0]!.text + '\nprofitTest');
  const button = (text: string) => [...w.document.querySelectorAll('button')].find(b => b.textContent.trim() === text);
  const dirty = () => w.document.body.textContent.includes('筛选条件已修改');
  const wait = async (ready: () => boolean) => {
    for (let i = 0; i < 200 && !ready(); i++) await new Promise(r => setTimeout(r, 10));
    assert.ok(ready(), w.document.body.textContent);
  };
  const ok = () => Response.json({ rows: [], summary: { netProfit: '123.00' } });
  try {
    await wait(() => pending.length === 1);
    pending.shift()!(ok());
    await wait(() => button('导出 Excel')?.disabled === false);
    button('按月').click();
    await wait(dirty);
    button('查询').click();
    await wait(() => pending.length === 1 && button('导出 Excel').disabled);
    assert.ok(dirty());
    pending.shift()!(Response.json({}, { status: 500 }));
    await wait(() => !!button('重试') && !button('导出 Excel').disabled);
    assert.ok(dirty());
    assert.match(w.document.body.textContent, /123/);
    button('重试').click();
    await wait(() => pending.length === 1);
    pending.shift()!(ok());
    await wait(() => !dirty() && !button('导出 Excel').disabled);
  } finally { app.root.unmount(); w.close(); }
});

test('payroll summary keeps the store during loading and ignores stale month and cap responses', async () => {
  const { createRequire } = await import('node:module');
  const { JSDOM } = createRequire(import.meta.url)('jsdom');
  const { build } = await import('esbuild');
  const bundle = await build({
    stdin: { resolveDir: import.meta.dirname, loader: 'tsx', contents: `
      import { createRoot } from 'react-dom/client';
      import { PayrollSummaryTabV2 } from '../src/v2/pages/finance/PayrollSummaryTabV2.tsx';
      export const root = createRoot(document.getElementById('root'));
      export const cache = { summaries: new Map(), revision: 0 };
      export function show(month, publicCapMinor) {
        root.render(<PayrollSummaryTabV2 client={window.client} month={month} publicCapMinor={publicCapMinor}
          cache={cache} invalidate={()=>{}} filters={{store:'A店', account:'', unpaidOnly:false}}
          onFiltersChange={window.patch} />);
      }
    ` },
    bundle: true, write: false, format: 'iife', globalName: 'summaryTest', jsx: 'automatic',
    define: { 'process.env.NODE_ENV': '"production"' }, loader: { '.css': 'empty' },
  });
  const w = new JSDOM('<div id="root"></div>', { url: 'https://erp.invalid/', pretendToBeVisual: true, runScripts: 'outside-only' }).window;
  w.ResizeObserver = class { observe() {} disconnect() {} unobserve() {} };
  const pending: Array<(splits: object[]) => void> = [];
  const stores: string[] = [];
  w.patch = (patch: { store: string }) => stores.push(patch.store);
  w.client = { post: (_: string, { periodMonth }: { periodMonth: string }) =>
    new Promise(resolve => pending.push(splits => resolve({ periodMonth, splits, totals: {} }))) };
  const app = w.eval(bundle.outputFiles[0]!.text + '\nsummaryTest');
  const wait = async (ready: () => boolean) => {
    for (let i = 0; i < 200 && !ready(); i++) await new Promise(r => setTimeout(r, 10));
    assert.ok(ready(), w.document.body.textContent);
  };
  try {
    app.show('2026-10', 400000);
    await wait(() => pending.length === 1);
    app.show('2026-11', 400000);
    await wait(() => pending.length === 2);
    app.show('2026-11', 500000);
    await wait(() => pending.length === 3);
    pending[2]!([{ employeeId: '1', employeeName: '当月员工', storeNamesSummary: 'A店', payableMinor: 100 }]);
    await wait(() => w.document.body.textContent.includes('当月员工'));
    pending[0]!([]);
    pending[1]!([]);
    await new Promise(r => w.requestAnimationFrame(() => w.requestAnimationFrame(r)));
    assert.ok(w.document.body.textContent.includes('当月员工'));
    app.show('2026-12', 500000);
    await wait(() => pending.length === 4 && !w.document.body.textContent.includes('当月员工'));
    assert.deepEqual(stores, []);
    const other = { employeeId: '2', employeeName: '其他员工', storeNamesSummary: 'B店', payableMinor: 200 };
    const selected = { employeeId: '1', employeeName: '原门店员工', storeNamesSummary: 'A店', payableMinor: 123400 };
    const table = () => w.document.querySelector('.payroll-summary-table').textContent;
    const storeLabel = () => w.document.querySelector('.payroll-summary-progress .arco-select').textContent;
    pending[3]!([other]);
    await wait(() => table().includes('其他员工') && storeLabel().includes('全部门店/仓库'));
    app.show('2026-11', 500000);
    await wait(() => pending.length === 5 && table().includes('当月员工'));
    pending[4]!([selected, other]);
    await wait(() => table().includes('原门店员工') && storeLabel().includes('A店'));
    assert.ok(!table().includes('其他员工'));
    assert.ok(table().includes('1,234'));
    app.cache.summaries.clear();
    app.cache.revision++;
    app.show('2026-11', 600000);
    await wait(() => pending.length === 6);
    assert.ok(!table().includes('1,234') && !table().includes('原门店员工'));
    pending[5]!([other]);
    await wait(() => table().includes('其他员工'));
    assert.deepEqual(stores, []);
  } finally { app.root.unmount(); w.close(); }
});

test('payroll guards pending, saving and failed edits, rolls back external tabs and waits for retry', async () => {
  const { createRequire } = await import('node:module');
  const { JSDOM } = createRequire(import.meta.url)('jsdom');
  const { build } = await import('esbuild');
  const bundle = await build({
    stdin: { resolveDir: import.meta.dirname, loader: 'tsx', contents: `
      import { createRoot } from 'react-dom/client';
      import '@arco-design/web-react/es/_util/react-19-adapter';
      import { FinancePayrollPageV2 } from '../src/v2/pages/finance/FinancePayrollPageV2.tsx';
      const http = { origin: 'https://erp.invalid', basePath: '/api', fetch: window.fetch };
      export const root = createRoot(document.getElementById('root'));
      export function show(tab) {
        root.render(<FinancePayrollPageV2 session={{http}} principal={{accountId:'A'}} initialRoute={{tab}}
          registerLeaveGuard={fn => window.guard = fn} onRouteChange={route => window.rollback = route.tab} />);
      }
    ` },
    plugins: [{ name: 'sheet', setup(b) {
      b.onResolve({ filter: /PayrollUniverSheet\.tsx$/ }, () => ({ path: 'sheet', namespace: 'mock' }));
      b.onLoad({ filter: /.*/, namespace: 'mock' }, () => ({ resolveDir: import.meta.dirname, contents: `
        import { forwardRef, useImperativeHandle } from 'react';
        export const PayrollReadOnlyGrid = () => null;
        export const PayrollUniverSheet = forwardRef((props, ref) => {
          useImperativeHandle(ref, () => ({
            getSnapshotAndEntries: () => ({workbook:{}, entries:[]}),
            hasUncommittedDraft: () => Boolean(window.dirty),
            discardUncommittedDraft: () => { window.dirty = false; },
          }));
          window.edit = props.onSheetChange;
          return null;
        });
      ` }));
    } }],
    bundle: true, write: false, format: 'iife', globalName: 'guardTest', jsx: 'automatic',
    define: { 'process.env.NODE_ENV': '"production"' }, loader: { '.css': 'empty' },
  });
  const w = new JSDOM('<div id="root"></div>', { url: 'https://erp.invalid/', pretendToBeVisual: true, runScripts: 'outside-only' }).window;
  w.ResizeObserver = class { observe() {} disconnect() {} unobserve() {} };
  const saves: Array<(res: Response) => void> = [];
  w.fetch = async (url: string, init: { body: string }) => {
    const { periodMonth } = JSON.parse(init.body);
    if (url.endsWith('/bootstrap')) return Response.json({ periodMonth, stores: [{ id: 's', name: 'A店', status: 'OPEN' }] });
    if (url.endsWith('/mall-sheet/save')) return new Promise<Response>(resolve => saves.push(resolve));
    return Response.json({ periodMonth, splits: [], totals: {} });
  };
  const app = w.eval(bundle.outputFiles[0]!.text + '\nguardTest');
  const wait = async (ready: () => boolean) => {
    for (let i = 0; i < 200 && !ready(); i++) await new Promise(r => setTimeout(r, 10));
    assert.ok(ready(), w.document.body.textContent);
  };
  try {
    app.show('sheet');
    await wait(() => !!w.edit);
    w.dirty = true;
    assert.equal(w.guard().canLeave, false);
    app.show('summary');
    await wait(() => w.rollback === 'sheet');
    assert.equal(saves.length, 0);
    w.guard().forceDiscard();
    assert.equal(w.dirty, false);
    w.rollback = undefined;
    assert.equal(w.guard().canLeave, true);
    w.edit();
    assert.equal(w.guard().canLeave, false);
    w.guard().forceDiscard();
    assert.equal(w.guard().canLeave, true);
    w.edit();
    app.show('staff');
    await wait(() => saves.length === 1);
    assert.equal(w.guard().canLeave, false);
    assert.match(w.guard().blockedTitle, /正在保存/);
    assert.equal(w.guard().forceDiscard, undefined);
    assert.equal(w.document.querySelector('.payroll-staff'), null);
    saves[0]!(Response.json({}, { status: 500 }));
    await wait(() => w.rollback === 'sheet');
    assert.equal(w.guard().canLeave, false);
    assert.equal(typeof w.guard().forceDiscard, 'function');
    app.show('summary');
    await wait(() => saves.length === 2);
    assert.equal(w.document.querySelector('.payroll-summary'), null);
    saves[1]!(Response.json({ sheetId: 'saved', version: 1 }));
    await wait(() => !!w.document.querySelector('.payroll-summary'));
    assert.equal(w.guard().canLeave, true);
  } finally { app.root.unmount(); w.close(); }
});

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
  clearPendingDocKey,
  computeDebtPreviewAfter,
  computePaymentOffsetPreview,
  computeQuickFillDebtAmount,
  computeWholeDayPagination,
  copyEditorAsNew,
  detailToEditor,
  editorDirtySnapshot,
  formatAccountsHash,
  formatBookkeepingHash,
  formatExactMoney,
  formatReconciliationHash,
  formatYuanExact,
  getOrCreatePendingDocKey,
  groupLedgerEntriesByDay,
  makeBlankEditor,
  monthDateRange,
  parseAccountsHash,
  parseBookkeepingHash,
  parseExactMoneyMinor,
  parseReconciliationHash,
  resolveCrossModuleHash,
  resolveSingleFilterChange,
  shiftMonthKey,
  shouldHideRetiredZeroProfitRow,
  toMinorBig,
} from '../src/v2/pages/finance/finance-v2-core.ts';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');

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

  // Copy as new clears amounts, resets date, flags disabled category
  const copied = copyEditorAsNew(editing, refs);
  assert.equal(copied.id, null);
  assert.equal(copied.lines[0]?.amount, '');
  assert.equal(copied.lines[0]?.categoryId, '');
  assert.equal(copied.lines[0]?.clearedDisabledRef, true);
  assert.ok(copied.copyWarning?.includes('费用项目已停用'));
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
    assert.ok(!src.includes('奈爵'), `${f} must not contain 奈爵 branding`);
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

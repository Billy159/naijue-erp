import type { FinanceDocumentDetail, FinanceDocumentDraftValues, FinanceDocumentListItem, FinanceReferencesResult, FundAccountLedgerEntry } from '../../../../../../packages/application/src/finance-ports.ts';
import type { FinanceAdjustDirection, FinanceDocKind, FinancePartyKind, FinanceScopeKind } from '../../../../../../packages/domain/src/finance.ts';
import { ADJUST_DIRECTION_LABELS, DOC_KIND_LABELS, todayIso } from '../../../finance/client.ts';
import { canAccessRoute, type V2RouteDefinition, type V2UnsavedPrompts } from '../../app/route-registry-core.ts';

export type FinanceRouteKey = 'finance/bookkeeping' | 'finance/profit' | 'finance/reconciliation' | 'finance/accounts';
export type BookkeepingTab = 'expenses' | 'receipts' | 'transfers';
export type BookkeepingDocKind = 'EXPENSE' | 'PAYMENT' | 'RECEIPT' | 'OTHER_INCOME' | 'ACCOUNT_TRANSFER';
export type ProfitDatePreset = 'THIS_MONTH' | 'LAST_MONTH' | 'THIS_QUARTER' | 'YTD';
export type FinanceCrossLinkKind = 'SALES' | 'PURCHASE' | 'PAYMENT' | 'RECEIPT' | 'EXPENSE' | 'OTHER_INCOME' | 'ACCOUNT_TRANSFER' | 'PRODUCT_EDIT';
export interface BookkeepingRouteState { readonly tab: BookkeepingTab; readonly docId: string | null; readonly createKind: BookkeepingDocKind | null; }
export interface ReconciliationRouteState { readonly tab: 'summary' | 'debts'; readonly partyKind: FinancePartyKind | null; readonly partyId: string | null; }
export interface AccountsRouteState { readonly accountId: string | null; }
export interface EmptyFinanceRouteState { readonly kind: 'default'; }
export interface LineDraft { readonly key: string; readonly categoryId: string; readonly amount: string; readonly purpose: string; readonly clearedDisabledRef?: boolean; }
export interface SettlementDraft { readonly key: string; readonly paymentAccountId: string; readonly paymentMethodId?: string | null | undefined; readonly amount: string; readonly clearedDisabledRef?: boolean; }
export interface BookkeepingEditorState {
  readonly id: string | null; readonly version: number | null; readonly status: 'DRAFT' | 'APPROVED' | 'VOID' | null;
  readonly mode: 'CREATE' | 'VIEW' | 'EDIT'; readonly copiedFromNumber: string | null; readonly copyWarning: string | null; readonly copySeq: number;
  readonly number: string | null; readonly sourceNumber: string | null; readonly creatorName: string | null;
  readonly docKind: BookkeepingDocKind; readonly businessDate: string; readonly scopeMode: 'HQ' | 'HALL'; readonly originalScopeKind: FinanceScopeKind | null; readonly hallId: string;
  readonly unpaidCredit: boolean; readonly isPartialCredit: boolean; readonly splitMode: boolean; readonly partyKey: string;
  readonly fromPaymentMethodId?: string | null | undefined; readonly fromAccountId: string;
  readonly toPaymentMethodId?: string | null | undefined; readonly toAccountId: string;
  readonly transferAmount: string; readonly discountAmount: string;
  readonly excludeFromProfit: boolean; readonly note: string; readonly lines: readonly LineDraft[]; readonly settlements: readonly SettlementDraft[];
}
export interface FundLedgerDayGroup { readonly businessDate: string; readonly entries: readonly FundAccountLedgerEntry[]; readonly inflowMinor: bigint; readonly outflowMinor: bigint; readonly netMinor: bigint; readonly closingBalanceMinor: bigint; }

export const nextDraftKey = () => `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
const readHashPath = (raw: string) => (raw.replace(/^#/, '').split('?')[0] ?? '').replace(/^\/+/, '');

export function parseBookkeepingHash(rawHash: string): BookkeepingRouteState {
  const path = readHashPath(rawHash);
  if (path === 'finance/bookkeeping/receipts') return { tab: 'receipts', docId: null, createKind: null };
  if (path === 'finance/bookkeeping/transfers') return { tab: 'transfers', docId: null, createKind: null };
  if (path === 'finance/bookkeeping/new/expense') return { tab: 'expenses', docId: null, createKind: 'EXPENSE' };
  if (path === 'finance/bookkeeping/new/payment') return { tab: 'expenses', docId: null, createKind: 'PAYMENT' };
  if (path === 'finance/bookkeeping/new/receipt') return { tab: 'receipts', docId: null, createKind: 'RECEIPT' };
  if (path === 'finance/bookkeeping/new/income') return { tab: 'receipts', docId: null, createKind: 'OTHER_INCOME' };
  if (path === 'finance/bookkeeping/new/transfer') return { tab: 'transfers', docId: null, createKind: 'ACCOUNT_TRANSFER' };
  if (path.startsWith('finance/bookkeeping/doc/')) {
    const rawId = path.slice('finance/bookkeeping/doc/'.length);
    if (rawId) { try { const id = decodeURIComponent(rawId); if (id) return { tab: 'expenses', docId: id, createKind: null }; } catch { return { tab: 'expenses', docId: null, createKind: null }; } }
  }
  return { tab: 'expenses', docId: null, createKind: null };
}
export function formatBookkeepingHash(s: BookkeepingRouteState): string {
  if (s.docId) return `#finance/bookkeeping/doc/${encodeURIComponent(s.docId)}`;
  if (s.createKind === 'EXPENSE') return '#finance/bookkeeping/new/expense';
  if (s.createKind === 'PAYMENT') return '#finance/bookkeeping/new/payment';
  if (s.createKind === 'RECEIPT') return '#finance/bookkeeping/new/receipt';
  if (s.createKind === 'OTHER_INCOME') return '#finance/bookkeeping/new/income';
  if (s.createKind === 'ACCOUNT_TRANSFER') return '#finance/bookkeeping/new/transfer';
  return s.tab === 'receipts' ? '#finance/bookkeeping/receipts' : s.tab === 'transfers' ? '#finance/bookkeeping/transfers' : '#finance/bookkeeping';
}
export const createFinanceRoutePrompts = (label: string, itemLabel = '财务单据'): V2UnsavedPrompts => ({
  documentLabel: label, leaveTitle: `这张${itemLabel}还没保存`, leaveBody: '刚才填写的内容还没存，直接离开会丢失，要继续离开吗？',
  passwordTitle: '修改密码前先确认', passwordBody: `当前${itemLabel}还有未保存的内容，将先关闭当前编辑页并打开修改密码窗口，刚才改的内容会丢失，要继续吗？`,
  logoutTitle: '退出登录前先确认', logoutBody: `当前${itemLabel}还有未保存的内容，退出后会丢失，要继续退出吗？`, forbiddenMessage: `当前账号无权查看${label}。`,
});
export function parseReconciliationHash(rawHash: string): ReconciliationRouteState {
  const path = readHashPath(rawHash);
  if (path === 'finance/reconciliation/debts') return { tab: 'debts', partyKind: null, partyId: null };
  if (path.startsWith('finance/reconciliation/party/')) {
    const rest = path.slice('finance/reconciliation/party/'.length).split('/');
    const rawKind = rest[0], rawId = rest[1];
    if ((rawKind === 'SUPPLIER' || rawKind === 'CUSTOMER') && rawId) {
      try { const id = decodeURIComponent(rawId); if (id) return { tab: 'summary', partyKind: rawKind, partyId: id }; }
      catch { return { tab: 'summary', partyKind: null, partyId: null }; }
    }
  }
  return { tab: 'summary', partyKind: null, partyId: null };
}
export function formatReconciliationHash(s: ReconciliationRouteState): string {
  if (s.partyKind && s.partyId) return `#finance/reconciliation/party/${s.partyKind}/${encodeURIComponent(s.partyId)}`;
  return s.tab === 'debts' ? '#finance/reconciliation/debts' : '#finance/reconciliation';
}
export function parseAccountsHash(rawHash: string): AccountsRouteState {
  const path = readHashPath(rawHash);
  if (path.startsWith('finance/accounts/ledger/')) {
    const rawId = path.slice('finance/accounts/ledger/'.length);
    if (rawId) { try { const id = decodeURIComponent(rawId); if (id) return { accountId: id }; } catch { return { accountId: null }; } }
  }
  return { accountId: null };
}
export function formatAccountsHash(s: AccountsRouteState): string {
  return s.accountId ? `#finance/accounts/ledger/${encodeURIComponent(s.accountId)}` : '#finance/accounts';
}
const parseEmpty = (): EmptyFinanceRouteState => ({ kind: 'default' });
export const FINANCE_V2_ROUTE_SPECS: readonly (Omit<V2RouteDefinition<any, null>, 'component'> & { readonly key: FinanceRouteKey; readonly component: null })[] = [
  { key: 'finance/bookkeeping', label: '财务记账', defaultHash: '#finance/bookkeeping', matchPath: p => p === 'finance' || p === 'finance/bookkeeping' || p.startsWith('finance/bookkeeping/'), parseHash: parseBookkeepingHash, formatHash: formatBookkeepingHash, canAccess: s => canAccessRoute('finance/bookkeeping', s), prompts: createFinanceRoutePrompts('财务记账', '财务单据'), component: null },
  { key: 'finance/profit', label: '经营利润表', defaultHash: '#finance/profit', matchPath: p => p === 'finance/profit', parseHash: parseEmpty, formatHash: () => '#finance/profit', canAccess: s => canAccessRoute('finance/profit', s), prompts: createFinanceRoutePrompts('经营利润表', '经营利润表'), component: null },
  { key: 'finance/reconciliation', label: '往来对账表', defaultHash: '#finance/reconciliation', matchPath: p => p === 'finance/reconciliation' || p.startsWith('finance/reconciliation/'), parseHash: parseReconciliationHash, formatHash: formatReconciliationHash, canAccess: s => canAccessRoute('finance/reconciliation', s), prompts: createFinanceRoutePrompts('往来对账表', '欠账单'), component: null },
  { key: 'finance/accounts', label: '资金余额与流水', defaultHash: '#finance/accounts', matchPath: p => p === 'finance/accounts' || p.startsWith('finance/accounts/'), parseHash: parseAccountsHash, formatHash: formatAccountsHash, canAccess: s => canAccessRoute('finance/accounts', s), prompts: createFinanceRoutePrompts('资金余额与流水', '资金流水'), component: null },
];
export function resolveCrossModuleHash(kind: FinanceCrossLinkKind, id: string | null | undefined, canViewPurchase: boolean): string | null {
  if (!id) return null;
  const enc = encodeURIComponent(id);
  if (kind === 'SALES') return `#sales/view/${enc}`;
  if (kind === 'PURCHASE') return canViewPurchase ? `#purchase/view/${enc}` : null;
  if (kind === 'PRODUCT_EDIT') return canViewPurchase ? `#products/edit/${enc}` : null;
  return (kind === 'PAYMENT' || kind === 'RECEIPT' || kind === 'EXPENSE' || kind === 'OTHER_INCOME' || kind === 'ACCOUNT_TRANSFER') ? `#finance/bookkeeping/doc/${enc}` : null;
}

const EXACT_MONEY_RE = /^(-)?(\d+)(?:\.(\d{1,2}))?$/;
export const parseExactMoneyMinor = (raw: string): bigint | null => { const m = EXACT_MONEY_RE.exec(raw.trim()); return m ? (m[1] ? -1n : 1n) * (BigInt(m[2]!) * 100n + BigInt((m[3] ?? '').padEnd(2, '0'))) : null; };
export const toMinorBig = (s: string | undefined | null): bigint => parseExactMoneyMinor(s ?? '0') ?? 0n;
export const absBigInt = (v: bigint): bigint => (v < 0n ? -v : v);
export const formatMinorDecimal = (minor: bigint): string => { const abs = absBigInt(minor); return `${minor < 0n ? '-' : ''}${abs / 100n}.${String(abs % 100n).padStart(2, '0')}`; };
export const formatExactMoney = (minor: bigint): string => { const abs = absBigInt(minor); return `${minor < 0n ? '-' : ''}${(abs / 100n).toString().replace(/\B(?=(\d{3})+(?!\d))/g, ',')}.${String(abs % 100n).padStart(2, '0')}`; };
export const formatSignedExactPlain = (minor: bigint): string => (minor === 0n ? '0.00' : minor > 0n ? `+${formatExactMoney(minor)}` : formatExactMoney(minor));
export const formatPlainMinor = (m: bigint): string => formatMinorDecimal(m);
export const formatPlainMoneyExact = (val: string | undefined | null, plusPos = false): string => {
  const m = toMinorBig(val);
  return m < 0n ? `-${formatExactMoney(-m)}` : m === 0n ? '0.00' : plusPos ? `+${formatExactMoney(m)}` : formatExactMoney(m);
};
export const formatSignedYuanMinor = (m: bigint): string => (m === 0n ? '¥0.00' : m > 0n ? `+¥${formatExactMoney(m)}` : `-¥${formatExactMoney(-m)}`);
export const formatYuanExact = (val: string | undefined | null, plusPos = false): string => { const m = toMinorBig(val); return m < 0n ? `-¥${formatExactMoney(-m)}` : m === 0n ? '¥0.00' : plusPos ? `+¥${formatExactMoney(m)}` : `¥${formatExactMoney(m)}`; };
export const isZeroDecimal = (s: string | undefined | null): boolean => !s || /^-?0+(?:\.0+)?$/.test(s.trim());
export const absDecimal = (s: string): string => { const t = s.trim(); return t.startsWith('-') ? t.slice(1) : t; };
export const negateDecimal = (s: string): string => { const t = s.trim(); return isZeroDecimal(t) ? '0.00' : t.startsWith('-') ? t.slice(1) : `-${t}`; };
export function sumMinorDrafts(items: readonly { readonly amount: string }[]): bigint { let t = 0n; for (const it of items) { const m = parseExactMoneyMinor(it.amount); if (m !== null) t += m; } return t; }

export function quickDateRange(preset: ProfitDatePreset, now: Date = new Date()): { readonly from: string; readonly to: string } {
  const y = now.getFullYear(), m = now.getMonth(), pad = (n: number) => String(n).padStart(2, '0'), fmt = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  if (preset === 'THIS_MONTH') return { from: `${y}-${pad(m + 1)}-01`, to: fmt(now) };
  if (preset === 'LAST_MONTH') return { from: fmt(new Date(y, m - 1, 1)), to: fmt(new Date(y, m, 0)) };
  if (preset === 'THIS_QUARTER') return { from: `${y}-${pad(Math.floor(m / 3) * 3 + 1)}-01`, to: fmt(now) };
  return { from: `${y}-01-01`, to: fmt(now) };
}
export function currentMonthKey(now: Date = new Date()): string {
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`;
}
export function shiftMonthKey(ym: string, delta: number): string {
  const m = /^(\d{4})-(\d{2})$/.exec(ym.trim());
  const baseY = m ? Number(m[1]) : new Date().getFullYear();
  const baseM = m ? Number(m[2]) - 1 : new Date().getMonth();
  const d = new Date(baseY, baseM + delta, 1);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
}
export function monthDateRange(ym: string): { readonly from: string; readonly to: string } {
  const m = /^(\d{4})-(\d{2})$/.exec(ym.trim());
  const y = m ? Number(m[1]) : new Date().getFullYear();
  const mon = m ? Number(m[2]) : new Date().getMonth() + 1;
  const pad = (n: number) => String(n).padStart(2, '0');
  const lastDay = new Date(y, mon, 0).getDate();
  return { from: `${y}-${pad(mon)}-01`, to: `${y}-${pad(mon)}-${pad(lastDay)}` };
}
export function shouldHideRetiredZeroProfitRow(row: { readonly enabled: boolean; readonly netSales: string; readonly operatingExpense: string }): boolean {
  return !row.enabled && toMinorBig(row.netSales) === 0n && toMinorBig(row.operatingExpense) === 0n;
}
export function computeWholeDayPagination(totalEntries: number, totalPages: number | undefined, pageSize: number, currentPage: number) {
  const safeSize = Number.isSafeInteger(pageSize) && pageSize > 0 ? pageSize : 200, safeEntries = Number.isSafeInteger(totalEntries) && totalEntries > 0 ? totalEntries : 0;
  if (safeEntries === 0) return { syntheticTotal: 0, effectivePages: 0, safePage: 1 };
  const effectivePages = totalPages !== undefined && Number.isSafeInteger(totalPages) && totalPages > 0 ? totalPages : Math.ceil(safeEntries / safeSize);
  return { syntheticTotal: effectivePages * safeSize, effectivePages, safePage: Math.min(Math.max(1, Number.isSafeInteger(currentPage) ? currentPage : 1), effectivePages) };
}
export function groupLedgerEntriesByDay(entries: readonly FundAccountLedgerEntry[]): readonly FundLedgerDayGroup[] {
  const groups: FundLedgerDayGroup[] = [];
  for (let i = 0; i < entries.length; ) {
    const businessDate = entries[i]!.businessDate, dayEntries: FundAccountLedgerEntry[] = [];
    let inflowMinor = 0n, outflowMinor = 0n, closingBalanceMinor = 0n;
    while (i < entries.length && entries[i]!.businessDate === businessDate) {
      const e = entries[i++]!, d = toMinorBig(e.delta);
      inflowMinor += e.inflow !== undefined ? toMinorBig(e.inflow) : (d > 0n ? d : 0n);
      outflowMinor += e.outflow !== undefined ? toMinorBig(e.outflow) : (d < 0n ? -d : 0n);
      closingBalanceMinor = toMinorBig(e.runningBalance); dayEntries.push(e);
    }
    groups.push({ businessDate, entries: dayEntries, inflowMinor, outflowMinor, netMinor: inflowMinor - outflowMinor, closingBalanceMinor });
  }
  return groups;
}

export const scopeDisplay = (item: FinanceDocumentListItem): string => item.docKind === 'EXPENSE' ? (item.scopeKind === 'HALL' ? (item.hallName ?? '营业厅') : '总部公共') : item.docKind === 'OTHER_INCOME' ? '总部公共' : item.partyName ? (item.partyKind === 'SUPPLIER' ? `${item.partyName}（供应商）` : item.partyName) : '—';
export const drawerTitleFor = (e: BookkeepingEditorState): string => e.id ? `${e.mode === 'VIEW' ? '查看' : '编辑'}${DOC_KIND_LABELS[e.docKind]}${e.number ? ` · ${e.number}` : ''}` : e.docKind === 'EXPENSE' ? '新建费用单（日常付款）' : e.docKind === 'PAYMENT' ? '新建付款单（付货款 / 退还往来款）' : e.docKind === 'RECEIPT' ? '新建收款单（收货款 / 收回往来款）' : e.docKind === 'OTHER_INCOME' ? '新建收入单（日常收款）' : '新建账户转账';

export function makeBlankEditor(kind: BookkeepingDocKind, refs: FinanceReferencesResult | null): BookkeepingEditorState {
  const firstAcc = refs?.accounts.find(a => a.enabled && a.group !== 'MALL_COUNTER') ?? refs?.accounts.find(a => a.enabled) ?? null;
  const firstExpCat = (refs?.recentExpenseCategoryIds ?? []).find(id => refs?.categories.some(c => c.id === id && c.enabled && c.isLeaf)) ?? refs?.categories.find(c => c.kind === 'EXPENSE' && c.enabled && c.isLeaf)?.id ?? '';
  return {
    id: null, version: null, status: null, mode: 'CREATE', copiedFromNumber: null, copyWarning: null, copySeq: 0,
    number: null, sourceNumber: null, creatorName: null, docKind: kind, businessDate: todayIso(), scopeMode: 'HQ', originalScopeKind: null, hallId: '',
    unpaidCredit: false, isPartialCredit: false, splitMode: false, partyKey: '', fromPaymentMethodId: null, fromAccountId: '', toPaymentMethodId: null, toAccountId: '', transferAmount: '', discountAmount: '', excludeFromProfit: false, note: '',
    lines: kind === 'EXPENSE' ? [{ key: nextDraftKey(), categoryId: firstExpCat, amount: '', purpose: '' }] : kind === 'OTHER_INCOME' ? [{ key: nextDraftKey(), categoryId: '', amount: '', purpose: '' }] : [],
    settlements: kind === 'ACCOUNT_TRANSFER' ? [] : [{ key: nextDraftKey(), paymentAccountId: firstAcc?.id ?? '', paymentMethodId: firstAcc?.paymentMethodId ?? null, amount: '' }],
  };
}
export function detailToEditor(d: FinanceDocumentDetail): BookkeepingEditorState {
  const kind: BookkeepingDocKind = (d.docKind === 'EXPENSE' || d.docKind === 'PAYMENT' || d.docKind === 'RECEIPT' || d.docKind === 'OTHER_INCOME' || d.docKind === 'ACCOUNT_TRANSFER') ? d.docKind : 'EXPENSE';
  const scopeMode: 'HQ' | 'HALL' = d.scopeKind === 'HALL' && d.hallId ? 'HALL' : 'HQ';
  return {
    id: d.id, version: d.version, status: d.status, mode: 'VIEW', copiedFromNumber: null, copyWarning: null, copySeq: 0,
    number: d.number, sourceNumber: d.sourceNumber, creatorName: d.creatorName, docKind: kind, businessDate: d.businessDate, scopeMode, originalScopeKind: d.scopeKind, hallId: scopeMode === 'HALL' ? (d.hallId ?? '') : '',
    unpaidCredit: kind === 'EXPENSE' && d.settlements.length === 0 && Boolean(d.partyId),
    isPartialCredit: kind === 'EXPENSE' && Boolean(d.partyId) && (d.settlements.length === 0 || sumMinorDrafts(d.settlements) !== sumMinorDrafts(d.lines)),
    splitMode: d.settlements.length > 1, partyKey: d.partyKind && d.partyId ? `${d.partyKind}:${d.partyId}` : '',
    fromPaymentMethodId: null, fromAccountId: d.fromAccountId ?? '', toPaymentMethodId: null, toAccountId: d.toAccountId ?? '', transferAmount: kind === 'ACCOUNT_TRANSFER' ? d.totalAmount : '',
    discountAmount: parseExactMoneyMinor(d.discountAmount) ? d.discountAmount : '', excludeFromProfit: d.excludeFromProfit, note: d.note ?? '',
    lines: d.lines.map(l => ({ key: l.id, categoryId: l.categoryId, amount: l.amount, purpose: l.purpose ?? '' })),
    settlements: d.settlements.length > 0 ? d.settlements.map(s => ({ key: s.id, paymentAccountId: s.paymentAccountId, paymentMethodId: s.paymentMethodId, amount: s.amount })) : kind === 'ACCOUNT_TRANSFER' ? [] : [{ key: nextDraftKey(), paymentAccountId: '', amount: '' }],
  };
}
export function copyEditorAsNew(source: BookkeepingEditorState, refs: FinanceReferencesResult | null): BookkeepingEditorState {
  const warnings: string[] = [];
  const hasParty = (key: string) => !refs || refs.parties.some(p => `${p.kind}:${p.id}` === key && p.enabled);
  const hasHall = (id: string) => !refs || refs.halls.some(h => h.id === id && h.enabled);
  const hasAcc = (id: string) => !refs || refs.accounts.some(a => a.id === id && a.enabled);
  const hasCat = (id: string, kind: 'EXPENSE' | 'INCOME') => !refs || refs.categories.some(c => c.id === id && c.kind === kind && c.enabled && c.isLeaf);
  const isPartyDoc = source.docKind === 'PAYMENT' || source.docKind === 'RECEIPT', scopeMode: 'HQ' | 'HALL' = source.docKind === 'EXPENSE' ? source.scopeMode : 'HQ';
  let partyKey = '', hallId = '', fromAccountId = '', toAccountId = '';
  if (isPartyDoc && source.partyKey) { if (hasParty(source.partyKey)) partyKey = source.partyKey; else warnings.push('往来单位已停用'); }
  if (source.docKind === 'EXPENSE' && scopeMode === 'HALL' && source.hallId) { if (hasHall(source.hallId)) hallId = source.hallId; else warnings.push('归属门店已撤柜'); }
  const catKind: 'EXPENSE' | 'INCOME' = source.docKind === 'EXPENSE' ? 'EXPENSE' : 'INCOME';
  const lines: LineDraft[] = (source.docKind === 'EXPENSE' || source.docKind === 'OTHER_INCOME')
    ? (source.lines.length > 0 ? source.lines : [{ key: nextDraftKey(), categoryId: '', amount: '', purpose: '' }]).map(l => {
      if (l.categoryId && !hasCat(l.categoryId, catKind)) { warnings.push(catKind === 'EXPENSE' ? '费用项目已停用' : '收入项目已停用'); return { key: nextDraftKey(), categoryId: '', amount: '', purpose: l.purpose, clearedDisabledRef: true }; }
      return { key: nextDraftKey(), categoryId: l.categoryId, amount: '', purpose: l.purpose };
    }) : [];
  const isLegacyCreditCopy = source.docKind === 'EXPENSE' && (source.unpaidCredit || source.isPartialCredit);
  const rawSettlements: SettlementDraft[] = source.docKind === 'ACCOUNT_TRANSFER' ? []
    : (isLegacyCreditCopy || source.unpaidCredit || source.settlements.length === 0)
      ? (warnings.push(isLegacyCreditCopy ? '原单为历史挂账费用（新单仅支持全额现付）' : '原单无付款账户'), [{ key: nextDraftKey(), paymentAccountId: '', paymentMethodId: null, amount: '', clearedDisabledRef: true }])
      : source.settlements.map(s => {
        if (s.paymentAccountId && !hasAcc(s.paymentAccountId)) { warnings.push('资金账户已停用'); return { key: nextDraftKey(), paymentAccountId: '', paymentMethodId: null, amount: '', clearedDisabledRef: true }; }
        return { key: nextDraftKey(), paymentAccountId: s.paymentAccountId, paymentMethodId: null, amount: '' };
      });
  if (source.docKind === 'ACCOUNT_TRANSFER') {
    if (source.fromAccountId) { if (hasAcc(source.fromAccountId)) fromAccountId = source.fromAccountId; else warnings.push('转出账户已停用'); }
    if (source.toAccountId) { if (hasAcc(source.toAccountId)) toAccountId = source.toAccountId; else warnings.push('转入账户已停用'); }
  }
  const uniq = [...new Set(warnings)];
  const whScopeNote = source.docKind === 'EXPENSE' && source.originalScopeKind === 'WAREHOUSE' ? '原单归属历史总仓，新单已按现行口径归入总部公共' : '';
  const copyWarning = uniq.length > 0
    ? `复制提示：${uniq.join('；')}，相关项已清空，请核对并重新选择${whScopeNote ? `；${whScopeNote}` : ''}`
    : (whScopeNote ? `复制提示：${whScopeNote}` : null);
  return { id: null, version: null, status: null, mode: 'CREATE', copiedFromNumber: source.number, copyWarning, copySeq: source.copySeq + 1, number: null, sourceNumber: null, creatorName: null, docKind: source.docKind, businessDate: todayIso(), scopeMode, originalScopeKind: null, hallId, unpaidCredit: false, isPartialCredit: false, splitMode: rawSettlements.length > 1, partyKey, fromPaymentMethodId: null, fromAccountId, toPaymentMethodId: null, toAccountId, transferAmount: '', discountAmount: '', excludeFromProfit: false, note: source.note, lines, settlements: rawSettlements };
}
export function transitionBookkeepingCreateKind(
  prev: BookkeepingEditorState,
  nextKind: 'EXPENSE' | 'PAYMENT' | 'RECEIPT' | 'OTHER_INCOME',
  refs: FinanceReferencesResult | null,
): BookkeepingEditorState {
  if (prev.docKind === nextKind) return prev;
  const firstExpCat = (refs?.recentExpenseCategoryIds ?? []).find(id => refs?.categories.some(c => c.id === id && c.enabled && c.isLeaf))
    ?? refs?.categories.find(c => c.kind === 'EXPENSE' && c.enabled && c.isLeaf)?.id
    ?? '';
  const nextLines = nextKind === 'EXPENSE' && prev.lines.length === 0
    ? [{ key: nextDraftKey(), categoryId: firstExpCat, amount: '', purpose: '' }]
    : nextKind === 'OTHER_INCOME' && prev.lines.length === 0
      ? [{ key: nextDraftKey(), categoryId: '', amount: '', purpose: '' }]
      : prev.lines;
  const toLineDoc = nextKind === 'EXPENSE' || nextKind === 'OTHER_INCOME';
  const lineSum = sumMinorDrafts(nextLines);
  const nextSet = toLineDoc && prev.settlements.length === 1
    ? [{ ...prev.settlements[0]!, amount: lineSum !== 0n ? formatMinorDecimal(lineSum) : '' }]
    : prev.settlements;
  return {
    ...prev,
    docKind: nextKind,
    unpaidCredit: false,
    isPartialCredit: false,
    splitMode: prev.settlements.length > 1,
    partyKey: toLineDoc ? '' : prev.partyKey,
    lines: nextLines,
    settlements: nextSet,
  };
}
export const editorDirtySnapshot = (e: BookkeepingEditorState): string => JSON.stringify({ docKind: e.docKind, businessDate: e.businessDate, scopeMode: e.scopeMode, hallId: e.hallId, partyKey: e.partyKey, fromAccountId: e.fromAccountId, toAccountId: e.toAccountId, transferAmount: e.transferAmount, discountAmount: e.discountAmount, note: e.note, lines: e.lines.map(l => ({ categoryId: l.categoryId, amount: l.amount, purpose: l.purpose })), settlements: e.settlements.map(s => ({ paymentAccountId: s.paymentAccountId, paymentMethodId: s.paymentMethodId ?? null, amount: s.amount })) });
export function computePaymentOffsetPreview(settleMinor: bigint, discountRaw: string) {
  const isNegative = settleMinor < 0n, parsed = !isNegative ? (parseExactMoneyMinor(discountRaw) ?? 0n) : 0n, discountMinor = parsed > 0n ? parsed : 0n;
  return { isNegative, discountMinor, offsetTotalMinor: settleMinor > 0n ? settleMinor + discountMinor : settleMinor };
}
export function computeQuickFillDebtAmount(partyNetMinor: bigint, discountRaw: string) {
  const absMinor = absBigInt(partyNetMinor), discM = parseExactMoneyMinor(discountRaw), deduct = discM !== null && discM > 0n && discM < absMinor ? discM : 0n;
  return { amount: formatMinorDecimal(absMinor - deduct), keepDiscount: deduct > 0n };
}
export function buildBookkeepingDraftPayload(editor: BookkeepingEditorState, refs: FinanceReferencesResult | null): { readonly ok: true; readonly values: FinanceDocumentDraftValues; readonly preservedLineCats: readonly string[]; readonly preservedAccId: string } | { readonly ok: false; readonly message: string } {
  if (editor.docKind === 'ACCOUNT_TRANSFER') {
    if (!editor.fromAccountId || !editor.toAccountId) return { ok: false, message: '请选择转出账户和转入账户' };
    if (editor.fromAccountId === editor.toAccountId) return { ok: false, message: '转出账户和转入账户不能相同' };
    const amtMinor = parseExactMoneyMinor(editor.transferAmount);
    if (amtMinor === null) return { ok: false, message: '转账金额格式无效（最多保留两位小数）' };
    if (amtMinor <= 0n) return { ok: false, message: '转账金额必须大于 0' };
    return { ok: true, preservedLineCats: [], preservedAccId: '', values: { docKind: 'ACCOUNT_TRANSFER', businessDate: editor.businessDate, partyKind: null, partyId: null, adjustDirection: null, scopeKind: null, hallId: null, fromAccountId: editor.fromAccountId, toAccountId: editor.toAccountId, totalAmount: formatMinorDecimal(amtMinor), discountAmount: '0.00', note: editor.note.trim() || null, lines: [], settlements: [] } };
  }
  const isLineDoc = editor.docKind === 'EXPENSE' || editor.docKind === 'OTHER_INCOME';
  const parsedLines: Array<{ categoryId: string; minor: bigint; purpose: string | null }> = [];
  let preservedLineCats: string[] = [], preservedAccId = '';
  if (isLineDoc) {
    for (let i = 0; i < editor.lines.length; i++) {
      const l = editor.lines[i]!;
      if (!l.amount.trim() && !l.categoryId && !l.purpose.trim() && !l.clearedDisabledRef && editor.lines.length > 1) continue;
      if (!l.categoryId) return { ok: false, message: l.clearedDisabledRef ? `第 ${i + 1} 行原项目已停用，请重新选择或删除该行` : `第 ${i + 1} 行明细尚未选择项目` };
      const minor = parseExactMoneyMinor(l.amount);
      if (minor === null) return { ok: false, message: `第 ${i + 1} 行明细金额格式无效（最多保留两位小数）` };
      if (minor === 0n) return { ok: false, message: `第 ${i + 1} 行明细请填写非零金额` };
      parsedLines.push({ categoryId: l.categoryId, minor, purpose: l.purpose.trim() || null });
    }
    preservedLineCats = parsedLines.map(l => l.categoryId).filter(Boolean);
  }
  const parsedSettlements: Array<{ paymentAccountId: string; paymentMethodId: string | null; minor: bigint }> = [];
  const effectiveUnpaid = editor.unpaidCredit && editor.settlements.every(s => !s.paymentAccountId && !s.amount.trim());
  if (!effectiveUnpaid) {
    const lineSumMinor = parsedLines.reduce((acc, item) => acc + item.minor, 0n);
    for (let i = 0; i < editor.settlements.length; i++) {
      const s = editor.settlements[i]!;
      if (!s.amount.trim() && !s.paymentAccountId && !s.clearedDisabledRef && editor.settlements.length > 1) continue;
      if (!s.paymentAccountId) return { ok: false, message: s.clearedDisabledRef ? `第 ${i + 1} 行原资金账户已停用，请重新选择或删除该行` : `第 ${i + 1} 行资金账户尚未选择` };
      const rawAmt = isLineDoc && editor.settlements.length === 1 && !editor.splitMode && !editor.isPartialCredit && !editor.unpaidCredit && !s.amount.trim() ? formatMinorDecimal(lineSumMinor) : s.amount;
      const minor = parseExactMoneyMinor(rawAmt);
      if (minor === null) return { ok: false, message: `第 ${i + 1} 行资金账户金额格式无效（最多保留两位小数）` };
      if (minor === 0n) return { ok: false, message: `第 ${i + 1} 行资金账户请填写非零金额` };
      const accObj = refs?.accounts.find(a => a.id === s.paymentAccountId);
      parsedSettlements.push({ paymentAccountId: s.paymentAccountId, paymentMethodId: s.paymentMethodId ?? accObj?.paymentMethodId ?? null, minor });
    }
    preservedAccId = parsedSettlements[0]?.paymentAccountId ?? '';
  }
  const totalMinor = (isLineDoc ? parsedLines : parsedSettlements).reduce((acc, item) => acc + item.minor, 0n);
  if (totalMinor === 0n) return { ok: false, message: '请填写非零金额' };
  let partyKind: FinancePartyKind | null = null, partyId: string | null = null;
  if (editor.partyKey.includes(':')) { const [pk, pid] = editor.partyKey.split(':'); partyKind = pk as FinancePartyKind; partyId = pid ?? null; }
  if ((editor.docKind === 'PAYMENT' || editor.docKind === 'RECEIPT') && (!partyKind || !partyId)) return { ok: false, message: editor.docKind === 'PAYMENT' ? '请选择供应商或往来单位' : '请选择付款客户或往来单位' };
  if (editor.docKind === 'EXPENSE' && effectiveUnpaid && (!partyKind || !partyId)) return { ok: false, message: '挂账费用单必须选择往来单位' };
  let scopeKind: FinanceScopeKind | null = null, hallId: string | null = null;
  if (editor.docKind === 'EXPENSE') { if (editor.scopeMode === 'HALL') { if (!editor.hallId) return { ok: false, message: '请选择归属门店' }; scopeKind = 'HALL'; hallId = editor.hallId; } else { scopeKind = editor.originalScopeKind === 'WAREHOUSE' ? 'WAREHOUSE' : 'HQ'; hallId = null; } }
  let discountVal = '0.00';
  if ((editor.docKind === 'PAYMENT' || editor.docKind === 'RECEIPT') && totalMinor > 0n && editor.discountAmount.trim()) {
    const discMinor = parseExactMoneyMinor(editor.discountAmount);
    if (discMinor === null || discMinor < 0n) return { ok: false, message: '抹零金额格式无效（需为非负且最多保留两位小数）' };
    discountVal = formatMinorDecimal(discMinor);
  }
  const keepExpenseParty = editor.docKind === 'EXPENSE' && (effectiveUnpaid || Boolean(editor.partyKey));
  return { ok: true, preservedLineCats, preservedAccId, values: { docKind: editor.docKind, businessDate: editor.businessDate, partyKind: editor.docKind === 'PAYMENT' || editor.docKind === 'RECEIPT' || keepExpenseParty ? partyKind : null, partyId: editor.docKind === 'PAYMENT' || editor.docKind === 'RECEIPT' || keepExpenseParty ? partyId : null, adjustDirection: null, scopeKind, hallId, fromAccountId: null, toAccountId: null, totalAmount: formatMinorDecimal(totalMinor), discountAmount: discountVal, excludeFromProfit: editor.docKind === 'OTHER_INCOME' ? editor.excludeFromProfit : false, note: editor.note.trim() || null, lines: isLineDoc ? parsedLines.map(l => ({ categoryId: l.categoryId, amount: formatMinorDecimal(l.minor), purpose: l.purpose })) : [], settlements: parsedSettlements.map(s => ({ paymentAccountId: s.paymentAccountId, paymentMethodId: s.paymentMethodId, amount: formatMinorDecimal(s.minor) })) } };
}
export const isDebtPayableDirection = (dir: FinanceAdjustDirection | null | undefined): boolean => dir === 'PAYABLE_UP' || dir === 'RECEIVABLE_DOWN';
export const classifyDebtDisplay = (dir: FinanceAdjustDirection | null | undefined): { readonly label: string; readonly isReceivable: boolean; readonly tone: 'success' | 'danger' } => { const p = isDebtPayableDirection(dir); return { label: ADJUST_DIRECTION_LABELS[dir ?? (p ? 'PAYABLE_UP' : 'RECEIVABLE_UP')], isReceivable: !p, tone: p ? 'danger' : 'success' }; };
export function buildDebtFinalDirection(p: { readonly debtSide: 'RECEIVABLE' | 'PAYABLE'; readonly includeInProfit: boolean; readonly partyKind: string; readonly editing?: { readonly origPartyKey: string; readonly origDirection: FinanceAdjustDirection; readonly origIncludeInProfit: boolean } | null }): FinanceAdjustDirection {
  const { debtSide, includeInProfit, partyKind, editing } = p;
  if (editing && includeInProfit === editing.origIncludeInProfit && editing.origPartyKey.split(':')[0] === partyKind && (isDebtPayableDirection(editing.origDirection) ? 'PAYABLE' : 'RECEIVABLE') === debtSide) return editing.origDirection;
  return includeInProfit ? (debtSide === 'RECEIVABLE' ? 'PAYABLE_DOWN' : 'RECEIVABLE_DOWN') : (debtSide === 'RECEIVABLE' ? 'RECEIVABLE_UP' : 'PAYABLE_UP');
}
export function computeDebtPreviewAfter(p: { readonly partyNetReceivable: string | null | undefined; readonly debtSide: 'RECEIVABLE' | 'PAYABLE' | null; readonly debtAmount: string; readonly sameEditingParty: boolean; readonly origSignedMinor: bigint }): string | null {
  if (p.partyNetReceivable == null || !p.debtSide) return null;
  const amtMinor = parseExactMoneyMinor(p.debtAmount);
  if (amtMinor === null || amtMinor <= 0n) return null;
  const baseMinor = toMinorBig(p.partyNetReceivable) - (p.sameEditingParty ? p.origSignedMinor : 0n), deltaSigned = p.debtSide === 'PAYABLE' ? -amtMinor : amtMinor, nextMinor = baseMinor + deltaSigned;
  return `${formatSignedYuanMinor(baseMinor)} ${deltaSigned >= 0n ? '+' : '-'} ¥${formatExactMoney(amtMinor)} = ${formatSignedYuanMinor(nextMinor)}（${nextMinor === 0n ? '已结清' : nextMinor < 0n ? '应付' : '应收'}）`;
}
const PENDING_DEBT_KEYS_STORAGE = 'naijue.finance.pendingDebtKeys.v2', pendingDebtKeysMemory = new Map<string, string>();
function readPendingDebtKeys(): Map<string, string> {
  const map = new Map<string, string>(pendingDebtKeysMemory);
  try { const raw = typeof window !== 'undefined' ? window.sessionStorage?.getItem(PENDING_DEBT_KEYS_STORAGE) : null; if (raw) { const parsed: unknown = JSON.parse(raw); if (Array.isArray(parsed)) for (const it of parsed) if (Array.isArray(it) && typeof it[0] === 'string' && typeof it[1] === 'string') { map.set(it[0], it[1]); pendingDebtKeysMemory.set(it[0], it[1]); } } } catch { /* ignore */ }
  return map;
}
function writePendingDebtKeys(map: Map<string, string>): void {
  pendingDebtKeysMemory.clear(); const entries = Array.from(map.entries()).slice(-50); for (const [k, v] of entries) pendingDebtKeysMemory.set(k, v);
  try { if (typeof window !== 'undefined' && window.sessionStorage) window.sessionStorage.setItem(PENDING_DEBT_KEYS_STORAGE, JSON.stringify(entries)); } catch { /* ignore */ }
}
export const getOrCreatePendingDebtKey = (accountScope: string, sig: string, newKey: () => string): string => {
  const k = `${accountScope}|${sig}`, map = readPendingDebtKeys(), ex = map.get(k);
  if (ex) return ex;
  const cr = newKey(); map.set(k, cr); writePendingDebtKeys(map); return cr;
};
export const clearPendingDebtKey = (accountScope: string, sig: string): void => {
  const map = readPendingDebtKeys();
  if (map.delete(`${accountScope}|${sig}`)) writePendingDebtKeys(map);
};
const PENDING_DOC_KEYS_STORAGE = 'naijue.finance.pendingDocKeys.v2', pendingDocKeysMemory = new Map<string, string>();
function readPendingDocKeys(): Map<string, string> {
  const map = new Map<string, string>(pendingDocKeysMemory);
  try { const raw = typeof window !== 'undefined' ? window.sessionStorage?.getItem(PENDING_DOC_KEYS_STORAGE) : null; if (raw) { const parsed: unknown = JSON.parse(raw); if (Array.isArray(parsed)) for (const it of parsed) if (Array.isArray(it) && typeof it[0] === 'string' && typeof it[1] === 'string') { map.set(it[0], it[1]); pendingDocKeysMemory.set(it[0], it[1]); } } } catch { /* ignore */ }
  return map;
}
function writePendingDocKeys(map: Map<string, string>): void {
  pendingDocKeysMemory.clear(); const entries = Array.from(map.entries()).slice(-50); for (const [k, v] of entries) pendingDocKeysMemory.set(k, v);
  try { if (typeof window !== 'undefined' && window.sessionStorage) window.sessionStorage.setItem(PENDING_DOC_KEYS_STORAGE, JSON.stringify(entries)); } catch { /* ignore */ }
}
export const getOrCreatePendingDocKey = (accountScope: string, sig: string, newKey: () => string): string => {
  const k = `${accountScope}|${sig}`, map = readPendingDocKeys(), ex = map.get(k);
  if (ex) return ex;
  const cr = newKey(); map.set(k, cr); writePendingDocKeys(map); return cr;
};
export const clearPendingDocKey = (accountScope: string, sig: string): void => {
  const map = readPendingDocKeys();
  if (map.delete(`${accountScope}|${sig}`)) writePendingDocKeys(map);
};
export const formatPctDisplay = (pct: string | null | undefined): string => (!pct ? '—' : pct.endsWith('%') ? pct : `${pct}%`);
export const formatDebtExportAmount = (totalAmount: string, isReceivable: boolean): string => (isReceivable ? totalAmount : `-${totalAmount}`);
export const resolveBookkeepingQueryKinds = (tab: BookkeepingTab, sub: 'ALL' | 'PRIMARY' | 'SECONDARY'): readonly FinanceDocKind[] => tab === 'expenses' ? (sub === 'PRIMARY' ? ['EXPENSE'] : sub === 'SECONDARY' ? ['PAYMENT'] : ['EXPENSE', 'PAYMENT']) : tab === 'receipts' ? (sub === 'PRIMARY' ? ['RECEIPT'] : sub === 'SECONDARY' ? ['OTHER_INCOME'] : ['RECEIPT', 'OTHER_INCOME']) : ['ACCOUNT_TRANSFER'];

/** Pure state transition for single-choice filter wrapped around multi-check UiFilterSelect. */
export function resolveSingleFilterChange(
  currentValue: string,
  selectAllMode: boolean,
  allChoiceValues: readonly string[],
  nextVals: readonly string[],
  fromSelectAll = false,
): { readonly value: string; readonly selectAllMode: boolean } {
  if (nextVals.length === 0) return { value: '', selectAllMode: false };
  if (fromSelectAll) {
    return allChoiceValues.length > 1
      ? { value: '', selectAllMode: true }
      : { value: nextVals[0]!, selectAllMode: false };
  }
  // Direct switch A -> B when exactly one option was active (works consistently even when choices.length === 2).
  if (currentValue !== '' && nextVals.length === 2 && nextVals.includes(currentValue)) {
    const newlyPicked = nextVals.find(v => v !== currentValue) ?? '';
    return { value: newlyPicked, selectAllMode: false };
  }
  if (allChoiceValues.length > 1 && nextVals.length >= allChoiceValues.length) {
    return { value: '', selectAllMode: true };
  }
  if (nextVals.length === 1) return { value: nextVals[0]!, selectAllMode: false };
  if (selectAllMode) {
    const clicked = allChoiceValues.find(v => !nextVals.includes(v));
    return { value: clicked ?? '', selectAllMode: false };
  }
  const newlyPicked = nextVals.find(v => v !== currentValue) ?? nextVals[nextVals.length - 1] ?? '';
  return { value: newlyPicked, selectAllMode: false };
}

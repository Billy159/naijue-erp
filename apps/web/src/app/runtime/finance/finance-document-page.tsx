import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { FinanceDocumentDetail, FinanceDocumentDraftValues, FinanceDocumentListItem, FinanceDocumentListPage, FinanceReferencesResult } from '../../../../../../packages/application/src/finance-ports.ts';
import type { FinanceDocKind, FinancePartyKind, FinanceScopeKind } from '../../../../../../packages/domain/src/finance.ts';
import { DOC_KIND_LABELS, FinanceHttpError, STAT_GROUP_LABELS, downloadFinanceWorkbook, formatMoney, formatSignedBalance, formatSignedYuan, isDefiniteFinanceWriteFailure, todayIso, type FinanceHttpClient } from '../../../finance/client.ts';
import { Pagination } from '../common/ui/pagination.tsx';
import type { BookkeepingTab } from './feature.tsx';
import { FinanceAmountInput, FinanceDateInput, FinanceDrawer, FinancePillTabs, FinanceSearchSelect, buildAccountOptions, type FinanceSelectOption } from './finance-pickers.tsx';

type CreateWorkbookFn = (rows: readonly (readonly string[])[], title: string, signal?: AbortSignal) => Promise<Uint8Array<ArrayBuffer>>;
type BookkeepingDocKind = 'EXPENSE' | 'PAYMENT' | 'RECEIPT' | 'OTHER_INCOME' | 'ACCOUNT_TRANSFER';
interface LineDraft { readonly key: string; readonly categoryId: string; readonly amount: string; readonly purpose: string; readonly clearedDisabledRef?: boolean; }
interface SettlementDraft { readonly key: string; readonly paymentAccountId: string; readonly paymentMethodId?: string | null | undefined; readonly amount: string; readonly clearedDisabledRef?: boolean; }
interface EditorState {
  readonly id: string | null; readonly version: number | null; readonly status: 'DRAFT' | 'APPROVED' | 'VOID' | null;
  readonly mode: 'CREATE' | 'VIEW' | 'EDIT'; readonly copiedFromNumber: string | null; readonly copyWarning: string | null; readonly copySeq: number;
  readonly number: string | null; readonly sourceNumber: string | null; readonly creatorName: string | null;
  readonly docKind: BookkeepingDocKind; readonly businessDate: string; readonly scopeMode: 'HQ' | 'HALL'; readonly originalScopeKind: FinanceScopeKind | null; readonly hallId: string;
  readonly unpaidCredit: boolean; readonly isPartialCredit: boolean; readonly splitMode: boolean; readonly partyKey: string; readonly fromAccountId: string; readonly toAccountId: string;
  readonly transferAmount: string; readonly discountAmount: string; readonly excludeFromProfit: boolean; readonly note: string;
  readonly lines: readonly LineDraft[]; readonly settlements: readonly SettlementDraft[];
}

const nextKey = () => `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
const EXACT_MONEY_RE = /^(-)?(\d+)(?:\.(\d{1,2}))?$/;
function parseExactMoneyMinor(raw: string): bigint | null {
  const m = EXACT_MONEY_RE.exec(raw.trim());
  if (!m) return null;
  return (m[1] ? -1n : 1n) * (BigInt(m[2]!) * 100n + BigInt((m[3] ?? '').padEnd(2, '0')));
}
function formatMinorDecimal(minor: bigint): string {
  const neg = minor < 0n, abs = neg ? -minor : minor;
  return `${neg ? '-' : ''}${abs / 100n}.${String(abs % 100n).padStart(2, '0')}`;
}
function sumMinorDrafts(items: readonly { readonly amount: string }[]): bigint {
  let total = 0n;
  for (const item of items) { const m = parseExactMoneyMinor(item.amount); if (m !== null) total += m; }
  return total;
}

function makeBlankEditor(kind: BookkeepingDocKind, refs: FinanceReferencesResult | null): EditorState {
  const firstAcc = refs?.accounts.find(a => a.enabled && a.group !== 'MALL_COUNTER') ?? refs?.accounts.find(a => a.enabled) ?? null;
  const firstExpCat = (refs?.recentExpenseCategoryIds ?? []).find(id => refs?.categories.some(c => c.id === id && c.enabled && c.isLeaf))
    ?? refs?.categories.find(c => c.kind === 'EXPENSE' && c.enabled && c.isLeaf)?.id ?? '';
  return {
    id: null, version: null, status: null, mode: 'CREATE', copiedFromNumber: null, copyWarning: null, copySeq: 0,
    number: null, sourceNumber: null, creatorName: null, docKind: kind,
    businessDate: todayIso(), scopeMode: 'HQ', originalScopeKind: null, hallId: '', unpaidCredit: false, isPartialCredit: false, splitMode: false, partyKey: '',
    fromAccountId: '', toAccountId: '', transferAmount: '', discountAmount: '', excludeFromProfit: false, note: '',
    lines: kind === 'EXPENSE' ? [{ key: nextKey(), categoryId: firstExpCat, amount: '', purpose: '' }]
      : kind === 'OTHER_INCOME' ? [{ key: nextKey(), categoryId: '', amount: '', purpose: '' }] : [],
    settlements: kind === 'ACCOUNT_TRANSFER' ? [] : [{ key: nextKey(), paymentAccountId: firstAcc?.id ?? '', amount: '' }],
  };
}

function detailToEditor(d: FinanceDocumentDetail): EditorState {
  const kind: BookkeepingDocKind = (d.docKind === 'EXPENSE' || d.docKind === 'PAYMENT' || d.docKind === 'RECEIPT' || d.docKind === 'OTHER_INCOME' || d.docKind === 'ACCOUNT_TRANSFER') ? d.docKind : 'EXPENSE';
  const scopeMode: 'HQ' | 'HALL' = d.scopeKind === 'HALL' && d.hallId ? 'HALL' : 'HQ';
  return {
    id: d.id, version: d.version, status: d.status, mode: 'VIEW', copiedFromNumber: null, copyWarning: null, copySeq: 0,
    number: d.number, sourceNumber: d.sourceNumber, creatorName: d.creatorName, docKind: kind,
    businessDate: d.businessDate, scopeMode, originalScopeKind: d.scopeKind, hallId: scopeMode === 'HALL' ? (d.hallId ?? '') : '',
    unpaidCredit: kind === 'EXPENSE' && d.settlements.length === 0 && !!d.partyId,
    isPartialCredit: kind === 'EXPENSE' && !!d.partyId && (d.settlements.length === 0 || sumMinorDrafts(d.settlements) !== sumMinorDrafts(d.lines)),
    splitMode: d.settlements.length > 1,
    partyKey: d.partyKind && d.partyId ? `${d.partyKind}:${d.partyId}` : '',
    fromAccountId: d.fromAccountId ?? '', toAccountId: d.toAccountId ?? '',
    transferAmount: kind === 'ACCOUNT_TRANSFER' ? d.totalAmount : '',
    discountAmount: parseExactMoneyMinor(d.discountAmount) ? d.discountAmount : '',
    excludeFromProfit: d.excludeFromProfit, note: d.note ?? '',
    lines: d.lines.map(l => ({ key: l.id, categoryId: l.categoryId, amount: l.amount, purpose: l.purpose ?? '' })),
    settlements: d.settlements.length > 0 ? d.settlements.map(s => ({ key: s.id, paymentAccountId: s.paymentAccountId, paymentMethodId: s.paymentMethodId, amount: s.amount }))
      : kind === 'ACCOUNT_TRANSFER' ? [] : [{ key: nextKey(), paymentAccountId: '', amount: '' }],
  };
}

function copyEditorAsNew(source: EditorState, refs: FinanceReferencesResult | null): EditorState {
  const warnings: string[] = [];
  const hasParty = (key: string) => !refs || refs.parties.some(p => `${p.kind}:${p.id}` === key && p.enabled);
  const hasHall = (id: string) => !refs || refs.halls.some(h => h.id === id && h.enabled);
  const hasAcc = (id: string) => !refs || refs.accounts.some(a => a.id === id && a.enabled);
  const hasCat = (id: string, kind: 'EXPENSE' | 'INCOME') => !refs || refs.categories.some(c => c.id === id && c.kind === kind && c.enabled && c.isLeaf);

  const isPartyDoc = source.docKind === 'PAYMENT' || source.docKind === 'RECEIPT';
  let partyKey = '';
  if (isPartyDoc && source.partyKey) {
    if (hasParty(source.partyKey)) partyKey = source.partyKey;
    else warnings.push('往来单位已停用');
  }
  let hallId = '';
  const scopeMode: 'HQ' | 'HALL' = source.docKind === 'EXPENSE' ? source.scopeMode : 'HQ';
  if (source.docKind === 'EXPENSE' && scopeMode === 'HALL' && source.hallId) {
    if (hasHall(source.hallId)) hallId = source.hallId;
    else warnings.push('归属门店已撤柜');
  }
  const catKind: 'EXPENSE' | 'INCOME' = source.docKind === 'EXPENSE' ? 'EXPENSE' : 'INCOME';
  const lines: LineDraft[] = (source.docKind === 'EXPENSE' || source.docKind === 'OTHER_INCOME')
    ? (source.lines.length > 0 ? source.lines : [{ key: nextKey(), categoryId: '', amount: '', purpose: '' }]).map(l => {
      if (l.categoryId && !hasCat(l.categoryId, catKind)) { warnings.push(catKind === 'EXPENSE' ? '费用项目已停用' : '收入项目已停用'); return { key: nextKey(), categoryId: '', amount: '', purpose: l.purpose, clearedDisabledRef: true }; }
      return { key: nextKey(), categoryId: l.categoryId, amount: '', purpose: l.purpose };
    })
    : [];
  const isLegacyCreditCopy = source.docKind === 'EXPENSE' && (source.unpaidCredit || source.isPartialCredit);
  const rawSettlements: SettlementDraft[] = source.docKind === 'ACCOUNT_TRANSFER'
    ? []
    : (isLegacyCreditCopy || source.unpaidCredit || source.settlements.length === 0)
      ? (warnings.push(isLegacyCreditCopy ? '原单为历史挂账费用（新单仅支持全额现付）' : '原单无付款账户'), [{ key: nextKey(), paymentAccountId: '', paymentMethodId: null, amount: '', clearedDisabledRef: true }])
      : source.settlements.map(s => {
        if (s.paymentAccountId && !hasAcc(s.paymentAccountId)) { warnings.push('资金账户已停用'); return { key: nextKey(), paymentAccountId: '', paymentMethodId: null, amount: '', clearedDisabledRef: true }; }
        return { key: nextKey(), paymentAccountId: s.paymentAccountId, paymentMethodId: null, amount: '' };
      });
  let fromAccountId = '';
  let toAccountId = '';
  if (source.docKind === 'ACCOUNT_TRANSFER') {
    if (source.fromAccountId) { if (hasAcc(source.fromAccountId)) fromAccountId = source.fromAccountId; else warnings.push('转出账户已停用'); }
    if (source.toAccountId) { if (hasAcc(source.toAccountId)) toAccountId = source.toAccountId; else warnings.push('转入账户已停用'); }
  }
  const uniqWarnings = [...new Set(warnings)];
  return {
    id: null, version: null, status: null, mode: 'CREATE', copiedFromNumber: source.number,
    copyWarning: uniqWarnings.length > 0 ? `复制提示：${uniqWarnings.join('；')}，相关项已清空，请核对并重新选择` : null,
    copySeq: source.copySeq + 1,
    number: null, sourceNumber: null, creatorName: null, docKind: source.docKind,
    // Finance v6 folds retired WAREHOUSE expenses into 总部公共 (HQ); new/copied vouchers intentionally use HQ/HALL only.
    businessDate: todayIso(), scopeMode, originalScopeKind: null, hallId,
    unpaidCredit: false, isPartialCredit: false, splitMode: rawSettlements.length > 1,
    partyKey, fromAccountId, toAccountId, transferAmount: '', discountAmount: '',
    excludeFromProfit: false, note: source.note, lines, settlements: rawSettlements,
  };
}

function scopeDisplay(item: FinanceDocumentListItem): string {
  if (item.docKind === 'EXPENSE') return item.scopeKind === 'HALL' ? (item.hallName ?? '营业厅') : '总部公共';
  if (item.docKind === 'OTHER_INCOME') return '总部公共';
  if (item.partyName) return item.partyKind === 'SUPPLIER' ? `${item.partyName}（供应商）` : item.partyName;
  return '—';
}

function drawerTitleFor(editor: EditorState): string {
  if (editor.id) return `${editor.mode === 'VIEW' ? '查看' : '编辑'}${DOC_KIND_LABELS[editor.docKind]}${editor.number ? ` · ${editor.number}` : ''}`;
  if (editor.docKind === 'EXPENSE') return '新建费用单（日常付款）';
  if (editor.docKind === 'PAYMENT') return '新建付款单（付货款 / 退还往来款）';
  if (editor.docKind === 'RECEIPT') return '新建收款单（收货款 / 收回往来款）';
  if (editor.docKind === 'OTHER_INCOME') return '新建收入单（日常收款）';
  return '新建账户转账';
}

export function FinanceBookkeepingPage(props: {
  readonly initialTab: BookkeepingTab; readonly initialDocId: string | null;
  readonly initialCreateKind: 'EXPENSE' | 'PAYMENT' | 'RECEIPT' | 'OTHER_INCOME' | null;
  readonly client: FinanceHttpClient; readonly createWorkbook: CreateWorkbookFn; readonly newRequestKey: () => string;
  readonly pendingWriteKeys: Map<string, string>; readonly onUnresolvedWriteChange: (busy: boolean) => void;
  readonly onAccessFailure: (kind: 'unauthenticated' | 'forbidden') => void; readonly onNavigate: (route: string) => void;
  readonly notify: (message: string) => void;
}) {
  const { initialTab, initialDocId, initialCreateKind, client, createWorkbook, newRequestKey, pendingWriteKeys, onUnresolvedWriteChange, onAccessFailure, onNavigate, notify } = props;
  const [tab, setTab] = useState<BookkeepingTab>(initialTab);
  const [refs, setRefs] = useState<FinanceReferencesResult | null>(null);
  const [pageData, setPageData] = useState<FinanceDocumentListPage | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [subFilter, setSubFilter] = useState<'ALL' | 'PRIMARY' | 'SECONDARY'>('ALL');
  const [scopeFilter, setScopeFilter] = useState('');
  const [dateFrom, setDateFrom] = useState('');
  const [dateTo, setDateTo] = useState('');
  const [accountId, setAccountId] = useState('');
  const [search, setSearch] = useState('');
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState<20 | 50 | 100>(50);
  const [applied, setApplied] = useState({ scopeFilter: '', dateFrom: '', dateTo: '', accountId: '', search: '' });

  const [editor, setEditor] = useState<EditorState | null>(null);
  const originalDetailRef = useRef<FinanceDocumentDetail | null>(null);
  const [drawerErr, setDrawerErr] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [uncertainAction, setUncertainAction] = useState<'SAVE_AND_APPROVE' | 'SAVE_DRAFT' | null>(null);
  const [confirmVoid, setConfirmVoid] = useState<EditorState | null>(null);
  const openReqSeqRef = useRef(0), listReqSeqRef = useRef(0), writeLockRef = useRef(false);

  const handleErr = useCallback((err: unknown, target: 'page' | 'drawer' = 'page') => {
    if (err instanceof FinanceHttpError) {
      if (err.kind === 'aborted') return;
      if (err.kind === 'unauthenticated' || err.kind === 'forbidden') { onAccessFailure(err.kind); return; }
      if (target === 'drawer') setDrawerErr(err.message); else setError(err.message);
    } else if (target === 'drawer') setDrawerErr('操作失败，请稍后重试');
    else setError('请求失败，请稍后重试');
  }, [onAccessFailure]);

  const loadRefs = useCallback(async () => {
    try { const r = await client.readReferences(); setRefs(r); return r; }
    catch (err) { handleErr(err); return null; }
  }, [client, handleErr]);

  const queryKinds = useMemo((): readonly FinanceDocKind[] => {
    if (tab === 'expenses') return subFilter === 'PRIMARY' ? ['EXPENSE'] : subFilter === 'SECONDARY' ? ['PAYMENT'] : ['EXPENSE', 'PAYMENT'];
    if (tab === 'receipts') return subFilter === 'PRIMARY' ? ['RECEIPT'] : subFilter === 'SECONDARY' ? ['OTHER_INCOME'] : ['RECEIPT', 'OTHER_INCOME'];
    return ['ACCOUNT_TRANSFER'];
  }, [tab, subFilter]);

  const scopeParams = useMemo((): { scopeKind: FinanceScopeKind | null; hallId: string | null } => {
    if (tab !== 'expenses' || subFilter === 'SECONDARY' || !applied.scopeFilter) return { scopeKind: null, hallId: null };
    if (applied.scopeFilter === 'HQ') return { scopeKind: 'HQ', hallId: null };
    if (applied.scopeFilter.startsWith('HALL:')) return { scopeKind: 'HALL', hallId: applied.scopeFilter.slice(5) };
    return { scopeKind: null, hallId: null };
  }, [tab, subFilter, applied.scopeFilter]);

  const loadList = useCallback(async () => {
    const reqSeq = ++listReqSeqRef.current;
    setLoading(true); setError(null);
    try {
      const data = await client.listDocuments({
        docKinds: queryKinds, status: 'ALL', dateFrom: applied.dateFrom || null, dateTo: applied.dateTo || null,
        accountId: applied.accountId || null, scopeKind: scopeParams.scopeKind, hallId: scopeParams.hallId,
        search: applied.search, page, pageSize,
      });
      if (reqSeq !== listReqSeqRef.current) return;
      setPageData(data);
    } catch (err) { if (reqSeq === listReqSeqRef.current) handleErr(err); }
    finally { if (reqSeq === listReqSeqRef.current) setLoading(false); }
  }, [client, queryKinds, applied, scopeParams, page, pageSize, handleErr]);
  const latestLoadListRef = useRef(loadList);
  latestLoadListRef.current = loadList;

  useEffect(() => {
    const reqSeq = ++openReqSeqRef.current;
    void (async () => {
      const loadedRefs = await loadRefs();
      if (reqSeq !== openReqSeqRef.current || writeLockRef.current) return;
      if (initialDocId) {
        try {
          const detail = await client.getDocumentDetail(initialDocId);
          if (reqSeq !== openReqSeqRef.current || writeLockRef.current) return;
          if (detail.docKind === 'PARTY_ADJUST') onNavigate('finance/reconciliation');
          else {
            const nextT: BookkeepingTab = detail.docKind === 'ACCOUNT_TRANSFER' ? 'transfers' : (detail.docKind === 'RECEIPT' || detail.docKind === 'OTHER_INCOME') ? 'receipts' : 'expenses';
            setTab(nextT); setSubFilter('ALL'); setScopeFilter(''); setApplied(prev => ({ ...prev, scopeFilter: '' })); setPage(1);
            originalDetailRef.current = detail;
            setDrawerErr(null); setEditor(detailToEditor(detail));
          }
        } catch (err) { if (reqSeq === openReqSeqRef.current && !writeLockRef.current) handleErr(err); }
      } else if (initialCreateKind) { originalDetailRef.current = null; setDrawerErr(null); setEditor(makeBlankEditor(initialCreateKind, loadedRefs)); }
    })();
  }, [initialDocId, initialCreateKind, loadRefs, client, handleErr, onNavigate]);
  useEffect(() => { void loadList(); }, [loadList]);

  const switchTab = (nextTab: BookkeepingTab) => {
    if (saving || uncertainAction !== null) return;
    if (nextTab === tab) {
      if (subFilter !== 'ALL') { setSubFilter('ALL'); setPage(1); } else if (page !== 1) setPage(1);
      setError(null); return;
    }
    ++openReqSeqRef.current; ++listReqSeqRef.current;
    setTab(nextTab); setSubFilter('ALL'); setScopeFilter(''); setApplied(prev => ({ ...prev, scopeFilter: '' }));
    setPage(1); setPageData(null); setError(null);
  };

  const openCreateDrawer = (kind: BookkeepingDocKind) => {
    if (saving || uncertainAction !== null || writeLockRef.current) return;
    ++openReqSeqRef.current; originalDetailRef.current = null; setDrawerErr(null); setEditor(makeBlankEditor(kind, refs));
  };

  const openDocument = async (item: FinanceDocumentListItem) => {
    if (saving || uncertainAction !== null || writeLockRef.current) return;
    const reqSeq = ++openReqSeqRef.current;
    setError(null); setDrawerErr(null);
    try {
      const detail = await client.getDocumentDetail(item.id);
      if (reqSeq !== openReqSeqRef.current || writeLockRef.current) return;
      originalDetailRef.current = detail;
      setEditor(detailToEditor(detail));
    } catch (err) { if (reqSeq === openReqSeqRef.current && !writeLockRef.current) handleErr(err); }
  };

  const exportList = async () => {
    if (!pageData || exporting) return;
    setExporting(true);
    try {
      const maxRows = 10_000;
      const res = await client.listDocuments({
        docKinds: queryKinds, status: 'ALL', dateFrom: applied.dateFrom || null, dateTo: applied.dateTo || null,
        accountId: applied.accountId || null, scopeKind: scopeParams.scopeKind, hallId: scopeParams.hallId,
        search: applied.search, page: 1, pageSize: 0,
      });
      if (res.total > maxRows) notify(`当前筛选共 ${res.total} 条，已导出前 ${maxRows} 条；建议缩小日期范围分批导出`);
      const statusText = (s: FinanceDocumentListItem['status']) => (s === 'DRAFT' ? '草稿' : s === 'VOID' ? '已作废' : '已入账');
      const rows: string[][] = tab === 'transfers'
        ? [['日期', '单据编号', '状态', '转出账户', '转入账户', '转账金额', '备注'], ...res.items.map(i => [i.businessDate, i.number, statusText(i.status), i.fromAccountName ?? '', i.toAccountName ?? '', i.totalAmount, i.note ?? ''])]
        : [['日期', '单据编号', '状态', '类型', '归属/往来单位', tab === 'expenses' ? '费用项目' : '收入项目', '备注', tab === 'expenses' ? '付款账户' : '收款账户', tab === 'expenses' ? '实付金额' : '实收金额', '单据总额', '抹零'], ...res.items.map(i => [i.businessDate, i.number, statusText(i.status), DOC_KIND_LABELS[i.docKind], scopeDisplay(i), i.categorySummary, i.note ?? '', i.accountSummary, i.settledAmount, i.totalAmount, i.discountAmount])];
      const title = tab === 'expenses' ? '支出单据列表' : tab === 'receipts' ? '收入单据列表' : '账户转账列表';
      await downloadFinanceWorkbook(createWorkbook, rows, title, `${title}_${todayIso()}.xlsx`);
    } catch (err) { handleErr(err); } finally { setExporting(false); }
  };

  const submitEditor = async (action: 'SAVE_AND_APPROVE' | 'SAVE_DRAFT', keepNext = false) => {
    if (!editor || editor.mode === 'VIEW' || saving) return;
    setDrawerErr(null);
    let values: FinanceDocumentDraftValues, preservedLineCats: string[] = [], preservedAccId = '';
    if (editor.docKind === 'ACCOUNT_TRANSFER') {
      if (!editor.fromAccountId || !editor.toAccountId) { setDrawerErr('请选择转出账户和转入账户'); return; }
      if (editor.fromAccountId === editor.toAccountId) { setDrawerErr('转出账户和转入账户不能相同'); return; }
      const amtMinor = parseExactMoneyMinor(editor.transferAmount);
      if (amtMinor === null) { setDrawerErr('转账金额格式无效（最多保留两位小数）'); return; }
      if (amtMinor <= 0n) { setDrawerErr('转账金额必须大于 0'); return; }
      values = { docKind: 'ACCOUNT_TRANSFER', businessDate: editor.businessDate, partyKind: null, partyId: null, adjustDirection: null, scopeKind: null, hallId: null, fromAccountId: editor.fromAccountId, toAccountId: editor.toAccountId, totalAmount: formatMinorDecimal(amtMinor), discountAmount: '0.00', note: editor.note.trim() || null, lines: [], settlements: [] };
    } else {
      const isLineDoc = editor.docKind === 'EXPENSE' || editor.docKind === 'OTHER_INCOME';
      const parsedLines: Array<{ categoryId: string; minor: bigint; purpose: string | null }> = [];
      if (isLineDoc) {
        for (let i = 0; i < editor.lines.length; i++) {
          const l = editor.lines[i]!;
          if (!l.amount.trim() && !l.categoryId && !l.purpose.trim() && !l.clearedDisabledRef && editor.lines.length > 1) continue;
          if (!l.categoryId) { setDrawerErr(l.clearedDisabledRef ? `第 ${i + 1} 行原项目已停用，请重新选择或删除该行` : `第 ${i + 1} 行明细尚未选择项目`); return; }
          const minor = parseExactMoneyMinor(l.amount);
          if (minor === null) { setDrawerErr(`第 ${i + 1} 行明细金额格式无效（最多保留两位小数）`); return; }
          if (minor === 0n) { setDrawerErr(`第 ${i + 1} 行明细请填写非零金额`); return; }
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
          if (!s.paymentAccountId) { setDrawerErr(s.clearedDisabledRef ? `第 ${i + 1} 行原资金账户已停用，请重新选择或删除该行` : `第 ${i + 1} 行资金账户尚未选择`); return; }
          const rawAmt = isLineDoc && editor.settlements.length === 1 && !editor.splitMode && !editor.isPartialCredit && !editor.unpaidCredit && !s.amount.trim() ? formatMinorDecimal(lineSumMinor) : s.amount;
          const minor = parseExactMoneyMinor(rawAmt);
          if (minor === null) { setDrawerErr(`第 ${i + 1} 行资金账户金额格式无效（最多保留两位小数）`); return; }
          if (minor === 0n) { setDrawerErr(`第 ${i + 1} 行资金账户请填写非零金额`); return; }
          const accObj = refs?.accounts.find(a => a.id === s.paymentAccountId);
          parsedSettlements.push({ paymentAccountId: s.paymentAccountId, paymentMethodId: s.paymentMethodId ?? accObj?.paymentMethodId ?? null, minor });
        }
        preservedAccId = parsedSettlements[0]?.paymentAccountId ?? '';
      }
      const totalMinor = (isLineDoc ? parsedLines : parsedSettlements).reduce((acc, item) => acc + item.minor, 0n);
      if (totalMinor === 0n) { setDrawerErr('请填写非零金额'); return; }
      let partyKind: FinancePartyKind | null = null, partyId: string | null = null;
      if (editor.partyKey.includes(':')) { const [pk, pid] = editor.partyKey.split(':'); partyKind = pk as FinancePartyKind; partyId = pid ?? null; }
      if ((editor.docKind === 'PAYMENT' || editor.docKind === 'RECEIPT') && (!partyKind || !partyId)) { setDrawerErr(editor.docKind === 'PAYMENT' ? '请选择供应商或往来单位' : '请选择付款客户或往来单位'); return; }
      if (editor.docKind === 'EXPENSE' && effectiveUnpaid && (!partyKind || !partyId)) { setDrawerErr('挂账费用单必须选择往来单位'); return; }
      let scopeKind: FinanceScopeKind | null = null, hallId: string | null = null;
      if (editor.docKind === 'EXPENSE') {
        if (editor.scopeMode === 'HALL') { if (!editor.hallId) { setDrawerErr('请选择归属门店'); return; } scopeKind = 'HALL'; hallId = editor.hallId; }
        else { scopeKind = editor.originalScopeKind === 'WAREHOUSE' ? 'WAREHOUSE' : 'HQ'; hallId = null; }
      }
      let discountVal = '0.00';
      if ((editor.docKind === 'PAYMENT' || editor.docKind === 'RECEIPT') && totalMinor > 0n && editor.discountAmount.trim()) {
        const discMinor = parseExactMoneyMinor(editor.discountAmount);
        if (discMinor === null || discMinor < 0n) { setDrawerErr('抹零金额格式无效（需为非负且最多保留两位小数）'); return; }
        discountVal = formatMinorDecimal(discMinor);
      }
      const keepExpenseParty = editor.docKind === 'EXPENSE' && (effectiveUnpaid || !!editor.partyKey);
      values = {
        docKind: editor.docKind, businessDate: editor.businessDate,
        partyKind: (editor.docKind === 'PAYMENT' || editor.docKind === 'RECEIPT' || keepExpenseParty) ? partyKind : null,
        partyId: (editor.docKind === 'PAYMENT' || editor.docKind === 'RECEIPT' || keepExpenseParty) ? partyId : null,
        adjustDirection: null, scopeKind, hallId, fromAccountId: null, toAccountId: null,
        totalAmount: formatMinorDecimal(totalMinor), discountAmount: discountVal,
        // Per-document profit override is intentionally retired: profit inclusion is governed by finance_category.include_in_profit; legacy excludeFromProfit is preserved on edit.
        excludeFromProfit: editor.docKind === 'OTHER_INCOME' ? editor.excludeFromProfit : false, note: editor.note.trim() || null,
        lines: isLineDoc ? parsedLines.map(l => ({ categoryId: l.categoryId, amount: formatMinorDecimal(l.minor), purpose: l.purpose })) : [],
        settlements: parsedSettlements.map(s => ({ paymentAccountId: s.paymentAccountId, paymentMethodId: s.paymentMethodId, amount: formatMinorDecimal(s.minor) })),
      };
    }

    const keySlot = `DOC:${editor.id ?? 'new'}`, requestKey = pendingWriteKeys.get(keySlot) ?? newRequestKey();
    pendingWriteKeys.set(keySlot, requestKey); ++openReqSeqRef.current; writeLockRef.current = true;
    setSaving(true); onUnresolvedWriteChange(true);
    let settled = false;
    try {
      const res = await client.executeDocumentCommand({ action, requestKey, id: editor.id, expectedVersion: editor.version, values });
      pendingWriteKeys.delete(keySlot); setUncertainAction(null); settled = true;
      notify(action === 'SAVE_DRAFT' ? `已暂存草稿 ${res.number}` : `已保存 ${res.number}`);
      const targetTab: BookkeepingTab = editor.docKind === 'ACCOUNT_TRANSFER' ? 'transfers' : (editor.docKind === 'RECEIPT' || editor.docKind === 'OTHER_INCOME') ? 'receipts' : 'expenses';
      const switchedTab = targetTab !== tab;
      const subMismatch = !switchedTab && ((subFilter === 'PRIMARY' && (editor.docKind === 'PAYMENT' || editor.docKind === 'OTHER_INCOME')) || (subFilter === 'SECONDARY' && (editor.docKind === 'EXPENSE' || editor.docKind === 'RECEIPT')));
      const scopeMismatch = !switchedTab && editor.docKind === 'PAYMENT' && Boolean(applied.scopeFilter);
      if (switchedTab) {
        ++listReqSeqRef.current;
        setTab(targetTab); setSubFilter('ALL'); setScopeFilter(''); setApplied(prev => ({ ...prev, scopeFilter: '' })); setPage(1); setPageData(null);
      } else if (subMismatch || scopeMismatch) {
        ++listReqSeqRef.current;
        if (subMismatch) setSubFilter('ALL');
        if (scopeMismatch) { setScopeFilter(''); setApplied(prev => ({ ...prev, scopeFilter: '' })); }
        setPage(1);
      }
      if (keepNext && action === 'SAVE_AND_APPROVE') {
        const blank = makeBlankEditor(editor.docKind, refs);
        const preservedAcc = refs?.accounts.find(a => a.id === preservedAccId && a.enabled) ?? null;
        if (editor.docKind === 'ACCOUNT_TRANSFER') setEditor({ ...blank, businessDate: editor.businessDate, toAccountId: editor.toAccountId });
        else if (editor.docKind === 'EXPENSE' || editor.docKind === 'OTHER_INCOME') {
          setEditor({
            ...blank, businessDate: editor.businessDate, scopeMode: editor.scopeMode, hallId: editor.hallId, unpaidCredit: editor.unpaidCredit,
            partyKey: editor.unpaidCredit ? editor.partyKey : '',
            lines: preservedLineCats.length > 0 ? preservedLineCats.map(categoryId => ({ key: nextKey(), categoryId, amount: '', purpose: '' })) : blank.lines,
            settlements: [{ key: nextKey(), paymentAccountId: preservedAcc?.id ?? blank.settlements[0]?.paymentAccountId ?? '', amount: '' }],
          });
        } else setEditor({ ...blank, businessDate: editor.businessDate, settlements: [{ key: nextKey(), paymentAccountId: preservedAcc?.id ?? blank.settlements[0]?.paymentAccountId ?? '', amount: '' }] });
      } else setEditor(null);
      await loadRefs();
      if (!switchedTab && !subMismatch && !scopeMismatch) await latestLoadListRef.current();
    } catch (err) {
      if (isDefiniteFinanceWriteFailure(err)) { pendingWriteKeys.delete(keySlot); setUncertainAction(null); settled = true; }
      else setUncertainAction(prev => prev ?? action);
      handleErr(err, 'drawer');
    } finally {
      setSaving(false);
      if (settled) { writeLockRef.current = false; onUnresolvedWriteChange(false); }
    }
  };

  const executeVoid = async () => {
    if (!confirmVoid || saving) return;
    const { id, version, number } = confirmVoid;
    if (!id || !version) { setConfirmVoid(null); return; }
    ++openReqSeqRef.current; writeLockRef.current = true;
    setSaving(true); setDrawerErr(null);
    try {
      await client.executeDocumentCommand({ action: 'VOID', requestKey: newRequestKey(), id, expectedVersion: version });
      notify(`已作废单据 ${number ?? ''}`); originalDetailRef.current = null; setConfirmVoid(null); setEditor(null);
      await loadRefs(); await latestLoadListRef.current();
    } catch (err) { handleErr(err, 'drawer'); } finally { writeLockRef.current = false; setSaving(false); }
  };

  const availableCategories = useCallback((kind: 'EXPENSE' | 'INCOME', currentIds: readonly string[]) => {
    if (!refs) return [];
    const curSet = new Set(currentIds);
    return refs.categories.filter(c => c.kind === kind && ((c.isLeaf && c.enabled) || curSet.has(c.id)));
  }, [refs]);

  const sortedParties = useMemo(() => {
    if (!refs) return [];
    const preferSupplier = editor?.docKind === 'PAYMENT' || editor?.docKind === 'EXPENSE', curPartyKey = editor?.partyKey ?? '';
    return refs.parties.filter(p => p.enabled || `${p.kind}:${p.id}` === curPartyKey).sort((a, b) => {
      if (Boolean(a.isRetail) !== Boolean(b.isRetail)) return a.isRetail ? 1 : -1;
      const rank = (k: FinancePartyKind) => preferSupplier ? (k === 'SUPPLIER' ? 0 : 1) : (k === 'CUSTOMER' ? 0 : 1);
      if (rank(a.kind) !== rank(b.kind)) return rank(a.kind) - rank(b.kind);
      const absA = Math.abs(Number(a.netReceivable)), absB = Math.abs(Number(b.netReceivable));
      if ((absA > 0) !== (absB > 0)) return absA > 0 ? -1 : 1;
      return a.name.localeCompare(b.name, 'zh-CN');
    });
  }, [refs, editor?.docKind, editor?.partyKey]);

  const partySelectOptions = useMemo<readonly FinanceSelectOption[]>(() => sortedParties.map(p => {
    const bal = formatSignedBalance(p.netReceivable);
    return {
      value: `${p.kind}:${p.id}`, label: `${p.code} ${p.name}${p.enabled ? '' : '（已停用）'}`, searchText: `${p.code} ${p.name}`,
      badge: p.isRetail ? '零售' : p.kind === 'SUPPLIER' ? '供应商' : '客户', badgeTone: p.isRetail ? 'neutral' : p.kind === 'SUPPLIER' ? 'warn' : 'info',
      meta: formatSignedYuan(p.netReceivable, { showPlus: true, zeroText: '已结清' }), metaTone: bal.tone === 'payable' ? 'ap' : bal.tone === 'receivable' ? 'ar' : 'muted',
      group: p.isRetail ? '零售客户' : undefined, muted: Boolean(p.isRetail) || !p.enabled,
    };
  }), [sortedParties]);

  const filterAccountOptions = useMemo(() => buildAccountOptions(refs, { showBalance: true, includeDisabled: true }), [refs]);
  const filterScopeOptions = useMemo<readonly FinanceSelectOption[]>(() => [
    { value: 'HQ', label: '总部公共', badge: '公共', badgeTone: 'neutral' },
    ...(refs?.halls ?? []).map(h => ({ value: `HALL:${h.id}`, label: h.enabled ? h.name : `${h.name}（已撤柜）`, badge: '门店', badgeTone: (h.enabled ? 'info' : 'neutral') as 'info' | 'neutral', muted: !h.enabled })),
  ], [refs]);
  const editorHallOptions = useMemo<readonly FinanceSelectOption[]>(() => (refs?.halls ?? []).filter(h => h.enabled || h.id === editor?.hallId).map(h => ({ value: h.id, label: h.enabled ? h.name : `${h.name}（已撤柜）`, badge: '门店', badgeTone: (h.enabled ? 'info' : 'neutral') as 'info' | 'neutral', muted: !h.enabled })), [refs, editor?.hallId]);
  const editorAccountOptions = useMemo(() => {
    const keepIds: string[] = [];
    if (editor) {
      if (editor.fromAccountId) keepIds.push(editor.fromAccountId);
      if (editor.toAccountId) keepIds.push(editor.toAccountId);
      for (const s of editor.settlements) if (s.paymentAccountId) keepIds.push(s.paymentAccountId);
    }
    return buildAccountOptions(refs, { showBalance: true, includeDisabled: false, alwaysIncludeAccountIds: keepIds });
  }, [refs, editor]);

  const renderDrawer = () => {
    if (!editor) return null;
    const isExpenseFamily = editor.docKind === 'EXPENSE' || editor.docKind === 'PAYMENT';
    const isIncomeFamily = editor.docKind === 'RECEIPT' || editor.docKind === 'OTHER_INCOME';
    const isTransfer = editor.docKind === 'ACCOUNT_TRANSFER', isLineDoc = editor.docKind === 'EXPENSE' || editor.docKind === 'OTHER_INCOME';
    const isViewMode = editor.mode === 'VIEW';
    const editorLocked = saving || uncertainAction !== null;
    const canEdit = Boolean(editor.id && editor.status !== 'VOID');
    const closeDrawer = () => { ++openReqSeqRef.current; originalDetailRef.current = null; setEditor(null); };
    const handleCopyAsNew = () => {
      if (editorLocked) return;
      ++openReqSeqRef.current; originalDetailRef.current = null; setDrawerErr(null);
      setEditor(prev => prev ? copyEditorAsNew(prev, refs) : null);
    };
    const effectiveUnpaid = editor.unpaidCredit && editor.settlements.every(s => !s.paymentAccountId && !s.amount.trim());
    const lineMinor = sumMinorDrafts(editor.lines), settleMinor = effectiveUnpaid ? 0n : sumMinorDrafts(editor.settlements);
    const effectiveMinor = isTransfer ? (parseExactMoneyMinor(editor.transferAmount) ?? 0n) : isLineDoc ? lineMinor : settleMinor;
    const isNegative = effectiveMinor < 0n;
    const selectedParty = sortedParties.find(p => `${p.kind}:${p.id}` === editor.partyKey) ?? null;
    const partyNetMinor = selectedParty ? (parseExactMoneyMinor(selectedParty.netReceivable) ?? 0n) : 0n;
    const catList = isLineDoc ? availableCategories(editor.docKind === 'EXPENSE' ? 'EXPENSE' : 'INCOME', editor.lines.map(l => l.categoryId)) : [];
    const catOptions: FinanceSelectOption[] = catList.map(c => ({ value: c.id, label: `${c.code} ${c.name}${c.enabled ? '' : '（历史旧项）'}`, searchText: `${c.code} ${c.name} ${STAT_GROUP_LABELS[c.statGroup]}`, badge: !c.includeInProfit ? '不计利润' : undefined, badgeTone: !c.includeInProfit ? 'neutral' : undefined, meta: STAT_GROUP_LABELS[c.statGroup], muted: !c.enabled }));

    const updateLine = (key: string, patch: Partial<LineDraft>) => setEditor(prev => {
      if (!prev) return prev;
      const prevLineMinor = sumMinorDrafts(prev.lines), nextLines = prev.lines.map(l => l.key === key ? { ...l, ...patch } : l);
      let nextSettlements = prev.settlements;
      if (!prev.splitMode && !prev.unpaidCredit && !prev.isPartialCredit && prev.settlements.length === 1 && patch.amount !== undefined) {
        const curStr = prev.settlements[0]!.amount.trim(), curMinor = parseExactMoneyMinor(curStr);
        if (curStr === '' || curMinor === prevLineMinor) {
          const nextSum = sumMinorDrafts(nextLines);
          nextSettlements = [{ ...prev.settlements[0]!, amount: nextSum !== 0n ? formatMinorDecimal(nextSum) : '' }];
        }
      }
      return { ...prev, lines: nextLines, settlements: nextSettlements };
    });

    const switchFamilyKind = (nextKind: 'EXPENSE' | 'PAYMENT' | 'RECEIPT' | 'OTHER_INCOME') => {
      if (editorLocked || editor.docKind === nextKind) return;
      setDrawerErr(null);
      setEditor(prev => {
        if (!prev) return prev;
        const firstExpCat = (refs?.recentExpenseCategoryIds ?? []).find(id => refs?.categories.some(c => c.id === id && c.enabled && c.isLeaf)) ?? refs?.categories.find(c => c.kind === 'EXPENSE' && c.enabled && c.isLeaf)?.id ?? '';
        const nextLines = nextKind === 'EXPENSE' && prev.lines.length === 0 ? [{ key: nextKey(), categoryId: firstExpCat, amount: '', purpose: '' }]
          : nextKind === 'OTHER_INCOME' && prev.lines.length === 0 ? [{ key: nextKey(), categoryId: '', amount: '', purpose: '' }] : prev.lines;
        const toLineDoc = nextKind === 'EXPENSE' || nextKind === 'OTHER_INCOME';
        const lineSum = sumMinorDrafts(nextLines);
        const nextSet = toLineDoc && prev.settlements.length === 1
          ? [{ ...prev.settlements[0]!, amount: lineSum !== 0n ? formatMinorDecimal(lineSum) : '' }]
          : prev.settlements;
        return { ...prev, docKind: nextKind, unpaidCredit: false, isPartialCredit: false, splitMode: prev.settlements.length > 1, partyKey: toLineDoc ? '' : prev.partyKey, lines: nextLines, settlements: nextSet };
      });
    };

    const headerExtra = editor.id ? null
      : isExpenseFamily
        ? <FinancePillTabs size="inline" ariaLabel="支出子类型" disabled={editorLocked} value={editor.docKind as 'EXPENSE' | 'PAYMENT'} onChange={v => switchFamilyKind(v)} items={[{ value: 'EXPENSE', label: '费用单（日常付款）' }, { value: 'PAYMENT', label: '付款单（往来付款）' }]} />
        : isIncomeFamily
          ? <FinancePillTabs size="inline" ariaLabel="收入子类型" disabled={editorLocked} value={editor.docKind as 'RECEIPT' | 'OTHER_INCOME'} onChange={v => switchFamilyKind(v)} items={[{ value: 'RECEIPT', label: '收款单（往来收款）' }, { value: 'OTHER_INCOME', label: '收入单（日常收款）' }]} />
          : null;

    const addAccountSplit = () => setEditor(prev => {
      if (!prev) return prev;
      const lm = isLineDoc ? sumMinorDrafts(prev.lines) : 0n;
      const base = prev.settlements.length === 1 && isLineDoc && !prev.splitMode && !prev.isPartialCredit && !prev.unpaidCredit && !prev.settlements[0]!.amount.trim() && lm !== 0n
        ? [{ ...prev.settlements[0]!, amount: formatMinorDecimal(lm) }] : prev.settlements;
      return { ...prev, splitMode: true, settlements: [...base, { key: nextKey(), paymentAccountId: '', amount: '' }] };
    });
    const removeLine = (lineKey: string) => setEditor(prev => {
      if (!prev || prev.lines.length <= 1) return prev;
      const prevLineM = sumMinorDrafts(prev.lines), nextLines = prev.lines.filter(l => l.key !== lineKey);
      let nextSet = prev.settlements;
      if (!prev.splitMode && !prev.unpaidCredit && !prev.isPartialCredit && prev.settlements.length === 1) {
        const curStr = prev.settlements[0]!.amount.trim(), curM = parseExactMoneyMinor(curStr);
        if (curStr === '' || curM === prevLineM) { const ns = sumMinorDrafts(nextLines); nextSet = [{ ...prev.settlements[0]!, amount: ns !== 0n ? formatMinorDecimal(ns) : '' }]; }
      }
      return { ...prev, lines: nextLines, settlements: nextSet };
    });
    const showLinePurpose = isLineDoc && (editor.lines.length > 1 || editor.lines.some(l => l.purpose.trim() !== ''));
    const showSplitAccounts = editor.settlements.length > 1 || (isLineDoc && editor.splitMode && !editor.isPartialCredit && !effectiveUnpaid);
    const discDraftMinor = !isNegative ? (parseExactMoneyMinor(editor.discountAmount) ?? 0n) : 0n;
    const offsetTotalMinor = settleMinor > 0n ? settleMinor + discDraftMinor : settleMinor;
    const splitDiffMinor = lineMinor - settleMinor;

    const fillFullDebt = () => {
      if (!selectedParty || partyNetMinor === 0n) return;
      const absMinor = partyNetMinor < 0n ? -partyNetMinor : partyNetMinor;
      setEditor(prev => {
        if (!prev) return prev;
        const discM = parseExactMoneyMinor(prev.discountAmount);
        const deduct = discM !== null && discM > 0n && discM < absMinor ? discM : 0n;
        return {
          ...prev,
          discountAmount: deduct > 0n ? prev.discountAmount : '',
          settlements: [{ ...(prev.settlements[0] ?? { key: nextKey(), paymentAccountId: '', amount: '' }), amount: formatMinorDecimal(absMinor - deduct) }],
        };
      });
    };
    const canQuickFillDebt = !editor.id && !isViewMode && selectedParty !== null && editor.settlements.length <= 1 && ((editor.docKind === 'PAYMENT' && partyNetMinor < 0n) || (editor.docKind === 'RECEIPT' && partyNetMinor > 0n));
    const drawerBadge = editor.status === 'VOID'
      ? <span className="fin-tag gray">已作废</span>
      : editor.status === 'DRAFT'
        ? <span className="fin-tag amber">草稿</span>
        : editor.id
          ? (isViewMode ? <span className="fin-tag green">已入账</span> : <span className="fin-tag blue">编辑中</span>)
          : undefined;
    const footerLeft = editor.id
      ? (canEdit ? <button type="button" className="btn fin-btn-danger" disabled={editorLocked} onClick={() => { ++openReqSeqRef.current; setConfirmVoid(editor); }}>作废单据</button> : undefined)
      : <button type="button" className="btn" disabled={editorLocked} onClick={closeDrawer}>取消</button>;
    const footerRight = editor.id && isViewMode ? (
      <>
        <button type="button" className="btn fin-btn-soft" disabled={editorLocked} onClick={handleCopyAsNew}>复制为新单</button>
        <button type="button" className="btn" disabled={editorLocked} onClick={closeDrawer}>关闭</button>
        {canEdit && <button type="button" className="btn primary" disabled={editorLocked} onClick={() => { setDrawerErr(null); setEditor(prev => prev ? { ...prev, mode: 'EDIT' } : prev); }}>编辑</button>}
      </>
    ) : editor.id ? (
      <>
        <button type="button" className="btn fin-btn-soft" disabled={editorLocked} onClick={handleCopyAsNew}>复制为新单</button>
        <button type="button" className="btn" disabled={editorLocked} onClick={() => { setDrawerErr(null); setEditor(originalDetailRef.current ? detailToEditor(originalDetailRef.current) : null); }}>取消</button>
        {editor.status === 'DRAFT' && !isTransfer && <button type="button" className="btn" disabled={saving || (uncertainAction !== null && uncertainAction !== 'SAVE_DRAFT')} onClick={() => void submitEditor('SAVE_DRAFT')}>{uncertainAction === 'SAVE_DRAFT' ? '重试暂存' : '暂存草稿'}</button>}
        <button type="button" className="btn primary" disabled={saving || (uncertainAction !== null && uncertainAction !== 'SAVE_AND_APPROVE')} onClick={() => void submitEditor('SAVE_AND_APPROVE')}>{saving ? '保存中…' : uncertainAction === 'SAVE_AND_APPROVE' ? '重试保存' : '保存'}</button>
      </>
    ) : (
      <>
        <button type="button" className="btn fin-btn-soft" disabled={saving || (uncertainAction !== null && uncertainAction !== 'SAVE_AND_APPROVE')} onClick={() => void submitEditor('SAVE_AND_APPROVE', true)}>保存并再记一笔</button>
        <button type="button" className="btn primary" disabled={saving || (uncertainAction !== null && uncertainAction !== 'SAVE_AND_APPROVE')} onClick={() => void submitEditor('SAVE_AND_APPROVE')}>{saving ? '保存中…' : uncertainAction === 'SAVE_AND_APPROVE' ? '重试保存' : '保存'}</button>
      </>
    );

    return (
      <FinanceDrawer title={drawerTitleFor(editor)} badge={drawerBadge} headerExtra={headerExtra} footerLeft={footerLeft} footerRight={footerRight} readOnly={isViewMode} closeDisabled={editorLocked} onClose={closeDrawer}>
        {drawerErr && <div className="fin-impact-bar error">{drawerErr}</div>}
        {isViewMode && <div className="fin-readonly-bar">当前为只读查看状态，不可修改；如需调整请点右下角「编辑」。</div>}
        {!editor.id && editor.copiedFromNumber && <div className="fin-copy-bar">已复制自 <strong>{editor.copiedFromNumber}</strong>：日期已设为今天，金额与抹零已清空</div>}
        {!editor.id && editor.copyWarning && <div className="fin-copy-warn">{editor.copyWarning}</div>}
        {uncertainAction && (
          <div className="fin-impact-bar error" data-finance-uncertain="true">
            <span>上次提交结果待确认：表单已锁定原内容，请点「重试保存」取回结果防重复记账；若已确认入账可放弃关闭。</span>
            <button type="button" className="btn" disabled={saving} onClick={() => { pendingWriteKeys.delete(`DOC:${editor.id ?? 'new'}`); writeLockRef.current = false; originalDetailRef.current = null; setUncertainAction(null); setDrawerErr(null); onUnresolvedWriteChange(false); setEditor(null); void loadRefs(); void loadList(); }}>放弃并返回列表</button>
          </div>
        )}
        <fieldset disabled={editorLocked || isViewMode} style={{ border: 0, padding: 0, margin: 0, minWidth: 0, display: 'contents' }}>
          {(editor.docKind === 'EXPENSE' || editor.docKind === 'OTHER_INCOME') && (() => {
            const isExp = editor.docKind === 'EXPENSE';
            return (
              <>
                {isExp && (
                  <>
                    <div className="fin-field">
                      <div className="fin-field-head"><label>费用归属<span className="fin-req">*</span></label></div>
                      <FinancePillTabs size="block" ariaLabel="费用归属" disabled={editorLocked || isViewMode} value={editor.scopeMode} onChange={v => setEditor({ ...editor, scopeMode: v, hallId: v === 'HQ' ? '' : editor.hallId })} items={[{ value: 'HQ', label: '总部公共' }, { value: 'HALL', label: '指定门店' }]} />
                    </div>
                    {editor.scopeMode === 'HALL' && (
                      <div className="fin-field">
                        <div className="fin-field-head"><label>选择营业厅<span className="fin-req">*</span></label></div>
                        <FinanceSearchSelect options={editorHallOptions} value={editor.hallId} onChange={v => setEditor({ ...editor, hallId: v })} placeholder="搜索并选择归属营业厅…" size="lg" variant="white" disabled={editorLocked || isViewMode} width="100%" popupMinWidth={320} ariaLabel="归属营业厅" />
                      </div>
                    )}
                  </>
                )}
                <div className="fin-box">
                  <div className="fin-box-head">
                    <label>{isExp ? '费用明细' : '收入明细'}<span className="fin-req">*</span></label>
                    {!isViewMode && <button type="button" className="fin-link-btn" disabled={editorLocked} onClick={() => setEditor({ ...editor, lines: [...editor.lines, { key: nextKey(), categoryId: isExp ? (catList[0]?.id ?? '') : '', amount: '', purpose: '' }] })}>{isExp ? '+ 添加费用明细' : '+ 添加收入明细'}</button>}
                  </div>
                  {showLinePurpose && <div className="fin-line-cols"><span>{isExp ? '费用项目' : '收入项目'}</span><span>用途 / 说明（选填）</span><span className="fin-num">金额</span><span /></div>}
                  {editor.lines.map((line, idx) => showLinePurpose ? (
                    <div key={line.key} className="fin-line-row">
                      <FinanceSearchSelect options={catOptions} value={line.categoryId} onChange={v => updateLine(line.key, { categoryId: v })} placeholder={isExp ? '搜索费用项目…' : '搜索收入项目…'} showSelectedBadge size="lg" variant="white" disabled={editorLocked || isViewMode} width="100%" popupMinWidth={340} ariaLabel={isExp ? '费用项目' : '收入项目'} />
                      <input className="fin-input is-lg" value={line.purpose} disabled={editorLocked || isViewMode} onChange={e => updateLine(line.key, { purpose: e.target.value })} placeholder="用途说明" aria-label={`明细用途 ${idx + 1}`} />
                      <FinanceAmountInput key={`${line.key}-${editor.copySeq}`} value={line.amount} onChange={v => updateLine(line.key, { amount: v })} disabled={editorLocked || isViewMode} ariaLabel={isExp ? '支出金额' : '收入金额'} autoFocus={idx === 0 && !editor.id} />
                      {!isViewMode && editor.lines.length > 1 ? <button type="button" className="fin-del-icon" title="删除行" disabled={editorLocked} onClick={() => removeLine(line.key)}>×</button> : <span />}
                    </div>
                  ) : (
                    <div key={line.key} className="fin-grid-main">
                      <FinanceSearchSelect options={catOptions} value={line.categoryId} onChange={v => updateLine(line.key, { categoryId: v })} placeholder={isExp ? '搜索费用项目编码或名称…' : '搜索收入项目（如 利息、租金、贷款）…'} showSelectedBadge size="lg" variant="white" disabled={editorLocked || isViewMode} width="100%" popupMinWidth={340} ariaLabel={isExp ? '费用项目' : '收入项目'} />
                      <FinanceAmountInput key={`${line.key}-${editor.copySeq}`} value={line.amount} onChange={v => updateLine(line.key, { amount: v })} disabled={editorLocked || isViewMode} ariaLabel={isExp ? '支出金额' : '收入金额'} autoFocus={idx === 0 && !editor.id} />
                    </div>
                  ))}
                  {editor.lines.length > 1 && <div className="fin-box-foot"><span>共 {editor.lines.length} 笔{isExp ? '费用' : '收入'}明细</span><span>{isExp ? '费用' : '收入'}总额 <strong>¥{formatMoney(formatMinorDecimal(lineMinor))}</strong></span></div>}
                </div>
                <div className="fin-box">
                  <div className="fin-box-head">
                    <label>{isExp ? (showSplitAccounts ? '付款账户拆分' : '付款账户与日期') : (showSplitAccounts ? '收款账户拆分' : '收款账户与日期')}<span className="fin-req">*</span></label>
                    {!isViewMode && <button type="button" className="fin-link-btn" disabled={editorLocked} onClick={addAccountSplit}>+ 添加账户拆分</button>}
                  </div>
                  {!showSplitAccounts ? (
                    <div className="fin-grid-main">
                      <FinanceSearchSelect options={editorAccountOptions} value={editor.settlements[0]?.paymentAccountId ?? ''} onChange={v => setEditor({ ...editor, settlements: editor.settlements.map((s, i) => i === 0 ? { ...s, paymentAccountId: v, paymentMethodId: v === s.paymentAccountId ? s.paymentMethodId : null } : s) })} placeholder="搜索账户名称或尾号…" showSelectedBadge size="lg" variant="white" disabled={editorLocked || isViewMode} width="100%" popupMinWidth={380} ariaLabel={isExp ? '付款账户' : '收款账户'} />
                      <FinanceDateInput label="单据日期" required size="lg" variant="white" disabled={editorLocked || isViewMode} value={editor.businessDate} onChange={v => setEditor({ ...editor, businessDate: v })} width="100%" />
                    </div>
                  ) : (
                    <>
                      {editor.settlements.map((s, idx) => (
                        <div key={s.key} className="fin-sub-line">
                          <FinanceSearchSelect options={editorAccountOptions} value={s.paymentAccountId} onChange={v => setEditor({ ...editor, settlements: editor.settlements.map(x => x.key === s.key ? { ...x, paymentAccountId: v, paymentMethodId: v === x.paymentAccountId ? x.paymentMethodId : null } : x) })} placeholder={`${isExp ? '付款' : '收款'}账户 ${idx + 1}`} showSelectedBadge size="lg" variant="white" disabled={editorLocked || isViewMode} width="100%" popupMinWidth={380} ariaLabel={`${isExp ? '付款' : '收款'}账户 ${idx + 1}`} />
                          <FinanceAmountInput value={s.amount} onChange={v => setEditor({ ...editor, settlements: editor.settlements.map(x => x.key === s.key ? { ...x, amount: v } : x) })} disabled={editorLocked || isViewMode} ariaLabel={`${isExp ? '付款' : '收款'}金额 ${idx + 1}`} />
                          {!isViewMode && editor.settlements.length > 1 ? <button type="button" className="fin-del-icon" title="删除账户" disabled={editorLocked} onClick={() => setEditor(prev => {
                            if (!prev) return prev;
                            const next = prev.settlements.filter(x => x.key !== s.key);
                            if (next.length === 1) {
                              const lm = sumMinorDrafts(prev.lines);
                              const remMinor = parseExactMoneyMinor(next[0]!.amount);
                              if (prev.docKind === 'EXPENSE' && prev.partyKey) {
                                const backToUnpaid = prev.unpaidCredit && !next[0]!.paymentAccountId && !next[0]!.amount.trim();
                                return { ...prev, splitMode: false, isPartialCredit: !backToUnpaid && (prev.isPartialCredit || remMinor !== lm), settlements: next };
                              }
                              return { ...prev, splitMode: !(remMinor !== null && remMinor === lm), settlements: next };
                            }
                            return { ...prev, settlements: next };
                          })}>×</button> : <span />}
                        </div>
                      ))}
                      <div className="fin-box-foot">
                        <span className="fin-inline-disc">单据日期 <FinanceDateInput label="单据日期" required size="sm" variant="white" disabled={editorLocked || isViewMode} value={editor.businessDate} onChange={v => setEditor({ ...editor, businessDate: v })} width={128} /></span>
                        <span className={splitDiffMinor === 0n && lineMinor !== 0n ? 'fin-pos' : 'fin-neg'}>已分摊 ¥{formatMoney(formatMinorDecimal(settleMinor))}{splitDiffMinor === 0n && lineMinor !== 0n ? '（已平账 ✓）' : `（差额 ¥${formatMoney(formatMinorDecimal(splitDiffMinor))}）`}</span>
                      </div>
                    </>
                  )}
                </div>
                {isExp && (editor.isPartialCredit || (editor.unpaidCredit && !effectiveUnpaid)) && editor.settlements.length <= 1 && (
                  <div className="fin-grid-main">
                    <div className="fin-field">
                      <div className="fin-field-head"><label>历史往来单位</label></div>
                      <FinanceSearchSelect options={partySelectOptions} value={editor.partyKey} onChange={v => setEditor(prev => { if (!prev) return prev; const lm = sumMinorDrafts(prev.lines); return { ...prev, partyKey: v, unpaidCredit: !!v && prev.unpaidCredit, isPartialCredit: !!v && prev.isPartialCredit, splitMode: false, settlements: !v && prev.settlements.length === 1 ? [{ ...prev.settlements[0]!, amount: lm !== 0n ? formatMinorDecimal(lm) : '' }] : prev.settlements }; })} clearable placeholder="无（全额现结）" size="lg" variant="white" disabled={editorLocked || isViewMode} width="100%" popupMinWidth={380} ariaLabel="部分挂账往来单位" />
                    </div>
                    <div className="fin-field">
                      <div className="fin-field-head"><label>本次实付金额<span className="fin-req">*</span></label></div>
                      <FinanceAmountInput value={editor.settlements[0]?.amount ?? ''} onChange={v => setEditor({ ...editor, settlements: editor.settlements.map((s, i) => i === 0 ? { ...s, amount: v } : s) })} disabled={editorLocked || isViewMode} ariaLabel="部分挂账实付金额" />
                    </div>
                  </div>
                )}
                <div className="fin-field"><div className="fin-field-head"><label>备注说明</label></div><input className="fin-input is-lg" value={editor.note} disabled={editorLocked || isViewMode} onChange={e => setEditor({ ...editor, note: e.target.value })} placeholder={isExp ? '选填，如 过路费、11月专柜扣点及水电' : '选填，如 季度存款利息、场地租金'} /></div>
              </>
            );
          })()}

          {(editor.docKind === 'PAYMENT' || editor.docKind === 'RECEIPT') && (() => {
            const isPay = editor.docKind === 'PAYMENT';
            return (
              <>
                <div className="fin-grid-main">
                  <div className="fin-field">
                    <div className="fin-field-head"><label>往来单位（供应商 / 客户）<span className="fin-req">*</span></label></div>
                    <FinanceSearchSelect options={partySelectOptions} value={editor.partyKey} onChange={v => setEditor({ ...editor, partyKey: v })} placeholder="搜索往来单位名称或编码…" size="lg" variant="white" disabled={editorLocked || isViewMode} width="100%" popupMinWidth={400} ariaLabel="往来单位" />
                  </div>
                  <div className="fin-field">
                    <div className="fin-field-head"><label>单据日期<span className="fin-req">*</span></label></div>
                    <FinanceDateInput label="单据日期" required size="lg" variant="white" disabled={editorLocked || isViewMode} value={editor.businessDate} onChange={v => setEditor({ ...editor, businessDate: v })} width="100%" />
                  </div>
                </div>
                {selectedParty && (
                  <div className="fin-bal-callout">
                    <span>{isPay ? (partyNetMinor < 0n ? <>当前应付欠款：<strong className="fin-neg">{formatSignedYuan(selectedParty.netReceivable, { showPlus: true })}</strong></> : <>当前往来余额：<strong>{formatSignedBalance(selectedParty.netReceivable).text}</strong></>) : (partyNetMinor > 0n ? <>当前应收欠款：<strong className="fin-blue">{formatSignedYuan(selectedParty.netReceivable, { showPlus: true })}</strong></> : <>当前往来余额：<strong>{formatSignedBalance(selectedParty.netReceivable).text}</strong></>)}</span>
                    {canQuickFillDebt && <button type="button" className="fin-link-btn" disabled={editorLocked} onClick={fillFullDebt}>一键填入全部欠款</button>}
                  </div>
                )}
                <div className="fin-box">
                  <div className="fin-box-head">
                    <label>{isPay ? '付款方式与实付明细' : '收款方式与实收明细'}<span className="fin-req">*</span></label>
                    {!isViewMode && <button type="button" className="fin-link-btn" disabled={editorLocked} onClick={addAccountSplit}>+ 添加账户拆分</button>}
                  </div>
                  {editor.settlements.length <= 1 ? (
                    <div className="fin-grid-main">
                      <FinanceSearchSelect options={editorAccountOptions} value={editor.settlements[0]?.paymentAccountId ?? ''} onChange={v => setEditor({ ...editor, settlements: editor.settlements.map((s, i) => i === 0 ? { ...s, paymentAccountId: v, paymentMethodId: v === s.paymentAccountId ? s.paymentMethodId : null } : s) })} placeholder="搜索账户名称或尾号…" showSelectedBadge size="lg" variant="white" disabled={editorLocked || isViewMode} width="100%" popupMinWidth={380} ariaLabel={isPay ? '付款账户' : '收款账户'} />
                      <FinanceAmountInput key={`pay-amt-${editor.copySeq}`} value={editor.settlements[0]?.amount ?? ''} onChange={v => setEditor({ ...editor, settlements: editor.settlements.map((s, i) => i === 0 ? { ...s, amount: v } : s) })} disabled={editorLocked || isViewMode} ariaLabel={isPay ? '实付金额' : '实收金额'} autoFocus={!editor.id} />
                    </div>
                  ) : editor.settlements.map((s, idx) => (
                    <div key={s.key} className="fin-sub-line">
                      <FinanceSearchSelect options={editorAccountOptions} value={s.paymentAccountId} onChange={v => setEditor({ ...editor, settlements: editor.settlements.map(x => x.key === s.key ? { ...x, paymentAccountId: v, paymentMethodId: v === x.paymentAccountId ? x.paymentMethodId : null } : x) })} placeholder={`账户 ${idx + 1}`} showSelectedBadge size="lg" variant="white" disabled={editorLocked || isViewMode} width="100%" popupMinWidth={380} ariaLabel={`结算账户 ${idx + 1}`} />
                      <FinanceAmountInput key={idx === 0 ? `pay-split-0-${editor.copySeq}` : s.key} value={s.amount} onChange={v => setEditor({ ...editor, settlements: editor.settlements.map(x => x.key === s.key ? { ...x, amount: v } : x) })} disabled={editorLocked || isViewMode} ariaLabel={`账户金额 ${idx + 1}`} autoFocus={idx === 0 && !editor.id} />
                      {!isViewMode ? <button type="button" className="fin-del-icon" title="删除账户" disabled={editorLocked} onClick={() => setEditor({ ...editor, settlements: editor.settlements.filter(x => x.key !== s.key) })}>×</button> : <span />}
                    </div>
                  ))}
                  <div className="fin-box-foot">
                    <span className="fin-inline-disc">抹零 <FinanceAmountInput value={isNegative ? '0.00' : editor.discountAmount} onChange={v => setEditor({ ...editor, discountAmount: v })} disabled={editorLocked || isViewMode || isNegative} placeholder={isNegative ? '红字锁0' : '0.00'} ariaLabel="抹零金额" /></span>
                    <span>{settleMinor < 0n ? <>本次红字冲回 <strong className="fin-neg">¥{formatMoney(formatMinorDecimal(-settleMinor))}</strong></> : discDraftMinor > 0n ? <>{isPay ? '实付' : '实收'} ¥{formatMoney(formatMinorDecimal(settleMinor))} + 抹零 ¥{formatMoney(formatMinorDecimal(discDraftMinor))} = 冲抵 <strong>¥{formatMoney(formatMinorDecimal(offsetTotalMinor))}</strong></> : <>本次共冲抵欠款 <strong>¥{formatMoney(formatMinorDecimal(offsetTotalMinor))}</strong></>}</span>
                  </div>
                </div>
                <div className="fin-field"><div className="fin-field-head"><label>备注说明</label></div><input className="fin-input is-lg" value={editor.note} disabled={editorLocked || isViewMode} onChange={e => setEditor({ ...editor, note: e.target.value })} placeholder={isPay ? '选填，如 结清12月货款 / 退还往来款' : '选填，如 结清11月专柜回款 / 收回往来款'} /></div>
              </>
            );
          })()}

          {isTransfer && (
            <>
              <div className="fin-field"><div className="fin-field-head"><label>转出账户<span className="fin-req">*</span></label></div><FinanceSearchSelect options={editorAccountOptions} value={editor.fromAccountId} onChange={v => setEditor({ ...editor, fromAccountId: v })} placeholder="搜索转出账户名称或尾号…" showSelectedBadge size="lg" variant="white" disabled={editorLocked || isViewMode} width="100%" popupMinWidth={360} ariaLabel="转出账户" /></div>
              <div className="fin-field"><div className="fin-field-head"><label>转入账户<span className="fin-req">*</span></label></div><FinanceSearchSelect options={editorAccountOptions} value={editor.toAccountId} onChange={v => setEditor({ ...editor, toAccountId: v })} placeholder="搜索转入账户名称或尾号…" showSelectedBadge size="lg" variant="white" disabled={editorLocked || isViewMode} width="100%" popupMinWidth={360} ariaLabel="转入账户" /></div>
              <div className="fin-grid-main">
                <div className="fin-field"><div className="fin-field-head"><label>转账金额<span className="fin-req">*</span></label></div><FinanceAmountInput key={`tr-amt-${editor.copySeq}`} value={editor.transferAmount} onChange={v => setEditor({ ...editor, transferAmount: v })} disabled={editorLocked || isViewMode} ariaLabel="转账金额" autoFocus={!editor.id} /></div>
                <div className="fin-field"><div className="fin-field-head"><label>单据日期<span className="fin-req">*</span></label></div><FinanceDateInput label="转账日期" required size="lg" variant="white" disabled={editorLocked || isViewMode} value={editor.businessDate} onChange={v => setEditor({ ...editor, businessDate: v })} width="100%" /></div>
              </div>
              <div className="fin-field"><div className="fin-field-head"><label>备注说明</label></div><input className="fin-input is-lg" value={editor.note} disabled={editorLocked || isViewMode} onChange={e => setEditor({ ...editor, note: e.target.value })} placeholder="选填，如 商场11月结款回公户" /></div>
            </>
          )}
        </fieldset>
        {(editor.sourceNumber || editor.creatorName) && <div className="fin-muted" style={{ fontSize: 12, marginTop: 'auto' }}>{editor.creatorName ? `制单人：${editor.creatorName}` : ''}{editor.sourceNumber ? ` ｜ 原始历史单号：${editor.sourceNumber}` : ''}</div>}
      </FinanceDrawer>
    );
  };

  return (
    <section className="tc-list fin-page">
      <div className="fin-head">
        <h1>财务记账</h1>
        <div className="fin-actions">
          <button type="button" className="btn" disabled={saving || exporting || uncertainAction !== null} onClick={() => void exportList()}>{exporting ? '导出中…' : '导出 Excel'}</button>
          <button type="button" className={tab === 'expenses' ? 'btn primary' : 'btn fin-btn-soft'} disabled={saving || uncertainAction !== null} onClick={() => openCreateDrawer(tab === 'expenses' && subFilter === 'SECONDARY' ? 'PAYMENT' : 'EXPENSE')}>+ 支出</button>
          <button type="button" className={tab === 'receipts' ? 'btn primary' : 'btn fin-btn-soft'} disabled={saving || uncertainAction !== null} onClick={() => openCreateDrawer(tab === 'receipts' && subFilter === 'SECONDARY' ? 'OTHER_INCOME' : 'RECEIPT')}>+ 收入</button>
          <button type="button" className={tab === 'transfers' ? 'btn primary' : 'btn fin-btn-soft'} disabled={saving || uncertainAction !== null} onClick={() => openCreateDrawer('ACCOUNT_TRANSFER')}>+ 转账</button>
        </div>
      </div>

      <div className="fin-tabs-nav">
        <div className="fin-tabs">
          <button type="button" className={`fin-tab ${tab === 'expenses' ? 'active' : ''}`} disabled={saving || uncertainAction !== null} onClick={() => switchTab('expenses')}>支出 <span className="fin-tab-cnt">{pageData?.tabCounts.expense ?? 0}</span></button>
          <button type="button" className={`fin-tab ${tab === 'receipts' ? 'active' : ''}`} disabled={saving || uncertainAction !== null} onClick={() => switchTab('receipts')}>收入 <span className="fin-tab-cnt">{pageData?.tabCounts.receipt ?? 0}</span></button>
          <button type="button" className={`fin-tab ${tab === 'transfers' ? 'active' : ''}`} disabled={saving || uncertainAction !== null} onClick={() => switchTab('transfers')}>账户转账 <span className="fin-tab-cnt">{pageData?.tabCounts.transfer ?? 0}</span></button>
        </div>
      </div>

      {error && <div className="fin-impact-bar error">{error}</div>}

      <div className="fin-filters">
        {tab === 'expenses' && <FinancePillTabs ariaLabel="支出类型筛选" value={subFilter} onChange={v => { setSubFilter(v); if (v === 'SECONDARY' && (scopeFilter || applied.scopeFilter)) { setScopeFilter(''); setApplied(prev => ({ ...prev, scopeFilter: '' })); } setPage(1); }} items={[{ value: 'ALL', label: '全部' }, { value: 'PRIMARY', label: '费用单' }, { value: 'SECONDARY', label: '付款单' }]} />}
        {tab === 'receipts' && <FinancePillTabs ariaLabel="收入类型筛选" value={subFilter} onChange={v => { setSubFilter(v); setPage(1); }} items={[{ value: 'ALL', label: '全部' }, { value: 'PRIMARY', label: '收款单' }, { value: 'SECONDARY', label: '收入单' }]} />}
        {tab === 'expenses' && subFilter !== 'SECONDARY' && <FinanceSearchSelect options={filterScopeOptions} value={scopeFilter} onChange={v => { setScopeFilter(v); setApplied(prev => ({ ...prev, scopeFilter: v })); setPage(1); }} allLabel="全部归属" searchPlaceholder="搜索总部公共或门店…" width={118} popupMinWidth={220} ariaLabel="归属筛选" />}
        <FinanceDateInput label="开始日期" value={dateFrom} onChange={setDateFrom} width={116} />
        <FinanceDateInput label="结束日期" value={dateTo} onChange={setDateTo} width={116} />
        <FinanceSearchSelect options={filterAccountOptions} value={accountId} onChange={v => { setAccountId(v); setApplied(prev => ({ ...prev, accountId: v })); setPage(1); }} allLabel="全部资金账户" searchPlaceholder="搜账户名或尾号（如 5733、8016）…" clearable width={168} popupMinWidth={380} ariaLabel="资金账户筛选" />
        <input className="fin-input fin-search-input" value={search} onChange={e => setSearch(e.target.value)} placeholder={tab === 'transfers' ? '搜索单号或备注…' : '单号 / 往来单位 / 项目 / 备注'} aria-label="搜索单据" />
        <div className="fin-filter-actions">
          <button type="button" className="btn primary" onClick={() => { setApplied({ scopeFilter, dateFrom, dateTo, accountId, search }); setPage(1); }}>查询</button>
          <button type="button" className="btn" onClick={() => { setScopeFilter(''); setDateFrom(''); setDateTo(''); setAccountId(''); setSearch(''); setApplied({ scopeFilter: '', dateFrom: '', dateTo: '', accountId: '', search: '' }); setPage(1); }}>重置</button>
        </div>
      </div>

      <div className="fin-table-wrap">
        <table className="fin-table">
          <thead>
            {tab === 'expenses' && <tr><th style={{ width: 90 }}>日期</th><th style={{ width: 132 }}>单据编号</th><th style={{ width: 62 }}>类型</th><th>归属 / 往来单位</th><th style={{ width: 132 }}>费用项目</th><th style={{ width: 168 }}>备注</th><th style={{ width: 152 }}>付款账户</th><th className="fin-num" style={{ width: 122 }}>实付金额</th><th className="fin-center" style={{ width: 52 }}>操作</th></tr>}
            {tab === 'receipts' && <tr><th style={{ width: 90 }}>日期</th><th style={{ width: 132 }}>单据编号</th><th style={{ width: 62 }}>类型</th><th>往来单位 / 归属</th><th style={{ width: 132 }}>收入项目</th><th style={{ width: 168 }}>备注</th><th style={{ width: 152 }}>收款账户</th><th className="fin-num" style={{ width: 122 }}>实收金额</th><th className="fin-center" style={{ width: 52 }}>操作</th></tr>}
            {tab === 'transfers' && <tr><th style={{ width: 102 }}>日期</th><th style={{ width: 152 }}>单据编号</th><th>转出账户</th><th>转入账户</th><th className="fin-num" style={{ width: 136 }}>转账金额</th><th>备注</th><th className="fin-center" style={{ width: 62 }}>操作</th></tr>}
          </thead>
          <tbody>
            {loading && !pageData ? <tr><td colSpan={tab === 'transfers' ? 7 : 9} className="fin-muted fin-center" style={{ padding: 28 }}>正在加载…</td></tr>
              : !pageData || pageData.items.length === 0 ? <tr><td colSpan={tab === 'transfers' ? 7 : 9} className="fin-muted fin-center" style={{ padding: 28 }}>暂无符合条件的单据</td></tr>
              : pageData.items.map(item => {
                const settledMinor = parseExactMoneyMinor(item.settledAmount) ?? 0n, totalMinor = parseExactMoneyMinor(item.totalAmount) ?? 0n, discMinor = parseExactMoneyMinor(item.discountAmount) ?? 0n;
                const neg = settledMinor < 0n, hasDiffTotal = settledMinor !== totalMinor, hasDiscount = discMinor > 0n;
                if (tab === 'transfers') return (
                  <tr key={item.id}>
                    <td>{item.businessDate}</td>
                    <td><button type="button" className="fin-link-btn" disabled={saving} onClick={() => void openDocument(item)}>{item.number}</button></td>
                    <td>{item.fromAccountName ?? '—'}</td><td>{item.toAccountName ?? '—'}</td>
                    <td className="fin-num"><strong>{formatSignedYuan(item.totalAmount)}</strong></td>
                    <td className="fin-ellipsis fin-muted" title={item.note ?? ''}>{item.note || '—'}</td>
                    <td className="fin-center"><button type="button" className="fin-link-btn" disabled={saving} onClick={() => void openDocument(item)}>查看</button></td>
                  </tr>
                );
                if (tab === 'receipts') return (
                  <tr key={item.id}>
                    <td>{item.businessDate}</td>
                    <td><button type="button" className="fin-link-btn" onClick={() => void openDocument(item)}>{item.number}</button>{item.status === 'DRAFT' && <span className="fin-tag sm amber" style={{ marginLeft: 6 }}>草稿</span>}</td>
                    <td><span className={`fin-tag ${item.docKind === 'RECEIPT' ? 'green' : 'blue'}`}>{DOC_KIND_LABELS[item.docKind]}</span></td>
                    <td className="fin-ellipsis-md" title={scopeDisplay(item)}>{scopeDisplay(item)}</td>
                    <td className="fin-ellipsis-sm" style={{ color: item.docKind === 'OTHER_INCOME' && item.categorySummary ? undefined : 'var(--ca-ink-3, #86909c)' }} title={item.docKind === 'OTHER_INCOME' ? (item.categorySummary || '') : ''}>{item.docKind === 'OTHER_INCOME' ? (item.categorySummary || '—') : '—'}</td>
                    <td className={`fin-ellipsis-sm ${item.note ? '' : 'fin-muted'}`} title={item.note ?? ''}>{item.note || '—'}</td>
                    <td className={`fin-ellipsis-sm ${item.accountSummary ? '' : 'fin-muted'}`} title={item.accountSummary || '—'}>{item.accountSummary || '—'}</td>
                    <td className={`fin-num ${neg ? 'fin-neg' : 'fin-pos'}`}><strong>{formatSignedYuan(item.settledAmount)}</strong>{hasDiffTotal && <span className="fin-sub-note">总额 {formatMoney(item.totalAmount)}</span>}{hasDiscount && <span className="fin-sub-note">抹零 {formatMoney(item.discountAmount)}</span>}</td>
                    <td className="fin-center"><button type="button" className="fin-link-btn" onClick={() => void openDocument(item)}>查看</button></td>
                  </tr>
                );
                return (
                  <tr key={item.id}>
                    <td>{item.businessDate}</td>
                    <td><button type="button" className="fin-link-btn" onClick={() => void openDocument(item)}>{item.number}</button>{item.status === 'DRAFT' && <span className="fin-tag sm amber" style={{ marginLeft: 6 }}>草稿</span>}</td>
                    <td><span className={`fin-tag ${item.docKind === 'EXPENSE' ? 'blue' : 'amber'}`}>{DOC_KIND_LABELS[item.docKind]}</span></td>
                    <td className="fin-ellipsis-md" title={scopeDisplay(item)}>{scopeDisplay(item)}</td>
                    <td className="fin-ellipsis-sm" style={{ color: item.docKind === 'EXPENSE' && item.categorySummary ? undefined : 'var(--ca-ink-3, #86909c)' }} title={item.docKind === 'EXPENSE' ? (item.categorySummary || '') : ''}>{item.docKind === 'EXPENSE' ? (item.categorySummary || '—') : '—'}</td>
                    <td className={`fin-ellipsis-sm ${item.note ? '' : 'fin-muted'}`} title={item.note ?? ''}>{item.note || '—'}</td>
                    <td className={`fin-ellipsis-sm ${item.accountSummary ? '' : 'fin-muted'}`} title={item.accountSummary || '—'}>{item.accountSummary || '—'}</td>
                    <td className={`fin-num ${neg ? 'fin-neg' : ''}`}><strong>{formatSignedYuan(item.settledAmount)}</strong>{hasDiffTotal && <span className="fin-sub-note">{!applied.accountId && settledMinor === 0n ? `挂账 ${formatMoney(item.totalAmount)}` : `总额 ${formatMoney(item.totalAmount)}`}</span>}{hasDiscount && <span className="fin-sub-note">抹零 {formatMoney(item.discountAmount)}</span>}</td>
                    <td className="fin-center"><button type="button" className="fin-link-btn" onClick={() => void openDocument(item)}>查看</button></td>
                  </tr>
                );
              })}
          </tbody>
        </table>
      </div>

      {pageData && (
        <div className="fin-foot">
          <div className="fin-totals">
            {tab === 'expenses' && <><span>实付净支出 <strong>{formatSignedYuan(pageData.summary.settledAmount)}</strong></span><span>费用单 <strong>{formatSignedYuan(pageData.summary.primaryAmount)}</strong></span><span>付款单 <strong>{formatSignedYuan(pageData.summary.secondaryAmount)}</strong></span></>}
            {tab === 'receipts' && <><span>实收净收入 <strong className="fin-pos">{formatSignedYuan(pageData.summary.settledAmount)}</strong></span><span>收款单 <strong>{formatSignedYuan(pageData.summary.primaryAmount)}</strong></span><span>收入单 <strong>{formatSignedYuan(pageData.summary.secondaryAmount)}</strong></span></>}
            {tab === 'transfers' && <span>转账合计 <strong>{formatSignedYuan(pageData.summary.totalAmount)}</strong></span>}
          </div>
          <Pagination page={pageData.page} size={pageData.pageSize} total={pageData.total} busy={loading} unit="张" pageSizes={[20, 50, 100]} selectLabel="每页单据数" change={setPage} sizeChange={next => { setPageSize(next as 20 | 50 | 100); setPage(1); }} />
        </div>
      )}

      {renderDrawer()}

      {confirmVoid && (
        <div className="fin-modal-backdrop" onClick={() => !saving && setConfirmVoid(null)}>
          <div className="fin-modal" onClick={e => e.stopPropagation()}>
            <div className="fin-modal-head"><h3>确认作废这张单据吗？</h3></div>
            <div className="fin-modal-body"><p>作废后将立即撤回单据 <strong>{confirmVoid.number}</strong> 对资金账户余额、往来欠款和经营利润表的影响（后台保留操作留痕）。</p></div>
            <div className="fin-modal-foot"><button type="button" className="btn" disabled={saving} onClick={() => setConfirmVoid(null)}>取消</button><button type="button" className="btn primary" style={{ background: 'var(--ca-critical, #f53f3f)', borderColor: 'var(--ca-critical, #f53f3f)' }} disabled={saving} onClick={() => void executeVoid()}>{saving ? '处理中…' : '确认作废'}</button></div>
          </div>
        </div>
      )}
    </section>
  );
}

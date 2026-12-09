import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { FinanceDocumentDetail, FinanceDocumentDraftValues, FinanceDocumentListItem, FinanceDocumentListPage, FinanceReferencesResult } from '../../../../../../packages/application/src/finance-ports.ts';
import type { FinanceDocKind, FinancePartyKind, FinanceScopeKind } from '../../../../../../packages/domain/src/finance.ts';
import { DOC_KIND_LABELS, FinanceHttpError, STAT_GROUP_LABELS, downloadFinanceWorkbook, formatMoney, formatSignedBalance, formatSignedYuan, isDefiniteFinanceWriteFailure, todayIso, type FinanceHttpClient } from '../../../finance/client.ts';
import { Pagination } from '../common/ui/pagination.tsx';
import type { BookkeepingTab } from './feature.tsx';
import { FinanceAmountInput, FinanceDateInput, FinanceDrawer, FinancePillTabs, FinanceSearchSelect, buildAccountOptions, type FinanceSelectOption } from './finance-pickers.tsx';

type CreateWorkbookFn = (rows: readonly (readonly string[])[], title: string, signal?: AbortSignal) => Promise<Uint8Array<ArrayBuffer>>;
type BookkeepingDocKind = 'EXPENSE' | 'PAYMENT' | 'RECEIPT' | 'OTHER_INCOME' | 'ACCOUNT_TRANSFER';
interface LineDraft { readonly key: string; readonly categoryId: string; readonly amount: string; readonly purpose: string; }
interface SettlementDraft { readonly key: string; readonly paymentAccountId: string; readonly paymentMethodId?: string | null | undefined; readonly amount: string; }
interface EditorState {
  readonly id: string | null; readonly version: number | null; readonly status: 'DRAFT' | 'APPROVED' | 'VOID' | null;
  readonly number: string | null; readonly sourceNumber: string | null; readonly creatorName: string | null;
  readonly docKind: BookkeepingDocKind; readonly businessDate: string; readonly scopeMode: 'HQ' | 'HALL'; readonly originalScopeKind: FinanceScopeKind | null; readonly hallId: string;
  readonly unpaidCredit: boolean; readonly partyKey: string; readonly fromAccountId: string; readonly toAccountId: string;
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
  const firstIncCat = refs?.categories.find(c => c.kind === 'INCOME' && c.enabled && c.isLeaf)?.id ?? '';
  return {
    id: null, version: null, status: null, number: null, sourceNumber: null, creatorName: null, docKind: kind,
    businessDate: todayIso(), scopeMode: 'HQ', originalScopeKind: null, hallId: '', unpaidCredit: false, partyKey: '',
    fromAccountId: '', toAccountId: '', transferAmount: '', discountAmount: '', excludeFromProfit: false, note: '',
    lines: kind === 'EXPENSE' ? [{ key: nextKey(), categoryId: firstExpCat, amount: '', purpose: '' }]
      : kind === 'OTHER_INCOME' ? [{ key: nextKey(), categoryId: firstIncCat, amount: '', purpose: '' }] : [],
    settlements: kind === 'ACCOUNT_TRANSFER' ? [] : [{ key: nextKey(), paymentAccountId: firstAcc?.id ?? '', amount: '' }],
  };
}

function detailToEditor(d: FinanceDocumentDetail): EditorState {
  const kind: BookkeepingDocKind = (d.docKind === 'EXPENSE' || d.docKind === 'PAYMENT' || d.docKind === 'RECEIPT' || d.docKind === 'OTHER_INCOME' || d.docKind === 'ACCOUNT_TRANSFER') ? d.docKind : 'EXPENSE';
  const scopeMode: 'HQ' | 'HALL' = d.scopeKind === 'HALL' && d.hallId ? 'HALL' : 'HQ';
  return {
    id: d.id, version: d.version, status: d.status, number: d.number, sourceNumber: d.sourceNumber, creatorName: d.creatorName, docKind: kind,
    businessDate: d.businessDate, scopeMode, originalScopeKind: d.scopeKind, hallId: scopeMode === 'HALL' ? (d.hallId ?? '') : '',
    unpaidCredit: kind === 'EXPENSE' && d.settlements.length === 0 && !!d.partyId,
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

function scopeDisplay(item: FinanceDocumentListItem): string {
  if (item.docKind === 'EXPENSE') return item.scopeKind === 'HALL' ? (item.hallName ?? '营业厅') : '总部公共';
  if (item.docKind === 'OTHER_INCOME') return '总部公共';
  if (item.partyName) return item.partyKind === 'SUPPLIER' ? `${item.partyName}（供应商）` : item.partyName;
  return '—';
}

function drawerTitleFor(editor: EditorState): string {
  if (editor.id) return `编辑${DOC_KIND_LABELS[editor.docKind]}${editor.number ? ` · ${editor.number}` : ''}`;
  if (editor.docKind === 'EXPENSE') return '新建费用单（日常付款）';
  if (editor.docKind === 'PAYMENT') return '新建付款单（付供应商货款）';
  if (editor.docKind === 'RECEIPT') return '新建收款单（收客户货款）';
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
    if (tab !== 'expenses' || !applied.scopeFilter) return { scopeKind: null, hallId: null };
    if (applied.scopeFilter === 'HQ') return { scopeKind: 'HQ', hallId: null };
    if (applied.scopeFilter.startsWith('HALL:')) return { scopeKind: 'HALL', hallId: applied.scopeFilter.slice(5) };
    return { scopeKind: null, hallId: null };
  }, [tab, applied.scopeFilter]);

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
            setTab(detail.docKind === 'ACCOUNT_TRANSFER' ? 'transfers' : (detail.docKind === 'RECEIPT' || detail.docKind === 'OTHER_INCOME') ? 'receipts' : 'expenses');
            setDrawerErr(null); setEditor(detailToEditor(detail));
          }
        } catch (err) { if (reqSeq === openReqSeqRef.current && !writeLockRef.current) handleErr(err); }
      } else if (initialCreateKind) { setDrawerErr(null); setEditor(makeBlankEditor(initialCreateKind, loadedRefs)); }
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
    ++openReqSeqRef.current; setDrawerErr(null); setEditor(makeBlankEditor(kind, refs));
  };

  const openDocument = async (item: FinanceDocumentListItem) => {
    if (saving || uncertainAction !== null || writeLockRef.current) return;
    const reqSeq = ++openReqSeqRef.current;
    setError(null); setDrawerErr(null);
    try {
      const detail = await client.getDocumentDetail(item.id);
      if (reqSeq !== openReqSeqRef.current || writeLockRef.current) return;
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
        : [['日期', '单据编号', '状态', '类型', '归属/往来单位', tab === 'expenses' ? '费用项目' : '收入项目', tab === 'expenses' ? '付款账户' : '收款账户', tab === 'expenses' ? '实付金额' : '实收金额', '单据总额', '抹零', '备注'], ...res.items.map(i => [i.businessDate, i.number, statusText(i.status), DOC_KIND_LABELS[i.docKind], scopeDisplay(i), i.categorySummary, i.accountSummary, i.settledAmount, i.totalAmount, i.discountAmount, i.note ?? ''])];
      const title = tab === 'expenses' ? '支出单据列表' : tab === 'receipts' ? '收入单据列表' : '账户转账列表';
      await downloadFinanceWorkbook(createWorkbook, rows, title, `${title}_${todayIso()}.xlsx`);
    } catch (err) { handleErr(err); } finally { setExporting(false); }
  };

  const submitEditor = async (action: 'SAVE_AND_APPROVE' | 'SAVE_DRAFT', keepNext = false) => {
    if (!editor || saving) return;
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
          if (!l.amount.trim() && !l.categoryId && !l.purpose.trim() && editor.lines.length > 1) continue;
          if (!l.categoryId) { setDrawerErr(`第 ${i + 1} 行明细尚未选择项目`); return; }
          const minor = parseExactMoneyMinor(l.amount);
          if (minor === null) { setDrawerErr(`第 ${i + 1} 行明细金额格式无效（最多保留两位小数）`); return; }
          if (minor === 0n) { setDrawerErr(`第 ${i + 1} 行明细请填写非零金额`); return; }
          parsedLines.push({ categoryId: l.categoryId, minor, purpose: l.purpose.trim() || null });
        }
        preservedLineCats = parsedLines.map(l => l.categoryId).filter(Boolean);
      }
      const parsedSettlements: Array<{ paymentAccountId: string; paymentMethodId: string | null; minor: bigint }> = [];
      if (!editor.unpaidCredit) {
        const lineSumMinor = parsedLines.reduce((acc, item) => acc + item.minor, 0n);
        for (let i = 0; i < editor.settlements.length; i++) {
          const s = editor.settlements[i]!;
          if (!s.amount.trim() && !s.paymentAccountId && editor.settlements.length > 1) continue;
          if (!s.paymentAccountId) { setDrawerErr(`第 ${i + 1} 行资金账户尚未选择`); return; }
          const rawAmt = isLineDoc && editor.settlements.length === 1 && !editor.partyKey && !s.amount.trim() ? formatMinorDecimal(lineSumMinor) : s.amount;
          const minor = parseExactMoneyMinor(rawAmt);
          if (minor === null) { setDrawerErr(`第 ${i + 1} 行资金账户金额格式无效（最多保留两位小数）`); return; }
          if (minor === 0n) { setDrawerErr(`第 ${i + 1} 行资金账户请填写非零金额`); return; }
          const accObj = refs?.accounts.find(a => a.id === s.paymentAccountId);
          parsedSettlements.push({ paymentAccountId: s.paymentAccountId, paymentMethodId: accObj?.paymentMethodId ?? s.paymentMethodId ?? null, minor });
        }
        preservedAccId = parsedSettlements[0]?.paymentAccountId ?? '';
      }
      const totalMinor = (isLineDoc ? parsedLines : parsedSettlements).reduce((acc, item) => acc + item.minor, 0n);
      if (totalMinor === 0n) { setDrawerErr('请填写非零金额'); return; }
      let partyKind: FinancePartyKind | null = null, partyId: string | null = null;
      if (editor.partyKey.includes(':')) { const [pk, pid] = editor.partyKey.split(':'); partyKind = pk as FinancePartyKind; partyId = pid ?? null; }
      if ((editor.docKind === 'PAYMENT' || editor.docKind === 'RECEIPT') && (!partyKind || !partyId)) { setDrawerErr(editor.docKind === 'PAYMENT' ? '请选择供应商或往来单位' : '请选择付款客户或往来单位'); return; }
      if (editor.docKind === 'EXPENSE' && editor.unpaidCredit && (!partyKind || !partyId)) { setDrawerErr('勾选「暂不付款（挂账）」时，请选择挂账往来单位'); return; }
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
      const keepExpenseParty = editor.docKind === 'EXPENSE' && (editor.unpaidCredit || !!editor.partyKey);
      values = {
        docKind: editor.docKind, businessDate: editor.businessDate,
        partyKind: (editor.docKind === 'PAYMENT' || editor.docKind === 'RECEIPT' || keepExpenseParty) ? partyKind : null,
        partyId: (editor.docKind === 'PAYMENT' || editor.docKind === 'RECEIPT' || keepExpenseParty) ? partyId : null,
        adjustDirection: null, scopeKind, hallId, fromAccountId: null, toAccountId: null,
        totalAmount: formatMinorDecimal(totalMinor), discountAmount: discountVal,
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
      if (targetTab !== tab) setTab(targetTab);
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
      await loadRefs(); await latestLoadListRef.current();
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
    setSaving(true); setDrawerErr(null);
    try {
      await client.executeDocumentCommand({ action: 'VOID', requestKey: newRequestKey(), id, expectedVersion: version });
      notify(`已作废单据 ${number ?? ''}`); setConfirmVoid(null); setEditor(null);
      await loadRefs(); await latestLoadListRef.current();
    } catch (err) { handleErr(err, 'drawer'); } finally { setSaving(false); }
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
    const editorLocked = saving || uncertainAction !== null;
    const lineMinor = sumMinorDrafts(editor.lines), settleMinor = editor.unpaidCredit ? 0n : sumMinorDrafts(editor.settlements);
    const effectiveMinor = isTransfer ? (parseExactMoneyMinor(editor.transferAmount) ?? 0n) : isLineDoc ? lineMinor : settleMinor;
    const isNegative = effectiveMinor < 0n;
    const selectedParty = sortedParties.find(p => `${p.kind}:${p.id}` === editor.partyKey) ?? null;
    const partyNetMinor = selectedParty ? (parseExactMoneyMinor(selectedParty.netReceivable) ?? 0n) : 0n;
    const catList = isLineDoc ? availableCategories(editor.docKind === 'EXPENSE' ? 'EXPENSE' : 'INCOME', editor.lines.map(l => l.categoryId)) : [];
    const catOptions: FinanceSelectOption[] = catList.map(c => ({ value: c.id, label: `${c.code} ${c.name}${c.enabled ? '' : '（历史旧项）'}`, searchText: `${c.code} ${c.name} ${STAT_GROUP_LABELS[c.statGroup]}`, meta: STAT_GROUP_LABELS[c.statGroup], muted: !c.enabled }));

    const updateLine = (key: string, patch: Partial<LineDraft>) => setEditor(prev => {
      if (!prev) return prev;
      const prevLineMinor = sumMinorDrafts(prev.lines), nextLines = prev.lines.map(l => l.key === key ? { ...l, ...patch } : l);
      let nextSettlements = prev.settlements;
      if (!prev.unpaidCredit && !prev.partyKey && prev.settlements.length === 1 && patch.amount !== undefined) {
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
        const firstIncCat = refs?.categories.find(c => c.kind === 'INCOME' && c.enabled && c.isLeaf)?.id ?? '';
        const nextLines = nextKind === 'EXPENSE' && prev.lines.length === 0 ? [{ key: nextKey(), categoryId: firstExpCat, amount: '', purpose: '' }]
          : nextKind === 'OTHER_INCOME' && prev.lines.length === 0 ? [{ key: nextKey(), categoryId: firstIncCat, amount: '', purpose: '' }] : prev.lines;
        const toLineDoc = nextKind === 'EXPENSE' || nextKind === 'OTHER_INCOME';
        const lineSum = sumMinorDrafts(nextLines);
        const nextSet = toLineDoc && prev.settlements.length === 1
          ? [{ ...prev.settlements[0]!, amount: lineSum !== 0n ? formatMinorDecimal(lineSum) : '' }]
          : prev.settlements;
        return { ...prev, docKind: nextKind, unpaidCredit: nextKind === 'EXPENSE' ? prev.unpaidCredit : false, partyKey: toLineDoc ? '' : prev.partyKey, lines: nextLines, settlements: nextSet };
      });
    };

    const headerExtra = editor.id ? null
      : isExpenseFamily
        ? <FinancePillTabs size="inline" ariaLabel="支出子类型" disabled={editorLocked} value={editor.docKind as 'EXPENSE' | 'PAYMENT'} onChange={v => switchFamilyKind(v)} items={[{ value: 'EXPENSE', label: '费用单（日常付款）' }, { value: 'PAYMENT', label: '付款单（付供应商货款）' }]} />
        : isIncomeFamily
          ? <FinancePillTabs size="inline" ariaLabel="收入子类型" disabled={editorLocked} value={editor.docKind as 'RECEIPT' | 'OTHER_INCOME'} onChange={v => switchFamilyKind(v)} items={[{ value: 'RECEIPT', label: '收款单（收客户货款）' }, { value: 'OTHER_INCOME', label: '收入单（日常收款）' }]} />
          : null;

    const fillFullDebt = () => {
      if (!selectedParty || partyNetMinor === 0n) return;
      const absStr = formatMinorDecimal(partyNetMinor < 0n ? -partyNetMinor : partyNetMinor);
      setEditor(prev => prev ? { ...prev, settlements: [{ ...(prev.settlements[0] ?? { key: nextKey(), paymentAccountId: '', amount: '' }), amount: absStr }] } : prev);
    };
    const canQuickFillDebt = !editor.id && selectedParty !== null && editor.settlements.length <= 1 && ((editor.docKind === 'PAYMENT' && partyNetMinor < 0n) || (editor.docKind === 'RECEIPT' && partyNetMinor > 0n));
    const footerLeft = editor.id
      ? <button type="button" className="btn fin-btn-danger" disabled={editorLocked} onClick={() => setConfirmVoid(editor)}>作废单据</button>
      : <button type="button" className="btn" disabled={editorLocked} onClick={() => setEditor(null)}>取消</button>;
    const footerRight = (
      <>
        {editor.id && <button type="button" className="btn" disabled={editorLocked} onClick={() => setEditor(null)}>取消</button>}
        {editor.id && editor.status === 'DRAFT' && !isTransfer && <button type="button" className="btn" disabled={saving || (uncertainAction !== null && uncertainAction !== 'SAVE_DRAFT')} onClick={() => void submitEditor('SAVE_DRAFT')}>{uncertainAction === 'SAVE_DRAFT' ? '重试暂存' : '暂存草稿'}</button>}
        {!editor.id && <button type="button" className="btn fin-btn-soft" disabled={saving || (uncertainAction !== null && uncertainAction !== 'SAVE_AND_APPROVE')} onClick={() => void submitEditor('SAVE_AND_APPROVE', true)}>保存并再记一笔</button>}
        <button type="button" className="btn primary" disabled={saving || (uncertainAction !== null && uncertainAction !== 'SAVE_AND_APPROVE')} onClick={() => void submitEditor('SAVE_AND_APPROVE')}>{saving ? '保存中…' : uncertainAction === 'SAVE_AND_APPROVE' ? '重试保存' : '保存'}</button>
      </>
    );

    return (
      <FinanceDrawer title={drawerTitleFor(editor)} badge={editor.status === 'DRAFT' ? <span className="fin-tag amber">草稿</span> : undefined} headerExtra={headerExtra} footerLeft={footerLeft} footerRight={footerRight} closeDisabled={editorLocked} onClose={() => setEditor(null)}>
        {drawerErr && <div className="fin-impact-bar error">{drawerErr}</div>}
        {uncertainAction && (
          <div className="fin-impact-bar error" data-finance-uncertain="true">
            <span>上次提交结果待确认：表单已锁定原内容，请点「重试保存」取回结果防重复记账；若已确认入账可放弃关闭。</span>
            <button type="button" className="btn" disabled={saving} onClick={() => { pendingWriteKeys.delete(`DOC:${editor.id ?? 'new'}`); writeLockRef.current = false; setUncertainAction(null); setDrawerErr(null); onUnresolvedWriteChange(false); setEditor(null); void loadList(); }}>放弃并返回列表</button>
          </div>
        )}
        <fieldset disabled={editorLocked} style={{ border: 0, padding: 0, margin: 0, minWidth: 0, display: 'contents' }}>
          {editor.docKind === 'EXPENSE' && (
            <>
              {editor.lines.map((line, idx) => (
                <div key={line.key} className="fin-grid-main">
                  <div className="fin-field">
                    <div className="fin-field-head">
                      <label>{idx === 0 ? '费用项目' : `费用项目 ${idx + 1}`}<span className="fin-req">*</span></label>
                      {editor.lines.length > 1 && <button type="button" className="fin-link-btn danger" disabled={editorLocked} onClick={() => setEditor(prev => {
                        if (!prev) return prev;
                        const prevLineM = sumMinorDrafts(prev.lines), nextLines = prev.lines.filter(l => l.key !== line.key);
                        let nextSet = prev.settlements;
                        if (!prev.unpaidCredit && !prev.partyKey && prev.settlements.length === 1) {
                          const curStr = prev.settlements[0]!.amount.trim(), curM = parseExactMoneyMinor(curStr);
                          if (curStr === '' || curM === prevLineM) { const ns = sumMinorDrafts(nextLines); nextSet = [{ ...prev.settlements[0]!, amount: ns !== 0n ? formatMinorDecimal(ns) : '' }]; }
                        }
                        return { ...prev, lines: nextLines, settlements: nextSet };
                      })}>删除行</button>}
                    </div>
                    <FinanceSearchSelect options={catOptions} value={line.categoryId} onChange={v => updateLine(line.key, { categoryId: v })} placeholder="搜索费用项目编码或名称…" size="lg" variant="white" disabled={editorLocked} width="100%" popupMinWidth={320} ariaLabel="费用项目" />
                  </div>
                  <div className="fin-field">
                    <div className="fin-field-head"><label>{idx === 0 ? '支出金额' : `金额 ${idx + 1}`}<span className="fin-req">*</span></label></div>
                    <FinanceAmountInput value={line.amount} onChange={v => updateLine(line.key, { amount: v })} disabled={editorLocked} ariaLabel="支出金额" autoFocus={idx === 0 && !editor.id} />
                  </div>
                </div>
              ))}
              <div className="fin-field">
                <div className="fin-field-head"><label>费用归属<span className="fin-req">*</span></label></div>
                <FinancePillTabs size="block" ariaLabel="费用归属" disabled={editorLocked} value={editor.scopeMode} onChange={v => setEditor({ ...editor, scopeMode: v, hallId: v === 'HQ' ? '' : editor.hallId })} items={[{ value: 'HQ', label: '总部公共' }, { value: 'HALL', label: '指定门店' }]} />
              </div>
              {editor.scopeMode === 'HALL' && (
                <div className="fin-field">
                  <div className="fin-field-head"><label>选择营业厅<span className="fin-req">*</span></label></div>
                  <FinanceSearchSelect options={editorHallOptions} value={editor.hallId} onChange={v => setEditor({ ...editor, hallId: v })} placeholder="搜索并选择归属营业厅…" size="lg" variant="white" disabled={editorLocked} width="100%" popupMinWidth={320} ariaLabel="归属营业厅" />
                </div>
              )}
              <div className="fin-grid-main">
                <div className="fin-field">
                  <div className="fin-field-head">
                    <label>{editor.unpaidCredit ? '挂账往来单位' : '付款账户'}<span className="fin-req">*</span></label>
                    <label className="fin-check-label compact"><input type="checkbox" checked={editor.unpaidCredit} disabled={editorLocked} onChange={e => setEditor({ ...editor, unpaidCredit: e.target.checked })} />暂不付款（挂账）</label>
                  </div>
                  {editor.unpaidCredit
                    ? <FinanceSearchSelect options={partySelectOptions} value={editor.partyKey} onChange={v => setEditor({ ...editor, partyKey: v })} placeholder="搜索供应商或往来单位…" size="lg" variant="white" disabled={editorLocked} width="100%" popupMinWidth={380} ariaLabel="挂账往来单位" />
                    : <FinanceSearchSelect options={editorAccountOptions} value={editor.settlements[0]?.paymentAccountId ?? ''} onChange={v => setEditor({ ...editor, settlements: editor.settlements.map((s, i) => i === 0 ? { ...s, paymentAccountId: v, paymentMethodId: v === s.paymentAccountId ? s.paymentMethodId : null } : s) })} placeholder="搜索账户名称或尾号…" showSelectedBadge size="lg" variant="white" disabled={editorLocked} width="100%" popupMinWidth={380} ariaLabel="付款账户" />}
                </div>
                <div className="fin-field">
                  <div className="fin-field-head"><label>单据日期<span className="fin-req">*</span></label></div>
                  <FinanceDateInput label="单据日期" required size="lg" variant="white" disabled={editorLocked} value={editor.businessDate} onChange={v => setEditor({ ...editor, businessDate: v })} width="100%" />
                </div>
              </div>
              {!editor.unpaidCredit && editor.settlements.length > 1 && (
                <div className="fin-field">
                  <div className="fin-field-head"><label>多账户拆分付款明细</label></div>
                  {editor.settlements.map((s, idx) => (
                    <div key={s.key} className="fin-sub-line">
                      <FinanceSearchSelect options={editorAccountOptions} value={s.paymentAccountId} onChange={v => setEditor({ ...editor, settlements: editor.settlements.map(x => x.key === s.key ? { ...x, paymentAccountId: v, paymentMethodId: v === x.paymentAccountId ? x.paymentMethodId : null } : x) })} placeholder={`付款账户 ${idx + 1}`} showSelectedBadge size="lg" variant="white" disabled={editorLocked} width="100%" popupMinWidth={380} ariaLabel={`付款账户 ${idx + 1}`} />
                      <FinanceAmountInput value={s.amount} onChange={v => setEditor({ ...editor, settlements: editor.settlements.map(x => x.key === s.key ? { ...x, amount: v } : x) })} disabled={editorLocked} ariaLabel={`账户金额 ${idx + 1}`} />
                      <button type="button" className="fin-link-btn danger" disabled={editorLocked} onClick={() => setEditor(prev => { if (!prev) return prev; const next = prev.settlements.filter(x => x.key !== s.key); const lm = sumMinorDrafts(prev.lines); return { ...prev, settlements: next.length === 1 && !prev.partyKey ? [{ ...next[0]!, amount: lm !== 0n ? formatMinorDecimal(lm) : '' }] : next }; })}>删除</button>
                    </div>
                  ))}
                </div>
              )}
              {editor.partyKey && !editor.unpaidCredit && (
                <div className={editor.settlements.length <= 1 ? 'fin-grid-main' : ''}>
                  <div className="fin-field">
                    <div className="fin-field-head"><label>部分挂账往来单位</label></div>
                    <FinanceSearchSelect options={partySelectOptions} value={editor.partyKey} onChange={v => setEditor(prev => { if (!prev) return prev; const lm = sumMinorDrafts(prev.lines); return { ...prev, partyKey: v, settlements: !v && prev.settlements.length === 1 ? [{ ...prev.settlements[0]!, amount: lm !== 0n ? formatMinorDecimal(lm) : '' }] : prev.settlements }; })} clearable placeholder="无（全额现结）" size="lg" variant="white" disabled={editorLocked} width="100%" popupMinWidth={380} ariaLabel="部分挂账往来单位" />
                  </div>
                  {editor.settlements.length <= 1 && (
                    <div className="fin-field">
                      <div className="fin-field-head"><label>本次实付金额<span className="fin-req">*</span></label></div>
                      <FinanceAmountInput value={editor.settlements[0]?.amount ?? ''} onChange={v => setEditor({ ...editor, settlements: editor.settlements.map((s, i) => i === 0 ? { ...s, amount: v } : s) })} disabled={editorLocked} ariaLabel="部分挂账实付金额" />
                    </div>
                  )}
                </div>
              )}
              <div className="fin-field"><div className="fin-field-head"><label>备注说明</label></div><input className="fin-input is-lg" value={editor.note} disabled={editorLocked} onChange={e => setEditor({ ...editor, note: e.target.value })} placeholder="选填，如 过路费、11月专柜扣点及水电" /></div>
              <div style={{ display: 'flex', alignItems: 'center', gap: 16 }}>
                <button type="button" className="fin-link-btn" disabled={editorLocked} onClick={() => setEditor({ ...editor, lines: [...editor.lines, { key: nextKey(), categoryId: catList[0]?.id ?? '', amount: '', purpose: '' }] })}>+ 添加费用明细</button>
                {!editor.unpaidCredit && <button type="button" className="fin-link-btn" disabled={editorLocked} onClick={() => setEditor({ ...editor, settlements: [...editor.settlements, { key: nextKey(), paymentAccountId: '', amount: '' }] })}>+ 添加付款账户</button>}
              </div>
            </>
          )}

          {(editor.docKind === 'PAYMENT' || editor.docKind === 'RECEIPT') && (
            <>
              <div className="fin-field">
                <div className="fin-field-head"><label>{editor.docKind === 'PAYMENT' ? '供应商' : '付款客户'}<span className="fin-req">*</span></label></div>
                <FinanceSearchSelect options={partySelectOptions} value={editor.partyKey} onChange={v => setEditor({ ...editor, partyKey: v })} placeholder={editor.docKind === 'PAYMENT' ? '搜索供应商名称或编码…' : '搜索客户名称或编码…'} size="lg" variant="white" disabled={editorLocked} width="100%" popupMinWidth={400} ariaLabel="往来单位" />
              </div>
              {selectedParty && (
                <div className="fin-bal-callout">
                  <span>{editor.docKind === 'PAYMENT' ? (partyNetMinor < 0n ? <>当前应付供应商欠款：<strong className="fin-neg">{formatSignedYuan(selectedParty.netReceivable, { showPlus: true })}</strong></> : <>当前往来余额：<strong>{formatSignedBalance(selectedParty.netReceivable).text}</strong></>) : (partyNetMinor > 0n ? <>当前应收客户欠款：<strong className="fin-blue">{formatSignedYuan(selectedParty.netReceivable, { showPlus: true })}</strong></> : <>当前往来余额：<strong>{formatSignedBalance(selectedParty.netReceivable).text}</strong></>)}</span>
                  {canQuickFillDebt && <button type="button" className="fin-link-btn" disabled={editorLocked} onClick={fillFullDebt}>一键填入全部欠款</button>}
                </div>
              )}
              <div className="fin-grid-main">
                <div className="fin-field">
                  <div className="fin-field-head"><label>{editor.docKind === 'PAYMENT' ? '付款账户' : '收款账户'}<span className="fin-req">*</span></label></div>
                  <FinanceSearchSelect options={editorAccountOptions} value={editor.settlements[0]?.paymentAccountId ?? ''} onChange={v => setEditor({ ...editor, settlements: editor.settlements.map((s, i) => i === 0 ? { ...s, paymentAccountId: v, paymentMethodId: v === s.paymentAccountId ? s.paymentMethodId : null } : s) })} placeholder="搜索账户名称或尾号…" showSelectedBadge size="lg" variant="white" disabled={editorLocked} width="100%" popupMinWidth={380} ariaLabel={editor.docKind === 'PAYMENT' ? '付款账户' : '收款账户'} />
                </div>
                <div className="fin-field">
                  <div className="fin-field-head"><label>单据日期<span className="fin-req">*</span></label></div>
                  <FinanceDateInput label="单据日期" required size="lg" variant="white" disabled={editorLocked} value={editor.businessDate} onChange={v => setEditor({ ...editor, businessDate: v })} width="100%" />
                </div>
              </div>
              <div className="fin-grid-main">
                <div className="fin-field">
                  <div className="fin-field-head"><label>{editor.docKind === 'PAYMENT' ? '本次实付金额' : '本次实收金额'}<span className="fin-req">*</span></label></div>
                  {editor.settlements.length <= 1
                    ? <FinanceAmountInput value={editor.settlements[0]?.amount ?? ''} onChange={v => setEditor({ ...editor, settlements: editor.settlements.map((s, i) => i === 0 ? { ...s, amount: v } : s) })} disabled={editorLocked} ariaLabel={editor.docKind === 'PAYMENT' ? '实付金额' : '实收金额'} autoFocus={!editor.id} />
                    : <div className="fin-amt-wrap is-disabled"><span className="fin-amt-prefix">¥</span><input className="fin-amt-input" readOnly value={formatMoney(formatMinorDecimal(settleMinor))} /></div>}
                </div>
                <div className="fin-field">
                  <div className="fin-field-head"><label>抹零</label></div>
                  <FinanceAmountInput value={isNegative ? '0.00' : editor.discountAmount} onChange={v => setEditor({ ...editor, discountAmount: v })} disabled={editorLocked || isNegative} placeholder={isNegative ? '红字锁定为 0' : '0.00'} ariaLabel="抹零金额" />
                </div>
              </div>
              {editor.settlements.length > 1 && (
                <div className="fin-field">
                  <div className="fin-field-head"><label>多账户结算明细</label></div>
                  {editor.settlements.map((s, idx) => (
                    <div key={s.key} className="fin-sub-line">
                      <FinanceSearchSelect options={editorAccountOptions} value={s.paymentAccountId} onChange={v => setEditor({ ...editor, settlements: editor.settlements.map(x => x.key === s.key ? { ...x, paymentAccountId: v, paymentMethodId: v === x.paymentAccountId ? x.paymentMethodId : null } : x) })} placeholder={`账户 ${idx + 1}`} showSelectedBadge size="lg" variant="white" disabled={editorLocked} width="100%" popupMinWidth={380} ariaLabel={`结算账户 ${idx + 1}`} />
                      <FinanceAmountInput value={s.amount} onChange={v => setEditor({ ...editor, settlements: editor.settlements.map(x => x.key === s.key ? { ...x, amount: v } : x) })} disabled={editorLocked} ariaLabel={`账户金额 ${idx + 1}`} />
                      <button type="button" className="fin-link-btn danger" disabled={editorLocked} onClick={() => setEditor({ ...editor, settlements: editor.settlements.filter(x => x.key !== s.key) })}>删除</button>
                    </div>
                  ))}
                </div>
              )}
              <div className="fin-field"><div className="fin-field-head"><label>备注说明</label></div><input className="fin-input is-lg" value={editor.note} disabled={editorLocked} onChange={e => setEditor({ ...editor, note: e.target.value })} placeholder={editor.docKind === 'PAYMENT' ? '选填，如 冬季羽绒服货款' : '选填，如 结清11月专柜回款'} /></div>
              <div><button type="button" className="fin-link-btn" disabled={editorLocked} onClick={() => setEditor({ ...editor, settlements: [...editor.settlements, { key: nextKey(), paymentAccountId: '', amount: '' }] })}>{editor.docKind === 'PAYMENT' ? '+ 多账户拆分付款' : '+ 多账户拆分收款'}</button></div>
            </>
          )}

          {editor.docKind === 'OTHER_INCOME' && (
            <>
              {editor.lines.map((line, idx) => (
                <div key={line.key} className="fin-grid-main">
                  <div className="fin-field">
                    <div className="fin-field-head">
                      <label>{idx === 0 ? '收入项目' : `收入项目 ${idx + 1}`}<span className="fin-req">*</span></label>
                      {editor.lines.length > 1 && <button type="button" className="fin-link-btn danger" disabled={editorLocked} onClick={() => setEditor(prev => {
                        if (!prev) return prev;
                        const prevLineM = sumMinorDrafts(prev.lines), nextLines = prev.lines.filter(l => l.key !== line.key);
                        let nextSet = prev.settlements;
                        if (prev.settlements.length === 1) {
                          const curStr = prev.settlements[0]!.amount.trim(), curM = parseExactMoneyMinor(curStr);
                          if (curStr === '' || curM === prevLineM) { const ns = sumMinorDrafts(nextLines); nextSet = [{ ...prev.settlements[0]!, amount: ns !== 0n ? formatMinorDecimal(ns) : '' }]; }
                        }
                        return { ...prev, lines: nextLines, settlements: nextSet };
                      })}>删除行</button>}
                    </div>
                    <FinanceSearchSelect options={catOptions} value={line.categoryId} onChange={v => updateLine(line.key, { categoryId: v })} placeholder="搜索收入项目编码或名称…" size="lg" variant="white" disabled={editorLocked} width="100%" popupMinWidth={320} ariaLabel="收入项目" />
                  </div>
                  <div className="fin-field">
                    <div className="fin-field-head"><label>{idx === 0 ? '收入金额' : `金额 ${idx + 1}`}<span className="fin-req">*</span></label></div>
                    <FinanceAmountInput value={line.amount} onChange={v => updateLine(line.key, { amount: v })} disabled={editorLocked} ariaLabel="收入金额" autoFocus={idx === 0 && !editor.id} />
                  </div>
                </div>
              ))}
              <div className="fin-grid-main">
                {editor.settlements.length <= 1 && (
                  <div className="fin-field">
                    <div className="fin-field-head"><label>收款账户<span className="fin-req">*</span></label></div>
                    <FinanceSearchSelect options={editorAccountOptions} value={editor.settlements[0]?.paymentAccountId ?? ''} onChange={v => setEditor({ ...editor, settlements: editor.settlements.map((s, i) => i === 0 ? { ...s, paymentAccountId: v, paymentMethodId: v === s.paymentAccountId ? s.paymentMethodId : null } : s) })} placeholder="搜索账户名称或尾号…" showSelectedBadge size="lg" variant="white" disabled={editorLocked} width="100%" popupMinWidth={380} ariaLabel="收款账户" />
                  </div>
                )}
                <div className="fin-field">
                  <div className="fin-field-head"><label>单据日期<span className="fin-req">*</span></label></div>
                  <FinanceDateInput label="单据日期" required size="lg" variant="white" disabled={editorLocked} value={editor.businessDate} onChange={v => setEditor({ ...editor, businessDate: v })} width="100%" />
                </div>
              </div>
              {editor.settlements.length > 1 && (
                <div className="fin-field">
                  <div className="fin-field-head"><label>多账户收款明细</label><span className="fin-muted" style={{ fontSize: 12 }}>合计 ¥{formatMoney(formatMinorDecimal(settleMinor))}</span></div>
                  {editor.settlements.map((s, idx) => (
                    <div key={s.key} className="fin-sub-line">
                      <FinanceSearchSelect options={editorAccountOptions} value={s.paymentAccountId} onChange={v => setEditor({ ...editor, settlements: editor.settlements.map(x => x.key === s.key ? { ...x, paymentAccountId: v, paymentMethodId: v === x.paymentAccountId ? x.paymentMethodId : null } : x) })} placeholder={`收款账户 ${idx + 1}`} showSelectedBadge size="lg" variant="white" disabled={editorLocked} width="100%" popupMinWidth={380} ariaLabel={`收款账户 ${idx + 1}`} />
                      <FinanceAmountInput value={s.amount} onChange={v => setEditor({ ...editor, settlements: editor.settlements.map(x => x.key === s.key ? { ...x, amount: v } : x) })} disabled={editorLocked} ariaLabel={`收款金额 ${idx + 1}`} />
                      <button type="button" className="fin-link-btn danger" disabled={editorLocked} onClick={() => setEditor(prev => { if (!prev) return prev; const next = prev.settlements.filter(x => x.key !== s.key); const lm = sumMinorDrafts(prev.lines); return { ...prev, settlements: next.length === 1 ? [{ ...next[0]!, amount: lm !== 0n ? formatMinorDecimal(lm) : '' }] : next }; })}>删除</button>
                    </div>
                  ))}
                </div>
              )}
              <label className="fin-check-label compact"><input type="checkbox" checked={editor.excludeFromProfit} disabled={editorLocked} onChange={e => setEditor({ ...editor, excludeFromProfit: e.target.checked })} />不计入经营利润（如贷款本金 / 存单）</label>
              <div className="fin-field"><div className="fin-field-head"><label>备注说明</label></div><input className="fin-input is-lg" value={editor.note} disabled={editorLocked} onChange={e => setEditor({ ...editor, note: e.target.value })} placeholder="选填，如 季度存款利息、场地租金" /></div>
              <div style={{ display: 'flex', alignItems: 'center', gap: 16 }}>
                <button type="button" className="fin-link-btn" disabled={editorLocked} onClick={() => setEditor({ ...editor, lines: [...editor.lines, { key: nextKey(), categoryId: catList[0]?.id ?? '', amount: '', purpose: '' }] })}>+ 添加收入明细</button>
                <button type="button" className="fin-link-btn" disabled={editorLocked} onClick={() => setEditor({ ...editor, settlements: [...editor.settlements, { key: nextKey(), paymentAccountId: '', amount: '' }] })}>+ 添加收款账户</button>
              </div>
            </>
          )}

          {isTransfer && (
            <>
              <div className="fin-field"><div className="fin-field-head"><label>转出账户<span className="fin-req">*</span></label></div><FinanceSearchSelect options={editorAccountOptions} value={editor.fromAccountId} onChange={v => setEditor({ ...editor, fromAccountId: v })} placeholder="搜索转出账户名称或尾号…" showSelectedBadge size="lg" variant="white" disabled={editorLocked} width="100%" popupMinWidth={360} ariaLabel="转出账户" /></div>
              <div className="fin-field"><div className="fin-field-head"><label>转入账户<span className="fin-req">*</span></label></div><FinanceSearchSelect options={editorAccountOptions} value={editor.toAccountId} onChange={v => setEditor({ ...editor, toAccountId: v })} placeholder="搜索转入账户名称或尾号…" showSelectedBadge size="lg" variant="white" disabled={editorLocked} width="100%" popupMinWidth={360} ariaLabel="转入账户" /></div>
              <div className="fin-grid-main">
                <div className="fin-field"><div className="fin-field-head"><label>转账金额<span className="fin-req">*</span></label></div><FinanceAmountInput value={editor.transferAmount} onChange={v => setEditor({ ...editor, transferAmount: v })} disabled={editorLocked} ariaLabel="转账金额" autoFocus={!editor.id} /></div>
                <div className="fin-field"><div className="fin-field-head"><label>单据日期<span className="fin-req">*</span></label></div><FinanceDateInput label="转账日期" required size="lg" variant="white" disabled={editorLocked} value={editor.businessDate} onChange={v => setEditor({ ...editor, businessDate: v })} width="100%" /></div>
              </div>
              <div className="fin-field"><div className="fin-field-head"><label>备注说明</label></div><input className="fin-input is-lg" value={editor.note} disabled={editorLocked} onChange={e => setEditor({ ...editor, note: e.target.value })} placeholder="选填，如 商场11月结款回公户" /></div>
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
        {tab === 'expenses' && <FinancePillTabs ariaLabel="支出类型筛选" value={subFilter} onChange={v => { setSubFilter(v); setPage(1); }} items={[{ value: 'ALL', label: '全部' }, { value: 'PRIMARY', label: '费用单' }, { value: 'SECONDARY', label: '付款单' }]} />}
        {tab === 'receipts' && <FinancePillTabs ariaLabel="收入类型筛选" value={subFilter} onChange={v => { setSubFilter(v); setPage(1); }} items={[{ value: 'ALL', label: '全部' }, { value: 'PRIMARY', label: '收款单' }, { value: 'SECONDARY', label: '收入单' }]} />}
        {tab === 'expenses' && <FinanceSearchSelect options={filterScopeOptions} value={scopeFilter} onChange={v => { setScopeFilter(v); setApplied(prev => ({ ...prev, scopeFilter: v })); setPage(1); }} allLabel="全部归属" searchPlaceholder="搜索总部公共或门店…" width={118} popupMinWidth={220} ariaLabel="归属筛选" />}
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
            {tab === 'expenses' && <tr><th style={{ width: 92 }}>日期</th><th style={{ width: 136 }}>单据编号</th><th style={{ width: 64 }}>类型</th><th>归属 / 往来单位</th><th style={{ width: 146 }}>费用项目</th><th style={{ width: 162 }}>付款账户</th><th className="fin-num" style={{ width: 132 }}>实付金额</th><th className="fin-center" style={{ width: 52 }}>操作</th></tr>}
            {tab === 'receipts' && <tr><th style={{ width: 92 }}>日期</th><th style={{ width: 136 }}>单据编号</th><th style={{ width: 64 }}>类型</th><th>归属 / 往来单位</th><th style={{ width: 146 }}>收入项目</th><th style={{ width: 162 }}>收款账户</th><th className="fin-num" style={{ width: 132 }}>实收金额</th><th className="fin-center" style={{ width: 52 }}>操作</th></tr>}
            {tab === 'transfers' && <tr><th style={{ width: 102 }}>日期</th><th style={{ width: 152 }}>单据编号</th><th>转出账户</th><th>转入账户</th><th className="fin-num" style={{ width: 136 }}>转账金额</th><th>备注</th><th className="fin-center" style={{ width: 62 }}>操作</th></tr>}
          </thead>
          <tbody>
            {loading && !pageData ? <tr><td colSpan={8} className="fin-muted fin-center" style={{ padding: 28 }}>正在加载…</td></tr>
              : !pageData || pageData.items.length === 0 ? <tr><td colSpan={8} className="fin-muted fin-center" style={{ padding: 28 }}>暂无符合条件的单据</td></tr>
              : pageData.items.map(item => {
                const settledMinor = parseExactMoneyMinor(item.settledAmount) ?? 0n, totalMinor = parseExactMoneyMinor(item.totalAmount) ?? 0n, discMinor = parseExactMoneyMinor(item.discountAmount) ?? 0n;
                const neg = settledMinor < 0n, hasDiffTotal = settledMinor !== totalMinor, hasDiscount = discMinor > 0n;
                if (tab === 'transfers') return (
                  <tr key={item.id}>
                    <td>{item.businessDate}</td>
                    <td><button type="button" className="fin-link-btn" disabled={saving} onClick={() => void openDocument(item)}>{item.number}</button></td>
                    <td>{item.fromAccountName ?? '—'}</td><td>{item.toAccountName ?? '—'}</td>
                    <td className="fin-num"><strong>{formatSignedYuan(item.totalAmount)}</strong></td>
                    <td className="fin-ellipsis fin-muted" title={item.note ?? ''}>{item.note ?? '—'}</td>
                    <td className="fin-center"><button type="button" className="fin-link-btn" disabled={saving} onClick={() => void openDocument(item)}>编辑</button></td>
                  </tr>
                );
                if (tab === 'receipts') return (
                  <tr key={item.id}>
                    <td>{item.businessDate}</td>
                    <td><button type="button" className="fin-link-btn" onClick={() => void openDocument(item)}>{item.number}</button>{item.status === 'DRAFT' && <span className="fin-tag sm amber" style={{ marginLeft: 6 }}>草稿</span>}</td>
                    <td><span className={`fin-tag ${item.docKind === 'RECEIPT' ? 'green' : 'blue'}`}>{DOC_KIND_LABELS[item.docKind]}</span></td>
                    <td className="fin-ellipsis-md" title={scopeDisplay(item)}>{scopeDisplay(item)}</td>
                    <td className="fin-ellipsis-sm" style={{ color: item.categorySummary ? undefined : 'var(--ca-ink-3, #86909c)' }} title={item.categorySummary || item.note || ''}>{item.docKind === 'OTHER_INCOME' ? (item.categorySummary || item.note || '—') : (item.note || '—')}</td>
                    <td className={`fin-ellipsis-sm ${item.accountSummary ? '' : 'fin-muted'}`} title={item.accountSummary || '—'}>{item.accountSummary || '—'}</td>
                    <td className={`fin-num ${neg ? 'fin-neg' : 'fin-pos'}`}><strong>{formatSignedYuan(item.settledAmount)}</strong>{hasDiffTotal && <span className="fin-sub-note">总额 {formatMoney(item.totalAmount)}</span>}{hasDiscount && <span className="fin-sub-note">抹零 {formatMoney(item.discountAmount)}</span>}</td>
                    <td className="fin-center"><button type="button" className="fin-link-btn" onClick={() => void openDocument(item)}>编辑</button></td>
                  </tr>
                );
                return (
                  <tr key={item.id}>
                    <td>{item.businessDate}</td>
                    <td><button type="button" className="fin-link-btn" onClick={() => void openDocument(item)}>{item.number}</button>{item.status === 'DRAFT' && <span className="fin-tag sm amber" style={{ marginLeft: 6 }}>草稿</span>}</td>
                    <td><span className={`fin-tag ${item.docKind === 'EXPENSE' ? 'blue' : 'amber'}`}>{DOC_KIND_LABELS[item.docKind]}</span></td>
                    <td className="fin-ellipsis-md" title={scopeDisplay(item)}>{scopeDisplay(item)}</td>
                    <td className="fin-ellipsis-sm" style={{ color: item.docKind === 'EXPENSE' ? undefined : 'var(--ca-ink-3, #86909c)' }} title={item.categorySummary || item.note || ''}>{item.docKind === 'EXPENSE' ? (item.categorySummary || item.note || '—') : '—'}</td>
                    <td className={`fin-ellipsis-sm ${item.accountSummary ? '' : 'fin-muted'}`} title={item.accountSummary || '—'}>{item.accountSummary || '—'}</td>
                    <td className={`fin-num ${neg ? 'fin-neg' : ''}`}><strong>{formatSignedYuan(item.settledAmount)}</strong>{hasDiffTotal && <span className="fin-sub-note">{!applied.accountId && settledMinor === 0n ? `挂账 ${formatMoney(item.totalAmount)}` : `总额 ${formatMoney(item.totalAmount)}`}</span>}{hasDiscount && <span className="fin-sub-note">抹零 {formatMoney(item.discountAmount)}</span>}</td>
                    <td className="fin-center"><button type="button" className="fin-link-btn" onClick={() => void openDocument(item)}>编辑</button></td>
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

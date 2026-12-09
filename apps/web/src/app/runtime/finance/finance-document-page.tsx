import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { FinanceDocumentDetail, FinanceDocumentDraftValues, FinanceDocumentListItem, FinanceDocumentListPage, FinanceReferencesResult } from '../../../../../../packages/application/src/finance-ports.ts';
import type { FinanceDocKind, FinancePartyKind, FinanceScopeKind } from '../../../../../../packages/domain/src/finance.ts';
import { DOC_KIND_LABELS, FinanceHttpError, STAT_GROUP_LABELS, downloadFinanceWorkbook, formatMoney, formatSignedBalance, todayIso, type FinanceHttpClient } from '../../../finance/client.ts';
import { Pagination } from '../common/ui/pagination.tsx';
import type { BookkeepingTab } from './feature.tsx';
import { FinanceAccountPair, FinanceDateInput, FinanceSingleSelect, buildAccountOptions, type FinanceSelectOption } from './finance-pickers.tsx';

type CreateWorkbookFn = (rows: readonly (readonly string[])[], title: string, signal?: AbortSignal) => Promise<Uint8Array<ArrayBuffer>>;
interface LineDraft { readonly key: string; readonly categoryId: string; readonly amount: string; readonly purpose: string; }
interface SettlementDraft { readonly key: string; readonly paymentMethodId: string; readonly paymentAccountId: string; readonly amount: string; }
interface EditorState {
  readonly id: string | null; readonly version: number | null; readonly status: 'DRAFT' | 'APPROVED' | 'VOID' | null;
  readonly number: string | null; readonly sourceNumber: string | null; readonly creatorName: string | null;
  readonly docKind: 'EXPENSE' | 'PAYMENT' | 'RECEIPT' | 'OTHER_INCOME'; readonly businessDate: string;
  readonly scopeValue: string; readonly unpaidCredit: boolean; readonly partyKey: string;
  readonly discountAmount: string; readonly excludeFromProfit: boolean; readonly note: string;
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
function sumNums(items: readonly { readonly amount: string }[]): number {
  let total = 0;
  for (const item of items) { const n = Number(item.amount.trim()); if (Number.isFinite(n)) total += n; }
  return Math.round(total * 100) / 100;
}

function makeBlankEditor(kind: 'EXPENSE' | 'PAYMENT' | 'RECEIPT' | 'OTHER_INCOME', refs: FinanceReferencesResult | null): EditorState {
  const firstAcc = refs?.accounts.find(a => a.enabled && a.group !== 'MALL_COUNTER') ?? refs?.accounts.find(a => a.enabled) ?? null;
  const firstExpCat = (refs?.recentExpenseCategoryIds ?? []).find(id => refs?.categories.some(c => c.id === id && c.enabled && c.isLeaf))
    ?? refs?.categories.find(c => c.kind === 'EXPENSE' && c.enabled && c.isLeaf)?.id ?? '';
  const firstIncCat = refs?.categories.find(c => c.kind === 'INCOME' && c.enabled && c.isLeaf)?.id ?? '';
  return {
    id: null, version: null, status: null, number: null, sourceNumber: null, creatorName: null, docKind: kind,
    businessDate: todayIso(), scopeValue: '', unpaidCredit: false, partyKey: '', discountAmount: '', excludeFromProfit: false, note: '',
    lines: kind === 'EXPENSE' ? [{ key: nextKey(), categoryId: firstExpCat, amount: '', purpose: '' }]
      : kind === 'OTHER_INCOME' ? [{ key: nextKey(), categoryId: firstIncCat, amount: '', purpose: '' }] : [],
    settlements: [{ key: nextKey(), paymentMethodId: firstAcc?.paymentMethodId ?? '', paymentAccountId: firstAcc?.id ?? '', amount: '' }],
  };
}

function detailToEditor(d: FinanceDocumentDetail, refs: FinanceReferencesResult | null): EditorState {
  const kind = (d.docKind === 'EXPENSE' || d.docKind === 'PAYMENT' || d.docKind === 'RECEIPT' || d.docKind === 'OTHER_INCOME') ? d.docKind : 'EXPENSE';
  const scopeValue = d.scopeKind === 'HALL' && d.hallId ? `HALL:${d.hallId}` : d.scopeKind === 'WAREHOUSE' ? 'WAREHOUSE' : 'HQ';
  return {
    id: d.id, version: d.version, status: d.status, number: d.number, sourceNumber: d.sourceNumber, creatorName: d.creatorName, docKind: kind,
    businessDate: d.businessDate, scopeValue, unpaidCredit: kind === 'EXPENSE' && d.settlements.length === 0 && !!d.partyId,
    partyKey: d.partyKind && d.partyId ? `${d.partyKind}:${d.partyId}` : '',
    discountAmount: Number(d.discountAmount) > 0 ? d.discountAmount : '', excludeFromProfit: d.excludeFromProfit, note: d.note ?? '',
    lines: d.lines.map(l => ({ key: l.id, categoryId: l.categoryId, amount: l.amount, purpose: l.purpose ?? '' })),
    settlements: d.settlements.length > 0
      ? d.settlements.map(s => ({ key: s.id, paymentMethodId: s.paymentMethodId ?? refs?.accounts.find(a => a.id === s.paymentAccountId)?.paymentMethodId ?? '', paymentAccountId: s.paymentAccountId, amount: s.amount }))
      : [{ key: nextKey(), paymentMethodId: '', paymentAccountId: '', amount: '' }],
  };
}

function scopeDisplay(item: FinanceDocumentListItem): string {
  if (item.docKind === 'EXPENSE') return item.scopeKind === 'HALL' ? (item.hallName ?? '营业厅') : item.scopeKind === 'WAREHOUSE' ? '多立方总仓' : '总部公摊';
  if (item.partyName) return item.partyKind === 'SUPPLIER' ? `${item.partyName}（供应商）` : item.partyName;
  return item.categorySummary || '—';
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
  const [dateFrom, setDateFrom] = useState('');
  const [dateTo, setDateTo] = useState('');
  const [paymentMethodId, setPaymentMethodId] = useState('');
  const [accountId, setAccountId] = useState('');
  const [search, setSearch] = useState('');
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState<20 | 50 | 100>(50);
  const [applied, setApplied] = useState({ dateFrom: '', dateTo: '', paymentMethodId: '', accountId: '', search: '' });

  const [editor, setEditor] = useState<EditorState | null>(null);
  const [saving, setSaving] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [uncertainAction, setUncertainAction] = useState<'SAVE_AND_APPROVE' | 'SAVE_DRAFT' | null>(null);
  const [confirmVoid, setConfirmVoid] = useState<FinanceDocumentListItem | EditorState | null>(null);

  const [trDate, setTrDate] = useState(todayIso);
  const [trFromId, setTrFromId] = useState('');
  const [trToId, setTrToId] = useState('');
  const [trAmount, setTrAmount] = useState('');
  const [trNote, setTrNote] = useState('');
  const [trEditing, setTrEditing] = useState<{ id: string; version: number; number: string } | null>(null);
  const [uncertainTransfer, setUncertainTransfer] = useState(false);
  const trFromInputRef = useRef<HTMLInputElement | null>(null);
  const openReqSeqRef = useRef(0), listReqSeqRef = useRef(0), writeLockRef = useRef(false);

  const handleErr = useCallback((err: unknown) => {
    if (err instanceof FinanceHttpError) {
      if (err.kind === 'aborted') return;
      if (err.kind === 'unauthenticated' || err.kind === 'forbidden') { onAccessFailure(err.kind); return; }
      setError(err.message);
    } else setError('请求失败，请稍后重试');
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

  const loadList = useCallback(async () => {
    const reqSeq = ++listReqSeqRef.current;
    setLoading(true); setError(null);
    try {
      const data = await client.listDocuments({
        docKinds: queryKinds, status: 'ALL', dateFrom: applied.dateFrom || null, dateTo: applied.dateTo || null,
        paymentMethodId: applied.paymentMethodId || null, accountId: applied.accountId || null, search: applied.search, page, pageSize,
      });
      if (reqSeq !== listReqSeqRef.current) return;
      setPageData(data);
    } catch (err) { if (reqSeq === listReqSeqRef.current) handleErr(err); }
    finally { if (reqSeq === listReqSeqRef.current) setLoading(false); }
  }, [client, queryKinds, applied, page, pageSize, handleErr]);
  const latestLoadListRef = useRef(loadList);
  latestLoadListRef.current = loadList;

  useEffect(() => {
    void (async () => {
      const loadedRefs = await loadRefs();
      if (initialDocId) {
        try {
          const detail = await client.getDocumentDetail(initialDocId);
          if (detail.docKind === 'ACCOUNT_TRANSFER') {
            setTab('transfers'); setTrEditing({ id: detail.id, version: detail.version, number: detail.number });
            setTrDate(detail.businessDate); setTrFromId(detail.fromAccountId ?? ''); setTrToId(detail.toAccountId ?? '');
            setTrAmount(detail.totalAmount); setTrNote(detail.note ?? '');
          } else if (detail.docKind === 'PARTY_ADJUST') onNavigate('finance/reconciliation');
          else {
            setTab(detail.docKind === 'RECEIPT' || detail.docKind === 'OTHER_INCOME' ? 'receipts' : 'expenses');
            setEditor(detailToEditor(detail, loadedRefs));
          }
        } catch (err) { handleErr(err); }
      } else if (initialCreateKind) setEditor(makeBlankEditor(initialCreateKind, loadedRefs));
    })();
  }, [initialDocId, initialCreateKind, loadRefs, client, handleErr, onNavigate]);

  useEffect(() => { if (!editor) void loadList(); }, [editor, loadList]);

  const resetTransferForm = () => { setTrEditing(null); setTrDate(todayIso()); setTrFromId(''); setTrToId(''); setTrAmount(''); setTrNote(''); };
  const switchTab = (nextTab: BookkeepingTab) => {
    if (nextTab === tab) {
      if (editor) setEditor(null);
      if (trEditing) resetTransferForm();
      if (subFilter !== 'ALL') { setSubFilter('ALL'); setPage(1); } else if (page !== 1) setPage(1);
      setError(null); return;
    }
    ++openReqSeqRef.current; ++listReqSeqRef.current;
    setTab(nextTab); setSubFilter('ALL'); setPage(1); setPageData(null); setEditor(null); resetTransferForm(); setError(null);
  };

  const openDocument = async (item: FinanceDocumentListItem) => {
    if (saving || uncertainTransfer || writeLockRef.current) return;
    const reqSeq = ++openReqSeqRef.current;
    setError(null);
    try {
      const detail = await client.getDocumentDetail(item.id);
      if (reqSeq !== openReqSeqRef.current || writeLockRef.current) return;
      if (detail.docKind === 'ACCOUNT_TRANSFER') {
        setTrEditing({ id: detail.id, version: detail.version, number: detail.number });
        setTrDate(detail.businessDate); setTrFromId(detail.fromAccountId ?? ''); setTrToId(detail.toAccountId ?? '');
        setTrAmount(detail.totalAmount); setTrNote(detail.note ?? '');
        window.scrollTo({ top: 0, behavior: 'smooth' });
      } else setEditor(detailToEditor(detail, refs));
    } catch (err) { if (reqSeq === openReqSeqRef.current && !writeLockRef.current) handleErr(err); }
  };

  const exportList = async () => {
    if (!pageData || exporting) return;
    setExporting(true);
    try {
      const allItems: FinanceDocumentListItem[] = [];
      const seenIds = new Set<string>();
      const batchSize = 100, maxRows = 10_000;
      let curPage = 1, total = 0, firstTotal: number | null = null, firstDigest: string | null = null;
      for (;;) {
        const res = await client.listDocuments({
          docKinds: queryKinds, status: 'ALL',
          dateFrom: applied.dateFrom || null, dateTo: applied.dateTo || null,
          paymentMethodId: applied.paymentMethodId || null, accountId: applied.accountId || null,
          search: applied.search, page: curPage, pageSize: batchSize,
        });
        const pageDigest = res.snapshotDigest ?? null;
        if (firstTotal === null) {
          firstTotal = res.total;
          firstDigest = pageDigest;
        } else if (res.total !== firstTotal || pageDigest !== firstDigest) {
          notify('导出期间单据列表发生变化，请重新点击导出以保证数据完整');
          return;
        }
        for (const item of res.items) {
          if (seenIds.has(item.id)) {
            notify('导出期间单据列表发生变化，请重新点击导出以保证数据完整');
            return;
          }
          seenIds.add(item.id);
        }
        total = res.total;
        allItems.push(...res.items);
        if (res.items.length < batchSize || allItems.length >= res.total || allItems.length >= maxRows) break;
        curPage++;
      }
      if (total > maxRows) notify(`当前筛选共 ${total} 条，已导出前 ${maxRows} 条；建议缩小日期范围分批导出`);
      const statusText = (s: FinanceDocumentListItem['status']) => (s === 'DRAFT' ? '草稿' : s === 'VOID' ? '已作废' : '已入账');
      const rows: string[][] = tab === 'transfers'
        ? [['日期', '单据编号', '状态', '转出账户', '转入账户', '转账金额', '备注'], ...allItems.map(i => [i.businessDate, i.number, statusText(i.status), i.fromAccountName ?? '', i.toAccountName ?? '', i.totalAmount, i.note ?? ''])]
        : [['日期', '单据编号', '状态', '类型', '对象/归属', '项目/摘要', '账户', tab === 'expenses' ? '实付金额' : '实收金额', '单据总额', '抹零', '备注'], ...allItems.map(i => [i.businessDate, i.number, statusText(i.status), DOC_KIND_LABELS[i.docKind], scopeDisplay(i), i.categorySummary, i.accountSummary, i.settledAmount, i.totalAmount, i.discountAmount, i.note ?? ''])];
      const title = tab === 'expenses' ? '支出单列表' : tab === 'receipts' ? '收款单列表' : '账户转账列表';
      await downloadFinanceWorkbook(createWorkbook, rows, title, `${title}_${todayIso()}.xlsx`);
    } catch (err) {
      handleErr(err);
    } finally {
      setExporting(false);
    }
  };

  const submitEditor = async (action: 'SAVE_AND_APPROVE' | 'SAVE_DRAFT', keepNext = false) => {
    if (!editor || saving) return;
    setError(null);
    const isLineDoc = editor.docKind === 'EXPENSE' || editor.docKind === 'OTHER_INCOME';
    const parsedLines: Array<{ categoryId: string; minor: bigint; purpose: string | null }> = [];
    if (isLineDoc) {
      for (let i = 0; i < editor.lines.length; i++) {
        const l = editor.lines[i]!;
        if (!l.amount.trim() && !l.categoryId && !l.purpose.trim() && editor.lines.length > 1) continue;
        if (!l.categoryId) { setError(`第 ${i + 1} 行明细尚未选择项目`); return; }
        const minor = parseExactMoneyMinor(l.amount);
        if (minor === null) { setError(`第 ${i + 1} 行明细金额格式无效（最多保留两位小数）`); return; }
        if (minor === 0n) { setError(`第 ${i + 1} 行明细请填写非零金额`); return; }
        parsedLines.push({ categoryId: l.categoryId, minor, purpose: l.purpose.trim() || null });
      }
    }
    const parsedSettlements: Array<{ paymentAccountId: string; paymentMethodId: string | null; minor: bigint }> = [];
    if (!editor.unpaidCredit) {
      for (let i = 0; i < editor.settlements.length; i++) {
        const s = editor.settlements[i]!;
        if (!s.amount.trim() && !s.paymentAccountId && editor.settlements.length > 1) continue;
        if (!s.paymentAccountId) { setError(`第 ${i + 1} 行资金账户尚未选择`); return; }
        const minor = parseExactMoneyMinor(s.amount);
        if (minor === null) { setError(`第 ${i + 1} 行资金账户金额格式无效（最多保留两位小数）`); return; }
        if (minor === 0n) { setError(`第 ${i + 1} 行资金账户请填写非零金额`); return; }
        parsedSettlements.push({ paymentAccountId: s.paymentAccountId, paymentMethodId: s.paymentMethodId || null, minor });
      }
    }
    const totalMinor = (isLineDoc ? parsedLines : parsedSettlements).reduce((acc, item) => acc + item.minor, 0n);
    if (totalMinor === 0n) { setError('请填写非零金额'); return; }

    let partyKind: FinancePartyKind | null = null, partyId: string | null = null;
    if (editor.partyKey.includes(':')) { const [pk, pid] = editor.partyKey.split(':'); partyKind = pk as FinancePartyKind; partyId = pid ?? null; }
    let scopeKind: FinanceScopeKind | null = null, hallId: string | null = null;
    if (editor.docKind === 'EXPENSE') {
      if (!editor.scopeValue) { setError('请选择费用归属（具体门店、多立方总仓或勾选总部公摊）'); return; }
      if (editor.scopeValue.startsWith('HALL:')) { scopeKind = 'HALL'; hallId = editor.scopeValue.slice(5); }
      else if (editor.scopeValue === 'WAREHOUSE') scopeKind = 'WAREHOUSE';
      else if (editor.scopeValue === 'HQ') scopeKind = 'HQ';
      else { setError('请选择有效的费用归属'); return; }
    }
    let discountVal = '0.00';
    if ((editor.docKind === 'PAYMENT' || editor.docKind === 'RECEIPT') && totalMinor > 0n && editor.discountAmount.trim()) {
      const discMinor = parseExactMoneyMinor(editor.discountAmount);
      if (discMinor === null || discMinor < 0n) { setError('抹零金额格式无效（需为非负且最多保留两位小数）'); return; }
      discountVal = formatMinorDecimal(discMinor);
    }

    const keepExpenseParty = editor.docKind === 'EXPENSE' && (editor.unpaidCredit || !!editor.partyKey);
    const values: FinanceDocumentDraftValues = {
      docKind: editor.docKind, businessDate: editor.businessDate,
      partyKind: (editor.docKind === 'PAYMENT' || editor.docKind === 'RECEIPT' || keepExpenseParty) ? partyKind : null,
      partyId: (editor.docKind === 'PAYMENT' || editor.docKind === 'RECEIPT' || keepExpenseParty) ? partyId : null,
      adjustDirection: null, scopeKind, hallId, fromAccountId: null, toAccountId: null,
      totalAmount: formatMinorDecimal(totalMinor), discountAmount: discountVal,
      excludeFromProfit: editor.docKind === 'OTHER_INCOME' ? editor.excludeFromProfit : false, note: editor.note.trim() || null,
      lines: isLineDoc ? parsedLines.map(l => ({ categoryId: l.categoryId, amount: formatMinorDecimal(l.minor), purpose: l.purpose })) : [],
      settlements: parsedSettlements.map(s => ({ paymentAccountId: s.paymentAccountId, paymentMethodId: s.paymentMethodId, amount: formatMinorDecimal(s.minor) })),
    };

    const keySlot = `DOC:${editor.id ?? 'new'}`, requestKey = pendingWriteKeys.get(keySlot) ?? newRequestKey();
    pendingWriteKeys.set(keySlot, requestKey); ++openReqSeqRef.current; writeLockRef.current = true;
    setSaving(true); onUnresolvedWriteChange(true);
    let settled = false;
    try {
      const res = await client.executeDocumentCommand({ action, requestKey, id: editor.id, expectedVersion: editor.version, values });
      pendingWriteKeys.delete(keySlot); setUncertainAction(null); settled = true;
      notify(action === 'SAVE_DRAFT' ? `已暂存草稿 ${res.number}` : `已保存 ${res.number}`);
      if (keepNext && action === 'SAVE_AND_APPROVE' && editor.docKind === 'EXPENSE') {
        const preservedCats = parsedLines.map(l => l.categoryId).filter(Boolean);
        const firstAccId = editor.unpaidCredit ? '' : (parsedSettlements[0]?.paymentAccountId ?? '');
        const firstAcc = refs?.accounts.find(a => a.id === firstAccId);
        const preservedAcc = firstAcc && firstAcc.group !== 'MALL_COUNTER' ? firstAcc : null;
        setEditor({
          ...makeBlankEditor('EXPENSE', refs),
          businessDate: editor.businessDate, scopeValue: '', unpaidCredit: editor.unpaidCredit,
          partyKey: editor.unpaidCredit ? editor.partyKey : '',
          lines: preservedCats.length > 0 ? preservedCats.map(categoryId => ({ key: nextKey(), categoryId, amount: '', purpose: '' }))
            : [{ key: nextKey(), categoryId: refs?.categories.find(c => c.kind === 'EXPENSE' && c.enabled && c.isLeaf)?.id ?? '', amount: '', purpose: '' }],
          settlements: [{ key: nextKey(), paymentMethodId: preservedAcc?.paymentMethodId ?? '', paymentAccountId: preservedAcc?.id ?? '', amount: '' }],
        });
      } else setEditor(null);
      await loadRefs(); await latestLoadListRef.current();
    } catch (err) {
      const isClientReject = err instanceof FinanceHttpError && err.code !== 'IDEMPOTENCY_CONFLICT' && ['invalid', 'conflict', 'not-found', 'unauthenticated', 'forbidden'].includes(err.kind);
      if (isClientReject) { pendingWriteKeys.delete(keySlot); setUncertainAction(null); settled = true; }
      else setUncertainAction(prev => prev ?? action);
      handleErr(err);
    } finally {
      setSaving(false);
      if (settled) { writeLockRef.current = false; onUnresolvedWriteChange(false); }
    }
  };

  const submitTransfer = async (keepNext: boolean) => {
    if (saving) return;
    setError(null);
    if (!trFromId || !trToId) { setError('请选择转出账户和转入账户'); return; }
    if (trFromId === trToId) { setError('转出账户和转入账户不能相同'); return; }
    const amtMinor = parseExactMoneyMinor(trAmount);
    if (amtMinor === null) { setError('转账金额格式无效（最多保留两位小数）'); return; }
    if (amtMinor <= 0n) { setError('转账金额必须大于 0'); return; }
    const keySlot = `TRANSFER:${trEditing?.id ?? 'new'}`, requestKey = pendingWriteKeys.get(keySlot) ?? newRequestKey();
    pendingWriteKeys.set(keySlot, requestKey); ++openReqSeqRef.current; writeLockRef.current = true;
    setSaving(true); onUnresolvedWriteChange(true);
    let settled = false;
    try {
      const res = await client.executeDocumentCommand({
        action: 'SAVE_AND_APPROVE', requestKey, id: trEditing?.id ?? null, expectedVersion: trEditing?.version ?? null,
        values: { docKind: 'ACCOUNT_TRANSFER', businessDate: trDate, partyKind: null, partyId: null, adjustDirection: null, scopeKind: null, hallId: null, fromAccountId: trFromId, toAccountId: trToId, totalAmount: formatMinorDecimal(amtMinor), discountAmount: '0.00', note: trNote.trim() || null, lines: [], settlements: [] },
      });
      pendingWriteKeys.delete(keySlot); setUncertainTransfer(false); settled = true;
      notify(`已保存转账 ${res.number}`); setTrEditing(null); setTrAmount(''); setTrNote('');
      if (keepNext) { setTrFromId(''); setTimeout(() => trFromInputRef.current?.focus(), 40); } else { setTrFromId(''); setTrToId(''); }
      await loadRefs(); await latestLoadListRef.current();
    } catch (err) {
      const isClientReject = err instanceof FinanceHttpError && err.code !== 'IDEMPOTENCY_CONFLICT' && ['invalid', 'conflict', 'not-found', 'unauthenticated', 'forbidden'].includes(err.kind);
      if (isClientReject) { pendingWriteKeys.delete(keySlot); setUncertainTransfer(false); settled = true; } else setUncertainTransfer(true);
      handleErr(err);
    } finally {
      setSaving(false);
      if (settled) { writeLockRef.current = false; onUnresolvedWriteChange(false); }
    }
  };

  const executeVoid = async () => {
    if (!confirmVoid || saving) return;
    const { id, version, number } = confirmVoid;
    if (!id || !version) { setConfirmVoid(null); return; }
    setSaving(true); setError(null);
    try {
      await client.executeDocumentCommand({ action: 'VOID', requestKey: newRequestKey(), id, expectedVersion: version });
      notify(`已删除单据 ${number ?? ''}`); setConfirmVoid(null); setEditor(null); resetTransferForm(); await loadRefs(); await latestLoadListRef.current();
    } catch (err) { handleErr(err); }
    finally { setSaving(false); }
  };

  const availableCategories = useCallback((kind: 'EXPENSE' | 'INCOME', currentIds: readonly string[]) => {
    if (!refs) return [];
    const curSet = new Set(currentIds);
    return refs.categories.filter(c => c.kind === kind && c.isLeaf && (c.enabled || curSet.has(c.id)));
  }, [refs]);

  const sortedParties = useMemo(() => {
    if (!refs) return [];
    const preferSupplier = editor?.docKind === 'PAYMENT' || editor?.docKind === 'EXPENSE';
    const curPartyKey = editor?.partyKey ?? '';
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
    return { value: `${p.kind}:${p.id}`, label: p.enabled ? p.name : `${p.name}（已停用）`, searchText: `${p.code} ${p.name}`, badge: p.isRetail ? '零售' : p.kind === 'SUPPLIER' ? '供应商' : '客户', badgeTone: p.isRetail ? 'neutral' : p.kind === 'SUPPLIER' ? 'warn' : 'info', meta: bal.shortText, metaTone: bal.tone === 'payable' ? 'ap' : bal.tone === 'receivable' ? 'ar' : 'muted', group: p.isRetail ? '零售客户' : undefined, muted: Boolean(p.isRetail) || !p.enabled };
  }), [sortedParties]);

  const scopeOptions = useMemo<readonly FinanceSelectOption[]>(() => [
    ...(refs?.halls ?? []).filter(h => h.enabled || `HALL:${h.id}` === editor?.scopeValue).map(h => ({ value: `HALL:${h.id}`, label: h.enabled ? h.name : `${h.name}（已撤柜）`, badge: '营业厅', badgeTone: (h.enabled ? 'info' : 'neutral') as 'info' | 'neutral', muted: !h.enabled })),
    { value: 'WAREHOUSE', label: '多立方总仓', badge: '仓库', badgeTone: 'neutral' as const },
  ], [refs, editor?.scopeValue]);

  const transferAccountOptions = useMemo(() => buildAccountOptions(refs, { showBalance: true, includeDisabled: false, alwaysIncludeAccountIds: trEditing ? [trFromId, trToId] : [] }), [refs, trEditing, trFromId, trToId]);

  if (editor) {
    const isExpenseFamily = editor.docKind === 'EXPENSE' || editor.docKind === 'PAYMENT';
    const isLineDoc = editor.docKind === 'EXPENSE' || editor.docKind === 'OTHER_INCOME';
    const lineSum = sumNums(editor.lines), settleSum = editor.unpaidCredit ? 0 : sumNums(editor.settlements);
    const effectiveTotal = isLineDoc ? lineSum : settleSum, isNegative = effectiveTotal < 0;
    const discountNum = !isNegative && (editor.docKind === 'PAYMENT' || editor.docKind === 'RECEIPT') ? Number(editor.discountAmount || 0) : 0;
    const selectedParty = sortedParties.find(p => `${p.kind}:${p.id}` === editor.partyKey) ?? null;
    const partyBal = selectedParty ? formatSignedBalance(selectedParty.netReceivable) : null;
    const catList = availableCategories(editor.docKind === 'EXPENSE' ? 'EXPENSE' : 'INCOME', editor.lines.map(l => l.categoryId));
    const catOptions: FinanceSelectOption[] = catList.map(c => ({ value: c.id, label: `${c.code} ${c.name}${c.enabled ? '' : '（历史旧项）'}`, searchText: `${c.code} ${c.name} ${STAT_GROUP_LABELS[c.statGroup]}`, meta: STAT_GROUP_LABELS[c.statGroup], muted: !c.enabled }));

    const updateLine = (key: string, patch: Partial<LineDraft>) => setEditor(prev => {
      if (!prev) return prev;
      const prevLineSum = sumNums(prev.lines), nextLines = prev.lines.map(l => l.key === key ? { ...l, ...patch } : l);
      let nextSettlements = prev.settlements;
      if (!prev.unpaidCredit && prev.settlements.length === 1 && patch.amount !== undefined) {
        const curStr = prev.settlements[0]!.amount.trim(), curVal = Number(curStr);
        if (curStr === '' || (Number.isFinite(curVal) && Math.abs(curVal - prevLineSum) < 0.005)) {
          const sum = sumNums(nextLines);
          nextSettlements = [{ ...prev.settlements[0]!, amount: sum !== 0 ? sum.toFixed(2) : '' }];
        }
      }
      return { ...prev, lines: nextLines, settlements: nextSettlements };
    });

    const impactText = (() => {
      if (Math.abs(effectiveTotal) < 0.005) return '填写金额后实时预览账务变化';
      const accNames = editor.unpaidCredit ? '不动银行账户' : editor.settlements.filter(s => s.paymentAccountId).map(s => refs?.accounts.find(a => a.id === s.paymentAccountId)?.name ?? '账户').join('、') || '付款账户';
      if (editor.docKind === 'EXPENSE') {
        const unitLabel = editor.scopeValue === 'HQ' ? '总部公摊' : editor.scopeValue === 'WAREHOUSE' ? '多立方总仓' : editor.scopeValue.startsWith('HALL:') ? (refs?.halls.find(h => `HALL:${h.id}` === editor.scopeValue)?.name ?? '营业厅') : '未选归属';
        const unpaidRemainder = Math.round((effectiveTotal - settleSum) * 100) / 100;
        const cashPart = editor.unpaidCredit ? `挂账到「${selectedParty?.name ?? '往来单位'}」应付 ${effectiveTotal >= 0 ? '+' : ''}¥${formatMoney(effectiveTotal)}`
          : Math.abs(unpaidRemainder) >= 0.005 ? `${accNames} ${settleSum >= 0 ? '-' : '+'}¥${formatMoney(Math.abs(settleSum))}，余款挂账「${selectedParty?.name ?? '往来单位'}」${unpaidRemainder >= 0 ? '+' : ''}¥${formatMoney(unpaidRemainder)}`
          : `${accNames} ${effectiveTotal >= 0 ? '-' : '+'}¥${formatMoney(Math.abs(effectiveTotal))}`;
        const profitLineSum = sumNums(editor.lines.filter(l => { const cat = refs?.categories.find(c => c.id === l.categoryId); return cat ? cat.includeInProfit : true; }));
        const excludedLineSum = Math.round((effectiveTotal - profitLineSum) * 100) / 100;
        const profitPart = Math.abs(excludedLineSum) < 0.005 ? `${unitLabel}门店支出 ${profitLineSum >= 0 ? '+' : ''}¥${formatMoney(profitLineSum)}`
          : Math.abs(profitLineSum) < 0.005 ? `${unitLabel}不计入经营利润（¥${formatMoney(excludedLineSum)}）`
          : `${unitLabel}门店支出 ${profitLineSum >= 0 ? '+' : ''}¥${formatMoney(profitLineSum)}（另含不计利润 ¥${formatMoney(excludedLineSum)}）`;
        return `保存后：${cashPart} ｜ ${profitPart}`;
      }
      if (editor.docKind === 'PAYMENT') {
        const partyDelta = effectiveTotal + discountNum;
        return `保存后：${accNames} ${effectiveTotal >= 0 ? '-' : '+'}¥${formatMoney(Math.abs(effectiveTotal))} ｜ 对「${selectedParty?.name ?? '往来单位'}」${partyDelta >= 0 ? '欠款减少' : '退款记账'} ¥${formatMoney(Math.abs(partyDelta))}${discountNum > 0 ? `（含抹零 ¥${formatMoney(discountNum)}）` : ''}`;
      }
      if (editor.docKind === 'RECEIPT') {
        const partyDelta = effectiveTotal + discountNum;
        return `保存后：${accNames} ${effectiveTotal >= 0 ? '+' : '-'}¥${formatMoney(Math.abs(effectiveTotal))} ｜ 「${selectedParty?.name ?? '往来单位'}」${partyDelta >= 0 ? '回款/借入' : '退款'} ¥${formatMoney(Math.abs(partyDelta))}${discountNum > 0 ? `（含抹零 ¥${formatMoney(discountNum)}）` : ''}`;
      }
      return `保存后：${accNames} ${effectiveTotal >= 0 ? '+' : '-'}¥${formatMoney(Math.abs(effectiveTotal))} ｜ 其他收入 ${effectiveTotal >= 0 ? '+' : ''}¥${formatMoney(effectiveTotal)}`;
    })();

    const editorLocked = saving || uncertainAction !== null;

    return (
      <section className="tc-list fin-page">
        <div className="fin-head">
          <div className="fin-head-left">
            <button type="button" className="btn" disabled={editorLocked} onClick={() => setEditor(null)}>← 返回</button>
            <h1>{editor.id ? `编辑${isExpenseFamily ? '支出单' : '收款单'}` : `新建${isExpenseFamily ? '支出单' : '收款单'}`}</h1>
            {editor.status === 'DRAFT' && <span className="fin-tag amber">草稿</span>}
            {editor.number ? <span className="fin-muted" style={{ fontSize: 13 }}>{editor.number}</span> : <span className="fin-muted" style={{ fontSize: 12.5 }}>保存后直接入账</span>}
          </div>
          <div className="fin-actions">
            {editor.id && <button type="button" className="btn" style={{ color: 'var(--ca-critical)' }} disabled={editorLocked} onClick={() => setConfirmVoid(editor)}>删除单据</button>}
            {(!editor.id || editor.status === 'DRAFT') && <button type="button" className="btn" disabled={saving || (uncertainAction !== null && uncertainAction !== 'SAVE_DRAFT')} onClick={() => void submitEditor('SAVE_DRAFT')}>{uncertainAction === 'SAVE_DRAFT' ? '重试暂存' : '暂存草稿'}</button>}
            {!editor.id && editor.docKind === 'EXPENSE' && <button type="button" className="btn" disabled={saving || (uncertainAction !== null && uncertainAction !== 'SAVE_AND_APPROVE')} onClick={() => void submitEditor('SAVE_AND_APPROVE', true)} title="保存当前单据并保留日期、付款账户与费用项目，继续录入下一家门店">保存并下一笔</button>}
            <button type="button" className="btn primary" disabled={saving || (uncertainAction !== null && uncertainAction !== 'SAVE_AND_APPROVE')} onClick={() => void submitEditor('SAVE_AND_APPROVE')}>{saving ? '保存中…' : uncertainAction === 'SAVE_AND_APPROVE' ? '重试保存' : '保存'}</button>
          </div>
        </div>
        <div className="fin-editor-body">
          {error && <div className="fin-impact-bar error">{error}</div>}
          {uncertainAction && (
            <div className="fin-impact-bar error">
              <span>上次提交结果待确认：表单已锁定为原提交内容，请点击原保存按钮重试取回结果（防重复记账）；若已确认入账，可放弃并返回列表。</span>
              <button type="button" className="btn" disabled={saving} onClick={() => { pendingWriteKeys.delete(`DOC:${editor.id ?? 'new'}`); writeLockRef.current = false; setUncertainAction(null); setError(null); onUnresolvedWriteChange(false); setEditor(null); void loadList(); }}>放弃并返回列表</button>
            </div>
          )}
          <fieldset disabled={editorLocked} style={{ border: 0, padding: 0, margin: 0, minWidth: 0, display: 'contents' }}>
            {editor.docKind === 'EXPENSE' && (
              <>
                <div className="fin-grid-4">
                  <div className="fin-field">
                    <label>支出类型<span className="fin-req">*</span></label>
                    <div className="fin-seg">
                      <button type="button" className="fin-seg-btn active" disabled={editorLocked}>日常费用</button>
                      <button type="button" className="fin-seg-btn" disabled={editorLocked} onClick={() => setEditor(prev => prev ? { ...prev, docKind: 'PAYMENT', unpaidCredit: false } : prev)}>往来付款</button>
                    </div>
                  </div>
                  <div className="fin-field"><label>单据日期<span className="fin-req">*</span></label><FinanceDateInput label="单据日期" required disabled={editorLocked} value={editor.businessDate} onChange={v => setEditor({ ...editor, businessDate: v })} width="100%" /></div>
                  <div className="fin-field">
                    <label>费用归属（门店/总仓，不选则勾公摊）<span className="fin-req">*</span></label>
                    <div className="fin-scope-inline">
                      <FinanceSingleSelect options={scopeOptions} value={editor.scopeValue === 'HQ' ? '' : editor.scopeValue} onChange={v => setEditor({ ...editor, scopeValue: v })} placeholder={editor.scopeValue === 'HQ' ? '已勾选总部公摊' : '请选择具体门店或总仓'} disabled={editorLocked || editor.scopeValue === 'HQ'} width="100%" popupMinWidth={240} ariaLabel="费用归属" />
                      <label className="fin-check-label"><input type="checkbox" checked={editor.scopeValue === 'HQ'} onChange={e => setEditor({ ...editor, scopeValue: e.target.checked ? 'HQ' : '' })} />总部公摊</label>
                    </div>
                  </div>
                  {editor.partyKey && !editor.unpaidCredit
                    ? <div className="fin-field"><label>往来单位（部分挂账）</label><FinanceSingleSelect options={partySelectOptions} value={editor.partyKey} onChange={v => setEditor({ ...editor, partyKey: v })} placeholder="无（全额现结）" disabled={editorLocked} width="100%" popupMinWidth={360} ariaLabel="部分挂账往来单位" /></div>
                    : <div className="fin-field"><label>备注</label><input className="fin-input is-white" value={editor.note} onChange={e => setEditor({ ...editor, note: e.target.value })} placeholder="选填，如 11月专柜扣点及水电" /></div>}
                </div>
                {editor.partyKey && !editor.unpaidCredit && <div className="fin-field"><label>备注</label><input className="fin-input is-white" value={editor.note} onChange={e => setEditor({ ...editor, note: e.target.value })} placeholder="选填，如 11月专柜扣点及水电" /></div>}
              </>
            )}

            {(editor.docKind === 'PAYMENT' || editor.docKind === 'RECEIPT') && (
              <>
                <div className="fin-grid-4">
                  <div className="fin-field">
                    <label>{isExpenseFamily ? '支出类型' : '收款类型'}<span className="fin-req">*</span></label>
                    <div className="fin-seg">
                      {isExpenseFamily ? <>
                        <button type="button" className="fin-seg-btn" disabled={editorLocked} onClick={() => setEditor(prev => prev ? { ...prev, docKind: 'EXPENSE', lines: prev.lines.length ? prev.lines : [{ key: nextKey(), categoryId: refs?.categories.find(c => c.kind === 'EXPENSE' && c.enabled && c.isLeaf)?.id ?? '', amount: '', purpose: '' }] } : prev)}>日常费用</button>
                        <button type="button" className="fin-seg-btn active" disabled={editorLocked}>往来付款</button>
                      </> : <>
                        <button type="button" className="fin-seg-btn active" disabled={editorLocked}>往来回款</button>
                        <button type="button" className="fin-seg-btn" disabled={editorLocked} onClick={() => setEditor(prev => prev ? { ...prev, docKind: 'OTHER_INCOME', lines: prev.lines.length ? prev.lines : [{ key: nextKey(), categoryId: refs?.categories.find(c => c.kind === 'INCOME' && c.enabled && c.isLeaf)?.id ?? '', amount: '', purpose: '' }] } : prev)}>其他收入</button>
                      </>}
                    </div>
                  </div>
                  <div className="fin-field"><label>单据日期<span className="fin-req">*</span></label><FinanceDateInput label="单据日期" required disabled={editorLocked} value={editor.businessDate} onChange={v => setEditor({ ...editor, businessDate: v })} width="100%" /></div>
                  <div className="fin-field"><label>往来单位<span className="fin-req">*</span></label><FinanceSingleSelect options={partySelectOptions} value={editor.partyKey} onChange={v => setEditor({ ...editor, partyKey: v })} placeholder="搜索供应商或客户…" searchPlaceholder="输入名称或编码…" disabled={editorLocked} width="100%" popupMinWidth={400} ariaLabel="往来单位" /></div>
                  <div className="fin-field"><label>当前往来余额</label><div style={{ height: 32, display: 'flex', alignItems: 'center' }}>{partyBal ? <span className={`fin-tag ${partyBal.tone === 'payable' ? 'red' : partyBal.tone === 'receivable' ? 'blue' : 'gray'}`}>{partyBal.text}</span> : <span className="fin-muted" style={{ fontSize: 12.5 }}>选择往来单位后显示</span>}</div></div>
                </div>
                <div className="fin-grid-2" style={{ gridTemplateColumns: '200px 1fr' }}>
                  <div className="fin-field"><label>抹零金额（选填）</label><input className="fin-input fin-num" disabled={editorLocked || isNegative} value={isNegative ? '0.00' : editor.discountAmount} onChange={e => setEditor({ ...editor, discountAmount: e.target.value })} placeholder={isNegative ? '红字退款锁定为 0' : '0.00'} /></div>
                  <div className="fin-field"><label>备注</label><input className="fin-input is-white" value={editor.note} onChange={e => setEditor({ ...editor, note: e.target.value })} placeholder="选填，如 冬季羽绒服货款" /></div>
                </div>
              </>
            )}

            {editor.docKind === 'OTHER_INCOME' && (
              <div className="fin-grid-4">
                <div className="fin-field">
                  <label>收款类型<span className="fin-req">*</span></label>
                  <div className="fin-seg">
                    <button type="button" className="fin-seg-btn" disabled={editorLocked} onClick={() => setEditor(prev => prev ? { ...prev, docKind: 'RECEIPT' } : prev)}>往来回款</button>
                    <button type="button" className="fin-seg-btn active" disabled={editorLocked}>其他收入</button>
                  </div>
                </div>
                <div className="fin-field"><label>单据日期<span className="fin-req">*</span></label><FinanceDateInput label="单据日期" required disabled={editorLocked} value={editor.businessDate} onChange={v => setEditor({ ...editor, businessDate: v })} width="100%" /></div>
                <div className="fin-field"><label>备注</label><input className="fin-input is-white" value={editor.note} onChange={e => setEditor({ ...editor, note: e.target.value })} placeholder="选填，如 季度利息、场地租金" /></div>
                <div className="fin-field" style={{ justifyContent: 'flex-end' }}><label className="fin-check-label"><input type="checkbox" checked={editor.excludeFromProfit} onChange={e => setEditor({ ...editor, excludeFromProfit: e.target.checked })} />不计入经营利润（如贷款/存单）</label></div>
              </div>
            )}

            <div>
              <div className="fin-sec-title">
                <span>{isExpenseFamily ? '付款账户' : '收款账户'}（可直接搜尾号自动反填方式，也可先选支付方式）</span>
                <div className="fin-actions">
                  {editor.docKind === 'EXPENSE' && <label className="fin-check-label" style={{ height: 28 }}><input type="checkbox" checked={editor.unpaidCredit} onChange={e => setEditor({ ...editor, unpaidCredit: e.target.checked })} />暂不付款（挂往来账）</label>}
                  {!editor.unpaidCredit && <button type="button" className="btn" onClick={() => setEditor({ ...editor, settlements: [...editor.settlements, { key: nextKey(), paymentMethodId: '', paymentAccountId: '', amount: '' }] })}>+ 添加账户</button>}
                </div>
              </div>
              {editor.docKind === 'EXPENSE' && editor.unpaidCredit ? (
                <div className="fin-grid-2"><div className="fin-field"><label>挂账往来单位<span className="fin-req">*</span></label><FinanceSingleSelect options={partySelectOptions} value={editor.partyKey} onChange={v => setEditor({ ...editor, partyKey: v })} placeholder="请选择挂账单位（供应商/客户）" disabled={editorLocked} width="100%" popupMinWidth={400} ariaLabel="挂账往来单位" /></div></div>
              ) : (
                <div className="fin-table-wrap">
                  <table className="fin-table">
                    <thead><tr><th className="fin-center" style={{ width: 52 }}>序号</th><th>{isExpenseFamily ? '付款方式与资金账户' : '收款方式与资金账户'}<span className="fin-req">*</span></th><th style={{ width: 180 }} className="fin-num">{isExpenseFamily ? '实付金额' : '实收金额'}<span className="fin-req">*</span></th><th className="fin-center" style={{ width: 64 }}>操作</th></tr></thead>
                    <tbody>
                      {editor.settlements.map((s, idx) => (
                        <tr key={s.key}>
                          <td className="fin-center fin-muted">{idx + 1}</td>
                          <td style={{ paddingTop: 4, paddingBottom: 4 }}><FinanceAccountPair refs={refs} mode="editor" disabled={editorLocked} paymentMethodId={s.paymentMethodId} accountId={s.paymentAccountId} onChange={({ paymentMethodId: m, accountId: a }) => setEditor({ ...editor, settlements: editor.settlements.map(x => x.key === s.key ? { ...x, paymentMethodId: m, paymentAccountId: a } : x) })} /></td>
                          <td style={{ paddingTop: 4, paddingBottom: 4 }}><input className={`fin-input fin-num ${Number(s.amount) < 0 ? 'neg-input' : ''}`} value={s.amount} onChange={e => setEditor({ ...editor, settlements: editor.settlements.map(x => x.key === s.key ? { ...x, amount: e.target.value } : x) })} placeholder="0.00" /></td>
                          <td className="fin-center">{editor.settlements.length > 1 && <button type="button" className="fin-link-btn danger" onClick={() => setEditor({ ...editor, settlements: editor.settlements.filter(x => x.key !== s.key) })}>删除</button>}</td>
                        </tr>
                      ))}
                      <tr className="fin-total-row"><td colSpan={2}>{isExpenseFamily ? '实付合计' : '实收合计'}</td><td className={`fin-num ${settleSum < 0 ? 'fin-neg' : ''}`}>¥{formatMoney(settleSum)}</td><td /></tr>
                    </tbody>
                  </table>
                </div>
              )}
              {(editor.docKind === 'PAYMENT' || editor.docKind === 'RECEIPT') && <div className="fin-muted" style={{ fontSize: 12, marginTop: 6 }}>{editor.docKind === 'PAYMENT' ? '往来付款不计入经营利润表费用；供应商退回货款时实付填负数（红字），抹零自动锁定为 0。' : '退回客户多汇货款时实收填负数（红字），抹零自动锁定为 0。'}</div>}
            </div>

            {isLineDoc && (
              <div>
                <div className="fin-sec-title"><span>{editor.docKind === 'EXPENSE' ? '费用明细' : '收入明细'}</span><button type="button" className="btn" onClick={() => setEditor({ ...editor, lines: [...editor.lines, { key: nextKey(), categoryId: catList[0]?.id ?? '', amount: '', purpose: '' }] })}>+ 添加行</button></div>
                <div className="fin-table-wrap">
                  <table className="fin-table">
                    <thead><tr><th className="fin-center" style={{ width: 52 }}>序号</th><th style={{ width: 300 }}>{editor.docKind === 'EXPENSE' ? '费用项目' : '收入项目'}<span className="fin-req">*</span></th><th style={{ width: 170 }} className="fin-num">金额（退费填负数）<span className="fin-req">*</span></th><th>用途说明</th><th className="fin-center" style={{ width: 64 }}>操作</th></tr></thead>
                    <tbody>
                      {editor.lines.map((line, idx) => (
                        <tr key={line.key}>
                          <td className="fin-center fin-muted">{idx + 1}</td>
                          <td style={{ paddingTop: 4, paddingBottom: 4 }}><FinanceSingleSelect options={catOptions} value={line.categoryId} onChange={v => updateLine(line.key, { categoryId: v })} placeholder="搜索项目编码或名称…" disabled={editorLocked} width="100%" popupMinWidth={320} ariaLabel={editor.docKind === 'EXPENSE' ? '费用项目' : '收入项目'} /></td>
                          <td style={{ paddingTop: 4, paddingBottom: 4 }}><input className={`fin-input fin-num ${Number(line.amount) < 0 ? 'neg-input' : ''}`} value={line.amount} onChange={e => updateLine(line.key, { amount: e.target.value })} placeholder="0.00" /></td>
                          <td style={{ paddingTop: 4, paddingBottom: 4 }}><input className="fin-input is-white" value={line.purpose} onChange={e => updateLine(line.key, { purpose: e.target.value })} placeholder="选填说明" /></td>
                          <td className="fin-center">{editor.lines.length > 1 && <button type="button" className="fin-link-btn danger" onClick={() => setEditor(prev => {
                            if (!prev) return prev;
                            const prevLineSum = sumNums(prev.lines), nextLines = prev.lines.filter(l => l.key !== line.key);
                            let nextSettlements = prev.settlements;
                            if (!prev.unpaidCredit && prev.settlements.length === 1) {
                              const curStr = prev.settlements[0]!.amount.trim(), curVal = Number(curStr);
                              if (curStr === '' || (Number.isFinite(curVal) && Math.abs(curVal - prevLineSum) < 0.005)) {
                                const sum = sumNums(nextLines);
                                nextSettlements = [{ ...prev.settlements[0]!, amount: sum !== 0 ? sum.toFixed(2) : '' }];
                              }
                            }
                            return { ...prev, lines: nextLines, settlements: nextSettlements };
                          })}>删除</button>}</td>
                        </tr>
                      ))}
                      <tr className="fin-total-row"><td colSpan={2}>明细合计</td><td className={`fin-num ${lineSum < 0 ? 'fin-neg' : ''}`}>¥{formatMoney(lineSum)}</td><td colSpan={2} /></tr>
                    </tbody>
                  </table>
                </div>
              </div>
            )}
          </fieldset>

          <div className="fin-impact-bar" style={{ marginTop: 'auto' }}><span>{impactText}</span><span>合计 <strong>¥{formatMoney(effectiveTotal)}</strong></span></div>
          {(editor.sourceNumber || editor.creatorName) && <div className="fin-muted" style={{ fontSize: 12 }}>{editor.creatorName ? `制单人：${editor.creatorName}` : ''}{editor.sourceNumber ? ` ｜ 原始历史单号：${editor.sourceNumber}` : ''}</div>}
        </div>
        {confirmVoid && (
          <div className="fin-modal-backdrop" onClick={() => !saving && setConfirmVoid(null)}>
            <div className="fin-modal" onClick={e => e.stopPropagation()}>
              <div className="fin-modal-head"><h3>删除这张单据吗？</h3></div>
              <div className="fin-modal-body"><p>删除后将立即撤回单据 <strong>{confirmVoid.number}</strong> 对账户余额、往来欠款和利润表的影响（后台保留操作留痕）。</p></div>
              <div className="fin-modal-foot"><button type="button" className="btn" disabled={saving} onClick={() => setConfirmVoid(null)}>取消</button><button type="button" className="btn primary" style={{ background: 'var(--ca-critical)', borderColor: 'var(--ca-critical)' }} disabled={saving} onClick={() => void executeVoid()}>确认删除</button></div>
            </div>
          </div>
        )}
      </section>
    );
  }

  const trFromName = refs?.accounts.find(a => a.id === trFromId)?.name ?? '转出账户';
  const trToName = refs?.accounts.find(a => a.id === trToId)?.name ?? '转入账户';
  const subTypeOptions: FinanceSelectOption[] = tab === 'expenses' ? [{ value: 'PRIMARY', label: '日常费用' }, { value: 'SECONDARY', label: '往来付款' }] : [{ value: 'PRIMARY', label: '往来回款' }, { value: 'SECONDARY', label: '其他收入' }];

  return (
    <section className="tc-list fin-page">
      <div className="fin-head">
        <h1>财务记账</h1>
        <div className="fin-actions">
          <button type="button" className="btn fin-ghost-btn" disabled={saving || exporting || uncertainTransfer} onClick={() => void exportList()}>{exporting ? '导出中…' : '导出列表'}</button>
          {tab === 'expenses' && <button type="button" className="btn primary" disabled={saving || uncertainTransfer} onClick={() => setEditor(makeBlankEditor(subFilter === 'SECONDARY' ? 'PAYMENT' : 'EXPENSE', refs))}>+ 新建支出单</button>}
          {tab === 'receipts' && <button type="button" className="btn primary" disabled={saving || uncertainTransfer} onClick={() => setEditor(makeBlankEditor(subFilter === 'SECONDARY' ? 'OTHER_INCOME' : 'RECEIPT', refs))}>+ 新建收款单</button>}
        </div>
      </div>
      <div className="fin-tabs-nav">
        <div className="fin-tabs">
          <button type="button" className={`fin-tab ${tab === 'expenses' ? 'active' : ''}`} disabled={saving || uncertainTransfer} onClick={() => switchTab('expenses')}>支出单 <span className="fin-tab-cnt">{pageData?.tabCounts.expense ?? 0}</span></button>
          <button type="button" className={`fin-tab ${tab === 'receipts' ? 'active' : ''}`} disabled={saving || uncertainTransfer} onClick={() => switchTab('receipts')}>收款单 <span className="fin-tab-cnt">{pageData?.tabCounts.receipt ?? 0}</span></button>
          <button type="button" className={`fin-tab ${tab === 'transfers' ? 'active' : ''}`} disabled={saving || uncertainTransfer} onClick={() => switchTab('transfers')}>账户转账 <span className="fin-tab-cnt">{pageData?.tabCounts.transfer ?? 0}</span></button>
        </div>
      </div>
      {error && <div className="fin-impact-bar error">{error}</div>}
      {uncertainTransfer && (
        <div className="fin-impact-bar error">
          <span>上次转账提交结果待确认：请直接重试以防重复扣款；若已在列表中确认到账，可清除待确认状态。</span>
          <button type="button" className="btn" disabled={saving} onClick={() => { pendingWriteKeys.delete(`TRANSFER:${trEditing?.id ?? 'new'}`); writeLockRef.current = false; setUncertainTransfer(false); resetTransferForm(); setError(null); onUnresolvedWriteChange(false); void loadList(); }}>放弃待确认转账并刷新</button>
        </div>
      )}
      {tab === 'transfers' && (
        <div className="fin-transfer-strip">
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
            <strong style={{ fontSize: 13 }}>{trEditing ? `编辑转账单 ${trEditing.number}` : '快速记一笔转账'}</strong>
            <span className="fin-muted" style={{ fontSize: 12 }}>{trEditing ? <button type="button" className="fin-link-btn" disabled={saving || uncertainTransfer} onClick={resetTransferForm}>取消编辑</button> : '直搜账户尾号快速选择；点「保存并下一笔」自动保留日期与转入账户'}</span>
          </div>
          <div className="fin-transfer-grid">
            <div className="fin-field"><label>转出账户<span className="fin-req">*</span></label><FinanceSingleSelect options={transferAccountOptions} value={trFromId} onChange={setTrFromId} placeholder="直搜转出账户尾号/名称…" variant="white" width="100%" popupMinWidth={340} disabled={saving || uncertainTransfer} inputRef={trFromInputRef} ariaLabel="转出账户" /></div>
            <div className="fin-transfer-arrow" aria-hidden="true">→</div>
            <div className="fin-field"><label>转入账户<span className="fin-req">*</span></label><FinanceSingleSelect options={transferAccountOptions} value={trToId} onChange={setTrToId} placeholder="直搜转入账户尾号/名称…" variant="white" width="100%" popupMinWidth={340} disabled={saving || uncertainTransfer} ariaLabel="转入账户" /></div>
            <div className="fin-field"><label>金额 (元)<span className="fin-req">*</span></label><input className="fin-input is-white fin-num" disabled={saving || uncertainTransfer} value={trAmount} onChange={e => setTrAmount(e.target.value)} placeholder="0.00" /></div>
            <div className="fin-field"><label>业务日期<span className="fin-req">*</span></label><FinanceDateInput label="转账日期" required value={trDate} onChange={setTrDate} disabled={saving || uncertainTransfer} width="100%" /></div>
            <div className="fin-field"><label>备注</label><input className="fin-input is-white" disabled={saving || uncertainTransfer} value={trNote} onChange={e => setTrNote(e.target.value)} placeholder="如 商场11月结款回公户" /></div>
            <div style={{ display: 'flex', gap: 6 }}>
              <button type="button" className="btn primary" disabled={saving} onClick={() => void submitTransfer(false)}>{uncertainTransfer ? '重试保存' : '保存'}</button>
              {!trEditing && <button type="button" className="btn" disabled={saving || uncertainTransfer} onClick={() => void submitTransfer(true)}>保存并下一笔</button>}
            </div>
          </div>
          {Number(trAmount) > 0 && <div className="fin-muted" style={{ fontSize: 12 }}>保存后：{trFromName} <strong className="fin-neg">-¥{formatMoney(trAmount)}</strong> → {trToName} <strong className="fin-pos">+¥{formatMoney(trAmount)}</strong>（内部互转，全公司总资金不变）</div>}
        </div>
      )}

      <div className="fin-filters">
        {tab !== 'transfers' && <FinanceSingleSelect options={subTypeOptions} value={subFilter === 'ALL' ? '' : subFilter} onChange={v => { setSubFilter((v || 'ALL') as 'ALL' | 'PRIMARY' | 'SECONDARY'); setPage(1); }} allLabel={tab === 'expenses' ? '全部支出' : '全部收款'} searchable={false} width={116} popupMinWidth={160} ariaLabel={tab === 'expenses' ? '支出类型' : '收款类型'} />}
        <FinanceDateInput label="开始日期" value={dateFrom} onChange={setDateFrom} width={124} />
        <FinanceDateInput label="结束日期" value={dateTo} onChange={setDateTo} width={124} />
        <FinanceAccountPair refs={refs} mode="filter" paymentMethodId={paymentMethodId} accountId={accountId} onChange={({ paymentMethodId: m, accountId: a }) => { setPaymentMethodId(m); setAccountId(a); }} />
        <input className="fin-input fin-search-input" value={search} onChange={e => setSearch(e.target.value)} onKeyDown={e => { if (e.key === 'Enter') { setApplied({ dateFrom, dateTo, paymentMethodId, accountId, search }); setPage(1); } }} placeholder={tab === 'transfers' ? '搜索单号或备注…' : '单号 / 往来单位 / 项目 / 备注'} aria-label="搜索单据" />
        <div className="fin-filter-actions">
          <button type="button" className="btn primary" onClick={() => { setApplied({ dateFrom, dateTo, paymentMethodId, accountId, search }); setPage(1); }}>查询</button>
          <button type="button" className="btn" onClick={() => { setDateFrom(''); setDateTo(''); setPaymentMethodId(''); setAccountId(''); setSearch(''); setApplied({ dateFrom: '', dateTo: '', paymentMethodId: '', accountId: '', search: '' }); setPage(1); }}>重置</button>
        </div>
      </div>
      <div className="fin-query-note"><span>可先选「支付方式」缩小范围，也可直接在资金账户框搜尾号（如 8016、5733）并自动反填方式；修改条件后点击“查询”。</span></div>

      <div className="fin-table-wrap">
        <table className="fin-table">
          <thead>
            {tab === 'expenses' && <tr><th style={{ width: 104 }}>日期</th><th style={{ width: 158 }}>单据编号</th><th style={{ width: 92 }}>类型</th><th>归属 / 往来单位</th><th>费用项目 / 摘要</th><th style={{ width: 196 }}>付款账户</th><th className="fin-num" style={{ width: 138 }}>实付金额</th><th className="fin-center" style={{ width: 66 }}>操作</th></tr>}
            {tab === 'receipts' && <tr><th style={{ width: 104 }}>日期</th><th style={{ width: 158 }}>单据编号</th><th style={{ width: 92 }}>类型</th><th>对象 / 收入项目</th><th style={{ width: 196 }}>收款账户</th><th className="fin-num" style={{ width: 138 }}>实收金额</th><th>备注</th><th className="fin-center" style={{ width: 66 }}>操作</th></tr>}
            {tab === 'transfers' && <tr><th style={{ width: 104 }}>日期</th><th style={{ width: 158 }}>单据编号</th><th>转出账户</th><th>转入账户</th><th className="fin-num" style={{ width: 130 }}>转账金额</th><th>备注</th><th className="fin-center" style={{ width: 96 }}>操作</th></tr>}
          </thead>
          <tbody>
            {loading ? <tr><td colSpan={8} className="fin-muted fin-center" style={{ padding: 28 }}>正在加载…</td></tr>
              : !pageData || pageData.items.length === 0 ? <tr><td colSpan={8} className="fin-muted fin-center" style={{ padding: 28 }}>暂无符合条件的单据</td></tr>
              : pageData.items.map(item => {
                const settledNum = Number(item.settledAmount), totalNum = Number(item.totalAmount), neg = settledNum < 0;
                const hasDiffTotal = Math.abs(settledNum - totalNum) >= 0.005, hasDiscount = Number(item.discountAmount) > 0;
                if (tab === 'transfers') return (
                  <tr key={item.id}>
                    <td>{item.businessDate}</td>
                    <td><button type="button" className="fin-link-btn" disabled={saving || uncertainTransfer} onClick={() => void openDocument(item)}>{item.number}</button></td>
                    <td>{item.fromAccountName ?? '—'}</td><td>{item.toAccountName ?? '—'}</td>
                    <td className="fin-num"><strong>¥{formatMoney(item.totalAmount)}</strong></td>
                    <td className="fin-wrap fin-muted">{item.note ?? '—'}</td>
                    <td className="fin-center"><button type="button" className="fin-link-btn" disabled={saving || uncertainTransfer} onClick={() => void openDocument(item)}>编辑</button><button type="button" className="fin-link-btn danger" disabled={saving || uncertainTransfer} onClick={() => setConfirmVoid(item)}>删除</button></td>
                  </tr>
                );
                if (tab === 'receipts') return (
                  <tr key={item.id}>
                    <td>{item.businessDate}</td>
                    <td><button type="button" className="fin-link-btn" onClick={() => void openDocument(item)}>{item.number}</button>{item.status === 'DRAFT' && <span className="fin-tag amber" style={{ marginLeft: 6 }}>草稿</span>}</td>
                    <td><span className={`fin-tag ${item.docKind === 'RECEIPT' ? 'green' : 'blue'}`}>{DOC_KIND_LABELS[item.docKind]}</span></td>
                    <td>{scopeDisplay(item)}</td><td>{item.accountSummary}</td>
                    <td className={`fin-num ${neg ? 'fin-neg' : 'fin-pos'}`}>{item.settledAmount.trim().startsWith('-') ? `-¥${formatMoney(item.settledAmount.trim().slice(1))}` : `¥${formatMoney(item.settledAmount)}`}{hasDiffTotal && <span className="fin-sub-note">总额 {formatMoney(item.totalAmount)}</span>}{hasDiscount && <span className="fin-sub-note">抹零 {formatMoney(item.discountAmount)}</span>}</td>
                    <td className="fin-wrap fin-muted">{item.note ?? '—'}</td>
                    <td className="fin-center"><button type="button" className="fin-link-btn" onClick={() => void openDocument(item)}>编辑</button></td>
                  </tr>
                );
                return (
                  <tr key={item.id}>
                    <td>{item.businessDate}</td>
                    <td><button type="button" className="fin-link-btn" onClick={() => void openDocument(item)}>{item.number}</button>{item.status === 'DRAFT' && <span className="fin-tag amber" style={{ marginLeft: 6 }}>草稿</span>}</td>
                    <td><span className={`fin-tag ${item.docKind === 'EXPENSE' ? 'blue' : 'amber'}`}>{DOC_KIND_LABELS[item.docKind]}</span></td>
                    <td>{scopeDisplay(item)}</td>
                    <td className="fin-wrap">{item.docKind === 'EXPENSE' ? (item.categorySummary || item.note || '—') : (item.note || '—')}</td>
                    <td>{item.accountSummary}</td>
                    <td className={`fin-num ${neg ? 'fin-neg' : ''}`}><strong>{item.settledAmount.trim().startsWith('-') ? `-¥${formatMoney(item.settledAmount.trim().slice(1))}` : `¥${formatMoney(item.settledAmount)}`}</strong>{hasDiffTotal && <span className="fin-sub-note">{!applied.paymentMethodId && !applied.accountId && settledNum === 0 ? `挂账 ${formatMoney(item.totalAmount)}` : `总额 ${formatMoney(item.totalAmount)}`}</span>}{hasDiscount && <span className="fin-sub-note">抹零 {formatMoney(item.discountAmount)}</span>}</td>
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
            {tab === 'expenses' && <><span>实付净支出 <strong>¥{formatMoney(pageData.summary.settledAmount)}</strong></span><span>日常费用 <strong>¥{formatMoney(pageData.summary.primaryAmount)}</strong></span><span>往来付款 <strong>¥{formatMoney(pageData.summary.secondaryAmount)}</strong></span></>}
            {tab === 'receipts' && <><span>实收净收款 <strong className="fin-pos">¥{formatMoney(pageData.summary.settledAmount)}</strong></span><span>往来回款 <strong>¥{formatMoney(pageData.summary.primaryAmount)}</strong></span><span>其他收入 <strong>¥{formatMoney(pageData.summary.secondaryAmount)}</strong></span></>}
            {tab === 'transfers' && <span>本期转账总额 <strong>¥{formatMoney(pageData.summary.totalAmount)}</strong></span>}
          </div>
          <Pagination page={pageData.page} size={pageData.pageSize} total={pageData.total} busy={loading} unit="张" pageSizes={[20, 50, 100]} selectLabel="每页单据数" change={setPage} sizeChange={next => { setPageSize(next as 20 | 50 | 100); setPage(1); }} />
        </div>
      )}

      {confirmVoid && (
        <div className="fin-modal-backdrop" onClick={() => !saving && setConfirmVoid(null)}>
          <div className="fin-modal" onClick={e => e.stopPropagation()}>
            <div className="fin-modal-head"><h3>删除这张单据吗？</h3></div>
            <div className="fin-modal-body"><p>删除后将立即撤回单据 <strong>{confirmVoid.number}</strong> 对账户余额、往来欠款和利润表的影响。</p></div>
            <div className="fin-modal-foot"><button type="button" className="btn" disabled={saving} onClick={() => setConfirmVoid(null)}>取消</button><button type="button" className="btn primary" style={{ background: 'var(--ca-critical)', borderColor: 'var(--ca-critical)' }} disabled={saving} onClick={() => void executeVoid()}>确认删除</button></div>
          </div>
        </div>
      )}
    </section>
  );
}

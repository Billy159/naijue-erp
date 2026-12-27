import { useReactivation } from '../../app/use-reactivation.ts';
import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import type { FinanceDocumentDetail, FinanceDocumentListItem, FinanceDocumentListPage, FinanceReferencesResult } from '../../../../../../packages/application/src/finance-ports.ts';
import type { FinanceScopeKind } from '../../../../../../packages/domain/src/finance.ts';
import { DOC_KIND_LABELS, createFinanceHttpClient, formatMoney, formatSignedYuan, isDefiniteFinanceWriteFailure, todayIso } from '../../../finance/client.ts';
import type { V2RegisteredPageProps } from '../../app/registry.ts';
import { UiAlertBar, UiButton, UiCellLink, UiDataTable, UiDateRange, UiEmpty, UiFilterField, UiFilterInput, UiFilterRegion, UiListPage, UiModal, UiPageHeader, UiPagination, UiStatusTag, type UiDataColumn, type UiFilterChoice } from '../../ui/index.ts';
import { buildBookkeepingDraftPayload, clearPendingDocKey, copyEditorAsNew, detailToEditor, editorDirtySnapshot, formatPlainMoneyExact, getOrCreatePendingDocKey, makeBlankEditor, nextDraftKey, parseExactMoneyMinor, resolveBookkeepingQueryKinds, scopeDisplay, transitionBookkeepingCreateKind, type BookkeepingDocKind, type BookkeepingEditorState, type BookkeepingRouteState, type BookkeepingTab } from './finance-v2-core.ts';
import { FinanceSingleFilterSelect, FinanceTabs, buildAccountFilterChoices, buildFinanceScopeFilterChoices, buildPaymentMethodChoices, dispatchFinanceError, exportFinanceXlsx, makeFinanceRequestKey, navigateV2Hash, useAbortableRef, useExportGuard, useFinanceNotice } from './finance-v2-shared.tsx';
import { FinanceBookkeepingDrawerV2 } from './FinanceBookkeepingDrawerV2.tsx';

const EXPENSE_SUB_CHOICES: readonly UiFilterChoice[] = [
  { value: 'PRIMARY', label: '费用单' },
  { value: 'SECONDARY', label: '付款单' },
];
const RECEIPT_SUB_CHOICES: readonly UiFilterChoice[] = [
  { value: 'PRIMARY', label: '收款单' },
  { value: 'SECONDARY', label: '收入单' },
];

export function FinanceBookkeepingPageV2({ active, session, principal, initialRoute, registerLeaveGuard, onRouteChange }: V2RegisteredPageProps<BookkeepingRouteState>) {
  const client = useMemo(() => createFinanceHttpClient(session.http), [session.http]);
  const accountScope = principal.accountId;
  const { notice, showNotice, clearNotice } = useFinanceNotice();
  const filterIdPrefix = useId();
  const [tab, setTab] = useState<BookkeepingTab>(initialRoute.tab);
  const tabRef = useRef<BookkeepingTab>(tab); tabRef.current = tab;
  const [refs, setRefs] = useState<FinanceReferencesResult | null>(null);

  const [loading, setLoading] = useState(true), [error, setError] = useState<string | null>(null);
  const [draftSubFilter, setDraftSubFilter] = useState<'ALL' | 'PRIMARY' | 'SECONDARY'>('ALL');
  const [requestedSub, setSubFilter] = useState<'ALL' | 'PRIMARY' | 'SECONDARY'>('ALL');
  const [scopeFilter, setScopeFilter] = useState(''), [dateFrom, setDateFrom] = useState(''), [dateTo, setDateTo] = useState('');
  const [paymentMethodId, setPaymentMethodId] = useState(''), [accountId, setAccountId] = useState(''), [search, setSearch] = useState('');
  const [resetEpoch, setResetEpoch] = useState(0);
  const [page, setPage] = useState(1), [pageSize, setPageSize] = useState<20 | 50 | 100>(50);
  const [requested, setRequested] = useState({ scopeFilter: '', dateFrom: '', dateTo: '', paymentMethodId: '', accountId: '', search: '' });
  const [editor, setEditor] = useState<BookkeepingEditorState | null>(null), [baselineSnap, setBaselineSnap] = useState<string | null>(null);
  const originalDetailRef = useRef<FinanceDocumentDetail | null>(null);
  const [drawerErr, setDrawerErr] = useState<string | null>(null), [saving, setSaving] = useState(false);
  const [uncertainAction, setUncertainAction] = useState<'SAVE_AND_APPROVE' | 'SAVE_DRAFT' | null>(null);
  const [confirmVoid, setConfirmVoid] = useState<BookkeepingEditorState | null>(null), [discardConfirm, setDiscardConfirm] = useState<{ readonly run: () => void } | null>(null);
  const openReqSeqRef = useRef(0), listReqSeqRef = useRef(0), writeLockRef = useRef(false), tableScrollRef = useRef<HTMLDivElement>(null);
  const listAbort = useAbortableRef(), openAbort = useAbortableRef(), refsAbort = useAbortableRef();
  const drawerSavedScrollRef = useRef<number | null>(null);

  const isDirty = Boolean(editor && editor.mode !== 'VIEW' && baselineSnap !== null && editorDirtySnapshot(editor) !== baselineSnap);
  const isDirtyRef = useRef(false), isLockedRef = useRef(false);
  isDirtyRef.current = isDirty; isLockedRef.current = saving || uncertainAction !== null;

  const setEditorWithBaseline = useCallback((next: BookkeepingEditorState | null) => {
    setEditor(next); setBaselineSnap(next ? editorDirtySnapshot(next) : null);
  }, []);
  const closeEditorClean = useCallback((targetTab: BookkeepingTab) => {
    openAbort.abort();
    ++openReqSeqRef.current; originalDetailRef.current = null; setDrawerErr(null); setEditorWithBaseline(null);
    onRouteChange({ tab: targetTab, docId: null, createKind: null });
    const savedTop = drawerSavedScrollRef.current; drawerSavedScrollRef.current = null;
    if (savedTop !== null && typeof requestAnimationFrame === 'function') requestAnimationFrame(() => { if (tableScrollRef.current) tableScrollRef.current.scrollTop = savedTop; });
  }, [openAbort, onRouteChange, setEditorWithBaseline]);

  useEffect(() => {
    if (!registerLeaveGuard) return;
    registerLeaveGuard(() => {
      if (isLockedRef.current) return { canLeave: false, blockedTitle: '上次提交结果待确认', blockedReason: '系统正在保存或尚未确认刚才的记账结果，请先在当前抽屉完成「重试保存」或手动放弃，避免重复记账。' };
      if (isDirtyRef.current) return { canLeave: false, forceDiscard: () => { ++openReqSeqRef.current; originalDetailRef.current = null; setDrawerErr(null); setDiscardConfirm(null); setEditorWithBaseline(null); } };
      return { canLeave: true };
    });
    return () => registerLeaveGuard(() => ({ canLeave: true }));
  }, [registerLeaveGuard, setEditorWithBaseline]);

  const handleErr = useCallback((err: unknown, target: 'page' | 'drawer' = 'page') => {
    dispatchFinanceError(err, session.onAccessFailure, target === 'drawer' ? setDrawerErr : setError, target === 'drawer' ? '操作失败，请稍后重试' : '请求失败，请稍后重试');
  }, [session]);
  const { exporting, runExport } = useExportGuard(handleErr);

  const loadRefs = useCallback(async () => {
    const ctrl = refsAbort.next();
    try { const r = await client.readReferences(ctrl.signal); if (!ctrl.signal.aborted) setRefs(r); return r; }
    catch (err) { if (!ctrl.signal.aborted) handleErr(err); return null; }
  }, [client, handleErr, refsAbort]);
  const queryKinds = useMemo(() => resolveBookkeepingQueryKinds(tab, requestedSub), [tab, requestedSub]);
  const scopeParams = useMemo((): { scopeKind: FinanceScopeKind | null; hallId: string | null } => {
    if (tab !== 'expenses' || requestedSub === 'SECONDARY' || !requested.scopeFilter) return { scopeKind: null, hallId: null };
    if (requested.scopeFilter === 'HQ') return { scopeKind: 'HQ', hallId: null };
    return requested.scopeFilter.startsWith('HALL:') ? { scopeKind: 'HALL', hallId: requested.scopeFilter.slice(5) } : { scopeKind: null, hallId: null };
  }, [tab, requestedSub, requested.scopeFilter]);

  const [result, setResult] = useState({ data: null as FinanceDocumentListPage | null, applied: requested, subFilter: requestedSub, queryKinds, scopeParams });
  const { data: pageData, applied, subFilter } = result;
  const loadList = useCallback(async () => {
    const ctrl = listAbort.next();
    const reqSeq = ++listReqSeqRef.current; setLoading(true); setError(null);
    try {
      const data = await client.listDocuments({
        docKinds: queryKinds, status: 'ALL',
        dateFrom: requested.dateFrom || null, dateTo: requested.dateTo || null,
        paymentMethodId: requested.accountId ? null : (requested.paymentMethodId || null),
        accountId: requested.accountId || null,
        scopeKind: scopeParams.scopeKind, hallId: scopeParams.hallId,
        search: requested.search, page, pageSize,
      }, ctrl.signal);
      if (reqSeq === listReqSeqRef.current && !ctrl.signal.aborted) {
        const currentPage = data.page ?? page;
        const sizeNow = data.pageSize || pageSize;
        if (data.items.length === 0 && data.total > 0 && currentPage > 1 && sizeNow > 0) {
          const safePage = Math.max(1, Math.ceil(data.total / sizeNow));
          if (safePage < currentPage) {
            setPage(safePage);
            return;
          }
        }
        setResult({ data, applied: requested, subFilter: requestedSub, queryKinds, scopeParams });
      }
    } catch (err) { if (reqSeq === listReqSeqRef.current && !ctrl.signal.aborted) handleErr(err); }
    finally { if (reqSeq === listReqSeqRef.current) setLoading(false); }
  }, [client, queryKinds, requested, scopeParams, page, pageSize, handleErr, listAbort]);
  const latestLoadListRef = useRef(loadList); latestLoadListRef.current = loadList;

  useEffect(() => {
    const ctrl = openAbort.next();
    const reqSeq = ++openReqSeqRef.current;
    const syncTabReset = (nextTab: BookkeepingTab) => {
      if (nextTab !== tabRef.current) {
        listAbort.abort();
        ++listReqSeqRef.current; setTab(nextTab); resetSubFilter(); setScopeFilter('');
        setRequested(prev => ({ ...prev, scopeFilter: '' })); setPage(1); setResult(prev => ({ ...prev, data: null }));
      }
    };
    void (async () => {
      const loadedRefs = await loadRefs();
      if (reqSeq !== openReqSeqRef.current || ctrl.signal.aborted || writeLockRef.current) return;
      if (initialRoute.docId) {
        try {
          const detail = await client.getDocumentDetail(initialRoute.docId, ctrl.signal);
          if (reqSeq !== openReqSeqRef.current || ctrl.signal.aborted || writeLockRef.current) return;
          if (detail.docKind === 'PARTY_ADJUST') navigateV2Hash('#finance/reconciliation');
          else {
            const nextT: BookkeepingTab = detail.docKind === 'ACCOUNT_TRANSFER' ? 'transfers' : (detail.docKind === 'RECEIPT' || detail.docKind === 'OTHER_INCOME') ? 'receipts' : 'expenses';
            syncTabReset(nextT); originalDetailRef.current = detail; setDrawerErr(null); setEditorWithBaseline(detailToEditor(detail));
          }
        } catch (err) { if (reqSeq === openReqSeqRef.current && !ctrl.signal.aborted && !writeLockRef.current) handleErr(err); }
      } else if (initialRoute.createKind) {
        syncTabReset(initialRoute.tab); originalDetailRef.current = null; setDrawerErr(null); setEditorWithBaseline(makeBlankEditor(initialRoute.createKind, loadedRefs));
      } else {
        syncTabReset(initialRoute.tab); originalDetailRef.current = null; setDrawerErr(null); setEditorWithBaseline(null);
      }
    })();
    return () => ctrl.abort();
  }, [initialRoute, loadRefs, client, handleErr, setEditorWithBaseline, openAbort, listAbort]);
  useReactivation(active, () => void loadList());
  useEffect(() => { void loadList(); return () => listAbort.abort(); }, [loadList, listAbort]);

  const guardDirtyAction = (action: () => void) => { if (saving || uncertainAction !== null || writeLockRef.current) return; if (isDirty) { setDiscardConfirm({ run: action }); return; } action(); };
  const switchTab = (nextTab: BookkeepingTab) => guardDirtyAction(() => {
    if (nextTab === tab) { if (subFilter !== 'ALL') { resetSubFilter(); setPage(1); } else if (page !== 1) setPage(1); setError(null); return; }
    openAbort.abort(); listAbort.abort();
    ++openReqSeqRef.current; ++listReqSeqRef.current; originalDetailRef.current = null; setEditorWithBaseline(null);
    setTab(nextTab); resetSubFilter(); setScopeFilter(''); setRequested(prev => ({ ...prev, scopeFilter: '' })); setPage(1); setResult(prev => ({ ...prev, data: null })); setError(null);
    if (tableScrollRef.current) tableScrollRef.current.scrollTop = 0;
    onRouteChange({ tab: nextTab, docId: null, createKind: null });
  });
  const openCreateDrawer = (kind: BookkeepingDocKind) => guardDirtyAction(() => {
    drawerSavedScrollRef.current = tableScrollRef.current?.scrollTop ?? null;
    openAbort.abort();
    ++openReqSeqRef.current; originalDetailRef.current = null; setDrawerErr(null); setEditorWithBaseline(makeBlankEditor(kind, refs));
    const targetTab: BookkeepingTab = kind === 'ACCOUNT_TRANSFER' ? 'transfers' : (kind === 'RECEIPT' || kind === 'OTHER_INCOME') ? 'receipts' : 'expenses';
    onRouteChange({ tab: targetTab, docId: null, createKind: kind });
  });
  const handleSwitchCreateKind = useCallback((nextKind: 'EXPENSE' | 'PAYMENT' | 'RECEIPT' | 'OTHER_INCOME') => {
    if (!editor || editor.mode !== 'CREATE' || editor.docKind === nextKind) return;
    const nextEd = transitionBookkeepingCreateKind(editor, nextKind, refs);
    if (!isDirty) setEditorWithBaseline(nextEd); else setEditor(nextEd);
    onRouteChange({ tab: (nextKind === 'RECEIPT' || nextKind === 'OTHER_INCOME') ? 'receipts' : 'expenses', docId: null, createKind: nextKind });
  }, [editor, isDirty, refs, setEditorWithBaseline, onRouteChange]);
  const openDocument = async (item: FinanceDocumentListItem) => {
    if (saving || uncertainAction !== null || writeLockRef.current) return;
    drawerSavedScrollRef.current = tableScrollRef.current?.scrollTop ?? null;
    const ctrl = openAbort.next();
    const reqSeq = ++openReqSeqRef.current; setError(null); setDrawerErr(null);
    try {
      const detail = await client.getDocumentDetail(item.id, ctrl.signal);
      if (reqSeq !== openReqSeqRef.current || ctrl.signal.aborted || writeLockRef.current) return;
      originalDetailRef.current = detail; setEditorWithBaseline(detailToEditor(detail)); onRouteChange({ tab, docId: item.id, createKind: null });
    } catch (err) { if (reqSeq === openReqSeqRef.current && !ctrl.signal.aborted && !writeLockRef.current) handleErr(err); }
  };

  const exportList = () => {
    if (!pageData) return;
    return runExport(async () => {
      const maxRows = 10_000;
      const res = await client.listDocuments({
        docKinds: result.queryKinds, status: 'ALL', dateFrom: applied.dateFrom || null, dateTo: applied.dateTo || null,
        paymentMethodId: applied.accountId ? null : (applied.paymentMethodId || null), accountId: applied.accountId || null,
        scopeKind: result.scopeParams.scopeKind, hallId: result.scopeParams.hallId, search: applied.search, page: 1, pageSize: 0,
      });
      if (res.total > maxRows) showNotice(`当前筛选共 ${res.total} 条，已导出前 ${maxRows} 条；建议缩小日期范围分批导出`);
      const statusText = (s: FinanceDocumentListItem['status']) => (s === 'DRAFT' ? '草稿' : s === 'VOID' ? '已删除' : '已入账');
      const rows: string[][] = tab === 'transfers'
        ? [['日期', '单据编号', '状态', '转出账户', '转入账户', '转账金额', '备注'], ...res.items.map(i => [i.businessDate, i.number, statusText(i.status), i.fromAccountName ?? '', i.toAccountName ?? '', i.totalAmount, i.note ?? ''])]
        : [['日期', '单据编号', '状态', '类型', '归属/往来单位', tab === 'expenses' ? '费用项目' : '收入项目', '备注', tab === 'expenses' ? '付款账户' : '收款账户', tab === 'expenses' ? '实付金额' : '实收金额', '单据总额', '抹零'], ...res.items.map(i => [i.businessDate, i.number, statusText(i.status), DOC_KIND_LABELS[i.docKind], scopeDisplay(i), i.categorySummary, i.note ?? '', i.accountSummary, i.settledAmount, i.totalAmount, i.discountAmount])];
      const title = tab === 'expenses' ? '支出单据列表' : tab === 'receipts' ? '收入单据列表' : '账户转账列表';
      await exportFinanceXlsx(rows, title, `${title}_${todayIso()}.xlsx`);
    });
  };

  const submitEditor = async (action: 'SAVE_AND_APPROVE' | 'SAVE_DRAFT', keepNext = false) => {
    if (!editor || editor.mode === 'VIEW' || saving) return;
    setDrawerErr(null);
    const built = buildBookkeepingDraftPayload(editor, refs);
    if (!built.ok) { setDrawerErr(built.message); return; }
    const keySlot = `DOC:${editor.id ?? 'new'}:${editorDirtySnapshot(editor)}`;
    const requestKey = getOrCreatePendingDocKey(accountScope, keySlot, makeFinanceRequestKey);
    ++openReqSeqRef.current; writeLockRef.current = true; setSaving(true);
    let settled = false;
    try {
      const res = await client.executeDocumentCommand({ action, requestKey, id: editor.id, expectedVersion: editor.version, values: built.values });
      clearPendingDocKey(accountScope, keySlot); setUncertainAction(null); settled = true;
      showNotice(action === 'SAVE_DRAFT' ? `已暂存草稿 ${res.number}` : `已保存 ${res.number}`);
      const targetTab: BookkeepingTab = editor.docKind === 'ACCOUNT_TRANSFER' ? 'transfers' : (editor.docKind === 'RECEIPT' || editor.docKind === 'OTHER_INCOME') ? 'receipts' : 'expenses';
      const switchedTab = targetTab !== tab;
      const subMismatch = !switchedTab && ((subFilter === 'PRIMARY' && (editor.docKind === 'PAYMENT' || editor.docKind === 'OTHER_INCOME')) || (subFilter === 'SECONDARY' && (editor.docKind === 'EXPENSE' || editor.docKind === 'RECEIPT')));
      const scopeMismatch = !switchedTab && editor.docKind === 'PAYMENT' && Boolean(applied.scopeFilter);
      if (switchedTab) { ++listReqSeqRef.current; setTab(targetTab); resetSubFilter(); setScopeFilter(''); setRequested(prev => ({ ...prev, scopeFilter: '' })); setPage(1); setResult(prev => ({ ...prev, data: null })); }
      else if (subMismatch || scopeMismatch) { ++listReqSeqRef.current; if (subMismatch) resetSubFilter(); if (scopeMismatch) { setScopeFilter(''); setRequested(prev => ({ ...prev, scopeFilter: '' })); } setPage(1); }
      if (keepNext && action === 'SAVE_AND_APPROVE') {
        const blank = makeBlankEditor(editor.docKind, refs), preservedAcc = refs?.accounts.find(a => a.id === built.preservedAccId && a.enabled) ?? null;
        const nextEd: BookkeepingEditorState = editor.docKind === 'ACCOUNT_TRANSFER' ? { ...blank, businessDate: editor.businessDate, toAccountId: editor.toAccountId, toPaymentMethodId: editor.toPaymentMethodId ?? null }
          : (editor.docKind === 'EXPENSE' || editor.docKind === 'OTHER_INCOME') ? { ...blank, businessDate: editor.businessDate, scopeMode: editor.scopeMode, hallId: editor.hallId, unpaidCredit: editor.unpaidCredit, partyKey: editor.unpaidCredit ? editor.partyKey : '', lines: built.preservedLineCats.length > 0 ? built.preservedLineCats.map(categoryId => ({ key: nextDraftKey(), categoryId, amount: '', purpose: '' })) : blank.lines, settlements: [{ key: nextDraftKey(), paymentAccountId: preservedAcc?.id ?? blank.settlements[0]?.paymentAccountId ?? '', paymentMethodId: preservedAcc?.paymentMethodId ?? blank.settlements[0]?.paymentMethodId ?? null, amount: '' }] }
          : { ...blank, businessDate: editor.businessDate, settlements: [{ key: nextDraftKey(), paymentAccountId: preservedAcc?.id ?? blank.settlements[0]?.paymentAccountId ?? '', paymentMethodId: preservedAcc?.paymentMethodId ?? blank.settlements[0]?.paymentMethodId ?? null, amount: '' }] };
        setEditorWithBaseline(nextEd); onRouteChange({ tab: targetTab, docId: null, createKind: editor.docKind });
      } else closeEditorClean(targetTab);
      await loadRefs();
      if (!switchedTab && !subMismatch && !scopeMismatch) await latestLoadListRef.current();
    } catch (err) {
      if (isDefiniteFinanceWriteFailure(err)) { clearPendingDocKey(accountScope, keySlot); setUncertainAction(null); settled = true; }
      else setUncertainAction(prev => prev ?? action);
      handleErr(err, 'drawer');
    } finally { setSaving(false); if (settled) writeLockRef.current = false; }
  };

  const executeVoid = async () => {
    if (!confirmVoid || saving) return;
    const { id, version, number } = confirmVoid;
    if (!id || !version) { setConfirmVoid(null); return; }
    ++openReqSeqRef.current; writeLockRef.current = true; setSaving(true); setDrawerErr(null);
    try {
      await client.executeDocumentCommand({ action: 'VOID', requestKey: makeFinanceRequestKey(), id, expectedVersion: version });
      showNotice(`已删除单据 ${number ?? ''}`); setConfirmVoid(null); closeEditorClean(tab); await loadRefs(); await latestLoadListRef.current();
    } catch (err) { setConfirmVoid(null); handleErr(err, 'drawer'); } finally { writeLockRef.current = false; setSaving(false); }
  };

  const filterScopeChoices = useMemo(() => buildFinanceScopeFilterChoices(refs?.halls ?? [], principal.hallId), [refs, principal.hallId]);
  const filterMethodChoices = useMemo<readonly UiFilterChoice[]>(() => buildPaymentMethodChoices(refs, { includeDisabled: true }).map(m => ({ value: m.value, label: m.label, ...(m.search ? { search: m.search } : {}) })), [refs]);
  const filterAccountChoices = useMemo(() => buildAccountFilterChoices(refs, { paymentMethodId: paymentMethodId || null, includeDisabled: true }), [refs, paymentMethodId]);

  function resetSubFilter() { setSubFilter('ALL'); setDraftSubFilter('ALL'); }
  const filtersChanged = draftSubFilter !== subFilter || scopeFilter !== applied.scopeFilter || dateFrom !== applied.dateFrom
    || dateTo !== applied.dateTo || paymentMethodId !== applied.paymentMethodId || accountId !== applied.accountId || search.trim() !== applied.search;
  const handleQuery = () => { setSubFilter(draftSubFilter); setRequested({ scopeFilter, dateFrom, dateTo, paymentMethodId, accountId, search: search.trim() }); setPage(1); if (tableScrollRef.current) tableScrollRef.current.scrollTop = 0; };
  const handleReset = () => { resetSubFilter(); setScopeFilter(''); setDateFrom(''); setDateTo(''); setPaymentMethodId(''); setAccountId(''); setSearch(''); setResetEpoch(e => e + 1); setRequested({ scopeFilter: '', dateFrom: '', dateTo: '', paymentMethodId: '', accountId: '', search: '' }); setPage(1); if (tableScrollRef.current) tableScrollRef.current.scrollTop = 0; };
  const hasFilter = Boolean(subFilter !== 'ALL' || applied.scopeFilter || applied.dateFrom || applied.dateTo || applied.paymentMethodId || applied.accountId || applied.search);
  const lockDisabled = saving || uncertainAction !== null;

  const columns = useMemo<readonly UiDataColumn<FinanceDocumentListItem>[]>(() => {
    if (tab === 'transfers') return [
      { key: 'date', header: '日期', className: 'nj-tabular', render: i => i.businessDate },
      { key: 'number', header: '单据编号', className: 'nj-tabular', render: i => <UiCellLink variant="number" disabled={saving} onClick={() => void openDocument(i)}>{i.number}</UiCellLink> },
      { key: 'from', header: '转出账户', render: i => i.fromAccountName ?? '—' },
      { key: 'to', header: '转入账户', render: i => i.toAccountName ?? '—' },
      { key: 'amount', header: '转账金额', headerClassName: 'fin-v2-num', className: 'fin-v2-num', render: i => <strong className="fin-v2-strong">{formatPlainMoneyExact(i.totalAmount)}</strong> },
      { key: 'note', header: '备注', className: 'fin-v2-ellipsis fin-v2-muted', cellTitle: i => i.note ?? undefined, render: i => i.note || '—' },
      { key: 'actions', header: '操作', headerClassName: 'nj-sticky-action-th', className: 'nj-sticky-action-td', render: i => <UiCellLink disabled={saving} onClick={() => void openDocument(i)}>查看</UiCellLink> },
    ];
    const isReceipts = tab === 'receipts';
    return [
      { key: 'date', header: '日期', className: 'nj-tabular', render: i => i.businessDate },
      { key: 'number', header: '单据编号', className: 'nj-tabular', render: i => <><UiCellLink variant="number" disabled={saving} onClick={() => void openDocument(i)}>{i.number}</UiCellLink>{i.status === 'DRAFT' ? <UiStatusTag tone="warning" label="草稿" className="fin-v2-status-inline" /> : null}</> },
      { key: 'kind', header: '类型', render: i => <UiStatusTag className="fin-v2-status-compact" tone={isReceipts ? (i.docKind === 'RECEIPT' ? 'success' : 'info') : (i.docKind === 'EXPENSE' ? 'info' : 'warning')} label={DOC_KIND_LABELS[i.docKind]} /> },
      { key: 'scope', header: isReceipts ? '往来单位 / 归属' : '归属 / 往来单位', className: 'fin-v2-bk-scope', cellTitle: i => scopeDisplay(i), render: i => scopeDisplay(i) },
      { key: 'category', header: isReceipts ? '收入项目' : '费用项目', className: 'fin-v2-bk-cat', cellTitle: i => ((isReceipts ? i.docKind === 'OTHER_INCOME' : i.docKind === 'EXPENSE') ? i.categorySummary || undefined : undefined), render: i => ((isReceipts ? i.docKind === 'OTHER_INCOME' : i.docKind === 'EXPENSE') && i.categorySummary ? i.categorySummary : <span className="fin-v2-muted">—</span>) },
      { key: 'note', header: '备注', className: 'fin-v2-bk-note', cellTitle: i => i.note ?? undefined, render: i => i.note || <span className="fin-v2-muted">—</span> },
      { key: 'account', header: isReceipts ? '收款账户' : '付款账户', className: 'fin-v2-bk-acc', cellTitle: i => i.accountSummary || undefined, render: i => i.accountSummary || <span className="fin-v2-muted">—</span> },
      { key: 'amount', header: isReceipts ? '实收金额' : '实付金额', headerClassName: 'fin-v2-num', className: 'fin-v2-num', render: i => {
        const sm = parseExactMoneyMinor(i.settledAmount) ?? 0n, tm = parseExactMoneyMinor(i.totalAmount) ?? 0n, dm = parseExactMoneyMinor(i.discountAmount) ?? 0n;
        return <><strong className={sm < 0n ? 'fin-v2-neg' : isReceipts ? 'fin-v2-pos' : 'fin-v2-strong'}>{formatPlainMoneyExact(i.settledAmount)}</strong>{sm !== tm ? <span className="fin-v2-inline-meta">{!isReceipts && !applied.accountId && !applied.paymentMethodId && sm === 0n ? `挂账 ${formatMoney(i.totalAmount)}` : `总额 ${formatMoney(i.totalAmount)}`}</span> : null}{dm > 0n ? <span className="fin-v2-inline-meta">抹零 {formatMoney(i.discountAmount)}</span> : null}</>;
      } },
      { key: 'actions', header: '操作', headerClassName: 'nj-sticky-action-th', className: 'nj-sticky-action-td', render: i => <UiCellLink disabled={saving} onClick={() => void openDocument(i)}>查看</UiCellLink> },
    ];
  }, [tab, saving, applied.accountId, applied.paymentMethodId]);

  const summaryNode = pageData ? (
    <span className="fin-v2-totals">
      {tab === 'expenses' ? <><span>实付净支出 <strong>{formatSignedYuan(pageData.summary.settledAmount)}</strong></span><span>费用单 <strong>{formatSignedYuan(pageData.summary.primaryAmount)}</strong></span><span>付款单 <strong>{formatSignedYuan(pageData.summary.secondaryAmount)}</strong></span></>
        : tab === 'receipts' ? <><span>实收净收入 <strong className="fin-v2-pos">{formatSignedYuan(pageData.summary.settledAmount)}</strong></span><span>收款单 <strong>{formatSignedYuan(pageData.summary.primaryAmount)}</strong></span><span>收入单 <strong>{formatSignedYuan(pageData.summary.secondaryAmount)}</strong></span></>
        : <span>转账合计 <strong>{formatSignedYuan(pageData.summary.totalAmount)}</strong></span>}
    </span>
  ) : null;

  return (
    <UiListPage className="fin-v2-page fin-v2-header-compact-actions">
      <UiPageHeader
        className="fin-v2-header-tabbed"
        title="财务记账"
        actions={(
          <>
            <UiButton disabled={lockDisabled || loading || exporting || !pageData} loading={exporting} onClick={() => void exportList()}>{exporting ? '导出中…' : '导出 Excel'}</UiButton>
            <UiButton disabled={lockDisabled} onClick={() => openCreateDrawer('ACCOUNT_TRANSFER')}>+ 转账</UiButton>
            <UiButton disabled={lockDisabled} onClick={() => openCreateDrawer(tab === 'receipts' && subFilter === 'SECONDARY' ? 'OTHER_INCOME' : 'RECEIPT')}>+ 收入</UiButton>
            <UiButton type="primary" disabled={lockDisabled} onClick={() => openCreateDrawer(tab === 'expenses' && subFilter === 'SECONDARY' ? 'PAYMENT' : 'EXPENSE')}>+ 支出</UiButton>
          </>
        )}
      />
      <FinanceTabs activeKey={tab} disabled={lockDisabled} onChange={k => switchTab(k as BookkeepingTab)} items={[{ key: 'expenses', label: '支出', count: pageData?.tabCounts.expense ?? 0 }, { key: 'receipts', label: '收入', count: pageData?.tabCounts.receipt ?? 0 }, { key: 'transfers', label: '账户转账', count: pageData?.tabCounts.transfer ?? 0 }]} />
      <UiFilterRegion className="fin-v2-filter-region" aria-label="财务记账筛选">
        <div className="fin-v2-filter-row">
          {tab === 'expenses' ? (
            <UiFilterField label="单据类型" htmlFor={`${filterIdPrefix}-sub`} className="fin-v2-filter-select-xs">
              <FinanceSingleFilterSelect id={`${filterIdPrefix}-sub`} label="单据类型" choices={EXPENSE_SUB_CHOICES} value={draftSubFilter === 'ALL' ? '' : draftSubFilter} placeholder="全部类型" allLabel="全部类型" resetEpoch={resetEpoch} onChange={v => { const next = (v || 'ALL') as 'ALL' | 'PRIMARY' | 'SECONDARY'; setDraftSubFilter(next); if (next === 'SECONDARY') setScopeFilter(''); }} />
            </UiFilterField>
          ) : tab === 'receipts' ? (
            <UiFilterField label="单据类型" htmlFor={`${filterIdPrefix}-sub`} className="fin-v2-filter-select-xs">
              <FinanceSingleFilterSelect id={`${filterIdPrefix}-sub`} label="单据类型" choices={RECEIPT_SUB_CHOICES} value={draftSubFilter === 'ALL' ? '' : draftSubFilter} placeholder="全部类型" allLabel="全部类型" resetEpoch={resetEpoch} onChange={v => { setDraftSubFilter((v || 'ALL') as typeof draftSubFilter); }} />
            </UiFilterField>
          ) : null}
          {tab === 'expenses' && draftSubFilter !== 'SECONDARY' ? (
            <UiFilterField label="费用归属" htmlFor={`${filterIdPrefix}-scope`} className="fin-v2-filter-select-sm">
              <FinanceSingleFilterSelect id={`${filterIdPrefix}-scope`} label="费用归属" choices={filterScopeChoices} value={scopeFilter} placeholder="全部归属" allLabel="全部归属" searchPlaceholder="总部 / 门店 / 城市" resetEpoch={resetEpoch} onChange={setScopeFilter} />
            </UiFilterField>
          ) : null}
          <UiFilterField label="单据日期" htmlFor={`${filterIdPrefix}-date`} className="fin-v2-filter-date"><UiDateRange id={`${filterIdPrefix}-date`} label="单据日期" start={dateFrom} end={dateTo} onChange={(s, e) => { setDateFrom(s); setDateTo(e); }} /></UiFilterField>
          <UiFilterField label={tab === 'receipts' ? '收款方式' : '付款方式'} htmlFor={`${filterIdPrefix}-method`} className="fin-v2-filter-select-xs">
            <FinanceSingleFilterSelect id={`${filterIdPrefix}-method`} label={tab === 'receipts' ? '收款方式' : '付款方式'} choices={filterMethodChoices} value={paymentMethodId} placeholder="全部方式" allLabel="全部方式" resetEpoch={resetEpoch} onChange={nextM => { const curAcc = refs?.accounts.find(a => a.id === accountId), keepAcc = nextM && curAcc && curAcc.paymentMethodId === nextM ? accountId : ''; setPaymentMethodId(nextM); setAccountId(keepAcc); }} />
          </UiFilterField>
          <UiFilterField label="资金账户" htmlFor={`${filterIdPrefix}-acc`} className="fin-v2-filter-select-md">
            <FinanceSingleFilterSelect id={`${filterIdPrefix}-acc`} label="资金账户" choices={filterAccountChoices} value={accountId} placeholder="全部资金账户" allLabel="全部资金账户" searchPlaceholder="搜索账户名或尾号" resetEpoch={resetEpoch} onChange={nextA => { const acc = nextA ? refs?.accounts.find(a => a.id === nextA) : undefined, nextM = acc ? acc.paymentMethodId : paymentMethodId; setPaymentMethodId(nextM); setAccountId(nextA); }} />
          </UiFilterField>
          <UiFilterField label="关键词" htmlFor={`${filterIdPrefix}-search`} className="fin-v2-filter-grow"><UiFilterInput id={`${filterIdPrefix}-search`} value={search} onChange={setSearch} placeholder={tab === 'transfers' ? '搜索单号或备注…' : '单号 / 往来单位 / 项目 / 备注'} aria-label="搜索单据" /></UiFilterField>
          {filtersChanged ? <span role="status" className="fin-v2-muted">筛选条件已修改，点击「查询」更新列表</span> : null}
          <div className="fin-v2-filter-actions"><UiButton type="primary" onClick={handleQuery}>查询</UiButton><UiButton onClick={handleReset}>重置</UiButton></div>
        </div>
        {notice ? <UiAlertBar tone="success" label="操作完成" onClose={clearNotice}>{notice}</UiAlertBar> : null}
        {error ? <UiAlertBar tone="danger" label="读取失败" actions={<UiButton type="text" onClick={() => void loadList()}>重试</UiButton>}>{error}</UiAlertBar> : null}
      </UiFilterRegion>
      <UiDataTable<FinanceDocumentListItem> className="fin-v2-table fin-v2-table--bk" scrollRef={tableScrollRef} ariaLabel="财务记账单据列表" rows={pageData?.items ?? []} columns={columns} rowKey={item => item.id} loading={loading && !pageData} onRowClick={item => void openDocument(item)} empty={<UiEmpty message={error ? '财务单据尚未读取' : '暂无符合条件的单据'} actions={hasFilter ? <UiButton onClick={handleReset}>重置筛选</UiButton> : undefined} />} />
      <UiPagination className="fin-v2-footer" total={pageData?.total ?? 0} current={pageData?.page ?? page} pageSize={pageData?.pageSize || pageSize} pageSizes={[20, 50, 100]} unit="张" pageSizeAriaLabel="每页单据数" summary={summaryNode} onPageChange={next => { if (!loading) { setRequested(applied); setSubFilter(subFilter); setPage(next); if (tableScrollRef.current) tableScrollRef.current.scrollTop = 0; } }} onPageSizeChange={next => { if (!loading) { setRequested(applied); setSubFilter(subFilter); setPageSize(next as 20 | 50 | 100); setPage(1); if (tableScrollRef.current) tableScrollRef.current.scrollTop = 0; } }} />
      {editor ? (
        <FinanceBookkeepingDrawerV2
          editor={editor} originalDetail={originalDetailRef.current} refs={refs} currentHallId={principal.hallId} dirty={isDirty} drawerErr={drawerErr} saving={saving} uncertainAction={uncertainAction} setEditor={setEditor}
          onSwitchCreateKind={handleSwitchCreateKind}
          onClearError={() => setDrawerErr(null)} onRequestClose={() => guardDirtyAction(() => closeEditorClean(tab))}
          onEnterEdit={() => { setDrawerErr(null); const next: BookkeepingEditorState = { ...editor, mode: 'EDIT' }; setEditorWithBaseline(next); }}
          onCancelEdit={() => guardDirtyAction(() => { setDrawerErr(null); if (originalDetailRef.current) setEditorWithBaseline(detailToEditor(originalDetailRef.current)); else closeEditorClean(tab); })}
          onCopyAsNew={() => { if (lockDisabled) return; ++openReqSeqRef.current; originalDetailRef.current = null; setDrawerErr(null); const copied = copyEditorAsNew(editor, refs); setEditorWithBaseline(copied); onRouteChange({ tab, docId: null, createKind: copied.docKind }); }}
          onSubmit={(act, keepNext) => void submitEditor(act, keepNext)}
          onRequestVoid={target => { ++openReqSeqRef.current; setConfirmVoid(target); }}
          onAbandonUncertain={() => { clearPendingDocKey(accountScope, `DOC:${editor.id ?? 'new'}:${editorDirtySnapshot(editor)}`); writeLockRef.current = false; setUncertainAction(null); closeEditorClean(tab); void loadRefs(); void loadList(); }}
        />
      ) : null}
      <UiModal visible={confirmVoid !== null} unmountOnExit title="确认删除这张单据吗？" width={420} onCancel={() => { if (!saving) setConfirmVoid(null); }} footer={<><UiButton disabled={saving} onClick={() => setConfirmVoid(null)}>取消</UiButton><UiButton type="primary" status="danger" loading={saving} onClick={() => void executeVoid()}>{saving ? '处理中…' : '确认删除'}</UiButton></>}><p className="fin-v2-modal-copy">删除后将从列表移除单据 <strong>{confirmVoid?.number}</strong>，并立即扣回其对资金账户余额、往来欠款和经营利润表的影响，且不可恢复。</p></UiModal>
      <UiModal visible={discardConfirm !== null} unmountOnExit title="这张财务单据还没保存" width={420} onCancel={() => setDiscardConfirm(null)} footer={<><UiButton onClick={() => setDiscardConfirm(null)}>继续编辑</UiButton><UiButton type="primary" status="danger" onClick={() => { const fn = discardConfirm?.run; setDiscardConfirm(null); fn?.(); }}>放弃修改</UiButton></>}><p className="fin-v2-modal-copy">刚才填写的内容还没存，直接关闭或切换会丢失，要放弃修改吗？</p></UiModal>
    </UiListPage>
  );
}

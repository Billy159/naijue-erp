import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import { hasAnyStaffRole } from '../../../../../../packages/domain/src/roles.ts';
import type { FinanceDocumentListItem, FinanceDocumentListPage, FinanceReferencesResult, PartyReconciliationReport, PartyReconciliationRow, PartyStatementEntry, PartyStatementReport } from '../../../../../../packages/application/src/finance-ports.ts';
import type { FinancePartyKind } from '../../../../../../packages/domain/src/finance.ts';
import { PARTY_KIND_LABELS, createFinanceHttpClient, formatMoney, formatSignedBalance, isDefiniteFinanceWriteFailure, todayIso } from '../../../finance/client.ts';
import type { V2RegisteredPageProps } from '../../app/registry.ts';
import { UiAlertBar, UiButton, UiCellLink, UiDataTable, UiDateRange, UiEmpty, UiFilterField, UiFilterInput, UiFilterRegion, UiListPage, UiModal, UiPageHeader, UiPagination, UiSelect, UiStatusTag, UiSwitch, type UiDataColumn, type UiFilterChoice } from '../../ui/index.ts';
import { buildDebtFinalDirection, classifyDebtDisplay, clearPendingDebtKey, formatDebtExportAmount, formatExactMoney, formatExactQuantity, formatPlainMoneyExact, formatSignedExactPlain, getOrCreatePendingDebtKey, isDebtPayableDirection, isZeroDecimal, negateDecimal, parseExactInt, parseExactMoneyMinor, resolveCrossModuleHash, toMinorBig, type ReconciliationRouteState } from './finance-v2-core.ts';
import { FinanceKpiStrip, FinanceSingleFilterSelect, FinanceTabs, buildPartyChoices, dispatchFinanceError, exportFinanceXlsx, makeFinanceRequestKey, navigateV2Hash, useAbortableRef, useExportGuard, useFinanceNotice, type FinanceKpiCardItem } from './finance-v2-shared.tsx';
import { FinanceDebtDrawerV2, type DebtEditingTarget } from './FinanceDebtDrawerV2.tsx';

const STATEMENT_LABELS: Readonly<Record<PartyStatementEntry['sourceKind'], string>> = { OPENING: '期初余额', PURCHASE: '进货单', SALES: '销货单', PAYMENT: '付款单', RECEIPT: '收款单', EXPENSE: '挂账费用', PARTY_ADJUST: '登记欠账' };
const PARTY_KIND_FILTER_CHOICES: readonly UiFilterChoice[] = [{ value: 'SUPPLIER', label: '供应商' }, { value: 'CUSTOMER', label: '客户' }];
const DEBT_SIDE_FILTER_CHOICES: readonly UiFilterChoice[] = [{ value: 'RECEIVABLE', label: '应收' }, { value: 'PAYABLE', label: '应付' }];

interface SelectedPartyTarget { readonly partyKind: FinancePartyKind; readonly partyId: string; readonly code: string; readonly name: string; readonly isRetail?: boolean | undefined; }
type StatementDisplayRow =
  | { readonly kind: 'opening'; readonly key: 'OPENING'; readonly openMinor: bigint; readonly dateLabel: string }
  | { readonly kind: 'entry'; readonly key: string; readonly rowIndex: number; readonly entry: PartyStatementEntry }
  | { readonly kind: 'total'; readonly key: 'TOTAL'; readonly totalEntries: number; readonly qtyTotal: string | null; readonly dueTotal: bigint; readonly paidTotal: bigint; readonly discTotal: bigint; readonly totalChangeMinor: bigint; readonly closeMinor: bigint };

export function FinanceReconciliationPageV2({ session, principal, initialRoute, registerLeaveGuard, onRouteChange }: V2RegisteredPageProps<ReconciliationRouteState>) {
  const client = useMemo(() => createFinanceHttpClient(session.http), [session.http]);
  const accountScope = principal.accountId;
  const canViewPurchase = hasAnyStaffRole(principal, 'ADMIN', 'WAREHOUSE'), filterIdPrefix = useId();
  const { notice, showNotice, clearNotice } = useFinanceNotice();

  const [rcTab, setRcTab] = useState<'summary' | 'debts'>(initialRoute.tab), [partyKind, setPartyKind] = useState<FinancePartyKind | 'ALL'>('ALL'), [dateFrom, setDateFrom] = useState(''), [dateTo, setDateTo] = useState(''), [summarySearch, setSummarySearch] = useState(''), [onlyNonZero, setOnlyNonZero] = useState(true), [applied, setApplied] = useState({ dateFrom: '', dateTo: '', search: '' });
  const [resetEpoch, setResetEpoch] = useState(0);
  const [summaryPage, setSummaryPage] = useState(1), [summaryPageSize, setSummaryPageSize] = useState<50 | 100 | 200>(50), [report, setReport] = useState<PartyReconciliationReport | null>(null), [refs, setRefs] = useState<FinanceReferencesResult | null>(null), [loading, setLoading] = useState(true), [error, setError] = useState<string | null>(null);
  const [selectedParty, setSelectedParty] = useState<SelectedPartyTarget | null>(null), selectedPartyRef = useRef<SelectedPartyTarget | null>(null), [hideCashSettled, setHideCashSettled] = useState(false), [stmtPage, setStmtPage] = useState(1), [stmtPageSize, setStmtPageSize] = useState<50 | 100 | 200>(200), [statement, setStatement] = useState<PartyStatementReport | null>(null), [stmtLoading, setStmtLoading] = useState(false);
  const stmtReqSeqRef = useRef(0), loadReqSeqRef = useRef(0), lastStmtQueryRef = useRef<{ dateFrom: string; dateTo: string; hideCashSettled: boolean; page: number; pageSize: 50 | 100 | 200 } | null>(null);
  const [debtSideFilter, setDebtSideFilter] = useState<'ALL' | 'RECEIVABLE' | 'PAYABLE'>('ALL'), [debtFilterPartyKey, setDebtFilterPartyKey] = useState(''), [debtDateFrom, setDebtDateFrom] = useState(''), [debtDateTo, setDebtDateTo] = useState(''), [debtSearch, setDebtSearch] = useState(''), [debtApplied, setDebtApplied] = useState({ partyKey: '', dateFrom: '', dateTo: '', search: '' });
  const [debtPage, setDebtPage] = useState(1), [debtPageSize, setDebtPageSize] = useState<20 | 50 | 100>(50), [debtPageData, setDebtPageData] = useState<FinanceDocumentListPage | null>(null), [debtListLoading, setDebtListLoading] = useState(false), debtListReqSeqRef = useRef(0);
  const [debtDrawerOpen, setDebtDrawerOpen] = useState(false), [debtDrawerErr, setDebtDrawerErr] = useState<string | null>(null), [debtViewOnly, setDebtViewOnly] = useState(false), [debtCopiedFrom, setDebtCopiedFrom] = useState<string | null>(null), [debtCopyWarning, setDebtCopyWarning] = useState<string | null>(null), [debtCopySeq, setDebtCopySeq] = useState(0);
  const [debtEditing, setDebtEditing] = useState<DebtEditingTarget | null>(null), [debtPartyKey, setDebtPartyKey] = useState(''), [debtDate, setDebtDate] = useState(todayIso), [debtSide, setDebtSide] = useState<'RECEIVABLE' | 'PAYABLE' | null>(null), [debtAmount, setDebtAmount] = useState(''), [debtNote, setDebtNote] = useState(''), [debtIncludeInProfit, setDebtIncludeInProfit] = useState(false);
  const [debtBaselineSnap, setDebtBaselineSnap] = useState<string | null>(null), [debtBusy, setDebtBusy] = useState(false), [uncertainDebt, setUncertainDebt] = useState(false), [confirmVoidDebt, setConfirmVoidDebt] = useState<{ readonly id: string; readonly version: number; readonly number: string } | null>(null), [discardConfirm, setDiscardConfirm] = useState<{ readonly run: () => void } | null>(null);
  const activeDebtSlotRef = useRef<string | null>(null), debtOpenReqSeqRef = useRef(0), debtWriteLockRef = useRef(false);
  const loadAbort = useAbortableRef(), debtListAbort = useAbortableRef(), stmtAbort = useAbortableRef(), debtOpenAbort = useAbortableRef();
  const summaryScrollRef = useRef<HTMLDivElement>(null), debtScrollRef = useRef<HTMLDivElement>(null), stmtScrollRef = useRef<HTMLDivElement>(null);
  const refsRef = useRef<FinanceReferencesResult | null>(null); refsRef.current = refs;
  const onRouteChangeRef = useRef(onRouteChange); onRouteChangeRef.current = onRouteChange;
  const rcTabRef = useRef(rcTab); rcTabRef.current = rcTab;
  const userToggledHideCashRef = useRef(false), pendingRetailSyncKeyRef = useRef<string | null>(null);

  const debtSnapNow = JSON.stringify({ partyKey: debtPartyKey, date: debtDate, side: debtSide, amount: debtAmount, note: debtNote, includeInProfit: debtIncludeInProfit });
  const isDebtDirty = Boolean(debtDrawerOpen && !debtViewOnly && debtBaselineSnap !== null && debtSnapNow !== debtBaselineSnap);
  const debtLocked = debtBusy || uncertainDebt;
  const isDebtDirtyRef = useRef(false), debtLockedRef = useRef(false);
  isDebtDirtyRef.current = isDebtDirty; debtLockedRef.current = debtLocked;

  const closeDebtDrawerClean = useCallback(() => {
    debtOpenAbort.abort();
    ++debtOpenReqSeqRef.current; setConfirmVoidDebt(null); setDebtViewOnly(false); setDebtCopiedFrom(null); setDebtCopyWarning(null); setDebtSide(null); setDebtBaselineSnap(null); setDebtDrawerOpen(false);
  }, [debtOpenAbort]);

  useEffect(() => {
    if (!registerLeaveGuard) return;
    registerLeaveGuard(() => {
      if (debtLockedRef.current) return { canLeave: false, blockedTitle: '欠账单提交结果待确认', blockedReason: '系统正在保存或尚未确认刚才的欠账单结果，请先在当前抽屉完成「重试保存」或手动放弃，避免重复记账。' };
      if (isDebtDirtyRef.current) return { canLeave: false, forceDiscard: () => { setDiscardConfirm(null); closeDebtDrawerClean(); } };
      return { canLeave: true };
    });
    return () => registerLeaveGuard(() => ({ canLeave: true }));
  }, [registerLeaveGuard, closeDebtDrawerClean]);

  const guardDebtDirty = (action: () => void) => { if (debtWriteLockRef.current || debtBusy || uncertainDebt) return; if (isDebtDirty) { setDiscardConfirm({ run: action }); return; } action(); };
  const handleErr = useCallback((err: unknown, target: 'page' | 'drawer' = 'page') => {
    dispatchFinanceError(err, session.onAccessFailure, target === 'drawer' ? setDebtDrawerErr : setError, target === 'drawer' ? '保存欠账单失败，请稍后重试' : '加载往来对账失败');
  }, [session]);
  const { exporting, runExport } = useExportGuard(handleErr);

  const load = useCallback(async () => {
    const ctrl = loadAbort.next();
    const reqSeq = ++loadReqSeqRef.current; setLoading(true); setError(null);
    try {
      const [rep, rf] = await Promise.all([
        client.queryPartyReconciliation({ partyKind, search: applied.search, dateFrom: applied.dateFrom || null, dateTo: applied.dateTo || null, onlyNonZero }, ctrl.signal),
        client.readReferences(ctrl.signal),
      ]);
      if (reqSeq === loadReqSeqRef.current && !ctrl.signal.aborted) { setReport(rep); setRefs(rf); setSummaryPage(1); }
    } catch (err) { if (reqSeq === loadReqSeqRef.current && !ctrl.signal.aborted) handleErr(err); } finally { if (reqSeq === loadReqSeqRef.current) setLoading(false); }
  }, [client, partyKind, applied, onlyNonZero, handleErr, loadAbort]);
  const latestLoadRef = useRef(load); latestLoadRef.current = load;
  useEffect(() => { void load(); return () => loadAbort.abort(); }, [load, loadAbort]);

  const loadDebtList = useCallback(async () => {
    const ctrl = debtListAbort.next();
    const reqSeq = ++debtListReqSeqRef.current; setDebtListLoading(true); setError(null);
    try {
      let pk: FinancePartyKind | null = null, pid: string | null = null;
      if (debtApplied.partyKey.includes(':')) { const parts = debtApplied.partyKey.split(':'); pk = parts[0] as FinancePartyKind; pid = parts[1] ?? null; }
      const res = await client.listDocuments({ docKind: 'PARTY_ADJUST', status: 'APPROVED', adjustSign: debtSideFilter, partyKind: pk, partyId: pid, dateFrom: debtApplied.dateFrom || null, dateTo: debtApplied.dateTo || null, search: debtApplied.search, page: debtPage, pageSize: debtPageSize }, ctrl.signal);
      if (reqSeq === debtListReqSeqRef.current && !ctrl.signal.aborted) {
        const currentPage = res.page ?? debtPage;
        const sizeNow = res.pageSize || debtPageSize;
        if (res.items.length === 0 && res.total > 0 && currentPage > 1 && sizeNow > 0) {
          const safePage = Math.max(1, Math.ceil(res.total / sizeNow));
          if (safePage < currentPage) {
            setDebtPage(safePage);
            return;
          }
        }
        setDebtPageData(res);
      }
    } catch (err) { if (reqSeq === debtListReqSeqRef.current && !ctrl.signal.aborted) handleErr(err); } finally { if (reqSeq === debtListReqSeqRef.current) setDebtListLoading(false); }
  }, [client, debtSideFilter, debtApplied, debtPage, debtPageSize, handleErr, debtListAbort]);
  const latestLoadDebtListRef = useRef(loadDebtList); latestLoadDebtListRef.current = loadDebtList;
  useEffect(() => {
    if (rcTab === 'debts' && !selectedParty) { void loadDebtList(); return () => debtListAbort.abort(); }
    debtListAbort.abort();
    return undefined;
  }, [rcTab, selectedParty, loadDebtList, debtListAbort]);

  const loadStatement = useCallback(async (target: SelectedPartyTarget, opts?: { dateFrom?: string; dateTo?: string; hideCashSettled?: boolean; page?: number; pageSize?: 50 | 100 | 200 }) => {
    const ctrl = stmtAbort.next();
    const reqSeq = ++stmtReqSeqRef.current;
    const reqDateFrom = opts?.dateFrom ?? lastStmtQueryRef.current?.dateFrom ?? applied.dateFrom, reqDateTo = opts?.dateTo ?? lastStmtQueryRef.current?.dateTo ?? applied.dateTo;
    const reqHide = opts?.hideCashSettled ?? lastStmtQueryRef.current?.hideCashSettled ?? hideCashSettled, reqPage = opts?.page ?? stmtPage, reqPageSize = opts?.pageSize ?? stmtPageSize;
    lastStmtQueryRef.current = { dateFrom: reqDateFrom, dateTo: reqDateTo, hideCashSettled: reqHide, page: reqPage, pageSize: reqPageSize };
    const isCurrent = () => selectedPartyRef.current?.partyKind === target.partyKind && selectedPartyRef.current?.partyId === target.partyId;
    setStmtLoading(true); setError(null);
    try {
      const res = await client.queryPartyStatement({ partyKind: target.partyKind, partyId: target.partyId, dateFrom: reqDateFrom || null, dateTo: reqDateTo || null, hideCashSettled: reqHide, page: reqPage, pageSize: reqPageSize }, ctrl.signal);
      if (reqSeq === stmtReqSeqRef.current && !ctrl.signal.aborted && isCurrent()) {
        const total = res.totalEntries ?? res.entries.length;
        const currentPage = res.page ?? reqPage;
        const sizeNow = (res.pageSize ?? reqPageSize) as 50 | 100 | 200;
        if (res.entries.length === 0 && total > 0 && currentPage > 1 && sizeNow > 0) {
          const safePage = Math.max(1, Math.ceil(total / sizeNow));
          if (safePage < currentPage) {
            void latestLoadStatementRef.current(target, { dateFrom: reqDateFrom, dateTo: reqDateTo, hideCashSettled: reqHide, page: safePage, pageSize: sizeNow });
            return;
          }
        }
        setStatement(res); setStmtPage(currentPage); setStmtPageSize(sizeNow); setHideCashSettled(reqHide);
        setApplied(prev => (prev.dateFrom === reqDateFrom && prev.dateTo === reqDateTo ? prev : { ...prev, dateFrom: reqDateFrom, dateTo: reqDateTo }));
      }
    } catch (err) {
      if (reqSeq === stmtReqSeqRef.current && !ctrl.signal.aborted && isCurrent()) { lastStmtQueryRef.current = { dateFrom: applied.dateFrom, dateTo: applied.dateTo, hideCashSettled, page: stmtPage, pageSize: stmtPageSize }; handleErr(err); }
    } finally { if (reqSeq === stmtReqSeqRef.current) setStmtLoading(false); }
  }, [client, applied.dateFrom, applied.dateTo, hideCashSettled, stmtPage, stmtPageSize, handleErr, stmtAbort]);
  const latestLoadStatementRef = useRef(loadStatement); latestLoadStatementRef.current = loadStatement;

  const openPartyLedger = useCallback((target: SelectedPartyTarget, pushRoute = true) => {
    stmtAbort.abort();
    const dh = Boolean(target.isRetail);
    selectedPartyRef.current = target; lastStmtQueryRef.current = null; userToggledHideCashRef.current = false;
    pendingRetailSyncKeyRef.current = target.isRetail === undefined ? `${target.partyKind}:${target.partyId}` : null;
    setSelectedParty(target); setHideCashSettled(dh); setStmtPage(1); setStatement(null);
    if (stmtScrollRef.current) stmtScrollRef.current.scrollTop = 0;
    if (pushRoute) onRouteChangeRef.current({ tab: 'summary', partyKind: target.partyKind, partyId: target.partyId });
    void latestLoadStatementRef.current(target, { hideCashSettled: dh, page: 1 });
  }, [stmtAbort]);
  const exitPartyLedger = useCallback((pushRoute = true) => {
    stmtAbort.abort();
    ++stmtReqSeqRef.current; selectedPartyRef.current = null; lastStmtQueryRef.current = null; pendingRetailSyncKeyRef.current = null;
    setSelectedParty(null); setStatement(null);
    if (pushRoute) onRouteChangeRef.current({ tab: rcTabRef.current, partyKind: null, partyId: null });
  }, [stmtAbort]);

  useEffect(() => {
    if (initialRoute.partyKind && initialRoute.partyId) {
      const cur = selectedPartyRef.current;
      if (cur && cur.partyKind === initialRoute.partyKind && cur.partyId === initialRoute.partyId) return;
      const found = refsRef.current?.parties.find(pt => pt.kind === initialRoute.partyKind && pt.id === initialRoute.partyId);
      openPartyLedger({ partyKind: initialRoute.partyKind, partyId: initialRoute.partyId, code: found?.code ?? '', name: found?.name ?? '往来单位', isRetail: found?.isRetail }, false);
    } else {
      if (selectedPartyRef.current) exitPartyLedger(false);
      setRcTab(initialRoute.tab);
    }
  }, [initialRoute, openPartyLedger, exitPartyLedger]);

  useEffect(() => {
    const pendingKey = pendingRetailSyncKeyRef.current;
    if (!refs || !pendingKey || userToggledHideCashRef.current) return;
    const cur = selectedPartyRef.current;
    if (!cur || `${cur.partyKind}:${cur.partyId}` !== pendingKey) { pendingRetailSyncKeyRef.current = null; return; }
    const found = refs.parties.find(pt => pt.kind === cur.partyKind && pt.id === cur.partyId);
    pendingRetailSyncKeyRef.current = null;
    if (!found) return;
    const enriched: SelectedPartyTarget = { partyKind: found.kind, partyId: found.id, code: found.code, name: found.name, isRetail: found.isRetail };
    selectedPartyRef.current = enriched; setSelectedParty(enriched);
    if (found.isRetail && !lastStmtQueryRef.current?.hideCashSettled) {
      setHideCashSettled(true);
      void latestLoadStatementRef.current(enriched, { hideCashSettled: true, page: 1 });
    }
  }, [refs]);

  const partyChoices = useMemo(() => buildPartyChoices(refs, { kindFilter: partyKind, includeDisabled: true, sortByBalanceDesc: true }), [refs, partyKind]);
  const allPartyChoices = useMemo(() => buildPartyChoices(refs, { alwaysIncludeKey: debtEditing?.origPartyKey }), [refs, debtEditing?.origPartyKey]);
  const debtPartyFilterChoices = useMemo<readonly UiFilterChoice[]>(() => allPartyChoices.map(c => ({ value: c.value, label: c.label, ...(c.badge ? { badge: c.badge } : {}), ...(c.meta ? { meta: c.meta } : {}), ...(c.search ? { search: c.search } : {}) })), [allPartyChoices]);

  const handleSelectPartyKey = (key: string) => {
    if (!key) { if (selectedPartyRef.current) exitPartyLedger(); return; }
    const [pk, pid] = key.split(':'), found = refs?.parties.find(pt => pt.kind === pk && pt.id === pid);
    if (found) openPartyLedger({ partyKind: found.kind, partyId: found.id, code: found.code, name: found.name, isRetail: found.isRetail });
  };
  const handleDebtPartyChange = (nextKey: string) => { const nk = nextKey.split(':')[0] || ''; setDebtPartyKey(nextKey); if (!debtPartyKey && !debtEditing && !debtCopiedFrom && !debtSide && nk) setDebtSide(nk === 'SUPPLIER' ? 'PAYABLE' : 'RECEIVABLE'); };
  const openDebtDrawer = (preset?: { kind: FinancePartyKind; id: string } | null) => guardDebtDirty(() => {
    debtOpenAbort.abort();
    ++debtOpenReqSeqRef.current;
    const ip = preset ? `${preset.kind}:${preset.id}` : '', isd: 'RECEIVABLE' | 'PAYABLE' | null = preset ? (preset.kind === 'CUSTOMER' ? 'RECEIVABLE' : 'PAYABLE') : null, idate = todayIso();
    setDebtEditing(null); setDebtViewOnly(false); setDebtCopiedFrom(null); setDebtCopyWarning(null); setDebtDrawerErr(null); setConfirmVoidDebt(null);
    setDebtPartyKey(ip); setDebtSide(isd); setDebtDate(idate); setDebtAmount(''); setDebtNote(''); setDebtIncludeInProfit(false);
    setDebtBaselineSnap(JSON.stringify({ partyKey: ip, date: idate, side: isd, amount: '', note: '', includeInProfit: false })); setDebtCopySeq(s => s + 1); setDebtDrawerOpen(true);
  });
  const openEditDebt = async (docId: string) => {
    if (debtWriteLockRef.current || debtBusy || uncertainDebt) return;
    const ctrl = debtOpenAbort.next();
    const reqSeq = ++debtOpenReqSeqRef.current; setDebtDrawerErr(null); setConfirmVoidDebt(null);
    try {
      const d = await client.getDocumentDetail(docId, ctrl.signal);
      if (reqSeq !== debtOpenReqSeqRef.current || ctrl.signal.aborted || debtWriteLockRef.current) return;
      const origPartyKey = d.partyKind && d.partyId ? `${d.partyKind}:${d.partyId}` : '', origDir = d.adjustDirection ?? 'PAYABLE_UP', amtMinor = toMinorBig(d.totalAmount);
      const origSignedMinor = d.status === 'APPROVED' ? (isDebtPayableDirection(origDir) ? -amtMinor : amtMinor) : 0n;
      const initSide: 'RECEIVABLE' | 'PAYABLE' = isDebtPayableDirection(origDir) ? 'PAYABLE' : 'RECEIVABLE';
      setDebtEditing({ id: d.id, version: d.version, number: d.number, status: d.status, origPartyKey, origDirection: origDir, origSignedMinor, origDate: d.businessDate, origAmount: d.totalAmount, origNote: d.note ?? '', origIncludeInProfit: Boolean(d.includeInProfit) });
      setDebtPartyKey(origPartyKey); setDebtSide(initSide); setDebtDate(d.businessDate); setDebtAmount(d.totalAmount); setDebtNote(d.note ?? ''); setDebtIncludeInProfit(Boolean(d.includeInProfit));
      setDebtCopiedFrom(null); setDebtCopyWarning(null); setDebtViewOnly(true);
      setDebtBaselineSnap(JSON.stringify({ partyKey: origPartyKey, date: d.businessDate, side: initSide, amount: d.totalAmount, note: d.note ?? '', includeInProfit: Boolean(d.includeInProfit) })); setDebtDrawerOpen(true);
    } catch (err) { if (reqSeq === debtOpenReqSeqRef.current && !ctrl.signal.aborted) handleErr(err); }
  };
  const cancelDebtEdit = () => {
    if (!debtEditing || debtLocked) return;
    guardDebtDirty(() => {
      const isd: 'RECEIVABLE' | 'PAYABLE' = isDebtPayableDirection(debtEditing.origDirection) ? 'PAYABLE' : 'RECEIVABLE';
      setDebtDrawerErr(null); setDebtPartyKey(debtEditing.origPartyKey); setDebtSide(isd); setDebtDate(debtEditing.origDate); setDebtAmount(debtEditing.origAmount); setDebtNote(debtEditing.origNote); setDebtIncludeInProfit(debtEditing.origIncludeInProfit); setDebtCopiedFrom(null); setDebtCopyWarning(null); setDebtViewOnly(true);
      setDebtBaselineSnap(JSON.stringify({ partyKey: debtEditing.origPartyKey, date: debtEditing.origDate, side: isd, amount: debtEditing.origAmount, note: debtEditing.origNote, includeInProfit: debtEditing.origIncludeInProfit }));
    });
  };
  const copyDebtAsNew = () => {
    if (debtLocked || !debtEditing) return;
    ++debtOpenReqSeqRef.current;
    const enabled = Boolean(refs?.parties.some(pt => `${pt.kind}:${pt.id}` === debtPartyKey && pt.enabled)), nextParty = enabled ? debtPartyKey : '', nextDate = todayIso();
    setDebtCopiedFrom(debtEditing.number); setDebtCopyWarning(enabled ? null : !refs ? '复制提示：往来单位列表尚未加载，请刷新后重新选择往来单位' : '复制提示：原单往来单位已停用，已自动清空，请重新选择');
    setDebtPartyKey(nextParty); setDebtEditing(null); setDebtViewOnly(false); setDebtDrawerErr(null); setConfirmVoidDebt(null); setDebtIncludeInProfit(false); setDebtDate(nextDate); setDebtAmount('');
    setDebtBaselineSnap(JSON.stringify({ partyKey: nextParty, date: nextDate, side: debtSide, amount: '', note: debtNote, includeInProfit: false })); setDebtCopySeq(s => s + 1);
  };

  const submitDebt = async (keepNext = false) => {
    if (debtBusy || debtViewOnly) return;
    setDebtDrawerErr(null);
    if (!debtPartyKey.includes(':')) { setDebtDrawerErr('请选择往来单位'); return; }
    if (!debtSide) { setDebtDrawerErr('请选择欠账类型（应收或应付）'); return; }
    const matchedParty = refs?.parties.find(pt => `${pt.kind}:${pt.id}` === debtPartyKey) ?? null;
    if (!matchedParty) { setDebtDrawerErr('往来单位尚未加载完成，请刷新后重试'); return; }
    if (!debtEditing && !matchedParty.enabled) { setDebtDrawerErr('所选往来单位已停用，请重新选择'); return; }
    const amtMinor = parseExactMoneyMinor(debtAmount);
    if (amtMinor === null) { setDebtDrawerErr('欠款金额格式无效（最多保留两位小数）'); return; }
    if (amtMinor <= 0n) { setDebtDrawerErr('欠款金额必须大于 0'); return; }
    const formattedAmt = `${amtMinor / 100n}.${String(amtMinor % 100n).padStart(2, '0')}`, [pk, pid] = debtPartyKey.split(':');
    const finalDir = buildDebtFinalDirection({ debtSide, includeInProfit: debtIncludeInProfit, partyKind: pk!, editing: debtEditing });
    const debtSlot = `${debtIncludeInProfit ? 'p1:' : ''}${debtEditing ? `edit:${debtEditing.id}:${debtEditing.version}` : 'create'}|${pk}:${pid}|${finalDir}|${debtDate}|${formattedAmt}|${debtNote.trim()}`;
    activeDebtSlotRef.current = debtSlot;
    const requestKey = getOrCreatePendingDebtKey(accountScope, debtSlot, makeFinanceRequestKey);
    ++debtOpenReqSeqRef.current; debtWriteLockRef.current = true; setDebtBusy(true);
    let settled = false;
    try {
      const res = await client.executeDocumentCommand({ action: 'SAVE_AND_APPROVE', requestKey, id: debtEditing?.id ?? null, expectedVersion: debtEditing?.version ?? null, values: { docKind: 'PARTY_ADJUST', businessDate: debtDate, partyKind: pk as FinancePartyKind, partyId: pid!, adjustDirection: finalDir, scopeKind: null, hallId: null, fromAccountId: null, toAccountId: null, totalAmount: formattedAmt, discountAmount: '0.00', includeInProfit: debtIncludeInProfit, note: debtNote.trim() || null, lines: [], settlements: [] } });
      clearPendingDebtKey(accountScope, debtSlot); activeDebtSlotRef.current = null; setUncertainDebt(false); settled = true;
      showNotice(`已保存欠账单 ${res.number}`);
      const stmtSeqAtCommit = stmtReqSeqRef.current, partyAtCommit = selectedPartyRef.current;
      const sideMismatch = rcTab === 'debts' && debtSideFilter !== 'ALL' && debtSideFilter !== debtSide;
      const partyMismatch = rcTab === 'debts' && Boolean(debtApplied.partyKey) && debtApplied.partyKey !== debtPartyKey;
      const resetDebtPage = rcTab === 'debts' && !debtEditing && debtPage !== 1;
      if (keepNext && !debtEditing) {
        const nextSide: 'RECEIVABLE' | 'PAYABLE' = debtPartyKey.split(':')[0] === 'CUSTOMER' ? 'RECEIVABLE' : 'PAYABLE';
        setDebtAmount(''); setDebtNote(''); setDebtIncludeInProfit(false); setDebtSide(nextSide); setDebtCopiedFrom(null); setDebtCopyWarning(null);
        setDebtBaselineSnap(JSON.stringify({ partyKey: debtPartyKey, date: debtDate, side: nextSide, amount: '', note: '', includeInProfit: false })); setDebtCopySeq(s => s + 1);
      } else closeDebtDrawerClean();
      if (sideMismatch || partyMismatch || resetDebtPage) { if (sideMismatch) setDebtSideFilter('ALL'); if (partyMismatch) { setDebtFilterPartyKey(''); setDebtApplied(prev => ({ ...prev, partyKey: '' })); } setDebtPage(1); }
      await latestLoadRef.current();
      if (partyAtCommit && stmtReqSeqRef.current === stmtSeqAtCommit && selectedPartyRef.current?.partyKind === partyAtCommit.partyKind && selectedPartyRef.current?.partyId === partyAtCommit.partyId) await latestLoadStatementRef.current(partyAtCommit, lastStmtQueryRef.current ?? undefined);
      if (rcTab === 'debts' && !sideMismatch && !partyMismatch && !resetDebtPage) await latestLoadDebtListRef.current();
    } catch (err) {
      if (isDefiniteFinanceWriteFailure(err)) { clearPendingDebtKey(accountScope, debtSlot); activeDebtSlotRef.current = null; setUncertainDebt(false); settled = true; } else setUncertainDebt(true);
      handleErr(err, 'drawer');
    } finally { if (settled) debtWriteLockRef.current = false; setDebtBusy(false); }
  };

  const deleteDebt = async () => {
    const target = confirmVoidDebt; if (!target || debtBusy) return;
    ++debtOpenReqSeqRef.current; debtWriteLockRef.current = true; setDebtBusy(true); setDebtDrawerErr(null);
    try {
      await client.executeDocumentCommand({ action: 'VOID', requestKey: makeFinanceRequestKey(), id: target.id, expectedVersion: target.version });
      showNotice(`已删除欠账单 ${target.number}`);
      const stmtSeqAtCommit = stmtReqSeqRef.current, partyAtCommit = selectedPartyRef.current;
      setConfirmVoidDebt(null); closeDebtDrawerClean(); await latestLoadRef.current();
      if (partyAtCommit && stmtReqSeqRef.current === stmtSeqAtCommit && selectedPartyRef.current?.partyKind === partyAtCommit.partyKind && selectedPartyRef.current?.partyId === partyAtCommit.partyId) await latestLoadStatementRef.current(partyAtCommit, lastStmtQueryRef.current ?? undefined);
      if (rcTab === 'debts') await latestLoadDebtListRef.current();
    } catch (err) { setConfirmVoidDebt(null); handleErr(err, 'drawer'); } finally { debtWriteLockRef.current = false; setDebtBusy(false); }
  };

  const exportSummary = () => report ? runExport(() => exportFinanceXlsx([['类型', '单位编号', '往来单位', '期初余额', '本期净变动', '期末余额（-应付/+应收）'], ...report.rows.map(r => [PARTY_KIND_LABELS[r.partyKind], r.code, r.name, r.openingNetReceivable, r.periodNetDelta, r.closingNetReceivable])], '往来对账汇总', `往来对账汇总_${todayIso()}.xlsx`)) : undefined;
  const exportDebts = () => runExport(async () => {
    let pk: FinancePartyKind | null = null, pid: string | null = null;
    if (debtApplied.partyKey.includes(':')) { const parts = debtApplied.partyKey.split(':'); pk = parts[0] as FinancePartyKind; pid = parts[1] ?? null; }
    const res = await client.listDocuments({ docKind: 'PARTY_ADJUST', status: 'APPROVED', adjustSign: debtSideFilter, partyKind: pk, partyId: pid, dateFrom: debtApplied.dateFrom || null, dateTo: debtApplied.dateTo || null, search: debtApplied.search, page: 1, pageSize: 0 });
    if (res.total > res.items.length) showNotice(`当前筛选共 ${res.total} 笔，已导出前 ${res.items.length} 笔；建议缩小日期范围分批导出`);
    await exportFinanceXlsx([['日期', '单据编号', '类型', '往来单位', '备注', '金额'], ...res.items.map(d => { const info = classifyDebtDisplay(d.adjustDirection); return [d.businessDate, d.number, info.label, d.partyName ? (d.partyKind === 'SUPPLIER' ? `${d.partyName}（供应商）` : d.partyName) : '', d.note ?? '', formatDebtExportAmount(d.totalAmount, info.isReceivable)]; })], '欠账记录', `欠账记录_${todayIso()}.xlsx`);
  });
  const exportStatement = () => selectedParty ? runExport(async () => {
    const full = await client.queryPartyStatement({ partyKind: selectedParty.partyKind, partyId: selectedParty.partyId, dateFrom: applied.dateFrom || null, dateTo: applied.dateTo || null, hideCashSettled, page: 1, pageSize: 0 });
    const isSup = full.partyKind === 'SUPPLIER', openStr = isSup ? negateDecimal(full.openingNetReceivable) : full.openingNetReceivable;
    await exportFinanceXlsx([
      ['序号', '日期', '单据类型', '单据编号', '数量', '归属', '备注', isSup ? '应付' : '应收', isSup ? '已付' : '已收', '抹零', '本笔增减', '余额'],
      ['—', applied.dateFrom || '期初', '期初余额', '', '', '期初结转', '', '', '', '', '—', openStr],
      ...full.entries.map((e, i) => [String(i + 1), e.businessDate, STATEMENT_LABELS[e.sourceKind], e.number, e.quantity ?? '', e.scopeLabel ?? e.summary, e.note ?? '', isZeroDecimal(e.dueDelta) ? '' : (e.dueDelta ?? ''), isZeroDecimal(e.paidDelta) ? '' : (e.paidDelta ?? ''), isZeroDecimal(e.discountAmount) ? '' : e.discountAmount, formatSignedExactPlain(isSup ? -toMinorBig(e.netDelta) : toMinorBig(e.netDelta)), isSup ? negateDecimal(e.runningNetReceivable) : e.runningNetReceivable]),
    ], `${full.partyName}${isSup ? '应付明细账' : '应收明细账'}`, `${full.partyName}_${isSup ? '应付明细账' : '应收明细账'}_${todayIso()}.xlsx`);
  }) : undefined;

  const totalPayableAllMinor = report ? toMinorBig(report.summary.totalSupplierPayable) + toMinorBig(report.summary.totalCustomerPayable) : 0n;
  const totalReceivableAllMinor = report ? toMinorBig(report.summary.totalCustomerReceivable) + toMinorBig(report.summary.totalSupplierReceivable) : 0n;
  const totalSummaryRows = report?.rows.length ?? 0, clampedSummaryPage = Math.min(summaryPage, Math.max(1, Math.ceil(totalSummaryRows / summaryPageSize)));
  const pagedSummaryRows = useMemo(() => (report?.rows ?? []).slice((clampedSummaryPage - 1) * summaryPageSize, clampedSummaryPage * summaryPageSize), [report?.rows, clampedSummaryPage, summaryPageSize]);

  const summaryKpiItems = useMemo<readonly FinanceKpiCardItem[]>(() => {
    const sp = toMinorBig(report?.summary.totalSupplierPayable), cp = toMinorBig(report?.summary.totalCustomerPayable), cr = toMinorBig(report?.summary.totalCustomerReceivable), sr = toMinorBig(report?.summary.totalSupplierReceivable);
    return [
      { key: 'sup-pay', label: '应付供应商', value: sp > 0n ? `-¥${formatMoney(report?.summary.totalSupplierPayable)}` : '¥0.00', sub: '采购货款欠款 · 含上期结存', tone: sp > 0n ? 'neg' : 'default' },
      { key: 'other-pay', label: '其他应付（客户 / 往来）', value: cp > 0n ? `-¥${formatMoney(report?.summary.totalCustomerPayable)}` : '¥0.00', sub: '含理财 / 个人往来及客户预收', tone: cp > 0n ? 'neg' : 'default' },
      { key: 'cus-rec', label: '应收客户 / 往来', value: cr > 0n ? `+¥${formatMoney(report?.summary.totalCustomerReceivable)}` : '¥0.00', sub: '销货挂账、押金及员工代缴', tone: cr > 0n ? 'pos' : 'default' },
      { key: 'sup-rec', label: '应收供应商', value: sr > 0n ? `+¥${formatMoney(report?.summary.totalSupplierReceivable)}` : '¥0.00', sub: '供应商预付、退货或扣款形成', tone: sr > 0n ? 'pos' : 'default' },
    ];
  }, [report]);

  const openPartyFromRow = useCallback((r: PartyReconciliationRow) => {
    const rp = refs?.parties.find(pt => pt.kind === r.partyKind && pt.id === r.partyId);
    openPartyLedger({ partyKind: r.partyKind, partyId: r.partyId, code: r.code, name: r.name, isRetail: rp?.isRetail });
  }, [refs, openPartyLedger]);

  const summaryColumns = useMemo<readonly UiDataColumn<PartyReconciliationRow>[]>(() => [
    { key: 'kind', header: '类型', render: r => <UiStatusTag className="fin-v2-status-compact" tone={r.partyKind === 'SUPPLIER' ? 'warning' : 'success'} label={PARTY_KIND_LABELS[r.partyKind]} /> },
    { key: 'code', header: '单位编号', className: 'nj-tabular fin-v2-muted', render: r => r.code },
    { key: 'name', header: '往来单位', className: 'fin-v2-ellipsis', cellTitle: r => r.name, render: r => <strong className="fin-v2-strong">{r.name}</strong> },
    { key: 'opening', header: '期初余额', headerClassName: 'fin-v2-num', className: 'fin-v2-num', render: r => { const m = toMinorBig(r.openingNetReceivable); return <span className={m < 0n ? 'fin-v2-neg' : m > 0n ? 'fin-v2-pos' : 'fin-v2-muted'}>{formatPlainMoneyExact(r.openingNetReceivable, true)}</span>; } },
    { key: 'delta', header: '本期净变动', headerClassName: 'fin-v2-num', className: 'fin-v2-num', render: r => { const m = toMinorBig(r.periodNetDelta); return <span className={m < 0n ? 'fin-v2-neg' : m > 0n ? 'fin-v2-pos' : 'fin-v2-muted'}>{m === 0n ? '—' : formatPlainMoneyExact(r.periodNetDelta, true)}</span>; } },
    { key: 'closing', header: '期末余额（-应付 / +应收）', headerClassName: 'fin-v2-num', className: 'fin-v2-num', render: r => { const m = toMinorBig(r.closingNetReceivable); return <span className={m < 0n ? 'fin-v2-neg' : m > 0n ? 'fin-v2-pos' : 'fin-v2-muted'}>{m === 0n ? '0.00' : formatPlainMoneyExact(r.closingNetReceivable, true)}</span>; } },
    { key: 'actions', header: '操作', headerClassName: 'nj-sticky-action-th', className: 'nj-sticky-action-td', render: r => <UiCellLink onClick={() => openPartyFromRow(r)}>对账明细</UiCellLink> },
  ], [openPartyFromRow]);

  const debtColumns = useMemo<readonly UiDataColumn<FinanceDocumentListItem>[]>(() => [
    { key: 'date', header: '日期', className: 'nj-tabular', render: d => d.businessDate },
    { key: 'number', header: '单据编号', className: 'nj-tabular', render: d => <UiCellLink variant="number" onClick={() => void openEditDebt(d.id)}>{d.number}</UiCellLink> },
    { key: 'side', header: '类型', render: d => { const info = classifyDebtDisplay(d.adjustDirection); return <UiStatusTag className="fin-v2-status-compact" tone={info.tone} label={info.label} />; } },
    { key: 'party', header: '往来单位', className: 'fin-v2-ellipsis-md', cellTitle: d => (d.partyName ? (d.partyKind === 'SUPPLIER' ? `${d.partyName}（供应商）` : d.partyName) : undefined), render: d => <strong className="fin-v2-strong">{d.partyName ? (d.partyKind === 'SUPPLIER' ? `${d.partyName}（供应商）` : d.partyName) : '—'}</strong> },
    { key: 'note', header: '备注', className: 'fin-v2-ellipsis fin-v2-muted', cellTitle: d => d.note ?? undefined, render: d => d.note || '—' },
    { key: 'amount', header: '金额', headerClassName: 'fin-v2-num', className: 'fin-v2-num', render: d => { const info = classifyDebtDisplay(d.adjustDirection); return <strong className={info.isReceivable ? 'fin-v2-pos' : 'fin-v2-neg'}>{info.isReceivable ? `+${formatMoney(d.totalAmount)}` : `-${formatMoney(d.totalAmount)}`}</strong>; } },
    { key: 'actions', header: '操作', headerClassName: 'nj-sticky-action-th', className: 'nj-sticky-action-td', render: d => <UiCellLink onClick={() => void openEditDebt(d.id)}>查看</UiCellLink> },
  ], []);

  const renderLedgerView = () => {
    if (!selectedParty) return null;
    const isSup = selectedParty.partyKind === 'SUPPLIER';
    const refParty = refs?.parties.find(pt => pt.kind === selectedParty.partyKind && pt.id === selectedParty.partyId);
    const displayName = statement?.partyName || refParty?.name || selectedParty.name;
    const displayCode = statement?.partyCode || refParty?.code || selectedParty.code;
    const openMinor = statement ? (isSup ? -toMinorBig(statement.openingNetReceivable) : toMinorBig(statement.openingNetReceivable)) : 0n;
    const closeMinor = statement ? (isSup ? -toMinorBig(statement.closingNetReceivable) : toMinorBig(statement.closingNetReceivable)) : 0n;
    const dueTotal = toMinorBig(statement?.periodDueTotal), paidTotal = toMinorBig(statement?.periodPaidTotal), discTotal = toMinorBig(statement?.periodDiscountTotal);
    const totalChangeMinor = closeMinor - openMinor, totalEntries = statement?.totalEntries ?? statement?.entries.length ?? 0;
    const closeTag = statement ? formatSignedBalance(statement.closingNetReceivable) : null;
    const displayedPage = statement?.page ?? 1, displayedPageSize = (statement?.pageSize ?? stmtPageSize) as 50 | 100 | 200, rowOffset = (displayedPage - 1) * displayedPageSize;
    const hasCashSettledEntries = Boolean(
      selectedParty.isRetail
      || refParty?.isRetail
      || hideCashSettled
      || statement?.entries.some(e => e.sourceKind !== 'OPENING' && toMinorBig(e.netDelta) === 0n && toMinorBig(e.settledAmount) !== 0n),
    );
    const stmtRows: StatementDisplayRow[] = [];
    if (statement) {
      if (displayedPage === 1) stmtRows.push({ kind: 'opening', key: 'OPENING', openMinor, dateLabel: applied.dateFrom || '期初' });
      statement.entries.forEach((entry, idx) => stmtRows.push({ kind: 'entry', key: `${entry.businessDate}-${entry.number}-${idx}`, rowIndex: rowOffset + idx + 1, entry }));
      if (statement.entries.length > 0 || displayedPage === 1) stmtRows.push({ kind: 'total', key: 'TOTAL', totalEntries, qtyTotal: statement.periodQuantityTotal ?? null, dueTotal, paidTotal, discTotal, totalChangeMinor, closeMinor });
    }
    const renderBal = (val: bigint) => {
      if (val === 0n) return <span className="fin-v2-muted">0.00</span>;
      const isFavorable = isSup ? val < 0n : val > 0n;
      return <span className={isFavorable ? 'fin-v2-pos' : 'fin-v2-neg'}>{formatExactMoney(val)}</span>;
    };
    const renderDelta = (cm: bigint) => {
      if (cm === 0n) return <span className="fin-v2-muted">0.00</span>;
      const isFavorable = isSup ? cm < 0n : cm > 0n;
      return <span className={isFavorable ? 'fin-v2-pos' : 'fin-v2-neg'}>{formatSignedExactPlain(cm)}</span>;
    };
    const stmtColumns: readonly UiDataColumn<StatementDisplayRow>[] = [
      { key: 'seq', header: '序号', headerClassName: 'fin-v2-center', className: 'fin-v2-center nj-tabular fin-v2-muted', render: r => (r.kind === 'opening' ? '—' : r.kind === 'total' ? <strong className="fin-v2-strong">合计</strong> : r.rowIndex) },
      { key: 'date', header: '日期', className: 'nj-tabular', render: r => (r.kind === 'opening' ? r.dateLabel : r.kind === 'total' ? '' : r.entry.businessDate) },
      { key: 'type', header: '单据类型', render: r => (r.kind === 'opening' ? '期初余额' : r.kind === 'total' ? '' : STATEMENT_LABELS[r.entry.sourceKind]) },
      { key: 'number', header: '单据编号', className: 'nj-tabular', render: r => {
        if (r.kind !== 'entry') return '';
        const e = r.entry, canOpen = Boolean(e.documentId && e.hasDetailPage !== false);
        if (canOpen && e.sourceKind === 'PARTY_ADJUST') return <UiCellLink variant="number" onClick={() => void openEditDebt(e.documentId!)}>{e.number}</UiCellLink>;
        if (canOpen && e.sourceKind !== 'OPENING' && e.sourceKind !== 'PARTY_ADJUST') { const h = resolveCrossModuleHash(e.sourceKind, e.documentId, canViewPurchase); if (h) return <UiCellLink variant="number" onClick={() => navigateV2Hash(h)}>{e.number}</UiCellLink>; }
        return <span className="fin-v2-muted">{e.number}</span>;
      } },
      { key: 'qty', header: '数量', headerClassName: 'fin-v2-num', className: 'fin-v2-num', render: r => {
        const raw = r.kind === 'entry' ? r.entry.quantity : r.kind === 'total' ? r.qtyTotal : null;
        const q = parseExactInt(raw);
        if (q === null) return '';
        const txt = formatExactQuantity(raw);
        if (q < 0n) return <span className="fin-v2-neg">{txt}</span>;
        if (q === 0n && r.kind === 'entry') return <span className="fin-v2-muted">0</span>;
        return txt;
      } },
      { key: 'scope', header: '归属', className: 'fin-v2-ellipsis-sm', cellTitle: r => (r.kind === 'entry' ? (r.entry.scopeLabel !== undefined ? r.entry.scopeLabel || '—' : r.entry.summary) : undefined), render: r => (r.kind === 'opening' ? '期初结转' : r.kind === 'total' ? `期间共 ${r.totalEntries} 笔业务` : (r.entry.scopeLabel !== undefined ? r.entry.scopeLabel || '—' : r.entry.summary)) },
      { key: 'note', header: '备注', className: 'fin-v2-wrap', cellTitle: r => (r.kind === 'entry' ? r.entry.note ?? undefined : undefined), render: r => (r.kind === 'opening' ? <span className="fin-v2-muted">—</span> : r.kind === 'total' ? '' : (r.entry.note || <span className="fin-v2-muted">—</span>)) },
      { key: 'due', header: isSup ? '应付' : '应收', headerClassName: 'fin-v2-num', className: 'fin-v2-num', render: r => (r.kind === 'opening' ? '' : r.kind === 'total' ? formatExactMoney(r.dueTotal) : (() => { const m = toMinorBig(r.entry.dueDelta); return m !== 0n ? <span className={m < 0n ? 'fin-v2-neg' : undefined}>{formatExactMoney(m)}</span> : ''; })()) },
      { key: 'paid', header: isSup ? '已付' : '已收', headerClassName: 'fin-v2-num', className: 'fin-v2-num', render: r => {
        if (r.kind === 'opening') return '';
        if (r.kind === 'total') return <>{formatExactMoney(r.paidTotal)}{r.discTotal !== 0n ? <span className="fin-v2-inline-meta">抹零 {formatExactMoney(r.discTotal)}</span> : null}</>;
        const pm = toMinorBig(r.entry.paidDelta), dm = toMinorBig(r.entry.discountAmount);
        return <>{pm !== 0n ? <span className={pm < 0n ? 'fin-v2-neg' : undefined}>{formatExactMoney(pm)}</span> : ''}{dm !== 0n ? <span className="fin-v2-inline-meta">另抹零 {formatExactMoney(dm)}</span> : null}</>;
      } },
      { key: 'change', header: '本笔增减', headerClassName: 'fin-v2-num', className: 'fin-v2-num', render: r => (r.kind === 'opening' ? <span className="fin-v2-muted">—</span> : r.kind === 'total' ? renderDelta(r.totalChangeMinor) : renderDelta(isSup ? -toMinorBig(r.entry.netDelta) : toMinorBig(r.entry.netDelta))) },
      { key: 'balance', header: '余额', headerClassName: 'fin-v2-num', className: 'fin-v2-num', render: r => (r.kind === 'opening' ? renderBal(r.openMinor) : r.kind === 'total' ? renderBal(r.closeMinor) : renderBal(isSup ? -toMinorBig(r.entry.runningNetReceivable) : toMinorBig(r.entry.runningNetReceivable))) },
    ];
    return (
      <>
        <UiPageHeader title={<span className="fin-v2-header-title-wrap"><span>{isSup ? '应付明细账' : '应收明细账'}</span><span className="fin-v2-header-meta"><UiStatusTag className="fin-v2-status-compact" tone={isSup ? 'warning' : 'success'} label={PARTY_KIND_LABELS[selectedParty.partyKind]} /><strong>{displayName}{displayCode ? `（${displayCode}）` : ''}</strong>{closeTag ? <span>期末 <strong className={closeTag.tone === 'payable' ? 'fin-v2-neg' : closeTag.tone === 'receivable' ? 'fin-v2-pos' : 'fin-v2-muted'}>{closeTag.text}</strong></span> : null}</span></span>} actions={<><UiButton disabled={!statement || exporting} loading={exporting} onClick={() => void exportStatement()}>{exporting ? '导出中…' : '导出明细'}</UiButton><UiButton onClick={() => exitPartyLedger()}>← 返回全部汇总</UiButton><UiButton type="primary" onClick={() => openDebtDrawer({ kind: selectedParty.partyKind, id: selectedParty.partyId })}>+ 登记欠账</UiButton></>} />
        <UiFilterRegion className="fin-v2-filter-region" aria-label="往来明细账筛选">
          <div className="fin-v2-filter-row">
            <UiFilterField label="往来单位" htmlFor={`${filterIdPrefix}-stmt-party`} className="fin-v2-filter-select-lg"><UiSelect id={`${filterIdPrefix}-stmt-party`} choices={partyChoices} value={`${selectedParty.partyKind}:${selectedParty.partyId}`} allowClear popupMatchWidth={false} popupMinWidth={360} highlightMatch placeholder="切换往来单位或清空返回汇总" ariaLabel="切换往来单位" onChange={handleSelectPartyKey} /></UiFilterField>
            <UiFilterField label="对账日期" htmlFor={`${filterIdPrefix}-stmt-date`} className="fin-v2-filter-date"><UiDateRange id={`${filterIdPrefix}-stmt-date`} label="对账日期" start={dateFrom} end={dateTo} onChange={(s, e) => { setDateFrom(s); setDateTo(e); }} /></UiFilterField>
            {hasCashSettledEntries ? (
              <div className="fin-v2-filter-switch"><UiSwitch size="small" checked={hideCashSettled} disabled={stmtLoading} onChange={checked => { userToggledHideCashRef.current = true; pendingRetailSyncKeyRef.current = null; if (stmtScrollRef.current) stmtScrollRef.current.scrollTop = 0; void loadStatement(selectedParty, { hideCashSettled: checked, page: 1 }); }} label="只看欠款变动（隐藏现结）" /></div>
            ) : null}
            <div className="fin-v2-filter-actions"><UiButton type="primary" onClick={() => { if (stmtScrollRef.current) stmtScrollRef.current.scrollTop = 0; void loadStatement(selectedParty, { dateFrom, dateTo, page: 1 }); }}>查询</UiButton><UiButton onClick={() => { setDateFrom(''); setDateTo(''); if (stmtScrollRef.current) stmtScrollRef.current.scrollTop = 0; void loadStatement(selectedParty, { dateFrom: '', dateTo: '', page: 1 }); }}>重置</UiButton></div>
          </div>
          {notice ? <UiAlertBar tone="success" label="操作完成" onClose={clearNotice}>{notice}</UiAlertBar> : null}
          {error ? <UiAlertBar tone="danger" label="读取失败" actions={<UiButton type="text" onClick={() => void loadStatement(selectedParty)}>重试</UiButton>}>{error}</UiAlertBar> : null}
        </UiFilterRegion>
        <UiDataTable<StatementDisplayRow> className="fin-v2-table" scrollRef={stmtScrollRef} ariaLabel="往来对账明细表" rows={stmtRows} columns={stmtColumns} rowKey={r => r.key} loading={stmtLoading && !statement} rowClassName={r => (r.kind === 'opening' ? 'fin-v2-row-opening' : r.kind === 'total' ? 'fin-v2-row-total' : undefined)} empty={<UiEmpty message={error ? '对账明细加载失败，请重试' : '本期暂无符合条件的往来明细'} />} />
        <UiPagination className="fin-v2-footer" total={totalEntries} current={displayedPage} pageSize={displayedPageSize} pageSizes={[50, 100, 200]} unit="条" pageSizeAriaLabel="每页明细条数" summary={statement ? <span className="fin-v2-totals-formula">期初 <strong>{formatExactMoney(openMinor)}</strong> + {isSup ? '应付' : '应收'} <strong>{formatExactMoney(dueTotal)}</strong> − {isSup ? '已付' : '已收'} <strong>{formatExactMoney(paidTotal)}</strong>{discTotal !== 0n ? <> − 抹零 <strong>{formatExactMoney(discTotal)}</strong></> : null} = 期末 <strong className={closeMinor === 0n ? '' : (isSup ? closeMinor < 0n : closeMinor > 0n) ? 'fin-v2-pos' : 'fin-v2-neg'}>{formatExactMoney(closeMinor)}</strong></span> : undefined} onPageChange={p => { if (!stmtLoading) { if (stmtScrollRef.current) stmtScrollRef.current.scrollTop = 0; void loadStatement(selectedParty, { page: p }); } }} onPageSizeChange={s => { if (!stmtLoading) { if (stmtScrollRef.current) stmtScrollRef.current.scrollTop = 0; void loadStatement(selectedParty, { page: 1, pageSize: s as 50 | 100 | 200 }); } }} />
      </>
    );
  };

  return (
    <UiListPage className="fin-v2-page">
      {selectedParty ? renderLedgerView() : (
        <>
          <UiPageHeader className="fin-v2-header-tabbed" title="往来对账表" actions={<>{rcTab === 'summary' ? <UiButton disabled={!report || exporting} loading={exporting} onClick={() => void exportSummary()}>{exporting ? '导出中…' : '导出汇总'}</UiButton> : <UiButton disabled={!debtPageData || exporting} loading={exporting} onClick={() => void exportDebts()}>{exporting ? '导出中…' : '导出记录'}</UiButton>}<UiButton type="primary" disabled={debtLocked} onClick={() => openDebtDrawer(null)}>+ 登记欠账</UiButton></>} />
          <FinanceTabs activeKey={rcTab} disabled={debtLocked} onChange={k => guardDebtDirty(() => { const next = k as 'summary' | 'debts'; setRcTab(next); onRouteChange({ tab: next, partyKind: null, partyId: null }); })} items={[{ key: 'summary', label: '往来汇总', count: report?.summary.activePartyCount ?? report?.rows.length ?? 0 }, { key: 'debts', label: '欠账记录', count: debtPageData?.tabCounts.debtAdjust ?? report?.summary.debtAdjustCount ?? 0 }]} />
          {rcTab === 'summary' ? (
            <>
              <UiFilterRegion className="fin-v2-filter-region" aria-label="往来汇总筛选">
                <div className="fin-v2-filter-row">
                  <UiFilterField label="往来类型" htmlFor={`${filterIdPrefix}-party-kind`} className="fin-v2-filter-select-xs">
                    <FinanceSingleFilterSelect id={`${filterIdPrefix}-party-kind`} label="往来类型" choices={PARTY_KIND_FILTER_CHOICES} value={partyKind === 'ALL' ? '' : partyKind} placeholder="全部类型" allLabel="全部类型" resetEpoch={resetEpoch} onChange={v => { setPartyKind((v || 'ALL') as FinancePartyKind | 'ALL'); setSummaryPage(1); if (summaryScrollRef.current) summaryScrollRef.current.scrollTop = 0; }} />
                  </UiFilterField>
                  <UiFilterField label="直达单位明细" htmlFor={`${filterIdPrefix}-jump-party`} className="fin-v2-filter-select-md"><UiSelect id={`${filterIdPrefix}-jump-party`} choices={partyChoices} value="" popupMatchWidth={false} popupMinWidth={360} highlightMatch placeholder="选择单位直达明细" ariaLabel="选择往来单位" onChange={handleSelectPartyKey} /></UiFilterField>
                  <UiFilterField label="对账日期" htmlFor={`${filterIdPrefix}-sum-date`} className="fin-v2-filter-date"><UiDateRange id={`${filterIdPrefix}-sum-date`} label="对账日期" start={dateFrom} end={dateTo} onChange={(s, e) => { setDateFrom(s); setDateTo(e); }} /></UiFilterField>
                  <UiFilterField label="关键词" htmlFor={`${filterIdPrefix}-sum-search`} className="fin-v2-filter-grow"><UiFilterInput id={`${filterIdPrefix}-sum-search`} value={summarySearch} onChange={setSummarySearch} onPressEnter={() => { if (summaryScrollRef.current) summaryScrollRef.current.scrollTop = 0; setApplied({ dateFrom, dateTo, search: summarySearch.trim() }); }} placeholder="搜单位编码或名称" aria-label="搜索往来单位" /></UiFilterField>
                  <div className="fin-v2-filter-switch"><UiSwitch size="small" checked={onlyNonZero} onChange={setOnlyNonZero} label="隐藏已结清" /></div>
                  <div className="fin-v2-filter-actions"><UiButton type="primary" onClick={() => { if (summaryScrollRef.current) summaryScrollRef.current.scrollTop = 0; setApplied({ dateFrom, dateTo, search: summarySearch.trim() }); }}>查询</UiButton><UiButton onClick={() => { setPartyKind('ALL'); setDateFrom(''); setDateTo(''); setSummarySearch(''); setOnlyNonZero(true); setResetEpoch(e => e + 1); setApplied({ dateFrom: '', dateTo: '', search: '' }); if (summaryScrollRef.current) summaryScrollRef.current.scrollTop = 0; }}>重置</UiButton></div>
                </div>
                {notice ? <UiAlertBar tone="success" label="操作完成" onClose={clearNotice}>{notice}</UiAlertBar> : null}
                {error ? <UiAlertBar tone="danger" label="读取失败" actions={<UiButton type="text" onClick={() => void load()}>重试</UiButton>}>{error}</UiAlertBar> : null}
              </UiFilterRegion>
              <FinanceKpiStrip items={summaryKpiItems} columns={4} loading={loading && !report} />
              <UiDataTable<PartyReconciliationRow> className="fin-v2-table" scrollRef={summaryScrollRef} ariaLabel="往来对账汇总表" rows={pagedSummaryRows} columns={summaryColumns} rowKey={r => `${r.partyKind}:${r.partyId}`} loading={loading && !report} onRowClick={openPartyFromRow} empty={<UiEmpty message={error ? '往来对账尚未读取' : '暂无符合条件的往来单位'} />} />
              <UiPagination className="fin-v2-footer" total={totalSummaryRows} current={clampedSummaryPage} pageSize={summaryPageSize} pageSizes={[50, 100, 200]} unit="户" pageSizeAriaLabel="每页单位数" totalLabel={report ? <span>共 <strong>{report.summary.totalPartyCount ?? report.rows.length}</strong> 户（{report.summary.activePartyCount} 户未结清）</span> : undefined} summary={report ? <span className="fin-v2-totals"><span>应付合计 <strong className="fin-v2-neg">{totalPayableAllMinor > 0n ? `-¥${formatExactMoney(totalPayableAllMinor)}` : '¥0.00'}</strong></span><span>应收合计 <strong className="fin-v2-pos">{totalReceivableAllMinor > 0n ? `+¥${formatExactMoney(totalReceivableAllMinor)}` : '¥0.00'}</strong></span></span> : undefined} onPageChange={p => { setSummaryPage(p); if (summaryScrollRef.current) summaryScrollRef.current.scrollTop = 0; }} onPageSizeChange={next => { setSummaryPageSize(next as 50 | 100 | 200); setSummaryPage(1); if (summaryScrollRef.current) summaryScrollRef.current.scrollTop = 0; }} />
            </>
          ) : (
            <>
              <UiFilterRegion className="fin-v2-filter-region" aria-label="欠账记录筛选">
                <div className="fin-v2-filter-row">
                  <UiFilterField label="欠账方向" htmlFor={`${filterIdPrefix}-debt-side`} className="fin-v2-filter-select-xs">
                    <FinanceSingleFilterSelect id={`${filterIdPrefix}-debt-side`} label="欠账方向" choices={DEBT_SIDE_FILTER_CHOICES} value={debtSideFilter === 'ALL' ? '' : debtSideFilter} placeholder="全部方向" allLabel="全部方向" resetEpoch={resetEpoch} onChange={v => { setDebtSideFilter((v || 'ALL') as 'ALL' | 'RECEIVABLE' | 'PAYABLE'); setDebtPage(1); if (debtScrollRef.current) debtScrollRef.current.scrollTop = 0; }} />
                  </UiFilterField>
                  <UiFilterField label="往来单位" htmlFor={`${filterIdPrefix}-debt-party`} className="fin-v2-filter-select-md">
                    <FinanceSingleFilterSelect id={`${filterIdPrefix}-debt-party`} label="往来单位" choices={debtPartyFilterChoices} value={debtFilterPartyKey} placeholder="全部往来单位" allLabel="全部往来单位" searchPlaceholder="搜单位名称或编码" resetEpoch={resetEpoch} onChange={v => { setDebtFilterPartyKey(v); setDebtApplied(prev => ({ ...prev, partyKey: v })); setDebtPage(1); if (debtScrollRef.current) debtScrollRef.current.scrollTop = 0; }} />
                  </UiFilterField>
                  <UiFilterField label="业务日期" htmlFor={`${filterIdPrefix}-debt-date`} className="fin-v2-filter-date"><UiDateRange id={`${filterIdPrefix}-debt-date`} label="业务日期" start={debtDateFrom} end={debtDateTo} onChange={(s, e) => { setDebtDateFrom(s); setDebtDateTo(e); }} /></UiFilterField>
                  <UiFilterField label="关键词" htmlFor={`${filterIdPrefix}-debt-search`} className="fin-v2-filter-grow"><UiFilterInput id={`${filterIdPrefix}-debt-search`} value={debtSearch} onChange={setDebtSearch} onPressEnter={() => { setDebtApplied({ partyKey: debtFilterPartyKey, dateFrom: debtDateFrom, dateTo: debtDateTo, search: debtSearch.trim() }); setDebtPage(1); if (debtScrollRef.current) debtScrollRef.current.scrollTop = 0; }} placeholder="单号 / 往来单位 / 备注" aria-label="搜索欠账记录" /></UiFilterField>
                  <div className="fin-v2-filter-actions"><UiButton type="primary" onClick={() => { setDebtApplied({ partyKey: debtFilterPartyKey, dateFrom: debtDateFrom, dateTo: debtDateTo, search: debtSearch.trim() }); setDebtPage(1); if (debtScrollRef.current) debtScrollRef.current.scrollTop = 0; }}>查询</UiButton><UiButton onClick={() => { setDebtSideFilter('ALL'); setDebtFilterPartyKey(''); setDebtDateFrom(''); setDebtDateTo(''); setDebtSearch(''); setResetEpoch(e => e + 1); setDebtApplied({ partyKey: '', dateFrom: '', dateTo: '', search: '' }); setDebtPage(1); if (debtScrollRef.current) debtScrollRef.current.scrollTop = 0; }}>重置</UiButton></div>
                </div>
                {notice ? <UiAlertBar tone="success" label="操作完成" onClose={clearNotice}>{notice}</UiAlertBar> : null}
                {error ? <UiAlertBar tone="danger" label="读取失败" actions={<UiButton type="text" onClick={() => void loadDebtList()}>重试</UiButton>}>{error}</UiAlertBar> : null}
              </UiFilterRegion>
              <UiDataTable<FinanceDocumentListItem> className="fin-v2-table" scrollRef={debtScrollRef} ariaLabel="欠账记录台账" rows={debtPageData?.items ?? []} columns={debtColumns} rowKey={d => d.id} loading={debtListLoading && !debtPageData} onRowClick={d => void openEditDebt(d.id)} empty={<UiEmpty message={error ? '欠账记录尚未读取' : '暂无符合条件的欠账记录'} />} />
              <UiPagination className="fin-v2-footer" total={debtPageData?.total ?? 0} current={debtPageData?.page ?? debtPage} pageSize={debtPageData?.pageSize || debtPageSize} pageSizes={[20, 50, 100]} unit="笔" pageSizeAriaLabel="每页欠账笔数" summary={debtPageData ? (() => { const arM = toMinorBig(debtPageData.summary.primaryAmount), apM = toMinorBig(debtPageData.summary.secondaryAmount); return <span className="fin-v2-totals"><span>应收 <strong className={arM > 0n ? 'fin-v2-pos' : ''}>{arM > 0n ? `+¥${formatExactMoney(arM)}` : '¥0.00'}</strong></span><span>应付 <strong className={apM > 0n ? 'fin-v2-neg' : ''}>{apM > 0n ? `-¥${formatExactMoney(apM)}` : '¥0.00'}</strong></span></span>; })() : undefined} onPageChange={p => { if (!debtListLoading) { setDebtPage(p); if (debtScrollRef.current) debtScrollRef.current.scrollTop = 0; } }} onPageSizeChange={next => { if (!debtListLoading) { setDebtPageSize(next as 20 | 50 | 100); setDebtPage(1); if (debtScrollRef.current) debtScrollRef.current.scrollTop = 0; } }} />
            </>
          )}
        </>
      )}
      <FinanceDebtDrawerV2 visible={debtDrawerOpen} editing={debtEditing} viewOnly={debtViewOnly} dirty={isDebtDirty} copiedFrom={debtCopiedFrom} copyWarning={debtCopyWarning} copySeq={debtCopySeq} partyKey={debtPartyKey} date={debtDate} side={debtSide} amount={debtAmount} note={debtNote} includeInProfit={debtIncludeInProfit} busy={debtBusy} uncertain={uncertainDebt} error={debtDrawerErr} hasSelectedPartyView={Boolean(selectedParty)} refs={refs} allPartyChoices={allPartyChoices} onPartyChange={handleDebtPartyChange} onDateChange={setDebtDate} onSideChange={setDebtSide} onAmountChange={setDebtAmount} onNoteChange={setDebtNote} onIncludeInProfitChange={setDebtIncludeInProfit} onRequestClose={() => guardDebtDirty(closeDebtDrawerClean)} onEnterEdit={() => { setDebtDrawerErr(null); setDebtViewOnly(false); setDebtBaselineSnap(debtSnapNow); }} onCancelEdit={cancelDebtEdit} onCopyAsNew={copyDebtAsNew} onSubmit={keepNext => void submitDebt(keepNext)} onRequestVoid={target => { ++debtOpenReqSeqRef.current; setConfirmVoidDebt(target); }} onAbandonUncertain={() => { if (activeDebtSlotRef.current) { clearPendingDebtKey(accountScope, activeDebtSlotRef.current); activeDebtSlotRef.current = null; } debtWriteLockRef.current = false; setUncertainDebt(false); setDebtDrawerErr(null); closeDebtDrawerClean(); void latestLoadRef.current(); if (rcTab === 'debts') void latestLoadDebtListRef.current(); if (selectedPartyRef.current) void latestLoadStatementRef.current(selectedPartyRef.current, lastStmtQueryRef.current ?? undefined); }} onJumpPartyLedger={target => { closeDebtDrawerClean(); openPartyLedger(target); }} />
      <UiModal visible={confirmVoidDebt !== null} unmountOnExit title="确认删除这张欠账单吗？" width={420} onCancel={() => { if (!debtBusy) setConfirmVoidDebt(null); }} footer={<><UiButton disabled={debtBusy} onClick={() => setConfirmVoidDebt(null)}>取消</UiButton><UiButton type="primary" status="danger" loading={debtBusy} onClick={() => void deleteDebt()}>{debtBusy ? '处理中…' : '确认删除'}</UiButton></>}><p className="fin-v2-modal-copy">删除后将从列表移除欠账单 <strong>{confirmVoidDebt?.number}</strong>，并立即扣回其对往来余额的影响，且不可恢复。</p></UiModal>
      <UiModal visible={discardConfirm !== null} unmountOnExit title="这张欠账单还没保存" width={420} onCancel={() => setDiscardConfirm(null)} footer={<><UiButton onClick={() => setDiscardConfirm(null)}>继续编辑</UiButton><UiButton type="primary" status="danger" onClick={() => { const fn = discardConfirm?.run; setDiscardConfirm(null); fn?.(); }}>放弃修改</UiButton></>}><p className="fin-v2-modal-copy">刚才填写的欠账内容还没存，直接关闭或切换会丢失，要放弃修改吗？</p></UiModal>
    </UiListPage>
  );
}

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import { Drawer, Dropdown, Input, Menu, Message, Modal, Tag } from '@arco-design/web-react';
import type { V2RegisteredPageProps } from '../../app/registry.ts';
import { parseTimesheetPaste, TIMESHEET_OCR_PROMPT } from '../../../../../../packages/domain/src/warehouse-payroll.ts';
import { UiModal, UiSelect, UiDataTable, UiFilterInput, UiButton, UiCellLink, UiPageHeader, UiSegmented } from '../../ui/index.ts';
import { FinanceMonthPickerV2, FinanceTabs } from './finance-v2-shared.tsx';
import { createPayrollHttpClient, PAYROLL_ENDPOINTS } from '../../../payroll/client.ts';
import { PayrollReadOnlyGrid, PayrollUniverSheet, type PayrollUniverSheetHandle, type SeniorityHintItem } from './PayrollUniverSheet.tsx';
import { PayrollSummaryTabV2, type PayrollSummaryFilterState, type SummaryRes } from './PayrollSummaryTabV2.tsx';
import { PayrollStaffTabV2, type PayrollStaffFilterState, type EmployeeRow } from './PayrollStaffTabV2.tsx';
import { orderedWarehouses } from '../../ui/warehouse-order.ts';
import { inferWarehouseCity, inferWarehouseProvince } from '../../ui/warehouse-region.ts';
import { shiftFormulaRow, type CellMatrix } from './payroll-formula.ts';
import { readPayrollRailSearch, readPayrollStaffFilters, readPayrollSummaryFilters, writePayrollFilters, type PayrollRouteState, type PayrollTab } from './finance-v2-core.ts';
import './payroll-v2.css';
interface StoreRow { id: string; name: string; status: 'OPEN' | 'CLOSED'; paid_minor?: string | number; open_questions?: number; cycle_type?: 'NATURAL_MONTH' | 'CUSTOM_DAY_RANGE';
  cycle_start_day?: number; cycle_end_day?: number; days_mode?: 'NATURAL_DAYS' | 'MANUAL'; is_verified?: boolean; }
interface WhRow { id: string; name: string; count?: number; is_fixed_group?: boolean; kind?: 'WAREHOUSE_FULLTIME' | 'WAREHOUSE_HOURLY'; employment_status?: 'ACTIVE' | 'LEFT'; paid_minor?: string | number; open_questions?: number;
  is_verified?: boolean; }
interface BootstrapRes { config?: { publicCapMinor: number }; periodMonth: string; latestPeriodMonth?: string; stores?: StoreRow[]; warehouseFixed?: WhRow; warehouse?: WhRow[]; }
interface SalesCheck { startDate: string; endDate: string; erpSalesMinor: number; tableSalesMinor: number; diffMinor: number; }
interface QuestionRow { period_month?: string; id: string; cell_ref: string; row_label?: string; col_label?: string; question_note: string; status: 'OPEN' | 'RESOLVED'; resolution_note?: string; }
interface SheetRes { availableYears?: string[]; store?: StoreRow; sheet?: { id?: string | null; period_month?: string; version?: number; workbook_json?: unknown }; isVerified?: boolean; verifiedMonths?: string[]; isNewStore?: boolean;
  questions?: QuestionRow[]; salesCheck?: SalesCheck;
  seniorityHints?: SeniorityHintItem[]; }
interface SalesDetailRes { storeName: string; startDate: string; endDate: string; totalNetMinor: number; byDay: Array<{ businessDate: string; docCount: number; netMinor: number }>;
  byStaff: Array<{ staffName: string; docCount: number; netMinor: number }>; }
const fmtYuan = (minor: unknown): string => ((Number(minor) || 0) / 100).toLocaleString('zh-CN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const fmtYuanInt = (minor: unknown): string => Math.round((Number(minor) || 0) / 100).toLocaleString('zh-CN');
function legacyYear(workbook: unknown, year: string) {
  const book = structuredClone(workbook) as { sheets?: Record<string,{cellData: CellMatrix}> };
  const sheet = Object.values(book?.sheets ?? {})[0];
  if (!sheet?.cellData) return book;
  const data: CellMatrix = { 0: sheet.cellData[0] ?? {}, 1: sheet.cellData[1] ?? {} };
  let idx = 2;
  for (const [r,row] of Object.entries(sheet.cellData)) {
    if (!String(row[0]?.v).startsWith(year + '-')) continue;
    for (const cell of Object.values(row)) if (cell.f) cell.f = shiftFormulaRow(cell.f, Number(r)+1, idx+1);
    data[idx++] = row;
  }
  sheet.cellData = data;
  return book;
}
function shiftMonth(ym: string, delta: number): string {
  const [y, m] = ym.split('-').map(Number); const dt = new Date(Date.UTC(y || 2026, (m || 1) - 1 + delta, 1));
  return `${dt.getUTCFullYear()}-${String(dt.getUTCMonth() + 1).padStart(2, '0')}`;
}
function sortStoresByInventoryOrder(list: readonly StoreRow[]): StoreRow[] {
  const byId = new Map(list.map(s => [s.id, s])); const ordered = orderedWarehouses({ warehouses: list.map(s => ({ id: s.id, name: s.name, province: inferWarehouseProvince(s.name), city: inferWarehouseCity(s.name), })), });
  return ordered.map(w => byId.get(w.id)!).filter(Boolean);
}
export function FinancePayrollPageV2({ session, principal: { accountId }, registerLeaveGuard, initialRoute, onRouteChange }: V2RegisteredPageProps<PayrollRouteState>) {
  const client = useMemo(() => {
    const base = `${session.http.origin.replace(/\/$/, '')}${session.http.basePath.replace(/\/$/, '')}`;
    return createPayrollHttpClient(session.http.fetch.bind(session.http), base);
  }, [session.http]);
  const initialSavedMonth = useMemo(() => {
    try { const m = sessionStorage.getItem('nj_payroll_month') ?? ''; return /^20\d{2}-(0[1-9]|1[0-2])$/.test(m) ? m : ''; } catch { return ''; }
  }, []);
  const sheetRef = useRef<PayrollUniverSheetHandle>(null), userPickedMonthRef = useRef(Boolean(initialSavedMonth));
  const [month, setMonth] = useState(() => initialSavedMonth || shiftMonth(new Date().toISOString().slice(0, 7), -1));
  const [boot, setBoot] = useState<BootstrapRes>({ periodMonth: '' }); const [selectedId, setSelectedId] = useState('');
  const [isMall, setIsMall] = useState(true); const [workbook, setWorkbook] = useState<unknown>(undefined);
  const [, setVersion] = useState(0), versionRef = useRef(0), [loadError, setLoadError] = useState(false);
  const [saveState, renderSaveState] = useState<'idle' | 'pending' | 'saving' | 'saved' | 'error'>('idle'); const autoSaveTimerRef = useRef<number | null>(null);
  const saveStateRef = useRef(saveState);
  const hasUnsaved = () => Boolean(sheetRef.current?.hasUncommittedDraft())
    || saveStateRef.current === 'pending'
    || saveStateRef.current === 'error'
    || autoSaveTimerRef.current !== null;
  const cancelAutoSave = () => { if (autoSaveTimerRef.current !== null) window.clearTimeout(autoSaveTimerRef.current); autoSaveTimerRef.current = null; };
  const setSaveState = useCallback((state: typeof saveState) => { saveStateRef.current = state; renderSaveState(state); }, []);
  useLayoutEffect(() => {
    registerLeaveGuard?.(() => {
      if (saveStateRef.current === 'saving') return { canLeave: false, blockedTitle: '工资表正在保存', blockedReason: '请等工资表保存完成后再离开。' };
      if (!hasUnsaved()) return { canLeave: true };
      return {
        canLeave: false,
        forceDiscard: () => {
          cancelAutoSave();
          // 导航可能在同一次点击里再次检查离开条件。
          flushSync(() => sheetRef.current?.discardUncommittedDraft());
          setSaveState('idle');
        },
      };
    });
    return () => registerLeaveGuard?.(() => ({ canLeave: true }));
  }, [registerLeaveGuard, setSaveState]);
  const [attendance, setAttendance] = useState(false), [ready, setReady] = useState(''); const fixed = selectedId === '__WAREHOUSE_FIXED__', year = month.slice(0,4);
  const whMode = fixed ? 'fixed' : attendance ? 'timesheet' : 'annual', annual = !isMall && whMode === 'annual';
  const target = useMemo(() => ({ employeeId: selectedId, periodMonth: month, mode: whMode, year }), [selectedId, month, whMode, year]);
  const key = [isMall ? 'M' : 'W',selectedId,whMode,month].join(':');
  const selectedMonth = useRef(month), activeTargetRef = useRef(key);
  selectedMonth.current = month; activeTargetRef.current = key;
  const [sheetData, setSheetData] = useState<SheetRes>({}), [tab, setTab] = useState<PayrollTab>(() => initialRoute?.tab ?? 'sheet');
  const tabRef = useRef(tab), onRouteChangeRef = useRef(onRouteChange);
  tabRef.current = tab; onRouteChangeRef.current = onRouteChange;
  const [summaryFilters, setSummaryFilters] = useState(() => readPayrollSummaryFilters(accountId)), [staffFilters, setStaffFilters] = useState(() => readPayrollStaffFilters(accountId));
  const updateSummaryFilters = (patch: Partial<PayrollSummaryFilterState>) => {
    const next = { ...summaryFilters, ...patch }; setSummaryFilters(next); writePayrollFilters(accountId, 'summary', next);
  };
  const updateStaffFilters = (patch: Partial<PayrollStaffFilterState>) => {
    const next = { ...staffFilters, ...patch }; setStaffFilters(next); writePayrollFilters(accountId, 'staff', next);
  };
  const [expanded, setExpanded] = useState<Record<string, boolean>>({ 在营门店: true, 仓库: true });
  const [historyWh, setHistoryWh] = useState<'annual' | 'timesheet' | 'fixed'>('annual');
  const historyAnnual = !isMall && historyWh === 'annual', historyTime = !isMall && historyWh === 'timesheet';
  const [railSearch, setRailSearch] = useState(() => readPayrollRailSearch(accountId)); const [railCollapsed, setRailCollapsed] = useState(false);
  const [newStoreTplSource, setNewStoreTplSource] = useState(''); const [forceBlankNewStore, setForceBlankNewStore] = useState(false);
  const [cellRef, setCellRef] = useState('A1');
  // 历史对照抽屉（多月连续流）
  const [historyOpen, setHistoryOpen] = useState(false); const [historyMode, setHistoryMode] = useState<'recent' | 'yoy'>('recent');
  const [historyMonth, setHistoryMonth] = useState(() => shiftMonth(new Date().toISOString().slice(0, 7), -1)); const [historyItems, setHistoryItems] = useState<Array<{ periodMonth: string; title: string; workbookJson: unknown; staffCount: number; salesMinor: number; netMinor: number }>>([]);
  const [historyHasMore, setHistoryHasMore] = useState(false); const [historyLoading, setHistoryLoading] = useState(false);
  const [historySyncScroll, setHistorySyncScroll] = useState(true); const [historyHideEmpty, setHistoryHideEmpty] = useState(true);
  const historyWrapsRef = useRef<Array<HTMLDivElement | null>>([]); const historySyncingRef = useRef(false), historyRequest = useRef(0);
  // 销货单明细抽屉
  const [salesOpen, setSalesOpen] = useState(false); const [salesDetail, setSalesDetail] = useState<SalesDetailRes | null>(null);
  // 疑问与已解决留痕
  const [questionOpen, setQuestionOpen] = useState(false); const [questionNote, setQuestionNote] = useState('');
  // 门店设置受控表单
  const [settingOpen, setSettingOpen] = useState(false); const [cfgCycleType, setCfgCycleType] = useState<'NATURAL_MONTH' | 'CUSTOM_DAY_RANGE'>('NATURAL_MONTH');
  const [cfgStartDay, setCfgStartDay] = useState('26'); const [cfgEndDay, setCfgEndDay] = useState('25');
  const [cfgDaysMode, setCfgDaysMode] = useState<'NATURAL_DAYS' | 'MANUAL'>('NATURAL_DAYS'); const [cfgCopyFrom, setCfgCopyFrom] = useState('');
  const bootCacheRef = useRef(new Map<string, BootstrapRes>()), sheetCacheRef = useRef(new Map<string, SheetRes>());
  const bootSeq = useRef(0), sheetSeq = useRef(0), adoptedMonth = useRef(''), [refresh, setRefresh] = useState(0);
  const tabs = useMemo(() => ({ summaries: new Map<string, SummaryRes>(), staff: new Map<string, EmployeeRow[]>(), revision: 0 }), []);
  const invalidate = useCallback((reload = true) => {
    tabs.revision++; tabs.summaries.clear(); tabs.staff.clear();
    bootSeq.current++; sheetSeq.current++; bootCacheRef.current.clear(); sheetCacheRef.current.clear();
    if (reload) setRefresh(n => n + 1);
  }, [tabs]);
  const reloadBoot = useCallback(async () => {
    if (selectedMonth.current !== month) return;
    const seq = ++bootSeq.current, cached = bootCacheRef.current.get(month);
    setBoot(prev => cached ?? (prev.periodMonth === month ? prev : { periodMonth: month }));
    const res = await client.post<BootstrapRes>(PAYROLL_ENDPOINTS.bootstrap, { periodMonth: month, autoLatest: !userPickedMonthRef.current });
    if (selectedMonth.current !== month || seq !== bootSeq.current) return;
    userPickedMonthRef.current = true;
    if (res.periodMonth !== month) { adoptedMonth.current = res.periodMonth; setMonth(res.periodMonth); }
    if (cached && JSON.stringify(cached) === JSON.stringify(res)) return;
    bootCacheRef.current.set(res.periodMonth, res);
    if (!res.stores?.length) setIsMall(false);
    setBoot(res); setSelectedId(prev => {
      if (prev) return prev;
      const openSorted = sortStoresByInventoryOrder((res.stores ?? []).filter(s => s.status === 'OPEN')); const firstOpen = openSorted[0] ?? res.stores?.[0];
      return firstOpen?.id ?? res.warehouseFixed?.id ?? res.warehouse?.[0]?.id ?? '';
    });
  }, [client, month]);
  useLayoutEffect(() => {
    if (adoptedMonth.current === month) { adoptedMonth.current = ''; return; }
    void reloadBoot().catch(e => Message.error(String(e)));
  }, [reloadBoot, month, refresh]);
  const loadCurrentSheet = useCallback(async () => {
    if (sheetRef.current?.hasUncommittedDraft()) return;
    if (!selectedId || activeTargetRef.current !== key || tab !== 'sheet' || autoSaveTimerRef.current) return;
    const seq = ++sheetSeq.current, cached = sheetCacheRef.current.get(key);
    const apply = (data: SheetRes) => {
      setReady(key); setSheetData(data); setSaveState('idle');
      const wb = data.sheet?.workbook_json;
      setWorkbook(wb && typeof wb === 'object' && Object.keys(wb).length ? wb : undefined);
      versionRef.current = data.sheet?.version ?? 0; setVersion(versionRef.current);
    };
    setLoadError(false); setForceBlankNewStore(false); setNewStoreTplSource('');
    if (cached) apply(cached); else { setReady(''); setSheetData({}); }
    const path = isMall ? PAYROLL_ENDPOINTS.mallQuery : PAYROLL_ENDPOINTS.warehouseQuery;
    const current = () => activeTargetRef.current === key && seq === sheetSeq.current;
    const r = await client.post<SheetRes>(path, isMall ? { storeId: selectedId, periodMonth: month } : target).catch(error => {
      if (!current()) return;
      if (!cached) setLoadError(true);
      throw error;
    });
    if (!r || !current() || sheetRef.current?.hasUncommittedDraft()) return;
    if (annual && r.sheet?.period_month === 'ALL') {
      r.sheet = { ...r.sheet, id:null, version:0, workbook_json: legacyYear(r.sheet.workbook_json,year) };
      r.questions = (r.questions ?? []).filter(q => q.period_month?.startsWith(year));
    }
    const unchanged = r.sheet?.id ? cached?.sheet?.id === r.sheet.id && cached.sheet.version === r.sheet.version
      : cached && JSON.stringify(cached.sheet) === JSON.stringify(r.sheet);
    if (cached && unchanged) {
      const metadata = ({ sheet, ...rest }: SheetRes) => JSON.stringify(rest);
      if (metadata(cached) === metadata(r)) return;
      r.sheet = cached.sheet!; setSheetData(r);
    } else apply(r);
    sheetCacheRef.current.set(key, r);
    if (sheetCacheRef.current.size > 100) sheetCacheRef.current.delete(sheetCacheRef.current.keys().next().value!);
  }, [client, selectedId, isMall, month, key, target, annual, year, tab]);
  useLayoutEffect(() => {
    void loadCurrentSheet().catch(e => Message.error(String(e)));
    return () => { sheetSeq.current++; };
  }, [loadCurrentSheet, refresh]);
  const saveSheet = useCallback(async (saveAsTemplate = false, silent = false, isVerifiedOverride?: boolean, imported?: Record<string, unknown>): Promise<string | null> => {
    cancelAutoSave();
    if (!selectedId || activeTargetRef.current !== key || ready !== key) return null;
    const snap = imported ? { workbook: imported, entries: [] } : sheetRef.current?.getSnapshotAndEntries();
    if (!snap) { if (!silent) Message.error('电子表格尚未就绪'); return null; }
    sheetSeq.current++; setSaveState('saving');
    try {
      const verifyPayload = isVerifiedOverride !== undefined ? { isVerified: isVerifiedOverride, verifiedMonth: month } : {};
      const result = await client.post<{ sheetId: string; version: number }>(
        isMall ? PAYROLL_ENDPOINTS.mallSave : PAYROLL_ENDPOINTS.warehouseSave,
        isMall
          ? { storeId: selectedId, periodMonth: month, version: versionRef.current, workbookJson: snap.workbook, entries: snap.entries, saveAsTemplate, ...verifyPayload }
          : { ...target, version: versionRef.current, workbookJson: snap.workbook, entries: snap.entries, ...verifyPayload },
      );
      invalidate(false);
      if (!boot.stores) void reloadBoot().catch(e => Message.error(String(e)));
      const isStillCurrent = activeTargetRef.current === key; const monthEntries = isMall || fixed ? snap.entries : snap.entries.filter(e => e.periodMonth === month);
      const totalNetMinor = monthEntries.reduce((s, e) => s + (Number(e.netPayMinor) || 0), 0); const totalSalesMinor = monthEntries.reduce((s, e) => s + (Number(e.actualSalesMinor) || 0), 0);
      if (isStillCurrent) {
        versionRef.current = result.version;
        setVersion(result.version); setSheetData(prev => {
          const nextVerifiedMonths = new Set(prev.verifiedMonths ?? []);
          if (isVerifiedOverride === true) nextVerifiedMonths.add(month); else if (isVerifiedOverride === false) nextVerifiedMonths.delete(month);
          const nextQuestions = isVerifiedOverride === true && !attendance ? (prev.questions ?? []).map(q => q.status === 'OPEN' && (isMall || fixed || !q.period_month || q.period_month === month) ? { ...q, status: 'RESOLVED' as const, resolution_note: q.resolution_note || '核对完成自动解决' } : q) : prev.questions;
          return {
            ...prev, sheet: { ...prev.sheet, id: result.sheetId, version: result.version },
            ...(isVerifiedOverride !== undefined ? { isVerified: isVerifiedOverride, verifiedMonths: [...nextVerifiedMonths] } : {}),
            ...(nextQuestions !== prev.questions ? { questions: nextQuestions } : {}),
            ...(prev.salesCheck ? { salesCheck: { ...prev.salesCheck, tableSalesMinor: totalSalesMinor, diffMinor: totalSalesMinor - prev.salesCheck.erpSalesMinor } } : {}),
          };
        });
        setSaveState('saved');
      }
      if (isStillCurrent && !attendance) {
        const patch = { paid_minor: totalNetMinor, ...(isVerifiedOverride !== undefined ? { is_verified: isVerifiedOverride } : {}), ...(isVerifiedOverride === true && (isMall || fixed) ? { open_questions: 0 } : {}) };
        setBoot(prev => ({ ...prev, ...(isMall ? { stores: prev.stores?.map(s => s.id === selectedId ? { ...s, ...patch } : s) ?? [] }
          : fixed && prev.warehouseFixed ? { warehouseFixed: { ...prev.warehouseFixed, ...patch } }
          : { warehouse: prev.warehouse?.map(w => w.id === selectedId ? { ...w, ...patch } : w) ?? [] }) }));
        if (isVerifiedOverride === true && !isMall && !fixed) void reloadBoot().catch(e => Message.error(String(e)));
      }
      if (!silent) {
        if (saveAsTemplate) Message.success('已保存并更新门店模板');
        else if (isVerifiedOverride === true) Message.success('已标记本月核对完成'); else if (isVerifiedOverride === false) Message.info('已取消核对完成标记'); else Message.success('已保存');
      }
      return result.sheetId;
    } catch (e) {
      if (activeTargetRef.current === key) setSaveState('error');
      Message.error(String(e));
      return null;
    }
  }, [client, isMall, month, selectedId, key, ready, target, fixed, attendance, invalidate, boot.stores, reloadBoot]);
  const canSwitch = useCallback(async () => {
    if (sheetRef.current?.hasUncommittedDraft()) {
      Message.warning('请先按回车确认单元格内容，或按 Esc 取消编辑后再切换。');
      return false;
    }
    if (saveStateRef.current === 'saving') return false;
    return !hasUnsaved() || (!!await saveSheet(false, true) && !hasUnsaved());
  }, [saveSheet]);
  useEffect(() => {
    const next = initialRoute?.tab ?? 'sheet'; if (next === tabRef.current) return;
    let live = true;
    void canSwitch().then(ok => {
      if (!live) return;
      if (!ok) return onRouteChangeRef.current?.({ tab: tabRef.current });
      setReady(''); setTab(next);
    });
    return () => { live = false; };
  }, [initialRoute?.tab]);
  const switchTarget = useCallback(async (nextIsMall: boolean, nextId: string) => {
    if ((nextIsMall === isMall && nextId === selectedId) || !await canSwitch()) return;
    setAttendance(false); setIsMall(nextIsMall); setSelectedId(nextId);
  }, [isMall, selectedId, canSwitch]);
  const switchMonth = useCallback(async (nextMonth: string) => {
    if (nextMonth === month || !await canSwitch()) return;
    userPickedMonthRef.current = true;
    try { sessionStorage.setItem('nj_payroll_month', nextMonth); } catch { /* ignore */ }
    setMonth(nextMonth);
  }, [month, canSwitch]);
  const scheduleAutoSave = useCallback(() => {
    sheetSeq.current++; cancelAutoSave(); setSaveState('pending');
    autoSaveTimerRef.current = window.setTimeout(() => { autoSaveTimerRef.current = null; void saveSheet(false, true); }, 800);
  }, [saveSheet]);
  useEffect(() => cancelAutoSave, []);
  const openSettings = () => {
    const st = boot.stores?.find(x => x.id === selectedId); setCfgCycleType(st?.cycle_type === 'CUSTOM_DAY_RANGE' ? 'CUSTOM_DAY_RANGE' : 'NATURAL_MONTH');
    setCfgStartDay(String(st?.cycle_start_day ?? 26)); setCfgEndDay(String(st?.cycle_end_day ?? 25));
    setCfgDaysMode(st?.days_mode === 'MANUAL' ? 'MANUAL' : 'NATURAL_DAYS'); setCfgCopyFrom(''); setSettingOpen(true);
  };
  const saveSettings = async () => {
    try {
      await client.post(PAYROLL_ENDPOINTS.settingsSave, {
        storeId: selectedId, cycleType: cfgCycleType, cycleStartDay: Math.min(31, Math.max(1, Number(cfgStartDay) || 1)),
        cycleEndDay: Math.min(31, Math.max(1, Number(cfgEndDay) || 31)), daysMode: cfgDaysMode, ...(cfgCopyFrom ? { copyTemplateFromStoreId: cfgCopyFrom } : {}),
      });
      setSettingOpen(false); invalidate(); Message.success('门店工资设置已保存');
    } catch (e) { Message.error(String(e)); }
  };
  const addQuestionForCell = async (input: { cellRef: string; rowLabel: string; colLabel: string; note: string }) => {
    try {
      if (ready !== key || saveState === 'saving') return;
      const sid = autoSaveTimerRef.current || !sheetData.sheet?.id || saveState === 'error' ? await saveSheet(false) : sheetData.sheet.id;
      if (!sid) return;
      await client.post(PAYROLL_ENDPOINTS.questionSave, { sheetId: sid, periodMonth: month, cellRef: input.cellRef, rowLabel: input.rowLabel, colLabel: input.colLabel, questionNote: input.note });
      invalidate(); Message.success('疑问已标记');
    } catch (e) { Message.error(String(e)); }
  };
  const resolveQuestionById = async (questionId: string, note: string) => {
    try {
      if (!await canSwitch()) return;
      await client.post(PAYROLL_ENDPOINTS.questionResolve, { questionId, resolutionNote: note.trim(), });
      invalidate(); Message.success('疑问已标记解决并留痕');
    } catch (e) { Message.error(String(e)); }
  };
  const createQuestion = async () => {
    if (!questionNote.trim()) { Message.warning('请先填写疑问备注'); return; }
    await addQuestionForCell({ cellRef, rowLabel: '', colLabel: '', note: questionNote.trim() });
    setQuestionNote('');
  };
  const loadHistory = async (targetYm: string, mode: 'recent' | 'yoy' = historyMode, append = false, view = historyWh) => {
    if (!selectedId || (isMall && !/^20\d{2}-(0[1-9]|1[0-2])$/.test(targetYm))) return;
    const request = ++historyRequest.current;
    if (!append) { setHistoryWh(view); setHistoryHasMore(false); setHistoryItems([]); setHistoryMonth(targetYm); setHistoryMode(mode); setHistoryOpen(true); }
    setHistoryLoading(true);
    try {
      const r = await client.post<{ items: Array<{ periodMonth: string; title: string; workbookJson: unknown; staffCount: number; salesMinor: number; netMinor: number }>; hasMore: boolean }>(
        isMall ? PAYROLL_ENDPOINTS.mallHistory : PAYROLL_ENDPOINTS.warehouseHistory,
        isMall ? { storeId: selectedId, beforeMonth: targetYm, limit: 6 } : { employeeId: selectedId, mode: view, beforePeriod: targetYm, limit: 6 },
      );
      if (request !== historyRequest.current) return;
      setHistoryItems(prev => (append ? [...prev, ...(r.items ?? [])] : (r.items ?? []))); setHistoryHasMore(Boolean(r.hasMore));
    } catch (e) { if (request === historyRequest.current) Message.error(String(e)); } finally { if (request === historyRequest.current) setHistoryLoading(false); }
  };
  const syncHistoryScrollX = useCallback((sourceIdx: number, left: number) => {
    if (!historySyncScroll || historySyncingRef.current) return;
    historySyncingRef.current = true;
    historyWrapsRef.current.forEach((el, idx) => { if (el && idx !== sourceIdx) el.scrollLeft = left; });
    requestAnimationFrame(() => { historySyncingRef.current = false; });
  }, [historySyncScroll]);
  const openSalesDetail = async () => {
    if (!selectedId || !isMall) return;
    try { const res = await client.post<SalesDetailRes>(PAYROLL_ENDPOINTS.hallSales, { storeId: selectedId, periodMonth: month }); setSalesDetail(res); setSalesOpen(true); } catch (e) { Message.error(String(e)); }
  };
  const openStores = useMemo(() => sortStoresByInventoryOrder((boot.stores ?? []).filter(s => s.status === 'OPEN')), [boot.stores]); const closedStores = useMemo(() => sortStoresByInventoryOrder((boot.stores ?? []).filter(s => s.status !== 'OPEN')), [boot.stores]);
  const activeWh = useMemo(() => [...(boot.warehouseFixed ? [boot.warehouseFixed] : []), ...(boot.warehouse ?? []).filter(w => !w.is_fixed_group && w.employment_status !== 'LEFT')], [boot]); const resignedWh = useMemo(() => (boot.warehouse ?? []).filter(w => !w.is_fixed_group && w.employment_status === 'LEFT'), [boot.warehouse]);
  const currentStore = boot.stores?.find(x => x.id === selectedId); const currentWh = fixed ? boot.warehouseFixed : boot.warehouse?.find(x => x.id === selectedId);
  const [pasteText,setPasteText] = useState(''), [pasteOpen,setPasteOpen] = useState(false), [revision,bump] = useState(0);
  const parsed = useMemo(() => parseTimesheetPaste(pasteText, month, currentWh?.name ?? ''), [pasteText,month,currentWh?.name]);
  const busy = saveState === 'saving', closePaste = () => { if (!busy) setPasteOpen(false); };
  async function confirmPaste() {
    if (busy || !await saveSheet(false,true,undefined,parsed.workbook) || activeTargetRef.current !== key) return;
    setWorkbook(parsed.workbook); bump(n => n+1); setPasteOpen(false); Message.success('已填入出勤表并自动保存');
  }
  const sc = sheetData.salesCheck; const railQ = railSearch.trim().toLowerCase();
  const hourly = !isMall && currentWh?.kind === 'WAREHOUSE_HOURLY';
  function railGroup(title: string, rows: (StoreRow | WhRow)[], mall: boolean, verified?: number) {
    const matches = rows.filter(row => row.name.toLowerCase().includes(railQ));
    if (!matches.length && verified === undefined) return null;
    const open = Boolean(railQ || expanded[title]);
    const selected = (row: StoreRow | WhRow) => isMall === mall && selectedId === row.id;
    return <>
      <button type="button" className="payroll-group" aria-expanded={open} onClick={() => setExpanded(prev => ({ ...prev, [title]: !open }))}>
        <svg className="nj-nav-caret" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" style={{ transform: `rotate(${open ? 90 : 0}deg)` }} aria-hidden="true"><path d="m9 18 6-6-6-6" /></svg>
        {title} ({matches.length})
        {!open && matches.some(selected) && <span className="payroll-group-dot" aria-label="包含当前选择" />}
        {!!verified && <span className="payroll-rail-prog">已核 {verified}/{rows.length}</span>}
      </button>
      {open && matches.map(row => (
        <button key={row.id} type="button" className={selected(row) ? 'is-active' : ''} onClick={() => void switchTarget(mall, row.id)}>
          <span className="payroll-list-name" title={row.name}>{row.name}
            {!('status' in row) && <em className="payroll-wh-kind">{row.count ? `${row.count}人` : row.kind === 'WAREHOUSE_HOURLY' ? '计时' : '正式'}</em>}
          </span>
          {verified !== undefined && <small className="payroll-list-meta">
            <span>{Number(row.paid_minor ?? 0) !== 0 ? `¥${mall ? fmtYuanInt(row.paid_minor) : (Number(row.paid_minor) / 100).toLocaleString('zh-CN')}` : ''}</span>
            {row.is_verified && <span className="payroll-verified-check" title="本月已核对完成">✓</span>}
            {(row.open_questions ?? 0) > 0 && <Tag color="red" size="small">{row.open_questions}</Tag>}
          </small>}
        </button>
      ))}
    </>;
  }
  const openQuestionCount = (sheetData.questions ?? []).filter(q => q.status === 'OPEN').length; const currentVerified = isMall ? Boolean(sheetData.isVerified ?? currentStore?.is_verified) : Boolean(sheetData.verifiedMonths?.includes(month) ?? currentWh?.is_verified);
  const verifiedStoreCount = openStores.filter(s => s.is_verified).length; const verifiedWhCount = activeWh.filter(w => w.is_verified).length;
  const applyTemplateForNewStore = async () => {
    if (!selectedId || !newStoreTplSource) return;
    try {
      await client.post(PAYROLL_ENDPOINTS.settingsSave, { storeId: selectedId, copyTemplateFromStoreId: newStoreTplSource, });
      invalidate(); Message.success('已套用该门店的工资模板');
    } catch (e) { Message.error(String(e)); }
  };
  return (
    <main className="payroll-page">
      <UiPageHeader className="fin-v2-header-tabbed" title="工资管理" />
      <div className="payroll-tab-strip">
        <FinanceTabs activeKey={tab} onChange={async v => { if (v !== tab && await canSwitch()) {
          const next = v as PayrollTab; setReady(''); setTab(next); onRouteChangeRef.current?.({ tab: next });
        } }} items={[ { key: 'sheet', label: '算工资' }, { key: 'summary', label: '汇总发薪' }, { key: 'staff', label: '发薪配置' }, ]} />
        <div className="payroll-tab-strip-right"><FinanceMonthPickerV2 value={month} onChange={v => { void switchMonth(v); }} /></div>
      </div>
      {tab === 'sheet' && (
        <div className="payroll-layout">
          {!railCollapsed && (
            <aside className="payroll-list">
              <div className="payroll-rail-head">
                <UiFilterInput aria-label="搜门店 / 人员" placeholder="搜门店 / 人员" value={railSearch} onChange={railSearch => { setRailSearch(railSearch); writePayrollFilters(accountId, 'railSearch', { railSearch }); }} />
                <button type="button" className="payroll-rail-toggle" title="收起门店栏，扩大表格视野" onClick={() => setRailCollapsed(true)}>‹</button>
              </div>
              <div className="payroll-rail-scroll">
                {railGroup('在营门店', openStores, true, verifiedStoreCount)}
                {railGroup('已关闭门店', closedStores, true)}
                {railGroup('仓库', activeWh, false, verifiedWhCount)}
                {railGroup('已离职人员', resignedWh, false)}
              </div>
            </aside>
          )}
          <section className="payroll-work">
            <div className="payroll-work-strip">
              <div className="payroll-work-strip-left">
                {railCollapsed && ( <UiButton type="default" onClick={() => setRailCollapsed(false)}>☰ 门店列表</UiButton> )}
                <strong className="payroll-store-title">{isMall ? (currentStore?.name ?? '请选择门店') : fixed ? '仓库固定薪资（8人）' : currentWh?.name}</strong>
                {hourly && <UiSegmented className="payroll-mode" ariaLabel="计时视图" value={attendance ? 'ts' : 'annual'}
                  items={[{ value: 'annual', label: '年度工资明细' }, { value: 'ts', label: `${Number(month.slice(5))}月计时出勤表` }]}
                  onChange={v => { void canSwitch().then(ok => { if (ok) setAttendance(v === 'ts'); }); }} />}
                {saveState === 'saving' && <span className="payroll-save-status">自动保存中…</span>}
                {saveState === 'pending' && <span className="payroll-save-status">待保存…</span>}
                {saveState === 'saved' && <span className="payroll-save-status is-saved">✓ 已自动保存</span>}
                {saveState === 'error' && ( <button type="button" className="payroll-save-status is-error" onClick={() => void saveSheet(false, false)}>保存失败，点此重试</button> )}
              </div>
              <div className="payroll-work-strip-right">
                {!isMall && attendance && <UiButton disabled={busy || ready !== key} onClick={async () => { if (await canSwitch() && activeTargetRef.current === key) { setPasteText(''); setPasteOpen(true); } }}>粘贴导入</UiButton>}
                <UiButton type="default" onClick={() => setQuestionOpen(true)}>疑问{openQuestionCount > 0 ? ` (${openQuestionCount})` : ''}</UiButton>
                <UiButton type="default" onClick={() => void loadHistory(annual ? year : shiftMonth(month, -1), 'recent', false, whMode)}>历史对照</UiButton>
                <Dropdown
                  trigger="click" position="br"
                  droplist={
                    <Menu>
                      {isMall && <Menu.Item key="settings" onClick={openSettings}>门店工资设置</Menu.Item>}
                      {isMall && <Menu.Item key="tpl" onClick={() => void saveSheet(true, false)}>存为以后月份模板</Menu.Item>}
                      <Menu.Item key="export" onClick={() => void client.download('full', { periodMonth: month }).catch(e => Message.error(String(e)))}>导出原结构 Excel</Menu.Item>
                    </Menu>
                  }
                >
                  <span style={{ display: 'inline-flex' }}><UiButton type="default">更多 ▾</UiButton></span>
                </Dropdown>
                {currentVerified ? (
                  <UiButton type="default" className="payroll-verified-btn" onClick={() => void saveSheet(false, false, false)}>✓ 已核完</UiButton>
                ) : (
                  <UiButton type="primary" onClick={() => void saveSheet(false, false, true)}>✓ 核对完成</UiButton>
                )}
              </div>
            </div>
            {loadError ? <UiButton onClick={() => void loadCurrentSheet().catch(e => Message.error(String(e)))}>读取失败，点击重试</UiButton> : ready !== key ? <div className="payroll-ro-empty">正在读取工资表…</div> : isMall && sheetData.isNewStore && !forceBlankNewStore ? (
              <div className="payroll-newstore-card">
                <h3>「{currentStore?.name}」还没有配置工资模板</h3>
                <p>可以直接复制一家已有门店的表头和公式，或者从标准模板开始录入。</p>
                <div className="payroll-newstore-actions">
                  <UiSelect
                    placeholder="选择要复制的已有门店模板" className="payroll-template" {...(newStoreTplSource ? { value: newStoreTplSource } : {})}
                    onChange={v => setNewStoreTplSource(v)}
                    choices={openStores.filter(s => s.id !== selectedId).map(s => ({ label: s.name, value: s.id }))}
                  />
                  <UiButton type="primary" disabled={!newStoreTplSource} onClick={() => void applyTemplateForNewStore()}>一键复制并开始</UiButton>
                  <UiButton type="default" onClick={() => setForceBlankNewStore(true)}>用标准空白模板开始</UiButton>
                </div>
              </div>
            ) : (
              <>
                <PayrollUniverSheet
                  highlightMonth={whMode === 'annual' && !isMall ? month : undefined} hideAddRow={!isMall && selectedId !== '__WAREHOUSE_FIXED__'}
                  key={key + revision} ref={sheetRef} workbookJson={workbook} kind={isMall ? 'mall' : 'warehouse'}
                  includePositionAllowance={isMall && inferWarehouseCity(currentStore?.name ?? '') === '合肥'}
                  questions={sheetData.questions} seniorityHints={sheetData.seniorityHints} onCellSelected={setCellRef} onSheetChange={scheduleAutoSave} onAddQuestion={addQuestionForCell}
                  onResolveQuestion={resolveQuestionById} />
                {isMall && sc && (
                  <div className="payroll-sales-footer">
                    <span>销货单实销（{sc.startDate.slice(5)} ~ {sc.endDate.slice(5)}）：<strong>¥{fmtYuan(sc.erpSalesMinor)}</strong></span>
                    <span className="payroll-sales-sep">·</span>
                    <span>本表实际销售：<strong>¥{fmtYuan(sc.tableSalesMinor)}</strong></span>
                    <span className="payroll-sales-sep">·</span>
                    <span style={{ color: sc.diffMinor === 0 ? 'var(--nj-color-success-text)' : 'var(--nj-color-error-text)', fontWeight: 600 }}>
                      {sc.diffMinor === 0 ? '✓ 已对平' : `差额 ${sc.diffMinor > 0 ? '+' : ''}¥${fmtYuan(sc.diffMinor)}`}
                    </span>
                    <UiCellLink onClick={() => void openSalesDetail()}>看销货明细</UiCellLink>
                  </div>
                )}
              </>
            )}
          </section>
        </div>
      )}
      {tab === 'summary' && <PayrollSummaryTabV2 publicCapMinor={boot.config?.publicCapMinor}
        filters={summaryFilters} onFiltersChange={updateSummaryFilters} cache={tabs} invalidate={invalidate} client={client} month={month} />}
      {tab === 'staff' && <PayrollStaffTabV2 filters={staffFilters} onFiltersChange={updateStaffFilters}
        cache={tabs} invalidate={invalidate} client={client} stores={openStores}
        globalCapMinor={boot.config?.publicCapMinor} onCapSaved={config => setBoot(prev => ({ ...prev, config }))} />}
      <UiModal unmountOnExit visible={pasteOpen} width={580} title={`粘贴导入 · ${currentWh?.name} ${month} 计时出勤表`} onCancel={closePaste}
        footer={<><UiButton disabled={busy} onClick={closePaste}>取消</UiButton><UiButton type="primary" loading={busy} disabled={parsed.daysCount === 0} onClick={confirmPaste}>确认填入出勤表</UiButton></>}>
        <div className="payroll-paste">
          <div>把纸质考勤表发给大模型识别后粘贴到下方，自动转换下午 12 小时制并计算工时
            <UiButton onClick={async () => { try { await navigator.clipboard.writeText(TIMESHEET_OCR_PROMPT); Message.success('已复制提示词，配图发给大模型即可'); } catch { Message.error('复制失败，请检查剪贴板权限'); } }}>复制识图提示词</UiButton></div>
          <textarea rows={8} disabled={busy} aria-label="考勤数据" placeholder={'1\t8:05\t12:10\t1:00\t6:20\t\n2\t8:00\t12:00\t13:00\t18:00\t+15分钟'} value={pasteText} onChange={e => setPasteText(e.target.value)} />
          {pasteText.trim() && <section>已识别 {parsed.daysCount} 天 · 累计工时 {parsed.totalHours.toFixed(2)}h · 确认后替换整月出勤表
            {!!parsed.warnings.length && <aside>{parsed.warnings.map(({day,reason},i) => <div key={i}>需复核：{day}日 {reason}</div>)}</aside>}</section>}
        </div>
      </UiModal>
      <Drawer title={`${currentStore?.name ?? currentWh?.name ?? ''} · 历史对照（当前：${historyAnnual ? year : month}）`} visible={historyOpen} onCancel={() => setHistoryOpen(false)} footer={null} width="82%" unmountOnExit>
        <div className="payroll-hist-bar">
          <div className="payroll-hist-bar-left">
            {hourly && <UiSegmented className="payroll-mode" ariaLabel="历史计时视图" value={historyTime ? 'timesheet' : 'annual'}
              items={[{ value: 'annual', label: '年度工资明细' }, { value: 'timesheet', label: '计时出勤表' }]}
              onChange={v => void loadHistory(v === 'annual' ? year : shiftMonth(month, -1), 'recent', false, v)} />}
            {isMall ? <><UiButton type={historyMode === 'recent' ? 'primary' : 'default'} onClick={() => void loadHistory(shiftMonth(month, -1), 'recent', false)}>
              近期连续（{shiftMonth(month, -1)} 往下）
            </UiButton>
            <UiButton type={historyMode === 'yoy' ? 'primary' : 'default'} onClick={() => void loadHistory(shiftMonth(month, -12), 'yoy', false)}>
              去年同期（{shiftMonth(month, -12)} 往下）
            </UiButton>
            <FinanceMonthPickerV2 value={historyMonth} onChange={v => void loadHistory(v, historyMode, false)} /></> : historyAnnual ? null : `近期连续（${shiftMonth(month,-1)} 往下）`}
          </div>
          <div className="payroll-hist-bar-right">
            <label className="payroll-hist-chk"><input type="checkbox" checked={historySyncScroll} onChange={e => setHistorySyncScroll(e.target.checked)} />多表同步横滚</label>
            {isMall && <label className="payroll-hist-chk"><input type="checkbox" checked={historyHideEmpty} onChange={e => setHistoryHideEmpty(e.target.checked)} />隐藏空列</label>}
          </div>
        </div>
        {historyOpen && (
          <div className="payroll-hist-list">
            {historyItems.length === 0 && !historyLoading && <div className="payroll-ro-empty">该起始月份及之前暂无历史工资记录</div>}
            {historyItems.map((item, idx) => (
              <div key={item.periodMonth} className="payroll-hist-card">
                <div className="payroll-hist-card-head">
                  <div className="payroll-hist-card-title">
                    <strong>{historyAnnual ? item.periodMonth + '年' : item.periodMonth.replace('-', '年') + '月'}</strong>
                    {item.periodMonth === shiftMonth(month, -1) && <Tag size="small" color="arcoblue">上月</Tag>}
                    {isMall && item.periodMonth === shiftMonth(month, -12) && <Tag size="small" color="orangered">去年同月</Tag>}
                    {!historyTime && !historyAnnual && <span className="payroll-hist-card-meta">{item.staffCount} 人</span>}
                  </div>
                  <div className="payroll-hist-card-stats">
                    {isMall && <span>实际销售 <strong>¥{fmtYuan(item.salesMinor)}</strong></span>}
                    {!historyTime && <span>实发合计 <strong className="is-net">¥{fmtYuan(item.netMinor)}</strong></span>}
                  </div>
                </div>
                <PayrollReadOnlyGrid
                  workbookJson={item.workbookJson} roundNet={isMall} hideEmptyCols={isMall && historyHideEmpty}
                  wrapRef={el => { historyWrapsRef.current[idx] = el; }}
                  onScrollX={left => syncHistoryScrollX(idx, left)}
                />
              </div>
            ))}
            {historyHasMore && historyItems.length > 0 && (
              <div className="payroll-hist-more">
                <UiButton type="default" loading={historyLoading} onClick={() => void loadHistory(historyAnnual ? historyItems.at(-1)!.periodMonth : shiftMonth(historyItems[historyItems.length - 1]!.periodMonth, -1), historyMode, true)}>
                  + 继续加载更早 6 {historyAnnual ? '年' : '个月'}
                </UiButton>
              </div>
            )}
          </div>
        )}
      </Drawer>
      <Drawer title={`${salesDetail?.storeName ?? ''} · 销货单明细`} visible={salesOpen} onCancel={() => setSalesOpen(false)} width={640}>
        {salesDetail && (
          <div>
            <p style={{ marginBottom: 10 }}>周期：{salesDetail.startDate} ~ {salesDetail.endDate} · 合计实销 <strong>¥{fmtYuan(salesDetail.totalNetMinor)}</strong></p>
            <h4 style={{ margin: '10px 0 6px' }}>按开单人汇总</h4>
            <UiDataTable ariaLabel="按开单人汇总" rows={salesDetail.byStaff} rowKey={r => r.staffName}
              columns={[
                { key: 'staffName', header: '开单人', render: r => r.staffName },
                { key: 'docCount', header: '单据数', render: r => r.docCount },
                { key: 'netMinor', header: '实销净额', render: r => `¥${fmtYuan(r.netMinor)}` },
              ]}
            />
            <h4 style={{ margin: '14px 0 6px' }}>按日期汇总</h4>
            <UiDataTable ariaLabel="按业务日期汇总" rows={salesDetail.byDay} rowKey={r => r.businessDate}
              columns={[
                { key: 'businessDate', header: '业务日期', render: r => r.businessDate },
                { key: 'docCount', header: '单据数', render: r => r.docCount },
                { key: 'netMinor', header: '实销净额', render: r => `¥${fmtYuan(r.netMinor)}` },
              ]}
            />
          </div>
        )}
      </Drawer>
      <Drawer title="疑问列表与处理留痕（右键单元格可快捷标疑问）" visible={questionOpen} onCancel={() => setQuestionOpen(false)} footer={null} width={420} >
        <div style={{ marginBottom: 12, padding: 10, background: 'var(--nj-color-surface-header)', borderRadius: 6 }}>
          <div style={{ marginBottom: 6, fontSize: 12, color: 'var(--nj-color-text-secondary)' }}>给当前选中格 <strong>{cellRef}</strong> 记一条疑问（也可以直接在表格里右键任意单元格标记）</div>
          <Input.TextArea rows={2} placeholder="写下拿不准的原因或核对备注..." value={questionNote} onChange={setQuestionNote} style={{ marginBottom: 8 }} />
          <UiButton type="primary" onClick={() => void createQuestion()}>新增疑问</UiButton>
        </div>
        {(sheetData.questions ?? []).length === 0 ? (
          <div style={{ textAlign: 'center', padding: '24px 0', color: 'var(--nj-color-text-muted)' }}>当前表暂无疑问记录</div>
        ) : (
          (sheetData.questions ?? []).map(q => (
            <div key={q.id} style={{ padding: '8px 10px', borderBottom: '1px solid var(--nj-color-border-row)', display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 8 }}>
              <div style={{ cursor: 'pointer', flex: 1 }} title="点击定位到对应单元格" onClick={() => { setQuestionOpen(false); sheetRef.current?.focusCell(q.cell_ref); }} >
                <Tag color={q.status === 'OPEN' ? 'orangered' : 'green'} size="small">{q.status === 'OPEN' ? '未解决' : '已解决'}</Tag>{' '}
                <strong>{q.row_label || q.col_label ? `${q.row_label ?? ''} · ${q.col_label ?? ''} (${q.cell_ref})` : q.cell_ref}</strong>
                <div style={{ marginTop: 4 }}>{q.question_note}</div>
                {q.resolution_note && <div style={{ fontSize: 12, color: 'var(--nj-color-text-muted)', marginTop: 2 }}>解决说明：{q.resolution_note}</div>}
              </div>
              {q.status === 'OPEN' && ( <UiButton type="default" onClick={() => void resolveQuestionById(q.id, '')}>标记已解决</UiButton> )}
            </div>
          ))
        )}
      </Drawer>
      <Modal title={`${currentStore?.name ?? '门店'} · 工资设置`} visible={settingOpen} onCancel={() => setSettingOpen(false)} onOk={() => void saveSettings()}>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
          <UiSelect
            value={cfgCycleType}
            onChange={v => setCfgCycleType(v === 'CUSTOM_DAY_RANGE' ? v : 'NATURAL_MONTH')}
            choices={[{ label: '自然月（1日 ~ 月末）', value: 'NATURAL_MONTH' }, { label: '自定义起止日', value: 'CUSTOM_DAY_RANGE' }]}
          />
          {cfgCycleType === 'CUSTOM_DAY_RANGE' && (
            <div style={{ display: 'flex', gap: 8 }}>
              <Input prefix="上月起始日" value={cfgStartDay} onChange={setCfgStartDay} />
              <Input prefix="本月截止日" value={cfgEndDay} onChange={setCfgEndDay} />
            </div>
          )}
          <UiSelect value={cfgDaysMode} onChange={v => setCfgDaysMode(v === 'MANUAL' ? v : 'NATURAL_DAYS')} choices={[{ label: '按本月自然天数（可改）', value: 'NATURAL_DAYS' }, { label: '手填实际天数', value: 'MANUAL' }]} />
          <UiSelect
            allowClear placeholder="可选：从已有门店复制工资模板" {...(cfgCopyFrom ? { value: cfgCopyFrom } : {})}
            onChange={v => setCfgCopyFrom(v ?? '')}
            choices={(boot.stores ?? []).filter(s => s.id !== selectedId).map(s => ({ label: s.name, value: s.id }))}
          />
        </div>
      </Modal>
    </main>
  );
}

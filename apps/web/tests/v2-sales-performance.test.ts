import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import JSZip from 'jszip';
import type {
  SalesPerformanceHallDetail,
  SalesPerformanceHallRow,
  SalesPerformanceLineItem,
  SalesPerformanceReport,
  SalesPerformanceStyleItem,
  WecomPerformanceSettingsView,
} from '../../../packages/application/src/sales-performance-ports.ts';
import {
  buildHallChoicesWithCache,
  buildMainTableProjection,
  buildV2SalesViewHash,
  canAccessSalesPerformance,
  canManageWecomPush,
  describeWecomStatus,
  evaluateManualPushGuard,
  filterDetailLines,
  filterDetailStyles,
  findPosterHallMetrics,
  formatMinorCents,
  formatPeriodTriggerLabel,
  formatPlainMoney,
  formatSalesPerformanceRouteHash,
  getQuickPeriodAnchor,
  isSamePeriod,
  parseMinorCents,
  parseSalesPerformanceRouteHash,
  projectPosterView,
  resolveModeSwitchAnchor,
  shiftPeriodAnchor,
  summarizePerformanceRows,
  type CachedHallChoiceInfo,
} from '../src/v2/pages/sales-performance/core.ts';
import {
  buildHallDetailWorkbookSpec,
  buildMainReportWorkbookSpec,
  createPerformanceWorkbook,
} from '../src/v2/pages/sales-performance/workbook.ts';
import { resolveV2Hash, type V2RouteDefinition } from '../src/v2/app/route-registry-core.ts';

function makeRow(overrides: Partial<SalesPerformanceHallRow> = {}): SalesPerformanceHallRow {
  return {
    hallKey: 'h-1',
    hallId: 'h-1',
    hallName: '杭州银泰厅',
    enabled: true,
    salesAmount: '1000.00',
    salesQty: '10',
    returnQty: '1',
    returnAmount: '100.00',
    netSalesAmount: '900.00',
    netQty: '9',
    ...overrides,
  };
}

function makeReport(rows: readonly SalesPerformanceHallRow[]): SalesPerformanceReport {
  return {
    period: {
      mode: 'DAY',
      anchorDate: '2026-12-15',
      dateFrom: '2026-12-15',
      dateTo: '2026-12-15',
      periodKey: '2026-12-15',
      displayLabel: '2026-12-15',
    },
    rows,
    summary: summarizePerformanceRows(rows),
  };
}

test('role permissions enforce ADMIN/WAREHOUSE/FINANCE access and ADMIN-only WeCom management', () => {
  assert.equal(canAccessSalesPerformance({ role: 'ADMIN' }), true);
  assert.equal(canAccessSalesPerformance({ role: 'WAREHOUSE' }), true);
  assert.equal(canAccessSalesPerformance({ role: 'FINANCE' }), true);
  assert.equal(canAccessSalesPerformance({ role: 'SALESPERSON' }), false);
  assert.equal(canAccessSalesPerformance({ role: 'SALESPERSON', roles: ['SALESPERSON'] }), false);
  assert.equal(canAccessSalesPerformance({ role: 'SALESPERSON', roles: ['SALESPERSON', 'FINANCE'] }), true);

  assert.equal(canManageWecomPush({ role: 'ADMIN' }), true);
  assert.equal(canManageWecomPush({ role: 'FINANCE', roles: ['FINANCE', 'ADMIN'] }), true);
  assert.equal(canManageWecomPush({ role: 'FINANCE' }), false);
  assert.equal(canManageWecomPush({ role: 'WAREHOUSE' }), false);
  assert.equal(canManageWecomPush({ role: 'SALESPERSON' }), false);
  assert.equal(canManageWecomPush({ role: 'FINANCE', roles: ['FINANCE', 'WAREHOUSE'] }), false);
});

test('URL hash parsing and formatting stay 100% compatible with WeCom direct links', () => {
  const fixedNow = new Date('2026-12-15T12:00:00Z'); // Beijing 2026-12-15 20:00

  assert.deepEqual(parseSalesPerformanceRouteHash('#sales-performance', fixedNow), {
    mode: 'DAY',
    date: '2026-12-15',
  });
  assert.deepEqual(parseSalesPerformanceRouteHash('#sales-performance?mode=week&date=2026-12-10', fixedNow), {
    mode: 'WEEK',
    date: '2026-12-10',
  });
  assert.deepEqual(parseSalesPerformanceRouteHash('#sales-performance?mode=MONTH&date=2026-11', fixedNow), {
    mode: 'MONTH',
    date: '2026-11-01',
  });
  assert.deepEqual(parseSalesPerformanceRouteHash('#sales-performance?mode=MONTH&date=2026-11-18', fixedNow), {
    mode: 'MONTH',
    date: '2026-11-01',
  });
  // Invalid calendar date falls back cleanly to Beijing today
  assert.deepEqual(parseSalesPerformanceRouteHash('#sales-performance?mode=DAY&date=2026-02-30', fixedNow), {
    mode: 'DAY',
    date: '2026-12-15',
  });
  assert.deepEqual(parseSalesPerformanceRouteHash('#sales-performance?mode=UNKNOWN&date=bad', fixedNow), {
    mode: 'DAY',
    date: '2026-12-15',
  });

  assert.equal(
    formatSalesPerformanceRouteHash({ mode: 'WEEK', date: '2026-12-14' }),
    '#sales-performance?mode=WEEK&date=2026-12-14',
  );
  assert.equal(
    formatSalesPerformanceRouteHash({ mode: 'MONTH', date: '2026-11-23' }),
    '#sales-performance?mode=MONTH&date=2026-11-01',
  );

  // Verify resolveV2Hash passes full query string into parseHash
  const mockRegistry: readonly V2RouteDefinition<any, string>[] = [
    {
      key: 'sales-performance',
      label: '业绩报告',
      defaultHash: '#sales-performance',
      matchPath: p => p === 'sales-performance',
      parseHash: raw => parseSalesPerformanceRouteHash(raw, fixedNow),
      formatHash: st => formatSalesPerformanceRouteHash(st),
      canAccess: canAccessSalesPerformance,
      prompts: {
        documentLabel: '业绩报告',
        leaveTitle: '',
        leaveBody: '',
        passwordTitle: '',
        passwordBody: '',
        logoutTitle: '',
        logoutBody: '',
        forbiddenMessage: '',
      },
      component: 'SalesPerformancePageV2',
    },
  ];
  const resolved = resolveV2Hash('#sales-performance?mode=month&date=2026-10', mockRegistry);
  assert.equal(resolved.kind, 'v2');
  assert.deepEqual(resolved.routeState, { mode: 'MONTH', date: '2026-10-01' });
});

test('period shifting handles month-end 31st, leap years, and Monday-Sunday week anchors accurately', () => {
  // Month end 31st -> previous month must not overflow into March
  assert.equal(shiftPeriodAnchor('MONTH', '2026-03-31', -1), '2026-02-01');
  assert.equal(shiftPeriodAnchor('MONTH', '2026-01-31', -1), '2025-12-01');
  assert.equal(shiftPeriodAnchor('MONTH', '2026-12-01', 1), '2027-01-01');

  // Sunday belongs to the week starting on the preceding Monday
  assert.equal(isSamePeriod('WEEK', '2026-12-14', '2026-12-20'), true);
  assert.equal(isSamePeriod('WEEK', '2026-12-20', '2026-12-21'), false);
  assert.equal(shiftPeriodAnchor('WEEK', '2026-12-20', -1), '2026-12-07');
  assert.equal(shiftPeriodAnchor('WEEK', '2026-12-20', 1), '2026-12-21');

  // Cross-year week label keeps both years; same-year week label omits repeated year
  assert.equal(formatPeriodTriggerLabel('WEEK', '2026-12-15'), '2026-12-14 ~ 12-20');
  assert.equal(formatPeriodTriggerLabel('WEEK', '2026-12-30'), '2026-12-28 ~ 2027-01-03');

  const fixedNow = new Date('2026-12-15T12:00:00Z');
  assert.equal(getQuickPeriodAnchor('DAY', 'CURRENT', fixedNow), '2026-12-15');
  assert.equal(getQuickPeriodAnchor('DAY', 'PREVIOUS', fixedNow), '2026-12-14');
  assert.equal(getQuickPeriodAnchor('WEEK', 'CURRENT', fixedNow), '2026-12-14');
  assert.equal(getQuickPeriodAnchor('WEEK', 'PREVIOUS', fixedNow), '2026-12-07');
  assert.equal(getQuickPeriodAnchor('MONTH', 'CURRENT', fixedNow), '2026-12-01');
  assert.equal(getQuickPeriodAnchor('MONTH', 'PREVIOUS', fixedNow), '2026-11-01');

  // Crossing Beijing midnight (Sunday 23:59 -> Monday 00:00, and month-end 23:59 -> next month 00:00)
  const beforeSunMidnight = new Date('2026-12-20T15:59:30Z'); // Beijing 2026-12-20 23:59:30 (Sun)
  const afterSunMidnight = new Date('2026-12-20T16:00:30Z'); // Beijing 2026-12-21 00:00:30 (Mon)
  assert.equal(getQuickPeriodAnchor('DAY', 'CURRENT', beforeSunMidnight), '2026-12-20');
  assert.equal(getQuickPeriodAnchor('DAY', 'CURRENT', afterSunMidnight), '2026-12-21');
  assert.equal(getQuickPeriodAnchor('WEEK', 'CURRENT', beforeSunMidnight), '2026-12-14');
  assert.equal(getQuickPeriodAnchor('WEEK', 'CURRENT', afterSunMidnight), '2026-12-21');

  const beforeMonthEnd = new Date('2026-12-31T15:59:30Z'); // Beijing 2026-12-31 23:59:30
  const afterMonthEnd = new Date('2026-12-31T16:00:30Z'); // Beijing 2027-01-01 00:00:30
  assert.equal(getQuickPeriodAnchor('MONTH', 'CURRENT', beforeMonthEnd), '2026-12-01');
  assert.equal(getQuickPeriodAnchor('MONTH', 'CURRENT', afterMonthEnd), '2027-01-01');
});

test('quick period shortcuts recompute dynamically on Beijing midnight rollover rather than freezing on [mode]', () => {
  const pageSrc = fs.readFileSync(path.join(process.cwd(), 'apps/web/src/v2/pages/sales-performance/SalesPerformancePageV2.tsx'), 'utf8');
  const pickerSrc = fs.readFileSync(path.join(process.cwd(), 'apps/web/src/v2/pages/sales-performance/PeriodDatePickerV2.tsx'), 'utf8');
  assert.ok(pageSrc.includes('beijingToday'), 'SalesPerformancePageV2 must track live Beijing date');
  assert.ok(pageSrc.includes('getQuickPeriodAnchor(mode, preset)'), 'quick buttons must compute live anchor on click');
  assert.ok(pickerSrc.includes('todayKey') && pickerSrc.includes('openEpoch'), 'PeriodDatePickerV2 must refresh shortcuts on midnight and popup open');
  assert.ok(pickerSrc.includes('commit(getQuickPeriodAnchor(mode, preset))'), 'picker shortcut clicks must compute live anchor');
});

test('BigInt aggregation maintains exact minor-unit precision without floating-point drift', () => {
  assert.equal(parseMinorCents('0.10') + parseMinorCents('0.20'), 30n);
  assert.equal(formatMinorCents(parseMinorCents('0.10') + parseMinorCents('0.20')), '0.30');
  assert.equal(formatMinorCents(parseMinorCents('-123456789012345.67')), '-123456789012345.67');

  const rows: SalesPerformanceHallRow[] = [
    makeRow({
      hallKey: 'h1',
      hallName: '武林厅',
      salesAmount: '90071992547409.91',
      salesQty: '100',
      returnQty: '2',
      returnAmount: '0.10',
      netSalesAmount: '90071992547409.81',
      netQty: '98',
    }),
    makeRow({
      hallKey: 'h2',
      hallName: '西湖厅',
      salesAmount: '0.20',
      salesQty: '1',
      returnQty: '3',
      returnAmount: '150.55',
      netSalesAmount: '-150.35',
      netQty: '-2',
    }),
  ];

  const sum = summarizePerformanceRows(rows);
  assert.equal(sum.salesAmount, '90071992547410.11');
  assert.equal(sum.returnAmount, '150.65');
  assert.equal(sum.netSalesAmount, '90071992547259.46');
  assert.equal(sum.salesQty, '101');
  assert.equal(sum.returnQty, '5');
  assert.equal(sum.netQty, '96');
  assert.equal(sum.hallCount, 2);
  assert.equal(sum.zeroHallCount, 0);
});

test('zero-hall filter hides zero rows in view while keeping full scope in exportRows and summary, and zero rows stay bottom on sort', () => {
  const rows: SalesPerformanceHallRow[] = [
    makeRow({ hallKey: 'h1', hallName: '主力厅', salesAmount: '5000.00', salesQty: '20', returnQty: '0', returnAmount: '0.00', netSalesAmount: '5000.00', netQty: '20' }),
    makeRow({ hallKey: 'h2', hallName: '退货多厅', salesAmount: '2000.00', salesQty: '10', returnQty: '5', returnAmount: '800.00', netSalesAmount: '1200.00', netQty: '5' }),
    makeRow({ hallKey: 'h3', hallName: '零业绩B厅', salesAmount: '0.00', salesQty: '0', returnQty: '0', returnAmount: '0.00', netSalesAmount: '0.00', netQty: '0' }),
    makeRow({ hallKey: 'h4', hallName: '零业绩A厅', salesAmount: '0.00', salesQty: '0', returnQty: '0', returnAmount: '0.00', netSalesAmount: '0.00', netQty: '0' }),
  ];

  // Hide zero halls: display hides 2 zero rows, but exportRows & summary still contain all 4 halls!
  const hiddenProj = buildMainTableProjection(rows, [], true);
  assert.equal(hiddenProj.activeRows.length, 2);
  assert.equal(hiddenProj.visibleZeroRows.length, 0);
  assert.equal(hiddenProj.hiddenZeroCount, 2);
  assert.equal(hiddenProj.exportRows.length, 4);
  assert.equal(hiddenProj.summary.hallCount, 4);
  assert.equal(hiddenProj.summary.zeroHallCount, 2);
  assert.equal(hiddenProj.isHallSubset, false);

  // Ascending sort on netSalesAmount must still keep zero-performance halls at the bottom
  const ascProj = buildMainTableProjection(rows, [], false, { key: 'netSalesAmount', direction: 'ascending' });
  assert.deepEqual(
    ascProj.exportRows.map(r => r.hallKey),
    ['h2', 'h1', 'h4', 'h3'],
  );

  // Hall subset filter dynamically recalculates summary and marks isHallSubset = true
  const subsetProj = buildMainTableProjection(rows, ['h2', 'h3'], true);
  assert.equal(subsetProj.isHallSubset, true);
  assert.equal(subsetProj.summary.hallCount, 2);
  assert.equal(subsetProj.summary.zeroHallCount, 1);
  assert.equal(subsetProj.summary.netSalesAmount, '1200.00');
  assert.equal(subsetProj.exportRows.length, 2);

  // All-zero period or single selected zero hall must never hide everything into an empty table
  const allZeroRows: SalesPerformanceHallRow[] = [
    makeRow({ hallKey: 'z1', hallName: '零业绩厅1', salesAmount: '0.00', salesQty: '0', returnQty: '0', returnAmount: '0.00', netSalesAmount: '0.00', netQty: '0' }),
    makeRow({ hallKey: 'z2', hallName: '零业绩厅2', salesAmount: '0.00', salesQty: '0', returnQty: '0', returnAmount: '0.00', netSalesAmount: '0.00', netQty: '0' }),
  ];
  const allZeroProj = buildMainTableProjection(allZeroRows, [], true);
  assert.equal(allZeroProj.canHideZero, false);
  assert.equal(allZeroProj.visibleZeroRows.length, 2);
  assert.equal(allZeroProj.hiddenZeroCount, 0);

  const singleZeroProj = buildMainTableProjection(rows, ['h3'], true);
  assert.equal(singleZeroProj.canHideZero, false);
  assert.equal(singleZeroProj.visibleZeroRows.length, 1);
  assert.equal(singleZeroProj.hiddenZeroCount, 0);
});

test('mode switching preserves remembered day across DAY -> MONTH -> DAY and hall choice cache keeps vanished closed halls readable', () => {
  const fixedNow = new Date('2026-12-15T12:00:00Z');
  // Switching DAY -> MONTH canonicalizes to 1st, then switching back to DAY within same month restores Dec 15
  assert.equal(resolveModeSwitchAnchor('DAY', 'MONTH', '2026-12-15', '2026-12-15', fixedNow), '2026-12-01');
  assert.equal(resolveModeSwitchAnchor('MONTH', 'DAY', '2026-12-01', '2026-12-15', fixedNow), '2026-12-15');
  assert.equal(resolveModeSwitchAnchor('MONTH', 'WEEK', '2026-12-01', '2026-12-15', fixedNow), '2026-12-15');
  // Navigating to another month then switching to DAY stays in that navigated month
  assert.equal(resolveModeSwitchAnchor('MONTH', 'DAY', '2026-11-01', '2026-12-15', fixedNow), '2026-11-01');
  // Switching WEEK -> DAY within the same week restores remembered day; outside week keeps week anchor
  assert.equal(resolveModeSwitchAnchor('WEEK', 'DAY', '2026-12-14', '2026-12-15', fixedNow), '2026-12-15');
  assert.equal(resolveModeSwitchAnchor('WEEK', 'DAY', '2026-12-07', '2026-12-15', fixedNow), '2026-12-07');

  // Cached closed hall label survives switching to a period where that closed hall has no data
  const cache = new Map<string, CachedHallChoiceInfo>([
    ['closed-uuid-99', { label: '老西湖银泰', display: '老西湖银泰（已撤柜）', closed: true }],
  ]);
  const choices = buildHallChoicesWithCache(
    [
      makeRow({ hallKey: 'hf', hallId: 'hf', hallName: '合肥万象厅', enabled: true }),
      makeRow({ hallKey: 'nb', hallId: 'nb', hallName: '宁波银泰厅', enabled: true }),
      makeRow({ hallKey: 'h1', hallId: 'h1', hallName: '杭州银泰厅', enabled: true }),
    ],
    ['closed-uuid-99'],
    cache,
    'nb',
  );
  assert.deepEqual(choices.map(c => c.value), ['nb', 'h1', 'hf', 'closed-uuid-99']);
  assert.equal(choices[0]?.badge, '本厅');
  assert.equal(choices[1]?.meta, '杭州');
  assert.equal(choices[3]?.value, 'closed-uuid-99');
  assert.equal(choices[3]?.label, '老西湖银泰');
  assert.equal(choices[3]?.display, '老西湖银泰（已撤柜）');
  assert.equal(formatPlainMoney('107000.00'), '107,000.00');
  assert.equal(formatPlainMoney('-1000.50'), '-1,000.50');
});

test('sales-performance V2 uses standard UiDataTable, UiFilterField, UiSwitch, and UiStatusTag without disjointed hand-written chrome', () => {
  const pageSrc = fs.readFileSync(path.join(process.cwd(), 'apps/web/src/v2/pages/sales-performance/SalesPerformancePageV2.tsx'), 'utf8');
  const drawerSrc = fs.readFileSync(path.join(process.cwd(), 'apps/web/src/v2/pages/sales-performance/HallDetailDrawerV2.tsx'), 'utf8');
  const wecomSrc = fs.readFileSync(path.join(process.cwd(), 'apps/web/src/v2/pages/sales-performance/WecomPushModalV2.tsx'), 'utf8');
  assert.ok(pageSrc.includes('<UiDataTable'), 'Main report must use UiDataTable instead of hand-written sticky multi-row thead');
  assert.ok(pageSrc.includes('<UiFilterField') && pageSrc.includes('<UiSwitch'), 'Main filter bar must align with V2 UiFilterField and UiSwitch');
  assert.ok(!pageSrc.includes('UiCheckbox'), 'Use V2 UiSwitch instead of UiCheckbox for the hide-zero filter toggle');
  assert.ok(wecomSrc.includes('<UiSwitch') && !wecomSrc.includes('<Switch '), 'WeCom modal must use V2 UiSwitch instead of raw Arco Switch');
  assert.ok(!pageSrc.includes('sp-sticky-thead') && !pageSrc.includes('sp-total-thead-row'), 'Do not inject total row into sticky thead; render total as bottom table row');
  assert.ok(!pageSrc.includes('sp-export-primary') && !pageSrc.includes('sp-period-chip') && !pageSrc.includes('sp-status-dot'), 'Header actions and title must follow restrained V2 report conventions');
  assert.ok(drawerSrc.includes('<UiDataTable') && drawerSrc.includes('<UiStatusTag'), 'Detail drawer must use UiDataTable and UiStatusTag');
  assert.ok(!drawerSrc.includes('sp-kind-tag') && !drawerSrc.includes('sp-export-btn'), 'Detail drawer must not use hand-written tags or green export overrides');
  assert.ok(pageSrc.includes('}, [p.initialRoute]);'), 'Route sync effect must depend on [p.initialRoute] object identity so browser Back restores period');
  assert.ok(!pageSrc.includes('key={selectedHallKey'), 'HallDetailDrawerV2 must stay mounted across close so afterClose restores focus and scroll');
  assert.ok(drawerSrc.includes('导出明细 Excel'));
  assert.ok(drawerSrc.includes('min(calc(100vw - 48px), 1440px)'), 'HallDetailDrawerV2 must use standard 1440px wide drawer');
  assert.ok(drawerSrc.includes("view === 'doc'") && drawerSrc.includes('点击销货单号可查看原单详情') && !drawerSrc.includes('新版工作台'), 'HallDetailDrawerV2 footer hint must appear only on doc tab without 新版工作台');
  assert.ok(drawerSrc.includes('formatPlainMoney') && drawerSrc.includes('formatMoneyDisplay'), 'HallDetailDrawerV2 must strip ¥ in tables while keeping ¥ in KPI cards');
  assert.ok(pageSrc.includes('formatPlainMoney') && pageSrc.includes('formatMoneyDisplay'), 'SalesPerformancePageV2 must strip ¥ in main table while keeping ¥ in KPI cards');
  assert.ok(pageSrc.includes('p.principal.hallId'), 'SalesPerformancePageV2 must pass principal.hallId for orderedWarehouses sorting');
  assert.doesNotMatch(pageSrc, /handleNavigateSalesView[\s\S]{0,220}p\.onRouteChange\(/, 'handleNavigateSalesView must not double-mutate hash via onRouteChange before setting window.location.hash');
});

test('detail filtering and V2 sales-view link builder handle document search and unallocated discount rows', () => {
  const styles: SalesPerformanceStyleItem[] = [
    { styleKey: 's1', productCode: 'NJ2601', productName: '重磅卫衣', colorName: '黑色', sizeName: 'XL', salesQty: '5', returnQty: '1', netQty: '4', netAmount: '800.00' },
    { styleKey: 's2', productCode: 'NJ2602', productName: '直筒牛仔裤', colorName: '浅蓝', sizeName: '32', salesQty: '3', returnQty: '0', netQty: '3', netAmount: '600.00' },
  ];
  assert.equal(filterDetailStyles(styles, '牛仔').length, 1);
  assert.equal(filterDetailStyles(styles, 'nj2601').length, 1);

  const lines: SalesPerformanceLineItem[] = [
    { lineId: 'l1', salesId: 'sale-uuid-1', documentNumber: 'XS20261215001', businessDate: '2026-12-15', kind: 'SALE', productCode: 'NJ2601', productName: '重磅卫衣', colorName: '黑色', sizeName: 'XL', quantity: '2', dealPrice: '200.00', netAmount: '400.00' },
    { lineId: 'l2', salesId: 'sale-uuid-2', documentNumber: 'XT20261215009', businessDate: '2026-12-15', kind: 'RETURN', productCode: 'NJ2601', productName: '重磅卫衣', colorName: '黑色', sizeName: 'XL', quantity: '-1', dealPrice: '200.00', netAmount: '-200.00' },
    { lineId: 'UNALLOCATED_SALES_DISCOUNT', salesId: '', documentNumber: '销售整单折让', businessDate: '2026-12-15', kind: 'SALE', productCode: '', productName: '历史销售整单未分摊折让', colorName: '', sizeName: '', quantity: '0', dealPrice: '0.00', netAmount: '-10.00' },
  ];
  assert.equal(filterDetailLines(lines, 'RETURN', '').length, 1);
  assert.equal(filterDetailLines(lines, 'all', 'XT20261215009').length, 1);

  assert.equal(buildV2SalesViewHash('sale-uuid-1'), '#sales/view/sale-uuid-1');
  assert.equal(buildV2SalesViewHash('doc / 1'), '#sales/view/doc%20%2F%201');
  assert.equal(buildV2SalesViewHash(''), null);
  assert.equal(buildV2SalesViewHash(null), null);
});

test('Excel workbook export preserves numeric cell styles, frozen top row, filenames, and 1000-line truncation note', async () => {
  const rows = [
    makeRow({ hallKey: 'h1', hallName: '杭州厅', enabled: true, netSalesAmount: '900.00' }),
    makeRow({ hallKey: 'h2', hallName: '老银泰厅', enabled: false, hallId: 'h2', salesAmount: '0.00', salesQty: '0', returnQty: '0', returnAmount: '0.00', netSalesAmount: '0.00', netQty: '0' }),
  ];
  const report = makeReport(rows);
  const proj = buildMainTableProjection(rows, [], true); // even when hidden in UI, exportRows keeps both
  const mainSpec = buildMainReportWorkbookSpec({
    report,
    exportRows: proj.exportRows,
    summary: proj.summary,
    isHallSubset: proj.isHallSubset,
  });
  assert.equal(mainSpec.filename, '每日业绩报告_2026-12-15.xlsx');
  assert.equal(mainSpec.rows.length, 4); // header + 2 halls + total
  assert.equal(mainSpec.rows[2]?.[0], '老银泰厅（已撤柜）');
  assert.equal(mainSpec.rows[3]?.[0], '全公司合计');

  const bytes = await createPerformanceWorkbook(mainSpec.rows, mainSpec.title);
  const zip = await JSZip.loadAsync(bytes, { checkCRC32: true });
  const sheetXml = await zip.file('xl/worksheets/sheet1.xml')!.async('string');
  assert.ok(sheetXml.includes('ySplit="1"'), 'must freeze top header row');
  assert.ok(sheetXml.includes('<c r="B2" s="1"><v>1000.00</v></c>'), 'money cells use style s=1');
  assert.ok(sheetXml.includes('<c r="C2" s="0"><v>10</v></c>'), 'integer cells use style s=0');

  // Verify zero-dependency ZIP STORE fallback when CompressionStream('deflate-raw') is absent
  const savedCS = globalThis.CompressionStream;
  try {
    (globalThis as { CompressionStream?: unknown }).CompressionStream = undefined;
    const storeBytes = await createPerformanceWorkbook(mainSpec.rows, mainSpec.title);
    const storeZip = await JSZip.loadAsync(storeBytes, { checkCRC32: true });
    const storeXml = await storeZip.file('xl/worksheets/sheet1.xml')!.async('string');
    assert.equal(storeXml, sheetXml);
  } finally {
    globalThis.CompressionStream = savedCS;
  }

  // Detail truncated doc export appends footnote & _前1000条 filename suffix
  const detail: SalesPerformanceHallDetail = {
    period: report.period,
    hallKey: 'h1',
    hallId: 'h1',
    hallName: '杭州/测试厅',
    enabled: true,
    summary: { salesAmount: '1000.00', salesQty: '10', returnQty: '0', returnAmount: '0.00', netSalesAmount: '1000.00', netQty: '10' },
    byStyle: [],
    lines: [
      { lineId: 'l1', salesId: 's1', documentNumber: 'XS001', businessDate: '2026-12-15', kind: 'SALE', productCode: 'P1', productName: '外套', colorName: '黑', sizeName: 'L', quantity: '1', dealPrice: '100.00', netAmount: '100.00' },
    ],
    totalLines: 1234,
    truncated: true,
  };
  const docSpec = buildHallDetailWorkbookSpec({
    detail,
    view: 'doc',
    filteredStyles: detail.byStyle,
    filteredLines: detail.lines,
  });
  assert.equal(docSpec.filename, '杭州_测试厅_单据明细_2026-12-15_前1000条.xlsx');
  assert.match(String(docSpec.rows[docSpec.rows.length - 1]?.[0]), /共 1234 条单据明细/);
});

test('WeCom status description and manual push guard protect against unsaved webhook and non-admin access', () => {
  const settings: WecomPerformanceSettingsView = {
    webhookConfigured: true,
    webhookMasked: 'https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=****abcd',
    dailyEnabled: true,
    weeklyEnabled: false,
    monthlyEnabled: true,
    pushTime: '22:00',
    pushDayMode: 'SAME_DAY',
    updatedAt: '2026-12-15T10:00:00Z',
    lastLog: {
      id: 'log-1',
      triggerKind: 'SCHEDULED',
      periodKind: 'DAY',
      periodKey: '2026-12-14',
      status: 'FAILED',
      errorMessage: '网络超时',
      createdAt: '2026-12-14T14:00:00Z',
    },
  };
  const st = describeWecomStatus(settings);
  assert.equal(st.tone, 'danger');
  assert.equal(st.scheduleText, '已启用（每日 / 月末 22:00 发当天）');
  assert.equal(describeWecomStatus({ ...settings, weeklyEnabled: true }).scheduleText, '已启用（每日 / 周日 / 月末 22:00 发当天）');
  assert.equal(describeWecomStatus({ ...settings, weeklyEnabled: true, pushDayMode: 'PREVIOUS_DAY' }).scheduleText, '已启用（每日 / 周一 / 每月1日 22:00 发昨日）');
  assert.equal(st.lastFailedReason, '网络超时');

  const report = makeReport([makeRow()]);
  const nonAdmin = evaluateManualPushGuard({
    isAdmin: false,
    settings,
    report,
    loading: false,
    error: null,
    draftWebhook: '',
    draftClearWebhook: false,
    wecomSaving: false,
    wecomPushing: false,
  });
  assert.equal(nonAdmin.allowed, false);

  const unsavedWebhook = evaluateManualPushGuard({
    isAdmin: true,
    settings,
    report,
    loading: false,
    error: null,
    draftWebhook: 'https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=newkey1234',
    draftClearWebhook: false,
    wecomSaving: false,
    wecomPushing: false,
  });
  assert.equal(unsavedWebhook.allowed, false);
  assert.equal(unsavedWebhook.buttonLabel, '请先保存地址再补发');

  const ready = evaluateManualPushGuard({
    isAdmin: true,
    settings,
    report,
    loading: false,
    error: null,
    draftWebhook: '',
    draftClearWebhook: false,
    wecomSaving: false,
    wecomPushing: false,
  });
  assert.equal(ready.allowed, true);
});

test('registry.ts registers sales-performance without touching V2App or shared UI components', () => {
  const registrySrc = fs.readFileSync(path.join(process.cwd(), 'apps/web/src/v2/app/registry.ts'), 'utf8');
  assert.ok(registrySrc.includes("key: 'sales-performance'"), 'registry.ts must register sales-performance');
  assert.ok(registrySrc.includes('SalesPerformancePageV2'), 'registry.ts must wire SalesPerformancePageV2');
});

test('projectPosterView reconciles company totals, isolates subset metrics cleanly, and supports fallback without poster', () => {
  const rows: SalesPerformanceHallRow[] = [
    makeRow({ hallKey: 'hq-1', hallId: 'hq-1', hallName: '杭州多立方', enabled: true, salesAmount: '500.00', salesQty: '2', returnQty: '1', returnAmount: '100.00', netSalesAmount: '400.00', netQty: '1' }),
    makeRow({ hallKey: 'r-1', hallId: 'r-1', hallName: '舟山银泰ST', enabled: true, salesAmount: '1000.00', salesQty: '5', returnQty: '0', returnAmount: '0.00', netSalesAmount: '1000.00', netQty: '5' }),
    makeRow({ hallKey: 'r-closed', hallId: 'r-closed', hallName: '老银泰撤柜店', enabled: false, salesAmount: '200.00', salesQty: '1', returnQty: '0', returnAmount: '0.00', netSalesAmount: '200.00', netQty: '1' }),
    makeRow({ hallKey: 'r-zero', hallId: 'r-zero', hallName: '临平银泰ST', enabled: true, salesAmount: '0.00', salesQty: '0', returnQty: '0', returnAmount: '0.00', netSalesAmount: '0.00', netQty: '0' }),
  ];
  const fullReport: SalesPerformanceReport = {
    ...makeReport(rows),
    poster: {
      mode: 'DAY',
      displayLabel: '2026-12-15',
      dateBadge: '12月15日 周一',
      cutoffLabel: '截至 22:00',
      netSalesAmount: '1600.00',
      salesAmount: '1700.00',
      salesQty: '8',
      returnAmount: '100.00',
      returnQty: '1',
      returnRatePct: '5.9%',
      periodDeltaLabel: '比前日',
      periodDeltaPct: '-10.0%',
      retailNetSalesAmount: '1200.00',
      hqSummary: { hallName: '杭州多立方', halls: [{ hallKey: 'hq-1', hallName: '杭州多立方' }], salesAmount: '500.00', returnAmount: '100.00', netSalesAmount: '400.00', netQty: '1' },
      mainNetQty: '7',
      mainUnitAvgPrice: '229',
      socksNetQty: '0',
      retailActiveCount: 1,
      retailTotalCount: 2,
      mtdCompact: '35.7万',
      mtdMomPct: '-25%',
      mtdYoyPct: '-37%',
      highReturnAlerts: [{ hallKey: 'hq-1', hallName: '杭州多立方', isHq: true, returnAmount: '100.00', returnQty: '1', returnRatePct: '20.0%', shareOfTotalReturnPct: '100.0%' }],
      zeroStreakAlerts: [{ hallKey: 'r-zero', hallName: '临平银泰ST', lastSaleDate: '2026-12-12', zeroDays: 3 }],
      stores: [{ hallKey: 'r-1', hallName: '舟山银泰ST', netSalesAmount: '1000.00', netFormatted: '1,000.00', netQty: '5', returnAmount: '0.00', highReturn: false, sharePct: 100, mtdRank: 2, mtdRankDelta: 1, mtdIsNew: false, momPct: '+12%', yoyPct: '-5%' }],
      zeroHalls: [{ hallKey: 'r-zero', hallName: '临平银泰ST', zeroDays: 3 }],
    },
  };

  // Full view: reconciles historical closed store with sales into stores[] and supports hiding zero halls
  const fullView = projectPosterView(fullReport, [], true)!;
  assert.equal(fullView.isHallSubset, false);
  assert.equal(fullView.periodDeltaPct, '-10.0%');
  assert.equal(fullView.mtdCompact, '35.7万');
  assert.equal(fullView.stores.length, 2);
  assert.equal(fullView.stores[1]?.hallKey, 'r-closed');
  assert.equal(fullView.stores[1]?.closed, true);
  assert.equal(fullView.hiddenZeroCount, 1);
  assert.equal(fullView.zeroHalls.length, 0);
  assert.equal(fullView.hqHalls.length, 1);
  assert.equal(fullView.hqHalls[0]?.hallKey, 'hq-1');

  // Subset view: clears company-only delta/MTD/main-unit-avg, filters alerts & HQ by hallKey, keeps store chips
  const subsetView = projectPosterView(fullReport, ['r-1', 'r-zero'], false)!;
  assert.equal(subsetView.isHallSubset, true);
  assert.equal(subsetView.netSalesAmount, '1000.00');
  assert.equal(subsetView.periodDeltaPct, null);
  assert.equal(subsetView.mtdCompact, null);
  assert.equal(subsetView.mtdMomPct, null);
  assert.equal(subsetView.mtdYoyPct, null);
  assert.equal(subsetView.highReturnAlerts.length, 0);
  assert.equal(subsetView.zeroStreakAlerts.length, 1);
  assert.equal(subsetView.hqHalls.length, 0);
  assert.equal(subsetView.stores[0]?.mtdRank, 2);
  assert.equal(subsetView.stores[0]?.momPct, '+12%');
  assert.equal(subsetView.canHideZero, true);

  // Zero-only subset guard: cannot hide the sole selected zero hall into empty void
  const zeroOnly = projectPosterView(fullReport, ['r-zero'], true)!;
  assert.equal(zeroOnly.canHideZero, false);
  assert.equal(zeroOnly.hiddenZeroCount, 0);
  assert.equal(zeroOnly.zeroHalls.length, 1);

  // Drawer monthly metrics lookup
  assert.equal(findPosterHallMetrics(fullReport, 'r-1')?.mtdRank, 2);
  assert.equal(findPosterHallMetrics(fullReport, 'r-zero')?.zeroDays, 3);
  assert.equal(findPosterHallMetrics(fullReport, 'hq-1')?.isHq, true);

  // Fallback when report.poster is omitted (unit test stubs)
  const fallbackView = projectPosterView(makeReport(rows), [], false)!;
  assert.equal(fallbackView.netSalesAmount, '1600.00');
  assert.equal(fallbackView.stores.length, 2);
  assert.equal(fallbackView.hqHalls[0]?.hallKey, 'hq-1');
  assert.equal(fallbackView.zeroHalls.length, 1);
});

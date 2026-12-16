import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import test from 'node:test';
import { build } from 'esbuild';
import {
  categoryGroups,
  type AnalysisListFilter,
  type AnalysisProduct,
  type Hall,
} from '../../../packages/application/src/merchandise-analysis-contracts.ts';
import {
  analysisContext,
  assessCapacity,
  buildAnalysisList,
  resolveAnalysisDates,
} from '../../../packages/application/src/merchandise-analysis-engine.ts';
import { emptyHallFacts, projectProduct, type HallFacts } from '../../../packages/application/src/merchandise-analysis-projection.ts';
import { canAccessRoute, canAccessRouteForRole } from '../src/v2/app/route-registry-core.ts';
import {
  ALL_HALLS_SENTINEL,
  applyCategoryFilter,
  applyHallFilter,
  applyKeywordSearch,
  applyRoleFilter,
  buildHallSelectChoices,
  buildInventoryProductHash,
  canAccessDispatchAnalysis,
  computeProductHallRows,
  DEFAULT_DISPATCH_FILTERS,
  exitKeywordSearch,
  filterVisibleRoutes,
  formatCellsStock,
  formatTableMoney,
  sanitizeFiltersForProfit,
  shouldShowTrendPct,
  sumCellsStock,
} from '../src/v2/pages/dispatch/model.ts';

test('v2 dispatch route registry and role boundary enforce ADMIN/WAREHOUSE/FINANCE only', () => {
  const registrySrc = fs.readFileSync(path.join(process.cwd(), 'apps/web/src/v2/app/registry.ts'), 'utf8');
  assert.ok(registrySrc.includes("key: 'dispatch-reference'"), 'registry.ts must register dispatch-reference');
  assert.ok(registrySrc.includes('DispatchPageV2'), 'registry.ts must wire DispatchPageV2');

  assert.equal(canAccessRouteForRole('dispatch-reference', 'ADMIN'), true);
  assert.equal(canAccessRouteForRole('dispatch-reference', 'WAREHOUSE'), true);
  assert.equal(canAccessRouteForRole('dispatch-reference', 'FINANCE'), true);
  assert.equal(canAccessRouteForRole('dispatch-reference', 'SALESPERSON'), false);

  assert.equal(canAccessDispatchAnalysis({ role: 'ADMIN' }), true);
  assert.equal(canAccessDispatchAnalysis({ role: 'WAREHOUSE' }), true);
  assert.equal(canAccessDispatchAnalysis({ role: 'FINANCE' }), true);
  assert.equal(canAccessDispatchAnalysis({ role: 'SALESPERSON' }), false);
  assert.equal(canAccessRoute('dispatch-reference', { role: 'SALESPERSON', roles: ['SALESPERSON', 'FINANCE'] }), true);
});

test('v2 dispatch model enforces canViewProfit sanitization, keyword restore, hall ordering, and BigInt stock math', () => {
  const profitFilters = { ...DEFAULT_DISPATCH_FILTERS, role: 'profit' as const, sortCol: 'margin' as const };
  assert.deepEqual(sanitizeFiltersForProfit(profitFilters, true), profitFilters);
  assert.equal(sanitizeFiltersForProfit(profitFilters, false).role, 'best');
  assert.equal(sanitizeFiltersForProfit(profitFilters, false).sortCol, '');
  assert.equal(applyRoleFilter(DEFAULT_DISPATCH_FILTERS, 'profit', false).role, 'best');

  // Preserve hallId / seasonIds / role / catGroup during keyword search and restore cleanly on exit
  let f = applyHallFilter(DEFAULT_DISPATCH_FILTERS, 'hall-hz');
  f = { ...f, seasonIds: ['winter'] };
  f = applyRoleFilter(f, 'shortage', true);
  f = applyCategoryFilter(f, 'warm');
  const searched = applyKeywordSearch(f, '  33001  ');
  assert.equal(searched.keyword, '33001');
  assert.equal(searched.hallId, 'hall-hz');
  assert.deepEqual(searched.seasonIds, ['winter']);
  assert.equal(searched.role, 'shortage');
  assert.equal(searched.catGroup, 'warm');
  const restored = exitKeywordSearch(searched);
  assert.equal(restored.keyword, '');
  assert.equal(restored.hallId, 'hall-hz');
  assert.deepEqual(restored.seasonIds, ['winter']);
  assert.equal(restored.role, 'shortage');
  assert.equal(restored.catGroup, 'warm');

  // Hall ordering: "全部营业厅" first -> employee hall -> main warehouse -> Hangzhou -> Zhejiang -> other provinces
  const halls: Hall[] = [
    { hallId: 'hf', hallName: '合肥万象厅', city: '合肥' },
    { hallId: 'nb', hallName: '宁波银泰厅', city: '宁波' },
    { hallId: 'hz', hallName: '杭州武林厅', city: '杭州' },
    { hallId: 'wx', hallName: '无锡恒隆厅', city: '无锡' },
  ];
  const ordered = buildHallSelectChoices(halls, 'nb');
  assert.deepEqual(ordered.map(c => c.value), [ALL_HALLS_SENTINEL, 'nb', 'hz', 'hf', 'wx']);
  assert.equal(ordered[0]?.label, '全部营业厅');
  assert.equal(ordered[1]?.badge, '我的厅');
  const orderedWithMain = buildHallSelectChoices(
    [
      { hallId: 'hz-a', hallName: '杭州武林厅', city: '杭州' },
      { hallId: 'main', hallName: '杭州多立方总仓', city: '杭州' },
      { hallId: 'nb', hallName: '宁波银泰厅', city: '宁波' },
    ],
    null,
    'main',
  );
  assert.deepEqual(orderedWithMain.map(c => c.value), [ALL_HALLS_SENTINEL, 'main', 'hz-a', 'nb']);
  assert.equal(formatTableMoney(107000), '107,000.00');
  assert.equal(formatTableMoney(-1000.5), '-1,000.50');
  assert.equal(formatTableMoney(null), '—');
  assert.equal(applyHallFilter(applyHallFilter(DEFAULT_DISPATCH_FILTERS, 'hz'), ALL_HALLS_SENTINEL).hallId, null);

  // Static guardrails: reuse shared warehouse-region, V2 standard 1440px drawer width, no ¥ in table cells
  const dispatchDir = path.join(process.cwd(), 'apps/web/src/v2/pages/dispatch');
  const modelSrc = fs.readFileSync(path.join(dispatchDir, 'model.ts'), 'utf8');
  const drawerSrc = fs.readFileSync(path.join(dispatchDir, 'DispatchProductDrawerV2.tsx'), 'utf8');
  const tableSrc = fs.readFileSync(path.join(dispatchDir, 'DispatchRankingTableV2.tsx'), 'utf8');
  assert.ok(modelSrc.includes('warehouse-region.ts') && !modelSrc.includes('REGION_RULES'), 'dispatch/model.ts must reuse shared warehouse-region.ts instead of duplicating REGION_RULES');
  assert.ok(drawerSrc.includes('min(calc(100vw - 48px), 1440px)') && drawerSrc.includes('formatTableMoney'), 'DispatchProductDrawerV2 must use standard 1440px wide drawer and plain table money');
  assert.ok(tableSrc.includes('formatTableMoney') && !tableSrc.includes('formatMoney('), 'DispatchRankingTableV2 must render plain table money without ¥');

  // Small-base 14d momentum noise suppression
  assert.equal(shouldShowTrendPct(2, 1, 100), false, 'small base 2 vs 1 should suppress +100% noise');
  assert.equal(shouldShowTrendPct(1, 2, -50), false, 'small base 1 vs 2 should suppress -50% noise');
  assert.equal(shouldShowTrendPct(6, 3, 100), true, 'sufficient base >=5 should display momentum %');
  assert.equal(shouldShowTrendPct(8, 8, 0), false, 'flat 0% should stay silent');

  // BigInt exact stock sum and null propagation
  const max = Number.MAX_SAFE_INTEGER;
  assert.equal(
    sumCellsStock([
      { skuId: '1', colorId: 'c', fitId: 'f', sizeId: 's1', transferable: true, stock: max, sold: 0, isHot: false, isMissing: false },
      { skuId: '2', colorId: 'c', fitId: 'f', sizeId: 's2', transferable: true, stock: 2, sold: 0, isHot: false, isMissing: false },
      { skuId: '3', colorId: 'c', fitId: 'f', sizeId: 's3', transferable: true, stock: -max, sold: 0, isHot: false, isMissing: false },
    ]),
    2n,
  );
  assert.equal(
    formatCellsStock([
      { skuId: '1', colorId: 'c', fitId: 'f', sizeId: 's1', transferable: true, stock: 3, sold: 0, isHot: false, isMissing: false },
      { skuId: '2', colorId: 'c', fitId: 'f', sizeId: 's2', transferable: true, stock: null, sold: 0, isHot: false, isMissing: false },
    ]),
    '—',
  );

  // Inventory deep link helper
  assert.equal(
    buildInventoryProductHash({ productId: 'prod-1', productCode: 'XY33001' }),
    '#inventory?productId=prod-1&productLabel=XY33001',
  );
});

const TEST_HALLS: readonly Hall[] = [
  { hallId: 'hall-hz', hallName: '杭州武林厅', city: '杭州' },
  { hallId: 'hall-yw', hallName: '义乌银泰厅', city: '金义' },
  { hallId: 'hall-yk', hallName: '永康厅', city: '金义' },
];
const TEST_SEASONS = ['春', '夏', '秋', '冬'].map(name => ({ id: name, name }));
const TEST_SIZE_COLS = [{ sizeId: 'M', sizeName: '170/M', displayOrder: 0 }];
const TEST_SPECS = [
  { transferable: true, colorId: '黑', fitId: 'A', sizeId: 'M', skuId: '黑A' },
  { transferable: true, colorId: '黑', fitId: 'B', sizeId: 'M', skuId: '黑B' },
  { transferable: true, colorId: '白', fitId: 'A', sizeId: 'M', skuId: '白A' },
];

function buildMockResponse(url: URL, canViewProfit: boolean) {
  const meta = {
    sourceWarehouseId: 'wh-main',
    sourceWarehouseName: '多立方总仓',
    canViewProfit,
    halls: TEST_HALLS,
    seasons: TEST_SEASONS,
    categoryGroups,
  };
  if (url.pathname.endsWith('/meta')) return meta;
  const params = Object.fromEntries(url.searchParams);
  const f = {
    ...params,
    ...resolveAnalysisDates((params.period as AnalysisListFilter['period']) || '90d', '2026-12-15T00:00:00Z', params.startDate, params.endDate),
    canViewProfit,
    hallId: params.hallId ?? null,
    seasonIds: url.searchParams.getAll('seasonIds'),
    keyword: params.keyword ?? '',
    catGroup: (params.catGroup as AnalysisListFilter['catGroup']) || 'all',
    role: (params.role as AnalysisListFilter['role']) || 'best',
    sortCol: (params.sortCol as AnalysisListFilter['sortCol']) || '',
    page: Number(params.page || '1'),
    pageSize: Number(params.pageSize || '50') as 20 | 50 | 100,
  } satisfies AnalysisListFilter;

  const hot: HallFacts = {
    ...emptyHallFacts(),
    sold60d: 8,
    sold: new Map([['黑A', 8n]]),
    stock: new Map([['黑A', 0], ['黑B', 2], ['白A', 1]]),
    marginCents: 26000n,
    revenueCents: 42000n,
    outletStock: null,
  };
  const slow: HallFacts = {
    ...emptyHallFacts(),
    first: '2026-09-01',
    last: '2026-10-01',
    stock: new Map([['黑A', 15], ['黑B', 0], ['白A', 0]]),
    outletStock: 3,
  };
  const zero: HallFacts = {
    ...emptyHallFacts(),
    stock: new Map([['黑A', 0], ['黑B', 0], ['白A', 0]]),
  };
  const wh = new Map([['黑A', 0], ['黑B', 4], ['白A', -2]]);

  const projected = projectProduct({
    base: {
      productId: 'prod-1',
      productName: '鹅绒长款大衣',
      productCode: 'XY33001',
      catGroup: 'warm',
      categoryName: '羽绒服',
      sizeGroupId: 'sg-1',
      cost: 165,
      retailPrice: 899,
      isDualFit: true,
      seasons: TEST_SEASONS,
    },
    soldByColorFit: new Map([['黑/A', 8n]]),
    halls: new Map([
      ['hall-hz', hot],
      ['hall-yw', slow],
      ['hall-yk', zero],
    ]),
    specs: new Map(TEST_SPECS.map(s => [s.skuId, s])),
    wh,
  }, TEST_HALLS, f, meta.sourceWarehouseName);

  const product2 = {
    ...projected.item,
    productId: 'prod-2',
    productCode: 'XY98802',
    productName: '羊毛西服',
    catGroup: 'suit' as const,
    categoryName: '西服',
  };

  if (url.pathname.endsWith('/list')) {
    const items = [projected.item, product2].filter(r => !f.keyword || r.productCode.includes(f.keyword));
    return buildAnalysisList(items, f, TEST_HALLS);
  }

  const productDetail: AnalysisProduct = {
    ...meta,
    ...analysisContext(f, TEST_HALLS),
    ...projected.item,
    matrix: projected.matrix,
    sizeColumns: TEST_SIZE_COLS,
    colors: [{ id: '黑', name: '黑' }, { id: '白', name: '白' }],
    fits: [{ id: 'A', name: 'A版' }, { id: 'B', name: 'B版' }],
    routes: projected.routes,
    halls: projected.stocked,
    unstockedHalls: projected.unstocked.map(h => ({ ...h, ...assessCapacity(7, 1) })),
  };
  return productDetail;
}

test('v2 dispatch route & hall filtering stay aligned with merchandise-analysis engine', () => {
  const product = buildMockResponse(new URL('https://erp.invalid/dispatch-reference/analysis/product/prod-1?period=90d'), true) as AnalysisProduct;
  assert.ok(product.routes.length > 0, 'full product should produce allocation routes');

  const onlyWhite = filterVisibleRoutes(product.routes, s => s.colorId === '白', true);
  assert.equal(onlyWhite.length, 0, 'filtering to 白 color leaves no routes from 黑A');

  const onlyBlackA = filterVisibleRoutes(product.routes, s => s.colorId === '黑' && s.fitId === 'A', true);
  assert.ok(onlyBlackA.length > 0, 'filtering to 黑/A keeps matching route');
  assert.match(onlyBlackA[0]!.note, /整款请切回全部/);

  const hallRowsAll = computeProductHallRows(product, () => true, 'sold');
  assert.equal(hallRowsAll[0]?.hall.hallId, 'hall-hz');
  assert.equal(hallRowsAll[0]?.broken, true);
  const hallRowsB = computeProductHallRows(product, s => s.fitId === 'B', 'stock');
  assert.equal(hallRowsB[0]?.broken, false, 'fit B has no missing size');
});

test('v2 DispatchPageV2 DOM integration: ADMIN & WAREHOUSE profit visibility, no-profit isolation, keyword restore, and drawer spec filtering', async () => {
  const { JSDOM } = createRequire(import.meta.url)('jsdom');
  const bundle = await build({
    stdin: {
      contents: `
        export { createRoot } from 'react-dom/client';
        export { createElement } from 'react';
        export { DispatchPageV2 } from './apps/web/src/v2/pages/dispatch/DispatchPageV2.tsx';
        export { ReadContext } from './apps/web/src/loading/read-scope.ts';
      `,
      resolveDir: process.cwd(),
      loader: 'tsx',
    },
    bundle: true,
    write: false,
    format: 'iife',
    globalName: 'dispatchV2Test',
    jsx: 'automatic',
    define: { 'process.env.NODE_ENV': '"production"' },
    loader: { '.css': 'empty' },
  });

  const scenarios = [
    { label: 'ADMIN', role: 'ADMIN' as const, canViewProfit: true },
    { label: 'WAREHOUSE', role: 'WAREHOUSE' as const, canViewProfit: true },
    { label: 'NO_PROFIT', role: 'FINANCE' as const, canViewProfit: false },
  ] as const;

  for (const { label, role, canViewProfit } of scenarios) {
    const dom = new JSDOM('<div id="root"></div>', {
      url: 'https://erp.invalid/v2/#dispatch-reference',
      pretendToBeVisual: true,
      runScripts: 'outside-only',
    });
    const w = dom.window as unknown as Window & typeof globalThis;
    const doc = w.document;
    w.matchMedia = (() => ({
      matches: false,
      media: '',
      onchange: null,
      addListener: () => {},
      removeListener: () => {},
      addEventListener: () => {},
      removeEventListener: () => {},
      dispatchEvent: () => false,
    })) as unknown as typeof w.matchMedia;
    w.ResizeObserver = class {
      observe() {}
      unobserve() {}
      disconnect() {}
    } as unknown as typeof w.ResizeObserver;
    w.HTMLElement.prototype.scrollTo = () => {};

    const mod = (w as unknown as { eval: (code: string) => any }).eval(bundle.outputFiles[0]!.text + '\ndispatchV2Test');
    const calls: URL[] = [];
    const reads = new mod.ReadContext({
      accountId: `acc-${label}`,
      sessionRevision: 's1',
      permissionRevision: 'p1',
      role,
      roles: [role],
    });
    const session = {
      http: {
        origin: w.location.origin,
        basePath: '',
        async fetch(input: string, init?: RequestInit) {
          const url = new URL(input);
          if (url.pathname.endsWith('/inventory/candidates/query')) {
            assert.equal(init?.method, 'POST');
            const body = JSON.parse(String(init?.body ?? '{}')) as { search?: string; page?: number };
            const all = [
              { id: 'prod-1', code: 'XY33001', name: '鹅绒长款大衣', label: 'XY33001 鹅绒长款大衣' },
              { id: 'prod-2', code: 'XY98802', name: '羊毛西服', label: 'XY98802 羊毛西服' },
            ];
            const search = (body.search ?? '').toLowerCase();
            const items = all.filter(it => !search || it.label.toLowerCase().includes(search));
            return new Response(JSON.stringify({ items, exactTotal: items.length, page: body.page ?? 1 }), {
              status: 200,
              headers: { 'Content-Type': 'application/json', 'x-inventory-read-reference': 'ref-1', 'x-inventory-readiness': 'READY' },
            });
          }
          if (url.pathname.startsWith('/products/')) {
            return new Response(JSON.stringify(null), { status: 200, headers: { 'Content-Type': 'application/json' } });
          }
          assert.equal(init?.method, 'GET');
          calls.push(url);
          if (!canViewProfit && url.searchParams.get('role') === 'profit') {
            throw new Error(`${label} must never request profit role when canViewProfit=false`);
          }
          if (!canViewProfit && ['margin', 'rate'].includes(url.searchParams.get('sortCol') ?? '')) {
            throw new Error(`${label} must never request profit sort when canViewProfit=false`);
          }
          return new Response(JSON.stringify(buildMockResponse(url, canViewProfit)), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          });
        },
      },
      reads,
      onAccessFailure: () => {
        throw new Error('unexpected access failure');
      },
    };

    const root = mod.createRoot(doc.getElementById('root')!);
    root.render(mod.createElement(mod.DispatchPageV2, {
      session,
      principal: { accountId: `acc-${label}`, loginName: label.toLowerCase(), role, roles: [role], hallId: null },
      configuration: { routes: {} },
      initialRoute: { mode: 'list' },
      onRouteChange: () => {},
    }));

    const wait = async (check: () => unknown) => {
      for (let i = 0; i < 180 && !check(); i++) await delay(10);
      assert.ok(check(), `Timed out waiting in role=${role}. Text: ${doc.body.textContent?.slice(0, 500)}`);
    };

    const clickButton = async (selector: string, textIncludes: string) => {
      const btn = Array.from(doc.querySelectorAll<HTMLElement>(selector)).find(el => el.textContent?.includes(textIncludes));
      assert.ok(btn, `Missing element ${selector} matching "${textIncludes}"`);
      btn.click();
      await delay(10);
    };

    try {
      await wait(() => doc.querySelector('.dp-v2-table tbody tr:not([aria-hidden="true"])'));
      assert.equal(calls.at(-1)?.searchParams.get('period'), '90d');

      if (!canViewProfit) {
        assert.doesNotMatch(doc.body.textContent!, /利润款|毛利|占压|进价/);
        // Switch to 压货款 via standard Arco Tabs and verify 进价 and 占压 stay hidden
        await clickButton('.dp-v2-arco-tabs .arco-tabs-header-title', '压货款');
        await wait(() => calls.at(-1)?.searchParams.get('role') === 'overstock');
        await delay(20);
        assert.doesNotMatch(doc.body.textContent!, /占压|进价|毛利/);
        assert.match(doc.body.textContent!, /积压/);
      } else {
        assert.match(doc.body.textContent!, /利润款/);
        assert.match(doc.body.textContent!, /毛利/);
        // Switch to 利润款 via standard Arco Tabs and toggle 毛利率 via standard Arco Radio.Group
        await clickButton('.dp-v2-arco-tabs .arco-tabs-header-title', '利润款');
        await wait(() => calls.at(-1)?.searchParams.get('role') === 'profit');
        await wait(() => doc.querySelector('.dp-v2-profit-sort'));
        await clickButton('.dp-v2-profit-sort .arco-radio-button', '毛利率');
        await wait(() => calls.at(-1)?.searchParams.get('sortCol') === 'rate');

        // Product picker search (same UiProductPicker as inventory) preserves role/category and restores cleanly on exit
        await clickButton('.dp-v2-cat-radio .arco-radio-button', '羽绒/大衣');
        await wait(() => calls.at(-1)?.searchParams.get('catGroup') === 'warm');
        assert.equal(doc.querySelector('h1')?.textContent, '货品分析');
        assert.match(doc.querySelector('.dp-v2-header-dates')?.textContent ?? '', /至/);
        assert.ok(doc.querySelector('.nj-sort-heading svg'), 'sortable column should render V2 SVG sort arrow');
        assert.ok(doc.querySelector('.nj-category-pill'), 'AB双版 should render with V2 .nj-category-pill');

        // Verify UiDateRange matches transfer page shortcuts (今天/昨天/本月/上月/今年/去年)
        doc.querySelector<HTMLButtonElement>('#dp-v2-date')!.click();
        await wait(() => doc.querySelector('.nj-date-panel'));
        assert.match(doc.querySelector('.nj-date-shortcuts')?.textContent ?? '', /今天.*昨天.*本月.*上月.*今年.*去年/);
        await clickButton('.nj-date-shortcuts button', '本月');
        await wait(() => calls.at(-1)?.searchParams.get('period') === 'custom');
        doc.querySelector<HTMLButtonElement>('.nj-date-clear')!.click();
        await wait(() => calls.at(-1)?.searchParams.get('period') === '90d');

        // Search product via UiProductPicker
        const pickerInput = doc.querySelector<HTMLInputElement>('#dp-v2-product')!;
        pickerInput.click();
        const setter = Object.getOwnPropertyDescriptor(w.HTMLInputElement.prototype, 'value')!.set!;
        setter.call(pickerInput, '98802');
        pickerInput.dispatchEvent(new w.Event('input', { bubbles: true }));
        await wait(() => Array.from(doc.querySelectorAll('.nj-product-row button')).some(el => el.textContent?.includes('XY98802')));
        await clickButton('.nj-product-row button', 'XY98802');
        await wait(() => calls.at(-1)?.searchParams.get('keyword') === 'XY98802');
        assert.equal(calls.at(-1)?.searchParams.get('role'), 'best');
        assert.equal(calls.at(-1)?.searchParams.get('catGroup'), 'all');
        assert.match(doc.body.textContent!, /搜「XY98802」/);
        assert.ok(doc.querySelector('.dp-v2-disabled-select svg.nj-original-caret'), 'search-paused season select should render trailing caret');

        await clickButton('.dp-v2-search-status button', '退出搜索');
        await wait(() => !calls.at(-1)?.searchParams.has('keyword') && calls.at(-1)?.searchParams.get('role') === 'profit');
        assert.equal(calls.at(-1)?.searchParams.get('catGroup'), 'warm');
      }

      // Open product detail drawer
      await clickButton('.dp-v2-arco-tabs .arco-tabs-header-title', '畅销款');
      await wait(() => calls.at(-1)?.searchParams.get('role') === 'best' && doc.querySelector('button[aria-label="查看 XY33001"]'));
      const viewBtn = doc.querySelector<HTMLButtonElement>('button[aria-label="查看 XY33001"]');
      assert.ok(viewBtn, 'should render view button for XY33001');
      viewBtn.click();
      await wait(() => doc.querySelector('.dp-v2-matrix-table'));
      assert.match(doc.body.textContent!, /鹅绒长款大衣/);
      assert.match(doc.body.textContent!, /调配建议/);
      // Verify warehouse matrix precedes allocation routes (legacy-friendly order)
      const sections = Array.from(doc.querySelectorAll('section.dp-v2-sec')).map(s => s.getAttribute('aria-label'));
      assert.deepEqual(sections, ['总仓现货矩阵', '调配建议', '各营业厅明细']);
      // Verify 特卖仓待核 noise is suppressed while real outlet stock (3件) is kept
      assert.doesNotMatch(doc.body.textContent!, /特卖仓待核/);
      assert.match(doc.body.textContent!, /特卖仓3件/);

      if (!canViewProfit) {
        assert.ok(doc.querySelector('.dp-v2-kpi-strip--3'), `${label} should render 3-column balanced KPI strip when canViewProfit=false`);
        assert.doesNotMatch(doc.body.textContent!, /单件毛利|进价|占压|周期毛利/);
        assert.match(doc.body.textContent!, /吊牌/);
      } else {
        assert.ok(doc.querySelector('.dp-v2-kpi-strip--4'), `${label} should render 4-column KPI strip`);
        assert.match(doc.body.textContent!, /单件毛利/);
        assert.match(doc.body.textContent!, /周期毛利/);
        assert.match(doc.body.textContent!, /占压/);
      }

      // Verify negative warehouse stock (-2) is rendered verbatim and not collapsed to '·'
      assert.match(doc.querySelector('.dp-v2-matrix-table')?.textContent ?? '', /-2/);

      // Full view has 60天0销整撤 for slow donor; spec filter must suppress 整款退仓/整撤/全撤 across entire drawer
      assert.match(doc.body.textContent!, /60天0销整撤/);

      // Filter color to 白 -> routes empty with explicit restore hint, no 整款退仓/整撤/全撤 anywhere
      await clickButton('.dp-v2-spec-bar .arco-radio-button', '白');
      await wait(() => doc.body.textContent?.includes('当前规格无调配建议'));
      assert.match(doc.body.textContent!, /看全部规格/);
      assert.doesNotMatch(doc.body.textContent!, /整款退仓|整撤|全撤/);

      // Filter fit to A版 -> still filtered, must also suppress 整撤 on hall row
      await clickButton('.dp-v2-spec-bar .arco-radio-button', '全部');
      await clickButton('.dp-v2-spec-bar .arco-radio-button', 'A版');
      await wait(() => doc.body.textContent?.includes('仅看所选规格'));
      assert.doesNotMatch(doc.body.textContent!, /整款退仓|整撤|全撤/);
      await clickButton('.dp-v2-spec-notice button', '恢复全部');
      await wait(() => doc.querySelector('.dp-v2-routes-table'));
      assert.match(doc.body.textContent!, /60天0销整撤/);

      // Switch to 未铺 tab via Arco Radio.Group and verify V2 UiDataTable rendering inside drawer
      assert.ok(doc.querySelector('.dp-v2-drawer-table .dp-v2-routes-table'), 'allocation routes should render via V2 UiDataTable');
      assert.ok(doc.querySelector('.dp-v2-routes-table .nj-category-pill'), 'route SKU chip should render via V2 .nj-category-pill');
      assert.match(doc.querySelector('.dp-v2-footer-dates')?.textContent ?? '', /至/);
      await clickButton('.dp-v2-sec-left .arco-radio-button', '未铺');
      await wait(() => doc.body.textContent?.includes('先退旧款再铺'));
      assert.ok(doc.querySelector('.dp-v2-drawer-table .dp-v2-unstocked-table'), 'unstocked halls should render via V2 UiDataTable');
      // Close drawer and verify shortage tab renders V2 UiStatusTag (.nj-status-tag)
      doc.querySelector<HTMLButtonElement>('button[aria-label="关闭详情"]')?.click();
      await clickButton('.dp-v2-arco-tabs .arco-tabs-header-title', '缺货款');
      await wait(() => calls.at(-1)?.searchParams.get('role') === 'shortage' && doc.querySelector('.dp-v2-table .nj-status-tag'));
      assert.ok(doc.querySelector('.dp-v2-table .nj-status-tag'), 'shortage action tag should render via V2 UiStatusTag');
    } finally {
      root.unmount();
      dom.window.close();
    }
  }
});

test('v2 DispatchPageV2 guards stale cross-filter data on error and avoids stuck skeleton when meta fails', async () => {
  const { JSDOM } = createRequire(import.meta.url)('jsdom');
  const bundle = await build({
    stdin: {
      contents: `
        export { createRoot } from 'react-dom/client';
        export { createElement } from 'react';
        export { DispatchPageV2 } from './apps/web/src/v2/pages/dispatch/DispatchPageV2.tsx';
        export { ReadContext } from './apps/web/src/loading/read-scope.ts';
      `,
      resolveDir: process.cwd(),
      loader: 'tsx',
    },
    bundle: true,
    write: false,
    format: 'iife',
    globalName: 'dispatchV2ErrorTest',
    jsx: 'automatic',
    define: { 'process.env.NODE_ENV': '"production"' },
    loader: { '.css': 'empty' },
  });

  const makeDom = () => {
    const dom = new JSDOM('<div id="root"></div>', { url: 'https://erp.invalid/v2/#dispatch-reference', pretendToBeVisual: true, runScripts: 'outside-only' });
    const w = dom.window as unknown as Window & typeof globalThis;
    w.matchMedia = (() => ({ matches: false, media: '', onchange: null, addListener: () => {}, removeListener: () => {}, addEventListener: () => {}, removeEventListener: () => {}, dispatchEvent: () => false })) as unknown as typeof w.matchMedia;
    w.ResizeObserver = class { observe() {} unobserve() {} disconnect() {} } as unknown as typeof w.ResizeObserver;
    w.HTMLElement.prototype.scrollTo = () => {};
    const mod = (w as unknown as { eval: (code: string) => any }).eval(bundle.outputFiles[0]!.text + '\ndispatchV2ErrorTest');
    return { dom, w, doc: w.document, mod };
  };

  // Case 1: meta failure must stop showing loading skeleton
  {
    const { dom, w, doc, mod } = makeDom();
    const reads = new mod.ReadContext({ accountId: 'acc-1', sessionRevision: 's1', permissionRevision: 'p1', role: 'ADMIN', roles: ['ADMIN'] });
    const root = mod.createRoot(doc.getElementById('root')!);
    try {
      root.render(mod.createElement(mod.DispatchPageV2, {
        session: {
          http: { origin: w.location.origin, basePath: '', async fetch() { return new Response(JSON.stringify({ error: { message: '元数据不可用' } }), { status: 500 }); } },
          reads,
          onAccessFailure: () => {},
        },
        principal: { accountId: 'acc-1', loginName: 'admin', role: 'ADMIN', roles: ['ADMIN'], hallId: null },
        configuration: { routes: {} },
        initialRoute: { mode: 'list' },
        onRouteChange: () => {},
      }));
      for (let i = 0; i < 120 && !doc.body.textContent?.includes('元数据不可用'); i++) await delay(10);
      assert.match(doc.body.textContent!, /元数据不可用/);
      assert.equal(doc.querySelector('.nj-table-surface')?.getAttribute('aria-busy'), 'false', 'table must not stay stuck in loading skeleton after meta fails');
    } finally {
      root.unmount();
      dom.window.close();
    }
  }

  // Case 2: switching role when new role request fails must NOT display previous role items
  {
    const { dom, w, doc, mod } = makeDom();
    const reads = new mod.ReadContext({ accountId: 'acc-2', sessionRevision: 's1', permissionRevision: 'p1', role: 'ADMIN', roles: ['ADMIN'] });
    const root = mod.createRoot(doc.getElementById('root')!);
    try {
      root.render(mod.createElement(mod.DispatchPageV2, {
        session: {
          http: {
            origin: w.location.origin,
            basePath: '',
            async fetch(input: string) {
              const url = new URL(input);
              if (url.pathname.endsWith('/list') && url.searchParams.get('role') === 'overstock') {
                return new Response(JSON.stringify({ error: { message: '压货查询超时' } }), { status: 500 });
              }
              return new Response(JSON.stringify(buildMockResponse(url, true)), { status: 200, headers: { 'Content-Type': 'application/json' } });
            },
          },
          reads,
          onAccessFailure: () => {},
        },
        principal: { accountId: 'acc-2', loginName: 'admin', role: 'ADMIN', roles: ['ADMIN'], hallId: null },
        configuration: { routes: {} },
        initialRoute: { mode: 'list' },
        onRouteChange: () => {},
      }));
      for (let i = 0; i < 150 && !doc.querySelector('button[aria-label="查看 XY33001"]'); i++) await delay(10);
      assert.ok(doc.querySelector('button[aria-label="查看 XY33001"]'));
      const overstockBtn = Array.from(doc.querySelectorAll<HTMLElement>('.dp-v2-arco-tabs .arco-tabs-header-title')).find(el => el.textContent?.includes('压货款'))!;
      overstockBtn.click();
      for (let i = 0; i < 150 && !doc.body.textContent?.includes('压货查询超时'); i++) await delay(10);
      assert.match(doc.body.textContent!, /压货查询超时/);
      assert.equal(doc.querySelector('button[aria-label="查看 XY33001"]'), null, 'stale best-seller rows must not render under failed overstock tab');
    } finally {
      root.unmount();
      dom.window.close();
    }
  }
});

import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import test from 'node:test';
import { build } from 'esbuild';
import {
  categoryGroups, type AnalysisListFilter, type AnalysisProduct, type Hall,
} from '../../../packages/application/src/merchandise-analysis-contracts.ts';
import {
  analysisContext, assessCapacity, buildAnalysisList, resolveAnalysisDates,
} from '../../../packages/application/src/merchandise-analysis-engine.ts';
import { emptyHallFacts, projectProduct, type HallFacts } from '../../../packages/application/src/merchandise-analysis-projection.ts';
import { canAccessRoute, canAccessRouteForRole } from '../src/v2/app/route-registry-core.ts';
import {
  ALL_HALLS_SENTINEL, applyActionsFilter, applyCategoryFilter, applyHallFilter, applyKeywordSearch, applyTagsFilter,
  buildHallSelectChoices, buildInventoryProductHash, canAccessDispatchAnalysis, computeUnifiedHallRows,
  DEFAULT_DISPATCH_FILTERS, exitKeywordSearch, filterVisibleRoutes, formatCellsStock, formatTableMoney,
  pickDefaultColorId, sanitizeFiltersForProfit, shouldShowTrendPct, sumCellsStock,
} from '../src/v2/pages/dispatch/model.ts';

test('v2 dispatch route registry and role boundary enforce ADMIN/WAREHOUSE/FINANCE only', () => {
  const registrySrc = fs.readFileSync(path.join(process.cwd(), 'apps/web/src/v2/app/registry.ts'), 'utf8');
  assert.ok(registrySrc.includes("key: 'dispatch-reference'"));
  assert.ok(registrySrc.includes('DispatchPageV2'));
  assert.equal(canAccessRouteForRole('dispatch-reference', 'ADMIN'), true);
  assert.equal(canAccessRouteForRole('dispatch-reference', 'WAREHOUSE'), true);
  assert.equal(canAccessRouteForRole('dispatch-reference', 'FINANCE'), true);
  assert.equal(canAccessRouteForRole('dispatch-reference', 'SALESPERSON'), false);
  assert.equal(canAccessDispatchAnalysis({ role: 'ADMIN' }), true);
  assert.equal(canAccessDispatchAnalysis({ role: 'SALESPERSON' }), false);
  assert.equal(canAccessRoute('dispatch-reference', { role: 'SALESPERSON', roles: ['SALESPERSON', 'FINANCE'] }), true);
});

test('v2 dispatch model enforces canViewProfit sanitization, multi-tag filters, keyword restore, hall ordering, and BigInt stock math', () => {
  const profitFilters = { ...DEFAULT_DISPATCH_FILTERS, role: 'profit' as const, tags: ['profit' as const, 'best' as const], sortCol: 'margin' as const };
  assert.deepEqual(sanitizeFiltersForProfit(profitFilters, true), profitFilters);
  assert.equal(sanitizeFiltersForProfit(profitFilters, false).role, 'all');
  assert.deepEqual(sanitizeFiltersForProfit(profitFilters, false).tags, ['best']);
  assert.equal(sanitizeFiltersForProfit(profitFilters, false).sortCol, 'sold');
  assert.deepEqual(applyTagsFilter(DEFAULT_DISPATCH_FILTERS, ['profit', 'shortage'], false).tags, ['shortage']);
  assert.deepEqual(applyActionsFilter(DEFAULT_DISPATCH_FILTERS, ['missing', 'reorder']).actions, ['missing', 'reorder']);

  let f = applyHallFilter(DEFAULT_DISPATCH_FILTERS, 'hall-hz');
  f = { ...f, seasonIds: ['winter'] };
  f = applyTagsFilter(f, ['shortage'], true);
  f = applyCategoryFilter(f, 'warm');
  const searched = applyKeywordSearch(f, '  33001  ');
  assert.equal(searched.keyword, '33001');
  const restored = exitKeywordSearch(searched);
  assert.equal(restored.keyword, '');
  assert.equal(restored.hallId, 'hall-hz');
  assert.deepEqual(restored.tags, ['shortage']);
  assert.equal(restored.catGroup, 'warm');

  const halls: Hall[] = [
    { hallId: 'hf', hallName: '合肥万象厅', city: '合肥' },
    { hallId: 'nb', hallName: '宁波银泰厅', city: '宁波' },
    { hallId: 'hz', hallName: '杭州武林厅', city: '杭州' },
    { hallId: 'wx', hallName: '无锡恒隆厅', city: '无锡' },
  ];
  const ordered = buildHallSelectChoices(halls, 'nb');
  assert.deepEqual(ordered.map(c => c.value), [ALL_HALLS_SENTINEL, 'nb', 'hz', 'hf', 'wx']);
  assert.equal(ordered[1]?.badge, '我的厅');
  assert.equal(formatTableMoney(107000), '107,000.00');
  assert.equal(formatTableMoney(null), '—');
  assert.equal(applyHallFilter(applyHallFilter(DEFAULT_DISPATCH_FILTERS, 'hz'), ALL_HALLS_SENTINEL).hallId, null);

  const dispatchDir = path.join(process.cwd(), 'apps/web/src/v2/pages/dispatch');
  const modelSrc = fs.readFileSync(path.join(dispatchDir, 'model.ts'), 'utf8');
  const drawerSrc = fs.readFileSync(path.join(dispatchDir, 'DispatchProductDrawerV2.tsx'), 'utf8');
  const tableSrc = fs.readFileSync(path.join(dispatchDir, 'DispatchRankingTableV2.tsx'), 'utf8');
  assert.ok(modelSrc.includes('warehouse-region.ts') && !modelSrc.includes('REGION_RULES'));
  assert.ok(drawerSrc.includes('min(calc(100vw - 48px), 1440px)') && drawerSrc.includes('formatTableMoney'));
  assert.ok(tableSrc.includes('formatTableMoney') && !tableSrc.includes('formatMoney('));
  assert.equal(shouldShowTrendPct(2, 1, 100), false);
  assert.equal(shouldShowTrendPct(6, 3, 100), true);

  const max = Number.MAX_SAFE_INTEGER;
  assert.equal(sumCellsStock([
    { skuId: '1', colorId: 'c', fitId: 'f', sizeId: 's1', transferable: true, stock: max, sold: 0, isHot: false, isMissing: false },
    { skuId: '2', colorId: 'c', fitId: 'f', sizeId: 's2', transferable: true, stock: 2, sold: 0, isHot: false, isMissing: false },
    { skuId: '3', colorId: 'c', fitId: 'f', sizeId: 's3', transferable: true, stock: -max, sold: 0, isHot: false, isMissing: false },
  ]), 2n);
  assert.equal(formatCellsStock([
    { skuId: '1', colorId: 'c', fitId: 'f', sizeId: 's1', transferable: true, stock: 3, sold: 0, isHot: false, isMissing: false },
    { skuId: '2', colorId: 'c', fitId: 'f', sizeId: 's2', transferable: true, stock: null, sold: 0, isHot: false, isMissing: false },
  ]), '—');
  assert.equal(buildInventoryProductHash({ productId: 'prod-1', productCode: 'XY33001' }), '#inventory?productId=prod-1&productLabel=XY33001');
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
    sourceWarehouseId: 'wh-main', sourceWarehouseName: '多立方总仓',
    canViewProfit, halls: TEST_HALLS, seasons: TEST_SEASONS, categoryGroups,
  };
  if (url.pathname.endsWith('/meta')) return meta;
  const params = Object.fromEntries(url.searchParams);
  const f: AnalysisListFilter = {
    ...resolveAnalysisDates((params.period as AnalysisListFilter['period']) || '30d', '2026-12-15T00:00:00Z', params.startDate, params.endDate),
    canViewProfit,
    hallId: params.hallId ?? null,
    seasonIds: url.searchParams.getAll('seasonIds'),
    tags: url.searchParams.getAll('tags') as NonNullable<AnalysisListFilter['tags']>,
    actions: url.searchParams.getAll('actions') as NonNullable<AnalysisListFilter['actions']>,
    keyword: params.keyword ?? '',
    catGroup: (params.catGroup as AnalysisListFilter['catGroup']) || 'all',
    role: (params.role as AnalysisListFilter['role']) || 'all',
    sortCol: (params.sortCol as AnalysisListFilter['sortCol']) || 'sold',
    page: Number(params.page || '1'),
    pageSize: Number(params.pageSize || '50') as 20 | 50 | 100,
  };

  const hot: HallFacts = {
    ...emptyHallFacts(), sold60d: 8, sold30d: 8n, prevSold30d: 6n, rev30dCents: 42000n, prevRev30dCents: 35000n,
    sold: new Map([['黑A', 8n]]), stock: new Map([['黑A', 0], ['黑B', 2], ['白A', 1]]),
    marginCents: 26000n, revenueCents: 42000n, retailSold: 8n, retailCents: 42000n, outletStock: null,
  };
  const slow: HallFacts = {
    ...emptyHallFacts(), first: '2026-09-01', last: '2026-10-01',
    stock: new Map([['黑A', 15], ['黑B', 0], ['白A', 0]]), outletStock: 3,
  };
  const zero: HallFacts = { ...emptyHallFacts(), stock: new Map([['黑A', 0], ['黑B', 0], ['白A', 0]]) };
  const wh = new Map([['黑A', 0], ['黑B', 4], ['白A', -2]]);

  const projected = projectProduct({
    base: {
      productId: 'prod-1', productName: '鹅绒长款大衣', productCode: 'XY33001',
      catGroup: 'warm', categoryName: '羽绒服', sizeGroupId: 'sg-1',
      cost: 165, retailPrice: 899, isDualFit: true, seasons: TEST_SEASONS,
    },
    soldByColorFit: new Map([['黑/A', 8n]]),
    halls: new Map([['hall-hz', hot], ['hall-yw', slow], ['hall-yk', zero]]),
    specs: new Map(TEST_SPECS.map(s => [s.skuId, s])),
    wh,
  }, TEST_HALLS, f, meta.sourceWarehouseName);

  const product2 = {
    ...projected.item, productId: 'prod-2', productCode: 'XY98802', productName: '羊毛西服',
    catGroup: 'suit' as const, categoryName: '西服',
  };

  if (url.pathname.endsWith('/list')) {
    const items = [projected.item, product2].filter(r => !f.keyword || r.productCode.includes(f.keyword));
    return buildAnalysisList(items, f, TEST_HALLS);
  }

  const productDetail: AnalysisProduct = {
    ...meta, ...analysisContext(f, TEST_HALLS), ...projected.item,
    matrix: projected.matrix, sizeColumns: TEST_SIZE_COLS,
    colors: [{ id: '黑', name: '黑' }, { id: '白', name: '白' }],
    fits: [{ id: 'A', name: 'A版' }, { id: 'B', name: 'B版' }],
    routes: projected.routes, halls: projected.stocked,
    unstockedHalls: projected.unstocked.map(h => ({ ...h, ...assessCapacity(7, 1) })),
  };
  return productDetail;
}

test('v2 dispatch unified hall rows, default color picker, and route filtering align with engine', () => {
  const product = buildMockResponse(new URL('https://erp.invalid/dispatch-reference/analysis/product/prod-1?period=30d'), true) as AnalysisProduct;
  assert.ok(product.routes.length > 0);
  assert.equal(pickDefaultColorId(product), '黑');
  assert.equal(filterVisibleRoutes(product.routes, s => s.colorId === '白', true).length, 0);
  const onlyBlackA = filterVisibleRoutes(product.routes, s => s.colorId === '黑' && s.fitId === 'A', true);
  assert.ok(onlyBlackA.length > 0);
  const rows = computeUnifiedHallRows(product, () => true, product.routes, 'action');
  assert.equal(rows.length, 3);
  assert.equal(rows[0]?.kind, 'stocked');
  if (rows[0]?.kind === 'stocked') assert.equal(rows[0].broken, true);
  assert.ok(rows.some(r => r.kind === 'unstocked'));
  const whiteRows = computeUnifiedHallRows(product, s => s.colorId === '白', [], 'action');
  for (const r of whiteRows) if (r.kind === 'stocked') {
    assert.equal(r.actions.includes('missing'), false);
    if (r.stock !== null && r.stock < 5n) assert.equal(r.actions.includes('slow'), false);
  }
});

test('v2 DispatchPageV2 DOM integration: V3 single-row table, profit isolation, sticky warehouse unified drawer', async () => {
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
    bundle: true, write: false, format: 'iife', globalName: 'dispatchV2Test',
    jsx: 'automatic', define: { 'process.env.NODE_ENV': '"production"' }, loader: { '.css': 'empty' },
  });

  for (const { label, role, canViewProfit } of [
    { label: 'ADMIN', role: 'ADMIN' as const, canViewProfit: true },
    { label: 'NO_PROFIT', role: 'FINANCE' as const, canViewProfit: false },
  ]) {
    const dom = new JSDOM('<div id="root"></div>', { url: 'https://erp.invalid/v2/#dispatch-reference', pretendToBeVisual: true, runScripts: 'outside-only' });
    const w = dom.window as unknown as Window & typeof globalThis;
    const doc = w.document;
    w.matchMedia = (() => ({ matches: false, media: '', onchange: null, addListener: () => {}, removeListener: () => {}, addEventListener: () => {}, removeEventListener: () => {}, dispatchEvent: () => false })) as unknown as typeof w.matchMedia;
    w.ResizeObserver = class { observe() {} unobserve() {} disconnect() {} } as unknown as typeof w.ResizeObserver;
    w.HTMLElement.prototype.scrollTo = () => {};

    const mod = (w as unknown as { eval: (code: string) => any }).eval(bundle.outputFiles[0]!.text + '\ndispatchV2Test');
    const calls: URL[] = [];
    const reads = new mod.ReadContext({ accountId: `acc-${label}`, sessionRevision: 's1', permissionRevision: 'p1', role, roles: [role] });
    const session = {
      http: {
        origin: w.location.origin, basePath: '',
        async fetch(input: string, init?: RequestInit) {
          const url = new URL(input);
          if (url.pathname.endsWith('/inventory/candidates/query')) {
            return new Response(JSON.stringify({ items: [], exactTotal: 0, page: 1 }), { status: 200, headers: { 'Content-Type': 'application/json' } });
          }
          if (url.pathname.startsWith('/products/')) return new Response(JSON.stringify(null), { status: 200 });
          assert.equal(init?.method, 'GET');
          calls.push(url);
          return new Response(JSON.stringify(buildMockResponse(url, canViewProfit)), { status: 200, headers: { 'Content-Type': 'application/json' } });
        },
      },
      reads,
      onAccessFailure: () => { throw new Error('unexpected access failure'); },
    };

    const root = mod.createRoot(doc.getElementById('root')!);
    root.render(mod.createElement(mod.DispatchPageV2, {
      session, principal: { accountId: `acc-${label}`, loginName: label.toLowerCase(), role, roles: [role], hallId: null },
      configuration: {}, initialRoute: { mode: 'list' }, onRouteChange: () => {},
    }));

    const wait = async (check: () => unknown) => {
      for (let i = 0; i < 180 && !check(); i++) await delay(10);
      assert.ok(check(), `Timed out in ${label}`);
    };

    try {
      await wait(() => doc.querySelector('button[aria-label="查看 XY33001"]'));
      const buttons = Array.from(doc.querySelectorAll('button'));
      const queryButton = buttons.find(button => button.textContent?.trim() === '查询');
      const resetButton = buttons.find(button => button.textContent?.trim() === '重置');
      assert.ok(queryButton && !queryButton.disabled);
      assert.match(queryButton.className, /arco-btn-primary/);
      assert.ok(resetButton && !resetButton.disabled);
      const lists = calls.filter(url => url.pathname.endsWith('/analysis/list'));
      assert.equal(lists.length, 1);
      assert.equal(lists.at(-1)?.searchParams.get('period'), '30d');
      assert.equal(lists[0]?.searchParams.get('includeMeta'), '1');
      assert.equal(calls.filter(url => url.pathname.endsWith('/analysis/meta')).length, 1);
      queryButton.click();
      await wait(() => calls.filter(url => url.pathname.endsWith('/analysis/list')).length === 2);
      assert.match(doc.body.textContent!, /比前30天/);
      assert.match(doc.body.textContent!, /比去年/);

      doc.querySelector<HTMLButtonElement>('button[aria-label="查看 XY33001"]')!.click();
      await wait(() => doc.querySelector('.dp-v2-unified-table'));
      assert.match(doc.body.textContent!, /多立方总仓/);
      assert.match(doc.body.textContent!, /调配建议/);
      assert.match(doc.body.textContent!, /特卖3/);
      if (!canViewProfit) {
        assert.ok(doc.querySelector('.dp-v2-kpi-strip--3'));
        assert.doesNotMatch(doc.body.textContent!, /毛利率|单件毛利|占压/);
      } else {
        assert.ok(doc.querySelector('.dp-v2-kpi-strip--4'));
        assert.match(doc.body.textContent!, /毛利率/);
      }
    } finally {
      root.unmount();
      dom.window.close();
    }
  }
});

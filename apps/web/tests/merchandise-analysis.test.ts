import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { setTimeout as delay } from 'node:timers/promises';
import test from 'node:test';
import { build } from 'esbuild';
import { categoryGroups, type AnalysisListFilter } from '../../../packages/application/src/merchandise-analysis-contracts.ts';
import { analysisContext, assessCapacity, buildAnalysisList, resolveAnalysisDates } from '../../../packages/application/src/merchandise-analysis-engine.ts';
import { emptyHallFacts, projectProduct, type HallFacts } from '../../../packages/application/src/merchandise-analysis-projection.ts';

const halls = ['金华银泰', '义乌银泰', '永康'].map(hallName => ({ hallName, hallId: hallName, city: '金义' }));
const options = (names: string[]) => names.map(name => ({ id: name, name }));
const seasons = options(['春', '夏', '秋', '冬']);
const sizeColumns = [{ sizeId: 'M', sizeName: '170/M', displayOrder: 0 }];
const specs = ['A', 'B'].map(fitId => ({ transferable: true, colorId: '蓝', fitId, sizeId: 'M', skuId: fitId }));

// 使用实际投影和榜单函数，覆盖有库存但未售出的营业厅、双版同码和未铺厅。
function response(url: URL, canViewProfit: boolean) {
  const meta = { categoryGroups, halls, seasons, canViewProfit, sourceWarehouseName: '多立方总仓' };
  if (url.pathname.endsWith('/meta')) return meta;
  const params = Object.fromEntries(url.searchParams);
  const f = { ...params, ...resolveAnalysisDates(params.period as AnalysisListFilter['period'], '2026-12-12T00:00:00Z', params.startDate, params.endDate), canViewProfit,
    hallId: params.hallId ?? null, page: Number(params.page), pageSize: Number(params.pageSize) } as AnalysisListFilter;
  const protectedOnly = f.role === 'overstock' && !f.hallId;
  const hot: HallFacts = { ...emptyHallFacts(), sold60d: 8, sold: new Map([['A', 8n]]), stock: new Map([['A', 0], ['B', 1]]), marginCents: 26000n, revenueCents: 32500n };
  const slow: HallFacts = { ...emptyHallFacts(), first: '2026-09-01', last: protectedOnly ? '2026-12-11' : '2026-10-01', stock: new Map([['A', 15]]) };
  const zero = () => ({ ...emptyHallFacts(), stock: new Map([['A', 0], ['B', 0]]) });
  const wh = new Map([['A', 0]]);
  const variants = [...specs];
  const columns = [...sizeColumns];
  if (url.pathname.endsWith('/product/p2')) {
    variants.push({ ...specs[1]!, colorId: '白', skuId: '白B' });
    for (const sizeId of ['L', 'XL']) {
      variants.push({ ...specs[0]!, skuId: sizeId, sizeId });
      columns.push({ sizeId, sizeName: sizeId, displayOrder: columns.length });
    }
    const max = Number.MAX_SAFE_INTEGER;
    hot.sold.set('A', BigInt(max));
    hot.sold.set('L', 2n);
    hot.sold.set('XL', -BigInt(max));
    for (const s of variants) {
      hot.stock.set(s.skuId, 1);
      slow.stock.set(s.skuId, 0);
      wh.set(s.skuId, 0);
    }
    wh.set('A', max);
    wh.set('L', 2);
    wh.set('XL', -max);
    slow.stock.set('A', 15);
    slow.stock.set('B', 2);
    slow.stock.set('白B', 3);
  }
  hot.outletStock = null;
  if (url.pathname.endsWith('/product/p1')) {
    variants.push({ ...specs[0]!, colorId: '白', skuId: '白A' });
    hot.stock.set('B', 4);
    wh.set('白A', 0);
    slow.stock.set('白A', 0);
    wh.set('A', 1);
    slow.stock.set('B', 2);
    slow.outletStock = -3;
  }
  if (protectedOnly) {
    wh.set('B', 0);
    slow.stock.set('B', 0);
  }
  const data = projectProduct({
    base: { productId: 'p', productName: '不可展示品名', productCode: 'XY33001', catGroup: 'warm', categoryName: '大衣',
      sizeGroupId: 'g', cost: 30, retailPrice: 299, isDualFit: true, seasons },
    soldByColorFit: new Map([['蓝/A', protectedOnly ? 0n : 8n]]),
    halls: new Map([['金华银泰', protectedOnly ? zero() : hot], ['义乌银泰', slow],
      ['永康', zero()]]), specs: new Map(variants.map(s => [s.skuId, s])), wh,
  }, halls, f, meta.sourceWarehouseName);
  if (url.pathname.endsWith('/list')) {
    const rows = Array.from({ length: 51 }, (_, i) => !i ? data.item : {
      ...data.item, productId: 'p' + i, productCode: 'XY' + (33001 + i),
    });
    return buildAnalysisList(rows.filter(r => !f.keyword || r.productCode.includes(f.keyword)), f, halls);
  }
  return { ...meta, ...analysisContext(f, halls), ...data.item, matrix: data.matrix, sizeColumns: columns, colors: options([...new Set(variants.map(s => s.colorId))]),
    fits: options(['A', 'B']), routes: data.routes, halls: data.stocked,
    unstockedHalls: data.unstocked.map(h => ({ ...h, ...assessCapacity(7, 1) })) };
}

test('货品分析只读交互：查询才生效、筛选与榜单、真实尺码抽屉、仓库角色隐藏毛利', async t => {
  const { JSDOM } = createRequire(import.meta.url)('jsdom');
  const bundle = await build({
    entryPoints: ['apps/web/src/app/runtime/dispatch/feature.tsx'], bundle: true, write: false, format: 'iife',
    globalName: 'analysis', jsx: 'automatic', define: { 'process.env.NODE_ENV': '"production"' }, loader: { '.css': 'text' },
  });
  for (const role of ['ADMIN', 'WAREHOUSE']) {
    const dom = new JSDOM('<main id="page"></main>', { url: 'https://erp.invalid', pretendToBeVisual: true, runScripts: 'outside-only' });
    const w = dom.window, doc: Document = w.document;
    w.HTMLDialogElement.prototype.showModal = function () { this.setAttribute('open', ''); };
    w.HTMLDialogElement.prototype.close = function () { this.removeAttribute('open'); };
    const analysis = w.eval(bundle.outputFiles[0]!.text + '\nanalysis');
    const calls: URL[] = [];
    const http = { origin: w.location.origin, basePath: '', async fetch(path: string, init: RequestInit) {
      assert.equal(init.method, 'GET');
      const url = new URL(path);
      calls.push(url);
      return new Response(JSON.stringify(response(url, role === 'ADMIN')));
    } };
    const session = { http, auth: { getSnapshot: () => ({ principal: { role, accountId: 'a' } }) } };
    const feature = analysis.createDispatchReferenceFeature({ session });
    const mounted = await feature.mount(doc.querySelector('main'), 'dispatch-reference',
      { identity: { accountId: 'a' }, active: true, signal: new w.AbortController().signal });
    const one = (selector: string) => doc.querySelector<HTMLElement>(selector);
    const fill = (selector: string, value: string) => {
      const input = one(selector)!;
      Object.getOwnPropertyDescriptor(w.HTMLInputElement.prototype, 'value')!.set!.call(input, value);
      input.dispatchEvent(new w.Event('input', { bubbles: true }));
    };
    const wait = async (check: () => unknown) => {
      for (let i = 0; i < 150 && !check(); i++) await delay(10);
      assert.ok(check(), doc.body.textContent?.slice(0, 400));
    };
    const click = async (selector: string, prefix = '') => {
      const el = Array.from(doc.querySelectorAll<HTMLElement>(selector)).find(o => o.textContent?.startsWith(prefix));
      assert.ok(el, selector + prefix);
      el.click();
      await delay(0);
    };
    const refresh = async (selector: string, prefix = '') => {
      const before = calls.length;
      await click(selector, prefix);
      await wait(() => calls.length > before && one('.ma-main'));
      return calls.at(-1)!.searchParams;
    };
    try {
      await wait(() => one('.ma-main tbody tr'));
      assert.equal(calls.at(-1)?.searchParams.get('period'), '90d');
      assert.equal(calls.at(-1)?.searchParams.has('seasonIds'), false);
      assert.match(one('tbody')!.textContent!, /8 \(1厅\)/);
      assert.match(doc.body.textContent!, /总仓现货 — 件\s*营业厅现货 — 件/);
      assert.doesNotMatch(doc.body.textContent!, /不可展示品名|主力码|配货车/);
      await click('.ma-main tbody tr');
      await wait(() => one('dialog[open] .ma-kpis'));
      assert.match(one('.ma-kpis')!.textContent!, /总仓现货 \/ 营业厅现货— \/ —/);
      assert.match(one('.ma-dfoot')!.textContent!, /占压成本 —/);
      assert.match(one('dialog')!.textContent!, /特卖仓待核/);
      assert.equal(calls.at(-1)?.pathname, '/dispatch-reference/analysis/product/p');
      assert.equal(doc.querySelectorAll('.ma-ref').length, 2);
      assert.equal(one('.ma-missing')?.textContent, '0');
      assert.equal(one('td[title*="蓝 A 缺"]')?.textContent, '1 / 缺');
      assert.match(one('.ma-routes')!.textContent!, /跨厅调货.*同城.*170\/M/);
      assert.doesNotMatch(one('dialog')!.textContent!, /整撤|整款|腾.*衣架/);
      assert.match(one('.ma-routes')!.textContent!, /退回可调拨 14 件.*未核准/);
      if (role === 'WAREHOUSE') assert.doesNotMatch(doc.body.textContent!, /利润款|毛利/);
      else assert.match(doc.body.textContent!, /周期毛利.*260/);
      await click('.ma-dhead button', 'B');
      assert.equal(doc.querySelectorAll('.ma-ref').length, 1);
      assert.equal(one('.ma-grid tbody .ma-unknown')?.textContent, '—');
      assert.ok(!one('.ma-grid tbody .ma-missing'));
      assert.match(one('.ma-grid td[title*="蓝 B —"]')?.textContent ?? '', /—/);
      await click('.ma-bar button', '未铺营业厅');
      assert.match(doc.body.textContent!, /先退旧款再铺/);
      await click('.ma-dfoot button');
      assert.ok(!one('dialog'));
      assert.equal((await refresh('[aria-label="下一页"]')).get('page'), '2');
      assert.equal(one('.ma-rank')?.textContent, '51');
      await refresh('.ma-tabs button', '压货款');
      assert.match(one('thead')!.textContent!, /占压成本/);
      assert.match(one('tbody')!.textContent!, /新到保护期/);
      assert.doesNotMatch(one('tbody')!.textContent!, /退仓|转特卖/);
      await refresh('.ma-tabs button', '缺货款');
      assert.match(one('thead')!.textContent!, /补单 & 跨厅调货建议/);
      if (role === 'ADMIN') {
        await refresh('.ma-tabs button', '利润款');
        assert.match(one('thead')!.textContent!, /单件毛利 ↓.*毛利额 ↕.*毛利率 ↕.*最高均价厅 vs 最低均价厅/);
        assert.match(one('tbody')!.textContent!, /80\.0%/);
        assert.equal((await refresh('th button', '毛利额')).get('sortCol'), 'margin');
        assert.equal((await refresh('th button', '毛利率')).get('sortCol'), 'rate');
      }
      await refresh('.ma-tabs button', '畅销款');
      await click('[aria-label="统计周期"]');
      fill('[aria-label="开始日期"]', '2026-10-31');
      fill('[aria-label="结束日期"]', '2026-10-01');
      await wait(() => !one('.ma-period .primary')?.hasAttribute('disabled'));
      const dates = await refresh('.ma-period .primary');
      assert.equal(dates.get('startDate'), '2026-10-01');
      assert.equal(dates.get('endDate'), '2026-10-31');
      await click('[aria-label="季节"]');
      assert.deepEqual((await refresh('.ma-pop button', '全选四季')).getAll('seasonIds'), ['春', '夏', '秋', '冬']);
      assert.equal((await refresh('[aria-label="移除春"]')).getAll('seasonIds').length, 3);
      await click('[aria-label="营业厅"]');
      await refresh('.ma-options button', '金华');
      assert.match(one('thead')!.textContent!, /本店现货/);
      if (role === 'ADMIN') {
        await refresh('.ma-tabs button', '利润款');
        assert.match(one('thead')!.textContent!, /本店毛利/);
      }
      await refresh('.ma-tabs button', '压货款');
      assert.match(one('thead')!.textContent!, /本店占压成本/);
      await refresh('.ma-tabs button', '缺货款');
      assert.match(one('tbody')!.textContent!, /本店好卖 · 缺码/);
      const input = one('#ma-code')!, before = calls.length;
      fill('#ma-code', '33001');
      input.dispatchEvent(new w.KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
      await delay(300);
      assert.equal(calls.length, before);
      assert.match(doc.body.textContent!, /点查询生效/);
      const search = await refresh('.ma-line button', '查询');
      assert.equal(search.get('keyword'), '33001');
      assert.equal(search.has('hallId'), false);
      assert.equal(search.get('role'), 'best');
      assert.match(one('thead')!.textContent!, /营业厅断码/);
      assert.equal((await refresh('.ma-link')).get('hallId'), '金华银泰');
      const reset = await refresh('.ma-line button', '重置');
      assert.equal(reset.has('hallId') || reset.has('seasonIds') || reset.has('keyword'), false);
      assert.equal((await refresh('th button', '近14天销量')).get('sortCol'), '14d');
      await click('.ma-main tbody tr:nth-child(2) button');
      await wait(() => one('dialog[open] .ma-kpis'));
      assert.match(one('.ma-routes')!.textContent!, /部分退仓.*退回可调拨 15 件.*其余 2 件不可调拨/);
      assert.match(one('dialog')!.textContent!, /另特卖仓-3件/);
      assert.doesNotMatch(one('dialog')!.textContent!, /整撤|整款|腾.*衣架/);
      const mixed = one('td[title*="蓝 A 缺"][title*="蓝 B 4"][title*="白 A —"]');
      assert.equal(mixed?.textContent, '— / 缺');
      await click('.ma-dhead button', '蓝');
      assert.equal(one('td[title*="蓝 A 缺"]')?.textContent, '4 / 缺');
      one('dialog')!.dispatchEvent(new w.Event('cancel'));
      await wait(() => !one('dialog'));
      if (role === 'ADMIN') {
        await click('.ma-main tbody tr:nth-child(3) button');
        await wait(() => one('dialog[open] .ma-kpis'));
        await t.test('同色同版跨尺码销量与现货先精确相抵，再显示合计', () => {
          const row = one('.ma-ref')!;
          assert.deepEqual(Array.from(row.querySelectorAll('td'), td => td.textContent),
            ['全盘已售', '9007199254740991', '2', '-9007199254740991', '2']);
          assert.equal(row.previousElementSibling?.querySelector('td:last-child')?.textContent, '2');
        });
        await t.test('颜色、版型筛选后退仓件数和整撤标签与可见明细同步，清空筛选恢复整款', async () => {
          const route = () => one('.ma-routes tbody')!.textContent!;
          const check = (qty: number) => {
            assert.match(route(), /部分退仓/);
            assert.equal(one('.ma-routes small')?.textContent, `当前筛选可退 ${qty} 件（整款状态请切回全部颜色/版型查看）`);
            assert.doesNotMatch(one('dialog')!.textContent!, /整款退仓|整撤|全撤/);
          };
          assert.match(route(), /整款退仓.*整款 20 件全撤/);
          await click('.ma-dhead button', '蓝');
          assert.match(route(), /蓝 A .*× 15.*蓝 B .*× 2/);
          assert.doesNotMatch(route(), /白 B/);
          check(17);
          await click('.ma-dhead button', 'B');
          check(2);
          await click('.ma-dhead .ma-pills:first-of-type button', '全部');
          check(5);
          await click('.ma-dhead .ma-pills:last-of-type button', '全部');
          assert.match(route(), /整款退仓.*整款 20 件全撤/);
        });
      }
      assert.equal(feature.hasUnresolvedWrite(), false);
    } finally { mounted.dispose(); w.close(); }
  }
});

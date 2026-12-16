import assert from 'node:assert/strict';
import test from 'node:test';
import Fastify from 'fastify';
import {
  buildWecomPosterData,
  buildWecomSummaryCard,
  publicWecomOrigin,
  resolvePerformancePeriod,
  shiftMonthClamped,
  type SalesPerformanceReport,
  type SalesPerformanceStorePort,
  type WecomPushInsights,
} from '../../../packages/application/src/sales-performance-ports.ts';
import { createSalesPerformanceHttpPlugin } from './sales-performance-http.ts';
import { renderWecomBrandIconPng, renderWecomMobilePosterPng } from './wecom-card-renderer.ts';

const sampleReport: SalesPerformanceReport = {
  period: resolvePerformancePeriod('DAY', '2026-12-15'),
  rows: [
    { hallKey: 'hq', hallId: 'hq', hallName: '杭州多立方', enabled: true, salesAmount: '8360.00', salesQty: '20', returnQty: '5', returnAmount: '4500.00', netSalesAmount: '3860.00', netQty: '15' },
    { hallKey: 'h1', hallId: 'h1', hallName: '舟山银泰ST', enabled: true, salesAmount: '2740.00', salesQty: '4', returnQty: '0', returnAmount: '0.00', netSalesAmount: '2740.00', netQty: '4' },
    { hallKey: 'h2', hallId: 'h2', hallName: '舟山一百ST', enabled: true, salesAmount: '2043.00', salesQty: '4', returnQty: '0', returnAmount: '0.00', netSalesAmount: '2043.00', netQty: '4' },
    { hallKey: 'h3', hallId: 'h3', hallName: '杭州临平银泰ST', enabled: true, salesAmount: '0.00', salesQty: '0', returnQty: '0', returnAmount: '0.00', netSalesAmount: '0.00', netQty: '0' },
  ],
  summary: { salesAmount: '13143.00', salesQty: '28', returnQty: '5', returnAmount: '4500.00', netSalesAmount: '8643.00', netQty: '23', hallCount: 4, zeroHallCount: 1 },
};

const sampleInsights: WecomPushInsights = {
  mainSalesQty: '28',
  mainReturnQty: '5',
  mainNetQty: '23',
  socksSalesQty: '0',
  socksReturnQty: '0',
  socksNetQty: '0',
  socksNetAmount: '0.00',
  mainUnitAvgPrice: '376',
  socksOnlyHalls: [],
  previousNetSalesAmount: '10120.00',
  periodDeltaPct: '-14.6%',
  mtdNetSalesAmount: '356977.00',
  mtdMomPct: '-25%',
  mtdYoyPct: '-37%',
  retailNetSalesAmount: '4783.00',
  retailActiveCount: 2,
  retailTotalCount: 3,
  hqSummary: { hallName: '杭州多立方', salesAmount: '8360.00', returnAmount: '4500.00', netSalesAmount: '3860.00', netQty: '15' },
  highReturnAlerts: [{ hallName: '杭州多立方', isHq: true, returnAmount: '4500.00', returnQty: '5', returnRatePct: '53.8%', shareOfTotalReturnPct: '100.0%' }],
  zeroStreakAlerts: [{ hallName: '杭州临平银泰ST', lastSaleDate: '2026-12-12', zeroDays: 3 }],
  retailActiveRows: [
    { hallName: '舟山银泰ST', netSalesAmount: '2740.00', netFormatted: '2,740.00', netQty: '4', returnAmount: '0.00', highReturn: false, sharePct: 100, mtdRank: 2, mtdRankDelta: -1, mtdIsNew: false, momPct: '-57%', yoyPct: '-40%' },
    { hallName: '舟山一百ST', netSalesAmount: '2043.00', netFormatted: '2,043.00', netQty: '4', returnAmount: '0.00', highReturn: false, sharePct: 74.56, mtdRank: 1, mtdRankDelta: 2, mtdIsNew: false, momPct: '-26%', yoyPct: '-5%' },
  ],
  retailZeroHalls: [{ hallName: '杭州临平银泰ST', zeroDays: 3 }],
};

test('shiftMonthClamped handles month-end 31st and leap-year Feb 29th safely', () => {
  assert.equal(shiftMonthClamped('2026-12-15', -1), '2026-11-15');
  assert.equal(shiftMonthClamped('2026-12-15', -12), '2025-12-15');
  assert.equal(shiftMonthClamped('2026-03-31', -1), '2026-02-28');
  assert.equal(shiftMonthClamped('2024-02-29', -12), '2023-02-28');
  assert.equal(shiftMonthClamped('2026-11-30', -1), '2026-10-31');
});

test('buildWecomSummaryCard obeys WeCom limits, removes audit/draft copy, and separates HQ from retail counts', () => {
  const origin = publicWecomOrigin('https://1n5635n614.goho.co');
  const card = buildWecomSummaryCard(sampleReport, sampleInsights, {
    appOrigin: origin,
    cutoffNote: '截至 22:00',
    brandIconUrl: `${origin}/api/sales/performance/wecom/brand-icon.png`,
  });

  assert.equal(card.msgtype, 'template_card');
  assert.equal(card.template_card.card_type, 'text_notice');
  assert.equal(card.template_card.source.desc_color, 2);
  assert.ok(Array.from(card.template_card.source.desc).length <= 13);
  assert.doesNotMatch(JSON.stringify(card), /仅已审核|仅统计已审核|待审/);
  assert.equal(card.template_card.emphasis_content?.title, '¥8,643.00');
  assert.match(card.template_card.main_title.desc, /门店 ¥4,783 \+ 总仓 ¥3,860/);
  assert.ok(card.template_card.horizontal_content_list.length <= 6);
  for (const item of card.template_card.horizontal_content_list) {
    assert.ok(Array.from(item.keyname).length <= 5);
  }
  assert.equal(card.template_card.jump_list.length, 1);
  assert.match(card.template_card.card_action.url, /\/v2\/#sales-performance\?mode=day&date=2026-12-15$/);
});

test('renderWecomMobilePosterPng renders crisp <=2MB PNG/JPEG for populated and empty retail reports', async () => {
  const poster = buildWecomPosterData(sampleReport, sampleInsights, '截至 22:00');
  const png = await renderWecomMobilePosterPng(poster);
  assert.equal(png.subarray(0, 8).toString('hex'), '89504e470d0a1a0a');
  assert.ok(png.byteLength > 5000 && png.byteLength <= 1_900_000);

  const emptyPng = await renderWecomMobilePosterPng({
    ...poster,
    netSalesAmount: '-120.50',
    salesAmount: '0.00',
    returnAmount: '120.50',
    retailActiveCount: 0,
    hqSummary: null,
    highReturnAlerts: [],
    zeroStreakAlerts: [],
    stores: [],
    zeroHalls: [],
  });
  assert.equal(emptyPng.subarray(0, 8).toString('hex'), '89504e470d0a1a0a');

  const icon = await renderWecomBrandIconPng();
  assert.equal(icon.subarray(0, 8).toString('hex'), '89504e470d0a1a0a');

  const weekLargePng = await renderWecomMobilePosterPng({
    ...poster,
    mode: 'WEEK',
    stores: Array.from({ length: 80 }, (_, idx) => ({
      ...poster.stores[0]!,
      hallName: `测试门店${idx + 1}号ST`,
      sharePct: Math.max(5, 100 - idx),
    })),
  });
  assert.ok(weekLargePng.byteLength > 10_000 && weekLargePng.byteLength <= 1_900_000);
});

test('public brand-icon route serves PNG without session and preview route requires authentication', async () => {
  const storeStub: SalesPerformanceStorePort = {
    queryReport: async () => sampleReport,
    queryHallDetail: async () => { throw new Error('unused'); },
    getWecomSettings: async () => { throw new Error('unused'); },
    saveWecomSettings: async () => { throw new Error('unused'); },
    pushManual: async () => { throw new Error('unused'); },
    queryWecomPreview: async () => { throw new Error('unused'); },
  };
  const app = Fastify({ logger: false });
  app.register(createSalesPerformanceHttpPlugin({ authenticate: async () => null, store: storeStub }));
  await app.ready();
  try {
    const iconRes = await app.inject({ method: 'GET', url: '/sales/performance/wecom/brand-icon.png' });
    assert.equal(iconRes.statusCode, 200);
    assert.equal(iconRes.headers['content-type'], 'image/png');
    assert.equal(iconRes.headers['x-content-type-options'], 'nosniff');

    const previewUnauth = await app.inject({
      method: 'POST',
      url: '/sales/performance/wecom/preview/query',
      headers: { 'content-type': 'application/json' },
      payload: JSON.stringify({ mode: 'DAY', date: '2026-12-15' }),
    });
    assert.equal(previewUnauth.statusCode, 401);
  } finally {
    await app.close();
  }
});

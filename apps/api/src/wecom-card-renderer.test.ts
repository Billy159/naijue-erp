import assert from 'node:assert/strict';
import test from 'node:test';
import Fastify from 'fastify';
import {
  buildWecomBannerData,
  buildWecomNewsNoticeCard,
  buildWecomTextNoticeCard,
  publicWecomOrigin,
  resolvePerformancePeriod,
  type SalesPerformanceReport,
  type SalesPerformanceStorePort,
  type WecomPushInsights,
} from '../../../packages/application/src/sales-performance-ports.ts';
import { createSalesPerformanceHttpPlugin } from './sales-performance-http.ts';
import {
  decryptCardBannerToken,
  encryptCardBannerToken,
  renderWecomBrandIconPng,
  renderWecomCardBannerPng,
} from './wecom-card-renderer.ts';

const WEBHOOK_A = 'https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=849713e0-8773-4c0d-a3f8-e923eba52f8d';
const WEBHOOK_B = 'https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=11111111-2222-3333-4444-555555555555';

const sampleReport: SalesPerformanceReport = {
  period: resolvePerformancePeriod('DAY', '2026-12-15'),
  rows: [
    { hallKey: 'h1', hallId: 'h1', hallName: '杭州多立方', enabled: true, salesAmount: '8360.00', salesQty: '20', returnQty: '5', returnAmount: '4500.00', netSalesAmount: '3860.00', netQty: '15' },
    { hallKey: 'h2', hallId: 'h2', hallName: '舟山银泰ST', enabled: true, salesAmount: '2740.00', salesQty: '4', returnQty: '0', returnAmount: '0.00', netSalesAmount: '2740.00', netQty: '4' },
    { hallKey: 'h3', hallId: 'h3', hallName: '永康南龙ST', enabled: true, salesAmount: '2239.00', salesQty: '1', returnQty: '0', returnAmount: '0.00', netSalesAmount: '2239.00', netQty: '1' },
    { hallKey: 'h4', hallId: 'h4', hallName: '温岭银泰ST', enabled: true, salesAmount: '0.00', salesQty: '0', returnQty: '0', returnAmount: '0.00', netSalesAmount: '0.00', netQty: '0' },
  ],
  summary: { salesAmount: '13339.00', salesQty: '25', returnQty: '5', returnAmount: '4500.00', netSalesAmount: '8839.00', netQty: '20', hallCount: 4, zeroHallCount: 1 },
};

const sampleInsights: WecomPushInsights = {
  mainSalesQty: '24',
  mainReturnQty: '5',
  mainNetQty: '19',
  socksSalesQty: '1',
  socksReturnQty: '0',
  socksNetQty: '1',
  socksNetAmount: '39.00',
  mainUnitAvgPrice: '463',
  socksOnlyHalls: [],
  previousNetSalesAmount: '7500.00',
  periodDeltaPct: '+17.9%',
  mtdNetSalesAmount: '318450.00',
  highReturnAlerts: [{ hallName: '杭州多立方', returnAmount: '4500.00', returnQty: '5', returnRatePct: '53.8%', shareOfTotalReturnPct: '100.0%' }],
  zeroStreakAlerts: [{ hallName: '温岭银泰ST', lastSaleDate: '2026-12-10', zeroDays: 5 }],
  draftTotalCount: 1,
  draftHalls: [{ hallName: '温州大西洋银泰ST', count: 1 }],
};

test('WeCom banner token round-trips under AES-256-GCM and rejects tampering or webhook rotation', () => {
  const banner = buildWecomBannerData(sampleReport, sampleInsights);
  assert.equal(banner.bars.length, 3);
  assert.equal(banner.bars[0]?.sharePct, 100);
  assert.equal(banner.bars[0]?.highReturn, true);
  assert.equal(banner.bars[1]?.highReturn, false);
  assert.equal(banner.mtdCompact, '31.8万');

  const token = encryptCardBannerToken(banner, WEBHOOK_A);
  assert.ok(token.length >= 40 && token.length <= 2048);
  assert.deepEqual(decryptCardBannerToken(token, WEBHOOK_A), banner);

  // Tampering a byte fails GCM authentication
  const tampered = token.slice(0, -2) + (token.endsWith('AA') ? 'BB' : 'AA');
  assert.equal(decryptCardBannerToken(tampered, WEBHOOK_A), null);

  // Rotating or clearing webhook invalidates old tokens
  assert.equal(decryptCardBannerToken(token, WEBHOOK_B), null);
  assert.equal(decryptCardBannerToken(token, ''), null);
});

test('renderWecomCardBannerPng and renderWecomBrandIconPng produce valid PNG buffers for populated, empty, and negative reports', async () => {
  const banner = buildWecomBannerData(sampleReport, sampleInsights);
  const png = await renderWecomCardBannerPng(banner);
  assert.equal(png.subarray(0, 8).toString('hex'), '89504e470d0a1a0a');
  assert.ok(png.byteLength > 2000);

  const emptyPng = await renderWecomCardBannerPng({
    mode: 'DAY',
    displayLabel: '2026-12-16',
    netSalesAmount: '-120.50',
    returnAmount: '120.50',
    returnRatePct: null,
    activeHallCount: 0,
    totalHallCount: 28,
    mtdCompact: null,
    deltaPct: null,
    bars: [],
  });
  assert.equal(emptyPng.subarray(0, 8).toString('hex'), '89504e470d0a1a0a');

  const icon = await renderWecomBrandIconPng();
  assert.equal(icon.subarray(0, 8).toString('hex'), '89504e470d0a1a0a');
});

test('buildWecomNewsNoticeCard and buildWecomTextNoticeCard obey Tencent WeCom 91770 constraints', () => {
  const origin = publicWecomOrigin('https://1n5635n614.goho.co');
  assert.equal(origin, 'https://1n5635n614.goho.co');
  assert.equal(publicWecomOrigin('http://localhost:3000'), null);
  assert.equal(publicWecomOrigin('https://127.0.0.1'), null);

  const card = buildWecomNewsNoticeCard(sampleReport, sampleInsights, {
    appOrigin: origin,
    cutoffNote: '定时推送 · 截至 22:00 已审核数据',
    cardImageUrl: `${origin}/api/sales/performance/wecom/card-image/sample.png`,
    brandIconUrl: `${origin}/api/sales/performance/wecom/brand-icon.png`,
  });

  assert.equal(card.msgtype, 'template_card');
  assert.equal(card.template_card.card_type, 'news_notice');
  assert.equal(card.template_card.source.desc_color, 2);
  assert.ok(Array.from(card.template_card.source.desc).length <= 13);
  assert.ok((card.template_card.card_image?.aspect_ratio ?? 0) >= 1.3 && (card.template_card.card_image?.aspect_ratio ?? 0) <= 2.25);
  assert.ok(card.template_card.horizontal_content_list.length <= 6);
  for (const item of card.template_card.horizontal_content_list) {
    assert.ok(Array.from(item.keyname).length <= 5, `keyname too long: ${item.keyname}`);
  }
  assert.equal(card.template_card.jump_list.length, 2);
  assert.match(card.template_card.card_action.url, /\/v2\/#sales-performance\?mode=day&date=2026-12-15$/);
  assert.match(card.template_card.vertical_content_list?.[0]?.desc ?? '', /¥4,500\.00/);
  assert.match(card.template_card.vertical_content_list?.[0]?.desc ?? '', /温岭银泰ST 5天/);
  assert.match(card.template_card.vertical_content_list?.[0]?.desc ?? '', /待审1单/);

  const fallback = buildWecomTextNoticeCard(
    { ...sampleReport, summary: { ...sampleReport.summary, netSalesAmount: '-250.00' } },
    { ...sampleInsights, highReturnAlerts: [], zeroStreakAlerts: [], draftTotalCount: 0, draftHalls: [] },
    { appOrigin: 'http://localhost:3000', cutoffNote: '测试推送' },
  );
  assert.equal(fallback.template_card.card_type, 'text_notice');
  assert.equal(fallback.template_card.source.desc_color, 3);
  assert.equal(fallback.template_card.emphasis_content?.title, '-¥250.00');
  assert.equal(fallback.template_card.jump_list.length, 1);
});

test('public WeCom image HTTP routes serve PNG without session cookie and reject invalid tokens', async () => {
  const banner = buildWecomBannerData(sampleReport, sampleInsights);
  const token = encryptCardBannerToken(banner, WEBHOOK_A);
  const storeStub: SalesPerformanceStorePort = {
    queryReport: async () => sampleReport,
    queryHallDetail: async () => { throw new Error('unused'); },
    getWecomSettings: async () => { throw new Error('unused'); },
    saveWecomSettings: async () => { throw new Error('unused'); },
    pushManual: async () => { throw new Error('unused'); },
    queryWecomPreview: async () => { throw new Error('unused'); },
    getWecomWebhookUrlForCardSigning: async () => WEBHOOK_A,
  };
  const app = Fastify({ logger: false });
  app.register(createSalesPerformanceHttpPlugin({ authenticate: async () => null, store: storeStub }));
  await app.ready();
  try {
    const iconRes = await app.inject({ method: 'GET', url: '/sales/performance/wecom/brand-icon.png' });
    assert.equal(iconRes.statusCode, 200);
    assert.equal(iconRes.headers['content-type'], 'image/png');
    assert.equal(iconRes.headers['x-content-type-options'], 'nosniff');

    const cardRes = await app.inject({ method: 'GET', url: `/sales/performance/wecom/card-image.png?t=${token}` });
    assert.equal(cardRes.statusCode, 200);
    assert.equal(cardRes.headers['content-type'], 'image/png');
    assert.equal(cardRes.headers['cache-control'], 'no-store');
    assert.equal(cardRes.rawPayload.subarray(0, 8).toString('hex'), '89504e470d0a1a0a');

    const badRes = await app.inject({ method: 'GET', url: '/sales/performance/wecom/card-image.png?t=not-a-valid-token' });
    assert.equal(badRes.statusCode, 404);

    // Preview endpoint still requires authentication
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

import assert from 'node:assert/strict';
import test from 'node:test';
import type { ReplenishmentLineDto, ReplenishmentOrderDetailDto, ReplenishmentOrderSummaryDto } from '../../../packages/application/src/replenishment-contracts.ts';
import { createReplenishmentHttpClient, replenishmentChanged } from '../src/replenishment/http-client.ts';
import { buildReplenishmentA4PrintHtml, buildReplenishmentA4Sections, formatBeijingTime, formatReplenishSizeHeader } from '../src/replenishment/print-a4.ts';
import { PrintBatch } from '../src/replenishment/print-batch.ts';
import { inferCourierLabel } from '../src/v2/pages/replenish/model.ts';
import { listUnprinted, loadPrintDetails } from '../src/v2/pages/replenish/print-selection.ts';

const TOPS_SIZES = ['160/XS', '165/S', '170/M', '175/L', '180/XL', '185/2XL', '190/3XL', '195/4XL', '200/5XL', '205/6XL', '无尺码'] as const;
const PANTS_SIZES = ['28', '29', '30', '31', '32', '33', '34', '36', '38'] as const;

function makeLine(over: Partial<ReplenishmentLineDto> = {}): ReplenishmentLineDto {
  return {
    id: 'l-1', lineNo: 1, skuId: 'sku-170', productId: 'p-top', quantity: 1,
    productCode: '026MS5133001', productName: '针织衫', categoryName: '毛衫',
    colorName: '上青色', fitName: 'A版', sizeName: '170/M', sizeGroupSizes: TOPS_SIZES,
    ...over,
  };
}

function makeOrder(over: Partial<ReplenishmentOrderDetailDto> = {}): ReplenishmentOrderDetailDto {
  return {
    id: 'ord-1', number: 'BH-2026-12-0001', businessDate: '2026-12-16', hallId: 'h-jh',
    storeName: '金华银泰ST', authorName: '单莉莉', source: 'WECHAT', status: 'PENDING',
    note: '', totalQuantity: 1, categories: [{ categoryName: '毛衫', quantity: 1 }],
    printReadyAt: '2026-12-16T08:15:00.000Z', printStatus: 'PENDING', printedAt: null,
    printCount: 0, canWithdraw: false, canEdit: false, trackings: [], createdAt: '2026-12-16T08:05:00.000Z', updatedAt: '2026-12-16T08:05:00.000Z',
    sourceWarehouseId: 'w-hq', sourceWarehouseName: '杭州多立方总仓', targetWarehouseId: 'w-jh',
    lines: [makeLine()],
    ...over,
  };
}

test('buildReplenishmentA4PrintHtml merges same-store SKUs, keeps mixed sizes on one row, splits different stores & size groups, and omits removed clutter', () => {
  const o1 = makeOrder({
    id: 'o1', hallId: 'h-jh', storeName: '金华银泰ST', authorName: '单莉莉',
    createdAt: '2026-12-16T08:05:00.000Z', note: '带10个衣架',
    lines: [
      makeLine({ id: 'l1', skuId: 'sku-170', sizeName: '170/M', quantity: 2 }),
      makeLine({ id: 'l2', skuId: 'sku-nosize', sizeName: '无尺码', quantity: 1 }),
    ],
  });
  const o2 = makeOrder({
    id: 'o2', hallId: 'h-jh', storeName: '金华银泰ST', authorName: '李丽',
    createdAt: '2026-12-16T08:12:00.000Z', note: '',
    lines: [
      makeLine({ id: 'l3', skuId: 'sku-170', sizeName: '170/M', quantity: 3 }),
      makeLine({ id: 'l4', skuId: 'sku-p30', productId: 'p-pants', productCode: '026KZ01', productName: '休闲裤', colorName: '黑色', fitName: null, sizeName: '30', sizeGroupSizes: PANTS_SIZES, quantity: 1 }),
    ],
  });
  const o3 = makeOrder({
    id: 'o3', hallId: 'h-zs', storeName: '舟山银泰ST', authorName: '',
    createdAt: '2026-12-16T08:20:00.000Z', note: '只要手提袋20个',
    totalQuantity: 0, lines: [],
  });

  const continuous = buildReplenishmentA4PrintHtml([o1, o2, o3], false);
  assert.equal((continuous.match(/<section>/g) ?? []).length, 2, 'same hall merges into one section, second hall gets its own section');
  assert.ok(continuous.includes('金华银泰ST') && continuous.includes('舟山银泰ST'));
  assert.ok(continuous.includes('BH-2026-12-0001　单莉莉　2026-12-16 16:05'), 'order summary renders number, salesperson, and time directly without field labels');
  assert.ok(continuous.includes('BH-2026-12-0001　李丽　2026-12-16 16:12'));
  assert.ok(continuous.includes('门店备注 / 辅料需求：带10个衣架'));
  assert.ok(continuous.includes('门店备注 / 辅料需求：只要手提袋20个'));
  assert.ok(continuous.includes('BH-2026-12-0001　未填写　2026-12-16 16:20'), 'empty historical authorName falls back cleanly to 未填写');
  // Same product+color+fit with both 170/M (2+3=5) and 无尺码 (1) must stay on ONE table row, total 6
  assert.equal((continuous.match(/026MS5133001/g) ?? []).length, 1, 'same product/color/fit across regular size + 无尺码 must stay in one row');
  assert.ok(continuous.includes('<td>5</td>') && continuous.includes('<td>6</td>'), 'merged same-SKU quantity 2+3=5 and row total 6');
  assert.ok(continuous.includes('<th scope="col" class="sz sz-2">160/\nXS</th>') && continuous.includes('<th scope="col" class="sz sz-1">无尺码</th>'), 'size headers split cleanly at slash and keep 无尺码 single-line');
  assert.ok(continuous.includes('<th scope="col" class="sz sz-1">28</th>') && continuous.includes('<th scope="col" class="sz sz-1">38</th>'), 'second size group rendered in its own table');
  assert.ok(continuous.includes('section{break-inside:avoid;page-break-inside:avoid}'), 'single hall sections stay unbroken across A4 page boundaries');
  assert.ok(continuous.includes('门店小计　7 件'), 'store subtotal reflects merged lines');
  assert.doesNotMatch(continuous, /杰威亚服饰 · 补货配货单|杭州多立方总仓|创建时间|打印时间|打印次数|整单补货总数|配货人|复核 \/ 打包|快递单号|break-before:page/);

  const sections = buildReplenishmentA4Sections([o1, o2, o3]);
  assert.equal(sections.length, 2);
  assert.equal(sections[0]!.tables[0]!.columns[3], '160/\nXS');
  assert.equal(formatReplenishSizeHeader('185/2XL'), '185/\n2XL');
  assert.equal(formatReplenishSizeHeader('无尺码'), '无尺码');
  assert.equal(inferCourierLabel('79055744929344'), '中通快递');

  const separated = buildReplenishmentA4PrintHtml([o1, o3], true);
  assert.ok(separated.includes('break-before:page'), 'separatePages=true enables per-store page breaks');
});

test('PrintBatch rolls back claims on partial prepare failure and preserves unconfirmed orders on partial confirm failure', async () => {
  const released: Array<[string, string | undefined]> = [];
  const o1 = makeOrder({ id: 'o1', number: 'BH-1' });
  const o2 = makeOrder({ id: 'o2', number: 'BH-2' });

  const failBatch = new PrintBatch({
    markPrinted: async (id, _s, mode, tok) => {
      if (mode === 'release') { released.push([id, tok]); return { printCount: 0, printedAt: '' }; }
      if (id === 'o2') throw new Error('他人正在打印');
      return { printCount: 0, printedAt: '', claimedAt: `tok-${id}` };
    },
    getDetail: async id => ({ order: id === 'o1' ? o1 : o2 }),
  });
  await assert.rejects(() => failBatch.prepare([o1, o2]), /他人正在打印/);
  assert.equal(failBatch.pending, 0);
  assert.deepEqual(released, [['o1', 'tok-o1']]);

  const confirmed: string[] = [];
  let failSecondOnce = true;
  const okBatch = new PrintBatch({
    markPrinted: async (id, _s, mode, tok) => {
      if (mode === 'claim') return { printCount: 0, printedAt: '', claimedAt: tok ?? `tok-${id}` };
      return { printCount: 1, printedAt: '2026-12-16T09:00:00.000Z' };
    },
    getDetail: async id => ({ order: id === 'o1' ? o1 : o2 }),
  });
  await okBatch.prepare([o1, o2]);
  assert.equal(okBatch.pending, 2);
  await assert.rejects(() => okBatch.confirm([o1, o2], async ord => {
    if (ord.id === 'o2' && failSecondOnce) { failSecondOnce = false; throw new Error('网络抖动'); }
    confirmed.push(ord.id);
  }), /网络抖动/);
  assert.deepEqual(confirmed, ['o1']);
  assert.equal(okBatch.pending, 1, 'only unconfirmed order remains pending for retry');
  await okBatch.confirm([o1, o2], async ord => { confirmed.push(ord.id); });
  assert.deepEqual(confirmed, ['o1', 'o2'], 'retry confirms only remaining order without double-confirming o1');
  assert.equal(okBatch.pending, 0);
});

test('listUnprinted paginates all unprinted pending orders (including withdrawable) and loadPrintDetails rejects state drift', async () => {
  const mkSummary = (i: number): ReplenishmentOrderSummaryDto => ({
    id: `id-${i}`, number: `BH-${i}`, businessDate: '2026-12-16', hallId: 'h1',
    storeName: '温岭店', authorName: '张三', source: 'WECHAT', status: 'PENDING',
    note: '', totalQuantity: 1, categories: [], printReadyAt: '2026-12-16T08:15:00.000Z',
    printStatus: 'PENDING', printedAt: null, printCount: 0, canWithdraw: i === 0, canEdit: i === 0,
    trackings: [], createdAt: '2026-12-16T08:05:00.000Z', updatedAt: '2026-12-16T08:05:00.000Z',
  });
  const pages = [
    Array.from({ length: 200 }, (_, i) => mkSummary(i)),
    Array.from({ length: 200 }, (_, i) => mkSummary(200 + i)),
    Array.from({ length: 5 }, (_, i) => mkSummary(400 + i)),
  ];
  const fakeClient = {
    listOrders: async (f: { page?: number; unprintedOnly?: boolean; status?: string }) => {
      assert.equal(f.status, 'PENDING');
      assert.equal(f.unprintedOnly, true);
      const idx = (f.page ?? 1) - 1;
      return { items: pages[idx] ?? [], totalCount: 405, totalQuantity: 405, page: f.page ?? 1, pageSize: 200 };
    },
    getDetail: async (id: string) => ({ order: makeOrder({ id, number: `BH-${id}`, printCount: id === 'id-1' ? 1 : 0 }) }),
  } as unknown as Parameters<typeof listUnprinted>[0];

  const all = await listUnprinted(fakeClient, new AbortController().signal);
  assert.equal(all.size, 405);
  assert.equal(all.get('id-0')?.canWithdraw, true, 'includes orders still inside withdrawal window');

  await assert.rejects(
    () => loadPrintDetails(fakeClient, [mkSummary(0), mkSummary(1)], new AbortController().signal),
    /状态已变化/,
  );
});

test('createReplenishmentHttpClient sends unprintedOnly=1, queries reminders, and only dispatches replenishment:changed on mutating/confirm calls', async () => {
  const seenUrls: string[] = [];
  let events = 0;
  const origWindow = globalThis.window;
  const target = new EventTarget();
  target.addEventListener(replenishmentChanged, () => { events += 1; });
  (globalThis as unknown as { window: unknown }).window = target;
  try {
    const client = createReplenishmentHttpClient({
      origin: 'https://erp.example.com',
      basePath: '/api',
      fetch: async (input) => {
        const url = String(input);
        seenUrls.push(url);
        if (url.includes('/reminders')) return new Response(JSON.stringify({ pending: 5, unprinted: 3 }), { status: 200 });
        if (url.includes('/list')) return new Response(JSON.stringify({ items: [], totalCount: 0, totalQuantity: 0, page: 1, pageSize: 20 }), { status: 200 });
        return new Response(JSON.stringify({ printCount: 1, printedAt: '2026-12-16T09:00:00.000Z', claimedAt: '2026-12-16T08:59:00.000Z', updatedCount: 1 }), { status: 200 });
      },
    });
    assert.deepEqual(await client.reminders(new AbortController().signal), { pending: 5, unprinted: 3 });
    await client.listOrders({ status: 'PENDING', unprintedOnly: true });
    assert.ok(seenUrls.some(u => u.includes('/replenishment/list?') && u.includes('unprintedOnly=1')));
    assert.equal(events, 0);
    await client.markPrinted('o1', undefined, 'claim');
    await client.markPrinted('o1', undefined, 'release', 'tok');
    assert.equal(events, 0, 'claim/release must not trigger reminder refresh');
    await client.markPrinted('o1', undefined, 'confirm', 'tok');
    assert.equal(events, 1, 'confirm must trigger reminder refresh');
    await client.shipOrders(['o1'], ['SF123']);
    assert.equal(events, 2, 'shipOrders must trigger reminder refresh');
  } finally {
    (globalThis as unknown as { window: unknown }).window = origWindow;
  }
});

test('Beijing timestamps handle missing and invalid instants and date rollover', () => {
  assert.equal(formatBeijingTime(null), '—');
  assert.equal(formatBeijingTime('invalid'), '—');
  assert.equal(formatBeijingTime('2026-12-24T16:00:00Z'), '2026-12-25 00:00');
});

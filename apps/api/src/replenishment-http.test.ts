import assert from "node:assert/strict";
import test from "node:test";
import Fastify from "fastify";
import { effectiveOperationalRole } from "../../../packages/domain/src/roles.ts";
import {
  ReplenishmentError,
  type InternalReplenishmentConfig,
  type ReplenishmentOrderDetailDto,
  type ReplenishmentStorePort,
} from "../../../packages/application/src/replenishment-contracts.ts";
import type { TransferActor } from "../../../packages/application/src/transfer-ports.ts";
import { createReplenishmentHttpPlugin } from "./replenishment-http.ts";
import { buildDirectTrackingUrl, fetchUpstreamTracking, inferCourierCarrier } from "./replenishment-tracking.ts";

const HALL_A = "11111111-1111-4111-8111-111111111111";
const HALL_B = "22222222-2222-4222-8222-222222222222";
const ORDER_A = "33333333-3333-4333-8333-333333333333";
const SKU_1 = "44444444-4444-4444-8444-444444444444";
const PROD_1 = "55555555-5555-4555-8555-555555555555";
const PUBLIC_TOKEN = "pub-token-valid-123456";

function makeConfig(): InternalReplenishmentConfig {
  return {
    publicToken: PUBLIC_TOKEN,
    publicPath: `/m/replenish/${PUBLIC_TOKEN}`,
    bufferMinutes: 10,
    sfSenderPhoneLast4: "1881",
    sourceWarehouseId: "66666666-6666-4666-8666-666666666666",
    sourceWarehouseName: "多立方总仓",
    logisticsApiUrl: null,
    logisticsApiKey: null,
  };
}

function makeOrderDetail(hallId: string): ReplenishmentOrderDetailDto {
  return {
    id: ORDER_A,
    number: "BH-202612-0001",
    businessDate: "2026-12-15",
    hallId,
    storeName: "杭州西湖店",
    authorName: "小林",
    source: "WECHAT",
    status: "PENDING",
    note: "带20个衣架",
    totalQuantity: 3,
    categories: [{ categoryName: "卫衣", quantity: 3 }],
    printReadyAt: "2026-12-15T04:10:00.000Z",
    printStatus: "PENDING",
    printedAt: null,
    printCount: 0,
    canWithdraw: true,
    canEdit: true,
    trackings: [],
    createdAt: "2026-12-15T04:00:00.000Z",
    updatedAt: "2026-12-15T04:00:00.000Z",
    sourceWarehouseId: "66666666-6666-4666-8666-666666666666",
    sourceWarehouseName: "多立方总仓",
    targetWarehouseId: "77777777-7777-4777-8777-777777777777",
    printClaimed: true,
    lines: [
      {
        id: "99999999-9999-4999-8999-999999999999",
        lineNo: 1,
        skuId: SKU_1,
        productId: PROD_1,
        quantity: 3,
        productCode: "732YR5588375",
        productName: "羽绒服",
        categoryName: "卫衣",
        colorName: "黑色",
        fitName: "常规",
        sizeName: "175/L",
        sourceStock: "12",
      },
    ],
  };
}

function createFakeStore(onUpdate?: (input: { hallId: string; authorName: string; note: string; items: readonly { skuId: string; quantity: number }[]; expectedUpdatedAt?: string }, restrictHallId: string | null) => void, source: "ERP" | "WECHAT" = "WECHAT"): ReplenishmentStorePort {
  const cfg = makeConfig();
  const order = { ...makeOrderDetail(HALL_A), source, canEdit: true };
  return {
    getReminders: async () => ({ pending: 3, unprinted: 2 }),
    getConfig: async () => cfg,
    updateConfig: async () => cfg,
    listStores: async () => [
      { hallId: HALL_A, hallName: "杭州西湖店", defaultWarehouseId: "77777777-7777-4777-8777-777777777777", staffNames: ["小林", "王水姣"] },
      { hallId: HALL_B, hallName: "宁波天一店", defaultWarehouseId: "77777777-7777-4777-8777-777777777778", staffNames: ["陈梅"] },
    ],
    searchProductStock: async () => [],
    createOrder: async input => ({ ...order, hallId: input.hallId, source: input.source }),
    listOrders: async (filter, restrictHallId) => {
      const storeOk = !restrictHallId || restrictHallId === HALL_A;
      const productOk = !filter.productId || order.lines.some(l => l.productId === filter.productId);
      const matched = storeOk && productOk;
      return {
        items: matched ? [order] : [],
        totalCount: matched ? 1 : 0,
        totalQuantity: matched ? 3 : 0,
        page: 1,
        pageSize: 20,
      };
    },
    getOrderDetail: async (orderId, restrictHallId) => {
      if (orderId !== ORDER_A) return null;
      if (restrictHallId && restrictHallId.toLowerCase() !== HALL_A.toLowerCase()) return null;
      return order;
    },
    updateOrder: async (_orderId, input, restrictHallId) => {
      onUpdate?.(input, restrictHallId);
      if (restrictHallId && restrictHallId !== HALL_A) throw new ReplenishmentError("NOT_FOUND", "补货单不存在", 404);
      return { ...order, hallId: input.hallId, authorName: input.authorName, note: input.note, updatedAt: "2026-12-15T04:05:00.000Z" };
    },
    withdrawOrder: async (_orderId, restrictHallId) => {
      if (restrictHallId && restrictHallId !== HALL_A) throw new ReplenishmentError("NOT_FOUND", "补货单不存在", 404);
      return { ...order, status: "WITHDRAWN", canWithdraw: false };
    },
    deleteOrder: async orderId => {
      if (orderId === "cccccccc-cccc-4ccc-8ccc-cccccccccccc") throw new ReplenishmentError("CANNOT_DELETE", "已发货的补货单请先退回待处理后再删除", 409);
      if (orderId !== ORDER_A) throw new ReplenishmentError("NOT_FOUND", "补货单不存在或已删除", 404);
      return { id: order.id, number: order.number };
    },
    shipOrders: async () => ({ updatedCount: 1 }),
    revertToPending: async () => {},
    markPrinted: async () => ({ printCount: 1, printedAt: "2026-12-15T04:01:00.000Z", claimedAt: "2026-12-15T04:01:00.000Z" }),
    getTrackingCache: async () => null,
    saveTrackingCache: async () => {},
  };
}

function makeActor(roles: readonly string[], hallId: string | null): TransferActor {
  const role = effectiveOperationalRole({ role: roles[0]!, roles })!;
  return { accountId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa" as TransferActor["accountId"], hallId: hallId as TransferActor["hallId"], role };
}

test("public mobile detail endpoint validates token & store scope and strips internal warehouse fields", async () => {
  const app = Fastify();
  app.register(createReplenishmentHttpPlugin({
    authenticate: async () => null,
    store: createFakeStore(),
    now: () => "2026-12-15T04:02:00.000Z",
  }));

  // Valid token + matching hallId returns lines without internal warehouse/transfer fields
  const okRes = await app.inject({
    method: "GET",
    url: `/replenishment/public/${PUBLIC_TOKEN}/orders/${ORDER_A}?hallId=${HALL_A}`,
  });
  assert.equal(okRes.statusCode, 200);
  const okBody = okRes.json() as { order: Record<string, unknown> & { lines: Record<string, unknown>[] } };
  assert.equal(okBody.order.number, "BH-202612-0001");
  assert.equal(okBody.order.lines.length, 1);
  assert.equal(okBody.order.lines[0]?.productCode, "732YR5588375");
  assert.equal(okBody.order.lines[0]?.quantity, 3);
  assert.equal("sourceWarehouseId" in okBody.order, false);
  assert.equal("targetWarehouseId" in okBody.order, false);
  assert.equal("linkedTransferDraftId" in okBody.order, false);
  assert.equal("linkedTransferDraftNumber" in okBody.order, false);
  assert.equal("printClaimed" in okBody.order, false);
  assert.equal(okBody.order.canEdit, true);
  assert.equal(okBody.order.canWithdraw, true);
  assert.equal(okBody.order.printStatus, "PENDING");
  assert.equal(okBody.order.printedAt, null);
  assert.equal(okBody.order.updatedAt, "2026-12-15T04:00:00.000Z");
  assert.equal("sourceStock" in (okBody.order.lines[0] ?? {}), false);

  // Cross-store hallId is rejected with 404
  const crossStoreRes = await app.inject({
    method: "GET",
    url: `/replenishment/public/${PUBLIC_TOKEN}/orders/${ORDER_A}?hallId=${HALL_B}`,
  });
  assert.equal(crossStoreRes.statusCode, 404);

  // Missing hallId is rejected with 400
  const noHallRes = await app.inject({
    method: "GET",
    url: `/replenishment/public/${PUBLIC_TOKEN}/orders/${ORDER_A}`,
  });
  assert.equal(noHallRes.statusCode, 400);

  // Public stores endpoint returns store-linked active staffNames
  const pubStores = await app.inject({ method: "GET", url: `/replenishment/public/${PUBLIC_TOKEN}/stores` });
  assert.equal(pubStores.statusCode, 200);
  const pubStoresBody = pubStores.json() as { stores: { hallId: string; staffNames?: string[] }[] };
  assert.deepEqual(pubStoresBody.stores[0]?.staffNames, ["小林", "王水姣"]);

  // Invalid token returns 404
  const badTokenRes = await app.inject({
    method: "GET",
    url: `/replenishment/public/wrong-token/orders/${ORDER_A}?hallId=${HALL_A}`,
  });
  assert.equal(badTokenRes.statusCode, 404);

  await app.close();
});

test("role boundaries enforce FINANCE block, SALESPERSON store isolation, and multi-role union semantics", async () => {
  let currentActor: TransferActor | null = null;
  const app = Fastify();
  app.register(createReplenishmentHttpPlugin({
    authenticate: async () => currentActor,
    store: createFakeStore(),
    now: () => "2026-12-15T04:02:00.000Z",
  }));

  // FINANCE blocked on all ERP endpoints
  currentActor = makeActor(["FINANCE"], null);
  assert.equal((await app.inject({ method: "GET", url: "/replenishment/list" })).statusCode, 403);
  assert.equal((await app.inject({ method: "GET", url: "/replenishment/config" })).statusCode, 403);

  // SALESPERSON (+ FINANCE multi-role) restricted to own store & blocked from warehouse actions
  currentActor = makeActor(["FINANCE", "SALESPERSON"], HALL_A);
  const salesStores = await app.inject({ method: "GET", url: "/replenishment/stores" });
  assert.equal(salesStores.statusCode, 200);
  assert.equal((salesStores.json() as { stores: unknown[] }).stores.length, 1);
  assert.equal((await app.inject({ method: "GET", url: "/replenishment/config" })).statusCode, 403);
  assert.equal((await app.inject({ method: "POST", url: "/replenishment/ship", payload: { orderIds: [ORDER_A], trackings: [] } })).statusCode, 403);
  assert.equal((await app.inject({ method: "POST", url: `/replenishment/${ORDER_A}/mark-printed`, payload: { mode: "claim" } })).statusCode, 403);
  assert.equal((await app.inject({ method: "POST", url: `/replenishment/${ORDER_A}/delete`, payload: {} })).statusCode, 403);
  assert.equal((await app.inject({ method: "POST", url: "/replenishment/create", payload: { hallId: HALL_B, authorName: "A", note: "test", items: [] } })).statusCode, 403);

  // WAREHOUSE + SALESPERSON multi-role merges to WAREHOUSE with full access
  currentActor = makeActor(["WAREHOUSE", "SALESPERSON"], HALL_A);
  const whStores = await app.inject({ method: "GET", url: "/replenishment/stores" });
  assert.equal(whStores.statusCode, 200);
  assert.equal((whStores.json() as { stores: unknown[] }).stores.length, 2);
  assert.equal((await app.inject({ method: "GET", url: "/replenishment/config" })).statusCode, 200);
  assert.equal((await app.inject({ method: "POST", url: `/replenishment/${ORDER_A}/mark-printed`, payload: { mode: "claim" } })).statusCode, 200);
  const delRes = await app.inject({ method: "POST", url: `/replenishment/${ORDER_A}/delete`, payload: {} });
  assert.equal(delRes.statusCode, 200);
  assert.deepEqual(delRes.json(), { deleted: { id: ORDER_A, number: "BH-202612-0001" } });
  assert.equal((await app.inject({ method: "POST", url: "/replenishment/00000000-0000-4000-8000-000000000000/delete", payload: {} })).statusCode, 404);
  assert.equal((await app.inject({ method: "POST", url: "/replenishment/cccccccc-cccc-4ccc-8ccc-cccccccccccc/delete", payload: {} })).statusCode, 409);


  const create = (authorName: unknown, url = "/replenishment/create") => app.inject({
    method: "POST", url, payload: { hallId: HALL_A, authorName, items: [], note: "衣架", businessDate: "2020-01-01" },
  });
  const reminders = () => app.inject({ method: "GET", url: "/replenishment/reminders" });
  assert.deepEqual((await reminders()).json(), { pending: 3, unprinted: 2 });
  assert.equal((await create("小林")).statusCode, 403);
  for (const url of ["/replenishment/print-agent/poll", `/replenishment/print-agent/${ORDER_A}/ack`, `/replenishment/${ORDER_A}/create-transfer`]) {
    assert.equal((await app.inject({ method: "POST", url })).statusCode, 404);
  }
  currentActor = makeActor(["ADMIN"], HALL_A);
  const adminReminders = await reminders();
  assert.equal(adminReminders.statusCode, 200);
  assert.deepEqual(adminReminders.json(), { pending: 3, unprinted: 2 });
  assert.equal((await create("小林")).statusCode, 403);
  currentActor = makeActor(["FINANCE"], null);
  assert.equal((await reminders()).statusCode, 403);
  currentActor = makeActor(["SALESPERSON"], HALL_A);
  assert.equal((await reminders()).statusCode, 403);
  for (const url of ["/replenishment/create", `/replenishment/public/${PUBLIC_TOKEN}/orders`]) {
    assert.equal((await create("  ", url)).statusCode, 400);
    assert.equal((await create(["小林"], url)).statusCode, 400);
    const response = await create("小林", url);
    assert.equal(response.statusCode, 201);
    assert.equal(response.json().order.businessDate, "2026-12-15");
  }

  // productId query filter on list endpoint is validated and forwarded
  const matchedList = await app.inject({ method: "GET", url: `/replenishment/list?productId=${PROD_1}` });
  assert.equal(matchedList.statusCode, 200);
  assert.equal((matchedList.json() as { totalCount: number }).totalCount, 1);

  const missedList = await app.inject({ method: "GET", url: "/replenishment/list?productId=00000000-0000-4000-8000-000000000000" });
  assert.equal(missedList.statusCode, 200);
  assert.equal((missedList.json() as { totalCount: number }).totalCount, 0);

  const badProductList = await app.inject({ method: "GET", url: "/replenishment/list?productId=not-a-uuid" });
  assert.equal(badProductList.statusCode, 400);

  await app.close();
});

test("ERP and public endpoints update a replenishment order in place with store scope and expectedUpdatedAt", async () => {
  const calls: { input: { hallId: string; authorName: string; note: string; items: readonly { skuId: string; quantity: number }[]; expectedUpdatedAt?: string }; restrictHallId: string | null }[] = [];
  let actor: TransferActor | null = makeActor(["SALESPERSON"], HALL_A);
  const app = Fastify();
  app.register(createReplenishmentHttpPlugin({
    authenticate: async () => actor,
    store: createFakeStore((input, restrictHallId) => calls.push({ input, restrictHallId })),
    now: () => "2026-12-15T04:02:00.000Z",
  }));
  const payload = { hallId: HALL_A, authorName: "小林", note: "更新说明", items: [{ skuId: SKU_1, quantity: 4 }], expectedUpdatedAt: "2026-12-15T04:00:00.000Z" };
  const erp = await app.inject({ method: "POST", url: `/replenishment/${ORDER_A}/update`, payload });
  assert.equal(erp.statusCode, 200);
  assert.deepEqual(calls[0], { input: payload, restrictHallId: HALL_A });
  assert.equal(erp.json().order.note, "更新说明");
  actor = makeActor(["WAREHOUSE"], HALL_A);
  assert.equal((await app.inject({ method: "POST", url: `/replenishment/${ORDER_A}/update`, payload })).statusCode, 403);
  actor = makeActor(["SALESPERSON"], HALL_B);
  assert.equal((await app.inject({ method: "POST", url: `/replenishment/${ORDER_A}/update`, payload })).statusCode, 403);
  actor = null;
  const publicUpdate = await app.inject({ method: "POST", url: `/replenishment/public/${PUBLIC_TOKEN}/orders/${ORDER_A}/update`, payload });
  assert.equal(publicUpdate.statusCode, 200);
  assert.deepEqual(calls[1], { input: payload, restrictHallId: HALL_A });
  assert.equal((await app.inject({ method: "POST", url: `/replenishment/public/${PUBLIC_TOKEN}/orders/${ORDER_A}/update`, payload: { ...payload, hallId: undefined } })).statusCode, 400);
  assert.equal((await app.inject({ method: "POST", url: `/replenishment/public/${PUBLIC_TOKEN}/orders/${ORDER_A}/update`, payload: { ...payload, expectedUpdatedAt: "bad" } })).statusCode, 400);
  await app.close();
});

test("public withdrawal is scoped by hallId regardless of source", async () => {
  const app = Fastify();
  app.register(createReplenishmentHttpPlugin({ authenticate: async () => null, store: createFakeStore(undefined, "ERP"), now: () => "2026-12-22T09:00:00.000Z" }));
  const response = await app.inject({ method: "POST", url: `/replenishment/public/${PUBLIC_TOKEN}/orders/${ORDER_A}/withdraw`, payload: { hallId: HALL_A } });
  assert.equal(response.statusCode, 200);
  assert.equal(response.json().order.status, "WITHDRAWN");
  const crossStore = await app.inject({ method: "POST", url: `/replenishment/public/${PUBLIC_TOKEN}/orders/${ORDER_A}/withdraw`, payload: { hallId: HALL_B } });
  assert.equal(crossStore.statusCode, 404);
  await app.close();
});


test("tracking carrier inference covers ZTO 79xx prefix, builds carrier-scoped kuaidi100 URL, and never returns unauthenticated decoy tracks", async () => {
  assert.deepEqual(inferCourierCarrier("79055744929344"), { code: "zhongtong", name: "中通快递" });
  assert.equal(buildDirectTrackingUrl("79055744929344"), "https://www.kuaidi100.com/chaxun?com=zhongtong&nu=79055744929344");
  const res = await fetchUpstreamTracking({ trackingNo: "79055744929344", phoneLast4: "1881", apiUrl: null, apiKey: null });
  assert.deepEqual(res, { carrier: "中通快递", isSigned: false, tracks: [], ok: false });
});

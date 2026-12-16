import test from "node:test";
import assert from "node:assert/strict";
import Fastify from "fastify";
import { DomainError } from "../../../packages/domain/src/errors.ts";
import {
  BATCH_APPROVE_MAX_ITEMS,
  executeBatchApprove,
  formatBatchApproveError,
  parseBatchApproveRequest,
  trackClientDisconnect,
} from "./batch-approve.ts";

test("parseBatchApproveRequest accepts valid batch input", () => {
  const parsed = parseBatchApproveRequest({
    requestKey: "batch-approve-1",
    items: [
      { id: "00000000-0000-4000-8000-000000000001", expectedVersion: 1 },
      { id: "00000000-0000-4000-8000-000000000002", expectedVersion: 3 },
    ],
  });
  assert.equal(parsed.requestKey, "batch-approve-1");
  assert.equal(parsed.items.length, 2);
  assert.deepEqual(parsed.items[1], { id: "00000000-0000-4000-8000-000000000002", expectedVersion: 3 });
});

test("parseBatchApproveRequest rejects empty, over-limit, duplicate, and malformed items", () => {
  assert.throws(() => parseBatchApproveRequest({ requestKey: "k1", items: [] }), /至少选择一张/);
  const overLimit = Array.from({ length: BATCH_APPROVE_MAX_ITEMS + 1 }, (_, i) => ({
    id: `doc-${i}`,
    expectedVersion: 1,
  }));
  assert.throws(() => parseBatchApproveRequest({ requestKey: "k1", items: overLimit }), /最多批量审核 50 张/);
  assert.throws(
    () =>
      parseBatchApproveRequest({
        requestKey: "k1",
        items: [
          { id: "doc-1", expectedVersion: 1 },
          { id: "doc-1", expectedVersion: 2 },
        ],
      }),
    /重复单据/,
  );
  assert.throws(
    () => parseBatchApproveRequest({ requestKey: "k1", items: [{ id: "doc-1", expectedVersion: 0 }] }),
    /版本号无效/,
  );
  assert.throws(
    () => parseBatchApproveRequest({ requestKey: "a".repeat(151), items: [{ id: "doc-1", expectedVersion: 1 }] }),
    /提交编号过长/,
  );
});

test("executeBatchApprove processes each item independently and formats errors in Chinese", async () => {
  const seenKeys: string[] = [];
  const res = await executeBatchApprove({
    requestKey: "batch-123",
    docLabel: "销货单",
    items: [
      { id: "s1", expectedVersion: 1 },
      { id: "s2", expectedVersion: 2 },
      { id: "s3", expectedVersion: 1 },
      { id: "s4", expectedVersion: 1 },
    ],
    approveOne: async (item, itemRequestKey) => {
      seenKeys.push(itemRequestKey);
      if (item.id === "s1") return { version: 2, operationId: "op-1" };
      if (item.id === "s2") throw new DomainError("VERSION_CONFLICT", "stale");
      if (item.id === "s3") throw new DomainError("BELOW_MINIMUM_PRICE", "below min");
      throw new Error("boom");
    },
  });

  assert.deepEqual(seenKeys, ["batch-123:s1", "batch-123:s2", "batch-123:s3", "batch-123:s4"]);
  assert.equal(res.totalCount, 4);
  assert.equal(res.succeededCount, 1);
  assert.equal(res.failedCount, 3);
  assert.deepEqual(res.results[0], { id: "s1", status: "APPROVED", version: 2, operationId: "op-1" });
  assert.equal(res.results[1]?.status, "FAILED");
  assert.equal(res.results[1]?.code, "VERSION_CONFLICT");
  assert.match(res.results[1]?.message ?? "", /刚被其他人修改/);
  assert.equal(res.results[2]?.code, "BELOW_MINIMUM_PRICE");
  assert.match(res.results[2]?.message ?? "", /低于最低售价/);
  assert.equal(res.results[3]?.code, "INTERNAL_ERROR");
  assert.match(res.results[3]?.message ?? "", /请稍后重试/);
});

test("formatBatchApproveError covers credit limit and permission errors", () => {
  assert.match(
    formatBatchApproveError("销货单", new DomainError("CREDIT_LIMIT_EXCEEDED", "exceeded")),
    /信用额度/,
  );
  assert.match(
    formatBatchApproveError("调拨单", new DomainError("FORBIDDEN", "denied")),
    /无权审核该调拨单/,
  );
});

test("trackClientDisconnect does not stop normal multi-item HTTP POST after body stream ends", async () => {
  const app = Fastify();
  app.post("/test-batch", async (request, reply) => {
    const batch = parseBatchApproveRequest(request.body);
    const disconnect = trackClientDisconnect(reply.raw);
    try {
      await new Promise(resolve => setTimeout(resolve, 10));
      const res = await executeBatchApprove({
        requestKey: batch.requestKey,
        items: batch.items,
        docLabel: "调拨单",
        shouldStop: disconnect.isDisconnected,
        approveOne: async (item) => {
          await new Promise(resolve => setTimeout(resolve, 5));
          return { version: item.expectedVersion + 1, operationId: `op-${item.id}` };
        },
      });
      return reply.send(res);
    } finally {
      disconnect.cleanup();
    }
  });
  await app.ready();
  try {
    const response = await app.inject({
      method: "POST",
      url: "/test-batch",
      payload: {
        requestKey: "http-batch-1",
        items: [
          { id: "d1", expectedVersion: 1 },
          { id: "d2", expectedVersion: 2 },
          { id: "d3", expectedVersion: 3 },
        ],
      },
    });
    assert.equal(response.statusCode, 200);
    const body = response.json();
    assert.equal(body.totalCount, 3);
    assert.equal(body.succeededCount, 3);
    assert.equal(body.failedCount, 0);
    assert.equal(body.results.length, 3);
  } finally {
    await app.close();
  }
});

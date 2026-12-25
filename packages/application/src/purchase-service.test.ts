import assert from "node:assert/strict";
import test from "node:test";
import type { InventoryBalanceRow, InventoryLedgerRow } from "../../domain/src/inventory.ts";
import { businessDate, entityId, minorAmount, quantity, version } from "../../domain/src/values.ts";
import type { EntityId, EntityKind } from "../../domain/src/values.ts";
import type {
  PurchaseActor, PurchaseAuditRow, PurchaseDocument, PurchaseReceiptRow,
  PurchaseTransaction, PurchaseUnitOfWork, StoredPurchase,
} from "./purchase-ports.ts";
import { createPurchaseService } from "./purchase-service.ts";

const ID = <K extends EntityKind>(kind: K, n: number): EntityId<K> =>
  entityId(kind, `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`);

function createMemoryPurchaseUow() {
  const docs = new Map<string, StoredPurchase>();
  const receipts = new Map<string, PurchaseReceiptRow>();
  const balances = new Map<string, InventoryBalanceRow>();
  const ledger: InventoryLedgerRow[] = [];
  const audits: PurchaseAuditRow[] = [];
  const numbers = new Map<string, string>();
  let seq = 1;

  const accountAdmin = ID("account", 1);
  const accountWarehouse = ID("account", 2);
  const accountSales = ID("account", 3);
  const staffAdmin = ID("staff", 1);
  const staffWarehouse = ID("staff", 2);
  const staffSales = ID("staff", 3);
  const staffResignedWarehouse = ID("staff", 4);
  const staffFacts = new Map([
    [staffAdmin, { id: staffAdmin, role: "ADMIN", employmentStatus: "在职" }],
    [staffWarehouse, { id: staffWarehouse, role: "WAREHOUSE", employmentStatus: "在职" }],
    [staffSales, { id: staffSales, role: "SALESPERSON", employmentStatus: "在职" }],
    [staffResignedWarehouse, { id: staffResignedWarehouse, role: "WAREHOUSE", employmentStatus: "离职" }],
  ]);
  const hallId = ID("hall", 10);
  const supplierId = ID("supplier", 20);
  const warehouseId = ID("warehouse", 30);
  const skuA = ID("sku", 40);
  const skuB = ID("sku", 41);

  balances.set(`${warehouseId}|${skuA}`, {
    warehouseId, skuId: skuA, quantity: quantity("5"), version: version(1),
    lastOperationId: null, updatedAt: "2026-12-01T00:00:00.000Z",
  });
  balances.set(`${warehouseId}|${skuB}`, {
    warehouseId, skuId: skuB, quantity: quantity("10"), version: version(1),
    lastOperationId: null, updatedAt: "2026-12-01T00:00:00.000Z",
  });

  const identities = new Map([
    [accountAdmin, { accountId: accountAdmin, staffId: staffAdmin, loginEnabled: true, role: "ADMIN", employmentStatus: "在职", hallId: null, hallEnabled: null }],
    [accountWarehouse, { accountId: accountWarehouse, staffId: staffWarehouse, loginEnabled: true, role: "WAREHOUSE", employmentStatus: "在职", hallId: null, hallEnabled: null }],
    [accountSales, { accountId: accountSales, staffId: staffSales, loginEnabled: true, role: "SALESPERSON", employmentStatus: "在职", hallId, hallEnabled: true }],
  ]);

  const warehouseState = { enabled: true, hallEnabled: true };
  const uow: PurchaseUnitOfWork = {
    async transaction<T>(work: (tx: PurchaseTransaction) => Promise<T>): Promise<T> {
      const tx: PurchaseTransaction = {
        async reserveRuntimeDocumentNumber(input) {
          const existing = numbers.get(input.documentId);
          if (existing) return existing;
          const ym = (input.businessDate ?? "2026-12-01").slice(0, 7);
          const allocated = `PS-${ym}-${String(seq++).padStart(4, "0")}`;
          numbers.set(input.documentId, allocated);
          return allocated;
        },
        async assertRuntimeDocumentNumber(input) {
          assert.equal(numbers.get(input.documentId), input.number);
        },
        async resolveDocumentSkus(input) {
          return input.selections.map(s => entityId("sku", s.skuId!));
        },
        async getCurrentPurchaseIdentity(accountId) { return identities.get(accountId); },
        async getCurrentPurchaseSnapshots(skuIds) {
          return new Map(skuIds.map(id => [id, {
            productCode: id === skuA ? "NJ-001" : "NJ-002",
            productName: id === skuA ? "羊毛大衣" : "针织毛衣",
            colorName: "黑色", fitName: "标准版", sizeName: "L", barcode: null,
          }]));
        },
        async getPurchase(id) {
          const found = docs.get(id);
          return found ? structuredClone(found) : undefined;
        },
        async putRuntimePurchase(document: PurchaseDocument) {
          docs.set(document.header.id, { document: structuredClone(document), stockBasis: "RUNTIME_LEDGER" });
        },
        async getReceipt(actorId, requestKey) {
          return receipts.get(`${actorId}|${requestKey}`);
        },
        async insertReceipt(row) {
          receipts.set(`${row.actorAccountId}|${row.requestKey}`, structuredClone(row));
        },
        async getWarehouseFact(id) {
          return id === warehouseId ? { id, enabled: warehouseState.enabled, hallEnabled: warehouseState.hallEnabled } : undefined;
        },
        async getSupplierFact(id) {
          return id === supplierId ? { id, enabled: true } : undefined;
        },
        async getResponsibleStaffFact(id) {
          return staffFacts.get(id);
        },
        async getSkuFact(id) {
          return id === skuA || id === skuB ? { id, enabled: true } : undefined;
        },
        async lockBalances() {},
        async getBalance(wId, sId) {
          const found = balances.get(`${wId}|${sId}`);
          return found ? structuredClone(found) : undefined;
        },
        async putBalance(row) {
          balances.set(`${row.warehouseId}|${row.skuId}`, structuredClone(row));
        },
        async listPurchaseLedger(id) {
          return ledger.filter(l => l.source.kind === "PURCHASE" && l.source.purchaseId === id);
        },
        async appendLedger(row) {
          ledger.push(structuredClone(row));
        },
        async appendAudit(row) {
          audits.push(structuredClone(row));
        },
      };
      return work(tx);
    },
  };

  let idCounter = 1000;
  const service = createPurchaseService({
    unitOfWork: uow,
    now: () => "2026-12-07T02:00:00.000Z",
    newId: <K extends EntityKind>(kind: K) => ID(kind, idCounter++),
  });

  const admin: PurchaseActor = { accountId: accountAdmin, hallId: null, role: "ADMIN" };
  const warehouse: PurchaseActor = { accountId: accountWarehouse, hallId: null, role: "WAREHOUSE" };
  const salesperson: PurchaseActor = { accountId: accountSales, hallId, role: "SALESPERSON" };
  return { service, unitOfWork: uow, admin, warehouse, salesperson, staffAdmin, staffWarehouse, staffSales, staffResignedWarehouse, staffFacts, supplierId, warehouseId, skuA, skuB, docs, balances, ledger, audits, warehouseState };
}

test("purchase service: mixed in/out netting, approve/unapprove exact stock reversal, idempotent replay, and void", async () => {
  const env = createMemoryPurchaseUow();

  // Save draft with mixed in (+10 @ 100.00 = +1000.00) and out (-2 @ 80.00 = -160.00) => net 840.00 (84000 minor)
  const saveCmd = {
    actor: env.warehouse,
    requestKey: "save-1",
    action: "SAVE" as const,
    expectedVersion: null,
    proposal: {
      purchaseId: null,
      businessDate: "2026-12-07",
      businessType: "PURCHASE" as const,
      supplierId: env.supplierId,
      warehouseId: env.warehouseId,
      note: "首批冬季入库含次品退回",
      lines: [
        { skuId: env.skuA, quantity: "10", unitPrice: "100.00" },
        { skuId: env.skuB, quantity: "-2", unitPrice: "80.00" },
      ],
    },
  };
  const saved = await env.service.execute(saveCmd);
  assert.equal(saved.status, "DRAFT");
  assert.equal(saved.version, 1);

  // Idempotent replay returns exact same result
  const replayed = await env.service.execute(saveCmd);
  assert.deepEqual(replayed, saved);

  const stored = env.docs.get(saved.purchaseId)!;
  assert.match(stored.document.header.number, /^PS-\d{4}-\d{2}-\d{4}$/);
  assert.equal(stored.document.header.totalAmount, 84000n);

  // Approve posts +10 to skuA (5 -> 15) and -2 to skuB (10 -> 8)
  const approved = await env.service.execute({
    actor: env.admin, requestKey: "approve-1", action: "APPROVE",
    purchaseId: saved.purchaseId, expectedVersion: version(1),
  });
  assert.equal(approved.status, "APPROVED");
  assert.equal(approved.version, 2);
  assert.equal(approved.ledgerEntryIds.length, 2);
  assert.equal(env.balances.get(`${env.warehouseId}|${env.skuA}`)!.quantity, 15n);
  assert.equal(env.balances.get(`${env.warehouseId}|${env.skuB}`)!.quantity, 8n);

  // Unapprove reverses exactly back to original stock (15 -> 5, 8 -> 10) and reopens DRAFT
  const unapproved = await env.service.execute({
    actor: env.warehouse, requestKey: "unapprove-1", action: "UNAPPROVE",
    purchaseId: saved.purchaseId, expectedVersion: version(2),
  });
  assert.equal(unapproved.status, "DRAFT");
  assert.equal(unapproved.version, 3);
  assert.equal(env.balances.get(`${env.warehouseId}|${env.skuA}`)!.quantity, 5n);
  assert.equal(env.balances.get(`${env.warehouseId}|${env.skuB}`)!.quantity, 10n);

  // Void from DRAFT succeeds and does not touch inventory
  const voided = await env.service.execute({
    actor: env.admin, requestKey: "void-1", action: "VOID",
    purchaseId: saved.purchaseId, expectedVersion: version(3),
  });
  assert.equal(voided.status, "VOID");
  assert.equal(voided.version, 4);
  assert.equal(voided.ledgerEntryIds.length, 0);
});

test("purchase service: RETURN forbids positive quantities and SALESPERSON is forbidden", async () => {
  const env = createMemoryPurchaseUow();
  await assert.rejects(
    () => env.service.execute({
      actor: env.admin, requestKey: "ret-bad", action: "SAVE", expectedVersion: null,
      proposal: {
        purchaseId: null, businessDate: "2026-12-07", businessType: "RETURN",
        supplierId: env.supplierId, warehouseId: env.warehouseId, note: null,
        lines: [{ skuId: env.skuA, quantity: "3", unitPrice: "50.00" }],
      },
    }),
    (err: { code?: string }) => err.code === "INVALID_PURCHASE_QUANTITY",
  );

  await assert.rejects(
    () => env.service.execute({
      actor: env.salesperson, requestKey: "sales-denied", action: "SAVE", expectedVersion: null,
      proposal: {
        purchaseId: null, businessDate: "2026-12-07", businessType: "PURCHASE",
        supplierId: env.supplierId, warehouseId: env.warehouseId, note: null,
        lines: [{ skuId: env.skuA, quantity: "1", unitPrice: "50.00" }],
      },
    }),
    (err: { code?: string }) => err.code === "FORBIDDEN",
  );
});

test("purchase service: client-pinned purchaseId on create prevents duplicate drafts under concurrent request keys", async () => {
  const env = createMemoryPurchaseUow();
  const pinnedId = ID("purchase", 888);
  const first = await env.service.execute({
    actor: env.warehouse, requestKey: "pin-1", action: "SAVE", expectedVersion: null,
    proposal: {
      purchaseId: pinnedId, businessDate: "2026-12-07", businessType: "PURCHASE",
      supplierId: env.supplierId, warehouseId: env.warehouseId, note: null,
      lines: [{ skuId: env.skuA, quantity: "2", unitPrice: "50.00" }],
    },
  });
  assert.equal(first.purchaseId, pinnedId);
  assert.equal(first.version, 1);

  await assert.rejects(
    () => env.service.execute({
      actor: env.warehouse, requestKey: "pin-2", action: "SAVE", expectedVersion: null,
      proposal: {
        purchaseId: pinnedId, businessDate: "2026-12-07", businessType: "PURCHASE",
        supplierId: env.supplierId, warehouseId: env.warehouseId, note: "race",
        lines: [{ skuId: env.skuA, quantity: "2", unitPrice: "50.00" }],
      },
    }),
    (err: { code?: string }) => err.code === "VERSION_CONFLICT",
  );
  await assert.rejects(
    () => env.service.execute({
      actor: env.admin, requestKey: "int64-min-bad", action: "SAVE", expectedVersion: null,
      proposal: {
        purchaseId: null, businessDate: "2026-12-07", businessType: "RETURN",
        supplierId: env.supplierId, warehouseId: env.warehouseId, note: null,
        lines: [{ skuId: env.skuA, quantity: "-9223372036854775808", unitPrice: "0.00" }],
      },
    }),
    (err: { code?: string }) => err.code === "INVALID_PURCHASE_QUANTITY",
  );
  // Clearing an already-assigned responsibleStaffId to null must be rejected cleanly at domain boundary (not DB 23514)
  await assert.rejects(
    () => env.service.execute({
      actor: env.admin, requestKey: "clear-resp-bad", action: "SAVE", expectedVersion: version(1),
      proposal: {
        purchaseId: pinnedId, businessDate: "2026-12-07", businessType: "PURCHASE",
        supplierId: env.supplierId, warehouseId: env.warehouseId, responsibleStaffId: null, note: null,
        lines: [{ skuId: env.skuA, quantity: "2", unitPrice: "50.00" }],
      },
    }),
    (err: { code?: string }) => err.code === "INVALID_RESPONSIBLE_STAFF",
  );
  // Order-independent net amount check: +6e15 + 6e15 - 6e15 = +6e15 must succeed regardless of line order
  const largeNet = await env.service.execute({
    actor: env.admin, requestKey: "order-indep-net", action: "SAVE", expectedVersion: null,
    proposal: {
      purchaseId: null, businessDate: "2026-12-07", businessType: "PURCHASE",
      supplierId: env.supplierId, warehouseId: env.warehouseId, note: null,
      lines: [
        { skuId: env.skuA, quantity: "1", unitPrice: "6000000000000000.00" },
        { skuId: env.skuB, quantity: "1", unitPrice: "6000000000000000.00" },
        { skuId: env.skuA, quantity: "-1", unitPrice: "6000000000000000.00" },
      ],
    },
  });
  assert.equal(env.docs.get(largeNet.purchaseId)?.document.header.totalAmount, 600000000000000000n);
  // Two return lines aggregating to -9223372036854775808 cannot be reversed on UNAPPROVE -> APPROVE must reject
  const irrevDraft = await env.service.execute({
    actor: env.admin, requestKey: "irrev-save", action: "SAVE", expectedVersion: null,
    proposal: {
      purchaseId: null, businessDate: "2026-12-07", businessType: "RETURN",
      supplierId: env.supplierId, warehouseId: env.warehouseId, note: null,
      lines: [
        { skuId: env.skuA, quantity: "-9223372036854775807", unitPrice: "0.00" },
        { skuId: env.skuA, quantity: "-1", unitPrice: "0.00" },
      ],
    },
  });
  await assert.rejects(
    () => env.service.execute({
      actor: env.admin, requestKey: "irrev-approve", action: "APPROVE",
      purchaseId: irrevDraft.purchaseId, expectedVersion: version(1),
    }),
    (err: { code?: string }) => err.code === "QUANTITY_OVERFLOW",
  );
  assert.equal(env.docs.size, 3);
  // Mixed -1 / +1 purchase approved at int64 max balance must unapprove cleanly by reversing ledger effects in reverse order
  env.balances.set(`${env.warehouseId}|${env.skuB}`, {
    warehouseId: env.warehouseId, skuId: env.skuB,
    quantity: quantity("9223372036854775807"), version: version(1), lastOperationId: ID("operation", 1), updatedAt: "2026-12-07T01:00:00.000Z",
  });
  const boundaryDraft = await env.service.execute({
    actor: env.admin, requestKey: "boundary-save", action: "SAVE", expectedVersion: null,
    proposal: {
      purchaseId: null, businessDate: "2026-12-07", businessType: "PURCHASE",
      supplierId: env.supplierId, warehouseId: env.warehouseId, note: null,
      lines: [
        { skuId: env.skuB, quantity: "-1", unitPrice: "10.00" },
        { skuId: env.skuB, quantity: "1", unitPrice: "10.00" },
      ],
    },
  });
  await env.service.execute({ actor: env.admin, requestKey: "boundary-approve", action: "APPROVE", purchaseId: boundaryDraft.purchaseId, expectedVersion: version(1) });
  assert.equal(env.balances.get(`${env.warehouseId}|${env.skuB}`)?.quantity, 9223372036854775807n);
  await env.service.execute({ actor: env.admin, requestKey: "boundary-unapprove", action: "UNAPPROVE", purchaseId: boundaryDraft.purchaseId, expectedVersion: version(2) });
  assert.equal(env.balances.get(`${env.warehouseId}|${env.skuB}`)?.quantity, 9223372036854775807n);
  // Mixed [+MAX, +1, -1] from balance 0 must approve AND unapprove cleanly regardless of random line UUID order
  env.balances.set(`${env.warehouseId}|${env.skuA}`, {
    warehouseId: env.warehouseId, skuId: env.skuA,
    quantity: quantity("0"), version: version(1), lastOperationId: ID("operation", 2), updatedAt: "2026-12-07T01:00:00.000Z",
  });
  const mixedExtreme = await env.service.execute({
    actor: env.admin, requestKey: "mixed-extreme-save", action: "SAVE", expectedVersion: null,
    proposal: {
      purchaseId: null, businessDate: "2026-12-07", businessType: "PURCHASE",
      supplierId: env.supplierId, warehouseId: env.warehouseId, note: null,
      lines: [
        { skuId: env.skuA, quantity: "9223372036854775807", unitPrice: "0.00" },
        { skuId: env.skuA, quantity: "1", unitPrice: "0.00" },
        { skuId: env.skuA, quantity: "-1", unitPrice: "0.00" },
      ],
    },
  });
  const approveRes = await env.service.execute({ actor: env.admin, requestKey: "mixed-extreme-approve", action: "APPROVE", purchaseId: mixedExtreme.purchaseId, expectedVersion: version(1) });
  assert.equal(env.balances.get(`${env.warehouseId}|${env.skuA}`)?.quantity, 9223372036854775807n);
  // Ledger IDs within the same operation must be strictly ascending in actual posting order so ORDER BY posted_at DESC, id DESC always shows the latest balance on top
  for (let i = 1; i < approveRes.ledgerEntryIds.length; i++) {
    assert.ok(approveRes.ledgerEntryIds[i - 1]! < approveRes.ledgerEntryIds[i]!, "Sequential ledger IDs must be strictly ascending in posting order");
  }
  const unapproveRes = await env.service.execute({ actor: env.admin, requestKey: "mixed-extreme-unapprove", action: "UNAPPROVE", purchaseId: mixedExtreme.purchaseId, expectedVersion: version(2) });
  assert.equal(env.balances.get(`${env.warehouseId}|${env.skuA}`)?.quantity, 0n);

  // Disabling the warehouse or its hall after saving a draft must block APPROVE
  env.warehouseState.enabled = false;
  await assert.rejects(
    () => env.service.execute({ actor: env.admin, requestKey: "disabled-wh-approve", action: "APPROVE", purchaseId: mixedExtreme.purchaseId, expectedVersion: version(3) }),
    (err: { code?: string }) => err.code === "WAREHOUSE_UNAVAILABLE",
  );
  env.warehouseState.enabled = true;
  env.warehouseState.hallEnabled = false;
  await assert.rejects(
    () => env.service.execute({ actor: env.admin, requestKey: "disabled-hall-approve", action: "APPROVE", purchaseId: mixedExtreme.purchaseId, expectedVersion: version(3) }),
    (err: { code?: string }) => err.code === "WAREHOUSE_UNAVAILABLE",
  );
  env.warehouseState.hallEnabled = true;
  // Post-lock monotonic timestamp: even with identical clock reading, second posting strictly advances postedAt beyond prior balance updatedAt
  const approveEntry = env.ledger.find(e => e.id === approveRes.ledgerEntryIds[0]);
  const unapproveEntry = env.ledger.find(e => e.id === unapproveRes.ledgerEntryIds[0]);
  assert.ok(approveEntry && unapproveEntry && Date.parse(unapproveEntry.postedAt) > Date.parse(approveEntry.postedAt),
    "Sequential postings to the same key must strictly advance postedAt for unambiguous ledger ordering");
  // SAVE and VOID after UNAPPROVE must also strictly advance updatedAt & audit occurredAt even when wall clock has not moved
  const unapprovedDocTime = Date.parse(env.docs.get(mixedExtreme.purchaseId)!.document.header.updatedAt!);
  await env.service.execute({
    actor: env.admin, requestKey: "post-unapprove-save", action: "SAVE", expectedVersion: version(3),
    proposal: {
      purchaseId: mixedExtreme.purchaseId, businessDate: "2026-12-07", businessType: "PURCHASE",
      supplierId: env.supplierId, warehouseId: env.warehouseId, note: "revised after unapprove",
      lines: [{ skuId: env.skuA, quantity: "1", unitPrice: "10.00" }],
    },
  });
  const savedAfterUnapproveTime = Date.parse(env.docs.get(mixedExtreme.purchaseId)!.document.header.updatedAt!);
  assert.ok(savedAfterUnapproveTime > unapprovedDocTime, "SAVE after UNAPPROVE must strictly advance updatedAt");
  await env.service.execute({
    actor: env.admin, requestKey: "post-unapprove-void", action: "VOID",
    purchaseId: mixedExtreme.purchaseId, expectedVersion: version(4),
  });
  const voidAfterSaveTime = Date.parse(env.docs.get(mixedExtreme.purchaseId)!.document.header.updatedAt!);
  assert.ok(voidAfterSaveTime > savedAfterUnapproveTime, "VOID after SAVE must strictly advance updatedAt");
});

test("purchase service: responsibleStaffId only allows active ADMIN or WAREHOUSE (rejects SALESPERSON and newly picked resigned staff)", async () => {
  const env = createMemoryPurchaseUow();
  // SALESPERSON must be rejected as responsible staff
  await assert.rejects(
    () => env.service.execute({
      actor: env.admin, requestKey: "resp-sales-bad", action: "SAVE", expectedVersion: null,
      proposal: {
        purchaseId: null, businessDate: "2026-12-07", businessType: "PURCHASE",
        supplierId: env.supplierId, warehouseId: env.warehouseId, responsibleStaffId: env.staffSales, note: null,
        lines: [{ skuId: env.skuA, quantity: "1", unitPrice: "50.00" }],
      },
    }),
    (err: { code?: string }) => err.code === "INVALID_RESPONSIBLE_STAFF",
  );
  // Resigned WAREHOUSE cannot be newly assigned
  await assert.rejects(
    () => env.service.execute({
      actor: env.admin, requestKey: "resp-resigned-bad", action: "SAVE", expectedVersion: null,
      proposal: {
        purchaseId: null, businessDate: "2026-12-07", businessType: "PURCHASE",
        supplierId: env.supplierId, warehouseId: env.warehouseId, responsibleStaffId: env.staffResignedWarehouse, note: null,
        lines: [{ skuId: env.skuA, quantity: "1", unitPrice: "50.00" }],
      },
    }),
    (err: { code?: string }) => err.code === "INVALID_RESPONSIBLE_STAFF",
  );
  // Unknown staff ID rejected with RESPONSIBLE_STAFF_UNAVAILABLE
  await assert.rejects(
    () => env.service.execute({
      actor: env.admin, requestKey: "resp-missing-bad", action: "SAVE", expectedVersion: null,
      proposal: {
        purchaseId: null, businessDate: "2026-12-07", businessType: "PURCHASE",
        supplierId: env.supplierId, warehouseId: env.warehouseId, responsibleStaffId: ID("staff", 999), note: null,
        lines: [{ skuId: env.skuA, quantity: "1", unitPrice: "50.00" }],
      },
    }),
    (err: { code?: string }) => err.code === "RESPONSIBLE_STAFF_UNAVAILABLE",
  );
  // Active WAREHOUSE succeeds, and stays retainable if later resigned while editing the same draft
  const saved = await env.service.execute({
    actor: env.admin, requestKey: "resp-wh-ok", action: "SAVE", expectedVersion: null,
    proposal: {
      purchaseId: null, businessDate: "2026-12-07", businessType: "PURCHASE",
      supplierId: env.supplierId, warehouseId: env.warehouseId, responsibleStaffId: env.staffWarehouse, note: null,
      lines: [{ skuId: env.skuA, quantity: "1", unitPrice: "50.00" }],
    },
  });
  assert.equal(env.docs.get(saved.purchaseId)?.document.header.responsibleStaffId, env.staffWarehouse);
  env.staffFacts.set(env.staffWarehouse, { id: env.staffWarehouse, role: "WAREHOUSE", employmentStatus: "离职" });
  const edited = await env.service.execute({
    actor: env.admin, requestKey: "resp-wh-retained-ok", action: "SAVE", expectedVersion: version(1),
    proposal: {
      purchaseId: saved.purchaseId, businessDate: "2026-12-07", businessType: "PURCHASE",
      supplierId: env.supplierId, warehouseId: env.warehouseId, responsibleStaffId: env.staffWarehouse, note: "保留原离职仓管",
      lines: [{ skuId: env.skuA, quantity: "2", unitPrice: "50.00" }],
    },
  });
  assert.equal(edited.version, 2);
});

test("purchase service: CUTOFF_HISTORY approved purchase unapproves via baseline anchor and reverses stock", async () => {
  const { planPublishedDocumentInventoryAnchor, canonicalDocumentInventorySnapshot } = await import("../../domain/src/document-inventory-effects.ts");
  const { decodeInventorySnapshot } = await import("../../../adapters/postgres/src/published-document-inventory-anchor-reader.ts");
  const env = createMemoryPurchaseUow();
  const purchaseId = ID("purchase", 777);
  const lineId = ID("purchaseLine", 778);
  const anchorOpId = ID("operation", 779);
  const doc = {
    header: {
      id: purchaseId, number: "PS-2026-12-0006", businessType: "PURCHASE" as const,
      businessDate: businessDate("2026-12-07"), supplierId: env.supplierId, warehouseId: env.warehouseId,
      status: "APPROVED" as const, version: version(1), totalAmount: minorAmount("20000"),
      responsibleStaffId: null, note: null, createdByAccountId: null, createdByStaffId: null,
      approvedByStaffId: null, createdHallId: null, createdAt: null, updatedAt: "2026-12-07T05:30:04.000Z",
      approvedByAccountId: null, approvedAt: "2026-12-07T05:30:04.000Z",
    },
    lines: [{
      id: lineId, purchaseId, lineNo: 1, skuId: env.skuA, quantity: quantity("4"),
      unitPrice: minorAmount("5000"), lineAmount: minorAmount("20000"), isCurrent: true,
      snapshot: { productCode: "P001", productName: "外套", colorName: "黑", fitName: "A", sizeName: "L", barcode: null },
    }],
  };
  env.docs.set(purchaseId, { document: structuredClone(doc), stockBasis: "CUTOFF_HISTORY" });
  env.balances.set(`${env.warehouseId}|${env.skuA}`, {
    warehouseId: env.warehouseId, skuId: env.skuA, quantity: quantity("10"),
    version: version(1), lastOperationId: null, updatedAt: "2026-12-07T05:30:04.000Z",
  });
  const decoded = decodeInventorySnapshot({
    header: { id: purchaseId, business_type: "PURCHASE", business_date: "2026-12-07", warehouse_id: env.warehouseId, status: "APPROVED", version: 1 },
    lines: [{ id: lineId, purchase_id: purchaseId, line_no: 1, sku_id: env.skuA, quantity: 4, is_current: true }],
    settlements: [],
  }, "PURCHASE", purchaseId);
  const anchor = planPublishedDocumentInventoryAnchor({
    snapshot: decoded,
    receipt: { id: anchorOpId, action: "MIGRATE_DOCUMENT", status: "COMMITTED", targetKind: "PURCHASE", targetId: purchaseId, targetVersion: version(1), actorAccountId: env.admin.accountId, completedAt: "2026-12-09T00:00:00.000Z" },
    audit: { operationId: anchorOpId, actorAccountId: env.admin.accountId, occurredAt: "2026-12-09T00:00:00.000Z", oldVersion: null, newVersion: version(1) },
    coverage: { state: "CONFIRMED", baselineBatchId: "00000000-0000-4000-8000-000000000111", baselineManifestSha256: "a".repeat(64), cutoffAt: "2026-11-16T03:40:00.000Z", snapshotKey: canonicalDocumentInventorySnapshot(decoded) },
  });
  const anchoredService = createPurchaseService({
    now: () => "2026-12-09T03:00:00.000Z",
    newId: (() => { let n = 5000; return <K extends Parameters<typeof ID>[0]>(k: K) => ID(k, ++n); })() as never,
    unitOfWork: {
      transaction<T>(work: (tx: PurchaseTransaction) => Promise<T>) {
        return env.unitOfWork.transaction(tx => work({
          ...tx,
          async getDocumentInventoryAnchor(kind, id) {
            assert.equal(kind, "PURCHASE");
            assert.equal(id, purchaseId);
            return anchor;
          },
        }));
      },
    },
  });
  const unapproved = await anchoredService.execute({
    actor: env.warehouse, requestKey: "cutoff-unapprove-1", action: "UNAPPROVE",
    purchaseId, expectedVersion: version(1),
  });
  assert.equal(unapproved.status, "DRAFT");
  assert.equal(unapproved.version, 2);
  assert.equal(unapproved.ledgerEntryIds.length, 1);
  assert.equal(env.balances.get(`${env.warehouseId}|${env.skuA}`)?.quantity, 6n);
});

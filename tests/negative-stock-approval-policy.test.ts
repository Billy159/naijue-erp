import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";
import { assertApprovalNegativeStockPolicy, type InventoryPostingTransaction } from "../packages/application/src/inventory-posting.ts";
import { NegativeStockError } from "../packages/domain/src/negative-stock-error.ts";
import type { InventoryLedgerRow } from "../packages/domain/src/inventory.ts";
import { businessDate, entityId, quantity, version } from "../packages/domain/src/values.ts";
import { parseSalesCommand } from "../apps/api/src/input.ts";
import { parseTransferCommand } from "../apps/api/src/transfer-input.ts";
import { formatBatchApproveError } from "../apps/api/src/batch-approve.ts";
import { DomainError } from "../packages/domain/src/errors.ts";
import { validatedNegativeStockDiagnostic } from "../apps/web/src/sales/commands/contracts.ts";
import { validateSalesCommand } from "../apps/web/src/sales/commands/validation.ts";
import { validateTransferCommand } from "../apps/web/src/transfers/commands/validation.ts";

const WH_A = entityId("warehouse", "11111111-1111-4111-8111-111111111111");
const SKU_1 = entityId("sku", "22222222-2222-4222-8222-222222222222");
const SKU_2 = entityId("sku", "33333333-3333-4333-8333-333333333333");
const DOC_1 = entityId("sales", "44444444-4444-4444-8444-444444444444");
const LINE_1 = entityId("salesLine", "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa");
const TRF_1 = entityId("transfer", "55555555-5555-4555-8555-555555555555");
const OP_1 = entityId("operation", "66666666-6666-4666-8666-666666666666");
const ACC_1 = entityId("account", "77777777-7777-4777-8777-777777777777");
const LEDGER_1 = entityId("ledger", "88888888-8888-4888-8888-888888888888");
const LEDGER_2 = entityId("ledger", "99999999-9999-4999-8999-999999999999");

function ledgerEntry(
  id: typeof LEDGER_1,
  skuId: typeof SKU_1,
  delta: bigint,
): InventoryLedgerRow {
  return {
    id,
    operationId: OP_1,
    eventKind: "APPROVE",
    warehouseId: WH_A,
    skuId,
    quantityDelta: quantity(delta.toString()),
    source: { kind: "SALES", salesId: DOC_1, salesLineId: LINE_1, endpoint: "SALES_WAREHOUSE" },
    sourceDocumentVersion: version(1),
    reversesEntryId: null,
    businessDate: businessDate("2026-12-15"),
    postedAt: "2026-12-15T08:00:00.000Z",
  };
}

function makeTx(balances: Record<string, bigint>, allowNegativeStock: boolean): InventoryPostingTransaction {
  return {
    async getBalance(_warehouseId, skuId) {
      const q = balances[skuId];
      if (q === undefined) return undefined;
      return {
        warehouseId: WH_A,
        skuId,
        quantity: quantity(q.toString()),
        version: version(1),
        lastOperationId: OP_1,
        updatedAt: "2026-12-15T07:00:00.000Z",
      };
    },
    async getWarehouseAllowNegativeStock() { return allowNegativeStock; },
    async appendLedger() {},
    async putBalance() {},
  };
}

describe("negative-stock approval policy", () => {
  it("allows approval when stock is sufficient", async () => {
    const tx = makeTx({ [SKU_1]: 5n }, false);
    await assert.doesNotReject(() => assertApprovalNegativeStockPolicy(tx, [ledgerEntry(LEDGER_1, SKU_1, -5n)], false));
  });

  it("ignores incoming (return) stock entries even when current stock is negative", async () => {
    const tx = makeTx({ [SKU_1]: -3n }, false);
    await assert.doesNotReject(() => assertApprovalNegativeStockPolicy(tx, [ledgerEntry(LEDGER_1, SKU_1, 2n)], false));
  });

  it("blocks approval with INSUFFICIENT_STOCK when hall disallows negative stock even if confirmed", async () => {
    const tx = makeTx({ [SKU_1]: 1n }, false);
    await assert.rejects(
      () => assertApprovalNegativeStockPolicy(tx, [ledgerEntry(LEDGER_1, SKU_1, -3n)], true),
      (err: unknown) => {
        assert.ok(err instanceof NegativeStockError);
        assert.equal(err.code, "INSUFFICIENT_STOCK");
        assert.equal(err.allowNegativeStock, false);
        assert.deepEqual(err.shortages, [{
          warehouseId: WH_A,
          skuId: SKU_1,
          currentQuantity: "1",
          deltaQuantity: "-3",
          afterQuantity: "-2",
        }]);
        return true;
      },
    );
  });

  it("requires secondary confirmation when hall allows negative stock and confirmNegativeStock is false", async () => {
    const tx = makeTx({ [SKU_1]: 0n }, true);
    await assert.rejects(
      () => assertApprovalNegativeStockPolicy(tx, [ledgerEntry(LEDGER_1, SKU_1, -2n)], false),
      (err: unknown) => {
        assert.ok(err instanceof NegativeStockError);
        assert.equal(err.code, "NEGATIVE_STOCK_CONFIRMATION_REQUIRED");
        assert.equal(err.allowNegativeStock, true);
        assert.deepEqual(err.shortages, [{
          warehouseId: WH_A,
          skuId: SKU_1,
          currentQuantity: "0",
          deltaQuantity: "-2",
          afterQuantity: "-2",
        }]);
        return true;
      },
    );
  });

  it("permits approval when hall allows negative stock and confirmNegativeStock is true", async () => {
    const tx = makeTx({ [SKU_1]: 0n }, true);
    await assert.doesNotReject(() => assertApprovalNegativeStockPolicy(tx, [ledgerEntry(LEDGER_1, SKU_1, -2n)], true));
  });

  it("aggregates multiple lines of the same SKU before checking stock", async () => {
    const tx = makeTx({ [SKU_1]: 2n, [SKU_2]: 1n }, true);
    await assert.rejects(
      () => assertApprovalNegativeStockPolicy(
        tx,
        [
          ledgerEntry(LEDGER_1, SKU_1, -2n),
          ledgerEntry(LEDGER_2, SKU_1, 1n),
          ledgerEntry(LEDGER_2, SKU_2, -2n),
        ],
        false,
      ),
      (err: unknown) => {
        assert.ok(err instanceof NegativeStockError);
        assert.equal(err.shortages.length, 1);
        assert.equal(err.shortages[0]!.skuId, SKU_2);
        assert.equal(err.shortages[0]!.currentQuantity, "1");
        assert.equal(err.shortages[0]!.deltaQuantity, "-2");
        assert.equal(err.shortages[0]!.afterQuantity, "-1");
        return true;
      },
    );
  });

  it("accepts confirmNegativeStock: true only on APPROVE commands for API and web validators", () => {
    const salesActor = { accountId: ACC_1, hallId: null };
    const transferActor = { accountId: ACC_1, hallId: null, role: "ADMIN" as const };
    const salesApprove = parseSalesCommand(
      { action: "APPROVE", requestKey: "rk-1", expectedVersion: 1, salesId: DOC_1, confirmNegativeStock: true },
      salesActor,
    );
    assert.equal(salesApprove.action, "APPROVE");
    assert.equal(salesApprove.confirmNegativeStock, true);

    assert.throws(() => parseSalesCommand(
      { action: "APPROVE", requestKey: "rk-2", expectedVersion: 1, salesId: DOC_1, confirmNegativeStock: false },
      salesActor,
    ));
    assert.throws(() => parseSalesCommand(
      { action: "VOID", requestKey: "rk-3", expectedVersion: 1, salesId: DOC_1, confirmNegativeStock: true },
      salesActor,
    ));

    const trfApprove = parseTransferCommand(
      { action: "APPROVE", requestKey: "rk-4", expectedVersion: 1, transferId: TRF_1, confirmNegativeStock: true },
      transferActor,
    );
    assert.equal(trfApprove.action, "APPROVE");
    assert.equal(trfApprove.confirmNegativeStock, true);

    assert.throws(() => parseTransferCommand(
      { action: "UNAPPROVE", requestKey: "rk-5", expectedVersion: 1, transferId: TRF_1, confirmNegativeStock: true },
      transferActor,
    ));

    const webSales = validateSalesCommand({ action: "APPROVE", requestKey: "rk-6", expectedVersion: 1, salesId: DOC_1, confirmNegativeStock: true });
    assert.equal(webSales.action === "APPROVE" && webSales.confirmNegativeStock, true);
    const webTrf = validateTransferCommand({ action: "APPROVE", requestKey: "rk-7", expectedVersion: 1, transferId: TRF_1, confirmNegativeStock: true });
    assert.equal(webTrf.action === "APPROVE" && webTrf.confirmNegativeStock, true);
  });

  it("validates negativeStock error diagnostics and formats batch-approve errors", () => {
    const valid = validatedNegativeStockDiagnostic({
      allowNegativeStock: true,
      shortages: [{ warehouseId: WH_A, skuId: SKU_1, currentQuantity: "0", deltaQuantity: "-2", afterQuantity: "-2" }],
    });
    assert.ok(valid);
    assert.equal(valid.allowNegativeStock, true);
    assert.equal(valid.shortages[0]!.currentQuantity, "0");

    assert.equal(validatedNegativeStockDiagnostic({ allowNegativeStock: true, shortages: [] }), null);
    assert.match(formatBatchApproveError("销货单", new DomainError("INSUFFICIENT_STOCK", "")), /不允许负库存/);
    assert.match(formatBatchApproveError("调拨单", new DomainError("NEGATIVE_STOCK_CONFIRMATION_REQUIRED", "")), /二次确认/);
  });

  it("keeps ADD COLUMN DDL before UPDATE DML and disables/re-enables hall maintenance triggers around backfill in migration 0023", () => {
    const sql = fs.readFileSync(
      path.join(process.cwd(), "adapters/postgres/migrations/0023_hall_cashier_mode_and_negative_stock.sql"),
      "utf8",
    );
    const lastAddCol = sql.lastIndexOf("ADD COLUMN");
    const firstDisable = sql.indexOf("DISABLE TRIGGER hall_maintenance_final_consistency");
    const firstUpdate = sql.indexOf("UPDATE naijue_erp.hall");
    const firstEnable = sql.indexOf("ENABLE TRIGGER hall_maintenance_final_consistency");
    assert.ok(lastAddCol > 0 && firstDisable > 0 && firstUpdate > 0 && firstEnable > 0);
    assert.ok(lastAddCol < firstDisable && firstDisable < firstUpdate && firstUpdate < firstEnable);
  });

  it("allows sales negative-stock approval with secondary confirmation across all halls while preserving transfer hall policy and draft-save hints", () => {
    const salesUow = fs.readFileSync(path.join(process.cwd(), "adapters/postgres/src/sales-unit-of-work.ts"), "utf8");
    const transferUow = fs.readFileSync(path.join(process.cwd(), "adapters/postgres/src/transfer-unit-of-work.ts"), "utf8");
    assert.ok(!salesUow.includes("SELECT h.allow_negative_stock"), "sales UoW must not hard-block negative stock by hall switch");
    assert.ok(transferUow.includes("SELECT h.allow_negative_stock"), "transfer UoW must keep hall allow_negative_stock enforcement unchanged");

    const salesDrawer = fs.readFileSync(path.join(process.cwd(), "apps/web/src/v2/pages/sales/SalesDetailDrawerV2.tsx"), "utf8");
    const salesBody = fs.readFileSync(path.join(process.cwd(), "apps/web/src/v2/pages/sales/SalesEditableBodyV2.tsx"), "utf8");
    assert.ok(salesDrawer.includes("仍可正常保存草稿"), "SalesDetailDrawerV2 must explicitly inform users that negative-stock drafts can be saved");
    assert.ok(salesBody.includes("可保存"), "SalesEditableBodyV2 row stock bubble must explicitly indicate draft saving is allowed");
    assert.ok(!salesDrawer.includes("blocking: !stockSnap.allowNegativeStock"), "SalesDetailDrawerV2 must not show blocking red stock errors");

    const m0030 = fs.readFileSync(path.join(process.cwd(), "adapters/postgres/migrations/0030_finance_sales_approve.sql"), "utf8");
    assert.ok(m0030.includes("'FINANCE' = ANY(actor.roles)") && m0030.includes("command IN ('APPROVE', 'UNAPPROVE')"));

    const m0031 = fs.readFileSync(path.join(process.cwd(), "adapters/postgres/migrations/0031_salesperson_approve_sales.sql"), "utf8");
    assert.ok(m0031.includes("ELSIF command = 'APPROVE'") && m0031.includes("target_hall IS DISTINCT FROM actor.hall_id"));
    assert.ok(m0031.includes("salesperson cannot approve gift or zero-price sales document"));
    assert.ok(m0031.includes("salesperson cannot approve sales with unallocated order discount"));
    assert.ok(m0031.includes("salesperson cannot approve sales below minimum price"));
    assert.ok(m0031.includes("salesperson cannot approve negative-stock sales document"));
    assert.ok(m0031.includes("salesperson cannot approve negative-stock transfer document"));

    const m0037 = fs.readFileSync(path.join(process.cwd(), "adapters/postgres/migrations/0037_salesperson_allow_gift_approve.sql"), "utf8");
    assert.ok(m0037.includes("l.is_gift IS NOT TRUE AND l.deal_price <= 0"));
    assert.ok(m0037.includes("l.is_gift IS NOT TRUE") && m0037.includes("salesperson cannot approve zero-price sales document"));
    assert.ok(!m0037.includes("l.is_gift IS TRUE OR l.deal_price <= 0"));

    const m0040 = fs.readFileSync(path.join(process.cwd(), "adapters/postgres/migrations/0040_salesperson_incoming_transfer_ignore_negative_stock.sql"), "utf8");
    assert.ok(m0040.includes("salesperson cannot approve negative-stock sales document"));
    assert.ok(!m0040.includes("salesperson cannot approve negative-stock transfer document"));

    const transferServiceSrc = fs.readFileSync(path.join(process.cwd(), "packages/application/src/transfer-service.ts"), "utf8");
    assert.ok(transferServiceSrc.includes("skipNegativeStockForIncomingHallSalesperson"), "transfer-service must exempt incoming-hall salesperson approval from negative-stock blocking");
  });

  it("hard-blocks negative stock when disallowNegativeStock is true even if hall allows negative stock and confirmNegativeStock is true", async () => {
    const tx = makeTx({ [SKU_1]: 0n }, true);
    await assert.rejects(
      () => assertApprovalNegativeStockPolicy(tx, [ledgerEntry(LEDGER_1, SKU_1, -2n)], true, {
        disallowNegativeStock: true,
        disallowMessage: "出库仓库存不足，营业员无法进行负库存审核",
      }),
      (err: unknown) => {
        assert.ok(err instanceof NegativeStockError);
        assert.equal(err.code, "INSUFFICIENT_STOCK");
        assert.equal(err.allowNegativeStock, false);
        assert.match(err.message, /营业员无法进行负库存审核/);
        return true;
      },
    );
  });
});

/** SCRIPTED PROTOCOL AND APPLICATION EVIDENCE ONLY. No PostgreSQL parser, real locks, races or durability. */
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { PostgresPostingBalances } from "../adapters/postgres/src/inventory-posting-balances.ts";
import { PostgresSalesUnitOfWork } from "../adapters/postgres/src/sales-unit-of-work.ts";
import { PostgresTransferUnitOfWork } from "../adapters/postgres/src/transfer-unit-of-work.ts";
import type { PgSalesClient, PgSalesResult } from "../adapters/postgres/src/sales-unit-of-work.ts";
import { assertPostingCoverage, applyInventoryEntry } from "../packages/application/src/inventory-posting.ts";
import { createSalesService } from "../packages/application/src/sales-service.ts";
import { createTransferService } from "../packages/application/src/transfer-service.ts";
import { COMPLETE_SCOPE_DECISION } from "../adapters/postgres/src/codec.ts";
import type { InventoryBalanceRow, InventoryLedgerRow } from "../packages/domain/src/inventory.ts";
import { moneyToSql } from "../adapters/postgres/src/codec.ts";
import { quantity, version } from "../packages/domain/src/values.ts";
import { actor, ids, sid, syntheticDraft, SYNTHETIC_RULES } from "./support/synthetic-fixtures.ts";
import { actor as transferActor, ids as transferIds, draft as transferDraft } from "./support/synthetic-transfer.ts";
interface Step { readonly sql: RegExp; readonly rows?: readonly Record<string, unknown>[]; readonly count?: number; readonly error?: Error; readonly inspect?: (values: unknown[], sql: string) => void }
class Client implements PgSalesClient {
  readonly calls: { sql: string; values: unknown[] }[] = []; readonly releases: (Error | boolean | undefined)[] = [];
  private readonly steps: Step[];
  constructor(steps: Step[]) { this.steps = steps; }
  async query(sql: string, values: unknown[] = []): Promise<PgSalesResult> {
    this.calls.push({ sql, values: structuredClone(values) }); const step = this.steps.shift(); assert.ok(step, `Unexpected protocol query ${sql}`);
    assert.match(sql, step.sql); step.inspect?.(values, sql); if (step.error) throw step.error;
    return { rows: structuredClone([...(step.rows ?? [])]), rowCount: step.count ?? step.rows?.length ?? 1 };
  }
  release(error?: Error | boolean): void { this.releases.push(error); }
  done(): void { assert.equal(this.steps.length, 0); assert.equal(this.releases.length, 1); }
}
const time = "2026-10-20T12:00:00.000000Z"; const batchId = sid("operation", 9900);
const begin: Step = { sql: /^BEGIN ISOLATION LEVEL READ COMMITTED$/ }, commit: Step = { sql: /^COMMIT$/ }, rollback: Step = { sql: /^ROLLBACK$/ };
const publicationRow = () => ({ id: batchId, completed: true, final_approval: true, checkpoint: { sequence: 2, cursor: 4,
  expected: { WAREHOUSE: 2, SKU: 1, INVENTORY_LEDGER: 0, IMPORT_BATCH: 1 }, counts: { WAREHOUSE: 2, SKU: 1, INVENTORY_LEDGER: 0, IMPORT_BATCH: 1 } } });
function publication(row: Record<string, unknown> = publicationRow()): Step[] {
  return [{ sql: /posting:publication/, rows: [row], inspect(values, sql) { assert.deepEqual(values, [COMPLETE_SCOPE_DECISION]); assert.match(sql, /LIMIT 2/); } } ];
}
function zero(warehouseId = ids.warehouse, skuId = ids.sku, overrides: Record<string, unknown> = {}): Step {
  return { sql: /posting:zero-key/, rows: [{ warehouse_id: warehouseId, sku_id: skuId, warehouse_published: true, sku_published: true, balance_absent: true, ledger_absent: true, valid_size: true, ...overrides }],
    inspect(values, sql) { assert.deepEqual(values, [warehouseId, skuId, batchId]); assert.match(sql, /FOR SHARE OF w, h, s, p, c, f, m/); assert.doesNotMatch(sql, /SUM\(|CROSS JOIN/); } };
}
function endpoints(invalid = false): Step {
  const wh = [transferIds.fromWarehouse, transferIds.toWarehouse];
  return { sql: /posting:zero-key/, rows: wh.map((w,i) => zero(w, transferIds.sku, { sku_published: !(invalid && i === 1) }).rows![0]!),
    inspect(v, sql) { assert.deepEqual(v, [wh, wh.map(() => transferIds.sku), batchId]); assert.match(sql, /FOR SHARE OF w, h, s, p, c, f, m/); } };
}
function locks(keys: readonly { warehouseId: string; skuId: string }[], balances: Record<string, unknown>[] = []): Step[] {
  const unique = [...new Map(keys.map(row => [JSON.stringify([row.warehouseId, row.skuId]), row])).entries()].sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0);
  return [{ sql: /^SELECT naijue_erp.inventory_key_lock_batch/, inspect(values) { assert.deepEqual(values, [unique.map(([, r]) => r.warehouseId),unique.map(([, r]) => r.skuId)]); } },
    { sql: /ORDER BY b.warehouse_id, b.sku_id FOR UPDATE OF b/, rows: balances, inspect(values) { assert.deepEqual(values, [unique.map(([, row]) => row.warehouseId), unique.map(([, row]) => row.skuId)]); } }];
}
function actionIdentity(kind: 'sales' | 'transfer'): Step[] {
  const current = kind === 'sales' ? actor : transferActor;
  return [{ sql: new RegExp(`${kind}-authorization:identity`), rows: [{ account_id: current.accountId, staff_id: sid('staff', kind === 'sales' ? 16 : 210), login_enabled: true,
    role: kind === 'sales' ? 'ADMIN' : transferActor.role, employment_status: '在职', hall_id: current.hallId }], inspect(values) { assert.deepEqual(values, [current.accountId]); } },
    { sql: new RegExp(`${kind}-authorization:hall`), rows: [{ id: current.hallId, enabled: true }], inspect(values) { assert.deepEqual(values, [current.hallId]); } }];
}
const firstInsert = (amount: string): Step => ({ sql: /^INSERT INTO naijue_erp.inventory_balance/, inspect(values, sql) { assert.equal(values[2], amount); assert.equal(values[3], 1); assert.equal(values[5], time); assert.match(sql, /ON CONFLICT \(warehouse_id, sku_id\) DO NOTHING/); assert.doesNotMatch(sql, /DO UPDATE/); } });
const update = (amount: string): Step => ({ sql: /^UPDATE naijue_erp.inventory_balance/, inspect(values) { assert.equal(values[2], amount); assert.equal(values[3], 2); assert.equal(values[6], 1); } });
const ledger: Step = { sql: /^INSERT INTO naijue_erp.inventory_ledger/ };
const finals = (kind: "sales" | "transfer"): Step[] => [{ sql: new RegExp(`^UPDATE naijue_erp.${kind}_header`), inspect(values, sql) {
  assert.match(sql, /responsible_staff_id/); assert.equal(values[kind === "sales" ? 20 : 15], null);
} }, { sql: /^INSERT INTO naijue_erp.audit_change/ }, { sql: /^INSERT INTO naijue_erp.operation_receipt/ }];
// These synthetic stored headers deliberately have no responsible employee.
// A selected nullable database column is explicit SQL NULL, never an omitted key.
function salesScenario(): { read: Step[]; proof: Step[]; writes: Step[]; execute(client: Client): Promise<unknown> } {
  const source = syntheticDraft("SALE", ["2", "3"]); const draft = { ...source, lines: source.lines.map(line => ({ ...line, skuId: ids.sku })) }; const h = draft.header;
  const header = { id: h.id, number: h.number, business_type: h.businessType, business_date: h.businessDate, hall_id: h.hallId, customer_id: h.customerId, salesperson_id: h.salespersonId, warehouse_id: h.warehouseId,
    status: "DRAFT", version: 1, gross_amount: moneyToSql(h.grossAmount), order_discount: moneyToSql(h.orderDiscount), net_due: moneyToSql(h.netDue), note: h.note, responsible_staff_id: null, created_by_staff_id: null, approved_by_staff_id: null, created_by_account_id: actor.accountId,
    created_hall_id: actor.hallId, created_at: time, updated_at: time, approved_by_account_id: null, approved_at: null, stock_basis: "RUNTIME_LEDGER" };
  const lines = draft.lines.map(l => ({ id: l.id, sales_id: l.salesId, line_no: l.lineNo, sku_id: l.skuId, quantity: l.quantity.toString(), reference_price: l.referencePrice === null ? null : moneyToSql(l.referencePrice), deal_price: moneyToSql(l.dealPrice),
    line_amount: moneyToSql(l.lineAmount), allocated_discount: l.allocatedDiscount === null ? null : moneyToSql(l.allocatedDiscount), is_gift: l.isGift, pricing_rule: l.pricingRule, discount_tenths: l.discountTenths, zero_confirmed: l.zeroConfirmed,
    product_code_snapshot: l.snapshot.productCode, product_name_snapshot: l.snapshot.productName, color_name_snapshot: l.snapshot.colorName, fit_name_snapshot: l.snapshot.fitName, size_name_snapshot: l.snapshot.sizeName, barcode_snapshot: l.snapshot.barcode, is_current: true }));
  return { read: [{ sql: /^SELECT pg_advisory_xact_lock/ }, { sql: /FROM naijue_erp.operation_receipt/, rows: [] }, { sql: /^SELECT pg_advisory_xact_lock/ }, { sql: /FROM naijue_erp.sales_header/, rows: [header] },
    { sql: /FROM naijue_erp.sales_line/, rows: lines }, { sql: /FROM naijue_erp.sales_settlement/, rows: draft.settlements.map(r => ({ id: r.id, sales_id: r.salesId, line_no: r.lineNo, payment_account_id: r.paymentAccountId, payment_method_id_snapshot: r.paymentMethodId, direction: r.direction, amount: moneyToSql(r.amount) })) },
    ...actionIdentity('sales'), { sql: /FROM naijue_erp.inventory_ledger/, rows: [] }, ...locks([{ warehouseId: ids.warehouse, skuId: ids.sku }])], proof: [...publication(), zero()], writes: [ledger, firstInsert("-2"), ledger, update("-5"), ...finals("sales")],
    execute(client) { let n = 10_000; return createSalesService({ unitOfWork: new PostgresSalesUnitOfWork({ async connect() { return client; } }), authorization: { async assertAllowed() {} }, rules: SYNTHETIC_RULES, now: () => time, newId: kind => sid(kind, n++) })
      .execute({ action: "APPROVE", actor, salesId: ids.sales, expectedVersion: version(1), requestKey: "first-actual-approval" }); } };
}
function transferScenario(): ReturnType<typeof salesScenario> {
  const draft = transferDraft(["2", "3"]); const h = draft.header;
  return { read: [{ sql: /^SELECT pg_advisory_xact_lock/ }, { sql: /FROM naijue_erp.operation_receipt/, rows: [] }, { sql: /^SELECT pg_advisory_xact_lock/ },
    { sql: /FROM naijue_erp.transfer_header/, rows: [{ id: h.id, number: h.number, business_date: h.businessDate, from_warehouse_id: h.fromWarehouseId, to_warehouse_id: h.toWarehouseId, status: "DRAFT", version: 1,
      note: h.note, responsible_staff_id: null, created_by_staff_id: null, approved_by_staff_id: null, created_by_account_id: transferActor.accountId, created_hall_id: transferActor.hallId, created_role: "SALESPERSON", created_at: time, updated_at: time, approved_by_account_id: null, approved_at: null, stock_basis: "RUNTIME_LEDGER" }] },
    { sql: /FROM naijue_erp.transfer_line/, rows: draft.lines.map(l => ({ id: l.id, transfer_id: l.transferId, line_no: l.lineNo, sku_id: l.skuId, quantity: l.quantity.toString(), is_current: true,
      product_code_snapshot: l.snapshot.productCode, product_name_snapshot: l.snapshot.productName, color_name_snapshot: l.snapshot.colorName, fit_name_snapshot: l.snapshot.fitName, size_name_snapshot: l.snapshot.sizeName, barcode_snapshot: l.snapshot.barcode })) },
    ...actionIdentity('transfer'), { sql: /FROM naijue_erp.inventory_ledger/, rows: [] }, ...locks([{ warehouseId: h.toWarehouseId, skuId: transferIds.sku }, { warehouseId: h.fromWarehouseId, skuId: transferIds.sku }])],
    proof: [...publication(), endpoints()],
    writes: [{ ...ledger, count: 2 }, { ...firstInsert("-2"), count: 2, inspect(v, sql) {
      assert.deepEqual(v[2], ["-2","2"]); assert.deepEqual(v[3], [1,1]); assert.deepEqual(v[5], [time,time]); assert.match(sql,/DO NOTHING/); assert.doesNotMatch(sql,/DO UPDATE/);
    } }, { ...ledger, count: 2 }, { ...update("-5"), count: 2, inspect(v) {
      assert.deepEqual(v[2], ["-5","5"]); assert.deepEqual(v[3], [2,2]); assert.deepEqual(v[6], [1,1]);
    } }, ...finals("transfer")],
    execute(client) { let n = 11_000; return createTransferService({ unitOfWork: new PostgresTransferUnitOfWork({ async connect() { return client; } }), authorization: { async assertAllowed() {} }, references: { async assertValid() {} }, now: () => time, newId: kind => sid(kind, n++) })
      .execute({ action: "APPROVE", actor: transferActor, transferId: transferIds.transfer, expectedVersion: version(1), requestKey: "first-actual-approval" }); } };
}
for (const [kind, scenario] of [["SALES", salesScenario], ["TRANSFER", transferScenario]] as const) {
  test(`first-use pg protocol ${kind}: selected responsible staff preserves SQL NULL or an exact ID without inference`, async () => {
    for (const responsibleStaffId of [null, sid("staff", 12003)]) {
      const s = scenario(); const headerIndex = s.read.findIndex(step => step.sql.test(`FROM naijue_erp.${kind.toLowerCase()}_header`));
      assert.ok(headerIndex >= 0); const selected = s.read[headerIndex]!;
      const reads = [...s.read]; reads[headerIndex] = { ...selected, rows: selected.rows!.map(row => ({ ...row, responsible_staff_id: responsibleStaffId })),
        inspect(values, sql) { selected.inspect?.(values, sql); assert.match(sql, /\bresponsible_staff_id\b/); } };
      // Plain saved reads do not acquire action identity or posting-key locks.
      const client = new Client([begin, ...reads.slice(0, headerIndex + (kind === "SALES" ? 3 : 2)), commit]);
      const pool = { async connect() { return client; } };
      if (kind === "SALES") await new PostgresSalesUnitOfWork(pool).transaction(async tx => {
        await tx.getReceipt(actor.accountId, "read-selected-staff"); const stored = await tx.getSales(ids.sales);
        assert.ok(stored); assert.equal(stored.document.header.responsibleStaffId, responsibleStaffId);
      });
      else await new PostgresTransferUnitOfWork(pool).transaction(async tx => {
        await tx.getReceipt(transferActor.accountId, "read-selected-staff"); const stored = await tx.getTransfer(transferIds.transfer);
        assert.ok(stored); assert.equal(stored.document.header.responsibleStaffId, responsibleStaffId);
      });
      client.done(); assert.ok(client.calls.every(c => !/^(INSERT|UPDATE|DELETE)/.test(c.sql)));
    }
  });
  test(`first-use pg protocol ${kind}: omitted or undefined selected responsible staff remains a decoding error`, async () => {
    for (const missing of [true, false]) {
      const s = scenario(); const headerIndex = s.read.findIndex(step => step.sql.test(`FROM naijue_erp.${kind.toLowerCase()}_header`));
      assert.ok(headerIndex >= 0); const selected = s.read[headerIndex]!;
      const row: Record<string, unknown> = { ...selected.rows![0], responsible_staff_id: undefined };
      if (missing) delete row.responsible_staff_id;
      const client = new Client([begin, ...s.read.slice(0, headerIndex), { ...selected, rows: [row] }, rollback]);
      await assert.rejects(s.execute(client), { code: "INVALID_DATABASE_VALUE" }); client.done();
      assert.equal(client.releases[0], undefined); assert.ok(client.calls.every(c => !/^(INSERT|UPDATE|DELETE)/.test(c.sql)));
    }
  });
  test(`first-use pg protocol ${kind}: repeated actual lines insert once per used key, preserve negative quantities and commit exact receipt/audit`, async () => {
    const s = scenario(); const client = new Client([begin, ...s.read, ...s.proof, ...s.writes, commit]); await s.execute(client); client.done();
    assert.equal(client.calls.filter(c => /^INSERT INTO naijue_erp.inventory_balance/.test(c.sql)).length, 1);
    assert.equal(client.calls.filter(c => c.sql.includes("posting:publication")).length, 1);
    assert.ok(client.calls.findIndex(c => c.sql.includes("posting:zero-key")) < client.calls.findIndex(c => /^INSERT/.test(c.sql)));
  });
  for (const label of ["ledger", "first balance", "header", "audit", "receipt"] as const) {
    test(`first-use pg protocol ${kind}: ${label} error requests rollback and never reports commit`, async () => {
      const s = scenario();
      const position = label === "header" ? s.writes.length - 3 : label === "audit" ? s.writes.length - 2 : label === "receipt" ? s.writes.length - 1 : label === "ledger" ? 0 : 1;
      const error = new Error(`synthetic first-use ${label} failure`); const writes = s.writes.slice(0, position + 1); writes[position] = { ...writes[position]!, error };
      const client = new Client([begin, ...s.read, ...s.proof, ...writes, rollback]); await assert.rejects(s.execute(client), error); client.done(); assert.equal(client.releases[0], undefined);
    });
  }
  test(`first-use pg protocol ${kind}: losing first-insert CAS is a conflict, never an upsert or synthetic success`, async () => {
    const s = scenario(); const client = new Client([begin, ...s.read, ...s.proof, s.writes[0]!, { ...s.writes[1]!, count: 0 }, rollback]);
    await assert.rejects(s.execute(client), { code: "VERSION_CONFLICT" }); client.done();
  });
  test(`first-use pg protocol ${kind}: unknown COMMIT keeps original outcome unknown, discards connection and never retries`, async () => {
    const s = scenario(); const error = new Error("synthetic COMMIT acknowledgement lost"); const client = new Client([begin, ...s.read, ...s.proof, ...s.writes, { ...commit, error }]);
    await assert.rejects(s.execute(client), error); client.done(); assert.equal(client.releases[0], error); assert.equal(client.calls.filter(c => c.sql === "COMMIT").length, 1);
    assert.equal(client.calls.some(c => c.sql === "ROLLBACK"), false, "An uncertain COMMIT is not a known rollback");
  });
}
function syntheticEntry(eventKind: "APPROVE" | "UNAPPROVE" = "APPROVE"): InventoryLedgerRow {
  return { id: sid("ledger", 12001), operationId: sid("operation", 12000), eventKind, warehouseId: ids.warehouse, skuId: ids.sku, quantityDelta: quantity("-2"),
    source: { kind: "SALES", salesId: ids.sales, salesLineId: ids.line, endpoint: "SALES_WAREHOUSE" }, sourceDocumentVersion: version(2), reversesEntryId: eventKind === "UNAPPROVE" ? sid("ledger", 11999) : null,
    businessDate: syntheticDraft().header.businessDate, postedAt: time };
}
test("first-use application: absent balance without explicit trusted proof still fails closed, including UNAPPROVE even with a hook", async () => {
  let proved = 0; let writes = 0; const old = { async getBalance() { return undefined; }, async appendLedger() { writes++; }, async putBalance() { writes++; } };
  await assert.rejects(assertPostingCoverage(old, [syntheticEntry()]), { code: "INVENTORY_NOT_READY" });
  await assert.rejects(applyInventoryEntry({ ...old, async assertAbsentBalanceIsPublishedZero() { proved++; } }, syntheticEntry("UNAPPROVE")), { code: "INVENTORY_NOT_READY" });
  assert.equal(proved, 0); assert.equal(writes, 0);
});
test("first-use pg protocol: proof is read-only, exact-key and cached only for this locked transaction", async () => {
  const client = new Client([...locks([{ warehouseId: ids.warehouse, skuId: ids.sku }]), ...publication(), zero()]);
  const balances = new PostgresPostingBalances((sql, values) => client.query(sql, values)); await balances.lock([{ warehouseId: ids.warehouse, skuId: ids.sku }]);
  assert.equal(balances.get(ids.warehouse, ids.sku), undefined); await balances.assertZero(ids.warehouse, ids.sku); await balances.assertZero(ids.warehouse, ids.sku);
  assert.equal(balances.get(ids.warehouse, ids.sku), undefined); await assert.rejects(balances.assertZero(ids.warehouse, ids.sku2), { code: "TRANSACTION_SCOPE" });
  assert.ok(client.calls.every(c => !/^(INSERT|UPDATE|DELETE)/.test(c.sql))); client.release(); client.done();
});
for (const [field, code] of [["warehouse_published", "INVENTORY_NOT_READY"], ["sku_published", "INVENTORY_NOT_READY"], ["balance_absent", "INVENTORY_INTEGRITY_FAILED"], ["ledger_absent", "INVENTORY_INTEGRITY_FAILED"], ["valid_size", "INVENTORY_INTEGRITY_FAILED"]] as const) {
  test(`first-use pg protocol: false ${field} never becomes zero success`, async () => {
    const s = salesScenario(); const client = new Client([begin, ...s.read, ...publication(), zero(ids.warehouse, ids.sku, { [field]: false }), rollback]);
    await assert.rejects(s.execute(client), { code }); client.done(); assert.ok(client.calls.every(c => !/^INSERT/.test(c.sql)));
  });
}
for (const [name, proof, code] of [
  ["unpublished", [{ sql: /posting:publication/, rows: [] }], "INVENTORY_NOT_READY"],
  ["incomplete checkpoint", [{ sql: /posting:publication/, rows: [{ ...publicationRow(), checkpoint: { ...publicationRow().checkpoint, cursor: 0 } }] }], "INVENTORY_INTEGRITY_FAILED"],
  ["missing final approval", [{ sql: /posting:publication/, rows: [{ ...publicationRow(), final_approval: false }] }], "INVENTORY_INTEGRITY_FAILED"],
] as const) {
  test(`first-use pg protocol: ${name} fails before any business effect`, async () => {
    const s = salesScenario(); const client = new Client([begin, ...s.read, ...proof, rollback]); await assert.rejects(s.execute(client), { code }); client.done();
  });
}
test("first-use pg protocol: waiter rereads the winning balance after canonical key lock and follows existing CAS, without second insert or zero proof", async () => {
  const original = syntheticEntry(); const row = { warehouse_id: ids.warehouse, sku_id: ids.sku, quantity: "-2", version: 1, last_operation_id: original.operationId, updated_at: time };
  const client = new Client([...locks([{ warehouseId: ids.warehouse, skuId: ids.sku }, { warehouseId: ids.warehouse, skuId: ids.sku }], [row]), update("-5")]);
  const balances = new PostgresPostingBalances((sql, values) => client.query(sql, values)); await balances.lock([{ warehouseId: ids.warehouse, skuId: ids.sku }, { warehouseId: ids.warehouse, skuId: ids.sku }]);
  const winner = balances.get(ids.warehouse, ids.sku)!; const next: InventoryBalanceRow = { ...winner, quantity: quantity("-5"), version: version(2), lastOperationId: sid("operation", 12002) }; await balances.put(next);
  assert.ok(client.calls.every(c => !c.sql.includes("posting:publication") && !/^INSERT/.test(c.sql))); client.release(); client.done();
});

test("first-use pg protocol TRANSFER: unproven second endpoint prevents all effects despite a proven first endpoint", async () => {
  const s = transferScenario(); const client = new Client([begin, ...s.read, ...publication(), endpoints(true), rollback]);
  await assert.rejects(s.execute(client), { code: "INVENTORY_NOT_READY" }); client.done(); assert.ok(client.calls.every(c => !/^(INSERT|UPDATE|DELETE)/.test(c.sql)));
});
test("first-use pg protocol: zero ledger-insert acknowledgement cannot create a balance or claim success", async () => {
  const s = salesScenario(); const client = new Client([begin, ...s.read, ...s.proof, { ...ledger, count: 0 }, rollback]);
  await assert.rejects(s.execute(client), { code: "INVENTORY_INTEGRITY_FAILED" }); client.done();
  assert.ok(client.calls.every(c => !/^INSERT INTO naijue_erp.inventory_balance/.test(c.sql)));
});

// INACTIVE Layer3 bridge: first zero is authorized by original publication/key
// proof above; these assertions never infer a missing/unknown balance as zero.
for (const [kind, scenario] of [["SALES", salesScenario], ["TRANSFER", transferScenario]] as const) {
  test(`LIVE layer3 RED first-use ${kind}: original proof binds exact zero/running pairs to each real native INSERT`, async () => {
    const s = scenario();
    const pairs: readonly (readonly [before: string, after: string])[] = kind === "SALES"
      ? [["0", "-2"], ["-2", "-5"]] : [["0", "-2"], ["0", "2"], ["-2", "-5"], ["2", "5"]];
    const client = new Client([begin, ...s.read, ...s.proof, ...s.writes, commit]); await s.execute(client); client.done();
    const ledgers = client.calls.filter(c => /^INSERT INTO naijue_erp.inventory_ledger/.test(c.sql)); assert.equal(ledgers.length, 2);
    if (kind === "TRANSFER") {
      assert.deepEqual(ledgers.flatMap(({values,sql}) => {
        assert.match(sql, /quantity_before, quantity_after/);
        return (values[12] as string[]).map((before,i) => {
          const after = (values[13] as string[])[i]!;
          assert.equal(BigInt(before) + BigInt((values[5] as string[])[i]!), BigInt(after));
          return [before, after];
        });
      }), pairs);
    } else
    ledgers.forEach(({ values, sql }, i) => { const pair = pairs[i]!;
      assert.match(sql, /posted_at,\s*quantity_before,\s*quantity_after/);
      const offset = 11;
      assert.deepEqual(values.slice(offset), [...pair]); assert.equal(values.length, offset + 2);
      assert.equal(typeof values[offset], "string"); assert.equal(typeof values[offset + 1], "string");
      assert.equal(BigInt(pair[0]) + BigInt(String(values[5])), BigInt(pair[1]));
      assert.match(sql, kind === "SALES" ? /\$12::bigint,\s*\$13::bigint/ : /\$13::bigint,\s*\$14::bigint/);
    });
    assert.ok(client.calls.findIndex(c => c.sql.includes("posting:zero-key")) < client.calls.findIndex(c => /^INSERT INTO naijue_erp.inventory_ledger/.test(c.sql)));
    assert.equal(client.calls.filter(c => /^INSERT INTO naijue_erp.inventory_balance/.test(c.sql)).length, 1);
  });
}

test("100 distinct stock keys use four calls, preserve bigint transitions, and reject a partial CAS", async () => {
  for (const partial of [false, true]) {
    const entries = Array.from({ length: 100 }, (_,i) => ({ ...syntheticEntry(), id: sid("ledger", 13000+i),
      skuId: sid("sku", 14000+i), source: { kind: "SALES" as const, salesId: ids.sales, salesLineId: sid("salesLine",15000+i), endpoint: "SALES_WAREHOUSE" as const } }));
    const calls: string[] = [];
    const balances = new PostgresPostingBalances(async (sql,v = []) => {
      calls.push(sql);
      if (sql.includes("inventory_key_lock_batch")) return { rows: [], rowCount: 1 };
      if (sql.includes("FOR UPDATE OF b")) return { rowCount: 100, rows: entries.map(e => ({
        warehouse_id:e.warehouseId, sku_id:e.skuId, quantity:"9007199254740993", version:7, last_operation_id:null, updated_at:time,
      })) };
      assert.match(sql,/unnest/);
      assert.ok(v.every(c => Array.isArray(c) && c.length === 100));
      if (sql.startsWith("INSERT INTO naijue_erp.inventory_ledger")) {
        assert.deepEqual(v[12],Array(100).fill("9007199254740993"));
        assert.deepEqual(v[13],Array(100).fill("9007199254740991"));
        return { rows: [], rowCount: 100 };
      }
      assert.match(sql,/b.version=u.prior/);
      assert.deepEqual(v[6],Array(100).fill(7));
      return { rows: [], rowCount: partial ? 99 : 100 };
    });
    await balances.lock(entries);
    if (partial) {
      await assert.rejects(balances.postBatch(entries), { code: "VERSION_CONFLICT" });
      assert.throws(() => balances.assertLiveComplete(), { code: "INVENTORY_INTEGRITY_FAILED" });
    } else {
      await balances.postBatch(entries);
      balances.assertLiveComplete();
      for (const e of entries) assert.equal(balances.get(e.warehouseId,e.skuId)?.version,8);
    }
    assert.equal(calls.length,4);
  }
});

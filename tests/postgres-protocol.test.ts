/** SCRIPTED pg CLIENT PROTOCOL TESTS ONLY. No PostgreSQL engine, SQL parser, locks or durability are exercised. */
import test from "node:test";
import assert from "node:assert/strict";
import { PostgresSalesUnitOfWork } from "../adapters/postgres/src/sales-unit-of-work.ts";
import type { PgSalesClient, PgSalesResult } from "../adapters/postgres/src/sales-unit-of-work.ts";
import { moneyFromSql, moneyToSql, quantityFromSql, versionToSql } from "../adapters/postgres/src/codec.ts";
import { createSalesActionAuthorization } from "../packages/application/src/sales-authorization.ts";
import { createSalesService } from "../packages/application/src/sales-service.ts";
import { requestHash } from "../packages/application/src/request-hash.ts";
import type { SalesCommand, SalesResult, SalesTransaction } from "../packages/application/src/ports.ts";
import type { SalesDocument, SalesDraft } from "../packages/domain/src/documents.ts";
import { minorAmount, quantity, version } from "../packages/domain/src/values.ts";
import { actor, ids, sid, syntheticDraft, SYNTHETIC_RULES } from "./support/synthetic-fixtures.ts";

// NEW native SAVE must validate a persisted original actor/document allocation.
// Keep existing stored/historical fixture numbers unchanged; only new SAVE uses
// the canonical database-issued family/positive bigint suffix.
const allocatedDraft: typeof syntheticDraft = (...args) => {
  const draft = syntheticDraft(...args);
  return {...draft, header: {...draft.header, number: 'SA-2026-10-0001'}};
};

interface Step {
  readonly sql: RegExp;
  readonly rows?: Record<string, unknown>[];
  readonly count?: number;
  readonly error?: Error;
  readonly inspect?: (values: unknown[], sql: string) => void;
}
/** Pre-scripted responses, deliberately not a SQL engine or a second in-memory persistence adapter. */
class ProtocolClient implements PgSalesClient {
  readonly calls: { sql: string; values: unknown[] }[] = [];
  readonly releases: (Error | boolean | undefined)[] = [];
  private readonly steps: Step[];
  constructor(steps: Step[]) {
    this.steps = steps.flatMap(step => step.sql.test("BEGIN ISOLATION LEVEL READ COMMITTED") && !step.error
      ? [step, { sql: /sales:current-schema/, rows: [{ current_sales_schema_ready: true }], inspect(_values: unknown[], sql: string) { assert.match(sql, /schema_migration WHERE version = 10/); } }] : [step]);
  }
  async query(sql: string, values: unknown[] = []): Promise<PgSalesResult> {
    this.calls.push({ sql, values: structuredClone(values) });
    const step = this.steps.shift();
    assert.ok(step, `Unexpected SQL protocol call: ${sql}`);
    assert.match(sql, step.sql);
    step.inspect?.(values, sql);
    if (step.error) throw step.error;
    return { rows: structuredClone(step.rows ?? []), rowCount: step.count ?? step.rows?.length ?? 1 };
  }
  release(error?: Error | boolean): void { this.releases.push(error); }
  done(): void { assert.equal(this.steps.length, 0, "All scripted protocol expectations must be consumed"); assert.equal(this.releases.length, 1); }
}
const begin = (): Step => ({ sql: /^BEGIN ISOLATION LEVEL READ COMMITTED$/ });
const commit = (): Step => ({ sql: /^COMMIT$/ });
const rollback = (): Step => ({ sql: /^ROLLBACK$/ });
const uow = (client: ProtocolClient): PostgresSalesUnitOfWork => new PostgresSalesUnitOfWork({ async connect() { return client; } });
const time = "2026-10-20T12:00:00.000000Z";
function storedDocument(draft: SalesDraft = syntheticDraft(), status: "DRAFT" | "APPROVED" = "DRAFT", docVersion = 1): SalesDocument {
  return { ...draft, header: { ...draft.header, responsibleStaffId: draft.header.responsibleStaffId ?? null, status, version: version(docVersion), createdByAccountId: actor.accountId, createdHallId: actor.hallId,
    createdAt: time, updatedAt: time, approvedByAccountId: status === "APPROVED" ? actor.accountId : null, approvedAt: status === "APPROVED" ? time : null } };
}
function headerRow(document: SalesDocument, basis = "RUNTIME_LEDGER"): Record<string, unknown> {
  const h = document.header;
  return { id: h.id, number: h.number, business_type: h.businessType, business_date: h.businessDate, hall_id: h.hallId, customer_id: h.customerId,
    salesperson_id: h.salespersonId, warehouse_id: h.warehouseId, status: h.status, version: h.version, gross_amount: moneyToSql(h.grossAmount),
    order_discount: moneyToSql(h.orderDiscount), net_due: moneyToSql(h.netDue), note: h.note, responsible_staff_id: h.responsibleStaffId, created_by_account_id: h.createdByAccountId,
    created_hall_id: h.createdHallId, created_at: h.createdAt, updated_at: h.updatedAt, approved_by_account_id: h.approvedByAccountId, approved_at: h.approvedAt, stock_basis: basis, unified_staff_columns: true, created_by_staff_id: h.createdByStaffId ?? null, approved_by_staff_id: h.approvedByStaffId ?? null };
}
function lineRows(document: SalesDocument): Record<string, unknown>[] {
  return document.lines.map(l => ({ id: l.id, sales_id: l.salesId, line_no: l.lineNo, sku_id: l.skuId, quantity: l.quantity.toString(),
    reference_price: l.referencePrice === null ? null : moneyToSql(l.referencePrice), deal_price: moneyToSql(l.dealPrice), line_amount: moneyToSql(l.lineAmount),
    pricing_rule: l.pricingRule, discount_tenths: l.discountTenths, zero_confirmed: l.zeroConfirmed,
    allocated_discount: l.allocatedDiscount===null?null:moneyToSql(l.allocatedDiscount), is_gift: l.isGift, is_current: l.isCurrent, product_code_snapshot: l.snapshot.productCode,
    product_name_snapshot: l.snapshot.productName, color_name_snapshot: l.snapshot.colorName, fit_name_snapshot: l.snapshot.fitName,
    size_name_snapshot: l.snapshot.sizeName, barcode_snapshot: l.snapshot.barcode }));
}
function settlementRows(document: SalesDocument): Record<string, unknown>[] {
  return document.settlements.map(r => ({ id: r.id, sales_id: r.salesId, line_no: r.lineNo, payment_account_id: r.paymentAccountId, payment_method_id_snapshot: r.paymentMethodId, direction: r.direction, amount: moneyToSql(r.amount) }));
}
function balanceRow(skuId = ids.sku, amount = "0", balanceVersion = 1): Record<string, unknown> {
  return { warehouse_id: ids.warehouse, sku_id: skuId, quantity: amount, version: balanceVersion, last_operation_id: null, updated_at: time };
}
function receiptRead(command: SalesCommand, receipt?: Record<string, unknown>): Step[] {
  return [{ sql: /^SELECT pg_advisory_xact_lock/, inspect(values) { assert.deepEqual(values, [`naijue:receipt:${JSON.stringify([actor.accountId, command.requestKey])}`]); } },
    { sql: /FROM naijue_erp.operation_receipt WHERE actor_account_id = \$1 AND request_key = \$2/, rows: receipt ? [receipt] : [], inspect(values) { assert.deepEqual(values, [actor.accountId, command.requestKey]); } }];
}
function salesRead(document?: SalesDocument, basis = "RUNTIME_LEDGER"): Step[] {
  const steps: Step[] = [{ sql: /^SELECT pg_advisory_xact_lock/, inspect(values) { assert.deepEqual(values, [`naijue:sales:${ids.sales}`]); } },
    { sql: /FROM naijue_erp.sales_header WHERE id = \$1 FOR UPDATE/, rows: document ? [headerRow(document, basis)] : [] }];
  if (document) {
    steps.push({ sql: /FROM naijue_erp.sales_line WHERE sales_id = \$1 ORDER BY line_no, id/, rows: lineRows(document) },
      { sql: /FROM naijue_erp.sales_settlement WHERE sales_id = \$1 ORDER BY line_no, id/, rows: settlementRows(document) });

  }
  return steps;
}
function balanceLocks(document:SalesDocument, balances:Record<string,unknown>[]=[balanceRow()]):Step[]{
  const steps:Step[]=[],skus=[...new Set(document.lines.filter(line=>line.isCurrent).map(line=>line.skuId))].sort();
  steps.push(...skus.map<Step>(sku=>({sql:/^SELECT naijue_erp.inventory_key_lock/,inspect(values){assert.deepEqual(values,[ids.warehouse,sku]);}})));
  if(skus.length>0)steps.push({sql:/ORDER BY b.warehouse_id, b.sku_id FOR UPDATE OF b/,rows:balances,inspect(values,sql){assert.deepEqual(values,[skus.map(()=>ids.warehouse),skus]);assert.match(sql,/JOIN unnest/);}});
  return steps;
}
function postingRead(document:SalesDocument, balances:Record<string,unknown>[]=[balanceRow()]):Step[]{
  return [...salesRead(document),...identityRead(),{sql:/FROM naijue_erp.inventory_ledger l JOIN naijue_erp.sales_line sl/,rows:[]},...balanceLocks(document,balances)];
}
function documentWrites(document: SalesDocument, isNew = false, previous: SalesDocument = storedDocument()): Step[] {
  const oldLines = new Map(isNew ? [] : previous.lines.map(line => [line.id, line]));
  const changedLines = document.lines.filter(line => !oldLines.has(line.id) || requestHash(oldLines.get(line.id)) !== requestHash(line));
  const freedIds = changedLines.filter(line => oldLines.get(line.id)?.isCurrent).map(line => line.id);
  const oldSettlements = new Map(isNew ? [] : previous.settlements.map(row => [row.id, row]));
  const nextIds = new Set(document.settlements.map(row => row.id));
  const removedIds = [...oldSettlements.keys()].filter(id => !nextIds.has(id));
  return [...(isNew ? [{sql: /\/\* document-number:validate \*\/ SELECT number,actor_account_id FROM naijue_erp.runtime_document_number_allocation/,
    rows: [{number: document.header.number, actor_account_id: document.header.createdByAccountId}], inspect(values:unknown[]) {
      assert.deepEqual(values,['SALES',document.header.id]);
    }}] : []), { sql: isNew ? /^INSERT INTO naijue_erp.sales_header/ : /^UPDATE naijue_erp.sales_header/, inspect(values, sql) {
    assert.equal(values[1], document.header.number);
    assert.equal(values[10], moneyToSql(document.header.grossAmount)); assert.equal(values[12], moneyToSql(document.header.netDue));
    assert.equal(values[14], document.header.createdByAccountId); assert.equal(values[15], document.header.createdHallId); assert.equal(values[16], document.header.createdAt);
    assert.equal(values[20], document.header.responsibleStaffId); assert.match(sql, /responsible_staff_id/);
    if (!isNew) { assert.match(sql, /WHERE id = \$1 AND version = \$22 AND stock_basis = 'RUNTIME_LEDGER'/); assert.equal(values[21], document.header.version - 1); }
  } },
  ...(freedIds.length ? [{ sql: /^UPDATE naijue_erp.sales_line SET is_current = false/, inspect(values: unknown[], sql: string) {
    assert.match(sql, /AND id = ANY\(\$2::uuid\[\]\) AND is_current/); assert.deepEqual(values, [ids.sales, freedIds]);
  } }] : []),
  ...changedLines.map<Step>(line => ({ sql: /^INSERT INTO naijue_erp.sales_line/, inspect(values, sql) {
    assert.deepEqual(values.slice(17), [line.pricingRule, line.discountTenths, line.zeroConfirmed]);
    assert.equal(values[0], line.id); assert.equal(values[16], line.isCurrent);
    assert.match(sql, /pricing_rule, discount_tenths, zero_confirmed/); assert.equal(typeof values[4], "string"); assert.match(sql, /WHERE sales_line.sales_id = EXCLUDED.sales_id/); } })),
  ...(removedIds.length ? [{ sql: /^DELETE FROM naijue_erp.sales_settlement WHERE sales_id = \$1 AND id = ANY\(\$2::uuid\[\]\)/,
    inspect(values: unknown[]) { assert.deepEqual(values, [ids.sales, removedIds]); } }] : []),
  ...document.settlements.filter(row => !oldSettlements.has(row.id) || requestHash(oldSettlements.get(row.id)) !== requestHash(row)).map<Step>(row => ({ sql: /^INSERT INTO naijue_erp.sales_settlement/, inspect(values, sql) {
    assert.equal(values[0], row.id); assert.equal(values[5], moneyToSql(row.amount)); assert.equal(values[6], row.paymentMethodId);
    assert.match(sql, /pa.name, pm.name, pm.id/); assert.match(sql, /WHERE pa.id = \$4 AND pm.id = \$7::uuid/);
    assert.match(sql, /THEN sales_settlement.payment_method_id_snapshot ELSE EXCLUDED.payment_method_id_snapshot END/);
    assert.match(sql, /pa.name, pm.name/); assert.match(sql, /THEN sales_settlement.account_name_snapshot ELSE EXCLUDED.account_name_snapshot END/);
    assert.match(sql, /WHERE sales_settlement.sales_id = EXCLUDED.sales_id/);
  } }))];
}
function finalWrites(action: string): Step[] {
  return [{ sql: /^INSERT INTO naijue_erp.audit_change/, inspect(values) {
    assert.equal(values[4], action); const after = JSON.parse(String(values[9]));
    if (after.header.grossAmount !== undefined) assert.equal(typeof after.header.grossAmount, "string");
    assert.equal(after.header.version, values[7]);
    if (values[8] !== null) assert.equal(JSON.parse(String(values[8])).header.version, values[6]);
  } },
    { sql: /^INSERT INTO naijue_erp.operation_receipt/, inspect(values, sql) { assert.match(sql, /target_type, target_id, status, result_data/); assert.equal(values[4], action); assert.equal(String(values[3]).length, 64); } }];
}
function service(client: ProtocolClient, allowed: (command: string) => void = () => undefined) {
  let sequence = 1000;
  return createSalesService({ unitOfWork: uow(client), rules: SYNTHETIC_RULES, authorization: { async assertAllowed(_actor, action) { allowed(action); } },
    now: () => time, newId: kind => sid(kind, sequence++) });
}
const approve = (): SalesCommand => ({ action: "APPROVE", actor, requestKey: "SYNTHETIC-APPROVE", salesId: ids.sales, expectedVersion: version(1) });

// Every name intentionally says protocol: green tests do not prove PostgreSQL accepted any query or constraint.
test("pg protocol: exact decimal(18,2)/bigint codecs preserve extremes and reject rounding/overflow", () => {
  for (const value of ["0", "1", "-1", "9007199254740993", "999999999999999999", "-999999999999999999"]) assert.equal(moneyFromSql(moneyToSql(minorAmount(value))), BigInt(value));
  assert.equal(quantityFromSql("-9223372036854775808"), -9223372036854775808n);
  assert.throws(() => moneyToSql(minorAmount("1000000000000000000")), { code: "MONEY_STORAGE_OVERFLOW" });
  assert.throws(() => moneyFromSql("1.001"), { code: "MONEY_PRECISION" });
  assert.throws(() => moneyFromSql(1.25), { code: "INVALID_DATABASE_VALUE" });
  assert.throws(() => versionToSql(version(2147483648)), { code: "VERSION_STORAGE_OVERFLOW" });
});
test("pg protocol: BEGIN/COMMIT use one client, and leaked handles close", async () => {
  const client = new ProtocolClient([begin(), commit()]); let leaked: SalesTransaction | undefined;
  assert.equal(await uow(client).transaction(async tx => { leaked = tx; return "SYNTHETIC result"; }), "SYNTHETIC result");
  await assert.rejects(() => leaked!.getReceipt(actor.accountId, "late"), { code: "TRANSACTION_CLOSED" });
  assert.equal(client.releases[0], undefined); client.done();
});
test("pg protocol: callback failure requests rollback and never commit", async () => {
  const client = new ProtocolClient([begin(), rollback()]); const failure = new Error("SYNTHETIC callback failure");
  await assert.rejects(() => uow(client).transaction(async () => { throw failure; }), error => error === failure);
  assert.equal(client.releases[0], undefined); client.done();
});
test("pg protocol: BEGIN/connect failures do not run callback", async () => {
  const failure = new Error("SYNTHETIC begin failure"); const client = new ProtocolClient([{ sql: /^BEGIN/, error: failure }]);
  await assert.rejects(() => uow(client).transaction(async () => assert.fail("must not run")), error => error === failure);
  assert.equal(client.releases[0], failure); client.done();
  await assert.rejects(() => new PostgresSalesUnitOfWork({ async connect() { throw failure; } }).transaction(async () => assert.fail("must not run")), error => error === failure);
});
test("pg protocol: uncertain COMMIT failure is not retried and client is discarded", async () => {
  const failure = new Error("SYNTHETIC lost commit response"); const client = new ProtocolClient([begin(), { sql: /^COMMIT$/, error: failure }]);
  await assert.rejects(() => uow(client).transaction(async () => 1), error => error === failure);
  assert.equal(client.calls.filter(call => call.sql === 'COMMIT').length, 1);
  assert.equal(client.calls.some(call => call.sql === 'ROLLBACK'), false, 'An unknown COMMIT is not retried or treated as a known rollback');
  assert.equal(client.releases[0], failure); client.done();
});
test("pg protocol: failed rollback reports both errors and discards client", async () => {
  const failure = new Error("SYNTHETIC work failure"), rollbackFailure = new Error("SYNTHETIC rollback failure");
  const client = new ProtocolClient([begin(), { sql: /^ROLLBACK$/, error: rollbackFailure }]);
  await assert.rejects(() => uow(client).transaction(async () => { throw failure; }), error => error instanceof AggregateError && error.errors[0] === failure && error.errors[1] === rollbackFailure);
  assert.equal(client.releases[0], rollbackFailure); client.done();
});
test("pg protocol: new SAVE writes native rows, snapshots, audit and actor/key receipt without stock writes", async () => {
  const draft = allocatedDraft("RETURN"); const command: SalesCommand = { action: "SAVE", actor, requestKey: "SYNTHETIC-SAVE", expectedVersion: null, draft };
  const document = storedDocument(draft);
  const client = new ProtocolClient([begin(), ...receiptRead(command), ...salesRead(), ...identityRead(), ...documentWrites(document, true), ...finalWrites("SAVE"), commit()]);
  const result = await service(client).execute(command);
  assert.equal(result.status, "DRAFT"); assert.equal(result.version, 1); assert.deepEqual(result.ledgerEntryIds, []);
  assert.ok(client.calls.every(call => !/INSERT INTO naijue_erp.inventory|UPDATE naijue_erp.inventory/.test(call.sql))); client.done();
});
test("pg protocol: APPROVE locks balances in one stable order and CAS allows negative inventory", async () => {
  const document = storedDocument(); const next = storedDocument(undefined, "APPROVED", 2); const command = approve(); let allowed = 0;
  const client = new ProtocolClient([begin(), ...receiptRead(command), ...postingRead(document),
    { sql: /^INSERT INTO naijue_erp.inventory_ledger/, inspect(values) { assert.equal(values[2], "APPROVE"); assert.equal(values[5], "-2"); assert.equal(values[6], ids.line); } },
    { sql: /^UPDATE naijue_erp.inventory_balance/, inspect(values, sql) { assert.match(sql, /AND version = \$7/); assert.equal(values[2], "-2"); assert.equal(values[3], 2); assert.equal(values[6], 1); } },
    ...documentWrites(next), ...finalWrites("APPROVE"), commit()]);
  const result = await service(client, () => allowed++).execute(command);
  assert.equal(allowed, 1); assert.equal(result.status, "APPROVED"); assert.equal(result.ledgerEntryIds.length, 1); client.done();
});
test("pg protocol: repeated SKU actual lines retain distinct ledger sources and advance one cached balance twice", async () => {
  const base = syntheticDraft("SALE", ["2", "3"]); const draft = { ...base, lines: base.lines.map(line => ({ ...line, skuId: ids.sku })) };
  const document = storedDocument(draft); const command = approve(); const next = storedDocument(draft, "APPROVED", 2);
  const effects = ["-2", "-5"].flatMap<Step>((amount, i) => [{ sql: /^INSERT INTO naijue_erp.inventory_ledger/, inspect(values) { assert.equal(values[6], i === 0 ? ids.line : ids.line2); } },
    { sql: /^UPDATE naijue_erp.inventory_balance/, inspect(values) { assert.equal(values[2], amount); assert.equal(values[3], i + 2); assert.equal(values[6], i + 1); } }]);
  const client = new ProtocolClient([begin(), ...receiptRead(command), ...postingRead(document), ...effects, ...documentWrites(next, false, document), ...finalWrites("APPROVE"), commit()]);
  assert.equal((await service(client).execute(command)).ledgerEntryIds.length, 2); client.done();
});
test("pg protocol: missing inventory coverage fails closed without insert/upsert/default zero", async () => {
  const command = approve(); const client = new ProtocolClient([begin(), ...receiptRead(command), ...postingRead(storedDocument(), []), { sql: /posting:publication/, rows: [] }, rollback()]);
  await assert.rejects(() => service(client).execute(command), { code: "INVENTORY_NOT_READY" });
  assert.ok(client.calls.every(call => !/^(INSERT|UPDATE|DELETE)/.test(call.sql))); client.done();
});
test("pg protocol: UNAPPROVE appends a linked inverse without mutating original ledger or settlements", async () => {
  const command: SalesCommand = { action: "UNAPPROVE", actor, requestKey: "SYNTHETIC-UNAPPROVE", salesId: ids.sales, expectedVersion: version(2) };
  const originalId = sid("ledger", 2001);
  const client = new ProtocolClient([begin(), ...receiptRead(command), ...salesRead(storedDocument(undefined, "APPROVED", 2)),
    { sql: /FROM naijue_erp.inventory_ledger l JOIN naijue_erp.sales_line sl/, rows: [{ id: originalId, operation_id: sid("operation", 2000), event_kind: "APPROVE", warehouse_id: ids.warehouse,
      sku_id: ids.sku, quantity_delta: "-2", sales_id: ids.sales, sales_line_id: ids.line, source_document_version: 2, reverses_entry_id: null, business_date: "2026-10-20", posted_at: time }] },
    ...balanceLocks(storedDocument(undefined,"APPROVED",2),[balanceRow(ids.sku,"-2",2)]),
    { sql: /^INSERT INTO naijue_erp.inventory_ledger/, inspect(values) { assert.equal(values[2], "UNAPPROVE"); assert.equal(values[5], "2"); assert.equal(values[7], 3); assert.equal(values[8], originalId); } },
    { sql: /^UPDATE naijue_erp.inventory_balance/, inspect(values) { assert.equal(values[2], "0"); assert.equal(values[6], 2); } },
    ...documentWrites(storedDocument(undefined, "DRAFT", 3)), ...finalWrites("UNAPPROVE"), commit()]);
  assert.equal((await service(client).execute(command)).status, "DRAFT");
  assert.ok(client.calls.every(call => !/^(UPDATE|DELETE FROM) naijue_erp.inventory_ledger/.test(call.sql))); client.done();
});
test("pg protocol: same actor/key replay returns original result only after current authorization", async () => {
  const command = approve(); const result: SalesResult = { operationId: sid("operation", 2000), salesId: ids.sales, version: version(2), status: "APPROVED", ledgerEntryIds: [sid("ledger", 2001)] };
  const receipt = { id: result.operationId, actor_account_id: actor.accountId, request_key: command.requestKey, request_hash: requestHash({ ...command, actor: { accountId: command.actor.accountId } }), action: command.action,
    target_type: "SALES", target_sales_id: ids.sales, status: "COMMITTED", result, completed_at: time };
  const client = new ProtocolClient([begin(), ...receiptRead(command, receipt), ...salesRead(storedDocument(undefined, "APPROVED", 2)), commit()]); let allowed = 0;
  assert.deepEqual(await service(client, () => allowed++).execute(command), result); assert.equal(allowed, 1);
  assert.ok(client.calls.every(call => !/^(INSERT|UPDATE|DELETE)/.test(call.sql))); client.done();
  const revoked = new ProtocolClient([begin(), ...receiptRead(command, receipt), ...salesRead(storedDocument(undefined, "APPROVED", 2)), rollback()]);
  await assert.rejects(() => service(revoked, () => { throw new Error("SYNTHETIC forbidden"); }).execute(command), /SYNTHETIC forbidden/); revoked.done();
});
test("pg protocol: changed content under original actor/key conflicts without re-executing", async () => {
  const command = approve(); const result = { operationId: sid("operation", 2000), salesId: ids.sales, version: 2, status: "APPROVED", ledgerEntryIds: [] };
  const client = new ProtocolClient([begin(), ...receiptRead(command, { id: result.operationId, actor_account_id: actor.accountId, request_key: command.requestKey, request_hash: "0".repeat(64),
    action: command.action, target_type: "SALES", target_sales_id: ids.sales, status: "COMMITTED", result, completed_at: time }), rollback()]);
  await assert.rejects(() => service(client).execute(command), { code: "IDEMPOTENCY_CONFLICT" }); client.done();
});
function cutoffApproveReads(command: SalesCommand, document: SalesDocument, anchor?: Record<string, unknown>): Step[] {
  function history(): Step {
    return { sql: /sales-retained-approval:history/, rows: [], inspect(values, sql) {
      assert.deepEqual(values.slice(0,2), [document.header.id, document.header.version]);
      assert.match(sql, /LEFT JOIN naijue_erp.operation_receipt/);
    } };
  }
  return [begin(), ...receiptRead(command), ...salesRead(document, "CUTOFF_HISTORY"),
    history(), ...identityRead(), history(), {
      sql: /FROM naijue_erp.inventory_ledger l JOIN naijue_erp.sales_line sl/, rows: [],
      inspect(values) { assert.deepEqual(values, [document.header.id]); },
    }, {
      sql: /document-inventory:anchor/, rows: anchor ? [anchor] : [],
      inspect(values) { assert.deepEqual(values, ["SALES", document.header.id]); },
    }];
}
test("pg protocol: unverified cutoff APPROVE rejects missing sealed provenance before locking or mutating stock", async () => {
  const command = approve(), document = storedDocument();
  const client = new ProtocolClient([...cutoffApproveReads(command, document), rollback()]);
  await assert.rejects(() => service(client).execute(command), { code: "MISSING_POSTING_PROVENANCE" });
  assert.ok(client.calls.every(call => !/^\s*(INSERT|UPDATE|DELETE|COMMIT)\b/i.test(call.sql)));
  assert.ok(client.calls.every(call => !/inventory_key_lock|FOR UPDATE OF b/.test(call.sql)));
  assert.equal(client.calls.at(-1)?.sql, "ROLLBACK");
  assert.deepEqual(client.releases, [undefined]);
  client.done();
});
test("pg protocol: known sealed cutoff provenance lets unchanged draft APPROVE with original economic and posting facts", async () => {
  const command = approve(), document = storedDocument(), next = storedDocument(undefined, "APPROVED", 2);
  const operation = sid("operation", 810), batch = sid("operation", 811), source = sid("operation", 812), baseline = sid("operation", 813);
  const anchor = { id: operation, target_type: "SALES", target_id: document.header.id, actor_account_id: actor.accountId,
    target_version: document.header.version, completed_at: time, occurred_at: time, audit_operation_id: operation, audit_actor: actor.accountId,
    old_version: null, new_version: document.header.version, batch_id: batch, source_record_id: source,
    source_system: "synthetic_only", source_entity_type: "SALES_HEADER", source_key: "original/001", source_record_hash: "1".repeat(64),
    baseline_batch_id: baseline, baseline_manifest_sha256: "2".repeat(64), cutoff_at: time,
    snapshot: { header: { ...headerRow(document, "CUTOFF_HISTORY"), import_batch_id: batch }, lines: lineRows(document), settlements: settlementRows(document) },
    schema_ready: true, anchor_valid: true };
  const client = new ProtocolClient([...cutoffApproveReads(command, document, anchor), ...balanceLocks(document),
    { sql: /^INSERT INTO naijue_erp.inventory_ledger/, inspect(values, sql) {
      assert.equal(values[2], "APPROVE"); assert.equal(values[5], "-2"); assert.equal(values[6], ids.line);
      assert.doesNotMatch(sql, /baseline_anchor_operation_id/);
    } },
    { sql: /^UPDATE naijue_erp.inventory_balance/, inspect(values) { assert.equal(values[2], "-2"); assert.equal(values[6], 1); } },
    { sql: /^UPDATE naijue_erp.sales_header/, inspect(values, sql) {
      assert.match(sql, /WHERE id = \$1 AND version = \$22 AND stock_basis = 'CUTOFF_HISTORY'/);
      assert.equal(values[0], document.header.id); assert.equal(values[8], "APPROVED"); assert.equal(values[9], 2);
      assert.deepEqual(values.slice(10,13), [document.header.grossAmount, document.header.orderDiscount, document.header.netDue].map(moneyToSql));
      assert.equal(values[21], 1);
    } },
    ...finalWrites("APPROVE"), commit()]);
  const result = await service(client).execute(command);
  assert.equal(result.status, next.header.status); assert.equal(result.version, 2); assert.equal(result.ledgerEntryIds.length, 1);
  assert.equal(client.calls.filter(call => call.sql.includes("document-inventory:anchor")).length, 1);
  assert.ok(client.calls.every(call => !/^\s*(INSERT|UPDATE|DELETE)\b.*naijue_erp\.sales_(line|settlement)/i.test(call.sql)));
  assert.equal(client.calls.at(-1)?.sql, "COMMIT");
  assert.deepEqual(client.releases, [undefined]);
  client.done();
});
test("pg protocol: runtime zero-settlement credit sales approve cleanly", async () => {
  const draft = syntheticDraft(); const document = storedDocument({ ...draft, settlements: [] }); const command = approve();
  const next = storedDocument({ ...draft, settlements: [] }, "APPROVED", 2);
  const client = new ProtocolClient([begin(), ...receiptRead(command), ...salesRead(document), ...identityRead(),
    { sql: /FROM naijue_erp.inventory_ledger l JOIN naijue_erp.sales_line sl/, rows: [] }, ...balanceLocks(document),
    { sql: /^INSERT INTO naijue_erp.inventory_ledger/ }, { sql: /^UPDATE naijue_erp.inventory_balance/ },
    { sql: /^UPDATE naijue_erp.sales_header/ }, ...finalWrites("APPROVE"), commit()]);
  const result = await service(client).execute(command); assert.equal(result.status, "APPROVED"); client.done();
});
for (const point of ["ledger", "balance", "header", "audit", "receipt"] as const) {
  test(`pg protocol: ${point} write failure requests ROLLBACK, not COMMIT (not durability evidence)`, async () => {
    const command = approve(); const next = storedDocument(undefined, "APPROVED", 2);
    const writes: Step[] = [{ sql: /^INSERT INTO naijue_erp.inventory_ledger/ }, { sql: /^UPDATE naijue_erp.inventory_balance/ }, ...documentWrites(next), ...finalWrites("APPROVE")];
    const patterns = { ledger: /^INSERT INTO naijue_erp.inventory_ledger/, balance: /^UPDATE naijue_erp.inventory_balance/, header: /^UPDATE naijue_erp.sales_header/,
      line: /^INSERT INTO naijue_erp.sales_line/, settlement: /^INSERT INTO naijue_erp.sales_settlement/, audit: /^INSERT INTO naijue_erp.audit_change/, receipt: /^INSERT INTO naijue_erp.operation_receipt/ };
    const target = writes.findIndex(step => step.sql.source === patterns[point].source); assert.ok(target >= 0);
    const failure = new Error(`SYNTHETIC ${point} failure`); const planned = writes.slice(0, target + 1);
    planned[target] = { ...planned[target]!, error: failure };
    const client = new ProtocolClient([begin(), ...receiptRead(command), ...postingRead(storedDocument()), ...planned, rollback()]);
    await assert.rejects(() => service(client).execute(command), error => error === failure); client.done();
  });
}
test("pg protocol: document CAS zero-row result rejects stale update and requests rollback", async () => {
  const document = storedDocument(); const client = new ProtocolClient([begin(), ...salesRead(document), { sql: /^UPDATE naijue_erp.sales_header/, count: 0 }, rollback()]);
  await assert.rejects(() => uow(client).transaction(async tx => { await tx.getSales(ids.sales); await tx.putRuntimeSales(storedDocument(undefined, "APPROVED", 2)); }), { code: "VERSION_CONFLICT" }); client.done();
});
test("pg protocol: balance CAS zero-row result rejects stale quantity and requests rollback", async () => {
  const client = new ProtocolClient([begin(), ...salesRead(storedDocument()), ...balanceLocks(storedDocument()), { sql: /^UPDATE naijue_erp.inventory_balance/, count: 0 }, rollback()]);
  await assert.rejects(() => uow(client).transaction(async tx => { await tx.getSales(ids.sales); await tx.lockBalances!([{warehouseId:ids.warehouse,skuId:ids.sku}]); const balance = await tx.getBalance(ids.warehouse, ids.sku); assert.ok(balance);
    await tx.putBalance({ ...balance, quantity: quantity("-3"), version: version(2) }); }), { code: "VERSION_CONFLICT" }); client.done();
});
test("pg protocol: foreign line ownership failure cannot silently skip a line write", async () => {
  const document = storedDocument();
  const next = { ...storedDocument(undefined, "DRAFT", 2), lines: document.lines.map(line => ({ ...line, referencePrice: minorAmount("999") })) };
  const writes = documentWrites(next).slice(0, 3); writes[2] = { ...writes[2]!, count: 0 };
  const client = new ProtocolClient([begin(), ...salesRead(document), ...writes, rollback()]);
  await assert.rejects(() => uow(client).transaction(async tx => { await tx.getSales(ids.sales); await tx.putRuntimeSales(next); }), { code: "FOREIGN_LINE_ID" }); client.done();
});


test("pg protocol: explicit discount/zero facts and pre-0002 unknowns decode without inference", async () => {
  for (const metadata of [
    { pricingRule: "DISCOUNT" as const, discountTenths: 50, zeroConfirmed: true },
    { pricingRule: null, discountTenths: null, zeroConfirmed: null }
  ]) {
    const source = storedDocument();
    const document = { ...source, lines: source.lines.map(row => ({ ...row, ...metadata })) };
    const client = new ProtocolClient([begin(), ...salesRead(document), commit()]);
    const result = await uow(client).transaction(tx => tx.getSales(ids.sales));
    assert.deepEqual(result?.document.lines, document.lines); client.done();
  }
});
test("pg protocol: unknown active pre-0002 pricing cannot approve, without rewriting stored rows", async () => {
  const source = storedDocument(); const document = { ...source, lines: source.lines.map(row => ({ ...row, pricingRule: null, discountTenths: null, zeroConfirmed: null })) };
  const command = approve();
  const client = new ProtocolClient([begin(), ...receiptRead(command), ...salesRead(document), ...identityRead(), { sql: /sales-retained-approval:history/, rows: [], inspect(values) { assert.deepEqual(values.slice(0, 2), [ids.sales, document.header.version]); assert.equal(values[2], 2001); } }, rollback()]);
  await assert.rejects(() => service(client).execute(command), { code: "UNKNOWN_PRICING_FACTS" });
  assert.ok(client.calls.every(row => !/^INSERT|^UPDATE/.test(row.sql))); client.done();
});

test("pg protocol: transfer receipt cannot be decoded or reused by a sales command with the same actor/key", async () => {
  const command: SalesCommand = { actor, action: "SAVE", requestKey: "cross-kind-original", expectedVersion: null, draft: syntheticDraft() };
  const client = new ProtocolClient([begin(), ...receiptRead(command, { target_type: "TRANSFER" }), rollback()]);
  const service = createSalesService({ unitOfWork: uow(client), rules: SYNTHETIC_RULES, authorization: { async assertAllowed() {} }, now: () => time, newId: kind => sid(kind, 888) });
  await assert.rejects(service.execute(command), { code: "IDEMPOTENCY_CONFLICT" }); client.done();
});

test("pg protocol: memo-only SAVE writes header/evidence/receipt but never unchanged lines or settlement snapshots", async () => {
  const source = storedDocument();
  const draft = { ...syntheticDraft(), header: { ...syntheticDraft().header, note: "MEMO ONLY" } };
  const next = storedDocument(draft, "DRAFT", 2);
  const command: SalesCommand = { action: "SAVE", actor, requestKey: "memo-only", expectedVersion: version(1), draft };
  const client = new ProtocolClient([begin(), ...receiptRead(command), ...salesRead(source), ...documentWrites(next), ...finalWrites("SAVE"), commit()]);
  await service(client).execute(command);
  assert.ok(client.calls.every(call => !/^(INSERT INTO|UPDATE|DELETE FROM) naijue_erp.sales_(line|settlement)/.test(call.sql)));
  const evidence = client.calls.find(call => /^INSERT INTO naijue_erp.audit_change/.test(call.sql))!.values;
  assert.deepEqual(evidence.slice(6, 8), [1, 2]);
  assert.deepEqual(JSON.parse(String(evidence[8])), { header: { version: 1, note: source.header.note }, lines: [], settlements: [] });
  assert.deepEqual(JSON.parse(String(evidence[9])), { header: { version: 2, note: "MEMO ONLY" }, lines: [], settlements: [] });
  client.done();
});

test("pg protocol: replaced line frees only its owned current position and leaves unchanged retained/sibling rows untouched", async () => {
  const base = syntheticDraft("SALE", ["2", "3"]);
  const retained = { ...base.lines[0]!, id: sid("salesLine", 6100), isCurrent: false, snapshot: { ...base.lines[0]!.snapshot, productName: "OLD RETAINED SNAPSHOT" } };
  const source = { ...storedDocument(base), lines: [retained, ...base.lines] };
  const replacement = { ...base.lines[0]!, id: sid("salesLine", 6101), snapshot: { ...base.lines[0]!.snapshot, sizeName: "NEW SNAPSHOT" } };
  const draft = { ...base, lines: [replacement, base.lines[1]!] };
  const next = { ...storedDocument(draft, "DRAFT", 2), lines: [retained, { ...base.lines[0]!, isCurrent: false }, ...draft.lines] };
  const command: SalesCommand = { action: "SAVE", actor, requestKey: "replace-line", expectedVersion: version(1), draft };
  const client = new ProtocolClient([begin(), ...receiptRead(command), ...salesRead(source), ...documentWrites(next, false, source), ...finalWrites("SAVE"), commit()]);
  await service(client).execute(command);
  const lineWrites = client.calls.filter(call => /^INSERT INTO naijue_erp.sales_line/.test(call.sql));
  assert.deepEqual(lineWrites.map(call => call.values[0]), [ids.line, replacement.id]);
  const free = client.calls.find(call => /^UPDATE naijue_erp.sales_line/.test(call.sql))!;
  assert.deepEqual(free.values, [ids.sales, [ids.line]]);
  assert.ok(client.calls.every(call => !/^DELETE FROM naijue_erp.sales_line/.test(call.sql)));
  const audit = JSON.parse(String(client.calls.find(call => /^INSERT INTO naijue_erp.audit_change/.test(call.sql))!.values[9]));
  assert.deepEqual(audit.lines.map((row: { id: string }) => row.id), [ids.line, replacement.id]);
  client.done();
});

test("pg protocol: current line-position swap releases only changed positions before guarded upserts", async () => {
  const draft = syntheticDraft("SALE", ["2", "3"]); const source = storedDocument(draft);
  const next = { ...storedDocument(draft, "DRAFT", 2), lines: source.lines.map(line => ({ ...line, lineNo: line.lineNo === 1 ? 2 : 1 })) };
  const client = new ProtocolClient([begin(), ...salesRead(source), ...documentWrites(next, false, source), commit()]);
  await uow(client).transaction(async tx => { await tx.getSales(ids.sales); await tx.putRuntimeSales(next); });
  assert.deepEqual(client.calls.find(call => /^UPDATE naijue_erp.sales_line/.test(call.sql))?.values, [ids.sales, [ids.line, ids.line2]]);
  client.done();
});

test("pg protocol: settlement SAVE deletes only removed rows and writes only changed/new values with snapshot/ownership guards", async () => {
  const base = syntheticDraft(); const first = base.settlements[0]!;
  const rows = [first, { ...first, id: sid("settlement", 6200), lineNo: 2 }, { ...first, id: sid("settlement", 6201), lineNo: 3 }];
  const source = storedDocument({ ...base, settlements: rows });
  const changed = { ...first, paymentAccountId: sid("paymentAccount", 6202), direction: "REFUND" as const, amount: minorAmount("99") };
  const added = { ...rows[1]!, id: sid("settlement", 6203) };
  const draft = { ...base, settlements: [changed, added, rows[2]!] }; const next = storedDocument(draft, "DRAFT", 2);
  const command: SalesCommand = { action: "SAVE", actor, requestKey: "settlements", expectedVersion: version(1), draft };
  const client = new ProtocolClient([begin(), ...receiptRead(command), ...salesRead(source), ...documentWrites(next, false, source), ...finalWrites("SAVE"), commit()]);
  await service(client).execute(command);
  assert.deepEqual(client.calls.filter(call => /^INSERT INTO naijue_erp.sales_settlement/.test(call.sql)).map(call => call.values[0]), [changed.id, added.id]);
  const evidence = client.calls.find(call => /^INSERT INTO naijue_erp.audit_change/.test(call.sql))!.values;
  const before = JSON.parse(String(evidence[8])), after = JSON.parse(String(evidence[9]));
  assert.deepEqual(before.settlements.map((row: { id: string }) => row.id), [first.id, rows[1]!.id]);
  assert.deepEqual(after.settlements.map((row: { id: string }) => row.id), [changed.id, added.id]);
  assert.equal(after.settlements[0].amount, "99"); assert.equal(after.settlements[0].direction, "REFUND");
  client.done();
});

for (const point of ["line", "settlement"] as const) {
  test(`pg protocol: changed ${point} SAVE failure still requests rollback before audit/receipt`, async () => {
    const base = syntheticDraft();
    const draft = point === "line" ? { ...base, lines: base.lines.map(line => ({ ...line, referencePrice: minorAmount("999") })) }
      : { ...base, settlements: base.settlements.map(row => ({ ...row, amount: minorAmount("999") })) };
    const command: SalesCommand = { action: "SAVE", actor, requestKey: point, expectedVersion: version(1), draft };
    const writes = documentWrites(storedDocument(draft, "DRAFT", 2));
    const target = writes.findIndex(step => step.sql.source === `^INSERT INTO naijue_erp.sales_${point}`); assert.ok(target >= 0);
    const failure = new Error(`SYNTHETIC ${point} failure`); const planned = writes.slice(0, target + 1); planned[target] = { ...planned[target]!, error: failure };
    const client = new ProtocolClient([begin(), ...receiptRead(command), ...salesRead(storedDocument()), ...planned, rollback()]);
    await assert.rejects(service(client).execute(command), error => error === failure); client.done();
  });
}

test("pg protocol: stable-body receipt replay survives trusted hall change but denies revoked access without writes", async () => {
  const original = approve(); const currentActor = { ...actor, hallId: sid("hall", 6300) };
  const command = { ...original, actor: currentActor };
  const result: SalesResult = { operationId: sid("operation", 6301), salesId: ids.sales, version: version(2), status: "APPROVED", ledgerEntryIds: [sid("ledger", 6302)] };
  const receipt = { id: result.operationId, actor_account_id: actor.accountId, request_key: command.requestKey,
    request_hash: requestHash({ ...original, actor: { accountId: actor.accountId } }), action: original.action, target_type: "SALES", target_sales_id: ids.sales, status: "COMMITTED", result, completed_at: time };
  const client = new ProtocolClient([begin(), ...receiptRead(command, receipt), ...salesRead(storedDocument(undefined, "APPROVED", 2)), commit()]);
  const serviceWithAccess = (client: ProtocolClient, allow: boolean) => createSalesService({ unitOfWork: uow(client), rules: SYNTHETIC_RULES,
    authorization: { async assertAllowed(context) { assert.equal(context.hallId, currentActor.hallId); if (!allow) throw new Error("SYNTHETIC revoked current hall"); } },
    now: () => time, newId: kind => sid(kind, 6399) });
  assert.deepEqual(await serviceWithAccess(client, true).execute(command), result);
  assert.ok(client.calls.every(call => !/^(INSERT|UPDATE|DELETE)/.test(call.sql))); client.done();
  const denied = new ProtocolClient([begin(), ...receiptRead(command, receipt), ...salesRead(storedDocument(undefined, "APPROVED", 2)), rollback()]);
  await assert.rejects(serviceWithAccess(denied, false).execute(command), /SYNTHETIC revoked current hall/);
  assert.ok(denied.calls.every(call => !/^(INSERT|UPDATE|DELETE)/.test(call.sql))); denied.done();
});

function identityRow(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return { account_id: actor.accountId, staff_id: sid("staff", 16), login_enabled: true,
    role: "SALESPERSON", employment_status: "在职", hall_id: ids.hall, ...overrides };
}
function identityRead(row: Record<string, unknown> | undefined = identityRow(), hall: Record<string, unknown> | undefined = { id: ids.hall, enabled: true }): Step[] {
  return [{ sql: /sales-authorization:identity/, rows: row ? [row] : [], inspect(values, sql) {
    assert.deepEqual(values, [actor.accountId]); assert.match(sql, /JOIN naijue_erp.staff s ON s.id = a.staff_id/);
    assert.match(sql, /WHERE a.id = \$1::uuid FOR SHARE OF a, s$/); assert.doesNotMatch(sql, /LEFT JOIN|password|token|session|login_name/);
  } }, ...(row && row.hall_id !== null ? [{ sql: /sales-authorization:hall/, rows: hall ? [hall] : [], inspect(values: unknown[], sql: string) {
    assert.deepEqual(values, [row.hall_id]); assert.match(sql, /FROM naijue_erp.hall WHERE id = \$1::uuid FOR SHARE$/);
  } }] : [])];
}
function actionService(client: ProtocolClient) {
  let sequence = 1000;
  return createSalesService({ unitOfWork: uow(client), rules: SYNTHETIC_RULES, authorization: createSalesActionAuthorization(),
    now: () => time, newId: kind => sid(kind, sequence++) });
}

test("pg protocol sales authorization: identity locks stay on the command connection after receipt/target, not a second snapshot", async () => {
  const command: SalesCommand = { action: "SAVE", actor, requestKey: "native-save", expectedVersion: null, draft: allocatedDraft() };
  const client = new ProtocolClient([begin(), ...receiptRead(command), ...salesRead(), ...identityRead(), ...documentWrites(storedDocument(command.draft), true), ...finalWrites("SAVE"), commit()]);
  assert.equal((await actionService(client).execute(command)).status, "DRAFT");
  assert.equal(client.calls.filter(call => /sales-authorization:identity/.test(call.sql)).length, 1); client.done();
});

test("pg protocol sales authorization: existing SAVE checks source/proposed scopes with one transaction-local identity lookup", async () => {
  const command: SalesCommand = { action: "SAVE", actor, requestKey: "native-edit", expectedVersion: version(1), draft: syntheticDraft() };
  const client = new ProtocolClient([begin(), ...receiptRead(command), ...salesRead(storedDocument()), ...identityRead(),
    ...documentWrites(storedDocument(undefined, "DRAFT", 2)), ...finalWrites("SAVE"), commit()]);
  assert.equal((await actionService(client).execute(command)).version, 2);
  assert.equal(client.calls.filter(call => /sales-authorization:identity/.test(call.sql)).length, 1); client.done();
  const moved: SalesCommand = { ...command, draft: { ...command.draft, header: { ...command.draft.header, hallId: sid("hall", 99) } } };
  const blockedCrossHall = new ProtocolClient([begin(), ...receiptRead(moved), ...salesRead(storedDocument()), ...identityRead(), rollback()]);
  await assert.rejects(() => actionService(blockedCrossHall).execute(moved), { code: "FORBIDDEN" });
  assert.ok(blockedCrossHall.calls.every(call => !/^(INSERT|UPDATE|DELETE)/.test(call.sql)));
  blockedCrossHall.done();
});

test("pg protocol sales authorization: disabled/current hall/role/staff facts fail before any write", async () => {
  const variants: [Record<string, unknown> | undefined, Record<string, unknown> | undefined][] = [
    [identityRow({ login_enabled: false }), { id: ids.hall, enabled: true }],
    [identityRow({ employment_status: "离职" }), { id: ids.hall, enabled: true }],
    [identityRow({ role: "admin" }), { id: ids.hall, enabled: true }],
    [identityRow({ hall_id: sid("hall", 99) }), { id: sid("hall", 99), enabled: true }],
    [identityRow(), { id: ids.hall, enabled: false }], [identityRow(), undefined],
    [identityRow({ hall_id: null }), undefined]
  ];
  for (const [identity, hall] of variants) {
    const command: SalesCommand = { action: "SAVE", actor, requestKey: "native-reject", expectedVersion: null, draft: syntheticDraft() };
    // Explicit undefined hall means a missing row, not identityRead's default.
    const steps = identityRead(identity, hall); if (hall === undefined && steps.length > 1) steps[1] = { ...steps[1]!, rows: [] };
    const client = new ProtocolClient([begin(), ...receiptRead(command), ...salesRead(), ...steps, rollback()]);
    await assert.rejects(() => actionService(client).execute(command), { code: "FORBIDDEN" });
    assert.ok(client.calls.every(call => !/^(INSERT|UPDATE|DELETE)/.test(call.sql))); client.done();
  }
  const command: SalesCommand = { action: "SAVE", actor, requestKey: "native-missing", expectedVersion: null, draft: syntheticDraft() };
  const missing = new ProtocolClient([begin(), ...receiptRead(command), ...salesRead(), { sql: /sales-authorization:identity/, rows: [] }, rollback()]);
  await assert.rejects(() => actionService(missing).execute(command), { code: "FORBIDDEN" }); missing.done();
});

test("pg protocol sales authorization: cached identity requires active handle, same receipt account and loaded target", async () => {
  const command = approve();
  const unbound = new ProtocolClient([begin(), rollback()]);
  await assert.rejects(() => uow(unbound).transaction(tx => tx.getCurrentSalesIdentity(actor.accountId)), { code: "TRANSACTION_SCOPE" }); unbound.done();
  const noTarget = new ProtocolClient([begin(), ...receiptRead(command), rollback()]);
  await assert.rejects(() => uow(noTarget).transaction(async tx => { await tx.getReceipt(actor.accountId, command.requestKey); await tx.getCurrentSalesIdentity(actor.accountId); }), { code: "TRANSACTION_SCOPE" }); noTarget.done();
  const client = new ProtocolClient([begin(), ...receiptRead(command), ...salesRead(), ...identityRead(), commit()]); let leaked: SalesTransaction | undefined;
  await uow(client).transaction(async tx => {
    leaked = tx; await tx.getReceipt(actor.accountId, command.requestKey); await tx.getSales(ids.sales);
    const first = await tx.getCurrentSalesIdentity(actor.accountId); assert.ok(first); assert.ok(Object.isFrozen(first));
    assert.equal(await tx.getCurrentSalesIdentity(actor.accountId), first);
    await assert.rejects(() => tx.getCurrentSalesIdentity(sid("account", 99)), { code: "TRANSACTION_SCOPE" });
  });
  await assert.rejects(() => leaked!.getCurrentSalesIdentity(actor.accountId), { code: "TRANSACTION_CLOSED" }); client.done();
});

test("pg protocol sales authorization: identity cache never crosses command transactions", async () => {
  const command = approve(); const first = new ProtocolClient([begin(), ...receiptRead(command), ...salesRead(), ...identityRead(), commit()]);
  const second = new ProtocolClient([begin(), ...receiptRead(command), ...salesRead(), ...identityRead(identityRow({ login_enabled: false })), commit()]);
  const clients = [first, second]; let connections = 0;
  const work = new PostgresSalesUnitOfWork({ async connect() { connections++; const client = clients.shift(); assert.ok(client); return client; } });
  for (const enabled of [true, false]) await work.transaction(async tx => {
    await tx.getReceipt(actor.accountId, command.requestKey); await tx.getSales(ids.sales);
    assert.equal((await tx.getCurrentSalesIdentity(actor.accountId))?.loginEnabled, enabled);
  });
  assert.equal(connections, 2); first.done(); second.done();
});

test("pg protocol sales authorization: late identity result after callback completion cannot escape as a grant", async () => {
  const command = approve(); const client = new ProtocolClient([begin(), ...receiptRead(command), ...salesRead(), { sql: /sales-authorization:identity/, rows: [identityRow()] }, commit()]);
  let releaseIdentity!: () => void; const held = new Promise<void>(resolve => { releaseIdentity = resolve; });
  const pool = { async connect(): Promise<PgSalesClient> { return {
    async query(sql, values) { const result = await client.query(sql, values); if (/sales-authorization:identity/.test(sql)) await held; return result; },
    release: error => client.release(error)
  }; } };
  let rejected: Promise<void> | undefined;
  await new PostgresSalesUnitOfWork(pool).transaction(async tx => {
    await tx.getReceipt(actor.accountId, command.requestKey); await tx.getSales(ids.sales);
    rejected = assert.rejects(() => tx.getCurrentSalesIdentity(actor.accountId), { code: "TRANSACTION_CLOSED" });
  });
  releaseIdentity(); await rejected; client.done();
});

test("pg protocol sales authorization: identity query failure requests rollback and releases the same connection", async () => {
  const failure = new Error("SYNTHETIC identity lookup failure"); const command = approve();
  const client = new ProtocolClient([begin(), ...receiptRead(command), ...salesRead(storedDocument()), { sql: /sales-authorization:identity/, error: failure }, rollback()]);
  await assert.rejects(() => actionService(client).execute(command), error => error === failure); assert.equal(client.releases[0], undefined); client.done();
});

test("pg protocol sales authorization: original SAVE result survives later APPROVED state but not current revocation", async () => {
  const command: SalesCommand = { action: "SAVE", actor, requestKey: "original-save", expectedVersion: null, draft: syntheticDraft() };
  const result: SalesResult = { operationId: sid("operation", 2000), salesId: ids.sales, version: version(1), status: "DRAFT", ledgerEntryIds: [] };
  const receipt = { id: result.operationId, actor_account_id: actor.accountId, request_key: command.requestKey,
    request_hash: requestHash({ ...command, actor: { accountId: actor.accountId } }), action: "SAVE", target_type: "SALES", target_sales_id: ids.sales, status: "COMMITTED", result, completed_at: time };
  for (const enabled of [true, false]) {
    const client: ProtocolClient = new ProtocolClient([begin(), ...receiptRead(command, receipt), ...salesRead(storedDocument(undefined, "APPROVED", 2)),
      ...identityRead(identityRow({ login_enabled: enabled })), enabled ? commit() : rollback()]);
    if (enabled) assert.deepEqual(await actionService(client).execute(command), result);
    else await assert.rejects(() => actionService(client).execute(command), { code: "FORBIDDEN" });
    assert.ok(client.calls.every(call => !/^(INSERT|UPDATE|DELETE)/.test(call.sql))); client.done();
  }
});

test("pg protocol sales provenance defense: UPDATE cannot change loaded creator, creating hall or creation time", async () => {
  for (const field of ["createdByAccountId", "createdHallId", "createdAt"] as const) {
    const source = storedDocument(); const next = storedDocument(undefined, "DRAFT", 2);
    const header = { ...next.header, [field]: field === "createdAt" ? "2026-10-21T00:00:00Z" : field === "createdHallId" ? null : sid("account", 99) };
    const client = new ProtocolClient([begin(), ...salesRead(source), rollback()]);
    await assert.rejects(() => uow(client).transaction(async tx => { await tx.getSales(ids.sales); await tx.putRuntimeSales({ ...next, header }); }), { code: "IMMUTABLE_CREATION_FACTS" });
    assert.ok(client.calls.every(call => !/^(INSERT|UPDATE|DELETE)/.test(call.sql))); client.done();
  }
});

test("pg protocol sales provenance defense: INSERT creator must be the receipt actor, not a request-selected account", async () => {
  const command = approve();
  for (const hasReceipt of [false, true]) {
    const document = storedDocument();
    const client = new ProtocolClient([begin(), ...(hasReceipt ? receiptRead(command) : []), ...salesRead(), rollback()]);
    await assert.rejects(() => uow(client).transaction(async tx => {
      if (hasReceipt) await tx.getReceipt(actor.accountId, command.requestKey);
      await tx.getSales(ids.sales);
      await tx.putRuntimeSales({ ...document, header: { ...document.header, createdByAccountId: sid("account", 99) } });
    }), { code: "IMMUTABLE_CREATION_FACTS" }); client.done();
  }
});

test("pg protocol sales authorization: cross-hall approval uses the locked stored creator and hall, not the selected salesperson", async () => {
  const source = storedDocument(); const other = { ...source, header: { ...source.header, hallId: sid("hall", 99), createdByAccountId: sid("account", 99), salespersonId: sid("staff", 16) } };
  const command = approve(); const client = new ProtocolClient([begin(), ...receiptRead(command), ...salesRead(other), ...identityRead(), rollback()]);
  await assert.rejects(() => actionService(client).execute(command), { code: "FORBIDDEN" });
  assert.ok(client.calls.every(call => !/^(INSERT|UPDATE|DELETE)/.test(call.sql))); client.done();
});

test("pg protocol sales authorization: genuine null-hall ADMIN skips hall lookup and preserves null creation hall", async () => {
  const context = { ...actor, hallId: null };
  const command: SalesCommand = { action: "SAVE", actor: context, requestKey: "native-null-hall", expectedVersion: null, draft: allocatedDraft() };
  const expected = storedDocument(command.draft); const document = { ...expected, header: { ...expected.header, createdHallId: null } };
  const client = new ProtocolClient([begin(), ...receiptRead(command), ...salesRead(), ...identityRead(identityRow({ hall_id: null, role: "ADMIN" })),
    ...documentWrites(document, true), ...finalWrites("SAVE"), commit()]);
  assert.equal((await actionService(client).execute(command)).status, "DRAFT");
  assert.ok(client.calls.every(call => !/sales-authorization:hall/.test(call.sql))); client.done();
});

test("pg protocol schema10: absent current schema fails before callback, has no legacy writer retry and rolls back", async () => {
  const calls: string[] = []; let callbacks = 0, released = 0;
  const client: PgSalesClient = { async query(sql) { calls.push(sql); return { rows: sql.includes("sales:current-schema") ? [{ current_sales_schema_ready: false }] : [], rowCount: 0 }; }, release() { released++; } };
  await assert.rejects(() => new PostgresSalesUnitOfWork({ async connect() { return client; } }).transaction(async () => { callbacks++; }), { code: "SALES_SCHEMA_NOT_READY" });
  assert.equal(callbacks, 0); assert.equal(released, 1); assert.deepEqual(calls.map(sql => sql.includes("sales:current-schema") ? "SCHEMA10" : sql), ["BEGIN ISOLATION LEVEL READ COMMITTED", "SCHEMA10", "ROLLBACK"]);
});
test("pg protocol method identity: amount edits preserve original known ID, changed account captures explicit new method in original transaction", async () => {
  for (const changedAccount of [false, true]) {
    const source = storedDocument(); const old = source.settlements[0]!; const changed = { ...old, amount: minorAmount("99"),
      ...(changedAccount ? { paymentAccountId: sid("paymentAccount", 7100), paymentMethodId: sid("paymentMethod", 7101) } : {}) };
    const next = { ...source, header: { ...source.header, version: version(2) }, settlements: [changed] };
    const client = new ProtocolClient([begin(), ...salesRead(source), ...documentWrites(next, false, source), commit()]);
    await uow(client).transaction(async tx => { await tx.getSales(ids.sales); await tx.putRuntimeSales(next); });
    const write = client.calls.find(call => /^INSERT INTO naijue_erp.sales_settlement/.test(call.sql))!;
    assert.equal(write.values[6], changed.paymentMethodId); assert.match(write.sql, /pm.name, pm.id/);
    assert.match(write.sql, /THEN sales_settlement.payment_method_id_snapshot ELSE EXCLUDED.payment_method_id_snapshot END/); client.done();
  }
});
test("pg protocol method identity: retained same-account original known/NULL ID cannot be overwritten by caller's current method", async () => {
  for (const previousMethod of [sid("paymentMethod", 31), null]) {
    const base = storedDocument(); const source = { ...base, settlements: base.settlements.map(row => ({ ...row, paymentMethodId: previousMethod })) };
    const next = { ...source, header: { ...source.header, version: version(2) }, settlements: source.settlements.map(row => ({ ...row, paymentMethodId: sid("paymentMethod", 7102) })) };
    const client = new ProtocolClient([begin(), ...salesRead(source), { sql: /^UPDATE naijue_erp.sales_header/ }, rollback()]);
    await assert.rejects(() => uow(client).transaction(async tx => { await tx.getSales(ids.sales); await tx.putRuntimeSales(next); }), { code: "IMMUTABLE_SETTLEMENT_METHOD" });
    assert.ok(!client.calls.some(call => /^INSERT INTO naijue_erp.sales_settlement/.test(call.sql))); client.done();
  }
});

test("pg protocol method identity: status-only writer preserves original NULL unchanged instead of guessing/backfilling a method", async () => {
  const base = storedDocument(undefined, "APPROVED"); const source = { ...base, settlements: base.settlements.map(row => ({ ...row, paymentMethodId: null })) };
  const next = { ...source, header: { ...source.header, status: "DRAFT" as const, version: version(2), approvedByAccountId: null, approvedAt: null } };
  const client = new ProtocolClient([begin(), ...salesRead(source), ...documentWrites(next, false, source), commit()]);
  await uow(client).transaction(async tx => { await tx.getSales(ids.sales); await tx.putRuntimeSales(next); });
  assert.ok(!client.calls.some(call => /^INSERT INTO naijue_erp.sales_settlement/.test(call.sql))); client.done();
});

// INACTIVE Layer3 writer bridge. Scripted driver acknowledgements are not PG
// parser, lock, transaction durability or installed-schema evidence.
function layer3SalesLedger(): Step { return { sql: /^INSERT INTO naijue_erp.inventory_ledger/ }; }
function assertLayer3SalesPairs(client: ProtocolClient, pairs: readonly (readonly [string, string])[]): void {
  const calls = client.calls.filter(call => /^INSERT INTO naijue_erp.inventory_ledger/.test(call.sql));
  assert.equal(calls.length, pairs.length);
  calls.forEach(({ values, sql }, i) => { const [before, after] = pairs[i]!;
    assert.match(sql, /posted_at,\s*quantity_before,\s*quantity_after/);
    assert.match(sql, /\$12::bigint,\s*\$13::bigint/);
    assert.equal(values.length, 13); assert.deepEqual(values.slice(11), [before, after]);
    assert.equal(typeof values[11], "string"); assert.equal(typeof values[12], "string");
    assert.equal(BigInt(before) + BigInt(String(values[5])), BigInt(after));
  });
}
test("LIVE layer3 RED sales writer bridge: actual same-key lines bind100→98→95 to original parameterized INSERTs", async () => {
  const base = syntheticDraft("SALE", ["2", "3"]), draft = { ...base, lines: base.lines.map(line => ({ ...line, skuId: ids.sku })) };
  const document = storedDocument(draft), next = storedDocument(draft, "APPROVED", 2), command = approve();
  const effects = [["100", "98"], ["98", "95"]].flatMap<Step>((pair, i) => [layer3SalesLedger(),
    { sql: /^UPDATE naijue_erp.inventory_balance/, inspect(values) { assert.equal(values[2], pair[1]); assert.equal(values[3], i + 8); assert.equal(values[6], i + 7); } }]);
  const client = new ProtocolClient([begin(), ...receiptRead(command), ...postingRead(document, [balanceRow(ids.sku, "100", 7)]),
    ...effects, ...documentWrites(next, false, document), ...finalWrites("APPROVE"), commit()]);
  const result = await service(client).execute(command); assert.equal(result.ledgerEntryIds.length, 2); client.done();
  assertLayer3SalesPairs(client, [["100", "98"], ["98", "95"]]);
  assert.equal(client.calls.filter(call => /^INSERT INTO naijue_erp.inventory_ledger/.test(call.sql)).length, 2);
});
test("LIVE layer3 RED sales writer bridge: UNAPPROVE records current83→85, not inferred original balance or copied old snapshot", async () => {
  const command: SalesCommand = { action: "UNAPPROVE", actor, requestKey: "layer3-current-reversal", salesId: ids.sales, expectedVersion: version(2) };
  const originalId = sid("ledger", 92001), document = storedDocument(undefined, "APPROVED", 2), next = storedDocument(undefined, "DRAFT", 3);
  const client = new ProtocolClient([begin(), ...receiptRead(command), ...salesRead(document),
    { sql: /FROM naijue_erp.inventory_ledger l JOIN naijue_erp.sales_line sl/, rows: [{ id: originalId, operation_id: sid("operation", 92000), event_kind: "APPROVE", warehouse_id: ids.warehouse,
      sku_id: ids.sku, quantity_delta: "-2", sales_id: ids.sales, sales_line_id: ids.line, source_document_version: 2, reverses_entry_id: null, business_date: "2026-10-20", posted_at: time }],
      inspect(_values, sql) { assert.doesNotMatch(sql, /quantity_before|quantity_after/); } },
    ...balanceLocks(document,[balanceRow(ids.sku,"83",9)]),
    { ...layer3SalesLedger(), inspect(values) { assert.equal(values[8], originalId); assert.equal(values[2], "UNAPPROVE"); } },
    { sql: /^UPDATE naijue_erp.inventory_balance/, inspect(values) { assert.equal(values[2], "85"); assert.equal(values[3], 10); assert.equal(values[6], 9); } },
    ...documentWrites(next, false, document), ...finalWrites("UNAPPROVE"), commit()]);
  assert.equal((await service(client).execute(command)).status, "DRAFT"); client.done();
  assertLayer3SalesPairs(client, [["83", "85"]]);
  assert.ok(client.calls.every(call => !/^(UPDATE|DELETE FROM) naijue_erp.inventory_ledger/.test(call.sql)));
});
for (const failure of ["ZERO_ROWS", "TWO_ROWS", "DRIVER_THROW"] as const) {
  test(`LIVE layer3 sales writer failure ${failure}: no token acknowledgement can proceed to balance/header/receipt`, async () => {
    const command = approve(), broken = new Error("SYNTHETIC layer3 sales ledger failure");
    const ledger: Step = { ...layer3SalesLedger(), ...(failure === "DRIVER_THROW" ? { error: broken } : { count: failure === "ZERO_ROWS" ? 0 : 2 }) };
    const client = new ProtocolClient([begin(), ...receiptRead(command), ...postingRead(storedDocument()), ledger, rollback()]);
    await assert.rejects(service(client).execute(command), failure === "DRIVER_THROW" ? broken : { code: "INVENTORY_INTEGRITY_FAILED" }); client.done();
    assertLayer3SalesPairs(client, [["0", "-2"]]);
    assert.equal(client.calls.some(call => /^UPDATE naijue_erp.inventory_balance|^UPDATE naijue_erp.sales_header|^INSERT INTO naijue_erp.audit_change|^INSERT INTO naijue_erp.operation_receipt|^COMMIT$/.test(call.sql)), false);
  });
}
test("LIVE layer3 sales writer CAS failure: exact acknowledged pair cannot publish later facts or claim commit", async () => {
  const command = approve(), client = new ProtocolClient([begin(), ...receiptRead(command), ...postingRead(storedDocument()),
    layer3SalesLedger(), { sql: /^UPDATE naijue_erp.inventory_balance/, count: 0 }, rollback()]);
  await assert.rejects(service(client).execute(command), { code: "VERSION_CONFLICT" }); client.done();
  assertLayer3SalesPairs(client, [["0", "-2"]]);
  assert.equal(client.calls.some(call => /^UPDATE naijue_erp.sales_header|^INSERT INTO naijue_erp.audit_change|^INSERT INTO naijue_erp.operation_receipt|^COMMIT$/.test(call.sql)), false);
});
test("LIVE layer3 sales writer replay: original receipt/current authorization wins without snapshots or stock being rewritten from later83", async () => {
  const command = approve(), result: SalesResult = { operationId: sid("operation", 93000), salesId: ids.sales, version: version(2), status: "APPROVED", ledgerEntryIds: [sid("ledger", 93001)] };
  const receipt = { id: result.operationId, actor_account_id: actor.accountId, request_key: command.requestKey, request_hash: requestHash({ ...command, actor: { accountId: actor.accountId } }), action: command.action,
    target_type: "SALES", target_sales_id: ids.sales, status: "COMMITTED", result, completed_at: time };
  const client = new ProtocolClient([begin(), ...receiptRead(command, receipt), ...salesRead(storedDocument(undefined, "APPROVED", 2)), commit()]);
  let authorized = 0; assert.deepEqual(await service(client, () => { authorized++; }).execute(command), result); assert.equal(authorized, 1); client.done();
  assert.ok(client.calls.every(call => !/inventory_balance|inventory_key_lock/.test(call.sql)), "Receipt replay must not lock or read later stock");
  assert.ok(client.calls.every(call => !/^(INSERT|UPDATE|DELETE)/.test(call.sql)));
});

for (const failure of ["OMITTED_PUT", "CAUGHT_INSERT_ZERO", "CAUGHT_CAS_ZERO"] as const) {
  test(`LIVE layer4A RED sales completion ${failure}: trusted callback cannot swallow unfinished posting into COMMIT`, async () => {
    const row = { id:sid("ledger",96001), operationId:sid("operation",96000), eventKind:"APPROVE" as const,
      warehouseId:ids.warehouse,skuId:ids.sku,quantityDelta:quantity("-2"),source:{kind:"SALES" as const,salesId:ids.sales,salesLineId:ids.line,endpoint:"SALES_WAREHOUSE" as const},
      sourceDocumentVersion:version(2),reversesEntryId:null,businessDate:storedDocument().header.businessDate,postedAt:time };
    const client=new ProtocolClient([begin(),...salesRead(storedDocument()),...balanceLocks(storedDocument()),{sql:/^INSERT INTO naijue_erp.inventory_ledger/,count:failure==="CAUGHT_INSERT_ZERO"?0:1},
      ...(failure==="CAUGHT_CAS_ZERO"?[{sql:/^UPDATE naijue_erp.inventory_balance/,count:0}]:[]),{sql:/^(COMMIT|ROLLBACK)$/}]);
    let caught:unknown;
    try { await uow(client).transaction(async tx=>{
      await tx.getSales(ids.sales);
      await tx.lockBalances!([{warehouseId:ids.warehouse,skuId:ids.sku}]);
      try { await tx.appendLedger(row); } catch(error) { assert.equal(failure,"CAUGHT_INSERT_ZERO");assert.equal((error as {code:string}).code,"INVENTORY_INTEGRITY_FAILED"); }
      if(failure==="CAUGHT_CAS_ZERO") {
        const previous=(await tx.getBalance(ids.warehouse,ids.sku))!;
        await assert.rejects(tx.putBalance({...previous,quantity:quantity("-2"),version:version(2),lastOperationId:row.operationId,updatedAt:time}),{code:"VERSION_CONFLICT"});
      }
    }); } catch(error) { caught=error; }
    client.done();assert.equal((caught as {code?:string}|undefined)?.code,"INVENTORY_INTEGRITY_FAILED","Missing completion guard must reject before COMMIT");
    assert.equal(client.calls.at(-1)!.sql,"ROLLBACK");assert.equal(client.calls.some(c=>c.sql==="COMMIT"),false);
  });
}

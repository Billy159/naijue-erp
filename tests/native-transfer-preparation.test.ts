import assert from "node:assert/strict";
import test from "node:test";
import { createStandardTransferSnapshotReader, loadNativeTransferSnapshots } from "../adapters/postgres/src/document-command-helpers.ts";
import { createNativeManualTransferReferences, createTransferService, parseNativeTransferSaveProposal } from "../packages/application/src/transfer-service.ts";
import { DomainError } from "../packages/domain/src/index.ts";
import { actor, fixture, ids } from "./support/synthetic-transfer.ts";
import { sid, snapshot } from "./support/synthetic-fixtures.ts";
const proposal = () => ({ businessDate: "2026-10-21", note: null, fromWarehouseId: ids.fromWarehouse, toWarehouseId: ids.toWarehouse, lines: [{ skuId: ids.sku, quantity: "2" }] });
const native = { ...snapshot, barcode: "000123" };
const row = { id: ids.sku, product_code: native.productCode, product_name: native.productName, color_name: native.colorName, fit_name: native.fitName, size_name: native.sizeName, barcode: native.barcode };
const code = (expected: string) => (error: unknown) => error instanceof DomainError && error.code === expected;
test("SYNTHETIC protocol: bounded exact MAIN snapshot query locks source identities and preserves leading zeros", async () => {
  const calls: string[] = [];
  const result = await loadNativeTransferSnapshots(async (sql, values) => {
    calls.push(sql);
    if (sql.includes(":schema")) return { rows: [{ installed: true }], rowCount: 1 };
    assert.deepEqual(values, [[ids.sku]]);
    if (sql.includes(":main")) { assert.match(sql, /enabled AND barcode_kind='MAIN'/); return { rows: [{ sku_id: ids.sku, barcode: native.barcode }], rowCount: 1 }; }
    for (const clause of ["s.enabled AND p.enabled AND c.enabled AND f.enabled", "m.size_group_id = p.size_group_id AND m.size_id = s.size_id", "FOR SHARE OF s, p, c, f, sz, m"]) assert.ok(sql.includes(clause));
    return { rows: [row], rowCount: 1 };
  }, [ids.sku, ids.sku]);
  assert.deepEqual(result.get(ids.sku), native);
  assert.equal(calls.length, 3);
});
test("standard transfer repeats recheck targets and grants, reusing only a locked positive MAIN", async () => {
  let mainReads = 0, targetReads = 0, mainAccess = true, targetVisible = true;
  const denied = new Error("permission denied for table sku_barcode");
  const read = createStandardTransferSnapshotReader(async sql => {
    if (sql.includes(":schema")) return { rows: [{ installed: true }], rowCount: 1 };
    if (sql.includes(":targets")) {
      targetReads++;
      return { rows: targetVisible ? [{ ...row, main_access: mainAccess }] : [], rowCount: Number(targetVisible) };
    }
    assert.match(sql, /enabled AND barcode_kind='MAIN'\s+ORDER BY sku_id,id FOR SHARE/);
    mainReads++;
    if (!mainAccess) throw denied;
    return { rows: [{ sku_id: ids.sku, barcode: native.barcode }], rowCount: 1 };
  });
  for (let i = 0; i < 3; i++) assert.deepEqual((await read([ids.sku])).get(ids.sku), native);
  assert.deepEqual([mainReads, targetReads], [1, 3]);
  targetVisible = false;
  await assert.rejects(read([ids.sku]), code("NATIVE_TRANSFER_SNAPSHOT_UNAVAILABLE"));
  targetVisible = true; mainAccess = false;
  await assert.rejects(read([ids.sku]), error => error === denied);
  assert.equal(mainReads, 2);
});
test("one-line SAVE observes a newly inserted MAIN, rolls back mismatch, and retries with one MAIN read", async () => {
  const f = fixture();
  let mainReads = 0, targetReads = 0;
  const service = createTransferService({
    ...f.dependencies, references: createNativeManualTransferReferences(),
    unitOfWork: {
      transaction(work) {
        return f.store.transaction(tx => work({
          ...tx, async resolveDocumentSkus() { return [ids.sku]; },
          getCurrentTransferSnapshots: createStandardTransferSnapshotReader(async sql => {
            if (sql.includes(":schema")) return { rows: [{ installed: true }], rowCount: 1 };
            if (sql.includes(":targets")) { targetReads++; return { rows: [{ ...row, main_access: true }], rowCount: 1 }; }
            mainReads++;
            const rows = mainReads === 1 ? [] : [{ sku_id: ids.sku, barcode: native.barcode }];
            return { rows, rowCount: rows.length };
          }),
        }));
      },
    },
  });
  const command = { actor, action: "SAVE" as const, requestKey: "one-line-main", expectedVersion: null, proposal: { ...proposal(), transferId: null, lines: [{ existingLineId: null, skuId: ids.sku, quantity: "2" }] } };
  const before = f.store.snapshot();
  await assert.rejects(service.execute(command), code("TRANSFER_SNAPSHOT_MISMATCH"));
  assert.deepEqual(f.store.snapshot(), before);
  const saved = await service.execute(command);
  assert.deepEqual(f.store.snapshot().transfers.get(saved.transferId)!.document.lines[0]!.snapshot, native);
  assert.deepEqual(await service.execute(command), saved);
});
test("SYNTHETIC protocol: absent schema, missing/disabled/duplicate/foreign targets or invalid MAIN fail closed; proposal preserves explicit NULL", async () => {
  for (const rows of [[], [row, row], [{ ...row, id: sid("sku", 9999) }], [{ ...row, barcode: null }]]) {
    await assert.rejects(loadNativeTransferSnapshots(async sql => ({ rows: sql.includes(":schema") ? [{ installed: true }] : sql.includes(":main") ? rows.map(r => ({ sku_id: r.id, barcode: r.barcode })) : rows, rowCount: rows.length }), [ids.sku]));
  }
  let calls = 0;
  await assert.rejects(loadNativeTransferSnapshots(async () => { calls++; return { rows: [{ installed: false }], rowCount: 1 }; }, [ids.sku]), code("NATIVE_TRANSFER_SNAPSHOT_UNAVAILABLE"));
  assert.equal(calls, 1);
  const body = { ...proposal(), transferId: null, lines: proposal().lines.map(line => ({ ...line, existingLineId: null })) };
  const omitted = parseNativeTransferSaveProposal(body);
  assert.equal(Object.hasOwn(omitted, "responsibleStaffId"), false);
  assert.equal(parseNativeTransferSaveProposal({ ...body, responsibleStaffId: null }).responsibleStaffId, null);
  assert.throws(() => parseNativeTransferSaveProposal({ ...body, responsibleStaffId: "" }));
  assert.throws(() => parseNativeTransferSaveProposal({ ...body, createdByAccountId: actor.accountId }));
});

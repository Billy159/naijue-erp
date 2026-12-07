/** SYNTHETIC only: no database execution or real catalogue publication. */
import assert from "node:assert/strict";
import test from "node:test";
import { createNativeManualSalesBusinessRules, parseNativeSalesSaveProposal, prepareNativeSalesOnTransaction } from "../packages/application/src/native-sales-preparation.ts";
import { documentPreparedDraftFitsSaveBudget } from "../packages/application/src/shared-primitives.ts";
import { createSalesService, type SalesDependencies } from "../packages/application/src/sales-service.ts";
import { DomainError, minorAmount, quantity, version } from "../packages/domain/src/index.ts";
import { actor, ids, sid, snapshot } from "./support/synthetic-fixtures.ts";
import { SyntheticStore } from "./support/synthetic-store.ts";
const product = sid("product", 100), method = sid("paymentMethod", 101), payment2 = sid("paymentAccount", 109);
const baseProposal = () => ({
  salesId: null, businessType: "SALE", businessDate: "2026-10-21", note: null,
  hallId: ids.hall, warehouseId: ids.warehouse, customerId: ids.customer, salespersonId: sid("staff", 102), orderDiscount: "0.00",
  lines: [{ existingLineId: null, skuId: ids.sku, quantity: "2", dealPrice: "1.25", pricingRule: "UNIT_PRICE", discountTenths: null, isGift: false, zeroConfirmed: false }],
  settlements: [{ existingSettlementId: null, paymentAccountId: ids.payment, paymentMethodId: method, direction: "RECEIVE", amount: "2.50" }],
});
function setup() {
  const store = new SyntheticStore();
  let sequence = 1000, allowed = true, complete = true, label = snapshot.productName;
  const dependencies: SalesDependencies = {
    now: () => "2026-10-21T12:00:00Z", newId: kind => sid(kind, sequence++),
    rules: createNativeManualSalesBusinessRules(),
    authorization: { async assertAllowed() { if (!allowed) throw new DomainError("FORBIDDEN", "SYNTHETIC denied"); } },
    unitOfWork: {
      transaction(work) {
        return store.transaction(tx => work({
          ...tx,
          async resolveDocumentSkus(input) { return input.selections.map(() => ids.sku); },
          async getCurrentSalesSnapshots(skuIds) { return new Map(skuIds.map(id => [id, { ...snapshot, productName: label, barcode: "000123" }])); },
          async getCurrentSalesReferenceFacts(draft) {
            if (!complete) throw new DomainError("NATIVE_CATALOGUE_FACTS_UNAVAILABLE", "SYNTHETIC missing proof");
            return {
              salesId: draft.header.id, hall: { id: ids.hall, enabled: true }, customer: { id: ids.customer, enabled: true },
              warehouse: { id: ids.warehouse, hallId: ids.hall, enabled: true },
              salesperson: draft.header.salespersonId === null ? null : { id: draft.header.salespersonId, employmentStatus: "在职" },
              skus: [...new Set(draft.lines.map(row => row.skuId))].map(id => ({ id, productId: product, enabled: true, snapshot: { ...snapshot, productName: label } })),
              products: [{ id: product, enabled: true, referencePrice: minorAmount("125"), minimumPrice: null }],
              paymentAccounts: [{ id: ids.payment, methodId: method, enabled: true, methodEnabled: true }, { id: payment2, methodId: method, enabled: true, methodEnabled: true }],
              barcodes: draft.lines.map(row => ({ raw: "000123", skuId: row.skuId, enabled: true })), retainedLines: [],
            };
          },
        }));
      },
    },
  };
  return { store, dependencies, revoke: () => { allowed = false; }, unprove: () => { complete = false; }, label: (v: string) => { label = v; } };
}
test("atomic native SALES SAVE prepares draft with half-up discount, fits 200-line budget, and stays idempotent", async () => {
  const h = setup(), service = createSalesService(h.dependencies);
  const input = parseNativeSalesSaveProposal({
    ...baseProposal(), orderDiscount: "0.01",
    lines: [{ ...baseProposal().lines[0]!, dealPrice: "0.63", pricingRule: "DISCOUNT", discountTenths: 50 }, { ...baseProposal().lines[0]!, quantity: "1" }],
    settlements: [{ ...baseProposal().settlements[0]!, amount: "2.50" }],
  });
  const saved = await service.execute({ action: "SAVE", actor, expectedVersion: null, requestKey: "atomic-save", proposal: input });
  assert.deepEqual(await service.execute({ action: "SAVE", actor, expectedVersion: null, requestKey: "atomic-save", proposal: input }), saved);
  const doc = (await h.store.transaction(tx => tx.getSales(saved.salesId)))!.document;
  assert.equal(doc.lines[0]!.dealPrice, 63n);
  assert.equal(doc.header.grossAmount, 251n);
  assert.equal(doc.header.netDue, 250n);
  assert.deepEqual(doc.lines.map(r => r.allocatedDiscount), [1n, 0n]);
  assert.ok(documentPreparedDraftFitsSaveBudget(doc));
  h.revoke();
  await assert.rejects(service.execute({ action: "SAVE", actor, expectedVersion: null, requestKey: "revoked", proposal: parseNativeSalesSaveProposal(baseProposal()) }), { code: "FORBIDDEN" });
});
test("atomic native SAVE allows incomplete RETURN draft while blocking APPROVE, and rejects new mixed SALE", async () => {
  const h = setup(), service = createSalesService(h.dependencies), raw = baseProposal();
  const parsed = parseNativeSalesSaveProposal({
    ...raw, businessType: "RETURN",
    lines: raw.lines.map(l => ({ ...l, quantity: "-2", pricingRule: null, isGift: null, zeroConfirmed: null })),
    settlements: raw.settlements.map(s => ({ ...s, direction: "REFUND" })),
  });
  const saved = await service.execute({ action: "SAVE", actor, requestKey: "new-incomplete-save", expectedVersion: null, proposal: parsed });
  const before = h.store.snapshot();
  await assert.rejects(service.execute({ action: "APPROVE", actor, requestKey: "new-incomplete-approve", expectedVersion: saved.version, salesId: saved.salesId }), { code: "UNKNOWN_PRICING_FACTS" });
  assert.deepEqual(h.store.snapshot(), before);
  const mixed = parseNativeSalesSaveProposal({ ...raw, lines: [raw.lines[0]!, { ...raw.lines[0]!, quantity: "-1" }], settlements: [] });
  await assert.rejects(h.dependencies.unitOfWork.transaction(async tx => {
    await tx.getReceipt(actor.accountId, "mixed-atomic");
    return prepareNativeSalesOnTransaction(h.dependencies, tx, actor, mixed, ids.sales, undefined, [ids.sku, ids.sku]);
  }), { code: "INVALID_SALES_QUANTITY" });
  for (const businessType of ["MIXED", "SALE_RETURN"]) assert.throws(() => parseNativeSalesSaveProposal({ ...raw, businessType }));
});
test("atomic existing SAVE repositions retained unknown settlement without inventing method or losing audit provenance", async () => {
  const h = setup(), service = createSalesService(h.dependencies);
  const created = await service.execute({ action: "SAVE", actor, expectedVersion: null, requestKey: "seed-existing", proposal: parseNativeSalesSaveProposal(baseProposal()) });
  const actual = (await h.store.transaction(tx => tx.getSales(created.salesId)))!.document;
  const negative = { ...actual.lines[0]!, id: sid("salesLine", 88001), lineNo: 2, quantity: quantity("-1"), lineAmount: minorAmount("-125") };
  const unknown = { ...actual.settlements[0]!, id: sid("settlement", 88002), lineNo: 2, direction: "REFUND" as const, amount: minorAmount("125"), paymentMethodId: null };
  const old = { ...actual, header: { ...actual.header, grossAmount: minorAmount("125"), netDue: minorAmount("125") }, lines: [...actual.lines, negative], settlements: [...actual.settlements, unknown] };
  h.store.seedCutoffHistory(old);
  const wire = {
    ...baseProposal(), salesId: old.header.id,
    lines: [{ ...baseProposal().lines[0]!, existingLineId: actual.lines[0]!.id }, { ...baseProposal().lines[0]!, existingLineId: negative.id, quantity: "-1" }],
    settlements: [{ ...baseProposal().settlements[0]!, existingSettlementId: unknown.id, paymentMethodId: null, direction: "REFUND", amount: "1.25" }, { ...baseProposal().settlements[0]!, existingSettlementId: old.settlements[0]!.id }],
  };
  const parsed = parseNativeSalesSaveProposal(wire);
  const prepared = await h.dependencies.unitOfWork.transaction(async tx => {
    await tx.getReceipt(actor.accountId, "settlement-position");
    return prepareNativeSalesOnTransaction(h.dependencies, tx, actor, parsed, old.header.id, await tx.getSales(old.header.id), [ids.sku, ids.sku]);
  });
  assert.deepEqual(prepared.settlements.map(s => s.lineNo), [1, 2]);
  assert.deepEqual(prepared.settlements[0], { ...unknown, lineNo: 1 });
  await service.execute({ action: "SAVE", actor, requestKey: "settlement-reposition", expectedVersion: version(1), draft: prepared });
  h.store.seedBalance({ warehouseId: ids.warehouse, skuId: ids.sku, quantity: quantity("10"), version: version(1), lastOperationId: null, updatedAt: "2026-10-20T00:00:00Z" });
  await service.execute({ action: "APPROVE", actor, requestKey: "settlement-approve", expectedVersion: version(2), salesId: old.header.id });
  await service.execute({ action: "UNAPPROVE", actor, requestKey: "settlement-unapprove", expectedVersion: version(3), salesId: old.header.id });
  assert.deepEqual(h.store.snapshot().settlements.get(unknown.id), { ...unknown, lineNo: 1 });
});

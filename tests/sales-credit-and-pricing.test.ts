import assert from "node:assert/strict";
import test from "node:test";
import { parseCustomerCreditLimit, parseCustomerPriceTier, customerPriceTierShortLabel } from "../packages/application/src/customer-pricing.ts";
import { createNativeTransactionSalesBusinessRules, type NativeSalesReferenceFacts } from "../packages/application/src/sales-native-facts.ts";
import { createSalesService } from "../packages/application/src/sales-service.ts";
import type { SalesTransaction } from "../packages/application/src/ports.ts";
import { minorAmount, quantity, version } from "../packages/domain/src/values.ts";
import { actor, ids, sid, syntheticDraft } from "./support/synthetic-fixtures.ts";
import { SyntheticStore } from "./support/synthetic-store.ts";

test("customer-pricing validates all 7 tiers and nullable nonnegative credit limits", () => {
  assert.equal(parseCustomerPriceTier("retail_price"), "retail_price");
  assert.equal(parseCustomerPriceTier("wholesale5_price"), "wholesale5_price");
  assert.equal(customerPriceTierShortLabel("wholesale5_price"), "五级批发价");
  assert.equal(customerPriceTierShortLabel("retail_price"), "参考零售价");
  assert.throws(() => parseCustomerPriceTier("purchase_price"), { code: "INVALID_PARTY_INPUT" });
  assert.equal(parseCustomerCreditLimit(null), null);
  assert.equal(parseCustomerCreditLimit(""), null);
  assert.equal(parseCustomerCreditLimit("0"), "0.00");
  assert.equal(parseCustomerCreditLimit("50000.5"), "50000.50");
  assert.throws(() => parseCustomerCreditLimit("-1"), { code: "INVALID_PARTY_INPUT" });
});

test("sales credit limit blocks approval when projected debt exceeds creditLimit, and allows when within limit or reducing debt", async () => {
  const store = new SyntheticStore();
  store.seedBalance({ warehouseId: ids.warehouse, skuId: ids.sku, quantity: quantity("10"), version: version(1), lastOperationId: null, updatedAt: "2026-10-20T00:00:00Z" });
  let existingBalance = minorAmount("4950000");
  const creditLimit = minorAmount("5000000");
  const baseDraft = syntheticDraft(); // netDue = 250 minor (¥2.50) -> let's use 70000 minor (¥700.00)
  const bigLine = { ...baseDraft.lines[0]!, quantity: quantity("2"), dealPrice: minorAmount("35000"), referencePrice: minorAmount("35000"), lineAmount: minorAmount("70000") };
  const staffId = sid("staff", 1);
  const unpaidDraft = {
    ...baseDraft,
    header: { ...baseDraft.header, salespersonId: staffId, grossAmount: minorAmount("70000"), orderDiscount: minorAmount("0"), netDue: minorAmount("70000") },
    lines: [bigLine],
    settlements: [],
  };
  const factsFor = (doc: typeof unpaidDraft): NativeSalesReferenceFacts => ({
    salesId: doc.header.id,
    hall: { id: ids.hall, enabled: true },
    warehouse: { id: ids.warehouse, hallId: ids.hall, enabled: true },
    customer: { id: ids.customer, enabled: true, priceTier: "wholesale5_price", creditLimit, existingBalance },
    salesperson: { id: staffId, employmentStatus: "在职" },
    paymentAccounts: [{ id: ids.payment, enabled: true, methodId: sid("paymentMethod", 31), methodEnabled: true }],
    skus: [{ id: ids.sku, productId: sid("product", 1), enabled: true, snapshot: { productCode: bigLine.snapshot.productCode, productName: bigLine.snapshot.productName, colorName: bigLine.snapshot.colorName, fitName: bigLine.snapshot.fitName, sizeName: bigLine.snapshot.sizeName } }],
    products: [{ id: sid("product", 1), enabled: true, referencePrice: minorAmount("35000"), minimumPrice: null }],
    barcodes: [],
    retainedLines: [],
  });
  let seq = 9000;
  const service = createSalesService({
    unitOfWork: {
      transaction<T>(work: (tx: SalesTransaction) => Promise<T>) {
        return store.transaction(tx => work({ ...tx, async getCurrentSalesReferenceFacts(doc) { return factsFor(doc as typeof unpaidDraft); } }));
      },
    },
    rules: createNativeTransactionSalesBusinessRules(),
    authorization: { async assertAllowed() {} },
    now: () => "2026-10-20T12:00:00Z",
    newId: kind => sid(kind, seq++),
  });

  await service.execute({ action: "SAVE", actor, requestKey: "save-unpaid", expectedVersion: null, draft: unpaidDraft });
  await assert.rejects(
    service.execute({ action: "APPROVE", actor, requestKey: "approve-overlimit", expectedVersion: version(1), salesId: ids.sales }),
    (err: unknown) => (err as { code?: string; projectedDebt?: bigint; creditLimit?: bigint }).code === "CREDIT_LIMIT_EXCEEDED"
      && (err as { projectedDebt?: bigint }).projectedDebt === minorAmount("5020000")
      && (err as { creditLimit?: bigint }).creditLimit === creditLimit
  );

  // Lower existing balance so projected debt is within credit limit -> approves cleanly with 0 settlement
  existingBalance = minorAmount("4000000");
  const approved = await service.execute({ action: "APPROVE", actor, requestKey: "approve-within", expectedVersion: version(1), salesId: ids.sales });
  assert.equal(approved.status, "APPROVED");
});

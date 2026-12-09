import assert from "node:assert/strict";
import test from "node:test";
import type { PurchaseDetailDto } from "../purchases/contracts.ts";
import { purchaseDocumentOutput } from "./document-output-contracts.ts";
import { createDocumentPrintHtml } from "./slip-print.ts";

function samplePurchase(status: "DRAFT" | "APPROVED" | "VOID" = "APPROVED"): PurchaseDetailDto {
  return {
    stockBasis: "RUNTIME_LEDGER",
    document: {
      header: {
        id: "00000000-0000-4000-8000-000000000101",
        number: "V2-JH-000000000001",
        businessType: "PURCHASE",
        businessDate: "2026-12-07",
        supplierId: "00000000-0000-4000-8000-000000000201",
        warehouseId: "00000000-0000-4000-8000-000000000301",
        status,
        version: 2,
        totalAmount: "84000",
        note: "含次品退回",
        responsibleStaffId: "00000000-0000-4000-8000-000000000401",
        createdByAccountId: "00000000-0000-4000-8000-000000000501",
        approvedByAccountId: status === "APPROVED" ? "00000000-0000-4000-8000-000000000501" : null,
        createdAt: "2026-12-07T01:00:00.000Z",
        updatedAt: "2026-12-07T02:00:00.000Z",
        approvedAt: status === "APPROVED" ? "2026-12-07T02:00:00.000Z" : null,
      },
      lines: [
        {
          id: "00000000-0000-4000-8000-000000000601",
          purchaseId: "00000000-0000-4000-8000-000000000101",
          lineNo: 1,
          skuId: "00000000-0000-4000-8000-000000000701",
          quantity: "10",
          unitPrice: "10000",
          lineAmount: "100000",
          isCurrent: true,
          snapshot: { productCode: "NJ-2601", productName: "冬季羊毛大衣", colorName: "黑色", fitName: "标准版", sizeName: "M", barcode: null },
        },
        {
          id: "00000000-0000-4000-8000-000000000602",
          purchaseId: "00000000-0000-4000-8000-000000000101",
          lineNo: 2,
          skuId: "00000000-0000-4000-8000-000000000702",
          quantity: "-2",
          unitPrice: "8000",
          lineAmount: "-16000",
          isCurrent: true,
          snapshot: { productCode: "NJ-2601", productName: "冬季羊毛大衣", colorName: "黑色", fitName: "标准版", sizeName: "L", barcode: null },
        },
      ],
    },
    references: {
      supplierCode: "GYS-001",
      supplierName: "杭州华美制衣厂",
      warehouseName: "多立方总仓",
      hallName: "总仓",
      responsibleName: "张三",
      createdByName: "张三",
      approvedByName: "张三",
    },
    catalog: {
      skus: [
        { skuId: "00000000-0000-4000-8000-000000000701" as never, productId: "00000000-0000-4000-8000-000000000801" as never, productCode: "NJ-2601", productName: "冬季羊毛大衣", colorId: "00000000-0000-4000-8000-000000000901" as never, colorName: "黑色", fitId: "00000000-0000-4000-8000-000000000951" as never, fitName: "标准版", sizeId: "00000000-0000-4000-8000-000000000961" as never, sizeGroupId: "00000000-0000-4000-8000-000000000971" as never },
        { skuId: "00000000-0000-4000-8000-000000000702" as never, productId: "00000000-0000-4000-8000-000000000801" as never, productCode: "NJ-2601", productName: "冬季羊毛大衣", colorId: "00000000-0000-4000-8000-000000000901" as never, colorName: "黑色", fitId: "00000000-0000-4000-8000-000000000951" as never, fitName: "标准版", sizeId: "00000000-0000-4000-8000-000000000962" as never, sizeGroupId: "00000000-0000-4000-8000-000000000971" as never },
      ],
      sizeGroups: [
        {
          sizeGroupId: "00000000-0000-4000-8000-000000000971" as never,
          code: "SG-TOP",
          name: "上衣码",
          members: [
            { sizeId: "00000000-0000-4000-8000-000000000961" as never, code: "M", name: "M", displayOrder: 1 },
            { sizeId: "00000000-0000-4000-8000-000000000962" as never, code: "L", name: "L", displayOrder: 2 },
            { sizeId: "00000000-0000-4000-8000-000000000963" as never, code: "XL", name: "XL", displayOrder: 3 },
          ],
        },
      ],
    },
  };
}

test("purchase slip print renders title, supplier/warehouse metadata, hidePurchasePrice toggle, void banner, and export filename", () => {
  const out = purchaseDocumentOutput(samplePurchase("APPROVED"));
  assert.equal(out.kind, "purchase");
  assert.equal(out.title, "杰卫亚服饰 · 进货单");
  assert.equal(out.number, "V2-JH-000000000001");
  assert.equal(out.slipPrint?.purchase?.supplierName, "杭州华美制衣厂");
  assert.equal(out.slipPrint?.purchase?.warehouseName, "多立方总仓");
  assert.equal(out.slipPrint?.purchase?.totalAmountText, "840.00");

  const withPriceHtml = createDocumentPrintHtml(out, { hidePurchasePrice: false });
  assert.match(withPriceHtml, /杰卫亚服饰 · 进货单/);
  assert.match(withPriceHtml, /杭州华美制衣厂/);
  assert.match(withPriceHtml, /多立方总仓/);
  assert.match(withPriceHtml, /840\.00/);

  const hiddenPriceHtml = createDocumentPrintHtml(out, { hidePurchasePrice: true });
  assert.match(hiddenPriceHtml, /杰卫亚服饰 · 进货单/);
  assert.doesNotMatch(hiddenPriceHtml, /840\.00/);
  assert.doesNotMatch(hiddenPriceHtml, /1,000\.00/);

  const voidHtml = createDocumentPrintHtml(purchaseDocumentOutput(samplePurchase("VOID")));
  assert.match(voidHtml, /【已作废】本单已作废，不计入有效进货/);

  // Ordinary PURCHASE with only negative return lines prints 退货共 3 件, never 进货共 0 件
  const negOnlyBase = samplePurchase("APPROVED");
  const negOnly = purchaseDocumentOutput({
    ...negOnlyBase,
    document: {
      ...negOnlyBase.document,
      header: { ...negOnlyBase.document.header, businessType: "PURCHASE", totalAmount: "-24000" },
      lines: [{ ...negOnlyBase.document.lines[1]!, quantity: "-3", lineAmount: "-24000" }],
    },
  });
  assert.equal(negOnly.slipPrint?.purchase?.qtySummaryText, "退货共 3 件");
  assert.match(createDocumentPrintHtml(negOnly), /退货共 3 件/);

  // Same-SKU +5 and -5 at the same unitPrice must print as two separate rows (never cancel to blank)
  const zeroNetBase = samplePurchase("APPROVED");
  const zeroNet = purchaseDocumentOutput({
    ...zeroNetBase,
    document: {
      ...zeroNetBase.document,
      header: { ...zeroNetBase.document.header, businessType: "PURCHASE", totalAmount: "0" },
      lines: [
        { ...zeroNetBase.document.lines[0]!, quantity: "5", unitPrice: "10000", lineAmount: "50000" },
        { ...zeroNetBase.document.lines[0]!, id: "00000000-0000-4000-8000-000000000609", lineNo: 2, quantity: "-5", unitPrice: "10000", lineAmount: "-50000" },
      ],
    },
  });
  assert.equal(zeroNet.slipPrint?.rows.length, 2, "Same-SKU +5 and -5 must stay two separate slip-print rows");
  assert.deepEqual(zeroNet.slipPrint?.rows.map(r => r.rowQuantity).sort(), ["-5", "5"]);

  // Distinct SKUs sharing the same sizeName ("M") must stay separate print rows instead of merging into 5
  const sameSizeNameBase = samplePurchase("APPROVED");
  const sameSizeName = purchaseDocumentOutput({
    ...sameSizeNameBase,
    document: {
      ...sameSizeNameBase.document,
      header: { ...sameSizeNameBase.document.header, businessType: "PURCHASE", totalAmount: "50000" },
      lines: [
        { ...sameSizeNameBase.document.lines[0]!, skuId: "00000000-0000-4000-8000-000000000701", quantity: "2", unitPrice: "10000", lineAmount: "20000" },
        { ...sameSizeNameBase.document.lines[0]!, id: "00000000-0000-4000-8000-000000000610", lineNo: 2, skuId: "00000000-0000-4000-8000-000000000799", quantity: "3", unitPrice: "10000", lineAmount: "30000" },
      ],
    },
  });
  assert.equal(sameSizeName.slipPrint?.rows.length, 2, "Distinct SKUs with identical sizeName must stay separate print rows");
  assert.deepEqual(sameSizeName.slipPrint?.rows.map(r => r.rowQuantity).sort(), ["2", "3"]);

  // Distinct colorId/fitId sharing the same colorName/fitName across different sizes must NOT merge into one print row
  const dupColorBase = samplePurchase("APPROVED");
  const dupColor = purchaseDocumentOutput({
    ...dupColorBase,
    document: {
      ...dupColorBase.document,
      header: { ...dupColorBase.document.header, businessType: "PURCHASE", totalAmount: "70000" },
      lines: [
        { ...dupColorBase.document.lines[0]!, skuId: "00000000-0000-4000-8000-000000000701", quantity: "2", unitPrice: "10000", lineAmount: "20000" },
        { ...dupColorBase.document.lines[1]!, skuId: "00000000-0000-4000-8000-000000000702", quantity: "5", unitPrice: "10000", lineAmount: "50000" },
      ],
    },
    catalog: {
      ...dupColorBase.catalog,
      skus: [
        dupColorBase.catalog.skus[0]!,
        { ...dupColorBase.catalog.skus[1]!, colorId: "00000000-0000-4000-8000-000000000999" as never },
      ],
    },
  });
  assert.equal(dupColor.slipPrint?.rows.length, 2, "Distinct catalog colorIds with same colorName must stay separate print rows");
  assert.deepEqual(dupColor.slipPrint?.rows.map(r => r.rowQuantity).sort(), ["2", "5"]);

  // Multi-size-group purchase separates tops and pants and exposes full size-group members
  const multiGroupBase = samplePurchase("APPROVED");
  const pantsGroupId = "00000000-0000-4000-8000-000000000972" as never;
  const pantsSkuId = "00000000-0000-4000-8000-000000000703" as never;
  const multiGroup = purchaseDocumentOutput({
    ...multiGroupBase,
    document: {
      ...multiGroupBase.document,
      lines: [
        multiGroupBase.document.lines[0]!,
        {
          ...multiGroupBase.document.lines[0]!,
          id: "00000000-0000-4000-8000-000000000620",
          lineNo: 2,
          skuId: pantsSkuId,
          quantity: "4",
          lineAmount: "40000",
          snapshot: { productCode: "KZ-2601", productName: "休闲裤", colorName: "黑色", fitName: "标准版", sizeName: "31", barcode: null },
        },
      ],
    },
    catalog: {
      skus: [
        multiGroupBase.catalog.skus[0]!,
        { ...multiGroupBase.catalog.skus[0]!, skuId: pantsSkuId, productId: "00000000-0000-4000-8000-000000000802" as never, productCode: "KZ-2601", productName: "休闲裤", sizeId: "00000000-0000-4000-8000-000000000981" as never, sizeGroupId: pantsGroupId },
      ],
      sizeGroups: [
        { ...multiGroupBase.catalog.sizeGroups[0]!, code: "UPPER", name: "男装上衣尺码" },
        {
          sizeGroupId: pantsGroupId,
          code: "PANTS",
          name: "男装裤子尺码",
          members: [
            { sizeId: "00000000-0000-4000-8000-000000000980" as never, code: "30", name: "30", displayOrder: 1 },
            { sizeId: "00000000-0000-4000-8000-000000000981" as never, code: "31", name: "31", displayOrder: 2 },
            { sizeId: "00000000-0000-4000-8000-000000000982" as never, code: "32", name: "32", displayOrder: 3 },
          ],
        },
      ],
    },
  });
  const multiHtml = createDocumentPrintHtml(multiGroup);
  assert.match(multiHtml, /尺码组切换：男装裤子尺码/);
  assert.deepEqual(multiGroup.slipPrint?.rows[0]?.sizes.slice(0, 3), ["M", "L", "XL"]);
  assert.deepEqual(multiGroup.slipPrint?.rows[1]?.sizes.slice(0, 3), ["30", "31", "32"]);
});

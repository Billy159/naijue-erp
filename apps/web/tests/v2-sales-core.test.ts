import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { businessDate, entityId, version } from '../../../packages/domain/src/values.ts';
import type { CurrentSalesReferenceItem } from '../../../packages/application/src/current-form-ports.ts';
import type { SalesDetailDto } from '../src/sales/contracts.ts';
import {
  buildSalesReadOnlySections,
  canApproveSalesDocument,
  computeSalesCreditStatus,
  computeSalesMatrixLiveSummary,
  computeSalesMatrixMoney,
  describeSalesBatchApproveImpact,
  detectSalespersonSpecialBlockForDetail,
  detectSalespersonSpecialBlockForMatrix,
  findBelowMinimumMatrixRows,
  formatSalesBusinessTypeCell,
  formatSalesListQtyCell,
  formatSalesPaymentStatusText,
  formatSalesReadOnlyDiscount,
  formatSalesSettlementInputDisplay,
  formatSalesTableMoney,
  getSalesRoleCapabilities,
  hasNegativeSalesDealPriceMismatch,
  isLegacyExchangeSale,
  isSalesRowNegativeReturn,
  normalizeSalesQtyInput,
  normalizeSalesSettlementInput,
  ownsSalesDraft,
  parseDiscountTenths,
  parseSalesUnitPriceToMinor,
  parseYuanToMinor,
  requiresPreservingFactsMode,
  resolveSalesListCustomerScope,
  resolveSalesRowPriceDisplay,
  salesPricingSignature,
  salesRowNeedsZeroConfirmation,
  type SalesMatrixRowLike,
  type SalesSettlementInputLike,
} from '../src/v2/pages/sales/sales-v2-core.ts';
import { getSalesRowQuantity, V2SalesMatrixSession } from '../src/v2/pages/sales/session.ts';
import {
  computeSalesDetailStockCells,
  computeSalesMatrixStockCells,
  countShortageStockCells,
  validateSalesMatrixDraftForSave,
} from '../src/v2/pages/sales/sales-drawer-helpers.ts';
import { buildSalesHallChoices } from '../src/v2/pages/sales/adapters.ts';
import { salesDraftCategories } from '../src/documents/sales-detail-summary.ts';
import { ReadScope } from '../src/loading/read-scope.ts';
import type { CurrentFormProduct, CurrentFormSku } from '../../../packages/application/src/current-form-ports.ts';

const uid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

function sampleRow(overrides: Partial<SalesMatrixRowLike> = {}): SalesMatrixRowLike {
  return {
    key: 'r1',
    product: {
      code: 'NJ2601',
      name: '短袖圆领T恤',
      retailPrice: '200.00',
      customerPrice: null,
      minimumPrice: '120.00',
    },
    pricingRule: 'UNIT_PRICE',
    dealPrice: '200.00',
    discount: '',
    isGift: false,
    zeroConfirmed: false,
    sizeQuantities: { S: '2', M: '1' },
    ...overrides,
  };
}

function sampleMethod(id = uid(101), name = '现金'): CurrentSalesReferenceItem {
  return {
    id,
    code: 'CASH',
    name,
    hallId: null,
    hallName: null,
    paymentMethodId: null,
    paymentMethodName: null,
  };
}

function sampleAccount(id = uid(102), paymentMethodId = uid(101), name = '总仓现金'): CurrentSalesReferenceItem {
  return {
    id,
    code: 'ACC1',
    name,
    hallId: null,
    hallName: null,
    paymentMethodId: entityId('paymentMethod', paymentMethodId),
    paymentMethodName: '现金',
  };
}

function sampleDetail(overrides: Partial<SalesDetailDto> = {}): SalesDetailDto {
  const salesId = entityId('sales', uid(1));
  const sgId = entityId('sizeGroup', uid(20));
  const line1Id = entityId('salesLine', uid(10));
  return {
    stockBasis: 'RUNTIME_LEDGER',
    referenceNames: {
      hallName: '杭州营业厅',
      customerName: '零售客户',
      warehouseName: '多立方总仓',
      salespersonName: '张三',
      createdByName: '张三',
      responsibleName: '张三',
    },
    settlementNames: [
      {
        settlementId: entityId('settlement', uid(30)),
        paymentAccountId: entityId('paymentAccount', uid(102)),
        accountNameSnapshot: '总仓现金',
        methodNameSnapshot: '现金',
        currentAccountName: '总仓现金',
        currentMethodName: '现金',
      },
    ],
    historicalHallDiffersFromCurrent: false,
    document: {
      header: {
        id: salesId,
        number: 'XS20261214001',
        status: 'DRAFT',
        businessDate: businessDate('2026-12-14'),
        businessType: 'SALE',
        hallId: entityId('hall', uid(2)),
        customerId: entityId('customer', uid(3)),
        warehouseId: entityId('warehouse', uid(4)),
        salespersonId: entityId('staff', uid(5)),
        responsibleStaffId: entityId('staff', uid(5)),
        createdByAccountId: entityId('account', uid(6)),
        createdHallId: entityId('hall', uid(2)),
        approvedByAccountId: null,
        grossAmount: '60000',
        orderDiscount: '0',
        netDue: '60000',
        note: null,
        version: version(1),
        createdAt: '2026-12-14T02:00:00Z',
        updatedAt: '2026-12-14T02:00:00Z',
        approvedAt: null,
      },
      lines: [
        {
          id: line1Id,
          salesId,
          lineNo: 1,
          skuId: entityId('sku', uid(11)),
          quantity: '2',
          pricingRule: 'UNIT_PRICE',
          referencePrice: '20000',
          discountTenths: null,
          dealPrice: '20000',
          isGift: false,
          zeroConfirmed: false,
          lineAmount: '40000',
          allocatedDiscount: '0',
          isCurrent: true,
          snapshot: {
            productCode: 'NJ2601',
            productName: '短袖圆领T恤',
            colorName: '黑色',
            fitName: '常规',
            sizeName: 'M',
            barcode: '123',
          },
        },
      ],
      settlements: [
        {
          id: entityId('settlement', uid(30)),
          salesId,
          lineNo: 1,
          paymentMethodId: uid(101),
          paymentAccountId: entityId('paymentAccount', uid(102)),
          direction: 'RECEIVE',
          amount: '60000',
        },
      ],
    },
    printCatalog: {
      lineSizeGroupIds: { [line1Id]: sgId },
      sizeGroups: [
        {
          sizeGroupId: sgId,
          code: 'TOP',
          name: '上衣尺码',
          members: [
            { sizeId: entityId('size', uid(21)), name: 'S', displayOrder: 1 },
            { sizeId: entityId('size', uid(22)), name: 'M', displayOrder: 2 },
            { sizeId: entityId('size', uid(23)), name: 'L', displayOrder: 3 },
          ],
        },
      ],
    },
    ...overrides,
  };
}

test('money math: exact yuan/discount parsing, multi-payment settlement and overpayment', () => {
  assert.equal(parseYuanToMinor('123.45'), 12345n);
  assert.equal(parseYuanToMinor('0'), 0n);
  assert.equal(parseYuanToMinor('-10'), null);
  assert.equal(parseDiscountTenths('8.5'), 85);
  assert.equal(parseDiscountTenths('10'), 100);
  assert.equal(parseDiscountTenths('10.5'), null);

  const m1 = sampleMethod(uid(101), '现金');
  const a1 = sampleAccount(uid(102), uid(101), '总仓现金');
  const m2 = sampleMethod(uid(103), '微信');
  const a2 = sampleAccount(uid(104), uid(103), '门店微信');
  const rows: SalesMatrixRowLike[] = [
    sampleRow({ sizeQuantities: { S: '2', M: '1' }, dealPrice: '200.00' }), // 600.00
    sampleRow({
      key: 'r2',
      pricingRule: 'DISCOUNT',
      discount: '8.5',
      dealPrice: '',
      sizeQuantities: { L: '2' }, // 170.00 * 2 = 340.00
    }),
  ];
  const settlements: SalesSettlementInputLike[] = [
    { key: 's1', method: m1, account: a1, direction: 'RECEIVE', amount: '500.00' },
    { key: 's2', method: m2, account: a2, direction: 'RECEIVE', amount: '400.00' },
  ];
  const summary = computeSalesMatrixMoney({
    businessType: 'SALE',
    orderDiscount: '40.00',
    rows,
    settlements,
  });
  assert.ok(summary);
  assert.equal(summary.grossMinor, 94000n);
  assert.equal(summary.orderDiscountMinor, 4000n);
  assert.equal(summary.netDueMinor, 90000n);
  assert.equal(summary.settledMinor, 90000n);
  assert.equal(summary.differenceMinor, 0n);
  assert.equal(summary.balanced, true);
  assert.equal(summary.outgoingQty, 5n);
  assert.equal(formatSalesPaymentStatusText(summary), '已收 ¥900.00 · 已结清');

  // Explicit zero credit sale row yields unpaid = netDue
  const creditSummary = computeSalesMatrixMoney({
    businessType: 'SALE',
    orderDiscount: '0.00',
    rows,
    settlements: [{ key: 'z', method: null, account: null, direction: 'RECEIVE', amount: '0' }],
  });
  assert.ok(creditSummary);
  assert.equal(creditSummary.settledMinor, 0n);
  assert.equal(creditSummary.differenceMinor, 94000n);
  assert.equal(formatSalesPaymentStatusText(creditSummary), '已收 ¥0.00 · 未收 ¥940.00');

  // Overpayment shows 超收
  const overSummary = computeSalesMatrixMoney({
    businessType: 'SALE',
    orderDiscount: '0.00',
    rows: [sampleRow({ sizeQuantities: { S: '1' }, dealPrice: '200.00' })],
    settlements: [{ key: 's1', method: m1, account: a1, direction: 'RECEIVE', amount: '250.00' }],
  });
  assert.ok(overSummary);
  assert.equal(formatSalesPaymentStatusText(overSummary), '已收 ¥250.00 · 超收 ¥50.00');
});

test('return and exchange: auto-negates RETURN input, blocks order discount on negative lines, computes refund', () => {
  assert.equal(normalizeSalesQtyInput('3', 'RETURN'), '-3');
  assert.equal(normalizeSalesQtyInput('-03', 'RETURN'), '-3');
  assert.equal(normalizeSalesQtyInput('0', 'RETURN'), '');
  assert.equal(normalizeSalesQtyInput('-', 'RETURN'), '-');
  assert.equal(normalizeSalesQtyInput('02', 'SALE'), '2');

  const method = sampleMethod();
  const account = sampleAccount();
  const returnRows: SalesMatrixRowLike[] = [
    sampleRow({ sizeQuantities: { M: '-2' }, dealPrice: '150.00' }), // -300.00
    sampleRow({ key: 'r2', sizeQuantities: { L: '1' }, dealPrice: '180.00' }), // +180.00 -> net -120.00
  ];

  // Whole-order discount must be rejected when negative quantities exist
  assert.equal(
    computeSalesMatrixMoney({
      businessType: 'RETURN',
      orderDiscount: '10.00',
      rows: returnRows,
      settlements: [],
    }),
    null,
  );

  const summary = computeSalesMatrixMoney({
    businessType: 'RETURN',
    orderDiscount: '0.00',
    rows: returnRows,
    settlements: [{ key: 's1', method, account, direction: 'REFUND', amount: '100.00' }],
  });
  assert.ok(summary);
  assert.equal(summary.grossMinor, -12000n);
  assert.equal(summary.netDueMinor, -12000n);
  assert.equal(summary.settledMinor, -10000n);
  assert.equal(summary.differenceMinor, -2000n);
  assert.equal(summary.balanced, false);
  assert.equal(summary.incomingQty, 2n);
  assert.equal(summary.outgoingQty, 1n);
  assert.equal(formatSalesPaymentStatusText(summary), '已退 ¥100.00 · 未退 ¥20.00');
});

test('minimum price & zero price confirmation rules', () => {
  const rows: SalesMatrixRowLike[] = [
    sampleRow({ key: 'ok', dealPrice: '120.00', sizeQuantities: { S: '1' } }),
    sampleRow({ key: 'low', dealPrice: '119.99', sizeQuantities: { S: '1' } }),
    sampleRow({ key: 'gift', isGift: true, dealPrice: '0.00', sizeQuantities: { S: '1' } }),
    sampleRow({ key: 'ret', dealPrice: '80.00', sizeQuantities: { S: '-1' } }),
  ];
  const below = findBelowMinimumMatrixRows(rows);
  assert.equal(below.length, 1);
  assert.equal(below[0]!.rowKey, 'low');
  assert.equal(below[0]!.dealPrice, '119.99');
  assert.equal(below[0]!.minimumPrice, '120.00');

  assert.equal(salesRowNeedsZeroConfirmation(sampleRow({ dealPrice: '0.00', isGift: false, zeroConfirmed: false })), true);
  assert.equal(salesRowNeedsZeroConfirmation(sampleRow({ dealPrice: '0.00', isGift: false, zeroConfirmed: true })), false);
  assert.equal(salesRowNeedsZeroConfirmation(sampleRow({ dealPrice: '0.00', isGift: true, zeroConfirmed: false })), false);

  const giftPrice = resolveSalesRowPriceDisplay(sampleRow({ isGift: true, dealPrice: '200.00' }));
  assert.equal(giftPrice.dealPrice, '0.00');
  assert.equal(giftPrice.dealMinor, 0n);
});

test('credit status warns over-limit without blocking non-retail customer pricing', () => {
  const customer: CurrentSalesReferenceItem = {
    id: uid(200),
    code: 'VIP01',
    name: '杭州大客户',
    hallId: null,
    hallName: null,
    paymentMethodId: null,
    paymentMethodName: null,
    isHallDefaultCustomer: false,
    priceTier: 'wholesale5_price',
    balance: '800.00',
    creditLimit: '1000.00',
    balanceScoped: false,
  };
  const credit = computeSalesCreditStatus(customer, { netDueMinor: 50000n, differenceMinor: 30000n }, false);
  assert.equal(credit.showBalance, true);
  assert.equal(credit.projectedDebtMinor, 110000n);
  assert.equal(credit.overLimit, true);
  assert.equal(credit.shortfallMinor, 10000n);

  // Scoped balance or cutoff history suppresses over-limit alarm
  assert.equal(computeSalesCreditStatus({ ...customer, balanceScoped: true }, { netDueMinor: 50000n, differenceMinor: 30000n }, false).overLimit, false);
  assert.equal(computeSalesCreditStatus(customer, { netDueMinor: 50000n, differenceMinor: 30000n }, true).overLimit, false);
});

test('composite matrix grouping never silently merges distinct prices, gift flags, or POS/NEG directions', () => {
  assert.notEqual(
    salesPricingSignature({ direction: 'POS', isGift: false, pricingRule: 'UNIT_PRICE', dealPrice: '100.00', discount: '', zeroConfirmed: false }),
    salesPricingSignature({ direction: 'NEG', isGift: false, pricingRule: 'UNIT_PRICE', dealPrice: '100.00', discount: '', zeroConfirmed: false }),
  );
  assert.notEqual(
    salesPricingSignature({ direction: 'POS', isGift: false, pricingRule: 'UNIT_PRICE', dealPrice: '100.00', discount: '', zeroConfirmed: false }),
    salesPricingSignature({ direction: 'POS', isGift: false, pricingRule: 'UNIT_PRICE', dealPrice: '90.00', discount: '', zeroConfirmed: false }),
  );

  const base = sampleDetail();
  const line1 = base.document.lines[0]!;
  const sgId = entityId('sizeGroup', uid(20));
  const l2 = entityId('salesLine', uid(12));
  const l3 = entityId('salesLine', uid(13));
  const l4 = entityId('salesLine', uid(14));
  const detail = sampleDetail({
    document: {
      ...base.document,
      lines: [
        line1,
        { ...line1, id: l2, lineNo: 2, dealPrice: '18000', lineAmount: '18000', quantity: '1' },
        { ...line1, id: l3, lineNo: 3, isGift: true, dealPrice: '0', lineAmount: '0', quantity: '1' },
        { ...line1, id: l4, lineNo: 4, quantity: '-1', lineAmount: '-20000' },
      ],
    },
    printCatalog: {
      lineSizeGroupIds: { [line1.id]: sgId, [l2]: sgId, [l3]: sgId, [l4]: sgId },
      sizeGroups: base.printCatalog!.sizeGroups,
    },
  });
  const sections = buildSalesReadOnlySections(detail);
  assert.equal(sections.length, 1);
  assert.equal(sections[0]!.rows.length, 4);
});

test('historical/legacy detection & role permission matrix match online source', () => {
  const normal = sampleDetail();
  assert.equal(requiresPreservingFactsMode(normal), false);

  const nullHall = sampleDetail({
    document: { ...normal.document, header: { ...normal.document.header, hallId: null } },
  });
  assert.equal(requiresPreservingFactsMode(nullHall), true);

  const unknownGift = sampleDetail({
    document: {
      ...normal.document,
      lines: [{ ...normal.document.lines[0]!, isGift: null }],
    },
  });
  assert.equal(requiresPreservingFactsMode(unknownGift), true);

  assert.equal(isLegacyExchangeSale({ header: { businessType: 'EXCHANGE' }, lines: [] }), true);

  const adminCaps = getSalesRoleCapabilities({ role: 'ADMIN', roles: ['ADMIN'] });
  assert.equal(adminCaps.canCreate, true);
  assert.equal(adminCaps.canBatchApprove, true);
  assert.equal(adminCaps.canUnapprove, true);
  assert.equal(adminCaps.canPrintLabels, true);
  assert.equal(adminCaps.hideWholesalePrices, false);

  const spCaps = getSalesRoleCapabilities({ role: 'SALESPERSON', roles: ['SALESPERSON'] });
  assert.equal(spCaps.canCreate, true);
  assert.equal(spCaps.canApprove, true);
  assert.equal(spCaps.canBatchApprove, false);
  assert.equal(spCaps.canUnapprove, false);
  assert.equal(spCaps.canPrintLabels, false);
  assert.equal(spCaps.hideWholesalePrices, true);
  assert.equal(spCaps.lockRetailCustomer, true);
  assert.equal(spCaps.disallowZeroCreditSale, true);
  assert.equal(spCaps.blockBelowMinimumApprove, true);
  assert.equal(spCaps.restrictSpecialApprove, true);

  // Salesperson approval scope: same hall OR own cross-hall draft
  const spPrincipal = { role: 'SALESPERSON' as const, roles: ['SALESPERSON'] as const, accountId: entityId('account', uid(10)), hallId: entityId('hall', uid(20)) };
  assert.equal(canApproveSalesDocument({ hallId: entityId('hall', uid(20)), createdByAccountId: entityId('account', uid(99)) }, spPrincipal), true);
  assert.equal(canApproveSalesDocument({ hallId: entityId('hall', uid(21)), createdByAccountId: entityId('account', uid(10)) }, spPrincipal), true);
  assert.equal(canApproveSalesDocument({ hallId: entityId('hall', uid(21)), createdByAccountId: entityId('account', uid(99)) }, spPrincipal), false);
  assert.equal(canApproveSalesDocument({ hallId: null, createdByAccountId: entityId('account', uid(10)) }, spPrincipal), false);

  // Post-orderDiscount (抹零) below-minimum detection & special-case salesperson blocks
  const rowAtMin: SalesMatrixRowLike = {
    key: 'r1',
    product: { code: 'P001', name: 'T恤', retailPrice: '200.00', minimumPrice: '100.00' },
    pricingRule: 'UNIT_PRICE',
    dealPrice: '100.00',
    discount: '',
    isGift: false,
    zeroConfirmed: false,
    sizeQuantities: { s1: '2' },
  };
  assert.equal(findBelowMinimumMatrixRows([rowAtMin], '0', 'SALE').length, 0);
  const afterDiscBelow = findBelowMinimumMatrixRows([rowAtMin], '1.00', 'SALE');
  assert.equal(afterDiscBelow.length, 1);
  assert.equal(afterDiscBelow[0]!.afterOrderDiscount, true);
  assert.equal(detectSalespersonSpecialBlockForMatrix({ businessType: 'SALE', rows: [rowAtMin] }), null);
  assert.equal(detectSalespersonSpecialBlockForMatrix({ businessType: 'RETURN', rows: [rowAtMin] }), null);
  assert.equal(detectSalespersonSpecialBlockForMatrix({ businessType: 'SALE', rows: [{ ...rowAtMin, sizeQuantities: { s1: '-1' } }] }), null);
  // Marked gifts are allowed for salesperson self-approval; non-gift 0-yuan (or discounted to 0) stays blocked
  assert.equal(detectSalespersonSpecialBlockForMatrix({ businessType: 'SALE', rows: [{ ...rowAtMin, isGift: true, dealPrice: '0.00' }] }), null);
  assert.equal(detectSalespersonSpecialBlockForMatrix({ businessType: 'SALE', orderDiscount: '1.00', rows: [rowAtMin, { ...rowAtMin, key: 'r-gift', isGift: true, dealPrice: '0.00' }] }), null);
  assert.equal(detectSalespersonSpecialBlockForMatrix({ businessType: 'SALE', rows: [{ ...rowAtMin, dealPrice: '0.00', zeroConfirmed: true }] })?.reason, 'GIFT_OR_ZERO');
  assert.equal(detectSalespersonSpecialBlockForMatrix({ businessType: 'SALE', orderDiscount: '200.00', rows: [rowAtMin] })?.reason, 'GIFT_OR_ZERO');
  assert.equal(detectSalespersonSpecialBlockForDetail(normal), null);
  assert.equal(detectSalespersonSpecialBlockForDetail(sampleDetail({ document: { ...normal.document, header: { ...normal.document.header, businessType: 'RETURN' } } })), null);
  assert.equal(detectSalespersonSpecialBlockForDetail(sampleDetail({ document: { ...normal.document, lines: [{ ...normal.document.lines[0]!, isGift: true, dealPrice: '0', lineAmount: '0' }] } })), null);
  assert.equal(detectSalespersonSpecialBlockForDetail(sampleDetail({
    document: {
      ...normal.document,
      header: { ...normal.document.header, orderDiscount: '100', netDue: '39900' },
      lines: [
        { ...normal.document.lines[0]!, allocatedDiscount: '100' },
        { ...normal.document.lines[0]!, id: entityId('salesLine', uid(19)), lineNo: 2, isGift: true, dealPrice: '0', lineAmount: '0', allocatedDiscount: '0' },
      ],
    },
  })), null);
  assert.equal(detectSalespersonSpecialBlockForDetail(sampleDetail({ document: { ...normal.document, lines: [{ ...normal.document.lines[0]!, isGift: false, dealPrice: '0', lineAmount: '0', zeroConfirmed: true }] } }))?.reason, 'GIFT_OR_ZERO');

  const finCaps = getSalesRoleCapabilities({ role: 'FINANCE', roles: ['FINANCE'] });
  assert.equal(finCaps.canCreate, false);
  assert.equal(finCaps.canApprove, true);
  assert.equal(finCaps.canBatchApprove, true);
  assert.equal(finCaps.canUnapprove, true);
  assert.equal(finCaps.canPrintLabels, false);
  assert.equal(finCaps.blockBelowMinimumApprove, false);

  const finSalesCaps = getSalesRoleCapabilities({ role: 'SALESPERSON', roles: ['FINANCE', 'SALESPERSON'] });
  assert.equal(finSalesCaps.canCreate, true);
  assert.equal(finSalesCaps.canApprove, true);
  assert.equal(finSalesCaps.canBatchApprove, true);
  assert.equal(finSalesCaps.canUnapprove, true);
  assert.equal(finSalesCaps.blockBelowMinimumApprove, false);

  const hallId = entityId('hall', uid(2));
  const acct1 = entityId('account', uid(6));
  const acct2 = entityId('account', uid(7));
  assert.equal(
    ownsSalesDraft({ hallId, createdByAccountId: acct1 }, { role: 'SALESPERSON', roles: ['SALESPERSON'], accountId: acct1, hallId }),
    true,
  );
  assert.equal(
    ownsSalesDraft({ hallId, createdByAccountId: acct2 }, { role: 'SALESPERSON', roles: ['SALESPERSON'], accountId: acct1, hallId }),
    false,
  );
  assert.equal(
    ownsSalesDraft({ hallId: null, createdByAccountId: acct1 }, { role: 'SALESPERSON', roles: ['SALESPERSON'], accountId: acct1, hallId }),
    false,
  );
});

test('batch approve impact description & list cell formatting for sale / pure return / imported return / exchange', () => {
  const saleRow = { businessType: 'SALE' as const, quantity: '5', incomingQuantity: '0', outgoingQuantity: '5', dataset: 'LIVE' as const };
  const retRow = { businessType: 'RETURN' as const, quantity: '-2', incomingQuantity: '2', outgoingQuantity: '0', dataset: 'LIVE' as const, currentPureReturn: true as const };
  const importedRetRow = { businessType: 'RETURN' as const, quantity: '-1', incomingQuantity: '1', outgoingQuantity: '0', dataset: 'LIVE' as const };
  const mixRow = { businessType: 'RETURN' as const, quantity: '-1', incomingQuantity: '2', outgoingQuantity: '1', dataset: 'LIVE' as const };
  const saleWithReturnRow = { businessType: 'SALE' as const, quantity: '1', incomingQuantity: '1', outgoingQuantity: '2', dataset: 'LIVE' as const };
  const returnWithOutgoingOnly = { businessType: 'RETURN' as const, quantity: '2', incomingQuantity: '0', outgoingQuantity: '2', dataset: 'LIVE' as const };

  assert.match(describeSalesBatchApproveImpact([saleRow]), /扣减库存并生成销售流水/);
  assert.match(describeSalesBatchApproveImpact([retRow]), /增加退回库存并生成退货流水/);
  assert.match(describeSalesBatchApproveImpact([saleRow, retRow]), /售出明细扣减库存、退入明细增加库存/);

  assert.equal(formatSalesBusinessTypeCell(saleRow), '销售');
  assert.equal(formatSalesBusinessTypeCell(retRow), '退货');
  assert.equal(formatSalesBusinessTypeCell(importedRetRow), '退货');
  assert.equal(formatSalesBusinessTypeCell(mixRow), '销售含退');
  assert.equal(formatSalesBusinessTypeCell(saleWithReturnRow), '销售含退');
  assert.equal(formatSalesBusinessTypeCell(returnWithOutgoingOnly), '销售含退');

  assert.equal(formatSalesListQtyCell(saleRow), '5');
  assert.equal(formatSalesListQtyCell(retRow), '-2');
  assert.equal(formatSalesListQtyCell(importedRetRow), '-1');
  assert.equal(formatSalesListQtyCell(mixRow), '售1 退2');
  assert.equal(formatSalesListQtyCell(saleWithReturnRow), '售2 退1');
  assert.equal(formatSalesListQtyCell(returnWithOutgoingOnly), '售2 退0');
});

test('regression: DISCOUNT row toggled to gift compiles valid UNIT_PRICE gift proposal & salesperson zero-net gift sale passes', async () => {
  const scope = new ReadScope(
    { accountId: uid(6), sessionRevision: '1', permissionRevision: '1', role: 'SALESPERSON', roles: ['SALESPERSON'] },
    'sales-test',
    null,
    () => {},
  );
  const prodId = entityId('product', uid(50));
  const sgId = entityId('sizeGroup', uid(20));
  const colorId = entityId('color', uid(51));
  const fitId = entityId('fit', uid(52));
  const sizeId = entityId('size', uid(53));
  const skuId = entityId('sku', uid(54));

  const sku: CurrentFormSku = {
    id: skuId,
    skuCode: 'NJ2601-BLK-STD-M',
    productId: prodId,
    productCode: 'NJ2601',
    productName: '短袖圆领T恤',
    colorId,
    colorName: '黑色',
    fitId,
    fitName: '标准',
    sizeId,
    sizeName: 'M',
    sizeGroupId: sgId,
    barcodeAvailability: 'UNAVAILABLE',
  };
  const product: CurrentFormProduct = {
    id: prodId,
    code: 'NJ2601',
    name: '短袖圆领T恤',
    sizeGroupId: sgId,
    retailPrice: '200.00',
    minimumPriceAvailability: 'UNAVAILABLE',
  };
  const fakeReader = {
    readProductSkus: async () => ({ page: 1, pageSize: 20 as const, exactTotal: 1n, items: [sku] }),
  } as unknown as Parameters<typeof V2SalesMatrixSession.prototype.readSizeGroups>[0] extends never ? never : any;

  const session = new V2SalesMatrixSession(scope, fakeReader);
  const hall: CurrentSalesReferenceItem = { id: entityId('hall', uid(2)), code: 'H1', name: '杭州厅', hallId: entityId('hall', uid(2)), hallName: '杭州厅', paymentMethodId: null, paymentMethodName: null };
  const wh: CurrentSalesReferenceItem = { id: entityId('warehouse', uid(4)), code: 'W1', name: '多立方总仓', hallId: entityId('hall', uid(2)), hallName: '杭州厅', paymentMethodId: null, paymentMethodName: null };
  const cust: CurrentSalesReferenceItem = { id: entityId('customer', uid(3)), code: 'C1', name: '零售客户', hallId: entityId('hall', uid(2)), hallName: '杭州厅', paymentMethodId: null, paymentMethodName: null, isHallDefaultCustomer: true, priceTier: 'retail_price' };
  const sp: CurrentSalesReferenceItem = { id: entityId('staff', uid(5)), code: 'S1', name: '张三', hallId: entityId('hall', uid(2)), hallName: '杭州厅', paymentMethodId: null, paymentMethodName: null };

  session.setHall(hall);
  session.setWarehouse(wh);
  await session.applyCustomer(cust, false);
  session.setSalesperson(sp);
  session.applyDefaultSettlement(sampleMethod(), sampleAccount(), session.getSnapshot().draft);

  const added = await session.addProductRow(product);
  assert.equal(added.ok, true);
  assert.ok(added.rowId);
  session.replaceRowSpec(added.rowId, 'color', colorId);
  session.replaceRowSpec(added.rowId, 'fit', fitId);
  session.setRowSizeQuantity(added.rowId, sizeId, '2');
  // First set DISCOUNT, then toggle gift -> must reset pricingRule to UNIT_PRICE so backend validator accepts it
  session.updateRowPricing(added.rowId, { pricingRule: 'DISCOUNT', discount: '8.5' });
  session.updateRowPricing(added.rowId, { isGift: true });

  const built = session.buildSaveProposal(null);
  assert.equal(built.ok, true, `Expected valid proposal, got errors: ${built.ok ? '' : built.errors.join('; ')}`);
  if (built.ok) {
    assert.equal(built.proposal.lines.length, 1);
    assert.equal(built.proposal.lines[0]!.pricingRule, 'UNIT_PRICE');
    assert.equal(built.proposal.lines[0]!.dealPrice, '0.00');
    assert.equal(built.proposal.lines[0]!.discountTenths, null);
    assert.equal(built.proposal.lines[0]!.isGift, true);
  }
  scope.dispose();
});

test('regression: historicalSaleOrigin preserves signed SALE with orderDiscount and retains saved zero settlement', () => {
  const summary = computeSalesMatrixMoney({
    businessType: 'SALE',
    orderDiscount: '20.00',
    rows: [
      sampleRow({ key: 'p', sizeQuantities: { S: '2' }, dealPrice: '200.00' }),
      sampleRow({ key: 'n', sizeQuantities: { M: '-1' }, dealPrice: '100.00' }),
    ],
    settlements: [{ key: 'st-0', method: sampleMethod(), account: sampleAccount(), direction: 'RECEIVE', amount: '0.00' }],
    preservesHistoricalSale: true,
  });
  assert.ok(summary);
  assert.equal(summary.grossMinor, 30000n);
  assert.equal(summary.orderDiscountMinor, 2000n);
  assert.equal(summary.netDueMinor, 28000n);
  assert.equal(summary.settledMinor, 0n);
});

test('ux upgrade: tolerant live money never flashes null when orderDiscount is empty or a row is unpriced, and applyRoundOffDifference settles unpaid difference', async () => {
  const m = sampleMethod();
  const a = sampleAccount();
  const live = computeSalesMatrixLiveSummary({
    businessType: 'SALE',
    orderDiscount: '',
    rows: [
      sampleRow({ key: 'priced', sizeQuantities: { S: '2' }, dealPrice: '200.00' }), // 400.00
      sampleRow({ key: 'pending', sizeQuantities: { M: '1' }, dealPrice: '' }), // unpriced
    ],
    settlements: [{ key: 's1', method: m, account: a, direction: 'RECEIVE', amount: '398.00' }],
  });
  assert.equal(live.grossMinor, 40000n);
  assert.equal(live.orderDiscountMinor, 0n);
  assert.equal(live.netDueMinor, 40000n);
  assert.equal(live.netQty, 3n);
  assert.equal(live.unpricedRowCount, 1);
  assert.equal(live.balanced, false);

  // Trailing decimal point in orderDiscount & dealPrice stays live
  const trailing = computeSalesMatrixLiveSummary({
    businessType: 'SALE',
    orderDiscount: '2.',
    rows: [sampleRow({ key: 'p1', sizeQuantities: { S: '1' }, dealPrice: '150.' })],
    settlements: [{ key: 's1', method: m, account: a, direction: 'RECEIVE', amount: '148.00' }],
  });
  assert.equal(trailing.grossMinor, 15000n);
  assert.equal(trailing.orderDiscountMinor, 200n);
  assert.equal(trailing.netDueMinor, 14800n);
  assert.equal(trailing.balanced, true);

  // applyRoundOffDifference adds exact unpaid difference into orderDiscount without overwriting manual payment
  const scope = new ReadScope(
    { accountId: uid(6), sessionRevision: '1', permissionRevision: '1', role: 'ADMIN', roles: ['ADMIN'] },
    'sales-roundoff',
    null,
    () => {},
  );
  const prodId = entityId('product', uid(60));
  const sgId = entityId('sizeGroup', uid(20));
  const colorId = entityId('color', uid(61));
  const fitId = entityId('fit', uid(62));
  const sizeId = entityId('size', uid(63));
  const sku: CurrentFormSku = {
    id: entityId('sku', uid(64)),
    skuCode: 'NJ2602-BLK-STD-M',
    productId: prodId,
    productCode: 'NJ2602',
    productName: '针织衫',
    colorId,
    colorName: '黑色',
    fitId,
    fitName: '标准',
    sizeId,
    sizeName: 'M',
    sizeGroupId: sgId,
    barcodeAvailability: 'UNAVAILABLE',
  };
  const fakeReader = {
    readProductSkus: async () => ({ page: 1, pageSize: 20 as const, exactTotal: 1n, items: [sku] }),
  } as any;
  const sess = new V2SalesMatrixSession(scope, fakeReader);
  const hall: CurrentSalesReferenceItem = { id: entityId('hall', uid(2)), code: 'H1', name: '杭州厅', hallId: entityId('hall', uid(2)), hallName: '杭州厅', paymentMethodId: null, paymentMethodName: null };
  const wh: CurrentSalesReferenceItem = { id: entityId('warehouse', uid(4)), code: 'W1', name: '多立方总仓', hallId: entityId('hall', uid(2)), hallName: '杭州厅', paymentMethodId: null, paymentMethodName: null };
  const cust: CurrentSalesReferenceItem = { id: entityId('customer', uid(3)), code: 'C1', name: '零售客户', hallId: entityId('hall', uid(2)), hallName: '杭州厅', paymentMethodId: null, paymentMethodName: null, isHallDefaultCustomer: true, priceTier: 'retail_price' };
  const sp: CurrentSalesReferenceItem = { id: entityId('staff', uid(5)), code: 'S1', name: '张三', hallId: entityId('hall', uid(2)), hallName: '杭州厅', paymentMethodId: null, paymentMethodName: null };
  sess.setHall(hall);
  sess.setWarehouse(wh);
  sess.setSalesperson(sp);
  await sess.applyCustomer(cust, false);
  sess.applyDefaultSettlement(m, a, sess.getSnapshot().draft);
  const added = await sess.addProductRow({
    id: prodId,
    code: 'NJ2602',
    name: '针织衫',
    sizeGroupId: sgId,
    retailPrice: '156.20',
    minimumPriceAvailability: 'UNAVAILABLE',
  });
  assert.ok(added.rowId);
  sess.replaceRowSpec(added.rowId, 'color', colorId);
  sess.replaceRowSpec(added.rowId, 'fit', fitId);
  sess.setRowSizeQuantity(added.rowId, sizeId, '1');
  sess.updateRowPricing(added.rowId, { dealPrice: '156.20', pricingRule: 'UNIT_PRICE' });
  const payKey = sess.getSnapshot().draft.settlements[0]!.key;
  sess.updateSignedSettlement(payKey, '156.00');
  assert.equal(sess.applyRoundOffDifference(20n), true);
  const after = sess.getSnapshot().draft;
  assert.equal(after.orderDiscount, '0.20');
  assert.equal(after.settlements[0]!.amount, '156.00');
  const built = sess.buildSaveProposal(null);
  assert.equal(built.ok, true);

  // Over-discount guard and blank multi-payment guard
  const blankSecondPay = computeSalesMatrixLiveSummary({
    businessType: 'SALE',
    orderDiscount: '0.00',
    rows: [sampleRow({ key: 'p1', sizeQuantities: { S: '1' }, dealPrice: '200.00' })],
    settlements: [
      { key: 's1', method: m, account: a, direction: 'RECEIVE', amount: '100.00' },
      { key: 's2', method: m, account: a, direction: 'RECEIVE', amount: '' },
    ],
  });
  assert.equal(blankSecondPay.settledMinor, null);
  assert.equal(blankSecondPay.differenceMinor, null);

  const overDiscount = computeSalesMatrixLiveSummary({
    businessType: 'SALE',
    orderDiscount: '250.00',
    rows: [sampleRow({ key: 'p1', sizeQuantities: { S: '1' }, dealPrice: '200.00' })],
    settlements: [{ key: 's1', method: m, account: a, direction: 'RECEIVE', amount: '0.00' }],
  });
  assert.equal(overDiscount.discountInvalid, true);
  assert.match(formatSalesPaymentStatusText(overDiscount), /抹零金额无效/);
  assert.equal(sess.applyRoundOffDifference(999999n), false);

  // Clearing orderDiscount to blank then entering a negative qty auto-restores '0' (no save deadlock on disabled round-off)
  sess.setHeader({ orderDiscount: '' });
  assert.equal(sess.getSnapshot().draft.orderDiscount, '');
  sess.setRowQuantity(added.rowId, '-1');
  assert.equal(sess.getSnapshot().draft.orderDiscount, '0.00');
  assert.equal(sess.getSnapshot().notice, null);

  scope.dispose();
});

test('SKU view refactor: read-only discount back-calculation, inline size change + merge, batch multi-size expansion & 1:1 draft restore', async () => {
  // 1. Read-only discount back-calculation (matches real SA-2026-12-0134 lines)
  assert.equal(formatSalesReadOnlyDiscount({ isGift: false, discountTenths: null, dealPrice: '26000', referencePrice: '86800' }), '3折');
  assert.equal(formatSalesReadOnlyDiscount({ isGift: false, discountTenths: null, dealPrice: '66000', referencePrice: '199800' }), '3.3折');
  assert.equal(formatSalesReadOnlyDiscount({ isGift: false, discountTenths: null, dealPrice: '24000', referencePrice: '79800' }), '3折');
  assert.equal(formatSalesReadOnlyDiscount({ isGift: false, discountTenths: 85, dealPrice: '17000', referencePrice: '20000' }), '8.5折');
  assert.equal(formatSalesReadOnlyDiscount({ isGift: true, discountTenths: null, dealPrice: '0', referencePrice: '20000' }), null);
  assert.equal(formatSalesReadOnlyDiscount({ isGift: false, discountTenths: null, dealPrice: '20000', referencePrice: null }), '—');

  // 2. Session SKU row editing: multi-size add -> size change -> merge -> batch add -> 1:1 restore
  const scope = new ReadScope(
    { accountId: uid(6), sessionRevision: '1', permissionRevision: '1', role: 'ADMIN', roles: ['ADMIN'] },
    'sales-sku-refactor',
    null,
    () => {},
  );
  const prodId = entityId('product', uid(70));
  const sgId = entityId('sizeGroup', uid(20));
  const colorId = entityId('color', uid(71));
  const fitId = entityId('fit', uid(72));
  const sizeM = entityId('size', uid(73));
  const sizeL = entityId('size', uid(74));
  const skuM: CurrentFormSku = {
    id: entityId('sku', uid(75)),
    skuCode: 'NJ2603-BLK-A-M',
    productId: prodId,
    productCode: 'NJ2603',
    productName: '加绒衬衫',
    colorId,
    colorName: '黑色',
    fitId,
    fitName: 'A版',
    sizeId: sizeM,
    sizeName: '170/M',
    sizeGroupId: sgId,
    barcodeAvailability: 'UNAVAILABLE',
  };
  const skuL: CurrentFormSku = {
    ...skuM,
    id: entityId('sku', uid(76)),
    skuCode: 'NJ2603-BLK-A-L',
    sizeId: sizeL,
    sizeName: '175/L',
  };
  const product: CurrentFormProduct = {
    id: prodId,
    code: 'NJ2603',
    name: '加绒衬衫',
    sizeGroupId: sgId,
    retailPrice: '868.00',
    minimumPriceAvailability: 'UNAVAILABLE',
  };
  const fakeReader = {
    readProductSkus: async () => ({ page: 1, pageSize: 20 as const, exactTotal: 2n, items: [skuM, skuL] }),
    readSavedEditSkuBatch: async () => ({
      skus: [skuM, skuL],
      products: [{ productId: prodId, state: 'ELIGIBLE', sizeGroupId: sgId }],
    }),
  } as any;

  const sess = new V2SalesMatrixSession(scope, fakeReader);
  const hall: CurrentSalesReferenceItem = { id: entityId('hall', uid(2)), code: 'H1', name: '杭州厅', hallId: entityId('hall', uid(2)), hallName: '杭州厅', paymentMethodId: null, paymentMethodName: null };
  const wh: CurrentSalesReferenceItem = { id: entityId('warehouse', uid(4)), code: 'W1', name: '多立方总仓', hallId: entityId('hall', uid(2)), hallName: '杭州厅', paymentMethodId: null, paymentMethodName: null };
  const cust: CurrentSalesReferenceItem = { id: entityId('customer', uid(3)), code: 'C1', name: '零售客户', hallId: entityId('hall', uid(2)), hallName: '杭州厅', paymentMethodId: null, paymentMethodName: null, isHallDefaultCustomer: true, priceTier: 'retail_price' };
  const sp: CurrentSalesReferenceItem = { id: entityId('staff', uid(5)), code: 'S1', name: '张三', hallId: entityId('hall', uid(2)), hallName: '杭州厅', paymentMethodId: null, paymentMethodName: null };
  sess.setHall(hall);
  sess.setWarehouse(wh);
  sess.setSalesperson(sp);
  await sess.applyCustomer(cust, false);
  sess.applyDefaultSettlement(sampleMethod(), sampleAccount(), sess.getSnapshot().draft);

  // Add row 1 (multi-size: size stays null until chosen, pendingQty defaults to '1')
  const r1 = await sess.addProductRow(product);
  assert.ok(r1.ok && r1.rowId);
  assert.equal(sess.getSnapshot().draft.rows[0]!.size, null);
  assert.equal(getSalesRowQuantity(sess.getSnapshot().draft.rows[0]!), '1');

  // Choose size M -> sizeQuantities activates automatically with '1'; set dealPrice to match batch entry
  const pickM = sess.replaceRowSpec(r1.rowId, 'size', sizeM);
  assert.equal(pickM.status, 'updated');
  assert.equal(sess.getSnapshot().draft.rows[0]!.size?.id, sizeM);
  assert.equal(sess.getSnapshot().draft.rows[0]!.sizeQuantities[sizeM], '1');
  sess.updateRowPricing(r1.rowId, { dealPrice: '868.00', pricingRule: 'UNIT_PRICE' });

  // Batch add M (qty 2, same price -> merges into row 1 -> qty 3) and L (qty 4 -> appends row 2)
  const batchRes = sess.addBatchSkuEntries([
    {
      product,
      skus: [skuM, skuL],
      color: { id: colorId, name: '黑色' },
      fit: { id: fitId, name: 'A版' },
      size: { id: sizeM, name: '170/M' },
      quantity: '2',
      pricingRule: 'UNIT_PRICE',
      dealPrice: '868.00',
      discount: '',
      isGift: false,
      zeroConfirmed: false,
    },
    {
      product,
      skus: [skuM, skuL],
      color: { id: colorId, name: '黑色' },
      fit: { id: fitId, name: 'A版' },
      size: { id: sizeL, name: '175/L' },
      quantity: '4',
      pricingRule: 'UNIT_PRICE',
      dealPrice: '868.00',
      discount: '',
      isGift: false,
      zeroConfirmed: false,
    },
  ]);
  assert.equal(batchRes.ok, true);
  assert.equal(batchRes.addedCount, 1);
  assert.equal(batchRes.mergedCount, 1);
  assert.equal(sess.getSnapshot().draft.rows.length, 2);
  assert.equal(sess.getSnapshot().draft.rows[0]!.sizeQuantities[sizeM], '3');
  assert.equal(sess.getSnapshot().draft.rows[1]!.sizeQuantities[sizeL], '4');

  // Changing row 2 size from L -> M triggers duplicate merge prompt, then forceMerge sums 3 + 4 = 7
  const row2Id = sess.getSnapshot().draft.rows[1]!.id;
  const conflict = sess.replaceRowSpec(row2Id, 'size', sizeM, false);
  assert.equal(conflict.status, 'needs-merge');
  assert.equal(conflict.movingQuantity, '4');
  const merged = sess.replaceRowSpec(row2Id, 'size', sizeM, true);
  assert.equal(merged.status, 'updated');
  assert.equal(sess.getSnapshot().draft.rows.length, 1);
  assert.equal(sess.getSnapshot().draft.rows[0]!.sizeQuantities[sizeM], '7');

  // Entering negative qty on SALE clears non-zero orderDiscount automatically
  sess.setHeader({ orderDiscount: '10.00' });
  assert.equal(sess.getSnapshot().draft.orderDiscount, '10.00');
  sess.setRowQuantity(sess.getSnapshot().draft.rows[0]!.id, '-2');
  assert.equal(sess.getSnapshot().draft.orderDiscount, '0.00');

  // initializeFromDetail restores two sizes of same style as 2 independent SKU rows preserving lineNo order
  const base = sampleDetail();
  const l1 = { ...base.document.lines[0]!, id: entityId('salesLine', uid(81)), lineNo: 1, skuId: skuL.id, quantity: '1' };
  const l2 = { ...base.document.lines[0]!, id: entityId('salesLine', uid(82)), lineNo: 2, skuId: skuM.id, quantity: '2' };
  const restoredOk = await sess.initializeFromDetail(
    sampleDetail({ document: { ...base.document, lines: [l1, l2] } }),
    scope.signal,
  );
  assert.equal(restoredOk, true);
  assert.equal(sess.getSnapshot().draft.rows.length, 2);
  assert.equal(sess.getSnapshot().draft.rows[0]!.size?.id, sizeL);
  assert.equal(sess.getSnapshot().draft.rows[1]!.size?.id, sizeM);

  // 200-line batch limit preserves exact partial/full notice without being overwritten
  const bulk = Array.from({ length: 199 }, (_, i) => ({
    product,
    skus: [skuM, skuL],
    color: { id: colorId, name: '黑色' },
    fit: { id: fitId, name: 'A版' },
    size: { id: entityId('size', uid(500 + i)), name: `S${i}` },
    quantity: '1',
    pricingRule: 'UNIT_PRICE' as const,
    dealPrice: '868.00',
    discount: '',
    isGift: false,
    zeroConfirmed: false,
  }));
  const partialCap = sess.addBatchSkuEntries(bulk);
  assert.equal(partialCap.ok, true);
  assert.equal(sess.getSnapshot().draft.rows.length, 200);
  assert.match(sess.getSnapshot().notice ?? '', /200 行上限/);
  const fullCap = sess.addBatchSkuEntries([{
    product,
    skus: [skuM, skuL],
    color: { id: colorId, name: '黑色' },
    fit: { id: fitId, name: 'A版' },
    size: { id: entityId('size', uid(999)), name: 'S999' },
    quantity: '1',
    pricingRule: 'UNIT_PRICE',
    dealPrice: '868.00',
    discount: '',
    isGift: false,
    zeroConfirmed: false,
  }]);
  assert.equal(fullCap.ok, false);
  assert.match(fullCap.message ?? '', /200 行上限/);

  // Hall ordering: current hall pinned -> Zhejiang -> Hangzhou -> 多立方 -> other cities, with city meta
  const orderedHalls = buildSalesHallChoices([
    { id: 'hf', name: '合肥政务银泰ST' },
    { id: 'yw', name: '义乌银泰ST' },
    { id: 'dq', name: '丁桥店XM' },
    { id: 'dlf', name: '杭州多立方' },
    { id: 'nh', name: '宁海大厦ST' },
  ], 'yw');
  assert.deepEqual(
    orderedHalls.map(h => ({ id: h.value, meta: h.meta, badge: h.badge })),
    [
      { id: 'yw', meta: '金华', badge: '本厅' },
      { id: 'dlf', meta: '杭州', badge: undefined },
      { id: 'dq', meta: '杭州', badge: undefined },
      { id: 'nh', meta: '宁波', badge: undefined },
      { id: 'hf', meta: '合肥', badge: undefined },
    ],
  );

  // Explicit credit sale toggle & 0-net wholesale gift sale compiles cleanly with empty settlements
  sess.setExplicitCreditSale(true);
  assert.equal(sess.getSnapshot().draft.settlements.length, 1);
  assert.equal(sess.getSnapshot().draft.settlements[0]!.amount, '0');
  sess.setExplicitCreditSale(false);
  assert.equal(sess.getSnapshot().draft.settlements.length, 0);

  // Wholesale 0-net gift sale with empty settlements must pass buildSaveProposal
  const wsCust: CurrentSalesReferenceItem = { ...cust, id: entityId('customer', uid(333)), name: '批发客户A', isHallDefaultCustomer: false, priceTier: 'wholesale5_price' };
  const giftSess = new V2SalesMatrixSession(scope, {
    ...fakeReader,
    readProducts: async () => ({ page: 1, pageSize: 20 as const, exactTotal: 1n, items: [product] }),
  } as any);
  giftSess.setHall(hall);
  giftSess.setWarehouse(wh);
  giftSess.setSalesperson(sp);
  await giftSess.applyCustomer(wsCust, false);
  const gRow = await giftSess.addProductRow(product);
  assert.ok(gRow.ok && gRow.rowId);
  giftSess.replaceRowSpec(gRow.rowId, 'size', sizeM);
  giftSess.updateRowPricing(gRow.rowId, { isGift: true });
  const giftProposal = giftSess.buildSaveProposal(null);
  assert.equal(giftProposal.ok, true);
  assert.equal(giftSess.getSnapshot().customerRefreshing, false);

  const catSummary = salesDraftCategories([
    { quantity: '2', isGift: false, product: { id: prodId, category: { id: entityId('category', uid(90)), label: '毛衫' } } },
    { quantity: '1', isGift: true, product: { id: prodId, category: { id: entityId('category', uid(90)), label: '毛衫' } } },
  ]);
  assert.equal(catSummary?.items.length, 1);
  assert.equal(catSummary?.items[0]!.categoryName, '毛衫');
  assert.equal(catSummary?.items[0]!.value, '2');

  // Inline multi-select spec split (color / fit / size) spawns sibling rows right underneath
  const colorWhite = entityId('color', uid(79));
  const fitB = entityId('fit', uid(80));
  const skuWhiteM: CurrentFormSku = { ...skuM, id: entityId('sku', uid(85)), skuCode: 'NJ2603-WHT-A-M', colorId: colorWhite, colorName: '白色' };
  const skuBlackBM: CurrentFormSku = { ...skuM, id: entityId('sku', uid(86)), skuCode: 'NJ2603-BLK-B-M', fitId: fitB, fitName: 'B版' };
  const multiSess = new V2SalesMatrixSession(scope, {
    readProductSkus: async () => ({ page: 1, pageSize: 20 as const, exactTotal: 4n, items: [skuM, skuL, skuWhiteM, skuBlackBM] }),
  } as any);
  multiSess.setHall(hall);
  multiSess.setWarehouse(wh);
  multiSess.setSalesperson(sp);
  await multiSess.applyCustomer(cust, false);
  const mRow = await multiSess.addProductRow(product);
  assert.ok(mRow.ok && mRow.rowId);

  // Split by 2 colors -> creates 2 rows (黑色 & 白色)
  const colorSplit = multiSess.replaceRowSpecsMultiple(mRow.rowId, 'color', [colorId, colorWhite]);
  assert.equal(colorSplit.status, 'updated');
  assert.equal(multiSess.getSnapshot().draft.rows.length, 2);
  assert.equal(multiSess.getSnapshot().draft.rows[0]!.color?.id, colorId);
  assert.equal(multiSess.getSnapshot().draft.rows[1]!.color?.id, colorWhite);
  assert.equal(multiSess.getSnapshot().draft.rows[1]!.size?.id, sizeM); // 白色 only has 1 size M -> auto-filled

  // Split row 0 (黑色) by 2 fits -> expands into 3 rows total (黑色A版, 黑色B版, 白色A版M)
  const fitSplit = multiSess.replaceRowSpecsMultiple(multiSess.getSnapshot().draft.rows[0]!.id, 'fit', [fitId, fitB]);
  assert.equal(fitSplit.status, 'updated');
  assert.equal(multiSess.getSnapshot().draft.rows.length, 3);
  assert.equal(multiSess.getSnapshot().draft.rows[0]!.fit?.id, fitId);
  assert.equal(multiSess.getSnapshot().draft.rows[1]!.fit?.id, fitB);

  // Split row 0 (黑色A版) by 2 sizes (M, L) -> expands into 4 rows total with qty '1' each
  const sizeSplit = multiSess.replaceRowSpecsMultiple(multiSess.getSnapshot().draft.rows[0]!.id, 'size', [sizeM, sizeL]);
  assert.equal(sizeSplit.status, 'updated');
  assert.equal(multiSess.getSnapshot().draft.rows.length, 4);
  assert.equal(multiSess.getSnapshot().draft.rows[0]!.size?.id, sizeM);
  assert.equal(multiSess.getSnapshot().draft.rows[0]!.sizeQuantities[sizeM], '1');
  assert.equal(multiSess.getSnapshot().draft.rows[1]!.size?.id, sizeL);
  assert.equal(multiSess.getSnapshot().draft.rows[1]!.sizeQuantities[sizeL], '1');

  // Splitting a NEG empty-qty row spawns '-1' rows and clears non-zero orderDiscount
  const negRowId = multiSess.getSnapshot().draft.rows[1]!.id;
  multiSess.setRowQuantity(negRowId, '-1');
  multiSess.setRowQuantity(negRowId, ''); // clears qty while retaining direction === 'NEG'
  multiSess.setHeader({ orderDiscount: '10.00' });
  assert.equal(multiSess.getSnapshot().draft.orderDiscount, '10.00');
  const negSplit = multiSess.replaceRowSpecsMultiple(negRowId, 'size', [sizeM, sizeL]);
  assert.equal(negSplit.status, 'updated');
  assert.equal(multiSess.getSnapshot().draft.orderDiscount, '0.00');
  assert.match(multiSess.getSnapshot().notice ?? '', /整单优惠/);

  // Saved historical/disabled spec not present in row.skus is preserved when multi-selecting alongside a valid spec
  const legacySizeId = entityId('size', uid(89));
  const legacySkuId = entityId('sku', uid(84));
  const legacySku: CurrentFormSku = { ...skuM, id: legacySkuId, skuCode: 'NJ2603-BLK-A-OLD', sizeId: legacySizeId, sizeName: '历史停用码' };
  const savedSess = new V2SalesMatrixSession(scope, {
    readSavedEditSkuBatch: async () => ({
      skus: [legacySku],
      products: [{ productId: prodId, state: 'ELIGIBLE', sizeGroupId: sgId }],
    }),
    readProductSkus: async () => ({ page: 1, pageSize: 20 as const, exactTotal: 3n, items: [skuM, skuL, skuWhiteM] }),
    readProducts: async () => ({ page: 1, pageSize: 20 as const, exactTotal: 1n, items: [product] }),
  } as any);
  const hydratedOk = await savedSess.initializeFromDetail({
    document: {
      header: {
        id: entityId('sales', uid(88)),
        documentNo: 'SA-2026-12-9001',
        businessDate: '2026-12-14',
        businessType: 'SALE',
        status: 'DRAFT',
        version: 1,
        hallId: hall.id,
        salespersonId: sp.id,
        customerId: cust.id,
        warehouseId: wh.id,
        orderDiscount: '0',
        note: '',
        historicalSaleOrigin: null,
      },
      lines: [{
        id: entityId('salesLine', uid(87)),
        lineNo: 1,
        skuId: legacySkuId,
        quantity: '2',
        pricingRule: 'UNIT_PRICE',
        dealPrice: '86800',
        referencePrice: '86800',
        discountTenths: null,
        isGift: false,
        zeroConfirmed: false,
      }],
      settlements: [],
    },
    settlementNames: [],
    referenceNames: {
      hallName: hall.name,
      salespersonName: sp.name,
      customerName: cust.name,
      warehouseName: wh.name,
    },
    customerPricing: {
      priceTier: 'retail_price',
      creditLimit: null,
      balance: '0',
      isHallDefaultCustomer: true,
    },
  } as any, scope.signal);
  assert.equal(hydratedOk, true);
  const savedRowId = savedSess.getSnapshot().draft.rows[0]!.id;
  // Splitting by color while keeping original color preserves historical size & sourceLineBySize on original row
  const legacyColorSplit = savedSess.replaceRowSpecsMultiple(savedRowId, 'color', [colorId, colorWhite]);
  assert.equal(legacyColorSplit.status, 'updated');
  assert.equal(savedSess.getSnapshot().draft.rows.length, 2);
  assert.equal(savedSess.getSnapshot().draft.rows[0]!.size?.id, legacySizeId);
  assert.ok(savedSess.getSnapshot().draft.rows[0]!.sourceLineBySize[legacySizeId]);
  assert.equal(savedSess.getSnapshot().draft.rows[1]!.color?.id, colorWhite);
  assert.equal(savedSess.getSnapshot().draft.rows[1]!.size?.id, sizeM);

  // Splitting by size also preserves historical size alongside a newly selected valid size
  const legacySplit = savedSess.replaceRowSpecsMultiple(savedSess.getSnapshot().draft.rows[0]!.id, 'size', [legacySizeId, sizeM]);
  assert.equal(legacySplit.status, 'updated');
  assert.equal(savedSess.getSnapshot().draft.rows.length, 3);
  assert.equal(savedSess.getSnapshot().draft.rows[0]!.size?.id, legacySizeId);
  assert.equal(savedSess.getSnapshot().draft.rows[0]!.size?.name, '历史停用码');
  assert.equal(savedSess.getSnapshot().draft.rows[1]!.size?.id, sizeM);

  scope.dispose();
});

test('auto-vs-manual header linkage: hall/customer/settlement cascade without overwriting manual choices', async () => {
  const scope = new ReadScope(
    { accountId: uid(91), sessionRevision: '1', permissionRevision: '1', role: 'ADMIN', roles: ['ADMIN'] },
    'sales-linkage',
    null,
    () => {},
  );
  const hallAId = entityId('hall', uid(92));
  const hallBId = entityId('hall', uid(93));
  const hallA: CurrentSalesReferenceItem = { id: hallAId, code: 'HA', name: '金华之心AMJ', hallId: hallAId, hallName: '金华之心AMJ', paymentMethodId: null, paymentMethodName: null };
  const hallB: CurrentSalesReferenceItem = { id: hallBId, code: 'HB', name: '宁海大厦ST', hallId: hallBId, hallName: '宁海大厦ST', paymentMethodId: null, paymentMethodName: null };
  const custA: CurrentSalesReferenceItem = { id: entityId('customer', uid(94)), code: 'CA', name: '金华之心AMJ零售客户', hallId: hallAId, hallName: '金华之心AMJ', paymentMethodId: null, paymentMethodName: null, isHallDefaultCustomer: true, priceTier: 'retail_price' };
  const custB: CurrentSalesReferenceItem = { id: entityId('customer', uid(95)), code: 'CB', name: '宁海大厦ST零售客户', hallId: hallBId, hallName: '宁海大厦ST', paymentMethodId: null, paymentMethodName: null, isHallDefaultCustomer: true, priceTier: 'retail_price' };
  const wholesaleCust: CurrentSalesReferenceItem = { id: entityId('customer', uid(96)), code: 'CW', name: '方钱江 诸暨', hallId: null, hallName: null, paymentMethodId: null, paymentMethodName: null, isHallDefaultCustomer: false, priceTier: 'wholesale5_price', balance: '12500.00', creditLimit: '50000.00' };
  const pmAId = entityId('paymentMethod', uid(97));
  const pmA: CurrentSalesReferenceItem = { id: pmAId, code: 'PMA', name: '商场收银台', hallId: hallAId, hallName: '金华之心AMJ', paymentMethodId: null, paymentMethodName: null };
  const acctA: CurrentSalesReferenceItem = { id: entityId('paymentAccount', uid(98)), code: 'AA', name: '金华之心收银台', hallId: hallAId, hallName: '金华之心AMJ', paymentMethodId: pmAId, paymentMethodName: '商场收银台' };
  const acctB: CurrentSalesReferenceItem = { id: entityId('paymentAccount', uid(99)), code: 'AB', name: '宁海大厦收银台', hallId: hallBId, hallName: '宁海大厦ST', paymentMethodId: pmAId, paymentMethodName: '商场收银台' };

  const sess = new V2SalesMatrixSession(scope, {
    readProductSkus: async () => ({ page: 1, pageSize: 20 as const, exactTotal: 0n, items: [] }),
    readProducts: async () => ({ page: 1, pageSize: 20 as const, exactTotal: 0n, items: [] }),
  } as any);

  // 1. Fresh create allows auto hall, customer, and settlement; round-off defaults to '0' and is required on SALE
  assert.equal(sess.getSnapshot().draft.orderDiscount, '0.00');
  sess.setHeader({ orderDiscount: '' });
  const missingDisc = sess.buildSaveProposal(null);
  assert.equal(missingDisc.ok, false);
  assert.ok(!missingDisc.ok && missingDisc.errors.some(e => e.includes('请填写抹零')));
  sess.setHeader({ orderDiscount: '0.00' });
  assert.equal(sess.canAutoUpdateHall(), true);
  assert.equal(sess.canAutoUpdateCustomer(), true);
  assert.equal(sess.canAutoUpdateSettlement(), true);

  // 2. Auto-filled hall (e.g. from salesperson) remains auto-updatable until manually set
  sess.setHall(hallA, { auto: true });
  assert.equal(sess.canAutoUpdateHall(), true);
  await sess.applyCustomer(custA, false, { auto: true });
  assert.equal(sess.isAutoCustomer(custA.id), true);
  assert.equal(sess.canAutoUpdateCustomer(), true);
  assert.equal(sess.applyAutoSettlement(pmA, acctA), true);
  assert.equal(sess.getSnapshot().draft.settlements[0]!.account?.id, acctA.id);
  assert.equal(sess.canAutoUpdateSettlement(), true);

  // 3. Manually switching hall locks hall as manual, while still allowing auto retail customer & auto settlement to track new hall
  sess.setHall(hallB);
  assert.equal(sess.canAutoUpdateHall(), false);
  assert.equal(sess.canAutoUpdateCustomer(), true);
  await sess.applyCustomer(custB, false, { auto: true });
  assert.equal(sess.getSnapshot().draft.customer?.id, custB.id);
  assert.equal(sess.applyAutoSettlement(pmA, acctB), true);
  assert.equal(sess.getSnapshot().draft.settlements[0]!.account?.id, acctB.id);

  // 4. Manually picking a wholesale customer locks customer, prunes untouched retail auto settlement, and blocks retail auto-fill
  await sess.applyCustomer(wholesaleCust, false);
  assert.equal(sess.canAutoUpdateCustomer(), false);
  assert.equal(sess.getSnapshot().draft.settlements.length, 0);
  assert.equal(sess.applyAutoSettlement(pmA, acctB), false);

  // 5. Toggling explicit credit sale on wholesale turns explicitCreditSale on & off reliably; manual '0' does not force bar collapse
  sess.updateSignedSettlement(null, '0');
  assert.equal(sess.getSnapshot().explicitCreditSale, false);
  sess.setExplicitCreditSale(true);
  assert.equal(sess.getSnapshot().explicitCreditSale, true);
  assert.equal(sess.getSnapshot().draft.settlements.length, 1);
  assert.equal(sess.getSnapshot().draft.settlements[0]!.amount, '0');
  sess.setExplicitCreditSale(false);
  assert.equal(sess.getSnapshot().explicitCreditSale, false);
  assert.equal(sess.getSnapshot().draft.settlements.length, 0);
  sess.setExplicitCreditSale(true);
  assert.equal(sess.getSnapshot().explicitCreditSale, true);
  await sess.applyCustomer(custB, false);
  assert.equal(sess.getSnapshot().explicitCreditSale, false);
  assert.equal(sess.getSnapshot().draft.settlements.length, 0);
  assert.equal(sess.canAutoUpdateSettlement(), true);
  assert.equal(sess.applyAutoSettlement(pmA, acctB), true);
  assert.equal(sess.getSnapshot().draft.settlements[0]!.account?.id, acctB.id);

  // 6. Manually editing settlement amount prevents subsequent auto-replacement
  sess.updateSignedSettlement(sess.getSnapshot().draft.settlements[0]!.key, '200.00');
  assert.equal(sess.canAutoUpdateSettlement(), false);
  assert.equal(sess.applyAutoSettlement(pmA, acctA), false);
  assert.equal(sess.getSnapshot().draft.settlements[0]!.account?.id, acctB.id);

  // 7. RETURN mode: clearing payment method on an empty-amount row removes the orphan REFUND row cleanly
  sess.setBusinessMode('RETURN_EXCHANGE');
  assert.equal(sess.getSnapshot().draft.businessType, 'RETURN');
  sess.setSettlementMethod(null, pmA);
  assert.equal(sess.getSnapshot().draft.settlements.length, 1);
  assert.equal(sess.getSnapshot().draft.settlements[0]!.direction, 'REFUND');
  sess.setSettlementMethod(sess.getSnapshot().draft.settlements[0]!.key, null);
  assert.equal(sess.getSnapshot().draft.settlements.length, 0);

  // 8. applyDefaultSettlement respects RETURN businessType direction
  const retSess = new V2SalesMatrixSession(scope, {
    readProductSkus: async () => ({ page: 1, pageSize: 20 as const, exactTotal: 0n, items: [] }),
    readProducts: async () => ({ page: 1, pageSize: 20 as const, exactTotal: 0n, items: [] }),
  } as any);
  retSess.setBusinessMode('RETURN_EXCHANGE');
  assert.equal(retSess.applyDefaultSettlement(pmA, acctA, retSess.getSnapshot().draft), true);
  assert.equal(retSess.getSnapshot().draft.settlements[0]!.direction, 'REFUND');
  assert.equal(retSess.getSnapshot().draft.settlements[0]!.amount, '');

  scope.dispose();
});

test('Step 2 regressions: atomic addProductRow, uncreated sizeGroup size, and retail->wholesale history auto-fill', async () => {
  const scope = new ReadScope(
    { accountId: uid(120), sessionRevision: '1', permissionRevision: '1', role: 'ADMIN', roles: ['ADMIN'] },
    'sales-step2-regressions',
    null,
    () => {},
  );
  const hallId = entityId('hall', uid(121));
  const whId = entityId('warehouse', uid(122));
  const prodId = entityId('product', uid(123));
  const sgId = entityId('sizeGroup', uid(124));
  const colorId = entityId('color', uid(125));
  const fitId = entityId('fit', uid(126));
  const sizeM = entityId('size', uid(127));
  const sizeXL = entityId('size', uid(128));
  const skuM: CurrentFormSku = {
    id: entityId('sku', uid(129)),
    skuCode: 'P123-BLK-A-M',
    productId: prodId,
    productCode: 'P123',
    productName: '毛衫',
    colorId,
    colorName: '黑色',
    fitId,
    fitName: 'A版',
    sizeId: sizeM,
    sizeName: 'M',
    sizeGroupId: sgId,
    barcodeAvailability: 'UNAVAILABLE',
  };
  const retailCust: CurrentSalesReferenceItem = { id: entityId('customer', uid(130)), code: 'CR', name: '门店零售', hallId, hallName: '杭州厅', paymentMethodId: null, paymentMethodName: null, isHallDefaultCustomer: true, priceTier: 'retail_price' };
  const wsCustRetailTier: CurrentSalesReferenceItem = { id: entityId('customer', uid(131)), code: 'CW', name: '范玉华', hallId: null, hallName: null, paymentMethodId: null, paymentMethodName: null, isHallDefaultCustomer: false, priceTier: 'retail_price' };
  const prodBase: CurrentFormProduct = { id: prodId, code: 'P123', name: '毛衫', sizeGroupId: sgId, retailPrice: '898.00', minimumPriceAvailability: 'UNAVAILABLE' };

  let sawLoadingPhase = false;
  const sess = new V2SalesMatrixSession(scope, {
    readProductSkus: async () => ({ page: 1, pageSize: 20 as const, exactTotal: 1n, items: [skuM] }),
    readProducts: async () => ({
      page: 1,
      pageSize: 20 as const,
      exactTotal: 1n,
      items: [{ ...prodBase, lastDealPrice: '320.00', lastDealDate: '2026-11-20' }],
    }),
  } as any);
  sess.subscribe(() => {
    if (sess.getSnapshot().draft.rows.some(r => r.phase === 'loading')) sawLoadingPhase = true;
  });

  sess.setHall({ id: hallId, code: null, name: '杭州厅', hallId, hallName: '杭州厅', paymentMethodId: null, paymentMethodName: null });
  sess.setWarehouse({ id: whId, code: null, name: '杭州厅仓', hallId, hallName: '杭州厅', paymentMethodId: null, paymentMethodName: null });
  await sess.applyCustomer(retailCust, false);

  const added = await sess.addProductRow(prodBase);
  assert.equal(added.ok, true);
  assert.equal(sawLoadingPhase, false);
  assert.equal(sess.getSnapshot().draft.rows[0]!.phase, 'ready');
  assert.equal(sess.getSnapshot().draft.rows[0]!.color?.name, '黑色');

  const sizeRes = sess.replaceRowSpecsMultiple(added.rowId!, 'size', [sizeXL], [{ id: sizeXL, name: 'XL' }]);
  assert.equal(sizeRes.status, 'updated');
  assert.equal(sess.getSnapshot().draft.rows[0]!.size?.id, sizeXL);

  assert.equal(sess.getSnapshot().draft.rows[0]!.dealPrice, '');
  await sess.applyCustomer(wsCustRetailTier, false);
  assert.equal(sess.getSnapshot().draft.rows[0]!.dealPrice, '320.00');
  assert.equal(sess.getSnapshot().draft.rows[0]!.product.lastDealDate, '2026-11-20');

  scope.dispose();
});

test('sales list customer scope locks salesperson to own-hall lookup and routes finance to list references', () => {
  assert.deepEqual(resolveSalesListCustomerScope('SALESPERSON', []), { hallId: null, useListReferences: false });
  assert.deepEqual(resolveSalesListCustomerScope('SALESPERSON', [entityId('hall', uid(1))]), { hallId: null, useListReferences: false });
  assert.deepEqual(resolveSalesListCustomerScope('FINANCE', [entityId('hall', uid(1))]), { hallId: null, useListReferences: true });
  assert.deepEqual(resolveSalesListCustomerScope('ADMIN', []), { hallId: null, useListReferences: false });
  assert.deepEqual(resolveSalesListCustomerScope('ADMIN', [entityId('hall', uid(1))]), { hallId: entityId('hall', uid(1)), useListReferences: false });
  assert.deepEqual(resolveSalesListCustomerScope('WAREHOUSE', [entityId('hall', uid(1)), entityId('hall', uid(2))]), { hallId: null, useListReferences: false });
});

test('wholesale price Trigger disables clickToClose so focus+click opens on first click', () => {
  const src = fs.readFileSync(path.resolve(import.meta.dirname, '../src/v2/pages/sales/SalesPriceInputV2.tsx'), 'utf8');
  assert.match(src, /<Trigger[\s\S]*clickToClose=\{false\}/);
  assert.ok(src.includes('interactingPopupRef') && src.includes('clickOutsideToClose'), 'SalesPriceInputV2 must protect scrollbar/menu interaction from premature blur close');
});

test('formatSalesTableMoney formats thousand-grouped 2-decimal amounts without yen symbol', () => {
  assert.equal(formatSalesTableMoney(175800n), '1,758.00');
  assert.equal(formatSalesTableMoney('-19900'), '-199.00');
  assert.equal(formatSalesTableMoney(0n), '0.00');
  assert.equal(formatSalesTableMoney('123456789'), '1,234,567.89');
});

test('sales V2 audit guardrails: read-only historical date, controlled inline scan reset, category cell unclipped, scan pane polish, table money & footer color, focus restore', () => {
  const dir = path.resolve(import.meta.dirname, '../src/v2/pages/sales');
  const readSrc = fs.readFileSync(path.join(dir, 'SalesReadBodyV2.tsx'), 'utf8');
  const editSrc = fs.readFileSync(path.join(dir, 'SalesEditableBodyV2.tsx'), 'utf8');
  const scanSrc = fs.readFileSync(path.join(dir, 'SalesScanPaneV2.tsx'), 'utf8');
  const listSrc = fs.readFileSync(path.join(dir, 'SalesListV2.tsx'), 'utf8');
  const pageSrc = fs.readFileSync(path.join(dir, 'SalesPageV2.tsx'), 'utf8');
  const cssSrc = fs.readFileSync(path.join(dir, 'sales.css'), 'utf8');

  assert.ok(!readSrc.includes('UiDatePicker') && !readSrc.includes('onBusinessDateChange'), 'SalesReadBodyV2 preservingMode must keep businessDate strictly read-only');
  assert.ok(editSrc.includes('entryPickerResetKey') && editSrc.includes('inlineScanBusyRef') && editSrc.includes('inlineScanError'), 'SalesEditableBodyV2 must use controlled reset, re-entrancy lock, and error feedback for inline scan');
  assert.ok(!editSrc.includes("entryInputRef.current.value = ''"), 'SalesEditableBodyV2 must not mutate controlled UiProductPicker DOM .value directly');
  assert.ok(listSrc.includes('allowDisabledSelection={false}') && editSrc.includes('allowDisabledSelection={false}'), 'allowDisabledSelection must stay false');
  assert.ok(listSrc.includes('sales-items-col') && cssSrc.includes(':not(.sales-items-col)'), 'sales list category column must be exempt from 156px overflow truncation');
  assert.ok(listSrc.includes('formatSalesTableMoney(row.netDue)') && readSrc.includes('formatSalesTableMoney(line.dealPrice)'), 'sales table money columns must use thousand-grouped 2-decimal format without yen');
  assert.match(cssSrc, /\.sales-footer-metric\.is-net strong\s*\{[^}]*color:\s*var\(--nj-color-text\)/, 'sales footer positive net amount must use primary text color instead of blue');
  assert.ok(scanSrc.includes('droppedCodes') && scanSrc.includes('onCompositionStart') && scanSrc.includes('onCompositionEnd') && scanSrc.includes('zeroEditing'), 'SalesScanPaneV2 must support droppedCodes, IME composition lock, and 0-blur delete+undo');
  const uiDrawerSrc = fs.readFileSync(path.resolve(dir, '../../ui/Drawer.tsx'), 'utf8');
  assert.ok(uiDrawerSrc.includes('useDrawerFocusReturn') && uiDrawerSrc.includes('target.focus({ preventScroll: true })'), 'UiDrawer must restore trigger focus on close');
});

test('saved draft split-payment auto-fills remaining balance without flipping overentry into REFUND, and unknown-method historical settlement stays manual', async () => {
  const identity = { accountId: entityId('account', uid(500)), sessionRevision: '1', permissionRevision: '1', role: 'ADMIN' as const };
  const prodId = uid(501), sgId = uid(502), skuId = uid(503), lineId = uid(504), settleId = uid(505), salesId = uid(506);
  const sku: CurrentFormSku = {
    id: entityId('sku', skuId), productId: entityId('product', prodId), productCode: 'P501', productName: '夹克',
    skuCode: 'SKU501', colorId: entityId('color', uid(507)), colorName: '黑色', fitId: entityId('fit', uid(508)), fitName: 'A',
    sizeGroupId: entityId('sizeGroup', sgId), sizeId: entityId('size', uid(509)), sizeName: '175', barcodeAvailability: 'UNAVAILABLE',
  };
  const product: CurrentFormProduct = {
    id: sku.productId, code: 'P501', name: '夹克', sizeGroupId: sku.sizeGroupId, retailPrice: '500.00', minimumPriceAvailability: 'UNAVAILABLE',
  };
  const scope = new ReadScope(identity, 'split-saved', null, () => {});
  const makeReader = () => ({
    async readSalesReferences() { return { items: [], exactTotal: 0n, page: 1, pageSize: 20 as const }; },
    async readProducts() { return { items: [product], exactTotal: 1n, page: 1, pageSize: 20 as const }; },
    async readProductSkus() { return { items: [sku], exactTotal: 1n, page: 1, pageSize: 20 as const }; },
    async readSavedEditSkuBatch() { return { skus: [sku], products: [{ productId: sku.productId, state: 'ELIGIBLE' as const, sizeGroupId: sku.sizeGroupId }] }; },
    async readSizeGroups() { return { items: [], total: 0, page: 1, pageSize: 20 as const }; },
  });
  const makeDetail = (paymentMethodId: string | null) => ({
    stockBasis: 'RUNTIME_LEDGER' as const,
    document: {
      header: {
        id: entityId('sales', salesId), number: 'XS-20261207-0001', businessType: 'SALE' as const, businessDate: '2026-12-07',
        status: 'DRAFT' as const, hallId: entityId('hall', uid(510)), customerId: entityId('customer', uid(511)),
        salespersonId: entityId('staff', uid(512)), warehouseId: entityId('warehouse', uid(513)),
        grossAmount: '100000', orderDiscount: '0', netDue: '100000', note: null, version: 1,
        createdAt: '2026-12-07T00:00:00Z', createdByAccountId: entityId('account', uid(514)), approvedAt: null, approvedByAccountId: null,
      },
      lines: [{
        id: entityId('salesLine', lineId), salesId: entityId('sales', salesId), lineNo: 1, skuId: sku.id, quantity: '2',
        referencePrice: '50000', dealPrice: '50000', pricingRule: 'UNIT_PRICE' as const, discountTenths: null,
        isGift: false, zeroConfirmed: false, lineAmount: '100000', allocatedDiscount: '0', isCurrent: true,
        snapshot: { productCode: 'P501', productName: '夹克', colorName: '黑色', fitName: 'A', sizeName: '175', barcode: null },
      }],
      settlements: [{
        id: entityId('settlement', settleId), salesId: entityId('sales', salesId), lineNo: 1,
        paymentAccountId: entityId('paymentAccount', uid(515)), paymentMethodId: paymentMethodId ? entityId('paymentMethod', paymentMethodId) : null,
        direction: 'RECEIVE' as const, amount: '80000',
      }],
    },
    referenceNames: { hallName: '一厅', customerName: '散客', salespersonName: '小张', warehouseName: '一厅仓' },
    settlementNames: [{ settlementId: entityId('settlement', settleId), accountNameSnapshot: '微信1号', currentAccountName: '微信1号', methodNameSnapshot: paymentMethodId ? '微信' : null, currentMethodName: paymentMethodId ? '微信' : null }],
  });

  const session = new V2SalesMatrixSession(scope, makeReader() as never);
  assert.equal(await session.initializeFromDetail(makeDetail(uid(516)) as never, new AbortController().signal), true);
  assert.equal(session.addSettlement(), true);
  assert.equal(session.getSnapshot().draft.settlements[1]?.amount, '200.00');
  assert.equal(session.getSnapshot().draft.settlements[1]?.direction, 'RECEIVE');
  session.updateSignedSettlement(session.getSnapshot().draft.settlements[1]!.key, '500.00');
  assert.equal(session.addSettlement(), true);
  assert.equal(session.getSnapshot().draft.settlements[2]?.amount, '');
  assert.equal(session.getSnapshot().draft.settlements[2]?.direction, 'RECEIVE');
  session.dispose();

  const histScope = new ReadScope(identity, 'hist-saved', null, () => {});
  const histSession = new V2SalesMatrixSession(histScope, makeReader() as never);
  assert.equal(await histSession.initializeFromDetail(makeDetail(null) as never, new AbortController().signal), true);
  histSession.setHeader({ orderDiscount: '100.00' });
  assert.equal(histSession.getSnapshot().draft.settlements[0]?.amount, '800.00');
  histSession.dispose();
});

test('negative unit price input: accepted on return/negative-qty sales rows, rejected with clear hint on positive-qty rows, and normalized to positive dealPrice on save', async () => {
  assert.equal(parseSalesUnitPriceToMinor('-759', true), 75900n);
  assert.equal(parseSalesUnitPriceToMinor('-759.25', true), 75925n);
  assert.equal(parseSalesUnitPriceToMinor('-759.', true, true), 75900n);
  assert.equal(parseSalesUnitPriceToMinor('-759.', true, false), null);
  assert.equal(parseSalesUnitPriceToMinor('-', true, true), null);
  assert.equal(parseSalesUnitPriceToMinor('--759', true, true), null);
  assert.equal(parseSalesUnitPriceToMinor('-0', true), 0n);
  assert.equal(parseSalesUnitPriceToMinor('-759', false), null);

  // Exact mixed sale/exchange scenario: 1x359 + 1x1079 + (-1)x(-759) = 679.00
  const row1 = sampleRow({ key: 'jeans', product: { code: '963KZ5589181', name: '牛仔裤', retailPrice: '798.00', customerPrice: null, minimumPrice: null }, sizeQuantities: { '34': '1' }, dealPrice: '359' });
  const row2 = sampleRow({ key: 'down', product: { code: '601YR5578151', name: '羽绒服', retailPrice: '2698.00', customerPrice: null, minimumPrice: null }, sizeQuantities: { XL: '1' }, dealPrice: '1079' });
  const row3 = sampleRow({ key: 'jacket', product: { code: '732JK5366135', name: '茄克', retailPrice: '1898.00', customerPrice: null, minimumPrice: null }, sizeQuantities: { XL: '-1' }, dealPrice: '-759' });

  assert.equal(isSalesRowNegativeReturn(row3), true);
  assert.equal(hasNegativeSalesDealPriceMismatch(row3), false);
  const resolved3 = resolveSalesRowPriceDisplay(row3);
  assert.equal(resolved3.dealPrice, '-759');
  assert.equal(resolved3.dealMinor, 75900n);
  assert.equal(resolved3.discount, '4');

  const live = computeSalesMatrixLiveSummary({ businessType: 'SALE', orderDiscount: '0.00', rows: [row1, row2, row3], settlements: [] });
  assert.equal(live.unpricedRowCount, 0);
  assert.equal(live.grossMinor, 67900n);
  assert.equal(live.netDueMinor, 67900n);

  // Live typing trailing decimal point on negative unit price does not flash unpriced
  const liveTypingDot = computeSalesMatrixLiveSummary({
    businessType: 'SALE',
    orderDiscount: '0.00',
    rows: [row1, row2, { ...row3, dealPrice: '-759.' }],
    settlements: [],
  });
  assert.equal(liveTypingDot.unpricedRowCount, 0);
  assert.equal(liveTypingDot.grossMinor, 67900n);

  // Bare "-" while typing stays unpriced (never treated as 0)
  const liveBareMinus = computeSalesMatrixLiveSummary({
    businessType: 'SALE',
    orderDiscount: '0.00',
    rows: [row1, row2, { ...row3, dealPrice: '-' }],
    settlements: [],
  });
  assert.equal(liveBareMinus.unpricedRowCount, 1);
  assert.equal(liveBareMinus.grossMinor, 143800n);

  // Negative -0 still requires zero-price confirmation
  assert.equal(salesRowNeedsZeroConfirmation({ ...row3, dealPrice: '-0' }), true);

  // Positive-quantity row with negative unit price must NOT silently charge +759
  const badPosRow = sampleRow({ key: 'pos-neg', sizeQuantities: { XL: '1' }, dealPrice: '-759' });
  assert.equal(isSalesRowNegativeReturn(badPosRow), false);
  assert.equal(hasNegativeSalesDealPriceMismatch(badPosRow), true);
  assert.equal(resolveSalesRowPriceDisplay(badPosRow).dealMinor, null);
  const badLive = computeSalesMatrixLiveSummary({ businessType: 'SALE', orderDiscount: '0.00', rows: [badPosRow], settlements: [] });
  assert.equal(badLive.unpricedRowCount, 1);
  assert.equal(badLive.grossMinor, 0n);

  // Pricing signature treats "-759" and "759.00" identically on NEG direction rows
  assert.equal(
    salesPricingSignature({ direction: 'NEG', isGift: false, pricingRule: 'UNIT_PRICE', dealPrice: '-759', discount: '', zeroConfirmed: false }),
    salesPricingSignature({ direction: 'NEG', isGift: false, pricingRule: 'UNIT_PRICE', dealPrice: '759.00', discount: '', zeroConfirmed: false }),
  );

  // End-to-end session compilation sends positive dealPrice ("759.00") with quantity "-1"
  const identity = { accountId: entityId('account', uid(600)), sessionRevision: '1', permissionRevision: '1', role: 'SALESPERSON' as const, hallId: entityId('hall', uid(601)) };
  const prodId = entityId('product', uid(602)), sgId = entityId('sizeGroup', uid(603)), skuId = entityId('sku', uid(604));
  const colorId = entityId('color', uid(605)), fitId = entityId('fit', uid(606)), sizeId = entityId('size', uid(607));
  const sku: CurrentFormSku = {
    id: skuId, productId: prodId, productCode: '732JK5366135', productName: '茄克', skuCode: 'SKU604',
    colorId, colorName: '哈青色', fitId, fitName: 'A版', sizeGroupId: sgId, sizeId, sizeName: '180/XL', barcodeAvailability: 'UNAVAILABLE',
  };
  const prod: CurrentFormProduct = { id: prodId, code: '732JK5366135', name: '茄克', sizeGroupId: sgId, retailPrice: '1898.00', minimumPriceAvailability: 'UNAVAILABLE' };
  const scope = new ReadScope(identity, 'neg-price-session', null, () => {});
  const sess = new V2SalesMatrixSession(scope, {
    async readProductSkus() { return { page: 1, pageSize: 20 as const, exactTotal: 1n, items: [sku] }; },
    async readProducts() { return { page: 1, pageSize: 20 as const, exactTotal: 1n, items: [prod] }; },
  } as never);
  const hall = { id: entityId('hall', uid(601)), code: null, name: '杭州厅', hallId: entityId('hall', uid(601)), hallName: '杭州厅', paymentMethodId: null, paymentMethodName: null };
  const wh = { id: entityId('warehouse', uid(608)), code: null, name: '杭州仓', hallId: entityId('hall', uid(601)), hallName: '杭州厅', paymentMethodId: null, paymentMethodName: null };
  const cust = { id: entityId('customer', uid(609)), code: null, name: '零售客户', hallId: entityId('hall', uid(601)), hallName: '杭州厅', paymentMethodId: null, paymentMethodName: null, priceTier: 'retail_price' as const };
  const staff = { id: entityId('staff', uid(610)), code: null, name: '陈选娅', hallId: entityId('hall', uid(601)), hallName: '杭州厅', paymentMethodId: null, paymentMethodName: null };
  const method = sampleMethod(uid(611), '商场收银台');
  const account = sampleAccount(uid(612), uid(611), '银泰收银台');
  sess.setHall(hall);
  sess.setWarehouse(wh);
  sess.setSalesperson(staff);
  await sess.applyCustomer(cust, false);
  sess.applyAutoSettlement(method, account);
  const added = await sess.addProductRow(prod);
  assert.equal(added.ok, true);
  const rowId = added.rowId!;
  sess.replaceRowSpecsMultiple(rowId, 'size', [sizeId], [{ id: sizeId, name: '180/XL' }]);

  // Positive qty + negative price -> inline validation catches mismatch clearly
  sess.setRowQuantity(rowId, '1');
  sess.updateRowPricing(rowId, { dealPrice: '-759', pricingRule: 'UNIT_PRICE', zeroConfirmed: false });
  const badInline = validateSalesMatrixDraftForSave(sess.getSnapshot().draft, false, getSalesRoleCapabilities(identity));
  assert.equal(badInline.ok, false);
  assert.equal(badInline.rowErrors?.[rowId]?.dealPrice, '退货请先将数量改为负数');
  const badCompiled = sess.buildSaveProposal(null);
  assert.equal(badCompiled.ok, false);
  assert.match(badCompiled.errors.join(' '), /数量为正数时单价不能为负/);

  // Flip qty to -1 -> same "-759" price immediately becomes valid and compiles to dealPrice "759.00"
  sess.setRowQuantity(rowId, '-1');
  const settleKey = sess.getSnapshot().draft.settlements[0]!.key;
  sess.updateSignedSettlement(settleKey, '-759');
  const okInline = validateSalesMatrixDraftForSave(sess.getSnapshot().draft, false, getSalesRoleCapabilities(identity));
  assert.equal(okInline.ok, true);
  const compiled = sess.buildSaveProposal(null);
  assert.equal(compiled.ok, true);
  assert.equal(compiled.proposal.lines[0]?.quantity, '-1');
  assert.equal(compiled.proposal.lines[0]?.dealPrice, '759.00');
  sess.dispose();
  scope.dispose();
});

test('sales stock cells always display current stock, distinguish shortages, and count only shortages', () => {
  const prodId = entityId('product', uid(701));
  const sgId = entityId('sizeGroup', uid(702));
  const c1 = entityId('color', uid(703));
  const f1 = entityId('fit', uid(704));
  const s1 = entityId('size', uid(705));
  const s2 = entityId('size', uid(706));
  const s3 = entityId('size', uid(707));
  const sku1 = entityId('sku', uid(711));
  const sku2 = entityId('sku', uid(712));
  const sku3 = entityId('sku', uid(713));
  const whId = entityId('warehouse', uid(720));

  const makeSku = (id: typeof sku1, sizeId: typeof s1, sizeName: string): CurrentFormSku => ({
    id, productId: prodId, productCode: 'NJ26W108', productName: '羊毛大衣', skuCode: `SKU-${sizeName}`,
    colorId: c1, colorName: '炭黑', fitId: f1, fitName: '修身', sizeGroupId: sgId, sizeId, sizeName, barcodeAvailability: 'UNAVAILABLE',
  });
  const skus = [makeSku(sku1, s1, 'L'), makeSku(sku2, s2, 'M'), makeSku(sku3, s3, 'XL')];
  const product: CurrentFormProduct = {
    id: prodId, code: 'NJ26W108', name: '羊毛大衣', sizeGroupId: sgId, retailPrice: '1680.00', minimumPrice: '880.00', minimumPriceAvailability: 'UNAVAILABLE',
  };
  const makeRow = (id: string, sizeId: typeof s1 | null, sizeName: string, qty: string) => ({
    id,
    product,
    phase: 'ready' as const,
    skus,
    color: { id: c1, name: '炭黑' },
    fit: { id: f1, name: '修身' },
    size: sizeId ? { id: sizeId, name: sizeName } : null,
    pendingQty: sizeId ? '' : qty,
    direction: qty.startsWith('-') ? 'NEG' as const : 'POS' as const,
    pricingRule: 'UNIT_PRICE' as const,
    dealPrice: '1260.00',
    discount: '',
    isGift: false,
    zeroConfirmed: false,
    sizeQuantities: sizeId ? { [sizeId]: qty } : {},
    sourceLineBySize: {},
  });

  const snap = {
    warehouseId: whId,
    allowNegativeStock: true,
    balances: { [sku1]: '14', [sku2]: '2', [sku3]: '0' },
  };

  const rows = [
    makeRow('r-ok', s1, 'L', '2'),           // sufficient stock: 14 -> 12
    makeRow('r-empty', s3, 'XL', ''),        // zero stock, qty empty -> show 0, not shortage
    makeRow('r-short-1', s2, 'M', '2'),      // combined with r-short-2: 2+1=3 > 2 -> shortage
    makeRow('r-short-2', s2, 'M', '1'),
    makeRow('r-return', s3, 'XL', '-1'),     // return on 0 stock -> adds stock, not shortage
    makeRow('r-nospec', null, '', '1'),      // spec incomplete -> omitted (renders —)
  ];

  // Salesperson: blockingOnShortage = true
  const spCells = computeSalesMatrixStockCells(rows, snap, true);
  assert.ok(spCells);
  assert.deepEqual(spCells['r-ok'], { currentStock: '14', afterStock: '12', isZeroOrNegative: false, isShortage: false, blocking: false });
  assert.deepEqual(spCells['r-empty'], { currentStock: '0', afterStock: null, isZeroOrNegative: true, isShortage: false, blocking: false });
  assert.deepEqual(spCells['r-short-1'], { currentStock: '2', afterStock: '-1', isZeroOrNegative: false, isShortage: true, blocking: true });
  assert.deepEqual(spCells['r-short-2'], { currentStock: '2', afterStock: '-1', isZeroOrNegative: false, isShortage: true, blocking: true });
  assert.deepEqual(spCells['r-return'], { currentStock: '0', afterStock: '1', isZeroOrNegative: true, isShortage: false, blocking: false });
  assert.equal(spCells['r-nospec'], undefined);
  assert.equal(countShortageStockCells(spCells), 2);

  // Admin / Warehouse: blockingOnShortage = false (soft warning, still shortage)
  const adminCells = computeSalesMatrixStockCells(rows, snap, false);
  assert.equal(adminCells?.['r-short-1']?.isShortage, true);
  assert.equal(adminCells?.['r-short-1']?.blocking, false);
  assert.equal(countShortageStockCells(adminCells), 2);

  // Read-only detail stock cells (DRAFT)
  const detail = sampleDetail();
  const detailLine = detail.document.lines[0]!;
  const detailSnap = { warehouseId: detail.document.header.warehouseId, allowNegativeStock: false, balances: { [detailLine.skuId]: '5' } };
  const okDetailCells = computeSalesDetailStockCells(detail.document.lines, detailSnap, true);
  assert.deepEqual(okDetailCells?.[detailLine.id], { currentStock: '5', afterStock: '3', isZeroOrNegative: false, isShortage: false, blocking: false });
  assert.equal(countShortageStockCells(okDetailCells), 0);

  const shortDetailSnap = { warehouseId: detail.document.header.warehouseId, allowNegativeStock: false, balances: { [detailLine.skuId]: '1' } };
  const shortDetailCells = computeSalesDetailStockCells(detail.document.lines, shortDetailSnap, true);
  assert.deepEqual(shortDetailCells?.[detailLine.id], { currentStock: '1', afterStock: '-1', isZeroOrNegative: false, isShortage: true, blocking: true });
  assert.equal(countShortageStockCells(shortDetailCells), 1);
});

test('salesperson precheck blocks post-discount 0-yuan SKU lines and checks minimum price per expanded SKU line', () => {
  // 1. Order discount pushing a positive SKU line net amount to <= 0 triggers GIFT_OR_ZERO block
  const twoRows: SalesMatrixRowLike[] = [
    sampleRow({ key: 'tiny', dealPrice: '0.01', sizeQuantities: { S: '1' } }),
    sampleRow({ key: 'big', dealPrice: '100.00', sizeQuantities: { M: '1' } }),
  ];
  assert.equal(
    detectSalespersonSpecialBlockForMatrix({ businessType: 'SALE', orderDiscount: '50.00', rows: twoRows }),
    null,
  );
  const zeroAfterDisc = detectSalespersonSpecialBlockForMatrix({ businessType: 'SALE', orderDiscount: '50.01', rows: twoRows });
  assert.equal(zeroAfterDisc?.reason, 'GIFT_OR_ZERO');
  assert.match(zeroAfterDisc?.title ?? '', /包含非赠品 0 元商品/);

  // Full order discount equals gross -> every positive SKU net amount is 0 -> blocked
  const fullDisc = detectSalespersonSpecialBlockForMatrix({
    businessType: 'SALE',
    orderDiscount: '200.00',
    rows: [sampleRow({ key: 'full', dealPrice: '200.00', sizeQuantities: { S: '1' } })],
  });
  assert.equal(fullDisc?.reason, 'GIFT_OR_ZERO');

  // Detail-level post-discount 0-yuan check aligns with matrix check
  const baseDetail = sampleDetail();
  const detailZeroAfterDisc = sampleDetail({
    document: {
      ...baseDetail.document,
      header: { ...baseDetail.document.header, orderDiscount: '40000', grossAmount: '40000', netDue: '0' },
      lines: [{ ...baseDetail.document.lines[0]!, lineAmount: '40000', allocatedDiscount: '40000' }],
    },
  });
  const detailBlock = detectSalespersonSpecialBlockForDetail(detailZeroAfterDisc);
  assert.equal(detailBlock?.reason, 'GIFT_OR_ZERO');
  assert.match(detailBlock?.title ?? '', /包含非赠品 0 元商品/);

  // 2. Mixed negative + positive sizes in the same matrix row must still check positive sizes for minimum price
  const mixedRow = sampleRow({
    key: 'mixed',
    dealPrice: '100.00',
    sizeQuantities: { S: '-1', M: '2', L: '1' }, // min is 120.00
  });
  const mixedBelow = findBelowMinimumMatrixRows([mixedRow], '0', 'SALE');
  assert.equal(mixedBelow.length, 1, 'positive sizes in mixed row must not be skipped and must deduplicate per matrix row');
  assert.equal(mixedBelow[0]!.rowKey, 'mixed');
  assert.equal(mixedBelow[0]!.dealPrice, '100.00');

  // 3. Expanded SKU-level discount allocation matches backend largest-remainder order
  // Two SKUs in row1 (100.00 each) + one SKU in row2 (100.00) with orderDiscount = 0.02:
  // Expanded SKU lines: [10000, 10000, 10000], discount = 2n -> shares = [1n, 1n, 0n]
  // So row1's S and M both drop to 99.99 (deduplicated to 1 hit for row1), while row2's L stays 100.00 (no hit!).
  const r1 = sampleRow({
    key: 'r1',
    product: { code: 'P1', name: '款1', retailPrice: '200.00', customerPrice: null, minimumPrice: '100.00' },
    dealPrice: '100.00',
    sizeQuantities: { S: '1', M: '1' },
  });
  const r2 = sampleRow({
    key: 'r2',
    product: { code: 'P2', name: '款2', retailPrice: '200.00', customerPrice: null, minimumPrice: '100.00' },
    dealPrice: '100.00',
    sizeQuantities: { L: '1' },
  });
  const skuGranularHits = findBelowMinimumMatrixRows([r1, r2], '0.02', 'SALE');
  assert.equal(skuGranularHits.length, 1);
  assert.equal(skuGranularHits[0]!.rowKey, 'r1');
  assert.equal(skuGranularHits[0]!.afterOrderDiscount, true);
  assert.equal(skuGranularHits[0]!.dealPrice, '99.99');
});

test('all roles hide minimum price display in sales orders while retaining salesperson approval restriction, stock column is neutral', () => {
  const salesCaps = getSalesRoleCapabilities({ role: 'SALESPERSON', roles: ['SALESPERSON'] });
  assert.equal(salesCaps.hideMinimumPrice, true);
  assert.equal(salesCaps.blockBelowMinimumApprove, true);

  for (const role of ['ADMIN', 'WAREHOUSE', 'FINANCE'] as const) {
    const caps = getSalesRoleCapabilities({ role, roles: [role] });
    assert.equal(caps.hideMinimumPrice, true, `${role} should also hide minimum price in sales orders`);
    assert.equal(caps.blockBelowMinimumApprove, false, `${role} retains override approval capability`);
  }

  const salesDir = path.resolve(import.meta.dirname, '../src/v2/pages/sales');
  const editableSrc = fs.readFileSync(path.join(salesDir, 'SalesEditableBodyV2.tsx'), 'utf8');
  const readSrc = fs.readFileSync(path.join(salesDir, 'SalesReadBodyV2.tsx'), 'utf8');
  const priceSrc = fs.readFileSync(path.join(salesDir, 'SalesPriceInputV2.tsx'), 'utf8');
  const modalSrc = fs.readFileSync(path.join(salesDir, 'SalesDrawerModalsV2.tsx'), 'utf8');
  const headerSrc = fs.readFileSync(path.join(salesDir, 'SalesEditableHeaderMetaV2.tsx'), 'utf8');

  assert.doesNotMatch(editableSrc, /sales-sku-ref-head">可用库存/, '可用库存表头不应再标蓝色');
  assert.doesNotMatch(readSrc, /sales-sku-ref-head">可用库存/, '只读可用库存表头不应再标蓝色');
  const stockTdBlock = priceSrc.slice(priceSrc.indexOf('export function SalesStockTd'), priceSrc.indexOf('export function SalesMinPriceTd'));
  assert.doesNotMatch(stockTdBlock, /sales-sku-ref-cell/, '可用库存单元格不应再标蓝色底');
  assert.match(editableSrc, /!p\.caps\.hideMinimumPrice[\s\S]*?最低售价/, '编辑态按 hideMinimumPrice 隐藏最低售价列');
  assert.match(readSrc, /!p\.hideMinimumPrice[\s\S]*?最低售价/, '只读态按 hideMinimumPrice 隐藏最低售价列');
  assert.match(modalSrc, /低于销售底价/, '阻断弹窗应对营业员隐藏具体底价数值');
  assert.match(headerSrc, /sales-roundoff-toggle/, '抹零应收纳为折叠入口，避免抢占收款前位置');
  assert.match(headerSrc, /sales-pay-quick-btn/, '收款行应提供一键填入应收金额按钮');
});

test('sales RETURN mode auto-normalizes positive refund amounts to REFUND and displays leading minus without getting stuck on bare minus', async () => {
  // 1. Pure helper checks for RETURN mode
  assert.deepEqual(normalizeSalesSettlementInput('500', 'RETURN'), { direction: 'REFUND', amount: '500' });
  assert.deepEqual(normalizeSalesSettlementInput('500.00', 'RETURN'), { direction: 'REFUND', amount: '500.00' });
  assert.deepEqual(normalizeSalesSettlementInput('-500', 'RETURN'), { direction: 'REFUND', amount: '500' });
  assert.deepEqual(normalizeSalesSettlementInput('+500', 'RETURN'), { direction: 'REFUND', amount: '500' });
  assert.deepEqual(normalizeSalesSettlementInput('-', 'RETURN'), { direction: 'REFUND', amount: '' });
  assert.deepEqual(normalizeSalesSettlementInput('', 'RETURN'), { direction: 'REFUND', amount: '' });
  assert.deepEqual(normalizeSalesSettlementInput('0', 'RETURN'), { direction: 'REFUND', amount: '0' });

  // Display helper: RETURN shows leading "-", skips "-0", clears bare ""
  assert.equal(formatSalesSettlementInputDisplay({ direction: 'REFUND', amount: '500', method: null, account: null }, 'RETURN'), '-500');
  assert.equal(formatSalesSettlementInputDisplay({ direction: 'REFUND', amount: '500.00', method: { id: 'm1' }, account: { id: 'a1' } }, 'RETURN'), '-500.00');
  assert.equal(formatSalesSettlementInputDisplay({ direction: 'REFUND', amount: '0.5', method: null, account: null }, 'RETURN'), '-0.5');
  assert.equal(formatSalesSettlementInputDisplay({ direction: 'REFUND', amount: '0', method: null, account: null }, 'RETURN'), '0');
  assert.equal(formatSalesSettlementInputDisplay({ direction: 'REFUND', amount: '0.00', method: null, account: null }, 'RETURN'), '0.00');
  assert.equal(formatSalesSettlementInputDisplay({ direction: 'REFUND', amount: '', method: null, account: null }, 'RETURN'), '');

  // SALE mode preserves explicit signed input behavior
  assert.deepEqual(normalizeSalesSettlementInput('500', 'SALE'), { direction: 'RECEIVE', amount: '500' });
  assert.deepEqual(normalizeSalesSettlementInput('-500', 'SALE'), { direction: 'REFUND', amount: '500' });
  assert.deepEqual(normalizeSalesSettlementInput('-', 'SALE'), { direction: 'REFUND', amount: '' });
  assert.equal(formatSalesSettlementInputDisplay({ direction: 'REFUND', amount: '', method: null, account: null }, 'SALE'), '-');
  assert.equal(formatSalesSettlementInputDisplay({ direction: 'RECEIVE', amount: '500', method: null, account: null }, 'SALE'), '500');

  // 2. End-to-end V2SalesMatrixSession in RETURN mode: typing positive "500" balances -500.00 due and compiles as REFUND 500.00
  const hallId = entityId('hall', uid(801));
  const whId = entityId('warehouse', uid(802));
  const custId = entityId('customer', uid(803));
  const pmId = entityId('paymentMethod', uid(804));
  const paId = entityId('paymentAccount', uid(805));
  const prodId = entityId('product', uid(806));
  const sgId = entityId('sizeGroup', uid(807));
  const colorId = entityId('color', uid(808));
  const fitId = entityId('fit', uid(809));
  const sizeId = entityId('size', uid(810));
  const skuId = entityId('sku', uid(811));

  const identity = { accountId: entityId('account', uid(899)), sessionRevision: '1', permissionRevision: '1', role: 'SALESPERSON' as const, roles: ['SALESPERSON' as const], hallId };
  const scope = new ReadScope(identity, 'route-return-refund', null, () => {});
  const prod: CurrentFormProduct = {
    id: prodId, code: '001CS5331173', name: '长袖衬衫', sizeGroupId: sgId,
    retailPrice: '898.00', minimumPrice: '300.00', minimumPriceAvailability: 'UNAVAILABLE',
  };
  const sku: CurrentFormSku = {
    id: skuId, productId: prodId, productCode: '001CS5331173', productName: '长袖衬衫',
    skuCode: 'SKU-170M', colorId, colorName: '绿色', fitId, fitName: 'A版', sizeGroupId: sgId, sizeId, sizeName: '170/M',
    barcodeAvailability: 'UNAVAILABLE',
  };
  const reader = {
    readProductSkus: async () => ({ page: 1, pageSize: 20 as const, exactTotal: 1n, items: [sku] }),
    readProducts: async () => ({ page: 1, pageSize: 20 as const, exactTotal: 1n, items: [prod] }),
  };
  const sess = new V2SalesMatrixSession(scope, reader as never);
  sess.setHall({ id: hallId, name: '杭州多立方', code: null, hallId, hallName: '杭州多立方', paymentMethodId: null, paymentMethodName: null });
  sess.setWarehouse({ id: whId, name: '杭州多立方总仓', code: null, hallId, hallName: '杭州多立方', paymentMethodId: null, paymentMethodName: null });
  sess.setSalesperson({ id: entityId('staff', uid(812)), name: '陈泽浩', code: null, hallId, hallName: '杭州多立方', paymentMethodId: null, paymentMethodName: null });
  await sess.applyCustomer({ id: custId, name: '零售客户', code: null, hallId, hallName: '杭州多立方', paymentMethodId: null, paymentMethodName: null, priceTier: 'retail_price' }, false);
  sess.setBusinessMode('RETURN_EXCHANGE');

  const added = await sess.addProductRow(prod);
  assert.equal(added.ok, true);
  const rowId = added.rowId!;
  sess.replaceRowSpecsMultiple(rowId, 'size', [sizeId], [{ id: sizeId, name: '170/M' }]);
  sess.updateRowPricing(rowId, { dealPrice: '500', pricingRule: 'UNIT_PRICE', zeroConfirmed: false });

  sess.setSettlementMethod(null, { id: pmId, name: '微信支付', code: null, hallId, hallName: '杭州多立方', paymentMethodId: null, paymentMethodName: null });
  const settleKey = sess.getSnapshot().draft.settlements[0]!.key;
  sess.setSettlementAccount(settleKey, { id: paId, name: '门店微信', code: null, hallId, hallName: '杭州多立方', paymentMethodId: pmId, paymentMethodName: '微信支付' });

  // Staff types positive "500" without minus sign
  sess.updateSignedSettlement(settleKey, '500');
  const afterPositive = sess.getSnapshot().draft.settlements[0]!;
  assert.equal(afterPositive.direction, 'REFUND');
  assert.equal(afterPositive.amount, '500');
  assert.equal(formatSalesSettlementInputDisplay(afterPositive, 'RETURN'), '-500');

  const money = computeSalesMatrixMoney({
    businessType: 'RETURN',
    orderDiscount: '0.00',
    rows: sess.getSnapshot().draft.rows.map(r => ({ ...r, key: r.id })),
    settlements: sess.getSnapshot().draft.settlements,
    settlementFactsMissing: false,
    preservesHistoricalSale: false,
  });
  assert.ok(money);
  assert.equal(money.netDueMinor, -50000n);
  assert.equal(money.settledMinor, -50000n);
  assert.equal(money.balanced, true);

  const compiled = sess.buildSaveProposal(null);
  assert.equal(compiled.ok, true);
  assert.equal(compiled.proposal.settlements.length, 1);
  assert.equal(compiled.proposal.settlements[0]!.direction, 'REFUND');
  assert.equal(compiled.proposal.settlements[0]!.amount, '500.00');

  // Deleting down to bare "-" clears cleanly
  sess.updateSignedSettlement(settleKey, '-');
  assert.equal(sess.getSnapshot().draft.settlements[0]!.amount, '');
  assert.equal(formatSalesSettlementInputDisplay(sess.getSnapshot().draft.settlements[0]!, 'RETURN'), '');

  sess.dispose();
  scope.dispose();
});

test('SalesDetailDrawerV2 default reference Promise.all aligns [custs, warehouses, methods] with customer, warehouse, paymentMethod', () => {
  const drawerSrc = fs.readFileSync(path.resolve(import.meta.dirname, '../src/v2/pages/sales/SalesDetailDrawerV2.tsx'), 'utf8');
  const match = drawerSrc.match(/const\s*\[\s*custs\s*,\s*warehouses\s*,\s*methods\s*\]\s*=\s*await\s+Promise\.all\(\[([\s\S]*?)\]\);/);
  assert.ok(match, 'Expected SalesDetailDrawerV2 to fetch [custs, warehouses, methods] via Promise.all');
  const kinds = [...match[1]!.matchAll(/kind:\s*'([^']+)'/g)].map(m => m[1]);
  assert.deepEqual(kinds, ['customer', 'warehouse', 'paymentMethod']);
});

import assert from 'node:assert/strict';
import test from 'node:test';
import type { CurrentFormProduct, CurrentSalesReferenceItem } from '../../../../packages/application/src/current-form-ports.ts';
import { entityId } from '../../../../packages/domain/src/values.ts';
import {
  defaultDealPriceForProduct,
  isExplicitZeroSettlementRow,
  isNonRetailCustomer,
  productReferencePrice,
  salesProposalBelowMinimumLines,
  salesProposalCreditStatus,
  salesProposalHasMixedQuantities,
  salesProposalMoney,
  salesProposalNeedsZeroConfirmation,
  salesProposalPriceDisplay,
} from './sales-proposal.ts';

const uid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

const baseProduct: CurrentFormProduct = {
  id: entityId('product', uid(1)),
  code: 'P001',
  name: '测试夹克',
  retailPrice: '199.00',
  minimumPrice: '120.00',
  minimumPriceAvailability: 'UNAVAILABLE',
};

const method: CurrentSalesReferenceItem = {
  id: entityId('paymentMethod', uid(10)),
  name: '微信',
  code: null,
  hallId: null,
  hallName: null,
  paymentMethodId: null,
  paymentMethodName: null,
};

const account: CurrentSalesReferenceItem = {
  id: entityId('paymentAccount', uid(11)),
  name: '微信收款账户',
  code: null,
  hallId: null,
  hallName: null,
  paymentMethodId: entityId('paymentMethod', uid(10)),
  paymentMethodName: method.name,
};

test('price display computes half-up pennies for discount, gift, and unit-price modes', () => {
  assert.deepEqual(
    salesProposalPriceDisplay({
      key: 'l1',
      product: baseProduct,
      quantity: '1',
      dealPrice: '',
      pricingRule: 'DISCOUNT',
      discount: '8.5',
      isGift: false,
      zeroConfirmed: false,
    }),
    { dealPrice: '169.15', discount: '8.5' },
  );
  assert.deepEqual(
    salesProposalPriceDisplay({
      key: 'l2',
      product: baseProduct,
      quantity: '1',
      dealPrice: '199.00',
      pricingRule: 'UNIT_PRICE',
      discount: '',
      isGift: true,
      zeroConfirmed: false,
    }),
    { dealPrice: '0.00', discount: '0' },
  );
  assert.equal(
    salesProposalNeedsZeroConfirmation({
      key: 'l3',
      product: baseProduct,
      quantity: '1',
      dealPrice: '0.00',
      pricingRule: 'UNIT_PRICE',
      discount: '',
      isGift: false,
      zeroConfirmed: false,
    }),
    true,
  );
});

test('salesProposalMoney ignores unused blank rows, respects explicit zero credit rows, and enforces negative-line discount rule', () => {
  const money = salesProposalMoney({
    businessType: 'SALE',
    businessDate: '2026-12-01',
    note: '',
    orderDiscount: '19.00',
    hall: null,
    customer: null,
    salesperson: null,
    warehouse: null,
    lines: [
      {
        key: 'l1',
        product: baseProduct,
        quantity: '2',
        dealPrice: '150.00',
        pricingRule: 'UNIT_PRICE',
        discount: '',
        isGift: false,
        zeroConfirmed: false,
      },
    ],
    settlements: [
      { key: 's-blank', method: null, account: null, direction: 'RECEIVE', amount: '' },
      { key: 's-paid', method, account, direction: 'RECEIVE', amount: '281.00' },
    ],
  });
  assert.deepEqual(money, {
    grossMinor: '30000',
    netDueMinor: '28100',
    orderDiscountMinor: '1900',
    settledMinor: '28100',
    differenceMinor: '0',
    balanced: true,
  });

  assert.equal(isExplicitZeroSettlementRow({ amount: '0.00' }), true);
  assert.equal(isExplicitZeroSettlementRow({ amount: '' }), false);
  assert.equal(salesProposalHasMixedQuantities([{ quantity: '2' }, { quantity: '-1' }]), true);
  assert.equal(
    salesProposalMoney({
      businessType: 'SALE',
      businessDate: '2026-12-01',
      note: '',
      orderDiscount: '10.00',
      hall: null,
      customer: null,
      salesperson: null,
      warehouse: null,
      lines: [
        { key: 'l1', product: baseProduct, quantity: '2', dealPrice: '150.00', pricingRule: 'UNIT_PRICE', discount: '', isGift: false, zeroConfirmed: false },
        { key: 'l2', product: baseProduct, quantity: '-1', dealPrice: '150.00', pricingRule: 'UNIT_PRICE', discount: '', isGift: false, zeroConfirmed: false },
      ],
      settlements: [],
    }),
    null,
  );
});

test('non-retail customer pricing, below-minimum detection, and credit status stay consistent', () => {
  const wholesaleCustomer: CurrentSalesReferenceItem = {
    id: uid(20),
    name: '批发客户甲',
    code: 'KH001',
    hallId: null,
    hallName: null,
    paymentMethodId: null,
    paymentMethodName: null,
    priceTier: 'wholesale5_price',
    isHallDefaultCustomer: false,
    balance: '3000.00',
    creditLimit: '5000.00',
  };
  assert.equal(isNonRetailCustomer(wholesaleCustomer), true);
  assert.equal(productReferencePrice({ retailPrice: null, customerPrice: '160.00' }), '160.00');
  assert.equal(
    defaultDealPriceForProduct(
      { retailPrice: '199.00', customerPrice: '150.00', lastDealPrice: '140.00' },
      wholesaleCustomer,
      false,
    ),
    '140.00',
  );
  assert.equal(
    defaultDealPriceForProduct(
      { retailPrice: '199.00', customerPrice: '150.00', lastDealPrice: '140.00' },
      wholesaleCustomer,
      true,
    ),
    '',
  );

  const below = salesProposalBelowMinimumLines(
    {
      lines: [
        {
          key: 'l1',
          sku: null,
          specification: {
            color: { id: uid(30), name: '黑色' },
            fit: { id: uid(31), name: 'A' },
            size: { id: uid(32), name: '175' },
            sizeGroup: { id: uid(33), name: '上装' },
          },
          product: baseProduct,
          quantity: '1',
          dealPrice: '100.00',
          pricingRule: 'UNIT_PRICE',
          discount: '',
          isGift: false,
          zeroConfirmed: false,
        },
      ],
    },
    { IN: [], OUT: [] },
    null,
  );
  assert.equal(below.length, 1);
  assert.equal(below[0]?.dealPrice, '100.00');
  assert.equal(below[0]?.minimumPrice, '120.00');

  const credit = salesProposalCreditStatus(
    { customer: wholesaleCustomer, businessType: 'SALE', isCutoffHistory: false },
    {
      grossMinor: '250000',
      netDueMinor: '250000',
      orderDiscountMinor: '0',
      settledMinor: '0',
      differenceMinor: '250000',
      balanced: false,
    },
  );
  assert.equal(credit.overLimit, true);
  assert.equal(credit.shortfallMinor, 50000n);
});

import { sameSalesLine } from './sales-change-evidence.ts';
import { hasCompleteHistoricalMonetaryFacts, isHistoricalSignedSale, retainedSalesApprovalSnapshot } from './sales-retained-approval.ts';
import type { SalesDocument, SalesDraft, SalesLineRow } from "../../domain/src/documents.ts";
import type { SkuRow } from "../../domain/src/catalog.ts";
import { requireDomain } from "../../domain/src/errors.ts";
import { allocateSalesDiscount, discountUnitPrice } from "../../domain/src/sales-money.ts";
import { minorAmount, multiplyMoney } from "../../domain/src/values.ts";
import type { EntityId, MinorAmount } from "../../domain/src/values.ts";
import type { SalesBusinessRules } from "./ports.ts";

export interface ProductSalesPricingFacts {
  readonly id: EntityId<"product">; readonly enabled: boolean;
  readonly referencePrice: MinorAmount | null; readonly minimumPrice: MinorAmount | null;
}
export interface SalesRuleFactResolver {
  sku(skuId: EntityId<"sku">): Pick<SkuRow, "id" | "productId" | "enabled"> | undefined;
  productPricing(productId: EntityId<"product">): ProductSalesPricingFacts | undefined;
  assertDocumentReferences(document: SalesDraft | SalesDocument): void;
  readonly enforceMinimumPriceOnApprove?: boolean;
  readonly forbidGiftAndZeroPriceOnApprove?: boolean;
}
export function sameSalesLinePricingFacts(left: SalesLineRow, right: SalesLineRow): boolean {
  return sameSalesLine(left, { ...right, lineNo: left.lineNo });
}

export function allocateCurrentSalesDiscount(lines: readonly Pick<SalesLineRow, "quantity" | "lineAmount">[], discount: MinorAmount): readonly MinorAmount[] {
  if (lines.some(line => line.quantity < 0n)) {
    requireDomain(discount === 0n, "MIXED_SALES_ORDER_DISCOUNT", "New mixed sales cannot use a whole-document discount");
    return lines.map(() => minorAmount("0"));
  }
  return allocateSalesDiscount(lines.map(line => line.lineAmount), discount);
}

function validPrice(value: unknown): value is MinorAmount | null {
  return value === null || (typeof value === "bigint" && value >= 0n);
}
function checkPricing(line: SalesLineRow, product: ProductSalesPricingFacts, preservedAllocation = false, enforceMinimumPrice = false): void {
  requireDomain(line.pricingRule === "UNIT_PRICE" || line.pricingRule === "DISCOUNT", "UNKNOWN_PRICING_FACTS", "Pricing intent must be explicit, never reconstructed from a price ratio");
  requireDomain(typeof line.isGift === "boolean" && (line.allocatedDiscount !== null || preservedAllocation), "UNKNOWN_PRICING_FACTS", "Gift and discount allocation facts must be explicit for active new economics");
  requireDomain(typeof line.zeroConfirmed === "boolean", "UNKNOWN_PRICING_FACTS", "Zero confirmation must be explicit, never inferred from an old zero amount");
  requireDomain(line.dealPrice >= 0n && validPrice(line.referencePrice), "INVALID_PRICE", "Deal and reference prices must be nonnegative exact minor units");
  if (line.pricingRule === "UNIT_PRICE") {
    requireDomain(line.discountTenths === null, "INVALID_LINE_DISCOUNT", "A direct unit price cannot carry an entered discount");
  } else {
    requireDomain(typeof line.discountTenths === "number" && Number.isInteger(line.discountTenths)
      && line.discountTenths >= 0 && line.discountTenths <= 100, "INVALID_LINE_DISCOUNT", "Discount mode requires explicit integer tenths from 0 through 100");
    if (!line.isGift) requireDomain(line.referencePrice !== null
      && discountUnitPrice(line.referencePrice, line.discountTenths) === line.dealPrice,
    "DISCOUNT_PRICE_MISMATCH", "Deal price must equal half-up reference-snapshot discount before quantity multiplication");
  }
  requireDomain(!line.isGift || line.dealPrice === 0n, "INVALID_GIFT_PRICE", "Gift unit price must be zero");
  if (!line.isGift) {
    requireDomain(line.dealPrice !== 0n || line.zeroConfirmed === true, "ZERO_PRICE_NOT_CONFIRMED", "An ordinary zero-price line needs explicit confirmation");
    if (enforceMinimumPrice && line.quantity > 0n) {
      requireDomain(product.minimumPrice === null || line.dealPrice >= product.minimumPrice, "BELOW_MINIMUM_PRICE", "Zero confirmation does not bypass the product minimum price");
    }
  }
}

function checkRetainedPricing(line: SalesLineRow, product: ProductSalesPricingFacts, enforceMinimumPrice = false): void {
  requireDomain(line.dealPrice >= 0n && validPrice(line.referencePrice), "INVALID_PRICE", "Retained monetary facts must remain exact and nonnegative");
  if (line.pricingRule === "UNIT_PRICE") requireDomain(line.discountTenths === null, "INVALID_LINE_DISCOUNT", "Direct unit price cannot carry an entered discount");
  if (line.discountTenths !== null) requireDomain(Number.isInteger(line.discountTenths) && line.discountTenths >= 0 && line.discountTenths <= 100,
    "INVALID_LINE_DISCOUNT", "Known retained discount must be valid integer tenths");
  if (line.pricingRule === "DISCOUNT" && line.isGift === false && line.discountTenths !== null && line.referencePrice !== null)
    requireDomain(discountUnitPrice(line.referencePrice, line.discountTenths) === line.dealPrice, "DISCOUNT_PRICE_MISMATCH", "Known retained discount facts must agree");
  requireDomain(line.isGift !== true || line.dealPrice === 0n, "INVALID_GIFT_PRICE", "Known gift unit price must be zero");
  if (line.isGift === false && line.zeroConfirmed === false) requireDomain(line.dealPrice !== 0n, "ZERO_PRICE_NOT_CONFIRMED", "Known ordinary zero-price intent still needs confirmation");
  if (enforceMinimumPrice && line.isGift !== true && line.quantity > 0n) requireDomain(product.minimumPrice === null || line.dealPrice >= product.minimumPrice,
    "BELOW_MINIMUM_PRICE", "Retained approval does not invent a gift exception to the current minimum");
}

export function preservesUnknownSalesEconomics(previous: SalesDocument | undefined, draft: SalesDraft): boolean {
  if (!previous || previous.header.businessType !== draft.header.businessType || previous.header.grossAmount !== draft.header.grossAmount
    || previous.header.orderDiscount !== draft.header.orderDiscount || previous.header.netDue !== draft.header.netDue) return false;
  const old = previous.lines.filter(line => line.isCurrent), current = draft.lines.filter(line => line.isCurrent);
  if (!old.some(line => line.pricingRule === null || line.zeroConfirmed === null || line.isGift === null || line.allocatedDiscount === null)
    || old.length !== current.length) return false;
  const fields = ["id", "lineNo", "skuId", "quantity", "referencePrice", "dealPrice", "pricingRule", "discountTenths", "zeroConfirmed", "lineAmount", "allocatedDiscount", "isGift"] as const;
  const byId = new Map(old.map(line => [line.id, line]));
  return current.every(line => { const retained = byId.get(line.id); return retained !== undefined && fields.every(field => retained[field] === line[field]); });
}

export function preservesHistoricalSignedSale(previous: SalesDocument | undefined, draft: SalesDraft, stockBasis?: "RUNTIME_LEDGER" | "CUTOFF_HISTORY"): boolean {
  if(stockBasis!=="CUTOFF_HISTORY" || !previous || previous.header.businessType!=="SALE"
    || !previous.lines.some(l=>l.isCurrent&&l.quantity<0n))return false;
  const headers=["id","number","businessType","businessDate","hallId","customerId","salespersonId","warehouseId","grossAmount","orderDiscount","netDue"] as const;
  if(!headers.every(k=>previous.header[k]===draft.header[k]))return false;
  const old=previous.lines.filter(l=>l.isCurrent), rows=draft.lines.filter(l=>l.isCurrent);
  const fields=["id","salesId","lineNo","skuId","quantity","referencePrice","dealPrice","pricingRule","discountTenths","zeroConfirmed","lineAmount","allocatedDiscount","isGift"] as const;
  if(old.length!==rows.length || !rows.every((l,i)=>fields.every(k=>l[k]===old[i]![k])))return false;
  const settlementFields=["id","salesId","lineNo","paymentAccountId","paymentMethodId","direction","amount"] as const;
  return previous.settlements.length===draft.settlements.length && draft.settlements.every((s,i)=>settlementFields.every(k=>s[k]===previous.settlements[i]![k]));
}

export function createCandidateSalesBusinessRules(facts: SalesRuleFactResolver): SalesBusinessRules {
  requireDomain(facts && typeof facts.sku === "function" && typeof facts.productPricing === "function"
    && typeof facts.assertDocumentReferences === "function", "MISSING_SALES_FACT_PROVIDER", "Explicit trusted catalogue/reference providers are required");
  function assertEconomics(
    document: SalesDraft | SalesDocument,
    retained = false,
    historicalSigned = false,
    previous?: SalesDocument,
    draftIncomplete = false,
    enforceMinimumPrice = false,
    historical = false,
    forbidGiftAndZeroPrice = false,
  ): void {
    const lines = document.lines.filter(line => line.isCurrent);
    facts.assertDocumentReferences({ ...document, lines });
    requireDomain(lines.length > 0, "INVALID_LINES", "At least one actual sales line is required");
    if (forbidGiftAndZeroPrice) {
      requireDomain(
        lines.every(line => line.isGift === true || line.dealPrice > 0n),
        "SALESPERSON_GIFT_OR_ZERO_PRICE_APPROVE_FORBIDDEN",
        "包含非赠品 0 元商品的销货单，营业员无法审核，请保存草稿并联系仓库人员、财务人员或管理员审核",
      );
    }
    const products = new Map<EntityId<"product">, ProductSalesPricingFacts>();
    const lineProducts: ProductSalesPricingFacts[] = [];
    for (const [index, line] of lines.entries()) {
      requireDomain(index === 0 || lines[index - 1]!.lineNo < line.lineNo, "INVALID_ALLOCATION_ORDER", "Current row array must preserve ascending persisted lineNo order");
      requireDomain(line.quantity !== 0n, "INVALID_SALES_QUANTITY", "Sales quantities must be nonzero signed quantities");
      const sku = facts.sku(line.skuId);
      const unchangedApprovedSku = retained && previous?.lines.some(old => old.isCurrent && old.skuId === line.skuId) === true;
      requireDomain(sku && sku.id === line.skuId && (sku.enabled === true || unchangedApprovedSku) && typeof sku.productId === "string", "SKU_UNAVAILABLE", "An existing enabled SKU and product association are required");
      let product = products.get(sku.productId);
      if (!product) {
        product = facts.productPricing(sku.productId);
        requireDomain(product && product.id === sku.productId && (product.enabled === true || unchangedApprovedSku)
          && validPrice(product.referencePrice) && validPrice(product.minimumPrice),
        "PRODUCT_PRICING_UNAVAILABLE", "Trusted product price facts are unavailable or incomplete; missing is not zero");
        products.set(sku.productId, product);
      }
      lineProducts.push(product);
      const unchanged = previous?.lines.some(old => old.isCurrent && sameSalesLinePricingFacts(old, line));
      if (retained || unchanged || (historical && hasCompleteHistoricalMonetaryFacts(line)) || draftIncomplete && (line.pricingRule===null || line.isGift===null || line.zeroConfirmed===null)) checkRetainedPricing(line, product, enforceMinimumPrice); else checkPricing(line, product, historicalSigned && previous?.lines.some(old=>old.id===line.id && old.allocatedDiscount===line.allocatedDiscount), enforceMinimumPrice);
      requireDomain(line.lineAmount === multiplyMoney(line.dealPrice, line.quantity), "LINE_AMOUNT_MISMATCH", "Line amount is signed gross quantity times discounted unit price");
    }
    const gross = minorAmount(lines.reduce((sum, line) => sum + line.lineAmount, 0n).toString());
    const discount = document.header.orderDiscount;
    requireDomain(["SALE", "RETURN", "EXCHANGE"].includes(document.header.businessType), "INVALID_BUSINESS_TYPE", "Unsupported sales business type");
    requireDomain(document.header.businessType === "SALE" || discount === 0n, "INDEPENDENT_RETURN_DISCOUNT", "Independent return/exchange documents cannot use a whole-document discount");
    const shares = document.header.businessType === "SALE" && !historicalSigned
      ? allocateCurrentSalesDiscount(lines, discount)
      : lines.map(() => minorAmount("0"));
    if (historicalSigned) {
      requireDomain(lines.every(line => { const old=previous?.lines.find(old=>old.id===line.id); return previous ? (old ? line.allocatedDiscount===old.allocatedDiscount : line.allocatedDiscount===0n) : line.allocatedDiscount===null || line.allocatedDiscount>=0n; }), 'DISCOUNT_ALLOCATION_MISMATCH', 'Historical allocation facts remain unchanged; never redistribute the retained whole discount');
    } else requireDomain(lines.every((line, index) => ((retained || previous?.lines.some(old => old.isCurrent && sameSalesLinePricingFacts(old, line))) && line.allocatedDiscount === null) || line.allocatedDiscount === shares[index]), "DISCOUNT_ALLOCATION_MISMATCH", "Allocated discounts must match stable largest-remainder calculation");
    requireDomain(document.header.grossAmount === gross && document.header.netDue === gross - discount,
      "DOCUMENT_AMOUNT_MISMATCH", "Header gross/net must exactly match signed line economics");
    if (forbidGiftAndZeroPrice && discount > 0n && historicalSigned) {
      const hasNullAllocation = lines.some(line => line.allocatedDiscount === null);
      const allocatedSum = hasNullAllocation ? 0n : lines.reduce((sum, line) => sum + line.allocatedDiscount!, 0n);
      requireDomain(
        !hasNullAllocation && allocatedSum === discount,
        "BELOW_MINIMUM_PRICE",
        "历史签名单缺少完整抹零分摊明细，营业员无法审核，请联系仓库人员、财务人员或管理员审核",
      );
    }
    if (forbidGiftAndZeroPrice) {
      for (const [index, line] of lines.entries()) {
        if (line.isGift === true || line.quantity <= 0n) continue;
        const effectiveAllocated = historicalSigned ? (line.allocatedDiscount ?? 0n) : shares[index]!;
        const netLineAmount = line.lineAmount - effectiveAllocated;
        requireDomain(
          netLineAmount > 0n,
          "SALESPERSON_GIFT_OR_ZERO_PRICE_APPROVE_FORBIDDEN",
          "包含非赠品 0 元（含抹零后 0 元）商品的销货单，营业员无法审核，请保存草稿并联系仓库人员、财务人员或管理员审核",
        );
      }
    }
    if (enforceMinimumPrice) {
      for (const [index, line] of lines.entries()) {
        if (line.isGift === true || line.quantity <= 0n) continue;
        const product = lineProducts[index]!;
        if (product.minimumPrice === null) continue;
        const effectiveAllocated = historicalSigned ? (line.allocatedDiscount ?? 0n) : shares[index]!;
        const netLineAmount = line.lineAmount - effectiveAllocated;
        const minLineAmount = multiplyMoney(product.minimumPrice, line.quantity);
        requireDomain(
          netLineAmount >= minLineAmount,
          "BELOW_MINIMUM_PRICE",
          "扣除整单抹零后折算成交单价低于商品最低售价，营业员无法审核",
        );
      }
    }
  }
  return {
    assertDraftChange(previous, draft, tx, stockBasis) {
      const historical = stockBasis === "CUTOFF_HISTORY";
      if(previous && isHistoricalSignedSale(previous,stockBasis,tx)) {
        requireDomain(draft.header.businessType === 'SALE', 'HISTORICAL_SALE_TYPE_CHANGED', 'Historical original SALE type must remain unchanged');
        if (preservesHistoricalSignedSale(previous,draft,stockBasis)) { facts.assertDocumentReferences(draft); return; }
        requireDomain(draft.header.orderDiscount === previous.header.orderDiscount, 'HISTORICAL_DISCOUNT_CHANGED', 'Preserve the original historical whole discount exactly; never invent a new discount');
        assertEconomics(draft, false, true, previous, true, false, historical);
      } else if (preservesUnknownSalesEconomics(previous, draft)) facts.assertDocumentReferences(draft);
      else assertEconomics(draft, false, false, previous, true, false, historical);
    },
    assertReferencesAndEconomics(document, tx, retained, stockBasis) {
      const priorApproved = retained ? retainedSalesApprovalSnapshot(retained, document, tx) : undefined;
      const historicalSigned=isHistoricalSignedSale(document,stockBasis,tx);
      assertEconomics(
        document,
        retained !== undefined || historicalSigned,
        historicalSigned,
        priorApproved,
        false,
        facts.enforceMinimumPriceOnApprove !== false,
        stockBasis === "CUTOFF_HISTORY",
        facts.forbidGiftAndZeroPriceOnApprove === true,
      );
    }
  };
}

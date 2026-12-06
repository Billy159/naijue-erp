import { requireDomain } from "./errors.ts";
import { decimalToMinor, type MinorAmount } from "./values.ts";

export const FINANCE_DOC_KINDS = [
  "PAYMENT",
  "RECEIPT",
  "PARTY_ADJUST",
  "EXPENSE",
  "OTHER_INCOME",
  "ACCOUNT_TRANSFER",
] as const;
export type FinanceDocKind = typeof FINANCE_DOC_KINDS[number];

export const FINANCE_DOC_STATUSES = ["DRAFT", "APPROVED", "VOID"] as const;
export type FinanceDocStatus = typeof FINANCE_DOC_STATUSES[number];

export const FINANCE_PARTY_KINDS = ["SUPPLIER", "CUSTOMER", "OTHER_PARTY"] as const;
export type FinancePartyKind = typeof FINANCE_PARTY_KINDS[number];

export const FINANCE_ADJUST_DIRECTIONS = [
  "RECEIVABLE_UP",
  "PAYABLE_UP",
  "RECEIVABLE_DOWN",
  "PAYABLE_DOWN",
] as const;
export type FinanceAdjustDirection = typeof FINANCE_ADJUST_DIRECTIONS[number];

export const FINANCE_SCOPE_KINDS = ["HALL", "HQ"] as const;
export type FinanceScopeKind = typeof FINANCE_SCOPE_KINDS[number];

export const FINANCE_ORIGIN_KINDS = ["NATIVE", "TPLUS_HISTORY"] as const;
export type FinanceOriginKind = typeof FINANCE_ORIGIN_KINDS[number];

export const OTHER_PARTY_CATEGORIES = ["个人及内部", "银行借贷", "押金及其他"] as const;
export type OtherPartyCategory = typeof OTHER_PARTY_CATEGORIES[number];

export const FINANCE_CATEGORY_KINDS = ["EXPENSE", "INCOME"] as const;
export type FinanceCategoryKind = typeof FINANCE_CATEGORY_KINDS[number];

export const FINANCE_STAT_GROUPS = [
  "STAFF_PAYROLL",
  "MALL_RENT_COMM",
  "MALL_UTILITY_MISC",
  "LOGISTICS_WAREHOUSE",
  "TRAVEL_OFFICE_TAX",
  "INCOME_OTHER",
] as const;
export type FinanceStatGroup = typeof FINANCE_STAT_GROUPS[number];

export const FUND_ACCOUNT_GROUPS = ["BANK_PUBLIC", "WECHAT_ALIPAY_CASH", "MALL_COUNTER"] as const;
export type FundAccountGroup = typeof FUND_ACCOUNT_GROUPS[number];

export const FINANCE_DOC_PREFIX: Readonly<Record<FinanceDocKind, string>> = Object.freeze({
  PAYMENT: "FK",
  RECEIPT: "SK",
  PARTY_ADJUST: "WL",
  EXPENSE: "FY",
  OTHER_INCOME: "SR",
  ACCOUNT_TRANSFER: "ZZ",
});

const MAX_ABS_MINOR = 999_999_999_999_999n;

export function parseSignedMoney(value: unknown, label = "金额"): MinorAmount {
  requireDomain(typeof value === "string" && value.trim().length > 0, "INVALID_FINANCE_AMOUNT", `${label}必须是合法的金额数字`);
  const normalized = value.trim();
  return decimalToMinor(normalized, { scale: 2, maxAbsMinor: MAX_ABS_MINOR });
}

export function parsePositiveMoney(value: unknown, label = "金额"): MinorAmount {
  const minor = parseSignedMoney(value, label);
  requireDomain(minor > 0n, "INVALID_FINANCE_AMOUNT", `${label}必须大于 0`);
  return minor;
}

export function parseNonNegativeMoney(value: unknown, label = "金额"): MinorAmount {
  const minor = parseSignedMoney(value, label);
  requireDomain(minor >= 0n, "INVALID_FINANCE_AMOUNT", `${label}不能为负数`);
  return minor;
}

export function formatMinorMoney(minor: bigint): string {
  const negative = minor < 0n;
  const abs = negative ? -minor : minor;
  const whole = abs / 100n;
  const frac = (abs % 100n).toString().padStart(2, "0");
  return `${negative ? "-" : ""}${whole}.${frac}`;
}

export function sumMinor(values: readonly bigint[]): bigint {
  let total = 0n;
  for (const v of values) total += v;
  return total;
}

/**
 * Unified net-receivable sign convention:
 *   > 0 : party owes company (应收)
 *   < 0 : company owes party (应付)
 */
export function partyNetReceivableDelta(
  docKind: FinanceDocKind,
  adjustDirection: FinanceAdjustDirection | null,
  totalMinor: bigint,
  discountMinor: bigint,
): bigint {
  if (docKind === "PAYMENT") return totalMinor + discountMinor;
  if (docKind === "RECEIPT") return -(totalMinor + discountMinor);
  if (docKind === "PARTY_ADJUST") {
    if (adjustDirection === "RECEIVABLE_UP" || adjustDirection === "PAYABLE_DOWN") return totalMinor;
    if (adjustDirection === "PAYABLE_UP" || adjustDirection === "RECEIVABLE_DOWN") return -totalMinor;
  }
  return 0n;
}

export function fundAccountDeltaForDoc(docKind: FinanceDocKind, settlementMinor: bigint): bigint {
  if (docKind === "RECEIPT" || docKind === "OTHER_INCOME") return settlementMinor;
  if (docKind === "PAYMENT" || docKind === "EXPENSE") return -settlementMinor;
  return 0n;
}

export function classifyFundAccountGroup(accountName: string): FundAccountGroup {
  const name = accountName.trim();
  if (/^9\d{3,}/.test(name) || /商场|收银|百货|商厦|广场|银座|万达|大商|新玛特|奥莱|王府井/.test(name)) {
    return "MALL_COUNTER";
  }
  if (/微信|支付宝|现金|备用金|零钱|钱包|pos|刷卡/i.test(name)) {
    return "WECHAT_ALIPAY_CASH";
  }
  return "BANK_PUBLIC";
}

export function formatFinanceDocumentNumber(docKind: FinanceDocKind, businessDate: string, seq: number | bigint): string {
  const prefix = FINANCE_DOC_PREFIX[docKind];
  const ym = businessDate.slice(0, 7);
  return `${prefix}-${ym}-${String(seq).padStart(4, "0")}`;
}

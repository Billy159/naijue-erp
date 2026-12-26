import { requireDomain } from "./errors.ts";
import { decimalToMinor, minorAmount, type MinorAmount } from "./values.ts";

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

export const FINANCE_PARTY_KINDS = ["SUPPLIER", "CUSTOMER"] as const;
export type FinancePartyKind = typeof FINANCE_PARTY_KINDS[number];

export const FINANCE_ADJUST_DIRECTIONS = [
  "RECEIVABLE_UP",
  "PAYABLE_UP",
  "RECEIVABLE_DOWN",
  "PAYABLE_DOWN",
] as const;
export type FinanceAdjustDirection = typeof FINANCE_ADJUST_DIRECTIONS[number];

export const FINANCE_SCOPE_KINDS = ["HALL", "WAREHOUSE", "HQ"] as const;
export type FinanceScopeKind = typeof FINANCE_SCOPE_KINDS[number];

const FINANCE_ORIGIN_KINDS = ["NATIVE", "TPLUS_HISTORY"] as const;
export type FinanceOriginKind = typeof FINANCE_ORIGIN_KINDS[number];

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

/**
 * Option A unified document numbering:
 * - 支出单 (日常费用 EXPENSE + 往来付款 PAYMENT) => ZC-YYYY-MM-NNNN
 * - 收款单 (往来回款 RECEIPT + 其他收入 OTHER_INCOME) => SK-YYYY-MM-NNNN
 * - 账户转账 (ACCOUNT_TRANSFER) => ZZ-YYYY-MM-NNNN
 * - 登记欠账 (PARTY_ADJUST) => QZ-YYYY-MM-NNNN
 */
export const FINANCE_DOC_PREFIX: Readonly<Record<FinanceDocKind, string>> = Object.freeze({
  EXPENSE: "ZC",
  PAYMENT: "ZC",
  RECEIPT: "SK",
  OTHER_INCOME: "SK",
  ACCOUNT_TRANSFER: "ZZ",
  PARTY_ADJUST: "QZ",
});

const MAX_ABS_MINOR = 999_999_999_999_999n;

function parseSignedMoney(value: unknown, label = "金额"): MinorAmount {
  requireDomain(typeof value === "string" && value.trim().length > 0, "INVALID_FINANCE_AMOUNT", `${label}必须是合法的金额数字`);
  return decimalToMinor(value.trim(), { scale: 2, maxAbsMinor: MAX_ABS_MINOR });
}

export function parseNonZeroMoney(value: unknown, label = "金额"): MinorAmount {
  const minor = parseSignedMoney(value, label);
  requireDomain(minor !== 0n, "INVALID_FINANCE_AMOUNT", `${label}不能为 0`);
  return minor;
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

function groupMoneyDigits(whole: string): string {
  return whole.replace(/\B(?=(\d{3})+(?!\d))/g, ",");
}

export function formatMinorMoneyGrouped(minor: bigint | string): string {
  return groupMoneyDigits(formatMinorMoney(typeof minor === "string" ? minorAmount(minor) : minor));
}

// Display only: retain the report's two-digit truncation without rounding or Number conversion.
export function formatDecimalMoneyGrouped(value: string): string {
  const text = value.trim();
  const [integer = "", fraction = ""] = text.replace(/^[+-]/, "").split(".");
  const whole = integer.replace(/^0+(?=\d)/, "") || "0";
  const cents = fraction.padEnd(2, "0").slice(0, 2);
  const negative = text.startsWith("-") && (whole !== "0" || cents !== "00");
  return `${negative ? "-" : ""}${groupMoneyDigits(whole)}.${cents}`;
}

export function sumMinor(values: readonly bigint[]): bigint {
  let total = 0n;
  for (const v of values) total += v;
  return total;
}

/**
 * Unified net-receivable sign convention:
 *   > 0 : party owes company (对方欠我 / 应收)
 *   < 0 : company owes party (我欠对方 / 应付)
 *
 * Supports signed amounts natively:
 * - PAYMENT > 0 (paying supplier/deposit): increases net receivable (reduces AP)
 * - PAYMENT < 0 (supplier refunding us, discount locked to 0): decreases net receivable
 * - RECEIPT > 0 (collecting from customer / borrowing from supplier): decreases net receivable
 * - RECEIPT < 0 (refunding customer overpayment, discount locked to 0): increases net receivable
 * - EXPENSE with party (unpaid portion = total - settled): decreases net receivable (increases AP)
 */
export function partyNetReceivableDelta(
  docKind: FinanceDocKind,
  adjustDirection: FinanceAdjustDirection | null,
  totalMinor: bigint,
  discountMinor: bigint,
  settledMinor = totalMinor,
): bigint {
  if (docKind === "PAYMENT") return totalMinor + discountMinor;
  if (docKind === "RECEIPT") return -(totalMinor + discountMinor);
  if (docKind === "PARTY_ADJUST") {
    if (adjustDirection === "RECEIVABLE_UP" || adjustDirection === "PAYABLE_DOWN") return totalMinor;
    if (adjustDirection === "PAYABLE_UP" || adjustDirection === "RECEIVABLE_DOWN") return -totalMinor;
  }
  if (docKind === "EXPENSE") {
    return -(totalMinor - settledMinor);
  }
  return 0n;
}

/**
 * Fund account cash delta (signed settlements supported natively):
 * - RECEIPT / OTHER_INCOME: +settlementMinor (negative refund/loan repayment reduces balance)
 * - PAYMENT / EXPENSE: -settlementMinor (negative refund increases balance)
 */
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

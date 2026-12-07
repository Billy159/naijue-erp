import { DomainError } from "../../domain/src/errors.ts";
import { decimalToMinor } from "../../domain/src/values.ts";

export const CUSTOMER_PRICE_TIERS = Object.freeze([
  "retail_price",
  "wholesale5_price",
  "wholesale6_price",
  "wholesale7_price",
  "wholesale8_price",
  "wholesale9_price",
  "wholesale10_price",
] as const);

export type CustomerPriceTier = typeof CUSTOMER_PRICE_TIERS[number];

export const DEFAULT_CUSTOMER_PRICE_TIER: CustomerPriceTier = "retail_price";

export const CUSTOMER_PRICE_TIER_OPTIONS: readonly {
  readonly value: CustomerPriceTier;
  readonly label: string;
  readonly shortLabel: string;
}[] = Object.freeze([
  { value: "retail_price", label: "零售价", shortLabel: "参考零售价" },
  { value: "wholesale5_price", label: "五级批发价（工厂店供货价）", shortLabel: "五级批发价" },
  { value: "wholesale6_price", label: "六级批发价（贴牌价）", shortLabel: "六级批发价" },
  { value: "wholesale7_price", label: "七级批发价（批发价）", shortLabel: "七级批发价" },
  { value: "wholesale8_price", label: "八级批发价（代理商供货价）", shortLabel: "八级批发价" },
  { value: "wholesale9_price", label: "九级批发价（工厂店零售价）", shortLabel: "九级批发价" },
  { value: "wholesale10_price", label: "十级批发价（葛玉珠）", shortLabel: "十级批发价" },
]);

const TIER_SET = new Set<string>(CUSTOMER_PRICE_TIERS);

export function isCustomerPriceTier(value: unknown): value is CustomerPriceTier {
  return typeof value === "string" && TIER_SET.has(value);
}

export function parseCustomerPriceTier(value: unknown, onInvalid?: () => never): CustomerPriceTier {
  if (isCustomerPriceTier(value)) return value;
  if (onInvalid) onInvalid();
  throw new DomainError("INVALID_PARTY_INPUT", "Invalid customer price tier");
}

export function parseCustomerCreditLimit(value: unknown, onInvalid?: () => never): string | null {
  if (value === null || value === undefined || value === "") return null;
  if (typeof value !== "string" || value.length > 19 || !/^(?:0|[1-9]\d{0,15})(?:\.\d{1,2})?$/.test(value)) {
    if (onInvalid) onInvalid();
    throw new DomainError("INVALID_PARTY_INPUT", "Credit limit must be null or a nonnegative decimal with up to two fractional digits");
  }
  const minor = decimalToMinor(value, { scale: 2, maxAbsMinor: 999999999999999999n });
  return `${minor / 100n}.${(minor % 100n).toString().padStart(2, "0")}`;
}

export function customerPriceTierLabel(tier: CustomerPriceTier | null | undefined): string {
  return CUSTOMER_PRICE_TIER_OPTIONS.find(item => item.value === tier)?.label ?? "零售价";
}

export function customerPriceTierShortLabel(tier: CustomerPriceTier | null | undefined): string {
  return CUSTOMER_PRICE_TIER_OPTIONS.find(item => item.value === tier)?.shortLabel ?? "参考零售价";
}

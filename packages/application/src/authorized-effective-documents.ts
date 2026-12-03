import { requireDomain } from "../../domain/src/errors.ts";
import { decimalToMinor } from "../../domain/src/values.ts";

export function nullableEffectiveDocumentQuantity(value: unknown): bigint | null {
  if (value === null) return null;
  requireDomain(typeof value === "string" && /^(?:0|[1-9]\d*|-[1-9]\d*)$/.test(value), "INVALID_DATABASE_VALUE", "Exact nullable document quantity required");
  return BigInt(value);
}

export function nullableEffectiveDocumentMoney(value: unknown): bigint | null {
  if (value === null) return null;
  requireDomain(typeof value === "string", "INVALID_DATABASE_VALUE", "Exact nullable document money required");
  return decimalToMinor(value, { scale: 2 });
}

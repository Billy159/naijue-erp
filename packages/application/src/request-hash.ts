import { createHash } from "node:crypto";
import { canonicalRequestValue } from "./canonical-request-value.ts";

export function requestHash(value: unknown): string {
  return createHash("sha256").update(canonicalRequestValue(value)).digest("hex");
}

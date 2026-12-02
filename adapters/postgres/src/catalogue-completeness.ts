import { requireDomain } from "../../../packages/domain/src/errors.ts";

const CHAIN_LIMIT = 1024;
const AUDIT_BYTES = 16 * 1024 * 1024;

export function assertProductEvidencePendingCapacity(
  base: { count: number; bytes: number },
  before: unknown,
  after: unknown,
): { count: number; bytes: number } {
  requireDomain(
    Number.isSafeInteger(base.count) && base.count >= 0 && Number.isSafeInteger(base.bytes) && base.bytes >= 0,
    "PRODUCT_EVIDENCE_CAPACITY_NOT_READY",
    "Verified product evidence capacity required",
  );
  const bytes = Buffer.byteLength(JSON.stringify([before, after]));
  const next = { count: base.count + 1, bytes: base.bytes + bytes };
  requireDomain(next.count <= CHAIN_LIMIT && next.bytes <= AUDIT_BYTES, "PRODUCT_EVIDENCE_CAPACITY_EXCEEDED", "Product evidence capacity exceeded");
  return next;
}

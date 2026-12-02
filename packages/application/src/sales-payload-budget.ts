export const SALES_PREPARE_MAX_REQUEST_BYTES = 131_072;
export const SALES_COMMAND_MAX_REQUEST_BYTES = 524_288;
export const SALES_PREPARED_RESPONSE_MAX_BYTES = SALES_COMMAND_MAX_REQUEST_BYTES - 1_024;
export const SALES_PREPARE_MAX_LINES = 200;
export const SALES_PREPARE_MAX_NOTE_LENGTH = 10_000;

export function salesJsonByteLength(value: unknown): number {
  const json = JSON.stringify(value, (_key, item: unknown) => typeof item === "bigint" ? item.toString() : item);
  if (json === undefined) throw new TypeError("Sales payload must be JSON serializable");
  return new TextEncoder().encode(json).byteLength;
}
export function salesPreparedDraftFitsSaveBudget(draft: unknown): boolean {
  return salesJsonByteLength(draft) <= SALES_PREPARED_RESPONSE_MAX_BYTES
    && salesJsonByteLength({ action: "SAVE", requestKey: "K".repeat(200), expectedVersion: Number.MAX_SAFE_INTEGER, draft }) <= SALES_COMMAND_MAX_REQUEST_BYTES;
}

export const TRANSFER_PREPARE_MAX_REQUEST_BYTES = 131_072;
export const TRANSFER_COMMAND_MAX_REQUEST_BYTES = 524_288;
export const TRANSFER_PREPARED_RESPONSE_MAX_BYTES = TRANSFER_COMMAND_MAX_REQUEST_BYTES - 1_024;
export const TRANSFER_PREPARE_MAX_LINES = 200;
export const TRANSFER_PREPARE_MAX_NOTE_LENGTH = 10_000;

export function transferJsonByteLength(value: unknown): number {
  const json = JSON.stringify(value, (_key, item: unknown) => typeof item === "bigint" ? item.toString() : item);
  if (json === undefined) throw new TypeError("Transfer payload must be JSON serializable");
  return new TextEncoder().encode(json).byteLength;
}
export function transferPreparedDraftFitsSaveBudget(draft: unknown): boolean {
  return transferJsonByteLength(draft) <= TRANSFER_PREPARED_RESPONSE_MAX_BYTES
    && transferJsonByteLength({ action: "SAVE", requestKey: "K".repeat(200), expectedVersion: Number.MAX_SAFE_INTEGER, draft }) <= TRANSFER_COMMAND_MAX_REQUEST_BYTES;
}

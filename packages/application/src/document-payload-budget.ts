export const DOCUMENT_PREPARE_MAX_REQUEST_BYTES = 131_072;
export const DOCUMENT_COMMAND_MAX_REQUEST_BYTES = 524_288;
export const DOCUMENT_PREPARED_RESPONSE_MAX_BYTES = DOCUMENT_COMMAND_MAX_REQUEST_BYTES - 1_024;
export const DOCUMENT_PREPARE_MAX_LINES = 200;
export const DOCUMENT_PREPARE_MAX_NOTE_LENGTH = 10_000;

export function documentJsonByteLength(value: unknown): number {
  const json = JSON.stringify(value, (_key, item: unknown) => typeof item === "bigint" ? item.toString() : item);
  if (json === undefined) throw new TypeError("Document payload must be JSON serializable");
  return new TextEncoder().encode(json).byteLength;
}

export function documentPreparedDraftFitsSaveBudget(draft: unknown): boolean {
  return documentJsonByteLength(draft) <= DOCUMENT_PREPARED_RESPONSE_MAX_BYTES
    && documentJsonByteLength({ action: "SAVE", requestKey: "K".repeat(200), expectedVersion: Number.MAX_SAFE_INTEGER, draft }) <= DOCUMENT_COMMAND_MAX_REQUEST_BYTES;
}

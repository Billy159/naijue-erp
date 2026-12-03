import assert from "node:assert/strict";
import test from "node:test";
import { DOCUMENT_PREPARED_RESPONSE_MAX_BYTES, DOCUMENT_COMMAND_MAX_REQUEST_BYTES, documentJsonByteLength, documentPreparedDraftFitsSaveBudget } from "../packages/application/src/document-payload-budget.ts";

test("transfer budget counts exact UTF-8 JSON including escapes and bigint text", () => {
  const value = { note: "中文😀\u0001", quantity: 2n };
  assert.equal(documentJsonByteLength(value), Buffer.byteLength(JSON.stringify({ note: value.note, quantity: "2" })));
});
test("prepared response boundary reserves enough space for maximum supported SAVE envelope", () => {
  const draft = { note: "x".repeat(DOCUMENT_PREPARED_RESPONSE_MAX_BYTES - 11) };
  assert.equal(documentJsonByteLength(draft), DOCUMENT_PREPARED_RESPONSE_MAX_BYTES);
  assert.equal(documentPreparedDraftFitsSaveBudget(draft), true);
  assert.ok(documentJsonByteLength({ action: "SAVE", requestKey: "K".repeat(200), expectedVersion: Number.MAX_SAFE_INTEGER, draft }) <= DOCUMENT_COMMAND_MAX_REQUEST_BYTES);
  assert.equal(documentPreparedDraftFitsSaveBudget({ note: draft.note + "x" }), false);
});

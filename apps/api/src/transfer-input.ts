import type { TransferActor, TransferCommand, TransferDraft } from "../../../packages/application/src/transfer-ports.ts";
import type { TransferLineRow } from "../../../packages/domain/src/documents.ts";
import { businessDate, quantity, version } from "../../../packages/domain/src/values.ts";
import { createStrictHttpInputReaders, parseRequestKey } from "./input.ts";
import { parseNativeTransferSaveProposal } from '../../../packages/application/src/native-transfer-preparation.ts';

const { invalid, object, string, nullableString, integer, id, array, choice, snapshot } =
  createStrictHttpInputReaders("Request does not match the transfer HTTP contract");

function line(value: unknown, retainUnknown: boolean): TransferLineRow {
  const row = object(value, ["id", "transferId", "lineNo", "skuId", "quantity", "snapshot", "isCurrent"]);
  if (row.isCurrent !== true) invalid();
  return { id: id("transferLine", row.id), transferId: id("transfer", row.transferId), lineNo: integer(row.lineNo),
    skuId: id("sku", row.skuId), quantity: quantity(string(row.quantity)), snapshot: snapshot(row.snapshot, retainUnknown), isCurrent: true };
}
function draft(value: unknown, retainUnknown: boolean): TransferDraft {
  const row = object(value, ["header", "lines"]);
  const header = object(row.header, ["id", "number", "businessDate", "fromWarehouseId", "toWarehouseId", "note", ...(row.header && typeof row.header === "object" && Object.hasOwn(row.header, "responsibleStaffId") ? ["responsibleStaffId"] : [])]);
  return { header: { id: id("transfer", header.id), number: string(header.number), businessDate: businessDate(string(header.businessDate)),
    fromWarehouseId: id("warehouse", header.fromWarehouseId), toWarehouseId: id("warehouse", header.toWarehouseId), note: nullableString(header.note), ...(Object.hasOwn(header, "responsibleStaffId") ? { responsibleStaffId: header.responsibleStaffId === null ? null : id("staff", header.responsibleStaffId) } : {}) },
    lines: array(row.lines).map(value => line(value, retainUnknown)) };
}
export function parseTransferCommand(body: unknown, actor: TransferActor): TransferCommand {
  if (body === null || typeof body !== "object" || Array.isArray(body)) return invalid();
  const action = choice((body as Record<string, unknown>).action, ["SAVE", "APPROVE", "UNAPPROVE", "VOID"]);
  if(action==='SAVE'&&Object.hasOwn(body,'proposal')){
    const row=object(body,['action','requestKey','expectedVersion','proposal']),proposal=parseNativeTransferSaveProposal(row.proposal);
    const expectedVersion=row.expectedVersion===null?null:version(integer(row.expectedVersion));
    if((proposal.transferId===null)!==(expectedVersion===null))invalid();
    return {actor,action,requestKey:parseRequestKey(row.requestKey),expectedVersion,proposal};
  }
  const allowConfirm = action === "APPROVE" && Object.hasOwn(body, "confirmNegativeStock");
  const row = object(body, ["action", "requestKey", "expectedVersion", action === "SAVE" ? "draft" : "transferId", ...(allowConfirm ? ["confirmNegativeStock"] : [])]);
  const requestKey = parseRequestKey(row.requestKey);
  if (action === "SAVE") {
    const expectedVersion = row.expectedVersion === null ? null : version(integer(row.expectedVersion));
    return { actor, action, requestKey, expectedVersion, draft: draft(row.draft, expectedVersion !== null) };
  }
  if (allowConfirm && row.confirmNegativeStock !== true) invalid();
  return {
    actor,
    action,
    requestKey,
    expectedVersion: version(integer(row.expectedVersion)),
    transferId: id("transfer", row.transferId),
    ...(allowConfirm ? { confirmNegativeStock: true as const } : {}),
  };
}

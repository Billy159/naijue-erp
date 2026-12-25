import type { SalesDocument } from "../../../packages/domain/src/documents.ts";
import { requireDomain } from "../../../packages/domain/src/errors.ts";
import type { EntityId } from "../../../packages/domain/src/values.ts";
import { jsonObject } from "./codec.ts";
import { decodeSalesHeader, decodeSalesLine, decodeSalesSettlement } from "./sales-document-codec.ts";

export function decodeSealedSalesMigration(snapshot: Record<string, unknown>, salesId: EntityId<"sales">): SalesDocument {
  const h = jsonObject(snapshot.header);
  requireDomain(h.id === salesId && h.stock_basis === "CUTOFF_HISTORY" && Array.isArray(snapshot.lines) && Array.isArray(snapshot.settlements), "INVALID_BASELINE_ANCHOR", "Complete same-target historical financial snapshot required");
  // Immutable snapshots can predate the staff columns. Never infer staff from the current account.
  const header = decodeSalesHeader({ created_by_staff_id: null, approved_by_staff_id: null, ...h });
  const lines = snapshot.lines.map(v => decodeSalesLine(jsonObject(v)));
  const settlements = snapshot.settlements.map(v => decodeSalesSettlement(jsonObject(v)));
  requireDomain(lines.every(l => l.salesId === salesId) && settlements.every(r => r.salesId === salesId) && new Set(lines.map(l => l.id)).size === lines.length && new Set(settlements.map(r => r.id)).size === settlements.length, "INVALID_BASELINE_ANCHOR", "Unique owned sealed rows required");
  return { header, lines, settlements };
}

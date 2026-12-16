import type { SalesDocument, SalesDraft } from "../../domain/src/documents.ts";
import { requireDomain } from "../../domain/src/errors.ts";
import { isStaffRole, subjectRoles, tryNormalizeStaffRoles } from "../../domain/src/roles.ts";
import { entityId } from "../../domain/src/values.ts";
import type { ActorContext, SalesAction, SalesAuthorization, SalesCurrentIdentity } from "./ports.ts";

function validId(kind: "account" | "staff" | "hall", value: unknown): boolean {
  try { return typeof value === "string" && entityId(kind, value) === value; } catch { return false; }
}
export function assertSalesActionAllowed(actor: ActorContext, action: SalesAction,
  document: SalesDocument | SalesDraft, identity: SalesCurrentIdentity | undefined, mode: "COMMAND" | "RECEIPT" = "COMMAND"): void {
  const validRoleField = identity !== undefined && isStaffRole(identity.role)
    && (identity.roles === undefined || tryNormalizeStaffRoles(identity.roles) !== null);
  requireDomain(identity && validId("account", actor.accountId) && identity.accountId === actor.accountId
    && validId("staff", identity.staffId) && identity.loginEnabled === true && identity.employmentStatus === "在职"
    && validRoleField
    && identity.hallId === actor.hallId
    && (identity.hallId === null ? identity.hallEnabled === null : validId("hall", identity.hallId) && identity.hallEnabled === true),
  "FORBIDDEN", "Current account is not authorized for sales actions");
  requireDomain(["SAVE", "APPROVE", "UNAPPROVE", "VOID"].includes(action), "FORBIDDEN", "Unsupported sales action");
  const roles = subjectRoles(identity);
  if (roles.includes("ADMIN") || roles.includes("WAREHOUSE")) return;
  const hasFinance = roles.includes("FINANCE");
  const hasSalesperson = roles.includes("SALESPERSON");
  if (hasFinance && (action === "APPROVE" || action === "UNAPPROVE")) {
    requireDomain("status" in document.header, "FORBIDDEN", "Finance approval requires a stored sales document");
    return;
  }
  requireDomain(hasSalesperson, "FORBIDDEN", "Finance accounts can only approve or unapprove sales documents");
  requireDomain(identity.hallId !== null && document.header.hallId !== null,
    "FORBIDDEN", "Salesperson actions require an assigned hall and a known document hall");
  requireDomain(mode === "RECEIPT" || action !== "UNAPPROVE", "FORBIDDEN", "Salespeople cannot unapprove sales");
  if (mode === "RECEIPT") return;
  if (action === "SAVE" && !hasFinance) requireDomain(document.header.hallId === identity.hallId, "FORBIDDEN", "Salespeople can only save sales documents for their current hall");
  if ("status" in document.header) {
    if (action === "APPROVE") {
      requireDomain(
        document.header.hallId === identity.hallId || document.header.createdByAccountId === actor.accountId,
        "FORBIDDEN",
        "Salespeople can only approve sales documents in their current hall or created by their own account",
      );
      return;
    }
    requireDomain(document.header.createdByAccountId === actor.accountId,
      "FORBIDDEN", "Salespeople can only operate on stored documents created by their own account");
  } else {
    requireDomain(action === "SAVE", "FORBIDDEN", "Salespeople can only save new drafts or void their own stored draft");
  }
}

export function createSalesActionAuthorization(): SalesAuthorization {
  return Object.freeze<SalesAuthorization>({ async assertAllowed(actor, action, document, tx, mode = "COMMAND") {
    requireDomain(tx && typeof tx.getCurrentSalesIdentity === "function", "FORBIDDEN", "Sales action policy requires the command transaction");
    const identity = await tx.getCurrentSalesIdentity(actor.accountId);
    assertSalesActionAllowed(actor, action, document, identity, mode);
  } });
}

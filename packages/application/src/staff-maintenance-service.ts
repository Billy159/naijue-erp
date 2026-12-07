import { DomainError, requireDomain } from "../../domain/src/index.ts";
import { entityId } from "../../domain/src/index.ts";
import { requestHash } from "./shared-primitives.ts";
import { assertMaintenanceResultMatches, diffMaintenanceFacts, readAuthorizedMaintenanceReceipt } from "./shared-primitives.ts";
import { checkedActionTimestamp, checkedActor, checkedNonBlankName, checkedRequestKey, plainRecord } from "./shared-primitives.ts";
import type { AuthenticationPolicy, PasswordCodec } from "../../authentication/src/index.ts";
import type { ActorContext } from "./sales-service.ts";
import type { CredentialRequestTag, MaintenanceEvidenceSession, MaintenanceJsonObject, MaintenanceResult } from "./shared-primitives.ts";

export interface AccountMaintenanceRecord { readonly id: string; readonly staffId: string; readonly loginName: string; readonly loginEnabled: boolean; readonly authVersion: number; readonly version: number; readonly createdAt: string; readonly updatedAt: string }
export type AccountMaintenanceCommand = { readonly requestKey: string } & ({ readonly action: "CREATE"; readonly values: { readonly staffId: string; readonly loginName: string; readonly loginEnabled: boolean; readonly password: string } } | { readonly action: "EDIT"; readonly id: string; readonly expectedVersion: number; readonly values: { readonly loginName: string; readonly loginEnabled: boolean } } | { readonly action: "DISABLE" | "RESTORE"; readonly id: string; readonly expectedVersion: number } | { readonly action: "RESET_PASSWORD"; readonly id: string; readonly expectedVersion: number; readonly password: string });
export interface AccountMaintenanceCredentials { readonly passwords: PasswordCodec; readonly credentialRequestTag: CredentialRequestTag; readonly assertNewPassword: AuthenticationPolicy["assertNewPassword"] }
export const accountMaintenanceFacts = (r: AccountMaintenanceRecord): MaintenanceJsonObject => ({ id: r.id, staff_id: r.staffId, login_name: r.loginName, login_enabled: r.loginEnabled, auth_version: r.authVersion, version: r.version, created_at: r.createdAt, updated_at: r.updatedAt });
function invalidAccount(): never { throw new DomainError("INVALID_ACCOUNT_COMMAND", "Invalid account maintenance command"); }
export const accountLoginName = (v: unknown): string => { if (typeof v !== "string" || !v.trim() || v.includes("\0") || Buffer.byteLength(v, "utf8") > 256) invalidAccount(); return v; };
export const accountPassword = (v: unknown): string => { if (typeof v !== "string" || !v || Buffer.byteLength(v, "utf8") > 1024) invalidAccount(); return v; };

export interface StaffWriteValues { readonly name: string; readonly role: "ADMIN" | "WAREHOUSE" | "SALESPERSON"; readonly hallId: string | null; readonly contact: string | null }
export interface StaffMaintenanceRecord { readonly id: string; readonly name: string; readonly role: string; readonly hallId: string | null; readonly contact: string | null; readonly employmentStatus: string; readonly version: number }
export interface StaffMaintenanceAggregate { readonly staff: StaffMaintenanceRecord; readonly account: AccountMaintenanceRecord | null }
export interface StaffAccountInput { readonly id: string | null; readonly expectedVersion: number | null; readonly loginName: string; readonly loginEnabled: boolean; readonly password: string | null }
export type StaffMaintenanceCommand = { readonly requestKey: string } & ({ readonly action: "CREATE"; readonly values: StaffWriteValues; readonly account: StaffAccountInput | null } | { readonly action: "EDIT"; readonly id: string; readonly expectedVersion: number; readonly values: StaffWriteValues; readonly account: StaffAccountInput | null } | { readonly action: "LEAVE" | "REINSTATE"; readonly id: string; readonly expectedVersion: number });
export interface StaffMaintenanceTransaction { readonly evidence: MaintenanceEvidenceSession; load(id: string): Promise<StaffMaintenanceAggregate | undefined>; validateChange(previous: StaffMaintenanceAggregate | undefined, next: StaffMaintenanceAggregate): Promise<void>; putStaff(previous: StaffMaintenanceRecord | undefined, next: StaffMaintenanceRecord): Promise<void>; putAccount(previous: AccountMaintenanceRecord | null, next: AccountMaintenanceRecord, passwordHash: string | null): Promise<void> }
export interface StaffMaintenanceUnitOfWork { transaction<T>(work: (tx: StaffMaintenanceTransaction) => Promise<T>): Promise<T> }
export interface StaffMaintenanceDependencies { readonly unitOfWork: StaffMaintenanceUnitOfWork; readonly now: () => string; readonly credentials: AccountMaintenanceCredentials | null; readonly newId: (kind: "staff" | "account" | "operation") => string }
export interface StaffMaintenanceService { execute(actor: ActorContext, input: unknown): Promise<MaintenanceResult>; receipt(actor: ActorContext, requestKey: string): Promise<{ readonly requestKey: string; readonly action: string; readonly status: "COMMITTED"; readonly completedAt: string; readonly result: MaintenanceResult }> }
export async function authorizeStaffMaintenance(evidence: MaintenanceEvidenceSession, actor: ActorContext, action: string): Promise<void> { await evidence.assertAllowed(checkedActor(actor), "STAFF", action); }

const facts = (r: StaffMaintenanceRecord): MaintenanceJsonObject => ({ id: r.id, name: r.name, hall_id: r.hallId, role: r.role, contact: r.contact, employment_status: r.employmentStatus, version: r.version });
function invalid(): never { throw new DomainError("INVALID_STAFF_COMMAND", "Invalid staff maintenance command"); }
const obj = (v: unknown, keys: readonly string[]) => plainRecord(v, keys, invalid, true);
const id = (v: unknown): string => { try { if (typeof v !== "string") invalid(); return entityId("staff", v); } catch { return invalid(); } };
const ver = (v: unknown): number => { if (typeof v !== "number" || !Number.isInteger(v) || v < 1 || v > 2147483647) invalid(); return v; };

export function parseStaffMaintenanceCommand(input: unknown): StaffMaintenanceCommand {
  if (!input || typeof input !== "object" || Array.isArray(input)) invalid();
  const action = (input as Record<string, unknown>).action;
  if (action !== "CREATE" && action !== "EDIT" && action !== "LEAVE" && action !== "REINSTATE") invalid();
  const full = action === "CREATE" || action === "EDIT", r = obj(input, ["action", "requestKey", ...(action === "CREATE" ? [] : ["id", "expectedVersion"]), ...(full ? ["values", "account"] : [])]), requestKey = checkedRequestKey(r.requestKey);
  const target = action === "CREATE" ? null : id(r.id), expected = action === "CREATE" ? null : ver(r.expectedVersion);
  if (!full) return { action, requestKey, id: target!, expectedVersion: expected! };
  const v = obj(r.values, ["name", "role", "hallId", "contact"]);
  if ((v.role !== "ADMIN" && v.role !== "WAREHOUSE" && v.role !== "SALESPERSON") || (v.contact !== null && (typeof v.contact !== "string" || v.contact.includes("\0") || v.contact.length > 2048))) invalid();
  const values: StaffWriteValues = { name: checkedNonBlankName(v.name), role: v.role, hallId: v.hallId === null ? null : id(v.hallId), contact: v.contact };
  if (values.role === "SALESPERSON" && values.hallId === null) invalid();
  let account: StaffAccountInput | null = null;
  if (r.account !== null) {
    const a = obj(r.account, ["id", "expectedVersion", "loginName", "loginEnabled", "password"]); if (typeof a.loginEnabled !== "boolean") invalid();
    const aid = a.id === null ? null : id(a.id), aver = a.expectedVersion === null ? null : ver(a.expectedVersion);
    if ((aid === null) !== (aver === null) || (action === "CREATE" && aid !== null) || (aid === null && a.password === null)) invalid();
    account = { id: aid, expectedVersion: aver, loginName: accountLoginName(a.loginName), loginEnabled: a.loginEnabled, password: a.password === null ? null : accountPassword(a.password) };
  }
  return action === "CREATE" ? { action, requestKey, values, account } : { action, requestKey, id: target!, expectedVersion: expected!, values, account };
}

export function createStaffMaintenanceService(deps: StaffMaintenanceDependencies): StaffMaintenanceService {
  if (typeof deps?.unitOfWork?.transaction !== "function" || typeof deps?.now !== "function" || typeof deps?.newId !== "function" || !Object.hasOwn(deps, "credentials")) throw new TypeError("Staff writes require explicit providers");
  const creds = deps.credentials;
  if (creds !== null && (typeof creds.passwords?.hash !== "function" || typeof creds.credentialRequestTag !== "function" || typeof creds.assertNewPassword !== "function")) throw new TypeError("Complete credential providers required");
  return Object.freeze({
    async execute(actorInput, input) {
      const actor = checkedActor(actorInput), cmd = parseStaffMaintenanceCommand(input), full = cmd.action === "CREATE" || cmd.action === "EDIT", accIn = full ? cmd.account : null, pwd = accIn?.password ?? null;
      let fp: unknown = cmd;
      if (pwd !== null) {
        requireDomain(creds !== null, "ACCOUNT_CREDENTIALS_NOT_READY", "Trusted credential providers unavailable");
        const tag = creds.credentialRequestTag(pwd); requireDomain(/^[0-9a-f]{64}$/.test(tag), "INVALID_CREDENTIAL_PROVIDER", "Private stable credential tag required");
        const { password: _, ...safe } = accIn!; fp = { ...cmd, account: { ...safe, credentialTag: tag } };
      }
      const hash = requestHash({ actorAccountId: actor.accountId, kind: "STAFF", command: fp });
      let encoded: string | null = null;
      if (pwd !== null) {
        const replay = await deps.unitOfWork.transaction(async tx => {
          const r = await tx.evidence.getReceipt(actor.accountId, cmd.requestKey, "STAFF"); await authorizeStaffMaintenance(tx.evidence, actor, cmd.action);
          if (!r) return undefined; requireDomain(r.requestHash === hash && r.action === cmd.action && r.result.kind === "STAFF", "IDEMPOTENCY_CONFLICT", "Original staff key differs"); return r.result;
        });
        if (replay) return replay;
        try { await creds!.assertNewPassword(pwd); } catch { requireDomain(false, "INVALID_ACCOUNT_PASSWORD", "Password rejected by current policy"); }
        encoded = await creds!.passwords.hash(pwd); requireDomain(/^naijue:scrypt:1:32768:8:1:[0-9a-f]{32}:[0-9a-f]{128}$/.test(encoded), "INVALID_CREDENTIAL_PROVIDER", "Current supported password encoding required");
      }
      return deps.unitOfWork.transaction(async tx => {
        const receipt = await tx.evidence.getReceipt(actor.accountId, cmd.requestKey, "STAFF"); await authorizeStaffMaintenance(tx.evidence, actor, cmd.action);
        if (receipt) { requireDomain(receipt.requestHash === hash && receipt.action === cmd.action && receipt.result.kind === "STAFF", "IDEMPOTENCY_CONFLICT", "Original staff key differs"); return receipt.result; }
        const staffId = cmd.action === "CREATE" ? entityId("staff", deps.newId("staff")) : cmd.id, prev = await tx.load(staffId);
        requireDomain(cmd.action === "CREATE" ? prev === undefined : prev !== undefined, cmd.action === "CREATE" ? "VERSION_CONFLICT" : "STAFF_NOT_FOUND", "Native staff unavailable");
        if (cmd.action !== "CREATE") requireDomain(prev!.staff.version === cmd.expectedVersion, "VERSION_CONFLICT", "Staff changed");
        requireDomain(!prev || prev.staff.version < 2147483647, "VERSION_STORAGE_OVERFLOW", "Staff version exhausted");
        const completedAt = checkedActionTimestamp(deps.now(), true), operationId = entityId("operation", deps.newId("operation"));
        let staff: StaffMaintenanceRecord;
        if (cmd.action === "CREATE") staff = { ...cmd.values, id: staffId, employmentStatus: "在职", version: 1 };
        else if (cmd.action === "EDIT") staff = { ...prev!.staff, ...cmd.values, version: prev!.staff.version + 1 };
        else { requireDomain(prev!.staff.employmentStatus === (cmd.action === "LEAVE" ? "在职" : "离职"), "INVALID_STAFF_STATE", "Employment state already applied or unknown"); staff = { ...prev!.staff, employmentStatus: cmd.action === "LEAVE" ? "离职" : "在职", version: prev!.staff.version + 1 }; }
        const oldAcc = prev?.account ?? null; let acc: AccountMaintenanceRecord | null = oldAcc;
        if (accIn) {
          requireDomain(oldAcc ? accIn.id === oldAcc.id && accIn.expectedVersion === oldAcc.version : accIn.id === null && accIn.expectedVersion === null, "VERSION_CONFLICT", "Linked account changed");
          acc = oldAcc ? { ...oldAcc, loginName: accIn.loginName, loginEnabled: accIn.loginEnabled } : { id: entityId("account", deps.newId("account")), staffId, loginName: accIn.loginName, loginEnabled: accIn.loginEnabled, authVersion: 1, version: 1, createdAt: completedAt, updatedAt: completedAt };
        }
        if ((cmd.action === "LEAVE" || cmd.action === "REINSTATE") && acc) acc = { ...acc, loginEnabled: false };
        requireDomain(staff.employmentStatus === "在职" || acc?.loginEnabled !== true, "INVALID_STAFF_ACCOUNT_STATE", "Departed staff cannot sign in");
        const accessChanged = prev !== undefined && (prev.staff.role !== staff.role || prev.staff.hallId !== staff.hallId || prev.staff.employmentStatus !== staff.employmentStatus);
        const accChanged = acc !== null && (oldAcc === null || acc.loginName !== oldAcc.loginName || acc.loginEnabled !== oldAcc.loginEnabled || pwd !== null || accessChanged);
        if (accChanged && oldAcc) { requireDomain(oldAcc.version < 2147483647 && oldAcc.authVersion < 2147483647, "VERSION_STORAGE_OVERFLOW", "Account version exhausted"); acc = { ...acc!, version: oldAcc.version + 1, authVersion: oldAcc.authVersion + 1, updatedAt: completedAt }; }
        const { before, after } = diffMaintenanceFacts(prev ? facts(prev.staff) : null, facts(staff));
        if (accChanged || cmd.action === "LEAVE" || cmd.action === "REINSTATE") { if (prev) before.accounts = oldAcc ? [accountMaintenanceFacts(oldAcc)] : []; after.accounts = acc ? [accountMaintenanceFacts(acc)] : []; }
        requireDomain(prev === undefined || accChanged || Object.keys(after).some(k => k !== "version"), "NO_STAFF_CHANGE", "No staff or linked account change supplied");
        await tx.validateChange(prev, { staff, account: acc });
        if (encoded !== null) after.account_credentials = [{ account_id: acc!.id, action: oldAcc ? "RESET_PASSWORD" : "CREATE" }];
        const completion = { operationId, actorAccountId: actor.accountId, requestKey: cmd.requestKey, requestHash: hash, kind: "STAFF" as const, action: cmd.action, targetId: staffId, oldVersion: prev?.staff.version ?? null, newVersion: staff.version, beforeValues: prev ? before : null, afterValues: after, completedAt };
        requireDomain(typeof tx.evidence.prepare === "function", "MAINTENANCE_PREPARE_NOT_READY", "Original audit preparation is unavailable");
        await tx.evidence.prepare(completion); await tx.putStaff(prev?.staff, staff); if (accChanged) await tx.putAccount(oldAcc, acc!, encoded);
        const res = await tx.evidence.complete(completion); assertMaintenanceResultMatches(res, { kind: "STAFF", targetId: staffId, operationId, version: staff.version }, "Receipt differs from actual staff save"); return res;
      });
    },
    receipt: (actorInput, keyInput) => deps.unitOfWork.transaction(tx => readAuthorizedMaintenanceReceipt(tx.evidence, checkedActor(actorInput), "STAFF", checkedRequestKey(keyInput), authorizeStaffMaintenance, { notFoundMessage: "Original staff receipt unavailable" })),
  } satisfies StaffMaintenanceService);
}

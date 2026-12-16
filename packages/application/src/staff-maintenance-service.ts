import { DomainError, requireDomain } from "../../domain/src/errors.ts";
import { entityId } from "../../domain/src/values.ts";
import { primaryStaffRole, requiresHallForRoles, sameStaffRoles, tryNormalizeStaffRoles, type StaffRole } from "../../domain/src/roles.ts";
import { requestHash } from "./request-hash.ts";
import { assertMaintenanceResultMatches, diffMaintenanceFacts, readAuthorizedMaintenanceReceipt } from "./maintenance-helpers.ts";
import { checkedActionTimestamp, checkedActor, checkedNonBlankName, checkedRequestKey, plainRecord } from "./validation-primitives.ts";
import type { ActorContext } from "./ports.ts";
import type { MaintenanceEvidenceSession, MaintenanceJsonObject, MaintenanceResult } from "./maintenance-commit-ports.ts";
import { accountLoginName, accountMaintenanceFacts, accountPassword, type AccountMaintenanceCredentials, type AccountMaintenanceRecord } from "./account-maintenance-service.ts";
function facts(row: StaffMaintenanceRecord): MaintenanceJsonObject { return { id: row.id, name: row.name, hall_id: row.hallId, role: row.role, roles: [...row.roles], contact: row.contact, employment_status: row.employmentStatus, departure_date: row.departureDate ?? null, version: row.version }; }
function timestamp(value: string): string { return checkedActionTimestamp(value, true); }
export function createStaffMaintenanceService(dependencies: StaffMaintenanceDependencies): StaffMaintenanceService {
  if (typeof dependencies?.unitOfWork?.transaction !== "function" || typeof dependencies?.now !== "function" || typeof dependencies?.newId !== "function" || !Object.hasOwn(dependencies, "credentials")) throw new TypeError("Staff writes require explicit providers");
  const credentials = dependencies.credentials;
  if (credentials !== null && (typeof credentials.passwords?.hash !== "function" || typeof credentials.credentialRequestTag !== "function" || typeof credentials.assertNewPassword !== "function")) throw new TypeError("Complete credential providers required");
  return Object.freeze({
    async execute(actorInput, input) {
      const actor = checkedActor(actorInput), command = parseStaffMaintenanceCommand(input), full = command.action === "CREATE" || command.action === "EDIT", accountInput = full ? command.account : null, password = accountInput?.password ?? null;
      const hashValues = full
        ? (command.values.roles.length === 1 && !command.values.explicitRoles
          ? { name: command.values.name, role: command.values.role, hallId: command.values.hallId, contact: command.values.contact }
          : { name: command.values.name, role: command.values.role, roles: command.values.roles, hallId: command.values.hallId, contact: command.values.contact })
        : undefined;
      let fingerprint: unknown = full ? { ...command, values: hashValues } : command;
      if (password !== null) {
        requireDomain(credentials !== null, "ACCOUNT_CREDENTIALS_NOT_READY", "Trusted credential providers unavailable"); const tag = credentials.credentialRequestTag(password); requireDomain(/^[0-9a-f]{64}$/.test(tag), "INVALID_CREDENTIAL_PROVIDER", "Private stable credential tag required");
        const { password: _password, ...safe } = accountInput!; fingerprint = { ...(fingerprint as Record<string, unknown>), account: { ...safe, credentialTag: tag } };
      }
      const hash = requestHash({ actorAccountId: actor.accountId, kind: "STAFF", command: fingerprint });
      let encoded: string | null = null;
      if (password !== null) {
        // This preliminary transaction is read-only at the business level. It ends before
        // password policy/codec work; the final original transaction repeats key/authority/CAS.
        const replay = await dependencies.unitOfWork.transaction(async tx => {
          const receipt = await tx.evidence.getReceipt(actor.accountId, command.requestKey, 'STAFF');
          await authorizeStaffMaintenance(tx.evidence, actor, command.action);
          if (!receipt) return undefined;
          requireDomain(receipt.requestHash === hash && receipt.action === command.action && receipt.result.kind === 'STAFF', 'IDEMPOTENCY_CONFLICT', 'Original staff key differs');
          return receipt.result;
        });
        if (replay) return replay;
        try { await credentials!.assertNewPassword(password); }
        catch { requireDomain(false, 'INVALID_ACCOUNT_PASSWORD', 'Password rejected by current policy'); }
        encoded = await credentials!.passwords.hash(password);
        requireDomain(/^naijue:scrypt:1:32768:8:1:[0-9a-f]{32}:[0-9a-f]{128}$/.test(encoded), 'INVALID_CREDENTIAL_PROVIDER', 'Current supported password encoding required');
      }
      return dependencies.unitOfWork.transaction(async tx => {
        const receipt = await tx.evidence.getReceipt(actor.accountId, command.requestKey, "STAFF"); await authorizeStaffMaintenance(tx.evidence, actor, command.action);
        if (receipt) { requireDomain(receipt.requestHash === hash && receipt.action === command.action && receipt.result.kind === "STAFF", "IDEMPOTENCY_CONFLICT", "Original staff key differs"); return receipt.result; }
        const id = command.action === "CREATE" ? entityId("staff", dependencies.newId("staff")) : command.id, previous = await tx.load(id);
        requireDomain(command.action === "CREATE" ? previous === undefined : previous !== undefined, command.action === "CREATE" ? "VERSION_CONFLICT" : "STAFF_NOT_FOUND", "Native staff unavailable");
        if (command.action !== "CREATE") requireDomain(previous!.staff.version === command.expectedVersion, "VERSION_CONFLICT", "Staff changed");
        requireDomain(!previous || previous.staff.version < 2147483647, "VERSION_STORAGE_OVERFLOW", "Staff version exhausted");
        const completedAt = timestamp(dependencies.now()), operationId = entityId("operation", dependencies.newId("operation"));
        let staff: StaffMaintenanceRecord;
        if (command.action === "CREATE") staff = { ...command.values, id, employmentStatus: "在职", departureDate: null, version: 1 };
        else if (command.action === "EDIT") {
          const preservedMulti = !command.values.explicitRoles && previous!.staff.roles.length > 1 && command.values.role === previous!.staff.role;
          const finalRoles = preservedMulti ? previous!.staff.roles : command.values.roles;
          requireDomain(!requiresHallForRoles(finalRoles) || command.values.hallId !== null, "INVALID_STAFF_COMMAND", "Salesperson role requires a hall");
          staff = { ...previous!.staff, name: command.values.name, hallId: command.values.hallId, contact: command.values.contact,
            role: preservedMulti ? previous!.staff.role : command.values.role,
            roles: finalRoles,
            version: previous!.staff.version + 1 };
        }
        else { requireDomain(previous!.staff.employmentStatus === (command.action === "LEAVE" ? "在职" : "离职"), "INVALID_STAFF_STATE", "Employment state already applied or unknown"); staff = { ...previous!.staff, employmentStatus: command.action === "LEAVE" ? "离职" : "在职", version: previous!.staff.version + 1 }; }
        const oldAccount = previous?.account ?? null; let account: AccountMaintenanceRecord | null = oldAccount;
        if (accountInput) {
          requireDomain(oldAccount ? accountInput.id === oldAccount.id && accountInput.expectedVersion === oldAccount.version : accountInput.id === null && accountInput.expectedVersion === null, "VERSION_CONFLICT", "Linked account changed");
          if (oldAccount) account = { ...oldAccount, loginName: accountInput.loginName, loginEnabled: accountInput.loginEnabled };
          else account = { id: entityId("account", dependencies.newId("account")), staffId: id, loginName: accountInput.loginName, loginEnabled: accountInput.loginEnabled, authVersion: 1, version: 1, createdAt: completedAt, updatedAt: completedAt };
        }
        if (account && password !== null) account = { ...account, mustChangePassword: !oldAccount || account.id !== actor.accountId || password === "12345678" };
        if (command.action === "LEAVE" || command.action === "REINSTATE") { if (account) account = { ...account, loginEnabled: false }; }
        requireDomain(staff.employmentStatus === "在职" || account?.loginEnabled !== true, "INVALID_STAFF_ACCOUNT_STATE", "Departed staff cannot sign in");
        const accessChanged = previous !== undefined && (previous.staff.role !== staff.role || !sameStaffRoles(previous.staff.roles, staff.roles) || previous.staff.hallId !== staff.hallId || previous.staff.employmentStatus !== staff.employmentStatus);
        const accountChanged = account !== null && (oldAccount === null || account.loginName !== oldAccount.loginName || account.loginEnabled !== oldAccount.loginEnabled || password !== null || accessChanged);
        if (accountChanged && oldAccount) {
          requireDomain(oldAccount.version < 2147483647 && oldAccount.authVersion < 2147483647, "VERSION_STORAGE_OVERFLOW", "Account version exhausted");
          account = { ...account!, version: oldAccount.version + 1, authVersion: oldAccount.authVersion + 1, updatedAt: completedAt };
        }
        const { before, after } = diffMaintenanceFacts(previous ? facts(previous.staff) : null, facts(staff));
        if (accountChanged || command.action === "LEAVE" || command.action === "REINSTATE") { if (previous) before.accounts = oldAccount ? [accountMaintenanceFacts(oldAccount)] : []; after.accounts = account ? [accountMaintenanceFacts(account)] : []; }
        requireDomain(previous === undefined || accountChanged || Object.keys(after).some(k => k !== "version"), "NO_STAFF_CHANGE", "No staff or linked account change supplied");
        await tx.validateChange(previous, { staff, account });
        if (encoded !== null) after.account_credentials = [{ account_id: account!.id, action: oldAccount ? "RESET_PASSWORD" : "CREATE" }];
        const completion = { operationId, actorAccountId: actor.accountId, requestKey: command.requestKey, requestHash: hash, kind: "STAFF" as const, action: command.action, targetId: id, oldVersion: previous?.staff.version ?? null, newVersion: staff.version, beforeValues: previous ? before : null, afterValues: after, completedAt };
        requireDomain(typeof tx.evidence.prepare === "function", "MAINTENANCE_PREPARE_NOT_READY", "Original audit preparation is unavailable");
        await tx.evidence.prepare(completion);
        await tx.putStaff(previous?.staff, staff); if (accountChanged) await tx.putAccount(oldAccount, account!, encoded, password);
        const result = await tx.evidence.complete(completion);
        assertMaintenanceResultMatches(result, { kind: "STAFF", targetId: id, operationId, version: staff.version }, "Receipt differs from actual staff save"); return result;
      });
    },
    async receipt(actorInput, keyInput) {
      const actor = checkedActor(actorInput), key = checkedRequestKey(keyInput);
      return dependencies.unitOfWork.transaction(tx => readAuthorizedMaintenanceReceipt(
        tx.evidence, actor, "STAFF", key, authorizeStaffMaintenance,
        { notFoundMessage: "Original staff receipt unavailable" }
      ));
    }
  } satisfies StaffMaintenanceService);
}

export interface StaffWriteValues { readonly name: string; readonly role: StaffRole; readonly roles: readonly StaffRole[]; readonly explicitRoles?: boolean; readonly hallId: string | null; readonly contact: string | null }
export interface StaffMaintenanceRecord { readonly id: string; readonly name: string; readonly role: string; readonly roles: readonly string[]; readonly hallId: string | null; readonly contact: string | null; readonly employmentStatus: string; readonly departureDate?: string | null; readonly version: number }
export interface StaffMaintenanceAggregate { readonly staff: StaffMaintenanceRecord; readonly account: AccountMaintenanceRecord | null }
export interface StaffAccountInput { readonly id: string | null; readonly expectedVersion: number | null; readonly loginName: string; readonly loginEnabled: boolean; readonly password: string | null }
export type StaffMaintenanceCommand = { readonly requestKey: string } & (
  { readonly action: "CREATE"; readonly values: StaffWriteValues; readonly account: StaffAccountInput | null }
  | { readonly action: "EDIT"; readonly id: string; readonly expectedVersion: number; readonly values: StaffWriteValues; readonly account: StaffAccountInput | null }
  | { readonly action: "LEAVE" | "REINSTATE"; readonly id: string; readonly expectedVersion: number }
);
export interface StaffMaintenanceTransaction {
  readonly evidence: MaintenanceEvidenceSession;
  load(id: string): Promise<StaffMaintenanceAggregate | undefined>;
  validateChange(previous: StaffMaintenanceAggregate | undefined, next: StaffMaintenanceAggregate): Promise<void>;
  putStaff(previous: StaffMaintenanceRecord | undefined, next: StaffMaintenanceRecord): Promise<void>;
  putAccount(previous: AccountMaintenanceRecord | null, next: AccountMaintenanceRecord, passwordHash: string | null, loginPassword?: string | null): Promise<void>;
}
export interface StaffMaintenanceUnitOfWork { transaction<T>(work: (tx: StaffMaintenanceTransaction) => Promise<T>): Promise<T> }
export interface StaffMaintenanceDependencies {
  readonly unitOfWork: StaffMaintenanceUnitOfWork; readonly now: () => string; readonly credentials: AccountMaintenanceCredentials | null;
  readonly newId: (kind: "staff" | "account" | "operation") => string;
}
export interface StaffMaintenanceService {
  execute(actor: ActorContext, input: unknown): Promise<MaintenanceResult>;
  receipt(actor: ActorContext, requestKey: string): Promise<{ readonly requestKey: string; readonly action: string; readonly status: "COMMITTED"; readonly completedAt: string; readonly result: MaintenanceResult }>;
}

export async function authorizeStaffMaintenance(evidence: MaintenanceEvidenceSession, actor: ActorContext, action: string): Promise<void> { await evidence.assertAllowed(checkedActor(actor), "STAFF", action); }

function invalid(): never { throw new DomainError("INVALID_STAFF_COMMAND", "Invalid staff maintenance command"); }
function object(value: unknown, keys: readonly string[]) { return plainRecord(value, keys, invalid, true); }
function id(value: unknown): string { try { if (typeof value !== "string") invalid(); return entityId("staff", value); } catch { return invalid(); } }
function version(value: unknown): number { if (typeof value !== "number" || !Number.isInteger(value) || value < 1 || value > 2147483647) invalid(); return value; }
export function parseStaffMaintenanceCommand(input: unknown): StaffMaintenanceCommand {
  if (!input || typeof input !== "object" || Array.isArray(input)) invalid(); const action = (input as Record<string, unknown>).action;
  if (action !== "CREATE" && action !== "EDIT" && action !== "LEAVE" && action !== "REINSTATE") invalid();
  const full = action === "CREATE" || action === "EDIT", r = object(input, ["action", "requestKey", ...(action === "CREATE" ? [] : ["id", "expectedVersion"]), ...(full ? ["values", "account"] : [])]), requestKey = checkedRequestKey(r.requestKey);
  const target = action === "CREATE" ? null : id(r.id), expected = action === "CREATE" ? null : version(r.expectedVersion);
  if (!full) return { action, requestKey, id: target!, expectedVersion: expected! };
  const rawValues = r.values;
  if (!rawValues || typeof rawValues !== "object" || Array.isArray(rawValues)) invalid();
  const hasRole = Object.hasOwn(rawValues, "role");
  const hasRoles = Object.hasOwn(rawValues, "roles");
  if (!hasRole && !hasRoles) invalid();
  const v = object(rawValues, ["name", ...(hasRole ? ["role"] : []), ...(hasRoles ? ["roles"] : []), "hallId", "contact"]);
  const normalizedRoles = hasRoles ? tryNormalizeStaffRoles(v.roles) : tryNormalizeStaffRoles([v.role]);
  if (!normalizedRoles) invalid();
  const primaryRole = primaryStaffRole(normalizedRoles);
  if (hasRole && typeof v.role === "string" && !normalizedRoles.includes(v.role as StaffRole)) invalid();
  if (v.contact !== null && (typeof v.contact !== "string" || v.contact.includes("\0") || v.contact.length > 2048)) invalid();
  const values: StaffWriteValues = { name: checkedNonBlankName(v.name), role: primaryRole, roles: normalizedRoles, ...(hasRoles ? { explicitRoles: true } : {}), hallId: v.hallId === null ? null : id(v.hallId), contact: v.contact };
  if (requiresHallForRoles(values.roles) && values.hallId === null) invalid();
  let account: StaffAccountInput | null = null;
  if (r.account !== null) {
    const a = object(r.account, ["id", "expectedVersion", "loginName", "loginEnabled", "password"]); if (typeof a.loginEnabled !== "boolean") invalid();
    const accountId = a.id === null ? null : id(a.id), accountVersion = a.expectedVersion === null ? null : version(a.expectedVersion);
    if ((accountId === null) !== (accountVersion === null) || action === "CREATE" && accountId !== null || accountId === null && a.password === null) invalid();
    account = { id: accountId, expectedVersion: accountVersion, loginName: accountLoginName(a.loginName), loginEnabled: a.loginEnabled, password: a.password === null ? null : accountPassword(a.password) };
  }
  return action === "CREATE" ? { action, requestKey, values, account } : { action, requestKey, id: target!, expectedVersion: expected!, values, account };
}

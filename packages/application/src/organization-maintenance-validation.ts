import { DomainError, requireDomain } from "../../domain/src/errors.ts";
import { entityId } from "../../domain/src/values.ts";
import { tryNormalizeStaffRoles } from "../../domain/src/roles.ts";
import type { OrganizationListQuery, OrganizationReadListQuery, StaffRoleFilter, StaffLoginStatusFilter, OrganizationMaintenanceKind, OrganizationMaintenanceRecord, OrganizationReference, OrganizationWriteKind, OrganizationWriteCommand, HallCashierMode, HallWriteValues, WarehouseWriteValues } from "./organization-maintenance-ports.ts";
import { checkedNonBlankName, checkedRequestKey, plainRecord } from "./validation-primitives.ts";
const kinds: readonly string[] = ["HALL", "WAREHOUSE", "STAFF", "ACCOUNT", "PAYMENT_METHOD", "PAYMENT_ACCOUNT"];
function invalidCommand(): never { throw new DomainError("INVALID_ORGANIZATION_COMMAND", "Invalid hall/warehouse command"); }
export function organizationWriteKind(value: unknown): OrganizationWriteKind { if (value !== "HALL" && value !== "WAREHOUSE") invalidCommand(); return value; }
export function parseOrganizationWriteCommand(kindInput: OrganizationWriteKind, input: unknown): OrganizationWriteCommand {
  const kind = organizationWriteKind(kindInput);
  if (!input || typeof input !== "object" || Array.isArray(input)) invalidCommand();
  const action = (input as Record<string, unknown>).action;
  if (action !== "CREATE" && action !== "EDIT" && action !== "DISABLE" && action !== "RESTORE") invalidCommand();
  function object(v: unknown, keys: readonly string[]) { return plainRecord(v, keys, invalidCommand, true); }
  function id(v: unknown): string { try { if (typeof v !== "string") invalidCommand(); return entityId("hall", v); } catch { return invalidCommand(); } }
  const full = action === "CREATE" || action === "EDIT", row = object(input, ["action", "requestKey", ...(action === "CREATE" ? [] : ["id", "expectedVersion"]), ...(full ? ["values"] : [])]);
  const requestKey = checkedRequestKey(row.requestKey);
  const target = action === "CREATE" ? null : id(row.id), expected = row.expectedVersion;
  if (action !== "CREATE" && (typeof expected !== "number" || !Number.isInteger(expected) || expected < 1 || expected > 2147483647)) invalidCommand();
  if (!full) return { action, requestKey, id: target!, expectedVersion: expected as number };
  const rawValues = row.values;
  if (!rawValues || typeof rawValues !== "object" || Array.isArray(rawValues) || Object.getPrototypeOf(rawValues) !== Object.prototype) invalidCommand();
  const hallOptionalKeys = kind === "HALL"
    ? [...(Object.hasOwn(rawValues, "cashierMode") ? ["cashierMode"] : []), ...(Object.hasOwn(rawValues, "allowNegativeStock") ? ["allowNegativeStock"] : [])]
    : [];
  const values = object(rawValues, kind === "HALL" ? ["name", "enabled", "defaultCustomerId", "defaultSalesWarehouseId", ...hallOptionalKeys] : ["name", "enabled", "hallId"]);
  if (typeof values.enabled !== "boolean") invalidCommand();
  const base = { name: checkedNonBlankName(values.name), enabled: values.enabled };
  let cashierMode: HallCashierMode | undefined;
  let allowNegativeStock: boolean | undefined;
  if (kind === "HALL") {
    if (Object.hasOwn(values, "cashierMode")) {
      if (values.cashierMode !== "MALL" && values.cashierMode !== "SELF") invalidCommand();
      cashierMode = values.cashierMode;
    }
    if (Object.hasOwn(values, "allowNegativeStock")) {
      if (typeof values.allowNegativeStock !== "boolean") invalidCommand();
      allowNegativeStock = values.allowNegativeStock;
    }
  }
  const parsed: HallWriteValues | WarehouseWriteValues = kind === "HALL"
    ? {
        ...base,
        defaultCustomerId: values.defaultCustomerId === null ? null : id(values.defaultCustomerId),
        defaultSalesWarehouseId: values.defaultSalesWarehouseId === null ? null : id(values.defaultSalesWarehouseId),
        ...(cashierMode !== undefined ? { cashierMode } : {}),
        ...(allowNegativeStock !== undefined ? { allowNegativeStock } : {}),
      }
    : { ...base, hallId: id(values.hallId) };
  return action === "CREATE" ? { action, requestKey, values: parsed } : { action, requestKey, id: target!, expectedVersion: expected as number, values: parsed };
}
function invalid(): never { throw new DomainError("INVALID_ORGANIZATION_QUERY", "Invalid settings read parameters"); }
function bag(value: unknown): Record<string, unknown> { requireDomain(value !== null && typeof value === "object" && !Array.isArray(value), "INVALID_DATABASE_VALUE", "Invalid trusted settings record"); return value as Record<string, unknown>; }
function uuid(value: unknown): string { requireDomain(typeof value === "string", "INVALID_DATABASE_VALUE", "Missing native reference id"); return entityId("hall", value); }
function text(value: unknown): string { requireDomain(typeof value === "string" && value.trim().length > 0, "INVALID_DATABASE_VALUE", "Missing native label"); return value; }
function bool(value: unknown): boolean { requireDomain(typeof value === "boolean", "INVALID_DATABASE_VALUE", "Missing native state"); return value; }
function version(value: unknown): number { requireDomain(typeof value === "number" && Number.isInteger(value) && value >= 1 && value <= 2147483647, "INVALID_DATABASE_VALUE", "Invalid native version"); return value; }
function stamp(value: unknown): string | null { requireDomain(value === null || (typeof value === "string" && Number.isFinite(Date.parse(value)) && /Z$/.test(value)), "INVALID_DATABASE_VALUE", "Invalid real account timestamp"); return value; }
function ref(value: unknown): OrganizationReference { const r = bag(value); return { id: uuid(r.id), name: text(r.name), enabled: bool(r.enabled) }; }
export function organizationKind(value: unknown): OrganizationMaintenanceKind { if (typeof value !== "string" || !kinds.includes(value)) invalid(); return value as OrganizationMaintenanceKind; }
export function parseOrganizationDetailQuery(input: unknown): string {
  if (!input || typeof input !== "object" || Array.isArray(input) || Object.getPrototypeOf(input) !== Object.prototype
    || Object.keys(input).length !== 1 || !Object.hasOwn(input, "id")) invalid();
  try { return uuid((input as Record<string, unknown>).id); } catch { return invalid(); }
}
export function parseOrganizationListQuery(input: unknown, kind: OrganizationMaintenanceKind): OrganizationReadListQuery {
  organizationKind(kind);
  if (!input || typeof input !== "object" || Array.isArray(input) || Object.getPrototypeOf(input) !== Object.prototype) invalid();
  const r = input as Record<string, unknown>, filtered = kind === "STAFF" && Object.hasOwn(r, "role");
  const loginFiltered = kind === "STAFF" && Object.hasOwn(r, "loginStatus");
  const methodFiltered = kind === "PAYMENT_ACCOUNT" && Object.hasOwn(r, "paymentMethodId");
  const keys = ["search", "status", "hallId", "page", "pageSize", ...(filtered ? ["role"] : []), ...(loginFiltered ? ["loginStatus"] : []), ...(methodFiltered ? ["paymentMethodId"] : [])];
  if (Object.keys(r).length !== keys.length || !keys.every(k => Object.hasOwn(r, k)) || typeof r.search !== "string" || r.search.length > 200 || r.search.includes("\0")
    || !["normal", "disabled", "all"].includes(r.status as string) || typeof r.page !== "number" || !Number.isSafeInteger(r.page) || r.page < 1
    || (r.pageSize !== 20 && r.pageSize !== 50 && r.pageSize !== 100) || !Number.isSafeInteger((r.page - 1) * r.pageSize)) invalid();
  if (filtered && r.role !== "" && r.role !== "ADMIN" && r.role !== "FINANCE" && r.role !== "WAREHOUSE" && r.role !== "SALESPERSON") invalid();
  if (loginFiltered && r.loginStatus !== "" && r.loginStatus !== "open" && r.loginStatus !== "closed") invalid();
  let hallId: string | null = null;
  try { if (r.hallId !== null) { if (typeof r.hallId !== "string") invalid(); hallId = entityId("hall", r.hallId); } } catch { invalid(); }
  if (kind === "PAYMENT_METHOD" && hallId !== null) invalid();
  let paymentMethodId: string | null = null;
  if (methodFiltered && r.paymentMethodId !== null) {
    try { if (typeof r.paymentMethodId !== "string") invalid(); paymentMethodId = entityId("paymentMethod", r.paymentMethodId); } catch { invalid(); }
  }
  const query: OrganizationListQuery = { search: r.search, status: r.status as OrganizationListQuery["status"], hallId, page: r.page, pageSize: r.pageSize };
  return { ...query, ...(filtered ? { role: r.role as StaffRoleFilter } : {}), ...(loginFiltered ? { loginStatus: r.loginStatus as StaffLoginStatusFilter } : {}), ...(methodFiltered ? { paymentMethodId } : {}) };
}
export function projectOrganizationRecord(input: unknown, kind: OrganizationMaintenanceKind): OrganizationMaintenanceRecord {
  const r = bag(input); requireDomain(r.kind === kind, "INVALID_DATABASE_VALUE", "Mismatched settings kind");
  const base = { id: uuid(r.id), version: version(r.version), createdAt: stamp(r.createdAt), updatedAt: stamp(r.updatedAt) };
  if (kind !== "ACCOUNT") requireDomain(base.createdAt === null && base.updatedAt === null, "INVALID_DATABASE_VALUE", "Native settings table has no creation timestamp");
  switch (kind) {
    case "HALL": {
      const warehouse = r.defaultSalesWarehouse === null ? null : bag(r.defaultSalesWarehouse);
      const hasCashierMode = Object.hasOwn(r, "cashierMode") && r.cashierMode !== undefined;
      const hasAllowNeg = Object.hasOwn(r, "allowNegativeStock") && r.allowNegativeStock !== undefined;
      if (hasCashierMode) requireDomain(r.cashierMode === "MALL" || r.cashierMode === "SELF", "INVALID_DATABASE_VALUE", "Invalid hall cashier mode");
      if (hasAllowNeg) requireDomain(typeof r.allowNegativeStock === "boolean", "INVALID_DATABASE_VALUE", "Invalid hall negative stock policy");
      return { ...base, kind, name: text(r.name), enabled: bool(r.enabled), defaultCustomer: r.defaultCustomer === null ? null : ref(r.defaultCustomer),
        defaultSalesWarehouse: warehouse === null ? null : { ...ref(warehouse), hallId: uuid(warehouse.hallId) },
        ...(hasCashierMode ? { cashierMode: r.cashierMode as HallCashierMode } : {}),
        ...(hasAllowNeg ? { allowNegativeStock: r.allowNegativeStock as boolean } : {}) };
    }
    case "WAREHOUSE": return { ...base, kind, name: text(r.name), enabled: bool(r.enabled), hall: ref(r.hall) };
    case "STAFF": {
      const a = r.account === null ? null : bag(r.account);
      const departureDate = r.departureDate === undefined ? null : r.departureDate;
      requireDomain(departureDate === null || validateCalendarDate(departureDate), "INVALID_DATABASE_VALUE", "Invalid staff departure date");
      requireDomain(r.contact === null || typeof r.contact === "string", "INVALID_DATABASE_VALUE", "Invalid staff contact");
      const role = text(r.role);
      const hasRoles = Object.hasOwn(r, "roles");
      const rawRoles = hasRoles && Array.isArray(r.roles) && r.roles.every(v => typeof v === "string" && v.trim().length > 0) ? r.roles as string[] : null;
      const roles = hasRoles ? (tryNormalizeStaffRoles(r.roles) ?? (rawRoles && rawRoles.length === 1 && rawRoles[0] === role ? Object.freeze([role]) : null)) : tryNormalizeStaffRoles([role]);
      requireDomain(!hasRoles || roles !== null, "INVALID_DATABASE_VALUE", "Invalid staff roles");
      const hasLoginPassword = a !== null && Object.hasOwn(a, "loginPassword");
      if (hasLoginPassword) requireDomain(a.loginPassword === null || typeof a.loginPassword === "string", "INVALID_DATABASE_VALUE", "Invalid account login password");
      return { ...base, kind, name: text(r.name), hall: r.hall === null ? null : ref(r.hall), role, ...(hasRoles && roles ? { roles } : {}), contact: r.contact as string | null, employmentStatus: text(r.employmentStatus), ...(Object.hasOwn(r,"departureDate") ? {departureDate: departureDate as string | null} : {}),
        account: a === null ? null : { id: uuid(a.id), loginName: text(a.loginName), loginEnabled: bool(a.loginEnabled), authVersion: version(a.authVersion), version: version(a.version), ...(hasLoginPassword ? { loginPassword: a.loginPassword as string | null } : {}) } };
    }
    case "ACCOUNT": {
      const s = bag(r.staff); requireDomain(base.createdAt !== null && base.updatedAt !== null, "INVALID_DATABASE_VALUE", "Actual account timestamps required");
      const role = text(s.role);
      const hasRoles = Object.hasOwn(s, "roles");
      const rawRoles = hasRoles && Array.isArray(s.roles) && s.roles.every(v => typeof v === "string" && v.trim().length > 0) ? s.roles as string[] : null;
      const roles = hasRoles ? (tryNormalizeStaffRoles(s.roles) ?? (rawRoles && rawRoles.length === 1 && rawRoles[0] === role ? Object.freeze([role]) : null)) : tryNormalizeStaffRoles([role]);
      requireDomain(!hasRoles || roles !== null, "INVALID_DATABASE_VALUE", "Invalid account staff roles");
      const hasLoginPassword = Object.hasOwn(r, "loginPassword");
      if (hasLoginPassword) requireDomain(r.loginPassword === null || typeof r.loginPassword === "string", "INVALID_DATABASE_VALUE", "Invalid account login password");
      return { ...base, kind, loginName: text(r.loginName), loginEnabled: bool(r.loginEnabled), authVersion: version(r.authVersion), ...(hasLoginPassword ? { loginPassword: r.loginPassword as string | null } : {}), staff: {
        id: uuid(s.id), name: text(s.name), role, ...(hasRoles && roles ? { roles } : {}), employmentStatus: text(s.employmentStatus), hallId: s.hallId === null ? null : uuid(s.hallId) } };
    }
    case "PAYMENT_METHOD": return { ...base, kind, name: text(r.name), enabled: bool(r.enabled) };
    case "PAYMENT_ACCOUNT": {
      requireDomain(Array.isArray(r.halls) && r.halls.length <= 5000, "INVALID_DATABASE_VALUE", "Invalid bounded account hall references");
      const halls = r.halls.map(ref), ids = new Set(halls.map(h => h.id)); requireDomain(ids.size === halls.length, "INVALID_DATABASE_VALUE", "Duplicate account/hall relation");
      const details: Record<string, string | null> = {};
      for (const key of ["bankName", "bankAccountName", "bankCardNumber", "note"]) {
        if (!Object.hasOwn(r, key)) continue;
        const value = r[key];
        requireDomain(value === null || typeof value === "string", "INVALID_DATABASE_VALUE", "Invalid payment account detail");
        details[key] = value;
      }
      return { ...base, kind, name: text(r.name), enabled: bool(r.enabled), paymentMethod: ref(r.paymentMethod), halls, ...details };
    }
  }
}

function validateCalendarDate(value:unknown):value is string {
  if (typeof value !== "string" || !/^[0-9]{4}-[0-9]{2}-[0-9]{2}$/.test(value)) return false;
  const [y,m,d] = value.split("-").map(Number);
  if (!y || !m || !d || m > 12 || d > 31) return false;
  const leap = y % 4 === 0 && (y % 100 !== 0 || y % 400 === 0);
  return d <= [31,leap?29:28,31,30,31,30,31,31,30,31,30,31][m - 1]!;
}

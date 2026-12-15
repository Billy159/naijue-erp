export const STAFF_ROLES = Object.freeze(["ADMIN", "WAREHOUSE", "FINANCE", "SALESPERSON"] as const);
export type StaffRole = (typeof STAFF_ROLES)[number];

export interface RoleSubject {
  readonly role: string;
  readonly roles?: readonly string[] | undefined;
}

const ROLE_ORDER = new Map<string, number>(STAFF_ROLES.map((role, index) => [role, index]));

export function isStaffRole(value: unknown): value is StaffRole {
  return typeof value === "string" && ROLE_ORDER.has(value);
}

export function normalizeStaffRoles(input: readonly string[]): readonly StaffRole[] {
  if (!Array.isArray(input) || input.length === 0) {
    throw new RangeError("At least one staff role is required");
  }
  const unique = new Set<StaffRole>();
  for (const item of input) {
    if (!isStaffRole(item)) {
      throw new RangeError(`Unsupported staff role: ${String(item)}`);
    }
    unique.add(item);
  }
  return Object.freeze([...unique].sort((a, b) => ROLE_ORDER.get(a)! - ROLE_ORDER.get(b)!));
}

export function tryNormalizeStaffRoles(input: unknown): readonly StaffRole[] | null {
  if (!Array.isArray(input) || input.length === 0) return null;
  const unique = new Set<StaffRole>();
  for (const item of input) {
    if (!isStaffRole(item)) return null;
    unique.add(item);
  }
  return Object.freeze([...unique].sort((a, b) => ROLE_ORDER.get(a)! - ROLE_ORDER.get(b)!));
}

export function resolveStaffRoles(role: string, roles?: readonly string[] | null): readonly StaffRole[] {
  if (Array.isArray(roles) && roles.length > 0) {
    return normalizeStaffRoles(roles);
  }
  return normalizeStaffRoles([role]);
}

export function primaryStaffRole(roles: readonly StaffRole[]): StaffRole {
  if (roles.length === 0) throw new RangeError("At least one staff role is required");
  return roles[0]!;
}

export function sameStaffRoles(left: readonly string[], right: readonly string[]): boolean {
  return left.length === right.length && left.every((value, index) => value === right[index]);
}

export function subjectRoles(subject: RoleSubject | null | undefined): readonly StaffRole[] {
  if (!subject) return Object.freeze([]);
  const normalized = tryNormalizeStaffRoles(subject.roles);
  if (normalized) return normalized;
  return isStaffRole(subject.role) ? Object.freeze([subject.role]) : Object.freeze([]);
}

export function hasStaffRole(subject: RoleSubject | null | undefined, role: StaffRole): boolean {
  return subjectRoles(subject).includes(role);
}

export function hasAnyStaffRole(subject: RoleSubject | null | undefined, ...targets: readonly StaffRole[]): boolean {
  const actual = subjectRoles(subject);
  return targets.some(role => actual.includes(role));
}

export function requiresHallForRoles(roles: readonly string[]): boolean {
  return roles.includes("SALESPERSON");
}

/**
 * True if and only if the subject holds strictly the SALESPERSON role (and no broader
 * ADMIN, WAREHOUSE, or FINANCE roles). Use for row-level data isolation where multi-role
 * staff (such as FINANCE + SALESPERSON) retain company-wide visibility.
 */
export function isSalespersonOnly(subject: RoleSubject | null | undefined): boolean {
  const actual = subjectRoles(subject);
  return actual.length === 1 && actual[0] === "SALESPERSON";
}

/**
 * Operational role for document/supply-chain permissions where ADMIN > WAREHOUSE > SALESPERSON > FINANCE.
 * For example, a staff member holding both FINANCE and SALESPERSON operates sales/transfers as SALESPERSON
 * while also accessing all FINANCE features.
 */
export function effectiveOperationalRole(subject: RoleSubject | null | undefined): StaffRole | null {
  const actual = subjectRoles(subject);
  if (actual.includes("ADMIN")) return "ADMIN";
  if (actual.includes("WAREHOUSE")) return "WAREHOUSE";
  if (actual.includes("SALESPERSON")) return "SALESPERSON";
  if (actual.includes("FINANCE")) return "FINANCE";
  return null;
}

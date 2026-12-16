import { DomainError } from "../../domain/src/errors.ts";
import type { AuthenticationPolicy, PasswordCodec } from "../../authentication/src/ports.ts";
import type { CredentialRequestTag, MaintenanceJsonObject } from "./maintenance-commit-ports.ts";
export interface AccountMaintenanceRecord {
  readonly id: string;
  readonly staffId: string;
  readonly loginName: string;
  readonly loginEnabled: boolean;
  readonly mustChangePassword?: boolean;
  readonly authVersion: number;
  readonly version: number;
  readonly createdAt: string;
  readonly updatedAt: string;
}
export type AccountMaintenanceCommand = { readonly requestKey: string } & (
  { readonly action: "CREATE"; readonly values: { readonly staffId: string; readonly loginName: string; readonly loginEnabled: boolean; readonly password: string } }
  | { readonly action: "EDIT"; readonly id: string; readonly expectedVersion: number; readonly values: { readonly loginName: string; readonly loginEnabled: boolean } }
  | { readonly action: "DISABLE" | "RESTORE"; readonly id: string; readonly expectedVersion: number }
  | { readonly action: "RESET_PASSWORD"; readonly id: string; readonly expectedVersion: number; readonly password: string }
);
export interface AccountMaintenanceCredentials {
  readonly passwords: PasswordCodec;
  readonly credentialRequestTag: CredentialRequestTag;
  readonly assertNewPassword: AuthenticationPolicy["assertNewPassword"];
}
export function accountMaintenanceFacts(row: AccountMaintenanceRecord): MaintenanceJsonObject {
  return {
    id: row.id,
    staff_id: row.staffId,
    login_name: row.loginName,
    login_enabled: row.loginEnabled,
    auth_version: row.authVersion,
    version: row.version,
    created_at: row.createdAt,
    updated_at: row.updatedAt
  };
}
function invalid(): never {
  throw new DomainError("INVALID_ACCOUNT_COMMAND", "Invalid account maintenance command");
}
export function accountLoginName(value: unknown): string {
  if (typeof value !== "string" || !value.trim() || value.includes("\0") || Buffer.byteLength(value, "utf8") > 256) invalid();
  return value;
}
export function accountPassword(value: unknown): string {
  if (typeof value !== "string" || !value || /[\0\r\n]/.test(value) || Buffer.byteLength(value, "utf8") > 1024) invalid();
  return value;
}

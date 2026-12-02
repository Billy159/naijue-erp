import type { EntityId } from "../../domain/src/values.ts";

export interface AuthenticationAccount {
  readonly accountId: EntityId<"account">;
  readonly staffId: EntityId<"staff">;
  readonly loginName: string;
  readonly staffName?: string;
  readonly passwordHash: string;
  readonly loginEnabled: boolean;
  readonly authVersion: number;
  readonly role: string;
  readonly employmentStatus: string;
  readonly hallId: EntityId<"hall"> | null;
  readonly hallEnabled: boolean | null;
}
export interface AuthenticationSession {
  readonly tokenHash: string;
  readonly accountId: EntityId<"account">;
  readonly authVersion: number;
  readonly createdAt: string;
  readonly expiresAt: string;
  readonly revokedAt: string | null;
}
export interface AuthenticationLoginSnapshot {
  readonly accountId: EntityId<"account">;
  readonly loginName: string;
  readonly passwordHash: string;
  readonly authVersion: number;
}
export interface AuthenticationPasswordChangeSnapshot {
  readonly account: AuthenticationAccount;
  readonly session: AuthenticationSession;
}
export interface AuthenticationSessionSnapshot {
  readonly account: Omit<AuthenticationAccount, 'passwordHash'>;
  readonly session: AuthenticationSession;
}
export interface AuthenticationTransaction {
  findAccountByLogin(loginName: string): Promise<AuthenticationAccount | undefined>;
  getAccount(accountId: EntityId<"account">): Promise<AuthenticationAccount | undefined>;
  getSession(tokenHash: string): Promise<AuthenticationSession | undefined>;
  lockSession(tokenHash: string, accountId: EntityId<"account">): Promise<AuthenticationSession | undefined>;
  insertSession(session: AuthenticationSession): Promise<void>;
  revokeSession(tokenHash: string, revokedAt: string): Promise<void>;
  changePassword(accountId: EntityId<"account">, expectedAuthVersion: number, expectedPasswordHash: string, passwordHash: string, changedAt: string): Promise<boolean>;
}
export interface AuthenticationStore {
  readSessionSnapshot?(tokenHash: string): Promise<AuthenticationSessionSnapshot | undefined>;
  readLoginSnapshot(loginName: string): Promise<AuthenticationLoginSnapshot | undefined>;
  readPasswordChangeSnapshot(tokenHash: string): Promise<AuthenticationPasswordChangeSnapshot | undefined>;
  transaction<T>(work: (tx: AuthenticationTransaction) => Promise<T>, onOutcome?: (known: boolean) => void): Promise<T>;
}
export interface AuthenticationReadOnlyStore extends AuthenticationStore {
  readSessionSnapshot(tokenHash: string): Promise<AuthenticationSessionSnapshot | undefined>;
}
export type AuthenticationLoginTransaction = Pick<AuthenticationTransaction, 'getAccount' | 'insertSession'>;
export interface BorrowedAuthenticationLoginOperations {
  readLoginSnapshot(loginName: string): Promise<AuthenticationLoginSnapshot | undefined>;
  withLockedAccount<T>(work: (tx: AuthenticationLoginTransaction) => Promise<T>): Promise<T>;
}
export interface BorrowedAuthenticationLoginStore {
  runInCurrentTransaction(work: (operations: BorrowedAuthenticationLoginOperations) => Promise<void>): Promise<void>;
}
export type BorrowedAuthenticationIssuance =
  { readonly kind: 'PARENT_HELD_CAPACITY'; readonly assertValid: () => void }
  | { readonly kind: 'ISOLATED_SYNTHETIC_NO_CAPACITY_POLICY' };
export interface BorrowedAuthenticationDependencies {
  readonly store: BorrowedAuthenticationLoginStore;
  readonly now: () => string;
  readonly policy: AuthenticationPolicy;
  readonly passwords: AuthenticationPasswordWork;
  readonly issuance: BorrowedAuthenticationIssuance;
}
export interface BorrowedAuthenticationCredentials {
  readonly loginName: string;
  readonly password: string;
  readonly accountId: EntityId<'account'>;
  readonly staffId: EntityId<'staff'>;
}
export interface ProvisionalAuthenticationSession {
  readonly state: 'PROVISIONAL_CURRENT_TRANSACTION';
  readonly token: string;
  readonly principal: AuthenticationPrincipal;
  readonly expiresAt: string;
}
export interface PasswordCodec {
  hash(password: string): Promise<string>;
  verify(password: string, encoded: string): Promise<boolean>;
}
export type PasswordWorkKind = "login" | "authenticated";
export interface AuthenticationPasswordWork {
  verify(password: string, encoded: string | undefined, kind: PasswordWorkKind, signal?: AbortSignal): Promise<boolean>;
  hash(password: string, signal?: AbortSignal): Promise<string>;
}
export interface AuthenticationPolicy {
  readonly sessionTtlSeconds: number;
  readonly activeEmploymentStatuses: readonly string[];
  readonly roleHallScopes: Readonly<Record<string, "OPTIONAL_HALL" | "REQUIRED_HALL">>;
  readonly assertNewPassword: (password: string) => void | Promise<void>;
}
export interface AuthenticationDependencies {
  readonly store: AuthenticationStore;
  readonly now: () => string;
  readonly policy: AuthenticationPolicy;
  readonly passwords: AuthenticationPasswordWork;
  readonly sessionAdmission?: {
    acquire(signal?: AbortSignal): Promise<{ assertValid(): void; release(): void; assertOperational?(): Promise<void>; complete?(known: boolean): Promise<void> }>;
  };
}
export interface AuthenticationPrincipal {
  readonly accountId: EntityId<"account">;
  readonly staffId: EntityId<"staff">;
  readonly loginName: string;
  readonly staffName?: string;
  readonly role: string;
  readonly hallId: EntityId<"hall"> | null;
  readonly authVersion: number;
}

import { DomainError, requireDomain } from '../../domain/src/index.ts';
import { entityId, decimalToMinor, type EntityId } from '../../domain/src/index.ts';
import type { ActorContext } from './sales-service.ts';

export function plainRecord(value: unknown, keys: readonly string[], onInvalid: () => never, allowNullPrototype = false): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) onInvalid();
  const proto = Object.getPrototypeOf(value);
  if (proto !== Object.prototype && !(allowNullPrototype && proto === null)) onInvalid();
  const row = value as Record<string, unknown>;
  if (Object.keys(row).length !== keys.length || !keys.every(k => Object.hasOwn(row, k))) onInvalid();
  return row;
}
export function checkedActor(actor: ActorContext, message = "Invalid trusted actor"): ActorContext {
  try { if (!actor || !Object.hasOwn(actor, "hallId")) throw new Error("Missing hall fact"); return Object.freeze({ accountId: entityId("account", actor.accountId), hallId: actor.hallId === null ? null : entityId("hall", actor.hallId) }); }
  catch { throw new Error(message); }
}
export interface RoleActorContext extends ActorContext { readonly role: "ADMIN" | "WAREHOUSE" | "SALESPERSON" }
export function checkedRoleActor<T extends RoleActorContext>(actor: T, message = "Invalid trusted role actor", options: { readonly roleMessage?: string; readonly identityMessage?: string } = {}): T {
  if (!actor || typeof actor !== "object" || !["accountId", "hallId", "role"].every(k => Object.hasOwn(actor, k))) throw new Error(message);
  if (!["ADMIN", "WAREHOUSE", "SALESPERSON"].includes(actor.role)) throw new Error(options.roleMessage ?? message);
  try { return Object.freeze({ accountId: entityId("account", actor.accountId), hallId: actor.hallId === null ? null : entityId("hall", actor.hallId), role: actor.role }) as T; }
  catch { throw new Error(options.identityMessage ?? message); }
}
function defaultInvalid(): never { throw new DomainError("INVALID_PARTY_INPUT", "Request does not match the maintenance contract"); }
export const checkedRequestKey = (input: unknown, onInvalid: () => never = defaultInvalid): string => { if (typeof input !== "string" || !/^[A-Za-z0-9._:-]{1,200}$/.test(input)) onInvalid(); return input; };
export const checkedNonBlankName = (input: unknown, onInvalid: () => never = defaultInvalid): string => { if (typeof input !== "string" || !input.trim().length || input.includes("\0") || input.length > 2048) onInvalid(); return input; };
export const assertSignalActive = (signal: AbortSignal, code: string, message: string, strictInstance = false): void => { if (strictInstance && !(signal instanceof AbortSignal)) throw new TypeError("An explicit AbortSignal is required"); if (signal.aborted) throw new DomainError(code, message); };
export function checkedActionTimestamp(value: string, normalizeMicros = false): string {
  if (normalizeMicros) {
    const m = /^(\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d)(?:\.(\d{1,6}))?(Z|[+-]\d\d:\d\d)$/.exec(value);
    requireDomain(m && Number.isFinite(Date.parse(value)), "INVALID_ACTION_TIME", "Trusted exact time required");
    return `${new Date(value).toISOString().slice(0, 19)}.${(m[2] ?? "").padEnd(6, "0")}Z`;
  }
  requireDomain(typeof value === "string" && Number.isFinite(Date.parse(value)) && /(?:Z|[+-]\d{2}:\d{2})$/.test(value), "INVALID_ACTION_TIME", "Trusted completion time required");
  return value;
}
export const canonicalValuesEqual = (left: unknown, right: unknown): boolean => canonicalRequestValue(left) === canonicalRequestValue(right);
export type CheckedAccountId = EntityId<"account">;
export function parseSearchPage<S extends number>(value: unknown, pageSizes: readonly S[], onInvalid: () => never, maxSearch = 200): { readonly search: string; readonly page: number; readonly pageSize: S } {
  const row = plainRecord(value, ["search", "page", "pageSize"], onInvalid);
  if (typeof row.search !== "string" || row.search.length > maxSearch || /[\u0000-\u001f\u007f]/u.test(row.search) || !Number.isSafeInteger(row.page) || (row.page as number) < 1 || !pageSizes.includes(row.pageSize as S) || !Number.isSafeInteger(((row.page as number) - 1) * (row.pageSize as number))) onInvalid();
  return { search: row.search as string, page: row.page as number, pageSize: row.pageSize as S };
}
export function parseUuid(value: unknown, kind: Parameters<typeof entityId>[0], onInvalid: () => never): string {
  if (typeof value !== "string") onInvalid();
  try { return entityId(kind, value); } catch { return onInvalid(); }
}
export function canonicalRequestValue(value: unknown): string {
  const seen = new Set<object>();
  const encode = (item: unknown): string => {
    if (item === null) return "null;";
    if (typeof item === "string") return "s" + JSON.stringify(item);
    if (typeof item === "bigint") return "i" + item.toString() + ";";
    if (typeof item === "boolean") return item ? "true;" : "false;";
    if (typeof item === "number") { requireDomain(Number.isSafeInteger(item), "INVALID_REQUEST", "Request numbers must be safe integers"); return "n" + item.toString() + ";"; }
    requireDomain(typeof item === "object" && !seen.has(item), "INVALID_REQUEST", "Unsupported or cyclic request value");
    seen.add(item);
    let result: string;
    if (Array.isArray(item)) result = "[" + item.map(encode).join(",") + "]";
    else { requireDomain(Object.getPrototypeOf(item) === Object.prototype, "INVALID_REQUEST", "Only plain request objects are supported"); const rec = item as Record<string, unknown>; result = "{" + Object.keys(rec).sort().map(key => JSON.stringify(key) + ":" + encode(rec[key])).join(",") + "}"; }
    seen.delete(item); return result;
  };
  return encode(value);
}
let hashFn: ((input: string) => string) | null = null;
export function requestHash(value: unknown): string {
  if (!hashFn) {
    const crypto = (process as unknown as { getBuiltinModule?: (id: string) => { createHash: (alg: string) => { update: (s: string) => { digest: (enc: string) => string } } } }).getBuiltinModule?.("node:crypto");
    if (!crypto) throw new Error("requestHash requires Node.js runtime.");
    hashFn = input => crypto.createHash("sha256").update(input).digest("hex");
  }
  return hashFn(canonicalRequestValue(value));
}
export const DOCUMENT_PREPARE_MAX_REQUEST_BYTES = 131_072, DOCUMENT_COMMAND_MAX_REQUEST_BYTES = 524_288, DOCUMENT_PREPARED_RESPONSE_MAX_BYTES = DOCUMENT_COMMAND_MAX_REQUEST_BYTES - 1_024, DOCUMENT_PREPARE_MAX_LINES = 200, DOCUMENT_PREPARE_MAX_NOTE_LENGTH = 10_000;
export function documentJsonByteLength(value: unknown): number {
  const json = JSON.stringify(value, (_k, item: unknown) => typeof item === "bigint" ? item.toString() : item);
  if (json === undefined) throw new TypeError("Document payload must be JSON serializable");
  return new TextEncoder().encode(json).byteLength;
}
export const documentPreparedDraftFitsSaveBudget = (draft: unknown): boolean => documentJsonByteLength(draft) <= DOCUMENT_PREPARED_RESPONSE_MAX_BYTES && documentJsonByteLength({ action: "SAVE", requestKey: "K".repeat(200), expectedVersion: Number.MAX_SAFE_INTEGER, draft }) <= DOCUMENT_COMMAND_MAX_REQUEST_BYTES;
export interface DocumentSpecification { readonly productId: string; readonly colorId: string; readonly fitId: string; readonly sizeId: string }
export type DocumentSkuSelection = { readonly skuId: string; readonly spec?: never } | { readonly spec: DocumentSpecification; readonly skuId?: never };
export interface DocumentSpecificationSaveScope { readonly kind: 'SALES' | 'TRANSFER'; readonly documentId: string; readonly operationId: string; readonly actor: ActorContext; readonly completedAt: string }
export interface DocumentSpecificationResolution { readonly scope: DocumentSpecificationSaveScope; readonly selections: readonly DocumentSkuSelection[]; readonly newId: (kind: 'sku' | 'operation' | 'barcode') => string }
export function parseDocumentSkuSelection(input: unknown): DocumentSkuSelection {
  requireDomain(input !== null && typeof input === 'object' && Object.getPrototypeOf(input) === Object.prototype, 'INVALID_HTTP_INPUT', 'Explicit SKU or product specification required');
  const row = input as Record<string, unknown>; requireDomain(Object.keys(row).length === 1, 'INVALID_HTTP_INPUT', 'Select exactly one native SKU or specification');
  if (Object.hasOwn(row, 'skuId')) { requireDomain(typeof row.skuId === 'string', 'INVALID_HTTP_INPUT', 'Actual SKU identity required'); return Object.freeze({ skuId: entityId('sku', row.skuId) }); }
  requireDomain(Object.hasOwn(row, 'spec'), 'INVALID_HTTP_INPUT', 'Own specification data required');
  const value = row.spec as Record<string, unknown>;
  requireDomain(value !== null && typeof value === 'object' && Object.getPrototypeOf(value) === Object.prototype && Object.keys(value).length === 4, 'INVALID_HTTP_INPUT', 'Exact product/color/fit/size selection required');
  const out: Record<string, string> = {};
  for (const [key, kind] of [['productId', 'product'], ['colorId', 'color'], ['fitId', 'fit'], ['sizeId', 'size']] as const) { requireDomain(Object.hasOwn(value, key) && typeof value[key] === 'string', 'INVALID_HTTP_INPUT', 'Actual specification identities required'); out[key] = entityId(kind, value[key] as string); }
  return Object.freeze({ spec: Object.freeze(out as unknown as DocumentSpecification) });
}
export const documentCreatedSkuCode = (skuId: string): string => `NJNEW-${entityId('sku', skuId).replaceAll('-', '')}`;
export type RuntimeDocumentKind = "SALES" | "TRANSFER";
export interface RuntimeDocumentNumberInput { readonly kind: RuntimeDocumentKind; readonly documentId: EntityId<"sales"> | EntityId<"transfer">; readonly actorAccountId: EntityId<"account"> }
export interface RuntimeDocumentNumberTransaction { reserveRuntimeDocumentNumber?(input: RuntimeDocumentNumberInput): Promise<string>; assertRuntimeDocumentNumber?(input: RuntimeDocumentNumberInput & { readonly number: string }): Promise<void> }
export function checkedRuntimeDocumentNumberInput(input: RuntimeDocumentNumberInput): RuntimeDocumentNumberInput {
  requireDomain(input?.kind === "SALES" || input?.kind === "TRANSFER", "INVALID_DOCUMENT_NUMBER", "Known document number family required");
  return Object.freeze({ kind: input.kind, documentId: input.kind === "SALES" ? entityId("sales", input.documentId) : entityId("transfer", input.documentId), actorAccountId: entityId("account", input.actorAccountId) });
}
export function checkedAllocatedDocumentNumber(kind: RuntimeDocumentKind, value: unknown): string {
  requireDomain(kind === "SALES" || kind === "TRANSFER", "INVALID_DOCUMENT_NUMBER", "Known document number family required");
  const prefix = kind === "SALES" ? "V2-XS-" : "V2-DB-";
  requireDomain(typeof value === "string" && value.startsWith(prefix), "INVALID_DOCUMENT_NUMBER", "Expected database document number prefix");
  const digits = value.slice(prefix.length);
  requireDomain(/^\d{12,19}$/.test(digits) && BigInt(digits) > 0n && BigInt(digits) <= 9223372036854775807n && digits === BigInt(digits).toString().padStart(12, "0"), "INVALID_DOCUMENT_NUMBER", "Full positive bigint suffix with minimum twelve digits required");
  return value;
}
export function sourceConfirmedCreateDocumentNumber(kind: "SALE" | "TRANSFER", documentId: string, sourceNumber?: unknown): string {
  requireDomain(kind === "SALE" || kind === "TRANSFER", "INVALID_BUSINESS_TYPE", "Unsupported document kind");
  entityId(kind === "SALE" ? "sales" : "transfer", documentId);
  return typeof sourceNumber === "string" && sourceNumber.trim() && !/^(?:unsaved-|草稿-)/.test(sourceNumber) ? sourceNumber.trim() : `V2-${kind === "SALE" ? "XS" : "DB"}-${documentId.slice(0, 8)}`;
}
export function awaitRead<T>(work: Promise<T>, signal: AbortSignal, cancelled: () => Error, onAbort?: () => void): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    let done = false;
    const abort = () => { if (done) return; done = true; signal.removeEventListener('abort', abort); try { onAbort?.(); } catch {} reject(cancelled()); };
    signal.addEventListener('abort', abort, { once: true });
    work.then(v => { if (!done) { done = true; signal.removeEventListener('abort', abort); resolve(v); } }, e => { if (!done) { done = true; signal.removeEventListener('abort', abort); reject(e); } });
    if (signal.aborted) abort();
  });
}
export async function acquireReadClient<T extends { release(error?: Error | boolean): void }>(pool: { connect(): Promise<T> }, signal: AbortSignal, cancelled: () => Error): Promise<T> {
  if (signal.aborted) throw cancelled();
  let abandoned = false, observed: T | undefined, released = false; const pending = pool.connect();
  const release = () => { if (observed && !released) { released = true; try { observed.release(cancelled()); } catch {} } };
  void pending.then(c => { observed = c; if (abandoned) release(); }, () => {});
  return awaitRead(pending, signal, cancelled, () => { abandoned = true; release(); });
}
export function diffMaintenanceFacts(prev: MaintenanceJsonObject | null, next: MaintenanceJsonObject): { readonly before: Record<string, MaintenanceJsonValue>; readonly after: Record<string, MaintenanceJsonValue> } {
  const before: Record<string, MaintenanceJsonValue> = {}, after: Record<string, MaintenanceJsonValue> = {};
  for (const [k, v] of Object.entries(next)) if (prev === null || !canonicalValuesEqual(v, prev[k])) { after[k] = v; if (prev !== null) before[k] = prev[k]!; }
  return { before, after };
}
export function assertMaintenanceResultMatches(res: MaintenanceResult, exp: { readonly kind: MaintenanceKind; readonly targetId: string; readonly operationId: string; readonly version: number }, msg: string): void {
  requireDomain(res.kind === exp.kind && res.targetId === exp.targetId && res.operationId === exp.operationId && res.version === exp.version, "INVALID_DATABASE_VALUE", msg);
}
export async function readAuthorizedMaintenanceReceipt<K extends MaintenanceKind>(evidence: MaintenanceEvidenceSession, actor: ActorContext, kind: K, requestKey: string, authorize: (evidence: MaintenanceEvidenceSession, actor: ActorContext, action: string) => Promise<void>, options: { readonly authorizeBeforeLookup?: boolean; readonly notFoundMessage?: string } = {}): Promise<{ readonly requestKey: string; readonly action: string; readonly status: "COMMITTED"; readonly completedAt: string; readonly result: MaintenanceResult }> {
  if (options.authorizeBeforeLookup) await authorize(evidence, actor, "RECEIPT");
  const receipt = await evidence.getReceipt(actor.accountId, requestKey, kind);
  if (!options.authorizeBeforeLookup) await authorize(evidence, actor, "RECEIPT");
  requireDomain(receipt && receipt.result.kind === kind, "RECEIPT_NOT_FOUND", options.notFoundMessage ?? "Original receipt unavailable");
  await authorize(evidence, actor, receipt.action);
  return { requestKey, action: receipt.action, status: "COMMITTED" as const, completedAt: receipt.completedAt, result: receipt.result };
}
export const maintenanceKinds = ["PRODUCT", "CATEGORY", "COLOR", "FIT", "HALL", "WAREHOUSE", "STAFF", "ACCOUNT", "PAYMENT_METHOD", "PAYMENT_ACCOUNT"] as const;
export type MaintenanceKind = typeof maintenanceKinds[number];
export type CredentialRequestTag = (password: string) => string;
export interface MaintenanceAccountSafetyEvidence { readonly id: string; readonly staff_id: string; readonly login_name: string; readonly login_enabled: boolean; readonly auth_version: number; readonly version: number; readonly created_at: string | null; readonly updated_at: string | null }
export const maintenanceReadIntents = Object.freeze(["RECEIPT", "DETAIL", "CANDIDATES", "LIST"] as const);
export type MaintenanceJsonValue = string | number | boolean | null | readonly MaintenanceJsonValue[] | { readonly [key: string]: MaintenanceJsonValue };
export interface MaintenanceJsonObject { readonly [key: string]: MaintenanceJsonValue }
export interface MaintenanceResult { readonly operationId: string; readonly kind: MaintenanceKind; readonly targetId: string; readonly version: number }
export interface MaintenanceReceipt { readonly requestHash: string; readonly action: string; readonly result: MaintenanceResult; readonly completedAt: string }
export interface MaintenanceCompletion { readonly operationId: string; readonly actorAccountId: string; readonly requestKey: string; readonly requestHash: string; readonly kind: MaintenanceKind; readonly action: string; readonly targetId: string; readonly oldVersion: number | null; readonly newVersion: number; readonly beforeValues: MaintenanceJsonObject | null; readonly afterValues: MaintenanceJsonObject; readonly completedAt: string }
export interface MaintenanceEvidenceSession { assertAllowed(actor: ActorContext, kind: MaintenanceKind, action: string): Promise<void>; getReceipt(actorAccountId: string, requestKey: string, kind: MaintenanceKind): Promise<MaintenanceReceipt | undefined>; prepare?(input: MaintenanceCompletion): Promise<void>; complete(input: MaintenanceCompletion): Promise<MaintenanceResult> }
export const maintenanceActions: Readonly<Record<MaintenanceKind, readonly string[]>> = Object.freeze({
  PRODUCT: ["CREATE", "EDIT", "DISABLE", "RESTORE", "DELETE"], CATEGORY: ["CREATE", "EDIT", "DELETE", "REORDER", "UNDO_REORDER"],
  COLOR: ["CREATE", "EDIT", "DISABLE", "RESTORE", "DELETE"], FIT: ["CREATE", "EDIT", "DISABLE", "RESTORE", "DELETE"],
  HALL: ["CREATE", "EDIT", "DISABLE", "RESTORE"], WAREHOUSE: ["CREATE", "EDIT", "DISABLE", "RESTORE"],
  STAFF: ["CREATE", "EDIT", "LEAVE", "REINSTATE"], ACCOUNT: ["CREATE", "EDIT", "DISABLE", "RESTORE", "RESET_PASSWORD"],
  PAYMENT_METHOD: ["CREATE", "EDIT", "DISABLE", "RESTORE"], PAYMENT_ACCOUNT: ["CREATE", "EDIT", "DISABLE", "RESTORE"],
});
for (const actions of Object.values(maintenanceActions)) Object.freeze(actions);
export const CATALOGUE_PRICE_KEYS = Object.freeze(["purchase_price", "retail_price", "wholesale5_price", "wholesale6_price", "wholesale7_price", "wholesale8_price", "wholesale9_price", "wholesale10_price", "minimum_price"] as const);
export type CataloguePriceKey = typeof CATALOGUE_PRICE_KEYS[number];
export type CompleteCataloguePrices = Readonly<Record<CataloguePriceKey, string | null>>;
export function validateCompleteCataloguePrices(input: unknown): CompleteCataloguePrices {
  requireDomain(input !== null && typeof input === "object" && !Array.isArray(input), "INCOMPLETE_CATALOGUE_PRICE_INPUT", "Explicit nine-key price input is required");
  const record = input as Record<string, unknown>;
  requireDomain(Object.keys(record).length === CATALOGUE_PRICE_KEYS.length && CATALOGUE_PRICE_KEYS.every(key => Object.hasOwn(record, key)), "INCOMPLETE_CATALOGUE_PRICE_INPUT", "All and only nine approved price keys must be supplied");
  const result = {} as Record<CataloguePriceKey, string | null>;
  for (const key of CATALOGUE_PRICE_KEYS) {
    const value = record[key]; if (value === null) { result[key] = null; continue; }
    requireDomain(typeof value === "string" && value.length <= 19 && /^(?:0|[1-9]\d*)(?:\.\d{1,2})?$/.test(value), "INVALID_CATALOGUE_PRICE_INPUT", "Price must be explicit null or an exact nonnegative decimal string");
    const minor = decimalToMinor(value, { scale: 2, maxAbsMinor: 999999999999999999n });
    result[key] = `${minor / 100n}.${(minor % 100n).toString().padStart(2, "0")}`;
  }
  return Object.freeze(result);
}
export const BARCODE_SCHEMES = Object.freeze({ y2018: "c0b009e7-6f61-447a-b87e-ceea62711ec9", y2020: "82656465-2758-4be8-a965-412a971e9c4b", y2021: "bc7ff32c-1025-4c30-8950-0b33a492c538", y2021fit: "48c4fe44-7521-44c1-a0e3-c547a1691028", y2023: "9c584ada-9d42-4159-9e51-208577657021", y2026: "0e70e45e-1a51-4d44-afe8-0002cf3fb7ef" });
const prefixes: Readonly<Record<string, string>> = Object.freeze({ [BARCODE_SCHEMES.y2018]: "8", [BARCODE_SCHEMES.y2020]: "0", [BARCODE_SCHEMES.y2021]: "6", [BARCODE_SCHEMES.y2021fit]: "2", [BARCODE_SCHEMES.y2023]: "9", [BARCODE_SCHEMES.y2026]: "5" });
export function generateSkuBarcode(input: { readonly schemeId: string; readonly productSegment: string | null; readonly fitCode: string | null; readonly colorCode: string | null; readonly sizeCode: string | null }): string {
  const prefix = Object.hasOwn(prefixes, input.schemeId) ? prefixes[input.schemeId] : undefined;
  requireDomain(prefix, "PRODUCT_BARCODE_SCHEME_NOT_READY", "未知条码方案不能生成");
  const valid = (x: string | null): x is string => typeof x === "string" && x.length > 0 && x.trim().length > 0 && !/[\x00-\x1f\x7f]/.test(x);
  requireDomain(valid(input.productSegment), "PRODUCT_BARCODE_ITEM_CODE_REQUIRED", "缺少有效默认条码");
  requireDomain(valid(input.colorCode), "PRODUCT_BARCODE_COLOR_CODE_REQUIRED", "缺少有效颜色编码");
  requireDomain(valid(input.sizeCode), "PRODUCT_BARCODE_SIZE_CODE_REQUIRED", "缺少有效尺码编码");
  const fit = input.schemeId === BARCODE_SCHEMES.y2026 ? input.fitCode : "";
  requireDomain(input.schemeId !== BARCODE_SCHEMES.y2026 || typeof fit === "string" && /^[0-9]+$/.test(fit), "PRODUCT_BARCODE_FIT_CODE_REQUIRED", "缺少数字版型编码");
  const raw = `${prefix}${fit}${input.productSegment}${input.colorCode}${input.sizeCode}`;
  requireDomain(raw.length <= 512, "PRODUCT_BARCODE_TOO_LONG", "条码超过系统可扫码长度，未生成");
  return raw;
}

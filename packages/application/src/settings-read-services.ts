import { DomainError, requireDomain } from '../../domain/src/index.ts';
import type { ActorContext } from './sales-service.ts';
import { assertSignalActive, checkedActor, parseUuid, plainRecord, parseSearchPage } from './shared-primitives.ts';
import { BARCODE_SCHEMES } from './shared-primitives.ts';
import { checkedPartyActor, parsePartySearch, partyKind, type PartyActor, type PartyCandidate, type PartyKind, type PartyPage, type PartyRecord, type PartySearch } from './party-maintenance-service.ts';
import { entityId, version, businessDate } from '../../domain/src/index.ts';
import { CATALOGUE_PRICE_KEYS } from './shared-primitives.ts';

export const storeSettingsPageSizes = [20, 50, 100] as const;
export type StoreSettingsPageSize = typeof storeSettingsPageSizes[number];
export type StoreSettingsKind = "stores" | "warehouses";
export type StoreSettingsStatus = "normal" | "disabled" | "all";
export interface StoreSettingsListQuery { readonly search: string; readonly status: StoreSettingsStatus; readonly hallId: string | null; readonly page: number; readonly pageSize: StoreSettingsPageSize }
export interface StoreSettingsDetailQuery { readonly id: string }
export type StoreSettingsReadIntent = { readonly kind: StoreSettingsKind; readonly operation: "list"; readonly parameters: StoreSettingsListQuery } | { readonly kind: StoreSettingsKind; readonly operation: "detail"; readonly parameters: StoreSettingsDetailQuery };
export type StoreSettingsScope = { readonly kind: "ALL" } | { readonly kind: "HALL_IDS"; readonly hallIds: readonly string[] };
export interface StoreSettingsReadGrant { readonly kind: StoreSettingsKind; readonly operation: "list" | "detail"; readonly scope: StoreSettingsScope; readonly references: "NONE" | "REFERENCES"; readonly targetId: string | null }
export interface StoreSettingsReference { readonly id: string; readonly name: string | null }
interface StoreSettingsNativeBase { readonly id: string; readonly name: string; readonly enabled: boolean; readonly version: number; readonly createdAt: null; readonly updatedAt: null }
export interface StoreSettingsStore extends StoreSettingsNativeBase { readonly kind: "stores"; readonly defaultCustomer: StoreSettingsReference | null; readonly defaultWarehouse: StoreSettingsReference | null }
export interface StoreSettingsWarehouse extends StoreSettingsNativeBase { readonly kind: "warehouses"; readonly hall: StoreSettingsReference; readonly stockFacts: null }
export type StoreSettingsEntry = StoreSettingsStore | StoreSettingsWarehouse;
export interface StoreSettingsPage { readonly page: number; readonly pageSize: StoreSettingsPageSize; readonly total: number; readonly items: readonly StoreSettingsEntry[] }
export interface StoreSettingsDetail { readonly item: StoreSettingsEntry | null }
export interface StoreSettingsReadAuthorization { authorize(actor: ActorContext, intent: StoreSettingsReadIntent, signal: AbortSignal): Promise<StoreSettingsReadGrant> }
export interface StoreSettingsScopedRead { readonly actor: ActorContext; readonly intent: StoreSettingsReadIntent; readonly grant: StoreSettingsReadGrant; readonly signal: AbortSignal }
export interface StoreSettingsReader { readList(read: StoreSettingsScopedRead): Promise<StoreSettingsPage>; readDetail(read: StoreSettingsScopedRead): Promise<StoreSettingsDetail> }
export interface StoreSettingsReadDependencies { readonly authorization: StoreSettingsReadAuthorization; readonly reader: StoreSettingsReader }

export function invalidStoreSettingsQuery(): never { throw new DomainError("STORE_SETTINGS_INVALID_QUERY", "Invalid store settings read parameters"); }
function forbidden(): never { throw new DomainError("STORE_SETTINGS_FORBIDDEN", "No grant for requested store settings read"); }
export const storeSettingsId = (v: unknown): string => parseUuid(v, "hall", invalidStoreSettingsQuery);
export function parseStoreSettingsListQuery(v: unknown, kind: StoreSettingsKind): StoreSettingsListQuery {
  const r = plainRecord(v, ["search", "status", "hallId", "page", "pageSize"], invalidStoreSettingsQuery);
  if (typeof r.search !== "string" || r.search.length > 200 || /[\u0000-\u001f\u007f]/u.test(r.search) || !["normal", "disabled", "all"].includes(r.status as string) || (kind === "stores" && r.hallId !== null) || !Number.isSafeInteger(r.page) || (r.page as number) < 1 || !storeSettingsPageSizes.includes(r.pageSize as never) || !Number.isSafeInteger(((r.page as number) - 1) * (r.pageSize as number))) invalidStoreSettingsQuery();
  return { search: r.search as string, status: r.status as StoreSettingsStatus, hallId: r.hallId === null ? null : storeSettingsId(r.hallId), page: r.page as number, pageSize: r.pageSize as StoreSettingsPageSize };
}
export const parseStoreSettingsDetailQuery = (v: unknown): StoreSettingsDetailQuery => ({ id: storeSettingsId(plainRecord(v, ["id"], invalidStoreSettingsQuery).id) });
export function checkedStoreSettingsIntent(v: StoreSettingsReadIntent): StoreSettingsReadIntent {
  const r = plainRecord(v, ["kind", "operation", "parameters"], invalidStoreSettingsQuery);
  if (r.kind !== "stores" && r.kind !== "warehouses") invalidStoreSettingsQuery();
  if (r.operation === "list") return { kind: r.kind, operation: "list", parameters: parseStoreSettingsListQuery(r.parameters, r.kind) };
  if (r.operation === "detail") return { kind: r.kind, operation: "detail", parameters: parseStoreSettingsDetailQuery(r.parameters) };
  return invalidStoreSettingsQuery();
}
export const checkedStoreSettingsActor = (v: ActorContext): ActorContext => checkedActor(v, "Invalid trusted store settings actor");
export function checkedStoreSettingsGrant(v: StoreSettingsReadGrant, intent: StoreSettingsReadIntent): StoreSettingsReadGrant {
  const r = plainRecord(v, ["kind", "operation", "scope", "references", "targetId"], forbidden);
  if (r.kind !== intent.kind || r.operation !== intent.operation || (r.references !== "NONE" && r.references !== "REFERENCES") || r.targetId !== (intent.operation === "detail" ? intent.parameters.id : null)) forbidden();
  const s = r.scope as StoreSettingsScope; let scope: StoreSettingsScope;
  if (s?.kind === "ALL") { plainRecord(s, ["kind"], forbidden); scope = { kind: "ALL" }; }
  else {
    const inp = plainRecord(s, ["kind", "hallIds"], forbidden);
    if (inp.kind !== "HALL_IDS" || !Array.isArray(inp.hallIds) || inp.hallIds.length > 5000) forbidden();
    let hallIds: string[]; try { hallIds = (inp.hallIds as unknown[]).map(storeSettingsId); } catch { return forbidden(); }
    if (new Set(hallIds).size !== hallIds.length) forbidden(); scope = { kind: "HALL_IDS", hallIds };
  }
  return { kind: intent.kind, operation: intent.operation, scope, references: r.references as StoreSettingsReadGrant["references"], targetId: r.targetId as string | null };
}
export const activeStoreSettingsRead = (signal: AbortSignal): void => assertSignalActive(signal, "STORE_SETTINGS_READ_ABORTED", "Store settings read aborted", true);

export function createStoreSettingsReadService(dependencies: StoreSettingsReadDependencies) {
  if (typeof dependencies?.authorization?.authorize !== "function" || typeof dependencies.reader?.readList !== "function" || typeof dependencies.reader.readDetail !== "function") throw new TypeError("Store settings reads require explicit trusted authorization and reader");
  const read = async <T>(actor: ActorContext, intent: StoreSettingsReadIntent, signal: AbortSignal, work: (read: StoreSettingsScopedRead) => Promise<T>): Promise<T> => {
    const a = checkedStoreSettingsActor(actor); activeStoreSettingsRead(signal);
    const grant = checkedStoreSettingsGrant(await dependencies.authorization.authorize(a, intent, signal), intent); activeStoreSettingsRead(signal);
    const res = await work({ actor: a, intent, grant, signal }); activeStoreSettingsRead(signal); return res;
  };
  const checkRefs = (item: StoreSettingsEntry, refs: string) => { if (refs === "NONE" && (("defaultCustomer" in item && (item.defaultCustomer?.name || item.defaultWarehouse?.name)) || ("hall" in item && item.hall?.name))) throw new Error("Unexpected store settings reference label"); };
  return {
    readList(actor: ActorContext, kind: StoreSettingsKind, input: unknown, signal: AbortSignal) {
      if (kind !== "stores" && kind !== "warehouses") throw new TypeError("Unknown store settings kind");
      const params = parseStoreSettingsListQuery(input, kind);
      return read(actor, { kind, operation: "list", parameters: params }, signal, async scoped => {
        const page = await dependencies.reader.readList(scoped);
        if (!Array.isArray(page?.items) || !Number.isSafeInteger(page.total) || page.total < 0 || page.items.length > params.pageSize || (page.items.length < params.pageSize && (params.page - 1) * params.pageSize + page.items.length !== page.total)) throw new Error("Malformed store settings list");
        for (const item of page.items) checkRefs(item, scoped.grant.references);
        return page;
      });
    },
    readDetail(actor: ActorContext, kind: StoreSettingsKind, input: unknown, signal: AbortSignal) {
      if (kind !== "stores" && kind !== "warehouses") throw new TypeError("Unknown store settings kind");
      return read(actor, { kind, operation: "detail", parameters: parseStoreSettingsDetailQuery(input) }, signal, async scoped => {
        const res = await dependencies.reader.readDetail(scoped); if (res.item) checkRefs(res.item, scoped.grant.references); return res;
      });
    },
  };
}
export const catalogueSettingsPageSizes = [20, 50, 100] as const;
export const CATALOGUE_SETTINGS_MAX_CATEGORIES = 5000;
export type CatalogueSettingsPageSize = typeof catalogueSettingsPageSizes[number];
export type CatalogueSettingsKind = "categories" | "colors" | "fits";
export type CatalogueSettingsStatus = "normal" | "disabled" | "all";
export interface CatalogueSettingsListQuery { readonly search: string; readonly page: number; readonly pageSize: CatalogueSettingsPageSize; readonly status?: CatalogueSettingsStatus }
export interface CatalogueSettingsByIdQuery { readonly kind: "colors" | "fits"; readonly id: string }
export interface CatalogueSettingsByIdResult { readonly item: CatalogueSettingsEntry | null }
export type CatalogueSettingsTreeQuery = Readonly<Record<string, never>>;
export type CatalogueSettingsReadIntent = { readonly kind: "categories"; readonly operation: "tree"; readonly parameters: CatalogueSettingsTreeQuery } | { readonly kind: "colors" | "fits"; readonly operation: "list"; readonly parameters: CatalogueSettingsListQuery };
export type CatalogueSettingsReadGrant = { readonly kind: "categories"; readonly operation: "tree"; readonly productCounts: "NONE" | "ALL" } | { readonly kind: "colors" | "fits"; readonly operation: "list" };
export interface CatalogueSettingsReadAuthorization { authorize(actor: ActorContext, intent: CatalogueSettingsReadIntent, signal: AbortSignal): Promise<CatalogueSettingsReadGrant> }
export interface CatalogueSettingsScopedRead { readonly actor: ActorContext; readonly grant: CatalogueSettingsReadGrant; readonly intent: CatalogueSettingsReadIntent; readonly signal: AbortSignal }
export interface CatalogueSettingsEntry { readonly id: string; readonly code: string; readonly name: string; readonly enabled: boolean; readonly version: number }
export interface CatalogueSettingsCategory { readonly id: string; readonly parentId: string | null; readonly name: string; readonly displayOrder: number; readonly version: number; readonly code: null; readonly productCount: number | null; readonly childCount: number }
export interface CatalogueSettingsPage<T> { readonly page: number; readonly pageSize: CatalogueSettingsPageSize; readonly total: number; readonly items: readonly T[] }
export interface CatalogueSettingsTree { readonly total: number; readonly items: readonly CatalogueSettingsCategory[] }
export interface CatalogueSettingsReader {
  readById?(read: CatalogueSettingsScopedRead, target: CatalogueSettingsByIdQuery): Promise<CatalogueSettingsByIdResult>;
  readCategories(read: CatalogueSettingsScopedRead): Promise<CatalogueSettingsTree>;
  readColors(read: CatalogueSettingsScopedRead): Promise<CatalogueSettingsPage<CatalogueSettingsEntry>>;
  readFits(read: CatalogueSettingsScopedRead): Promise<CatalogueSettingsPage<CatalogueSettingsEntry>>;
}
export interface CatalogueSettingsReadDependencies { readonly authorization: CatalogueSettingsReadAuthorization; readonly reader: CatalogueSettingsReader }

export function invalidCatalogueSettingsQuery(): never { throw new DomainError("CATALOGUE_SETTINGS_INVALID_QUERY", "Invalid catalogue settings read parameters"); }
export const catalogueSettingsId = (v: unknown): string => parseUuid(v, "product", invalidCatalogueSettingsQuery);
export function parseCatalogueSettingsListQuery(v: unknown): CatalogueSettingsListQuery {
  const hasStatus = Boolean(v && typeof v === "object" && !Array.isArray(v) && Object.hasOwn(v, "status"));
  if (!hasStatus) return parseSearchPage(v, catalogueSettingsPageSizes, invalidCatalogueSettingsQuery);
  const { status, ...rest } = v as Record<string, unknown>;
  if (status !== "normal" && status !== "disabled" && status !== "all") invalidCatalogueSettingsQuery();
  return Object.freeze({ ...parseSearchPage(rest, catalogueSettingsPageSizes, invalidCatalogueSettingsQuery), status });
}
export function parseCatalogueSettingsByIdQuery(v: unknown): CatalogueSettingsByIdQuery {
  const r = plainRecord(v, ["kind", "id"], invalidCatalogueSettingsQuery);
  if (r.kind !== "colors" && r.kind !== "fits") return invalidCatalogueSettingsQuery();
  return { kind: r.kind, id: catalogueSettingsId(r.id) };
}
export const parseCatalogueSettingsTreeQuery = (v: unknown): CatalogueSettingsTreeQuery => { plainRecord(v, [], invalidCatalogueSettingsQuery); return {}; };
export function checkedCatalogueSettingsIntent(v: CatalogueSettingsReadIntent): CatalogueSettingsReadIntent {
  const r = plainRecord(v, ["kind", "operation", "parameters"], invalidCatalogueSettingsQuery);
  if (r.kind === "categories" && r.operation === "tree") return { kind: "categories", operation: "tree", parameters: parseCatalogueSettingsTreeQuery(r.parameters) };
  if ((r.kind === "colors" || r.kind === "fits") && r.operation === "list") return { kind: r.kind, operation: "list", parameters: parseCatalogueSettingsListQuery(r.parameters) };
  return invalidCatalogueSettingsQuery();
}
export const checkedCatalogueSettingsActor = (actor: ActorContext): ActorContext => checkedActor(actor, "Invalid trusted catalogue settings actor");
export function checkedCatalogueSettingsGrant(value: CatalogueSettingsReadGrant, intent: CatalogueSettingsReadIntent): CatalogueSettingsReadGrant {
  const forbidden = (): never => { throw new DomainError("CATALOGUE_SETTINGS_FORBIDDEN", "No grant for requested catalogue enumeration"); };
  const row = plainRecord(value, intent.kind === "categories" ? ["kind", "operation", "productCounts"] : ["kind", "operation"], forbidden);
  if (row.kind !== intent.kind || row.operation !== intent.operation) return forbidden();
  if (intent.kind === "categories") { if (row.productCounts !== "NONE" && row.productCounts !== "ALL") return forbidden(); return { kind: "categories", operation: "tree", productCounts: row.productCounts }; }
  return { kind: intent.kind, operation: "list" };
}
export const activeCatalogueSettingsRead = (signal: AbortSignal): void => assertSignalActive(signal, "CATALOGUE_SETTINGS_READ_ABORTED", "Catalogue settings read aborted", true);

export function createCatalogueSettingsReadService(dependencies: CatalogueSettingsReadDependencies) {
  if (typeof dependencies?.authorization?.authorize !== "function" || !["readCategories", "readColors", "readFits"].every(m => typeof dependencies.reader?.[m as keyof CatalogueSettingsReader] === "function")) throw new TypeError("Catalogue settings reads require explicit trusted authorization and reader");
  const read = async <T>(actor: ActorContext, intent: CatalogueSettingsReadIntent, signal: AbortSignal, work: (read: CatalogueSettingsScopedRead) => Promise<T>): Promise<T> => {
    const a = checkedCatalogueSettingsActor(actor); activeCatalogueSettingsRead(signal);
    const grant = checkedCatalogueSettingsGrant(await dependencies.authorization.authorize(a, intent, signal), intent); activeCatalogueSettingsRead(signal);
    const val = await work({ actor: a, intent, grant, signal }); activeCatalogueSettingsRead(signal); return val;
  };
  return {
    readById(actor: ActorContext, input: unknown, signal: AbortSignal) {
      const target = parseCatalogueSettingsByIdQuery(input);
      return read(actor, { kind: target.kind, operation: "list", parameters: { search: "", page: 1, pageSize: 20 } }, signal, scoped => { if (!dependencies.reader.readById) throw new Error("Catalogue ID reader not configured"); return dependencies.reader.readById(scoped, target); });
    },
    readCategories: (actor: ActorContext, input: unknown, signal: AbortSignal) => read(actor, { kind: "categories", operation: "tree", parameters: parseCatalogueSettingsTreeQuery(input) }, signal, s => dependencies.reader.readCategories(s)),
    readColors: (actor: ActorContext, input: unknown, signal: AbortSignal) => read(actor, { kind: "colors", operation: "list", parameters: parseCatalogueSettingsListQuery(input) }, signal, s => dependencies.reader.readColors(s)),
    readFits: (actor: ActorContext, input: unknown, signal: AbortSignal) => read(actor, { kind: "fits", operation: "list", parameters: parseCatalogueSettingsListQuery(input) }, signal, s => dependencies.reader.readFits(s)),
  };
}
export const dictionaryPageSizes = [20, 50, 100] as const;
export type DictionaryPageSize = typeof dictionaryPageSizes[number];
export type DictionaryKind = "size-groups" | "seasons" | "barcode-schemes";
export interface DictionaryListQuery { readonly search: string; readonly page: number; readonly pageSize: DictionaryPageSize }
export interface DictionarySchemeQuery { readonly schemeId: string }
export type DictionaryReadIntent = { readonly kind: DictionaryKind; readonly operation: "list"; readonly parameters: DictionaryListQuery } | { readonly kind: "barcode-schemes"; readonly operation: "detail"; readonly parameters: DictionarySchemeQuery };
export interface DictionaryReadGrant { readonly kind: DictionaryKind; readonly targetId: string | null }
export interface DictionaryReadAuthorization { authorize(actor: ActorContext, intent: DictionaryReadIntent, signal: AbortSignal): Promise<DictionaryReadGrant> }
export interface DictionaryScopedRead { readonly actor: ActorContext; readonly grant: DictionaryReadGrant; readonly intent: DictionaryReadIntent; readonly signal: AbortSignal }
export interface DictionarySize { readonly id: string; readonly name: string; readonly displayOrder: number }
export interface DictionarySizeGroup { readonly id: string; readonly name: string; readonly sizes: readonly DictionarySize[] }
export interface DictionarySeason { readonly id: string; readonly name: string }
export interface DictionaryBarcodeScheme { readonly id: string; readonly name: string; readonly barcodeType: string; readonly ruleDescription: string; readonly codeLength: number | null; readonly ruleVersion: string; readonly status: "CURRENT" | "HISTORICAL"; readonly applicability: null }
export interface DictionaryPage<T> { readonly page: number; readonly pageSize: DictionaryPageSize; readonly total: number; readonly items: readonly T[] }
export interface DictionaryReader { readSizeGroups(read: DictionaryScopedRead): Promise<DictionaryPage<DictionarySizeGroup>>; readSeasons(read: DictionaryScopedRead): Promise<DictionaryPage<DictionarySeason>>; readBarcodeSchemes(read: DictionaryScopedRead): Promise<DictionaryPage<DictionaryBarcodeScheme>>; readBarcodeScheme(read: DictionaryScopedRead): Promise<DictionaryBarcodeScheme | null> }
export interface DictionaryReadDependencies { readonly authorization: DictionaryReadAuthorization; readonly reader: DictionaryReader }
export interface BarcodeGenerationSegment { readonly key: "prefix" | "fit" | "product" | "color" | "size"; readonly length: number | null; readonly literal: string | null }
export interface BarcodeGenerationMetadata { readonly basis: "CURRENT_GENERATION" | "UNKNOWN"; readonly segments: readonly BarcodeGenerationSegment[] }
export interface DictionaryBarcodeSchemeDetail extends DictionaryBarcodeScheme { readonly generationRule?: BarcodeGenerationMetadata }

export function invalidDictionaryQuery(): never { throw new DomainError("INVALID_DICTIONARY_QUERY", "Invalid dictionary read parameters"); }
export const dictionaryId = (v: unknown): string => parseUuid(v, "barcodeScheme", invalidDictionaryQuery);
export const parseDictionaryListQuery = (v: unknown): DictionaryListQuery => parseSearchPage(v, dictionaryPageSizes, invalidDictionaryQuery);
export const parseDictionarySchemeQuery = (v: unknown): DictionarySchemeQuery => ({ schemeId: dictionaryId(plainRecord(v, ["schemeId"], invalidDictionaryQuery).schemeId) });
export function checkedDictionaryIntent(intent: DictionaryReadIntent): DictionaryReadIntent {
  const row = plainRecord(intent, ["kind", "operation", "parameters"], invalidDictionaryQuery);
  if (!["size-groups", "seasons", "barcode-schemes"].includes(row.kind as string)) invalidDictionaryQuery();
  if (row.operation === "list") return { kind: row.kind as DictionaryKind, operation: "list", parameters: parseDictionaryListQuery(row.parameters) };
  if (row.operation === "detail" && row.kind === "barcode-schemes") return { kind: "barcode-schemes", operation: "detail", parameters: parseDictionarySchemeQuery(row.parameters) };
  return invalidDictionaryQuery();
}
export const checkedDictionaryActor = (actor: ActorContext): ActorContext => checkedActor(actor, "Invalid trusted dictionary actor");
export function checkedDictionaryGrant(value: DictionaryReadGrant, intent: DictionaryReadIntent): DictionaryReadGrant {
  try {
    const row = plainRecord(value, ["kind", "targetId"], () => { throw new Error(); });
    if (!["size-groups", "seasons", "barcode-schemes"].includes(row.kind as string) || (row.targetId !== null && dictionaryId(row.targetId) !== row.targetId)) throw new Error();
    if (row.kind !== intent.kind || row.targetId !== (intent.operation === "detail" ? intent.parameters.schemeId : null)) throw new DomainError("FORBIDDEN", "No grant for the requested dictionary target");
    return { kind: row.kind as DictionaryKind, targetId: row.targetId as string | null };
  } catch (error) { if (error instanceof DomainError && error.code === "FORBIDDEN") throw error; throw new Error("Invalid trusted dictionary grant"); }
}
export const activeDictionaryRead = (signal: AbortSignal): void => assertSignalActive(signal, "DICTIONARY_READ_ABORTED", "Dictionary read aborted", true);

const current2026: readonly BarcodeGenerationSegment[] = [{ key: "prefix", length: 1, literal: "5" }, { key: "fit", length: 1, literal: null }, { key: "product", length: 7, literal: null }, { key: "color", length: 3, literal: null }, { key: "size", length: 3, literal: null }];
const current2023: readonly BarcodeGenerationSegment[] = [{ key: "prefix", length: 1, literal: "9" }, { key: "product", length: null, literal: null }, { key: "color", length: null, literal: null }, { key: "size", length: null, literal: null }];
export function withSchemeGenerationMetadata(value: unknown): DictionaryBarcodeSchemeDetail {
  const s = value as DictionaryBarcodeScheme;
  const segments = s.barcodeType !== "Code128" || s.ruleVersion !== "NATIVE_SOURCE_RETAINED_V1" ? null : s.id === BARCODE_SCHEMES.y2026 && s.status === "CURRENT" && s.codeLength === 15 ? current2026 : s.id === BARCODE_SCHEMES.y2023 && s.status === "HISTORICAL" && s.codeLength === 14 ? current2023 : null;
  return { ...s, generationRule: segments ? { basis: "CURRENT_GENERATION", segments } : { basis: "UNKNOWN", segments: [] } };
}
export const validateDictionarySchemeDetail = (value: unknown): DictionaryBarcodeSchemeDetail => value as DictionaryBarcodeSchemeDetail;

export function createDictionaryReadService(dependencies: DictionaryReadDependencies) {
  if (typeof dependencies?.authorization?.authorize !== "function" || !["readSizeGroups", "readSeasons", "readBarcodeSchemes", "readBarcodeScheme"].every(m => typeof dependencies.reader?.[m as keyof DictionaryReader] === "function")) throw new TypeError("Dictionary reads require explicit trusted authorization and reader");
  const read = async <T>(actor: ActorContext, intent: DictionaryReadIntent, signal: AbortSignal, work: (read: DictionaryScopedRead) => Promise<T>): Promise<T> => {
    const a = checkedDictionaryActor(actor); activeDictionaryRead(signal);
    const grant = checkedDictionaryGrant(await dependencies.authorization.authorize(a, intent, signal), intent); activeDictionaryRead(signal);
    const res = await work({ actor: a, grant, intent, signal }); activeDictionaryRead(signal); return res;
  };
  return {
    readSizeGroups: (a: ActorContext, i: unknown, s: AbortSignal) => read(a, { kind: "size-groups", operation: "list", parameters: parseDictionaryListQuery(i) }, s, sc => dependencies.reader.readSizeGroups(sc)),
    readSeasons: (a: ActorContext, i: unknown, s: AbortSignal) => read(a, { kind: "seasons", operation: "list", parameters: parseDictionaryListQuery(i) }, s, sc => dependencies.reader.readSeasons(sc)),
    readBarcodeSchemes: (a: ActorContext, i: unknown, s: AbortSignal) => read(a, { kind: "barcode-schemes", operation: "list", parameters: parseDictionaryListQuery(i) }, s, sc => dependencies.reader.readBarcodeSchemes(sc)),
    readBarcodeScheme: (a: ActorContext, i: unknown, s: AbortSignal) => read(a, { kind: "barcode-schemes", operation: "detail", parameters: parseDictionarySchemeQuery(i) }, s, sc => dependencies.reader.readBarcodeScheme(sc)),
  };
}
export type { PartyActor, PartyCandidate, PartyKind, PartyPage, PartyRecord, PartySearch };

export type PartyReadIntent = { readonly kind: PartyKind; readonly operation: "LIST" | "CANDIDATES"; readonly query: PartySearch } | { readonly kind: PartyKind; readonly operation: "DETAIL"; readonly id: string };
export interface PartyReadGrant { readonly kind: PartyKind; readonly operation: PartyReadIntent["operation"]; readonly targetId: string | null }
export interface PartyReadAuthorization { authorize(actor: PartyActor, intent: PartyReadIntent, signal: AbortSignal): Promise<PartyReadGrant> }
export interface PartyScopedRead { readonly actor: PartyActor; readonly intent: PartyReadIntent; readonly grant: PartyReadGrant; readonly signal: AbortSignal }
export interface PartyReadReader { search(read: PartyScopedRead): Promise<PartyPage<PartyRecord>>; detail(read: PartyScopedRead): Promise<PartyRecord | undefined> }
export interface PartyReadDependencies { readonly authorization: PartyReadAuthorization; readonly reader: PartyReadReader }

const bag = (v: unknown, keys: readonly string[]): boolean => !!v && typeof v === "object" && !Array.isArray(v) && [Object.prototype, null].includes(Object.getPrototypeOf(v)) && Object.keys(v).length === keys.length && keys.every(k => Object.hasOwn(v, k));
export const activePartyRead = (signal: AbortSignal): void => requireDomain(signal instanceof AbortSignal && !signal.aborted, "PARTY_READ_ABORTED", "Party read aborted");

export function checkedPartyReadScope(read: PartyScopedRead): PartyScopedRead {
  activePartyRead(read.signal); const actor = checkedPartyActor(read.actor), input = read.intent, detail = input?.operation === "DETAIL";
  requireDomain(bag(input, detail ? ["kind", "operation", "id"] : ["kind", "operation", "query"]), "INVALID_PARTY_INPUT", "Invalid party read intent");
  const kind = partyKind(input.kind); let intent: PartyReadIntent;
  if (detail) intent = Object.freeze({ kind, operation: "DETAIL", id: entityId(kind === "CUSTOMER" ? "customer" : "supplier", input.id) });
  else {
    requireDomain(input.operation === "LIST" || input.operation === "CANDIDATES", "INVALID_PARTY_INPUT", "Read-only party operation required");
    requireDomain(bag(input.query, ["search", "enabled", "page", "pageSize"]), "INVALID_PARTY_INPUT", "Invalid party search");
    const query = parsePartySearch(input.query, false);
    requireDomain(input.operation !== "CANDIDATES" || query.enabled === "ENABLED", "FORBIDDEN", "Party candidates require enabled-only scope");
    intent = Object.freeze({ kind, operation: input.operation, query: Object.freeze(query) });
  }
  const g = read.grant;
  requireDomain(bag(g, ["kind", "operation", "targetId"]) && g.kind === intent.kind && g.operation === intent.operation && g.targetId === (intent.operation === "DETAIL" ? intent.id : null), "FORBIDDEN", "Exact party read grant required");
  return Object.freeze({ actor, intent, grant: Object.freeze({ kind: g.kind, operation: g.operation, targetId: g.targetId }), signal: read.signal });
}
export function checkedPartyReadRecord(row: PartyRecord, kind: PartyKind): PartyRecord {
  if (!bag(row, ["id", "code", "name", "enabled", "version", "createdAt", "updatedAt"])) throw Error("Invalid trusted party record");
  try { entityId(kind === "CUSTOMER" ? "customer" : "supplier", row.id); version(row.version); } catch { throw Error("Invalid trusted party record identity/version"); }
  if (row.version > 2147483647 || typeof row.code !== "string" || !row.code.trim() || row.code.includes("\0") || typeof row.name !== "string" || !row.name.trim() || row.name.includes("\0") || typeof row.enabled !== "boolean" || [row.createdAt, row.updatedAt].some(t => t !== null && (typeof t !== "string" || !Number.isFinite(Date.parse(t))))) throw Error("Invalid trusted party record fields");
  return Object.freeze({ ...row });
}
export function createPartyReadService(deps: PartyReadDependencies) {
  if (typeof deps?.authorization?.authorize !== "function" || typeof deps?.reader?.search !== "function" || typeof deps.reader.detail !== "function") throw new TypeError("Party reads require explicit read-only authorization and reader");
  const scope = async (actorInput: PartyActor, intent: PartyReadIntent, signal: AbortSignal) => { activePartyRead(signal); const actor = checkedPartyActor(actorInput); return checkedPartyReadScope({ actor, intent, grant: await deps.authorization.authorize(actor, intent, signal), signal }); };
  return Object.freeze({
    async search(actor: PartyActor, kindInput: PartyKind, input: unknown, candidates: boolean, signal: AbortSignal) {
      const kind = partyKind(kindInput), query = Object.freeze(parsePartySearch(input, candidates));
      const res = await deps.reader.search(await scope(actor, Object.freeze({ kind, operation: candidates ? "CANDIDATES" : "LIST", query }), signal)); activePartyRead(signal);
      if (!res || res.page !== query.page || res.pageSize !== query.pageSize || !Number.isSafeInteger(res.total) || res.total < 0 || !Array.isArray(res.items) || res.items.length > query.pageSize || res.items.length !== Math.min(query.pageSize, Math.max(0, res.total - (query.page - 1) * query.pageSize))) throw Error("Invalid trusted party page");
      const known = new Set<string>(), items = res.items.map(item => { const row = checkedPartyReadRecord(item, kind); if (known.has(row.id) || (query.enabled !== "ALL" && row.enabled !== (query.enabled === "ENABLED"))) throw Error("Invalid trusted party candidate/filter output"); known.add(row.id); return candidates ? { id: row.id, code: row.code, name: row.name } : row; });
      return { ...res, items };
    },
    async detail(actor: PartyActor, kindInput: PartyKind, idInput: string, signal: AbortSignal) {
      const kind = partyKind(kindInput), id = entityId(kind === "CUSTOMER" ? "customer" : "supplier", idInput);
      const val = await deps.reader.detail(await scope(actor, Object.freeze({ kind, operation: "DETAIL", id }), signal)); activePartyRead(signal);
      requireDomain(val !== undefined, "PARTY_NOT_FOUND", "Party is unavailable");
      const row = checkedPartyReadRecord(val, kind); if (row.id !== id) throw Error("Mismatched trusted party detail target"); return row;
    },
  });
}
export const SETTINGS_AUDIT_MODULES = ["PRODUCT", "CATEGORY", "COLOR", "FIT", "HALL", "WAREHOUSE", "STAFF", "ACCOUNT", "PAYMENT_METHOD", "PAYMENT_ACCOUNT", "CUSTOMER", "SUPPLIER"] as const;
export type SettingsAuditModule = typeof SETTINGS_AUDIT_MODULES[number];
export const SETTINGS_AUDIT_ACTIONS = ["CREATE", "EDIT", "DISABLE", "RESTORE", "DELETE", "LEAVE", "REINSTATE", "RESET_PASSWORD", "REORDER", "UNDO_REORDER"] as const;
export type SettingsAuditAction = typeof SETTINGS_AUDIT_ACTIONS[number];
export interface SettingsAuditQuery { readonly module: SettingsAuditModule | "ALL"; readonly objectId: string | null; readonly objectSearch: string; readonly actorSearch: string; readonly action: SettingsAuditAction | "ALL"; readonly dateFrom: string | null; readonly dateTo: string | null; readonly page: number; readonly pageSize: 20 | 50 | 100 }
export type SettingsAuditValue = { readonly state: "ABSENT" | "NULL" } | { readonly state: "VALUE"; readonly value: string | boolean | number } | { readonly state: "IDS"; readonly value: readonly string[] } | { readonly state: "ROW_COUNT"; readonly value: number };
export interface SettingsAuditItem {
  readonly id: string; readonly operationId: string; readonly occurredAt: string | null; readonly module: SettingsAuditModule;
  readonly object: { readonly id: string; readonly name: string | null; readonly code: string | null };
  readonly actor: { readonly accountId: string | null; readonly staffId: string | null; readonly name: string | null; readonly loginName: string | null };
  readonly action: SettingsAuditAction | null; readonly oldVersion: number | null; readonly newVersion: number | null;
  readonly changes: readonly { readonly field: string; readonly label: string; readonly before: SettingsAuditValue; readonly after: SettingsAuditValue }[];
  readonly credentialActions: readonly ("CREATE" | "RESET_PASSWORD")[];
}
export interface SettingsAuditPage { readonly items: readonly SettingsAuditItem[]; readonly total: number; readonly page: number; readonly pageSize: 20 | 50 | 100 }
export interface SettingsAuditRawPage { readonly role: "ADMIN" | "WAREHOUSE"; readonly total: unknown; readonly items: readonly unknown[] }
export interface SettingsAuditReader { read(actor: ActorContext, query: SettingsAuditQuery, signal: AbortSignal): Promise<SettingsAuditRawPage> }
export interface SettingsAuditField { readonly key: string; readonly label: string; readonly format: "value" | "ids" | "rows"; readonly valueType: "text" | "boolean" | "integer" | "uuid" | "money" | "timestamp" | "uuid[]" | "row-count" }

const fields = (...entries: readonly (readonly [string, string, ("value" | "ids" | "rows")?])[]): readonly SettingsAuditField[] => Object.freeze(entries.map(([key, label, format]) => Object.freeze({ key, label, format: format ?? "value", valueType: format === "rows" ? "row-count" : format === "ids" ? "uuid[]" : ["enabled", "login_enabled"].includes(key) ? "boolean" : ["year", "display_order", "auth_version"].includes(key) ? "integer" : key.endsWith("_id") ? "uuid" : key.endsWith("_price") ? "money" : key.endsWith("_at") ? "timestamp" : "text" })));
const ordinary = fields(["code", "编号"], ["name", "名称"], ["enabled", "启用状态"]);
export const SETTINGS_AUDIT_FIELDS: Readonly<Record<SettingsAuditModule, readonly SettingsAuditField[]>> = Object.freeze({
  CUSTOMER: ordinary, SUPPLIER: ordinary, PAYMENT_METHOD: fields(["name", "名称"], ["enabled", "启用状态"]),
  COLOR: fields(["code", "编号"], ["name", "名称"], ["enabled", "启用状态"], ["deleted_at", "删除时间"]),
  FIT: fields(["code", "编号"], ["name", "名称"], ["enabled", "启用状态"], ["deleted_at", "删除时间"]),
  CATEGORY: fields(["name", "名称"], ["parent_id", "上级分类ID"], ["display_order", "排序"], ["deleted_at", "删除时间"]),
  HALL: fields(["name", "名称"], ["enabled", "启用状态"], ["default_customer_id", "默认客户ID"], ["default_sales_warehouse_id", "默认销售仓ID"]),
  WAREHOUSE: fields(["name", "名称"], ["enabled", "启用状态"], ["hall_id", "所属营业厅ID"], ["created_operation_id", "创建操作ID"]),
  STAFF: fields(["name", "姓名"], ["role", "业务角色"], ["hall_id", "所属营业厅ID"], ["contact", "联系方式"], ["employment_status", "任职状态"], ["accounts", "关联账号变更行数", "rows"]),
  ACCOUNT: fields(["staff_id", "员工ID"], ["login_name", "登录名"], ["login_enabled", "登录启用"], ["auth_version", "会话授权版本"], ["created_at", "创建时间"], ["updated_at", "更新时间"]),
  PAYMENT_ACCOUNT: fields(["name", "名称"], ["enabled", "启用状态"], ["payment_method_id", "收款方式ID"], ["payment_halls", "营业厅关联变更行数", "rows"]),
  PRODUCT: fields(["product_code", "商品编号"], ["name", "名称"], ["category_id", "分类ID"], ["supplier_id", "供应商ID"], ["season_id", "原季节ID"], ["season_ids", "季节ID集合", "ids"], ["size_group_id", "尺码组ID"], ["year", "年份"], ["system_item_code", "系统款号"], ["thickness", "厚薄"], ["collar_pants_type", "领型／裤型"], ["default_barcode_scheme_id", "默认条码方案ID"], ["enabled", "启用状态"], ["deleted_at", "删除时间"], ...CATALOGUE_PRICE_KEYS.map(key => [key, ({ purchase_price: "进价", retail_price: "零售价", minimum_price: "最低价" } as Readonly<Record<string, string>>)[key] ?? `批发价${key.match(/\d+/)?.[0]}`] as const), ["skus", "规格变更行数", "rows"], ["barcodes", "条码变更行数", "rows"], ["images", "图片变更行数", "rows"]),
});

function invalid(): never { throw new DomainError("INVALID_SETTINGS_AUDIT_QUERY", "Invalid operation log query"); }
function data(cond: unknown): asserts cond { requireDomain(cond, "INVALID_SETTINGS_AUDIT_DATA", "Invalid controlled operation log data"); }
export const activeSettingsAudit = (signal: AbortSignal): void => { requireDomain(signal instanceof AbortSignal, "SETTINGS_AUDIT_ABORTED", "Operation log read cancelled"); assertSignalActive(signal, "SETTINGS_AUDIT_ABORTED", "Operation log read cancelled"); };
export function parseSettingsAuditQuery(input: unknown): SettingsAuditQuery {
  try {
    const r = plainRecord(input, ["module", "objectId", "objectSearch", "actorSearch", "action", "dateFrom", "dateTo", "page", "pageSize"], invalid, true);
    if ((r.module !== "ALL" && !SETTINGS_AUDIT_MODULES.includes(r.module as SettingsAuditModule)) || (r.action !== "ALL" && !SETTINGS_AUDIT_ACTIONS.includes(r.action as never)) || (r.objectId !== null && (r.module === "ALL" || typeof r.objectId !== "string"))) invalid();
    const objectId = r.objectId === null ? null : entityId("product", r.objectId as string);
    for (const v of [r.objectSearch, r.actorSearch]) if (typeof v !== "string" || v.length > 200 || /[\x00-\x1f\x7f]/.test(v)) invalid();
    const date = (v: unknown) => v === null ? null : (typeof v !== "string" || v.startsWith("0000") ? invalid() : businessDate(v));
    const dateFrom = date(r.dateFrom), dateTo = date(r.dateTo);
    if ((dateFrom !== null && dateTo !== null && dateFrom > dateTo) || typeof r.page !== "number" || !Number.isSafeInteger(r.page) || r.page < 1 || ![20, 50, 100].includes(r.pageSize as number) || !Number.isSafeInteger((r.page - 1) * (r.pageSize as number))) invalid();
    return Object.freeze({ module: r.module as SettingsAuditQuery["module"], objectId, objectSearch: r.objectSearch as string, actorSearch: r.actorSearch as string, action: r.action as SettingsAuditQuery["action"], dateFrom, dateTo, page: r.page, pageSize: r.pageSize as SettingsAuditQuery["pageSize"] });
  } catch { return invalid(); }
}
export function settingsAuditModulesFor(role: string, query: SettingsAuditQuery): readonly SettingsAuditModule[] {
  requireDomain(role === "ADMIN" || role === "WAREHOUSE", "FORBIDDEN", "Current role cannot read settings logs");
  const allowed = SETTINGS_AUDIT_MODULES.filter(k => role === "ADMIN" || (k !== "STAFF" && k !== "ACCOUNT"));
  requireDomain(query.module === "ALL" || allowed.includes(query.module), "FORBIDDEN", "Current role cannot read this module log");
  return query.module === "ALL" ? allowed : [query.module];
}
const obj = (v: unknown): Record<string, unknown> => { data(v !== null && typeof v === "object" && !Array.isArray(v) && Object.getPrototypeOf(v) === Object.prototype); return v as Record<string, unknown>; };
const text = (v: unknown): string | null => v === null ? null : (data(typeof v === "string" && v.length <= 32768 && !v.includes("\0")), v);
const id = (v: unknown): string => { data(typeof v === "string"); try { return entityId("product", v); } catch { throw new DomainError("INVALID_SETTINGS_AUDIT_DATA", "Invalid log identity"); } };
const pos = (v: unknown): number | null => v === null ? null : (data(typeof v === "number" && Number.isInteger(v) && v > 0 && v <= 2147483647), v);
const ts = (v: unknown): string | null => { if (v === null) return null; const s = text(v)!; data(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,6})?Z$/.test(s) && Number.isFinite(Date.parse(s)) && new Date(s).toISOString().slice(0, 19) === s.slice(0, 19)); return s; };
function fieldValue(src: Record<string, unknown>, f: SettingsAuditField): SettingsAuditValue {
  if (!Object.hasOwn(src, f.key)) return { state: "ABSENT" }; const v = src[f.key]; if (v === null) return { state: "NULL" };
  if (f.format === "rows") { const r = obj(v); data(Object.keys(r).length === 1 && Object.hasOwn(r, "rowCount") && Number.isSafeInteger(r.rowCount) && (r.rowCount as number) >= 0); return { state: "ROW_COUNT", value: r.rowCount as number }; }
  if (f.format === "ids") { data(Array.isArray(v) && v.length <= 1000); const ids = v.map(id); data(new Set(ids).size === ids.length); return { state: "IDS", value: ids }; }
  if (f.valueType === "boolean") data(typeof v === "boolean"); else if (f.valueType === "integer") data(typeof v === "number" && Number.isSafeInteger(v));
  else { data(typeof v === "string"); text(v); if (f.valueType === "uuid") id(v); if (f.valueType === "money") data(/^(?:0|[1-9]\d{0,15})\.\d{2}$/.test(v)); if (f.valueType === "timestamp") data(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,6})?(?:Z|[+-]\d\d:\d\d)$/.test(v) && Number.isFinite(Date.parse(v))); }
  return { state: "VALUE", value: v as string | boolean | number };
}
export function projectSettingsAuditItem(input: unknown): SettingsAuditItem {
  const r = obj(input); data(SETTINGS_AUDIT_MODULES.includes(r.module as SettingsAuditModule)); const mod = r.module as SettingsAuditModule;
  const fs = SETTINGS_AUDIT_FIELDS[mod], before = r.before_values === null ? {} : obj(r.before_values), after = obj(r.after_values);
  for (const vals of [before, after]) data(Object.keys(vals).every(k => fs.some(f => f.key === k)));
  data((r.action === null || SETTINGS_AUDIT_ACTIONS.includes(r.action as never)) && (mod === "CATEGORY" || (r.action !== "REORDER" && r.action !== "UNDO_REORDER")));
  const cred = r.credential_actions; data(Array.isArray(cred) && cred.length <= 1000 && cred.every(a => a === "CREATE" || a === "RESET_PASSWORD") && (mod === "STAFF" || mod === "ACCOUNT" || cred.length === 0));
  return { id: id(r.id), operationId: id(r.operation_id), occurredAt: ts(r.occurred_at), module: mod, object: { id: id(r.object_id), name: text(r.object_name), code: text(r.object_code) }, actor: { accountId: r.actor_account_id === null ? null : id(r.actor_account_id), staffId: r.actor_staff_id === null ? null : id(r.actor_staff_id), name: text(r.actor_name), loginName: text(r.actor_login_name) }, action: r.action as SettingsAuditItem["action"], oldVersion: pos(r.old_version), newVersion: pos(r.new_version), changes: fs.filter(f => Object.hasOwn(before, f.key) || Object.hasOwn(after, f.key)).map(f => ({ field: f.key, label: f.label, before: fieldValue(before, f), after: fieldValue(after, f) })), credentialActions: [...cred] as ("CREATE" | "RESET_PASSWORD")[] };
}
export function createSettingsAuditService(reader: SettingsAuditReader) {
  if (typeof reader?.read !== "function") throw new TypeError("Settings logs require an explicit authorized reader");
  return Object.freeze({ async query(actorInput: ActorContext, input: unknown, signal: AbortSignal): Promise<SettingsAuditPage> {
    const actor = checkedActor(actorInput, "Invalid trusted settings audit actor"), query = parseSettingsAuditQuery(input); activeSettingsAudit(signal);
    const raw = await reader.read(actor, query, signal); activeSettingsAudit(signal); const modules = settingsAuditModulesFor(raw.role, query);
    requireDomain(typeof raw.total === "string" && /^(?:0|[1-9]\d*)$/.test(raw.total) && BigInt(raw.total) <= BigInt(Number.MAX_SAFE_INTEGER), "INVALID_SETTINGS_AUDIT_DATA", "Invalid exact log count");
    const total = Number(raw.total); requireDomain(Array.isArray(raw.items) && raw.items.length === Math.min(query.pageSize, Math.max(0, total - (query.page - 1) * query.pageSize)), "INVALID_SETTINGS_AUDIT_DATA", "Inconsistent bounded log page");
    const ids = new Set<string>(), items = raw.items.map(projectSettingsAuditItem);
    for (const item of items) { requireDomain(!ids.has(item.id) && modules.includes(item.module) && (query.objectId === null || item.object.id === query.objectId), "INVALID_SETTINGS_AUDIT_DATA", "Log scope differs from authorized query"); ids.add(item.id); }
    return { items, total, page: query.page, pageSize: query.pageSize };
  } });
}

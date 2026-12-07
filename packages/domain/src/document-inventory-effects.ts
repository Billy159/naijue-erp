import type { DocumentStatus, SalesHeaderRow, SalesLineRow, TransferHeaderRow, TransferLineRow } from "./index.ts";
import { requireDomain } from "./index.ts";
import type { InventoryLedgerRow, InventorySource } from "./index.ts";
import { businessDate, checkedQuantity, entityId, nextVersion, version, type BusinessDate, type EntityId, type Quantity, type Version } from "./index.ts";

export type DocumentInventorySnapshot =
  | { readonly kind: "SALES"; readonly header: Pick<SalesHeaderRow, "id" | "businessType" | "businessDate" | "warehouseId" | "status" | "version">; readonly lines: readonly Pick<SalesLineRow, "id" | "salesId" | "lineNo" | "skuId" | "quantity" | "isCurrent">[] }
  | { readonly kind: "TRANSFER"; readonly header: Pick<TransferHeaderRow, "id" | "businessDate" | "fromWarehouseId" | "toWarehouseId" | "status" | "version">; readonly lines: readonly Pick<TransferLineRow, "id" | "transferId" | "lineNo" | "skuId" | "quantity" | "isCurrent">[] };
export interface DocumentInventoryKey { readonly warehouseId: EntityId<"warehouse">; readonly skuId: EntityId<"sku"> }
export interface DocumentInventoryDelta extends DocumentInventoryKey { readonly quantityDelta: Quantity }
export interface DocumentInventoryEffect extends DocumentInventoryDelta { readonly source: InventorySource }
export interface DocumentInventoryLedgerIntent extends DocumentInventoryEffect {
  readonly intentKey: string; readonly operationId: EntityId<"operation">; readonly eventKind: "APPROVE" | "UNAPPROVE";
  readonly sourceDocumentVersion: Version; readonly businessDate: BusinessDate; readonly reversesEntryId: EntityId<"ledger"> | null; readonly baselineAnchorOperationId: EntityId<"operation"> | null;
}
export interface DocumentInventoryLedgerEvidence extends InventoryLedgerRow { readonly baselineAnchorOperationId?: EntityId<"operation"> | null }
export interface DocumentInventoryMigrationReceipt { readonly id: EntityId<"operation">; readonly action: "MIGRATE_DOCUMENT"; readonly status: "COMMITTED"; readonly targetKind: DocumentInventorySnapshot["kind"]; readonly targetId: EntityId<"sales"> | EntityId<"transfer">; readonly targetVersion: Version; readonly actorAccountId: EntityId<"account">; readonly completedAt: string }
export interface DocumentInventoryMigrationAudit { readonly operationId: EntityId<"operation">; readonly actorAccountId: EntityId<"account">; readonly occurredAt: string; readonly oldVersion: null; readonly newVersion: Version }
export interface DocumentInventorySourceEvidence { readonly batchId: string; readonly sourceRecordId: string; readonly sourceSystem: string; readonly sourceEntityType: string; readonly sourceKey: string; readonly sourceRecordSha256: string }
export type DocumentInventoryBaselineCoverage = { readonly state: "CONFIRMED"; readonly baselineBatchId: string; readonly baselineManifestSha256: string; readonly cutoffAt: string; readonly snapshotKey: string } | { readonly state: "UNKNOWN"; readonly reason: string };
export interface DocumentInventoryMigrationInput { readonly snapshot: DocumentInventorySnapshot; readonly source: DocumentInventorySourceEvidence; readonly receipt: DocumentInventoryMigrationReceipt; readonly audit: DocumentInventoryMigrationAudit; readonly coverage: DocumentInventoryBaselineCoverage }
export type PublishedDocumentInventoryInput = Omit<DocumentInventoryMigrationInput, "source"> & { readonly basis: "PUBLISHED_ORDINARY_AUDIT"; readonly source?: never };
export type DocumentInventoryAnchor = (DocumentInventoryMigrationInput | PublishedDocumentInventoryInput) & { readonly kind: "BASELINE_ANCHOR"; readonly baselineEffects: readonly DocumentInventoryEffect[] };
export type DocumentInventoryPriorEvidence = { readonly kind: "RUNTIME_LEDGER"; readonly entries: readonly DocumentInventoryLedgerEvidence[] } | { readonly kind: "BASELINE_ANCHOR"; readonly anchor: DocumentInventoryAnchor; readonly entries: readonly DocumentInventoryLedgerEvidence[] } | { readonly kind: "UNKNOWN"; readonly reason: string };
export interface DocumentInventoryTransitionInput { readonly stockBasis?: "RUNTIME_LEDGER" | "CUTOFF_HISTORY"; readonly action: "SAVE" | "APPROVE" | "UNAPPROVE" | "VOID"; readonly operationId: EntityId<"operation">; readonly before: DocumentInventorySnapshot | null; readonly after: DocumentInventorySnapshot; readonly priorEvidence?: DocumentInventoryPriorEvidence }
export interface DocumentInventoryTransitionPlan { readonly touchedKeys: readonly DocumentInventoryKey[]; readonly ledgerIntents: readonly DocumentInventoryLedgerIntent[]; readonly balanceDeltas: readonly DocumentInventoryDelta[] }
export type InventoryEffectBalanceKnowledge = DocumentInventoryKey & ({ readonly state: "KNOWN"; readonly quantity: Quantity } | { readonly state: "PUBLISHED_ZERO"; readonly baselineBatchId: string; readonly baselineManifestSha256: string } | { readonly state: "UNKNOWN" | "NOT_READY" | "MISSING" | "NO_SUCH_SKU" | "FAILED"; readonly reason?: string });
export interface InventoryEffectBalancePlan extends DocumentInventoryDelta { readonly quantityBefore: Quantity; readonly quantityAfter: Quantity }

const compare = (a: string, b: string): number => a < b ? -1 : a > b ? 1 : 0;
const keyOf = (r: { readonly warehouseId: string; readonly skuId: string }): string => JSON.stringify([r.warehouseId, r.skuId]);
const sourceKey = (s: InventorySource): string => s.kind === "SALES" ? JSON.stringify([s.kind, s.salesId, s.salesLineId, s.endpoint]) : JSON.stringify([s.kind, s.transferId, s.transferLineId, s.endpoint]);
const effectKey = (e: DocumentInventoryEffect): string => JSON.stringify([sourceKey(e.source), e.warehouseId, e.skuId, e.quantityDelta.toString()]);
const actualTime = (v: string): boolean => typeof v === "string" && /(?:Z|[+-]\d{2}:\d{2})$/.test(v) && Number.isFinite(Date.parse(v));
const uuid = (v: string): boolean => typeof v === "string" && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(v);
const digest = (v: string): boolean => typeof v === "string" && /^[0-9a-f]{64}$/.test(v);

function validateHeader(s: DocumentInventorySnapshot): void {
  requireDomain(s.kind === "SALES" || s.kind === "TRANSFER", "INVALID_DOCUMENT_KIND", "Expected ordinary sales or transfer");
  entityId(s.kind === "SALES" ? "sales" : "transfer", s.header.id); version(s.header.version); businessDate(s.header.businessDate);
  requireDomain(["DRAFT", "APPROVED", "VOID"].includes(s.header.status), "INVALID_STATE", "Unsupported ordinary status");
  if (s.kind === "SALES") { entityId("warehouse", s.header.warehouseId); requireDomain(["SALE", "RETURN", "EXCHANGE"].includes(s.header.businessType), "INVALID_BUSINESS_TYPE", "Unsupported sales business type"); }
  else { entityId("warehouse", s.header.fromWarehouseId); entityId("warehouse", s.header.toWarehouseId); requireDomain(s.header.fromWarehouseId !== s.header.toWarehouseId, "SAME_WAREHOUSE", "Transfer endpoints must differ"); }
}

export function canonicalDocumentInventorySnapshot(input: DocumentInventorySnapshot): string {
  const s = structuredClone(input); validateHeader(s);
  const header = s.kind === "SALES" ? [s.kind, s.header.id, s.header.businessType, s.header.businessDate, s.header.warehouseId, s.header.status, s.header.version] : [s.kind, s.header.id, s.header.businessDate, s.header.fromWarehouseId, s.header.toWarehouseId, s.header.status, s.header.version];
  const lines = s.lines.filter(l => l.isCurrent).map(l => { checkedQuantity(l.quantity); return [l.id, "salesId" in l ? l.salesId : l.transferId, l.lineNo, l.skuId, l.quantity.toString()]; }).sort((a, b) => compare(JSON.stringify(a), JSON.stringify(b)));
  return JSON.stringify([header, lines]);
}

export function documentInventoryEffects(input: DocumentInventorySnapshot, stockBasis?: "RUNTIME_LEDGER" | "CUTOFF_HISTORY"): readonly DocumentInventoryEffect[] {
  const s = structuredClone(input); validateHeader(s); if (s.header.status !== "APPROVED") return [];
  const current = s.lines.filter(l => l.isCurrent); requireDomain(current.length > 0, "EMPTY_DOCUMENT", "Approved exposure requires actual current lines");
  const ids = new Set<string>(), positions = new Set<number>(), effects: DocumentInventoryEffect[] = [];
  for (const line of current) {
    const owned = s.kind === "SALES" ? "salesId" in line && line.salesId === s.header.id : "transferId" in line && line.transferId === s.header.id;
    requireDomain(owned && Number.isSafeInteger(line.lineNo) && line.lineNo > 0 && !ids.has(line.id) && !positions.has(line.lineNo), s.kind === "SALES" ? "INVALID_LINE" : "INVALID_TRANSFER_LINE", "Expected unique owned current line identities and positions");
    entityId(s.kind === "SALES" ? "salesLine" : "transferLine", line.id); entityId("sku", line.skuId); ids.add(line.id); positions.add(line.lineNo);
    const q = checkedQuantity(line.quantity);
    if (s.kind === "SALES") {
      requireDomain(q !== 0n && (s.header.businessType !== "SALE" || q > 0n || current.some(r => r.quantity > 0n) || stockBasis === "CUTOFF_HISTORY"), "INVALID_SALES_QUANTITY", "SALE needs a positive row; mixed SALE and independent RETURN/EXCHANGE keep nonzero signed quantities");
      effects.push({ warehouseId: s.header.warehouseId, skuId: line.skuId, quantityDelta: checkedQuantity(-q), source: { kind: "SALES", salesId: s.header.id, salesLineId: entityId("salesLine", line.id), endpoint: "SALES_WAREHOUSE" } });
    } else {
      requireDomain(q > 0n, "INVALID_TRANSFER_LINE", "Ordinary transfer quantity must be positive, never abs-converted");
      const transferLineId = entityId("transferLine", line.id);
      effects.push({ warehouseId: s.header.fromWarehouseId, skuId: line.skuId, quantityDelta: checkedQuantity(-q), source: { kind: "TRANSFER", transferId: s.header.id, transferLineId, endpoint: "FROM" } },
        { warehouseId: s.header.toWarehouseId, skuId: line.skuId, quantityDelta: q, source: { kind: "TRANSFER", transferId: s.header.id, transferLineId, endpoint: "TO" } });
    }
  }
  aggregate(effects);
  return effects.sort((a, b) => compare(sourceKey(a.source), sourceKey(b.source)));
}

function aggregate(rows: readonly DocumentInventoryDelta[]): readonly DocumentInventoryDelta[] {
  const byKey = new Map<string, { warehouseId: EntityId<"warehouse">; skuId: EntityId<"sku">; amount: bigint }>();
  for (const r of rows) {
    entityId("warehouse", r.warehouseId); entityId("sku", r.skuId); checkedQuantity(r.quantityDelta);
    const k = keyOf(r), found = byKey.get(k); if (found) found.amount += r.quantityDelta; else byKey.set(k, { warehouseId: r.warehouseId, skuId: r.skuId, amount: r.quantityDelta });
  }
  return [...byKey.entries()].sort(([a], [b]) => compare(a, b)).map(([, r]) => ({ warehouseId: r.warehouseId, skuId: r.skuId, quantityDelta: checkedQuantity(r.amount) })).filter(r => r.quantityDelta !== 0n);
}

export function diffDocumentInventoryEffects(beforeInput: DocumentInventorySnapshot | null, afterInput: DocumentInventorySnapshot, stockBasis?: "RUNTIME_LEDGER" | "CUTOFF_HISTORY"): readonly DocumentInventoryDelta[] {
  const { before, after } = structuredClone({ before: beforeInput, after: afterInput });
  if (before) requireDomain(before.kind === after.kind && before.header.id === after.header.id, "DOCUMENT_ID_MISMATCH", "A transition must retain ordinary document identity");
  const union = new Map<string, { warehouseId: EntityId<"warehouse">; skuId: EntityId<"sku">; amount: bigint }>();
  for (const r of before ? aggregate(documentInventoryEffects(before, stockBasis)) : []) union.set(keyOf(r), { warehouseId: r.warehouseId, skuId: r.skuId, amount: -r.quantityDelta });
  for (const r of aggregate(documentInventoryEffects(after, stockBasis))) { const k = keyOf(r), f = union.get(k); if (f) f.amount += r.quantityDelta; else union.set(k, { warehouseId: r.warehouseId, skuId: r.skuId, amount: r.quantityDelta }); }
  return [...union.entries()].sort(([a], [b]) => compare(a, b)).map(([, r]) => ({ warehouseId: r.warehouseId, skuId: r.skuId, quantityDelta: checkedQuantity(r.amount) })).filter(r => r.quantityDelta !== 0n);
}

function validateMigration(input: DocumentInventoryMigrationInput | PublishedDocumentInventoryInput): void {
  const { snapshot, receipt, audit, source, coverage } = input;
  validateHeader(snapshot); canonicalDocumentInventorySnapshot(snapshot); documentInventoryEffects(snapshot, "CUTOFF_HISTORY");
  entityId("operation", receipt.id); entityId("account", receipt.actorAccountId);
  requireDomain(receipt.action === "MIGRATE_DOCUMENT" && receipt.status === "COMMITTED" && receipt.targetKind === snapshot.kind && receipt.targetId === snapshot.header.id && receipt.targetVersion === snapshot.header.version && actualTime(receipt.completedAt), "INVALID_BASELINE_ANCHOR", "Anchor must be the real committed migration receipt for this exact ordinary document version");
  requireDomain(audit.operationId === receipt.id && audit.actorAccountId === receipt.actorAccountId && audit.occurredAt === receipt.completedAt && audit.oldVersion === null && audit.newVersion === snapshot.header.version, "INVALID_BASELINE_ANCHOR", "Real migration audit must match receipt, actor, time and initialized version");
  if ("basis" in input) requireDomain(input.basis === "PUBLISHED_ORDINARY_AUDIT" && source === undefined && coverage.state === "CONFIRMED", "INVALID_BASELINE_ANCHOR", "Published ordinary audit requires confirmed baseline coverage, not fabricated source identity");
  else requireDomain(source !== undefined && uuid(source.batchId) && uuid(source.sourceRecordId) && typeof source.sourceSystem === "string" && source.sourceSystem.length > 0 && typeof source.sourceEntityType === "string" && source.sourceEntityType.length > 0 && typeof source.sourceKey === "string" && source.sourceKey.length > 0 && digest(source.sourceRecordSha256), "INVALID_BASELINE_ANCHOR", "Anchor requires immutable exact source identity and content hash");
  if (coverage.state === "CONFIRMED") requireDomain(uuid(coverage.baselineBatchId) && digest(coverage.baselineManifestSha256) && actualTime(coverage.cutoffAt) && coverage.snapshotKey === canonicalDocumentInventorySnapshot(snapshot), "INVALID_BASELINE_ANCHOR", "Confirmed cutoff coverage must bind the selected baseline to the exact effective snapshot");
  else requireDomain(coverage.state === "UNKNOWN" && typeof coverage.reason === "string" && coverage.reason.length > 0, "INVALID_BASELINE_ANCHOR", "Unknown coverage must remain explicit, not invented as confirmed zero");
}

export function planDocumentInventoryMigration(input: DocumentInventoryMigrationInput): { readonly anchor: DocumentInventoryAnchor; readonly ledgerIntents: readonly []; readonly balanceDeltas: readonly []; readonly touchedKeys: readonly [] } {
  const stable = structuredClone(input); validateMigration(stable);
  return { anchor: { ...stable, kind: "BASELINE_ANCHOR", baselineEffects: documentInventoryEffects(stable.snapshot, "CUTOFF_HISTORY") }, ledgerIntents: [], balanceDeltas: [], touchedKeys: [] };
}
export function planPublishedDocumentInventoryAnchor(input: Omit<DocumentInventoryMigrationInput, "source">): DocumentInventoryAnchor {
  const stable: PublishedDocumentInventoryInput = { ...structuredClone(input), basis: "PUBLISHED_ORDINARY_AUDIT" };
  requireDomain(!("source" in stable), "INVALID_BASELINE_ANCHOR", "Published business projection must not carry source data");
  validateMigration(stable);
  return { ...stable, kind: "BASELINE_ANCHOR", baselineEffects: documentInventoryEffects(stable.snapshot, "CUTOFF_HISTORY") };
}

function validateState(input: DocumentInventoryTransitionInput): void {
  const { before, after, action } = input;
  validateHeader(after); entityId("operation", input.operationId);
  requireDomain(["SAVE", "APPROVE", "UNAPPROVE", "VOID"].includes(action), "INVALID_ACTION", "Unsupported ordinary command");
  if (before === null) { requireDomain(action === "SAVE" && after.header.status === "DRAFT" && after.header.version === 1, "INVALID_STATE", "An ordinary document starts as a version-1 saved draft"); return; }
  validateHeader(before);
  requireDomain(before.kind === after.kind && before.header.id === after.header.id, "DOCUMENT_ID_MISMATCH", "Ordinary identity cannot change");
  requireDomain(after.header.version === nextVersion(before.header.version), "VERSION_CONFLICT", "Every real command increments the current version once");
  const status: DocumentStatus = action === "APPROVE" ? "APPROVED" : action === "VOID" ? "VOID" : "DRAFT";
  requireDomain(before.header.status === (action === "UNAPPROVE" ? "APPROVED" : "DRAFT") && after.header.status === status, "INVALID_STATE", "Use the ordinary draft→approve→unapprove→edit/reapprove lifecycle; only drafts can be voided");
  const norm = (s: DocumentInventorySnapshot) => canonicalDocumentInventorySnapshot({ ...s, header: { ...s.header, status: "DRAFT", version: version(1) } } as DocumentInventorySnapshot);
  requireDomain(action === "SAVE" || norm(before) === norm(after), "ACTION_CONTENT_MISMATCH", "Approval, unapproval and void do not implicitly edit document inventory facts");
}

function validateRuntimeHistory(s: DocumentInventorySnapshot, entries: readonly DocumentInventoryLedgerEvidence[]): readonly DocumentInventoryLedgerEvidence[] {
  const prov = (c: unknown): void => requireDomain(c, "MISSING_POSTING_PROVENANCE", "Complete exact ordinary posting operation/version/endpoint evidence is required");
  const byId = new Map<string, DocumentInventoryLedgerEvidence>(), groups = new Map<string, DocumentInventoryLedgerEvidence[]>(), byVer = new Map<number, string>(), groupSrc = new Map<string, Set<string>>();
  const reversed = new Set<string>(), anchorIds = new Set<string>();
  for (const r of entries) {
    prov(uuid(r.id) && uuid(r.operationId) && !byId.has(r.id) && Number.isSafeInteger(r.sourceDocumentVersion) && r.sourceDocumentVersion > 0 && r.sourceDocumentVersion <= s.header.version && typeof r.quantityDelta === "bigint" && r.quantityDelta !== 0n && r.quantityDelta >= -(2n ** 63n) && r.quantityDelta <= 2n ** 63n - 1n && uuid(r.warehouseId) && uuid(r.skuId) && actualTime(r.postedAt));
    prov(r.source.kind === s.kind && (r.source.kind === "SALES" ? r.source.salesId === s.header.id && uuid(r.source.salesLineId) && r.source.endpoint === "SALES_WAREHOUSE" : r.source.transferId === s.header.id && uuid(r.source.transferLineId) && ["FROM", "TO"].includes(r.source.endpoint)));
    prov(typeof r.businessDate === "string" && /^\d{4}-\d{2}-\d{2}$/.test(r.businessDate) && Number.isFinite(Date.parse(r.businessDate + "T00:00:00Z")) && new Date(r.businessDate + "T00:00:00Z").toISOString().slice(0, 10) === r.businessDate);
    const anchor = r.baselineAnchorOperationId ?? null;
    prov((r.eventKind === "APPROVE" && r.reversesEntryId === null && anchor === null) || (r.eventKind === "UNAPPROVE" && ((r.reversesEntryId !== null) !== (anchor !== null))));
    if (anchor !== null) { prov(uuid(anchor)); anchorIds.add(anchor); }
    const g = groups.get(r.operationId), srcs = groupSrc.get(r.operationId) ?? new Set<string>();
    prov(!srcs.has(sourceKey(r.source))); srcs.add(sourceKey(r.source)); groupSrc.set(r.operationId, srcs);
    if (g) { prov(g[0]!.eventKind === r.eventKind && g[0]!.sourceDocumentVersion === r.sourceDocumentVersion && g[0]!.businessDate === r.businessDate && g[0]!.postedAt === r.postedAt); g.push(r); } else groups.set(r.operationId, [r]);
    const atV = byVer.get(r.sourceDocumentVersion); prov(atV === undefined || atV === r.operationId); byVer.set(r.sourceDocumentVersion, r.operationId); byId.set(r.id, r);
  }
  prov(anchorIds.size <= 1 && [...anchorIds].every(a => !groups.has(a)));
  const ordered = [...groups.values()].sort((a, b) => a[0]!.sourceDocumentVersion - b[0]!.sourceDocumentVersion);
  let prior: "APPROVE" | "UNAPPROVE" | undefined;
  for (let i = 0; i < ordered.length; i++) {
    const rows = ordered[i]!, first = rows[0]!; prov(first.eventKind !== prior); prior = first.eventKind;
    if (s.kind === "TRANSFER") {
      const pairs = new Map<string, DocumentInventoryLedgerEvidence[]>(), fromW = new Set<string>(), toW = new Set<string>();
      for (const r of rows) { prov(r.source.kind === "TRANSFER"); if (r.source.kind !== "TRANSFER") continue; const p = pairs.get(r.source.transferLineId) ?? []; p.push(r); pairs.set(r.source.transferLineId, p); }
      for (const p of pairs.values()) {
        const f = p.find(r => r.source.endpoint === "FROM"), t = p.find(r => r.source.endpoint === "TO");
        prov(p.length === 2 && f && t && f.skuId === t.skuId && f.warehouseId !== t.warehouseId && f.quantityDelta + t.quantityDelta === 0n && (first.eventKind === "APPROVE" ? f.quantityDelta < 0n && t.quantityDelta > 0n : f.quantityDelta > 0n && t.quantityDelta < 0n));
        if (f && t) { fromW.add(f.warehouseId); toW.add(t.warehouseId); }
      }
      prov(fromW.size === 1 && toW.size === 1);
    } else prov(new Set(rows.map(r => r.warehouseId)).size === 1);
    if (first.eventKind === "UNAPPROVE") {
      const anchors = new Set(rows.map(r => r.baselineAnchorOperationId ?? null));
      if (first.baselineAnchorOperationId != null) prov(i === 0 && anchors.size === 1 && rows.every(r => r.reversesEntryId === null));
      else {
        prov(anchors.size === 1 && anchors.has(null));
        const originals: DocumentInventoryLedgerEvidence[] = [];
        for (const r of rows) {
          const orig = r.reversesEntryId === null ? undefined : byId.get(r.reversesEntryId);
          prov(orig && orig.eventKind === "APPROVE" && !reversed.has(orig.id) && orig.sourceDocumentVersion + 1 === r.sourceDocumentVersion && orig.operationId !== r.operationId && orig.businessDate === r.businessDate && orig.quantityDelta === -r.quantityDelta && effectKey({ ...r, quantityDelta: orig.quantityDelta }) === effectKey(orig));
          if (orig) { reversed.add(orig.id); originals.push(orig); }
        }
        const origOps = new Set(originals.map(r => r.operationId));
        prov(origOps.size === 1 && originals.length === (groups.get(originals[0]?.operationId ?? "")?.length ?? -1));
      }
    }
  }
  return entries.filter(r => r.eventKind === "APPROVE" && !reversed.has(r.id));
}

function touchedInventoryKeys(rows: readonly DocumentInventoryKey[]): readonly DocumentInventoryKey[] {
  const keys = new Map<string, DocumentInventoryKey>();
  for (const r of rows) { entityId("warehouse", r.warehouseId); entityId("sku", r.skuId); keys.set(keyOf(r), { warehouseId: r.warehouseId, skuId: r.skuId }); }
  return [...keys.entries()].sort(([a], [b]) => compare(a, b)).map(([, v]) => v);
}

export function planDocumentInventoryTransition(submitted: DocumentInventoryTransitionInput): DocumentInventoryTransitionPlan {
  const input = structuredClone(submitted); validateState(input);
  const { before, after, action, operationId, priorEvidence: evidence } = input;
  let active: readonly DocumentInventoryLedgerEvidence[] = [];
  if (evidence && evidence.kind !== "UNKNOWN") {
    if (evidence.kind === "BASELINE_ANCHOR") { validateMigration(evidence.anchor); requireDomain(evidence.anchor.receipt.id !== operationId, "MISSING_POSTING_PROVENANCE", "A new command cannot reuse its migration operation identity"); }
    requireDomain(evidence.entries.every(r => r.operationId !== operationId && r.baselineAnchorOperationId !== operationId), "MISSING_POSTING_PROVENANCE", "Known posting and migration identities cannot be reused; committed retries replay their receipt");
    active = validateRuntimeHistory(before ?? after, evidence.entries);
    if (action !== "UNAPPROVE") requireDomain(active.length === 0, "MISSING_POSTING_PROVENANCE", "A draft operation cannot retain an active prior approval");
  }
  const balanceDeltas = diffDocumentInventoryEffects(before, after, input.stockBasis);
  if (action === "SAVE" || action === "VOID") return { ledgerIntents: [], balanceDeltas, touchedKeys: [] };
  let effects: readonly DocumentInventoryEffect[], originals: readonly DocumentInventoryLedgerEvidence[] = [], anchorId: EntityId<"operation"> | null = null;
  if (action === "APPROVE") effects = documentInventoryEffects(after, input.stockBasis);
  else {
    requireDomain(before, "INVALID_STATE", "Unapproval requires an existing approved document");
    const expected = documentInventoryEffects(before, input.stockBasis);
    requireDomain(evidence && evidence.kind !== "UNKNOWN", "MISSING_POSTING_PROVENANCE", "Unapproval requires actual prior runtime effects or a verified baseline anchor");
    if (evidence.kind === "BASELINE_ANCHOR") {
      const { anchor } = evidence; validateMigration(anchor);
      requireDomain(anchor.kind === "BASELINE_ANCHOR" && anchor.receipt.id !== operationId && evidence.entries.length === 0 && canonicalDocumentInventorySnapshot(anchor.snapshot) === canonicalDocumentInventorySnapshot(before) && anchor.baselineEffects.length === expected.length && anchor.baselineEffects.every((e, i) => effectKey(e) === effectKey(expected[i]!)), "MISSING_POSTING_PROVENANCE", "Anchor is only valid for the complete unchanged initial approved effect set, before any runtime posting");
      requireDomain(anchor.coverage.state === "CONFIRMED", "BASELINE_COVERAGE_UNKNOWN", "The selected stock baseline must explicitly cover this exact effective document version");
      anchorId = anchor.receipt.id;
    } else {
      requireDomain(evidence.entries.every(r => r.operationId !== operationId), "MISSING_POSTING_PROVENANCE", "A new reversal cannot reuse a prior operation identity; committed retries replay their receipt");
      const expBySrc = new Map(expected.map(e => [sourceKey(e.source), effectKey(e)]));
      requireDomain(active.length === expected.length && expected.length > 0 && new Set(active.map(r => r.operationId)).size === 1 && active.every(r => r.sourceDocumentVersion === before.header.version && r.businessDate === before.header.businessDate && expBySrc.get(sourceKey(r.source)) === effectKey(r)), "MISSING_POSTING_PROVENANCE", "Current active approval must match the entire exact effective line/endpoint set");
      originals = [...active].sort((a, b) => compare(sourceKey(a.source), sourceKey(b.source)));
    }
    effects = expected.map(e => ({ ...e, quantityDelta: checkedQuantity(-e.quantityDelta) }));
  }
  const origBySrc = new Map(originals.map(r => [sourceKey(r.source), r]));
  const ledgerIntents = effects.map(e => ({ ...e, intentKey: JSON.stringify([operationId, action, sourceKey(e.source)]), operationId, eventKind: action, sourceDocumentVersion: after.header.version, businessDate: after.header.businessDate, reversesEntryId: origBySrc.get(sourceKey(e.source))?.id ?? null, baselineAnchorOperationId: anchorId }));
  requireDomain(JSON.stringify(aggregate(ledgerIntents).map(x => [keyOf(x), x.quantityDelta.toString()])) === JSON.stringify(balanceDeltas.map(x => [keyOf(x), x.quantityDelta.toString()])), "INVENTORY_EFFECT_MISMATCH", "Every planned line/endpoint must exactly account for the whole vector difference");
  return { ledgerIntents, balanceDeltas, touchedKeys: touchedInventoryKeys(ledgerIntents) };
}

export function planInventoryEffectBalances(deltaInput: readonly DocumentInventoryDelta[], knowledgeInput: readonly InventoryEffectBalanceKnowledge[], touchedInput: readonly DocumentInventoryKey[] = []): readonly InventoryEffectBalancePlan[] {
  const { deltas, knowledge, touched } = structuredClone({ deltas: deltaInput, knowledge: knowledgeInput, touched: touchedInput });
  const byKey = new Map<string, InventoryEffectBalanceKnowledge>(), quantities = new Map<string, Quantity>();
  for (const r of knowledge) { requireDomain(!byKey.has(keyOf(r)), "DUPLICATE_INVENTORY_KEY", "Each inventory key needs one unambiguous locked read"); byKey.set(keyOf(r), r); }
  for (const k of touchedInventoryKeys([...deltas, ...touched])) {
    const f = byKey.get(keyOf(k));
    requireDomain(f, "INVENTORY_NOT_READY", "No read/coverage proof exists for an affected inventory key");
    requireDomain(f.state !== "FAILED", "INVENTORY_READ_FAILED", "An inventory read failure is not a zero balance");
    requireDomain(f.state === "KNOWN" || f.state === "PUBLISHED_ZERO", "INVENTORY_NOT_READY", "Unknown, missing or absent stock must not become zero");
    if (f.state === "PUBLISHED_ZERO") requireDomain(uuid(f.baselineBatchId) && digest(f.baselineManifestSha256), "INVENTORY_NOT_READY", "Published zero requires exact baseline identity and manifest proof");
    quantities.set(keyOf(k), f.state === "KNOWN" ? checkedQuantity(f.quantity) : checkedQuantity(0n));
  }
  return aggregate(deltas).map(d => { const quantityBefore = quantities.get(keyOf(d))!; return { ...d, quantityBefore, quantityAfter: checkedQuantity(quantityBefore + d.quantityDelta) }; });
}

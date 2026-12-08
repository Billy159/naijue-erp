/** Synthetic aggregate rules, not real-engine/schema/host evidence. */
import test from "node:test";
import assert from "node:assert/strict";
import { appendProductSkusInTransaction, createProductMaintenanceService } from "../packages/application/src/product-maintenance-service.ts";
import type { ProductAggregate, ProductAuditObject, ProductBarcodeInput, ProductMaintenanceDependencies, ProductMaintenanceEvidence, ProductMaintenanceTransaction, ProductSkuRecord, ProductSkuInput, ProductWriteValuesV2 } from "../packages/application/src/product-maintenance-ports.ts";
import { CATALOGUE_PRICE_KEYS } from "../packages/application/src/catalogue-price-input.ts";
import { requireDomain } from "../packages/domain/src/errors.ts";
import { actor, sid } from "./support/synthetic-fixtures.ts";
import type { ProductMaintenanceImageSnapshot } from "../packages/application/src/product-maintenance-ports.ts";
import type { ControlledProductMedia } from "../packages/application/src/product-query-ports.ts";
import { parseProductMaintenanceCommandV2, parseProductMaintenanceMediaCommandV2, orderProductImageWrites, planProductImageWrites } from "../packages/application/src/product-maintenance-validation.ts";
import { requestHash } from "../packages/application/src/request-hash.ts";
import { BARCODE_SCHEMES } from "../packages/application/src/barcode-generation.ts";
import type { DocumentProductSkuAppendInput, ProductImageChange, ProductMaintenanceImageMetadata, ProductMaintenanceMediaCommandV2 } from "../packages/application/src/product-maintenance-ports.ts";
const gid = (n: number) => sid("product", n);
function imageService(snapshot: ProductMaintenanceImageSnapshot | null, media: ControlledProductMedia | null = null, denied = false, failed = false, missing = false) {
    let reads = 0;
    const unused = async (): Promise<never> => { throw Error("UNEXPECTED_WRITE_OR_DETAIL"); };
    const tx: ProductMaintenanceTransaction = { evidence: { async assertAllowed(_actor, kind, action) { assert.equal(kind, "PRODUCT"); assert.equal(action, "DETAIL"); requireDomain(!denied, "FORBIDDEN", "SYNTHETIC DENIED"); }, getReceipt: unused, complete: unused },
        ...(!missing ? { async readImageSnapshot() { reads++; if (failed)
                throw Error("PRIVATE_SQL"); return snapshot; } } : {}),
        assertPendingCapacity: unused, load: unused, readReferences: unused, readCandidates: unused, validateReferences: unused, assertCanDelete: unused, putProduct: unused, putSku: unused, putBarcode: unused };
    return { service: createProductMaintenanceService({ unitOfWork: { async transaction(work) { return work(tx); } }, now: () => "UNUSED", newId: () => "UNUSED", media }), reads: () => reads };
}
const imageSnapshot = (): ProductMaintenanceImageSnapshot => ({ productId: gid(12001), version: 7, images: [{ id: gid(12002), productId: gid(12001), version: 3,
            fileRef: "PRIVATE_ORIGINAL_REF", role: null, colorId: null, mime: "image/png", byteSize: 68n, displayOrder: -3, createdAt: "2026-10-22T00:00:00.123456Z", createdByAccountId: null }] });
test("W15 richer images preserve actual root/image versions, unknown role/creator and only safe optional thumbnail links", async () => {
    const snapshot = imageSnapshot(), f = imageService(snapshot), input = { productId: snapshot.productId }, signal = new AbortController().signal;
    const result = await f.service.readImages(actor, input, signal);
    assert.equal(f.reads(), 1);
    assert.equal(result.version, 7);
    assert.equal(result.images[0]!.version, 3);
    assert.equal(result.images[0]!.role, null);
    assert.equal(result.images[0]!.createdByAccountId, null);
    assert.equal(result.images[0]!.displayOrder, -3);
    assert.equal(result.images[0]!.byteSize, "68");
    assert.equal(result.images[0]!.thumbnailState, "UNAVAILABLE");
    assert.equal(result.images[0]!.thumbnailUrl, null);
    assert.doesNotMatch(JSON.stringify(result), /fileRef|PRIVATE|productId.*productId/);
    let originalReads = 0, oldBatches = 0;
    const media: ControlledProductMedia = { deliveryOrigin: "https://synthetic.invalid", async resolveThumbnails() { oldBatches++; return []; }, async resolveOriginal() { originalReads++; throw Error("NOT_REQUESTED"); },
        async resolveAvailableThumbnails(read) { return [{ imageId: read.images[0]!.id, variant: "thumbnail", url: `https://synthetic.invalid/api/products/media/${snapshot.productId}/${snapshot.images[0]!.id}/${"a".repeat(64)}/thumbnail` }]; } };
    const ready = await imageService(snapshot, media).service.readImages(actor, input, signal);
    assert.equal(ready.images[0]!.thumbnailState, "READY");
    assert.equal(originalReads, 0);
    assert.equal(oldBatches, 0);
});
test("W15 richer images distinguish real empty, unavailable snapshot, failure, forbidden and malformed metadata", async () => {
    const snapshot = imageSnapshot(), input = { productId: snapshot.productId }, signal = new AbortController().signal;
    assert.deepEqual(await imageService({ ...snapshot, images: [] }).service.readImages(actor, input, signal), { productId: snapshot.productId, version: 7, images: [] });
    await assert.rejects(imageService(null).service.readImages(actor, input, signal), { code: "PRODUCT_NOT_FOUND" });
    await assert.rejects(imageService(snapshot, null, false, true).service.readImages(actor, input, signal), /PRIVATE_SQL/);
    await assert.rejects(imageService(snapshot, null, false, false, true).service.readImages(actor, input, signal), { code: "PRODUCT_MEDIA_NOT_READY" });
    const denied = imageService(snapshot, null, true);
    await assert.rejects(denied.service.readImages(actor, input, signal), { code: "FORBIDDEN" });
    assert.equal(denied.reads(), 0);
    for (const images of [[snapshot.images[0]!, snapshot.images[0]!], [{ ...snapshot.images[0]!, colorId: gid(1) }], [{ ...snapshot.images[0]!, byteSize: 0n }]])
        await assert.rejects(imageService({ ...snapshot, images }).service.readImages(actor, input, signal));
    await assert.rejects(imageService(snapshot).service.readImages(actor, { ...input, role: "ADMIN" }, signal), { code: "INVALID_PRODUCT_QUERY" });
});
function values(): ProductWriteValuesV2 & { readonly seasonIds: readonly string[] } {
    return { productCode: "ORIGINAL_00001", name: "SYNTHETIC PRODUCT", categoryId: gid(801), supplierId: gid(802), seasonIds: [gid(803)], sizeGroupId: gid(804),
        year: 2026, systemItemCode: "0000123", thickness: null, collarPantsType: null, defaultBarcodeSchemeId: BARCODE_SCHEMES.y2026, enabled: true,
        prices: Object.fromEntries(CATALOGUE_PRICE_KEYS.map(key => [key, key === "retail_price" ? "0.00" : null])) as ProductWriteValuesV2["prices"] };
}
function sku(colorId = gid(806)): ProductSkuInput { return { id: null, expectedVersion: null, skuCode: `SKU-${colorId}`, colorId, fitId: gid(807), sizeId: gid(808), enabled: true }; }
function barcode(item: ProductSkuInput, raw = "000012345 "): ProductBarcodeInput { return { id: null, barcode: raw, colorId: item.colorId, fitId: item.fitId, sizeId: item.sizeId, kind: "MAIN", schemeId: gid(805), enabled: true }; }
function command(key = "create") { const s = sku(); return { action: "CREATE" as const, requestKey: key, values: values(), skus: [s], barcodes: [barcode(s)] }; }
function fixture(prepareMode: "ready" | "missing" | "fail" = "ready", seasonMode = true, groupSizes?: readonly string[] | null, barcodeMode: "ready" | "invalid" | "nullsize" | "sample2026" | "missing" | "nullfit" = "ready", historical?: {
    productSegment: string;
    colorCode: string;
    sizeCode: string;
}) {
    let capacity = true, globalBarcodes: string[] = [], defaultHistoricalFit: string | null = null;
    let barcodeWriteFault: "conflict" | "other" | null = null;
    let selectionReads = 0, barcodeReads = 0;
    let sequence = 900, product: ProductAggregate | undefined, allow = true, failComplete = false, references = true, deletable = true;
    const receipts = new Map<string, NonNullable<Awaited<ReturnType<ProductMaintenanceEvidence["getReceipt"]>>>>();
    const audit: {
        before: ProductAuditObject | null;
        after: ProductAuditObject;
    }[] = [];
    let writes = 0;
    const dependencies: ProductMaintenanceDependencies = { now: () => "2026-10-22T06:00:00.000Z", newId: kind => sid(kind, sequence++), unitOfWork: {
            ...(seasonMode ? { seasonContract: "product-season-array-v1" as const } : {}),
            async transaction(work) {
                let prepared: Parameters<ProductMaintenanceEvidence["complete"]>[0] | undefined;
                const before = structuredClone(product), receiptBefore = structuredClone(receipts), auditLength = audit.length, writeCount = writes;
                const evidence: ProductMaintenanceEvidence = {
                    async assertAllowed() { requireDomain(allow, "FORBIDDEN", "SYNTHETIC DENIAL"); },
                    async getReceipt(_actor, key) { return receipts.get(key); },
                    ...(prepareMode === "missing" ? {} : { async prepare(c: Parameters<ProductMaintenanceEvidence["complete"]>[0]) { if (prepareMode === "fail")
                            throw Error("SYNTHETIC PREPARE FAILURE"); assert.equal(prepared, undefined); prepared = structuredClone(c); } }),
                    async complete(c) {
                        assert.deepEqual(c, prepared);
                        if (failComplete)
                            throw Error("SYNTHETIC RECEIPT FAULT");
                        const result = { operationId: c.operationId, kind: c.kind, targetId: c.targetId, version: c.newVersion };
                        audit.push({ before: c.beforeValues, after: c.afterValues });
                        receipts.set(c.requestKey, { requestHash: c.requestHash, action: c.action, result, completedAt: c.completedAt });
                        return result;
                    }
                };
                const tx: ProductMaintenanceTransaction = { evidence,
                    async readDefaultHistoricalFit() { return defaultHistoricalFit; },
                    async readExistingBarcodeValues(values) { return globalBarcodes.filter(x => values.includes(x)); },
                    async assertPendingCapacity() { requireDomain(capacity, "PRODUCT_EVIDENCE_CAPACITY_EXCEEDED", "SYNTHETIC CAPACITY"); },
                    ...(barcodeMode === "missing" ? {} : { async readBarcodeGenerationReferences(productId: string, schemeId: string, skus: readonly ProductSkuRecord[]) {
                            barcodeReads++;
                            assert.equal(productId, skus[0]!.productId);
                            const refs = (key: "colorId" | "fitId" | "sizeId", code: (id: string, i: number) => string | null) => [...new Set(skus.map(s => s[key]))].sort().map((id, i) => ({ id, code: code(id, i) }));
                            return { scheme: { id: schemeId, status: schemeId === BARCODE_SCHEMES.y2026 ? "CURRENT" : "HISTORICAL", codeLength: schemeId === BARCODE_SCHEMES.y2026 ? 15 : null }, ...(historical ? { historical: skus.map(s => ({ skuId: s.id, schemeId, ...historical, evidenceRef: "synthetic-reviewed-source" })) } : {}), colors: refs("colorId", (_id, i) => barcodeMode === "invalid" ? "X1" : barcodeMode === "sample2026" ? "504" : String(101 + i)).map(r => ({ ...r, code: r.code! })),
                                fits: refs("fitId", (_id, i) => barcodeMode === "nullfit" ? null : "56"[i]!), sizes: refs("sizeId", (id, i) => barcodeMode === "nullsize" && id === gid(808) ? null : barcodeMode === "sample2026" ? "207" : id === gid(808) ? "202" : id === gid(809) ? "203" : id === gid(810) ? "204" : String(202 + i)) };
                        } }),
                    ...(groupSizes === null ? {} : { async readSkuSelectionSizes(_productId: string, groupId: string) { selectionReads++; assert.equal(groupId, gid(804)); return groupSizes ?? [gid(808)]; } }),
                    async load(id) { return product?.product.id === id ? structuredClone(product) : undefined; },
                    async readReferences(p) {
                        return { ...(Object.hasOwn(p, "seasonIds") ? { seasons: (p.seasonIds ?? []).map(id => ({ id, name: `SYNTHETIC ${id}` })) } : {}), categoryPath: [{ id: p.categoryId, name: "SYNTHETIC CATEGORY" }], sizeGroup: { id: p.sizeGroupId, name: "SYNTHETIC GROUP" },
                            supplier: p.supplierId === null ? null : { id: p.supplierId, name: "SYNTHETIC SUPPLIER", enabled: true }, season: p.seasonId === null ? null : { id: p.seasonId, name: "SYNTHETIC SEASON" },
                            defaultBarcodeScheme: p.defaultBarcodeSchemeId === null ? null : { id: p.defaultBarcodeSchemeId, name: "SYNTHETIC SCHEME", ruleVersion: "1", status: "CURRENT" } };
                    },
                    async readCandidates(q) { return { ...q, total: 0, items: [] }; },
                    async validateReferences() { requireDomain(references, "PRODUCT_SIZE_GROUP_MISMATCH", "SYNTHETIC MISMATCH"); },
                    async assertCanDelete() { requireDomain(deletable, "PRODUCT_DELETE_NOT_READY", "SYNTHETIC UNKNOWN STOCK"); },
                    async putProduct(next, previous) { assert.ok(prepared, "audit must precede business mutation"); requireDomain(!previous || product?.product.version === previous.version, "VERSION_CONFLICT", "fixture CAS"); writes++; product = { product: structuredClone(next), skus: product?.skus ?? [], barcodes: product?.barcodes ?? [] }; },
                    async putSku(next) { writes++; if (!product)
                        throw Error("Missing root"); product = { ...product, skus: [...product.skus.filter(s => s.id !== next.id), structuredClone(next)] }; },
                    async putBarcode(next) { if (barcodeWriteFault === "conflict")
                        requireDomain(false, "BARCODE_CONFLICT", "SYNTHETIC UNIQUE CONFLICT"); if (barcodeWriteFault === "other")
                        throw Error("SYNTHETIC UNRELATED FAILURE"); writes++; if (!product)
                        throw Error("Missing root"); product = { ...product, barcodes: [...product.barcodes.filter(b => b.id !== next.id), structuredClone(next)] }; }
                };
                try {
                    return await work(tx);
                }
                catch (error) {
                    product = before;
                    receipts.clear();
                    for (const [k, v] of receiptBefore)
                        receipts.set(k, v);
                    audit.length = auditLength;
                    writes = writeCount;
                    throw error;
                }
            }
        } };
    return { dependencies, service: createProductMaintenanceService(dependencies), state: () => structuredClone(product), receipts, audit, writes: () => writes, selectionReads: () => selectionReads, barcodeReads: () => barcodeReads,
        setBarcodeWriteFault: (value: "conflict" | "other") => { barcodeWriteFault = value; }, setDefaultHistoricalFit: (id: string | null) => { defaultHistoricalFit = id; }, setGlobalBarcodes: (values: string[]) => { globalBarcodes = values; }, fullCapacity: () => { capacity = false; }, activate: () => Object.defineProperty(dependencies.unitOfWork, "seasonContract", { value: "product-season-array-v1" }), seed: (value: ProductAggregate) => { product = structuredClone(value); }, revoke: () => { allow = false; }, fault: (value: boolean) => { failComplete = value; }, badReferences: () => { references = false; }, unknownStock: () => { deletable = false; } };
}
test("prepared product: root and SKU/barcode writes require prepared exact evidence; missing/failing capability writes nothing", async () => {
    for (const mode of ["missing", "fail"] as const) {
        const f = fixture(mode);
        await assert.rejects(f.service.executeV2(actor, command()), mode === "missing" ? { code: "MAINTENANCE_PREPARE_NOT_READY" } : /SYNTHETIC PREPARE FAILURE/);
        assert.equal(f.writes(), 0);
        assert.equal(f.state(), undefined);
        assert.equal(f.receipts.size, 0);
    }
    const f = fixture(), c = command(), saved = await f.service.executeV2(actor, c);
    assert.deepEqual(await f.service.executeV2(actor, c), saved);
    assert.equal(f.audit.length, 1);
    assert.equal(f.writes(), 3);
});
test("product write: exact nine-price/actual SKU/raw barcode save, creation proof and original-key replay", async () => {
    const f = fixture(), c = command(), other = sku(gid(809));
    c.skus.push(other);
    c.barcodes.push(barcode(other, "00009999"));
    const saved = await f.service.executeV2(actor, c), state = f.state()!;
    assert.equal(saved.version, 1);
    assert.equal(state.skus.length, 2);
    assert.equal(state.barcodes.length, 2);
    assert.equal(state.product.prices.purchase_price, null);
    assert.equal(state.product.prices.retail_price, "0.00");
    assert.equal(state.barcodes[0]!.barcode, "000012345 ");
    assert.ok(state.skus.every(s => s.createdOperationId === saved.operationId));
    const afterSkus = f.audit[0]!.after.skus as readonly ProductAuditObject[];
    assert.ok(afterSkus.every(s => s.product_id === saved.targetId && s.created_operation_id === saved.operationId));
    const writes = f.writes();
    assert.deepEqual(await f.service.executeV2(actor, c), saved);
    assert.equal(f.writes(), writes);
    assert.equal(f.receipts.size, 1);
    assert.deepEqual((await f.service.receipt(actor, c.requestKey)).result, saved);
});
test("product write: root edit/sparse audit and default-scheme changes never rewrite existing barcode provenance", async () => {
    const f = fixture(), saved = await f.service.executeV2(actor, command()), prior = f.state()!;
    const nextValues = { ...values(), name: "EDITED", defaultBarcodeSchemeId: gid(811), prices: { ...values().prices, retail_price: null } };
    const edited = await f.service.executeV2(actor, { action: "EDIT", requestKey: "edit", id: saved.targetId, expectedVersion: 1,
        values: nextValues, skus: [], barcodes: [] });
    assert.equal(edited.version, 2);
    assert.equal(f.state()!.product.prices.retail_price, null);
    assert.deepEqual(f.state()!.barcodes, prior.barcodes);
    assert.deepEqual(f.state()!.skus, prior.skus);
    assert.equal(f.audit[1]!.before!.retail_price, "0.00");
    assert.equal(f.audit[1]!.after.retail_price, null);
    assert.equal(f.audit[1]!.after.default_barcode_scheme_id, gid(811));
    assert.ok(!Object.hasOwn(f.audit[1]!.after, "barcodes"));
    await assert.rejects(f.service.executeV2(actor, { action: "EDIT", requestKey: "no-change", id: saved.targetId, expectedVersion: 2,
        values: nextValues, skus: [], barcodes: [] }), { code: "NO_PRODUCT_CHANGE" });
});
test("compatible old code: exact retained SKU append preserves main and disabled bindings; original key replay and failed receipt are atomic", async () => {
    const f = fixture(), created = await f.service.executeV2(actor, command()), baseline = f.state()!;
    const spec = baseline.skus[0]!;
    const old: ProductBarcodeInput = { id: null, barcode: "0000-compatible raw ", colorId: spec.colorId, fitId: spec.fitId, sizeId: spec.sizeId,
        kind: "CONFIRMED_OLD", schemeId: null, enabled: false };
    const edit = { action: "EDIT" as const, requestKey: "append-compatible-old", id: created.targetId, expectedVersion: 1, values: values(), skus: [], barcodes: [old] };
    const result = await f.service.executeV2(actor, edit), next = f.state()!;
    assert.equal(next.barcodes.length, baseline.barcodes.length + 1);
    assert.deepEqual(next.barcodes[0], baseline.barcodes[0]);
    const added = next.barcodes.find(b => b.barcode === old.barcode)!;
    assert.equal(added.skuId, spec.id);
    assert.equal(added.kind, "CONFIRMED_OLD");
    assert.equal(added.enabled, false);
    assert.equal(added.schemeId, null);
    assert.deepEqual(next.skus, baseline.skus);
    assert.equal(next.product.version, 2);
    const n = f.writes();
    assert.deepEqual(await f.service.executeV2(actor, edit), result);
    assert.equal(f.writes(), n);
    await assert.rejects(f.service.executeV2(actor, { ...edit, requestKey: "wrong-compatible-coordinate", expectedVersion: 2,
        barcodes: [{ ...old, barcode: "another-old", sizeId: gid(9999) }] }), { code: "PRODUCT_SPEC_NOT_FOUND" });
    assert.deepEqual(f.state(), next);
    f.fault(true);
    await assert.rejects(f.service.executeV2(actor, { ...edit, requestKey: "compatible-failed-completion", expectedVersion: 2,
        barcodes: [{ ...old, barcode: "failed-old" }] }), /SYNTHETIC RECEIPT FAULT/);
    assert.deepEqual(f.state(), next);
    assert.equal(f.receipts.has("compatible-failed-completion"), false);
});
test("product write: invalid explicit price/identity inputs fail before persistence", async () => {
    for (const c of [
        { ...command(), actor }, { ...command(), values: { ...values(), prices: { retail_price: "0.00" } } },
        { ...command(), skus: [] },
        { ...command(), skus: [sku(), sku()] }, { ...command(), values: { ...values(), prices: { ...values().prices, retail_price: "0.001" } } }
    ]) {
        const f = fixture();
        await assert.rejects(f.service.executeV2(actor, c));
        assert.equal(f.state(), undefined);
        assert.equal(f.receipts.size, 0);
    }
});
test("product write: CAS, original-code/coordinate/binding conflicts and current denial preserve native facts", async () => {
    const f = fixture(), c = command(), saved = await f.service.executeV2(actor, c), prior = f.state()!;
    const base = { action: "EDIT", requestKey: "edit", id: saved.targetId, expectedVersion: 1, values: values(), skus: [], barcodes: [] };
    await assert.rejects(f.service.executeV2(actor, { ...base, expectedVersion: 2 }), { code: "VERSION_CONFLICT" });
    await assert.rejects(f.service.executeV2(actor, { ...base, values: { ...values(), productCode: "CHANGED" } }), { code: "IMMUTABLE_PRODUCT_CODE" });
    await assert.rejects(f.service.executeV2(actor, { ...base, skus: [{ ...sku(), id: prior.skus[0]!.id, expectedVersion: 1, sizeId: gid(999) }] }), { code: "IMMUTABLE_SKU_IDENTITY" });
    await assert.rejects(f.service.executeV2(actor, { ...base, barcodes: [{ ...barcode(sku(), "CHANGED"), id: prior.barcodes[0]!.id }] }), { code: "IMMUTABLE_BARCODE_IDENTITY" });
    await assert.rejects(f.service.executeV2(actor, { ...c, values: { ...values(), name: "DIFFERENT" } }), { code: "IDEMPOTENCY_CONFLICT" });
    assert.deepEqual(f.state(), prior);
    f.revoke();
    await assert.rejects(f.service.executeV2(actor, c), { code: "FORBIDDEN" });
    await assert.rejects(f.service.receipt(actor, c.requestKey), { code: "FORBIDDEN" });
});
test("product write: reference/receipt faults roll back root plus all children; unknown stock cannot authorize delete", async () => {
    const f = fixture();
    f.fault(true);
    await assert.rejects(f.service.executeV2(actor, command()));
    assert.equal(f.state(), undefined);
    assert.equal(f.receipts.size, 0);
    f.fault(false);
    const saved = await f.service.executeV2(actor, command()), prior = f.state()!;
    f.unknownStock();
    await assert.rejects(f.service.executeV2(actor, { action: "DELETE", requestKey: "delete", id: saved.targetId, expectedVersion: 1 }), { code: "PRODUCT_DELETE_NOT_READY" });
    assert.deepEqual(f.state(), prior);
    const g = fixture();
    g.badReferences();
    await assert.rejects(g.service.executeV2(actor, command()), { code: "PRODUCT_SIZE_GROUP_MISMATCH" });
    assert.equal(g.writes(), 0);
});
function commandV2(key = "v2", seasons: readonly string[] | null = [gid(850), gid(803)]) {
    return { ...command(key), values: { ...values(), seasonIds: seasons } };
}
const scheme2026 = "0e70e45e-1a51-4d44-afe8-0002cf3fb7ef";
test("2026 confirmed synthetic sample flows through service into one bound SKU", async () => {
    const f = fixture("ready", true, [gid(808)], "sample2026"), c = { ...commandV2("sample-2026"), values: { ...commandV2().values, defaultBarcodeSchemeId: scheme2026, systemItemCode: "5395661" }, skus: [], barcodes: [], skuSelection: { colorIds: [gid(806)], fitIds: [gid(807)] } };
    const saved = await f.service.executeV2(actor, c), state = f.state()!;
    assert.equal(state.barcodes[0]!.barcode, "555395661504207");
    assert.equal(state.barcodes[0]!.skuId, state.skus[0]!.id);
    assert.deepEqual(await f.service.executeV2(actor, c), saved);
    assert.equal(f.state()!.barcodes.length, 1);
});
test("selected five schemes generate from product default and current reference codes", async () => {
    for (const [schemeId, prefix] of [[BARCODE_SCHEMES.y2018, "8"], [BARCODE_SCHEMES.y2020, "0"], [BARCODE_SCHEMES.y2021, "6"], [BARCODE_SCHEMES.y2021fit, "2"], [BARCODE_SCHEMES.y2023, "9"]] as const) {
        const f = fixture("ready", true, [gid(808)], "ready", { productSegment: "WRONG-OLD", colorCode: "0", sizeCode: "07" });
        const c = { ...commandV2(`scheme-${schemeId}`), values: { ...commandV2().values, defaultBarcodeSchemeId: schemeId, systemItemCode: "00ABC" }, skus: [], barcodes: [], skuSelection: { colorIds: [gid(806)], fitIds: [gid(807)] } };
        const result = await f.service.executeV2(actor, c), state = f.state()!;
        assert.equal(state.skus.length, 1);
        assert.equal(state.barcodes[0]!.barcode, `${prefix}00ABC101202`);
        assert.equal(state.barcodes[0]!.skuId, state.skus[0]!.id);
        assert.deepEqual(await f.service.executeV2(actor, c), result);
    }
});
test("historical missing item code permits new SKU empty on ordinary edit", async () => { const f = fixture("ready", true, [gid(808)]), c = commandV2("old-code-seed"), saved = await f.service.executeV2(actor, c), old = f.state()!; f.seed({ ...old, product: { ...old.product, systemItemCode: null } }); await f.service.executeV2(actor, { action: "EDIT", id: saved.targetId, expectedVersion: 1, requestKey: "missing-history-default", values: { ...c.values, systemItemCode: null }, skus: [], barcodes: [], skuSelection: { colorIds: [gid(806), gid(899)], fitIds: [gid(807)] } }); assert.equal(f.state()!.skus.length, 2); assert.equal(f.state()!.barcodes.length, 1); assert.equal(f.receipts.size, 2); });
test("2026 literal numeric fit and missing size skip only incomplete SKU", async () => { const f = fixture("ready", true, [gid(808), gid(809)], "nullsize"), c = { ...commandV2("fit-numeric"), values: { ...commandV2().values, defaultBarcodeSchemeId: scheme2026 }, skus: [], barcodes: [], skuSelection: { colorIds: [gid(806)], fitIds: [gid(807)] } }; await f.service.executeV2(actor, c); assert.equal(f.state()!.skus.length, 2); assert.deepEqual(f.state()!.barcodes.map(b => b.barcode), ["550000123101203"]); });
test("explicit existing SKU barcode fill is opt-in, scoped, replay-safe and cannot revive disabled rows", async () => {
    const f = fixture("ready", true, [gid(808)], "sample2026"), c = { ...commandV2("retain-for-fill"), values: { ...commandV2().values, defaultBarcodeSchemeId: scheme2026, systemItemCode: "5395661" }, skus: [sku()], barcodes: [barcode(sku(), "old-source-code")] };
    const created = await f.service.executeV2(actor, c), original = f.state()!, old = original.skus[0]!;
    f.seed({ ...original, barcodes: [] });
    const common = { action: "EDIT" as const, id: created.targetId, expectedVersion: 1, values: c.values, skus: [], barcodes: [], skuSelection: { colorIds: [old.colorId], fitIds: [old.fitId] } };
    await f.service.executeV2(actor, { ...common, requestKey: "ordinary-save", values: { ...c.values, name: "edited" } });
    assert.equal(f.state()!.barcodes.length, 0);
    const fill = { ...common, requestKey: "explicit-fill", expectedVersion: 2, values: { ...c.values, name: "edited" }, generateBarcodeSkuIds: [old.id] };
    const result = await f.service.executeV2(actor, fill), next = f.state()!;
    assert.deepEqual(next.skus[0], old);
    assert.equal(next.barcodes.length, 1);
    assert.equal(next.barcodes[0]!.skuId, old.id);
    assert.equal(next.barcodes[0]!.barcode, "555395661504207");
    assert.deepEqual(await f.service.executeV2(actor, fill), result);
    assert.deepEqual(f.state(), next);
    const disabled = { ...next, skus: [{ ...old, enabled: false }], barcodes: [] };
    f.seed(disabled);
    await assert.rejects(f.service.executeV2(actor, { ...fill, requestKey: "disabled-fill", expectedVersion: 3 }), { code: "PRODUCT_BARCODE_SKU_NOT_AVAILABLE" });
    assert.deepEqual(f.state(), disabled);
    f.seed({ ...next, barcodes: [{ ...next.barcodes[0]!, enabled: false }] });
    const retained = f.state();
    await f.service.executeV2(actor, { ...fill, requestKey: "disabled-main", expectedVersion: 3 });
    assert.deepEqual(f.state()!.barcodes, retained!.barcodes);
    assert.equal(f.state()!.barcodes[0]!.enabled, false);
    const afterSkip = f.state();
    await assert.rejects(f.service.executeV2(actor, { ...fill, requestKey: "unknown-sku", expectedVersion: 4, generateBarcodeSkuIds: [gid(99999)] }), { code: "PRODUCT_BARCODE_SKU_NOT_AVAILABLE" });
    assert.deepEqual(f.state(), afterSkip);
});
test("v19 SAVE auto-generates exact 2026 MAINs for complete-group new color x fits and preserves old disabled SKU/main/compatible facts", async () => {
    const sizes = [gid(808), gid(809), gid(810)], f = fixture("ready", true, sizes, "ready");
    const originalCommand = commandV2("v19-existing"), created = await f.service.executeV2(actor, originalCommand), old = f.state()!;
    const retained = { ...old, skus: old.skus.map(s => ({ ...s, enabled: false })), barcodes: old.barcodes.map(b => ({ ...b, enabled: false })) };
    retained.barcodes.push({ ...retained.barcodes[0]!, id: gid(19001), barcode: "000 historical ", kind: "CONFIRMED_OLD", schemeId: null });
    f.seed(retained);
    const edit = { action: "EDIT" as const, requestKey: "v19-add-white", id: created.targetId, expectedVersion: 1,
        values: { ...originalCommand.values, defaultBarcodeSchemeId: scheme2026 }, skus: [], barcodes: [],
        skuSelection: { colorIds: [gid(806), gid(812)], fitIds: [gid(807), gid(813)] } };
    const saved = await f.service.executeV2(actor, edit), next = f.state()!;
    assert.equal(next.skus.length, 12);
    assert.equal(next.barcodes.length, 13); // 11 new SKUs + 2 retained codes.
    for (const sku of retained.skus)
        assert.deepEqual(next.skus.find(s => s.id === sku.id), sku);
    for (const code of retained.barcodes)
        assert.deepEqual(next.barcodes.find(b => b.id === code.id), code);
    assert.equal(next.barcodes.filter(b => b.skuId === retained.skus[0]!.id).length, 2);
    const actual = next.barcodes.filter(b => !retained.barcodes.some(old => old.id === b.id));
    assert.equal(actual.length, 12 - retained.skus.length);
    assert.ok(actual.every(b => /^5[56]000012310[12]20[234]$/.test(b.barcode) && b.kind === "MAIN" && b.schemeId === scheme2026 && b.enabled));
    for (const sku of next.skus.filter(s => !retained.skus.some(old => old.id === s.id)))
        assert.equal(actual.filter(b => b.skuId === sku.id).length, 1);
    const writes = f.writes(), reads = f.barcodeReads();
    assert.deepEqual(await f.service.executeV2(actor, edit), saved);
    assert.equal(f.writes(), writes);
    assert.equal(f.barcodeReads(), reads);
    assert.equal(f.audit[1]!.after.system_item_code, undefined);
    assert.equal((f.audit[1]!.after.barcodes as unknown[]).length, 12 - retained.skus.length);
});
test("2026 preserves alphanumeric product and color codes at original length", async () => { const f = fixture("ready", true, [gid(808), gid(809)], "invalid"), c = { ...commandV2("variable-codes"), values: { ...commandV2().values, systemItemCode: "ERP-X9", defaultBarcodeSchemeId: scheme2026 }, skus: [], barcodes: [], skuSelection: { colorIds: [gid(806)], fitIds: [gid(807)] } }; await f.service.executeV2(actor, c); assert.deepEqual(f.state()!.barcodes.map(b => b.barcode), ["55ERP-X9X1202", "55ERP-X9X1203"]); });
test("v19 new SKU with an explicit disabled MAIN is never replaced or re-enabled by automatic generation", async () => {
    const f = fixture("ready", true, undefined, "ready"), c = commandV2("v19-explicit-disabled-main");
    const saved = await f.service.executeV2(actor, { ...c, values: { ...c.values, defaultBarcodeSchemeId: scheme2026 },
        barcodes: c.barcodes.map(b => ({ ...b, enabled: false })) });
    const state = f.state()!;
    assert.equal(state.barcodes.length, 1);
    assert.equal(state.barcodes[0]!.barcode, c.barcodes[0]!.barcode);
    assert.equal(state.barcodes[0]!.enabled, false);
    assert.equal(state.barcodes[0]!.schemeId, c.barcodes[0]!.schemeId);
    assert.equal(f.barcodeReads(), 0);
    assert.equal(saved.version, 1);
});
test("missing size code leaves only that specification without barcode", async () => { const f = fixture("ready", true, [gid(808), gid(809)], "nullsize"), c = { ...commandV2("null-size"), values: { ...commandV2().values, defaultBarcodeSchemeId: scheme2026 }, skus: [], barcodes: [], skuSelection: { colorIds: [gid(806)], fitIds: [gid(807)] } }; await f.service.executeV2(actor, c); assert.equal(f.state()!.skus.length, 2); assert.equal(f.state()!.barcodes.length, 1); assert.equal(f.state()!.barcodes[0]!.barcode, "550000123101203"); });
test("v19 generated MAINs use original collision and completion rollback and missing reference provider refuses rather than fake generation", async () => {
    const create = { ...commandV2("v19-fault"), values: { ...commandV2().values, defaultBarcodeSchemeId: scheme2026 }, barcodes: [] };
    const absent = fixture("ready", true, undefined, "missing");
    await assert.rejects(absent.service.executeV2(actor, create), { code: "PRODUCT_SPEC_GENERATION_NOT_READY" });
    assert.equal(absent.state(), undefined);
    const f = fixture("ready", true, undefined, "ready");
    f.fault(true);
    await assert.rejects(f.service.executeV2(actor, create), /SYNTHETIC RECEIPT FAULT/);
    assert.equal(f.state(), undefined);
    assert.equal(f.receipts.size, 0);
    f.fault(false);
    const initial = await f.service.executeV2(actor, commandV2("v19-seed")), state = f.state()!;
    const collision = { ...state, barcodes: [...state.barcodes, { ...state.barcodes[0]!, id: gid(19002), barcode: "550000123101202", kind: "CONFIRMED_OLD" as const, enabled: false }] };
    f.seed(collision);
    await f.service.executeV2(actor, { action: "EDIT", requestKey: "v19-collision", id: initial.targetId, expectedVersion: 1,
        values: create.values, skus: [{ ...sku(gid(812)), sizeId: gid(808) }], barcodes: [] });
    assert.equal(f.state()!.skus.length, 2);
    assert.deepEqual(f.state()!.barcodes, collision.barcodes);
});
test("v17 selection creates only saved full-group tuples with new-system codes and canonical original-key replay", async () => {
    const f = fixture("ready", true, [gid(808), gid(809), gid(810)]);
    const c = { ...commandV2("v17-create"), skus: [], barcodes: [], skuSelection: { colorIds: [gid(812), gid(806)], fitIds: [gid(813), gid(807)] } };
    assert.equal(f.selectionReads(), 0);
    assert.equal(f.state(), undefined);
    const saved = await f.service.executeV2(actor, c), state = f.state()!;
    assert.equal(state.skus.length, 12);
    assert.equal(state.product.version, 1);
    assert.equal(state.barcodes.length, 12);
    assert.ok(state.barcodes.every(b => /^5[56]000012310[12]20[234]$/.test(b.barcode)));
    assert.equal(f.audit.length, 1);
    assert.equal(f.selectionReads(), 1);
    for (const sku of state.skus) {
        assert.equal(sku.skuCode, `NJNEW-${sku.id.replaceAll("-", "")}`);
        assert.equal(sku.skuCode.length, 38);
        assert.equal(sku.version, 1);
        assert.equal(sku.createdOperationId, saved.operationId);
    }
    const writes = f.writes();
    assert.deepEqual(await f.service.executeV2(actor, { ...c, skuSelection: { colorIds: [...c.skuSelection.colorIds].reverse(), fitIds: [...c.skuSelection.fitIds].reverse() } }), saved);
    assert.equal(f.writes(), writes);
    assert.equal(f.selectionReads(), 1);
    await assert.rejects(f.service.executeV2(actor, { ...c, skuSelection: { colorIds: [gid(806)], fitIds: c.skuSelection.fitIds } }), { code: "IDEMPOTENCY_CONFLICT" });
    f.revoke();
    await assert.rejects(f.service.executeV2(actor, c), { code: "FORBIDDEN" });
    assert.equal(f.selectionReads(), 1);
});
test("v17 editing fills missing only and preserves retained IDs codes disabled states and shrinking selections", async () => {
    const f = fixture("ready", true, [gid(808), gid(809), gid(810)]), first = await f.service.executeV2(actor, commandV2("v17-explicit-old"));
    const original = f.state()!, old = { ...original, skus: [{ ...original.skus[0]!, enabled: false }], barcodes: original.barcodes.filter(b => b.skuId === original.skus[0]!.id) };
    f.seed(old);
    const c = { action: "EDIT" as const, requestKey: "v17-append", id: first.targetId, expectedVersion: 1, values: commandV2().values,
        skus: [], barcodes: [], skuSelection: { colorIds: [gid(806)], fitIds: [gid(807)] } };
    await f.service.executeV2(actor, c);
    const next = f.state()!;
    assert.equal(next.skus.length, 3);
    assert.deepEqual(next.skus.find(s => s.id === old.skus[0]!.id), old.skus[0]);
    assert.deepEqual(next.barcodes.filter(b => old.barcodes.some(prior => prior.id === b.id)), old.barcodes);
    assert.equal(next.barcodes.length, old.barcodes.length + 2);
    assert.equal(next.product.version, 2);
    assert.equal((f.audit[1]!.after.skus as unknown[]).length, 2);
    const reads = f.selectionReads();
    await f.service.executeV2(actor, { ...c, requestKey: "v17-shrink", expectedVersion: 2, values: { ...c.values, name: "Changed label" }, skuSelection: { colorIds: [], fitIds: [] } });
    assert.deepEqual(f.state()!.skus, next.skus);
    assert.equal(f.selectionReads(), reads);
    await assert.rejects(f.service.executeV2(actor, { ...c, requestKey: "v17-group-change", expectedVersion: 3, values: { ...c.values, sizeGroupId: gid(899) } }), { code: "PRODUCT_SIZE_GROUP_MISMATCH" });
    const writesBefore = f.writes();
    await assert.rejects(f.service.executeV2(actor, { action: "EDIT", requestKey: "v17-group-change-no-selection", id: first.targetId, expectedVersion: 3, values: { ...c.values, sizeGroupId: gid(899) }, skus: [], barcodes: [] }), { code: "PRODUCT_SIZE_GROUP_MISMATCH" });
    assert.equal(f.writes(), writesBefore);
});
test("v17 malformed input overlap complete-group bounds and missing original reader reject without writes", async () => {
    const c = { ...commandV2("v17-negative"), skus: [], barcodes: [], skuSelection: { colorIds: [gid(806)], fitIds: [gid(807)] } };
    for (const skuSelection of [null, true, { colorIds: [gid(806)], fitIds: [], extra: true }, { colorIds: [gid(806), gid(806)], fitIds: [gid(807)] }, { colorIds: ["bad"], fitIds: [gid(807)] }])
        assert.throws(() => parseProductMaintenanceCommandV2({ ...c, skuSelection }), { code: "INVALID_PRODUCT_MAINTENANCE" });
    const overlap = fixture("ready", true, [gid(808)]);
    await overlap.service.executeV2(actor, { ...c, skus: [sku()] });
    assert.equal(overlap.state()!.skus.length, 1);
    const missing = fixture("ready", true, null);
    await assert.rejects(missing.service.executeV2(actor, c), { code: "PRODUCT_SPEC_GENERATION_NOT_READY" });
    assert.equal(missing.writes(), 0);
    const empty = fixture("ready", true, []);
    await assert.rejects(empty.service.executeV2(actor, c), { code: "PRODUCT_SPEC_REQUIRED" });
    assert.equal(empty.writes(), 0);
    const huge = fixture("ready", true, Array.from({ length: 2501 }, (_, n) => gid(30000 + n)));
    await assert.rejects(huge.service.executeV2(actor, { ...c, skuSelection: { colorIds: [gid(806), gid(812)], fitIds: [gid(807)] } }), { code: "PRODUCT_MAINTENANCE_TOO_LARGE" });
    assert.equal(huge.writes(), 0);
    assert.throws(() => parseProductMaintenanceCommandV2({ ...c, imageChanges: undefined }), { code: "INVALID_PRODUCT_MAINTENANCE" });
});
test("v17 generated writes roll back with original failed completion and valid legacy/media shapes remain exact", async () => {
    const c = { ...commandV2("v17-rollback"), skus: [], barcodes: [], skuSelection: { colorIds: [gid(806)], fitIds: [gid(807)] } };
    const f = fixture("ready", true, [gid(808), gid(809)]);
    f.fault(true);
    await assert.rejects(f.service.executeV2(actor, c), /SYNTHETIC RECEIPT FAULT/);
    assert.equal(f.state(), undefined);
    assert.equal(f.writes(), 0);
    assert.equal(f.audit.length, 0);
    assert.equal(f.receipts.size, 0);
    const old = parseProductMaintenanceCommandV2(commandV2());
    assert.ok(!Object.hasOwn(old, "skuSelection"));
    assert.deepEqual(parseProductMaintenanceMediaCommandV2({ ...c, imageChanges: [] }).skuSelection, c.skuSelection);
    const editWithRefill = { ...c, action: "EDIT", id: gid(22), expectedVersion: 1, generateBarcodeSkuIds: [gid(23)], imageChanges: [] };
    assert.deepEqual((parseProductMaintenanceMediaCommandV2(editWithRefill) as {
        generateBarcodeSkuIds?: readonly string[];
    }).generateBarcodeSkuIds, [gid(23)]);
});
function appendInput(): DocumentProductSkuAppendInput {
    const operationId = gid(42000), productId = gid(41000), skuId = gid(42001);
    return { actor, productId, expectedVersion: 7, operationId, requestKey: `doc-spec:${gid(41999)}:${productId}`,
        completedAt: "2026-10-23T14:00:00.000000Z", skus: [{ id: skuId, productId, skuCode: `NJNEW-${skuId.replaceAll("-", "")}`,
                colorId: gid(806), fitId: gid(807), sizeId: gid(810), enabled: true, version: 1, createdOperationId: operationId }] };
}
function appendFixture(mode: "ready" | "missing" | "fail" = "ready") {
    const f = fixture(mode, true), input = appendInput();
    const imported = { id: gid(41001), productId: input.productId, skuCode: "SOURCE-0000123 ", colorId: gid(806), fitId: gid(807), sizeId: gid(808), enabled: false, version: 3, createdOperationId: null };
    const prior: ProductAggregate = { product: { ...values(), seasonId: gid(803), id: input.productId, seasonIds: null, version: 7, deletedAt: null }, skus: [imported],
        barcodes: [{ id: gid(41002), barcode: "00001 retained ", skuId: imported.id, kind: "CONFIRMED_OLD", schemeId: null, enabled: false }] };
    f.seed(prior);
    return { ...f, input, prior, append: (value = input) => f.dependencies.unitOfWork.transaction(tx => appendProductSkusInTransaction(tx, value)) };
}
test("v11 group append: one PRODUCT EDIT preserves master/source identity, prepares exact SKU9 and replays original key", async () => {
    const f = appendFixture(), { result, addedSkus } = await f.append(), state = f.state()!;
    assert.deepEqual(state.product, { ...f.prior.product, version: 8 });
    assert.deepEqual(state.skus[0], f.prior.skus[0]);
    assert.deepEqual(state.barcodes, f.prior.barcodes);
    assert.deepEqual(addedSkus, f.input.skus);
    assert.equal(result.operationId, f.input.operationId);
    assert.equal(result.version, 8);
    assert.deepEqual(f.audit[0]!.before, { version: 7, skus: [] });
    const after = f.audit[0]!.after;
    assert.deepEqual(Object.keys(after).sort(), ["skus", "version"]);
    assert.deepEqual(after.skus, [{ id: f.input.skus[0]!.id, product_id: f.input.productId, sku_code: f.input.skus[0]!.skuCode, color_id: gid(806), fit_id: gid(807), size_id: gid(810), enabled: true, version: 1, created_operation_id: f.input.operationId }]);
    assert.equal(f.receipts.get(f.input.requestKey)!.requestHash, requestHash({ kind: "DOCUMENT_SKU_APPEND_V1", actorAccountId: actor.accountId,
        productId: f.input.productId, expectedVersion: 7, skus: f.input.skus }));
    const writes = f.writes();
    assert.deepEqual(await f.append(), { result, addedSkus });
    assert.equal(f.writes(), writes);
    assert.equal(f.audit.length, 1);
    await assert.rejects(f.append({ ...f.input, skus: [{ ...f.input.skus[0]!, sizeId: gid(811) }] }), { code: "IDEMPOTENCY_CONFLICT" });
});
test("v11 group append: original CAS and identity conflicts reject without restoring or replacing an existing SKU", async () => {
    for (const change of [{ expectedVersion: 6 }, { skus: [{ ...appendInput().skus[0]!, sizeId: gid(808) }] }]) {
        const f = appendFixture();
        await assert.rejects(f.append({ ...f.input, ...change }));
        assert.deepEqual(f.state(), f.prior);
        assert.equal(f.writes(), 0);
    }
    for (const change of [{ version: 2 }, { enabled: false }, { createdOperationId: gid(49999) }, { productId: gid(49998) }, { skuCode: "invented-legacy-code" }]) {
        const f = appendFixture();
        await assert.rejects(f.append({ ...f.input, skus: [{ ...f.input.skus[0]!, ...change }] }));
        assert.equal(f.writes(), 0);
    }
    const f = appendFixture();
    f.badReferences();
    await assert.rejects(f.append(), { code: "PRODUCT_SIZE_GROUP_MISMATCH" });
    assert.equal(f.audit.length, 0);
    assert.equal(f.writes(), 0);
});
test("v11 group append: missing/failing evidence and enclosing SAVE failure retain no product or receipt mutations", async () => {
    for (const mode of ["missing", "fail"] as const) {
        const f = appendFixture(mode);
        await assert.rejects(f.append());
        assert.deepEqual(f.state(), f.prior);
        assert.equal(f.writes(), 0);
    }
    const f = appendFixture();
    await assert.rejects(f.dependencies.unitOfWork.transaction(async (tx) => { await appendProductSkusInTransaction(tx, f.input); throw Error("SYNTHETIC_PARENT_SAVE_FAILED"); }), /PARENT_SAVE_FAILED/);
    assert.deepEqual(f.state(), f.prior);
    assert.equal(f.audit.length, 0);
    assert.equal(f.receipts.size, 0);
    assert.equal(f.writes(), 0);
    f.revoke();
    await assert.rejects(f.append(), { code: "FORBIDDEN" });
    assert.equal(f.writes(), 0);
});
test("all-size seam: existing V2 EDIT appends an absent size, preserves imported SKU identity/NULL creation, and reopens with original versions", async () => {
    const f = fixture("ready", true), productId = gid(40000), oldSku = { id: gid(40001), productId, skuCode: "SOURCE-KEEP-0001", colorId: gid(806), fitId: gid(807), sizeId: gid(808), enabled: true, version: 3, createdOperationId: null };
    const oldBarcode = { id: gid(40002), barcode: "000001 SOURCE", skuId: oldSku.id, kind: "MAIN" as const, schemeId: gid(805), enabled: true };
    // Explicit synthetic pre-existing imported aggregate; no runtime mutation of a creation identity.
    f.seed({ product: { ...values(), seasonId: gid(803), id: productId, seasonIds: [], version: 7, deletedAt: null }, skus: [oldSku], barcodes: [oldBarcode] });
    const c = commandV2("unused", []), added = { ...sku(), skuCode: "SYNTHETIC-NEW-SIZE-170", sizeId: gid(810) };
    const edit = { action: "EDIT", requestKey: "all-size-append", id: productId, expectedVersion: 7, values: c.values, skus: [added], barcodes: [] };
    const saved = await f.service.executeV2(actor, edit), state = f.state()!;
    assert.equal(saved.version, 8);
    assert.deepEqual(state.skus.find(s => s.id === oldSku.id), oldSku);
    assert.deepEqual(state.barcodes.find(b => b.id === oldBarcode.id), oldBarcode);
    assert.equal(state.barcodes.length, 2);
    const fresh = state.skus.find(s => s.sizeId === added.sizeId)!;
    assert.notEqual(fresh.id, oldSku.id);
    assert.equal(fresh.version, 1);
    assert.equal(fresh.createdOperationId, saved.operationId);
    assert.deepEqual(f.audit[0]!.before!.skus, []);
    assert.equal((f.audit[0]!.after.skus as unknown[]).length, 1);
    assert.equal((f.audit[0]!.after.barcodes as unknown[]).length, 1);
    const reopened = await f.service.detailV2(actor, { productId });
    assert.equal(reopened.version, 8);
    assert.equal(reopened.skus.find(s => s.id === oldSku.id)!.expectedVersion, 3);
    assert.equal(reopened.skus.find(s => s.id === fresh.id)!.expectedVersion, 1);
    const snapshot = f.state(), writes = f.writes();
    await assert.rejects(f.service.executeV2(actor, { ...edit, requestKey: "stale-product", skus: [{ ...added, sizeId: gid(812), skuCode: "SYNTHETIC-NEXT-SIZE" }] }), { code: "VERSION_CONFLICT" });
    await assert.rejects(f.service.executeV2(actor, { ...edit, requestKey: "rebind-imported", expectedVersion: 8,
        skus: [{ ...added, id: oldSku.id, expectedVersion: 3 }] }), { code: "IMMUTABLE_SKU_IDENTITY" });
    assert.deepEqual(f.state(), snapshot);
    assert.equal(f.writes(), writes);
    assert.deepEqual(await f.service.executeV2(actor, edit), saved);
    assert.equal(f.writes(), writes);
});
function mediaFixture(options: {
    stage?: boolean;
    guard?: boolean;
    proof?: boolean;
    swap?: boolean;
    prepare?: "ready" | "missing" | "fail";
} = {}) {
    const base = fixture(options.prepare ?? "ready", true), original = base.dependencies.unitOfWork;
    let images: readonly ProductMaintenanceImageMetadata[] = [], native = 18000, badStage = "", failImages = false;
    const events: string[] = [], consumed: string[] = [];
    const deps: ProductMaintenanceDependencies = { ...base.dependencies, newImageId: () => gid(native++),
        ...(options.stage === false ? {} : { imageStage: { profile: "PRIVATE_PRODUCT_MEDIA_STAGE_V1" as const, async consume(i) {
                    consumed.push(i.uploadId);
                    if (badStage === "failure")
                        throw Error("SYNTHETIC_STAGE_FAULT");
                    return { profile: "PRIVATE_PRODUCT_MEDIA_STAGE_V1" as const, uploadId: i.uploadId, actorAccountId: i.actor.accountId, productId: badStage === "scope" ? gid(1) : i.productId, commandKey: i.commandKey,
                        fileRef: `staged-product-media:${i.uploadId}`, createdAt: "2026-10-22T05:00:00Z", expiresAt: badStage === "expired" ? "2026-10-22T05:01:00Z" : "2026-10-23T05:00:00Z",
                        original: { mime: "image/png" as const, byteSize: 68n, sha256: "a".repeat(64) }, thumbnail: { mime: "image/webp" as const, byteSize: 60n, sha256: "b".repeat(64), derivedFromOriginalSha256: "a".repeat(64) } };
                } } }),
        unitOfWork: { seasonContract: "product-season-array-v1", async transaction(work) {
                const before = structuredClone(images);
                try {
                    return await original.transaction(tx => work({ ...tx, evidence: { ...tx.evidence,
                            ...(tx.evidence.prepare ? { async prepare(c) { events.push("prepare"); await tx.evidence.prepare!(c); } } : {}),
                            async complete(c) { events.push("receipt"); return tx.evidence.complete(c); } },
                        async assertImageWriteReady() { events.push("image-proof"); requireDomain(options.guard !== false, "PRODUCT_MEDIA_NOT_READY", "SYNTHETIC_MISSING_PROOF"); },
                        async assertImagesPrepared(c) { assert.equal(c.kind, "PRODUCT"); assert.ok(events.includes("prepare")); requireDomain(options.proof !== false, "PRODUCT_MEDIA_NOT_READY", "SYNTHETIC_PRIVATE_PREPARED_PROOF_DENIED"); events.push("prepared-proof"); },
                        async assertImageColorSwapReady() { assert.ok(events.includes("prepared-proof")); requireDomain(options.swap === true, "PRODUCT_MEDIA_NOT_READY", "SYNTHETIC_V4_GUARD_MISSING"); events.push("swap-proof"); },
                        async loadImages() { events.push("image-lock"); return images; },
                        async putProduct(n, p) { events.push("root"); return tx.putProduct(n, p); },
                        async writeImages(b, a) { events.push("images"); if (failImages)
                            throw Error("SYNTHETIC_IMAGE_FAULT"); const ids = new Set(b.map(i => i.id)); images = [...images.filter(i => !ids.has(i.id)), ...a]; }
                    }));
                }
                catch (error) {
                    images = before;
                    throw error;
                }
            } }
    };
    return { ...base, service: createProductMaintenanceService(deps), events, consumed, images: () => structuredClone(images), seedImages: (i: readonly ProductMaintenanceImageMetadata[]) => { images = structuredClone(i); }, stageFault: (v: string) => { badStage = v; }, imageFault: () => { failImages = true; } };
}
const addImage = (role: "MAIN" | "COLOR" = "MAIN", uploadId = gid(17001)): ProductImageChange => ({ action: "ADD", uploadId, role, colorId: role === "COLOR" ? gid(806) : null, displayOrder: -2 });
function mediaCreate(key = "media-new", changes: readonly ProductImageChange[] = [addImage()]) { return { ...commandV2(key), imageChanges: changes }; }
function mediaEdit(id: string, version: number, changes: readonly ProductImageChange[], key = "media-edit"): ProductMaintenanceMediaCommandV2 {
    return { action: "EDIT", id, expectedVersion: version, requestKey: key, values: commandV2().values, skus: [], barcodes: [], imageChanges: changes };
}
test("W17 media parser preserves old V2 exact parse/hash and rejects malformed extension without implicit normalization", () => {
    const old = commandV2(), parsed = parseProductMaintenanceCommandV2(old), media = parseProductMaintenanceMediaCommandV2({ ...old, imageChanges: [] });
    assert.ok(!Object.hasOwn(parsed, "imageChanges"));
    assert.notEqual(requestHash(parsed), requestHash(media));
    assert.throws(() => parseProductMaintenanceCommandV2(media), { code: "INVALID_PRODUCT_MAINTENANCE" });
    for (const imageChanges of [[{ ...addImage(), role: null }], [{ ...addImage(), colorId: gid(2) }], [{ ...addImage(), fileRef: "PRIVATE" }], [{ action: "REMOVE", id: gid(1), expectedVersion: 1 }, { action: "REMOVE", id: gid(1), expectedVersion: 1 }]])
        assert.throws(() => parseProductMaintenanceMediaCommandV2({ ...old, imageChanges }), { code: "INVALID_PRODUCT_MEDIA_COMMAND" });
});
test("W17 legacy V2 receipt survives missing media capability; adding empty imageChanges under its original key conflicts", async () => {
    const f = mediaFixture({ stage: false, guard: false }), old = commandV2("original-old-key"), saved = await f.service.executeV2(actor, old), hash = f.receipts.get(old.requestKey)!.requestHash;
    assert.deepEqual(await f.service.executeV2(actor, old), saved);
    assert.equal(f.receipts.get(old.requestKey)!.requestHash, hash);
    assert.equal(f.consumed.length, 0);
    await assert.rejects(f.service.executeV2(actor, { ...old, imageChanges: [] }), { code: "IDEMPOTENCY_CONFLICT" });
    await assert.rejects(f.service.executeV2(actor, { ...old, requestKey: "new-explicit-media-key", imageChanges: [] }), { code: "PRODUCT_MEDIA_NOT_READY" });
});
test("W17 image create prepares complete actual row facts before one root CAS and receipt; original replay consumes no stage twice", async () => {
    const f = mediaFixture(), c = mediaCreate(), saved = await f.service.executeV2(actor, c), image = f.images()[0]!;
    assert.notEqual(image.id, (c.imageChanges[0] as {
        uploadId: string;
    }).uploadId);
    assert.equal(image.version, 1);
    assert.equal(image.createdByAccountId, actor.accountId);
    assert.ok(f.events.indexOf("prepare") < f.events.indexOf("root") && f.events.indexOf("root") < f.events.indexOf("images") && f.events.indexOf("images") < f.events.indexOf("receipt"));
    assert.ok(f.events.indexOf("prepare") < f.events.indexOf("prepared-proof") && f.events.indexOf("prepared-proof") < f.events.indexOf("root"));
    const row = (f.audit[0]!.after.images as readonly Record<string, unknown>[])[0]!;
    assert.deepEqual(Object.keys(row).sort(), ["id", "product_id", "file_ref", "mime", "byte_size", "display_order", "created_at", "created_by_account_id", "version", "image_role", "color_id"].sort());
    assert.equal(row.byte_size, "68");
    assert.deepEqual(await f.service.executeV2(actor, c), saved);
    assert.equal(f.consumed.length, 1);
    assert.equal(f.images().length, 1);
    await assert.rejects(f.service.executeV2(actor, { ...c, imageChanges: [] }), { code: "IDEMPOTENCY_CONFLICT" });
});
test("W17 replacement/metadata/removal preserve native image provenance and enforce actual image CAS, never delete blobs", async () => {
    const f = mediaFixture(), saved = await f.service.executeV2(actor, mediaCreate()), initial = f.images()[0]!;
    await f.service.executeV2(actor, mediaEdit(saved.targetId, 1, [{ action: "REPLACE", id: initial.id, expectedVersion: 1, uploadId: gid(17002), role: "DETAIL", colorId: null, displayOrder: 5 }]));
    const replaced = f.images()[0]!;
    assert.equal(replaced.id, initial.id);
    assert.equal(replaced.version, 2);
    assert.equal(replaced.createdAt, initial.createdAt);
    assert.equal(replaced.createdByAccountId, initial.createdByAccountId);
    await assert.rejects(f.service.executeV2(actor, mediaEdit(saved.targetId, 2, [{ action: "REMOVE", id: initial.id, expectedVersion: 1 }], "stale-image")), { code: "VERSION_CONFLICT" });
    await f.service.executeV2(actor, mediaEdit(saved.targetId, 2, [{ action: "EDIT_METADATA", id: initial.id, expectedVersion: 2, role: "WHITE_BACKGROUND", colorId: null, displayOrder: 0 }], "metadata"));
    assert.equal(f.images()[0]!.version, 3);
    assert.equal(f.consumed.length, 2);
    await f.service.executeV2(actor, mediaEdit(saved.targetId, 3, [{ action: "REMOVE", id: initial.id, expectedVersion: 3 }], "remove"));
    assert.deepEqual(f.images(), []);
    assert.deepEqual(f.audit.at(-1)!.after.images, []);
    assert.equal((f.audit.at(-1)!.before!.images as unknown[]).length, 1);
});
test("W17 media stage/schema/prepare faults fail before mutation and image/receipt faults roll back the original aggregate", async () => {
    for (const options of [{ stage: false }, { guard: false }, { proof: false }, { prepare: "missing" as const }, { prepare: "fail" as const }]) {
        const f = mediaFixture(options);
        await assert.rejects(f.service.executeV2(actor, mediaCreate()));
        assert.equal(f.writes(), 0);
        assert.equal(f.images().length, 0);
    }
    for (const reason of ["scope", "expired", "failure"]) {
        const f = mediaFixture();
        f.stageFault(reason);
        await assert.rejects(f.service.executeV2(actor, mediaCreate()));
        assert.equal(f.writes(), 0);
    }
    for (const mode of ["image", "receipt"] as const) {
        const f = mediaFixture();
        if (mode === "image")
            f.imageFault();
        else
            f.fault(true);
        await assert.rejects(f.service.executeV2(actor, mediaCreate()));
        assert.equal(f.state(), undefined);
        assert.deepEqual(f.images(), []);
        assert.equal(f.audit.length, 0);
    }
});
test("W17 final color uniqueness/membership and legacy unknown role are checked against actual retained images", async () => {
    const f = mediaFixture(), saved = await f.service.executeV2(actor, mediaCreate("color", [addImage("COLOR")])), image = f.images()[0]!;
    await assert.rejects(f.service.executeV2(actor, mediaEdit(saved.targetId, 1, [addImage("COLOR", gid(17003))])), { code: "COLOR_IMAGE_CONFLICT" });
    await assert.rejects(f.service.executeV2(actor, mediaEdit(saved.targetId, 1, [{ action: "EDIT_METADATA", id: image.id, expectedVersion: 1, role: "COLOR", colorId: gid(999), displayOrder: 0 }])), { code: "COLOR_IMAGE_CONFLICT" });
    f.seedImages([{ ...image, role: null, colorId: null, createdByAccountId: null }]);
    await f.service.executeV2(actor, mediaEdit(saved.targetId, 1, [{ action: "REPLACE", id: image.id, expectedVersion: 1, uploadId: gid(17004), role: null, colorId: null, displayOrder: 0 }]));
    assert.equal(f.images()[0]!.role, null);
    assert.equal(f.images()[0]!.createdByAccountId, null);
    const a = { ...image, role: "COLOR" as const, colorId: gid(1) }, b = { ...image, id: gid(2), role: "COLOR" as const, colorId: gid(2) };
    assert.throws(() => orderProductImageWrites([a, b], [{ ...a, version: a.version + 1, colorId: gid(2) }, { ...b, version: b.version + 1, colorId: gid(1) }]), { code: "PRODUCT_MEDIA_NOT_READY" });
});
test("W18 color-cycle plan selects only closed cycle IDs and exact final rows without a temporary role", () => {
    const template = imageSnapshot().images[0]!, before = [1, 2, 3].map(n => ({ ...template, id: gid(19000 + n), role: "COLOR" as const, colorId: gid(19100 + n) }));
    const after = before.map((i, n) => ({ ...i, version: i.version + 1, colorId: before[(n + 1) % before.length]!.colorId }));
    const free = { ...template, id: gid(19500), role: "MAIN" as const, displayOrder: 5, version: 1 };
    const plan = planProductImageWrites(before, [...after, free]);
    assert.deepEqual(new Set(plan.reinsertIds), new Set(before.map(i => i.id)));
    assert.equal(plan.ordered.length, 4);
    assert.ok(plan.ordered.every(i => i.role === "COLOR" || i.id === free.id));
    assert.throws(() => planProductImageWrites(before, [{ ...after[0]!, createdByAccountId: gid(1) }, ...after.slice(1)]), { code: "INVALID_PRODUCT_MEDIA_COMMAND" });
    assert.throws(() => planProductImageWrites(before, [{ ...after[0]!, version: before[0]!.version + 2 }, ...after.slice(1)]), { code: "INVALID_PRODUCT_MEDIA_COMMAND" });
});
test("W18 two/three image cycles keep IDs creator/time and one version, require actual v4 proof, and roll back on failure", async () => {
    for (const count of [2, 3]) {
        const f = mediaFixture({ swap: true }), colors = Array.from({ length: count }, (_, n) => gid(806 + n));
        const c = { ...mediaCreate(`cycle-${count}`, colors.map((colorId, n) => ({ action: "ADD" as const, uploadId: gid(17100 + n), role: "COLOR" as const, colorId, displayOrder: n }))), skus: colors.map(color => sku(color)), barcodes: [] };
        const saved = await f.service.executeV2(actor, c), before = f.images();
        f.seedImages(before.map((i, n) => n === 0 ? { ...i, createdByAccountId: null } : i));
        const actualBefore = f.images();
        f.events.length = 0;
        const changed = actualBefore.map((i, n) => ({ action: "EDIT_METADATA" as const, id: i.id, expectedVersion: i.version, role: "COLOR" as const, colorId: actualBefore[(n + 1) % count]!.colorId, displayOrder: i.displayOrder }));
        const swapCommand = mediaEdit(saved.targetId, 1, changed, `swap-${count}`), result = await f.service.executeV2(actor, swapCommand);
        assert.equal(result.version, 2);
        assert.ok(f.events.indexOf("prepared-proof") < f.events.indexOf("swap-proof") && f.events.indexOf("swap-proof") < f.events.indexOf("root"));
        for (const old of actualBefore) {
            const next = f.images().find(i => i.id === old.id)!;
            assert.equal(next.version, old.version + 1);
            assert.equal(next.createdAt, old.createdAt);
            assert.equal(next.createdByAccountId, old.createdByAccountId);
        }
        const audit = f.audit.at(-1)!;
        assert.equal((audit.before!.images as unknown[]).length, count);
        assert.equal((audit.after.images as unknown[]).length, count);
        const eventCount = f.events.length;
        assert.deepEqual(await f.service.executeV2(actor, swapCommand), result);
        assert.equal(f.events.length, eventCount);
        f.imageFault();
        const state = f.state(), images = f.images();
        const reverse = f.images().map((i, n) => ({ ...changed[n]!, id: i.id, expectedVersion: i.version, colorId: actualBefore.find(b => b.id === i.id)!.colorId }));
        await assert.rejects(f.service.executeV2(actor, mediaEdit(saved.targetId, 2, reverse, `rollback-${count}`)));
        assert.deepEqual(f.state(), state);
        assert.deepEqual(f.images(), images);
    }
    const missing = mediaFixture(), colors = [gid(806), gid(807)], saved = await missing.service.executeV2(actor, { ...mediaCreate("missing-v4", colors.map((colorId, n) => ({ ...addImage("COLOR", gid(17500 + n)), colorId }))), skus: colors.map(c => sku(c)), barcodes: [] });
    const before = missing.images(), count = missing.writes();
    await assert.rejects(missing.service.executeV2(actor, mediaEdit(saved.targetId, 1, before.map((i, n) => ({ action: "EDIT_METADATA", id: i.id, expectedVersion: i.version, role: "COLOR", colorId: before[1 - n]!.colorId, displayOrder: 0 })))), { code: "PRODUCT_MEDIA_NOT_READY" });
    assert.equal(missing.writes(), count);
    assert.deepEqual(missing.images(), before);
});
test("season v2: canonical multi-set uses one root CAS, prepared audit and original receipt; clear and known-to-unknown differ", async () => {
    const f = fixture("ready", true), c = commandV2(), saved = await f.service.executeV2(actor, c);
    assert.deepEqual(f.state()!.product.seasonIds, [gid(803), gid(850)]);
    assert.equal(f.state()!.product.seasonId, null);
    assert.deepEqual(f.audit[0]!.after.season_ids, [gid(803), gid(850)]);
    assert.ok(!Object.hasOwn(f.audit[0]!.after, "seasons"));
    assert.deepEqual(await f.service.executeV2(actor, commandV2("v2", [gid(803), gid(850)])), saved);
    assert.equal(f.audit.length, 1);
    const edit = { action: "EDIT", requestKey: "edit-v2", id: saved.targetId, expectedVersion: 1, values: c.values, skus: [], barcodes: [] };
    await assert.rejects(f.service.executeV2(actor, edit), { code: "NO_PRODUCT_CHANGE" });
    await assert.rejects(f.service.executeV2(actor, { ...edit, expectedVersion: 2 }), { code: "VERSION_CONFLICT" });
    await assert.rejects(f.service.executeV2(actor, { ...edit, values: { ...c.values, seasonIds: null } }), { code: "PRODUCT_SEASON_UNKNOWN_RESET" });
    const clear = await f.service.executeV2(actor, { ...edit, values: { ...c.values, seasonIds: [] } });
    assert.equal(clear.version, 2);
    assert.deepEqual(f.audit[1]!.before!.season_ids, [gid(803), gid(850)]);
    assert.deepEqual(f.audit[1]!.after.season_ids, []);
    await f.service.executeV2(actor, { action: "DISABLE", requestKey: "disable-old", id: saved.targetId, expectedVersion: 2 });
    assert.deepEqual(f.state()!.product.seasonIds, []);
    assert.equal(f.state()!.product.seasonId, null);
});
test("season v2: unknown remains NULL, actual legacy scalar remains immutable, editor members match and explicit clear records NULL to []", async () => {
    const f = fixture(), original = await f.service.executeV2(actor, command()), state = f.state()!;
    f.seed({ ...state, product: { ...state.product, seasonId: gid(803), seasonIds: null } });
    const c = commandV2("unused", null), edit = { action: "EDIT", requestKey: "keep-unknown", id: original.targetId, expectedVersion: 1, values: { ...c.values, name: "RENAMED" }, skus: [], barcodes: [] };
    await f.service.executeV2(actor, edit);
    assert.equal(f.state()!.product.seasonIds, null);
    assert.equal(f.state()!.product.seasonId, gid(803));
    assert.ok(!Object.hasOwn(f.audit[1]!.after, "season_ids"));
    const read = await f.service.detailV2(actor, { productId: original.targetId });
    assert.equal(read.values.seasonIds, null);
    assert.deepEqual(read.references.seasons, []);
    assert.ok(!Object.hasOwn(read.values, "seasonId"));
    assert.ok(!Object.hasOwn(read.references, "season"));
    await f.service.executeV2(actor, { ...edit, requestKey: "clear-unknown", expectedVersion: 2, values: { ...edit.values, seasonIds: [] } });
    assert.equal(f.audit[2]!.before!.season_ids, null);
    assert.deepEqual(f.audit[2]!.after.season_ids, []);
    assert.equal(f.state()!.product.seasonId, gid(803));
});
test("season v2: unavailable and malformed inputs fail without writes", async () => {
    const f = fixture("ready", false);
    await assert.rejects(f.service.executeV2(actor, commandV2()), { code: "PRODUCT_SEASON_NOT_READY" });
    assert.equal(f.writes(), 0);
    f.activate();
    const count = f.writes();
    for (const seasons of [undefined, null, [gid(803), gid(803)], [null], [[gid(803)]], ["bad"], new Array(1)]) {
        await assert.rejects(f.service.executeV2(actor, { ...commandV2(), values: { ...commandV2().values, seasonIds: seasons } }), { code: "INVALID_PRODUCT_MAINTENANCE" });
    }
    await assert.rejects(f.service.executeV2(actor, { ...commandV2(), values: { ...commandV2().values, seasonId: gid(803) } }), { code: "INVALID_PRODUCT_MAINTENANCE" });
    assert.equal(f.writes(), count);
    for (const mode of ["missing", "fail"] as const) {
        const g = fixture(mode, true);
        await assert.rejects(g.service.executeV2(actor, commandV2()));
        assert.equal(g.writes(), 0);
    }
    const h = fixture("ready", true);
    h.fault(true);
    await assert.rejects(h.service.executeV2(actor, commandV2()));
    assert.equal(h.state(), undefined);
    assert.equal(h.receipts.size, 0);
});
test("season v2: stored set order is preserved when unchanged; no reorder-only version or invented audit", async () => {
    const f = fixture("ready", true), c = commandV2(), saved = await f.service.executeV2(actor, c), state = f.state()!;
    f.seed({ ...state, product: { ...state.product, seasonIds: [gid(850), gid(803)] } });
    const edit = { action: "EDIT", requestKey: "reorder", id: saved.targetId, expectedVersion: 1, values: c.values, skus: [], barcodes: [] };
    await assert.rejects(f.service.executeV2(actor, edit), { code: "NO_PRODUCT_CHANGE" });
    await f.service.executeV2(actor, { ...edit, values: { ...edit.values, name: "OTHER CHANGE" } });
    assert.deepEqual(f.state()!.product.seasonIds, [gid(850), gid(803)]);
    assert.ok(!Object.hasOwn(f.audit[1]!.after, "season_ids"));
    const detail = await f.service.detailV2(actor, { productId: saved.targetId });
    assert.deepEqual(detail.references.seasons.map(s => s.id), [gid(850), gid(803)]);
});
test('A01 every new product completion admits capacity before any prepared write; original key recovery stays first', async () => {
    const f = fixture(), c = command();
    f.fullCapacity();
    await assert.rejects(f.service.executeV2(actor, c), { code: 'PRODUCT_EVIDENCE_CAPACITY_EXCEEDED' });
    assert.equal(f.writes(), 0);
    assert.equal(f.audit.length, 0);
    assert.equal(f.receipts.size, 0);
    const g = fixture();
    const saved = await g.service.executeV2(actor, c);
    g.fullCapacity();
    assert.deepEqual(await g.service.executeV2(actor, c), saved);
    await assert.rejects(g.service.executeV2(actor, { action: 'EDIT', id: saved.targetId, expectedVersion: 1, requestKey: 'A01newkey', values: { ...values(), name: 'Changed' }, skus: [], barcodes: [] }), { code: 'PRODUCT_EVIDENCE_CAPACITY_EXCEEDED' });
    assert.equal(g.audit.length, 1);
});
test("new manual barcode bindings are scannable without restricting retained historical strings", () => {
    const c = commandV2(), one = sku();
    const body = { ...c, skus: [one], barcodes: [barcode(one, "0".repeat(512))] };
    assert.equal((parseProductMaintenanceCommandV2(body) as {
        barcodes: readonly {
            barcode: string;
        }[];
    }).barcodes[0]!.barcode.length, 512);
    for (const raw of ["0".repeat(513), "a\nb", "a\x7fb"])
        assert.throws(() => parseProductMaintenanceCommandV2({ ...body, barcodes: [barcode(one, raw)] }), { code: "INVALID_PRODUCT_MAINTENANCE" });
    const historical = { ...barcode(one, "0".repeat(513)), id: gid(77887) };
    assert.equal((parseProductMaintenanceCommandV2({ ...body, barcodes: [historical] }) as {
        barcodes: readonly {
            barcode: string;
        }[];
    }).barcodes[0]!.barcode, historical.barcode);
});
test("new SKU without selected scheme saves with barcode empty", async () => { const f = fixture("ready", true, [gid(808)], "ready"), c = commandV2("old-product-with-scheme"), created = await f.service.executeV2(actor, c), old = f.state()!; f.seed({ ...old, product: { ...old.product, defaultBarcodeSchemeId: null } }); await f.service.executeV2(actor, { action: "EDIT", requestKey: "new-color-no-scheme", id: created.targetId, expectedVersion: 1, values: { ...c.values, defaultBarcodeSchemeId: null }, skus: [], barcodes: [], skuSelection: { colorIds: [gid(806), gid(899)], fitIds: [gid(807)] } }); assert.equal(f.state()!.skus.length, 2); assert.deepEqual(f.state()!.barcodes, old.barcodes); });
test("barcode dispatch follows product scheme ID regardless of product year or current date", async () => {
    const f2026 = fixture("ready", true, [gid(808)], "sample2026"), c2026 = { ...commandV2("cross-year-2026"), values: { ...commandV2().values, year: 2018, defaultBarcodeSchemeId: BARCODE_SCHEMES.y2026, systemItemCode: "5395661" }, skus: [], barcodes: [], skuSelection: { colorIds: [gid(806)], fitIds: [gid(807)] } };
    await f2026.service.executeV2(actor, c2026);
    assert.equal(f2026.state()!.barcodes[0]!.barcode, "555395661504207");
    assert.equal(f2026.state()!.barcodes[0]!.schemeId, BARCODE_SCHEMES.y2026);
    const f2020 = fixture("ready", true, [gid(808)], "ready", { productSegment: "5122301721", colorCode: "0", sizeCode: "07" }), c2020 = { ...commandV2("cross-year-history"), values: { ...commandV2().values, year: 2026, defaultBarcodeSchemeId: BARCODE_SCHEMES.y2020, systemItemCode: "5122301721" }, skus: [], barcodes: [], skuSelection: { colorIds: [gid(806)], fitIds: [gid(807)] } };
    await f2020.service.executeV2(actor, c2020);
    assert.equal(f2020.state()!.barcodes[0]!.barcode, "05122301721101202");
    assert.equal(f2020.state()!.barcodes[0]!.schemeId, BARCODE_SCHEMES.y2020);
});
test("five fitless schemes leave truly ambiguous multiple-fit codes empty", async () => { for (const scheme of [BARCODE_SCHEMES.y2018, BARCODE_SCHEMES.y2020, BARCODE_SCHEMES.y2021, BARCODE_SCHEMES.y2021fit, BARCODE_SCHEMES.y2023]) {
    const f = fixture("ready", true, [gid(808)]), c = { ...commandV2("fitless-collision"), values: { ...commandV2().values, defaultBarcodeSchemeId: scheme, systemItemCode: "00X" }, skus: [], barcodes: [], skuSelection: { colorIds: [gid(806)], fitIds: [gid(807), gid(813)] } };
    await f.service.executeV2(actor, c);
    assert.equal(f.state()!.skus.length, 2);
    assert.deepEqual(f.state()!.barcodes, []);
} });
test("existing global barcode collision leaves new spec empty, existing unchanged", async () => { const f = fixture("ready", true, [gid(808)], "sample2026"); f.setGlobalBarcodes(["555395661504207"]); const c = { ...commandV2("global-collision"), values: { ...commandV2().values, systemItemCode: "5395661" }, skus: [], barcodes: [], skuSelection: { colorIds: [gid(806)], fitIds: [gid(807)] } }; await f.service.executeV2(actor, c); assert.equal(f.state()!.skus.length, 1); assert.deepEqual(f.state()!.barcodes, []); });
test("unseen or concurrent barcode collision and unrelated write failure roll back the whole aggregate", async () => {
    for (const fault of ["conflict", "other"] as const) {
        const f = fixture("ready", true, [gid(808)], "sample2026");
        // No visible collision during lookup: a hidden row or concurrent writer can still conflict at INSERT.
        f.setBarcodeWriteFault(fault);
        const c = { ...commandV2(`late-${fault}`), values: { ...commandV2().values, systemItemCode: "5395661" }, skus: [], barcodes: [], skuSelection: { colorIds: [gid(806)], fitIds: [gid(807)] } };
        await assert.rejects(f.service.executeV2(actor, c), fault === "conflict" ? { code: "BARCODE_CONFLICT" } : /SYNTHETIC UNRELATED FAILURE/);
        assert.equal(f.state(), undefined);
        assert.equal(f.writes(), 0);
        assert.equal(f.audit.length, 0);
        assert.equal(f.receipts.size, 0);
    }
});
test("449 incomplete specifications save without barcode creation", async () => { const sizes = Array.from({ length: 449 }, (_, i) => gid(20000 + i)), f = fixture("ready", true, sizes, "nullfit"), c = { ...commandV2("449-incomplete"), skus: [], barcodes: [], skuSelection: { colorIds: [gid(806)], fitIds: [gid(807)] } }; await f.service.executeV2(actor, c); assert.equal(f.state()!.skus.length, 449); assert.equal(f.state()!.barcodes.length, 0); assert.equal(f.receipts.size, 1); });
test("new empty or blank system item code is rejected without substitution", async () => { for (const value of ["", "  "]) {
    const f = fixture("ready", true, [gid(808)]), c = { ...commandV2(`blank-${value.length}`), values: { ...commandV2().values, systemItemCode: value }, skus: [], barcodes: [], skuSelection: { colorIds: [gid(806)], fitIds: [gid(807)] } };
    await assert.rejects(f.service.executeV2(actor, c), { code: "PRODUCT_SYSTEM_ITEM_CODE_REQUIRED" });
    assert.equal(f.state(), undefined);
} });
test("bulk supplement fills only requested missing SKUs after source data completed", async () => { const f = fixture("ready", true, [gid(808), gid(809)]), c = { ...commandV2("bulk-seed"), skus: [], barcodes: [], skuSelection: { colorIds: [gid(806)], fitIds: [gid(807)] } }, created = await f.service.executeV2(actor, c), made = f.state()!; f.seed({ ...made, product: { ...made.product, systemItemCode: null }, barcodes: [] }); const original = f.state()!, ids = original.skus.map(x => x.id); const edit = { action: "EDIT" as const, id: created.targetId, expectedVersion: 1, requestKey: "bulk-fill", values: { ...c.values, systemItemCode: "0000X" }, skus: [], barcodes: [], generateBarcodeSkuIds: ids }; const saved = await f.service.executeV2(actor, edit), next = f.state()!; assert.deepEqual(next.skus, original.skus); assert.deepEqual(next.barcodes.map(b => b.barcode), ["550000X101202", "550000X101203"]); assert.deepEqual(await f.service.executeV2(actor, edit), saved); assert.equal(f.state()!.barcodes.length, 2); });
test("historical product without a scheme keeps its empty barcode on explicit refill", async () => {
    const f = fixture("ready", true, [gid(808)]), c = commandV2("unconfigured-seed");
    const saved = await f.service.executeV2(actor, c), old = f.state()!;
    f.seed({ ...old, product: { ...old.product, defaultBarcodeSchemeId: null }, barcodes: [] });
    await f.service.executeV2(actor, { action: "EDIT", requestKey: "unconfigured-fill", id: saved.targetId, expectedVersion: 1,
        values: { ...c.values, defaultBarcodeSchemeId: null, name: "RENAMED" }, skus: [], barcodes: [], generateBarcodeSkuIds: [old.skus[0]!.id] });
    assert.equal(f.state()!.product.name, "RENAMED");
    assert.deepEqual(f.state()!.barcodes, []);
});
test("create rejects missing scheme, color, fit or size group before any write", async () => {
    const base = commandV2("required"), full = { colorIds: [gid(806)], fitIds: [gid(807)] };
    for (const [values, skuSelection, code] of [
        [{ ...base.values, defaultBarcodeSchemeId: null }, full, "PRODUCT_SCHEME_REQUIRED"],
        [base.values, { ...full, colorIds: [] }, "PRODUCT_SPEC_REQUIRED"],
        [{ ...base.values, defaultBarcodeSchemeId: BARCODE_SCHEMES.y2020 }, { ...full, fitIds: [] }, "PRODUCT_SPEC_REQUIRED"],
        [base.values, undefined, "PRODUCT_SPEC_REQUIRED"],
        [{ ...base.values, sizeGroupId: null }, full, "INVALID_PRODUCT_MAINTENANCE"]
    ] as const) {
        const f = fixture("ready", true, [gid(808)]);
        f.setDefaultHistoricalFit(gid(807));
        await assert.rejects(f.service.executeV2(actor, { ...base, values, skus: [], barcodes: [], ...(skuSelection ? { skuSelection } : {}) }), { code });
        assert.equal(f.writes(), 0);
        assert.equal(f.receipts.size, 0);
    }
});
test("renaming a product with two diagonal color and fit pairs preserves exact SKU and barcode identity", async () => {
    const f = fixture("ready", true, [gid(808)]), c = commandV2("sparse-seed");
    const saved = await f.service.executeV2(actor, { ...c, skus: [sku(), { ...sku(gid(899)), fitId: gid(813) }], barcodes: [] });
    const detail = await f.service.detailV2(actor, { productId: saved.targetId }), before = f.state()!;
    assert.equal(before.skus.length, 2);
    await f.service.executeV2(actor, { action: "EDIT", id: saved.targetId, expectedVersion: 1, requestKey: "sparse-rename",
        values: { ...detail.values, name: "RENAMED" }, skus: detail.skus, barcodes: detail.barcodes });
    assert.equal(f.state()!.product.name, "RENAMED");
    assert.deepEqual(f.state()!.skus, before.skus);
    assert.deepEqual(f.state()!.barcodes, before.barcodes);
});
test("mixed bulk refill skips retained disabled main and fills only missing idempotently", async () => { const f = fixture("ready", true, [gid(808), gid(809)]), c = { ...commandV2("mixed-bulk-create"), skus: [], barcodes: [], skuSelection: { colorIds: [gid(806)], fitIds: [gid(807)] } }, created = await f.service.executeV2(actor, c), all = f.state()!, first = { ...all.barcodes[0]!, enabled: false }; f.seed({ ...all, barcodes: [first] }); const edit = { action: "EDIT" as const, id: created.targetId, expectedVersion: 1, requestKey: "mixed-bulk-fill", values: c.values, skus: [], barcodes: [], generateBarcodeSkuIds: all.skus.map(s => s.id) }, saved = await f.service.executeV2(actor, edit), next = f.state()!; assert.deepEqual(next.barcodes[0], first); assert.equal(next.barcodes.length, 2); assert.equal(next.barcodes[1]!.skuId, all.skus[1]!.id); assert.deepEqual(await f.service.executeV2(actor, edit), saved); assert.deepEqual(f.state(), next); });
test("overlong default barcode is stored intact while SKU barcode remains empty", async () => { const f = fixture("ready", true, [gid(808)]), raw = "0".repeat(4096), c = { ...commandV2("long-default"), values: { ...commandV2().values, systemItemCode: raw }, skus: [], barcodes: [], skuSelection: { colorIds: [gid(806)], fitIds: [gid(807)] } }; await f.service.executeV2(actor, c); assert.equal(f.state()!.product.systemItemCode, raw); assert.equal(f.state()!.skus.length, 1); assert.deepEqual(f.state()!.barcodes, []); });
test("explicit single non-A fit under historical scheme can generate without altering fit", async () => { const f = fixture("ready", true, [gid(808)]), c = { ...commandV2("explicit-non-a"), values: { ...commandV2().values, defaultBarcodeSchemeId: BARCODE_SCHEMES.y2023, systemItemCode: "00X" }, skus: [], barcodes: [], skuSelection: { colorIds: [gid(806)], fitIds: [gid(813)] } }; await f.service.executeV2(actor, c); assert.equal(f.state()!.skus[0]!.fitId, gid(813)); assert.equal(f.state()!.barcodes[0]!.barcode, "900X101202"); assert.equal(f.state()!.barcodes[0]!.skuId, f.state()!.skus[0]!.id); });
test("new product requires manual system item code regardless of scheme", async () => { for (const scheme of [null, BARCODE_SCHEMES.y2020, BARCODE_SCHEMES.y2026]) {
    const f = fixture("ready", true, [gid(808)]), c = { ...commandV2(`manual-required-${scheme}`), values: { ...commandV2().values, defaultBarcodeSchemeId: scheme, systemItemCode: null }, skus: [], barcodes: [], skuSelection: { colorIds: [gid(806)], fitIds: [gid(807)] } };
    await assert.rejects(f.service.executeV2(actor, c), { code: 'PRODUCT_SYSTEM_ITEM_CODE_REQUIRED' });
    assert.equal(f.state(), undefined);
} });
test("historical missing item code survives unrelated edit; changing code to empty is refused", async () => { const f = fixture("ready", true, [gid(808)]), c = commandV2('old-empty-seed'), saved = await f.service.executeV2(actor, c), old = f.state()!; f.seed({ ...old, product: { ...old.product, systemItemCode: null } }); const edit = { action: 'EDIT' as const, id: saved.targetId, expectedVersion: 1, requestKey: 'keep-old-empty', values: { ...c.values, systemItemCode: null, name: 'UPDATED' }, skus: [], barcodes: [] }; await f.service.executeV2(actor, edit); assert.equal(f.state()!.product.systemItemCode, null); const completed = await f.service.executeV2(actor, { ...edit, expectedVersion: 2, requestKey: 'supply-code', values: { ...edit.values, systemItemCode: '001' } }); assert.equal(completed.version, 3); await assert.rejects(f.service.executeV2(actor, { ...edit, expectedVersion: 3, requestKey: 'clear-code', values: { ...edit.values, systemItemCode: null } }), { code: 'PRODUCT_SYSTEM_ITEM_CODE_REQUIRED' }); assert.equal(f.state()!.product.systemItemCode, '001'); });
test("legacy blank item-code text is preserved only when unchanged", async () => { for (const prior of ['', '  ']) {
    const f = fixture('ready', true, [gid(808)]), c = commandV2(`legacy-space-${prior.length}`), saved = await f.service.executeV2(actor, c), old = f.state()!;
    f.seed({ ...old, product: { ...old.product, systemItemCode: prior } });
    const edit = { action: 'EDIT' as const, id: saved.targetId, expectedVersion: 1, requestKey: `preserve-space-${prior.length}`, values: { ...c.values, systemItemCode: prior, name: 'UPDATED' }, skus: [], barcodes: [] };
    await f.service.executeV2(actor, edit);
    assert.equal(f.state()!.product.systemItemCode, prior);
    await assert.rejects(f.service.executeV2(actor, { ...edit, expectedVersion: 2, requestKey: `change-space-${prior.length}`, values: { ...edit.values, systemItemCode: prior === '' ? ' ' : '' } }), { code: 'PRODUCT_SYSTEM_ITEM_CODE_REQUIRED' });
} });
test("explicit new specification expands only its actual color-fit pair across the complete group", async () => { const f = fixture("ready", true, [gid(808), gid(809), gid(810)]), c = { ...commandV2("explicit-full-group"), skus: [sku(gid(806))], barcodes: [] }; await f.service.executeV2(actor, c); const x = f.state()!; assert.equal(x.skus.length, 3); assert.deepEqual(new Set(x.skus.map(s => s.sizeId)), new Set([gid(808), gid(809), gid(810)])); assert.ok(x.skus.every(s => s.colorId === gid(806) && s.fitId === gid(807))); assert.equal(x.barcodes.length, 3); });
test("distinct explicitly selected color-fit pairs expand without inventing cross pairs", async () => {
    const f = fixture("ready", true, [gid(808), gid(809)]);
    const first = sku(gid(806)), second = { ...sku(gid(899)), fitId: gid(813) };
    await f.service.executeV2(actor, { ...commandV2("two-explicit-pairs"), skus: [first, second], barcodes: [] });
    const specs = f.state()!.skus;
    assert.equal(specs.length, 4);
    assert.deepEqual(new Set(specs.map(s => `${s.colorId}/${s.fitId}`)), new Set([`${gid(806)}/${gid(807)}`, `${gid(899)}/${gid(813)}`]));
    for (const color of [gid(806), gid(899)])
        assert.deepEqual(new Set(specs.filter(s => s.colorId === color).map(s => s.sizeId)), new Set([gid(808), gid(809)]));
});
test("document append generates a missing SKU barcode in the original transaction without changing retained bindings", async () => {
    const f = appendFixture();
    const result = await f.dependencies.unitOfWork.transaction(tx => appendProductSkusInTransaction(tx, f.input, { newBarcodeId: () => gid(42002), assertSkuWriteReady: async () => { }, assertBarcodeWriteReady: async () => { } }));
    const saved = f.state()!;
    assert.deepEqual(saved.barcodes[0], f.prior.barcodes[0]);
    assert.equal(saved.barcodes.length, 2);
    assert.equal(saved.barcodes[1]!.skuId, f.input.skus[0]!.id);
    assert.equal(saved.barcodes[1]!.barcode, "550000123101204");
    assert.equal(result.result.operationId, f.input.operationId);
    assert.equal((f.audit[0]!.after.barcodes as unknown[]).length, 1);
});
async function explicitMainFixture() {
    const f = fixture("ready", true);
    const created = await f.service.executeV2(actor, commandV2("explicit-main-seed"));
    const original = f.state()!;
    const before: ProductAggregate = {
        ...original,
        product: { ...original.product, systemItemCode: null, seasonIds: null },
        barcodes: [{ ...original.barcodes[0]!, kind: "CONFIRMED_OLD", schemeId: null, enabled: false }],
    };
    f.seed(before);
    const input = { action: "EDIT", id: created.targetId, expectedVersion: created.version, requestKey: "explicit-main-edit",
        mainBarcodeAdditions: [{ skuId: before.skus[0]!.id, barcode: "000ABC123", schemeId: before.product.defaultBarcodeSchemeId! }] };
    return { f, before, input };
}
test("explicit existing-SKU main barcode uses original EDIT transaction, preserves all other facts and replays the original key", async () => {
    const { f, before, input } = await explicitMainFixture();
    const writes = f.writes(), generationReads = f.barcodeReads();
    const saved = await f.service.executeV2(actor, input), after = f.state()!;
    const { id: barcodeId, ...binding } = after.barcodes[1]!;
    assert.ok(barcodeId);
    assert.deepEqual(binding, { ...input.mainBarcodeAdditions[0]!, kind: "MAIN", enabled: true });
    assert.deepEqual(after, { product: { ...before.product, version: 2 }, skus: before.skus,
        barcodes: [...before.barcodes, { id: barcodeId, ...binding }] });
    assert.equal(f.writes() - writes, 2);
    assert.equal(f.barcodeReads(), generationReads);
    assert.deepEqual(Object.keys(f.audit[1]!.after).sort(), ["barcodes", "version"]);
    assert.deepEqual(f.audit[1]!.before, { version: 1, barcodes: [] });
    assert.deepEqual(await f.service.executeV2(actor, input), saved);
    assert.equal(f.writes() - writes, 2);
    await assert.rejects(f.service.executeV2(actor, { ...input, mainBarcodeAdditions: [{ ...input.mainBarcodeAdditions[0]!, barcode: "000ABC124" }] }), { code: "IDEMPOTENCY_CONFLICT" });
    assert.deepEqual((await f.service.receipt(actor, input.requestKey)).result, saved);
});
test("explicit existing-SKU main barcode rejects mixing, stale/invalid identity, scheme and occupied codes without writes", async () => {
    const { f, before, input } = await explicitMainFixture();
    const entry = input.mainBarcodeAdditions[0]!, writes = f.writes();
    const cases = [
        [{ ...input, values: commandV2().values }, "INVALID_PRODUCT_MAINTENANCE"],
        [{ ...input, imageChanges: [] }, "INVALID_PRODUCT_MEDIA_COMMAND"],
        [{ ...input, generateBarcodeSkuIds: [entry.skuId] }, "INVALID_PRODUCT_MAINTENANCE"],
        [{ ...input, mainBarcodeAdditions: [{ ...entry, schemeId: null }] }, "INVALID_PRODUCT_MAINTENANCE"],
        [{ ...input, mainBarcodeAdditions: [{ ...entry, barcode: "  " }] }, "INVALID_PRODUCT_MAINTENANCE"],
        [{ ...input, mainBarcodeAdditions: [entry, { ...entry, barcode: "second" }] }, "BARCODE_CONFLICT"],
        [{ ...input, expectedVersion: 2 }, "VERSION_CONFLICT"],
        [{ ...input, mainBarcodeAdditions: [{ ...entry, skuId: gid(8888) }] }, "PRODUCT_BARCODE_SKU_NOT_AVAILABLE"],
        [{ ...input, mainBarcodeAdditions: [{ ...entry, schemeId: gid(8977) }] }, "PRODUCT_BARCODE_SCHEME_NOT_READY"],
        [{ ...input, mainBarcodeAdditions: [{ ...entry, barcode: before.barcodes[0]!.barcode }] }, "BARCODE_CONFLICT"],
    ] as const;
    for (const [command, code] of cases)
        await assert.rejects(f.service.executeV2(actor, command), { code });
    f.seed({ ...before, product: { ...before.product, defaultBarcodeSchemeId: null } });
    await assert.rejects(f.service.executeV2(actor, input), { code: "PRODUCT_SCHEME_REQUIRED" });
    f.seed({ ...before, skus: [{ ...before.skus[0]!, enabled: false }] });
    await assert.rejects(f.service.executeV2(actor, input), { code: "PRODUCT_BARCODE_SKU_NOT_AVAILABLE" });
    f.seed({ ...before, barcodes: [{ ...before.barcodes[0]!, kind: "MAIN", enabled: true }] });
    await assert.rejects(f.service.executeV2(actor, input), { code: "PRODUCT_BARCODE_MAIN_EXISTS" });
    f.seed(before);
    f.setGlobalBarcodes([entry.barcode]);
    await assert.rejects(f.service.executeV2(actor, input), { code: "BARCODE_CONFLICT" });
    f.setGlobalBarcodes([]);
    f.revoke();
    await assert.rejects(f.service.executeV2(actor, input), { code: "FORBIDDEN" });
    assert.deepEqual(f.state(), before);
    assert.equal(f.writes(), writes);
    assert.equal(f.audit.length, 1);
    assert.equal(f.receipts.has(input.requestKey), false);
});
test("explicit existing-SKU main barcode rolls back on a racing uniqueness conflict or failed receipt", async () => {
    for (const failure of ["unique", "receipt"] as const) {
        const { f, before, input } = await explicitMainFixture();
        const writes = f.writes();
        if (failure === "unique")
            f.setBarcodeWriteFault("conflict");
        else
            f.fault(true);
        await assert.rejects(f.service.executeV2(actor, input), failure === "unique" ? { code: "BARCODE_CONFLICT" } : /SYNTHETIC RECEIPT FAULT/);
        assert.deepEqual(f.state(), before);
        assert.equal(f.writes(), writes);
        assert.equal(f.audit.length, 1);
        assert.equal(f.receipts.has(input.requestKey), false);
    }
});
test("legacy schemes skip auto-generating mixed-blood MAIN barcodes when enabled CONFIRMED_OLD hangtags exist", async () => {
    const f = fixture("ready", true, [gid(808), gid(809)], "ready");
    const c = { ...commandV2("legacy-old-guard-seed"), values: { ...commandV2().values, defaultBarcodeSchemeId: BARCODE_SCHEMES.y2023, systemItemCode: "5598731" }, skus: [], barcodes: [], skuSelection: { colorIds: [gid(806)], fitIds: [gid(807)] } };
    const created = await f.service.executeV2(actor, c), original = f.state()!;
    const oldHangtag = { id: gid(99101), barcode: "95598731501505", skuId: original.skus[0]!.id, kind: "CONFIRMED_OLD" as const, schemeId: null, enabled: true };
    f.seed({ ...original, barcodes: [oldHangtag] });
    await f.service.executeV2(actor, {
        action: "EDIT", id: created.targetId, expectedVersion: 1, requestKey: "legacy-old-guard-refill",
        values: c.values, skus: [], barcodes: [], generateBarcodeSkuIds: original.skus.map(s => s.id),
    });
    assert.deepEqual(f.state()!.barcodes, [oldHangtag]);
});
test("explicit existing-SKU main barcode succeeds when previous MAIN barcode is disabled", async () => {
    const { f, before, input } = await explicitMainFixture();
    const disabledMain = { ...before.barcodes[0]!, kind: "MAIN" as const, enabled: false };
    f.seed({ ...before, barcodes: [disabledMain] });
    const result = await f.service.executeV2(actor, input);
    assert.equal(result.version, 2);
    const activeMains = f.state()!.barcodes.filter(b => b.kind === "MAIN" && b.enabled);
    assert.equal(activeMains.length, 1);
    assert.equal(activeMains[0]!.barcode, input.mainBarcodeAdditions[0]!.barcode);
});

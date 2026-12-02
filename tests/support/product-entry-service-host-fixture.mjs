import { createCurrentFormHttpPlugin } from '../../apps/api/src/current-form-http.ts';
import { qaPrincipal } from '../../apps/web/demo-replica/frontend/qa-reference-fixtures.mts';
import { createProductEntryStockFixture, SYNTHETIC_STOCK_WAREHOUSES } from './product-entry-stock-fixture.mjs';
/** TEST ONLY: actual original services/plugins + transactional synthetic memory ports.
 * Not production composition, PostgreSQL, issuer/ACL/capacity/authentication proof.
 * No generic SQL simulation, listeners, real network, production data or fallback. */
import assert from 'node:assert/strict';
import { AsyncLocalStorage } from 'node:async_hooks';
import { mkdtemp, mkdir, rm, realpath } from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import Fastify from 'fastify';
import { DomainError, requireDomain } from '../../packages/domain/src/errors.ts';
import { authorizeProductMaintenance } from '../../packages/application/src/product-maintenance-authorization.ts';
import { createProductMaintenanceService } from '../../packages/application/src/product-maintenance-service.ts';
import { createCatalogueMaintenanceService } from '../../packages/application/src/catalogue-maintenance-service.ts';
import { createProductMaintenanceHttpPlugin } from '../../apps/api/src/product-maintenance-http.ts';
import { createCatalogueMaintenanceHttpPlugin } from '../../apps/api/src/catalogue-maintenance-http.ts';
import { createProductDetailsQueryHttpPlugin } from '../../apps/api/src/product-details-query-http.ts';
import { createProductQueryHttpPlugin } from '../../apps/api/src/product-query-http.ts';
import { createProductManagementQueryHttpPlugin } from '../../apps/api/src/product-management-query-http.ts';
import { createDictionaryReadHttpPlugin } from '../../apps/api/src/dictionary-read-http.ts';
import { createCatalogueSettingsReadHttpPlugin } from '../../apps/api/src/catalogue-settings-read-http.ts';
import { createProductMediaHttpPlugin } from '../../apps/api/src/product-media-http.ts';
import { PrivateProductMediaStage } from '../../adapters/media/src/product-media-stage.ts';
import { SharpProductImageCodec } from '../../adapters/media/src/sharp-product-image-codec.ts';
import { PrivateControlledProductMedia } from '../../adapters/media/src/controlled-product-media.ts';
import { CATALOGUE_PRICE_KEYS } from '../../packages/application/src/catalogue-price-input.ts';
export const ORIGIN = 'https://synthetic-product-entry.invalid';
const id = n => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
export const REF = Object.freeze({ account: id(1), staff: id(2), category: id(10), supplier: id(11), season: id(12), group: id(13), color: id(14), fit: id(15), numericFit: id(16), scheme: '0e70e45e-1a51-4d44-afe8-0002cf3fb7ef' });
export const SIZE_NAMES = ['160/XS', '165/S', '170/M', '175/L', '180/XL', '185/2XL', '190/3XL', '195/4XL', '200/5XL', '205/6XL', '无尺码'];
export const VALUES = Object.freeze({ productCode: 'SYN-PRODUCT-0053', name: 'SYNTHETIC 商品创建图片复开', categoryId: REF.category, supplierId: REF.supplier, seasonIds: [REF.season], sizeGroupId: REF.group, year: 2026, systemItemCode: '9000053', thickness: null, collarPantsType: null, defaultBarcodeSchemeId: REF.scheme, enabled: true, prices: Object.fromEntries(CATALOGUE_PRICE_KEYS.map(key => [key, key === 'retail_price' ? '568.00' : null])) });
const clone = value => structuredClone(value), instant = '2026-10-31T00:00:00.000Z';
const page = (items, q) => ({ page: q.page, pageSize: q.pageSize, total: items.length, items: items.slice((q.page - 1) * q.pageSize, q.page * q.pageSize) });
const matches = (row, search) => [row.name, row.code].filter(Boolean).join(' ').toLocaleLowerCase().includes(search.toLocaleLowerCase());
/** Exact options select this finite test host only. No implicit media or maintenance. */
export async function createProductEntryServiceHost(options, composition = null) {
    assert.equal(options?.syntheticOnly, true);
    for (const key of ['productWrite', 'colorWrite', 'mediaStage'])
        assert.equal(typeof options[key], 'boolean');
    assert.ok(Object.keys(options).every(key => ['syntheticOnly', 'productWrite', 'colorWrite', 'categoryWrite', 'mediaStage', 'role', 'syntheticStock', 'unifiedCandidate', 'fitWrite', 'numericFit'].includes(key)));
    for (const key of ['unifiedCandidate', 'fitWrite', 'numericFit'])
        if (Object.hasOwn(options, key))
            assert.equal(typeof options[key], 'boolean');
    assert.ok(composition === null || options.unifiedCandidate === true && composition.currentFormReader, 'Only fixed unified composition accepts the original current-form port');
    const origin = options.unifiedCandidate === true ? 'https://synthetic-management.invalid' : ORIGIN, principal = options.unifiedCandidate === true ? qaPrincipal : { accountId: REF.account, staffId: REF.staff };
    if (Object.hasOwn(options, 'categoryWrite'))
        assert.equal(typeof options.categoryWrite, 'boolean');
    const categoryWrite = options.categoryWrite === true;
    assert.ok(!options.mediaStage || options.productWrite, 'media test requires product writer');
    if (Object.hasOwn(options, 'syntheticStock'))
        assert.equal(typeof options.syntheticStock, 'boolean');
    let inventoryAllowed = true, inventoryWarehouseIds = SYNTHETIC_STOCK_WAREHOUSES.map(w => w.id);
    let role = options.role ?? 'ADMIN', enabled = true, closed = false, failComplete = false, sequence = 1000, tail = Promise.resolve(), lostPath = null;
    assert.ok(['ADMIN', 'WAREHOUSE', 'SALESPERSON'].includes(role));
    const actor = { accountId: principal.accountId, hallId: null }, currentWork = new AsyncLocalStorage(), events = [], calls = [];
    const group = { id: REF.group, name: 'SYNTHETIC 男装上衣尺码', sizes: SIZE_NAMES.map((name, i) => ({ id: id(20 + i), name, displayOrder: i })) };
    const scheme = { id: REF.scheme, name: '2026年条码方案', barcodeType: 'Code128', ruleDescription: 'SYNTHETIC retained description; actual original service generates only at SAVE', codeLength: 15, ruleVersion: 'SYNTHETIC_V1', status: 'CURRENT', applicability: null };
    let state = { categories: new Map([[REF.category, { id: REF.category, kind: 'CATEGORY', name: 'SYNTHETIC 西服', parentId: null, displayOrder: 0, version: 1, deletedAt: null }]]), products: new Map(), images: new Map(), colors: new Map([[REF.color, { id: REF.color, kind: 'COLOR', name: '上青色', code: '001', enabled: true, version: 1, deletedAt: null }]]), fits: new Map([[REF.fit, { id: REF.fit, kind: 'FIT', name: 'A版（标准）', code: 'A', enabled: true, version: 1, deletedAt: null }], ...(options.unifiedCandidate || options.numericFit ? [[REF.numericFit, { id: REF.numericFit, kind: 'FIT', name: 'SYNTHETIC numeric fit 5', code: '5', enabled: true, version: 1, deletedAt: null }]] : [])]), receipts: new Map(), audits: [], writes: 0 };
    const key = (account, kind, requestKey) => JSON.stringify([account, kind, requestKey]);
    const alive = () => requireDomain(!closed, 'FORBIDDEN', 'Synthetic host closed');
    const allowed = (input, kind, action) => { alive(); requireDomain(enabled && input.accountId === principal.accountId && input.hallId === null && ['ADMIN', 'WAREHOUSE'].includes(role), 'FORBIDDEN', 'Synthetic current identity denied'); requireDomain(kind === 'PRODUCT' ? options.productWrite : kind === 'COLOR' ? options.colorWrite : kind === 'FIT' ? options.fitWrite === true : kind === 'CATEGORY' && categoryWrite, 'FORBIDDEN', 'Synthetic exact maintenance not selected'); if (kind === 'CATEGORY')
        requireDomain(['CREATE', 'EDIT', 'DELETE', 'REORDER', 'UNDO_REORDER', 'RECEIPT'].includes(action), 'FORBIDDEN', 'Synthetic category action outside scope'); if (kind === 'COLOR')
        requireDomain(['CREATE', 'EDIT', 'DETAIL', 'CANDIDATES', 'RECEIPT', 'DISABLE', 'RESTORE', 'DELETE'].includes(action), 'FORBIDDEN', 'Synthetic action outside scope'); };
    const readable = (input, signal) => { alive(); requireDomain(!signal?.aborted, 'PRODUCT_READ_ABORTED', 'Synthetic read aborted'); requireDomain(enabled && input.accountId === principal.accountId && ['ADMIN', 'WAREHOUSE'].includes(role), 'FORBIDDEN', 'Synthetic read identity denied'); };
    const atomic = async (kind, work) => { const prior = tail; let release; tail = new Promise(resolve => { release = resolve; }); await prior; const before = clone(state), frame = { kind, active: true, prepared: null }; try {
        return await currentWork.run(frame, () => work(frame));
    }
    catch (error) {
        state = before;
        events.push('ROLLBACK:' + kind);
        throw error;
    }
    finally {
        frame.active = false;
        release();
    } };
    const evidence = frame => {
        const session = {
            async assertAllowed(input, kind, action) { allowed(input, kind, action); events.push('AUTHORIZE:' + kind + ':' + action); },
            async getReceipt(account, requestKey, kind) { return clone(state.receipts.get(key(account, kind, requestKey))); },
            async prepare(completion) { assert.equal(frame.prepared, null); frame.prepared = clone(completion); state.audits.push({ ...clone(completion), id: completion.operationId }); events.push('PREPARE:' + completion.kind); },
            async complete(completion) { if (frame.prepared !== null)
                assert.deepEqual(completion, frame.prepared);
            else
                state.audits.push({ ...clone(completion), id: completion.operationId }); if (failComplete)
                throw Error('SYNTHETIC_COMPLETION_FAULT'); const receiptKey = key(completion.actorAccountId, completion.kind, completion.requestKey); assert.equal(state.receipts.has(receiptKey), false); const result = { operationId: completion.operationId, kind: completion.kind, targetId: completion.targetId, version: completion.newVersion, ...(completion.kind === 'CATEGORY' && ['REORDER', 'UNDO_REORDER'].includes(completion.action) ? { order: { parentId: completion.afterValues.category_order.parent_id, undoOfOperationId: completion.afterValues.category_order.undo_of_operation_id, members: completion.afterValues.category_order.rows.map(r => ({ id: r.id, version: r.version, displayOrder: r.display_order })).sort((a, b) => a.displayOrder - b.displayOrder || a.id.localeCompare(b.id)) } } : {}) }; state.receipts.set(receiptKey, { requestHash: completion.requestHash, action: completion.action, result, completedAt: completion.completedAt }); events.push('COMPLETE:' + completion.kind); return clone(result); }
        };
        if (frame.kind === 'PRODUCT')
            frame.productEvidence = session;
        return session;
    };
    const categoryPath = categoryId => { const chain = [], seen = new Set(); let current = categoryId; while (current !== null) {
        const row = state.categories.get(current);
        requireDomain(row && row.deletedAt === null && !seen.has(current), 'CATEGORY_CYCLE', 'Missing/deleted/cyclic synthetic category');
        seen.add(current);
        chain.unshift(row);
        current = row.parentId;
    } return clone(chain); };
    const categories = () => [...state.categories.values()].filter(row => row.deletedAt === null).sort((a, b) => a.displayOrder - b.displayOrder || a.id.localeCompare(b.id));
    const categoryLabel = product => categoryPath(product.categoryId).map(row => row.name).join(' / ');
    const references = p => ({ categoryPath: categoryPath(p.categoryId).map(({ id, name }) => ({ id, name })), supplier: p.supplierId ? { id: REF.supplier, name: 'SYNTHETIC 供应商', enabled: true } : null, season: null, seasons: (p.seasonIds ?? []).map(id => ({ id, name: '秋' })), sizeGroup: { id: REF.group, name: group.name }, defaultBarcodeScheme: p.defaultBarcodeSchemeId ? { id: REF.scheme, name: scheme.name, ruleVersion: scheme.ruleVersion, status: 'CURRENT' } : null });
    const candidateRows = kind => { const sources = { categories: categories(), suppliers: [{ id: REF.supplier, name: 'SYNTHETIC 供应商' }], seasons: [{ id: REF.season, name: '秋' }], 'size-groups': [group], colors: [...state.colors.values()].filter(row => row.deletedAt === null && row.enabled), fits: [...state.fits.values()].filter(row => row.deletedAt === null && row.enabled), 'barcode-schemes': [scheme], years: [{ id: '2026', name: '2026' }], thicknesses: [], 'collar-pants-types': [] }; return sources[kind].map(row => ({ id: row.id, name: row.name, code: row.code ?? null, parentId: row.parentId ?? null, version: row.version ?? null })); };
    const productUow = { seasonContract: 'product-season-array-v1', transaction: work => atomic('PRODUCT', async (frame) => work({
            evidence: evidence(frame),
            async assertPendingCapacity() { requireDomain(state.products.size < 4 && state.receipts.size < 32, 'PRODUCT_EVIDENCE_CAPACITY_EXCEEDED', 'Finite synthetic budget'); },
            async load(productId) { return clone(state.products.get(productId)); },
            async readReferences(p) { return references(p); },
            async readCandidates(q) { return { kind: q.kind, ...page(candidateRows(q.kind).filter(row => matches(row, q.search)), q) }; },
            async readSkuSelectionSizes(_productId, groupId, selection) { requireDomain(groupId === REF.group && selection.colorIds.every(id => state.colors.get(id)?.enabled) && selection.fitIds.every(id => state.fits.get(id)?.enabled), 'PRODUCT_REFERENCE_UNAVAILABLE', 'Unknown selected synthetic reference'); return group.sizes.map(size => size.id); },
            async readExistingBarcodeValues(values) { const requested = new Set(values); return [...new Set([...state.products.values()].flatMap(p => p.barcodes).filter(b => requested.has(b.barcode)).map(b => b.barcode))]; },
            async readBarcodeGenerationReferences(_productId, schemeId, skus) { requireDomain(schemeId === REF.scheme, 'PRODUCT_REFERENCE_UNAVAILABLE', 'Unknown synthetic scheme'); return { scheme: { id: REF.scheme, status: 'CURRENT', codeLength: 15 }, colors: [...new Set(skus.map(sku => sku.colorId))].map(id => ({ id, code: state.colors.get(id).code })), fits: [...new Set(skus.map(sku => sku.fitId))].map(id => ({ id, code: state.fits.get(id).code })), sizes: group.sizes.map((size, i) => ({ id: size.id, code: String(i + 1).padStart(3, '0') })) }; },
            async validateReferences(previous, next) { const p = next.product; requireDomain(p.productCode.startsWith('SYN-') && state.categories.get(p.categoryId)?.deletedAt === null && p.supplierId === REF.supplier && p.sizeGroupId === REF.group && (p.seasonIds ?? []).every(id => id === REF.season) && (!p.defaultBarcodeSchemeId || p.defaultBarcodeSchemeId === REF.scheme), 'PRODUCT_REFERENCE_UNAVAILABLE', 'Outside finite synthetic facts'); requireDomain(next.skus.every(sku => state.colors.get(sku.colorId)?.enabled && state.fits.get(sku.fitId)?.enabled && group.sizes.some(size => size.id === sku.sizeId)), 'PRODUCT_SIZE_GROUP_MISMATCH', 'Invalid synthetic SKU tuple'); requireDomain(![...state.products.values()].some(row => row.product.id !== p.id && row.product.productCode === p.productCode), 'PRODUCT_CODE_CONFLICT', 'Synthetic duplicate product'); if (previous)
                requireDomain(previous.product.sizeGroupId === p.sizeGroupId, 'PRODUCT_SIZE_GROUP_MISMATCH', 'No synthetic group migration'); },
            async assertCanDelete() { throw new DomainError('PRODUCT_DELETE_NOT_READY', 'Delete is not in finite test scope'); },
            async putProduct(next, previous) { assert.ok(frame.prepared, 'Original service audit must precede write'); assert.equal(state.products.get(next.id)?.product.version, previous?.version); const old = state.products.get(next.id); state.products.set(next.id, { product: clone(next), skus: old?.skus ?? [], barcodes: old?.barcodes ?? [] }); state.writes++; events.push('PUT_PRODUCT'); },
            async putSku(next, previous) { assert.ok(frame.prepared); const p = state.products.get(next.productId); assert.ok(p); assert.equal(p.skus.find(row => row.id === next.id)?.version, previous?.version); p.skus = [...p.skus.filter(row => row.id !== next.id), clone(next)]; state.writes++; events.push('PUT_SKU'); },
            async putBarcode(next, previous) { assert.ok(frame.prepared); const p = [...state.products.values()].find(p => p.skus.some(sku => sku.id === next.skuId)); assert.ok(p); assert.deepEqual(p.barcodes.find(row => row.id === next.id), previous); requireDomain(![...state.products.values()].flatMap(p => p.barcodes).some(row => row.id !== next.id && row.barcode === next.barcode), 'BARCODE_CONFLICT', 'Synthetic raw code conflict'); p.barcodes = [...p.barcodes.filter(row => row.id !== next.id), clone(next)]; state.writes++; events.push('PUT_BARCODE'); },
            ...(options.mediaStage ? {
                async assertImageWriteReady() { assert.equal(currentWork.getStore(), frame); requireDomain(frame.active, 'PRODUCT_MEDIA_NOT_READY', 'Original synthetic tx inactive'); },
                async assertImagesPrepared(completion) { assert.deepEqual(completion, frame.prepared); },
                async loadImages(productId) { return clone(state.images.get(productId) ?? []); },
                async readImageSnapshot(productId) { const p = state.products.get(productId); return p ? { productId, version: p.product.version, images: clone(state.images.get(productId) ?? []) } : null; },
                async writeImages(before, after) { assert.ok(frame.prepared); const productId = frame.prepared.targetId; let images = state.images.get(productId) ?? []; for (const old of before) {
                    assert.deepEqual(images.find(image => image.id === old.id), old);
                    images = images.filter(image => image.id !== old.id);
                } images = [...images, ...clone(after)]; assert.equal(new Set(images.map(image => image.id)).size, images.length); state.images.set(productId, images); state.writes += before.length + after.length; events.push('WRITE_IMAGES'); }
            } : {})
        })) };
    // Synthetic memory implementation of the existing CatalogueMaintenanceTransaction
    // ports only. All command planning/versioning/reorder/undo remains original service.
    const catalogueDependencies = { now: () => instant, newId: () => id(sequence++), unitOfWork: { transaction: work => atomic('CATALOGUE', frame => {
                let locked = false, loaded = null, siblings = null;
                const active = () => requireDomain(frame.active && currentWork.getStore() === frame && locked, 'TRANSACTION_SCOPE', 'Original synthetic catalogue transaction required');
                const map = kind => kind === 'CATEGORY' ? state.categories : kind === 'FIT' ? state.fits : state.colors;
                const root = row => { active(); requireDomain(loaded?.kind === row.kind && loaded.id === row.id, 'TRANSACTION_SCOPE', 'Only loaded synthetic root'); };
                return work({ evidence: evidence(frame), async lockDirectory() { locked = true; },
                    async load(kind, targetId) { active(); requireDomain(!loaded && !siblings, 'TRANSACTION_SCOPE', 'One catalogue scope'); loaded = { kind, id: targetId }; return clone(map(kind).get(targetId)); },
                    async validateChange(previous, next) {
                        root(next);
                        if (next.deletedAt !== null)
                            return;
                        if (next.kind === 'CATEGORY') {
                            requireDomain(state.categories.size < 16 || previous, 'FORBIDDEN', 'Finite synthetic category budget');
                            requireDomain(next.parentId !== next.id, 'CATEGORY_CYCLE', 'Self parent');
                            const chain = next.parentId === null ? [] : categoryPath(next.parentId);
                            requireDomain(!chain.some(row => row.id === next.id), 'CATEGORY_CYCLE', 'Descendant parent');
                            const moved = !previous || previous.parentId !== next.parentId;
                            requireDomain(!moved || chain.length <= 1, 'CATEGORY_DEPTH', 'Original new parent depth');
                            if (moved && previous) {
                                const descendants = categories().filter(row => categoryPath(row.id).some(parent => parent.id === next.id)), height = Math.max(...descendants.map(row => categoryPath(row.id).length - categoryPath(next.id).length + 1));
                                requireDomain(chain.length + height <= 2, 'CATEGORY_DEPTH', 'Original moved subtree depth');
                            }
                            requireDomain(!categories().some(row => row.id !== next.id && row.parentId === next.parentId && row.name === next.name), 'CATALOGUE_NAME_CONFLICT', 'Sibling category name');
                        }
                        else {
                            requireDomain(['COLOR', 'FIT'].includes(next.kind) && (map(next.kind).size < 16 || previous), 'FORBIDDEN', 'Finite COLOR/FIT only');
                            requireDomain(![...map(next.kind).values()].some(row => row.id !== next.id && (row.name === next.name || row.code === next.code)), 'CATALOGUE_NAME_CONFLICT', 'Duplicate synthetic color');
                        }
                    },
                    async assertUnreferenced(row) { root(row); const used = row.kind === 'CATEGORY' ? categories().some(child => child.parentId === row.id) || [...state.products.values()].some(p => p.product.categoryId === row.id) : [...state.products.values()].some(p => p.skus.some(sku => (row.kind === 'FIT' ? sku.fitId : sku.colorId) === row.id)) || (row.kind === 'COLOR' && [...state.images.values()].flat().some(image => image.colorId === row.id)); requireDomain(!used, 'CATALOGUE_IN_USE', 'Synthetic product/child/spec/image retains identity'); },
                    async put(previous, next) { root(next); assert.deepEqual(map(next.kind).get(next.id), previous); assert.equal(next.version, (previous?.version ?? 0) + 1); map(next.kind).set(next.id, clone(next)); state.writes++; events.push('PUT_' + next.kind); },
                    ...(categoryWrite ? { categoryOrder: {
                            async assertReady() { active(); requireDomain(!loaded, 'TRANSACTION_SCOPE', 'Synthetic sibling scope only'); },
                            async loadSiblings(parentId) { active(); requireDomain(!loaded && !siblings, 'TRANSACTION_SCOPE', 'One complete sibling set'); if (parentId !== null)
                                categoryPath(parentId); const rows = categories().filter(row => row.parentId === parentId); siblings = new Map(rows.map(row => [row.id, clone(row)])); return clone(rows); },
                            async loadOriginal(operationId, account) { active(); const completion = state.audits.find(c => c.kind === 'CATEGORY' && c.action === 'REORDER' && c.operationId === operationId && c.actorAccountId === account); if (!completion)
                                return undefined; const receipt = state.receipts.get(key(account, 'CATEGORY', completion.requestKey)); requireDomain(receipt?.result.operationId === operationId, 'INVALID_DATABASE_VALUE', 'Original synthetic receipt/audit mismatch'); return clone({ actorAccountId: account, result: receipt.result, before: completion.beforeValues.category_order, after: completion.afterValues.category_order }); },
                            async put(previous, next) { active(); assert.ok(frame.prepared); assert.deepEqual(siblings?.get(previous.id), previous); assert.deepEqual(state.categories.get(previous.id), previous); assert.deepEqual({ ...next, displayOrder: previous.displayOrder, version: previous.version }, previous); assert.equal(next.version, previous.version + 1); state.categories.set(next.id, clone(next)); state.writes++; events.push('PUT_CATEGORY_ORDER'); }
                        } } : {})
                });
            }) } };
    const metadata = image => ({ id: image.id, productId: image.productId, fileRef: image.fileRef, mime: image.mime, byteSize: image.byteSize, displayOrder: image.displayOrder, classification: { role: image.role, colorId: image.colorId } });
    const productAuthorization = { async authorize(input, intent, signal) { readable(input, signal); return { productId: intent.parameters.productId }; } };
    const snapshotReader = {
        async readBasics(read) { readable(read.actor, read.signal); const p = clone(state.products.get(read.parameters.productId)?.product); if (!p)
            return null; return { productId: p.id, code: p.productCode, name: p.name, categoryLabel: categoryLabel(p), yearLabel: p.year === null ? null : String(p.year), seasonLabel: p.seasonIds === null ? null : p.seasonIds.length ? '秋' : null, supplierLabel: 'SYNTHETIC 供应商', systemCode: p.systemItemCode, retailPrice: p.prices.retail_price, thickness: p.thickness, collarPantsType: p.collarPantsType }; },
        async readSpecifications(read) { readable(read.actor, read.signal); const p = clone(state.products.get(read.parameters.productId)); if (!p)
            return null; const colors = [...new Set(p.skus.filter(sku => sku.enabled).map(sku => sku.colorId))], fits = [...new Set(p.skus.filter(sku => sku.enabled).map(sku => sku.fitId))]; return { productId: p.product.id, sizeGroup: { id: REF.group, label: group.name }, colors: colors.map(id => ({ id, label: state.colors.get(id).name })), fits: fits.map(id => ({ id, label: state.fits.get(id).name })), sizes: group.sizes.map(size => ({ id: size.id, label: size.name })), skus: p.skus.map(sku => ({ id: sku.id, colorId: sku.colorId, fitId: sku.fitId, sizeId: sku.sizeId })) }; },
        async readImages(read) { readable(read.actor, read.signal); const p = state.products.get(read.parameters.productId); return p ? { productId: p.product.id, productName: p.product.name, images: clone(state.images.get(p.product.id) ?? []).map(metadata) } : null; },
        async readImage(read) { readable(read.actor, read.signal); const image = (state.images.get(read.parameters.productId) ?? []).find(row => row.id === read.parameters.imageId); return image ? metadata(clone(image)) : null; },
        async readCurrentImage(read) { return this.readImage(read); }
    };
    let temporary = null, stage = null, media = null, app = null, admissions = 0, inFlight = 0;
    const capacity = { async acquire(kind, signal) { assert.equal(kind, 'upload'); alive(); requireDomain(!signal?.aborted && admissions < 16 && inFlight === 0, 'PRODUCT_MEDIA_NOT_READY', 'Synthetic upload budget'); admissions++; inFlight++; let released = false; return { assertValid() { alive(); requireDomain(!released && !signal?.aborted, 'PRODUCT_MEDIA_NOT_READY', 'Synthetic upload lease invalid'); }, release() { if (!released) {
                released = true;
                inFlight--;
            } } }; }, close() { } };
    try {
        if (options.mediaStage) {
            temporary = await mkdtemp(path.join(await realpath(os.tmpdir()), 'synthetic-product-entry-'));
            const privateRoot = path.join(temporary, 'private'), publicRoot = path.join(temporary, 'public');
            await mkdir(privateRoot, { mode: 0o700 });
            await mkdir(publicRoot, { mode: 0o700 });
            stage = new PrivateProductMediaStage({ root: privateRoot, rootKey: 'synthetic0053', publicRoots: [publicRoot], codec: new SharpProductImageCodec(), now: () => new Date(instant), async authorize(input, signal) { readable(input.actor, signal); const action = input.productId === null ? 'CREATE' : 'EDIT'; if (input.purpose === 'CONSUME') {
                    const frame = currentWork.getStore();
                    requireDomain(frame?.kind === 'PRODUCT' && frame.active && frame.productEvidence, 'PRODUCT_MEDIA_NOT_READY', 'CONSUME must use original product UoW');
                    await authorizeProductMaintenance(frame.productEvidence, input.actor, action);
                    events.push('STAGE_CONSUME_ON_PRODUCT_TX');
                }
                else
                    await productUow.transaction(async (tx) => { await authorizeProductMaintenance(tx.evidence, input.actor, action); if (input.productId !== null)
                        requireDomain(await tx.load(input.productId), 'PRODUCT_NOT_FOUND', 'Unknown synthetic upload target'); }); } });
            media = new PrivateControlledProductMedia({ deliveryOrigin: origin, basePath: '/api', privateRoots: { synthetic0053: privateRoot }, publicRoots: [publicRoot], manifests: stage.createManifestResolver(), authorization: productAuthorization, reader: snapshotReader });
        }
        const stock = options.syntheticStock === true ? createProductEntryStockFixture({ syntheticOnly: true, getProduct: id => state.products.get(id), async authorizeInventory(input, _intent, signal) { alive(); requireDomain(!signal.aborted, 'PRODUCT_READ_ABORTED', 'Synthetic inventory aborted'); requireDomain(enabled && inventoryAllowed && input.accountId === principal.accountId && input.hallId === null && ['ADMIN', 'WAREHOUSE'].includes(role), 'FORBIDDEN', 'Independent synthetic inventory authorization denied'); return { hallIds: [SYNTHETIC_STOCK_WAREHOUSES[0].hallId], warehouses: SYNTHETIC_STOCK_WAREHOUSES.filter(w => inventoryWarehouseIds.includes(w.id)) }; } }) : null;
        const productDependencies = { unitOfWork: productUow, now: () => instant, newId: () => id(sequence++), media, ...(stage ? { imageStage: stage, newImageId: () => id(sequence++) } : {}) };
        const service = createProductMaintenanceService(productDependencies), catalogueService = createCatalogueMaintenanceService(catalogueDependencies);
        const authenticate = async (input) => { alive(); if (!enabled || input.headers.cookie !== 'synthetic-entry=0053' || input.method === 'POST' && input.headers.origin !== origin)
            return null; return clone(actor); };
        app = Fastify({ logger: false, bodyLimit: 1048576 });
        // ONLY synthetic session boundary double; all business success is original service/plugin output.
        app.get('/auth/session', async (request, reply) => { if (!await authenticate({ headers: request.headers, method: 'GET' }))
            return reply.code(401).send({ error: { code: 'UNAUTHENTICATED' } }); return { principal: { accountId: principal.accountId, staffId: principal.staffId, loginName: principal.loginName ?? 'synthetic-product-entry', role, hallId: null, authVersion: 1 } }; });
        if (composition)
            app.register(createCurrentFormHttpPlugin({ authenticate, reader: composition.currentFormReader }));
        if (options.productWrite)
            app.register(createProductMaintenanceHttpPlugin({ authenticate, dependencies: productDependencies }));
        if (options.colorWrite || categoryWrite || options.fitWrite)
            app.register(createCatalogueMaintenanceHttpPlugin({ authenticate, dependencies: catalogueDependencies, ...(!options.colorWrite && !options.fitWrite ? { categoryOnly: true } : {}) }));
        app.register(createProductQueryHttpPlugin({ authenticate, dependencies: { authorization: productAuthorization, reader: snapshotReader, media } }));
        app.register(createProductDetailsQueryHttpPlugin({ authenticate, dependencies: { authorization: { async authorize(input, intent, signal) { readable(input, signal); return { kind: intent.kind, productId: intent.parameters.productId }; } }, stockReader: composition?.stockReader ?? stock?.reader ?? null, reader: {
                    async readPrices(read) { const p = clone(state.products.get(read.parameters.productId)?.product); return p ? { productId: p.id, version: p.version, prices: p.prices } : null; },
                    async readBarcodes(read) {
                        const q = read.parameters, p = clone(state.products.get(q.productId));
                        if (!p)
                            return null;
                        const defaultScheme = p.product.defaultBarcodeSchemeId ? { state: 'AVAILABLE', schemeId: p.product.defaultBarcodeSchemeId } : { state: 'NOT_SET' }, summary = ({ id, barcode, kind, schemeId, enabled }) => ({ id, barcode, kind, schemeId, enabled });
                        if (q.view === 'SKU') {
                            const rows = p.skus.map(sku => { const bound = p.barcodes.filter(row => row.skuId === sku.id), main = bound.find(row => row.kind === 'MAIN' && row.enabled), old = bound.filter(row => row.kind === 'CONFIRMED_OLD'); return { skuId: sku.id, skuCode: sku.skuCode, skuEnabled: sku.enabled, colorId: sku.colorId, colorLabel: state.colors.get(sku.colorId)?.name ?? null, fitId: sku.fitId, fitLabel: state.fits.get(sku.fitId)?.name ?? null, sizeId: sku.sizeId, sizeLabel: group.sizes.find(size => size.id === sku.sizeId)?.name ?? null, bindingCount: bound.length, main: main ? summary(main) : null, disabledMainCount: bound.filter(row => row.kind === 'MAIN' && !row.enabled).length, confirmedOldCount: old.length, firstConfirmedOld: old[0] ? summary(old[0]) : null }; });
                            return { kind: 'SKU_PAGE', productId: q.productId, version: p.product.version, page: q.page, pageSize: q.pageSize, totalSkus: rows.length, defaultScheme, items: rows.slice((q.page - 1) * q.pageSize, q.page * q.pageSize) };
                        }
                        if (q.skuId)
                            requireDomain(p.skus.some(sku => sku.id === q.skuId), 'INVALID_PRODUCT_DETAILS_QUERY', 'Unknown synthetic SKU target');
                        const records = p.barcodes.filter(row => !q.skuId || row.skuId === q.skuId).map(row => { const sku = p.skus.find(sku => sku.id === row.skuId); assert.ok(sku); return { ...row, skuCode: sku.skuCode, colorId: sku.colorId, fitId: sku.fitId, sizeId: sku.sizeId }; });
                        return { productId: q.productId, version: p.product.version, page: q.page, pageSize: q.pageSize, total: records.length, defaultScheme, ...(q.skuId ? { skuId: q.skuId } : {}), items: records.slice((q.page - 1) * q.pageSize, q.page * q.pageSize) };
                    }
                } } }));
        app.register(createDictionaryReadHttpPlugin({ authenticate, dependencies: { authorization: { async authorize(input, intent, signal) { readable(input, signal); return { kind: intent.kind, targetId: intent.operation === 'detail' ? intent.parameters.schemeId : null }; } }, reader: { async readSizeGroups(read) { const groups = composition?.sizeGroups ? composition.sizeGroups() : [clone(group)]; return page(groups.filter(row => matches(row, read.intent.parameters.search)), read.intent.parameters); }, async readSeasons(read) { return page(matches({ name: '秋' }, read.intent.parameters.search) ? [{ id: REF.season, name: '秋' }] : [], read.intent.parameters); }, async readBarcodeSchemes(read) { return page(matches(scheme, read.intent.parameters.search) ? [clone(scheme)] : [], read.intent.parameters); }, async readBarcodeScheme(read) { return read.intent.parameters.schemeId === REF.scheme ? clone(scheme) : null; } } } }));
        app.register(createCatalogueSettingsReadHttpPlugin({ authenticate, exactReadback: !!(options.colorWrite || options.fitWrite || categoryWrite), dependencies: { authorization: { async authorize(input, intent, signal) { readable(input, signal); return intent.kind === 'categories' ? { kind: 'categories', operation: 'tree', productCounts: 'NONE' } : { kind: intent.kind, operation: 'list' }; } }, reader: { async readById(read, target) {
                        readable(read.actor, read.signal);
                        const source = target.kind === 'colors' ? state.colors : state.fits;
                        const row = source.get(target.id);
                        if (!row || row.deletedAt !== null)
                            return { item: null };
                        const { id, code, name, enabled, version } = row;
                        return { item: { id, code, name, enabled, version } };
                    }, async readCategories() { const rows = categories(); return { total: rows.length, items: rows.map(({ id, parentId, name, displayOrder, version }) => ({ id, parentId, name, displayOrder, version, code: null, productCount: null, childCount: rows.filter(row => row.parentId === id).length })) }; }, async readColors(read) { return page([...state.colors.values()].filter(row => row.deletedAt === null && matches(row, read.intent.parameters.search)).map(({ id, code, name, enabled, version }) => ({ id, code, name, enabled, version })), read.intent.parameters); }, async readFits(read) { return page([...state.fits.values()].filter(row => row.deletedAt === null && matches(row, read.intent.parameters.search)).map(({ id, code, name, enabled, version }) => ({ id, code, name, enabled, version })), read.intent.parameters); } } } }));
        app.register(createProductManagementQueryHttpPlugin({ authenticate, dependencies: { authorization: { async authorize(input, _intent, signal) { readable(input, signal); return { kind: 'all', totalStock: 'unavailable' }; } }, reader: { async readList(read) { const { parameters: q } = read, items = [...clone(state.products).values()].filter(({ product: p }) => p.deletedAt === null && (!q.filter.productIds.length || q.filter.productIds.includes(p.id)) && (!q.filter.categoryIds.length || q.filter.categoryIds.includes(p.categoryId)) && (!q.filter.years.length || q.filter.years.includes(String(p.year))) && (!q.filter.seasonIds.length || p.seasonIds?.some(id => q.filter.seasonIds.includes(id))) && (!q.filter.supplierIds.length || q.filter.supplierIds.includes(p.supplierId)) && (!q.filter.fitIds.length || state.products.get(p.id).skus.some(sku => q.filter.fitIds.includes(sku.fitId))) && !q.filter.thicknesses.length && !q.filter.shapeCodes.length).map(({ product: p, skus }) => ({ id: p.id, code: p.productCode, name: p.name, categoryLabel: categoryLabel(p), year: p.year, seasonLabel: p.seasonIds === null ? null : p.seasonIds.length ? '秋' : null, supplierLabel: 'SYNTHETIC 供应商', fits: [...new Set(skus.map(sku => sku.fitId))].map(id => ({ id, label: state.fits.get(id).name })), thickness: p.thickness, retailPrice: p.prices.retail_price, totalStock: null })); return { page: q.page, pageSize: q.pageSize, exactTotal: items.length, items: items.slice((q.page - 1) * q.pageSize, q.page * q.pageSize) }; }, async readCandidates(read) { const q = read.parameters; requireDomain(q.kind === 'product', 'INVALID_PRODUCT_MANAGEMENT_QUERY', 'Only finite product candidate exercised'); const items = [...state.products.values()].filter(({ product: p }) => matches({ name: p.name, code: p.productCode }, q.search)).map(({ product: p }) => ({ id: p.id, label: p.productCode + ' · ' + p.name, code: p.productCode, name: p.name })); return { page: q.page, pageSize: 20, exactTotal: items.length, items: items.slice((q.page - 1) * 20, q.page * 20) }; } } } }));
        if (stage)
            app.register(createProductMediaHttpPlugin({ authenticate, provider: media, imageStage: stage, capacityAdmission: capacity }));
        await app.ready();
        assert.equal(app.server.listening, false);
        const frontendRoutes = { ...(stock || composition?.stockReader ? { productStockOverview: true } : {}), inventory: false, sales: false, transfers: false, products: true, productFullPage: true, productCategories: true, barcodeSchemes: true, productSettings: { colors: true, fits: true, groups: true, seasons: true, initialTab: 'colors' }, maintenance: { ...(options.productWrite ? { products: true } : {}), ...(options.colorWrite ? { colors: true } : {}), ...(options.fitWrite ? { fits: true } : {}), ...(categoryWrite ? { categories: true } : {}) }, ...(stage ? { productMediaReady: true } : {}) };
        const fetch = async (input, init = {}) => { alive(); const url = new URL(String(input)); assert.equal(url.origin, origin); assert.ok(url.pathname.startsWith('/api/')); assert.equal(url.search, ''); assert.equal(url.hash, ''); assert.ok(['same-origin', 'include'].includes(init.credentials), 'Explicit same-origin synthetic browser session required'); if (init.signal?.aborted)
            throw new DOMException('Aborted', 'AbortError'); const method = init.method ?? 'GET', headers = Object.fromEntries(new Headers(init.headers)); headers.cookie = 'synthetic-entry=0053'; headers.origin = origin; let payload = init.body; if (payload instanceof Blob)
            payload = Buffer.from(await payload.arrayBuffer()); assert.ok(payload === undefined || typeof payload === 'string' || Buffer.isBuffer(payload)); const response = await app.inject({ method, url: url.pathname.slice(4), headers, payload }); calls.push({ method, path: url.pathname.slice(4), status: response.statusCode }); if (init.signal?.aborted)
            throw new DOMException('Aborted', 'AbortError'); if (lostPath === url.pathname.slice(4)) {
            lostPath = null;
            throw new TypeError('SYNTHETIC_RESPONSE_LOST_AFTER_SERVICE');
        } return new Response(response.rawPayload, { status: response.statusCode, headers: response.headers }); };
        return { syntheticOnly: true, scope: 'ORIGINAL_SERVICES_PLUGINS_TRANSACTIONAL_MEMORY_AND_OPTIONAL_REAL_PRIVATE_STAGE_NOT_PRODUCTION_AUTH_PG_OR_CAPACITY', http: { origin, basePath: '/api', fetch }, frontendRoutes, app, service, catalogueService, group: clone(group), actor: clone(actor), ...(stock ? { setSyntheticStockScene: scene => stock.setScene(scene), setSyntheticInventoryAccess: ({ allowed, warehouseIds = inventoryWarehouseIds }) => { assert.equal(typeof allowed, 'boolean'); assert.ok(Array.isArray(warehouseIds) && new Set(warehouseIds).size === warehouseIds.length && warehouseIds.every(id => SYNTHETIC_STOCK_WAREHOUSES.some(w => w.id === id))); inventoryAllowed = allowed; inventoryWarehouseIds = [...warehouseIds]; }, faultSyntheticStock: value => stock.setFault(value), syntheticStockSnapshot: () => stock.snapshot() } : {}), snapshot: () => ({ state: clone(state), events: [...events], calls: clone(calls), admissions, inFlight }), loseNextResponse: path => { assert.equal(lostPath, null); assert.ok(['/products/v2/commands', '/catalogue/colors/commands', '/catalogue/categories/commands', '/products/media/uploads'].includes(path)); lostPath = path; }, faultCompletion: value => { assert.equal(typeof value, 'boolean'); failComplete = value; }, setIdentity: next => { assert.ok(next.enabled === undefined || typeof next.enabled === 'boolean'); assert.ok(next.role === undefined || ['ADMIN', 'WAREHOUSE', 'SALESPERSON'].includes(next.role)); if (next.enabled !== undefined)
                enabled = next.enabled; if (next.role !== undefined)
                role = next.role; }, async close() { if (closed)
                return; await app.close(); closed = true; assert.equal(inFlight, 0); if (temporary)
                await rm(temporary, { recursive: true, force: true }); } };
    }
    catch (error) {
        if (app)
            await app.close();
        if (temporary)
            await rm(temporary, { recursive: true, force: true });
        throw error;
    }
}

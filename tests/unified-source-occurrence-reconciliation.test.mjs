import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { readSourceOccurrenceEvidence, reconcileSourceOccurrenceEvidence } from '../packages/application/src/unified-import-source-reconciliation.ts';
import { createSyntheticPackage, repinSyntheticPackage } from './fixtures/unified-import/synthetic-package.ts';
import { sha256, validateUnifiedPackage, registryTargetId } from '../packages/application/src/unified-import-contract.ts';
import { requestHash } from '../packages/application/src/request-hash.ts';
import { readExplicitZeroApproval, compileExplicitZeroRecords } from '../packages/application/src/unified-explicit-zero-approval.ts';
import { streamPreflight } from '../tools/unified-import/stream-preflight.mjs';
function fixture() { const p = createSyntheticPackage(), header = p.records.sales_header[0]; header.zero_amount_archive = { profile: 'ZERO_AMOUNT_SOURCE_ARCHIVE_V1', records: Array.from({ length: 22 }, (_, i) => ({ source_key: `original-zero:${i}`, amount: '0.00', source_refs: structuredClone(header.source_refs), original_values: { amount: '0', raw_note: null } })) }; const sku = p.records.sku[0], registry = p.registry.find(x => x.entity_type === 'SKU'); registry.aliases.push('original-sku:second'); sku.source_refs.push({ ...sku.source_refs[0], row: 200 }); repinSyntheticPackage(p); return p; }
// Synthetic independently declared census. Production must derive this from the
// original source, never regenerate it from target rows to conceal missing input.
function ledger(p) {
    const source_occurrences = [], mappings = [];
    for (const [table, rows] of Object.entries(p.records))
        for (const row of rows) {
            if (row.explicit_zero_evidence === undefined) {
                const s = { entity_type: table.toUpperCase(), source_key: row.source_key, source_parent_key: null, source_refs: structuredClone(row.source_refs), original_values: { synthetic_original_key: row.source_key } };
                source_occurrences.push(s);
                mappings.push({ entity_type: s.entity_type, source_key: s.source_key, source_parent_key: null, target_record_sha256: requestHash(row), target: { table, source_key: row.source_key, archive_source_key: null } });
            }
            for (const archive of row.zero_amount_archive?.records ?? []) {
                source_occurrences.push({ entity_type: 'SALES_SETTLEMENT', source_key: archive.source_key, source_parent_key: row.source_key, source_refs: structuredClone(archive.source_refs), original_values: structuredClone(archive.original_values) });
                mappings.push({ entity_type: 'SALES_SETTLEMENT', source_key: archive.source_key, source_parent_key: row.source_key, target_record_sha256: requestHash(row), target: { table, source_key: row.source_key, archive_source_key: archive.source_key } });
            }
        }
    const sku = p.records.sku[0];
    if (p.registry.find(x => x.entity_type === 'SKU').aliases.includes('original-sku:second')) {
        source_occurrences.push({ entity_type: 'SKU', source_key: 'original-sku:second', source_parent_key: null, source_refs: [structuredClone(sku.source_refs.at(-1))], original_values: { synthetic_original_key: 'original-sku:second' } });
        mappings.push({ entity_type: 'SKU', source_key: 'original-sku:second', source_parent_key: null, target_record_sha256: requestHash(sku), target: { table: 'sku', source_key: sku.source_key, archive_source_key: null } });
    }
    return { format_version: 'SOURCE_OCCURRENCE_LEDGER_V1', source_namespace: p.manifest.source_namespace, manifest_value_sha256: requestHash(p.manifest), source_occurrences, mappings };
}
function evidence(l) { const bytes = Buffer.from(JSON.stringify(l)); return readSourceOccurrenceEvidence({ bytes, trustedSha256: sha256(bytes) }); }
function context(p, extra = {}) { return { manifest: p.manifest, registry: p.registry, records: t => p.records[t] ?? [], ...extra }; }
function reconcile(p, l = ledger(p), extra = {}) { return reconcileSourceOccurrenceEvidence(evidence(l), context(p, extra)); }
test('original occurrence counts differ honestly from target counts, 22 sidecars remain separate from funds', () => { const p = fixture(), before = JSON.stringify(p), r = reconcile(p); assert.equal(JSON.stringify(p), before); assert.equal(r.tables.sku.original_source_occurrences, 2); assert.equal(r.tables.sku.standard_target_rows, 1); assert.equal(r.counts.many_to_one_targets, 1); assert.equal(r.counts.zero_amount_archive_occurrences, 22); assert.equal(r.zero_amount_archive.funds_action_count, 0); assert.equal(r.zero_amount_archive.settlement_state, 'NOT_INFERRED'); assert.equal(r.counts.funds_action_count, 16); assert.equal(r.tables.sales_settlement.original_source_occurrences, 38); assert.equal(r.tables.sales_settlement.standard_target_rows, 16); assert.equal(r.tables.sales_settlement.zero_amount_archive_occurrences, 22); assert.equal(Object.values(r.tables).reduce((n, x) => n + x.original_source_occurrences, 0), r.counts.original_source_occurrences); assert.equal(r.counts.original_source_occurrences, r.counts.standard_target_rows + 23); assert.equal(r.source_to_target.length, r.counts.original_source_occurrences); assert.equal(r.source_truth_verified, false); assert.ok(Object.isFrozen(r.source_to_target[0].source.original_values)); });
test('equal-content distinct zero occurrences retain distinct permanent keys and technical archive targets', () => { const r = reconcile(fixture()), rows = r.source_to_target.filter(x => x.target.archive_source_key !== null); assert.equal(rows.length, 22); assert.equal(new Set(rows.map(x => x.target_id)).size, 22); assert.equal(new Set(rows.map(x => JSON.stringify(x.source.original_values))).size, 1); assert.ok(rows.every(x => x.source.source_parent_key === 'sales_header:01')); });
for (const [name, change, pattern] of [
    ['missing mapping', l => l.mappings.pop(), /MAPPING_COVERAGE/],
    ['duplicate original', l => l.source_occurrences.push(l.source_occurrences[0]), /DUPLICATE_OCCURRENCE/],
    ['duplicate mapping', l => l.mappings.push(l.mappings[0]), /MAPPING_COVERAGE/],
    ['missing original', l => l.source_occurrences.pop(), /MAPPING_COVERAGE/],
    ['invented target', l => l.mappings[0].target.source_key = 'not-present', /TARGET_UNCOVERED|TARGET_MISSING/],
    ['wrong source locator', l => l.source_occurrences[0].source_refs[0].row = 99999, /SOURCE_REF_MISMATCH/],
    ['unbound source hash', l => l.source_occurrences[0].source_refs[0].file_sha256 = 'f'.repeat(64), /SOURCE_REF_MISMATCH/],
    ['zero archive changed original', l => l.source_occurrences.find(x => x.source_parent_key !== null).original_values.amount = 'missing', /ARCHIVE_IDENTITY_MISMATCH/],
    ['zero archive wrong parent', l => { const s = l.source_occurrences.find(x => x.source_parent_key !== null), m = l.mappings.find(x => x.source_key === s.source_key); s.source_parent_key = 'wrong'; m.source_parent_key = 'wrong'; }, /ARCHIVE_IDENTITY_MISMATCH/],
])
    test(name + ' fails closed', () => { const p = fixture(), l = ledger(p); change(l); assert.throws(() => reconcile(p, l), pattern); });
test('trusted evidence resists changed bytes, forged capabilities and another manifest', () => { const p = fixture(), l = ledger(p), bytes = Buffer.from(JSON.stringify(l)), e = readSourceOccurrenceEvidence({ bytes, trustedSha256: sha256(bytes) }); bytes.fill(0); assert.equal(reconcileSourceOccurrenceEvidence(e, context(p)).counts.zero_amount_archive_occurrences, 22); assert.throws(() => readSourceOccurrenceEvidence({ bytes, trustedSha256: 'f'.repeat(64) }), /EVIDENCE_HASH/); assert.throws(() => reconcileSourceOccurrenceEvidence(structuredClone(e), context(p)), /EVIDENCE_UNVERIFIED/); p.manifest.source_namespace = 'other'; assert.throws(() => reconcileSourceOccurrenceEvidence(e, context(p)), /PACKAGE_MISMATCH/); });
test('settlement identity cannot be reassigned through aliases or collapsed', () => { const p = fixture(), l = ledger(p), s = l.source_occurrences.find(x => x.entity_type === 'SALES_SETTLEMENT' && x.source_parent_key === null), m = l.mappings.find(x => x.entity_type === s.entity_type && x.source_key === s.source_key && x.source_parent_key === null), registry = p.registry.find(x => x.entity_type === s.entity_type && x.canonical_source_key === s.source_key); registry.aliases.push('new-settlement'); s.source_key = 'new-settlement'; m.source_key = 'new-settlement'; repinSyntheticPackage(p); l.manifest_value_sha256 = requestHash(p.manifest); assert.throws(() => reconcile(p, l), /DOCUMENT_IDENTITY_CHANGED/); const q = fixture(), ll = ledger(q), first = ll.mappings.find(x => x.entity_type === 'SALES_SETTLEMENT' && x.source_parent_key === null), second = ll.mappings.find(x => x.entity_type === 'SALES_SETTLEMENT' && x.source_parent_key === null && x.source_key !== first.source_key); second.target = structuredClone(first.target); assert.throws(() => reconcile(q, ll), /DOCUMENT_COLLAPSE/); });
test('199 unclassified historical hall relationships remain unknown without approved derivation evidence', () => { const p = fixture(), template = p.records.sales_header[0]; delete template.zero_amount_archive; template.fields.hall_id = null; const entry = p.registry.find(x => x.entity_type === 'SALES_HEADER'); for (let i = 2; i <= 199; i++) {
    const row = structuredClone(template);
    row.source_key = `history:${i}`;
    row.fields.id = registryTargetId(p.manifest.source_namespace, 'SALES_HEADER', row.source_key);
    p.records.sales_header.push(row);
    p.registry.push({ ...structuredClone(entry), canonical_source_key: row.source_key, target_id: row.fields.id });
} repinSyntheticPackage(p); const r = reconcile(p); assert.equal(r.counts.historical_hall_relations, 199); assert.ok(r.historical_hall_relations.every(x => x.selected_hall_id === null)); assert.ok(r.historical_hall_relations.every(x => x.warehouse_current_hall_id !== null)); assert.equal(p.records.sales_header[0].fields.hall_id, null); });
function approvedFixture() { const p = fixture(), old = p.records.inventory_baseline[0], f = { format_version: 'EXPLICIT_ZERO_APPROVAL_V1', source_namespace: p.manifest.source_namespace, inventory_file_sha256: p.manifest.inventory_source.source_file_sha256, cutoff_at: p.manifest.inventory_source.cutoff_at, source_key: old.source_key, warehouse_id: old.fields.warehouse_id, sku_id: old.fields.sku_id, quantity: '0', decision: 'CONFIRMED_ABSENT_IS_ZERO' }, bytes = Buffer.from(JSON.stringify(f) + '\n'), a = readExplicitZeroApproval({ bytes, trustedSha256: sha256(bytes), sourceNamespace: f.source_namespace, inventoryFileSha256: f.inventory_file_sha256, cutoffAt: f.cutoff_at }); p.manifest.source_files.push({ relative_path: 'zero-approval.jsonl', bytes: bytes.length, sha256: sha256(bytes) }); p.records.inventory_baseline[0] = compileExplicitZeroRecords(a, new Set([f.warehouse_id]), new Set([f.sku_id]), new Set())[0]; repinSyntheticPackage(p); return { p, a }; }
test('approved absence-zero is a separate target, pinned to inventory hash/cutoff/key and approval line, never a fake source row', () => { const { p, a } = approvedFixture(), r = reconcile(p, ledger(p), { explicitZeroApproval: a }); assert.equal(r.counts.approved_absence_zero_targets, 1); assert.equal(r.counts.listed_inventory_zero_targets, 1); assert.equal(r.tables.inventory_baseline.original_source_occurrences, 1); assert.equal(r.tables.inventory_baseline.standard_target_rows, 2); assert.equal(r.approved_explicit_zeros[0].inventory_file_sha256, p.manifest.inventory_source.source_file_sha256); assert.equal(r.approved_explicit_zeros[0].locator_role, 'APPROVAL_JSONL_LINE_NOT_INVENTORY_SOURCE_ROW'); assert.equal(r.approved_explicit_zeros[0].approval_jsonl_line, 1); assert.equal(r.source_to_target.filter(x => x.target.table === 'inventory_baseline').length, 1); assert.throws(() => reconcile(p), /ZERO_APPROVAL/); assert.throws(() => reconcile(p, ledger(p), { explicitZeroApproval: structuredClone(a) }), /ZERO_APPROVAL/); });
test('approved zero cannot be double-counted as a source or silently omit approved keys', () => { const { p, a } = approvedFixture(), l = ledger(p), row = p.records.inventory_baseline[0]; l.source_occurrences.push({ entity_type: 'INVENTORY_BASELINE', source_key: row.source_key, source_parent_key: null, source_refs: row.source_refs, original_values: { quantity: '0' } }); l.mappings.push({ entity_type: 'INVENTORY_BASELINE', source_key: row.source_key, source_parent_key: null, target_record_sha256: requestHash(row), target: { table: 'inventory_baseline', source_key: row.source_key, archive_source_key: null } }); assert.throws(() => reconcile(p, l, { explicitZeroApproval: a }), /ZERO_FABRICATED_SOURCE/); p.records.inventory_baseline.shift(); repinSyntheticPackage(p); assert.throws(() => reconcile(p, ledger(p), { explicitZeroApproval: a }), /ZERO_APPROVAL_COVERAGE/); });
async function both(p, l = ledger(p), extra = {}) { const e = evidence(l), ordinary = validateUnifiedPackage(p, { allowSynthetic: true, sourceOccurrenceEvidence: e, ...extra }); const root = await mkdtemp(join(tmpdir(), 'source-occurrences-')); try {
    const input = join(root, 'input'), report = join(root, 'report');
    await mkdir(input);
    for (const [name, bytes] of Object.entries(p.artifacts)) {
        await mkdir(dirname(join(input, name)), { recursive: true });
        await writeFile(join(input, name), bytes);
    }
    const bytes = Buffer.from(JSON.stringify(p.manifest));
    await writeFile(join(input, 'manifest.json'), bytes);
    const stream = await streamPreflight(input, report, { expectedManifestSha256: sha256(bytes), allowSynthetic: true, sourceOccurrenceEvidence: e, ...extra });
    const reportBytes = await readFile(join(report, 'source-occurrence-reconciliation.json')).catch(() => null);
    return { ordinary, stream, report: reportBytes ? JSON.parse(reportBytes) : null, issues: await readFile(join(report, 'issues.jsonl'), 'utf8') };
}
finally {
    await rm(root, { recursive: true, force: true });
} }
test('ordinary and stream standard-table preflights bind identical source occurrence evidence without changing legacy format', async () => { const p = fixture(), r = await both(p); assert.equal(r.ordinary.valid, true, JSON.stringify(r.ordinary.issues)); assert.equal(r.stream.checks_passed, true, r.issues); assert.equal(r.ordinary.source_occurrence_reconciliation.counts.zero_amount_archive_occurrences, 22); assert.deepEqual(r.report, r.ordinary.source_occurrence_reconciliation); assert.equal(r.stream.source_occurrence_reconciliation.evidence_sha256, r.report.evidence_sha256); assert.equal(validateUnifiedPackage(p, { allowSynthetic: true }).valid, true); });
test('validly pinned ledger with wrong mapping rejects both full preflight paths', async () => { const p = fixture(), l = ledger(p); l.mappings[0].target.source_key = 'not-present'; const r = await both(p, l); assert.equal(r.ordinary.valid, false); assert.equal(r.stream.checks_passed, false); assert.ok(r.ordinary.issues.some(x => x.code.startsWith('SOURCE_RECONCILIATION_'))); assert.match(r.issues, /SOURCE_RECONCILIATION_/); });
test('ordinary and stream count approved absent zeros separately from original inventory observations', async () => { const { p, a } = approvedFixture(), r = await both(p, ledger(p), { explicitZeroApproval: a }); assert.equal(r.ordinary.valid, true, JSON.stringify(r.ordinary.issues)); assert.equal(r.stream.checks_passed, true, r.issues); assert.deepEqual(r.report.counts, r.ordinary.source_occurrence_reconciliation.counts); assert.equal(r.report.counts.approved_absence_zero_targets, 1); });
test('individually pinned target records reject altered facts even if a caller supplies an unchanged manifest', () => { const p = fixture(), l = ledger(p); p.records.sku[0].fields.sku_code = 'tampered'; assert.throws(() => reconcile(p, l), /TARGET_RECORD_MISMATCH/); });
import { buildHistoricalSalesHallEvidence } from '../packages/application/src/unified-historical-sales-hall-evidence.ts';
test('historical hall reconciliation retains original, derived, difference and pending-review classifications without overwriting facts', () => { const p = fixture(), row = p.records.sales_header[0], warehouse = p.records.warehouse[0]; const different = '00000000-0000-4000-8000-000000000099'; for (const [original, observed, basis, difference, review] of [[warehouse.fields.hall_id, warehouse.fields.hall_id, 'ORIGINAL', false, false], [warehouse.fields.hall_id, different, 'ORIGINAL', true, true], [null, warehouse.fields.hall_id, 'MIGRATION_DERIVED', false, false], [null, null, 'PENDING_REVIEW', false, true]]) {
    row.historical_hall_evidence = buildHistoricalSalesHallEvidence({ originalHallId: original, warehouseId: warehouse.fields.id, warehouseHallId: observed, warehouseVersion: observed === null ? null : warehouse.fields.version, capturedAt: observed === null ? null : '2026-11-05T00:00:00Z' });
    row.fields.hall_id = row.historical_hall_evidence.selected_hall_id;
    repinSyntheticPackage(p);
    const before = JSON.stringify(row), r = reconcile(p), relation = r.historical_hall_relations[0];
    assert.equal(relation.historical_hall_evidence.basis, basis);
    assert.equal(relation.historical_hall_evidence.has_difference, difference);
    assert.equal(relation.historical_hall_evidence.review_required, review);
    assert.equal(relation.selected_hall_id, row.fields.hall_id);
    assert.equal(r.counts.historical_hall_differences, Number(difference));
    assert.equal(r.counts.historical_hall_review_required, Number(review));
    assert.equal(JSON.stringify(row), before);
} });
import { readSourceOccurrenceCliEvidence } from '../tools/unified-import/source-reconciliation-cli-input.mjs';
import { spawnSync } from 'node:child_process';
test('offline CLI accepts only independently pinned, external occurrence evidence and prints counts rather than raw originals', async () => { const p = fixture(), root = await mkdtemp(join(tmpdir(), 'source-occurrence-cli-')); try {
    const input = join(root, 'input');
    await mkdir(input);
    for (const [name, bytes] of Object.entries(p.artifacts)) {
        await mkdir(dirname(join(input, name)), { recursive: true });
        await writeFile(join(input, name), bytes);
    }
    const manifest = Buffer.from(JSON.stringify(p.manifest));
    await writeFile(join(input, 'manifest.json'), manifest);
    const bytes = Buffer.from(JSON.stringify(ledger(p))), path = join(root, 'original-occurrences.json');
    await writeFile(path, bytes);
    const args = ['tools/unified-import/cli.mjs', 'stream-preflight', '--package', input, '--report', join(root, 'report'), '--manifest-sha256', sha256(manifest), '--allow-synthetic', '--source-occurrence-evidence', path, '--source-occurrence-evidence-sha256', sha256(bytes)];
    const run = spawnSync(process.execPath, args, { encoding: 'utf8' });
    assert.equal(run.status, 0, run.stdout + run.stderr);
    const result = JSON.parse(run.stdout);
    assert.equal(result.source_occurrence_reconciliation.counts.zero_amount_archive_occurrences, 22);
    assert.equal(run.stdout.includes('original-zero:0'), false);
    assert.equal(result.business_database_writes, false);
    assert.equal(result.import_eligible, false);
    const copied = join(input, 'occurrences.json');
    await writeFile(copied, bytes);
    await assert.rejects(() => readSourceOccurrenceCliEvidence(input, p.manifest, copied, sha256(bytes)), /OUTSIDE_PACKAGE_REQUIRED/);
    await assert.rejects(() => readSourceOccurrenceCliEvidence(input, p.manifest, path, 'f'.repeat(64)), /EVIDENCE_HASH/);
    const incomplete = spawnSync(process.execPath, args.filter((_, i) => i < args.length - 2), { encoding: 'utf8' });
    assert.notEqual(incomplete.status, 0);
}
finally {
    await rm(root, { recursive: true, force: true });
} });
import { TABLE_SCHEMAS } from '../packages/application/src/unified-import-contract.ts';
test('CLEANED records resolve existing registry targets without generating IDs or mutating source rows', async () => { const p = createSyntheticPackage(); p.manifest.stage = 'CLEANED'; for (const [table, rows] of Object.entries(p.records))
    for (const row of rows)
        for (const [key, rule] of Object.entries(TABLE_SCHEMAS[table]))
            if (rule.generated)
                delete row.fields[key]; repinSyntheticPackage(p); const before = JSON.stringify(p.records), r = await both(p); assert.equal(r.ordinary.valid, true, JSON.stringify(r.ordinary.issues)); assert.equal(r.stream.checks_passed, true, r.issues); assert.deepEqual(r.report, r.ordinary.source_occurrence_reconciliation); const sku = r.report.source_to_target.find(x => x.target.table === 'sku'); assert.equal(sku.target_id, p.registry.find(x => x.entity_type === 'SKU').target_id); assert.equal(JSON.stringify(p.records), before); assert.equal(Object.hasOwn(p.records.sku[0].fields, 'id'), false); });
import { HISTORICAL_SALES_HALL_V2_SOURCE_SCHEMA_DECLARATIONS_SHA256 } from '../packages/application/src/unified-import-contract.ts';
import { readHistoricalSalesHallApproval, parseHistoricalSalesHallEvidence } from '../packages/application/src/unified-historical-sales-hall-evidence.ts';
function initializationFixture() {
    const p = createSyntheticPackage(), hash = p.manifest.source_files[0].sha256, warehouses = new Map(p.records.warehouse.map(w => [w.fields.id, w]));
    const captures = [], bridges = [], records = [];
    for (const row of p.records.staff)
        row.fields.departure_date = null;
    for (const row of p.records.sales_header) {
        if (row.fields.stock_basis !== 'CUTOFF_HISTORY')
            continue;
        const w = warehouses.get(row.fields.warehouse_id), key = w.source_key;
        let bridge = bridges.find(b => b.target_warehouse_id === w.fields.id);
        if (!bridge) {
            const capture = { capture_evidence_sha256: hash, source_namespace: 'synthetic:legacy-capture', warehouse_source_key: 'OLD:' + key, runtime_warehouse_id: w.fields.id, source_native_version: 0, effective_version: 0, runtime_hall_ids: [w.fields.hall_id], captured_at: '2026-11-05T03:00:00Z', transaction_snapshot: '123:125:124', relation_basis: 'SYNTHETIC_SOURCE_OBSERVATION' };
            captures.push(capture);
            bridge = { evidence_sha256: hash, record_key: 'bridge:' + key, entity_type: 'WAREHOUSE', source_namespace: capture.source_namespace, warehouse_source_key: capture.warehouse_source_key, runtime_warehouse_id: capture.runtime_warehouse_id, target_namespace: p.manifest.source_namespace, target_warehouse_id: w.fields.id, source_capture_sha256: hash, hall_links: [{ runtime_hall_id: w.fields.hall_id, target_hall_id: w.fields.hall_id }], source_refs: w.source_refs, scope: 'FIXED_CAPTURE_SCOPE_ONLY' };
            bridges.push(bridge);
        }
        const source_capture = captures.find(c => c.runtime_warehouse_id === w.fields.id);
        row.historical_hall_evidence = { format_version: 'HISTORICAL_SALES_HALL_EVIDENCE_V2', basis: 'MIGRATION_DERIVED', original_hall_id: null, selected_hall_id: w.fields.hall_id, warehouse_id: w.fields.id, target_snapshot: { warehouse_id: w.fields.id, hall_id: w.fields.hall_id, version: w.fields.version, captured_at: null }, source_capture, identity_bridge: { evidence_sha256: hash, record_key: bridge.record_key }, resolution: null, has_difference: false, review_required: false };
        records.push({ source_key: row.source_key, target_id: row.fields.id, source_refs: row.source_refs, evidence: row.historical_hall_evidence, target_initialization: { warehouse_source_key: key } });
    }
    const bundle = { format_version: 'HISTORICAL_SALES_HALL_APPROVAL_V2', source_namespace: p.manifest.source_namespace, evidence_sha256: hash, source_captures: captures, identity_bridges: bridges, resolutions: [], records };
    p.manifest.schema_contract.source_declarations_sha256 = HISTORICAL_SALES_HALL_V2_SOURCE_SCHEMA_DECLARATIONS_SHA256;
    repinSyntheticPackage(p);
    const approve = b => { const bytes = Buffer.from(JSON.stringify(b)); return readHistoricalSalesHallApproval({ bytes, trustedSha256: sha256(bytes), sourceNamespace: p.manifest.source_namespace, sourceHashes: new Set(p.manifest.source_files.map(f => f.sha256)) }); };
    return { p, bundle, approve };
}
test('source reconciliation preserves authenticated null initialization input and original record hashes, requiring exact MASTER binding', () => {
    const { p, bundle, approve } = initializationFixture(), approval = approve(bundle), before = JSON.stringify(p.records), result = reconcile(p, ledger(p), { historicalSalesHallApproval: approval });
    const relation = result.historical_hall_relations.find(r => r.historical_hall_evidence?.format_version === 'HISTORICAL_SALES_HALL_EVIDENCE_V2');
    assert.equal(relation.historical_hall_evidence.target_snapshot.captured_at, null);
    assert.equal(relation.historical_hall_evidence.source_capture.effective_version, 0);
    assert.equal(JSON.stringify(p.records), before);
    assert.throws(() => parseHistoricalSalesHallEvidence(relation.historical_hall_evidence), /TARGET_SNAPSHOT/);
    assert.throws(() => reconcile(p), /APPROVAL_REQUIRED/);
    const wrong = structuredClone(bundle);
    wrong.records[0].target_initialization.warehouse_source_key = wrong.records[0].evidence.source_capture.warehouse_source_key;
    assert.throws(() => reconcile(p, ledger(p), { historicalSalesHallApproval: approve(wrong) }), /INITIALIZATION_MASTER_REQUIRED/);
    const w = p.records.warehouse.find(w => w.fields.id === bundle.records[0].evidence.warehouse_id), version = w.fields.version;
    delete w.fields.version;
    repinSyntheticPackage(p);
    assert.throws(() => reconcile(p, ledger(p), { historicalSalesHallApproval: approval }), /INITIALIZATION_MASTER_REQUIRED/);
    w.fields.version = version + 1;
    repinSyntheticPackage(p);
    assert.throws(() => reconcile(p, ledger(p), { historicalSalesHallApproval: approval }), /INITIALIZATION_MASTER_REQUIRED/);
});
test('stream initialization plus source ledger authenticates MASTER canonical key', async () => {
    const { p, bundle, approve } = initializationFixture(), approval = approve(bundle), run = await both(p, ledger(p), { historicalSalesHallApproval: approval });
    assert.equal(run.stream.checks_passed, true, run.issues);
    assert.equal(run.report.historical_hall_relations[0].historical_hall_evidence.target_snapshot.captured_at, null);
    const wrong = structuredClone(bundle);
    wrong.records[0].target_initialization.warehouse_source_key = wrong.records[0].evidence.source_capture.warehouse_source_key;
    const rejected = await both(p, ledger(p), { historicalSalesHallApproval: approve(wrong) });
    assert.equal(rejected.stream.checks_passed, false);
    assert.match(rejected.issues, /INITIALIZATION_MASTER_REQUIRED/);
});

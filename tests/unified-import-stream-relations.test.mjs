import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { initializeRelationIndex, validateStreamRelations } from '../tools/unified-import/stream-relations.mjs';
function setup(rows) { const db = new DatabaseSync(':memory:'); initializeRelationIndex(db); let line = 0; for (const [entity, id, fields, refs = []] of rows)
    db.prepare('INSERT INTO facts(entity,id,source_key,file,line,fields,source_refs) VALUES(?,?,?,?,?,?,?)').run(entity, id, id, entity + '.jsonl', ++line, JSON.stringify(fields), JSON.stringify(refs)); return db; }
const sales = { business_type: 'SALE', status: 'APPROVED', order_discount: '0.00', gross_amount: '3.00', net_due: '3.00', warehouse_id: 'w', hall_id: 'h' };
const line = { sales_id: 'sale', line_no: 1, quantity: '2', deal_price: '1.00', line_amount: '2.00', allocated_discount: null, pricing_rule: null, discount_tenths: null, zero_confirmed: null, is_gift: false, is_current: true, sku_id: 'sku' };
test('disk-backed exact money and explicit stock-key checks report real file/row/field', async () => { const db = setup([['sales_header', 'sale', sales], ['sales_line', 'line', line], ['sales_settlement', 'settle', { sales_id: 'sale', line_no: 1, direction: 'RECEIVE', amount: '1.00' }]]); try {
    const issues = [];
    await validateStreamRelations(db, { stage: 'READY', inventorySourceSha256: 'a'.repeat(64), issue: async (...x) => issues.push(x) });
    assert(issues.some(x => x[0] === 'ECONOMIC_DIFFERENCE' && x[1] === 'sales_header.jsonl'));
    assert(issues.some(x => x[0] === 'SETTLEMENT_MISMATCH'));
    assert(issues.some(x => x[0] === 'BASELINE_KEY_COVERAGE_UNKNOWN' && x[1] === 'sales_line.jsonl' && x[2] === 2));
}
finally {
    db.close();
} });
import { createSyntheticPackage, repinSyntheticPackage } from './fixtures/unified-import/synthetic-package.ts';
import { validateUnifiedPackage } from '../packages/application/src/unified-import-contract.ts';
const relationCodes = new Set(['NATURAL_KEY_CONFLICT', 'SKU_DIMENSION_CONFLICT', 'COMPOSITE_KEY_CONFLICT', 'STOCK_DUPLICATE_KEY', 'DUPLICATE_LINE_POSITION', 'CATEGORY_TREE_CONFLICT', 'APPROVAL_STATE_CONFLICT', 'HALL_DEFAULT_WAREHOUSE_CONFLICT', 'STAFF_HALL_REQUIRED', 'BARCODE_MAIN_CONFLICT', 'SKU_SIZE_GROUP_CONFLICT', 'IMAGE_COLOR_CONFLICT', 'TRANSFER_WAREHOUSE_CONFLICT', 'DOCUMENT_LINES_REQUIRED', 'HEADER_NOT_FOUND', 'INVALID_TRANSFER_QUANTITY', 'CURRENT_EFFECTIVE_REQUIRED', 'BASELINE_KEY_COVERAGE_UNKNOWN', 'POSTING_NEGATION_OVERFLOW', 'INVALID_SALES_QUANTITY', 'ECONOMIC_DIFFERENCE', 'PRICING_FACT_CONFLICT', 'GIFT_PRICE_CONFLICT', 'INVALID_ORDER_DISCOUNT', 'INDEPENDENT_RETURN_DISCOUNT', 'DISCOUNT_ALLOCATION_MISMATCH', 'SETTLEMENT_MISMATCH', 'SALES_WAREHOUSE_HALL_CONFLICT', 'BARCODE_SCHEME_CONFIGURATION_MISMATCH']);
function allocated(p, wrong = false) { const base = p.records.sales_line[0]; p.records.sales_line = [3, 1, 2].map(n => ({ ...structuredClone(base), source_key: 'discount:' + n, fields: { ...base.fields, line_no: n, quantity: '1', deal_price: '1.00', line_amount: '1.00', allocated_discount: (wrong ? n === 3 : n < 3) ? '0.01' : '0.00' } })); Object.assign(p.records.sales_header[0].fields, { gross_amount: '3.00', net_due: '2.98', order_discount: '0.02' }); p.records.sales_settlement.forEach((r, i) => { r.fields.amount = i === 0 ? '2.98' : '0.00'; r.fields.direction = 'RECEIVE'; }); }
const cases = [
    ['largest remainder stable tie', p => allocated(p)], ['largest remainder wrong tie', p => allocated(p, true)], ['runtime negative SALE', p => { p.records.sales_header[0].fields.stock_basis = 'RUNTIME_LEDGER'; p.records.sales_line[0].fields.quantity = '-1'; }], ['history negative total zero discount', p => { const h = p.records.sales_header[0].fields, l = p.records.sales_line[0].fields; l.quantity = '-1'; l.deal_price = '1.00'; l.line_amount = '-1.00'; l.allocated_discount = '0.00'; h.gross_amount = '-1.00'; h.net_due = '-1.00'; h.order_discount = '0.00'; p.records.sales_settlement.forEach((r, i) => { r.fields.amount = i === 0 ? '1.00' : '0.00'; r.fields.direction = 'REFUND'; }); }],
    ['valid', () => { }], ['line amount', p => p.records.sales_line[0].fields.line_amount = '1.00'], ['header total', p => p.records.sales_header[0].fields.net_due = '99.00'], ['settlement', p => p.records.sales_settlement[0].fields.amount = '0.00'], ['negative sale', p => p.records.sales_line[0].fields.quantity = '-1'], ['negation overflow', p => p.records.sales_line[0].fields.quantity = '-9223372036854775808'], ['zero transfer', p => p.records.transfer_line[0].fields.quantity = '0'], ['same warehouse', p => p.records.transfer_header[0].fields.to_warehouse_id = p.records.transfer_header[0].fields.from_warehouse_id], ['missing lines', p => p.records.transfer_line = []], ['missing header', p => p.records.sales_header = []], ['stock absent', p => p.records.inventory_baseline = []], ['stock wrong source', p => p.records.inventory_baseline.forEach(r => r.source_refs = [])], ['duplicate stock', p => p.records.inventory_baseline.push(structuredClone(p.records.inventory_baseline[0]))], ['duplicate natural', p => p.records.color.push(structuredClone(p.records.color[0]))], ['duplicate main', p => p.records.sku_barcode.push(structuredClone(p.records.sku_barcode[0]))], ['missing group member', p => p.records.size_group_member = []], ['image role', p => p.records.product_image[0].fields.image_role = 'COLOR'], ['category self', p => p.records.product_category[0].fields.parent_id = p.records.product_category[0].fields.id], ['staff hall', p => { p.records.staff[0].fields.role = 'SALESPERSON'; p.records.staff[0].fields.hall_id = null; }], ['draft approval', p => { p.records.sales_header[0].fields.status = 'DRAFT'; p.records.sales_header[0].fields.approved_at = '2026-11-02T00:00:00Z'; }], ['pricing partial', p => p.records.sales_line[0].fields.pricing_rule = 'DISCOUNT'], ['gift nonzero', p => p.records.sales_line[0].fields.is_gift = true], ['inactive line', p => p.records.sales_line[0].fields.is_current = false], ['discount too large', p => p.records.sales_header[0].fields.order_discount = '100.00'], ['return discount', p => { p.records.sales_header[0].fields.business_type = 'RETURN'; p.records.sales_header[0].fields.order_discount = '1.00'; }], ['allocation wrong', p => p.records.sales_line[0].fields.allocated_discount = '0.01'], ['scheme altered', p => p.records.barcode_scheme[0].fields.name = 'changed'],
];
for (const [name, mutate] of cases)
    test('stream relations match existing validator: ' + name, async () => { const p = createSyntheticPackage(); mutate(p); repinSyntheticPackage(p); const expected = [...new Set(validateUnifiedPackage(p, { allowSynthetic: true }).issues.map(x => x.code).filter(x => relationCodes.has(x)))].sort(); const ids = new Map(p.registry.map(x => [x.entity_type.toLowerCase() + ':' + x.canonical_source_key, x.target_id])); const input = []; for (const [table, records] of Object.entries(p.records))
        for (const r of records)
            input.push([table, ids.get(table + ':' + r.source_key) ?? null, r.fields, r.source_refs]); const db = setup(input); try {
        const issues = [];
        await validateStreamRelations(db, { stage: p.manifest.stage, inventorySourceSha256: p.manifest.inventory_source.source_file_sha256, issue: async (...x) => issues.push(x) });
        assert.deepEqual([...new Set(issues.map(x => x[0]))].sort(), expected);
    }
    finally {
        db.close();
    } });
test('large unrelated document rows are excluded from reference lookup indexes', () => { const db = setup([]); try {
    for (const [name, entity, sql] of [['fact_transfer', 'transfer_line', "SELECT 1 FROM facts WHERE entity='transfer_line' AND json_extract(fields,'$.transfer_id')=? LIMIT 1"], ['fact_stock', 'inventory_baseline', "SELECT source_refs FROM facts WHERE entity='inventory_baseline' AND json_extract(fields,'$.warehouse_id')=? AND json_extract(fields,'$.sku_id')=?"], ['fact_size', 'size_group_member', "SELECT 1 FROM facts WHERE entity='size_group_member' AND json_extract(fields,'$.size_group_id')=? AND json_extract(fields,'$.size_id')=? LIMIT 1"], ['fact_product_color', 'sku', "SELECT 1 FROM facts WHERE entity='sku' AND json_extract(fields,'$.product_id')=? AND json_extract(fields,'$.color_id')=? LIMIT 1"]]) {
        assert(db.prepare('SELECT sql FROM sqlite_schema WHERE name=?').get(name).sql.includes("WHERE entity='" + entity + "'"));
        const params = Array.from({ length: (sql.match(/\?/g) || []).length }, () => 'test');
        assert(db.prepare('EXPLAIN QUERY PLAN ' + sql).all(...params).some(r => r.detail.includes(name)));
    }
}
finally {
    db.close();
} });

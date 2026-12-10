import test from 'node:test';
import assert from 'node:assert/strict';
import { entityId } from '../../../../packages/domain/src/values.ts';
import type { CurrentFormPage, CurrentFormProduct, CurrentFormSku, CurrentSalesReferenceItem } from '../../../../packages/application/src/current-form-ports.ts';
import { ReadContext } from '../loading/read-scope.ts';
import { createCurrentFormHttpReader } from './http-reader.ts';
import { HttpQueryError } from '../transport/http-query.ts';
import { SalesProposalSession, salesProposalBelowMinimumLines, type SalesProposalReader } from './sales-proposal.ts';
import * as pricing from './sales-proposal.ts';
const uuid = (n: number) => `00000000-0000-4000-8000-${n.toString().padStart(12, '0')}`;
const hallId = entityId('hall', uuid(1));
const ref = (n: number, more = {}): CurrentSalesReferenceItem => ({ id: uuid(n), name: `TEST reference ${n}`, code: null, hallId: null, hallName: null, paymentMethodId: null, paymentMethodName: null, ...more });
const hall = ref(1, { hallId, hallName: 'TEST hall' }), otherHall = ref(2, { hallId: entityId('hall', uuid(2)), hallName: 'TEST hall 2' });
const product: CurrentFormProduct = { id: entityId('product', uuid(3)), code: 'TEST', name: 'TEST product', sizeGroupId: entityId('sizeGroup', uuid(8)), retailPrice: '10.05', minimumPriceAvailability: 'UNAVAILABLE' };
const sku: CurrentFormSku = { id: entityId('sku', uuid(4)), skuCode: 'TEST-SKU', productId: product.id, productCode: product.code, productName: product.name, colorId: entityId('color', uuid(5)), colorName: 'TEST red', fitId: entityId('fit', uuid(6)), fitName: 'TEST fit', sizeId: entityId('size', uuid(7)), sizeName: '165/S', sizeGroupId: entityId('sizeGroup', uuid(8)), barcodeAvailability: 'UNAVAILABLE' };
const page = <T>(items: readonly T[]): CurrentFormPage<T> => ({ page: 1, pageSize: 20, exactTotal: BigInt(items.length), items });
function setup(overrides: Partial<SalesProposalReader> = {}, retailPrice: string | null = product.retailPrice) {
    const context = new ReadContext({ accountId: uuid(99), sessionRevision: 'test', permissionRevision: 'test' });
    const scope = context.createScope('sales');
    const queries: unknown[] = [];
    const reader: SalesProposalReader = {
        async readSalesReferences(query) {
            queries.push(query);
            if (query.kind === 'hall')
                return page([hall, otherHall]);
            assert.equal(query.hallId, hallId);
            if (query.kind === 'warehouse')
                return page([ref(10, { hallId, hallName: 'TEST hall' })]);
            if (query.kind === 'paymentAccount') {
                assert.equal(query.paymentMethodId, uuid(12));
                return { ...page([ref(13, { paymentMethodId: entityId('paymentMethod', uuid(12)), paymentMethodName: 'TEST method' })]), recommendationAvailability: 'UNAVAILABLE' };
            }
            if (query.kind === 'paymentMethod')
                return page([ref(12)]);
            return page([ref(11)]);
        },
        async readProducts(query) { queries.push(query); assert.deepEqual(query.context, { kind: 'SALES', hallId }); return page([{ ...product, retailPrice }]); },
        async readProductSkus(query) { queries.push(query); assert.equal(query.productId, product.id); return page([sku]); }, ...overrides,
    };
    return { session: new SalesProposalSession(scope, reader), context, scope, queries };
}
async function fill(session: SalesProposalSession) {
    session.setHeader({ businessDate: '2026-10-21' });
    await session.openPicker('hall');
    await session.select(hall.id);
    await session.openPicker('salesperson');
    await session.select(uuid(11));
    await session.openPicker('customer');
    await session.select(uuid(11));
    await session.openPicker('warehouse');
    await session.select(uuid(10));
    await session.openPicker('product');
    await session.select(product.id);
    await session.select(sku.id);
    session.closePicker();
}
test('SALE proposal only reads explicit current picks; prices are never defaulted from retail and unknown facts retained', async () => {
    const { session, queries } = setup();
    assert.equal(queries.length, 0);
    await session.openPicker('customer');
    assert.equal(queries.length, 1);
    await fill(session);
    assert.equal(session.getSnapshot().draft.lines[0]!.dealPrice, '');
    assert.equal(session.validate(), null);
    session.updateLine(sku.id, { dealPrice: '2.35', quantity: '2' });
    const draft = session.validate()!;
    assert.ok(draft.lines[0]!.sku);
    assert.equal(draft.businessType, 'SALE');
    assert.equal(draft.lines[0]!.sku.barcodeAvailability, 'UNAVAILABLE');
    assert.equal(draft.lines[0]!.product.minimumPriceAvailability, 'UNAVAILABLE');
    assert.equal(session.getSnapshot().totals?.netDueMinor, '470');
    assert.equal('number' in draft, false);
    assert.equal('id' in draft, false);
    assert.ok(Object.isFrozen(draft));
});
test('hall changes keep customer, salesperson, lines and settlements while clearing mismatched warehouse', async () => {
    const { session } = setup();
    await fill(session);
    await session.openPicker('hall');
    assert.equal(await session.select(otherHall.id), true);
    assert.equal(session.getSnapshot().draft.hall?.id, otherHall.id);
    assert.equal(session.getSnapshot().draft.customer?.id, uuid(11));
    assert.equal(session.getSnapshot().draft.salesperson?.id, uuid(11));
    assert.equal(session.getSnapshot().draft.warehouse, null);
    assert.equal(session.getSnapshot().draft.lines.length, 1);
    assert.equal(session.reset(), false);
    assert.equal(session.reset(true), true);
    assert.equal(session.getSnapshot().draft.lines.length, 0);
});
test('domain discount uses exact half-up pennies, order discounts bounded by gross, totals invalidate on every edit', async () => {
    const { session } = setup();
    await fill(session);
    session.updateLine(sku.id, { pricingRule: 'DISCOUNT', discount: '5', quantity: '3' });
    assert.ok(session.validate());
    assert.equal(session.getSnapshot().totals?.grossMinor, '1509');
    session.setHeader({ orderDiscount: '0.09' });
    assert.equal(session.getSnapshot().totals, null);
    assert.ok(session.validate());
    assert.equal(session.getSnapshot().totals?.netDueMinor, '1500');
    session.setHeader({ orderDiscount: '15.10' });
    assert.equal(session.validate(), null);
    session.setHeader({ orderDiscount: '0' });
    for (const discount of ['10.1', '-1', '5.55', '']) {
        session.updateLine(sku.id, { discount });
        assert.equal(session.validate(), null);
    }
});
test('unknown reference price cannot become zero or a discount basis; ordinary zero needs confirmation, gifts explicit', async () => {
    const { session } = setup({}, null);
    await fill(session);
    session.updateLine(sku.id, { pricingRule: 'DISCOUNT', discount: '5' });
    assert.equal(session.validate(), null);
    session.updateLine(sku.id, { pricingRule: 'UNIT_PRICE', dealPrice: '0' });
    assert.equal(session.validate(), null);
    session.updateLine(sku.id, { zeroConfirmed: true });
    assert.ok(session.validate());
    session.updateLine(sku.id, { zeroConfirmed: false, isGift: true, dealPrice: '' });
    assert.ok(session.validate());
    assert.equal(session.getSnapshot().totals?.netDueMinor, '0');
    session.updateLine(sku.id, { isGift: false });
    assert.equal(session.validate(), null);
});
test('method→account lookup carries selected native method, settlement raw validation and signed balance exact', async () => {
    const { session, queries } = setup();
    await fill(session);
    session.updateLine(sku.id, { dealPrice: '10' });
    await session.openPicker('paymentMethod');
    await session.select(uuid(12));
    assert.equal((queries.at(-1) as {
        paymentMethodId: string;
    }).paymentMethodId, uuid(12));
    await session.select(uuid(13));
    const key = session.getSnapshot().draft.settlements[0]!.key;
    assert.equal(session.getSnapshot().draft.settlements[0]!.amount, '10.00');
    assert.ok(session.validate());
    session.updateSettlement(key, { amount: '' });
    assert.equal(session.validate(), null);
    session.updateSettlement(key, { amount: '10.00' });
    assert.ok(session.validate());
    assert.equal(session.getSnapshot().totals?.balanced, true);
    session.updateSettlement(key, { direction: 'REFUND' });
    assert.ok(session.validate());
    assert.equal(session.getSnapshot().totals?.settledMinor, '-1000');
    assert.equal(session.getSnapshot().totals?.balanced, false);
    session.updateSettlement(key, { amount: '1.001' });
    assert.equal(session.validate(), null);
    session.removeSettlement(key);
    assert.equal(session.getSnapshot().draft.settlements.length, 0);
});
test('zero/fractional/overflow quantities stay raw and invalid; negative SALE quantity is allowed; foreign IDs rejected', async () => {
    const { session } = setup();
    await fill(session);
    await session.openPicker('product');
    assert.equal(await session.select(uuid(500)), false);
    session.closePicker();
    session.updateLine(sku.id, { dealPrice: '10' });
    for (const quantity of ['0', '1.5', '9223372036854775808']) {
        session.updateLine(sku.id, { quantity });
        assert.equal(session.getSnapshot().draft.lines[0]!.quantity, quantity);
        assert.equal(session.validate(), null);
    }
    session.updateLine(sku.id, { quantity: '-1' });
    assert.ok(session.validate());
    assert.equal(session.getSnapshot().totals?.netDueMinor, '-1000');
    session.removeLine(sku.id);
    assert.equal(session.getSnapshot().draft.lines.length, 0);
});
test('new searches, reset and identity invalidate old readers even if abort is ignored', async () => {
    const pending: {
        signal: AbortSignal;
        resolve: (value: CurrentFormPage<CurrentSalesReferenceItem>) => void;
    }[] = [];
    const { session, context } = setup({ readSalesReferences: (_query, signal) => new Promise(resolve => pending.push({ signal, resolve })) });
    const first = session.openPicker('hall'), second = session.search('latest');
    assert.equal(pending[0]!.signal.aborted, true);
    pending[1]!.resolve(page([hall]));
    await second;
    pending[0]!.resolve(page([otherHall]));
    await first;
    assert.equal(session.getSnapshot().picker?.result?.items[0]!.id, hall.id);
    const third = session.search('reset');
    session.reset(true);
    pending[2]!.resolve(page([hall]));
    await third;
    assert.equal(session.getSnapshot().picker, null);
    const fourth = session.openPicker('hall');
    context.clear();
    pending[3]!.resolve(page([hall]));
    await fourth;
    assert.equal(session.getSnapshot().disposed, true);
    assert.equal(session.getSnapshot().picker, null);
});
test('failed lookup does not retry or discard raw input; explicit retry works and auth denial clears it', async () => {
    let calls = 0;
    const { session } = setup({ async readSalesReferences() { calls++; if (calls === 1)
            throw Error('secret'); if (calls === 3)
            throw new HttpQueryError('unauthenticated', 'UNAUTHENTICATED'); return page([hall]); } });
    session.setHeader({ note: 'retained' });
    await session.openPicker('hall');
    assert.equal(calls, 1);
    assert.equal(session.getSnapshot().draft.note, 'retained');
    assert.equal(session.getSnapshot().picker?.phase, 'error');
    await session.retry();
    assert.equal(calls, 2);
    await session.search('deny');
    assert.equal(session.getSnapshot().disposed, true);
    assert.equal(session.getSnapshot().draft.note, '');
});
test('current returns normalize positive magnitudes and reject zero, outgoing entry and exchange type', async () => {
    const { session } = setup();
    await fill(session);
    assert.equal(session.setBusinessType('RETURN'), true);
    assert.equal(session.setBusinessType('EXCHANGE'), false);
    session.updateLine(sku.id, { dealPrice: '10.00', quantity: '2' });
    assert.ok(session.validate());
    assert.equal(session.getSnapshot().draft.lines[0]?.quantity, '-2');
    assert.equal(session.getSnapshot().totals?.netDueMinor, '-2000');
    session.setHeader({ orderDiscount: '0.01' });
    assert.equal(session.validate(), null);
    session.setHeader({ orderDiscount: '0.00' });
    session.updateLine(sku.id, { quantity: '0' });
    assert.equal(session.validate(), null);
    session.updateLine(sku.id, { quantity: '2' });
    assert.ok(session.beginLineEdit(session.getSnapshot().draft.lines[0]!.key));
    session.updateLineEdit({ quantity: '3' });
    assert.equal(session.getSnapshot().lineEdit?.quantity, '-3');
    const out = session.getSnapshot().entries.OUT[0]!;
    session.updateEntry('OUT', { query: 'blocked' }, out.key);
    assert.equal(session.getSnapshot().entries.OUT[0]?.query, '');
});
test('same SKU rows have independent keys, signs and prices; ambiguous SKU edits never touch either row', async () => {
    const { session } = setup();
    await fill(session);
    await session.openPicker('product');
    await session.select(product.id);
    assert.equal(await session.select(sku.id), true);
    session.closePicker();
    const [first, second] = session.getSnapshot().draft.lines;
    assert.notEqual(first!.key, second!.key);
    assert.equal(session.updateLine(sku.id, { quantity: '99' }), false);
    assert.equal(session.removeLine(sku.id), false);
    session.updateLine(first!.key, { quantity: '-2', dealPrice: '10.00' });
    session.updateLine(second!.key, { quantity: '3', dealPrice: '8.00' });
    assert.ok(session.validate());
    assert.equal(session.getSnapshot().totals?.netDueMinor, '400');
    session.removeLine(first!.key);
    assert.equal(session.getSnapshot().draft.lines.length, 1);
    assert.equal(session.getSnapshot().draft.lines[0]!.key, second!.key);
    assert.equal(session.getSnapshot().draft.lines[0]!.dealPrice, '8.00');
    assert.ok(session.validate());
    assert.equal(session.getSnapshot().totals?.netDueMinor, '2400');
});
test('trusted current employee default is fresh-only/CAS and cannot refill after touch, clear, saved NULL or disposal', async () => {
    const h = setup(), employee = ref(15);
    const initial = h.session.getSnapshot().draft;
    assert.equal(h.session.applyDefaultSalesperson(employee, uuid(16), initial), false);
    h.session.setHeader({ note: 'keep user input' });
    assert.equal(h.session.applyDefaultSalesperson(employee, uuid(15), initial), false);
    assert.equal(h.session.applyDefaultSalesperson(employee, uuid(15), h.session.getSnapshot().draft), true);
    assert.equal(h.session.getSnapshot().draft.note, 'keep user input');
    assert.equal(h.session.getSnapshot().draft.salesperson?.id, uuid(15));
    h.session.clearSalesperson();
    assert.equal(h.session.applyDefaultSalesperson(employee, uuid(15), h.session.getSnapshot().draft), false);
    const touched = setup();
    touched.session.clearSalesperson();
    assert.equal(touched.session.applyDefaultSalesperson(employee, uuid(15), touched.session.getSnapshot().draft), false);
    const picked = setup();
    await picked.session.openPicker('hall');
    await picked.session.select(hall.id);
    await picked.session.openPicker('salesperson');
    picked.session.closePicker();
    assert.equal(picked.session.applyDefaultSalesperson(employee, uuid(15), picked.session.getSnapshot().draft), false);
    const old = setup();
    const value = setup();
    await fill(value.session);
    value.session.updateLine(sku.id, { dealPrice: '1.00' });
    assert.equal(old.session.initializeFromSaved({ ...value.session.getSnapshot().draft, salesperson: null }), true);
    assert.equal(old.session.applyDefaultSalesperson(employee, uuid(15), old.session.getSnapshot().draft), false);
    const gone = setup();
    gone.context.clear();
    assert.equal(gone.session.applyDefaultSalesperson(employee, uuid(15), gone.session.getSnapshot().draft), false);
});
test('both new SAVE proposal paths require salesperson while leaving original empty input visible', async () => {
    const h = setup();
    await fill(h.session);
    h.session.updateLine(sku.id, { dealPrice: '1.00' });
    h.session.clearSalesperson();
    assert.equal(h.session.validate(), null);
    assert.ok(h.session.getSnapshot().errors.includes('请选择在职营业员。'));
    assert.equal(h.session.saveProposal(null), null);
    assert.ok(h.session.getSnapshot().errors.includes('请选择在职营业员。'));
    assert.equal(h.session.getSnapshot().draft.salesperson, null);
});
test('atomic SAVE quotes exact displayed discounted prices for missing specifications in new and saved drafts', async () => {
    const { salesProposalMoney } = await import('./sales-proposal.ts');
    const sized = { ...product, sizeGroupId: sku.sizeGroupId, retailPrice: '100.00' }, missing = uuid(71);
    const overrides: Partial<SalesProposalReader> = {
        async readProducts() { return page([sized]); },
        async readSizeGroups() { return { page: 1, pageSize: 100, total: 1, items: [{ id: sku.sizeGroupId, name: 'TEST sizes', sizes: [{ id: sku.sizeId, name: sku.sizeName, displayOrder: 0 }, { id: missing, name: '170/M', displayOrder: 1 }] }] }; },
    };
    for (const existing of [false, true]) {
        let h = setup(overrides);
        await fill(h.session);
        h.session.updateLine(sku.id, { dealPrice: '12.34' });
        const originalKey = uuid(77);
        if (existing) {
            const seed = h.session.validate()!;
            h.context.clear();
            h = setup(overrides);
            assert.equal(h.session.initializeFromSaved({ ...seed, lines: seed.lines.map(row => ({ ...row, key: originalKey })) }), true);
        }
        else
            h.session.removeLine(sku.id);
        const session = h.session;
        const entryKey = session.getSnapshot().entries.OUT.at(-1)!.key;
        await session.openEntryPicker('OUT', 'product', entryKey);
        assert.equal(await session.select(product.id), true);
        for (const [kind, id] of [['color', sku.colorId], ['fit', sku.fitId], ['size', missing]] as const) {
            await session.openEntryPicker('OUT', 'sku', entryKey);
            assert.equal(session.selectSpec(kind, id), true, kind + ': ' + JSON.stringify(session.getSnapshot().picker) + ' ' + session.getSnapshot().notice);
        }
        session.updateEntry('OUT', { pricingRule: 'DISCOUNT', discount: '8', quantity: '2', dealPrice: 'raw-unrelated' }, entryKey);
        const before = session.getSnapshot(), display = salesProposalMoney({ ...before.draft, lines: session.pricingLines! });
        const proposal = session.saveProposal(existing ? uuid(78) : null, existing ? new Set([originalKey]) : new Set());
        assert.ok(proposal);
        const line = proposal.lines.at(-1)!;
        assert.ok('spec' in line);
        assert.equal(line.dealPrice, '80.00');
        assert.equal(line.discountTenths, 80);
        assert.equal(display?.grossMinor, existing ? '17234' : '16000');
        assert.equal(session.getSnapshot().entries, before.entries, 'serialization preserves raw specification input');
        if (existing)
            assert.equal(proposal.lines[0]!.existingLineId, originalKey);
        else {
            const { SalesCommandWorkspace } = await import('../sales/commands/controller.ts');
            const { createSalesCommandHttpClient } = await import('../sales/commands/http-client.ts');
            let calls = 0;
            const client = createSalesCommandHttpClient({ origin: 'https://synthetic.test', basePath: '/api', fetch: async (_url, init) => { calls++; const body = JSON.parse(init.body as string); assert.equal(body.proposal.lines[0].dealPrice, '80.00'); return Response.json({ error: { code: 'SALES_DISPLAYED_PRICE_CHANGED', message: 'quoted80 differs from locked96' } }, { status: 409 }); } });
            const owner = new SalesCommandWorkspace({ scope: h.scope, client, reader: { async readDetail() { throw Error('No read after rejection'); } }, newRequestKey: () => 'TEST.spec-quote', onAccessFailure() { throw Error('No access failure'); } });
            assert.equal(await owner.submitProposal(proposal), false);
            assert.equal(owner.getSnapshot().write.phase, 'rejected');
            assert.equal(calls, 1);
            assert.equal(session.getSnapshot().entries, before.entries, 'known price rejection preserves original screen input');
            assert.equal(owner.getSnapshot().write.command?.requestKey, 'TEST.spec-quote');
        }
        h.context.clear();
    }
});
test('SAVE discount quote uses integer pennies for large amounts, signed returns and confirmed zero without changing gift semantics', async () => {
    const h = setup({}, '90071992547409.93');
    await fill(h.session);
    h.session.updateLine(sku.id, { pricingRule: 'DISCOUNT', discount: '8' });
    assert.equal(h.session.saveProposal(null)?.lines[0]!.dealPrice, '72057594037927.94');
    h.session.setBusinessType('RETURN');
    h.session.updateLine(sku.id, { quantity: '-2' });
    assert.equal(h.session.saveProposal(null)?.lines[0]!.dealPrice, '72057594037927.94');
    h.session.updateLine(sku.id, { discount: '0' });
    assert.equal(h.session.saveProposal(null), null);
    h.session.updateLine(sku.id, { zeroConfirmed: true });
    assert.equal(h.session.saveProposal(null)?.lines[0]!.dealPrice, '0.00');
    h.session.updateLine(sku.id, { isGift: true, zeroConfirmed: false });
    assert.equal(h.session.saveProposal(null)?.lines[0]!.dealPrice, null);
    h.context.clear();
});
test('exchange price display follows discount/unit price/gift exactly while preserving original SAVE intent and cancel', async () => {
    const { salesProposalPriceDisplay, salesProposalMoney } = await import('./sales-proposal.ts');
    const h = setup({}, '239.00');
    await fill(h.session);
    const key = h.session.getSnapshot().draft.lines[0]!.key;
    h.session.setBusinessType('RETURN');
    h.session.updateLine(key, { quantity: '-1', dealPrice: '239', pricingRule: 'DISCOUNT', discount: '5' });
    let row = h.session.getSnapshot().draft.lines[0]!;
    assert.deepEqual(salesProposalPriceDisplay(row), { dealPrice: '119.50', discount: '5' });
    assert.equal(salesProposalMoney({ ...h.session.getSnapshot().draft, lines: [row] })?.grossMinor, '-11950');
    assert.equal(h.session.saveProposal(null)!.lines[0]!.dealPrice, '119.50');
    assert.equal(row.dealPrice, '239', 'display never overwrites original input');
    h.session.updateLine(key, { dealPrice: '200', pricingRule: 'UNIT_PRICE' });
    row = h.session.getSnapshot().draft.lines[0]!;
    assert.deepEqual(salesProposalPriceDisplay(row), { dealPrice: '200', discount: '8.4' });
    h.session.updateLine(key, { isGift: true });
    assert.deepEqual(salesProposalPriceDisplay(h.session.getSnapshot().draft.lines[0]!), { dealPrice: '0.00', discount: '0' });
    h.session.updateLine(key, { isGift: false });
    assert.equal(salesProposalPriceDisplay(h.session.getSnapshot().draft.lines[0]!).dealPrice, '200');
    const before = h.session.getSnapshot().draft;
    assert.equal(h.session.beginLineEdit(key), true);
    h.session.updateLineEdit({ pricingRule: 'DISCOUNT', discount: '0' });
    assert.equal(salesProposalPriceDisplay(h.session.getSnapshot().lineEdit!).dealPrice, '0.00');
    h.session.cancelLineEdit();
    assert.equal(h.session.getSnapshot().draft, before);
    h.session.setBusinessType('SALE');
    h.session.updateLine(key, { quantity: '2', pricingRule: 'DISCOUNT', discount: '5' });
    assert.equal(h.session.saveProposal(null)!.lines[0]!.dealPrice, '119.50');
    h.session.updateLine(key, { discount: '5.' });
    assert.equal(salesProposalPriceDisplay(h.session.getSnapshot().draft.lines[0]!).dealPrice, '');
    assert.equal(h.session.saveProposal(null), null);
    const large = { ...row, product: { ...row.product, retailPrice: '90071992547409.93' }, pricingRule: 'DISCOUNT' as const, discount: '8' };
    assert.equal(salesProposalPriceDisplay(large).dealPrice, '72057594037927.94');
    h.context.clear();
});
test('actual proposal form keeps both exchange directions in one table and renders linked price/gift fields', async () => {
    const { build } = await import('esbuild'), { mkdtemp, rm, symlink } = await import('node:fs/promises'), { tmpdir } = await import('node:os'), { pathToFileURL } = await import('node:url'), { resolve, join } = await import('node:path');
    const temp = await mkdtemp(join(tmpdir(), 'naijue-exchange-form-'));
    await symlink(resolve('node_modules'), join(temp, 'node_modules'));
    try {
        const output = join(temp, 'form.mjs');
        await build({ entryPoints: ['apps/web/src/app/runtime/documents/proposal-form.tsx'], outfile: output, bundle: true, platform: 'node', format: 'esm', jsx: 'automatic', external: ['react', 'react-dom', 'react-dom/*'], plugins: [{ name: 'nonvisual-picker-only', setup(b) { b.onLoad({ filter: /source-controls\.tsx$/ }, () => ({ loader: 'tsx', contents: 'export const SourceDate=()=>null;export const SourceSingle=()=>null;' })); b.onLoad({ filter: /proposal-picker\.tsx$/ }, () => ({ loader: 'tsx', contents: 'export const ProposalReference=()=>null;export const ProposalPopup=()=>null;export const ProposalTrigger=p=>p.children;' })); b.onLoad({ filter: /native-dialog\.tsx$/ }, () => ({ loader: 'tsx', contents: 'export const SaleDialog=p=><div>{p.children}{p.footer}</div>;' })); } }] });
        const { SalesProposalForm } = await import(pathToFileURL(output).href), { createElement } = await import('react'), { renderToStaticMarkup } = await import('react-dom/server');
        const { createRequire } = await import('node:module');
        const { JSDOM } = createRequire(import.meta.url)('jsdom') as {
            JSDOM: new (html: string) => {
                window: {
                    document: Document;
                    close: () => void;
                };
            };
        };
        const h = setup();
        await fill(h.session);
        h.session.setBusinessType('EXCHANGE');
        const key = h.session.getSnapshot().draft.lines[0]!.key;
        h.session.updateLine(key, { quantity: '-1', dealPrice: '10' });
        for (const dir of ['IN', 'OUT'] as const) {
            const k = h.session.getSnapshot().entries[dir].at(-1)!.key;
            await h.session.openEntryPicker(dir, 'product', k);
            await h.session.select(product.id);
            h.session.updateEntry(dir, { dealPrice: '10' }, k);
        }
        const render = () => new JSDOM(renderToStaticMarkup(createElement(SalesProposalForm, { session: h.session, scope: h.scope, productReader: {}, denied() { }, actions: null, busy: false })));
        let dom = render();
        assert.equal(dom.window.document.querySelectorAll('[data-business-section]').length, 1, 'one effective table, no duplicate direction sections');
        assert.equal(dom.window.document.querySelectorAll('[data-business-section=unified] [data-entry-row]').length, 4, 'saved line, both filled directional entries and active blank input');
        for (const direction of ['IN', 'OUT'] as const) {
            const filled = h.session.getSnapshot().entries[direction].filter(entry => entry.product);
            assert.equal(filled.length, 1);
            assert.ok(dom.window.document.querySelector(`[data-business-section=unified] [data-entry-row="${filled[0]!.key}"]`), `${direction} draft remains visible`);
        }
        assert.ok(dom.window.document.querySelector(`[data-entry-row="${key}"]`), 'saved signed line remains visible');
        dom.window.close();
        h.session.updateLine(key, { pricingRule: 'DISCOUNT', discount: '5', isGift: true });
        dom = render();
        const row = dom.window.document.querySelector(`[data-entry-row="${key}"]`)!;
        assert.equal(row.querySelector('input[aria-label="本行成交单价"]')?.getAttribute('value'), '0.00');
        assert.equal(row.querySelector('input[aria-label="本行折扣"]')?.getAttribute('value'), '0');
        assert.equal(row.querySelector('.sale-gift')?.textContent, '赠品');
        dom.window.close();
        h.context.clear();
    }
    finally {
        await rm(temp, { recursive: true, force: true });
    }
});
test('payment display ignores only unused blank rows, preserves exact paid/refund sums and keeps partial/invalid input unknown', async () => {
    const { salesProposalMoney } = await import('./sales-proposal.ts');
    const h = setup();
    await fill(h.session);
    h.session.updateLine(sku.id, { quantity: '1', dealPrice: '100' });
    await h.session.openPicker('paymentMethod');
    await h.session.select(uuid(12));
    await h.session.select(uuid(13));
    const first = h.session.getSnapshot().draft.settlements[0]!.key;
    h.session.updateSettlement(first, { amount: '100' });
    const money = () => salesProposalMoney(h.session.getSnapshot().draft)!;
    assert.equal(money().balanced, true);
    assert.equal(h.session.addSettlement(), true);
    const blank = h.session.getSnapshot().draft.settlements.at(-1)!;
    assert.equal(money().settledMinor, '10000');
    assert.equal(money().balanced, true);
    assert.equal(h.session.saveProposal(null), null, 'blank UI row does not weaken SAVE requirements');
    h.session.updateSettlement(blank.key, { amount: 'oops' });
    assert.equal(money().settledMinor, null);
    assert.equal(h.session.getSnapshot().draft.settlements.at(-1)!.amount, 'oops');
    h.session.updateSettlement(blank.key, { amount: '0' });
    assert.equal(money().settledMinor, '10000', 'an explicit unbound zero is treated as zero credit/unpaid row');
    h.session.updateSignedSettlement(blank.key, '-');
    assert.equal(money().settledMinor, null, 'incomplete negative input is not silently zero');
    h.session.removeSettlement(blank.key);
    h.session.clearReference('paymentAccount', first);
    assert.equal(money().settledMinor, null);
    assert.equal(h.session.getSnapshot().draft.settlements[0]!.amount, '100');
    await h.session.openPicker('paymentMethod');
    await h.session.select(uuid(12));
    await h.session.select(uuid(13));
    h.session.removeSettlement(first);
    const retained = h.session.getSnapshot().draft.settlements[0]!.key;
    h.session.setBusinessType('RETURN');
    h.session.updateLine(sku.id, { quantity: '-1', dealPrice: '90071992547409.93' });
    h.session.updateSignedSettlement(retained, '-90071992547409.93');
    assert.equal(money().settledMinor, '-9007199254740993');
    assert.equal(money().differenceMinor, '0');
    assert.equal(h.session.addSettlement(), true);
    assert.equal(money().balanced, true);
    h.context.clear();
});
test('payment draft add follows Demo amount-only rule, rejects invalid amount with feedback and never bypasses formal references', async () => {
    const h = setup();
    await fill(h.session);
    h.session.updateLine(sku.id, { dealPrice: '10' });
    assert.equal(h.session.updateSignedSettlement(null, '10'), true);
    const first = h.session.getSnapshot().draft.settlements[0]!;
    assert.equal(first.method, null);
    assert.equal(h.session.addSettlement(), true, 'valid amount can add even before account selection');
    const second = h.session.getSnapshot().draft.settlements[1]!;
    assert.equal(h.session.addSettlement(), false);
    assert.match(h.session.getSnapshot().notice ?? '', /有效金额/);
    assert.equal(h.session.getSnapshot().draft.settlements.length, 2);
    h.session.updateSettlement(second.key, { amount: '1.001' });
    assert.equal(h.session.addSettlement(), false);
    assert.equal(h.session.getSnapshot().draft.settlements[1]!.amount, '1.001');
    h.session.updateSettlement(second.key, { amount: '0' });
    assert.equal(h.session.addSettlement(), true);
    assert.equal(h.session.getSnapshot().draft.settlements.length, 3);
    assert.equal(h.session.saveProposal(null), null);
    assert.equal(h.session.validate(), null);
    assert.equal(h.session.addSettlement(), false);
    assert.match(h.session.getSnapshot().notice ?? '', /最多.*3/);
    h.context.clear();
});
test('PF01 selecting the same product again rereads complete SKU set without revision-free cache', async () => {
    let count = 0;
    const { session } = setup({ async readProductSkus(query) { count++; return { page: query.page, pageSize: 20, exactTotal: 21n, items: Array.from({ length: query.page === 1 ? 20 : 1 }, (_, i) => ({ ...sku, id: entityId('sku', uuid(1000 + (query.page - 1) * 20 + i)), sizeId: entityId('size', uuid(2000 + (query.page - 1) * 20 + i)) })) }; } });
    await session.openPicker('hall');
    await session.select(hall.id);
    for (let round = 0; round < 2; round++) {
        await session.openPicker('product');
        await session.select(product.id);
        assert.equal(session.getSnapshot().picker?.phase, 'ready');
        assert.equal(session.getSnapshot().picker?.specSkus?.length, 21);
        session.closePicker();
    }
    assert.equal(count, 4);
    session.dispose();
});
test('late customer recommendation from previous hall cannot replace current hall picker or choose a customer', async () => {
    let finish!: (value: CurrentFormPage<CurrentSalesReferenceItem>) => void;
    let pendingSignal: AbortSignal | undefined;
    const { session } = setup({ readSalesReferences: async (query, signal) => {
            if (query.kind === 'hall')
                return page([hall, otherHall]);
            if (query.kind === 'customer' && query.hallId === hallId) {
                pendingSignal = signal;
                return new Promise(resolve => { finish = resolve; });
            }
            return { ...page([ref(22, { code: 'OTHER', isRecommended: true })]), recommendationAvailability: 'AVAILABLE' };
        } });
    await session.openPicker('hall');
    await session.select(hall.id);
    const prior = session.openPicker('customer');
    await session.openPicker('hall');
    await session.select(otherHall.id);
    await session.openPicker('customer');
    assert.equal(pendingSignal?.aborted, true);
    assert.equal(session.getSnapshot().draft.customer, null);
    assert.equal(session.getSnapshot().picker?.result?.items[0]?.id, uuid(22));
    finish({ ...page([ref(11, { code: 'OLD', isRecommended: true })]), recommendationAvailability: 'AVAILABLE' });
    await prior;
    assert.equal(session.getSnapshot().picker?.result?.items[0]?.id, uuid(22));
    assert.equal(session.getSnapshot().draft.customer, null);
    session.dispose();
});
test('switching or clearing hall preserves draft lines, customer, salesperson and settlements without destructive reset', async () => {
    const { session } = setup();
    await fill(session);
    session.setHeader({ note: '保留备注', orderDiscount: '2.00' });
    await session.openPicker('hall');
    assert.equal(session.hallChangeRequiresReset(otherHall.id), false);
    assert.equal(await session.select(otherHall.id), true);
    const changed = session.getSnapshot();
    assert.equal(changed.draft.hall?.id, otherHall.id);
    assert.equal(changed.draft.note, '保留备注');
    assert.equal(changed.draft.businessDate, '2026-10-21');
    assert.equal(changed.draft.customer?.id, uuid(11));
    assert.equal(changed.draft.salesperson?.id, uuid(11));
    assert.equal(changed.draft.warehouse, null);
    assert.equal(changed.draft.lines.length, 1);
    assert.equal(changed.draft.orderDiscount, '2.00');
    assert.equal(changed.picker, null);
    session.clearReference('hall');
    assert.equal(session.getSnapshot().draft.hall, null);
    assert.equal(session.getSnapshot().draft.warehouse, null);
    assert.equal(session.getSnapshot().draft.customer?.id, uuid(11));
    assert.equal(session.getSnapshot().draft.salesperson?.id, uuid(11));
    assert.equal(session.getSnapshot().draft.lines.length, 1);
});
test('trusted initial salesperson default does not turn a clean untouched draft dirty', () => { const { session } = setup(); const draft = session.getSnapshot().draft; assert.equal(session.applyDefaultSalesperson(ref(11), uuid(11), draft), true); assert.equal(session.getSnapshot().dirty, false); });
test('pure return editing and cancelling preserve exact line and pending-entry identity', async () => {
    const h = setup();
    await fill(h.session);
    h.session.setBusinessType('RETURN');
    const original = h.session.getSnapshot().draft, row = original.lines[0]!;
    assert.equal(h.session.beginLineEdit(row.key), true);
    h.session.updateLineEdit({ quantity: '2' });
    assert.equal(h.session.getSnapshot().lineEdit?.quantity, '-2');
    assert.equal(h.session.getSnapshot().draft, original);
    h.session.cancelLineEdit();
    assert.equal(h.session.getSnapshot().draft, original);
    assert.equal(h.session.beginLineEdit(row.key), true);
    h.session.updateLineEdit({ quantity: '+2' });
    assert.equal(h.session.confirmLineEdit(), true);
    assert.equal(h.session.getSnapshot().draft.lines[0]?.quantity, '-2');
    const key = h.session.getSnapshot().entries.IN.at(-1)!.key;
    await h.session.openEntryPicker('IN', 'product', key);
    await h.session.select(product.id);
    h.session.updateEntry('IN', { quantity: '9007199254740993', dealPrice: '0.00', isGift: true, zeroConfirmed: true }, key);
    const entry = h.session.getSnapshot().entries.IN.find(x => x.key === key)!;
    assert.equal(entry.quantity, '-9007199254740993');
    assert.ok(entry.product && entry.isGift && entry.zeroConfirmed);
    assert.ok(!h.session.getSnapshot().entries.OUT.some(x => x.product));
    h.context.clear();
});
test('DOC01 staff, customer and warehouse are selectable before hall; picking warehouse auto-fills hall', async () => {
    const calls: unknown[] = [], staff = ref(15), cust = ref(17, { code: 'C017' }), wh = ref(18, { hallId, hallName: 'TEST hall' });
    const wire = createCurrentFormHttpReader({ origin: 'https://staff.synthetic.test', basePath: '/api', fetch: async (_url, init) => { assert.equal(init.credentials, 'same-origin'); const query = JSON.parse(init.body as string) as {
            kind: string;
        }; calls.push(query); return Response.json({ page: 1, pageSize: 20, exactTotal: '1', ...(query.kind === 'customer' || query.kind === 'warehouse' ? { recommendationAvailability: 'UNAVAILABLE' } : {}), items: query.kind === 'hall' ? [hall] : query.kind === 'customer' ? [cust] : query.kind === 'warehouse' ? [wh] : [staff] }); } }), h = setup({ readSalesReferences: wire.readSalesReferences });
    await h.session.openPicker('salesperson');
    assert.equal(h.session.getSnapshot().picker?.phase, 'ready');
    assert.deepEqual(calls[0], { kind: 'salesperson', hallId: null, search: '', page: 1, pageSize: 20 });
    assert.equal(await h.session.select(staff.id), true);
    assert.equal(h.session.getSnapshot().draft.hall, null);
    assert.equal(h.session.getSnapshot().draft.salesperson?.id, staff.id);
    assert.equal(h.session.applyDefaultSalesperson(ref(16), uuid(16), h.session.getSnapshot().draft), false);
    await h.session.openPicker('customer');
    assert.equal(h.session.getSnapshot().picker?.phase, 'ready');
    assert.equal(await h.session.select(cust.id), true);
    assert.equal(h.session.getSnapshot().draft.customer?.id, cust.id);
    assert.equal(h.session.getSnapshot().draft.hall, null);
    await h.session.openPicker('warehouse');
    assert.equal(h.session.getSnapshot().picker?.phase, 'ready');
    assert.equal(await h.session.select(wh.id), true);
    assert.equal(h.session.getSnapshot().draft.warehouse?.id, wh.id);
    assert.equal(h.session.getSnapshot().draft.hall?.id, hall.id, 'selecting a warehouse without hall auto-fills its hall');
    assert.equal(h.session.getSnapshot().draft.salesperson?.id, staff.id, 'auto-filling hall preserves manual staff');
    assert.equal(h.session.getSnapshot().draft.customer?.id, cust.id, 'auto-filling hall preserves manual customer');
    assert.equal(h.session.saveProposal(null), null, 'incomplete lines never bypass ordinary save requirements');
    h.context.clear();
});
test('selecting a wholesale customer before hall recalculates existing product prices without aborting on null hall', async () => {
    const wholesaleCust = ref(21, { code: 'C021', priceTier: 'wholesale7_price' });
    const h = setup({
        readSalesReferences: async (query) => page(query.kind === 'customer' ? [wholesaleCust] : [hall]),
        readProducts: async (query) => page([{
            ...product,
            ...(query.customerId === wholesaleCust.id ? { customerPrice: '6.50', priceFallbackToRetail: false } : {}),
        }]),
    });
    const entryKey = h.session.getSnapshot().entries.OUT[0]!.key;
    await h.session.openEntryPicker('OUT', 'product', entryKey);
    assert.equal(await h.session.select(product.id), true);
    assert.equal(h.session.getSnapshot().draft.hall, null);
    await h.session.openPicker('customer');
    const apply = h.session.prepareCustomerChange(wholesaleCust.id);
    assert.ok(apply);
    assert.equal(await apply(true), true);
    assert.equal(h.session.getSnapshot().draft.customer?.id, wholesaleCust.id);
    assert.equal(h.session.getSnapshot().entries.OUT[0]?.dealPrice, '6.50');
    h.context.clear();
});
test('DOC01 nullable-hall staff reads preserve cancellation, superseding search and identity invalidation', async () => {
    const pending: {
        signal: AbortSignal;
        resolve: (p: CurrentFormPage<CurrentSalesReferenceItem>) => void;
    }[] = [], h = setup({ readSalesReferences: (_query, signal) => new Promise(resolve => pending.push({ signal, resolve })) });
    const first = h.session.openPicker('salesperson');
    assert.equal(pending.length, 1);
    h.session.closePicker();
    pending[0]!.resolve(page([ref(15)]));
    await first;
    assert.equal(h.session.getSnapshot().picker, null);
    const old = h.session.openPicker('salesperson'), latest = h.session.search('latest');
    assert.equal(pending[1]!.signal.aborted, true);
    pending[2]!.resolve(page([ref(16)]));
    await latest;
    pending[1]!.resolve(page([ref(15)]));
    await old;
    assert.equal(h.session.getSnapshot().picker?.result?.items[0]!.id, ref(16).id);
    const departed = h.session.openPicker('salesperson');
    h.context.clear();
    pending[3]!.resolve(page([ref(17)]));
    await departed;
    assert.equal(h.session.getSnapshot().disposed, true);
    assert.equal(h.session.getSnapshot().picker, null);
    assert.equal(h.session.getSnapshot().draft.salesperson, null);
});
test('DOC01 denied nullable-hall staff read keeps original access failure disposal', async () => {
    const h = setup({ async readSalesReferences() { throw new HttpQueryError('forbidden', 'FORBIDDEN', 403); } });
    await h.session.openPicker('salesperson');
    assert.equal(h.scope.active, false);
    assert.equal(h.session.getSnapshot().disposed, true);
    assert.equal(h.session.getSnapshot().draft.salesperson, null);
});
test('F04 zero confirmation follows exact effective price without changing raw intent', () => {
    const needs = (pricing as unknown as {
        salesProposalNeedsZeroConfirmation: (row: pricing.SalesProposalPricingLine) => boolean;
    }).salesProposalNeedsZeroConfirmation;
    assert.equal(typeof needs, 'function');
    const base = { key: 'zero-test', quantity: '1', product: { ...product, retailPrice: '100.00' }, dealPrice: '100', pricingRule: 'DISCOUNT' as const, discount: '0', isGift: false, zeroConfirmed: false };
    const cases: readonly (readonly [
        Partial<pricing.SalesProposalPricingLine>,
        boolean
    ])[] = [
        [{}, true], [{ dealPrice: '' }, true], [{ zeroConfirmed: true }, false], [{ isGift: true }, false],
        [{ product: { ...product, retailPrice: '0.01' }, discount: '0.1' }, true],
        [{ product: { ...product, retailPrice: '0.01' }, discount: '5' }, false],
        ...['0', '0.0', '00.00', ' 0.00 '].map(dealPrice => [{ pricingRule: 'UNIT_PRICE' as const, dealPrice }, true] as const),
        ...['', '0.', '-0', 'NaN', '1e2'].map(dealPrice => [{ pricingRule: 'UNIT_PRICE' as const, dealPrice }, false] as const),
        ...['', '5.', '10.1', '-1', '5.55'].map(discount => [{ discount, dealPrice: '0' }, false] as const),
        [{ product: { ...product, retailPrice: null }, dealPrice: '0' }, false],
        [{ product: { ...product, retailPrice: '90071992547409.93' }, discount: '8' }, false],
    ];
    for (const [patch, expected] of cases) {
        const row = { ...base, ...patch };
        const before = JSON.stringify(row);
        assert.equal(needs(row), expected, JSON.stringify(patch));
        assert.equal(JSON.stringify(row), before);
    }
});
test('normal scanner budget: sales timeout settles ignored-abort reader; late result never duplicates deliberate retry', async () => {
    let release: ((value: Awaited<ReturnType<NonNullable<SalesProposalReader['readBarcode']>>>) => void) | undefined, signal: AbortSignal | undefined, calls = 0;
    const result = (barcode: string) => ({ state: 'FOUND' as const, barcode, binding: { id: uuid(80), kind: 'MAIN' as const }, sku });
    const h = setup({ readBarcode(query, readSignal) { signal = readSignal; return calls++ === 0 ? new Promise(resolve => { release = resolve; }) : Promise.resolve(result(query.barcode)); } });
    const scanner = h.session.createScanner('OUT');
    try {
        await fill(h.session);
        const before = h.session.getSnapshot().draft;
        assert.equal(await scanner.scan('TIMEOUT'), false);
        assert.equal(scanner.getSnapshot().phase, 'error');
        assert.match(scanner.getSnapshot().message, /超时/);
        assert.equal(signal?.aborted, true);
        assert.equal(h.session.getSnapshot().draft, before);
        release!(result('TIMEOUT'));
        await new Promise(resolve => setImmediate(resolve));
        assert.equal(h.session.getSnapshot().draft, before);
        assert.equal(await scanner.scan('RETRY'), true);
        assert.equal(h.session.getSnapshot().draft.lines[0]!.quantity, '2');
        assert.equal(h.session.getSnapshot().draft.lines[0]!.dealPrice, before.lines[0]!.dealPrice);
    }
    finally {
        scanner.dispose();
        h.context.clear();
    }
});
test('normal scanner cancellation: explicit dispose settles a sales read and ignores late exact SKU', async () => {
    let release: ((value: Awaited<ReturnType<NonNullable<SalesProposalReader['readBarcode']>>>) => void) | undefined, signal: AbortSignal | undefined;
    const h = setup({ readBarcode(_query, readSignal) { signal = readSignal; return new Promise(resolve => { release = resolve; }); } });
    const scanner = h.session.createScanner('OUT');
    try {
        await fill(h.session);
        const before = h.session.getSnapshot().draft, pending = scanner.scan('CANCEL');
        await new Promise(resolve => setImmediate(resolve));
        scanner.dispose();
        assert.equal(await pending, false);
        assert.equal(signal?.aborted, true);
        release!({ state: 'FOUND', barcode: 'CANCEL', binding: { id: uuid(81), kind: 'MAIN' }, sku });
        await new Promise(resolve => setImmediate(resolve));
        assert.equal(h.session.getSnapshot().draft, before);
    }
    finally {
        scanner.dispose();
        h.context.clear();
    }
});
test('saved ordinary proposal retains sixteen settlement identities and keeps frozen three-row new-entry control', async () => {
    const source = setup();
    await fill(source.session);
    source.session.updateLine(sku.id, { dealPrice: '2.35', quantity: '2' });
    const base = source.session.getSnapshot().draft;
    const rows = Array.from({ length: 16 }, (_, n) => ({ key: uuid(600 + n), method: ref(12), account: ref(13, { paymentMethodId: entityId('paymentMethod', uuid(12)) }), direction: n % 2 ? 'REFUND' as const : 'RECEIVE' as const, amount: '90071992547409.93' }));
    const saved = setup();
    assert.equal(saved.session.initializeFromSaved({ ...base, settlements: rows }), true);
    assert.deepEqual(saved.session.getSnapshot().draft.settlements, rows);
    assert.equal(saved.session.addSettlement(), false);
    saved.session.setHeader({ note: 'memo' });
    assert.deepEqual(saved.session.validate()?.settlements, rows);
    const oversized = setup();
    assert.equal(oversized.session.initializeFromSaved({ ...base, settlements: Array.from({ length: 2001 }, (_, n) => ({ ...rows[0]!, key: uuid(10000 + n) })) }), false);
    source.session.dispose();
    saved.session.dispose();
    oversized.session.dispose();
});
test('new mixed or negative SALE is allowed with zero discount and rejects nonzero whole discount', async () => {
    const { session, context } = setup();
    try {
        await fill(session);
        const first = session.getSnapshot().draft.lines[0]!.key;
        session.updateLine(first, { quantity: '2', dealPrice: '10.00' });
        await session.openPicker('product');
        await session.select(product.id);
        assert.equal(await session.select(sku.id, '-1'), true);
        session.closePicker();
        const second = session.getSnapshot().draft.lines.at(-1)!.key;
        session.updateLine(second, { dealPrice: '10.00' });
        session.setHeader({ orderDiscount: '0.00' });
        assert.ok(session.validate());
        assert.ok(session.saveProposal(null));
        session.setHeader({ orderDiscount: '0.01' });
        assert.equal(session.validate(), null);
        assert.equal(session.saveProposal(null), null);
        assert.match(session.getSnapshot().errors.join(' '), /整单优惠/);
        session.setHeader({ orderDiscount: '0.00' });
        session.removeLine(first);
        assert.ok(session.saveProposal(null), 'negative-only SALE is allowed with zero discount');
    }
    finally {
        context.clear();
    }
});
test('SALE pending entries may carry a negative quantity for exchange editing', async () => {
    const { session, context } = setup();
    try {
        await fill(session);
        session.updateLine(sku.id, { dealPrice: '10.00' });
        const key = session.getSnapshot().entries.OUT[0]!.key;
        await session.openEntryPicker('OUT', 'product', key);
        assert.equal(await session.select(product.id), true);
        await session.openEntryPicker('OUT', 'sku', key);
        assert.equal(session.selectSpec('color', sku.colorId), true);
        await session.openEntryPicker('OUT', 'sku', key);
        assert.equal(session.selectSpec('fit', sku.fitId), true);
        await session.openEntryPicker('OUT', 'sku', key);
        assert.equal(session.selectSpec('size', sku.id), true);
        session.updateEntry('OUT', { quantity: '-1', dealPrice: '10.00' }, key);
        assert.ok(session.saveProposal(null));
        assert.equal(session.appendEntry('OUT', key), true);
        assert.ok(session.validate());
        assert.equal(session.getSnapshot().draft.businessType, 'SALE');
    }
    finally {
        context.clear();
    }
});
test('fresh sales entries default real A, accept both picker orders, and retain a manual fit', async () => {
    const a = { ...sku, id: entityId('sku', uuid(51)), fitId: entityId('fit', uuid(52)), fitName: '非 A 字样', standardFit: true };
    const blue = { ...sku, id: entityId('sku', uuid(53)), colorId: entityId('color', uuid(54)), colorName: 'BLUE', standardFit: false };
    let skuReads = 0;
    const { session } = setup({
        readProductSkus: async () => { skuReads++; return page([{ ...sku, standardFit: false }, blue, a]); },
        readFits: async () => { assert.fail('no dictionary read for the optional default'); },
    });
    await session.openPicker('hall');
    await session.select(hall.id);
    const key = session.getSnapshot().entries.OUT[0]!.key;
    const selected = () => session.getSnapshot().entries.OUT.find(row => row.key === key)!;
    await session.openEntryPicker('OUT', 'product', key);
    await session.select(product.id);
    assert.equal(selected().fit, null, 'fit waits for color even with one A');
    assert.equal(selected().color, null);
    assert.equal(skuReads, 0, 'product selection does not prefetch SKU pages for default');
    await session.openEntryPicker('OUT', 'sku', key);
    assert.equal(session.selectSpec('color', a.colorId), true);
    assert.equal(skuReads, 1);
    assert.equal(selected().fit?.id, a.fitId);
    await session.openEntryPicker('OUT', 'sku', key);
    assert.equal(session.selectSpec('color', blue.colorId), true, 'automatic A does not exclude a color available only in Y');
    assert.equal(selected().fit, null, 'incompatible automatic A is cleared');
    await session.openEntryPicker('OUT', 'sku', key);
    assert.equal(session.selectSpec('fit', a.fitId), false, 'blue has no real A SKU');
    assert.equal(session.selectSpec('fit', sku.fitId), true);
    assert.equal(selected().fit?.id, sku.fitId);
    await session.clearEntry('OUT', key);
    const key2 = session.getSnapshot().entries.OUT[0]!.key;
    await session.openEntryPicker('OUT', 'product', key2);
    await session.select(product.id);
    await session.openEntryPicker('OUT', 'sku', key2);
    assert.equal(session.selectSpec('fit', sku.fitId), true, 'can choose Y before color');
    await session.openEntryPicker('OUT', 'sku', key2);
    assert.equal(session.selectSpec('color', sku.colorId), true);
    assert.equal(session.getSnapshot().entries.OUT.find(row => row.key === key2)?.fit?.id, sku.fitId);
    assert.equal(session.getSnapshot().draft.lines.length, 0, 'defaults never create a SKU line');
    session.dispose();
});
test('sales uses only complete native fit markers and never guesses from the A label', async () => {
    for (const marker of [true, false, undefined] as const) {
        const items = [{ ...sku, fitName: 'A版（标准）', ...(marker === undefined ? {} : { standardFit: marker }) }];
        const { session } = setup({ readProductSkus: async () => page(items), readFits: async () => assert.fail('unnecessary dictionary read') });
        try {
            await session.openPicker('hall');
            await session.select(hall.id);
            const key = session.getSnapshot().entries.OUT[0]!.key;
            await session.openEntryPicker('OUT', 'product', key);
            await session.select(product.id);
            await session.openEntryPicker('OUT', 'sku', key);
            assert.ok(session.selectSpec('color', sku.colorId));
            assert.equal(session.getSnapshot().entries.OUT[0]?.fit?.id ?? null, marker === true ? sku.fitId : null);
        }
        finally {
            session.dispose();
        }
    }
});
test('sales fits are resolved per real color; ambiguity, clear and manual intent are preserved', async () => {
    const black = { ...sku, id: entityId('sku', uuid(201)), fitId: entityId('fit', uuid(202)), standardFit: true };
    const blue = { ...black, id: entityId('sku', uuid(203)), colorId: entityId('color', uuid(204)), fitId: entityId('fit', uuid(205)) };
    const ambiguous = { ...blue, id: entityId('sku', uuid(206)), colorId: black.colorId };
    const { session } = setup({ readProductSkus: async () => page([{ ...sku, standardFit: false }, black, blue, ambiguous]) });
    try {
        await session.openPicker('hall');
        await session.select(hall.id);
        const key = session.getSnapshot().entries.OUT[0]!.key, selected = () => session.getSnapshot().entries.OUT.find(row => row.key === key);
        await session.openEntryPicker('OUT', 'product', key);
        await session.select(product.id);
        const choose = async (kind: 'color' | 'fit', id: string) => { await session.openEntryPicker('OUT', 'sku', key); return session.selectSpec(kind, id); };
        assert.ok(await choose('color', black.colorId));
        assert.equal(selected()?.fit, null);
        assert.ok(await choose('color', blue.colorId));
        assert.equal(selected()?.fit?.id, blue.fitId);
        assert.ok(await choose('color', sku.colorId));
        assert.ok(await choose('fit', sku.fitId));
        assert.equal(await choose('color', blue.colorId), false);
        assert.equal(selected()?.fit?.id, sku.fitId);
        assert.equal(selected()?.sku, null);
        session.clearEntry('OUT', key);
        assert.equal(selected()?.product ?? null, null);
    }
    finally {
        session.dispose();
    }
});
test('sale accepts manual SKU and scans without hall or warehouse; SAVE blocks until header is completed', async () => {
    const manual = setup({ async readProducts(query) { assert.deepEqual(query.context, { kind: 'SALES_DRAFT' }); return page([product]); }, async readProductSkus(query) { assert.deepEqual(query.context, { kind: 'SALES_DRAFT' }); return page([sku]); } });
    await manual.session.openPicker('product');
    assert.ok(await manual.session.select(product.id));
    assert.ok(await manual.session.select(sku.id));
    assert.equal(manual.session.getSnapshot().draft.lines[0]?.sku?.id, sku.id);
    assert.equal(manual.session.saveProposal(null), null);
    assert.match(manual.session.getSnapshot().errors.join(' '), /营业厅.*出库仓/);
    const expectedContexts: unknown[] = [];
    const { session } = setup({ async readBarcode(query) {
            expectedContexts.push(query.context);
            return { state: 'FOUND', barcode: query.barcode, binding: { id: uuid(80), kind: 'MAIN' }, sku };
        } });
    const key = session.getSnapshot().entries.OUT[0]!.key;
    session.updateEntry('OUT', { query: '0000123' }, key);
    const controller = session.createScanner('OUT', key);
    const scanned = controller.scan('0000123');
    assert.equal(session.validate(), null);
    assert.match(session.getSnapshot().errors.join(' '), /正在核对条码/);
    assert.ok(await scanned);
    assert.equal(session.getSnapshot().entries.OUT[0]?.query, '');
    assert.equal(session.getSnapshot().draft.lines[0]?.quantity, '1');
    assert.equal(session.saveProposal(null), null);
    await session.openPicker('hall');
    assert.ok(await session.select(hall.id));
    assert.equal(session.getSnapshot().draft.lines[0]?.sku?.id, sku.id);
    assert.ok(await session.createScanner('OUT').scan('0000123'));
    assert.equal(session.getSnapshot().draft.lines[0]?.quantity, '2');
    await session.openPicker('salesperson');
    await session.select(uuid(11));
    await session.openPicker('customer');
    await session.select(uuid(11));
    await session.openPicker('warehouse');
    await session.select(uuid(10));
    session.updateLine(sku.id, { dealPrice: '10.00' });
    assert.deepEqual(expectedContexts, [{ kind: 'SALES_DRAFT' }, { kind: 'SALES_DRAFT' }]);
    assert.equal(session.saveProposal(null)?.lines[0]?.quantity, '2');
    controller.dispose();
});
test('settlement validation names visible row after a deletion, without exposing any internal key', async () => {
    const { session } = setup();
    await fill(session);
    session.updateLine(sku.id, { dealPrice: '10.00' });
    session.updateSignedSettlement(null, '2');
    assert.ok(session.addSettlement());
    const [first, second] = session.getSnapshot().draft.settlements;
    session.updateSignedSettlement(second!.key, '-3');
    session.removeSettlement(first!.key);
    assert.equal(session.saveProposal(null), null);
    assert.equal(session.validate(), null);
    assert.match(session.getSnapshot().errors.join(' '), /第 1 笔退款：请选择支付方式和资金账户/);
    assert.doesNotMatch(session.getSnapshot().errors.join(' '), /local-settlement/);
});
test('cancel a saved line candidate failure clears only the picker banner and never changes the original line', async () => {
    let fail = false, reads = 0;
    const { session } = setup({ async readProducts() { reads++; if (fail)
            throw Error('Synthetic candidate failure'); return page([product]); } });
    await fill(session);
    const draft = session.getSnapshot().draft, line = draft.lines[0]!;
    fail = true;
    assert.equal(session.beginLineEdit(line.key), true);
    await session.openLinePicker(line.key, 'product');
    assert.equal(session.getSnapshot().picker?.phase, 'error');
    assert.match(session.getSnapshot().notice ?? '', /候选读取失败/);
    const before = reads;
    session.cancelLineEdit();
    assert.equal(session.getSnapshot().picker, null);
    assert.equal(session.getSnapshot().lineEdit, null);
    assert.equal(session.getSnapshot().notice, null);
    assert.equal(session.getSnapshot().draft, draft);
    assert.equal(reads, before);
    session.dispose();
});
test('settlement auto-fill tracks net due, split payment auto-fills remaining balance, and restoreLine undoes deletion', async () => {
    const { session } = setup();
    await fill(session);
    const method = ref(12), account = ref(13, { paymentMethodId: uuid(12) });
    assert.equal(session.applyDefaultSettlement(method, account, session.getSnapshot().draft), true);
    assert.equal(session.getSnapshot().draft.settlements[0]!.amount, '0.00');
    session.updateLine(sku.id, { quantity: '2', dealPrice: '150' });
    assert.equal(session.getSnapshot().draft.settlements[0]!.amount, '300.00');
    session.setHeader({ orderDiscount: '20' });
    assert.equal(session.getSnapshot().draft.settlements[0]!.amount, '280.00');
    const firstKey = session.getSnapshot().draft.settlements[0]!.key;
    session.updateSettlement(firstKey, { amount: '100' });
    assert.equal(session.addSettlement(), true);
    assert.equal(session.getSnapshot().draft.settlements[1]!.amount, '180.00');
    session.setHeader({ orderDiscount: '0' });
    assert.equal(session.getSnapshot().draft.settlements[0]!.amount, '100');
    assert.equal(session.getSnapshot().draft.settlements[1]!.amount, '200.00');
    const removed = session.getSnapshot().draft.lines[0]!;
    assert.equal(session.removeLine(removed.key), true);
    assert.equal(session.getSnapshot().draft.lines.length, 0);
    assert.equal(session.restoreLine(removed, 0), true);
    assert.equal(session.getSnapshot().draft.lines[0]!.key, removed.key);
    session.dispose();
});
test('cancelLineEdit re-syncs auto-settlement back to original draft net due', async () => {
    const { session } = setup();
    await fill(session);
    const method = ref(12), account = ref(13, { paymentMethodId: uuid(12) });
    assert.equal(session.applyDefaultSettlement(method, account, session.getSnapshot().draft), true);
    session.updateLine(sku.id, { quantity: '1', dealPrice: '100' });
    assert.equal(session.getSnapshot().draft.settlements[0]!.amount, '100.00');
    const lineKey = session.getSnapshot().draft.lines[0]!.key;
    assert.equal(session.beginLineEdit(lineKey), true);
    session.updateLineEdit({ dealPrice: '200' });
    assert.equal(session.getSnapshot().draft.settlements[0]!.amount, '200.00');
    session.cancelLineEdit();
    assert.equal(session.getSnapshot().draft.settlements[0]!.amount, '100.00');
    session.dispose();
});
test('selectProductWithAutoSpecs auto-selects unique color/fit/size and fills default dealPrice', async () => {
    const { session } = setup();
    await session.openPicker('hall');
    await session.select(hall.id);
    await session.openEntryPicker('OUT', 'product');
    const res = await session.selectProductWithAutoSpecs(product.id);
    assert.equal(res.ok, true);
    assert.equal(res.completed, true);
    const entry = session.getSnapshot().entries.OUT[0]!;
    assert.equal(entry.color?.id, sku.colorId);
    assert.equal(entry.fit?.id, sku.fitId);
    assert.equal(entry.size?.id, sku.sizeId);
    assert.equal(entry.sku?.id, sku.id);
    assert.equal(entry.dealPrice, '');
    session.dispose();
});
test('applyCustomerSelection(keep prices) freezes new DISCOUNT lines to fixed UNIT_PRICE', async () => {
    const retailCustomer = ref(11, { priceTier: 'retail_price' });
    const wholesaleCustomer = ref(21, { priceTier: 'wholesale5_price' });
    const { session } = setup({
        async readSalesReferences(query) {
            if (query.kind === 'hall') return page([hall]);
            if (query.kind === 'warehouse') return page([ref(10, { hallId, hallName: 'TEST hall' })]);
            if (query.kind === 'customer') return page([retailCustomer, wholesaleCustomer]);
            return page([ref(11)]);
        },
        async readProducts() { return page([{ ...product, retailPrice: '100.00', customerPrice: '100.00' }]); },
    }, '100.00');
    await fill(session);
    session.updateLine(sku.id, { quantity: '1', pricingRule: 'DISCOUNT', discount: '8' });
    await session.openPicker('customer');
    assert.equal(await session.applyCustomerSelection(wholesaleCustomer.id, false), true);
    const line = session.getSnapshot().draft.lines[0]!;
    assert.equal(line.pricingRule, 'UNIT_PRICE');
    assert.equal(line.dealPrice, '80.00');
    assert.equal(line.discount, '');
    session.dispose();
});
test('applyCustomerSelection to wholesale customer preserves saved single full settlement', async () => {
    const retailCustomer = ref(11, { priceTier: 'retail_price' });
    const wholesaleCustomer = ref(21, { priceTier: 'wholesale5_price' });
    const method = ref(12), account = ref(13, { paymentMethodId: uuid(12) });
    const { session } = setup({
        async readSalesReferences(query) {
            if (query.kind === 'customer') return page([retailCustomer, wholesaleCustomer]);
            return page([ref(11)]);
        },
    });
    assert.equal(session.initializeFromSaved({
        businessType: 'SALE',
        businessDate: '2026-10-21',
        note: '',
        orderDiscount: '0.00',
        hall,
        customer: retailCustomer,
        salesperson: ref(11),
        warehouse: ref(10, { hallId, hallName: 'TEST hall' }),
        lines: [{ key: uuid(50), sku, product: { ...product, retailPrice: '100.00' }, quantity: '1', dealPrice: '100.00', pricingRule: 'UNIT_PRICE', discount: '', isGift: false, zeroConfirmed: false }],
        settlements: [{ key: uuid(60), method, account, direction: 'RECEIVE', amount: '100.00' }],
    }), true);
    await session.openPicker('customer');
    assert.equal(await session.applyCustomerSelection(wholesaleCustomer.id, false), true);
    assert.equal(session.getSnapshot().draft.settlements.length, 1);
    assert.equal(session.getSnapshot().draft.settlements[0]!.key, uuid(60));
    assert.equal(session.getSnapshot().draft.settlements[0]!.amount, '100.00');
    session.dispose();
});
test('applyCustomerSelection(recalculate) preserves settlement edits made during async price refresh', async () => {
    const retailCustomer = ref(11, { priceTier: 'retail_price' });
    const wholesaleCustomer = ref(21, { priceTier: 'wholesale5_price' });
    let releaseRefresh!: () => void;
    let refreshCount = 0;
    const { session } = setup({
        async readSalesReferences(query) {
            if (query.kind === 'hall') return page([hall]);
            if (query.kind === 'warehouse') return page([ref(10, { hallId, hallName: 'TEST hall' })]);
            if (query.kind === 'customer') return page([retailCustomer, wholesaleCustomer]);
            return page([ref(11)]);
        },
        async readProducts(query) {
            refreshCount++;
            if (query.customerId === wholesaleCustomer.id) {
                await new Promise<void>(resolve => { releaseRefresh = resolve; });
                return page([{ ...product, retailPrice: '100.00', customerPrice: '80.00' }]);
            }
            return page([{ ...product, retailPrice: '100.00', customerPrice: '100.00' }]);
        },
    }, '100.00');
    await fill(session);
    session.updateLine(sku.id, { quantity: '1', dealPrice: '100.00' });
    await session.openPicker('customer');
    const pending = session.applyCustomerSelection(wholesaleCustomer.id, true);
    await new Promise(resolve => setTimeout(resolve, 10));
    assert.ok(refreshCount >= 2);
    session.addSettlement();
    const addedKey = session.getSnapshot().draft.settlements[0]!.key;
    session.updateSettlement(addedKey, { amount: '50.00' });
    releaseRefresh();
    assert.equal(await pending, true);
    assert.equal(session.getSnapshot().draft.lines[0]!.dealPrice, '80.00');
    assert.equal(session.getSnapshot().draft.settlements.length, 1);
    assert.equal(session.getSnapshot().draft.settlements[0]!.amount, '50.00');
    session.dispose();
});
test('re-selecting same-tier customer preserves DISCOUNT pricingRule', async () => {
    const retailA = ref(11, { priceTier: 'retail_price' });
    const retailB = ref(22, { priceTier: 'retail_price' });
    const { session } = setup({
        async readSalesReferences(query) {
            if (query.kind === 'hall') return page([hall]);
            if (query.kind === 'warehouse') return page([ref(10, { hallId, hallName: 'TEST hall' })]);
            if (query.kind === 'customer') return page([retailA, retailB]);
            return page([ref(11)]);
        },
        async readProducts() { return page([{ ...product, retailPrice: '100.00', customerPrice: '100.00' }]); },
    }, '100.00');
    await fill(session);
    session.updateLine(sku.id, { quantity: '1', pricingRule: 'DISCOUNT', discount: '8' });
    await session.openPicker('customer');
    assert.equal(await session.applyCustomerSelection(retailB.id, false), true);
    const line = session.getSnapshot().draft.lines[0]!;
    assert.equal(line.pricingRule, 'DISCOUNT');
    assert.equal(line.discount, '8');
    session.dispose();
});
test('applyCustomerSelection(recalculate) aborts switch when product price refresh fails', async () => {
    const retailCustomer = ref(11, { priceTier: 'retail_price' });
    const wholesaleCustomer = ref(21, { priceTier: 'wholesale5_price' });
    const { session } = setup({
        async readSalesReferences(query) {
            if (query.kind === 'hall') return page([hall]);
            if (query.kind === 'warehouse') return page([ref(10, { hallId, hallName: 'TEST hall' })]);
            if (query.kind === 'customer') return page([retailCustomer, wholesaleCustomer]);
            return page([ref(11)]);
        },
        async readProducts(query) {
            if (query.customerId === wholesaleCustomer.id) throw new Error('network error');
            return page([{ ...product, retailPrice: '100.00', customerPrice: '100.00' }]);
        },
    }, '100.00');
    await fill(session);
    session.updateLine(sku.id, { quantity: '1', dealPrice: '100.00' });
    await session.openPicker('customer');
    assert.equal(await session.applyCustomerSelection(wholesaleCustomer.id, true), false);
    assert.equal(session.getSnapshot().draft.customer?.id, retailCustomer.id);
    assert.equal(session.getSnapshot().draft.lines[0]!.dealPrice, '100.00');
    assert.ok(session.getSnapshot().notice?.includes('取消客户切换'));
    session.dispose();
});
test('saveProposal retains persisted zero-amount existing settlement row', () => {
    const retailCustomer = ref(11, { priceTier: 'retail_price' });
    const method = ref(12), account = ref(13, { paymentMethodId: uuid(12) });
    const { session } = setup();
    const savedSettlementId = uuid(61);
    assert.equal(session.initializeFromSaved({
        businessType: 'SALE',
        businessDate: '2026-10-21',
        note: 'updated note',
        orderDiscount: '0.00',
        hall,
        customer: retailCustomer,
        salesperson: ref(11),
        warehouse: ref(10, { hallId, hallName: 'TEST hall' }),
        lines: [{ key: uuid(51), sku, product: { ...product, retailPrice: '100.00' }, quantity: '1', dealPrice: '0.00', pricingRule: 'UNIT_PRICE', discount: '', isGift: true, zeroConfirmed: false }],
        settlements: [{ key: savedSettlementId, method, account, direction: 'RECEIVE', amount: '0.00' }],
    }), true);
    const proposal = session.saveProposal(uuid(71), new Set([uuid(51)]), new Set([savedSettlementId]));
    assert.ok(proposal);
    assert.equal(proposal.settlements.length, 1);
    assert.equal(proposal.settlements[0]!.existingSettlementId, savedSettlementId);
    assert.equal(proposal.settlements[0]!.amount, '0.00');
    session.dispose();
});
test('clearing customer then selecting different tier prompts and freezes DISCOUNT lines when keeping prices', async () => {
    const retailCustomer = ref(11, { priceTier: 'retail_price' });
    const wholesaleCustomer = ref(21, { priceTier: 'wholesale5_price' });
    const { session } = setup({
        async readSalesReferences(query) {
            if (query.kind === 'hall') return page([hall]);
            if (query.kind === 'warehouse') return page([ref(10, { hallId, hallName: 'TEST hall' })]);
            if (query.kind === 'customer') return page([retailCustomer, wholesaleCustomer]);
            return page([ref(11)]);
        },
        async readProducts() { return page([{ ...product, retailPrice: '100.00', customerPrice: '100.00' }]); },
    }, '100.00');
    await fill(session);
    session.updateLine(sku.id, { quantity: '1', pricingRule: 'DISCOUNT', discount: '9' });
    session.clearReference('customer');
    await session.openPicker('customer');
    assert.equal(session.customerTierChangeRequiresPrompt(wholesaleCustomer.id), true);
    assert.equal(await session.applyCustomerSelection(wholesaleCustomer.id, false), true);
    const line = session.getSnapshot().draft.lines[0]!;
    assert.equal(line.pricingRule, 'UNIT_PRICE');
    assert.equal(line.dealPrice, '90.00');
    session.dispose();
});
test('stale in-flight customer price recalculation cannot overwrite a later customer selection', async () => {
    const retailCustomer = ref(11, { priceTier: 'retail_price' });
    const wholesaleA = ref(21, { priceTier: 'wholesale5_price' });
    const wholesaleB = ref(22, { priceTier: 'wholesale6_price' });
    let releaseFirst!: () => void;
    const { session } = setup({
        async readSalesReferences(query) {
            if (query.kind === 'hall') return page([hall]);
            if (query.kind === 'warehouse') return page([ref(10, { hallId, hallName: 'TEST hall' })]);
            if (query.kind === 'customer') return page([retailCustomer, wholesaleA, wholesaleB]);
            return page([ref(11)]);
        },
        async readProducts(query) {
            if (query.customerId === wholesaleA.id) {
                await new Promise<void>(resolve => { releaseFirst = resolve; });
                return page([{ ...product, retailPrice: '100.00', customerPrice: '80.00' }]);
            }
            if (query.customerId === wholesaleB.id) {
                return page([{ ...product, retailPrice: '100.00', customerPrice: '70.00' }]);
            }
            return page([{ ...product, retailPrice: '100.00', customerPrice: '100.00' }]);
        },
    }, '100.00');
    await fill(session);
    session.updateLine(sku.id, { quantity: '1', dealPrice: '100.00' });
    await session.openPicker('customer');
    const firstSwitch = session.applyCustomerSelection(wholesaleA.id, true);
    await new Promise(resolve => setTimeout(resolve, 10));
    await session.openPicker('customer');
    assert.equal(await session.applyCustomerSelection(wholesaleB.id, true), true);
    assert.equal(session.getSnapshot().draft.customer?.id, wholesaleB.id);
    assert.equal(session.getSnapshot().draft.lines[0]!.dealPrice, '70.00');
    releaseFirst();
    assert.equal(await firstSwitch, false);
    assert.equal(session.getSnapshot().draft.customer?.id, wholesaleB.id);
    assert.equal(session.getSnapshot().draft.lines[0]!.dealPrice, '70.00');
    session.dispose();
});
test('switching between same-tier non-retail customers refreshes lastDealPrice/lastDealDate without leaking previous customer history', async () => {
    const wholesaleA = ref(21, { priceTier: 'wholesale5_price', isHallDefaultCustomer: false });
    const wholesaleB = ref(22, { priceTier: 'wholesale5_price', isHallDefaultCustomer: false });
    const { session } = setup({
        async readSalesReferences(query) {
            if (query.kind === 'hall') return page([hall]);
            if (query.kind === 'warehouse') return page([ref(10, { hallId, hallName: 'TEST hall' })]);
            if (query.kind === 'customer') return page([wholesaleA, wholesaleB]);
            return page([ref(11)]);
        },
        async readProducts(query) {
            if (query.customerId === wholesaleA.id) {
                return page([{ ...product, retailPrice: '100.00', customerPrice: '80.00', lastDealPrice: '75.00', lastDealDate: '2026-11-01' }]);
            }
            if (query.customerId === wholesaleB.id) {
                return page([{ ...product, retailPrice: '100.00', customerPrice: '80.00', lastDealPrice: '82.00', lastDealDate: '2026-11-15' }]);
            }
            return page([{ ...product, retailPrice: '100.00', customerPrice: '100.00' }]);
        },
    }, '100.00');
    await session.openPicker('hall');
    await session.select(hall.id);
    await session.openPicker('customer');
    await session.select(wholesaleA.id);
    await session.openEntryPicker('OUT', 'product');
    await session.selectProductWithAutoSpecs(product.id);
    assert.equal(session.getSnapshot().entries.OUT[0]!.product?.lastDealPrice, '75.00');
    assert.equal(session.getSnapshot().entries.OUT[0]!.product?.lastDealDate, '2026-11-01');
    const entryKey = session.getSnapshot().entries.OUT[0]!.key;
    session.updateEntry('OUT', { pricingRule: 'DISCOUNT', discount: '8' }, entryKey);
    await session.openPicker('customer');
    assert.equal(await session.applyCustomerSelection(wholesaleB.id, false), true);
    assert.equal(session.getSnapshot().draft.customer?.id, wholesaleB.id);
    assert.equal(session.getSnapshot().entries.OUT[0]!.product?.lastDealPrice, '82.00');
    assert.equal(session.getSnapshot().entries.OUT[0]!.product?.lastDealDate, '2026-11-15');
    assert.equal(session.getSnapshot().entries.OUT[0]!.pricingRule, 'DISCOUNT');
    assert.equal(session.getSnapshot().entries.OUT[0]!.discount, '8');
    session.dispose();
});
test('barcode scan hydrates minimumPrice so salesperson below-minimum check catches scanned lines before save', async () => {
    const { session } = setup({
        async readBarcode(query) {
            return { state: 'FOUND', barcode: query.barcode, binding: { id: uuid(80), kind: 'MAIN' }, sku };
        },
        async readProducts() {
            return page([{ ...product, retailPrice: '500.00', minimumPrice: '380.00' }]);
        },
    });
    const scanner = session.createScanner('OUT');
    assert.equal(await scanner.scan('0000123'), true);
    const scannedLine = session.getSnapshot().draft.lines[0]!;
    assert.equal(scannedLine.product.minimumPrice, '380.00');
    session.updateLine(scannedLine.key, { dealPrice: '300.00' });
    const below = salesProposalBelowMinimumLines(session.getSnapshot().draft, session.getSnapshot().entries, session.getSnapshot().lineEdit);
    assert.equal(below.length, 1);
    assert.equal(below[0]!.minimumPrice, '380.00');
    scanner.dispose();
    session.dispose();
});
test('barcode scan auto-fills dealPrice for non-retail customer using history or wholesale tier price', async () => {
    const wholesaleCust = ref(21, { priceTier: 'wholesale5_price', isHallDefaultCustomer: false });
    const { session } = setup({
        async readSalesReferences(query) {
            if (query.kind === 'hall') return page([hall]);
            if (query.kind === 'customer') return page([wholesaleCust]);
            return page([ref(11)]);
        },
        async readBarcode(query) {
            return { state: 'FOUND', barcode: query.barcode, binding: { id: uuid(80), kind: 'MAIN' }, sku };
        },
        async readProducts() {
            return page([{ ...product, retailPrice: '500.00', customerPrice: '144.00', priceFallbackToRetail: false, lastDealPrice: '139.00', lastDealDate: '2026-11-05' }]);
        },
    });
    await session.openPicker('customer');
    await session.select(wholesaleCust.id);
    const scanner = session.createScanner('OUT');
    assert.equal(await scanner.scan('0000123'), true);
    const scannedLine = session.getSnapshot().draft.lines[0]!;
    assert.equal(scannedLine.dealPrice, '139.00');
    assert.equal(pricing.productReferencePrice(scannedLine.product), '500.00');
    scanner.dispose();
    session.dispose();
});
test('customer exceeding credit limit still auto-fills historical dealPrice without interruption', async () => {
    const overLimitCustomer = ref(22, {
        name: '范文虎',
        priceTier: 'wholesale5_price',
        creditLimit: '10000.00',
        balance: '15000.00',
        isHallDefaultCustomer: false,
    });
    const { session } = setup({
        async readSalesReferences(query) {
            if (query.kind === 'hall') return page([hall]);
            if (query.kind === 'customer') return page([overLimitCustomer]);
            return page([ref(11)]);
        },
        async readProducts(query) {
            assert.equal(query.customerId, overLimitCustomer.id);
            return page([{ ...product, retailPrice: '500.00', customerPrice: '180.00', priceFallbackToRetail: false, lastDealPrice: '168.00', lastDealDate: '2026-12-01' }]);
        },
    });
    await session.openPicker('customer');
    assert.equal(await session.select(overLimitCustomer.id), true);
    const entryKey = session.getSnapshot().entries.OUT[0]!.key;
    await session.openEntryPicker('OUT', 'product', entryKey);
    assert.equal(await session.select(product.id), true);
    const entry = session.getSnapshot().entries.OUT[0]!;
    assert.equal(entry.dealPrice, '168.00');
    assert.equal(entry.product?.lastDealPrice, '168.00');
    assert.equal(entry.product?.lastDealDate, '2026-12-01');
    const money = pricing.salesProposalMoney({
        ...session.getSnapshot().draft,
        lines: [{ ...entry, product: entry.product! }],
    });
    const credit = pricing.salesProposalCreditStatus(session.getSnapshot().draft, money);
    assert.equal(credit.overLimit, true);
    assert.equal(session.getSnapshot().notice, null);
    session.dispose();
});
test('SALESPERSON requires nonzero settlement for nonzero SALE and allows negative SALE quantities for exchanges', async () => {
    const context = new ReadContext({ accountId: uuid(99), sessionRevision: 'test', permissionRevision: 'test', role: 'SALESPERSON', roles: ['SALESPERSON'] });
    const scope = context.createScope('sales');
    const reader: SalesProposalReader = {
        async readSalesReferences(query) {
            if (query.kind === 'hall') return page([hall]);
            if (query.kind === 'warehouse') return page([ref(10, { hallId, hallName: 'TEST hall' })]);
            if (query.kind === 'paymentMethod') return page([ref(12)]);
            if (query.kind === 'paymentAccount') return page([ref(13, { paymentMethodId: entityId('paymentMethod', uuid(12)), paymentMethodName: 'TEST method' })]);
            return page([ref(11)]);
        },
        async readProducts() { return page([product]); },
        async readProductSkus() { return page([sku]); },
    };
    const session = new SalesProposalSession(scope, reader);
    try {
        await fill(session);
        const first = session.getSnapshot().draft.lines[0]!.key;
        session.updateLine(first, { quantity: '1', dealPrice: '100.00' });
        // Empty settlement is rejected for SALESPERSON
        assert.equal(session.validate(), null);
        assert.equal(session.saveProposal(null), null);
        assert.match(session.getSnapshot().errors.join(' '), /营业员不允许挂账填 0/);
        // Explicit 0.00 settlement is also rejected for SALESPERSON
        session.updateSignedSettlement(null, '0.00');
        assert.equal(session.validate(), null);
        assert.equal(session.saveProposal(null), null);
        assert.match(session.getSnapshot().errors.join(' '), /营业员不允许挂账填 0/);
        // Filling payment method, account and nonzero amount succeeds
        const settleKey = session.getSnapshot().draft.settlements[0]!.key;
        await session.openPaymentPicker(settleKey, 'paymentMethod');
        await session.select(uuid(12));
        await session.openPaymentPicker(settleKey, 'paymentAccount');
        await session.select(uuid(13));
        session.updateSignedSettlement(settleKey, '100.00');
        assert.ok(session.validate());
        assert.ok(session.saveProposal(null));
        // Negative quantity + negative refund settlement on SALE (exchange) succeeds
        await session.openPicker('product');
        await session.select(product.id);
        await session.select(sku.id, '-1');
        session.closePicker();
        const negKey = session.getSnapshot().draft.lines.at(-1)!.key;
        session.updateLine(negKey, { dealPrice: '150.00' });
        session.updateSignedSettlement(settleKey, '-50.00');
        const saved = session.saveProposal(null);
        assert.ok(saved);
        assert.equal(saved.settlements[0]?.direction, 'REFUND');
        assert.equal(saved.settlements[0]?.amount, '50.00');
    } finally {
        context.clear();
    }
});
test('selectMultipleSizes creates multiple lines in one shot and resets entry row', async () => {
    const sizeM = entityId('size', uuid(71)), sizeL = entityId('size', uuid(72)), sizeXL = entityId('size', uuid(73));
    const skuM: CurrentFormSku = { ...sku, id: entityId('sku', uuid(81)), sizeId: sizeM, sizeName: '170/M' };
    const skuL: CurrentFormSku = { ...sku, id: entityId('sku', uuid(82)), sizeId: sizeL, sizeName: '175/L' };
    const { session, context } = setup({
        async readProductSkus() { return page([skuM, skuL]); },
        async readSizeGroups() {
            return { page: 1, pageSize: 20, total: 1, items: [{ id: entityId('sizeGroup', uuid(8)), name: '常规码', enabled: true, version: 1 as never, createdAt: null, updatedAt: null, sizes: [{ id: sizeM, name: '170/M', displayOrder: 1, enabled: true }, { id: sizeL, name: '175/L', displayOrder: 2, enabled: true }, { id: sizeXL, name: '180/XL', displayOrder: 3, enabled: true }] }] };
        },
    });
    try {
        await session.openPicker('hall');
        await session.select(hall.id);
        const key = session.getSnapshot().entries.OUT[0]!.key;
        await session.openEntryPicker('OUT', 'product', key);
        await session.select(product.id);
        await session.openEntryPicker('OUT', 'sku', key);
        assert.equal(session.selectSpec('color', sku.colorId), true);
        await session.openEntryPicker('OUT', 'sku', key);
        assert.equal(session.selectSpec('fit', sku.fitId), true);
        session.updateEntry('OUT', { quantity: '2', dealPrice: '199.00' }, key);
        await session.openEntryPicker('OUT', 'sku', key);
        const result = session.selectMultipleSizes([sizeM, sizeL, sizeXL]);
        assert.equal(result.ok, true);
        assert.equal(result.count, 3);
        assert.ok(result.firstKey);
        const lines = session.getSnapshot().draft.lines;
        assert.equal(lines.length, 3);
        assert.deepEqual(lines.map(row => row.sku ? row.sku.sizeName : row.specification.size.name), ['170/M', '175/L', '180/XL']);
        assert.deepEqual(lines.map(row => [row.quantity, row.dealPrice]), [['2', '199.00'], ['2', '199.00'], ['2', '199.00']]);
        assert.equal(session.getSnapshot().entries.OUT[0]?.product, null);
    } finally {
        context.clear();
    }
});

import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { build } from 'esbuild';
import { JSDOM } from 'jsdom';
const here = path.dirname(fileURLToPath(import.meta.url));
const temporary = await mkdtemp(path.join(here, '.projection-tests-'));
const dom = new JSDOM('<!doctype html><div id="root"></div>', { url: 'https://synthetic.test/' });
for (const key of ['window', 'document', 'HTMLElement', 'Node', 'Event', 'MouseEvent', 'KeyboardEvent'])
    Object.defineProperty(globalThis, key, { configurable: true, value: dom.window[key] });
// JSDOM has no native dialog implementation; only its open/close boundary is simulated.
dom.window.HTMLDialogElement.prototype.showModal = function () { this.setAttribute('open', ''); };
dom.window.HTMLDialogElement.prototype.close = function () { this.removeAttribute('open'); };
globalThis.IS_REACT_ACT_ENVIRONMENT = true;
let root;
let act;
try {
    const output = path.join(temporary, 'entry.mjs');
    await build({ entryPoints: [path.join(here, 'display-projection-entry.tsx')], outfile: output, bundle: true, platform: 'node', format: 'esm', packages: 'external', jsx: 'automatic', logLevel: 'warning' });
    const entry = await import(pathToFileURL(output).href);
    ({ act } = entry);
    const { createElement, createRoot, InventoryMatrix, defaultDisplaySettings, makeSyntheticInventoryProduct, emptyInventoryFilter, testLayout, testViewport } = entry;
    const host = document.getElementById('root');
    root = createRoot(host);
    const original = makeSyntheticInventoryProduct(1, emptyInventoryFilter());
    const other = { ...structuredClone(original), id: 'DIFFERENT-REAL-PRODUCT' };
    const data = { page: 2, pageSize: 100, exactTotalProducts: 102, products: [original, other], warehouseLabels: ['测试总仓', '测试门店仓'], allMatchesTotal: { knownQuantity: '9999999999999999999999', completeness: 'complete', unknownCells: 0 }, readReference: 'TEST-PROJECTION-READ' };
    const before = structuredClone(data);
    const calls = [];
    let props = { data, settings: defaultDisplaySettings, collapsedProducts: new Set(), collapsedColors: new Set(), actions: { onOpenCell: target => calls.push(target), onViewProduct: target => calls.push(target) } };
    const draw = () => root.render(createElement(InventoryMatrix, props));
    props.toggleProduct = id => { const next = new Set(props.collapsedProducts); if (next.has(id))
        next.delete(id);
    else
        next.add(id); props = { ...props, collapsedProducts: next }; draw(); };
    props.toggleColor = id => { const next = new Set(props.collapsedColors); if (next.has(id))
        next.delete(id);
    else
        next.add(id); props = { ...props, collapsedColors: next }; draw(); };
    const render = async () => { await act(async () => draw()); };
    const click = async (element) => { assert.ok(element); await act(async () => element.click()); };
    const productRows = id => [...host.querySelectorAll('.mx-detail-row')].filter(row => row.dataset.inventoryProduct === id);
    const button = label => [...host.querySelectorAll('button')].find(element => element.getAttribute('aria-label') === label);
    await render();
    assert.equal(productRows(original.id).length, 4, 'Two colors × actual two warehouses, not eight hidden-FIT rows');
    assert.equal(productRows(other.id).length, 4, 'Matching code/name cannot merge different product identities');
    assert.equal(host.querySelectorAll('.mx-product-row').length, 2);
    assert.equal(host.querySelectorAll('.mx-product-identity').length, 8, 'Frozen Demo repeats product identity per row, without rowspan');
    assert.equal(host.querySelector('[rowspan]'), null);
    assert.equal(host.querySelectorAll('th[data-size-id]').length, original.sizes.length);
    assert.deepEqual([...host.querySelectorAll('th[data-size-id]')].map(element => element.textContent), original.sizes.map(size => size.label));
    assert.doesNotMatch(host.textContent, /Y版（修身）|A版（标准）/);
    const firstRow = productRows(original.id)[0];
    const merged = firstRow.querySelectorAll('.mx-stock')[1];
    assert.equal(merged.textContent, '1', '-2 + 3 is exact, not clamped');
    assert.equal(merged.dataset.inventorySourceCount, '2');
    assert.equal(merged.tagName, 'SPAN');
    assert.equal(merged.getAttribute('role'), 'button');
    assert.equal(merged.getAttribute('aria-disabled'), 'false');
    assert.match(merged.title, /选择要查看的版型资料/);
    assert.match(merged.getAttribute('aria-label'), /选择要查看的版型资料/);
    await click(merged);
    assert.equal(calls.length, 0, 'Opening a merged cell must not dispatch the first SKU');
    let choice = host.querySelector('dialog.inventory-source-choice[open]');
    assert.ok(choice);
    assert.equal(choice.querySelectorAll('button').length, 3);
    await click([...choice.querySelectorAll('button')].at(-1));
    assert.equal(calls.length, 0);
    assert.equal(host.querySelector('dialog'), null);
    await click(merged);
    choice = host.querySelector('dialog[open]');
    await act(async () => choice.dispatchEvent(new Event('cancel', { cancelable: true })));
    assert.equal(calls.length, 0);
    assert.equal(host.querySelector('dialog'), null);
    await click(merged);
    choice = host.querySelector('dialog[open]');
    const choices = [...choice.querySelectorAll('button')];
    assert.ok(choices[0].textContent.includes(original.colorFits[0].fit.label));
    assert.ok(choices[1].textContent.includes(original.colorFits[1].fit.label));
    await click(choices[1]);
    assert.equal(calls.length, 1);
    assert.equal(host.querySelector('dialog'), null);
    assert.deepEqual(calls[0], { productId: original.id, productLabel: `${original.code} ${original.name}`, color: original.colorFits[1].color, fit: original.colorFits[1].fit, warehouse: original.colorFits[1].rows[0].warehouse, size: original.sizes[1], skuId: original.colorFits[1].rows[0].cells[original.sizes[1].id].skuId, readReference: data.readReference });
    assert.equal(firstRow.querySelectorAll('.mx-absent').length, 4);
    assert.ok([...host.querySelectorAll('.mx-absent')].every(element => !element.closest('button')));
    assert.equal(firstRow.querySelector('.mx-total-cell').textContent.replaceAll(',', ''), String(BigInt(original.colorFits[0].rows[0].total.knownQuantity) + BigInt(original.colorFits[1].rows[0].total.knownQuantity)));
    assert.equal(host.querySelector('.mx-product-total .mx-total-cell').textContent.replaceAll(',', ''), original.total.knownQuantity);
    console.log('PASS default hidden FIT: real product identities remain separate; color/warehouse rows aggregate exactly, full size columns and repeated product labels remain, multi-SKU cells cannot dispatch an arbitrary source.');
    await click(button('折叠TEST-001测试蓝'));
    assert.equal(productRows(original.id).length, 2);
    assert.equal(productRows(other.id).length, 4);
    assert.equal(host.querySelector('.mx-color-total.mx-folded .mx-total-cell').textContent.replaceAll(',', ''), String(BigInt(original.colorFits[0].total.knownQuantity) + BigInt(original.colorFits[1].total.knownQuantity)));
    props = { ...props, settings: { ...defaultDisplaySettings, fit: true } };
    await render();
    assert.equal(productRows(original.id).length, 8, 'Projected fold identity cannot hide canonical FIT groups');
    assert.match(host.textContent, /Y版（修身）/);
    assert.match(host.textContent, /A版（标准）/);
    const negative = productRows(original.id)[0].querySelector('.minus .iw-number');
    assert.equal(negative.textContent, '-2');
    assert.equal(negative.getAttribute('aria-disabled'), 'false');
    await click(negative);
    assert.equal(calls.length, 2);
    assert.deepEqual(calls[1], { productId: original.id, productLabel: `${original.code} ${original.name}`, color: original.colorFits[0].color, fit: original.colorFits[0].fit, warehouse: original.colorFits[0].rows[0].warehouse, size: original.sizes[1], skuId: original.colorFits[0].rows[0].cells[original.sizes[1].id].skuId, readReference: data.readReference });
    props = { ...props, settings: defaultDisplaySettings, collapsedColors: new Set() };
    await render();
    assert.equal(productRows(original.id).length, 4);
    assert.deepEqual(data, before, 'FIT toggles and folds never change canonical facts, page boundaries or server-wide summary');
    console.log('PASS FIT toggle and folding: show FIT restores real groups/text and exact original cell target; hide FIT reprojects without changing stock facts or server pagination/summary.');
    const single = makeSyntheticInventoryProduct(1, { ...emptyInventoryFilter(), fits: [original.colorFits[1].fit] });
    props = { ...props, data: { ...data, products: [single] } };
    await render();
    const sole = host.querySelector('.mx-stock');
    assert.equal(sole.dataset.inventorySourceCount, '1');
    assert.equal(sole.getAttribute('aria-disabled'), 'false');
    await click(sole);
    assert.equal(calls.length, 3);
    assert.equal(calls[2].fit.id, original.colorFits[1].fit.id);
    assert.equal(calls[2].skuId, single.colorFits[0].rows[0].cells[single.sizes[0].id].skuId);
    assert.equal(calls[2].readReference, data.readReference);
    console.log('PASS single-source projected cells open only their one real source FIT/SKU/warehouse, without synthetic identities.');
    const controller = new AbortController();
    props = { ...props, windowing: { scope: { signal: controller.signal }, layout: testLayout(), viewport: testViewport(), sectionGap: 12, onScrollRequest: () => { } } };
    await render();
    assert.equal(host.querySelector('[data-inventory-windowed]'), null, 'Hidden FIT deliberately retains safe eager rendering until projection window geometry is supported');
    assert.ok(host.querySelector('.mx-stock'));
    await act(async () => controller.abort());
    assert.equal(host.textContent, '', 'The safe eager fallback still respects scope aborts');
    console.log('PASS hidden-FIT opt-in window fallback: eager projection stays explicit and scope abort removes all facts. No browser/layout or large-table performance acceptance is claimed.');
    // SOURCE636 normal copied matrix: declared geometry only, not a browser timing measurement.
    await act(async () => root.unmount());
    root = null;
    for (const key of ['getComputedStyle'])
        Object.defineProperty(globalThis, key, { configurable: true, value: dom.window[key] });
    globalThis.requestAnimationFrame = callback => setTimeout(() => callback(performance.now()), 0);
    globalThis.cancelAnimationFrame = clearTimeout;
    globalThis.ResizeObserver = class {
        observe() { }
        disconnect() { }
        unobserve() { }
    };
    Object.defineProperty(HTMLElement.prototype, 'clientWidth', { configurable: true, get() { return 1200; } });
    Object.defineProperty(HTMLElement.prototype, 'clientHeight', { configurable: true, get() { return 240; } });
    HTMLElement.prototype.getBoundingClientRect = function () { const width = this.tagName === 'TH' ? ([300, 116, 152][this.cellIndex] ?? 76) : 300, height = this.tagName === 'TR' ? 36 : 32; return { x: 0, y: 0, top: 0, left: 0, right: width, bottom: height, width, height, toJSON() { return this; } }; };
    const copiedOutput = path.join(temporary, 'copied-matrix.mjs');
    await build({ stdin: { contents: "export {InventoryMatrix,defaults} from './matrix.tsx';", resolveDir: path.resolve(here, '../../app/runtime/inventory'), sourcefile: 'copied-test.tsx', loader: 'tsx' }, outfile: copiedOutput, bundle: true, platform: 'node', format: 'esm', packages: 'external', jsx: 'automatic', logLevel: 'warning' });
    const copied = await import(pathToFileURL(copiedOutput).href);
    const viewport = document.createElement('div');
    document.body.append(viewport);
    const copiedCalls = [];
    let copiedProps = { visible: true, data: { ...data, products: [original, { ...other, sizeGroup: { id: 'OTHER-GROUP', label: '另一完整尺码组' } }] }, settings: { ...copied.defaults, subtotal: true, total: true }, viewport: { current: viewport }, foldProducts: new Set(), foldColors: new Set(), toggleProduct: id => { copiedProps = { ...copiedProps, foldProducts: new Set([id]) }; redraw(); }, toggleColor() { }, onCell: targets => copiedCalls.push(targets), onProduct() { } };
    root = createRoot(host);
    const redraw = () => root.render(createElement(copied.InventoryMatrix, copiedProps));
    await act(async () => { redraw(); await new Promise(resolve => setTimeout(resolve, 30)); });
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 30)); });
    assert.ok(host.querySelector('[data-inventory-windowed=measured]'));
    assert.equal(copiedCalls.length, 0);
    const copiedCell = [...host.querySelectorAll('.iw-number')].find(element => element.textContent === '1');
    assert.ok(copiedCell);
    await click(copiedCell);
    assert.equal(copiedCalls.length, 1);
    assert.equal(copiedCalls[0].length, 2);
    assert.deepEqual(copiedCalls[0].map(x => x.skuId), [original.colorFits[0].rows[0].cells[original.sizes[1].id].skuId, original.colorFits[1].rows[0].cells[original.sizes[1].id].skuId]);
    assert.ok(copiedCalls[0].every(x => x.readReference === data.readReference && x.productId === original.id && x.warehouse.id === original.colorFits[0].rows[0].warehouse.id));
    await click(host.querySelector('[data-runtime-fold="p:' + original.id + '"]'));
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 25)); });
    assert.ok(host.querySelector('.mx-folded'));
    assert.deepEqual(data, before, 'projection and copied matrix never mutate canonical page');
    viewport.remove();
    console.log('PASS SOURCE636 copied window model/matrix hidden FIT: visible exact sum/click real dual SKU and readReference, multigroup input, fold total, canonical identity preserved. Synthetic geometry only.');
}
finally {
    if (root && act)
        await act(async () => root.unmount());
    dom.window.close();
    await rm(temporary, { recursive: true, force: true });
}

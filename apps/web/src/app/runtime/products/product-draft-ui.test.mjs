/** Isolated synthetic DOM only. Does not prove real host/API/DB/browser connection. */
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { build } from 'esbuild';
import { JSDOM } from 'jsdom';
const here = path.dirname(fileURLToPath(import.meta.url)), temp = await mkdtemp(path.join(here, '.draft-ui-'));
const dom = new JSDOM('<div id="host"></div>', { url: 'https://synthetic.invalid', pretendToBeVisual: true });
for (const key of ['window', 'document', 'HTMLElement', 'HTMLInputElement', 'HTMLDialogElement', 'HTMLTextAreaElement', 'HTMLSelectElement', 'HTMLButtonElement', 'HTMLIFrameElement', 'HTMLFormElement', 'Node', 'Event', 'MouseEvent', 'KeyboardEvent', 'Element', 'SVGElement', 'MutationObserver', 'ShadowRoot', 'getComputedStyle', 'requestAnimationFrame', 'cancelAnimationFrame', 'localStorage'])
    Object.defineProperty(globalThis, key, { configurable: true, value: dom.window[key] });
Object.defineProperty(globalThis, 'navigator', { configurable: true, value: dom.window.navigator });
dom.window.matchMedia = media => ({ matches: false, media, addListener() { }, removeListener() { }, addEventListener() { }, removeEventListener() { } });
globalThis.pageXOffset = 0;
globalThis.pageYOffset = 0;
globalThis.innerWidth = 1470;
globalThis.innerHeight = 724;
dom.window.scrollTo = () => { };
class ResizeObserver {
    observe() { }
    unobserve() { }
    disconnect() { }
}
globalThis.ResizeObserver = dom.window.ResizeObserver = ResizeObserver;
dom.window.HTMLCanvasElement.prototype.getContext = () => ({ measureText: text => ({ width: String(text).length * 7 }) });
globalThis.IS_REACT_ACT_ENVIRONMENT = true;
let root;
try {
    const target = path.join(temp, 'test.mjs');
    await build({ stdin: { contents: "export {createElement,act} from 'react';export {createRoot} from 'react-dom/client';export {EditorBarcodes} from './editor-barcodes.tsx';export {SpecSelection} from './editor-fields.tsx';export {ProductPhotos} from './photos.tsx';export {ProductCandidatePreview} from './preview.tsx';export {ReadContext} from '../../../loading/read-scope.ts';export {createProductHttpReader} from '../../../transport/product-http-reader.ts';export {CandidateSelect} from '../inventory/candidates.tsx';export {ProductFilter} from './filters.tsx';export {ProposalPopup} from '../documents/proposal-picker.tsx';export {TransferProducts} from '../documents/transfer-proposal-form.tsx';", resolveDir: here, sourcefile: 'test.tsx', loader: 'tsx' }, outfile: target, bundle: true, platform: 'browser', format: 'esm', jsx: 'automatic', external: ['react', 'react-dom', 'react-dom/*'], banner: { js: "import {createRequire} from 'node:module';const require=createRequire(import.meta.url);" }, plugins: [{ name: 'test-css', setup(b) { b.onResolve({ filter: /\.css(?:\?inline)?$/ }, a => ({ path: a.path, namespace: 'css' })); b.onLoad({ filter: /.*/, namespace: 'css' }, () => ({ loader: 'js', contents: 'export default "";' })); } }], logLevel: 'warning' });
    const { createElement: h, act, createRoot, EditorBarcodes, SpecSelection, ProductPhotos, ProductCandidatePreview, ReadContext, createProductHttpReader, CandidateSelect, ProductFilter, ProposalPopup, TransferProducts } = await import(pathToFileURL(target).href);
    const host = document.getElementById('host'), context = new ReadContext({ accountId: '00000000-0000-4000-8000-000000000001', sessionRevision: '1', permissionRevision: '1', role: 'ADMIN' }), scope = context.createScope('draft-ui');
    const settle = async () => { for (let i = 0; i < 4; i++)
        await act(async () => new Promise(r => setTimeout(r, 20))); };
    const mount = async (element) => { root = createRoot(host); await act(async () => root.render(element)); await settle(); };
    const unmount = async () => { await act(async () => root.unmount()); root = null; };
    let writes = 0;
    const names = new Map([['c', '上青色'], ['f', 'A版（标准）'], ...Array.from({ length: 11 }, (_, i) => ['s' + i, i === 10 ? '无尺码' : '尺码' + i])]);
    const axes = { colorIds: ['c'], fitIds: ['f'], sizeIds: Array.from({ length: 11 }, (_, i) => 's' + i) }, before = JSON.stringify(axes);
    await mount(h(EditorBarcodes, { active: true, canSupplement: false, skus: [], barcodes: [], draft: [], names, change: () => writes++, preview: axes }));
    assert.equal(host.querySelectorAll('tbody tr[data-draft-spec]').length, 11, 'selected draft combinations render before SAVE');
    for (const row of host.querySelectorAll('tbody tr')) {
        assert.equal(row.children[3].textContent, '未生成');
        assert.equal(row.children[4].textContent, '—');
        assert.equal(row.querySelector('button'), null, 'draft tuples have no persisted-SKU operations');
    }
    assert.equal(JSON.stringify(axes), before);
    assert.equal(writes, 0);
    assert.doesNotMatch(host.textContent, /共 0 条/);
    await unmount();
    // Existing persisted tuples and raw barcodes remain exactly on the original path.
    const native = { id: 'native', expectedVersion: 4, skuCode: 'ORIGINAL', colorId: 'c', fitId: 'f', sizeId: 's0', enabled: true }, barcode = { id: 'old', barcode: '0000123 ', colorId: 'c', fitId: 'f', sizeId: 's0', kind: 'MAIN', schemeId: null, enabled: false };
    await mount(h(EditorBarcodes, { active: true, skus: [native], barcodes: [barcode], draft: [], names, change: () => writes++ }));
    assert.equal(host.querySelector('tbody tr').dataset.draftSpec, undefined);
    assert.match(host.textContent, /0000123 /);
    assert.match(host.textContent, /停用/);
    assert.equal(writes, 0);
    await unmount();
    const choices = [{ id: 'c', name: '上青色', code: '01', parentId: null, version: 1 }, ...Array.from({ length: 181 }, (_, i) => ({ id: 'color-' + i, name: '颜色 ' + i, code: String(i + 100), parentId: null, version: 1 }))], candidateRequests = [];
    let releaseLate, lateSignal;
    await mount(h(SpecSelection, { scope, reader: { readCandidates: async (read) => { const { search, page, pageSize } = read.parameters; candidateRequests.push({ search, page }); const rows = choices.filter(row => !search || row.code.includes(search)), result = { ...read.parameters, total: rows.length, items: rows.slice((page - 1) * pageSize, page * pageSize) }; if (search === '280') {
                lateSignal = read.signal;
                return new Promise(resolve => { releaseLate = () => resolve(result); });
            } return result; } }, kind: 'colors', denied() { }, value: ['c', 'legacy'], labels: new Map([...names, ['legacy', '停用旧颜色']]), close() { }, save() { writes++; } }));
    const create = [...document.querySelectorAll('button')].find(button => button.textContent.trim() === '新增颜色');
    assert.ok(create, 'frozen source footer entry is never hidden');
    assert.equal(create.disabled, true);
    assert.match(create.title, /未提供|未接通/);
    assert.ok(![...document.querySelectorAll('button')].some(button => button.textContent.trim() === '加载更多'), 'no orphan paging button');
    const picker = document.querySelector('.pc-spec-picker');
    assert.match(picker.textContent, /停用旧颜色/, 'inactive selected label is retained without requiring a current result');
    await act(async () => picker.querySelector('.arco-select-view').click());
    await settle();
    assert.match(document.querySelector('.pc-spec-picker-count').textContent, /100 \/ 182/);
    const box = document.querySelector('.pc-spec-picker-options');
    Object.defineProperties(box, { scrollTop: { value: 2500, writable: true }, scrollHeight: { value: 2700 }, clientHeight: { value: 200 } });
    await act(async () => box.dispatchEvent(new Event('scroll', { bubbles: true })));
    await settle();
    assert.ok(candidateRequests.some(r => r.search === '' && r.page === 2), 'scroll requests next page of the same term');
    const search = picker.querySelector('input');
    const typeSearch = async (value) => { await act(async () => { Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(search, value); search.dispatchEvent(new Event('input', { bubbles: true })); }); await act(async () => new Promise(resolve => setTimeout(resolve, 230))); await settle(); };
    await typeSearch('280');
    assert.ok(releaseLate, 'remote search beyond the first page is dispatched');
    await typeSearch('100');
    assert.ok(lateSignal.aborted, 'new search aborts the old candidate read');
    assert.equal(document.querySelector('.pc-arco-modal [role=option]').textContent, '颜色 0');
    await act(async () => releaseLate());
    await settle();
    assert.equal(document.querySelector('.pc-arco-modal [role=option]').textContent, '颜色 0', 'late response does not replace current results');
    assert.match(picker.textContent, /停用旧颜色/);
    assert.equal(writes, 0);
    await unmount();
    await mount(h(ProductPhotos, { images: [], colors: [{ id: 'c', label: '上青色' }], scope, readOriginal: async () => { throw Error('not requested'); }, denied() { }, unavailableEditReason: '当前入口未接通图片暂存能力' }));
    const tiles = host.querySelectorAll('button[data-photo-add]');
    assert.equal(tiles.length, 5);
    assert.ok([...tiles].every(tile => tile.disabled));
    assert.equal(host.querySelector('input[type=file]'), null, 'no capability means no upload input');
    assert.equal(writes, 0);
    await unmount();
    const reads = [];
    await mount(h(ProductCandidatePreview, { productId: 'p', scope, portal: host, onAccessFailure() { }, reader: { readProductBasics: async (read) => { reads.push(['basic', read]); return { productId: 'p', code: 'SYN', name: '合成', categoryLabel: '西服', yearLabel: null, seasonLabel: '秋', supplierLabel: '合成供应商', systemCode: null, retailPrice: '568.00' }; }, readProductImages: async (read) => { reads.push(['images', read]); return { productId: 'p', images: [] }; }, readProductSpecifications: async (read) => { reads.push(['specs', read]); return { productId: 'p', sizeGroup: null, colors: [{ id: 'c', label: '青' }], fits: [{ id: 'f', label: 'A版（标准）' }], sizes: [], skus: [] }; }, readProductImage: async () => { throw Error('original not requested'); } } }));
    assert.deepEqual(reads.map(x => x[0]).sort(), ['basic', 'images', 'specs']);
    assert.ok(reads.every(x => x[1].parameters.productId === 'p' && x[1].identity.accountId === scope.identity.accountId));
    const fields = [...host.querySelectorAll('.inv-preview-field')];
    assert.deepEqual(fields.slice(0, 8).map(row => row.querySelector('small').textContent), ['款号', '商品名称', '颜色', '商品分类', '季节', '版型', '供应商', '零售价']);
    assert.match(fields[2].textContent, /1 色/);
    assert.match(fields[5].textContent, /A版（标准）/);
    assert.match(fields[7].textContent, /568.00/);
    assert.match(host.querySelector('style').textContent, /data-product-candidate-preview[\s\S]*grid-template-columns:repeat\(2,minmax\(0,1fr\)\)/);
    await unmount();
    // Unlike the former combined result, a slow image must not block descriptions.
    for (const change of ['complete', 'switch', 'revoke']) {
        const previewScope = context.createScope('progressive-' + change);
        let finish, imageSignal;
        const reader = {
            readProductBasics: async (read) => ({ productId: read.parameters.productId, code: read.parameters.productId === 'slow' ? 'SLOW-IMG' : 'NEXT-ITEM', name: '独立基础资料' }),
            readProductSpecifications: async () => ({ colors: [{ id: 'color' }], fits: [{ label: '合成版型' }] }),
            readProductImages: read => read.parameters.productId === 'slow' ? new Promise(resolve => { finish = resolve; imageSignal = read.signal; }) : Promise.resolve(null),
        };
        const make = productId => h(ProductCandidatePreview, { productId, scope: previewScope, portal: host, onAccessFailure() { assert.fail('unexpected denial'); }, reader });
        await mount(make('slow'));
        assert.ok(finish, 'image request started after facts');
        assert.match(host.textContent, /SLOW-IMG/);
        assert.match(host.textContent, /合成版型/);
        assert.match(host.textContent, /正在读取商品图片/);
        if (change === 'switch') {
            await act(async () => root.render(make('next')));
            await settle();
            assert.ok(imageSignal.aborted);
        }
        if (change === 'revoke') {
            await act(async () => previewScope.dispose());
            assert.ok(imageSignal.aborted);
        }
        await act(async () => finish({ images: [] }));
        await settle();
        assert.doesNotMatch(host.textContent, /正在读取商品图片/);
        if (change === 'switch') {
            assert.doesNotMatch(host.textContent, /SLOW-IMG|该商品尚未提供图片/);
            assert.match(host.textContent, /NEXT-ITEM/);
        }
        if (change === 'revoke')
            assert.doesNotMatch(host.textContent, /SLOW-IMG|合成版型|该商品尚未提供图片/);
        if (change === 'complete')
            assert.match(host.textContent, /该商品尚未提供图片/);
        await unmount();
        previewScope.dispose();
    }
    // Hold the first wave; assert the third request has not reached the transport.
    for (const transition of ['finish', 'target', 'scope']) {
        const boundedScope = context.createScope('bounded-' + transition), calls = [], resolvers = [];
        const initial = 'bounded-old', next = 'bounded-new';
        const wait = (branch, read) => {
            const id = read.parameters.productId;
            calls.push([branch, id, read.signal]);
            if (id === initial && branch !== 'images')
                return new Promise(resolve => resolvers.push(resolve));
            return Promise.resolve(null);
        };
        const reader = { readProductBasics: read => wait('basics', read), readProductImages: read => wait('images', read), readProductSpecifications: read => wait('specs', read) };
        const panel = productId => h(ProductCandidatePreview, { productId, scope: boundedScope, portal: host, onAccessFailure() { assert.fail('unexpected denial'); }, reader });
        await mount(panel(initial));
        assert.deepEqual(calls.map(([branch]) => branch), ['basics', 'specs']);
        if (transition === 'target') {
            await act(async () => root.render(panel(next)));
            await settle();
        }
        if (transition === 'scope') {
            await act(async () => boundedScope.dispose());
            assert.ok(calls[0][2].aborted);
        }
        await act(async () => resolvers.forEach(resolve => resolve(null)));
        await settle();
        assert.equal(calls.some(([branch, id]) => branch === 'images' && id === initial), transition === 'finish');
        if (transition === 'target') {
            assert.ok(calls[0][2].aborted);
            assert.deepEqual(calls.filter(([, id]) => id === next).map(([branch]) => branch), ['basics', 'specs', 'images']);
        }
        await unmount();
        boundedScope.dispose();
    }
    // Actual Fastify product routes, actual HTTP reader and mounted production preview.
    // Inject synthetic source rows; no socket, PostgreSQL, media bytes or real account.
    const { default: Fastify } = await import('fastify');
    const { createProductQueryHttpPlugin } = await import('../../../../../api/src/product-query-http.ts');
    const { DomainError } = await import('../../../../../../packages/domain/src/errors.ts');
    const { actor, sid } = await import('../../../../../../tests/support/synthetic-fixtures.ts');
    const productId = sid('product', 170), sizeGroup = sid('sizeGroup', 171);
    const imageId = sid('product', 172), colorId = sid('color', 173), fitId = sid('fit', 174), sizeId = sid('size', 175), skuId = sid('sku', 176);
    const traces = [], previewApi = Fastify({ logger: false });
    let imagesMode = 'missing-provider', specsMode = 'ready';
    previewApi.register(createProductQueryHttpPlugin({ authenticate: async () => actor, dependencies: {
            authorization: { async authorize(_who, intent) { if (intent.kind === 'specifications' && specsMode === 'forbidden')
                    throw new DomainError('FORBIDDEN', 'unsafe synthetic detail'); return { productId }; } },
            reader: {
                async readBasics() { return { productId, code: 'SYN-PREVIEW', name: '预览基础资料', categoryLabel: '西服', yearLabel: null, seasonLabel: '秋', supplierLabel: null, systemCode: null, retailPrice: '568.00' }; },
                async readImages() {
                    if (imagesMode === 'error')
                        throw Error('unsafe synthetic detail');
                    if (imagesMode === 'unready')
                        throw new DomainError('PRODUCT_MEDIA_NOT_READY', 'unsafe synthetic detail');
                    return { productId, productName: '预览基础资料', images: imagesMode === 'missing-provider' ? [{ id: imageId, productId, fileRef: 'SYNTHETIC/PRIVATE', mime: 'image/png', byteSize: 1n, displayOrder: 1 }] : [] };
                },
                async readSpecifications() {
                    if (specsMode === 'error')
                        throw Error('unsafe synthetic detail');
                    return { productId, sizeGroup: { id: sizeGroup, label: '标准尺码' }, colors: [{ id: colorId, label: '青' }],
                        fits: [{ id: fitId, label: '标准版' }], sizes: [{ id: sizeId, label: '165/S' }], skus: [{ id: skuId, colorId, fitId, sizeId }] };
                },
                async readImage() { assert.fail('preview must not request original media'); }
            }, media: null
        } }));
    const reader = createProductHttpReader({ origin: 'https://synthetic.invalid', basePath: '/api', fetch: async (url, init) => {
            const pathname = new URL(url).pathname.slice(4), kind = pathname.split('/').at(-2), started = performance.now();
            assert.equal(JSON.parse(init.body).productId, productId);
            const response = await previewApi.inject({ method: 'POST', url: pathname, payload: init.body, headers: { 'content-type': 'application/json' } });
            traces.push({ kind, status: response.statusCode, code: response.json()?.error?.code ?? null, ms: Number((performance.now() - started).toFixed(2)) });
            return new Response(response.body, { status: response.statusCode, headers: { 'content-type': 'application/json' } });
        } });
    try {
        await mount(h(ProductCandidatePreview, { productId, scope, portal: host, onAccessFailure() { assert.fail('media capability is not permission denial'); }, reader }));
        console.log('Preview first response batch: ' + JSON.stringify(traces));
        const failedPart = host.querySelector('[data-preview-source=images]');
        assert.ok(failedPart, 'identifies the failed product images branch');
        assert.equal(failedPart.dataset.previewHttpStatus, '501');
        assert.equal(failedPart.dataset.previewErrorCode, 'PRODUCT_MEDIA_NOT_IMPLEMENTED');
        assert.match(host.textContent, /预览基础资料/, 'successful basics remain usable');
        assert.match(host.textContent, /标准版/, 'successful specifications remain usable');
        assert.doesNotMatch(host.textContent, /unsafe synthetic detail|该商品尚未提供图片/);
        imagesMode = 'unready';
        await act(async () => host.querySelector('[data-preview-source=images] button').click());
        await settle();
        assert.equal(host.querySelector('[data-preview-source=images]').dataset.previewErrorCode, 'PRODUCT_MEDIA_NOT_READY');
        imagesMode = 'empty';
        specsMode = 'error';
        await act(async () => host.querySelector('[data-preview-source=images] button').click());
        await settle();
        assert.match(host.textContent, /该商品尚未提供图片/);
        assert.doesNotMatch(host.textContent, /0 色|标准版/);
        assert.equal(host.querySelector('[data-preview-source=specifications]').dataset.previewHttpStatus, '500');
        specsMode = 'ready';
        await act(async () => host.querySelector('[data-preview-source=specifications] button').click());
        await settle();
        assert.match(host.textContent, /标准版/);
        assert.equal(host.querySelector('[data-preview-source]'), null);
        assert.deepEqual(traces.filter(t => t.kind === 'images').map(t => t.status), [501, 503, 200, 200]);
        await unmount();
        // All four user entry components mount the SAME preview implementation; only candidate/HTTP facts are synthetic.
        const deniedInEntry = e => assert.fail('unexpected access error ' + e.code);
        const product = { id: productId, code: 'MS-001', name: '候选入口商品', sizeGroupId: sizeGroup, retailPrice: '568.00' };
        const candidates = { readCandidates: async (read) => ({ page: read.parameters.page, items: [{ ...product, label: 'MS-001 候选入口商品' }], exactTotal: 1, total: 1 }) };
        const session = { getSnapshot: () => ({ sizeGroups: { groups: [] } }), closePicker() { }, retry() { }, page() { } };
        const picker = { kind: 'product', search: 'MS', phase: 'ready', page: 1, result: { page: 1, pageSize: 20, exactTotal: 1n, items: [product] } };
        for (const entry of ['inventory', 'sales', 'transfer', 'products']) {
            imagesMode = 'missing-provider';
            specsMode = 'ready';
            const entryScope = context.createScope('preview-' + entry);
            let chosen;
            const choose = id => { chosen = id; };
            const fixture = { scope: entryScope, reader, productReader: reader, session, picker, choose, denied: deniedInEntry };
            const element = entry === 'sales' ? h(ProposalPopup, { ...fixture, owner: 'synthetic-sale' })
                : entry === 'transfer' ? h(TransferProducts, { ...fixture, compact: false, anchorWidth: 520, width: 850 })
                    : entry === 'inventory' ? h(CandidateSelect, { ...fixture, reader: candidates, onAccessFailure: deniedInEntry, kind: 'product', value: null, categoryIds: [], onChange() { } })
                        : h(ProductFilter, { ...fixture, reader: candidates, onAccessFailure: deniedInEntry, kind: 'product', value: null, onChange() { } });
            await mount(element);
            const surface = entry === 'inventory' || entry === 'products' ? host.firstElementChild.shadowRoot : host;
            if (surface !== host) {
                await act(async () => surface.querySelector('.arco-select-view').click());
                const input = surface.querySelector('input');
                await act(async () => { Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, 'MS'); input.dispatchEvent(new Event('input', { bubbles: true, composed: true })); });
                await act(async () => new Promise(resolve => setTimeout(resolve, 270)));
                await settle();
            }
            assert.match(surface.querySelector('[data-product-candidate-preview]')?.textContent ?? '', /预览基础资料/, entry + ' keeps authorized preview');
            assert.equal(surface.querySelector('[data-preview-source=images]')?.dataset.previewHttpStatus, '501', entry + ' marks failing endpoint');
            imagesMode = 'empty';
            await act(async () => surface.querySelector('[data-preview-source=images] button').click());
            await settle();
            assert.match(surface.querySelector('[data-product-candidate-preview]')?.textContent ?? '', /标准版/, entry + ' retry preserves real specifications');
            assert.equal(surface.querySelector('[data-preview-source=images]'), null, entry + ' recovers after retry');
            if (surface === host) {
                await act(async () => surface.querySelector('[role=option]').click());
                assert.equal(chosen, productId, entry + ' forwards the same selected product');
            }
            await unmount();
            entryScope.dispose();
            console.log('Preview real consumer synthetic pass: ' + entry);
        }
        const deniedScope = context.createScope('preview-denied');
        imagesMode = 'error';
        specsMode = 'forbidden';
        let denied;
        const beforeDenied = traces.length;
        await mount(h(ProductCandidatePreview, { productId, scope: deniedScope, portal: host, onAccessFailure: e => { denied = e; }, reader }));
        assert.equal(denied?.status, 403, 'authorization failure must still fail closed');
        assert.ok(!traces.slice(beforeDenied).some(t => t.kind === 'images'), 'first-wave permission rejection suppresses the deferred image request');
        assert.equal(deniedScope.active, false);
        assert.doesNotMatch(host.textContent, /预览基础资料/);
        await unmount();
    }
    finally {
        await previewApi.close();
    }
    assert.equal(previewApi.server.listening, false);
    console.log('Preview synthetic Fastify observations: ' + JSON.stringify(traces));
    scope.dispose();
    context.clear();
    console.log('PASS synthetic draft tuples, native barcode preservation, closed visible color/photo entry and scoped real-spec read. Not host/API/DB/browser evidence.');
}
finally {
    if (root)
        root.unmount();
    dom.window.close();
    await rm(temp, { recursive: true, force: true });
}

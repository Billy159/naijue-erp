/** Node stdio + original services only. No browser/listener/PG or real identity. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import sharp from 'sharp';
import { ORIGIN, REF, VALUES } from './support/product-entry-service-host-fixture.mjs';
import { createProductMaintenanceHttpClientV2, createProductMaintenanceHttpReaderV2, createProductMediaUploadHttpClient, createProductEditorMediaHttpReader } from '../apps/web/src/products/product-maintenance-http-client.ts';
import { createCatalogueMaintenanceHttpClient } from '../apps/web/src/product-settings/catalogue-maintenance-http-client.ts';
import { ReadContext } from '../apps/web/src/loading/read-scope.ts';
const fixture = fileURLToPath(new URL('../apps/web/demo-replica/tests/production-browser-fixture.mjs', import.meta.url));
async function bridge(t) {
    const child = spawn(process.execPath, ['--experimental-transform-types', fixture, '--product-entry-service'], { stdio: ['pipe', 'pipe', 'pipe'] }), pending = [];
    let stderr = '';
    child.stderr.on('data', chunk => { stderr += chunk; });
    const exited = new Promise(resolve => child.once('exit', (code, signal) => { for (const p of pending.splice(0))
        p.reject(Error('Fixture exited: ' + code)); resolve({ code, signal }); }));
    const lines = createInterface({ input: child.stdout });
    lines.on('line', line => { const next = pending.shift(); if (!next)
        return; try {
        next.resolve(JSON.parse(line));
    }
    catch (e) {
        next.reject(e);
    } });
    const request = value => new Promise((resolve, reject) => { const timer = setTimeout(() => { child.kill(); reject(Error('Synthetic stdio response deadline')); }, 5000); pending.push({ resolve: value => { clearTimeout(timer); resolve(value); }, reject: error => { clearTimeout(timer); reject(error); } }); child.stdin.write(JSON.stringify(value) + '\n'); });
    t.after(async () => { child.stdin.end(); const timer = setTimeout(() => child.kill(), 5000); const result = await exited; clearTimeout(timer); assert.equal(result.code, 0, stderr); lines.close(); });
    return { request };
}
test('product-entry stdio: explicit profile serves its own actual session instead of legacy fallback', async (t) => {
    const b = await bridge(t), response = await b.request({ url: ORIGIN + '/api/auth/session', method: 'GET' });
    assert.equal(response.status, 200);
    assert.equal(JSON.parse(response.body).principal.accountId, REF.account);
});
test('product-entry stdio: original clients share CATEGORY COLOR PRODUCT and actual private media bytes', async (t) => {
    const b = await bridge(t);
    let binaryRequests = 0, binaryResponses = 0;
    const fetch = async (url, init = {}) => { const request = { url: String(url), method: init.method ?? 'GET', headers: Object.fromEntries(new Headers(init.headers)) }; if (init.body !== undefined) {
        if (typeof init.body === 'string')
            request.body = init.body;
        else {
            const bytes = init.body instanceof Blob ? Buffer.from(await init.body.arrayBuffer()) : Buffer.from(init.body);
            request.binaryBase64 = bytes.toString('base64');
            binaryRequests++;
        }
    } const r = await b.request(request); if (Object.hasOwn(r, 'binaryBase64')) {
        binaryResponses++;
        return new Response(Buffer.from(r.binaryBase64, 'base64'), { status: r.status, headers: r.headers });
    } return new Response(r.body, { status: r.status, headers: r.headers }); };
    const http = { origin: ORIGIN, basePath: '/api', fetch }, context = new ReadContext({ accountId: REF.account, sessionRevision: '1', permissionRevision: '1' }), scope = context.createScope('stdio-original-services');
    t.after(() => { scope.dispose(); context.clear(); });
    const read = parameters => ({ parameters, identity: scope.identity, routeInstanceId: scope.routeInstanceId, entityId: scope.entityId, signal: scope.signal });
    const categories = createCatalogueMaintenanceHttpClient(http, 'CATEGORY'), colors = createCatalogueMaintenanceHttpClient(http, 'COLOR'), products = createProductMaintenanceHttpClientV2(http), reader = createProductMaintenanceHttpReaderV2(http), upload = createProductMediaUploadHttpClient(http), media = createProductEditorMediaHttpReader(http);
    const catCommand = { action: 'CREATE', requestKey: 'SYN-STDIO-CATEGORY', values: { name: 'SYNTHETIC STDIO CHILD', parentId: REF.category, displayOrder: 0 } }, category = await categories.execute(catCommand, scope.signal), colorCommand = { action: 'CREATE', requestKey: 'SYN-STDIO-COLOR', values: { name: 'SYNTHETIC STDIO BLUE', code: '006', enabled: true } }, color = await colors.execute(colorCommand, scope.signal);
    assert.deepEqual((await categories.receipt(catCommand, scope.signal)).result, category);
    assert.deepEqual((await colors.receipt(colorCommand, scope.signal)).result, color);
    assert.equal((await reader.readCandidates(read({ kind: 'categories', search: 'STDIO CHILD', page: 1, pageSize: 100 }))).items[0].id, category.targetId);
    const png = await sharp({ create: { width: 6, height: 5, channels: 3, background: '#224466' } }).png().toBuffer(), requestKey = 'SYN-STDIO-PRODUCT', staged = await upload({ file: new File([png], 'synthetic-stdio.png', { type: 'image/png' }), productId: null, commandKey: requestKey, uploadKey: 'SYN-STDIO-UPLOAD', signal: scope.signal });
    assert.match(staged.uploadId, /^[a-f0-9-]{36}$/);
    assert.equal(staged.byteSize, String(png.length));
    const command = { action: 'CREATE', requestKey, values: { ...VALUES, categoryId: category.targetId }, skus: [], barcodes: [], skuSelection: { colorIds: [color.targetId], fitIds: [REF.fit] }, imageChanges: [{ action: 'ADD', uploadId: staged.uploadId, role: 'MAIN', colorId: null, displayOrder: 0 }] }, saved = await products.execute(command, scope.signal);
    assert.deepEqual((await products.receipt(command, scope.signal)).result, saved);
    const detail = await reader.readDetail(read({ productId: saved.targetId }));
    assert.equal(detail.values.categoryId, category.targetId);
    assert.equal(detail.skus.length, 11);
    assert.equal(detail.skus[0].colorId, color.targetId);
    assert.equal(detail.references.categoryPath.at(-1).name, 'SYNTHETIC STDIO CHILD');
    const stockResponse = await fetch(ORIGIN + '/api/products/stock-overview/query', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ productId: saved.targetId, warehouseMode: 'ALL' }) });
    assert.equal(stockResponse.status, 200);
    const stock = await stockResponse.json();
    assert.equal(stock.items.length, 2);
    assert.equal(stock.total.state, 'UNKNOWN');
    assert.equal(stock.total.quantity, null);
    assert.equal(stock.total.unknownSkuWarehouseKeys, detail.skus.length * 2, 'actual saved SKU keys without explicit stock facts must remain unknown through stdio');
    const tree = await (await fetch(ORIGIN + '/api/catalogue-settings-read/categories/query', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' })).json();
    assert.equal(tree.items.find(r => r.id === category.targetId).parentId, REF.category);
    const filter = Object.fromEntries(['productIds', 'categoryIds', 'years', 'seasonIds', 'supplierIds', 'fitIds', 'thicknesses', 'shapeCodes'].map(k => [k, []])), list = await (await fetch(ORIGIN + '/api/product-management/query', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ filter, page: 1, pageSize: 100 }) })).json();
    assert.equal(list.items.length, 1);
    assert.equal(list.items[0].id, saved.targetId);
    assert.match(list.items[0].categoryLabel, /STDIO CHILD/);
    const images = await media.readImages(read({ productId: saved.targetId }));
    assert.equal(images.images.length, 1);
    const original = await media.readOriginal(read({ productId: saved.targetId, imageId: images.images[0].id })), imageResponse = await fetch(original.url, { credentials: 'include' });
    assert.equal(imageResponse.status, 200);
    assert.equal(imageResponse.headers.get('content-type'), 'image/png');
    assert.equal(imageResponse.headers.get('content-length'), String(png.length));
    assert.deepEqual(Buffer.from(await imageResponse.arrayBuffer()), png);
    const thumbnail = await fetch(images.images[0].thumbnailUrl, { credentials: 'include' });
    assert.equal(thumbnail.headers.get('content-type'), 'image/webp');
    assert.ok((await thumbnail.arrayBuffer()).byteLength > 0);
    assert.equal(binaryRequests, 1);
    assert.equal(binaryResponses, 2);
    assert.deepEqual(await products.execute(command, scope.signal), saved);
    const again = await (await fetch(ORIGIN + '/api/product-management/query', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ filter, page: 1, pageSize: 100 }) })).json();
    assert.equal(again.items.length, 1);
});
test('product-entry stdio: wrong scope, static-only routes and malformed binary never yield fake success', async (t) => {
    const b = await bridge(t);
    for (const url of ['https://synthetic-management.invalid/api/auth/session', ORIGIN + '/assets/file.png', ORIGIN + '/api/auth/session?wrong=1'])
        assert.equal((await b.request({ url, method: 'GET' })).status, 501);
    assert.equal((await b.request({ url: ORIGIN + '/api/current-form/sales-references/query', method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' })).status, 404);
    for (const fields of [{ binaryBase64: 'data:image/png;base64,AA==' }, { binaryBase64: 'A===' }, { binaryBase64: 'AA==', body: 'also present' }, { binaryBase64: 12 }]) {
        const r = await b.request({ url: ORIGIN + '/api/products/media/uploads', method: 'POST', headers: { 'content-type': 'image/png' }, ...fields });
        assert.equal(r.status, 400);
        assert.equal(JSON.parse(r.body).error, 'INVALID_SYNTHETIC_BINARY');
    }
    assert.equal((await b.request({ url: ORIGIN + '/api/auth/session', method: 'GET' })).status, 200, 'invalid request does not recreate/switch host');
});
test('product-entry stdio: new profile is exclusive and default legacy output remains byte-identical', () => {
    for (const flag of ['--product-edit', '--sales-chain', '--category-overflow']) {
        const c = spawnSync(process.execPath, ['--experimental-transform-types', fixture, '--product-entry-service', flag], { input: '', encoding: 'utf8', timeout: 10000 });
        assert.notEqual(c.status, 0);
        assert.match(c.stderr, /Product entry service fixture requires its own consistent isolated profile/);
    }
    const requests = [{ url: 'https://synthetic-management.invalid/api/auth/session', method: 'GET' }, { url: 'https://synthetic-management.invalid/api/catalogue-settings-read/categories/query', method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' }], c = spawnSync(process.execPath, ['--experimental-transform-types', fixture], { input: requests.map(r => JSON.stringify(r)).join('\n') + '\n', encoding: 'utf8', timeout: 10000 });
    assert.equal(c.status, 0, c.stderr);
    assert.equal(createHash('sha256').update(c.stdout).digest('hex'), 'b0542393f14f1a90138dd06d03cca0e104c03b36fc71d1b6a37a2d58b8628811');
});

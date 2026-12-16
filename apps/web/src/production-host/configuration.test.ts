import assert from 'node:assert/strict';
import test from 'node:test';
import {
  parseProductionHostConfiguration,
  productionAssetUrl,
  releaseAssetReference,
  serializeHostConfiguration,
} from './configuration.ts';

const configuration = (basePath: '/api' | '/__naijue_candidate/replica-private-01/api' = '/api') => ({
  kind: 'naijue-erp-production-host' as const,
  http: { origin: 'https://synthetic.test', basePath },
  assets: { basePath: '/assets/build-01/' },
  session: { verifyOnMount: true as const },
  routes: { inventory: true, sales: true, transfers: true },
});

test('accepts explicit HTTPS host configuration for /api and private candidate path', () => {
  for (const prefix of ['/api', '/__naijue_candidate/replica-private-01/api'] as const) {
    const parsed = parseProductionHostConfiguration(configuration(prefix));
    assert.equal(parsed.http.basePath, prefix);
    assert.equal(productionAssetUrl(parsed, 'v2.js'), 'https://synthetic.test/assets/build-01/v2.js');
  }
});

test('rejects invalid origins, non-HTTPS URLs, unknown fields, and disabled verifyOnMount', () => {
  for (const basePath of ['', '/api/', 'api', '/v1/api'] as const) {
    assert.throws(() => parseProductionHostConfiguration({ ...configuration(), http: { origin: 'https://synthetic.test', basePath } }));
  }
  for (const origin of [
    'http://synthetic.test',
    'https://synthetic.test/',
    'https://synthetic.test/path',
    'https://synthetic.test?x=1',
    'https://synthetic.test#part',
    'https://user:secret@synthetic.test',
  ]) {
    assert.throws(() => parseProductionHostConfiguration({ ...configuration(), http: { origin, basePath: '/api' } }));
  }
  assert.throws(() => parseProductionHostConfiguration({ ...configuration(), session: { verifyOnMount: false } }));
  assert.throws(() => parseProductionHostConfiguration({ ...configuration(), role: 'ADMIN' }));
  assert.throws(() => parseProductionHostConfiguration({ ...configuration(), routes: { inventory: true, sales: true, transfers: true, retiredFlag: true } }));
});

test('validates productMediaReady and inventoryOutput dependencies', () => {
  const base = configuration();
  const routes = { ...base.routes, products: true, maintenance: { products: true } };
  assert.equal(parseProductionHostConfiguration({ ...base, routes }).routes.productMediaReady, undefined);
  assert.equal(parseProductionHostConfiguration({ ...base, routes: { ...routes, productMediaReady: false } }).routes.productMediaReady, false);
  assert.equal(parseProductionHostConfiguration({ ...base, routes: { ...routes, productMediaReady: true } }).routes.productMediaReady, true);
  for (const bad of [
    { ...base.routes, productMediaReady: true },
    { ...base.routes, products: true, productMediaReady: true },
    { ...routes, products: false, productMediaReady: true },
    { ...routes, maintenance: { products: false }, productMediaReady: true },
  ]) {
    assert.throws(() => parseProductionHostConfiguration({ ...base, routes: bad }));
  }
  assert.equal(parseProductionHostConfiguration({ ...base, routes: { ...base.routes, inventoryOutput: true } }).routes.inventoryOutput, true);
  assert.throws(() => parseProductionHostConfiguration({ ...base, routes: { ...base.routes, inventory: false, inventoryOutput: true } }));
});

test('portable same-origin configuration binds pageOrigin at runtime and serializes relative asset paths', () => {
  const portable = {
    kind: 'naijue-erp-production-host' as const,
    http: { originMode: 'same-origin' as const, basePath: '/api' as const },
    assets: { basePath: '/assets/rel-20261215/' },
    session: { verifyOnMount: true as const },
    routes: { inventory: true, sales: true, transfers: true },
  };
  const parsed = parseProductionHostConfiguration(portable, 'https://localhost:18443');
  assert.equal(parsed.http.origin, 'https://localhost:18443');
  assert.equal(releaseAssetReference(parsed, 'v2.js'), '/assets/rel-20261215/v2.js');
  assert.deepEqual(serializeHostConfiguration(parsed).http, { originMode: 'same-origin', basePath: '/api' });
  assert.throws(() => parseProductionHostConfiguration(portable));
  assert.throws(() => parseProductionHostConfiguration(portable, 'http://localhost:18443'));
  assert.throws(() => parseProductionHostConfiguration({ ...portable, assets: { basePath: '/assets/' } }, 'https://localhost:18443'));
});

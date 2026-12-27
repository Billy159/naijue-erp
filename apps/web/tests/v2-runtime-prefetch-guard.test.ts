import assert from 'node:assert/strict';
import test from 'node:test';
import { createV2Session } from '../src/v2/app/runtime.ts';

test('createV2Session binds __njRoutePrefetch only to initial verified identity and wipes prefetches on logout/access failure/mutation', async () => {
  const accountA = '00000000-0000-4000-8000-000000000001';
  const staffA = '00000000-0000-4000-8000-000000000011';
  const hallA = '00000000-0000-4000-8000-000000000021';
  const g = globalThis as Record<string, any>;

  // 1. Initial resolveSession binds __njRoutePrefetch to verified accountId & sessionRevision
  g.__njRoutePrefetch = { url: '/sales/query', body: '{}', promise: Promise.resolve({ ok: false, e: null }) };
  g.__njCatalogPrefetch = { stamp: null, promise: Promise.resolve({ ok: true, r: new Response(JSON.stringify({ unchanged: true, stamp: 's1' }), { status: 200, headers: { 'content-type': 'application/json' } }) }) };
  const session = createV2Session({
    origin: 'https://1n5635n614.goho.co',
    basePath: '/api',
    fetch: async (input) => {
      if (input.endsWith('/auth/session')) {
        return new Response(JSON.stringify({
          principal: { accountId: accountA, staffId: staffA, loginName: 'a', authVersion: 1, role: 'ADMIN', roles: ['ADMIN'], hallId: hallA, staffName: 'A' },
        }), { status: 200, headers: { 'content-type': 'application/json' } });
      }
      if (input.endsWith('/auth/logout')) {
        return new Response(null, { status: 204 });
      }
      return new Response(JSON.stringify({ unchanged: true, stamp: 's1' }), { status: 200, headers: { 'content-type': 'application/json' } });
    },
  });
  await session.auth.resolveSession();
  assert.equal(g.__njRoutePrefetch?.accountId, accountA);
  assert.equal(typeof g.__njRoutePrefetch?.sessionRevision, 'string');

  // 2. Logout immediately wipes __njRoutePrefetch & __njCatalogPrefetch
  g.__njCatalogPrefetch = { stamp: null, promise: Promise.resolve({ ok: false, e: null }) };
  await session.auth.logout();
  assert.equal(g.__njRoutePrefetch, undefined);
  assert.equal(g.__njCatalogPrefetch, undefined);

  // 3. Access failure wipes prefetches too
  g.__njRoutePrefetch = { url: '/transfers/query', body: '{}', promise: Promise.resolve({ ok: false, e: null }) };
  g.__njCatalogPrefetch = { stamp: null, promise: Promise.resolve({ ok: false, e: null }) };
  session.onAccessFailure({ kind: 'unauthenticated' });
  assert.equal(g.__njRoutePrefetch, undefined);
  assert.equal(g.__njCatalogPrefetch, undefined);

  session.dispose();
});

test('createV2Session skips catalog-bootstrap for mustChangePassword and non-catalog POSTs while refreshing on catalog mutations', async () => {
  const accountA = '00000000-0000-4000-8000-000000000001';
  const staffA = '00000000-0000-4000-8000-000000000011';
  const hallA = '00000000-0000-4000-8000-000000000021';
  let catalogCalls = 0;
  let mustChange = true;
  const session = createV2Session({
    origin: 'https://1n5635n614.goho.co',
    basePath: '/api',
    fetch: async (input) => {
      if (input.endsWith('/auth/session')) {
        return new Response(JSON.stringify({
          principal: { accountId: accountA, staffId: staffA, loginName: 'a', authVersion: 1, role: 'ADMIN', roles: ['ADMIN'], hallId: hallA, staffName: 'A', mustChangePassword: mustChange },
        }), { status: 200, headers: { 'content-type': 'application/json' } });
      }
      if (input.endsWith('/catalog-bootstrap/query')) {
        catalogCalls++;
        return new Response(JSON.stringify({
          accountId: accountA, unchanged: false, stamp: 'h:0123456789abcdef|sc:1:all', canSeeSupplyChain: true,
          categories: [], seasons: [], suppliers: [], colors: [], fits: [], products: [], warehouses: [],
        }), { status: 200, headers: { 'content-type': 'application/json' } });
      }
      return new Response(JSON.stringify({ ok: true }), { status: 200, headers: { 'content-type': 'application/json' } });
    },
  });
  await session.auth.resolveSession();
  assert.equal(catalogCalls, 0);

  // Regular authenticated session: query is non-mutating and sales/commands must NOT trigger catalog bootstrap
  mustChange = false;
  await session.auth.resolveSession();
  const epochBefore = session.getAccessState().mutationEpoch;
  await session.http.fetch('https://1n5635n614.goho.co/api/transfers/query', { method: 'POST', body: '{}' });
  assert.equal(session.getAccessState().mutationEpoch, epochBefore);
  assert.equal(catalogCalls, 0);

  await session.http.fetch('https://1n5635n614.goho.co/api/sales/commands', { method: 'POST', body: '{}' });
  assert.equal(session.getAccessState().mutationEpoch, epochBefore + 1);
  assert.equal(catalogCalls, 0);

  // Catalog mutation DOES trigger catalog bootstrap revalidation
  await session.http.fetch('https://1n5635n614.goho.co/api/products/v2/commands', { method: 'POST', body: '{}' });
  await new Promise(r => setTimeout(r, 20));
  assert.equal(catalogCalls, 1);

  session.dispose();
});

test('visibility gates catalog on session and storage changes immediately retire the old account', async t => {
  const { watchSession } = await import('../src/v2/app/runtime.ts');
  const { catalogAccess, ensureCatalogBootstrap } = await import('../src/catalog/bootstrap-client.ts');
  const target = new EventTarget(), page = Object.assign(new EventTarget(), { hidden: false });
  const a = '00000000-0000-4000-8000-000000000001', b = '00000000-0000-4000-8000-000000000002';
  let accountId = a;
  const calls: string[] = [];
  const session = createV2Session({ origin:'https://erp.invalid',basePath:'/api',fetch: async input => {
    calls.push(new URL(input).pathname);
    if (input.endsWith('/auth/session')) return Response.json({ principal: { accountId, staffId:a, loginName:'a', role:'ADMIN', hallId:null, authVersion:1 } });
    return Response.json({ accountId, unchanged:false, stamp:'abc', products:[], warehouses:[], categories:[], seasons:[], colors:[], fits:[], suppliers:[], canSeeSupplyChain:true });
  } });
  t.after(() => session.dispose());
  await session.auth.resolveSession();
  t.after(watchSession(session,target as Window & typeof globalThis,page as Document));
  calls.length=0;
  page.hidden=true; page.dispatchEvent(new Event('visibilitychange'));
  assert.equal(await ensureCatalogBootstrap(session.http,a),null);
  page.hidden=false; page.dispatchEvent(new Event('visibilitychange'));
  await Promise.resolve();
  assert.deepEqual(calls,['/api/auth/session']);
  await new Promise(resolve=>setTimeout(resolve,30));
  assert.deepEqual(calls,['/api/auth/session','/api/catalog-bootstrap/query']);
  accountId=b;
  target.dispatchEvent(Object.assign(new Event('storage'),{key:'nj.session.change'}));
  assert.equal(catalogAccess(session.http),null);
  await new Promise(resolve=>setTimeout(resolve,30));
  assert.equal(session.auth.getSnapshot().principal?.accountId,b);
});

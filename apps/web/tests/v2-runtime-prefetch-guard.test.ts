import { createJsonRequest, browserBusinessFetch } from '../src/transport/json-client.ts';
import { createPurchaseHttpClient } from '../src/purchases/http-client.ts';
import assert from 'node:assert/strict';
import test from 'node:test';
import { createV2Session, watchSession } from '../src/v2/app/runtime.ts';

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
  const { catalogAccess } = await import('../src/catalog/bootstrap-client.ts');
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
  assert.ok(catalogAccess(session.http));
  assert.deepEqual(calls, []);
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

const owner = '00000000-0000-4000-8000-000000000001';
const identity = (accountId = owner) => Response.json({ principal: { accountId, staffId: owner, loginName:'a', role:'ADMIN', hallId:null, authVersion:1 } });
async function guarded(t: import('node:test').TestContext) {
  const target = new EventTarget(), page = Object.assign(new EventTarget(), { hidden:false });
  let checks = 0, probe = async () => identity();
  const sent: string[] = [];
  const session = createV2Session({ origin:'https://erp.invalid', basePath:'/api', fetch: async url => {
    if (url.endsWith('/auth/session')) { checks++; return probe(); }
    if (url.endsWith('/catalog-bootstrap/query')) return Response.json({ accountId:owner, unchanged:false, stamp:'v', products:[], warehouses:[], categories:[], seasons:[], fits:[], colors:[], suppliers:[] });
    sent.push(url); return Response.json({});
  } });
  t.after(()=>session.dispose());
  await session.auth.resolveSession();
  t.after(watchSession(session,target as Window & typeof globalThis,page as Document));
  const send = createJsonRequest(session.http);
  const purchase = createPurchaseHttpClient(session.http);
  const scope = session.reads.createScope('unsaved-draft');
  return { session, sent, scope, get checks(){return checks;},
    setProbe(fn: typeof probe){probe=fn;},
    show(){page.dispatchEvent(new Event('visibilitychange'));},
    switchTab(){target.dispatchEvent(Object.assign(new Event('storage'),{key:'nj.session.change'}));},
    post: () => send('/sales/commands',{ method:'POST',body:{} }),
    approve: () => purchase.transition('APPROVE','key',owner,1,scope.signal),
    read: () => send('/transfers/query',{ method:'POST',body:{} }) };
}

test('offline and 5xx preserve draft scope and generation, retry once before concurrent requests',async t=>{
  const g = await guarded(t);
  const before = g.session.getAccessState(), principal = g.session.auth.getSnapshot().principal;
  g.setProbe(async()=>{throw new TypeError('offline');});
  g.show();
  await assert.rejects(g.approve(),{ outcome:'not-sent' });
  g.setProbe(async()=>new Response(null,{status:503}));
  await assert.rejects(g.post());
  assert.equal(g.scope.active,true);
  assert.equal(g.session.auth.getSnapshot().principal,principal);
  assert.deepEqual(g.session.getAccessState(),before);
  assert.deepEqual(g.sent,[]);
  let finish!: (r:Response)=>void;
  const ready = new Promise<Response>(resolve=>{finish=resolve;});
  g.setProbe(()=>ready);
  const waiting=Promise.all([g.read(),g.post()]);
  await Promise.resolve();
  assert.equal(g.checks,4); assert.deepEqual(g.sent,[]);
  finish(identity()); await waiting;
  assert.equal(g.sent.length,2); assert.equal(g.scope.active,true);
});

for (const result of ['changed','downgraded','401','anonymous','false']) test('pending old-account traffic stopped on '+result,async t=>{
  const g=await guarded(t);
  let finish!: (r:Response)=>void;
  const wait = new Promise<Response>(resolve=>{finish=resolve;});
  g.setProbe(()=>wait); g.switchTab();
  const pending=Promise.allSettled([g.post(),g.read(),g.approve(),browserBusinessFetch()('/api/labels/templates',{method:'POST'})]);
  await Promise.resolve();
  assert.deepEqual(g.sent,[]); assert.equal(g.checks,2);
  const b='00000000-0000-4000-8000-000000000002';
  const downgraded = () => Response.json({ principal: { accountId: owner, staffId: owner, loginName:'a', role:'SALESPERSON', hallId: b, authVersion: 2 } });
  g.setProbe(async()=>result==='downgraded'?downgraded():identity(b));
  finish(result==='changed'?identity(b):result==='downgraded'?downgraded():result==='401'?new Response(null,{status:401}):Response.json(result==='false'?{authenticated:false}:{principal:null}));
  assert.ok((await pending).every(x=>x.status==='rejected'));
  assert.equal(g.scope.active,false); assert.deepEqual(g.sent,[]);
  await assert.rejects(g.post()); assert.deepEqual(g.sent,[]);
});

test('a superseded verification cannot release writes and cancellation prevents late dispatch', async t => {
  const g = await guarded(t);
  let first!: (r:Response)=>void, second!: (r:Response)=>void;
  const a = new Promise<Response>(resolve=>{first=resolve;});
  const b = new Promise<Response>(resolve=>{second=resolve;});
  g.setProbe(()=>a); g.show();
  const old = g.post();
  await Promise.resolve();
  g.setProbe(()=>b); g.switchTab();
  const abort = new AbortController();
  const cancelled = g.session.http.fetch('https://erp.invalid/api/purchases/commands', { method:'POST', signal:abort.signal });
  abort.abort();
  first(identity());
  await new Promise(resolve=>setImmediate(resolve));
  assert.deepEqual(g.sent,[]);
  second(identity());
  await assert.rejects(cancelled,{ name:'AbortError' }); await old;
  assert.deepEqual(g.sent,['https://erp.invalid/api/sales/commands']);
});

test('public endpoints and login/logout bypass a failed identity probe', async t => {
  const g = await guarded(t);
  g.setProbe(async()=>new Response(null,{status:502})); g.show();
  for (const route of ['replenishment/public/test/orders','mobile-photos/public/test/queue','auth/login','auth/logout']) {
    await g.session.http.fetch('https://erp.invalid/api/'+route,{method:'POST'});
  }
  assert.equal(g.sent.length,4);
  await assert.rejects(g.post()); assert.equal(g.sent.length,4);
});

test('password credentials error retains the principal and scope, expired session retires both', async t => {
  let code = 'INVALID_CREDENTIALS';
  const session = createV2Session({ origin: 'https://erp.invalid', basePath: '/api', fetch: async url =>
    url.endsWith('/auth/session') ? identity() : Response.json({ error: { code } }, { status: 401 }) });
  t.after(() => session.dispose());
  await session.auth.resolveSession();
  const scope = session.reads.createScope('draft');
  const change = () => session.auth.changeOwnPassword({ currentPassword: 'wrong', newPassword: 'Synthetic-12345' });
  assert.equal(await change(), false);
  assert.equal(session.auth.getSnapshot().error?.kind, 'credentials');
  assert.equal(session.auth.getSnapshot().principal?.accountId, owner);
  assert.ok(scope.active);
  code = 'UNAUTHENTICATED';
  assert.equal(await change(), false);
  assert.equal(session.auth.getSnapshot().principal, null);
  assert.equal(scope.active, false);
});

test('a label client constructed before session registration waits for verification', async t => {
  const { createLabelApiClient } = await import('../src/labels/api.ts');
  const labels = createLabelApiClient('/api');
  const g = await guarded(t);
  let resolve!: (value: Response) => void;
  const probe = new Promise<Response>(done => { resolve = done; });
  g.setProbe(() => probe);
  g.switchTab();
  const pending = labels.listTemplates({ labelKind: 'PRICE_TAG' });
  assert.deepEqual(g.sent, []);
  resolve(identity());
  await pending;
  assert.deepEqual(g.sent, ['/api/labels/templates/query']);
});

test('reactivation cannot supersede the latest in-flight filter', async t => {
  const { LatestQuery } = await import('../src/loading/latest-query.ts');
  const g = await guarded(t);
  const seen: string[] = [];
  const query = new LatestQuery<string, string>({ scope: g.scope, execute: async ({ parameters }) => {
    seen.push(parameters); return parameters;
  } });
  await query.run('old');
  const pending = query.run('new');
  query.refreshIfIdle();
  assert.equal((await pending).status, 'success');
  query.refreshIfIdle();
  assert.deepEqual(seen, ['old', 'new', 'new']);
});

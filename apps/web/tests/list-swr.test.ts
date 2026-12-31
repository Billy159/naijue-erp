import assert from 'node:assert/strict';
import test, { type TestContext } from 'node:test';
import { bindListSwrOwner, clearAllDocumentListSwrSnapshots, listSignature, readDocumentListSwrSnapshot as read, writeDocumentListSwrSnapshot as write } from '../src/documents/list-swr-cache.ts';
import { ReadContext } from '../src/loading/read-scope.ts';
import { beginListRefresh } from '../src/v2/app/list-swr.ts';
import { createV2Session } from '../src/v2/app/runtime.ts';

const identity = { accountId: 'a', sessionRevision: '3', permissionRevision: 'admin' };
const kinds = ['purchase', 'replenish', 'dispatch', 'stores', 'parties', 'payments', 'finance-categories'] as const;
const params = ['stores', { search: 'abc', page: 1, pageSize: 20 }];
const key = listSignature(identity, params);
const rows = { items: ['first'] };

function installStorage(t: TestContext) {
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'sessionStorage');
  const map = new Map<string, string>();
  Object.defineProperty(globalThis, 'sessionStorage', { configurable: true, value: {
    get length() { return map.size; },
    key: (i: number) => [...map.keys()][i] ?? null,
    getItem: (k: string) => map.get(k) ?? null,
    setItem: (k: string, v: string) => map.set(k, v),
    removeItem: (k: string) => map.delete(k),
  } });
  t.after(() => {
    if (previous) Object.defineProperty(globalThis, 'sessionStorage', previous);
    else Reflect.deleteProperty(globalThis, 'sessionStorage');
  });
}

test('cacheable lists isolate identity, role, filter, tab, page and size, replacing only the matching snapshot', t => {
  installStorage(t);
  const scope = new ReadContext(identity).createScope('list');
  for (const kind of kinds) {
    assert.equal(read(kind, 'a', '3', key), null);
    beginListRefresh(kind, scope, params)(rows);
    assert.deepEqual(read(kind, 'a', '3', key), rows);
    assert.equal(read(kind, 'b', '3', key), null);
    assert.equal(read(kind, 'a', '4', key), null);
    assert.equal(read(kind, 'a', '3', listSignature({ ...identity, permissionRevision: 'other' }, params)), null);
    for (const patch of [{ search: '' }, { page: 2 }, { pageSize: 50 }]) {
      assert.equal(read(kind, 'a', '3', listSignature(identity, ['stores', { search: 'abc', page: 1, pageSize: 20, ...patch }])), null);
    }
    assert.equal(read(kind, 'a', '3', listSignature(identity, ['warehouses', params[1]])), null);
    beginListRefresh(kind, scope, params)({ items: [] });
    assert.deepEqual(read(kind, 'a', '3', key), { items: [] });
  }
  const late = beginListRefresh('purchase', scope, params);
  sessionStorage.setItem('unrelated', '1');
  clearAllDocumentListSwrSnapshots();
  late(rows);
  assert.equal(sessionStorage.length, 1);
  assert.equal(sessionStorage.getItem('unrelated'), '1');
});

test('staff snapshots never enter storage and rebinding removes legacy staff keys only', t => {
  installStorage(t);
  bindListSwrOwner('a');
  write('purchase', 'a', '3', rows, key);
  const before = sessionStorage.length;
  write('staff', 'a', '3', rows, key);
  assert.equal(sessionStorage.length, before);
  const legacy = 'nj.erp.doclist.swr.v1:' + JSON.stringify(['staff', 'a', '3', key]);
  sessionStorage.setItem(legacy, JSON.stringify({ accountId: 'a', sessionRevision: '3', savedAt: Date.now(), data: rows }));
  assert.equal(read('staff', 'a', '3', key), null);
  bindListSwrOwner('a');
  assert.equal(sessionStorage.getItem(legacy), null);
  assert.deepEqual(read('purchase', 'a', '3', key), rows);
});

test('reload checks owner, oversize entries and storage failures are misses', t => {
  installStorage(t);
  bindListSwrOwner('a');
  write('purchase', 'a', '3', rows, key);
  bindListSwrOwner('a');
  assert.deepEqual(read('purchase', 'a', '3', key), rows);
  bindListSwrOwner('b');
  assert.equal(read('purchase', 'a', '3', key), null);
  write('purchase', 'a', '3', 'x'.repeat(600000), key);
  assert.equal(read('purchase', 'a', '3', key), null);
  sessionStorage.setItem = () => { throw Error('quota'); };
  write('purchase', 'a', '3', rows, key);
  assert.equal(read('purchase', 'a', '3', key), null);
});

test('V2 clears all seeds before a write finishes and on 401/403, query POST preserves seeds', async t => {
  installStorage(t);
  const origin = 'https://erp.invalid';
  const principal = { accountId: '00000000-0000-4000-8000-000000000001', staffId: '00000000-0000-4000-8000-000000000002', role: 'ADMIN', loginName: 'test', hallId: null, authVersion: 1 };
  let resolve!: (response: Response) => void;
  const pending = new Promise<Response>(done => { resolve = done; });
  const session = createV2Session({ origin, basePath: '/api', async fetch(url) {
    if (url.endsWith('/auth/session')) return Response.json({ principal });
    if (url.endsWith('/commands')) return pending;
    return new Response(null, { status: url.endsWith('/401') ? 401 : url.endsWith('/403') ? 403 : 200 });
  } });
  t.after(() => session.dispose());
  assert.ok(await session.auth.resolveSession());
  const seed = () => kinds.forEach(kind => write(kind, 'a', '3', rows, key));
  seed();
  await session.http.fetch(origin + '/api/purchases/query', { method: 'POST' });
  assert.deepEqual(read('purchase', 'a', '3', key), rows);
  const writing = session.http.fetch(origin + '/api/purchases/commands', { method: 'POST' });
  assert.equal(sessionStorage.length, 0);
  resolve(Response.json({}));
  await writing;
  for (const status of [403, 401]) {
    seed();
    await session.http.fetch(origin + '/api/' + status, { method: 'GET' });
    assert.equal(sessionStorage.length, 0);
  }
  assert.ok(await session.auth.resolveSession());
  seed();
  const logout = session.auth.logout();
  assert.equal(sessionStorage.length, 0);
  await logout;
});

test('mounted list paints a seed while refreshing, swaps to live rows and drops pending seeds on clear', async t => {
  const { build } = await import('esbuild');
  const bundle = await build({ stdin: { contents: `
    import { useEffect, createElement } from 'react';
    import { usePagedList } from '../src/v2/app/list-swr.ts';
    export { beginListRefresh } from '../src/v2/app/list-swr.ts';
    export { clearAllDocumentListSwrSnapshots as clear } from '../src/documents/list-swr-cache.ts';
    export { createRoot } from 'react-dom/client';
    export { flushSync } from 'react-dom';
    export { createElement };
    export function Page({ scope, request }) {
      const [data, begin] = usePagedList('purchase', scope, [1, 20]);
      useEffect(() => { request(begin([1, 20])); }, [begin, request]);
      return createElement('div', null, data?.items[0] ?? 'loading');
    }
  `, resolveDir: import.meta.dirname }, bundle: true, write: false, globalName: 'harness',
    define: { 'process.env.NODE_ENV': '"production"' } });
  const { JSDOM } = (await import('node:module')).createRequire(import.meta.url)('jsdom');
  const w = new JSDOM('<main></main>', { url: 'https://erp.invalid', runScripts: 'outside-only' }).window;
  const api = w.Function(bundle.outputFiles[0]!.text + ';return harness')();
  const main = w.document.querySelector('main');
  const root = api.createRoot(main);
  t.after(() => { root.unmount(); w.close(); });
  const scope = new ReadContext(identity).createScope('purchase');
  const calls: ((data: typeof rows) => void)[] = [];
  const request = (finish: (data: typeof rows) => void) => calls.push(finish);
  const mount = (key: string) => api.flushSync(() => root.render(api.createElement(api.Page, { scope, request, key })));
  api.beginListRefresh('purchase', scope, [1, 20])(rows);
  mount('first');
  assert.equal(main.textContent, 'first');
  assert.equal(calls.length, 1);
  api.flushSync(() => calls[0]!({ items: ['updated'] }));
  assert.equal(main.textContent, 'updated');
  mount('second');
  assert.equal(main.textContent, 'updated');
  assert.equal(calls.length, 2);
  api.flushSync(api.clear);
  assert.equal(main.textContent, 'loading');
});

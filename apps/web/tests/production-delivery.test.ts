import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, readdir, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { brotliCompressSync, constants, gzipSync } from 'node:zlib';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { createProductionRequestHandler } from '../../api/src/production-application-host.ts';
import { PRODUCTION_PUBLIC_ORIGIN, type ProductionRuntimeConfiguration } from '../../api/src/production-provider-composition.ts';

interface Output { inputs: Record<string, unknown>; entryPoint?: string; imports: { kind: string; path: string }[] }
test('two releases reuse hashed chunks and preload only the bootstrap and shell graph in at most eight JS/CSS files', async t => {
  const temp = await realpath(await mkdtemp(path.join(tmpdir(), 'nj-delivery-')));
  t.after(() => rm(temp, { recursive: true, force: true }));
  const { buildProductionHost } = await import(new URL('../build-production-host.mjs', import.meta.url).href);
  const config = JSON.parse(await readFile('config/public-host.json', 'utf8'));
  async function emit(buildId: string) {
    const outdir = path.join(temp, buildId);
    await buildProductionHost({ outdir, immutableChunks: true, sourceCheckpoint: buildId.repeat(40),
      configuration: { ...config, assets: { basePath: '/assets/' + buildId + '/' } } });
    return outdir;
  }
  const dir = await emit('a');
  const { outputs } = JSON.parse(await readFile(path.join(dir, 'metafile.json'), 'utf8')) as { outputs: Record<string, Output> };
  const html = await readFile(path.join(dir, 'index.html'), 'utf8');
  assert.ok(html.includes('data-fallback="/assets/a/v2.js"'));
  assert.ok(html.includes('data-fallback="/assets/a/v2.css"'));
  const needed = new Set<string>(['v2.css']);
  const visit = (key: string) => {
    const name = path.relative(dir, path.resolve(key));
    if (needed.has(name)) return;
    needed.add(name);
    for (const dep of outputs[key]!.imports) if (dep.kind === 'import-statement') visit(dep.path);
  };
  for (const file of ['bootstrap.tsx', 'shell-components.tsx']) {
    const entry = Object.keys(outputs).find(key => key.endsWith('.js') && outputs[key]!.entryPoint?.endsWith('/' + file));
    assert.ok(entry);
    visit(entry);
  }
  const pages = ['Inventory', 'Sales', 'Transfer', 'Purchase', 'Dispatch', 'SalesPerformance', 'Replenish',
    'FinanceBookkeeping', 'FinanceProfit', 'FinanceReconciliation', 'FinanceAccounts', 'FinancePayroll',
    'Stores', 'Parties', 'Staff', 'Payments', 'FinanceCategories', 'Products'];
  const lazyEntries = [...pages.map(name => name + 'PageV2.tsx'), 'CataloguePagesV2.tsx', 'labels/index.ts'].map(name => {
    const entry = Object.keys(outputs).find(key => key.endsWith('.js') && outputs[key]!.entryPoint?.endsWith('/' + name));
    assert.ok(entry, name);
    assert.ok(!needed.has(path.relative(dir, path.resolve(entry))));
    return entry;
  });
  assert.equal(new Set(lazyEntries).size, pages.length + 2);
  const visited = new Set<string>();
  function checkProductImports(key: string) {
    if (visited.has(key)) return;
    visited.add(key);
    const output = outputs[key]!;
    assert.ok(!Object.keys(output.inputs).some(file => file.endsWith('/LabelPrintingPageV2.tsx')), key);
    for (const dep of output.imports) if (dep.kind === 'import-statement') checkProductImports(dep.path);
  }
  checkProductImports(lazyEntries[pages.indexOf('Products')]!);
  const links = [...html.matchAll(/rel="(?:modulepreload|stylesheet)" href="\/assets\/immutable\/([^"]+)"/g)].map(m => m[1]!.replace(/^v2-[A-F0-9]{8}\./, 'v2.'));
  assert.deepEqual(new Set(links), needed);
  assert.ok(links.length <= 8);
  let total = 0;
  for (const name of needed) total += (await readFile(path.join(dir, 'compressed', name + '.br'))).length;
  t.diagnostic('shell files=' + needed.size + ' brBytes=' + total);
  const next = await emit('b');
  const nextHtml = await readFile(path.join(next, 'index.html'), 'utf8');
  const stableUrls = (text: string) => text.match(/\/assets\/immutable\/[^"]+/g);
  assert.deepEqual(stableUrls(html), stableUrls(nextHtml));
  const names = await readdir(path.join(dir, 'chunks'));
  assert.deepEqual((await readdir(path.join(next, 'chunks'))).sort(), names.sort());
  for (const name of names) {
    const file = path.join('chunks', name);
    assert.deepEqual(await readFile(path.join(dir, file)), await readFile(path.join(next, file)));
  }
});
function config(root: string): ProductionRuntimeConfiguration {
  return { schemaVersion: 1, profile: "source-confirmed-native-v1", documentCommands: "DISABLED", publicOrigin: PRODUCTION_PUBLIC_ORIGIN,
    http: { host: "0.0.0.0", port: 3000, acceptedHosts: ["1n5635n614.goho.co", "web:8080"] }, assets: { root, entry: "index.html" },
    build: { sourceCommit: "a".repeat(40), buildId: "SYNTHETIC_HANDLER_CHECK" }, authentication: { sessionTtlSeconds: 900, policy: "source-confirmed-v1", passwordWork:{maxConcurrent:1,maxAnonymous:1,retryAfterSeconds:1},loginAdmission:{global:{burst:10,tokens:10,intervalMillis:1000},source:{burst:10,tokens:10,intervalMillis:1000},sourceAccount:{burst:10,tokens:10,intervalMillis:1000},entryTtlMillis:1000,maxEntries:100,maxRetryAfterSeconds:1} },
    postgres: { target: { host: "never-connected.invalid", port: 5432, database: "SYNTHETIC_ONLY", user: "SYNTHETIC_ONLY", password: "SYNTHETIC_NOT_A_CREDENTIAL", ssl: false },
      max: 1, maxPendingAcquisitions: 1, connectionTimeoutMillis: 1000, acquisitionTimeoutMillis: 1000, queryTimeoutMillis: 1100, statementTimeoutMillis: 900,
      lockTimeoutMillis: 800, idleInTransactionTimeoutMillis: 1000, idlePoolTimeoutMillis: 1000, disposeGraceMillis: 0, disposeTimeoutMillis: 1000 } };
}

test('production host returns exact precompressed variants, rejects stale bytes and hides sidecars', async t => {
  const root = await realpath(await mkdtemp(path.join(tmpdir(), 'nj-variants-')));
  t.after(() => rm(root, { recursive: true, force: true }));
  const html = Buffer.from('inventory'.repeat(4000));
  const gzip = gzipSync(html, { level: 1 });
  const br = brotliCompressSync(html, { params: { [constants.BROTLI_PARAM_QUALITY]: 1 } });
  const file = path.join(root, 'index.html');
  await writeFile(file, html);
  await writeFile(file + '.gz', gzip);
  await writeFile(file + '.br', br);
  const api = { trustedOrigin: PRODUCTION_PUBLIC_ORIGIN, app: { server: { listening: false }, routing() {} }, async close() {} };
  const create = () => createProductionRequestHandler({ configuration: config(root), api: api as never });
  const handle = await create();
  function request(url: string, encoding: string) {
    let status = 0, bytes: Buffer | undefined;
    handle({ url, method: 'GET', headers: { host: '1n5635n614.goho.co', 'accept-encoding': encoding } } as IncomingMessage,
      { writeHead(code: number) { status = code; }, end(body: Buffer) { bytes = body; } } as unknown as ServerResponse);
    return { status, bytes };
  }
  assert.deepEqual(request('/', 'gzip'), { status: 200, bytes: gzip });
  assert.deepEqual(request('/', 'br'), { status: 200, bytes: br });
  assert.equal(request('/assets/index.html.gz', 'gzip').status, 404);
  await writeFile(file + '.gz', gzipSync('wrong'));
  await assert.rejects(create(), /does not match/);
});

test('release keeps retained build routes and reload recovery resets after a successful page mount', async t => {
  const src = await readFile('scripts/release/build-release.mjs','utf8');
  assert.match(src,/basePath: `\/assets\/\$\{buildId\}\//);
  assert.doesNotMatch(src,/immutableChunks:\s*true/);
  const { build } = await import('esbuild');
  const bundle = await build({ stdin: { contents: `
    export { recoverChunk, createLazyV2Page } from './apps/web/src/v2/app/lazy-page.tsx';
    export { useReactivation } from './apps/web/src/v2/app/use-reactivation.ts';
    export { createRoot } from 'react-dom/client';
    export { createElement } from 'react';
    export { flushSync } from 'react-dom';
  `, resolveDir: process.cwd() }, bundle:true, write:false, globalName:'harness', jsx:'automatic',
    define:{ 'process.env.NODE_ENV':'"production"' } });
  const { JSDOM } = (await import('node:module')).createRequire(import.meta.url)('jsdom');
  const w = new JSDOM('<main></main>', { url:'https://erp.invalid', runScripts:'outside-only', pretendToBeVisual:true }).window;
  t.after(() => w.close());
  let reloads=0, refreshes=0, time=10;
  const api = w.Function('location',bundle.outputFiles[0]!.text+';return harness')({reload(){reloads++;}});
  api.recoverChunk(); api.recoverChunk(); assert.equal(reloads,1);
  w.Date.now = () => time;
  const root=api.createRoot(w.document.querySelector('main'));
  function Page({active}:{active:boolean}) { api.useReactivation(active,()=>refreshes++); return api.createElement('input'); }
  const render=(active:boolean)=>api.flushSync(()=>root.render(api.createElement(Page,{active})));
  render(true); const input=w.document.querySelector('input'); input.value='filter';
  render(false); time+=59_999; render(true); assert.equal(refreshes,0);
  render(false); time+=60_000; render(true); assert.equal(refreshes,1);
  w.dispatchEvent(new w.Event('nj-page-resume')); assert.equal(refreshes,2);
  assert.equal(w.document.querySelector('input'),input); assert.equal(input.value,'filter');
  const Loaded = api.createLazyV2Page(async () => Page);
  await Loaded.preload();
  api.flushSync(() => root.render(api.createElement(Loaded, { active:true })));
  assert.equal(w.sessionStorage.getItem('nj.chunk.reload'), null);
  api.recoverChunk(); api.recoverChunk(); assert.equal(reloads, 2);
  root.unmount();
});

test('reminders poll every 120s, throttle foreground events for 30s and refresh immediately on edits', async t => {
  const { build } = await import('esbuild');
  const bundle = await build({ stdin: { contents: `
    export { useReminderFeed } from './apps/web/src/v2/pages/replenish/reminders.ts';
    export { replenishmentChanged } from './apps/web/src/replenishment/http-client.ts';
    export { createRoot } from 'react-dom/client';
    export { createElement } from 'react';
    export { flushSync } from 'react-dom';
  `, resolveDir: process.cwd() }, bundle:true, write:false, globalName:'feed',
    define:{ 'process.env.NODE_ENV':'"production"' } });
  const { JSDOM } = (await import('node:module')).createRequire(import.meta.url)('jsdom');
  const w = new JSDOM('<main></main>', { url:'https://erp.invalid', runScripts:'outside-only', pretendToBeVisual:true }).window;
  t.after(() => w.close());
  let now = 0, calls = 0, hidden = false;
  const timers = new Map<number, () => void>();
  Object.assign(w, { AbortController, URL, Headers,
    setTimeout(fn: () => void, ms: number) { if (ms > 0) timers.set(now + ms, fn); return now + ms; },
    clearTimeout(id: number) { timers.delete(id); },
  });
  Object.defineProperty(w.document, 'hidden', { get: () => hidden });
  w.Date.now = () => now;
  const api = w.Function(bundle.outputFiles[0]!.text+';return feed')();
  const http = { origin:w.location.origin, basePath:'/api', async fetch() {
    calls++; return Response.json({ pending:1, unprinted:2 });
  } };
  function Feed() { api.useReminderFeed(http, 'admin'); return null; }
  const root = api.createRoot(w.document.querySelector('main'));
  api.flushSync(() => root.render(api.createElement(Feed)));
  const focus = () => w.dispatchEvent(new w.Event('focus'));
  const visibility = () => w.document.dispatchEvent(new w.Event('visibilitychange'));
  assert.equal(calls, 1);
  now = 29_999; hidden = true; visibility(); hidden = false; visibility(); focus();
  assert.equal(calls, 1);
  assert.deepEqual([...timers.keys()], [120_000]);
  now = 120_000; timers.get(now)!();
  assert.equal(calls, 2);
  now += 30_000; focus(); visibility(); assert.equal(calls, 3);
  now += 30_000; visibility(); focus(); assert.equal(calls, 4);
  w.dispatchEvent(new w.Event(api.replenishmentChanged)); assert.equal(calls, 5);
  root.unmount();
  assert.equal(timers.size, 0);
});

import assert from 'node:assert/strict';
import fs from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { pathToFileURL } from 'node:url';

const REPO_ROOT = process.cwd();

test('production build emits unified V2 index.html, v2.html, replenish-mobile.html, mobile-photo.html, help-sales.html, single-file mobile bundles, and zero jszip', async () => {
  const temp = await mkdtemp(path.join(tmpdir(), 'naijue-prod-bundle-'));
  try {
    const outdir = path.join(temp, 'web');
    const config = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'config/public-host.json'), 'utf8')) as Record<string, unknown>;
    config.assets = { basePath: '/assets/test-verify/' };
    const { buildProductionHost } = (await import(
      pathToFileURL(path.join(REPO_ROOT, 'apps/web/build-production-host.mjs')).href,
    )) as {
      buildProductionHost: (input: {
        configuration: Record<string, unknown>;
        outdir: string;
        sourceCheckpoint: string;
      }) => Promise<{ outputs: readonly { path: string; bytes?: number }[] }>;
    };
    const result = await buildProductionHost({
      configuration: config,
      outdir,
      sourceCheckpoint: '0'.repeat(40),
    });
    const cssPaths = result.outputs.filter(o => o.path.endsWith('.css')).map(o => o.path).sort();
    assert.deepEqual(
      cssPaths,
      ['help-sales.css', 'v2.css'],
      `Production bundle must emit only unified v2.css and help-sales.css, found: ${cssPaths.join(', ')}`,
    );

    const helpSalesHtml = fs.readFileSync(path.join(outdir, 'help-sales.html'), 'utf8');
    assert.ok(helpSalesHtml.includes('/assets/test-verify/help-sales.css'), 'Expected help-sales.html to reference standalone help-sales.css');
    assert.ok(helpSalesHtml.includes('/assets/test-verify/help-sales.js'), 'Expected help-sales.html to reference standalone help-sales.js');
    assert.ok(helpSalesHtml.includes('杰威亚服饰'), 'Expected help-sales.html to use unified brand title');

    for (const htmlName of ['index.html', 'v2.html']) {
      const html = fs.readFileSync(path.join(outdir, htmlName), 'utf8');
      assert.ok(html.includes('/assets/test-verify/v2.css'), `Expected ${htmlName} to reference build-scoped v2.css for retained-asset fallback`);
      assert.ok(html.includes('/assets/test-verify/v2.js'), `Expected ${htmlName} to reference build-scoped v2.js for retained-asset fallback`);
      assert.ok(!html.includes('/assets/immutable/'), `${htmlName} must keep build-scoped /assets/<buildId>/ URLs so nginx @retained_assets prevents cross-release chunk 404s`);
      assert.ok(html.includes('nj-instant-shell') && !html.includes('nj-startup-card'), `Expected ${htmlName} to render instant workbench shell without blocking splash card`);
      assert.ok(html.includes('__njSessionPrefetch') && html.includes('if(st){window.__njCatalogPrefetch='), `Expected ${htmlName} to guard catalog preflight behind activeStamp so logged-out/cold loads avoid wasted 401/bandwidth contention`);
      assert.ok(!html.includes('source-styles/'), `${htmlName} must not load retired legacy source-styles/`);
    }

    const scoutHtml = fs.readFileSync(path.join(outdir, 'buying-scout.html'), 'utf8');
    assert.ok(scoutHtml.includes('/assets/test-verify/buying-scout.js') && !scoutHtml.includes('v2.js'));
    assert.ok(scoutHtml.includes('no-referrer'));
    await verifyScout(scoutHtml, fs.readFileSync(path.join(outdir, 'buying-scout.js'), 'utf8'));
    const mobileHtml = fs.readFileSync(path.join(outdir, 'mobile-photo.html'), 'utf8');
    assert.ok(mobileHtml.includes('/assets/test-verify/mobile-photo.js'), 'Expected mobile-photo.html to reference mobile-photo.js');

    const replenishHtml = fs.readFileSync(path.join(outdir, 'replenish-mobile.html'), 'utf8');
    assert.ok(replenishHtml.includes('/assets/test-verify/replenish-mobile.js'), 'Expected replenish-mobile.html to reference replenish-mobile.js');
    assert.ok(replenishHtml.includes('__njReplenishPrefetch'), 'Expected replenish-mobile.html to start parallel public replenishment prefetch');
    assert.ok(replenishHtml.includes('<style>') && replenishHtml.includes('杰威亚补货表'), 'Expected replenish-mobile.html to inline critical CSS and instant shell');
    assert.ok(!replenishHtml.includes('nj-startup-card') && !replenishHtml.includes('nj-startup-shell'), 'replenish-mobile.html must not render PC startup splash card');
    assert.ok(!replenishHtml.includes('v2.css') && !replenishHtml.includes('v2.js'), 'replenish-mobile.html must not load desktop V2 assets');

    const meta = JSON.parse(fs.readFileSync(path.join(outdir, 'metafile.json'), 'utf8')) as {
      inputs: Record<string, unknown>;
      outputs: Record<string, { bytes: number; imports?: readonly { path: string; kind: string }[] }>;
    };
    assert.equal(Object.keys(meta.inputs).some(k => k.includes('jszip')), false, 'Production bundle must not include jszip');

    const forbiddenSeg = (name: string): boolean => name.startsWith('.')
      || /^(?:source(?:[-_.].*)?|incoming(?:[-_.].*)?|provenance(?:[-_.].*)?|metafile(?:[-_.].*)?)$/i.test(name)
      || /(?:^|[-_.])(?:keys?|private|secrets?|pem|crt|cert)(?:[-_.]|$)/i.test(name);
    for (const outKey of Object.keys(meta.outputs)) {
      const rel = path.relative(outdir, path.resolve(REPO_ROOT, outKey)).replace(/\\/g, '/');
      const segs = rel.split('/');
      const ok = segs.every(s => !forbiddenSeg(s));
      assert.equal(ok, true, `Emitted production asset "${rel}" would be blocked by production-application-host safeRelative`);
    }

    const staticClosureBytes = (entryName: string): number => {
      const start = Object.keys(meta.outputs).find(k => path.relative(outdir, path.resolve(REPO_ROOT, k)).replace(/\\/g, '/') === entryName);
      assert.ok(start, `Missing output entry ${entryName}`);
      const seen = new Set<string>();
      const queue = [start];
      let bytes = 0;
      while (queue.length > 0) {
        const cur = queue.pop()!;
        if (seen.has(cur) || !meta.outputs[cur]) continue;
        seen.add(cur);
        bytes += meta.outputs[cur]!.bytes;
        for (const imp of meta.outputs[cur]!.imports ?? []) {
          if (imp.kind === 'import-statement') queue.push(imp.path);
        }
      }
      return bytes;
    };
    const v2EagerBytes = staticClosureBytes('v2.js');
    const v2CssBytes = fs.statSync(path.join(outdir, 'v2.css')).size;
    assert.ok(v2EagerBytes <= 350 * 1024, `Expected v2.js bootstrap static closure <= 350KB, got ${v2EagerBytes}B`);
    assert.ok(v2CssBytes <= 650 * 1024, `Expected standalone v2.css <= 650KB, got ${v2CssBytes}B`);

    // Mobile and public standalone entries must stay single-file (zero static chunk waterfall under HTTP/1.1)
    for (const standaloneEntry of ['buying-scout.js', 'replenish-mobile.js', 'mobile-photo.js', 'help-sales.js']) {
      const outKey = Object.keys(meta.outputs).find(k => path.relative(outdir, path.resolve(REPO_ROOT, k)).replace(/\\/g, '/') === standaloneEntry);
      assert.ok(outKey, `Missing standalone entry ${standaloneEntry}`);
      const staticDeps = (meta.outputs[outKey]!.imports ?? []).filter(i => i.kind === 'import-statement');
      assert.deepEqual(staticDeps, [], `Expected ${standaloneEntry} to be a single standalone file with zero static chunk imports`);
    }
    const replenishJsKey = Object.keys(meta.outputs).find(k => path.relative(outdir, path.resolve(REPO_ROOT, k)).replace(/\\/g, '/') === 'replenish-mobile.js')!;
    const replenishInputs = Object.keys((meta.outputs[replenishJsKey] as { inputs?: Record<string, unknown> }).inputs ?? {});
    for (const bannedPkg of ['node_modules/react/', 'node_modules/react-dom/', 'node_modules/@arco-design/', 'node_modules/lodash/', 'node_modules/dayjs/']) {
      assert.equal(replenishInputs.some(p => p.includes(bannedPkg)), false, `replenish-mobile.js must stay zero-framework and exclude ${bannedPkg}`);
    }
    const replenishJsBytes = fs.statSync(path.join(outdir, 'replenish-mobile.js')).size;
    assert.ok(replenishJsBytes <= 60 * 1024, `Expected standalone zero-framework replenish-mobile.js <= 60KB, got ${replenishJsBytes}B`);
  } finally {
    await rm(temp, { recursive: true, force: true });
  }
});

async function verifyScout(html: string, bundle: string) {
  const { JSDOM } = (await import('node:module')).createRequire(import.meta.url)('jsdom');
  const w = new JSDOM(html, { url: 'https://erp.invalid/m/buying/fixture-1234567890', runScripts: 'outside-only' }).window;
  const doc: Document = w.document;
  // jsdom does not implement the modal top layer.
  w.HTMLDialogElement.prototype.showModal = function () { this.open = true; };
  w.HTMLDialogElement.prototype.close = function () { this.open = false; };
  const items = [0, 29, 30, 44, 45].map((sellThroughPct, id) => ({
    productId: String(id), productCode: 'T'+id, year: 2026, collar: '翻领', purchasePrice: 75,
    sold: id, stock: id ? 166 : 0, avgDealPrice: 180, sellThroughPct, thumbnailUrl: null,
  }));
  const photos = Array.from({ length: 45 }, (_, id) => ({ id: String(id), thumbnailUrl: '/thumb/'+id, originalUrl: '/original/'+id }));
  const requests: URLSearchParams[] = [];
  w.fetch = async (url: string) => {
    if (url.endsWith('/board')) return Response.json({ items: [], suppliers: [] });
    if (url.includes('/catalog?')) {
      const query = new URL(url).searchParams;
      requests.push(query);
      const search = query.get('search');
      const matches = search === 'ab' ? [{ ...items[0], productCode: '002Ab2012', categoryName: '长袖T恤' }] : [];
      const rows = search ? matches : items;
      return Response.json({ items: rows, search, summary: { y26Count: rows.length, totalCount: rows.length,
        withImageCount: 0, collars: search ? [] : ['翻领'] } });
    }
    return Response.json({ ...items[0], photos, halls: [], colors: [], sizes: [{ name: '空尺码', stock: 0, sold: 0 }, { name: 'L', stock: 1, sold: 0 }] });
  };
  async function find(selector: string) {
    for (let i=0; i<100; i++) {
      const element = doc.querySelector<HTMLElement>(selector);
      if (element) return element;
      await new Promise(resolve => setTimeout(resolve, 10));
    }
    throw Error('Missing scout element '+selector);
  }
  try {
    w.eval(bundle);
    const row = await find('.bs-list button');
    assert.equal(doc.querySelector('select'), null);
    assert.deepEqual(Array.from(doc.querySelectorAll('.bs-line em'), el => el.className),
      ['bs-red', 'bs-red', 'bs-amber', 'bs-amber', 'bs-green']);
    assert.match(row.textContent, /进¥75.*存 0/);
    const input = await find('.bs-search input[aria-label="搜货号"]') as HTMLInputElement;
    function typeCode(value: string) {
      Object.getOwnPropertyDescriptor(w.HTMLInputElement.prototype, 'value')!.set!.call(input, value);
      input.dispatchEvent(new w.Event('input', { bubbles: true }));
    }
    (await find('.bs-panel .bs-strip button:last-child')).click();
    await find('.bs-strip button:last-child[aria-pressed=true]');
    input.focus();
    typeCode('a');
    typeCode(' ab ');
    input.dispatchEvent(new w.KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    assert.notEqual(doc.activeElement, input);
    assert.equal((await find('mark.bs-hit')).textContent, 'Ab');
    assert.deepEqual(requests.filter(q => q.has('search')).map(q => q.get('search')), ['ab']);
    assert.equal((await find('.bs-cat')).textContent, '长袖');
    assert.equal((await find('.bs-head small')).textContent, '找到 1 款');
    assert.match((await find('.bs-search-hint')).textContent, /全库找到 1 款（已暂忽略筛选）/);
    assert.equal((await find('.bs-dim .bs-strip [aria-pressed=true]')).textContent, '翻领');
    input.focus();
    (await find('.bs-list')).dispatchEvent(new w.Event('touchstart', { bubbles: true }));
    assert.notEqual(doc.activeElement, input);
    (await find('.bs-search [aria-label="清空搜索"]')).click();
    await find('.bs-list > button:nth-child(5)');
    assert.equal(input.value, '');
    assert.equal(requests.at(-1)?.has('search'), false);
    assert.equal(requests.at(-1)?.get('collar'), '翻领');
    assert.equal(doc.querySelector('.bs-hit, .bs-cat, .bs-dim'), null);
    typeCode('missing');
    assert.match((await find('.bs-list p')).textContent, /没找到含「missing」的货号/);
    (await find('.bs-list p button')).click();
    await find('.bs-list > button:nth-child(5)');
    assert.equal(input.value, '');
    typeCode('ab');
    await find('mark.bs-hit');
    (await find('.bs-dim .bs-strip button:first-child')).click();
    await find('.bs-list > button:nth-child(5)');
    assert.equal(input.value, '');
    assert.equal(requests.at(-1)?.get('collar'), '');
    (await find('.bs-panel .bs-grid button')).click();
    (await find('.bs-options [aria-pressed=true]')).click();
    (await find('.bs-page:not(:has(.bs-options)) .bs-list button')).click();
    (await find('.bs-gallery button')).click();
    assert.equal((await find('.bs-lightbox img')).getAttribute('src'), '/original/0');
    assert.doesNotMatch(doc.body.textContent, /空尺码/);
    (await find('.bs-lightbox')).dispatchEvent(new w.Event('cancel', { cancelable: true }));
    (await find('.bs-sheet:not(:has(.bs-lightbox)) header button')).click();
    (await find('nav button:last-child')).click();
    (await find('.bs-capture button')).click();
    await find('.bs-empty-photos button');
    assert.match((await find('.bs-states [aria-pressed=true]')).textContent, /待定/);
    assert.equal(doc.querySelector('.bs-tags [aria-pressed=true]'), null);
  } finally {
    w.close();
  }
}

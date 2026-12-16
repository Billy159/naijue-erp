import assert from 'node:assert/strict';
import fs from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { pathToFileURL } from 'node:url';

const REPO_ROOT = process.cwd();

test('production build emits unified V2 index.html, v2.html, mobile-photo.html, help-sales.html, code-split chunks, and zero jszip', async () => {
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
      assert.ok(html.includes('/assets/test-verify/v2.css'), `Expected ${htmlName} to reference v2.css`);
      assert.ok(html.includes('/assets/test-verify/v2.js'), `Expected ${htmlName} to reference v2.js`);
      assert.ok(html.includes('nj-startup-card'), `Expected ${htmlName} to include branded startup card`);
      assert.ok(html.includes('__njSessionPrefetch'), `Expected ${htmlName} to start parallel /auth/session preflight`);
      assert.ok(!html.includes('source-styles/'), `${htmlName} must not load retired legacy source-styles/`);
    }

    const mobileHtml = fs.readFileSync(path.join(outdir, 'mobile-photo.html'), 'utf8');
    assert.ok(mobileHtml.includes('/assets/test-verify/mobile-photo.js'), 'Expected mobile-photo.html to reference mobile-photo.js');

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
  } finally {
    await rm(temp, { recursive: true, force: true });
  }
});

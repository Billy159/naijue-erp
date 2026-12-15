import assert from 'node:assert/strict';
import fs from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { pathToFileURL } from 'node:url';

const REPO_ROOT = process.cwd();

test('production build emits unified V2 index.html, v2.html, mobile-photo.html, and zero orphan CSS files', async () => {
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
    const cssOutputs = result.outputs.filter((o: { path: string }) => o.path.endsWith('.css'));
    const cssPaths = cssOutputs.map(o => o.path).sort();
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
      assert.ok(!html.includes('source-styles/'), `${htmlName} must not load retired legacy source-styles/`);
    }
    const mobileHtml = fs.readFileSync(path.join(outdir, 'mobile-photo.html'), 'utf8');
    assert.ok(mobileHtml.includes('/assets/test-verify/mobile-photo.js'), 'Expected mobile-photo.html to reference mobile-photo.js');
  } finally {
    await rm(temp, { recursive: true, force: true });
  }
});

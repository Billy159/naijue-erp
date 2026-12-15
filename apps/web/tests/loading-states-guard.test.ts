import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';

const WEB_APP_ROOT = path.resolve(import.meta.dirname, '../src/app');

function readAppFile(rel: string): string {
  return fs.readFileSync(path.join(WEB_APP_ROOT, rel), 'utf8');
}

test('global shell and entry loading states use unified skeletons instead of raw text or error styling', () => {
  const baseCss = readAppFile('styles/shared/base-reset-shell.css');
  assert.match(baseCss, /@import\s+["']\.\/loading-states\.css["']/, 'base-reset-shell.css (always active on every route) must import ./loading-states.css');
  const shellCss = readAppFile('styles/shell.css');
  assert.doesNotMatch(shellCss, /loading-states\.css/, 'shell.css is deactivated on route switches and must not be the owner of loading-states.css');

  const transfersFeature = readAppFile('runtime/documents/transfers-feature.ts');
  assert.match(transfersFeature, /loadRoutePage\(route\)/, 'transfers-feature must preload and pass route page modules to avoid redundant AsyncLeaf suspense');
  const salesFeature = readAppFile('runtime/documents/sales-feature.ts');
  assert.match(salesFeature, /loadRoutePage\(route\)/, 'sales-feature must preload and pass route page modules to avoid redundant AsyncLeaf suspense');

  const runtimeHost = readAppFile('runtime/common/runtime-host.tsx');
  assert.match(runtimeHost, /Object\.hasOwn\(captions,\s*next\)/, 'route caption lookup must check own properties so hashes like #constructor cannot return Object.prototype properties');
  assert.match(runtimeHost, /renderRouteLoadingSkeleton\(/, 'route navigation must render unified page skeleton');
  assert.doesNotMatch(runtimeHost, /status\(['"]正在加载页面…['"]\)/, 'route navigation must not fall back to raw iw-state text bar');
  assert.match(runtimeHost, /<BootLoadingCard\b/, 'auth boot state must render BootLoadingCard');
  assert.match(runtimeHost, /<UnifiedAccountFooter\b/, 'legacy shell must mount unified bottom-left account footer');

  const catalogueControls = readAppFile('runtime/catalogue/source-controls.tsx');
  assert.doesNotMatch(
    catalogueControls,
    /className="inline-error"[^>]*>\{phase\s*===\s*'loading'/,
    'catalogue loading notice must not reuse red .inline-error styling',
  );

  const salesEntry = readAppFile('runtime/documents/sales-entry.tsx');
  assert.match(salesEntry, /layout="form"/, 'sales document routes must use form skeleton layout');
  assert.match(salesEntry, /layout="table"/, 'sales list route must use table skeleton layout');

  const transfersEntry = readAppFile('runtime/documents/transfers-entry.tsx');
  assert.match(transfersEntry, /layout="form"/, 'transfer document routes must use form skeleton layout');
  assert.match(transfersEntry, /layout="table"/, 'transfer list route must use table skeleton layout');

  const matrix = readAppFile('runtime/inventory/matrix.tsx');
  assert.match(matrix, /<TableAreaSkeleton\b/, 'inventory matrix loading must render TableAreaSkeleton');

  const buildHost = fs.readFileSync(path.resolve(WEB_APP_ROOT, '../../build-production-host.mjs'), 'utf8');
  assert.match(buildHost, /nj-startup-card/, 'initial HTML startup shell must render branded startup card matching BootLoadingCard');
  assert.doesNotMatch(buildHost, /系统正在加载；若页面未能显示/, 'initial HTML startup shell must not render bare unstyled loading text');

  const replenishDetail = readAppFile('runtime/documents/replenishment-detail.tsx');
  assert.match(replenishDetail, /<PageLoadingSkeleton\b/, 'replenishment detail loading must render PageLoadingSkeleton');
});

test('settings modals and document history dialogs use ModalLoadingSkeleton instead of bare loading paragraphs', () => {
  const modalFiles = [
    'runtime/documents/document-history-dialog.tsx',
    'runtime/settings/account-form.tsx',
    'runtime/settings/accounts-page.tsx',
    'runtime/settings/audit-drawer.tsx',
    'runtime/settings/parties-page.tsx',
    'runtime/settings/party-form.tsx',
    'runtime/settings/payment-form.tsx',
    'runtime/settings/payments-page.tsx',
    'runtime/settings/staff-form.tsx',
    'runtime/settings/staff-page.tsx',
    'runtime/settings/store-form.tsx',
    'runtime/settings/stores-page.tsx',
  ];
  for (const rel of modalFiles) {
    const content = readAppFile(rel);
    assert.match(content, /ModalLoadingSkeleton/, `${rel} must use ModalLoadingSkeleton`);
    assert.doesNotMatch(content, /<p role="status">正在(?:加载|读取)[^<]*<\/p>/, `${rel} must not render bare loading paragraph`);
  }
});

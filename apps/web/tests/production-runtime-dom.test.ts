import assert from 'node:assert/strict';
import fs from 'node:fs';
import { mkdtemp, rm, symlink } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { pathToFileURL } from 'node:url';
import { build } from 'esbuild';
import { ReadContext } from '../src/loading/read-scope.ts';
import type { InventoryPage as InventoryPageDto, InventoryParameters } from '../src/inventory/contracts.ts';
import type { QueryRead } from '../src/loading/latest-query.ts';

const REPO_ROOT = process.cwd();

function installDomGlobals(domWindow: Record<string, unknown>) {
  const keys = [
    'window', 'document', 'Element', 'HTMLElement', 'SVGElement', 'Node',
    'HTMLInputElement', 'HTMLButtonElement', 'HTMLDialogElement', 'HTMLFormElement',
    'Event', 'MouseEvent', 'KeyboardEvent', 'PointerEvent', 'MutationObserver',
    'ResizeObserver', 'getComputedStyle', 'requestAnimationFrame', 'cancelAnimationFrame',
    'innerWidth', 'innerHeight', 'localStorage', 'IS_REACT_ACT_ENVIRONMENT',
  ];
  const saved = new Map<string, PropertyDescriptor | undefined>();
  for (const key of keys) {
    saved.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
    let value: unknown;
    if (key === 'IS_REACT_ACT_ENVIRONMENT') value = true;
    else if (key === 'ResizeObserver') value = class { observe() {} unobserve() {} disconnect() {} };
    else if (key === 'PointerEvent') value = domWindow['MouseEvent'];
    else value = domWindow[key];
    Object.defineProperty(globalThis, key, { configurable: true, value });
  }
  return () => {
    for (const [key, desc] of saved) {
      if (desc) Object.defineProperty(globalThis, key, desc);
      else Reflect.deleteProperty(globalThis, key);
    }
  };
}

test('production build emits zero orphan CSS files outside source-styles/', async () => {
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
    const orphanCss = cssOutputs.filter((o: { path: string }) => !o.path.startsWith('source-styles/'));
    assert.deepEqual(
      orphanCss,
      [],
      `Production bundle emitted unreferenced orphan CSS file(s): ${orphanCss.map((o: { path: string }) => o.path).join(', ')}`,
    );
    assert.ok(cssOutputs.length >= 10, 'Expected production source-styles/* stylesheets');
  } finally {
    await rm(temp, { recursive: true, force: true });
  }
});

test('production InventoryPage handles idle zero-read, explicit query, settings Escape, and identity revocation', async () => {
  const require = createRequire(import.meta.url);
  const { JSDOM } = require('jsdom') as {
    JSDOM: new (html: string, options?: { url?: string; pretendToBeVisual?: boolean }) => {
      window: Record<string, unknown> & {
        document: Document;
        HTMLDialogElement: { prototype: { showModal: () => void; close: () => void } };
        HTMLElement: { prototype: { getBoundingClientRect: () => DOMRect; scrollTo: () => void } };
        KeyboardEvent: typeof KeyboardEvent;
        close: () => void;
      };
    };
  };
  const dom = new JSDOM('<!doctype html><div id="root"></div><dialog id="gold-drawer"><div id="gold-drawer-content"></div></dialog>', {
    url: 'https://erp.example.test/',
    pretendToBeVisual: true,
  });
  dom.window.HTMLDialogElement.prototype.showModal = function (this: HTMLDialogElement) { this.setAttribute('open', ''); };
  dom.window.HTMLDialogElement.prototype.close = function (this: HTMLDialogElement) { this.removeAttribute('open'); };
  dom.window.HTMLElement.prototype.scrollTo = () => {};
  const restoreGlobals = installDomGlobals(dom.window);
  const temp = await mkdtemp(path.join(tmpdir(), 'naijue-prod-inv-dom-'));
  await symlink(path.join(REPO_ROOT, 'node_modules'), path.join(temp, 'node_modules'));
  let root: { render(node: unknown): void; unmount(): void } | undefined;
  let actFn: ((work: () => Promise<void> | void) => Promise<void>) | undefined;
  try {
    const outfile = path.join(temp, 'entry.mjs');
    await build({
      stdin: {
        contents: `
          export { createElement, act } from 'react';
          export { createRoot } from 'react-dom/client';
          export { InventoryPage } from './apps/web/src/app/runtime/inventory/page.tsx';
        `,
        resolveDir: REPO_ROOT,
        sourcefile: 'prod-inv-entry.tsx',
      },
      outfile,
      bundle: true,
      platform: 'browser',
      format: 'esm',
      jsx: 'automatic',
      external: ['react', 'react-dom', 'react-dom/*'],
      banner: { js: "import { createRequire } from 'node:module'; const require = createRequire(import.meta.url);" },
      plugins: [{
        name: 'stub-shadow-controls',
        setup(b) {
          b.onLoad({ filter: /candidates\.tsx$/ }, () => ({ loader: 'tsx', contents: 'export const CandidateSelect = () => null;' }));
          b.onLoad({ filter: /ui\/pagination\.tsx$/ }, () => ({ loader: 'tsx', contents: 'export const Pagination = () => null; export const SingleChoice = () => null;' }));
          b.onLoad({ filter: /ui\/source-control\.tsx$/ }, () => ({ loader: 'tsx', contents: 'export const SourceControl = () => null; export const SourceEmpty = (p: { title: string; description: string }) => <div><strong>{p.title}</strong><span>{p.description}</span></div>;' }));
        },
      }],
      loader: { '.css': 'empty' },
      logLevel: 'warning',
    });
    const mod = await import(pathToFileURL(outfile).href);
    actFn = mod.act;
    const host = dom.window.document.getElementById('root')!;
    const ledgerDialog = dom.window.document.getElementById('gold-drawer') as HTMLDialogElement;
    root = mod.createRoot(host);

    const reads: QueryRead<InventoryParameters>[] = [];
    const pageDto: InventoryPageDto = {
      page: 1,
      pageSize: 100,
      exactTotalProducts: 1,
      warehouseLabels: ['总仓'],
      allMatchesTotal: { knownQuantity: '5', completeness: 'complete', unknownCells: 0 },
      readReference: 'inventory:test-ref',
      products: [{
        id: '00000000-0000-4000-8000-000000000001',
        code: 'NJ-001',
        name: '测试夹克',
        categoryLabel: '夹克',
        supplierLabel: '测试供应商',
        seasonLabel: '春',
        sizeGroup: { id: '00000000-0000-4000-8000-000000000002', label: '标准码' },
        sizes: [{ id: '00000000-0000-4000-8000-000000000003', label: '170/M' }],
        colorFits: [{
          color: { id: '00000000-0000-4000-8000-000000000004', label: '黑色' },
          fit: { id: '00000000-0000-4000-8000-000000000005', label: 'A版' },
          rows: [{
            warehouse: { id: '00000000-0000-4000-8000-000000000006', label: '总仓' },
            cells: { '00000000-0000-4000-8000-000000000003': { state: 'known', skuId: '00000000-0000-4000-8000-000000000007', quantity: '5' } },
            total: { knownQuantity: '5', completeness: 'complete', unknownCells: 0 },
          }],
          sizeTotals: { '00000000-0000-4000-8000-000000000003': { knownQuantity: '5', completeness: 'complete', unknownCells: 0 } },
          total: { knownQuantity: '5', completeness: 'complete', unknownCells: 0 },
        }],
        sizeTotals: { '00000000-0000-4000-8000-000000000003': { knownQuantity: '5', completeness: 'complete', unknownCells: 0 } },
        total: { knownQuantity: '5', completeness: 'complete', unknownCells: 0 },
      }],
    };
    const context = new ReadContext({ accountId: '00000000-0000-4000-8000-000000000099', sessionRevision: '1', permissionRevision: '1', role: 'ADMIN' });
    const scope = context.createScope('prod-inv-test');
    const reader = {
      async readInventory(read: QueryRead<InventoryParameters>) { reads.push(read); return pageDto; },
      async readCandidates() { return { items: [], exactTotal: 0, page: 1 }; },
    };
    const render = async () => actFn!(async () => {
      root!.render(mod.createElement(mod.InventoryPage, {
        scope,
        reader,
        productReader: {},
        outputReader: {},
        ledgerReader: {},
        ledgerDialog,
        createWorkbook: async () => new Uint8Array(),
        onAccessFailure: () => {},
        onViewProduct: () => {},
      }));
    });
    const button = (label: string) => Array.from(host.querySelectorAll('button')).find(b => b.textContent?.trim() === label);

    await render();
    assert.equal(reads.length, 0, 'Initial idle render must perform zero inventory queries');
    assert.match(host.textContent ?? '', /等待查询/);

    await actFn!(async () => { button('查询')!.click(); });
    await actFn!(async () => { await new Promise(resolve => setTimeout(resolve, 20)); });
    assert.equal(reads.length, 1);
    assert.match(host.textContent ?? '', /1 款商品/);

    await actFn!(async () => { button('显示设置')!.click(); });
    assert.ok(dom.window.document.querySelector('[role="dialog"][aria-label="显示设置"]'));
    await actFn!(async () => {
      dom.window.document.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    });
    assert.equal(dom.window.document.querySelector('[role="dialog"][aria-label="显示设置"]'), null);

    await actFn!(async () => {
      context.replaceIdentity({ accountId: '00000000-0000-4000-8000-000000000099', sessionRevision: '2', permissionRevision: '2', role: 'ADMIN' });
    });
    assert.equal(host.textContent, '', 'Identity revocation must clear stale inventory UI');
    context.clear();
  } finally {
    if (root && actFn) await actFn(async () => { root!.unmount(); });
    dom.window.close();
    restoreGlobals();
    await rm(temp, { recursive: true, force: true });
  }
});

test('createProductsFeature tracks unresolved recovery writes accurately instead of hardcoding false', async () => {
  const featureSrc = fs.readFileSync(path.join(REPO_ROOT, 'apps/web/src/app/runtime/products/feature.ts'), 'utf8');
  assert.doesNotMatch(featureSrc, /hasUnresolvedWrite:\s*\(\)\s*=>\s*false/, 'products/feature.ts must not hardcode hasUnresolvedWrite to false');
  assert.match(featureSrc, /productRecovery\.size\s*>\s*0/);
  assert.match(featureSrc, /activeUnresolvedWrite/);
});

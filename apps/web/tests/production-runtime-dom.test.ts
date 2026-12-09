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

test('ProductEditor reports unresolved write while submitting and clears it on commit so post-save navigation succeeds', async () => {
  const require = createRequire(import.meta.url);
  const { JSDOM } = require('jsdom') as {
    JSDOM: new (html: string, options?: { url?: string; pretendToBeVisual?: boolean }) => {
      window: Record<string, unknown> & {
        document: Document;
        HTMLDialogElement: { prototype: { showModal: () => void; close: () => void } };
        HTMLElement: { prototype: { getBoundingClientRect: () => DOMRect; scrollTo: () => void } };
        close: () => void;
      };
    };
  };
  const dom = new JSDOM('<!doctype html><div id="root"></div>', {
    url: 'https://erp.example.test/',
    pretendToBeVisual: true,
  });
  dom.window.HTMLDialogElement.prototype.showModal = function (this: HTMLDialogElement) { this.setAttribute('open', ''); };
  dom.window.HTMLDialogElement.prototype.close = function (this: HTMLDialogElement) { this.removeAttribute('open'); };
  dom.window.HTMLElement.prototype.scrollTo = () => {};
  const restoreGlobals = installDomGlobals(dom.window);
  const temp = await mkdtemp(path.join(tmpdir(), 'naijue-prod-editor-dom-'));
  await symlink(path.join(REPO_ROOT, 'node_modules'), path.join(temp, 'node_modules'));
  let root: { render(node: unknown): void; unmount(): void } | undefined;
  let actFn: ((work: () => Promise<void> | void) => Promise<void>) | undefined;
  try {
    const outfile = path.join(temp, 'editor-entry.mjs');
    await build({
      stdin: {
        contents: `
          export { createElement, act } from 'react';
          export { createRoot } from 'react-dom/client';
          export { ProductEditor } from './apps/web/src/app/runtime/products/editor.tsx';
        `,
        resolveDir: REPO_ROOT,
        sourcefile: 'prod-editor-entry.tsx',
      },
      outfile,
      bundle: true,
      platform: 'browser',
      format: 'esm',
      jsx: 'automatic',
      external: ['react', 'react-dom', 'react-dom/*'],
      banner: { js: "import { createRequire } from 'node:module'; const require = createRequire(import.meta.url);" },
      plugins: [{
        name: 'stub-editor-subcontrols',
        setup(b) {
          b.onLoad({ filter: /editor-fields\.tsx$/ }, () => ({ loader: 'tsx', contents: 'export const EditorChoice = () => null; export const SpecSelection = () => null;' }));
          b.onLoad({ filter: /ui\/source-control\.tsx$/ }, () => ({ loader: 'tsx', contents: 'export const SourceControl = () => null; export const SourceEmpty = () => null;' }));
        },
      }],
      loader: { '.css': 'empty' },
      logLevel: 'warning',
    });
    const mod = await import(pathToFileURL(outfile).href);
    actFn = mod.act;
    const host = dom.window.document.getElementById('root')!;
    root = mod.createRoot(host);

    const productId = '00000000-0000-4000-8000-000000000101';
    const baseDetail = (version: number) => ({
      productId,
      version,
      deletedAt: null,
      values: {
        productCode: 'NJ-101',
        name: '测试西装',
        categoryId: '00000000-0000-4000-8000-000000000201',
        supplierId: '00000000-0000-4000-8000-000000000202',
        seasonIds: [],
        sizeGroupId: '00000000-0000-4000-8000-000000000203',
        year: 2026,
        systemItemCode: 'SYS-101',
        thickness: null,
        collarPantsType: null,
        defaultBarcodeSchemeId: '00000000-0000-4000-8000-000000000204',
        enabled: true,
        prices: {
          purchase_price: '200.00',
          retail_price: '599.00',
          wholesale5_price: '350.00',
          wholesale6_price: null,
          wholesale7_price: null,
          wholesale8_price: null,
          wholesale9_price: null,
          wholesale10_price: null,
          minimum_price: '300.00',
        },
      },
      skus: [{
        id: '00000000-0000-4000-8000-000000000301',
        expectedVersion: version,
        skuCode: 'NJ-101-BLK-A-M',
        colorId: '00000000-0000-4000-8000-000000000302',
        fitId: '00000000-0000-4000-8000-000000000303',
        sizeId: '00000000-0000-4000-8000-000000000304',
        enabled: true,
      }],
      barcodes: [{
        id: '00000000-0000-4000-8000-000000000401',
        barcode: '6900000001011',
        kind: 'MAIN' as const,
        colorId: '00000000-0000-4000-8000-000000000302',
        fitId: '00000000-0000-4000-8000-000000000303',
        sizeId: '00000000-0000-4000-8000-000000000304',
        schemeId: '00000000-0000-4000-8000-000000000204',
        enabled: true,
      }],
      references: {
        categoryPath: [{ id: '00000000-0000-4000-8000-000000000201', name: '西服', code: 'XF' }],
        supplier: { id: '00000000-0000-4000-8000-000000000202', name: '默认供应商', code: 'S1', enabled: true },
        seasons: [],
        sizeGroup: { id: '00000000-0000-4000-8000-000000000203', name: '标准码', code: 'SG' },
        defaultBarcodeScheme: { id: '00000000-0000-4000-8000-000000000204', name: '2026年条码方案', code: '2026', ruleVersion: '2026', status: 'CURRENT' as const },
      },
    });

    let resolveExecute!: (value: { operationId: string; kind: 'PRODUCT'; targetId: string; version: number }) => void;
    let resolveConfirmRead!: (value: ReturnType<typeof baseDetail>) => void;
    let detailReadCount = 0;

    const guards: { canLeave: (() => boolean) | null; unresolvedWrite: (() => boolean) | null } = {
      canLeave: null,
      unresolvedWrite: null,
    };
    const savedIds: string[] = [];

    const context = new ReadContext({ accountId: '00000000-0000-4000-8000-000000000099', sessionRevision: '1', permissionRevision: '1', role: 'ADMIN' });
    const scope = context.createScope('prod-editor-test');
    const capability = {
      loadStyles: async () => {},
      reader: {
        async readDetail() {
          detailReadCount += 1;
          if (detailReadCount === 1) return baseDetail(1);
          return new Promise<ReturnType<typeof baseDetail>>(resolve => { resolveConfirmRead = resolve; });
        },
        async readCandidates() { return { kind: 'categories', page: 1, pageSize: 20, total: 0, items: [] }; },
      },
      client: {
        execute() {
          return new Promise<{ operationId: string; kind: 'PRODUCT'; targetId: string; version: number }>(resolve => {
            resolveExecute = resolve;
          });
        },
        async receipt() { throw new Error('unexpected receipt lookup'); },
      },
      newRequestKey: () => 'req-product-commit-test-1',
      allowedActions: ['CREATE', 'EDIT', 'DELETE'] as const,
      onRecoveryRequired: () => {},
      productReader: {
        async readProductSpecifications() { return { colors: [], fits: [], sizes: [] }; },
      },
      dictionaryReader: {
        async readSizeGroups() { return { items: [], exactTotal: 0, page: 1 }; },
      },
    };

    await actFn!(async () => {
      root!.render(mod.createElement(mod.ProductEditor, {
        parent: scope,
        productId,
        capability,
        http: {},
        onAccessFailure: () => {},
        onCanLeaveChange: (guard: (() => boolean) | null) => { guards.canLeave = guard; },
        onUnresolvedWriteChange: (guard: (() => boolean) | null) => { guards.unresolvedWrite = guard; },
        onClose: () => {},
        onSaved: (id: string) => { savedIds.push(id); },
      }));
    });
    await actFn!(async () => { await new Promise(resolve => setTimeout(resolve, 20)); });

    assert.equal(detailReadCount, 1);
    assert.equal(guards.unresolvedWrite?.(), false, 'Idle loaded editor must not report unresolved write');
    assert.equal(guards.canLeave?.(), true, 'Clean idle editor must allow leaving');

    const saveButton = Array.from(host.querySelectorAll('button')).find(b => b.textContent?.trim() === '保存');
    assert.ok(saveButton, 'Save button must be rendered');
    await actFn!(async () => { saveButton!.click(); });

    assert.equal(guards.unresolvedWrite?.(), true, 'In-flight submitting command must report unresolved write');
    assert.equal(guards.canLeave?.(), false, 'In-flight submitting command must block leaving');

    await actFn!(async () => {
      resolveExecute({ operationId: 'op-1', kind: 'PRODUCT', targetId: productId, version: 2 });
      await new Promise(resolve => setTimeout(resolve, 20));
    });

    assert.equal(detailReadCount, 2, 'Committed save must trigger post-commit detail confirmation read');
    assert.equal(guards.unresolvedWrite?.(), false, 'Committed command must clear unresolved-write guard so post-save navigation is not blocked');
    assert.equal(guards.canLeave?.(), false, 'Manual navigation stays guarded until post-commit detail confirmation finishes');
    assert.deepEqual(savedIds, [], 'onSaved waits until post-commit detail confirmation succeeds');

    await actFn!(async () => {
      resolveConfirmRead(baseDetail(2));
      await new Promise(resolve => setTimeout(resolve, 20));
    });

    assert.deepEqual(savedIds, [productId], 'onSaved must fire with the committed product ID');
    assert.equal(guards.unresolvedWrite?.(), false, 'Unresolved-write guard must remain false when onSaved hands off navigation');
    context.clear();
  } finally {
    if (root && actFn) await actFn(async () => { root!.unmount(); });
    dom.window.close();
    restoreGlobals();
    await rm(temp, { recursive: true, force: true });
  }
});

test('TransferScanner locks input immediately on failed scan and resumes only after explicit operator action', async () => {
  const require = createRequire(import.meta.url);
  const { JSDOM } = require('jsdom') as {
    JSDOM: new (html: string, opts: { url: string; pretendToBeVisual: boolean }) => {
      window: Record<string, unknown> & {
        document: Document;
        HTMLInputElement: typeof HTMLInputElement;
        Event: typeof Event;
        KeyboardEvent: typeof KeyboardEvent;
        MouseEvent: typeof MouseEvent;
        FocusEvent: typeof FocusEvent;
        close: () => void;
      };
    };
  };
  const dom = new JSDOM('<!doctype html><div id="root"><button id="anchor">扫码</button></div>', {
    url: 'https://erp.example.test/',
    pretendToBeVisual: true,
  });
  const restoreGlobals = installDomGlobals(dom.window);
  const temp = await mkdtemp(path.join(tmpdir(), 'naijue-prod-scan-dom-'));
  await symlink(path.join(REPO_ROOT, 'node_modules'), path.join(temp, 'node_modules'));
  let root: { render(node: unknown): void; unmount(): void } | undefined;
  let actFn: ((work: () => Promise<void> | void) => Promise<void>) | undefined;
  try {
    const outfile = path.join(temp, 'scan-entry.mjs');
    await build({
      stdin: {
        contents: `
          export { createElement, act } from 'react';
          export { createRoot } from 'react-dom/client';
          export { default as TransferScanner } from './apps/web/src/app/runtime/documents/transfer-scanner.tsx';
        `,
        resolveDir: REPO_ROOT,
        sourcefile: 'prod-scan-entry.tsx',
      },
      outfile,
      bundle: true,
      platform: 'browser',
      format: 'esm',
      jsx: 'automatic',
      external: ['react', 'react-dom', 'react-dom/*'],
      banner: { js: "import { createRequire } from 'node:module'; const require = createRequire(import.meta.url);" },
      loader: { '.css': 'empty' },
      logLevel: 'warning',
    });
    const mod = await import(pathToFileURL(outfile).href);
    actFn = mod.act;
    const host = dom.window.document.getElementById('root')!;
    const anchor = dom.window.document.getElementById('anchor') as HTMLElement;
    root = mod.createRoot(host);

    let scanCalls = 0;
    const listeners = new Set<() => void>();
    let scanSnapshot = { phase: 'idle', message: '' };
    const controller = {
      subscribe: (fn: () => void) => { listeners.add(fn); return () => listeners.delete(fn); },
      getSnapshot: () => scanSnapshot,
      scan: async (code: string) => {
        scanCalls++;
        scanSnapshot = { phase: 'not-found', message: `条码 ${code} 不存在` };
        for (const fn of listeners) fn();
        return false;
      },
      dispose: () => {},
    };
    const draft = { businessDate: '2026-12-03', note: '', from: null, to: null, lines: [{ sku: null, product: { id: 'p1', code: 'P1', name: '测试款', sizeGroupId: 'sg1' }, specification: { color: { id: 'c1', name: '黑色' }, fit: { id: 'f1', name: '常规' }, size: { id: 's1', name: 'M' }, sizeGroup: { id: 'sg1', name: '常规尺码' } }, quantity: '5' }] };
    const proposalSnapshot = { draft, matrixQuantities: { 'cell-1': { product: { id: 'p1' }, colorId: 'c1', fitId: 'f1', sizeId: 's2', quantity: '2' } }, pending: { quantities: { 'sku-p': '3' }, sizeQuantities: {} } };
    const session = {
      canScan: true,
      subscribe: () => () => {},
      getSnapshot: () => proposalSnapshot,
      setQuantity: () => true,
      removeLine: () => true,
      restoreSnapshot: () => true,
    };

    await actFn!(async () => {
      root!.render(mod.createElement(mod.TransferScanner, {
        controller,
        session,
        anchor,
        busy: false,
        close: () => {},
      }));
    });

    const input = dom.window.document.getElementById('transfer-scan-input') as HTMLInputElement;
    assert.ok(input);
    assert.equal(input.disabled, false);
    assert.equal(dom.window.document.querySelector('[data-scan-total-qty]')?.textContent, '10', 'TransferScanner total must include unresolved lines, matrix cells, and pending quantities');

    const setter = Object.getOwnPropertyDescriptor(dom.window.HTMLInputElement.prototype, 'value')!.set!;
    await actFn!(async () => {
      setter.call(input, 'BAD-CODE-001');
      input.dispatchEvent(new dom.window.Event('input', { bubbles: true }));
    });
    await actFn!(async () => {
      input.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
      await new Promise(resolve => setTimeout(resolve, 25));
    });

    assert.equal(scanCalls, 1);
    assert.equal(input.disabled, true, 'Failed warehouse scan MUST lock #transfer-scan-input immediately');
    assert.match(dom.window.document.body.textContent ?? '', /扫码失败 · 已暂停/);
    assert.equal(dom.window.document.querySelector('[data-scan-total-qty]')?.textContent, '10', 'TransferScanner total must remain visible in error state');

    await actFn!(async () => {
      setter.call(input, 'SHOULD-BE-BLOCKED');
      input.dispatchEvent(new dom.window.Event('input', { bubbles: true }));
      input.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
      await new Promise(resolve => setTimeout(resolve, 25));
    });
    assert.equal(scanCalls, 1, 'Paused scanner must ignore subsequent Enter scans until operator clears error');

    const ignoreBtn = Array.from(dom.window.document.querySelectorAll('button')).find(b => b.textContent === '忽略并继续') as HTMLButtonElement;
    assert.ok(ignoreBtn);
    await actFn!(async () => {
      ignoreBtn.click();
      await new Promise(resolve => setTimeout(resolve, 25));
    });
    assert.equal(input.disabled, false, 'Clicking 忽略并继续 must unlock #transfer-scan-input');
  } finally {
    if (root && actFn) await actFn(async () => { root!.unmount(); });
    dom.window.close();
    restoreGlobals();
    await rm(temp, { recursive: true, force: true });
  }
});

test('TransferReadBody read-only view hides required asterisks and keeps 查看扫码记录 drawer accessible', async () => {
  const require = createRequire(import.meta.url);
  const { JSDOM } = require('jsdom') as {
    JSDOM: new (html: string, opts: { url: string; pretendToBeVisual: boolean }) => {
      window: Record<string, unknown> & {
        document: Document;
        KeyboardEvent: typeof KeyboardEvent;
        close: () => void;
      };
    };
  };
  const dom = new JSDOM('<!doctype html><div id="root"></div>', {
    url: 'https://erp.example.test/',
    pretendToBeVisual: true,
  });
  const restoreGlobals = installDomGlobals(dom.window);
  const temp = await mkdtemp(path.join(tmpdir(), 'naijue-prod-transfer-ro-'));
  await symlink(path.join(REPO_ROOT, 'node_modules'), path.join(temp, 'node_modules'));
  let root: { render(node: unknown): void; unmount(): void } | undefined;
  let actFn: ((work: () => Promise<void> | void) => Promise<void>) | undefined;
  try {
    const outfile = path.join(temp, 'transfer-ro-entry.mjs');
    await build({
      stdin: {
        contents: `
          export { createElement, act } from 'react';
          export { createRoot } from 'react-dom/client';
          export { TransferReadBody } from './apps/web/src/app/runtime/documents/transfers-view.tsx';
          export { detail as transferDetailFixture } from './apps/web/src/transfers/commands/fixtures.test-support.ts';
        `,
        resolveDir: REPO_ROOT,
        sourcefile: 'prod-transfer-ro-entry.tsx',
      },
      outfile,
      bundle: true,
      platform: 'browser',
      format: 'esm',
      jsx: 'automatic',
      external: ['react', 'react-dom', 'react-dom/*'],
      banner: { js: "import { createRequire } from 'node:module'; const require = createRequire(import.meta.url);" },
      loader: { '.css': 'text' },
      logLevel: 'warning',
    });
    const mod = await import(pathToFileURL(outfile).href);
    actFn = mod.act;
    const host = dom.window.document.getElementById('root')!;
    root = mod.createRoot(host);

    for (const status of ['APPROVED', 'VOID'] as const) {
      await actFn!(async () => {
        root!.render(mod.createElement(mod.TransferReadBody, {
          data: mod.transferDetailFixture(status),
          actions: null,
        }));
      });

      assert.equal(dom.window.document.querySelectorAll('.ui-required').length, 0, `${status} read-only transfer view must hide .ui-required asterisks`);
      const scanBtn = Array.from(dom.window.document.querySelectorAll('button')).find(b => b.textContent === '查看扫码记录') as HTMLButtonElement | undefined;
      assert.ok(scanBtn, `${status} read-only transfer view must keep 查看扫码记录 button`);

      await actFn!(async () => {
        scanBtn!.click();
      });
      const dialog = dom.window.document.querySelector('aside[role="dialog"][aria-label="查看扫码记录"]') as HTMLElement | null;
      assert.ok(dialog, `${status} clicking 查看扫码记录 must open read-only scan dialog`);

      await actFn!(async () => {
        dialog!.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
      });
      assert.equal(dom.window.document.querySelector('aside[role="dialog"][aria-label="查看扫码记录"]'), null, `${status} Escape must close scan dialog`);
      assert.equal(dom.window.document.activeElement, scanBtn, `${status} closing scan dialog must restore focus to anchor button`);
    }
  } finally {
    if (root && actFn) await actFn(async () => { root!.unmount(); });
    dom.window.close();
    restoreGlobals();
    await rm(temp, { recursive: true, force: true });
  }
});

test('runtime shell places 进货单 right below 调拨单 and blocks SALESPERSON from purchase routes and ledger links', () => {
  const html = fs.readFileSync(path.join(REPO_ROOT, 'apps/web/src/app/runtime.html'), 'utf8');
  assert.match(html, /data-route="transfer">调拨单<\/a><a class="nav child" href="#purchase" data-route="purchase">进货单<\/a>/);
  const hostSrc = fs.readFileSync(path.join(REPO_ROOT, 'apps/web/src/app/runtime/common/runtime-host.tsx'), 'utf8');
  assert.match(hostSrc, /target !== 'purchase' && !target\.startsWith\('purchase\/'\)/);
  assert.match(hostSrc, /kind === 'PURCHASE' && \(!options\.routes\.transfers \|\| !hasAnyStaffRole\(principal, 'ADMIN', 'WAREHOUSE'\)\)/);
  const ledgerSrc = fs.readFileSync(path.join(REPO_ROOT, 'apps/web/src/app/runtime/inventory/ledger.tsx'), 'utf8');
  assert.match(ledgerSrc, /entry\.source\.kind==='PURCHASE'&&!\(p\.scope\.identity\.role&&hasAnyStaffRole\(\{role:p\.scope\.identity\.role,roles:p\.scope\.identity\.roles\},'ADMIN','WAREHOUSE'\)\)/);
  const purchaseFeatureSrc = fs.readFileSync(path.join(REPO_ROOT, 'apps/web/src/app/runtime/documents/purchases-feature.tsx'), 'utf8');
  assert.doesNotMatch(purchaseFeatureSrc, /createResponsibleCapability/, 'Purchase feature must use purchase-only ADMIN/WAREHOUSE responsible staff endpoint instead of generic all-staff capability');
  assert.match(purchaseFeatureSrc, /client\.readResponsibleStaff/);
});

test('PurchasesEditor preserves distinct per-size unit prices, propagates default-price failure, and retries approve without duplicate draft', async () => {
  const require = createRequire(import.meta.url);
  const { JSDOM } = require('jsdom') as {
    JSDOM: new (html: string, options?: { url?: string; pretendToBeVisual?: boolean }) => {
      window: Record<string, unknown> & {
        document: Document;
        HTMLDialogElement: { prototype: { showModal: () => void; close: () => void } };
        HTMLElement: { prototype: { getBoundingClientRect: () => DOMRect; scrollTo: () => void } };
        HTMLInputElement: { prototype: HTMLInputElement };
        Event: typeof Event;
        KeyboardEvent: typeof KeyboardEvent;
        MouseEvent: typeof MouseEvent;
        FocusEvent: typeof FocusEvent;
        close: () => void;
      };
    };
  };
  const dom = new JSDOM('<!doctype html><div id="root"></div>', { url: 'https://erp.example.test/', pretendToBeVisual: true });
  dom.window.HTMLDialogElement.prototype.showModal = function (this: HTMLDialogElement) { this.setAttribute('open', ''); };
  dom.window.HTMLDialogElement.prototype.close = function (this: HTMLDialogElement) { this.removeAttribute('open'); };
  dom.window.HTMLElement.prototype.scrollTo = () => {};
  const restoreGlobals = installDomGlobals(dom.window);
  const temp = await mkdtemp(path.join(tmpdir(), 'naijue-purchase-editor-dom-'));
  await symlink(path.join(REPO_ROOT, 'node_modules'), path.join(temp, 'node_modules'));
  let root: { render(node: unknown): void; unmount(): void } | undefined;
  let actFn: ((work: () => Promise<void> | void) => Promise<void>) | undefined;
  try {
    const outfile = path.join(temp, 'purchase-editor-entry.mjs');
    await build({
      stdin: {
        contents: `
          export { createElement, act } from 'react';
          export { createRoot } from 'react-dom/client';
          export { PurchasesEditor, buildInitialPurchaseRows } from './apps/web/src/app/runtime/documents/purchases-editor.tsx';
          export { HttpQueryError } from './apps/web/src/transport/http-query.ts';
        `,
        resolveDir: REPO_ROOT,
        sourcefile: 'purchase-editor-entry.tsx',
      },
      outfile,
      bundle: true,
      format: 'esm',
      platform: 'browser',
      jsx: 'automatic',
      external: ['react', 'react-dom', 'react-dom/*'],
      banner: { js: "import { createRequire } from 'node:module'; const require = createRequire(import.meta.url);" },
      plugins: [{
        name: 'stub-shadow-controls',
        setup(b) {
          b.onLoad({ filter: /ui\/source-control\.tsx$/ }, () => ({ loader: 'tsx', contents: 'export const SourceControl = () => null; export const SourceEmpty = () => null;' }));
          b.onLoad({ filter: /documents\/source-controls\.tsx$/ }, () => ({ loader: 'tsx', contents: 'export const SourceDate = () => null; export const SourceMulti = () => null; export const SourceSingle = (p: { label: string; value: string; items?: readonly { value: string; label: string }[]; disabled?: boolean; change?: (v: string) => void }) => <select aria-label={p.label} disabled={p.disabled} value={p.value} onChange={e => p.change?.(e.target.value)}>{p.items?.map(it => <option key={it.value} value={it.value}>{it.label}</option>)}</select>;' }));
          b.onLoad({ filter: /documents\/responsible-select\.tsx$/ }, () => ({ loader: 'tsx', contents: 'export const ResponsibleSelect = () => null;' }));
        },
      }],
      loader: { '.css': 'text' },
      logLevel: 'warning',
    });
    const mod = await import(pathToFileURL(outfile).href) as {
      createElement: (type: unknown, props: Record<string, unknown>) => unknown;
      act: (work: () => Promise<void> | void) => Promise<void>;
      createRoot: (host: HTMLElement) => { render(node: unknown): void; unmount(): void };
      PurchasesEditor: unknown;
      buildInitialPurchaseRows: (detail: unknown) => Array<{ unitPrice: string; cells: Record<string, { quantity: string }> }>;
      HttpQueryError: new (kind: string, code: string, status?: number | null) => Error;
    };
    actFn = mod.act;

    // 1. Distinct per-size prices on same product+color+fit stay separate rows (100 + 120 = 220, never collapsed to 200)
    const detail = {
      stockBasis: 'RUNTIME_LEDGER',
      document: {
        header: {
          id: '00000000-0000-4000-8000-000000000101', number: 'V2-JH-000000000001',
          businessType: 'PURCHASE', businessDate: '2026-12-07',
          supplierId: '00000000-0000-4000-8000-000000000201', warehouseId: '00000000-0000-4000-8000-000000000301',
          status: 'DRAFT', version: 1, totalAmount: '22000', note: null,
          responsibleStaffId: '00000000-0000-4000-8000-000000000401',
          createdByAccountId: '00000000-0000-4000-8000-000000000501', approvedByAccountId: null,
          createdAt: '2026-12-07T01:00:00.000Z', updatedAt: '2026-12-07T01:00:00.000Z', approvedAt: null,
        },
        lines: [
          { id: '00000000-0000-4000-8000-000000000601', purchaseId: '00000000-0000-4000-8000-000000000101', lineNo: 1, skuId: '00000000-0000-4000-8000-000000000701', quantity: '1', unitPrice: '10000', lineAmount: '10000', isCurrent: true, snapshot: { productCode: 'P1', productName: '外套', colorName: '黑', fitName: '标准', sizeName: 'M', barcode: null } },
          { id: '00000000-0000-4000-8000-000000000602', purchaseId: '00000000-0000-4000-8000-000000000101', lineNo: 2, skuId: '00000000-0000-4000-8000-000000000702', quantity: '1', unitPrice: '12000', lineAmount: '12000', isCurrent: true, snapshot: { productCode: 'P1', productName: '外套', colorName: '黑', fitName: '标准', sizeName: 'L', barcode: null } },
        ],
      },
      references: { supplierCode: 'S1', supplierName: '华美', warehouseName: '多立方总仓', hallName: '总仓', responsibleName: '张三', createdByName: '张三', approvedByName: null },
      catalog: {
        skus: [
          { skuId: '00000000-0000-4000-8000-000000000701', productId: '00000000-0000-4000-8000-000000000801', productCode: 'P1', productName: '外套', colorId: '00000000-0000-4000-8000-000000000901', colorName: '黑', fitId: '00000000-0000-4000-8000-000000000951', fitName: '标准', sizeId: '00000000-0000-4000-8000-000000000961', sizeGroupId: '00000000-0000-4000-8000-000000000971' },
          { skuId: '00000000-0000-4000-8000-000000000702', productId: '00000000-0000-4000-8000-000000000801', productCode: 'P1', productName: '外套', colorId: '00000000-0000-4000-8000-000000000901', colorName: '黑', fitId: '00000000-0000-4000-8000-000000000951', fitName: '标准', sizeId: '00000000-0000-4000-8000-000000000962', sizeGroupId: '00000000-0000-4000-8000-000000000971' },
        ],
        sizeGroups: [{ sizeGroupId: '00000000-0000-4000-8000-000000000971', code: 'G1', name: '上衣', members: [{ sizeId: '00000000-0000-4000-8000-000000000961', code: 'M', name: 'M', displayOrder: 1 }, { sizeId: '00000000-0000-4000-8000-000000000962', code: 'L', name: 'L', displayOrder: 2 }, { sizeId: '00000000-0000-4000-8000-000000000969', code: 'XL', name: 'XL', displayOrder: 3 }] }],
      },
    };
    const rows = mod.buildInitialPurchaseRows(detail);
    assert.equal(rows.length, 2, 'Different per-size unit prices must not merge into one row');
    assert.deepEqual(rows.map(r => r.unitPrice).sort(), ['100.00', '120.00']);

    // 1b. Mixed positive (+5) and negative (-3) lines for the SAME SKU at the SAME price stay two separate rows with distinct lineIds
    const mixedSameSku = mod.buildInitialPurchaseRows({
      ...detail,
      document: {
        ...detail.document,
        lines: [
          { id: '00000000-0000-4000-8000-000000000611', purchaseId: '00000000-0000-4000-8000-000000000101', lineNo: 1, skuId: '00000000-0000-4000-8000-000000000701', quantity: '5', unitPrice: '10000', lineAmount: '50000', isCurrent: true, snapshot: { productCode: 'P1', productName: '外套', colorName: '黑', fitName: '标准', sizeName: 'M', barcode: null } },
          { id: '00000000-0000-4000-8000-000000000612', purchaseId: '00000000-0000-4000-8000-000000000101', lineNo: 2, skuId: '00000000-0000-4000-8000-000000000701', quantity: '-3', unitPrice: '10000', lineAmount: '-30000', isCurrent: true, snapshot: { productCode: 'P1', productName: '外套', colorName: '黑', fitName: '标准', sizeName: 'M', barcode: null } },
        ],
      },
    });
    assert.equal(mixedSameSku.length, 2, 'Same-SKU +5 and -3 lines must stay separate rows without collapsing to +2');
    assert.deepEqual(mixedSameSku.map(r => r.cells['00000000-0000-4000-8000-000000000961']?.quantity).sort(), ['-3', '5']);

    // 2. Uncertain SAVE + edit -> retry queries readReceipt, adopts committed draft id/version, and updates THAT draft (no duplicate, sync onDirtyChange(false) before onSaved)
    const saveCalls: Array<{ requestKey: string; purchaseId: string | null; expectedVersion: number | null; lines: Array<{ lineId?: string; skuId?: string; quantity: string; unitPrice: string }> }> = [];
    const approveCalls: Array<{ requestKey: string; id: string; version: number }> = [];
    const receiptCalls: string[] = [];
    const committedReceipts = new Map<string, { operationId: string; purchaseId: string; version: number; status: 'DRAFT' | 'APPROVED'; ledgerEntryIds: string[] }>();
    let failFirstSave = true;
    let failFirstApprove = true;
    let defaultsShouldThrow = true;
    let dirtyStateAtOnSaved: boolean | null = null;
    let latestDirty = false;
    let latestUnresolved = false;
    let rejectWith422Once = true;
    const context = new ReadContext({ accountId: '00000000-0000-4000-8000-000000000501', sessionRevision: '1', permissionRevision: '1', role: 'ADMIN' });
    const scope = context.createScope('purchase-editor-retry');
    const host = dom.window.document.getElementById('root') as HTMLElement;
    root = mod.createRoot(host);
    let savedEvent: { id: string; approved: boolean } | null = null;
    await actFn!(async () => {
      root!.render(mod.createElement(mod.PurchasesEditor, {
        scope,
        client: {
          async readWarehouses() { return { page: 1, pageSize: 50, exactTotal: '1', items: [{ id: '00000000-0000-4000-8000-000000000301', name: '多立方总仓', hallId: '00000000-0000-4000-8000-000000000399', hallName: '总仓', enabled: true, hallEnabled: true, hasNonzeroInventory: true }] }; },
          async readSuppliers() { return { items: [{ id: '00000000-0000-4000-8000-000000000201', code: 'S1', name: '华美', enabled: true }], total: 1 }; },
          async readProductDefaults() {
            if (defaultsShouldThrow) throw new Error('network timeout');
            return { items: [{ productId: '00000000-0000-4000-8000-000000000899', purchasePrice: '99.00', supplierId: null, supplierName: null, supplierEnabled: false }] };
          },
          async readReceipt(rk: string) {
            receiptCalls.push(rk);
            return committedReceipts.get(rk) ?? null;
          },
          async save(rk: string, input: { purchaseId: string | null; expectedVersion: number | null; lines: Array<{ lineId?: string; skuId?: string; quantity: string; unitPrice: string }> }) {
            saveCalls.push({ requestKey: rk, purchaseId: input.purchaseId, expectedVersion: input.expectedVersion, lines: input.lines });
            if (rejectWith422Once) {
              rejectWith422Once = false;
              throw new mod.HttpQueryError('http', 'EMPTY_DOCUMENT', 422);
            }
            const res = { operationId: `op-s-${saveCalls.length}`, purchaseId: input.purchaseId ?? '00000000-0000-4000-8000-000000000101', version: (input.expectedVersion ?? 0) + 1, status: 'DRAFT' as const, ledgerEntryIds: [] };
            committedReceipts.set(rk, res);
            if (failFirstSave) { failFirstSave = false; throw new Error('lost save response'); }
            return res;
          },
          async transition(_act: string, rk: string, id: string, ver: number) {
            approveCalls.push({ requestKey: rk, id, version: ver });
            const res = { operationId: `op-a-${approveCalls.length}`, purchaseId: id, version: ver + 1, status: 'APPROVED' as const, ledgerEntryIds: ['l-1'] };
            committedReceipts.set(rk, res);
            if (failFirstApprove) { failFirstApprove = false; throw new Error('lost approve response'); }
            return res;
          },
        },
        currentForm: {
          async readSizeGroups(input: { page: number; pageSize: number }) {
            if (input.page === 1) {
              return { items: Array.from({ length: 100 }, (_, i) => ({ id: `00000000-0000-4000-8000-${String(10000 + i).padStart(12, '0')}`, name: `G${i}`, sizes: [] })), total: 101, page: 1, pageSize: 100 };
            }
            return { items: [{ id: '00000000-0000-4000-8000-000000000972', name: '第101组', sizes: [{ id: '00000000-0000-4000-8000-000000000969', name: 'XL', displayOrder: 1 }] }], total: 101, page: 2, pageSize: 100 };
          },
          async readProducts() {
            return {
              items: [{ id: '00000000-0000-4000-8000-000000000801', code: 'P1', name: '外套', sizeGroupId: '00000000-0000-4000-8000-000000000971', retailPrice: '200.00' }],
              exactTotal: 1n, page: 1, pageSize: 20,
            };
          },
          async readProductSkus() {
            return {
              items: [
                { id: '00000000-0000-4000-8000-000000000701', skuCode: 'P1-M', productId: '00000000-0000-4000-8000-000000000801', productCode: 'P1', productName: '外套', colorId: '00000000-0000-4000-8000-000000000901', colorName: '黑', fitId: '00000000-0000-4000-8000-000000000951', fitName: '标准', sizeId: '00000000-0000-4000-8000-000000000961', sizeName: 'M', sizeGroupId: '00000000-0000-4000-8000-000000000971', standardFit: true },
                { id: '00000000-0000-4000-8000-000000000702', skuCode: 'P1-L', productId: '00000000-0000-4000-8000-000000000801', productCode: 'P1', productName: '外套', colorId: '00000000-0000-4000-8000-000000000901', colorName: '黑', fitId: '00000000-0000-4000-8000-000000000951', fitName: '标准', sizeId: '00000000-0000-4000-8000-000000000962', sizeName: 'L', sizeGroupId: '00000000-0000-4000-8000-000000000971', standardFit: true },
              ],
              exactTotal: 2n, page: 1, pageSize: 20,
            };
          },
          async readBarcode(input: { barcode: string }) {
            if (input.barcode === 'BC-UNKNOWN') return { state: 'NOT_FOUND', barcode: 'BC-UNKNOWN' };
            return {
              state: 'FOUND', barcode: 'BC-FAIL-PRICE', binding: { id: 'b-1', kind: 'MAIN' },
              sku: {
                id: '00000000-0000-4000-8000-000000000799', skuCode: 'S-99',
                productId: '00000000-0000-4000-8000-000000000899', productCode: 'P9', productName: '大衣',
                colorId: '00000000-0000-4000-8000-000000000909', colorName: '黑',
                fitId: '00000000-0000-4000-8000-000000000959', fitName: '标准',
                sizeId: '00000000-0000-4000-8000-000000000969', sizeName: 'XL',
                sizeGroupId: '00000000-0000-4000-8000-000000000972', barcodeAvailability: 'UNAVAILABLE',
              },
            };
          },
        },
        productReader: {},
        responsibleStaff: { async readCandidates() { return { items: [], exactTotal: 0, page: 1 }; } },
        currentEmployee: { id: '00000000-0000-4000-8000-000000000401', name: '张三' },
        initialDetail: detail,
        newRequestKey: () => `rk-${Math.random()}`,
        back: () => {},
        onSaved: (id: string, approved: boolean) => { dirtyStateAtOnSaved = latestDirty; savedEvent = { id, approved }; },
        onVoided: () => {},
        onDirtyChange: (d: boolean) => { latestDirty = d; },
        onUnresolvedWriteChange: (u: boolean) => { latestUnresolved = u; },
        notify: () => {},
        denied: () => {},
      }));
    });
    const setter = Object.getOwnPropertyDescriptor(dom.window.HTMLInputElement.prototype, 'value')!.set!;
    // 2b. Layout parity guards: transfer-aligned header, single-row doc fields, and inline matrix draft row
    assert.ok(dom.window.document.querySelector('.tc-head > .tc-detail-back'), 'Saved draft editor must use DocumentDetailBack chevron instead of a plain back button before h1');
    assert.ok(dom.window.document.querySelector('.tc-doc-header > .tc-gold-doc-fields'), 'Purchase editor must reuse .tc-gold-doc-fields header layout');
    assert.ok(dom.window.document.querySelector('.mx-table tbody tr.mx-draft-row'), 'Purchase editor must render inline tr.mx-draft-row inside the matrix');
    assert.ok(dom.window.document.getElementById('mx-transfer-search'), 'Inline draft row must reuse #mx-transfer-search product input');
    assert.ok(dom.window.document.getElementById('mx-transfer-color'), 'Inline draft row must reuse #mx-transfer-color spec picker');
    assert.ok(dom.window.document.getElementById('mx-transfer-fit'), 'Inline draft row must reuse #mx-transfer-fit spec picker');

    // 2c. Inline draft row guards: invalid decimal quantity must NOT be silently dropped on save, and draft-clear must clear instead of committing on blur
    defaultsShouldThrow = false;
    const draftSearch = dom.window.document.getElementById('mx-transfer-search') as HTMLInputElement;
    await actFn!(async () => {
      draftSearch.focus();
      setter.call(draftSearch, 'P1');
      draftSearch.dispatchEvent(new dom.window.Event('input', { bubbles: true }));
      await new Promise(r => setTimeout(r, 25));
    });
    const prodCandidate = dom.window.document.querySelector('[data-transfer-candidate]') as HTMLButtonElement;
    assert.ok(prodCandidate, 'Inline draft product search should list candidate');
    const finderEl = dom.window.document.getElementById('transfer-product-finder') as HTMLElement | null;
    assert.ok(finderEl, 'Product finder dialog must render');
    const pfListWidth = parseInt(finderEl.style.getPropertyValue('--pf-list-width'), 10);
    assert.ok(pfListWidth >= 300, `Product finder --pf-list-width (${pfListWidth}px) must stay >= 300px so 商品名称 never wraps or truncates to 1 char`);
    await actFn!(async () => {
      prodCandidate.click();
      await new Promise(r => setTimeout(r, 25));
    });
    const pendingInputs = Array.from(dom.window.document.querySelectorAll<HTMLInputElement>('input[data-purchase-pending="true"]'));
    assert.equal(pendingInputs.length, 3, 'Selected product should render inline draft inputs for all sizes in its size group including not-yet-generated XL');
    await actFn!(async () => {
      setter.call(pendingInputs[0]!, '2');
      pendingInputs[0]!.dispatchEvent(new dom.window.Event('input', { bubbles: true }));
      setter.call(pendingInputs[1]!, '1.5');
      pendingInputs[1]!.dispatchEvent(new dom.window.Event('input', { bubbles: true }));
    });
    const rowsBeforeInvalidSave = dom.window.document.querySelectorAll('.mx-table tbody tr[data-mx-row]').length;
    const saveBtnGuard = Array.from(dom.window.document.querySelectorAll('button')).find(b => b.textContent === '保存') as HTMLButtonElement;
    await actFn!(async () => { saveBtnGuard.click(); await new Promise(r => setTimeout(r, 25)); });
    assert.equal(saveCalls.length, 0, 'Invalid decimal quantity in inline draft row must block SAVE instead of being silently dropped');
    assert.equal(dom.window.document.querySelectorAll('.mx-table tbody tr[data-mx-row]').length, rowsBeforeInvalidSave, 'Invalid draft row must not commit partial rows');
    assert.match(dom.window.document.body.textContent ?? '', /数量必须为整数/);
    // Pressing Enter in search box while draft row has invalid decimal must NOT open picker or discard valid cell '2'
    await actFn!(async () => {
      draftSearch.focus();
      draftSearch.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
      await new Promise(r => setTimeout(r, 20));
    });
    assert.equal(draftSearch.getAttribute('aria-expanded'), 'false', 'Enter in search box must be blocked while draft row contains invalid decimal');
    assert.equal(pendingInputs[0]!.value, '2', 'Blocked Enter must keep valid pending cell value intact');
    // Fix invalid cell to empty so draft has valid '2', then click draft-clear -> must clear without committing
    await actFn!(async () => {
      setter.call(pendingInputs[1]!, '');
      pendingInputs[1]!.dispatchEvent(new dom.window.Event('input', { bubbles: true }));
    });
    // Re-selecting the same fit or color must preserve already typed pending quantities
    const fitBtn = dom.window.document.getElementById('mx-transfer-fit') as HTMLButtonElement;
    await actFn!(async () => { fitBtn.click(); await new Promise(r => setTimeout(r, 15)); });
    const sameFitOpt = dom.window.document.querySelector('.mx-spec-menu [data-mx-spec-option]') as HTMLButtonElement;
    assert.ok(sameFitOpt, 'Fit picker should show current fit option');
    await actFn!(async () => { sameFitOpt.click(); await new Promise(r => setTimeout(r, 15)); });
    assert.equal(pendingInputs[0]!.value, '2', 'Re-selecting the same fit must NOT clear typed pending quantities');

    const draftClearBtn = dom.window.document.querySelector('button[data-mx="draft-clear"]') as HTMLButtonElement;
    assert.ok(draftClearBtn, 'Draft clear button must be visible');
    await actFn!(async () => {
      draftClearBtn.dispatchEvent(new dom.window.MouseEvent('mousedown', { bubbles: true, cancelable: true }));
      pendingInputs[0]!.dispatchEvent(new dom.window.FocusEvent('blur', { bubbles: true, relatedTarget: draftClearBtn }));
      draftClearBtn.click();
      await new Promise(r => setTimeout(r, 15));
    });
    assert.equal(dom.window.document.querySelectorAll('.mx-table tbody tr[data-mx-row]').length, rowsBeforeInvalidSave, 'Clicking draft-clear after typing a valid quantity must clear the draft instead of committing it');
    assert.equal(dom.window.document.querySelectorAll('input[data-purchase-pending="true"]').length, 0, 'Draft clear must reset pending product');
    // Typing a valid quantity in draft row then focusing #mx-transfer-search to search next product must commit instead of discarding
    await actFn!(async () => {
      draftSearch.focus();
      setter.call(draftSearch, 'P1');
      draftSearch.dispatchEvent(new dom.window.Event('input', { bubbles: true }));
      await new Promise(r => setTimeout(r, 25));
    });
    const prodCandidate2 = dom.window.document.querySelector('[data-transfer-candidate]') as HTMLButtonElement;
    await actFn!(async () => { prodCandidate2.click(); await new Promise(r => setTimeout(r, 25)); });
    const pendingInputs2 = Array.from(dom.window.document.querySelectorAll<HTMLInputElement>('input[data-purchase-pending="true"]'));
    await actFn!(async () => {
      pendingInputs2[0]!.focus();
      setter.call(pendingInputs2[0]!, '4');
      pendingInputs2[0]!.dispatchEvent(new dom.window.Event('input', { bubbles: true }));
      pendingInputs2[0]!.dispatchEvent(new dom.window.FocusEvent('focusout', { bubbles: true, relatedTarget: draftSearch }));
      await new Promise(r => setTimeout(r, 15));
    });
    assert.equal(dom.window.document.querySelectorAll('.mx-table tbody tr[data-mx-row]').length, rowsBeforeInvalidSave + 1, 'Focusing search box after entering draft quantity must commit the row instead of losing it');
    // Regression guard: typing a valid quantity in pending draft for the same product+color+fit+price then clicking an existing row's 删除 must NOT merge pending qty into the row being deleted
    await actFn!(async () => {
      draftSearch.focus();
      setter.call(draftSearch, 'P1');
      draftSearch.dispatchEvent(new dom.window.Event('input', { bubbles: true }));
      await new Promise(r => setTimeout(r, 25));
    });
    const prodCandidate3 = dom.window.document.querySelector('[data-transfer-candidate]') as HTMLButtonElement;
    await actFn!(async () => { prodCandidate3.click(); await new Promise(r => setTimeout(r, 25)); });
    const pendingInputs3 = Array.from(dom.window.document.querySelectorAll<HTMLInputElement>('input[data-purchase-pending="true"]'));
    const deleteBtns = Array.from(dom.window.document.querySelectorAll<HTMLButtonElement>('tr[data-mx-row] button[data-t="delete-color"]'));
    const extraRowDeleteBtn = deleteBtns.at(-1)!;
    await actFn!(async () => {
      pendingInputs3[1]!.focus();
      setter.call(pendingInputs3[1]!, '3');
      pendingInputs3[1]!.dispatchEvent(new dom.window.Event('input', { bubbles: true }));
      extraRowDeleteBtn.dispatchEvent(new dom.window.MouseEvent('mousedown', { bubbles: true, cancelable: true }));
      pendingInputs3[1]!.dispatchEvent(new dom.window.FocusEvent('focusout', { bubbles: true, relatedTarget: extraRowDeleteBtn }));
      extraRowDeleteBtn.click();
      await new Promise(r => setTimeout(r, 15));
    });
    const confirmDeleteBtn = dom.window.document.querySelector<HTMLButtonElement>('button[data-confirm-action]');
    assert.ok(confirmDeleteBtn, 'Confirm dialog button should exist to remove temporary row');
    await actFn!(async () => {
      pendingInputs3[1]!.dispatchEvent(new dom.window.FocusEvent('focusout', { bubbles: true, relatedTarget: confirmDeleteBtn }));
      confirmDeleteBtn.click();
      await new Promise(r => setTimeout(r, 15));
    });
    assert.equal(dom.window.document.querySelectorAll('.mx-table tbody tr[data-mx-row]').length, rowsBeforeInvalidSave, 'Deleting existing row must remove only that row');
    const pendingAfterRowDelete = Array.from(dom.window.document.querySelectorAll<HTMLInputElement>('input[data-purchase-pending="true"]'));
    assert.equal(pendingAfterRowDelete[1]?.value, '3', 'Deleting existing row must NOT swallow newly typed quantity in pending draft row');
    // Clear the preserved draft row so subsequent scan tests start from clean initial rows
    const clearAfterDeleteBtn = dom.window.document.querySelector('button[data-mx="draft-clear"]') as HTMLButtonElement;
    await actFn!(async () => { clearAfterDeleteBtn.click(); await new Promise(r => setTimeout(r, 10)); });
    // Regression guard: clearing a saved line's cell then re-entering via pending draft with matching price must preserve the original lineId on merge
    const firstRowMInput = dom.window.document.querySelectorAll('.mx-table tbody tr[data-mx-row]')[0]!.querySelector<HTMLInputElement>('input[data-purchase-size="00000000-0000-4000-8000-000000000961"]')!;
    assert.equal(firstRowMInput.value, '1');
    await actFn!(async () => {
      setter.call(firstRowMInput, '');
      firstRowMInput.dispatchEvent(new dom.window.Event('input', { bubbles: true }));
      draftSearch.focus();
      setter.call(draftSearch, 'P1');
      draftSearch.dispatchEvent(new dom.window.Event('input', { bubbles: true }));
      await new Promise(r => setTimeout(r, 25));
    });
    const prodCandidate4 = dom.window.document.querySelector('[data-transfer-candidate]') as HTMLButtonElement;
    await actFn!(async () => { prodCandidate4.click(); await new Promise(r => setTimeout(r, 25)); });
    const pendingPrice4 = dom.window.document.querySelector<HTMLInputElement>('input[data-purchase-pending-price="true"]')!;
    const pendingM4 = dom.window.document.querySelector<HTMLInputElement>('input[data-purchase-pending="true"][data-purchase-size="00000000-0000-4000-8000-000000000961"]')!;
    await actFn!(async () => {
      setter.call(pendingPrice4, '100.00');
      pendingPrice4.dispatchEvent(new dom.window.Event('input', { bubbles: true }));
      pendingM4.focus();
      setter.call(pendingM4, '2');
      pendingM4.dispatchEvent(new dom.window.Event('input', { bubbles: true }));
      pendingM4.dispatchEvent(new dom.window.FocusEvent('focusout', { bubbles: true, relatedTarget: draftSearch }));
      await new Promise(r => setTimeout(r, 15));
    });
    assert.equal(dom.window.document.querySelectorAll('.mx-table tbody tr[data-mx-row]').length, rowsBeforeInvalidSave, 'Re-entering cleared saved cell via draft must merge back into existing row');
    assert.equal(firstRowMInput.value, '2', 'Merged cell must hold newly entered quantity');
    defaultsShouldThrow = true;

    // 3. Default-price failure locks scan input; once defaults succeed, scanning +1 IN then -1 OUT creates TWO distinct rows (never cancels)
    const rowsBeforeScan = dom.window.document.querySelectorAll('.mx-table tbody tr[data-mx-row]').length;
    const openScanBtn = Array.from(dom.window.document.querySelectorAll('button')).find(b => b.textContent === '扫码录入') as HTMLButtonElement;
    await actFn!(async () => { openScanBtn.click(); await new Promise(r => setTimeout(r, 15)); });
    const scanInput = dom.window.document.getElementById('purchase-scan-input') as HTMLInputElement;
    await actFn!(async () => {
      setter.call(scanInput, 'BC-FAIL-PRICE');
      scanInput.dispatchEvent(new dom.window.Event('input', { bubbles: true }));
    });
    await actFn!(async () => {
      scanInput.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
      await new Promise(r => setTimeout(r, 25));
    });
    assert.equal(scanInput.disabled, true, 'Default-price failure during scan must lock scan input instead of silently inserting 0.00');
    assert.equal(dom.window.document.querySelectorAll('.mx-table tbody tr[data-mx-row]').length, rowsBeforeScan, 'Default-price failure must not insert a new row');
    // Resume scanner and verify +1 IN and -1 OUT stay separate rows
    defaultsShouldThrow = false;
    const ignoreBtn = Array.from(dom.window.document.querySelectorAll('button')).find(b => b.textContent === '忽略并继续') as HTMLButtonElement;
    await actFn!(async () => { ignoreBtn.click(); await new Promise(r => setTimeout(r, 15)); });
    // 3b. Failed barcode lookup preserves a queued valid scan behind it and processes it on 忽略并继续
    await actFn!(async () => {
      setter.call(scanInput, 'BC-UNKNOWN');
      scanInput.dispatchEvent(new dom.window.Event('input', { bubbles: true }));
    });
    await actFn!(async () => {
      scanInput.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
      setter.call(scanInput, 'BC-OK');
      scanInput.dispatchEvent(new dom.window.Event('input', { bubbles: true }));
      scanInput.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
      await new Promise(r => setTimeout(r, 35));
    });
    assert.equal(scanInput.disabled, true, 'Unknown barcode must lock scan input');
    const bizSelect = dom.window.document.querySelector('select[aria-label="业务类型"]') as HTMLSelectElement;
    assert.equal(bizSelect.disabled, true, 'Business type selector must lock while queued scans remain');
    assert.match(dom.window.document.body.textContent ?? '', /队列中还有 1 条已扫条码/, 'Queued valid scan behind failed barcode must be retained');
    const resumeAfterFailBtn = Array.from(dom.window.document.querySelectorAll('button')).find(b => b.textContent === '忽略并继续') as HTMLButtonElement;
    await actFn!(async () => { resumeAfterFailBtn.click(); await new Promise(r => setTimeout(r, 35)); });
    // Now scan one more rapid BC-OK so the accumulated quantity reaches 2
    await actFn!(async () => {
      setter.call(scanInput, 'BC-OK');
      scanInput.dispatchEvent(new dom.window.Event('input', { bubbles: true }));
    });
    await actFn!(async () => {
      scanInput.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
      await new Promise(r => setTimeout(r, 35));
    });
    const inRowInputs = Array.from(dom.window.document.querySelectorAll('.mx-table tbody tr[data-mx-row]'))[rowsBeforeScan]!.querySelectorAll<HTMLInputElement>('input.purchase-qty-input');
    assert.ok(Array.from(inRowInputs).some(el => el.value === '2'), 'Queued scan after failed lookup plus second scan must both accumulate to 2 without dropping');
    // 3c. Large 14-digit int64 quantity increments cleanly during scan instead of tripping 12-digit cap
    const targetQtyInput = Array.from(inRowInputs).find(el => el.value === '2')!;
    await actFn!(async () => {
      setter.call(targetQtyInput, '10000000000000');
      targetQtyInput.dispatchEvent(new dom.window.Event('input', { bubbles: true }));
    });
    await actFn!(async () => {
      setter.call(scanInput, 'BC-OK');
      scanInput.dispatchEvent(new dom.window.Event('input', { bubbles: true }));
    });
    await actFn!(async () => {
      scanInput.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
      await new Promise(r => setTimeout(r, 25));
    });
    assert.equal(targetQtyInput.value, '10000000000001', 'Scanning over a 14-digit int64 quantity must increment cleanly');
    // Restore to small quantity so later save stays within normal bounds
    await actFn!(async () => {
      setter.call(targetQtyInput, '2');
      targetQtyInput.dispatchEvent(new dom.window.Event('input', { bubbles: true }));
    });
    assert.equal(dom.window.document.querySelector('.purchase-scan-mode'), null, 'Purchase scan drawer must not render IN/OUT direction toggle buttons');
    assert.equal(dom.window.document.querySelectorAll('#transfer-scan-drawer .tsd-grid-head > span').length, 7, 'Purchase scan drawer must render 7-column header including 单价');
    assert.ok(dom.window.document.getElementById('tsd-scan-hint'), 'Purchase scan drawer must include #tsd-scan-hint below barcode input');
    const scanDrawerRowsDom = Array.from(dom.window.document.querySelectorAll<HTMLElement>('#transfer-scan-drawer .tsd-list .tsd-row'));
    assert.equal(scanDrawerRowsDom[0]?.children.length, 7, 'Each purchase scan drawer row must have 7 grid cells matching .tsd-grid-head');
    // Same SKU/size rows with distinct unit prices must display distinct prices, titles, and delete aria-labels in scan drawer
    const priceLabelsInDrawer = scanDrawerRowsDom.map(r => r.querySelector('[data-purchase-scan-price]')?.textContent);
    assert.ok(priceLabelsInDrawer.includes('¥100.00') && priceLabelsInDrawer.includes('¥120.00'), 'Scan drawer must show distinct unit prices for split-price rows');
    const deleteLabelsInDrawer = scanDrawerRowsDom.map(r => r.querySelector('button.tsd-delete')?.getAttribute('aria-label') ?? '');
    assert.ok(deleteLabelsInDrawer.some(l => l.includes('¥100.00')) && deleteLabelsInDrawer.some(l => l.includes('¥120.00')), 'Scan drawer delete buttons must include unit price in aria-label');
    assert.ok(scanDrawerRowsDom.every(r => (r.getAttribute('title') ?? '').includes('单价 ¥')), 'Scan drawer rows must include unit price in tooltip title');
    // Switching business type after a +1 scan must NOT retroactively flip the previous scan feedback label to 数量 -1
    const scanFeedbackTopBefore = dom.window.document.querySelector('#transfer-scan-drawer .tsd-feedback-top strong')?.textContent ?? '';
    assert.match(scanFeedbackTopBefore, /数量 \+1/);
    const selectSetter = Object.getOwnPropertyDescriptor((dom.window as unknown as { HTMLSelectElement: typeof HTMLSelectElement }).HTMLSelectElement.prototype, 'value')!.set!;
    const bizSelectGuard = dom.window.document.querySelector('select[aria-label="业务类型"]') as HTMLSelectElement;
    await actFn!(async () => {
      selectSetter.call(bizSelectGuard, 'RETURN');
      bizSelectGuard.dispatchEvent(new dom.window.Event('change', { bubbles: true }));
    });
    assert.equal(bizSelectGuard.value, 'RETURN', 'Business type selector must switch to RETURN');
    assert.match(dom.window.document.querySelector('#transfer-scan-drawer .tsd-feedback-top strong')?.textContent ?? '', /数量 \+1/, 'Switching business type must keep prior scan delta direction (+1)');
    await actFn!(async () => {
      selectSetter.call(bizSelectGuard, 'PURCHASE');
      bizSelectGuard.dispatchEvent(new dom.window.Event('change', { bubbles: true }));
    });
    assert.equal(bizSelectGuard.value, 'PURCHASE', 'Business type selector must switch back to PURCHASE');
    assert.equal(dom.window.document.querySelectorAll('.mx-table tbody tr[data-mx-row]').length, rowsBeforeScan + 1);
    const closeScanBtn = dom.window.document.querySelector('button[aria-label="关闭扫码抽屉"]') as HTMLButtonElement;
    await actFn!(async () => { closeScanBtn.click(); await new Promise(r => setTimeout(r, 15)); });

    // Edit note -> first click commits SAVE (v1->v2) on server but loses response -> edit note again -> retry recovers v2 via readReceipt and saves v2->v3, then loses APPROVE response
    const noteInput = dom.window.document.querySelector('input[aria-label="备注"]') as HTMLInputElement;
    await actFn!(async () => {
      setter.call(noteInput, '改备注1');
      noteInput.dispatchEvent(new dom.window.Event('input', { bubbles: true }));
    });
    const approveBtn = () => Array.from(dom.window.document.querySelectorAll('button')).find(b => b.textContent === '审核') as HTMLButtonElement;
    const clickApproveAndConfirm = async () => {
      await actFn!(async () => { approveBtn().click(); await new Promise(r => setTimeout(r, 10)); });
      const confirmApproveBtn = dom.window.document.querySelector<HTMLButtonElement>('button[data-confirm-action]');
      assert.ok(confirmApproveBtn, 'Clicking 审核 on a saved purchase draft must open ConfirmDialog before posting');
      await actFn!(async () => { confirmApproveBtn.click(); await new Promise(r => setTimeout(r, 25)); });
    };
    // 422 validation rejection must clear unresolved write immediately so user is never trapped
    await clickApproveAndConfirm();
    assert.equal(latestUnresolved, false, 'HTTP 422 rejection must clear unresolved write flag');
    assert.equal(saveCalls.length, 1);
    assert.ok(saveCalls[0]!.purchaseId, 'SAVE must always pin a non-null purchaseId');
    const mergedSavedLine = saveCalls[0]!.lines.find(l => l.skuId === '00000000-0000-4000-8000-000000000701');
    assert.equal(mergedSavedLine?.lineId, '00000000-0000-4000-8000-000000000601', 'Merging pending draft into cleared saved cell must preserve original lineId');
    assert.equal(mergedSavedLine?.quantity, '2');

    // Next click: commits SAVE (v1->v2) on server but loses response -> unresolved stays true
    await clickApproveAndConfirm();
    assert.equal(saveCalls.length, 2);
    assert.equal(approveCalls.length, 0);
    assert.equal(latestUnresolved, true, 'Uncertain transport error must keep unresolved write guarded');

    // Edit remarks while SAVE outcome was uncertain -> retry checks readReceipt, adopts v2, then saves v2->v3 on SAME purchaseId!
    await actFn!(async () => {
      setter.call(noteInput, '改备注2');
      noteInput.dispatchEvent(new dom.window.Event('input', { bubbles: true }));
    });
    await clickApproveAndConfirm();
    assert.equal(receiptCalls.length, 1, 'Retry after uncertain SAVE must check server receipt first');
    assert.equal(saveCalls.length, 3);
    assert.equal(saveCalls[2]!.expectedVersion, 2, 'After recovering committed v2 receipt, edited retry must update v2 -> v3');
    assert.equal(approveCalls.length, 1);
    assert.equal(approveCalls[0]!.version, 3);
    assert.match(dom.window.document.body.textContent ?? '', /草稿已保存，但审核失败/);

    // Edit remarks AFTER lost APPROVE response and click 保存 -> receipt shows already APPROVED, so editor warns that new edit was NOT saved instead of silently navigating away!
    const saveDraftBtn = () => Array.from(dom.window.document.querySelectorAll('button')).find(b => b.textContent === '保存') as HTMLButtonElement;
    await actFn!(async () => {
      setter.call(noteInput, '审核后误改的备注');
      noteInput.dispatchEvent(new dom.window.Event('input', { bubbles: true }));
    });
    await actFn!(async () => { saveDraftBtn().click(); await new Promise(r => setTimeout(r, 25)); });
    assert.equal(receiptCalls.length, 2);
    assert.equal(approveCalls.length, 1, 'Committed approval recovered via receipt must not resend APPROVE');
    assert.equal(savedEvent, null, 'Recovering committed approval when user made new local edits must NOT silently navigate away');
    assert.match(dom.window.document.body.textContent ?? '', /原进货单此前已完成审核，您刚才修改的内容未被保存/);
    const viewApprovedBtn = Array.from(dom.window.document.querySelectorAll('button')).find(b => b.textContent === '查看已审核单据') as HTMLButtonElement;
    assert.ok(viewApprovedBtn, 'Operator must get an explicit button to view the approved document after acknowledging the warning');
    await actFn!(async () => { viewApprovedBtn.click(); });
    assert.equal(dirtyStateAtOnSaved, false, 'onDirtyChange(false) must fire synchronously BEFORE onSaved');
    assert.equal(latestUnresolved, false);
    assert.deepEqual(savedEvent, { id: '00000000-0000-4000-8000-000000000101', approved: true });
    context.clear();
  } finally {
    if (root && actFn) await actFn(async () => { root!.unmount(); });
    dom.window.close();
    restoreGlobals();
    await rm(temp, { recursive: true, force: true });
  }
});

test('SalesScanner drawer supports continuous scan, reports dropped queued codes on error, delete undo, and SalesReadBody omits fake scan history', async () => {
  const require = createRequire(import.meta.url);
  const { JSDOM } = require('jsdom') as {
    JSDOM: new (html: string, opts: { url: string; pretendToBeVisual: boolean }) => {
      window: Record<string, unknown> & {
        document: Document;
        Event: typeof Event;
        KeyboardEvent: typeof KeyboardEvent;
        HTMLInputElement: typeof HTMLInputElement;
        close: () => void;
      };
    };
  };
  const dom = new JSDOM('<!doctype html><div id="root"><button id="anchor">扫码录入</button></div>', {
    url: 'https://erp.example.test/',
    pretendToBeVisual: true,
  });
  const restoreGlobals = installDomGlobals(dom.window);
  const temp = await mkdtemp(path.join(tmpdir(), 'naijue-prod-sales-scan-'));
  await symlink(path.join(REPO_ROOT, 'node_modules'), path.join(temp, 'node_modules'));
  let root: { render(node: unknown): void; unmount(): void } | undefined;
  let actFn: ((work: () => Promise<void> | void) => Promise<void>) | undefined;
  try {
    const outfile = path.join(temp, 'sales-scan-entry.mjs');
    await build({
      stdin: {
        contents: `
          export { createElement, act } from 'react';
          export { createRoot } from 'react-dom/client';
          export { default as SalesScanner } from './apps/web/src/app/runtime/documents/sales-scanner.tsx';
          export { SalesReadBody } from './apps/web/src/app/runtime/documents/sales-read-body.tsx';
          export { SalesProposalSession } from './apps/web/src/current-form/sales-proposal.ts';
          export { ReadContext } from './apps/web/src/loading/read-scope.ts';
          export { detail as salesDetailFixture } from './apps/web/src/sales/tests/fixtures.ts';
        `,
        resolveDir: REPO_ROOT,
        sourcefile: 'prod-sales-scan-entry.tsx',
      },
      outfile,
      bundle: true,
      platform: 'browser',
      format: 'esm',
      jsx: 'automatic',
      external: ['react', 'react-dom', 'react-dom/*'],
      banner: { js: "import { createRequire } from 'node:module'; const require = createRequire(import.meta.url);" },
      loader: { '.css': 'text' },
      logLevel: 'warning',
    });
    const mod = await import(pathToFileURL(outfile).href);
    actFn = mod.act;
    const manager = new mod.ReadContext({
      accountId: '00000000-0000-4000-8000-000000000001',
      sessionRevision: '1',
      permissionRevision: '1',
    });
    const scope = manager.createScope('sales-scan-test');
    const sku1 = {
      id: '00000000-0000-4000-8000-000000000701',
      productId: '00000000-0000-4000-8000-000000000601',
      productCode: 'NJ-S01',
      productName: '测试西装',
      skuCode: 'NJ-S01-BLK-M',
      barcode: '6900000000001',
      colorId: 'c1', colorName: '黑色',
      fitId: 'f1', fitName: '修身',
      sizeId: 's1', sizeName: '170/M',
      sizeGroupId: 'sg1', sizeGroupName: '男装标准码',
      isActive: true,
    };
    let releaseFirstFailure: (() => void) | null = null;
    const receivedBarcodes: string[] = [];
    const reader = {
      readSalesReferences: async () => ({ items: [], page: 1, pageSize: 20, exactTotal: 0n, recommendationAvailability: 'UNAVAILABLE' }),
      readProducts: async () => ({ items: [], page: 1, pageSize: 20, exactTotal: 0n }),
      readProductSkus: async () => ({ items: [], page: 1, pageSize: 20, exactTotal: 0n }),
      readBarcode: async (query: { barcode: string }) => {
        receivedBarcodes.push(query.barcode);
        if (query.barcode === '6900000000001') return { state: 'FOUND', barcode: query.barcode, sku: sku1 };
        if (query.barcode === 'NOT-EXIST-999 ') {
          await new Promise<void>(resolve => { releaseFirstFailure = resolve; });
        }
        return { state: 'NOT_FOUND', barcode: query.barcode };
      },
    };
    const session = new mod.SalesProposalSession(scope, reader);
    const controller = session.createScanner('OUT');
    const host = dom.window.document.getElementById('root')!;
    const anchor = dom.window.document.getElementById('anchor') as HTMLButtonElement;
    root = mod.createRoot(host);
    const setter = Object.getOwnPropertyDescriptor(dom.window.HTMLInputElement.prototype, 'value')!.set!;

    let closed = false;
    await actFn!(async () => {
      root!.render(mod.createElement(mod.SalesScanner, {
        controller,
        session,
        direction: 'OUT',
        anchor,
        busy: false,
        close: () => { closed = true; },
      }));
    });

    const scanInput = dom.window.document.getElementById('transfer-scan-input') as HTMLInputElement;
    assert.ok(scanInput, 'SalesScanner must render barcode input');
    assert.equal(dom.window.document.querySelector('[data-scan-total-qty]')?.textContent, '0');

    // Scan valid barcode twice -> quantity becomes 2
    for (let i = 0; i < 2; i++) {
      await actFn!(async () => {
        setter.call(scanInput, '6900000000001');
        scanInput.dispatchEvent(new dom.window.Event('input', { bubbles: true }));
      });
      await actFn!(async () => {
        scanInput.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
        await new Promise(r => setTimeout(r, 25));
      });
    }
    assert.equal(session.getSnapshot().draft.lines.length, 1);
    assert.equal(session.getSnapshot().draft.lines[0].quantity, '2');
    assert.match(dom.window.document.body.textContent ?? '', /1 → 2/);
    assert.equal(dom.window.document.querySelector('[data-scan-total-qty]')?.textContent, '2');

    // Scan unknown barcode with trailing space, then immediately queue a second barcode before the first resolves -> raw barcode must not be trimmed, and error must explicitly report the dropped queued barcode
    await actFn!(async () => {
      setter.call(scanInput, 'NOT-EXIST-999 ');
      scanInput.dispatchEvent(new dom.window.Event('input', { bubbles: true }));
    });
    await actFn!(async () => {
      scanInput.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
    });
    await actFn!(async () => {
      setter.call(scanInput, 'QUEUED-6900000000002');
      scanInput.dispatchEvent(new dom.window.Event('input', { bubbles: true }));
    });
    await actFn!(async () => {
      scanInput.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
    });
    await actFn!(async () => {
      releaseFirstFailure?.();
      await new Promise(r => setTimeout(r, 25));
    });
    assert.equal(receivedBarcodes.at(-1), 'NOT-EXIST-999 ', 'SalesScanner must preserve raw barcode without trimming whitespace');
    assert.match(dom.window.document.body.textContent ?? '', /扫码失败 · 已暂停/);
    assert.match(dom.window.document.body.textContent ?? '', /QUEUED-6900000000002/, 'Dropped queued barcode must be surfaced explicitly on failure');
    assert.equal(scanInput.disabled, true);

    // Click 忽略并继续 -> resumes scanning
    const resumeBtn = Array.from(dom.window.document.querySelectorAll('button')).find(b => b.textContent === '忽略并继续') as HTMLButtonElement;
    assert.ok(resumeBtn);
    await actFn!(async () => { resumeBtn.click(); });
    assert.equal(scanInput.disabled, false);

    // Delete line -> undo restores line
    const delBtn = dom.window.document.querySelector('button.tsd-delete') as HTMLButtonElement;
    assert.ok(delBtn);
    await actFn!(async () => { delBtn.click(); });
    assert.equal(session.getSnapshot().draft.lines.length, 0);
    const undoBtn = Array.from(dom.window.document.querySelectorAll('button')).find(b => b.textContent === '撤回') as HTMLButtonElement;
    assert.ok(undoBtn, 'Deleting a line in SalesScanner must offer 撤回');
    await actFn!(async () => { undoBtn.click(); });
    assert.equal(session.getSnapshot().draft.lines.length, 1);
    assert.equal(session.getSnapshot().draft.lines[0].quantity, '2');
    assert.equal(dom.window.document.querySelector('[data-scan-total-qty]')?.textContent, '2');

    // Signed negative quantity in an editable OUT draft must still be included in the net total
    await actFn!(async () => {
      session.updateLine(session.getSnapshot().draft.lines[0].key, { quantity: '-2' });
    });
    assert.equal(dom.window.document.querySelector('[data-scan-total-qty]')?.textContent, '-2', 'SalesScanner total must include signed negative lines');
    await actFn!(async () => {
      session.updateLine(session.getSnapshot().draft.lines[0].key, { quantity: '2' });
    });

    // Escape closes drawer
    const drawer = dom.window.document.getElementById('transfer-scan-drawer')!;
    await actFn!(async () => {
      drawer.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    });
    assert.equal(closed, true);

    // SalesReadBody must not mislabel manual/historical lines as scan history
    const detail = mod.salesDetailFixture();
    await actFn!(async () => {
      root!.render(mod.createElement(mod.SalesReadBody, { detail, actions: null }));
    });
    const viewScanBtn = Array.from(dom.window.document.querySelectorAll('button')).find(b => b.textContent === '查看扫码记录') as HTMLButtonElement | undefined;
    assert.equal(viewScanBtn, undefined, 'SalesReadBody must not render a misleading 查看扫码记录 button for manual/historical lines');
    scope.dispose();
  } finally {
    if (root && actFn) await actFn(async () => { root!.unmount(); });
    dom.window.close();
    restoreGlobals();
    await rm(temp, { recursive: true, force: true });
  }
});

test('PurchasesList renders category tags matching TransfersList instead of raw product codes, with +N popover', async () => {
  // @ts-expect-error jsdom has no bundled @types in this repo
  const { JSDOM } = await import('jsdom') as unknown as {
    JSDOM: new (html: string, options?: { url?: string; pretendToBeVisual?: boolean }) => {
      window: Record<string, unknown> & { document: Document; HTMLElement: { prototype: { scrollTo: () => void } }; close: () => void };
    };
  };
  const dom = new JSDOM('<!doctype html><div id="root"></div>', { url: 'https://erp.example.test/', pretendToBeVisual: true });
  dom.window.HTMLElement.prototype.scrollTo = () => {};
  const restoreGlobals = installDomGlobals(dom.window);
  const temp = await mkdtemp(path.join(tmpdir(), 'naijue-purchase-list-cat-dom-'));
  await symlink(path.join(REPO_ROOT, 'node_modules'), path.join(temp, 'node_modules'));
  let root: { render(node: unknown): void; unmount(): void } | undefined;
  let actFn: ((work: () => Promise<void> | void) => Promise<void>) | undefined;
  try {
    const outfile = path.join(temp, 'purchase-list-entry.mjs');
    await build({
      stdin: {
        contents: `
          export { createElement, act } from 'react';
          export { createRoot } from 'react-dom/client';
          export { PurchasesList } from './apps/web/src/app/runtime/documents/purchases-list.tsx';
          export { emptyPurchaseFilter } from './apps/web/src/purchases/contracts.ts';
        `,
        resolveDir: REPO_ROOT,
        sourcefile: 'purchase-list-entry.tsx',
      },
      outfile, bundle: true, format: 'esm', platform: 'browser', jsx: 'automatic',
      external: ['react', 'react-dom', 'react-dom/*'],
      banner: { js: "import { createRequire } from 'node:module'; const require = createRequire(import.meta.url);" },
      plugins: [{
        name: 'stub-list-controls',
        setup(b) {
          b.onLoad({ filter: /ui\/source-control\.tsx$/ }, () => ({ loader: 'tsx', contents: 'export const SourceControl = () => null;' }));
          b.onLoad({ filter: /documents\/source-controls\.tsx$/ }, () => ({ loader: 'tsx', contents: 'export const SourceDate = () => null; export const SourceMulti = () => null;' }));
          b.onLoad({ filter: /ui\/pagination\.tsx$/ }, () => ({ loader: 'tsx', contents: 'export const Pagination = (p: { summary?: unknown }) => <div data-test-summary>{p.summary as never}</div>;' }));
        },
      }],
      loader: { '.css': 'text' }, logLevel: 'warning',
    });
    const mod = await import(pathToFileURL(outfile).href) as {
      createElement: (type: unknown, props: Record<string, unknown>) => unknown;
      act: (work: () => Promise<void> | void) => Promise<void>;
      createRoot: (el: Element) => { render(node: unknown): void; unmount(): void };
      PurchasesList: unknown;
      emptyPurchaseFilter: () => Record<string, unknown>;
    };
    actFn = mod.act;
    root = mod.createRoot(dom.window.document.getElementById('root')!);
    const ac = new AbortController();
    const scope = { signal: ac.signal, active: true, identity: { accountId: 'a1' }, routeInstanceId: 'r1', dispose: () => ac.abort() };
    const client = {
      readList: async () => ({
        page: 1, pageSize: 20, exactTotal: '1',
        items: [{
          id: '00000000-0000-4000-8000-000000000101', number: 'PS-2026-11-0035', businessType: 'PURCHASE',
          businessDate: '2026-11-29', supplierId: 's1', supplierCode: '510', supplierName: '温州供货商',
          warehouseId: 'w1', warehouseName: '杭州多立方总仓', status: 'APPROVED', version: 1, totalAmount: '190000',
          incomingQuantity: '40', returnQuantity: '0', netQuantity: '40',
          productSummary: '510XK5399661 西裤',
          categorySummary: {
            basis: 'CURRENT', metric: 'PRODUCT_COUNT', categoryCount: '4', hasMore: false,
            items: [
              { categoryId: 'c1', categoryName: '西裤', value: '2' },
              { categoryId: 'c2', categoryName: '西服', value: '1' },
              { categoryId: 'c3', categoryName: '衬衫', value: '3' },
              { categoryId: 'c4', categoryName: '辅料及其他', value: '1' },
            ],
          },
          note: null, responsibleStaffId: null, responsibleName: '陈春祥',
          createdByAccountId: null, createdByName: null, approvedByName: null,
          createdAt: '2026-11-29T02:00:00.000Z', updatedAt: '2026-11-29T02:21:00.000Z',
        }],
      }),
      readTotals: async () => ({ documentCount: '1', incomingQuantity: '40', returnQuantity: '0', netQuantity: '40', totalAmount: '190000' }),
      readSuppliers: async () => ({ items: [], total: 0 }),
      readWarehouses: async () => ({ items: [], page: 1, pageSize: 20, exactTotal: '0' }),
    };
    const view = { draft: mod.emptyPurchaseFilter(), applied: mod.emptyPurchaseFilter(), page: 1, pageSize: 20 as const, more: false, scrollTop: 0, scrollLeft: 0, reload: false };
    await actFn(async () => {
      root!.render(mod.createElement(mod.PurchasesList, {
        scope, client, view, create: () => {}, open: () => {}, denied: () => {},
      }));
      await new Promise(r => setTimeout(r, 30));
    });
    const productCell = dom.window.document.querySelector('tbody tr td:nth-child(7)');
    assert.ok(productCell, 'Product info cell must exist');
    const tags = Array.from(productCell.querySelectorAll('.tc-product-tag')).map(el => el.textContent?.trim());
    assert.deepEqual(tags, ['西裤 2', '西服 1', '衬衫 3', '+1 更多'], 'Purchase list 商品信息 must render category tags like TransfersList');
    assert.ok(!(productCell.textContent ?? '').includes('510XK5399661'), 'Must not render raw product code string in 商品信息 column');
    const moreBtn = productCell.querySelector<HTMLButtonElement>('button.tc-more-tag');
    assert.ok(moreBtn, 'Overflow categories must render clickable +1 更多 button');
    await actFn(async () => { moreBtn.click(); await new Promise(r => setTimeout(r, 15)); });
    const popover = dom.window.document.querySelector('.tc-more-tags-pop');
    assert.ok(popover, 'Clicking +1 更多 must open 其余商品信息 popover');
    assert.match(popover.textContent ?? '', /辅料及其他\s*1/);
    scope.dispose();
  } finally {
    if (root && actFn) await actFn(async () => { root!.unmount(); });
    dom.window.close();
    restoreGlobals();
    await rm(temp, { recursive: true, force: true });
  }
});

test('InventoryMatrix renders compact product+category pill layout, size-cell grid hooks, neutral negative stock CSS, and crosshair column hover', async () => {
  const polishCss = fs.readFileSync(path.join(REPO_ROOT, 'apps/web/src/app/styles/pages/inventory-polish.css'), 'utf8');
  const queryCss = fs.readFileSync(path.join(REPO_ROOT, 'apps/web/src/app/styles/shared/inventory-query.css'), 'utf8');
  assert.match(polishCss, /body\.inventory-workbench\s+\.mx-table\s+:is\(th,\s*td\)\.mx-size-cell\s*\{[\s\S]*?border-right:\s*1px\s+solid\s+var\(--ca-line-subtle\)/);
  assert.match(polishCss, /body\.inventory-workbench\s+\.mx-table\s+td\.minus[\s\S]*?color:\s*var\(--ca-ink\);[\s\S]*?font-weight:\s*400;[\s\S]*?background:\s*transparent;/);
  assert.match(polishCss, /body\.inventory-workbench\s+\.mx-table\s+thead\s+th\.mx-size-cell\.mx-col-hover/);
  assert.match(queryCss, /body\.inventory-workbench\s+\.mx-table\s+\.mx-color\{[^}]*width:92px/);

  const require = createRequire(import.meta.url);
  const { JSDOM } = require('jsdom') as {
    JSDOM: new (html: string, opts: { url: string; pretendToBeVisual: boolean }) => {
      window: Record<string, unknown> & {
        document: Document;
        HTMLElement: typeof HTMLElement;
        Element: typeof Element;
        MouseEvent: typeof MouseEvent;
        close: () => void;
      };
    };
  };
  const dom = new JSDOM('<!doctype html><body class="inventory-workbench"><div id="viewport"><div id="root"></div></div></body>', {
    url: 'https://erp.example.test/',
    pretendToBeVisual: true,
  });
  const restoreGlobals = installDomGlobals(dom.window);
  const viewportEl = dom.window.document.getElementById('viewport')!;
  Object.defineProperty(viewportEl, 'clientWidth', { value: 1280, configurable: true });
  Object.defineProperty(viewportEl, 'clientHeight', { value: 720, configurable: true });
  dom.window.Element.prototype.getBoundingClientRect = function (this: Element) {
    const tag = this.tagName.toLowerCase();
    const w = this.classList.contains('mx-product') ? 168
      : this.classList.contains('mx-color') ? 92
      : this.classList.contains('mx-warehouse') ? 138
      : this.classList.contains('mx-total-cell') ? 72
      : this.classList.contains('ui-action-cell') ? 64
      : tag === 'th' || tag === 'td' ? 62 : 1280;
    const h = tag === 'h3' ? 30 : tag === 'tr' ? 40 : 36;
    return { x: 0, y: 0, top: 0, left: 0, right: w, bottom: h, width: w, height: h, toJSON: () => ({}) } as DOMRect;
  };

  const temp = await mkdtemp(path.join(tmpdir(), 'naijue-prod-inv-matrix-'));
  await symlink(path.join(REPO_ROOT, 'node_modules'), path.join(temp, 'node_modules'));
  let root: { render(node: unknown): void; unmount(): void } | undefined;
  let actFn: ((work: () => Promise<void> | void) => Promise<void>) | undefined;
  try {
    const outfile = path.join(temp, 'inv-matrix-entry.mjs');
    await build({
      stdin: {
        contents: `
          export { createElement, act } from 'react';
          export { createRoot } from 'react-dom/client';
          export { InventoryMatrix, defaults } from './apps/web/src/app/runtime/inventory/matrix.tsx';
          export { inventoryMatrixDimensions } from './apps/web/src/inventory/matrix-geometry.ts';
        `,
        resolveDir: REPO_ROOT,
        sourcefile: 'prod-inv-matrix-entry.tsx',
      },
      outfile, bundle: true, platform: 'browser', format: 'esm', jsx: 'automatic',
      external: ['react', 'react-dom', 'react-dom/*'],
      banner: { js: "import { createRequire } from 'node:module'; const require = createRequire(import.meta.url);" },
      loader: { '.css': 'text' }, logLevel: 'warning',
    });
    const mod = await import(pathToFileURL(outfile).href) as {
      createElement: (type: unknown, props: Record<string, unknown>) => unknown;
      act: (work: () => Promise<void> | void) => Promise<void>;
      createRoot: (el: Element) => { render(node: unknown): void; unmount(): void };
      InventoryMatrix: unknown;
      defaults: Record<string, boolean>;
      inventoryMatrixDimensions: (s: Record<string, boolean>) => { compact: boolean; fixedColumns: readonly number[]; fixedWidth: number; minimumSizeWidth: number };
    };
    assert.deepEqual(mod.inventoryMatrixDimensions(mod.defaults), {
      compact: true,
      fixedColumns: [168, 92, 138, 72, 64],
      fixedWidth: 534,
      minimumSizeWidth: 68,
    });
    assert.deepEqual(mod.inventoryMatrixDimensions({ ...mod.defaults, supplier: true }).fixedColumns, [208, 92, 138, 72, 64]);

    const total = (q: string) => ({ knownQuantity: q, completeness: 'complete' as const, unknownCells: 0 });
    const data = {
      readReference: 'R-1', page: 1, pageSize: 20, exactTotalProducts: 1, warehouseLabels: ['杭州多立方总仓'],
      allMatchesTotal: total('1'),
      products: [{
        id: 'p1', code: '000CS000001', name: '样品衬衫（样衣）', categoryLabel: '长袖衬衫', supplierLabel: '温州厂', seasonLabel: '秋季',
        sizeGroup: { id: 'sg1', label: '上装标准码' },
        sizes: [{ id: 's-m', label: '170/M' }, { id: 's-l', label: '175/L' }],
        colorFits: [{
          color: { id: 'c1', label: '不分色' }, fit: { id: 'f1', label: '标准' },
          rows: [{
            warehouse: { id: 'w1', label: '杭州多立方总仓' },
            cells: {
              's-m': { state: 'known', skuId: 'sku-m', quantity: '-2' },
              's-l': { state: 'known', skuId: 'sku-l', quantity: '3' },
            },
            total: total('1'),
          }],
          sizeTotals: { 's-m': total('-2'), 's-l': total('3') },
          total: total('1'),
        }],
        sizeTotals: { 's-m': total('-2'), 's-l': total('3') },
        total: total('1'),
      }],
    };
    actFn = mod.act;
    root = mod.createRoot(dom.window.document.getElementById('root')!);
    await actFn(async () => {
      root!.render(mod.createElement(mod.InventoryMatrix, {
        data, settings: mod.defaults, visible: true, viewport: { current: viewportEl },
        foldProducts: new Set<string>(), foldColors: new Set<string>(),
        toggleProduct: () => {}, toggleColor: () => {}, onCell: () => {}, onProduct: () => {},
      }));
    });
    await actFn(async () => { await new Promise(r => setTimeout(r, 40)); });
    await actFn(async () => { await new Promise(r => setTimeout(r, 20)); });

    const host = dom.window.document.querySelector('[data-inventory-windowed="measured"]');
    assert.ok(host, 'InventoryMatrix must finish measurement and render windowed host');
    assert.equal(host.querySelector('.mx-product-head strong')?.textContent, '000CS000001');
    assert.equal(host.querySelector('.mx-product-head .mx-product-cat')?.textContent, '长袖衬衫');
    assert.equal(host.querySelector('.mx-product-name')?.textContent, '样品衬衫（样衣）');
    assert.equal(host.querySelector('.mx-meta'), null, 'Category pill moves into .mx-product-head; .mx-meta stays omitted when extra fields are off');

    const minusCell = host.querySelector('tbody td.mx-size-cell.minus[data-size-id="s-m"]') as HTMLElement | null;
    assert.ok(minusCell, 'Negative stock cell must carry both .mx-size-cell and .minus with data-size-id');
    assert.equal(minusCell.textContent?.trim(), '-2');

    await actFn(async () => {
      minusCell.dispatchEvent(new dom.window.MouseEvent('mouseover', { bubbles: true }));
    });
    const hovered = Array.from(host.querySelectorAll('.mx-col-hover')).map(el => `${el.tagName}:${(el as HTMLElement).dataset.sizeId}`);
    assert.deepEqual(hovered, ['TH:s-m', 'TD:s-m', 'TD:s-m'], 'Hovering a size cell must highlight header, data cell, and product total cell for that size column');

    const productCell = host.querySelector('tbody td.mx-product') as HTMLElement;
    await actFn(async () => {
      productCell.dispatchEvent(new dom.window.MouseEvent('mouseover', { bubbles: true }));
    });
    assert.equal(host.querySelectorAll('.mx-col-hover').length, 0, 'Moving pointer off size columns must clear column hover');
  } finally {
    if (root && actFn) await actFn(async () => { root!.unmount(); });
    dom.window.close();
    restoreGlobals();
    await rm(temp, { recursive: true, force: true });
  }
});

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
    const draft = { businessDate: '2026-12-03', note: '', from: null, to: null, lines: [] };
    const proposalSnapshot = { draft, matrixQuantities: {} };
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

test('production StoreSettingsRuntime renders unified card layout, primary names, canonical empty dashes, and warehouses tab', async () => {
  const require = createRequire(import.meta.url);
  const { JSDOM } = require('jsdom') as {
    JSDOM: new (html: string, options?: { url?: string; pretendToBeVisual?: boolean }) => {
      window: Record<string, unknown> & {
        document: Document;
        HTMLElement: { prototype: { getBoundingClientRect: () => DOMRect; scrollTo: () => void } };
        close: () => void;
      };
    };
  };
  const dom = new JSDOM('<!doctype html><div id="root"></div>', {
    url: 'https://erp.example.test/#settings/stores',
    pretendToBeVisual: true,
  });
  dom.window.HTMLElement.prototype.scrollTo = () => {};
  const restoreGlobals = installDomGlobals(dom.window);
  const temp = await mkdtemp(path.join(tmpdir(), 'naijue-prod-stores-dom-'));
  await symlink(path.join(REPO_ROOT, 'node_modules'), path.join(temp, 'node_modules'));
  let root: { render(node: unknown): void; unmount(): void } | undefined;
  let actFn: ((work: () => Promise<void> | void) => Promise<void>) | undefined;
  try {
    const outfile = path.join(temp, 'stores-entry.mjs');
    await build({
      stdin: {
        contents: `
          export { createElement, act } from 'react';
          export { createRoot } from 'react-dom/client';
          export { StoreSettingsRuntime } from './apps/web/src/app/runtime/settings/stores-page.tsx';
        `,
        resolveDir: REPO_ROOT,
        sourcefile: 'prod-stores-entry.tsx',
      },
      outfile,
      bundle: true,
      platform: 'browser',
      format: 'esm',
      jsx: 'automatic',
      external: ['react', 'react-dom', 'react-dom/*'],
      banner: { js: "import { createRequire } from 'node:module'; const require = createRequire(import.meta.url);" },
      plugins: [{
        name: 'stub-settings-shadow',
        setup(b) {
          b.onLoad({ filter: /ui\/pagination\.tsx$/ }, () => ({ loader: 'tsx', contents: 'export const Pagination = (p: { total: number }) => <div className="iw-pagination"><span>共 {p.total} 条</span></div>; export const SingleChoice = () => null;' }));
          b.onLoad({ filter: /ui\/source-control\.tsx$/ }, () => ({ loader: 'tsx', contents: 'export const SourceControl = (p: { attributes?: Record<string, string> }) => <div {...p.attributes} />; export const SourceEmpty = () => null;' }));
        },
      }],
      loader: { '.css': 'empty' },
      logLevel: 'warning',
    });
    const mod = await import(pathToFileURL(outfile).href);
    actFn = mod.act;
    const host = dom.window.document.getElementById('root')!;
    root = mod.createRoot(host);

    const context = new ReadContext({ accountId: '00000000-0000-4000-8000-000000000001', sessionRevision: '1', permissionRevision: '1' });
    const scope = context.createScope('settings/stores');
    const reader = {
      readList: async (kind: 'stores' | 'warehouses') => kind === 'stores'
        ? {
            page: 1,
            pageSize: 20 as const,
            total: 2,
            items: [
              {
                kind: 'stores' as const,
                id: '00000000-0000-4000-8000-000000000011',
                name: '丁桥店XM',
                enabled: true,
                version: 1,
                createdAt: null,
                updatedAt: null,
                defaultCustomer: { id: '00000000-0000-4000-8000-000000000021', name: '丁桥店XM零售客户' },
                defaultWarehouse: { id: '00000000-0000-4000-8000-000000000031', name: '丁桥店XM仓库' },
              },
              {
                kind: 'stores' as const,
                id: '00000000-0000-4000-8000-000000000012',
                name: '新开门店ST',
                enabled: true,
                version: 1,
                createdAt: null,
                updatedAt: null,
                defaultCustomer: null,
                defaultWarehouse: null,
              },
            ],
          }
        : {
            page: 1,
            pageSize: 20 as const,
            total: 1,
            items: [
              {
                kind: 'warehouses' as const,
                id: '00000000-0000-4000-8000-000000000031',
                name: '丁桥店XM仓库',
                enabled: true,
                version: 1,
                createdAt: null,
                updatedAt: null,
                hall: { id: '00000000-0000-4000-8000-000000000011', name: '丁桥店XM' },
                stockFacts: null,
              },
            ],
          },
      readDetail: async () => ({ item: null }),
    };

    await actFn!(async () => {
      root!.render(mod.createElement(mod.StoreSettingsRuntime, {
        scope,
        reader,
        allowHallDirectoryRead: true,
        onAccessFailure: () => {},
      }));
      await new Promise(resolve => setTimeout(resolve, 40));
    });

    assert.ok(host.querySelector('.bs-card'), 'Expected unified .bs-card workspace container');
    assert.ok(host.querySelector('.bs-audit-btn'), 'Expected secondary .bs-audit-btn for 操作记录');
    const primaryNames = Array.from(host.querySelectorAll('.bs-cell-primary')).map(el => el.textContent);
    assert.deepEqual(primaryNames, ['丁桥店XM', '新开门店ST']);
    const emptyCells = Array.from(host.querySelectorAll('.bs-cell-empty')).map(el => el.textContent);
    assert.deepEqual(emptyCells, ['—', '—'], 'Unset default customer and default warehouse must render canonical —');

    const buttons = Array.from(host.querySelectorAll('button'));
    assert.ok(buttons.some(b => b.textContent === '查询'));
    assert.ok(buttons.some(b => b.textContent === '重置'));
    const warehouseTab = buttons.find(b => b.getAttribute('role') === 'tab' && b.textContent === '仓库') as HTMLButtonElement;
    assert.ok(warehouseTab);

    await actFn!(async () => {
      warehouseTab.click();
      await new Promise(resolve => setTimeout(resolve, 40));
    });
    assert.ok(host.querySelector('.bs-filter-ref'), 'Warehouses tab must render hall reference filter container');
    assert.match(host.textContent ?? '', /所属营业厅/);
    assert.deepEqual(
      Array.from(host.querySelectorAll('.bs-cell-primary')).map(el => el.textContent),
      ['丁桥店XM仓库'],
    );
    scope.dispose();
  } finally {
    if (root && actFn) await actFn(async () => { root!.unmount(); });
    dom.window.close();
    restoreGlobals();
    await rm(temp, { recursive: true, force: true });
  }
});

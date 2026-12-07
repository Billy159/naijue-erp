import assert from 'node:assert/strict';
import { mkdtemp, rm, symlink } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { pathToFileURL } from 'node:url';
import { build } from 'esbuild';

const REPO_ROOT = process.cwd();

function installDomGlobals(domWindow: Record<string, unknown>) {
  const keys = ['window', 'document', 'Element', 'HTMLElement', 'SVGElement', 'Node', 'HTMLInputElement', 'HTMLButtonElement', 'Event', 'MouseEvent', 'KeyboardEvent', 'PointerEvent', 'ResizeObserver', 'getComputedStyle', 'requestAnimationFrame', 'cancelAnimationFrame', 'innerWidth', 'innerHeight', 'IS_REACT_ACT_ENVIRONMENT'];
  const saved = new Map<string, PropertyDescriptor | undefined>();
  for (const key of keys) {
    saved.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
    const value = key === 'IS_REACT_ACT_ENVIRONMENT' ? true : key === 'ResizeObserver' ? class { observe() {} unobserve() {} disconnect() {} } : key === 'PointerEvent' ? domWindow['MouseEvent'] : key === 'requestAnimationFrame' ? (cb: FrameRequestCallback) => { cb(0); return 1; } : key === 'cancelAnimationFrame' ? () => {} : domWindow[key];
    Object.defineProperty(globalThis, key, { configurable: true, value });
  }
  return () => { for (const [key, desc] of saved) { if (desc) Object.defineProperty(globalThis, key, desc); else Reflect.deleteProperty(globalThis, key); } };
}

test('FilterMultiSelect covers default All, 3 restore-All paths, search select-all, category tree, and 360px mobile width', async () => {
  const require = createRequire(import.meta.url);
  const { JSDOM } = require('jsdom') as {
    JSDOM: new (html: string, options?: { url?: string; pretendToBeVisual?: boolean }) => {
      window: Record<string, unknown> & {
        document: Document; HTMLElement: { prototype: { getBoundingClientRect: () => DOMRect } };
        HTMLInputElement: typeof HTMLInputElement; Event: typeof Event; KeyboardEvent: typeof KeyboardEvent; MouseEvent: typeof MouseEvent;
        innerWidth: number; innerHeight: number; close: () => void;
      };
    };
  };
  const dom = new JSDOM('<!doctype html><div id="root"></div>', { url: 'https://erp.example.test/', pretendToBeVisual: true });
  Object.defineProperty(dom.window, 'innerWidth', { configurable: true, writable: true, value: 1280 });
  Object.defineProperty(dom.window, 'innerHeight', { configurable: true, writable: true, value: 800 });
  dom.window.HTMLElement.prototype.getBoundingClientRect = () => ({ left: 130, top: 80, right: 314, bottom: 112, width: 184, height: 32, x: 130, y: 80, toJSON() {} }) as DOMRect;
  const restoreGlobals = installDomGlobals(dom.window);
  const temp = await mkdtemp(path.join(tmpdir(), 'naijue-fms-dom-'));
  await symlink(path.join(REPO_ROOT, 'node_modules'), path.join(temp, 'node_modules'));

  let root: { render(node: unknown): void; unmount(): void } | undefined;
  let actFn: ((work: () => Promise<void> | void) => Promise<void>) | undefined;
  try {
    const outfile = path.join(temp, 'entry.mjs');
    await build({
      stdin: {
        contents: `
          import React, { useState } from 'react';
          import { FilterMultiSelect, SourceControl } from './apps/web/src/app/runtime/common/ui.tsx';
          import { ProductFilter } from './apps/web/src/app/runtime/products/list-view.tsx';
          import { CandidateSelect, filterCss } from './apps/web/src/app/runtime/inventory/views.tsx';
          import { ReadContext } from './apps/web/src/loading/index.ts';
          import { SourceMulti } from './apps/web/src/app/runtime/documents/shared.tsx';
          export { createElement, act } from 'react';
          export { createRoot } from 'react-dom/client';
          const ALL_WAREHOUSES = [{ id: 'w1', label: '丁桥店XM仓库' }, { id: 'w2', label: '世贸银泰ST仓库' }, { id: 'w3', label: '东阳好乐多仓库' }, { id: 'w4', label: '义乌银泰ST仓库' }, { id: 'w5', label: '城西银泰仓库' }, { id: 'w6', label: '临平银泰仓库' }];
          const mkScope = (name) => new ReadContext({ accountId: '00000000-0000-4000-8000-000000000099', sessionRevision: '1', permissionRevision: '1', role: 'ADMIN' }).createScope(name);
          export function WarehouseHarness() {
            const [selected, setSelected] = useState(null), [search, setSearch] = useState('');
            const trimmed = search.trim(), matched = trimmed ? ALL_WAREHOUSES.filter(w => w.label.includes(trimmed)) : ALL_WAREHOUSES;
            const items = trimmed ? matched.slice(0, 2) : ALL_WAREHOUSES.slice(0, 4);
            return <div id="warehouse-host"><SourceControl css={filterCss}>{(portal, host) => <FilterMultiSelect portal={portal} host={host} label="仓库" allLabel="全部仓库" searchPlaceholder="搜索仓库名称…" countUnit="个仓库" summaryUnit="仓" selected={selected ?? []} items={items} totalCount={trimmed ? matched.length : 56} search={search} onSearchChange={setSearch} onLoadAllMatches={async (term) => ALL_WAREHOUSES.filter(w => w.label.includes(term))} onChange={setSelected} />}</SourceControl></div>;
          }
          export function CategoryHarness() {
            const [selected, setSelected] = useState(null), [search, setSearch] = useState('');
            const trimmed = search.trim();
            const matchedItems = trimmed === '西裤' ? [{ id: 'c2', label: '西裤' }] : [{ id: 'p1', label: '西服' }, { id: 'c1', label: '单西' }, { id: 'c2', label: '西裤' }];
            const treeNodes = [{ key: 'p1', value: 'p1', title: '西服', children: trimmed === '西裤' ? [{ key: 'c2', value: 'c2', title: '西裤' }] : [{ key: 'c1', value: 'c1', title: '单西' }, { key: 'c2', value: 'c2', title: '西裤' }] }];
            return <div id="category-host"><SourceControl css={filterCss}>{(portal, host) => <FilterMultiSelect portal={portal} host={host} label="商品分类" allLabel="全部分类" selected={selected ?? []} items={matchedItems} treeNodes={treeNodes} totalCount={matchedItems.length} search={search} onSearchChange={setSearch} onChange={setSelected} />}</SourceControl></div>;
          }
          export function RemoteDebounceHarness() {
            const [selected, setSelected] = useState([]), [items, setItems] = useState([{ id: 'old1', label: '旧结果仓库A' }, { id: 'old2', label: '旧结果仓库B' }]);
            return <div id="remote-host"><SourceMulti label="仓库" allLabel="全部仓库" selected={selected} items={items} totalCount={items.length} change={setSelected} open={() => {}} close={() => {}} search={(q) => setItems(q === '新仓' ? [{ id: 'new1', label: '新仓库X' }] : [])} /></div>;
          }
          export function ProductCategoryMetaHarness({ onMeta }) {
            const [selected, setSelected] = useState(null), [scope] = useState(() => mkScope('cat-meta-test'));
            const page1 = Array.from({ length: 20 }, (_, i) => ({ id: '00000000-0000-4000-8000-' + String(i + 1).padStart(12, '0'), label: '西装分类' + (i + 1), parentId: null, depth: 0 }));
            const page2 = [{ id: '00000000-0000-4000-8000-000000000021', label: '西裤', parentId: '00000000-0000-4000-8000-000000000001', parentLabel: '西服', depth: 1 }];
            const reader = { readCandidates: async ({ parameters }) => ({ page: parameters.page, exactTotal: 21, items: parameters.page === 1 ? page1 : page2 }) };
            return <div id="prod-cat-host"><ProductFilter kind="category" value={selected} scope={scope} reader={reader} productReader={{}} onCategoryMeta={onMeta} change={setSelected} denied={() => {}} /></div>;
          }
          export function InventoryBudgetDeselectHarness({ onSelectionChange, onNotify }) {
            const initial = Array.from({ length: 100 }, (_, i) => ({ id: '00000000-0000-4000-8000-' + String(i + 101).padStart(12, '0'), label: i === 99 ? '银泰二页仓' : '已选仓' + (i + 1) }));
            const [selected, setSelected] = useState(initial), [scope] = useState(() => mkScope('inv-budget-test'));
            const page1 = Array.from({ length: 20 }, (_, i) => ({ id: '00000000-0000-4000-8000-' + String(i + 1).padStart(12, '0'), label: '银泰首屏仓' + (i + 1) }));
            const reader = { readCandidates: async ({ parameters }) => ({ page: parameters.page, exactTotal: 21, items: parameters.page === 1 ? page1 : [initial[99]] }) };
            return <div id="inv-budget-host"><CandidateSelect kind="warehouse" value={selected} categoryIds={[]} scope={scope} reader={reader} productReader={{}} notify={onNotify} onChange={(next) => { setSelected(next); onSelectionChange(next); }} onAccessFailure={() => {}} /></div>;
          }
        `,
        resolveDir: REPO_ROOT, sourcefile: 'fms-harness.tsx', loader: 'tsx',
      },
      outfile, bundle: true, platform: 'browser', format: 'esm', jsx: 'automatic',
      external: ['react', 'react-dom', 'react-dom/*'],
      banner: { js: "import { createRequire } from 'node:module'; const require = createRequire(import.meta.url);" },
      loader: { '.css': 'text' }, logLevel: 'warning',
    });

    const mod = await import(pathToFileURL(outfile).href);
    actFn = mod.act;
    const hostEl = dom.window.document.getElementById('root')!;
    root = mod.createRoot(hostEl);
    const nativeSetter = Object.getOwnPropertyDescriptor(dom.window.HTMLInputElement.prototype, 'value')!.set!;
    const click = (el: HTMLElement | null | undefined, waitMs = 0) => actFn!(async () => { el!.click(); if (waitMs) await new Promise(r => setTimeout(r, waitMs)); else await Promise.resolve(); });
    const typeIn = (el: HTMLInputElement, val: string, waitMs = 0) => actFn!(async () => { nativeSetter.call(el, val); el.dispatchEvent(new dom.window.Event('input', { bubbles: true })); if (waitMs) await new Promise(r => setTimeout(r, waitMs)); });
    const esc = () => actFn!(async () => { dom.window.document.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); });
    const render = (c: unknown, props?: unknown) => actFn!(async () => { root!.render(mod.createElement(c, props)); });

    await render(mod.WarehouseHarness);
    const shadow = hostEl.querySelector('#warehouse-host > div')!.shadowRoot!;
    const triggerBtn = () => shadow.querySelector<HTMLButtonElement>('.fms-trigger-btn')!;
    const clearBtn = () => shadow.querySelector<HTMLButtonElement>('.fms-trigger-clear');
    const popup = () => shadow.querySelector<HTMLDivElement>('.fms-popup');
    const optBtns = () => Array.from(popup()!.querySelectorAll<HTMLButtonElement>('button[role="option"]'));
    const linkBtns = () => Array.from(popup()!.querySelectorAll<HTMLButtonElement>('.fms-link-btn'));

    assert.equal(triggerBtn().textContent?.trim(), '全部仓库');
    assert.equal(clearBtn(), null);

    await click(triggerBtn());
    assert.ok(popup(), 'Popup should open');
    assert.match(popup()!.querySelector('.fms-toolbar')!.textContent ?? '', /共 56 个仓库.*当前：全部/);
    const options = optBtns();
    assert.equal(options[0]!.textContent?.trim(), '全部仓库');
    assert.equal(options[0]!.getAttribute('aria-selected'), 'true');
    assert.equal(options[1]!.textContent?.trim(), '丁桥店XM仓库');
    assert.equal(options[1]!.getAttribute('aria-selected'), 'false');

    await click(options.find(b => b.textContent?.includes('义乌银泰ST仓库')));
    assert.equal(triggerBtn().textContent?.trim(), '义乌银泰ST仓库');
    assert.ok(clearBtn(), 'Clear button should appear when specific warehouse is selected');
    assert.match(popup()!.querySelector('.fms-toolbar')!.textContent ?? '', /已选 1 项.*恢复全部/);

    await click(optBtns().find(b => b.textContent?.includes('世贸银泰ST仓库')));
    assert.equal(triggerBtn().textContent?.trim(), '义乌银泰ST仓库 等 2 仓');
    assert.equal(optBtns().map(b => b.textContent?.trim())[1], '丁桥店XM仓库', 'Row order should not jump mid-click while popup stays open');

    await click(triggerBtn());
    assert.equal(popup(), null);
    await click(triggerBtn());
    assert.deepEqual(optBtns().map(b => b.textContent?.trim()).slice(0, 3), ['全部仓库', '义乌银泰ST仓库', '世贸银泰ST仓库']);

    const restoreBtn = popup()!.querySelector<HTMLButtonElement>('.fms-link-btn')!;
    assert.equal(restoreBtn.textContent?.trim(), '恢复全部');
    await click(restoreBtn);
    assert.equal(triggerBtn().textContent?.trim(), '全部仓库');

    await click(optBtns()[1]);
    assert.notEqual(triggerBtn().textContent?.trim(), '全部仓库');
    await click(optBtns()[0]);
    assert.equal(triggerBtn().textContent?.trim(), '全部仓库');

    const searchInput = popup()!.querySelector<HTMLInputElement>('.fms-search-input')!;
    await typeIn(searchInput, '银泰');
    const searchOpts = optBtns();
    assert.equal(searchOpts.some(b => b.textContent?.includes('全部仓库')), false, 'All row must hide during search');
    assert.match(popup()!.querySelector('.fms-toolbar')!.textContent ?? '', /匹配 4 项.*全选这 4 项/);
    assert.ok(popup()!.querySelector('.fms-hit'), 'Matched keyword should be highlighted');

    await click(searchOpts[0]);
    assert.equal(searchInput.value, '银泰', 'Search input must retain query after ticking an item');

    await click(linkBtns()[0]);
    assert.equal(triggerBtn().textContent?.trim(), '世贸银泰ST仓库 等 4 仓');
    assert.equal(linkBtns()[0]!.textContent?.trim(), '取消这 4 项');

    await click(linkBtns()[0]);
    assert.equal(triggerBtn().textContent?.trim(), '全部仓库');
    assert.equal(linkBtns()[0]!.textContent?.trim(), '全选这 4 项');

    await click(linkBtns()[0]);
    assert.equal(triggerBtn().textContent?.trim(), '世贸银泰ST仓库 等 4 仓');
    await esc();
    assert.equal(popup(), null);

    await click(triggerBtn());
    await typeIn(popup()!.querySelector<HTMLInputElement>('.fms-search-input')!, '银泰');
    assert.deepEqual(linkBtns().map(b => b.textContent?.trim()), ['全选这 4 项', '取消这 4 项']);
    await click(linkBtns()[0]);
    assert.equal(triggerBtn().textContent?.trim(), '世贸银泰ST仓库 等 4 仓');
    assert.deepEqual(linkBtns().map(b => b.textContent?.trim()), ['取消这 4 项']);
    await esc();
    await click(triggerBtn());
    await typeIn(popup()!.querySelector<HTMLInputElement>('.fms-search-input')!, '银泰');
    assert.equal(linkBtns()[1]!.textContent?.trim(), '取消这 4 项');
    await click(linkBtns()[1]);
    assert.equal(triggerBtn().textContent?.trim(), '全部仓库');
    await click(linkBtns()[0]);
    assert.equal(triggerBtn().textContent?.trim(), '世贸银泰ST仓库 等 4 仓');
    await esc();
    assert.equal(popup(), null);

    await click(clearBtn());
    assert.equal(triggerBtn().textContent?.trim(), '全部仓库');
    assert.equal(clearBtn(), null);

    dom.window.innerWidth = 360;
    await click(triggerBtn());
    const mobileWidth = Number.parseFloat(popup()!.style.width), mobileLeft = Number.parseFloat(popup()!.style.left);
    assert.ok(mobileWidth <= 344, `Expected popup width <= 344 on 360px screen, got ${mobileWidth}`);
    assert.ok(mobileLeft >= 8 && mobileLeft + mobileWidth <= 352, `Popup must fit within 360px viewport (left=${mobileLeft}, width=${mobileWidth})`);

    await render(mod.CategoryHarness);
    const catShadow = hostEl.querySelector('#category-host > div')!.shadowRoot!;
    const catTrigger = catShadow.querySelector<HTMLButtonElement>('.fms-trigger-btn')!;
    assert.equal(catTrigger.textContent?.trim(), '全部分类');
    await click(catTrigger);
    const catPopup = catShadow.querySelector<HTMLDivElement>('.fms-popup')!;
    assert.equal(catPopup.querySelectorAll('.fms-tree-child').length, 0, 'Children collapsed initially');
    await click(catPopup.querySelector<HTMLButtonElement>('.fms-tree-toggle'));
    const children = Array.from(catPopup.querySelectorAll<HTMLButtonElement>('.fms-tree-child'));
    assert.equal(children.length, 2, 'Children expanded after clicking caret');
    await click(children[1]);
    assert.equal(catTrigger.textContent?.trim(), '西裤');

    await click(catShadow.querySelector<HTMLButtonElement>('.fms-trigger-clear'));
    await typeIn(catPopup.querySelector<HTMLInputElement>('.fms-search-input')!, '西裤');
    assert.match(catPopup.querySelector('.fms-toolbar')!.textContent ?? '', /匹配 1 项.*全选这 1 项/);
    await click(catPopup.querySelector<HTMLButtonElement>('.fms-link-btn'));
    assert.equal(catTrigger.textContent?.trim(), '西裤', 'Must select only matched child 西裤, not parent 西服');

    await render(mod.RemoteDebounceHarness);
    const remoteShadow = hostEl.querySelector('#remote-host > div')!.shadowRoot!;
    await click(remoteShadow.querySelector<HTMLButtonElement>('.fms-trigger-btn'));
    const remotePopup = remoteShadow.querySelector<HTMLDivElement>('.fms-popup')!;
    await typeIn(remotePopup.querySelector<HTMLInputElement>('.fms-search-input')!, '新仓');
    assert.equal(remotePopup.querySelectorAll('button[role="option"]').length, 0, 'Stale rows must not be clickable during debounce');
    assert.equal(remotePopup.querySelector('.fms-link-btn'), null, 'Batch select-all must not appear for stale results during debounce');

    const metaRows: { id: string; label: string; parentLabel?: string }[] = [];
    await render(mod.ProductCategoryMetaHarness, { onMeta: (rows: typeof metaRows) => metaRows.push(...rows) });
    const prodCatShadow = hostEl.querySelector('#prod-cat-host > div')!.shadowRoot!;
    await click(prodCatShadow.querySelector<HTMLButtonElement>('.fms-trigger-btn'));
    const prodCatPopup = prodCatShadow.querySelector<HTMLDivElement>('.fms-popup')!;
    await typeIn(prodCatPopup.querySelector<HTMLInputElement>('.fms-search-input')!, '西', 220);
    assert.match(prodCatPopup.querySelector('.fms-toolbar')!.textContent ?? '', /匹配 21 项.*全选这 21 项/);
    await click(prodCatPopup.querySelector<HTMLButtonElement>('.fms-link-btn'), 20);
    assert.deepEqual(metaRows.find(r => r.label === '西裤'), { id: '00000000-0000-4000-8000-000000000021', label: '西裤', parentLabel: '西服' });

    let budgetSelection: { id: string; label: string }[] | null = null;
    const budgetNotices: string[] = [];
    await render(mod.InventoryBudgetDeselectHarness, {
      onSelectionChange: (next: typeof budgetSelection) => { budgetSelection = next; },
      onNotify: (msg: string) => { budgetNotices.push(msg); },
    });
    const budgetShadow = hostEl.querySelector('#inv-budget-host > div')!.shadowRoot!;
    await click(budgetShadow.querySelector<HTMLButtonElement>('.fms-trigger-btn'));
    const budgetPopup = budgetShadow.querySelector<HTMLDivElement>('.fms-popup')!;
    await typeIn(budgetPopup.querySelector<HTMLInputElement>('.fms-search-input')!, '银泰', 220);
    const budgetBtns = Array.from(budgetPopup.querySelectorAll<HTMLButtonElement>('.fms-link-btn'));
    assert.deepEqual(budgetBtns.map(b => b.textContent?.trim()), ['全选这 21 项', '取消这 21 项']);
    await click(budgetBtns[1], 20);
    assert.deepEqual(budgetNotices, [], 'Deselect must not trigger SelectionBudgetError');
    assert.equal(budgetSelection!.length, 99, 'Page-2 matched warehouse should be removed cleanly');
  } finally {
    if (root && actFn) await actFn(async () => { root!.unmount(); });
    restoreGlobals();
    dom.window.close();
    await rm(temp, { recursive: true, force: true });
  }
});

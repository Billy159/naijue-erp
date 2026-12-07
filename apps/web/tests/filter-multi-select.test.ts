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
  const keys = [
    'window', 'document', 'Element', 'HTMLElement', 'SVGElement', 'Node',
    'HTMLInputElement', 'HTMLButtonElement', 'Event', 'MouseEvent', 'KeyboardEvent',
    'PointerEvent', 'ResizeObserver', 'getComputedStyle', 'requestAnimationFrame',
    'cancelAnimationFrame', 'innerWidth', 'innerHeight', 'IS_REACT_ACT_ENVIRONMENT',
  ];
  const saved = new Map<string, PropertyDescriptor | undefined>();
  for (const key of keys) {
    saved.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
    let value: unknown;
    if (key === 'IS_REACT_ACT_ENVIRONMENT') value = true;
    else if (key === 'ResizeObserver') value = class { observe() {} unobserve() {} disconnect() {} };
    else if (key === 'PointerEvent') value = domWindow['MouseEvent'];
    else if (key === 'requestAnimationFrame') value = (cb: FrameRequestCallback) => { cb(0); return 1; };
    else if (key === 'cancelAnimationFrame') value = () => {};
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

test('FilterMultiSelect covers default All, 3 restore-All paths, search select-all, category tree, and 360px mobile width', async () => {
  const require = createRequire(import.meta.url);
  const { JSDOM } = require('jsdom') as {
    JSDOM: new (html: string, options?: { url?: string; pretendToBeVisual?: boolean }) => {
      window: Record<string, unknown> & {
        document: Document;
        HTMLElement: { prototype: { getBoundingClientRect: () => DOMRect } };
        HTMLInputElement: typeof HTMLInputElement;
        Event: typeof Event;
        KeyboardEvent: typeof KeyboardEvent;
        MouseEvent: typeof MouseEvent;
        innerWidth: number;
        innerHeight: number;
        close: () => void;
      };
    };
  };

  const dom = new JSDOM('<!doctype html><div id="root"></div>', {
    url: 'https://erp.example.test/',
    pretendToBeVisual: true,
  });
  Object.defineProperty(dom.window, 'innerWidth', { configurable: true, writable: true, value: 1280 });
  Object.defineProperty(dom.window, 'innerHeight', { configurable: true, writable: true, value: 800 });
  dom.window.HTMLElement.prototype.getBoundingClientRect = () =>
    ({ left: 130, top: 80, right: 314, bottom: 112, width: 184, height: 32, x: 130, y: 80, toJSON() {} }) as DOMRect;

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
          import { FilterMultiSelect } from './apps/web/src/app/runtime/common/ui/filter-multi-select.tsx';
          import { ProductFilter } from './apps/web/src/app/runtime/products/filters.tsx';
          import { CandidateSelect } from './apps/web/src/app/runtime/inventory/candidates.tsx';
          import { ReadContext } from './apps/web/src/loading/read-scope.ts';
          import { SourceMulti } from './apps/web/src/app/runtime/documents/source-controls.tsx';
          import { SourceControl } from './apps/web/src/app/runtime/common/ui/source-control.tsx';
          import { filterCss } from './apps/web/src/app/runtime/inventory/source-control-css.ts';
          export { createElement, act } from 'react';
          export { createRoot } from 'react-dom/client';

          const ALL_WAREHOUSES = [
            { id: 'w1', label: '丁桥店XM仓库' },
            { id: 'w2', label: '世贸银泰ST仓库' },
            { id: 'w3', label: '东阳好乐多仓库' },
            { id: 'w4', label: '义乌银泰ST仓库' },
            { id: 'w5', label: '城西银泰仓库' },
            { id: 'w6', label: '临平银泰仓库' },
          ];

          export function WarehouseHarness() {
            const [selected, setSelected] = useState(null);
            const [search, setSearch] = useState('');
            const trimmed = search.trim();
            const matched = trimmed ? ALL_WAREHOUSES.filter(w => w.label.includes(trimmed)) : ALL_WAREHOUSES;
            // Simulate pagination during search: only first 2 items loaded initially when searching "银泰".
            const items = trimmed ? matched.slice(0, 2) : ALL_WAREHOUSES.slice(0, 4);
            return (
              <div id="warehouse-host">
                <SourceControl css={filterCss}>
                  {(portal, host) => (
                    <FilterMultiSelect
                      portal={portal}
                      host={host}
                      label="仓库"
                      allLabel="全部仓库"
                      searchPlaceholder="搜索仓库名称…"
                      countUnit="个仓库"
                      summaryUnit="仓"
                      selected={selected ?? []}
                      items={items}
                      totalCount={trimmed ? matched.length : 56}
                      search={search}
                      onSearchChange={setSearch}
                      onLoadAllMatches={async (term) => ALL_WAREHOUSES.filter(w => w.label.includes(term))}
                      onChange={setSelected}
                    />
                  )}
                </SourceControl>
              </div>
            );
          }

          export function CategoryHarness() {
            const [selected, setSelected] = useState(null);
            const [search, setSearch] = useState('');
            const trimmed = search.trim();
            // Simulate backend search returning only child "西裤", while treeNodes injects verified parent "西服" for hierarchy.
            const matchedItems = trimmed === '西裤'
              ? [{ id: 'c2', label: '西裤' }]
              : [
                  { id: 'p1', label: '西服' },
                  { id: 'c1', label: '单西' },
                  { id: 'c2', label: '西裤' },
                ];
            const treeNodes = [
              {
                key: 'p1',
                value: 'p1',
                title: '西服',
                children: trimmed === '西裤'
                  ? [{ key: 'c2', value: 'c2', title: '西裤' }]
                  : [
                      { key: 'c1', value: 'c1', title: '单西' },
                      { key: 'c2', value: 'c2', title: '西裤' },
                    ],
              },
            ];
            return (
              <div id="category-host">
                <SourceControl css={filterCss}>
                  {(portal, host) => (
                    <FilterMultiSelect
                      portal={portal}
                      host={host}
                      label="商品分类"
                      allLabel="全部分类"
                      selected={selected ?? []}
                      items={matchedItems}
                      treeNodes={treeNodes}
                      totalCount={matchedItems.length}
                      search={search}
                      onSearchChange={setSearch}
                      onChange={setSelected}
                    />
                  )}
                </SourceControl>
              </div>
            );
          }

          export function RemoteDebounceHarness() {
            const [selected, setSelected] = useState([]);
            const [items, setItems] = useState([
              { id: 'old1', label: '旧结果仓库A' },
              { id: 'old2', label: '旧结果仓库B' },
            ]);
            return (
              <div id="remote-host">
                <SourceMulti
                  label="仓库"
                  allLabel="全部仓库"
                  selected={selected}
                  items={items}
                  totalCount={items.length}
                  change={setSelected}
                  open={() => {}}
                  close={() => {}}
                  search={(q) => setItems(q === '新仓' ? [{ id: 'new1', label: '新仓库X' }] : [])}
                />
              </div>
            );
          }

          export function ProductCategoryMetaHarness({ onMeta }) {
            const [selected, setSelected] = useState(null);
            const [scope] = useState(() =>
              new ReadContext({ accountId: '00000000-0000-4000-8000-000000000099', sessionRevision: '1', permissionRevision: '1', role: 'ADMIN' }).createScope('cat-meta-test')
            );
            const page1 = Array.from({ length: 20 }, (_, i) => ({
              id: '00000000-0000-4000-8000-' + String(i + 1).padStart(12, '0'),
              label: '西装分类' + (i + 1),
              parentId: null,
              depth: 0,
            }));
            const page2 = [
              {
                id: '00000000-0000-4000-8000-000000000021',
                label: '西裤',
                parentId: '00000000-0000-4000-8000-000000000001',
                parentLabel: '西服',
                depth: 1,
              },
            ];
            const reader = {
              readCandidates: async ({ parameters }) => {
                const rows = parameters.page === 1 ? page1 : page2;
                return { page: parameters.page, exactTotal: 21, items: rows };
              },
            };
            return (
              <div id="prod-cat-host">
                <ProductFilter
                  kind="category"
                  value={selected}
                  scope={scope}
                  reader={reader}
                  productReader={{}}
                  onCategoryMeta={onMeta}
                  change={setSelected}
                  denied={() => {}}
                />
              </div>
            );
          }

          export function InventoryBudgetDeselectHarness({ onSelectionChange, onNotify }) {
            const initial = Array.from({ length: 100 }, (_, i) => ({
              id: '00000000-0000-4000-8000-' + String(i + 101).padStart(12, '0'),
              label: i === 99 ? '银泰二页仓' : '已选仓' + (i + 1),
            }));
            const [selected, setSelected] = useState(initial);
            const [scope] = useState(() =>
              new ReadContext({ accountId: '00000000-0000-4000-8000-000000000099', sessionRevision: '1', permissionRevision: '1', role: 'ADMIN' }).createScope('inv-budget-test')
            );
            const page1 = Array.from({ length: 20 }, (_, i) => ({
              id: '00000000-0000-4000-8000-' + String(i + 1).padStart(12, '0'),
              label: '银泰首屏仓' + (i + 1),
            }));
            const page2 = [initial[99]];
            const reader = {
              readCandidates: async ({ parameters }) => {
                const rows = parameters.page === 1 ? page1 : page2;
                return { page: parameters.page, exactTotal: 21, items: rows };
              },
            };
            return (
              <div id="inv-budget-host">
                <CandidateSelect
                  kind="warehouse"
                  value={selected}
                  categoryIds={[]}
                  scope={scope}
                  reader={reader}
                  productReader={{}}
                  notify={onNotify}
                  onChange={(next) => { setSelected(next); onSelectionChange(next); }}
                  onAccessFailure={() => {}}
                />
              </div>
            );
          }
        `,
        resolveDir: REPO_ROOT,
        sourcefile: 'fms-harness.tsx',
        loader: 'tsx',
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
    const hostEl = dom.window.document.getElementById('root')!;
    root = mod.createRoot(hostEl);

    await actFn!(async () => {
      root!.render(mod.createElement(mod.WarehouseHarness));
    });

    const shadow = hostEl.querySelector('#warehouse-host > div')!.shadowRoot!;
    const triggerInput = () => shadow.querySelector<HTMLInputElement>('.fms-trigger-input')!;
    const triggerTags = () => Array.from(shadow.querySelectorAll<HTMLElement>('.fms-tag-label')).map(el => el.textContent?.trim() ?? '');
    const triggerMoreText = () => shadow.querySelector<HTMLElement>('.fms-tag-more')?.textContent?.trim() ?? '';
    const triggerDisplay = () => {
      const tags = triggerTags();
      if (tags.length === 0) return triggerInput().placeholder;
      const more = triggerMoreText();
      return more ? `${tags.join(' / ')} ${more}` : tags.join(' / ');
    };
    const clearBtn = () => shadow.querySelector<HTMLButtonElement>('.fms-trigger-clear');
    const toggleBtn = () => shadow.querySelector<HTMLButtonElement>('.fms-trigger-toggle');
    const popup = () => shadow.querySelector<HTMLDivElement>('.fms-popup');
    const toolbarActions = () => Array.from(popup()!.querySelectorAll<HTMLButtonElement>('.fms-toolbar-actions button'));

    // State 1: Default All — white pill tag "全部仓库" with close ×, no outer clear X
    assert.equal(triggerDisplay(), '全部仓库');
    assert.ok(shadow.querySelector('.fms-tag-all .fms-tag-close'), 'Default All tag must have close × button');
    assert.equal(clearBtn(), null);

    // Clicking × on "全部仓库 ×" dismisses the tag, opens popup, and shows search placeholder; closing without selection restores "全部仓库 ×"
    await actFn!(async () => {
      shadow.querySelector<HTMLButtonElement>('.fms-tag-all .fms-tag-close')!.click();
    });
    assert.ok(popup(), 'Popup should open when dismissing All tag');
    assert.equal(shadow.querySelector('.fms-tag-all'), null, 'All tag should be dismissed after clicking ×');
    assert.equal(triggerInput().placeholder, '搜索仓库名称…');
    assert.equal(popup()!.querySelector('.fms-footer'), null, 'Popup must not contain a bottom footer bar');
    assert.match(popup()!.querySelector('.fms-toolbar')!.textContent ?? '', /共 56 个仓库.*全选/);
    await actFn!(async () => {
      dom.window.document.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    });
    assert.equal(popup(), null);
    assert.equal(triggerDisplay(), '全部仓库', 'Closing with empty selection restores All tag');

    // Open dropdown by clicking input field: NO duplicate search box, NO bottom footer, top-right "全选" text button
    await actFn!(async () => {
      shadow.querySelector<HTMLDivElement>('.fms-trigger-field')!.click();
    });
    assert.ok(popup(), 'Popup should open');
    assert.equal(popup()!.querySelector('.fms-search-input'), null, 'Popup must not contain a duplicate nested search box');
    assert.equal(popup()!.querySelector('.fms-footer'), null, 'Popup must not contain a bottom bar');
    assert.equal(toolbarActions()[0]!.textContent?.trim(), '全选');
    const options = Array.from(popup()!.querySelectorAll<HTMLButtonElement>('button[role="option"]'));
    assert.equal(options[0]!.textContent?.trim(), '丁桥店XM仓库');
    assert.equal(options[0]!.getAttribute('aria-selected'), 'false');

    // Click "义乌银泰ST仓库" from All -> white pill tag appears + clear X
    const yiwuBtn = options.find(b => b.textContent?.includes('义乌银泰ST仓库'))!;
    await actFn!(async () => {
      yiwuBtn.click();
    });
    assert.equal(triggerDisplay(), '义乌银泰ST仓库');
    assert.ok(clearBtn(), 'Clear button should appear when specific warehouse is selected');
    assert.match(popup()!.querySelector('.fms-toolbar')!.textContent ?? '', /已选 1 仓.*全选/);

    // Click "世贸银泰ST仓库" -> 2 selected; on narrow 184px width shows 1 tag + "+1"; row order stays stable while open
    const shimaoBtn = Array.from(popup()!.querySelectorAll<HTMLButtonElement>('button[role="option"]')).find(b => b.textContent?.includes('世贸银泰ST仓库'))!;
    await actFn!(async () => {
      shimaoBtn.click();
    });
    assert.equal(triggerDisplay(), '义乌银泰ST仓库 +1');
    const openOrder = Array.from(popup()!.querySelectorAll<HTMLButtonElement>('button[role="option"]')).map(b => b.textContent?.trim());
    assert.equal(openOrder[0], '丁桥店XM仓库', 'Row order should not jump mid-click while popup stays open');

    // Close via Escape and reopen -> selected items float to top
    await actFn!(async () => {
      dom.window.document.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    });
    assert.equal(popup(), null);
    await actFn!(async () => {
      shadow.querySelector<HTMLDivElement>('.fms-trigger-field')!.click();
    });
    const reopenedOrder = Array.from(popup()!.querySelectorAll<HTMLButtonElement>('button[role="option"]')).map(b => b.textContent?.trim());
    assert.deepEqual(reopenedOrder.slice(0, 2), ['义乌银泰ST仓库', '世贸银泰ST仓库']);

    // Restore-All path 1: click top-right "全选" text button in idle state -> resets to "全部仓库 ×" AND closes popup
    await actFn!(async () => {
      toolbarActions()[0]!.click();
    });
    assert.equal(popup(), null, 'Clicking top-right 全选 in idle state should close popup cleanly');
    assert.equal(triggerDisplay(), '全部仓库');
    assert.equal(clearBtn(), null);

    // State 2: Direct typing in top combobox input searches "银泰", top bar shows "匹配 4 项" + "全选"
    await actFn!(async () => {
      shadow.querySelector<HTMLDivElement>('.fms-trigger-field')!.click();
    });
    const nativeSetter = Object.getOwnPropertyDescriptor(dom.window.HTMLInputElement.prototype, 'value')!.set!;
    await actFn!(async () => {
      nativeSetter.call(triggerInput(), '银泰');
      triggerInput().dispatchEvent(new dom.window.Event('input', { bubbles: true }));
    });
    const searchOpts = Array.from(popup()!.querySelectorAll<HTMLButtonElement>('button[role="option"]'));
    assert.match(popup()!.querySelector('.fms-toolbar')!.textContent ?? '', /匹配 4 项.*全选/);
    assert.equal(toolbarActions()[0]!.textContent?.trim(), '全选');
    assert.ok(popup()!.querySelector('.fms-hit'), 'Matched keyword should be highlighted');

    // Keyboard Enter selects first highlighted match while keeping search query
    await actFn!(async () => {
      triggerInput().dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    });
    assert.equal(triggerTags()[0], searchOpts[0]!.textContent?.trim());
    assert.equal(triggerInput().value, '银泰', 'Top input must retain search query after selecting an item');

    // Click "全选" -> calls onLoadAllMatches, selects all 4 Yintai warehouses, and immediately flips label to "取消全选"
    await actFn!(async () => {
      toolbarActions()[0]!.click();
      await Promise.resolve();
    });
    assert.equal(toolbarActions()[0]!.textContent?.trim(), '取消全选');
    assert.equal(triggerDisplay(), '世贸银泰ST仓库 +3');

    // Clicking "取消全选" deselects all 4 back to All and flips label back to "全选"
    await actFn!(async () => {
      toolbarActions()[0]!.click();
    });
    assert.equal(triggerTags().length, 0);
    assert.equal(toolbarActions()[0]!.textContent?.trim(), '全选');

    // Re-select all 4 so we can verify Escape + up-to-3 tags on wide host + outer clear button next
    await actFn!(async () => {
      toolbarActions()[0]!.click();
    });

    // Escape closes popup, auto-clears temporary search term, and shows selected white tag + "+3"
    await actFn!(async () => {
      dom.window.document.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    });
    assert.equal(popup(), null);
    assert.equal(triggerInput().value, '');
    assert.equal(triggerDisplay(), '世贸银泰ST仓库 +3');

    // Regression: reopen paginated search when all 4 are already selected:
    // "全选" strictly merges (never clears), and "取消全选" is immediately available for 1-click deselect
    await actFn!(async () => {
      shadow.querySelector<HTMLDivElement>('.fms-trigger-field')!.click();
    });
    await actFn!(async () => {
      nativeSetter.call(triggerInput(), '银泰');
      triggerInput().dispatchEvent(new dom.window.Event('input', { bubbles: true }));
    });
    const reopenBtns = toolbarActions();
    assert.deepEqual(reopenBtns.map(b => b.textContent?.trim()), ['全选', '取消全选']);
    // Clicking "全选" must NOT clear the 4 selected warehouses, and resolves toolbar to single "取消全选"
    await actFn!(async () => {
      reopenBtns[0]!.click();
      await Promise.resolve();
    });
    assert.equal(triggerDisplay(), '世贸银泰ST仓库 +3');
    assert.deepEqual(toolbarActions().map(b => b.textContent?.trim()), ['取消全选']);
    // Close & reopen again, then verify 1-click "取消全选" clears all 4 immediately
    await actFn!(async () => {
      dom.window.document.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    });
    await actFn!(async () => {
      shadow.querySelector<HTMLDivElement>('.fms-trigger-field')!.click();
    });
    await actFn!(async () => {
      nativeSetter.call(triggerInput(), '银泰');
      triggerInput().dispatchEvent(new dom.window.Event('input', { bubbles: true }));
    });
    const reopenBtns2 = toolbarActions();
    assert.equal(reopenBtns2[1]!.textContent?.trim(), '取消全选');
    await actFn!(async () => {
      reopenBtns2[1]!.click();
      await Promise.resolve();
    });
    assert.equal(triggerTags().length, 0);
    // Re-select all 4 and close so outer clear-X test below still exercises Restore-All path 2
    await actFn!(async () => {
      toolbarActions()[0]!.click();
    });
    await actFn!(async () => {
      dom.window.document.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    });
    assert.equal(popup(), null);
    assert.equal(triggerDisplay(), '世贸银泰ST仓库 +3');

    // Restore-All path 2: click outer trigger clear X while popup is closed
    await actFn!(async () => {
      clearBtn()!.click();
    });
    assert.equal(triggerDisplay(), '全部仓库');
    assert.equal(clearBtn(), null);
    assert.ok(toggleBtn(), 'Toggle caret returns when back to All');

    // Wide host check: when host is 440px wide and 4 warehouses are selected, closed trigger shows up to 3 tags + "+1"
    const origGetRect = dom.window.HTMLElement.prototype.getBoundingClientRect;
    dom.window.HTMLElement.prototype.getBoundingClientRect = () =>
      ({ left: 130, top: 80, right: 570, bottom: 112, width: 440, height: 32, x: 130, y: 80, toJSON() {} }) as DOMRect;
    await actFn!(async () => {
      root!.render(mod.createElement('div'));
    });
    await actFn!(async () => {
      root!.render(mod.createElement(mod.WarehouseHarness));
    });
    const wideShadow = hostEl.querySelector('#warehouse-host > div')!.shadowRoot!;
    await actFn!(async () => {
      wideShadow.querySelector<HTMLDivElement>('.fms-trigger-field')!.click();
    });
    const wideInput = wideShadow.querySelector<HTMLInputElement>('.fms-trigger-input')!;
    await actFn!(async () => {
      nativeSetter.call(wideInput, '银泰');
      wideInput.dispatchEvent(new dom.window.Event('input', { bubbles: true }));
    });
    await actFn!(async () => {
      wideShadow.querySelector<HTMLButtonElement>('.fms-toolbar-actions button')!.click();
      await Promise.resolve();
    });
    await actFn!(async () => {
      dom.window.document.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    });
    assert.equal(wideShadow.querySelectorAll('.fms-tag-label').length, 3, 'Wide trigger should show up to 3 selected tags when closed');
    assert.equal(wideShadow.querySelector('.fms-tag-more')?.textContent?.trim(), '+1');
    dom.window.HTMLElement.prototype.getBoundingClientRect = origGetRect;

    // Mobile 360px viewport clamping check
    dom.window.innerWidth = 360;
    await actFn!(async () => {
      wideShadow.querySelector<HTMLDivElement>('.fms-trigger-field')!.click();
    });
    const mobilePopup = wideShadow.querySelector<HTMLDivElement>('.fms-popup')!;
    const mobileWidth = Number.parseFloat(mobilePopup.style.width);
    const mobileLeft = Number.parseFloat(mobilePopup.style.left);
    assert.ok(mobileWidth <= 344, `Expected popup width <= 344 on 360px screen, got ${mobileWidth}`);
    assert.ok(mobileLeft >= 8 && mobileLeft + mobileWidth <= 352, `Popup must fit within 360px viewport (left=${mobileLeft}, width=${mobileWidth})`);

    // Category 2-level tree test
    await actFn!(async () => {
      root!.render(mod.createElement(mod.CategoryHarness));
    });
    const catShadow = hostEl.querySelector('#category-host > div')!.shadowRoot!;
    const catInput = () => catShadow.querySelector<HTMLInputElement>('.fms-trigger-input')!;
    const catDisplay = () => catShadow.querySelector<HTMLElement>('.fms-tag-label')?.textContent?.trim() ?? catInput().placeholder;
    assert.equal(catDisplay(), '全部分类');
    await actFn!(async () => {
      catShadow.querySelector<HTMLDivElement>('.fms-trigger-field')!.click();
    });
    const catPopup = catShadow.querySelector<HTMLDivElement>('.fms-popup')!;
    assert.equal(catPopup.querySelectorAll('.fms-tree-child').length, 0, 'Children collapsed initially');
    await actFn!(async () => {
      catPopup.querySelector<HTMLButtonElement>('.fms-tree-toggle')!.click();
    });
    const children = Array.from(catPopup.querySelectorAll<HTMLButtonElement>('.fms-tree-child'));
    assert.equal(children.length, 2, 'Children expanded after clicking caret');
    await actFn!(async () => {
      children[1]!.click();
    });
    assert.equal(catDisplay(), '西裤');

    // Regression: searching "西裤" and pressing Enter OR clicking "全选" must NOT include hierarchy-only parent "西服"
    await actFn!(async () => {
      catShadow.querySelector<HTMLButtonElement>('.fms-trigger-clear')!.click();
    });
    await actFn!(async () => {
      nativeSetter.call(catInput(), '西裤');
      catInput().dispatchEvent(new dom.window.Event('input', { bubbles: true }));
    });
    await actFn!(async () => {
      catInput().dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    });
    assert.equal(catDisplay(), '西裤', 'Pressing Enter on category search must select matched child 西裤, not parent 西服');
    await actFn!(async () => {
      catShadow.querySelector<HTMLButtonElement>('.fms-tag-close')!.click();
    });
    assert.match(catPopup.querySelector('.fms-toolbar')!.textContent ?? '', /匹配 1 项.*全选/);
    await actFn!(async () => {
      catPopup.querySelector<HTMLButtonElement>('.fms-toolbar-actions button')!.click();
    });
    await actFn!(async () => {
      dom.window.document.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    });
    assert.equal(catDisplay(), '西裤', 'Must select only matched child 西裤, not parent 西服');

    // Regression: remote SourceMulti hides stale items & batch-select during 180ms debounce window
    await actFn!(async () => {
      root!.render(mod.createElement(mod.RemoteDebounceHarness));
    });
    const remoteShadow = hostEl.querySelector('#remote-host > div')!.shadowRoot!;
    await actFn!(async () => {
      remoteShadow.querySelector<HTMLDivElement>('.fms-trigger-field')!.click();
    });
    const remotePopup = remoteShadow.querySelector<HTMLDivElement>('.fms-popup')!;
    const remoteInput = remoteShadow.querySelector<HTMLInputElement>('.fms-trigger-input')!;
    await actFn!(async () => {
      nativeSetter.call(remoteInput, '新仓');
      remoteInput.dispatchEvent(new dom.window.Event('input', { bubbles: true }));
    });
    assert.equal(remotePopup.querySelectorAll('button[role="option"]').length, 0, 'Stale rows must not be clickable during debounce');
    assert.equal(remotePopup.querySelector('.fms-toolbar-actions button'), null, 'Batch select-all must not appear for stale results during debounce');

    // Regression: ProductFilter category paginated select-all syncs parentLabel metadata for page 2+ rows
    const metaRows: { id: string; label: string; parentLabel?: string }[] = [];
    await actFn!(async () => {
      root!.render(mod.createElement(mod.ProductCategoryMetaHarness, { onMeta: (rows: typeof metaRows) => metaRows.push(...rows) }));
    });
    const prodCatShadow = hostEl.querySelector('#prod-cat-host > div')!.shadowRoot!;
    await actFn!(async () => {
      prodCatShadow.querySelector<HTMLDivElement>('.fms-trigger-field')!.click();
    });
    const prodCatPopup = prodCatShadow.querySelector<HTMLDivElement>('.fms-popup')!;
    const prodCatInput = prodCatShadow.querySelector<HTMLInputElement>('.fms-trigger-input')!;
    await actFn!(async () => {
      nativeSetter.call(prodCatInput, '西');
      prodCatInput.dispatchEvent(new dom.window.Event('input', { bubbles: true }));
      await new Promise(resolve => setTimeout(resolve, 220));
    });
    assert.match(prodCatPopup.querySelector('.fms-toolbar')!.textContent ?? '', /匹配 21 项.*全选/);
    await actFn!(async () => {
      prodCatPopup.querySelector<HTMLButtonElement>('.fms-toolbar-actions button')!.click();
      await new Promise(resolve => setTimeout(resolve, 20));
    });
    const xikuMeta = metaRows.find(r => r.label === '西裤');
    assert.deepEqual(xikuMeta, { id: '00000000-0000-4000-8000-000000000021', label: '西裤', parentLabel: '西服' });

    // Regression: when already at 100-item selection cap and matched item is ONLY on page 2,
    // "取消全选" is still offered and shrinks selection to 99 without throwing SelectionBudgetError
    let budgetSelection: { id: string; label: string }[] | null = null;
    const budgetNotices: string[] = [];
    await actFn!(async () => {
      root!.render(
        mod.createElement(mod.InventoryBudgetDeselectHarness, {
          onSelectionChange: (next: typeof budgetSelection) => { budgetSelection = next; },
          onNotify: (msg: string) => { budgetNotices.push(msg); },
        }),
      );
    });
    const budgetShadow = hostEl.querySelector('#inv-budget-host > div')!.shadowRoot!;
    await actFn!(async () => {
      budgetShadow.querySelector<HTMLDivElement>('.fms-trigger-field')!.click();
    });
    const budgetPopup = budgetShadow.querySelector<HTMLDivElement>('.fms-popup')!;
    const budgetInput = budgetShadow.querySelector<HTMLInputElement>('.fms-trigger-input')!;
    await actFn!(async () => {
      nativeSetter.call(budgetInput, '银泰');
      budgetInput.dispatchEvent(new dom.window.Event('input', { bubbles: true }));
      await new Promise(resolve => setTimeout(resolve, 220));
    });
    const budgetBtns = Array.from(budgetPopup.querySelectorAll<HTMLButtonElement>('.fms-toolbar-actions button'));
    assert.deepEqual(budgetBtns.map(b => b.textContent?.trim()), ['全选', '取消全选']);
    await actFn!(async () => {
      budgetBtns[1]!.click();
      await new Promise(resolve => setTimeout(resolve, 20));
    });
    assert.deepEqual(budgetNotices, [], 'Deselect must not trigger SelectionBudgetError');
    assert.equal(budgetSelection!.length, 99, 'Page-2 matched warehouse should be removed cleanly');

    // Regression: removing a selected white tag via × while async paginated select-all is in flight must cancel the in-flight batch
    await actFn!(async () => {
      root!.render(mod.createElement(mod.WarehouseHarness));
    });
    const cancelShadow = hostEl.querySelector('#warehouse-host > div')!.shadowRoot!;
    await actFn!(async () => {
      cancelShadow.querySelector<HTMLDivElement>('.fms-trigger-field')!.click();
    });
    const cancelInput = cancelShadow.querySelector<HTMLInputElement>('.fms-trigger-input')!;
    await actFn!(async () => {
      nativeSetter.call(cancelInput, '银泰');
      cancelInput.dispatchEvent(new dom.window.Event('input', { bubbles: true }));
    });
    await actFn!(async () => {
      cancelInput.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    });
    assert.equal(cancelShadow.querySelector<HTMLElement>('.fms-tag-label')?.textContent?.trim(), '世贸银泰ST仓库');
    await actFn!(async () => {
      cancelShadow.querySelector<HTMLButtonElement>('.fms-toolbar-actions button')!.click();
      cancelShadow.querySelector<HTMLButtonElement>('.fms-tag-close')!.click();
      await Promise.resolve();
      await Promise.resolve();
    });
    assert.equal(cancelShadow.querySelector('.fms-tag-label'), null, 'Cancelled in-flight batch must not re-add removed warehouse');
  } finally {
    if (root && actFn) {
      await actFn(async () => {
        root!.unmount();
      });
    }
    restoreGlobals();
    dom.window.close();
    await rm(temp, { recursive: true, force: true });
  }
});

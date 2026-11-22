import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { build } from 'esbuild';
import { JSDOM } from 'jsdom';

const here = path.dirname(fileURLToPath(import.meta.url));
const temp = await mkdtemp(path.join(here, '.settings-input-'));
const dom = new JSDOM('<!doctype html><div id="root"></div>', { url: 'https://synthetic.test/', pretendToBeVisual: true });
for (const key of ['window', 'document', 'navigator', 'HTMLElement', 'HTMLInputElement', 'HTMLIFrameElement', 'Element', 'SVGElement', 'Node', 'Event', 'MouseEvent', 'KeyboardEvent', 'MutationObserver', 'getComputedStyle', 'requestAnimationFrame', 'cancelAnimationFrame']) {
  Object.defineProperty(globalThis, key, { configurable: true, value: dom.window[key] });
}
globalThis.IS_REACT_ACT_ENVIRONMENT = true;
globalThis.ResizeObserver = dom.window.ResizeObserver = class { observe() {} unobserve() {} disconnect() {} };
dom.window.matchMedia = () => ({ matches: false, addListener() {}, removeListener() {}, addEventListener() {}, removeEventListener() {} });

const { act, createElement: h } = await import('react');
const { createRoot } = await import('react-dom/client');
const host = document.getElementById('root'), root = createRoot(host);
try {
  const outfile = path.join(temp, 'controls.mjs');
  await build({ stdin: { resolveDir: here, contents: `
export { CandidateSelector } from '../candidate-selector.tsx';
export { CataloguePagination } from '../../product-settings/colors/pagination.tsx';
export { ReadOnlySettingPage } from '../../product-settings/size-groups/setting-page.tsx';
export { DemoSettingsPager } from '../../settings/demo-settings-controls.tsx';
export { ProductSpecTransferSource } from '../../products/product-editor-specs.tsx';
export { ReadContext } from '../../loading/read-scope.ts';
export { ExclusivePopupController } from '../../demo-controls/popup-ownership.ts';` },
    outfile, bundle: true, platform: 'node', format: 'esm', external: ['react', 'react/*', 'react-dom', 'react-dom/*'], jsx: 'automatic', loader: { '.css': 'empty' },
    banner: { js: "import { createRequire } from 'node:module'; const require = createRequire(import.meta.url);" } });
  const controls = await import(pathToFileURL(outfile));
  const context = new controls.ReadContext({ accountId: 'SYNTHETIC', sessionRevision: '1', permissionRevision: '1' });
  const scope = context.createScope('settings-input');
  const render = async (View, props) => act(async () => root.render(h(View, props)));
  const enter = async (element, init) => {
    const event = new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true, ...init });
    await act(async () => element.dispatchEvent(event));
    return event.defaultPrevented;
  };
  const confirm = async element => {
    assert.equal(await enter(element, { isComposing: true }), false);
    assert.equal(await enter(element, { keyCode: 229 }), false);
  };

  const controller = new controls.ExclusivePopupController();
  await render(controls.CandidateSelector, { kind: 'product', scope, label: '商品', reader: {}, selected: [], categoryIds: [],
    popupHost: { controller, attach: () => () => {} }, onChange() {} });
  const search = host.querySelector('input[role=combobox]');
  await confirm(search);
  assert.equal(controller.active, null);
  assert.equal(await enter(search), true);
  assert.ok(controller.active);

  const requests = [];
  const reader = { readSizeGroups: async ({ parameters: { page, pageSize } }) => {
    requests.push(page);
    const items = Array.from({ length: page === 1 ? 20 : 1 }, (_, i) => ({
      id: '00000000-0000-4000-8000-' + String(page * 20 + i).padStart(12, '0'), name: '尺码组' + i, sizes: [],
    }));
    return { page, pageSize, total: 21, items };
  } };
  for (const [View, props] of [
    [controls.CataloguePagination, { pageSize: 20 }],
    [controls.DemoSettingsPager, { size: 20 }],
    [controls.ReadOnlySettingPage, { kind: 'size-groups', reader, onAccessFailure: assert.fail }],
  ]) {
    await render(View, { scope, page: 1, total: 21, busy: false, onPage: page => requests.push(page), ...props });
    const jump = host.querySelector('input[aria-label="目标页码"]');
    assert.ok(jump, View.name);
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(jump, '2');
      jump.dispatchEvent(new Event('input', { bubbles: true }));
    });
    const before = requests.length;
    await confirm(jump);
    assert.equal(requests.length, before, View.name);
    assert.equal(await enter(jump), true);
    assert.deepEqual(requests.slice(before), [2], View.name);
  }

  const items = Object.freeze(['z', 'a', 'm'].map(id => Object.freeze({ id, name: id, code: id })));
  const selected = Object.freeze(['m']), changes = [];
  await render(controls.ProductSpecTransferSource, { source: { items: () => items, value: () => selected,
    availableTitle: '系统可用颜色', selectedTitle: '当前商品已用颜色', disabled: false, onSearch() {}, setValue: ids => changes.push(ids) } });
  const transfer = host.querySelector('.pc-spec-transfer.product-spec-transfer');
  const [left, right] = transfer.querySelectorAll('.arco-transfer-view');
  assert.match(left.textContent, /系统可用颜色2 项/);
  assert.ok(transfer.querySelector('.iw-arco-input.iw-search-input'));
  const click = async node => act(async () => node.click());
  await click(left.querySelector('.arco-transfer-view-header input'));
  await click(transfer.querySelector('.arco-transfer-operations button'));
  assert.deepEqual(changes, [['z', 'a', 'm']]);
  assert.match(right.textContent, /当前商品已用颜色3 项/);
  assert.deepEqual([...right.querySelectorAll('.arco-checkbox-text')].map(el => el.textContent), ['z', 'a', 'm']);
  await click(right.querySelector('.arco-transfer-view-list input'));
  await click(transfer.querySelectorAll('.arco-transfer-operations button')[1]);
  assert.deepEqual(changes.at(-1), ['a', 'm']);
  assert.deepEqual(selected, ['m']);
  console.log('PASS four mounted IME Enter controls, ordinary Enter, Transfer group selection, source order, removal and presentation classes.');
} finally {
  await act(async () => root.unmount());
  dom.window.close();
  await rm(temp, { recursive: true, force: true });
}

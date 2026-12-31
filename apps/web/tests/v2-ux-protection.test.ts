import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import test, { type TestContext } from 'node:test';
import { build } from 'esbuild';
import { deferred } from './deferred.ts';

const { JSDOM } = createRequire(import.meta.url)('jsdom');
const bundle = build({
  stdin: {
    resolveDir: import.meta.dirname,
    loader: 'tsx',
    contents: `
      import '@arco-design/web-react/es/_util/react-19-adapter';
      import { createRoot } from 'react-dom/client';
      import { UiSwitch, UiModal } from '../src/v2/ui/controls.tsx';
      import { FinancePayrollPageV2 } from '../src/v2/pages/finance/FinancePayrollPageV2.tsx';
      import { PayrollUniverSheet } from '../src/v2/pages/finance/PayrollUniverSheet.tsx';
      import { InventoryPageV2 } from '../src/v2/pages/inventory/InventoryPageV2.tsx';
      import { ReadContext } from '../src/loading/read-scope.ts';
      export { mountPublicProductPhotoMobile } from '../src/mobile-photo/ProductPhotoMobilePage.tsx';
      export const sheet = { current: null };
      export function mount(page, change) {
        const root = createRoot(document.querySelector('main'));
        const reads = new ReadContext({accountId: 'A', sessionRevision: '1', permissionRevision: 'admin'});
        const http = { origin: 'https://erp.invalid', basePath: '/api', fetch: window.fetch };
        if (page === 'controls') root.render(<>
          <UiSwitch label="启用" checked={false} onChange={change} />
          <UiSwitch label="禁用" checked={false} disabled onChange={change} />
          <UiSwitch checked={false} onChange={change} />
          <UiModal visible title="第一层" />
          <UiModal visible title="第二层" />
        </>);
        if (page === 'sheet') root.render(<PayrollUniverSheet ref={sheet} onSheetChange={change} />);
        if (page === 'payroll') {
          window.refresh = () => root.render(
            <FinancePayrollPageV2
              session={{ http: { ...http } }}
              principal={{ accountId: 'A' }}
              initialRoute={{ tab: 'sheet' }}
              registerLeaveGuard={guard => { window.guard = guard; }}
            />
          );
          window.refresh();
        }
        if (page === 'inventory') root.render(
          <InventoryPageV2
            session={{ reads, http }}
            principal={{ accountId: 'A', role: 'ADMIN' }}
            initialRoute={{}}
          />
        );
        return () => root.unmount();
      }
    `,
  },
  bundle: true, write: false, globalName: 'harness', jsx: 'automatic',
  define: { 'process.env.NODE_ENV': '"production"' }, loader: { '.css': 'empty' },
});

async function setup(t: TestContext) {
  const w = new JSDOM('<main></main>', {
    url: 'https://erp.invalid/', runScripts: 'outside-only', pretendToBeVisual: true,
  }).window;
  w.ResizeObserver = class { observe() {} unobserve() {} disconnect() {} };
  w.scrollTo = w.HTMLElement.prototype.scrollTo = w.HTMLElement.prototype.scrollIntoView = () => {};
  Object.assign(w, { TextDecoder, TextEncoder, Response, Request, Headers });
  const api = w.eval((await bundle).outputFiles[0]!.text + '\nharness');
  const doc: Document = w.document;
  const wait = async (ready: () => unknown) => {
    for (let i = 0; i < 250 && !ready(); i++) await new Promise(r => setTimeout(r, 10));
    assert.ok(ready(), doc.body.textContent?.slice(0, 500));
  };
  const button = (label: string) => [...doc.querySelectorAll('button')].find(b => b.textContent?.trim() === label);
  const input = (el: HTMLInputElement, value: string) => {
    Object.getOwnPropertyDescriptor(w.HTMLInputElement.prototype, 'value')!.set!.call(el, value);
    el.dispatchEvent(new w.Event('input', { bubbles: true }));
  };
  const frame = () => new Promise<void>(resolve => w.requestAnimationFrame(() => w.requestAnimationFrame(() => resolve())));
  let dispose: () => void;
  const mount = (page: string, change?: () => void) => {
    dispose = page === 'photo' ? api.mountPublicProductPhotoMobile('test').dispose : api.mount(page, change);
  };
  t.after(() => { dispose?.(); w.close(); });
  return { w, doc, api, wait, frame, button, input, mount };
}

test('switch text toggles once, disabled text is inert, stacked modal masks follow DOM order', async t => {
  const { doc, mount, wait } = await setup(t);
  let changes = 0;
  mount('controls', () => changes++);
  await wait(() => doc.querySelectorAll('.arco-modal-mask + .nj-modal-wrap').length === 2);
  const labels = doc.querySelectorAll<HTMLElement>('label.nj-switch-wrap .nj-switch-label');
  assert.equal(labels.length, 2);
  labels[0]!.click();
  assert.equal(changes, 1);
  labels[1]!.click();
  assert.equal(changes, 1);
  assert.equal(doc.querySelectorAll('.nj-switch').length, 3);
  const css = readFileSync(new URL('../src/v2/ui/controls.css', import.meta.url), 'utf8');
  assert.match(css, /\.arco-modal-mask:has\(\+ \.nj-modal-wrap\)\s*\{\s*z-index: 1100;/);
  assert.match(css, /\.nj-modal-wrap\.arco-modal-wrapper\s*\{\s*z-index: 1100;/);
});

test('payroll Escape, discard and unchanged blur never save, Enter commits once, hidden grid ignores undo', async t => {
  const { api, w, doc, mount, input, wait, frame } = await setup(t);
  let changes = 0;
  mount('sheet', () => changes++);
  await wait(() => api.sheet.current);
  await frame();
  const dirty = () => api.sheet.current.hasUncommittedDraft();
  const edit = async (inline: boolean) => {
    if (inline) {
      doc.querySelector('[data-cell-ref="A3"]')!.dispatchEvent(new w.MouseEvent('dblclick', { bubbles: true }));
      await wait(() => doc.querySelector('.payroll-cell-editor'));
    }
    const el = doc.querySelector<HTMLInputElement>(inline ? '.payroll-cell-editor' : '.payroll-fx-native-input')!;
    el.focus();
    input(el, '临时内容');
    await wait(dirty);
    return el;
  };
  for (const inline of [true, false]) {
    const el = await edit(inline);
    el.dispatchEvent(new w.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    await wait(() => !dirty());
    assert.equal(changes, 0);
  }
  await edit(true);
  api.sheet.current.discardUncommittedDraft();
  await wait(() => !dirty());
  const formula = doc.querySelector<HTMLInputElement>('.payroll-fx-native-input')!;
  formula.focus();
  await frame();
  formula.blur();
  await frame();
  assert.equal(changes, 0);
  const edited = await edit(true);
  edited.dispatchEvent(new w.KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
  await wait(() => !dirty());
  assert.equal(changes, 1);
  w.dispatchEvent(new w.KeyboardEvent('keydown', { key: 'z', ctrlKey: true }));
  assert.equal(changes, 1);
});

test('payroll protects a live draft before and after background reads and can discard immediately', async t => {
  const { w, doc, mount, wait, input, frame } = await setup(t);
  const background = deferred<Response>();
  let reads = 0;
  w.fetch = async (url: string, init: RequestInit) => {
    const { periodMonth } = JSON.parse(String(init.body));
    if (url.endsWith('/bootstrap')) {
      return Response.json({ periodMonth, stores: [{ id: 's', name: 'A店', status: 'OPEN' }] });
    }
    if (url.endsWith('/mall-sheet/query')) {
      if (++reads === 2) return background.promise;
      return Response.json({ sheet: { id: 'sheet', version: 1, workbook_json: {} } });
    }
    return Response.json({});
  };
  mount('payroll');
  await wait(() => doc.querySelector('.payroll-fx-native-input'));
  w.refresh();
  await wait(() => reads === 2);
  const formula = doc.querySelector<HTMLInputElement>('.payroll-fx-native-input')!;
  formula.focus();
  input(formula, '未提交');
  await wait(() => !w.guard().canLeave);
  background.resolve(Response.json({ sheet: { id: 'sheet', version: 2, workbook_json: { name: '新版' } } }));
  await frame();
  assert.equal(formula.value, '未提交');
  assert.equal(w.guard().canLeave, false);
  w.refresh();
  await frame();
  assert.equal(reads, 2);
  w.guard().forceDiscard();
  assert.equal(w.guard().canLeave, true);
  await frame();
  assert.notEqual(formula.value, '未提交');
});

test('a cancelled camera request cannot stop a reopened scanner and pagehide releases the stream', async t => {
  const { w, doc, mount, wait, frame, button } = await setup(t);
  const old = deferred<MediaStream>();
  let starts = 0, stops = 0;
  w.fetch = async () => Response.json({ items: [], pendingCount: 0, doneCount: 0 });
  w.HTMLVideoElement.prototype.play = async () => {};
  w.HTMLCanvasElement.prototype.getContext = () => null;
  w.navigator.mediaDevices = {
    getUserMedia: async () => ++starts === 1 ? old.promise : { getTracks: () => [{ stop: () => stops++ }] },
  };
  mount('photo');
  await wait(() => button('扫条码'));
  button('扫条码')!.click();
  await wait(() => button('取消'));
  button('取消')!.click();
  await wait(() => !doc.querySelector('video'));
  button('扫条码')!.click();
  await wait(() => starts === 2 && doc.querySelector('video'));
  old.reject(new Error('cancelled'));
  await frame();
  assert.ok(doc.querySelector('video'));
  assert.equal(stops, 0);
  w.dispatchEvent(new w.Event('pagehide'));
  await wait(() => !doc.querySelector('video'));
  assert.equal(stops, 1);
});

test('mobile photos serialize fixed slots, ignore old detail, retry only reads and delete with one click', async t => {
  const { w, doc, mount, input, wait, button, frame } = await setup(t);
  const item = { productId: 'p', productCode: 'P01', productName: '上衣', colorId: 'blue', colorName: '蓝' };
  const photo = { id: 'front', thumbnailUrl: '/front.jpg', originalUrl: '/orig.jpg' };
  const detail = (front: typeof photo | null) => Response.json({ ...item, colors: [{ ...item, front, details: [] }] });
  const old = deferred<Response>();
  const upload = deferred<Response>();
  const slowSearch = deferred<Response>();
  let reads = 0, uploads = 0, removes = 0, searches = 0;
  w.fetch = async (url: string, init?: RequestInit) => {
    if (url.includes('/queue?')) {
      if (url.includes('q=old')) return slowSearch.promise;
      if (url.includes('q=miss') && ++searches === 1) return Response.json({}, { status: 503 });
      return Response.json({ items: [item], pendingCount: 1, doneCount: 0, hasMore: false });
    }
    if (init?.method === 'POST') { uploads++; return uploads === 1 ? upload.promise : Response.json({ photo }); }
    if (init?.method === 'DELETE') { removes++; return new Response(null, { status: 204 }); }
    reads++;
    if (reads === 2) return old.promise;
    if (reads === 4 || reads === 6) return Response.json({}, { status: 503 });
    return detail(reads === 3 || reads === 5 ? photo : null);
  };
  mount('photo');
  const code = () => [...doc.querySelectorAll('span')].find(s => s.textContent === 'P01');
  await wait(code);
  const search = doc.querySelector('input')!;
  input(search, 'old');
  search.dispatchEvent(new w.KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
  input(search, 'miss');
  slowSearch.resolve(Response.json({ items: [item] }));
  await wait(() => button('重试'));
  assert.doesNotMatch(doc.body.textContent!, /未找到匹配商品|所有进货商品都已拍完/);
  button('重试')!.click();
  await wait(code);
  code()!.click();
  const files = () => doc.querySelectorAll<HTMLInputElement>('input[type=file]');
  await wait(() => files().length);
  const send = (el: HTMLInputElement) => {
    Object.defineProperty(el, 'files', { configurable: true, value: [new w.File(['a'], 'a.jpg', { type: 'image/jpeg' })] });
    el.dispatchEvent(new w.Event('change', { bubbles: true }));
  };
  const slot = files()[1]!;
  send(slot);
  send(slot);
  await wait(() => uploads && files()[0]?.disabled);
  assert.equal(uploads, 1);
  assert.equal(w.dispatchEvent(new w.Event('beforeunload', { cancelable: true })), false);
  upload.resolve(Response.json({ photo }));
  await wait(() => reads === 2);
  button('返回待拍货品列表')!.click();
  await wait(code);
  code()!.click();
  const front = () => doc.querySelector('img[alt="正面图"]');
  await wait(() => doc.body.textContent?.includes('正背牌 1/3'));
  old.resolve(detail(null));
  await wait(front);
  await frame();
  assert.ok(front());
  send(files()[0]!);
  await wait(() => button('刷新照片'));
  assert.match(doc.body.textContent!, /照片已上传.*无需重复上传/);
  button('刷新照片')!.click();
  await wait(() => !button('刷新照片'));
  assert.equal(uploads, 2);
  button('×')!.click();
  await wait(() => button('刷新照片'));
  assert.equal(removes, 1);
  assert.match(doc.body.textContent!, /照片已删除/);
  button('刷新照片')!.click();
  await wait(() => !front());
  assert.equal(removes, 1);
  assert.equal(w.dispatchEvent(new w.Event('beforeunload', { cancelable: true })), true);
});

test('inventory resume keeps measured rows and settings, failed page and repeat queries keep independent total', async t => {
  const { w, doc, mount, button, wait, frame } = await setup(t);
  Object.defineProperties(w.HTMLElement.prototype, {
    clientWidth: { get: () => 980 },
    clientHeight: { get: () => 420 },
  });
  w.HTMLElement.prototype.getBoundingClientRect = () => new w.DOMRect(0, 0, 90, 32);
  const total = (knownQuantity: string) => ({ knownQuantity, completeness: 'complete', unknownCells: 0 });
  const sizeTotals = { m: total('1') };
  const products = Array.from({ length: 100 }, (_, i) => ({
    id: 'p' + i, code: 'P' + i, name: '上衣', categoryLabel: '', supplierLabel: '', seasonLabel: '',
    sizeGroup: { id: 'g', label: '上装' }, sizes: [{ id: 'm', label: 'M' }],
    sizeTotals, total: total('1'),
    colorFits: [{
      color: { id: 'c', label: '蓝' }, fit: { id: 'f', label: 'A' }, sizeTotals, total: total('1'),
      rows: [{
        warehouse: { id: 'w', label: '总仓' }, total: total('1'),
        cells: { m: { state: 'known', quantity: '1', skuId: 'sku' + i } },
      }],
    }],
  }));
  const data = { page: 1, pageSize: 100, exactTotalProducts: 104, products, warehouseLabels: ['总仓'] };
  const resume = deferred<Response>();
  let pages = 0, totals = 0;
  w.fetch = async (url: string, init: RequestInit) => {
    if (!url.endsWith('/inventory/query')) return Response.json({ items: [], exactTotal: 0, page: 1 });
    if (!JSON.parse(String(init.body)).page) {
      totals++;
      return Response.json({ allMatchesTotal: total('4486') });
    }
    pages++;
    if (pages === 1) return Response.json({ ...data, readReference: 'r1' });
    if (pages === 2) return resume.promise;
    return Response.json({}, { status: 503 });
  };
  mount('inventory');
  await wait(() => button('查询'));
  await frame();
  const query = () => button('查询')!.click();
  const host = () => doc.querySelector('.inv-mx-host');
  const summary = () => doc.body.textContent?.includes('4,486 件');
  query();
  await wait(() => host() && summary());
  const original = host();
  const viewport = doc.querySelector<HTMLElement>('.inv-v2-matrix-surface')!;
  viewport.scrollTop = 320;
  viewport.dispatchEvent(new w.Event('scroll'));
  button('显示设置')!.click();
  const settings = () => doc.querySelector('.inv-v2-settings-panel');
  await wait(settings);
  w.dispatchEvent(new w.Event('nj-page-resume'));
  await wait(() => pages === 2 && viewport.getAttribute('aria-busy') === 'true');
  assert.equal(host(), original);
  assert.ok(settings());
  assert.ok(doc.querySelector('.inv-v2-view-radio'));
  resume.resolve(Response.json({ ...data, readReference: 'r2' }));
  await wait(() => totals === 2 && summary());
  await frame();
  assert.equal(host(), original);
  assert.equal(viewport.scrollTop, 320);
  assert.ok(settings());
  button('显示设置')!.click();
  doc.querySelector<HTMLElement>('.arco-pagination-item-next')!.click();
  await wait(() => pages === 3 && host() && doc.body.textContent?.includes('查询失败'));
  assert.ok(summary());
  query();
  await wait(() => pages === 4 && doc.body.textContent?.includes('查询失败'));
  assert.ok(summary());
  assert.equal(totals, 2);
});

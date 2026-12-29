import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import test from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { build } from 'esbuild';
import { deferred } from './deferred.ts';

const { JSDOM } = createRequire(import.meta.url)('jsdom');
const bundle = await build({
  stdin: {
    resolveDir: import.meta.dirname, loader: 'tsx',
    contents: `
      import { createRoot } from 'react-dom/client';
      import { flushSync } from 'react-dom';
      import { ProductImageLibrariesV2 } from '../src/v2/pages/products/ChatgptImagesPanelV2.tsx';
      const root = createRoot(document.getElementById('root'));
      export const failures = [];
      export function show(id) {
        flushSync(() => root.render(
          <ProductImageLibrariesV2 key={id} productId={id} baseUrl="api/" topBarLeft={null}
            onAccessFailure={kind => failures.push(kind)}>
            <input aria-label="精修图" />
          </ProductImageLibrariesV2>
        ));
      }
      export function close() { root.unmount(); }
    `,
  },
  bundle: true, write: false, format: 'iife', globalName: 'gallery', jsx: 'automatic',
  define: { 'process.env.NODE_ENV': '"production"' }, loader: { '.css': 'empty' },
});

async function waitFor(condition: () => unknown) {
  for (let i = 0; i < 500; i++) {
    if (condition()) return;
    await delay(10);
  }
  assert.fail('Gallery did not reach the expected state');
}

function mount(t: test.TestContext, send: (url: string, init: RequestInit) => Promise<Response>) {
  const { window } = new JSDOM('<div id="root"></div>', {
    url: 'https://erp.invalid/', pretendToBeVisual: true, runScripts: 'outside-only',
  });
  window.fetch = send;
  window.eval(bundle.outputFiles[0]!.text);
  t.after(() => { window.gallery.close(); window.close(); });
  const doc: Document = window.document;
  const button = (label: string) => Array.from(doc.querySelectorAll('button')).find(b => b.textContent === label);
  return { doc, button, show: window.gallery.show, failures: window.gallery.failures };
}

test('saved products start on Gemini, load Codex on demand and reset when the product changes', async t => {
  const requests: string[] = [];
  const { doc, button, show } = mount(t, async (url, init) => {
    requests.push(url);
    assert.equal(init.method, 'GET');
    assert.equal(init.credentials, 'include');
    return Response.json({ colors: [{ colorId: 'red', colorName: '红色', images: [] }] });
  });
  show(null);
  assert.equal(button('Codex 图库'), undefined);
  show('p/1');
  const editor = doc.querySelector('input');
  assert.equal(button('Gemini 图库')?.getAttribute('aria-selected'), 'true');
  assert.equal(requests.length, 0);
  button('Codex 图库')!.click();
  await waitFor(() => doc.body.textContent?.includes('暂无 Codex 生成图片。通过本地工作台审核上传后将按颜色展示在这里，线上默认展示 Gemini 图库。'));
  assert.deepEqual(requests, ['/api/products/p%2F1/chatgpt-images']);
  assert.ok(editor?.closest('[hidden]'));
  button('Gemini 图库')!.click();
  await waitFor(() => !editor?.closest('[hidden]'));
  assert.equal(doc.querySelector('input'), editor);
  button('Codex 图库')!.click();
  await waitFor(() => requests.length === 2);
  show('p2');
  assert.equal(button('Gemini 图库')?.getAttribute('aria-selected'), 'true');
  assert.equal(requests.length, 2);
});

test('Codex retries, groups five roles per color and previews the original', async t => {
  const colors = ['藏青', '米白'].map(colorName => ({
    colorId: colorName, colorName,
    images: ['MAIN', 'WHITE_BACKGROUND', 'HANG_TAG', 'DETAIL', 'COLOR'].map(role => ({
      id: role, role, displayOrder: 0, mime: 'image/jpeg', thumbnailUrl: '/api/product-chatgpt-images/files/' + role + '/thumbnail',
      originalUrl: '/api/product-chatgpt-images/files/' + role + '/original',
    })),
  }));
  let attempts = 0;
  const { doc, show, button } = mount(t, async () => ++attempts === 1 ? new Response(null, { status: 503 }) : Response.json({ colors }));
  show('p1');
  button('Codex 图库')!.click();
  await waitFor(() => button('重试'));
  button('重试')!.click();
  await waitFor(() => doc.querySelectorAll('section').length === 2);
  assert.ok(button('刷新'));
  for (const { colorName } of colors) {
    const images = doc.querySelectorAll<HTMLImageElement>('section[aria-label="' + colorName + '"] img');
    assert.deepEqual(Array.from(images, image => image.alt), ['主图 1', '白底图 1', '吊牌图', '详情图 1', '颜色图'].map(label => colorName + ' ' + label));
  }
  doc.querySelector<HTMLImageElement>('img[src="/api/product-chatgpt-images/files/DETAIL/thumbnail"]')!.click();
  await waitFor(() => doc.querySelector('img[src="/api/product-chatgpt-images/files/DETAIL/original"]'));
});

test('switching away aborts the request and ignores stale access failures', async t => {
  const pending = deferred<Response>();
  let signal: AbortSignal | null | undefined;
  const { show, button, failures } = mount(t, async (_, init) => {
    if (signal) return new Response(null, { status: 403 });
    signal = init.signal;
    return pending.promise;
  });
  show('p1');
  button('Codex 图库')!.click();
  await waitFor(() => signal);
  show('p2');
  assert.ok(signal?.aborted);
  pending.resolve(new Response(null, { status: 401 }));
  button('Codex 图库')!.click();
  await waitFor(() => failures.length);
  assert.deepEqual([...failures], ['forbidden']);
});

test('Codex orders 18 originals by role and slot, preserves gaps and stops downloads on switch', async t => {
  const limits = { MAIN: 6, WHITE_BACKGROUND: 2, HANG_TAG: 1, DETAIL: 8, COLOR: 1 };
  const images = Object.entries(limits).flatMap(([role, count]) => Array.from({ length: count }, (_, displayOrder) => ({
    id: role + displayOrder, role, displayOrder, mime: 'image/png',
    thumbnailUrl: `/api/thumb/${role}/${displayOrder}`, originalUrl: `/api/original/${role}/${displayOrder}`,
  })));
  const colors = [
    { colorId: 'red', colorName: '红', images: [...images].reverse() },
    { colorId: 'blue', colorName: '蓝', images: [images[5]] },
  ];
  const { doc, show, button } = mount(t, async () => Response.json({ colors }));
  const downloads: string[] = [];
  doc.addEventListener('click', event => {
    const link = (event.target as Element).closest('a');
    if (!link) return;
    event.preventDefault();
    downloads.push(link.pathname);
  });
  show('p1');
  button('Codex 图库')!.click();
  await waitFor(() => button('全部下载 Codex 图'));
  const groups = doc.querySelectorAll('section[aria-label="红"] [role="group"]');
  assert.deepEqual(Array.from(groups, group => group.querySelectorAll('img').length), [6, 2, 1, 8, 1]);
  assert.equal(groups[0]!.querySelector('button:last-child span')?.textContent, '主图 6');
  assert.equal(groups[3]!.querySelector('button:last-child span')?.textContent, '详情图 8');
  assert.equal(doc.querySelector('section[aria-label="蓝"] img')?.getAttribute('alt'), '蓝 主图 6');
  button('全部下载 Codex 图')!.click();
  await waitFor(() => downloads.length === 19 && !button('刷新')?.disabled);
  assert.deepEqual(downloads, [...images, images[5]!].map(image => image.originalUrl));
  button('全部下载 Codex 图')!.click();
  button('Gemini 图库')!.click();
  await delay(150);
  assert.equal(downloads.length, 20);
});

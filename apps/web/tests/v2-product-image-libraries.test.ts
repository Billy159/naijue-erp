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
  for (let i = 0; i < 200; i++) {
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

test('saved products start on Gemini, load ChatGPT on demand and reset when the product changes', async t => {
  const requests: string[] = [];
  const { doc, button, show } = mount(t, async (url, init) => {
    requests.push(url);
    assert.equal(init.method, 'GET');
    assert.equal(init.credentials, 'include');
    return Response.json({ colors: [{ colorId: 'red', colorName: '红色', images: [] }] });
  });
  show(null);
  assert.equal(button('ChatGPT 图库'), undefined);
  show('p/1');
  const editor = doc.querySelector('input');
  assert.equal(button('Gemini 图库')?.getAttribute('aria-selected'), 'true');
  assert.equal(requests.length, 0);
  button('ChatGPT 图库')!.click();
  await waitFor(() => doc.body.textContent?.includes('暂无 ChatGPT 生成图片'));
  assert.deepEqual(requests, ['/api/products/p%2F1/chatgpt-images']);
  assert.ok(editor?.closest('[hidden]'));
  button('Gemini 图库')!.click();
  await waitFor(() => !editor?.closest('[hidden]'));
  assert.equal(doc.querySelector('input'), editor);
  button('ChatGPT 图库')!.click();
  await waitFor(() => requests.length === 2);
  show('p2');
  assert.equal(button('Gemini 图库')?.getAttribute('aria-selected'), 'true');
  assert.equal(requests.length, 2);
});

test('ChatGPT retries, groups five roles per color and previews the original', async t => {
  const colors = ['藏青', '米白'].map(colorName => ({
    colorId: colorName, colorName,
    images: ['MAIN', 'WHITE_BACKGROUND', 'HANG_TAG', 'DETAIL', 'COLOR'].map(role => ({
      id: role, role, thumbnailUrl: '/api/product-chatgpt-images/files/' + role + '/thumbnail',
      originalUrl: '/api/product-chatgpt-images/files/' + role + '/original',
    })),
  }));
  let attempts = 0;
  const { doc, show, button } = mount(t, async () => ++attempts === 1 ? new Response(null, { status: 503 }) : Response.json({ colors }));
  show('p1');
  button('ChatGPT 图库')!.click();
  await waitFor(() => button('重试'));
  button('重试')!.click();
  await waitFor(() => doc.querySelectorAll('section').length === 2);
  assert.ok(button('刷新'));
  for (const { colorName } of colors) {
    const images = doc.querySelectorAll<HTMLImageElement>('section[aria-label="' + colorName + '"] img');
    assert.deepEqual(Array.from(images, image => image.alt), ['主图', '白底图', '吊牌图', '详情图', '颜色图'].map(label => colorName + ' ' + label));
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
  button('ChatGPT 图库')!.click();
  await waitFor(() => signal);
  show('p2');
  assert.ok(signal?.aborted);
  pending.resolve(new Response(null, { status: 401 }));
  button('ChatGPT 图库')!.click();
  await waitFor(() => failures.length);
  assert.deepEqual([...failures], ['forbidden']);
});

import assert from 'node:assert/strict';
import { mkdtemp, rm, symlink } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { pathToFileURL } from 'node:url';
import { build } from 'esbuild';
import type { ReactElement } from 'react';
import type { ProductEditorPriceProps } from './product-editor-prices.tsx';

type PriceKey = keyof ProductEditorPriceProps['values']['prices'];
type PricesMap = Record<PriceKey, string | null>;

test('ProductEditorPrices DOM paste validates atomically and supports tabs, CRLF, blanks, offset and disabled', async () => {
  const require = createRequire(import.meta.url);
  const { JSDOM } = require('jsdom') as {
    JSDOM: new (html: string, options?: { url?: string }) => {
      window: Record<string, unknown> & {
        document: Document;
        Event: typeof Event;
        close: () => void;
      };
    };
  };
  const dom = new JSDOM('<div id="root"></div>', { url: 'https://prices.test' });
  const saved = new Map<string, PropertyDescriptor | undefined>();
  for (const key of ['window', 'document', 'HTMLElement', 'Node', 'Event', 'IS_REACT_ACT_ENVIRONMENT']) {
    saved.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
    Object.defineProperty(globalThis, key, {
      configurable: true,
      value: key === 'IS_REACT_ACT_ENVIRONMENT' ? true : dom.window[key],
    });
  }
  const { createElement: h, act } = await import('react');
  const { createRoot } = await import('react-dom/client');
  const temp = await mkdtemp(path.join(tmpdir(), 'naijue-price-paste-'));
  await symlink(path.resolve('node_modules'), path.join(temp, 'node_modules'));
  let root: ReturnType<typeof createRoot> | undefined;
  try {
    const outfile = path.join(temp, 'prices.mjs');
    await build({
      entryPoints: ['apps/web/src/products/product-editor-prices.tsx'],
      outfile,
      bundle: true,
      platform: 'node',
      format: 'esm',
      jsx: 'automatic',
      external: ['react', 'react-dom', 'react-dom/*'],
    });
    const { ProductEditorPrices } = (await import(pathToFileURL(outfile).href)) as {
      ProductEditorPrices: (props: ProductEditorPriceProps) => ReactElement;
    };
    const keys: readonly PriceKey[] = [
      'purchase_price',
      'retail_price',
      'wholesale5_price',
      'wholesale6_price',
      'wholesale7_price',
      'wholesale8_price',
      'wholesale9_price',
      'wholesale10_price',
      'minimum_price',
    ];
    const original = Object.fromEntries(keys.map((k, i) => [k, String(i + 1)])) as PricesMap;
    let prices: PricesMap = { ...original };
    let errors: string[] = [];
    let changes: Array<Partial<{ readonly prices: PricesMap }>> = [];
    const host = dom.window.document.getElementById('root')!;
    root = createRoot(host);

    async function paste(raw: string, index = 0, disabled = false): Promise<Event> {
      prices = { ...original };
      errors = [];
      changes = [];
      await act(async () => {
        root!.render(
          h(ProductEditorPrices, {
            values: { prices },
            disabled,
            change: patch => {
              changes.push(patch);
              if (patch.prices) prices = { ...patch.prices };
            },
            setError: message => {
              errors.push(message);
            },
          }),
        );
      });
      const event = new dom.window.Event('paste', { bubbles: true, cancelable: true });
      Object.defineProperty(event, 'clipboardData', { value: { getData: () => raw } });
      const target = dom.window.document.querySelectorAll('input')[index];
      assert.ok(target, `Expected price input at index ${index}`);
      await act(async () => {
        target.dispatchEvent(event);
      });
      return event;
    }

    for (const raw of ['11\nabc\n33', '11\n-1', '11\n1.234', '11\n1e3', '11\n10000000000000000', '11\n12,50', '11\n￥']) {
      assert.equal((await paste(raw)).defaultPrevented, true);
      assert.deepEqual(prices, original);
      assert.equal(changes.length, 0);
      assert.match(errors[0] ?? '', /非负金额/);
    }
    for (const raw of ['12,50', '¥']) {
      assert.equal((await paste(raw)).defaultPrevented, true);
      assert.deepEqual(prices, original);
      assert.equal(changes.length, 0);
      assert.match(errors[0] ?? '', /非负金额/);
    }
    await paste('¥1,280.50\t2,000');
    assert.equal(prices.purchase_price, '1280.50');
    assert.equal(prices.retail_price, '2000');
    assert.equal(changes.length, 1);
    await paste('1\n2\n3\n4\n5\n6\n7\n8\n9\n10');
    assert.deepEqual(prices, original);
    assert.match(errors[0] ?? '', /最多可粘贴 9 项/);
    await paste('11\t22\t33');
    assert.deepEqual(keys.slice(0, 3).map(k => prices[k]), ['11', '22', '33']);
    assert.equal(changes.length, 1);
    assert.equal(prices.minimum_price, '9');
    await paste('11\r\n\r\n');
    assert.equal(prices.purchase_price, '11');
    assert.equal(prices.retail_price, null);
    assert.equal(prices.wholesale5_price, '3');
    await paste('0\t99.99', 7);
    assert.equal(prices.wholesale10_price, '0');
    assert.equal(prices.minimum_price, '99.99');
    await paste('1\t2', 8);
    assert.deepEqual(prices, original);
    assert.match(errors[0] ?? '', /最多可粘贴 1 项/);
    assert.equal((await paste('123')).defaultPrevented, false);
    assert.equal(changes.length, 0);
    await paste('11\t22', 0, true);
    assert.equal(changes.length, 0);
  } finally {
    if (root) await act(async () => root!.unmount());
    dom.window.close();
    for (const [key, descriptor] of saved) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else delete (globalThis as Record<string, unknown>)[key];
    }
    await rm(temp, { recursive: true, force: true });
  }
});

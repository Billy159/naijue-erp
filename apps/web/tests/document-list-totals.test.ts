import assert from 'node:assert/strict';
import { mkdtemp, rm, symlink } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { pathToFileURL } from 'node:url';
import { build } from 'esbuild';
import { ReadContext } from '../src/loading/read-scope.ts';
import { ordinaryTransferTotalsResponse } from '../src/components/document-list-reader.ts';

const REPO_ROOT = process.cwd();

function installDomGlobals(domWindow: Record<string, unknown>) {
  const keys = [
    'window', 'document', 'Element', 'HTMLElement', 'SVGElement', 'Node',
    'HTMLInputElement', 'HTMLButtonElement', 'Event', 'MouseEvent', 'KeyboardEvent',
    'IS_REACT_ACT_ENVIRONMENT',
  ];
  const saved = new Map<string, PropertyDescriptor | undefined>();
  for (const key of keys) {
    saved.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
    const value = key === 'IS_REACT_ACT_ENVIRONMENT' ? true : domWindow[key];
    Object.defineProperty(globalThis, key, { configurable: true, value });
  }
  return () => {
    for (const [key, desc] of saved) {
      if (desc) Object.defineProperty(globalThis, key, desc);
      else Reflect.deleteProperty(globalThis, key);
    }
  };
}

test('ordinaryTransferTotalsResponse validates exact envelope and unsigned totalQuantity', () => {
  const rev = 'a'.repeat(64);
  const valid = ordinaryTransferTotalsResponse({
    profile: 'ORDINARY_DOCUMENT_TOTALS_V1',
    readRevision: rev,
    exactTotal: '15527',
    totals: { totalQuantity: '186420' },
  }, rev);
  assert.equal(valid.totals.totalQuantity, '186420');
  for (const bad of [
    { profile: 'ORDINARY_DOCUMENT_TOTALS_V1', readRevision: 'b'.repeat(64), exactTotal: '1', totals: { totalQuantity: '1' } },
    { profile: 'ORDINARY_DOCUMENT_TOTALS_V1', readRevision: rev, exactTotal: '1', totals: { totalQuantity: '-1' } },
    { profile: 'ORDINARY_DOCUMENT_TOTALS_V1', readRevision: rev, exactTotal: '1', totals: { totalQuantity: '1', extra: '0' } },
  ]) {
    assert.throws(() => ordinaryTransferTotalsResponse(bad, rev));
  }
});

test('global Pagination omits current-range copy and renders right-aligned plain-text summary for sales and transfers', async () => {
  const require = createRequire(import.meta.url);
  const { JSDOM } = require('jsdom') as { JSDOM: new (html: string, opts: { url: string }) => { window: Record<string, unknown> & { document: Document; close: () => void } } };
  const dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', { url: 'https://test.local/' });
  const restore = installDomGlobals(dom.window);
  const temp = await mkdtemp(path.join(tmpdir(), 'naijue-totals-dom-'));
  await symlink(path.join(REPO_ROOT, 'node_modules'), path.join(temp, 'node_modules'));
  try {
    const outfile = path.join(temp, 'entry.mjs');
    await build({
      stdin: {
        contents: `
          import type { ReactNode } from 'react';
          export { createElement, act } from 'react';
          export { createRoot } from 'react-dom/client';
          export { HttpQueryError } from './apps/web/src/transport/http-query.ts';
          export function Pagination(p: { hideTotal?: boolean; total: bigint | number; unit?: string; summary?: ReactNode }) {
            return (
              <div>
                {p.hideTotal ? null : <span>共 {String(p.total)} {p.unit ?? '款'}</span>}
                {p.summary != null ? <span className="iw-pagination-summary">{p.summary}</span> : null}
                <div className="actions" />
              </div>
            );
          }
          export {
            formatExactCount,
            formatExactMoney,
            renderSalesTotalsSummary,
            renderTransferTotalsSummary,
            useDocumentListTotals,
          } from './apps/web/src/components/document-list-totals.tsx';
        `,
        resolveDir: REPO_ROOT,
        sourcefile: 'totals-entry.tsx',
        loader: 'tsx',
      },
      outfile,
      bundle: true,
      platform: 'browser',
      format: 'esm',
      jsx: 'automatic',
      external: ['react', 'react-dom', 'react-dom/*'],
      banner: { js: "import { createRequire } from 'node:module'; const require = createRequire(import.meta.url);" },
      plugins: [{
        name: 'stub-select',
        setup(b) {
          b.onLoad({ filter: /ui\/source-control\.tsx$/ }, () => ({
            loader: 'tsx',
            contents: 'export const SourceControl = () => null;',
          }));
        },
      }],
      loader: { '.css': 'empty' },
      logLevel: 'warning',
    });

    const mod = await import(pathToFileURL(outfile).href);
    assert.equal(mod.formatExactCount('0'), '0');
    assert.equal(mod.formatExactCount('54820'), '54,820');
    assert.equal(mod.formatExactCount('-1200'), '-1,200');
    assert.equal(mod.formatExactCount('9007199254740993'), '9,007,199,254,740,993');
    assert.equal(mod.formatExactMoney('0'), '¥0.00');
    assert.equal(mod.formatExactMoney('1846231000'), '¥18,462,310.00');
    assert.equal(mod.formatExactMoney('-120000'), '-¥1,200.00');
    assert.equal(mod.formatExactMoney('-50'), '-¥0.50');

    const host = dom.window.document.getElementById('root')!;
    const root = mod.createRoot(host);

    const context = new ReadContext({
      accountId: '00000000-0000-4000-8000-000000000099',
      sessionRevision: '1',
      permissionRevision: '1',
      role: 'ADMIN',
    });
    const scope = context.createScope('totals-test');

    let calls = 0;
    let conflictRetries = 0;
    let mode: 'normal' | 'mixed' | 'unknown' | 'conflict' | 'error' = 'normal';
    const readSalesTotals = async () => {
      calls++;
      if (mode === 'conflict') throw new mod.HttpQueryError('conflict', 'CONFLICT', 409);
      if (mode === 'error') throw new mod.HttpQueryError('network', 'NETWORK_ERROR', null);
      if (mode === 'mixed') {
        return {
          exactTotal: '38',
          totals: { quantity: '61', incomingQuantity: '4', outgoingQuantity: '65', grossAmount: '2489000', orderDiscount: '0', netDue: '2489000' },
        };
      }
      if (mode === 'unknown') {
        return {
          exactTotal: '120',
          totals: { quantity: null, incomingQuantity: null, outgoingQuantity: null, grossAmount: '3540000', orderDiscount: '0', netDue: '3540000' },
        };
      }
      return {
        exactTotal: '29546',
        totals: { quantity: '54820', incomingQuantity: '0', outgoingQuantity: '54820', grossAmount: '1846231000', orderDiscount: '0', netDue: '1846231000' },
      };
    };

    function Harness(props: {
      busy?: boolean;
      filter: { tag: string };
      exactTotal: string;
      readRevision: string;
      page: number;
      listSequence: number;
    }) {
      const isBusy = !!props.busy;
      const totals = mod.useDocumentListTotals({
        scope,
        busy: isBusy,
        filter: props.filter,
        exactTotal: props.exactTotal,
        readRevision: props.readRevision,
        listSequence: props.listSequence,
        zeroTotals: { quantity: '0', incomingQuantity: '0', outgoingQuantity: '0', grossAmount: '0', orderDiscount: '0', netDue: '0' },
        readTotals: readSalesTotals,
        onAccessFailure: () => {},
        onConflictRetry: () => { conflictRetries++; },
      });
      return mod.createElement(mod.Pagination, {
        documentNavigation: true,
        unit: '张',
        pageSizes: [20, 50, 100, 200],
        page: props.page,
        size: 20,
        total: BigInt(props.exactTotal),
        busy: isBusy,
        summary: mod.renderSalesTotalsSummary(totals.state, totals.retry, isBusy),
        change: () => {},
      });
    }

    const revPage1 = '02' + '00000000000001' + '14' + 'a'.repeat(32) + '11111111111111';
    const revPage2SameSnap = '02' + '00000000000002' + '14' + 'b'.repeat(32) + '11111111111111';
    const revMixed = '02' + '00000000000001' + '14' + 'c'.repeat(32) + '22222222222222';
    const revUnknown = '02' + '00000000000001' + '14' + 'd'.repeat(32) + '33333333333333';
    const revConflict = '02' + '00000000000001' + '14' + 'e'.repeat(32) + '44444444444444';

    // 1. Normal sales totals + no "当前第"
    await mod.act(async () => {
      root.render(mod.createElement(Harness, { filter: { tag: 'all' }, exactTotal: '29546', readRevision: revPage1, page: 1, listSequence: 1 }));
    });
    assert.equal(calls, 1);
    assert.ok(!host.textContent!.includes('当前第'));
    assert.ok(host.textContent!.includes('共 29546 张'));
    const summaryEl = host.querySelector('.iw-pagination-summary');
    assert.ok(summaryEl);
    assert.equal(summaryEl.textContent, '合计：数量 54,820 件，金额 ¥18,462,310.00');
    // Summary sits directly before pagination actions
    assert.equal(summaryEl.nextElementSibling?.classList.contains('actions'), true);

    // 2. Page flip with identical filter + snapshot reuses cached totals (no extra request)
    await mod.act(async () => {
      root.render(mod.createElement(Harness, { filter: { tag: 'all' }, exactTotal: '29546', readRevision: revPage2SameSnap, page: 2, listSequence: 2 }));
    });
    assert.equal(calls, 1);
    assert.equal(host.querySelector('.iw-pagination-summary')?.textContent, '合计：数量 54,820 件，金额 ¥18,462,310.00');

    // 3. Mixed return/exchange renders net quantity cleanly without breakdown parenthetical
    mode = 'mixed';
    await mod.act(async () => {
      root.render(mod.createElement(Harness, { filter: { tag: 'mixed' }, exactTotal: '38', readRevision: revMixed, page: 1, listSequence: 3 }));
    });
    assert.equal(calls, 2);
    assert.equal(host.querySelector('.iw-pagination-summary')?.textContent, '合计：数量 61 件，金额 ¥24,890.00');
    assert.equal(host.querySelectorAll('.iw-pagination-summary strong').length, 0);

    // 4. Zero results immediately renders zero totals with no extra request
    await mod.act(async () => {
      root.render(mod.createElement(Harness, { filter: { tag: 'empty' }, exactTotal: '0', readRevision: revMixed, page: 1, listSequence: 4 }));
    });
    assert.equal(calls, 2);
    assert.ok(!host.textContent!.includes('当前第'));
    assert.ok(host.textContent!.includes('共 0 张'));
    assert.equal(host.querySelector('.iw-pagination-summary')?.textContent, '合计：数量 0 件，金额 ¥0.00');

    // 5. Unknown historical gift quantity shows em-dash for quantity and exact money
    mode = 'unknown';
    await mod.act(async () => {
      root.render(mod.createElement(Harness, { filter: { tag: 'unknown' }, exactTotal: '120', readRevision: revUnknown, page: 1, listSequence: 5 }));
    });
    assert.equal(host.querySelector('.iw-pagination-summary')?.textContent, '合计：数量 —，金额 ¥35,400.00');

    // 6. 409 conflict retry is blocked while a new list query is busy, and fires once idle
    mode = 'conflict';
    await mod.act(async () => {
      root.render(mod.createElement(Harness, { busy: true, filter: { tag: 'conflict' }, exactTotal: '10', readRevision: revConflict, page: 1, listSequence: 6 }));
    });
    assert.ok(host.querySelector('.iw-pagination-summary')?.textContent?.includes('合计读取失败'));
    const busyRetryBtn = host.querySelector('.tc-totals-retry') as HTMLButtonElement;
    assert.ok(busyRetryBtn);
    assert.equal(busyRetryBtn.disabled, true);
    await mod.act(async () => { busyRetryBtn.click(); });
    assert.equal(conflictRetries, 0);

    await mod.act(async () => {
      root.render(mod.createElement(Harness, { busy: false, filter: { tag: 'conflict' }, exactTotal: '10', readRevision: revConflict, page: 1, listSequence: 6 }));
    });
    const retryBtn = host.querySelector('.tc-totals-retry') as HTMLButtonElement;
    assert.ok(retryBtn);
    assert.equal(retryBtn.disabled, false);
    await mod.act(async () => { retryBtn.click(); });
    assert.equal(conflictRetries, 1);

    // 7. Transfer summary renders quantity-only copy and omits "当前第"
    await mod.act(async () => {
      root.render(mod.createElement(mod.Pagination, {
        documentNavigation: true,
        unit: '张',
        pageSizes: [20, 50, 100, 200],
        page: 1,
        size: 20,
        total: 15527n,
        summary: mod.renderTransferTotalsSummary({ phase: 'ready', totals: { totalQuantity: '186420' } }, () => {}),
        change: () => {},
      }));
    });
    assert.ok(!host.textContent!.includes('当前第'));
    assert.ok(host.textContent!.includes('共 15527 张'));
    assert.equal(host.querySelector('.iw-pagination-summary')?.textContent, '合计：186,420 件');

    // 8. Inventory pagination hides "共 N 款" when hideTotal is set and renders total summary
    await mod.act(async () => {
      root.render(mod.createElement(mod.Pagination, {
        hideTotal: true,
        page: 1,
        size: 100,
        total: 2276,
        summary: '合计：80,643 件',
        change: () => {},
      }));
    });
    assert.ok(!host.textContent!.includes('共 2276 款'));
    assert.equal(host.querySelector('.iw-pagination-summary')?.textContent, '合计：80,643 件');

    await mod.act(async () => { root.unmount(); });
    scope.dispose();
  } finally {
    await rm(temp, { recursive: true, force: true });
    restore();
    dom.window.close();
  }
});

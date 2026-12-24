import assert from 'node:assert/strict';
import { mkdtemp, rm, symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { pathToFileURL } from 'node:url';
import { build } from 'esbuild';
import { createRequire } from 'node:module';

const { JSDOM } = createRequire(import.meta.url)('jsdom') as { JSDOM: { fragment(html: string): DocumentFragment } };

test('V2 document lists render approver before update time and actions', async t => {
  const temp = await mkdtemp(path.join(tmpdir(), 'list-approver-'));
  try {
    const outfile = path.join(temp, 'lists.mjs');
    await symlink(path.resolve('node_modules'), path.join(temp, 'node_modules'));
    await build({
      stdin: { resolveDir: path.resolve('apps/web/src/v2'), loader: 'tsx', contents: `
        import { renderToStaticMarkup } from 'react-dom/server';
        import { SalesListV2 } from './pages/sales/SalesListV2.tsx';
        import { TransferListV2 } from './pages/transfer/TransferListV2.tsx';
        import { PurchaseListV2 } from './pages/purchase/PurchaseListV2.tsx';
        const scope = { identity: {}, signal: new AbortController().signal };
        const session = { scope, list: { getSnapshot: () => ({ phase: 'idle' }) } };
        export function render(name) {
          const List = { SalesListV2, TransferListV2, PurchaseListV2 }[name];
          return renderToStaticMarkup(<List session={session} scope={scope} http={{}} client={{}} />);
        }
      ` },
      outfile, bundle: true, format: 'esm', platform: 'node', packages: 'external', jsx: 'automatic',
      loader: { '.css': 'empty' },
      // Supply rows at the table boundary so server rendering needs no network effects.
      plugins: [{ name: 'list-fixtures', setup(builder) {
        builder.onResolve({ filter: /^\.\.\/\.\.\/ui\/index\.ts$/ }, args =>
          args.importer.endsWith('ListV2.tsx') ? { path: 'list-ui', namespace: 'fixture' } : undefined);
        builder.onLoad({ filter: /.*/, namespace: 'fixture' }, () => ({
          resolveDir: path.resolve('apps/web/src/v2'), loader: 'tsx', contents: `
            export * from './ui/index.ts';
            import { UiDataTable as Table } from './ui/index.ts';
            export function UiDataTable(props) {
              const row = {
                dataset: 'LIVE', number: 'XS-2026-12-00123', businessDate: '2026-12-24', updatedAt: '2026-12-24T02:00:00Z',
                businessType: props.className === 'pu-list-table' ? 'PURCHASE' : 'SALE',
                responsibleName: '王小明', salespersonName: '李小明', hallName: '金华之心营业厅', customerName: '普通零售客户',
                fromWarehouseName: '金华之心一号仓库', toWarehouseName: '杭州城西二号仓库', supplierName: '测试服饰有限公司',
                quantity: '12', incomingQuantity: '12', returnQuantity: '0', outgoingQuantity: '12', totalQuantity: '12',
                netDue: '1234567', totalAmount: '1234567',
                categorySummary: { basis: 'CURRENT', items: ['休闲西服', '夹克', '衬衫'].map(categoryName => ({ categoryName, value: '4' })) },
              };
              const rows = [{ ...row, id: '1', status: 'APPROVED', approvedByName: '陈审核' },
                { ...row, id: '2', status: 'DRAFT', approvedByName: null }];
              return <Table {...props} rows={rows} rowKey={r => r.id} />;
            }
          `,
        }));
      } }],
    });
    const { render } = await import(pathToFileURL(outfile).href);
    for (const name of ['SalesListV2', 'TransferListV2', 'PurchaseListV2']) {
      await t.test(name, () => {
        const table = JSDOM.fragment(render(name)).querySelector('table')!;
        assert.deepEqual(Array.from(table.querySelectorAll('th')).slice(-3).map(th => th.textContent), ['审核人', '最后更新', '操作']);
        assert.deepEqual(Array.from(table.querySelectorAll('tbody td:nth-last-child(3)')).map(td => [td.textContent, td.getAttribute('title')]),
          [['陈审核', '陈审核'], ['—', '']]);
      });
    }
  } finally {
    await rm(temp, { recursive: true, force: true });
  }
});

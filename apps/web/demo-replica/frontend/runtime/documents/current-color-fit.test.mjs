import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { build } from 'esbuild';
import { JSDOM } from 'jsdom';

test('actual sales and transfer pickers resolve A only for the selected color', async () => {
  const here = path.dirname(fileURLToPath(import.meta.url));
  const temp = await mkdtemp(path.join(here, '.color-fit-'));
  const dom = new JSDOM('<div id="root"></div>', { url: 'https://synthetic-fits.invalid', pretendToBeVisual: true });
  for (const key of ['window','document','HTMLElement','HTMLInputElement','HTMLButtonElement','Node','Event','MouseEvent','KeyboardEvent','Element','SVGElement','MutationObserver','ShadowRoot','getComputedStyle','requestAnimationFrame','cancelAnimationFrame','navigator']) {
    Object.defineProperty(globalThis, key, { configurable: true, value: dom.window[key] });
  }
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  globalThis.innerWidth = 1440;
  globalThis.innerHeight = 900;
  dom.window.matchMedia = media => ({ matches: false, media, addListener(){}, removeListener(){}, addEventListener(){}, removeEventListener(){} });
  HTMLElement.prototype.scrollTo = function() {};
  const { act, createElement } = await import('react');
  const { createRoot } = await import('react-dom/client');
  const host = document.getElementById('root');
  let root;
  const settle = () => act(async () => { await new Promise(r => setTimeout(r, 60)); });
  try {
    const outfile = path.join(temp, 'editor.mjs');
    await build({
      stdin: { contents: `
        export {SalesProposalForm} from './proposal-form.tsx';
        export {TransferProposalForm} from './transfer-proposal-form.tsx';
        export {SalesProposalSession} from '../../../../src/current-form/sales-proposal.ts';
        export {TransferProposalSession} from '../../../../src/current-form/transfer-proposal.ts';
        export {ReadContext} from '../../../../src/loading/read-scope.ts';`, resolveDir: here, loader: 'tsx' },
      outfile, bundle: true, platform: 'node', format: 'esm', jsx: 'automatic',
      external: ['react', 'react-dom', 'react-dom/*'],
      banner: { js: "import { createRequire } from 'node:module'; const require=createRequire(import.meta.url);" },
      plugins: [{ name: 'css', setup(b) {
        b.onResolve({ filter: /\.css(?:\?inline)?$/ }, a => ({ path: a.path, namespace: 'css' }));
        b.onLoad({ filter: /.*/, namespace: 'css' }, () => ({ loader: 'js', contents: 'export default "";' }));
      } }],
    });
    const api = await import(pathToFileURL(outfile).href);
    const id = n => '00000000-0000-4000-8000-' + String(n).padStart(12, '0');
    const product = { id:id(1), code:'SYN', name:'Synthetic', sizeGroupId:id(2), retailPrice:null, minimumPriceAvailability:'UNAVAILABLE' };
    const group = { id:product.sizeGroupId, name:'SYN group', sizes:[{ id:id(3), name:'165/S', displayOrder:1 }] };
    const hall = { id:id(4), name:'SYN hall', code:null, hallId:id(4), hallName:null, paymentMethodId:null, paymentMethodName:null };
    const sku = (n, color, colorName, fit, fitName) => ({ id:id(n), skuCode:'SKU-' + n, productId:product.id, productCode:product.code, productName:product.name, colorId:id(color), colorName, fitId:id(fit), fitName, sizeId:id(3), sizeName:'165/S', sizeGroupId:group.id, barcodeAvailability:'UNAVAILABLE' });
    const rows = [sku(10,20,'黑色',30,'黑色标准 5'), sku(11,21,'藏青',31,'藏青标准 5'), sku(12,22,'灰色',32,'B版'), sku(13,23,'白色',30,'黑色标准 5'), sku(14,23,'白色',31,'藏青标准 5')];
    const page = items => ({ page:1, pageSize:20, exactTotal:BigInt(items.length), items });
    const reader = {
      readProducts:async () => page([product]), readProductSkus:async () => page(rows),
      readTransferWarehouses:async () => page([]), readSalesReferences:async () => page([hall]),
      readSizeGroups:async q => ({ page:q.page, pageSize:q.pageSize, total:1, items:[group] }),
      readFits:async q => {
        assert.equal(q.search, '5');
        const items = [30,31].map(n => ({ id:id(n), name:'A版', code:'5', enabled:true, version:1 }));
        return { page:q.page, pageSize:q.pageSize, total:items.length, items };
      },
    };
    for (const isSales of [true, false]) {
      const context = new api.ReadContext({ accountId:id(99), sessionRevision:'test', permissionRevision:'test' });
      const scope = context.createScope('color-fit');
      const session = new (isSales ? api.SalesProposalSession : api.TransferProposalSession)(scope, reader);
      try {
        let key;
        if (isSales) {
          await session.openPicker('hall'); assert.ok(await session.select(hall.id));
          key = session.getSnapshot().entries.OUT[0].key;
          await session.openEntryPicker('OUT', 'product', key);
          assert.ok(await session.select(product.id));
        } else {
          await session.openPicker('PRODUCT');
          assert.ok(await session.selectPendingProduct(product.id));
        }
        root = createRoot(host);
        await act(async () => root.render(createElement(isSales ? api.SalesProposalForm : api.TransferProposalForm, {
          session, scope, productReader:{}, denied(){ assert.fail('unexpected denied'); }, busy:false, actions:null,
        })));
        await settle();
        const prefix = isSales ? `tr[data-entry-row="${key}"] ` : '';
        const control = kind => {
          const label = kind === 'fit' ? '版型' : '颜色';
          return host.querySelector(prefix + 'button[aria-label="' + (isSales ? '' : '选择') + label + '"]')
            ?? (isSales ? host.querySelector(prefix + 'button[aria-label="修改' + label + ' ' + product.code + '"]') : null);
        };
        const open = async kind => { const button = control(kind); assert.ok(button); await act(async () => button.click()); await settle(); };
        const option = label => [...document.querySelectorAll('[role=option]')].find(node => (node.firstElementChild?.textContent ?? node.textContent).trim() === label);
        const pick = async (kind,label) => { await open(kind); const node = option(label); assert.ok(node, label); await act(async () => node.click()); await settle(); };
        if (isSales) {
          assert.equal(control('fit').querySelector('.mx-spec-edit-value').textContent, '');
          assert.equal(session.getSnapshot().entries.OUT.find(row=>row.key===key).fit,null);
        } else assert.equal(control('fit').textContent.trim(), '版型');
        for (const [color, fit] of [['黑色','黑色标准 5'],['藏青','藏青标准 5'],['灰色','版型'],['白色','版型'],['黑色','黑色标准 5']]) {
          await pick('color', color);
          assert.equal(control('fit').textContent.trim(), fit);
          assert.equal(session.getSnapshot().draft.lines.length, 0, 'default did not create a document line');
        }
        await pick('fit','黑色标准 5');
        await open('color');
        assert.ok(option('黑色'));
        assert.equal(option('藏青'), undefined, 'explicitly choosing the displayed A now filters colors');
      } finally {
        await act(async () => { root?.unmount(); root = undefined; session.dispose(); });
        context.clear();
      }
    }
  } finally {
    if (root) await act(async () => root.unmount());
    dom.window.close();
    await rm(temp, { recursive:true, force:true });
  }
});

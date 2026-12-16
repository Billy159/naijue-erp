import assert from 'node:assert/strict';
import fs from 'node:fs';
import { mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { pathToFileURL } from 'node:url';
import { build } from 'esbuild';
import { canAccessRoute } from '../src/v2/app/route-registry-core.ts';
import {
  buildDetailMatrixSections,
  buildEditorMatrixSections,
  buildOrderedStoreChoices,
  canonicalLineSig,
  classifyDispatchHint,
  countOverStockSizes,
  formatBufferCountdown,
  formatStockSummaryAttributes,
  loadMobilePendingCreate,
  mergeColorRow,
  mobilePendingTokenScope,
  removeMobilePendingCreate,
  resolveReplenishCapabilities,
  saveMobilePendingCreate,
  shouldClearMobilePendingSubmit,
} from '../src/v2/pages/replenish/model.ts';
import { buildQrSvgMarkup, encodeQrMatrix } from '../src/v2/pages/replenish/qr-code.ts';
import { ReplenishmentHttpError } from '../src/replenishment/http-client.ts';

test('resolveReplenishCapabilities handles single-role, multi-role union, FINANCE deny, and missing salesperson hall', () => {
  assert.deepEqual(
    resolveReplenishCapabilities({ role: 'ADMIN', roles: ['ADMIN'], hallId: null }),
    { operationalRole: 'ADMIN', canAccess: true, isSalesperson: false, canManage: true, missingSalesHall: false },
  );
  assert.deepEqual(
    resolveReplenishCapabilities({ role: 'WAREHOUSE', roles: ['WAREHOUSE'], hallId: null }),
    { operationalRole: 'WAREHOUSE', canAccess: true, isSalesperson: false, canManage: true, missingSalesHall: false },
  );
  // Multi-role: WAREHOUSE + SALESPERSON -> WAREHOUSE capabilities
  assert.deepEqual(
    resolveReplenishCapabilities({ role: 'SALESPERSON', roles: ['SALESPERSON', 'WAREHOUSE'], hallId: 'h1' }),
    { operationalRole: 'WAREHOUSE', canAccess: true, isSalesperson: false, canManage: true, missingSalesHall: false },
  );
  // Multi-role: FINANCE + SALESPERSON -> SALESPERSON capabilities
  assert.deepEqual(
    resolveReplenishCapabilities({ role: 'FINANCE', roles: ['FINANCE', 'SALESPERSON'], hallId: 'h1' }),
    { operationalRole: 'SALESPERSON', canAccess: true, isSalesperson: true, canManage: false, missingSalesHall: false },
  );
  // Pure SALESPERSON missing hallId
  assert.deepEqual(
    resolveReplenishCapabilities({ role: 'SALESPERSON', roles: ['SALESPERSON'], hallId: null }),
    { operationalRole: 'SALESPERSON', canAccess: true, isSalesperson: true, canManage: false, missingSalesHall: true },
  );
  // Pure FINANCE denied
  assert.deepEqual(
    resolveReplenishCapabilities({ role: 'FINANCE', roles: ['FINANCE'], hallId: null }),
    { operationalRole: 'FINANCE', canAccess: false, isSalesperson: false, canManage: false, missingSalesHall: false },
  );

  // Aligns with V2 route registry canAccessRoute('replenish', ...)
  assert.equal(canAccessRoute('replenish', { role: 'FINANCE', roles: ['FINANCE'] }), false);
  assert.equal(canAccessRoute('replenish', { role: 'FINANCE', roles: ['FINANCE', 'SALESPERSON'] }), true);
  assert.equal(canAccessRoute('replenish', { role: 'SALESPERSON', roles: ['SALESPERSON'] }), true);
  assert.equal(canAccessRoute('replenish', { role: 'WAREHOUSE', roles: ['WAREHOUSE'] }), true);
  assert.equal(canAccessRoute('replenish', { role: 'ADMIN', roles: ['ADMIN'] }), true);
});

test('buildOrderedStoreChoices pins current hall first and sorts Zhejiang -> Hangzhou ahead of other provinces', () => {
  const choices = buildOrderedStoreChoices(
    [
      { hallId: 'h-sh', hallName: '上海南京路店', defaultWarehouseId: null },
      { hallId: 'h-nb', hallName: '宁波天一店', defaultWarehouseId: null },
      { hallId: 'h-hz', hallName: '杭州西湖店', defaultWarehouseId: null },
      { hallId: 'h-hf', hallName: '合肥万象店', defaultWarehouseId: null },
    ],
    'h-nb',
  );
  assert.deepEqual(choices.map(c => c.value), ['h-nb', 'h-hz', 'h-hf', 'h-sh']);
  assert.equal(choices[0]?.badge, '我的营业厅');
  assert.equal(choices[1]?.meta, '杭州');
});

test('classifyDispatchHint distinguishes press-stock, hot out-of-stock, and normal sales hints', () => {
  const press = classifyDispatchHint({
    productId: 'p1', storeSold: 0, storeStock: 14, storeAvgPrice: null, allAvgPrice: null, lastShipDate: '2026-10-01', daysSinceShip: 45,
  });
  assert.equal(press.kind, 'press');
  assert.equal(press.badge, '压货预警');
  assert.ok(press.text.includes('14'));

  const out = classifyDispatchHint({
    productId: 'p2', storeSold: 12, storeStock: 0, storeHasPosSku: false, storeAvgPrice: 299, allAvgPrice: 280, lastShipDate: null, daysSinceShip: null,
  });
  assert.equal(out.kind, 'out');
  assert.equal(out.badge, '热销断货');
  assert.ok(out.text.includes('¥299'));

  const normal = classifyDispatchHint({
    productId: 'p3', storeSold: 5, storeStock: 4, storeAvgPrice: 199.5, allAvgPrice: 200, lastShipDate: null, daysSinceShip: null,
  });
  assert.equal(normal.kind, 'normal');
  assert.ok(normal.text.includes('现存 4 件'));
});

test('formatBufferCountdown, stock summary attributes, and editor matrix helpers compute stock warnings accurately', () => {
  const active = formatBufferCountdown('2026-12-15T04:10:00.000Z', Date.parse('2026-12-15T04:01:30.000Z'));
  assert.equal(active.active, true);
  assert.equal(active.shortText, '8:30');
  const expired = formatBufferCountdown('2026-12-15T04:00:00.000Z', Date.parse('2026-12-15T04:01:30.000Z'));
  assert.equal(expired.active, false);

  const pr = {
    productId: 'p1',
    productCode: '732YR5588375',
    productName: '羽绒服',
    categoryName: '外套',
    totalStock: '5',
    colors: [{
      colorName: '黑色',
      fitName: '常规',
      sizes: [
        { skuId: 's1', sizeName: '170/M', displayOrder: 1, stock: '2' },
        { skuId: 's2', sizeName: '175/L', displayOrder: 2, stock: '3' },
      ],
    }],
  };
  const stockAttrs = formatStockSummaryAttributes(pr);
  assert.equal(stockAttrs['多立方总仓'], '5 件');
  assert.ok(stockAttrs['黑色/常规']?.includes('170/M:2'));

  const merged = mergeColorRow([], {}, pr, pr.colors[0]!, { s1: 4, s2: 2 });
  assert.equal(merged.overflow, false);
  assert.equal(merged.staleSpec, false);
  assert.equal(countOverStockSizes(merged.rows, merged.qtyBySku), 1);

  const { sections } = buildEditorMatrixSections(merged.rows, merged.qtyBySku);
  assert.equal(sections.length, 1);
  assert.equal(sections[0]?.rows[0]?.sizeMeta?.['170/M']?.hint, '余2');
  assert.equal(sections[0]?.rows[0]?.sizeMeta?.['170/M']?.warning, true);
  assert.equal(sections[0]?.rows[0]?.sizeMeta?.['175/L']?.warning, false);

  // Detail matrix preserves multi-SKU same-size display (e.g. 1+2) and expands full sizeGroupSizes columns
  const detailSecs = buildDetailMatrixSections([
    { id: 'l1', lineNo: 1, skuId: 'sku-a', productId: 'p1', quantity: 1, productCode: 'C1', productName: '外套', categoryName: '外套', colorName: '黑', fitName: null, sizeName: '170/M', sizeGroupSizes: ['160/XS', '165/S', '170/M', '175/L', '180/XL'] },
    { id: 'l2', lineNo: 2, skuId: 'sku-b', productId: 'p1', quantity: 2, productCode: 'C1', productName: '外套', categoryName: '外套', colorName: '黑', fitName: null, sizeName: '170/M', sizeGroupSizes: ['160/XS', '165/S', '170/M', '175/L', '180/XL'] },
  ]);
  assert.deepEqual(detailSecs[0]?.sizes.map(s => s.name), ['160/XS', '165/S', '170/M', '175/L', '180/XL']);
  assert.equal(detailSecs[0]?.rows[0]?.quantities['170/M'], '3');
  assert.equal(detailSecs[0]?.rows[0]?.quantityDisplay?.['170/M'], '1+2');

  // Canonical line signature is order-insensitive and case-insensitive
  assert.equal(
    canonicalLineSig([{ skuId: 'B', quantity: 2 }, { skuId: 'a', quantity: 1 }]),
    canonicalLineSig([{ skuId: 'A', quantity: 1 }, { skuId: 'b', quantity: 2 }]),
  );
});

test('offline QR code generator produces valid ISO-18004 matrix and SVG without external URLs', () => {
  const url = 'https://erp.example.com/m/replenish/abcdef1234567890abcdef1234567890';
  const qr = encodeQrMatrix(url);
  assert.ok(qr.version >= 2 && qr.version <= 10);
  assert.equal(qr.size, qr.version * 4 + 17);
  assert.equal(qr.modules.length, qr.size * qr.size);
  assert.equal(qr.modules[0], 1);
  assert.equal(qr.modules[(qr.size - 8) * qr.size + 8], 1);

  const svg = buildQrSvgMarkup(url);
  assert.ok(svg.startsWith('<svg '));
  assert.ok(svg.includes('<path d="M'));
  assert.ok(!svg.includes('erp.example.com') && !svg.includes('qrserver'));

  const longUrl = 'https://erp.example.com/m/replenish/' + 'a'.repeat(85);
  const qr7 = encodeQrMatrix(longUrl);
  assert.ok(qr7.version >= 7, `expected version >= 7, got ${qr7.version}`);
  const at7 = (r: number, c: number) => qr7.modules[r * qr7.size + c];
  const mid = qr7.version === 7 ? 22 : qr7.version === 8 ? 24 : qr7.version === 9 ? 26 : 28;
  assert.equal(at7(6, mid), 1, 'alignment center at (6, mid) must be dark');
  assert.equal(at7(5, mid), 0, 'alignment inner ring at (5, mid) must be light');
  assert.equal(at7(4, mid), 1, 'alignment outer border at (4, mid) must be dark');
  assert.equal(at7(mid, 6), 1, 'alignment center at (mid, 6) must be dark');
  assert.equal(at7(mid, 5), 0, 'alignment inner ring at (mid, 5) must be light');
  assert.equal(at7(mid, 4), 1, 'alignment outer border at (mid, 4) must be dark');
});

test('UiSizeMatrix optional sizeMeta, renderProductExtra, and quantityDisplay render cleanly without affecting default callers', async () => {
  const temp = await mkdtemp(path.join(tmpdir(), 'naijue-replenish-mx-'));
  try {
    const entry = path.join(temp, 'probe.tsx');
    const outfile = path.join(temp, 'probe.mjs');
    const source = `
      import React from 'react';
      import { renderToStaticMarkup } from 'react-dom/server';
      import { UiSizeMatrix } from ${JSON.stringify(path.join(process.cwd(), 'apps/web/src/v2/ui/SizeMatrix.tsx'))};
      const sizes = [{ id: '170/M', name: '170/M' }];
      export function renderEditWithStock() {
        return renderToStaticMarkup(
          <UiSizeMatrix
            editable
            sections={[{
              sizeGroupId: 'tops', sizeGroupName: '常规尺码', sizes,
              rows: [{
                key: 'r1', productId: 'p1', productCode: 'C1', productName: '羽绒服', color: '黑', fit: '标准',
                quantities: { '170/M': '5' },
                sizeMeta: { '170/M': { hint: '余2', warning: true } },
              }],
            }]}
          />,
        );
      }
      export function renderReadWithHintAndMultiSku() {
        return renderToStaticMarkup(
          <UiSizeMatrix
            editable={false}
            renderProductExtra={() => <div data-probe="hint">压货预警</div>}
            sections={[{
              sizeGroupId: 'tops', sizeGroupName: '常规尺码', sizes,
              rows: [{
                key: 'r1', productId: 'p1', productCode: 'C1', productName: '羽绒服', color: '黑', fit: '标准',
                quantities: { '170/M': '3' },
                quantityDisplay: { '170/M': '1+2' },
              }],
            }]}
          />,
        );
      }
    `;
    await symlink(path.join(process.cwd(), 'node_modules'), path.join(temp, 'node_modules'));
    await writeFile(entry, source, 'utf8');
    await build({
      entryPoints: [entry],
      outfile,
      bundle: true,
      format: 'esm',
      platform: 'node',
      packages: 'external',
      jsx: 'automatic',
      logLevel: 'silent',
    });
    const probe = (await import(pathToFileURL(outfile).href)) as {
      renderEditWithStock: () => string;
      renderReadWithHintAndMultiSku: () => string;
    };
    const editHtml = probe.renderEditWithStock();
    assert.ok(editHtml.includes('has-size-meta'));
    assert.ok(editHtml.includes('nj-mx-size-hint is-warning'));
    assert.ok(editHtml.includes('余2'));
    assert.ok(editHtml.includes('is-warning'));

    const readHtml = probe.renderReadWithHintAndMultiSku();
    assert.ok(readHtml.includes('has-product-extra'));
    assert.ok(readHtml.includes('压货预警'));
    assert.ok(readHtml.includes('>1+2<'));
    assert.ok(readHtml.includes('>3<'));
  } finally {
    await rm(temp, { recursive: true, force: true });
  }
});

test('source guardrails: route registry, brand name, V2 desktop/transfer alignment, and V2 mobile controls', () => {
  const root = process.cwd();
  const registrySrc = fs.readFileSync(path.join(root, 'apps/web/src/v2/app/registry.ts'), 'utf8');
  assert.ok(registrySrc.includes("key: 'replenish'"), 'registry.ts must register replenish');

  const hostSrc = fs.readFileSync(path.join(root, 'apps/api/src/production-application-host.ts'), 'utf8');
  assert.ok(hostSrc.includes('pathname.startsWith("/m/replenish/") ? (assets.has("v2.html") ? "v2.html" : entry)'), 'server must serve v2.html for /m/replenish/ routes');

  const bootSrc = fs.readFileSync(path.join(root, 'apps/web/src/v2/bootstrap.tsx'), 'utf8');
  assert.ok(bootSrc.includes("location.pathname.startsWith('/m/replenish/')") && bootSrc.includes('ReplenishMobileV2'), 'v2 bootstrap must mount ReplenishMobileV2 for /m/replenish/');

  const mobileSrc = fs.readFileSync(path.join(root, 'apps/web/src/v2/pages/replenish/ReplenishMobileV2.tsx'), 'utf8');
  const mobileCssSrc = fs.readFileSync(path.join(root, 'apps/web/src/v2/pages/replenish/replenish-mobile.css'), 'utf8');
  assert.ok(!/window\.prompt\s*\(/.test(mobileSrc), 'mobile must not call native window.prompt');
  assert.ok(!/window\.confirm\s*\(/.test(mobileSrc), 'mobile must not call native window.confirm');
  assert.ok(!mobileSrc.includes('奈爵'), 'mobile UI copy must use 杰威亚补货表 without 奈爵');
  assert.ok(mobileSrc.includes('杰威亚补货表'), 'mobile must display 杰威亚补货表');
  assert.ok(mobileSrc.includes('decodeBarcodeFromRgba'), 'mobile must wire built-in WeChat barcode decoder');
  assert.ok(mobileCssSrc.includes('env(safe-area-inset-bottom'), 'mobile must adapt bottom safe area');
  assert.ok(mobileSrc.includes('client.getOrderDetail'), 'mobile progress must support viewing order detail lines');
  assert.ok(mobileSrc.includes('naijue.replenish.public.hallId') && mobileSrc.includes('nj_replenish_pub_hall') && mobileSrc.includes('readMobilePref'), 'mobile must preserve localStorage keys with 1-year cookie dual backup');
  assert.ok(mobileSrc.includes('id="mrp-store-select"') && mobileSrc.includes('id="mrp-staff-select"') && mobileSrc.includes('营业员（选填）'), 'mobile must use native <select> pickers for 门店 and store-linked 营业员（选填）');
  assert.ok(!mobileSrc.includes('mrp-native-select-caret'), 'mobile native <select> must not overlay a duplicate custom caret');
  assert.ok(mobileSrc.includes('q > 0 && sz.stock !== null && BigInt(q) > BigInt(sz.stock)'), 'mobile overstock check must ignore zero-quantity negative-stock sizes');
  assert.ok(mobileSrc.includes('staffNames') && mobileSrc.includes('handleHallChange'), 'mobile 营业员 picker must link to selected store staffNames');
  assert.ok(!mobileSrc.includes('修改补货件数') && !mobileSrc.includes('qtyEdit'), 'mobile must remove quantity edit modal in favor of pure tap +/-');
  assert.ok(mobileSrc.includes('searchCacheRef') && mobileSrc.includes('AbortController') && !mobileSrc.includes('prefixHandledComplete'), 'mobile search must use optimistic prefix cache and AbortController without suppressing exact barcode lookup');
  for (const v2Comp of ['<UiFilterInput', '<UiButton', '<UiModal', '<UiAlertBar', '<UiStatusTag', '<Input.TextArea', '<Tabs', 'Message.success']) {
    assert.ok(mobileSrc.includes(v2Comp), `mobile must use V2/Arco control ${v2Comp}`);
  }
  const pgStoreSrc = fs.readFileSync(path.join(root, 'adapters/postgres/src/replenishment-store.ts'), 'utf8');
  assert.ok(pgStoreSrc.includes('fast_zero_scope') && pgStoreSrc.includes('barcode_hits'), 'Postgres searchProductStock must use indexed barcode_hits and fast_zero_scope CTEs');
  assert.ok(!mobileSrc.includes('mrp-toast') && !mobileSrc.includes('mrp-cart-table') && !mobileSrc.includes('mrp-scan-upload'), 'mobile must not keep hand-written toast bar, cart table, or upload label');
  assert.ok(!mobileSrc.includes('style={{'), 'mobile V2 component must keep layout styling in replenish-mobile.css instead of inline style objects');
  assert.ok(mobileSrc.includes('mrp-cart-row'), 'mobile cart must render clean V2 list rows');
  assert.ok(mobileSrc.includes('buildOrderedStoreChoices'), 'mobile store picker must reuse Zhejiang->Hangzhou ordering');
  assert.ok(!/#[0-9a-fA-F]{3,6}/.test(mobileCssSrc), 'replenish-mobile.css must strictly use --nj-* CSS variables without hardcoded hex colors');
  assert.ok(!/border-radius\s*:\s*(?:999|1[0-9]|2[0-9])px/.test(mobileCssSrc), 'mobile CSS must use V2 crisp radii');

  const v2Files = [
    'apps/web/src/v2/pages/replenish/ReplenishListV2.tsx',
    'apps/web/src/v2/pages/replenish/ReplenishDetailDrawerV2.tsx',
    'apps/web/src/v2/pages/replenish/ReplenishCreateDrawerV2.tsx',
    'apps/web/src/v2/pages/replenish/ReplenishModalsV2.tsx',
    'apps/web/src/v2/pages/replenish/ReplenishPageV2.tsx',
    'apps/web/src/v2/pages/replenish/ReplenishMobileV2.tsx',
  ];
  for (const rel of v2Files) {
    const src = fs.readFileSync(path.join(root, rel), 'utf8');
    assert.ok(!src.includes('奈爵'), `${rel} must not contain 奈爵 in UI copy`);
    assert.ok(!src.includes("principal.role ==="), `${rel} must not branch on raw principal.role`);
  }
  const modalsSrc = fs.readFileSync(path.join(root, 'apps/web/src/v2/pages/replenish/ReplenishModalsV2.tsx'), 'utf8');
  assert.ok(modalsSrc.includes("addEventListener('pagehide'") && modalsSrc.includes("addEventListener('pageshow'"), 'print modal must release lease on pagehide and clear stale lease on bfcache pageshow');
  assert.ok(modalsSrc.includes('<UiSizeMatrix'), 'transfer modal must reuse UiSizeMatrix instead of a hand-written table');
  assert.ok(!modalsSrc.includes('nj-matrix__table'), 'transfer modal must not render a raw hand-written nj-matrix__table');
  assert.ok(modalsSrc.includes('<Tag') && modalsSrc.includes('<Timeline') && modalsSrc.includes('<UiFilterInput'), 'modals must use Arco Tag, Timeline, and V2 UiFilterInput');
  assert.ok(!modalsSrc.includes('rp-tracking-chip') && !modalsSrc.includes('rp-timeline'), 'modals must not keep hand-written tracking chips or timeline');
  assert.ok(!/#[0-9a-fA-F]{3,6}/.test(modalsSrc), 'ReplenishModalsV2.tsx must use --nj-* CSS variables without hardcoded hex colors');

  const sidePanelSrc = fs.readFileSync(path.join(root, 'apps/web/src/v2/pages/replenish/ReplenishProductSidePanelV2.tsx'), 'utf8');
  assert.ok(sidePanelSrc.includes('rp-prod-copy-icon'), 'product side panel must use crisp copy-icon button matching Inventory');

  // Desktop create drawer alignment with TransferDetailDrawerV2
  const createSrc = fs.readFileSync(path.join(root, 'apps/web/src/v2/pages/replenish/ReplenishCreateDrawerV2.tsx'), 'utf8');
  assert.ok(createSrc.includes('<UiDatePicker') && createSrc.includes('单据日期'), 'create drawer must include editable 单据日期 defaulting to today');
  assert.ok(createSrc.includes('ariaLabel="营业员"'), 'create drawer staff field must be named 营业员 with dropdown select');
  assert.ok(
    createSrc.indexOf('<span className="td-meta-label">单据日期') < createSrc.indexOf('<span className="td-meta-label">营业员')
      && createSrc.indexOf('<span className="td-meta-label">营业员') < createSrc.indexOf('<span className="td-meta-label">申请营业厅'),
    'create drawer field order must match Transfer: 单据日期 -> 营业员 -> 申请营业厅',
  );
  assert.ok(createSrc.includes('<UiProductPicker') && createSrc.includes('renderProductCell'), 'create drawer must use UiProductPicker for entry and inline product cells');
  assert.ok(createSrc.includes('readProductBasics') && createSrc.includes('readProductImages'), 'create drawer product preview must load product image and retail price');
  assert.ok(createSrc.includes('refreshRowSpecs'), 'create drawer inline color/fit selectors must refresh specs live');
  assert.ok(!createSrc.includes('+同款色') && !createSrc.includes('renderRowLabelAction'), 'create drawer must not render +同款色 action');
  for (const banned of ['搜款加行', '仅填备注也可提交', '超余量尺码仍可提交', '单元格上方显示多立方总仓当前余量', '提交后自动生成']) {
    assert.ok(!createSrc.includes(banned), `create drawer must not contain redundant helper copy: ${banned}`);
  }
  assert.ok(!/disabled=\{[^}]*isSales/.test(createSrc), 'read-only salesperson store field must render as crisp plain text instead of a faded disabled select');
  assert.ok(!/disabled=\{[^}]*choices\.length\s*<=\s*1/.test(createSrc), 'color/fit inline selects must stay enabled instead of a faded disabled select');
  assert.ok(!createSrc.includes('rp-inline-readonly') && createSrc.includes('ariaLabel="颜色"') && createSrc.includes('ariaLabel="版型"') && !createSrc.includes('showSearch={false}'), 'color/fit matrix cells must always render searchable inline UiSelect matching Transfer');

  const cssSrc = fs.readFileSync(path.join(root, 'apps/web/src/v2/pages/replenish/replenish.css'), 'utf8');
  assert.ok(!/#[0-9a-fA-F]{3,6}/.test(cssSrc), 'replenish.css must strictly use --nj-* CSS variables without hardcoded hex colors');
  assert.ok(cssSrc.includes('.replenish-list-page .nj-filter-bar > .nj-filter-line:not([hidden])'), 'replenish.css must pin list filter columns to Transfer 4-col track widths instead of stretching 2-3 fields across full row');

  // Guardrail for batch ship mode parity with TransferListV2, Scheme A toast, single-pill status, Transfer filters, and kept 3 list actions
  const listSrc = fs.readFileSync(path.join(root, 'apps/web/src/v2/pages/replenish/ReplenishListV2.tsx'), 'utf8');
  assert.ok(listSrc.includes("batchMode === 'ship'"), 'ReplenishListV2 must use enter-mode batch ship pattern matching TransferListV2 batch approve');
  assert.ok(!/(?:批量填单号|填单号完成|确认批量填单号)\s*\(\$\{/.test(listSrc), 'ReplenishListV2 batch ship buttons must not embed dynamic counts in button labels');
  assert.ok(listSrc.includes("header: '营业员'"), 'ReplenishListV2 staff column header must be 营业员');
  assert.ok(listSrc.includes('Message.success') && !/<UiAlertBar[^>]*tone="success"/.test(listSrc), 'ReplenishListV2 must use floating Message.success toast instead of green success banner');
  assert.ok(listSrc.includes('<UiProductPicker') && listSrc.includes('<UiFilterSelect') && listSrc.includes('<UiWarehousePicker'), 'ReplenishListV2 must align filters with Transfer (UiProductPicker + UiFilterSelect + UiWarehousePicker)');
  assert.ok(!listSrc.includes('rp-status-cell') && !listSrc.includes('rp-print-subtext') && !listSrc.includes('rp-note-flag'), 'ReplenishListV2 must render single-pill status and clean product summary');
  assert.ok(listSrc.includes('showStaleQueryError') && listSrc.includes('failedQueryRef'), 'ReplenishListV2 must surface failed queries even when previous rows remain displayed');
  assert.ok(listSrc.includes('>查看<') && listSrc.includes("'填单号'") && listSrc.includes('>打印<'), 'ReplenishListV2 must keep 查看 + 填单号 + 打印 in warehouse/admin action column');

  const detailSrc = fs.readFileSync(path.join(root, 'apps/web/src/v2/pages/replenish/ReplenishDetailDrawerV2.tsx'), 'utf8');
  assert.ok(detailSrc.includes('td-meta-grid-12') && detailSrc.includes('单据日期') && detailSrc.includes('营业员'), 'ReplenishDetailDrawerV2 must use shared 12-grid meta with 单据日期 and 营业员');
  assert.ok(detailSrc.includes('Message.success') && detailSrc.includes('<UiActionMenu') && detailSrc.includes('td-skel-root') && detailSrc.includes('td-kbd-hint'), 'ReplenishDetailDrawerV2 must use floating toast, 更多 menu, Transfer skeleton, and footer metadata');
  assert.ok(!detailSrc.includes('rp-note-inline--highlight'), 'ReplenishDetailDrawerV2 must render 备注 as clean plain text without loud orange box');
  assert.ok(!detailSrc.includes('缓冲中（') && detailSrc.includes('可撤回 · 剩'), 'ReplenishDetailDrawerV2 must use plain 可撤回 status copy and keep 一键转调拨单 button label stable');
  assert.ok(detailSrc.includes("c.kind !== 'press' && c.kind !== 'out'"), 'ReplenishDetailDrawerV2 must only render inline dispatch badges for press/out anomalies');

  // Prelaunch audit sweep guardrails: mobile CSS vars, dropdown anchoring/onClick, pending store & free-text staff fallback, desktop 401/403 denied recovery
  assert.ok(!mobileCssSrc.includes('var(--nj-color-bg)') && !mobileCssSrc.includes('var(--nj-radius-panel)'), 'replenish-mobile.css must not reference undefined --nj-color-bg or --nj-radius-panel');
  assert.ok(mobileCssSrc.includes('resize: none;') && mobileCssSrc.includes('.mrp-search-stock.is-unknown'), 'replenish-mobile.css must disable textarea resize and mute unknown stock');
  assert.ok(!mobileSrc.includes('onMouseDown={e => { e.preventDefault(); pickProd(pr); }}') && mobileSrc.includes('onClick={() => pickProd(pr)}'), 'mobile search options must use onClick instead of onMouseDown');
  assert.ok(mobileSrc.includes('原提交门店') && mobileSrc.includes('useFreeTextStaff') && mobileSrc.includes('searchRowRef'), 'mobile must support pendingSubmit fallback option, free-text staff fallback, and outside-click close');
  assert.ok(detailSrc.includes("handleRevert") && detailSrc.includes("denied={p.denied}"), 'ReplenishDetailDrawerV2 must forward 401/403 to denied()');
  assert.ok(listSrc.includes('onAccessErr') && listSrc.includes('denied={p.denied}'), 'ReplenishListV2 must forward 401/403 to denied() for stores/config/modals');
  assert.ok(modalsSrc.includes('HttpQueryError') && modalsSrc.includes('p.denied?.(e)'), 'ReplenishModalsV2 must invoke denied() on 401/403');
  assert.ok(mobileSrc.includes('mobilePendingTokenScope') && mobileSrc.includes('放弃待提交草稿') && mobileSrc.includes('shouldClearMobilePendingSubmit'), 'ReplenishMobileV2 must isolate pending drafts by token, offer abandon confirmation, and clear on terminal 401/409');
});

test('ReplenishMobileV2 isolates pending drafts per token scope and clears on terminal 401/409 errors only', () => {
  const store = new Map<string, string>();
  const mockLocalStorage = {
    get length() { return store.size; },
    key(index: number) { return [...store.keys()][index] ?? null; },
    getItem(key: string) { return store.has(key) ? store.get(key)! : null; },
    setItem(key: string, value: string) { store.set(key, String(value)); },
    removeItem(key: string) { store.delete(key); },
    clear() { store.clear(); },
  };
  const prevStorage = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  Object.defineProperty(globalThis, 'localStorage', { value: mockLocalStorage, configurable: true, writable: true });
  try {
    const scopeA = mobilePendingTokenScope('token-store-alpha');
    const scopeB = mobilePendingTokenScope('token-store-beta');
    assert.notEqual(scopeA, scopeB);
    assert.equal(scopeA, mobilePendingTokenScope('token-store-alpha'));
    assert.ok(!scopeA.includes('token-store-alpha'), 'scope key must hash token instead of exposing raw secret');

    const draftA = {
      key: 'wx-1',
      hallId: 'hall-a',
      authorName: '张三',
      note: '加急',
      cart: {
        sku1: { skuId: 'sku1', productCode: 'C1', productName: '外套', colorName: '黑', sizeName: 'M', quantity: 2, stockRef: '5' },
      },
    };
    saveMobilePendingCreate(scopeA, draftA);
    assert.deepEqual(loadMobilePendingCreate(scopeA), draftA);
    assert.equal(loadMobilePendingCreate(scopeB), null, 'different token link must never load another token pending draft');

    removeMobilePendingCreate(scopeA, draftA.key);
    assert.equal(loadMobilePendingCreate(scopeA), null);
  } finally {
    if (prevStorage) Object.defineProperty(globalThis, 'localStorage', prevStorage);
    else delete (globalThis as Record<string, unknown>).localStorage;
  }

  // Terminal 401 and 409 conflict codes must unlock and clear pending draft
  assert.equal(shouldClearMobilePendingSubmit(new ReplenishmentHttpError('链接已失效', 401, 'UNAUTHORIZED')), true);
  assert.equal(shouldClearMobilePendingSubmit(new ReplenishmentHttpError('原单已删除', 409, 'ORDER_DELETED')), true);
  assert.equal(shouldClearMobilePendingSubmit(new ReplenishmentHttpError('原单已撤回', 409, 'ORDER_WITHDRAWN')), true);
  assert.equal(shouldClearMobilePendingSubmit(new ReplenishmentHttpError('请求冲突', 409, 'REQUEST_KEY_CONFLICT')), true);
  assert.equal(shouldClearMobilePendingSubmit(new ReplenishmentHttpError('参数无效', 400, 'BAD_REQUEST')), true);

  // Transient network / 408 / 429 / 5xx must keep pending draft locked for safe idempotent retry
  assert.equal(shouldClearMobilePendingSubmit(new ReplenishmentHttpError('超时', 408, 'TIMEOUT')), false);
  assert.equal(shouldClearMobilePendingSubmit(new ReplenishmentHttpError('限流', 429, 'RATE_LIMIT')), false);
  assert.equal(shouldClearMobilePendingSubmit(new ReplenishmentHttpError('服务异常', 502, 'BAD_GATEWAY')), false);
  assert.equal(shouldClearMobilePendingSubmit(new TypeError('Failed to fetch')), false);
});

import assert from 'node:assert/strict';
import fs from 'node:fs';
import { mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { createRequire } from 'node:module';
import path from 'node:path';
import test from 'node:test';
import { pathToFileURL } from 'node:url';
import { build } from 'esbuild';
import { canAccessRoute } from '../src/v2/app/route-registry-core.ts';
import {
  buildDetailMatrixSections,
  buildEditorMatrixSections,
  buildOrderedStoreChoices,
  collectDetailTransferRefs,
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
  summarizeEditorStockStatus,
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
            renderProductExtra={() => <div data-probe="hint">货品附注</div>}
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
    assert.ok(readHtml.includes('货品附注'));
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
  assert.ok(hostSrc.includes('pathname.startsWith("/m/replenish/") ? (assets.has("replenish-mobile.html") ? "replenish-mobile.html"'), 'server must serve standalone replenish-mobile.html for /m/replenish/ routes');

  const bootSrc = fs.readFileSync(path.join(root, 'apps/web/src/v2/bootstrap.tsx'), 'utf8');
  assert.ok(!bootSrc.includes('ReplenishMobileV2') && !bootSrc.includes('replenish-mobile.css'), 'v2 desktop bootstrap must not bundle mobile replenish page or CSS');

  const mobileBootSrc = fs.readFileSync(path.join(root, 'apps/web/src/v2/mobile-replenish/bootstrap.ts'), 'utf8');
  assert.ok(mobileBootSrc.includes("location.pathname.startsWith('/m/replenish/')") && mobileBootSrc.includes('mountMobileReplenishApp'), 'mobile-replenish bootstrap must mount standalone zero-framework replenish app');

  const mobileSrc = fs.readFileSync(path.join(root, 'apps/web/src/v2/mobile-replenish/app.ts'), 'utf8');
  const mobileCssSrc = fs.readFileSync(path.join(root, 'apps/web/src/v2/mobile-replenish/replenish-mobile.css'), 'utf8');
  assert.ok(!/from\s+['"](?:react|react-dom|@arco-design\/web-react)/.test(mobileSrc), 'mobile replenish app must stay zero-framework without React or Arco imports');
  assert.ok(!/window\.prompt\s*\(/.test(mobileSrc), 'mobile must not call native window.prompt');
  assert.ok(!/window\.confirm\s*\(/.test(mobileSrc), 'mobile must not call native window.confirm');
  assert.ok(!mobileSrc.includes('奈爵'), 'mobile UI copy must use 杰威亚补货表 without 奈爵');
  assert.ok(mobileSrc.includes('杰威亚补货表'), 'mobile must display 杰威亚补货表');
  assert.ok(mobileSrc.includes('decodeBarcodeFromRgba'), 'mobile must wire built-in WeChat barcode decoder');
  assert.ok(mobileCssSrc.includes('env(safe-area-inset-bottom'), 'mobile must adapt bottom safe area');
  assert.ok(mobileSrc.includes('client.getOrderDetail'), 'mobile progress must support viewing order detail lines');
  assert.ok(mobileSrc.includes('naijue.replenish.public.hallId') && mobileSrc.includes('nj_replenish_pub_hall') && mobileSrc.includes('readMobilePref'), 'mobile must preserve localStorage keys with 1-year cookie dual backup');
  assert.ok(!mobileSrc.includes('营业员（选填）') && !mobileSrc.includes('useFreeTextStaff'), 'mobile staff selection is required and limited to the store roster');
  const prodHostSrc = fs.readFileSync(path.join(root, 'apps/web/build-production-host.mjs'), 'utf8');
  assert.ok(!prodHostSrc.includes('营业员（选填）') && !prodHostSrc.includes('不选（选填）') && prodHostSrc.includes('id="mrp-staff-select" aria-label="选择营业员"'), 'production instant mobile shell must require 营业员 selection');
  assert.ok(!mobileSrc.includes('mrp-native-select-caret'), 'mobile native <select> must not overlay a duplicate custom caret');
  assert.ok(mobileSrc.includes('q > 0 && stockNum !== null && qBig > stockNum'), 'mobile overstock check must ignore zero-quantity negative-stock sizes');
  assert.ok(mobileSrc.includes('staffNames') && mobileSrc.includes('handleHallChange'), 'mobile 营业员 picker must link to selected store staffNames');
  assert.ok(!mobileSrc.includes('修改补货件数') && !mobileSrc.includes('qtyEdit'), 'mobile must remove quantity edit modal in favor of pure tap +/-');
  assert.ok(mobileSrc.includes('searchCache') && mobileSrc.includes('AbortController') && !mobileSrc.includes('prefixHandledComplete'), 'mobile search must use optimistic prefix cache and AbortController without suppressing exact barcode lookup');
  assert.ok(!mobileSrc.includes('innerHTML'), 'mobile replenish app must avoid unsafe innerHTML interpolation');
  const pgStoreSrc = fs.readFileSync(path.join(root, 'adapters/postgres/src/replenishment-store.ts'), 'utf8');
  assert.ok(pgStoreSrc.includes('fast_zero_scope') && pgStoreSrc.includes('barcode_hits'), 'Postgres searchProductStock must use indexed barcode_hits and fast_zero_scope CTEs');
  assert.ok(!mobileSrc.includes('mrp-cart-table') && !mobileSrc.includes('mrp-scan-upload'), 'mobile must not keep legacy cart table or upload label');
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
    'apps/web/src/v2/mobile-replenish/app.ts',
  ];
  for (const rel of v2Files) {
    const src = fs.readFileSync(path.join(root, rel), 'utf8');
    assert.ok(!src.includes('奈爵'), `${rel} must not contain 奈爵 in UI copy`);
    assert.ok(!src.includes("principal.role ==="), `${rel} must not branch on raw principal.role`);
  }
  const modalsSrc = fs.readFileSync(path.join(root, 'apps/web/src/v2/pages/replenish/ReplenishModalsV2.tsx'), 'utf8');
  assert.ok(modalsSrc.includes("addEventListener('pagehide'") && modalsSrc.includes("addEventListener('pageshow'"), 'print modal must release lease on pagehide and clear stale lease on bfcache pageshow');
  assert.doesNotMatch(modalsSrc, /转调拨单|自动打印|AutoPrint|1106|确认已出纸/);
  assert.ok(modalsSrc.includes('sendA4ToLocalPrintBridge') && !modalsSrc.includes('.print()'), 'print modal must send A4 jobs directly through local print bridge without browser native print');
  assert.ok(modalsSrc.includes('<UiButton className="rp-btn-compact" onClick={() => copyNo(r.trackingNo)}>复制</UiButton>'), 'logistics copy button must be a compact secondary button next to tracking number');
  assert.match(modalsSrc, /二维码/);
  assert.doesNotMatch(modalsSrc, /提交后可撤回时间|含可撤回单据/);
  assert.ok(modalsSrc.includes('<Tag') && modalsSrc.includes('<Timeline') && modalsSrc.includes('<UiFilterInput'), 'modals must use Arco Tag, Timeline, and V2 UiFilterInput');
  assert.ok(!modalsSrc.includes('rp-tracking-chip') && !modalsSrc.includes('rp-timeline'), 'modals must not keep hand-written tracking chips or timeline');
  assert.ok(!/#[0-9a-fA-F]{3,6}/.test(modalsSrc), 'ReplenishModalsV2.tsx must use --nj-* CSS variables without hardcoded hex colors');

  const sidePanelSrc = fs.readFileSync(path.join(root, 'apps/web/src/v2/pages/replenish/ReplenishProductSidePanelV2.tsx'), 'utf8');
  assert.ok(sidePanelSrc.includes('rp-prod-copy-icon'), 'product side panel must use crisp copy-icon button matching Inventory');

  // Desktop create drawer alignment with TransferDetailDrawerV2
  const createSrc = fs.readFileSync(path.join(root, 'apps/web/src/v2/pages/replenish/ReplenishCreateDrawerV2.tsx'), 'utf8');
  assert.doesNotMatch(createSrc, /<UiDatePicker|单据日期|businessDate/);
  assert.match(createSrc, /<(?:UiSelect|select)\b[^>]*aria(?:Label|-label)="营业员"/);
  assert.match(createSrc, /申请营业厅/);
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
  assert.match(listSrc, /批量打印/);
  assert.match(listSrc, /全选全部待处理未打印单/);
  assert.ok(listSrc.includes('aria-label="全选本页待处理补货单"') && listSrc.includes('selectRows(pendingItems, checked)'), 'header select-all must default to pending orders while leaving completed rows manually selectable');
  assert.match(listSrc, /创建时间/);
  assert.match(listSrc, /createdAt/);
  assert.doesNotMatch(listSrc, /自动打印|单据日期|业务日期|businessDate/);
  assert.ok(!/(?:批量填单号|填单号完成|确认批量填单号)\s*\(\$\{/.test(listSrc), 'ReplenishListV2 batch ship buttons must not embed dynamic counts in button labels');
  assert.ok(listSrc.includes("header: '营业员'"), 'ReplenishListV2 staff column header must be 营业员');
  assert.ok(listSrc.includes('Message.success') && !/<UiAlertBar[^>]*tone="success"/.test(listSrc), 'ReplenishListV2 must use floating Message.success toast instead of green success banner');
  assert.ok(listSrc.includes('<UiProductPicker') && listSrc.includes('<UiFilterSelect') && listSrc.includes('<UiWarehousePicker'), 'ReplenishListV2 must align filters with Transfer (UiProductPicker + UiFilterSelect + UiWarehousePicker)');
  assert.ok(!listSrc.includes('rp-status-cell') && !listSrc.includes('rp-print-subtext') && !listSrc.includes('rp-note-flag'), 'ReplenishListV2 must render single-pill status and clean product summary');
  assert.ok(listSrc.includes('showStaleQueryError') && listSrc.includes('failedQueryRef'), 'ReplenishListV2 must surface failed queries even when previous rows remain displayed');
  assert.ok(listSrc.includes('>查看<') && listSrc.includes("'填单号'") && listSrc.includes('>打印<'), 'ReplenishListV2 must keep 查看 + 填单号 + 打印 in warehouse/admin action column');

  const detailSrc = fs.readFileSync(path.join(root, 'apps/web/src/v2/pages/replenish/ReplenishDetailDrawerV2.tsx'), 'utf8');
  assert.ok(detailSrc.includes('td-meta-grid-12') && detailSrc.includes('创建时间') && detailSrc.includes('营业员'), 'detail header must show creation time and staff');
  assert.match(detailSrc, /createdAt/);
  assert.doesNotMatch(detailSrc, /单据日期|businessDate|转调拨单|DispatchHint|动销|近\s*90\s*天/);
  assert.ok(detailSrc.includes('Message.success') && detailSrc.includes('<UiActionMenu') && detailSrc.includes('td-skel-root') && detailSrc.includes('td-kbd-hint'), 'ReplenishDetailDrawerV2 must use floating toast, 更多 menu, Transfer skeleton, and footer metadata');
  assert.ok(!detailSrc.includes('rp-note-inline--highlight'), 'ReplenishDetailDrawerV2 must render 备注 as clean plain text without loud orange box');
  assert.ok(!detailSrc.includes('缓冲中（') && !detailSrc.includes('可撤回 · 剩') && detailSrc.includes('仓库已打印，不可修改'), 'detail must remove withdrawal countdown and show printed lock notice');

  // Prelaunch audit sweep guardrails: mobile CSS vars, dropdown anchoring/click, pending store, desktop 401/403 denied recovery
  assert.ok(!mobileCssSrc.includes('var(--nj-color-bg)') && !mobileCssSrc.includes('var(--nj-radius-panel)'), 'replenish-mobile.css must not reference undefined --nj-color-bg or --nj-radius-panel');
  assert.ok(mobileCssSrc.includes('resize: none;') && mobileCssSrc.includes('.mrp-search-stock.is-unknown'), 'replenish-mobile.css must disable textarea resize and mute unknown stock');
  assert.ok(mobileSrc.includes("opt.addEventListener('click', () => pickProd(pr))"), 'mobile search options must use click listener instead of mousedown preventDefault');
  assert.ok(mobileSrc.includes('原提交门店') && mobileSrc.includes('searchRowEl'), 'mobile must support pendingSubmit fallback option and outside-click close');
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

test('zero-framework mobile replenish app consumes HTML prefetch once, preserves early shell input, and handles tap/submit/detail/withdraw', async () => {
  const { JSDOM } = createRequire(import.meta.url)('jsdom') as {
    JSDOM: new (html: string, opts: { url: string }) => {
      window: Window & typeof globalThis & { close: () => void };
    };
  };
  const dom = new JSDOM('<!doctype html><div id="root"><input id="mrp-search-input" value="732YR"></div>', { url: 'https://erp.example.com/m/replenish/tok-1' });
  const prevGlobals = {
    window: globalThis.window,
    document: globalThis.document,
    Node: globalThis.Node,
    HTMLElement: globalThis.HTMLElement,
    localStorage: globalThis.localStorage,
    fetch: globalThis.fetch,
  };
  Object.assign(globalThis, {
    window: dom.window,
    document: dom.window.document,
    Node: dom.window.Node,
    HTMLElement: dom.window.HTMLElement,
    localStorage: dom.window.localStorage,
  });

  const HALL_HZ = '11111111-1111-4111-8111-111111111111';
  const HALL_SH = '22222222-2222-4222-8222-222222222222';
  const fetchCalls: string[] = [];
  const submittedAuthors: string[] = [];
  const makeResp = (body: unknown, status = 200) =>
    new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

  let currentOrders = [
    {
      id: 'ord-1',
      number: 'BH20261216001',
      businessDate: '2026-12-16',
      hallId: HALL_HZ,
      storeName: '杭州西湖店',
      authorName: '张三',
      source: 'WECHAT',
      status: 'PENDING',
      note: '加急',
      totalQuantity: 2,
      categories: [{ categoryName: '外套', quantity: 2 }],
      printReadyAt: '2026-12-16T08:10:00.000Z',
      printStatus: 'PENDING',
      printedAt: null,
      canWithdraw: true,
      canEdit: true,
      trackings: [],
      createdAt: '2026-12-16T08:00:00.000Z',
      updatedAt: '2026-12-16T08:00:00.000Z',
    },
  ];

  // Simulate HTML inline prefetch & saved hallId
  dom.window.localStorage.setItem('naijue.replenish.public.hallId', HALL_HZ);
  (dom.window as unknown as { __njReplenishPrefetch?: unknown }).__njReplenishPrefetch = {
    token: 'tok-1',
    stores: Promise.resolve({
      ok: true,
      r: makeResp({
        stores: [
          { hallId: HALL_SH, hallName: '上海南京路店', defaultWarehouseId: null, staffNames: [] },
          { hallId: HALL_HZ, hallName: '杭州西湖店', defaultWarehouseId: null, staffNames: ['张三', '李四'] },
        ],
      }),
    }),
    ordersHallId: HALL_HZ,
    orders: Promise.resolve({
      ok: true,
      r: makeResp({ items: currentOrders, totalCount: 1, totalQuantity: 2, page: 1, pageSize: 20 }),
    }),
  };

  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    fetchCalls.push(`${init?.method ?? 'GET'} ${url}`);
    if (url.includes('/product-stock?q=')) {
      return makeResp({
        items: [{
          productId: 'p1',
          productCode: '732YR5588',
          productName: '羽绒服',
          categoryName: '外套',
          totalStock: '1',
          colors: [{
            colorName: '黑色',
            fitName: '标准',
            sizes: [
              { skuId: 'sku-m', sizeName: '170/M', displayOrder: 1, stock: '1' },
              { skuId: 'sku-l', sizeName: '175/L', displayOrder: 2, stock: '-2' },
            ],
          }],
        }],
      });
    }
    if (url.endsWith('/orders') && init?.method === 'POST') {
      const body = JSON.parse(String(init.body)) as { hallId: string; authorName: string; note: string; items: { skuId: string; quantity: number }[] };
      submittedAuthors.push(body.authorName);
      currentOrders = [
        {
          id: 'ord-2',
          number: 'BH20261216002',
          businessDate: '2026-12-16',
          hallId: body.hallId,
          storeName: '杭州西湖店',
          authorName: body.authorName,
          source: 'WECHAT',
          status: 'PENDING',
          note: body.note,
          totalQuantity: body.items.reduce((a, b) => a + b.quantity, 0),
          categories: [{ categoryName: '外套', quantity: 2 }],
          printReadyAt: '2026-12-16T08:20:00.000Z',
          printStatus: 'PENDING',
          printedAt: null,
          canWithdraw: true,
          canEdit: true,
          trackings: [],
          createdAt: '2026-12-16T08:10:00.000Z',
          updatedAt: '2026-12-16T08:10:00.000Z',
        },
        ...currentOrders,
      ];
      return makeResp({ order: currentOrders[0] }, 201);
    }
    if (url.includes('/orders/ord-2/update') && init?.method === 'POST') {
      const body = JSON.parse(String(init.body)) as { hallId: string; authorName: string; note: string; expectedUpdatedAt?: string; items: { skuId: string; quantity: number }[] };
      assert.equal(body.expectedUpdatedAt, '2026-12-16T08:10:00.000Z');
      currentOrders = currentOrders.map(o => (o.id === 'ord-2' ? { ...o, note: body.note, updatedAt: '2026-12-16T08:12:00.000Z' } : o));
      return makeResp({ order: currentOrders.find(o => o.id === 'ord-2') });
    }
    if (url.includes('/orders/ord-2/withdraw') && init?.method === 'POST') {
      currentOrders = currentOrders.filter(o => o.id !== 'ord-2');
      return makeResp({
        order: {
          hallId: HALL_HZ,
          number: 'BH20261216002',
          authorName: '张三',
          note: '周四前发出',
          lines: [{ skuId: 'sku-m', productId: 'p1', productCode: '732YR5588', productName: '羽绒服', colorName: '黑色', fitName: '标准', sizeName: '170/M', quantity: 2, sourceStock: '1' }],
        },
      });
    }
    if (url.includes('/orders/ord-2?hallId=')) {
      return makeResp({
        order: {
          ...currentOrders[0],
          lines: [{ id: 'l1', lineNo: 1, skuId: 'sku-m', productId: 'p1', productCode: '732YR5588', productName: '羽绒服', categoryName: '外套', colorName: '黑色', fitName: '标准', sizeName: '170/M', quantity: 2 }],
        },
      });
    }
    if (url.includes('/orders?hallId=')) {
      return makeResp({ items: currentOrders, totalCount: currentOrders.length, totalQuantity: 2, page: 1, pageSize: 20 });
    }
    return makeResp({ error: { code: 'UNEXPECTED', message: url } }, 404);
  }) as typeof fetch;

  const { mountMobileReplenishApp } = await import('../src/v2/mobile-replenish/app.ts');
  const root = dom.window.document.getElementById('root')!;
  const app = mountMobileReplenishApp(root, { token: 'tok-1' });
  try {
    await new Promise(r => setTimeout(r, 80));
    // Initial /stores and /orders consumed HTML prefetch without duplicate GET calls
    assert.equal(fetchCalls.some(c => c.includes('/stores')), false, 'listStores must consume HTML prefetch once');
    assert.equal(fetchCalls.some(c => c.includes('/orders?hallId=')), false, 'initial listOrders must consume HTML prefetch once');
    // Early search input value from static shell triggered product search automatically
    assert.ok(fetchCalls.some(c => c.includes('/product-stock?q=732YR')), 'early search text from static HTML shell must trigger search');

    const storeSel = root.querySelector<HTMLSelectElement>('#mrp-store-select')!;
    assert.equal(storeSel.value, HALL_HZ);
    assert.deepEqual(Array.from(storeSel.options).map(o => o.textContent), ['杭州西湖店', '上海南京路店']);

    // Pick product from dropdown and tap 170/M twice (overstock vs stock=1), while 175/L (stock=-2, qty=0) must NOT warn
    const optBtn = root.querySelector<HTMLButtonElement>('.mrp-search-option')!;
    optBtn.click();
    const cells = () => root.querySelectorAll<HTMLDivElement>('.mrp-size-cell');
    assert.equal(cells().length, 2);
    assert.equal(root.textContent?.includes('超出总仓及外厅可用库存'), false, 'zero-qty negative-stock size must not trigger overstock warning');
    cells()[0]!.click();
    assert.equal(root.textContent?.includes('超出总仓及外厅可用库存'), false, 'qty=1 <= stock=1 must not warn');
    cells()[0]!.click();
    assert.equal(root.textContent?.includes('超出总仓及外厅可用库存'), true, 'qty=2 > stock=1 + other=0 must warn');
    assert.ok(root.querySelector('.mrp-footer-total')?.textContent?.includes('共 1 款 · 合计 2 件'));

    const staff = () => root.querySelector<HTMLSelectElement>('select#mrp-staff-select')!;
    const submit = () => root.querySelector<HTMLButtonElement>('.mrp-footer .mrp-btn--primary')!;
    const switchStore = (hallId: string) => {
      storeSel.value = hallId;
      storeSel.dispatchEvent(new dom.window.Event('change', { bubbles: true }));
    };
    assert.deepEqual(Array.from(staff().options, o => o.value).filter(Boolean), ['张三', '李四']);
    assert.equal(staff().value, '');
    assert.equal(submit().disabled, true, '未选择营业员不得提交');
    staff().value = '李四';
    staff().dispatchEvent(new dom.window.Event('change', { bubbles: true }));
    switchStore(HALL_SH);
    assert.equal(root.querySelector('input#mrp-staff-select'), null, '无名单门店不得手输营业员');
    assert.equal(staff().value, '');
    assert.deepEqual(Array.from(staff().options, o => o.value).filter(Boolean), []);
    assert.equal(submit().disabled, true, '已有商品也不能用上一家店的营业员提交');
    submit().click();
    assert.deepEqual(submittedAuthors, []);
    switchStore(HALL_HZ);
    staff().value = '张三';
    staff().dispatchEvent(new dom.window.Event('change', { bubbles: true }));

    // Add note & submit -> switches to list tab and fetches fresh orders
    const noteEl = root.querySelector<HTMLTextAreaElement>('.mrp-textarea')!;
    noteEl.value = '周四前发出';
    noteEl.dispatchEvent(new dom.window.Event('input', { bubbles: true }));
    submit().click();
    await new Promise(r => setTimeout(r, 40));
    assert.deepEqual(submittedAuthors, ['张三']);
    assert.ok(fetchCalls.some(c => c.startsWith('POST ') && c.endsWith('/orders')));
    assert.ok(fetchCalls.some(c => c.startsWith('GET ') && c.includes('/orders?hallId=')), 'post-submit refresh must bypass consumed prefetch');
    assert.ok(root.textContent?.includes('BH20261216002'));

    // Expand detail on BH20261216002
    const detailLink = Array.from(root.querySelectorAll<HTMLButtonElement>('.mrp-link')).find(b => b.textContent?.includes('看明细'))!;
    detailLink.click();
    await new Promise(r => setTimeout(r, 30));
    assert.ok(root.textContent?.includes('170/M×2'));

    // Edit in place -> keeps same order number and calls /update with expectedUpdatedAt
    const editLink = Array.from(root.querySelectorAll<HTMLButtonElement>('.mrp-link')).find(b => b.textContent === '修改')!;
    editLink.click();
    await new Promise(r => setTimeout(r, 40));
    assert.ok(root.textContent?.includes('正在修改 BH20261216002'));
    assert.equal(root.querySelector<HTMLTextAreaElement>('.mrp-textarea')!.value, '周四前发出');
    const editNoteEl = root.querySelector<HTMLTextAreaElement>('.mrp-textarea')!;
    editNoteEl.value = '改成周五前发出';
    editNoteEl.dispatchEvent(new dom.window.Event('input', { bubbles: true }));
    assert.equal(submit().textContent, '保存修改');
    submit().click();
    await new Promise(r => setTimeout(r, 40));
    assert.ok(fetchCalls.some(c => c.startsWith('POST ') && c.includes('/orders/ord-2/update')));
    assert.ok(root.textContent?.includes('改成周五前发出'));

    // Withdraw via custom modal -> cancels order and refreshes progress list
    const withdrawLink = Array.from(root.querySelectorAll<HTMLButtonElement>('.mrp-link--danger')).find(b => b.textContent === '撤回')!;
    withdrawLink.click();
    const confirmBtn = root.querySelector<HTMLButtonElement>('.mrp-modal-foot .mrp-btn--danger')!;
    assert.ok(confirmBtn.textContent?.includes('确认撤回'));
    confirmBtn.click();
    await new Promise(r => setTimeout(r, 40));
    assert.equal(root.querySelector('.mrp-body--list')?.textContent?.includes('BH20261216002'), false);
  } finally {
    app.destroy();
    Object.assign(globalThis, prevGlobals);
    dom.window.close();
  }
});

test('mobile replenish disallows free-text staff and locks retry banner under pendingSubmit and drops mismatched orders prefetch', async () => {
  const { JSDOM } = createRequire(import.meta.url)('jsdom') as {
    JSDOM: new (html: string, opts: { url: string }) => {
      window: Window & typeof globalThis & { close: () => void };
    };
  };
  const dom = new JSDOM('<!doctype html><div id="root"></div>', { url: 'https://erp.example.com/m/replenish/tok-lock' });
  const prevGlobals = {
    window: globalThis.window,
    document: globalThis.document,
    Node: globalThis.Node,
    HTMLElement: globalThis.HTMLElement,
    localStorage: globalThis.localStorage,
    fetch: globalThis.fetch,
  };
  Object.assign(globalThis, {
    window: dom.window,
    document: dom.window.document,
    Node: dom.window.Node,
    HTMLElement: dom.window.HTMLElement,
    localStorage: dom.window.localStorage,
  });

  const HALL_A = '11111111-1111-4111-8111-111111111111';
  const HALL_B = '22222222-2222-4222-8222-222222222222';
  const makeResp = (body: unknown, status = 200) =>
    new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

  // LS_HALL is HALL_A while pendingCreate is for HALL_B (empty staff roster) + retry banner exists
  dom.window.localStorage.setItem('naijue.replenish.public.hallId', HALL_A);
  saveMobilePendingCreate(mobilePendingTokenScope('tok-lock'), {
    key: 'wx-pending', hallId: HALL_B, authorName: '原营业员', note: '锁单备注', cart: {},
  });
  dom.window.localStorage.setItem('naijue.replenish.public.retry.ord-old', JSON.stringify({
    id: 'ord-old', number: 'BH0001', hallId: HALL_B,
  }));

  (dom.window as unknown as { __njReplenishPrefetch?: unknown }).__njReplenishPrefetch = {
    token: 'tok-lock',
    stores: Promise.resolve({
      ok: true,
      r: makeResp({
        stores: [
          { hallId: HALL_A, hallName: '杭州店', defaultWarehouseId: null, staffNames: ['张三'] },
          { hallId: HALL_B, hallName: '上海店', defaultWarehouseId: null, staffNames: [] },
        ],
      }),
    }),
    ordersHallId: HALL_A,
    orders: Promise.resolve({
      ok: true,
      r: makeResp({ items: [{ id: 'stale-a', number: 'STALE', status: 'PENDING', totalQuantity: 1, categories: [], trackings: [], canWithdraw: false, hallId: HALL_A, storeName: '杭州店', authorName: '张三', source: 'WECHAT', note: '', businessDate: '2026-12-16', printReadyAt: '2026-12-16T08:00:00.000Z', createdAt: '2026-12-16T08:00:00.000Z' }], totalCount: 1, totalQuantity: 1, page: 1, pageSize: 20 }),
    }),
  };

  let progressAttempts = 0;
  let failProgress: (() => void) | undefined;
  let fetchedHallAFresh = false;
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url.includes(`hallId=${HALL_A}`)) fetchedHallAFresh = true;
    if (url.includes(`hallId=${HALL_B}`) && ++progressAttempts === 1) {
      return new Promise<Response>(resolve => {
        failProgress = () => resolve(makeResp({}, 503));
      });
    }
    return makeResp({ items: [], totalCount: 0, totalQuantity: 0, page: 1, pageSize: 20 });
  }) as typeof fetch;

  const { mountMobileReplenishApp } = await import('../src/v2/mobile-replenish/app.ts');
  const { createPublicReplenishmentClient } = await import('../src/replenishment/public-http-client.ts');
  const root = dom.window.document.getElementById('root')!;
  const app = mountMobileReplenishApp(root, { token: 'tok-lock' });
  try {
    await new Promise(r => setTimeout(r, 40));
    assert.equal(root.querySelector('input#mrp-staff-select'), null, 'pending draft must never enable manual staff entry');
    assert.equal(root.querySelector<HTMLSelectElement>('#mrp-store-select')!.disabled, true);
    const retryBtn = Array.from(root.querySelectorAll<HTMLButtonElement>('button')).find(b => b.textContent === '重试恢复')!;
    assert.equal(retryBtn.disabled, true, 'retry withdraw banner button must be disabled while pendingSubmit locks form');
    assert.match(root.textContent!, /正在读取本店进度…/);
    assert.doesNotMatch(root.textContent!, /本店暂无补货记录/);
    failProgress!();
    await new Promise(resolve => setTimeout(resolve, 0));
    const retry = [...root.querySelectorAll('button')].find(b => b.textContent === '重试');
    assert.ok(retry);
    retry.click();
    assert.match(root.textContent!, /正在读取本店进度…/);
    await new Promise(resolve => setTimeout(resolve, 0));
    assert.equal(progressAttempts, 2);
    assert.match(root.textContent!, /本店暂无补货记录/);
    // Mismatched HALL_A orders prefetch must have been discarded on first miss so later HALL_A read fetches fresh
    const freshClient = createPublicReplenishmentClient('tok-lock');
    const res = await freshClient.listOrders(HALL_A);
    assert.equal(fetchedHallAFresh, true, 'mismatched orders prefetch must be discarded instead of returning stale snapshot later');
    assert.equal(res.items.length, 0);
  } finally {
    app.destroy();
    Object.assign(globalThis, prevGlobals);
    dom.window.close();
  }
});

test('other-store stock priority: editor 3-tier status, zero-warehouse outer hint, and warehouse detail transfer refs', () => {
  const rows = [
    {
      productId: 'p1', productCode: 'B2608121', productName: '商务夹克', colorName: '黑色', fitName: '标准',
      sizes: [
        { skuId: 's1', sizeName: '165/S', stock: '3', otherStock: '5', otherStoreCount: 2 },
        { skuId: 's2', sizeName: '175/L', stock: '0', otherStock: '4', otherStoreCount: 3 },
        { skuId: 's3', sizeName: '185/2XL', stock: '0', otherStock: '0', otherStoreCount: 0 },
      ],
    },
  ];
  const { sections } = buildEditorMatrixSections(rows, { s1: 2, s2: 2, s3: 1 });
  const meta = sections[0]!.rows[0]!.sizeMeta!;
  assert.equal(meta['165/S']!.hint, '余3');
  assert.equal(meta['165/S']!.cellTone, undefined);
  assert.equal(meta['175/L']!.hint, '外厅4');
  assert.equal(meta['175/L']!.cellTone, 'transfer');
  assert.equal(meta['175/L']!.hintTone, 'transfer');
  assert.equal(meta['185/2XL']!.hint, '余0');
  assert.equal(meta['185/2XL']!.cellTone, 'danger');

  const status = summarizeEditorStockStatus(rows, { s1: 2, s2: 2, s3: 1 });
  assert.equal(status.transferCount, 1);
  assert.equal(status.overCount, 1);
  assert.equal(status.transferTips[0], 'B2608121 175/L（外厅 4 件·3 家店）');

  const detailLines = [
    {
      id: 'l1', lineNo: 1, skuId: 's1', productId: 'p1', quantity: 1,
      productCode: 'B2608121', productName: '商务夹克', categoryName: '夹克', colorName: '黑色', fitName: '标准', sizeName: '165/S',
      sourceStock: '3', otherStock: '5', otherStoreCount: 2,
    },
    {
      id: 'l2', lineNo: 2, skuId: 's2', productId: 'p1', quantity: 2,
      productCode: 'B2608121', productName: '商务夹克', categoryName: '夹克', colorName: '黑色', fitName: '标准', sizeName: '175/L',
      sourceStock: '0', otherStock: '4', otherStoreCount: 2,
      otherStores: [
        { warehouseId: 'w1', warehouseName: '金华银泰ST仓库', hallId: 'h1', hallName: '金华银泰ST', quantity: '3' },
        { warehouseId: 'w2', warehouseName: '舟山银泰ST特卖仓库', hallId: 'h2', hallName: '舟山银泰ST', quantity: '1' },
      ],
    },
  ];
  const refs = collectDetailTransferRefs(detailLines);
  assert.equal(refs.length, 1);
  assert.equal(refs[0]!.sizeName, '175/L');
  assert.equal(refs[0]!.otherStores[0]!.shortName, '金华银泰ST');
  assert.equal(refs[0]!.otherStores[1]!.shortName, '舟山银泰ST特卖');
  const detailSecs = buildDetailMatrixSections(detailLines, true);
  assert.equal(detailSecs[0]!.rows[0]!.sizeMeta?.['165/S'], undefined);
  assert.equal(detailSecs[0]!.rows[0]!.sizeMeta?.['175/L']?.hint, '总0·外4');
  assert.equal(detailSecs[0]!.rows[0]!.sizeMeta?.['175/L']?.cellTone, 'transfer');
});

test('broken error bodies retain authenticated and public replenishment status and codes', async t => {
  const { createReplenishmentHttpClient, createPublicReplenishmentClient } = await import('../src/replenishment/http-client.ts');
  const { HttpQueryError } = await import('../src/transport/http-query.ts');
  let status = 401;
  const broken = async () => new Response(new ReadableStream({
    start(controller) { controller.error(new TypeError('connection reset')); },
  }), { status });
  t.mock.method(globalThis, 'fetch', broken);
  const erp = createReplenishmentHttpClient({ origin: 'https://example.test', basePath: '/api', fetch: broken });
  const mobile = createPublicReplenishmentClient('test');
  for (const [n, code] of [[401, 'UNAUTHENTICATED'], [403, 'FORBIDDEN'], [409, 'HTTP_409']] as const) {
    status = n;
    await assert.rejects(erp.listStores(), e => {
      if (n === 409) return e instanceof ReplenishmentHttpError && e.status === n && e.code === code;
      return e instanceof HttpQueryError && e.status === n && e.code === code
        && e.kind === (n === 401 ? 'unauthenticated' : 'forbidden');
    });
    await assert.rejects(mobile.listStores(), e => e instanceof ReplenishmentHttpError && e.status === n && e.code === code);
  }
});

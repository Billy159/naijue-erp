import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { detail as salesFixture } from '../sales/tests/fixtures.ts';
import { detail as transferFixture, uuid } from '../transfers/tests/fixtures.ts';
import { salesDocumentOutput, transferDocumentOutput } from './document-output-contracts.ts';
import {
  DEFAULT_SLIP_PRINT_CONFIG,
  SLIP_PRINTABLE_WIDTH_MM,
  clampSlipConfig,
  createDocumentPrintHtml,
  paginateSlipDocument,
  resolveSlipTitle,
} from './slip-print.ts';
import { buildLocalPrintBridgeRequest, buildLocalPrintHelperScript, probeLocalPrintBridge, resolveLocalPrinterName } from './local-print-bridge.ts';

test('sales and transfer share 241×140mm paper, a 180mm print area and centered table data', () => {
  assert.equal(SLIP_PRINTABLE_WIDTH_MM, 180);
  assert.equal(DEFAULT_SLIP_PRINT_CONFIG.viewMode, 'print-only');
  assert.equal(DEFAULT_SLIP_PRINT_CONFIG.salesTitle, '杰威亚服饰 · 销货单');
  assert.equal(DEFAULT_SLIP_PRINT_CONFIG.transferTitle, '杰威亚服饰 · 调拨单');
  assert.equal(DEFAULT_SLIP_PRINT_CONFIG.transferRowsPerPage, 20);
  assert.equal(DEFAULT_SLIP_PRINT_CONFIG.salesRowsPerPage, 12);

  const sales = salesFixture();
  const salesDoc = salesDocumentOutput({ ...sales, referenceNames: { ...sales.referenceNames, salespersonName: '  陈敏  ', responsibleName: '另一引用' } });
  const salesHtml = createDocumentPrintHtml(salesDoc);
  assert.match(salesHtml, /@page\{size:241mm 140mm;margin:0\}/);
  assert.match(salesHtml, /<h1>杰威亚服饰 · 销货单<\/h1>/);
  assert.match(salesHtml, /h1\{[^}]*font-size:14pt;font-weight:700/);
  assert.match(salesHtml, /\.meta\{[^}]*font-size:9pt/);
  for (const selector of ['pager', 'amount-box', 'address', 'void-banner', 'transfer-extra']) {
    assert.match(salesHtml, new RegExp(`\\.${selector}\\{[^}]*font-size:8\\.5pt`));
  }
  assert.match(salesHtml, /负责人：<\/strong>陈敏/);
  assert.match(salesHtml, /抹零优惠：/);
  assert.match(salesHtml, /杭州市上城区九堡科兴街多立方公寓16幢8号/);

  const transfer = transferFixture();
  const transferDoc = transferDocumentOutput({ ...transfer, references: { ...transfer.references, responsibleName: '  林清\n远  ', approvedByName: '旧审核签名' } });
  assert.equal(transferDoc.title, '杰威亚服饰 · 调拨单');
  assert.ok(!transferDoc.printSections!.some(sec => sec.rows.some(row => row.includes('—'))));
  const transferHtml = createDocumentPrintHtml(transferDoc);
  assert.match(transferHtml, /@page\{size:241mm 140mm;margin:0\}/);
  assert.match(transferHtml, /<h1>杰威亚服饰 · 调拨单<\/h1>/);
  assert.match(transferHtml, /9007199254740995/); // exact BigInt sum preserved
  assert.match(transferHtml, /负责人：<\/strong>林清↵远/);
  const { slipPrint: _slip, ...legacyOutput } = transferDoc;
  const fallback = createDocumentPrintHtml(legacyOutput);
  assert.match(fallback, /@page\{size:241mm 140mm;margin:0\}/);
  assert.match(fallback, /\.paper\{padding:11\.5mm 44mm 5\.5mm 17mm\}/);
  assert.doesNotMatch(fallback, /制单人|审核人|打印人|签收人|旧审核签名/);
  for (const [doc, hideSalesPrice, labels, widths] of [
    [salesDoc, false, ['单据日期', '单据编号', '仓库', '客户', '负责人', '备注'], [4.2, 24.1, 22.9, 18.3, ...Array(11).fill(7.2), 7.2, 12, 12.1]],
    [salesDoc, true, ['单据日期', '单据编号', '仓库', '客户', '负责人', '备注'], [5, 18, 23.5, 17.5, ...Array(11).fill(9.6), 10.4]],
    [transferDoc, false, ['单据日期', '单据编号', '备注', '调出仓库', '调入仓库', '负责人'], [5, 18, 23.5, 17.5, ...Array(11).fill(9.6), 10.4]],
  ] as const) {
    const config = { ...DEFAULT_SLIP_PRINT_CONFIG, hideSalesPrice }, slip = doc.slipPrint!;
    const html = createDocumentPrintHtml(doc, config);
    assert.match(html, /\.sheet\{position:relative;width:241mm;height:140mm/);
    assert.match(html, /\.inner\{position:absolute;left:17mm;width:180mm;top:0;bottom:0;padding:11\.5mm 0 5\.5mm/);
    assert.match(html, /--body-font:9pt;--row-h:4\.5mm/);
    assert.match(html, /th,td\{[^}]*height:var\(--row-h\);vertical-align:middle/);
    assert.match(html, /\.center\{text-align:center/);
    assert.match(html, /<td colspan="15" class="right num-cell">/);
    const goodsBody = /<table class="main">.*?<tbody>(.*?)<\/tbody>/s.exec(html)![1]!;
    const goodsRows = [...goodsBody.matchAll(/<tr>(.*?)<\/tr>/gs)];
    assert.ok(goodsRows.length > 0);
    for (const [, row] of goodsRows) {
      const classes = [...row!.matchAll(/<td class="([^"]+)">/g)].map(match => match[1]);
      assert.equal(classes.length, widths.length);
      assert.ok(classes.every(value => value?.startsWith('center ')));
    }
    const meta = /<div class="meta">(.*?)<div class="body">/.exec(html)![1]!;
    assert.deepEqual([...meta.matchAll(/<strong>(.*?)：<\/strong>/g)].map(match => match[1]), labels);
    assert.deepEqual([...html.matchAll(/<col style="width:([\d.]+)mm">/g)].map(match => Number(match[1])), widths);
    assert.ok(Math.abs(widths.reduce((total, width) => total + width, 0) - SLIP_PRINTABLE_WIDTH_MM) < 1e-9);
    const req = buildLocalPrintBridgeRequest(slip, paginateSlipDocument(slip, config), config, 'EPSON');
    assert.deepEqual(req.pages[0]!.meta.map(([key]) => key), labels);
    assert.equal(req.pages[0]!.meta.find(([key]) => key === '负责人')?.[1], doc.kind === 'sales' ? '陈敏' : '林清↵远');
    assert.deepEqual(req.pages[0]!.widthsRatio, widths.map(width => width / SLIP_PRINTABLE_WIDTH_MM));
    for (const page of req.pages.filter(page => page.isGoodsPage)) {
      assert.deepEqual(page.alignments, page.columns.map(() => 'center'));
    }
    assert.doesNotMatch(html + JSON.stringify(req), /制单人|审核人|打印人|签收人|旧审核签名|makerName|auditorName|printerUserName|"footer":/);
  }
  const settlementBody = /<table class="settle[^"]*">.*?<tbody>(.*?)<\/tbody>/s.exec(salesHtml)![1]!;
  const settlementRows = [...settlementBody.matchAll(/<tr>(.*?)<\/tr>/gs)];
  assert.ok(settlementRows.length > 0);
  for (const [, row] of settlementRows) {
    assert.deepEqual([...row!.matchAll(/<td class="([^"]+)">/g)].map(match => match[1]), Array(4).fill('center num-cell'));
  }
  assert.doesNotMatch(createDocumentPrintHtml(salesDoc, { showAddress: false }), /杭州市上城区/);
  const zeroLine = { ...transfer.document.lines[1]!, quantity: '0' };
  const sparse = transferDocumentOutput({ ...transfer, document: { ...transfer.document, lines: [transfer.document.lines[0]!, zeroLine] } });
  const sparseHeader = ['165/S', '170/M', '175/L', '180/XL', ...Array(6).fill(''), '无尺码'];
  assert.deepEqual(sparse.slipPrint!.rows[0]!.sizes, sparseHeader);
  assert.deepEqual(sparse.slipPrint!.rows[0]!.quantities, ['9007199254740993', ...Array(10).fill('')]);
  const allZero = transferDocumentOutput({ ...transfer, document: { ...transfer.document, lines: [zeroLine] } });
  assert.deepEqual(allZero.slipPrint!.rows[0]!.sizes, sparseHeader);
  assert.deepEqual(allZero.slipPrint!.rows[0]!.quantities, Array(11).fill(''));
  for (const doc of [
    salesDocumentOutput({ ...sales, document: { ...sales.document, lines: [] } }),
    transferDocumentOutput({ ...transfer, document: { ...transfer.document, lines: [] } }),
  ]) {
    assert.equal(doc.slipPrint!.slotCount, 11);
    assert.equal(doc.slipPrint!.responsibleName, '—');
    assert.deepEqual(paginateSlipDocument(doc.slipPrint!, DEFAULT_SLIP_PRINT_CONFIG)[0]!.headerSizes, [...Array(10).fill(''), '无尺码']);
  }
});

test('hideSalesPrice hides unit price, amount, discount and settlements WITHOUT renaming document title', () => {
  const source = salesFixture();
  const baseLine = source.document.lines[0]!;
  const multiLineSales = {
    ...source,
    document: {
      ...source.document,
      header: { ...source.document.header, businessType: 'SALE' as const, grossAmount: '90000', orderDiscount: '1800', netDue: '88200' },
      lines: [
        { ...baseLine, id: '00000000-0000-0000-0000-000000000801' as typeof baseLine.id, quantity: '2', dealPrice: '32000', lineAmount: '64000', isGift: false, snapshot: { ...baseLine.snapshot, productCode: 'JY2608', productName: '羊毛大衣', colorName: '藏青', sizeName: '170/M' } },
        { ...baseLine, id: '00000000-0000-0000-0000-000000000802' as typeof baseLine.id, quantity: '1', dealPrice: '26000', lineAmount: '26000', isGift: false, snapshot: { ...baseLine.snapshot, productCode: 'JY2608', productName: '羊毛大衣', colorName: '藏青', sizeName: '190/3XL' } },
      ],
    },
  };
  const doc = salesDocumentOutput(multiLineSales);
  // Same style+color with different dealPrice splits into 2 rows
  assert.equal(doc.slipPrint?.rows.length, 2);

  const hiddenHtml = createDocumentPrintHtml(doc, { hideSalesPrice: true });
  assert.match(hiddenHtml, /<h1>杰威亚服饰 · 销货单<\/h1>/);
  assert.doesNotMatch(hiddenHtml, /无价|发货联|仓库拣货装箱|单据类型/);
  assert.doesNotMatch(hiddenHtml, /<th>单价<\/th>|<th>金额<\/th>|收款金额|抹零优惠/);
  assert.equal(resolveSlipTitle(doc.slipPrint!, { ...DEFAULT_SLIP_PRINT_CONFIG, hideSalesPrice: true }), '杰威亚服饰 · 销货单');
});

test('mixed size families separate into distinct size-group sections and paginate with each subtotal', () => {
  const source = salesFixture();
  const baseLine = source.document.lines[0]!;
  const lines = [
    ...['JY01', 'JY02', 'JY03', 'JY04'].map((code, idx) => ({
      ...baseLine,
      id: `00000000-0000-0000-0000-00000000090${idx}` as typeof baseLine.id,
      quantity: '2',
      dealPrice: '10000',
      lineAmount: '20000',
      isGift: false,
      snapshot: { ...baseLine.snapshot, productCode: code, productName: `外套${idx}`, colorName: '黑', sizeName: '175/L' },
    })),
    ...['KZ01', 'KZ02'].map((code, idx) => ({
      ...baseLine,
      id: `00000000-0000-0000-0000-00000000091${idx}` as typeof baseLine.id,
      quantity: '3',
      dealPrice: '12000',
      lineAmount: '36000',
      isGift: false,
      snapshot: { ...baseLine.snapshot, productCode: code, productName: `西裤${idx}`, colorName: '灰', sizeName: '32' },
    })),
  ];
  const doc = salesDocumentOutput({
    ...source,
    document: { ...source.document, header: { ...source.document.header, businessType: 'SALE', grossAmount: '152000', orderDiscount: '0', netDue: '152000' }, lines },
  });
  const pages = paginateSlipDocument(doc.slipPrint!, { ...DEFAULT_SLIP_PRINT_CONFIG, salesRowsPerPage: 5 });
  assert.deepEqual(pages[0]!.headerSizes, ['175/\nL', ...Array(9).fill(''), '无尺码']);
  assert.deepEqual(pages[1]!.headerSizes, ['32', ...Array(9).fill(''), '无尺码']);
  assert.ok(doc.slipPrint!.rows.every(row => row.quantities[10] === ''));
  assert.equal(pages.length, 2);
  assert.equal(pages[0]!.pageQuantity, '8');
  assert.equal(pages[1]!.pageQuantity, '6');

  const html = createDocumentPrintHtml(doc, { salesRowsPerPage: 5 });
  assert.match(html, /第 1 \/ 2 页/);
  assert.match(html, /第 2 \/ 2 页/);
  assert.equal((html.match(/<div class="meta">/g) ?? []).length, 2);
  assert.doesNotMatch(html, /签收人/);
  assert.match(html, /本页小计/);

  const req = buildLocalPrintBridgeRequest(doc.slipPrint!, pages, DEFAULT_SLIP_PRINT_CONFIG, 'EPSON LQ-630K');
  assert.equal(req.pages.length, 2);
  assert.equal(req.printerName, 'EPSON LQ-630K');
  const winHelper = buildLocalPrintHelperScript('windows');
  assert.match(winHelper.filename, /\.bat$/);
  assert.doesNotMatch(winHelper.content, /'%~f0'|'%DIR%'|HttpListener|\$q=\[char\]34;/);
  assert.match(winHelper.content, /\$q=\[string\]\[char\]34;/);
  assert.match(winHelper.content, /Start-Process wscript\.exe -ArgumentList \(\$q\+\$vbs\+\$q\)/);
  for (const line of winHelper.content.split(/\r?\n/)) {
    assert.ok(line.length < 1000, `Windows .bat line exceeded safe cmd.exe limit: ${line.length}`);
  }
  const winPs1B64 = winHelper.content.split(/\r?\n::NAIJUE_B64_START::\r?\n/)[1]!.replace(/\s+/g, '');
  const winPs1Buf = Buffer.from(winPs1B64, 'base64');
  assert.deepEqual([...winPs1Buf.subarray(0, 3)], [0xef, 0xbb, 0xbf]);
  const winPs1 = winPs1Buf.toString('utf8');
  assert.match(winPs1, /TcpListener/);
  assert.match(winPs1, /\$parts\[1\]\.Split\('\?'\)\[0\]/);
  assert.doesNotMatch(winPs1, /-split '\?'/);
  assert.match(winPs1, /@\(\(\$sw\*0\.10\),\(\$sw\*0\.24\),\(\$sw\*0\.40\),\(\$sw\*0\.26\)\)/);
  assert.match(buildLocalPrintHelperScript('macos').filename, /\.sh$/);
});

test('wrapped long quantities consume multi-line visual budget in pagination and color/fit cell wraps without ellipsis', () => {
  const source = salesFixture();
  const baseLine = source.document.lines[0]!;
  // 4 rows each carrying a 16-digit quantity (each wraps to ~3 visual lines) with rowsPerPage=5 must paginate across multiple pages
  const lines = Array.from({ length: 4 }, (_, idx) => ({
    ...baseLine,
    id: `00000000-0000-0000-0000-00000000400${idx}` as typeof baseLine.id,
    quantity: '9007199254740993',
    dealPrice: '100',
    lineAmount: '900719925474099300',
    isGift: false,
    snapshot: { ...baseLine.snapshot, productCode: `BIG-${idx}`, productName: `超大件数款${idx}`, colorName: '深藏青色', fitName: 'Y版（修身）', sizeName: '175/L' },
  }));
  const doc = salesDocumentOutput({
    ...source,
    document: { ...source.document, header: { ...source.document.header, businessType: 'SALE', grossAmount: '3602879701896397200', orderDiscount: '0', netDue: '3602879701896397200' }, lines },
  });
  const pages = paginateSlipDocument(doc.slipPrint!, { ...DEFAULT_SLIP_PRINT_CONFIG, salesRowsPerPage: 5 });
  assert.ok(pages.length >= 2, `Expected wrapped 16-digit rows to paginate, got ${pages.length} page(s)`);
  const html = createDocumentPrintHtml(doc, { salesRowsPerPage: 5 });
  assert.match(html, /<td class="center num-cell">深藏青色\/Y版<\/td>/);
});

test('single fitName is preserved on sales print and null fitName never merges with known fitName', () => {
  const source = salesFixture();
  const baseLine = source.document.lines[0]!;
  // Single fitName Y版（修身）must stay visible in printed HTML
  const singleDoc = salesDocumentOutput(source);
  assert.match(singleDoc.slipPrint!.rows[0]!.colorLabel, /Y版/);
  assert.match(createDocumentPrintHtml(singleDoc), /颜色\/版型/);
  assert.match(createDocumentPrintHtml(singleDoc), /TEST 保存颜色\/Y版/);

  // Same product, color, size, dealPrice, but fitName Y版 vs null must stay separate rows
  const mixed = salesDocumentOutput({
    ...source,
    document: {
      ...source.document,
      header: { ...source.document.header, businessType: 'SALE', grossAmount: '60000', orderDiscount: '0', netDue: '60000' },
      lines: [
        { ...baseLine, id: '00000000-0000-0000-0000-000000003001' as typeof baseLine.id, quantity: '1', dealPrice: '30000', lineAmount: '30000', isGift: false, snapshot: { ...baseLine.snapshot, productCode: 'JY01', productName: '西服', colorName: '藏青', fitName: 'Y版（修身）', sizeName: '175/L' } },
        { ...baseLine, id: '00000000-0000-0000-0000-000000003002' as typeof baseLine.id, quantity: '1', dealPrice: '30000', lineAmount: '30000', isGift: false, snapshot: { ...baseLine.snapshot, productCode: 'JY01', productName: '西服', colorName: '藏青', fitName: null, sizeName: '175/L' } },
      ],
    },
  });
  assert.equal(mixed.slipPrint!.rows.length, 2);
  assert.deepEqual(mixed.slipPrint!.rows.map(r => r.colorLabel), ['藏青/Y版', '藏青/未记录']);

  // Missing historical settlement snapshot names must print as 未记录, never current master names
  const missingSettle = salesDocumentOutput({
    ...source,
    settlementNames: source.settlementNames.map(s => ({ ...s, methodNameSnapshot: null, accountNameSnapshot: null, currentMethodName: '当前新方式', currentAccountName: '当前新账户' })),
  });
  assert.deepEqual(missingSettle.slipPrint!.sales!.settlements.map(s => [s.methodName, s.accountName]), [['未记录', '未记录']]);
  const missingHtml = createDocumentPrintHtml(missingSettle);
  assert.doesNotMatch(missingHtml, /当前新方式|当前新账户/);

  // Two distinct SKUs with all-null historical snapshots must remain separate rows and never merge into one cell
  const nullSnap = { productCode: null, productName: null, colorName: null, fitName: null, sizeName: null, barcode: null };
  const unknownSkus = salesDocumentOutput({
    ...source,
    document: {
      ...source.document,
      header: { ...source.document.header, businessType: 'SALE', grossAmount: '60000', orderDiscount: '0', netDue: '60000' },
      lines: [
        { ...baseLine, id: '00000000-0000-0000-0000-000000005001' as typeof baseLine.id, skuId: '00000000-0000-0000-0000-000000006001' as typeof baseLine.skuId, quantity: '2', dealPrice: '15000', lineAmount: '30000', isGift: false, snapshot: nullSnap },
        { ...baseLine, id: '00000000-0000-0000-0000-000000005002' as typeof baseLine.id, skuId: '00000000-0000-0000-0000-000000006002' as typeof baseLine.skuId, quantity: '2', dealPrice: '15000', lineAmount: '30000', isGift: false, snapshot: nullSnap },
      ],
    },
  });
  assert.equal(unknownSkus.slipPrint!.rows.length, 2);
  assert.deepEqual(unknownSkus.slipPrint!.rows.map(r => r.rowQuantity), ['2', '2']);
});

test('voided documents carry explicit VOID banner on HTML and bridge payload, and >2 settlements paginate onto continuation sheets', () => {
  const source = salesFixture();
  const baseSettlement = source.document.settlements[0]!;
  const manySettlements = Array.from({ length: 12 }, (_, idx) => ({
    ...baseSettlement,
    id: `00000000-0000-0000-0000-0000000020${String(idx).padStart(2, '0')}` as typeof baseSettlement.id,
    lineNo: idx + 1,
    amount: '1000',
  }));
  const voidSales = salesDocumentOutput({
    ...source,
    document: {
      ...source.document,
      header: { ...source.document.header, status: 'VOID' },
      settlements: manySettlements,
    },
  });
  const pages = paginateSlipDocument(voidSales.slipPrint!, { ...DEFAULT_SLIP_PRINT_CONFIG, salesRowsPerPage: 5 });
  // 1 goods page (holds 2 inline settlements) + 2 continuation settlement pages (6 + 4) = 3 pages, zero clipped rows
  assert.equal(pages.length, 3);
  assert.equal(pages.reduce((sum, p) => sum + p.settlements.length, 0), 12);
  assert.equal(pages[1]!.isGoodsPage, false);
  assert.equal(pages[2]!.settlements[0]!.seq, '9');

  const html = createDocumentPrintHtml(voidSales, { salesRowsPerPage: 5 });
  assert.match(html, /【已作废】本单已作废，不计入有效销售/);
  assert.match(html, /收退款明细（续页）/);

  const req = buildLocalPrintBridgeRequest(voidSales.slipPrint!, pages, DEFAULT_SLIP_PRINT_CONFIG, 'EPSON');
  assert.equal(req.pages[0]!.voidNotice, '【已作废】本单已作废，不计入有效销售');
  assert.equal(req.pages.reduce((sum, p) => sum + p.settlements.length, 0), 12);

  const voidTransfer = transferDocumentOutput({
    ...transferFixture(),
    document: {
      ...transferFixture().document,
      header: { ...transferFixture().document.header, status: 'VOID' },
    },
  });
  assert.match(createDocumentPrintHtml(voidTransfer), /【已作废】本单已作废，不计入有效调拨/);
});

test('multi-chunk (>11 sizes) sales row attributes exact amount per chunk without emitting zero-qty ghost rows, and numeric cells wrap instead of truncating', () => {
  const source = salesFixture();
  const baseLine = source.document.lines[0]!;
  // 12 numeric sizes split into 11 + 1. The second product only has the last size.
  const sizes = ['28', '29', '30', '31', '32', '33', '34', '35', '36', '37', '38', '39'];
  const lines = [
    ...sizes.map((sizeName, idx) => ({
      ...baseLine,
      id: `00000000-0000-0000-0000-0000000010${String(idx).padStart(2, '0')}` as typeof baseLine.id,
      quantity: '1',
      dealPrice: '10000',
      lineAmount: '10000',
      isGift: false,
      snapshot: { ...baseLine.snapshot, productCode: 'KZ-ALL', productName: '全码西裤', colorName: '黑', sizeName },
    })),
    {
      ...baseLine,
      id: '00000000-0000-0000-0000-000000001099' as typeof baseLine.id,
      quantity: '2',
      dealPrice: '15000',
      lineAmount: '30000',
      isGift: false,
      snapshot: { ...baseLine.snapshot, productCode: 'KZ-39', productName: '大码西裤', colorName: '蓝', sizeName: '39' },
    },
  ];
  const doc = salesDocumentOutput({
    ...source,
    document: { ...source.document, header: { ...source.document.header, businessType: 'SALE', grossAmount: '150000', orderDiscount: '0', netDue: '150000' }, lines },
  });
  const rows = doc.slipPrint!.rows;
  assert.equal(rows.length, 3);
  assert.deepEqual(rows.map(r => [r.productCode, r.rowQuantity, r.rowAmount]), [
    ['KZ-ALL', '11', '1,100.00'],
    ['KZ-ALL', '1', '100.00'],
    ['KZ-39', '2', '300.00'],
  ]);
  const pages = paginateSlipDocument(doc.slipPrint!, DEFAULT_SLIP_PRINT_CONFIG);
  assert.equal(pages.length, 1);
  assert.equal(pages[0]!.pageQuantity, '14');
  assert.equal(pages[0]!.pageAmountText, '1,500.00');
  assert.deepEqual(pages[0]!.headerSizes, sizes.slice(0, 11));
  assert.deepEqual(rows[1]!.sizes, ['39', ...Array(9).fill(''), '无尺码']);
  assert.deepEqual(rows[1]!.quantities, ['1', ...Array(10).fill('')]);
  assert.deepEqual(pages[0]!.entries.filter(entry => entry.kind === 'group').map(entry => entry.sizes[0]), ['39']);
  const transferHtml = createDocumentPrintHtml(transferDocumentOutput(transferFixture()));
  assert.match(transferHtml, /vertical-align:middle;white-space:normal;overflow-wrap:anywhere/);
});

test('sales pins the other size band’s 无尺码 and quantity to slot eleven', () => {
  const source = salesFixture(), baseLine = source.document.lines[0]!;
  const numeric = Array.from({ length: 11 }, (_, index) => String(28 + index));
  const lines = [...numeric, '无尺码'].map((sizeName, index) => ({
    ...baseLine, id: uuid(100 + index) as typeof baseLine.id, skuId: uuid(200 + index) as typeof baseLine.skuId,
    quantity: sizeName === '无尺码' ? '7' : '1', dealPrice: '10000',
    lineAmount: sizeName === '无尺码' ? '70000' : '10000', isGift: false,
    snapshot: { ...baseLine.snapshot, sizeName },
  }));
  const slip = salesDocumentOutput({ ...source, document: { ...source.document, lines } }).slipPrint!;
  const [page] = paginateSlipDocument(slip, DEFAULT_SLIP_PRINT_CONFIG);
  const blank = Array(10).fill('');
  assert.deepEqual(page!.headerSizes, numeric);
  assert.deepEqual(slip.rows[0]!.quantities, Array(11).fill('1'));
  assert.deepEqual(page!.entries.filter(entry => entry.kind === 'group').map(entry => [entry.label, entry.sizes]), [
    ['其他尺码', [...blank, '无尺码']],
  ]);
  assert.deepEqual(slip.rows[1]!.quantities, [...blank, '7']);
});

test('11-size-column priced sales slip wraps long size headers without truncation and reserves extra header height', () => {
  const source = salesFixture();
  const baseLine = source.document.lines[0]!;
  const regularSizes = ['165/S', '170/M', '175/L', '180/XL', '185/2XL', '190/3XL', '195/4XL', '200/5XL', '205/6XL'];
  const lines = regularSizes.map((sizeName, idx) => ({
    ...baseLine,
    id: `00000000-0000-0000-0000-0000000020${String(idx).padStart(2, '0')}` as typeof baseLine.id,
    skuId: `00000000-0000-0000-0000-0000000030${String(idx).padStart(2, '0')}` as typeof baseLine.skuId,
    quantity: '1',
    dealPrice: '20000',
    lineAmount: '20000',
    isGift: false,
    snapshot: { ...baseLine.snapshot, productCode: 'DY-10', productName: '全码大衣', colorName: '黑', sizeName },
  }));
  const doc = salesDocumentOutput({
    ...source,
    document: { ...source.document, header: { ...source.document.header, businessType: 'SALE', grossAmount: '200000', orderDiscount: '0', netDue: '200000' }, lines: [
      ...lines,
      { ...lines[0]!, quantity: '0', lineAmount: '0', snapshot: { ...lines[0]!.snapshot, sizeName: '160/XS' } },
      { ...lines[0]!, snapshot: { ...lines[0]!.snapshot, sizeName: '无尺码' } },
    ] },
  });
  const html = createDocumentPrintHtml(doc, { ...DEFAULT_SLIP_PRINT_CONFIG, hideSalesPrice: false, offsetYMm: 3.5 });
  assert.equal(doc.slipPrint!.slotCount, 11);
  assert.equal(doc.slipPrint!.rows.length, 1);
  assert.equal(doc.slipPrint!.rows[0]!.rowQuantity, '10');
  assert.doesNotMatch(html, /160\/XS/);
  for (const label of ['165/\nS', '170/\nM', '175/\nL', '185/\n2XL', '190/\n3XL', '195/\n4XL', '200/\n5XL', '205/\n6XL', '无尺码']) {
    assert.ok(html.includes(`<th class="size-head">${label}</th>`));
  }
  assert.doesNotMatch(html, /尺码组切换/);
  assert.match(html, /\.main th,\.sub-head td\{height:6\.6mm\}/);
  assert.match(html, /th\.size-head,\.sub-head td\.size-head\{white-space:pre-line;[^}]*font-size:var\(--size-font\)/);
  assert.match(html, /--size-font:7\.5pt/);

  const macScript = buildLocalPrintHelperScript('macos').content;
  assert.doesNotMatch(macScript, /\bswiftc\b|\bpython3\b|\bpkill\b/);
  assert.match(macScript, /\/usr\/bin\/perl/);
  assert.match(macScript, /\/usr\/bin\/plutil -lint/);
  assert.match(macScript, /helper\.pid/);
  assert.match(macScript, /naijue-print-helper/);
  assert.match(macScript, /\/shutdown/);
  assert.match(macScript, /SuccessfulExit/);
  if (process.platform === 'darwin') {
    const matches = [...macScript.matchAll(/printf '%s' '([^']+)' \| \/usr\/bin\/base64 -d/g)];
    assert.equal(matches.length, 2);
    const plSource = Buffer.from(matches[0]![1]!, 'base64');
    const jxaSource = Buffer.from(matches[1]![1]!, 'base64');
    const pages = paginateSlipDocument(doc.slipPrint!, { ...DEFAULT_SLIP_PRINT_CONFIG, offsetYMm: 3.5 });
    const req = buildLocalPrintBridgeRequest(doc.slipPrint!, pages, { ...DEFAULT_SLIP_PRINT_CONFIG, offsetYMm: 3.5 }, 'EPSON_LQ');
    assert.ok(req.pages[0]!.columns.includes('185/\n2XL') && req.pages[0]!.columns.includes('205/\n6XL'));
    assert.equal(req.pages[0]!.columns[14], '无尺码');
    assert.deepEqual(req.pages[0]!.rows[0]!.cells.slice(13, 15), ['', '1']);
    assert.ok(req.pages[0]!.rows.every(row => row.kind !== 'group'));
    let dir: string | null = null;
    try {
      dir = mkdtempSync(join(tmpdir(), 'naijue-mac-helper-'));
    } catch (err) {
      const code = (err as NodeJS.ErrnoException | null)?.code;
      if (code !== 'EPERM' && code !== 'EACCES' && code !== 'EROFS') throw err;
    }
    if (dir) {
      try {
        const plPath = join(dir, 'server.pl');
        const jxaPath = join(dir, 'render_pdf.js');
        const jsonPath = join(dir, 'job.json');
        const pdfPath = join(dir, 'out.pdf');
        writeFileSync(plPath, plSource);
        writeFileSync(jxaPath, jxaSource);
        execFileSync('/usr/bin/perl', ['-c', plPath], { stdio: 'pipe' });
        writeFileSync(jsonPath, JSON.stringify(req));
        execFileSync('/usr/bin/osascript', ['-l', 'JavaScript', jxaPath, jsonPath, pdfPath], { stdio: 'pipe' });
        const pdfBytes = readFileSync(pdfPath);
        assert.equal(pdfBytes.subarray(0, 5).toString('ascii'), '%PDF-');
        const inspectOut = execFileSync('/usr/bin/osascript', ['-l', 'JavaScript', '-e', `
          ObjC.import("Foundation"); ObjC.import("AppKit"); ObjC.import("PDFKit");
          function run(argv) {
            var doc = $.PDFDocument.alloc.initWithURL($.NSURL.fileURLWithPath(argv[0]));
            var thumb = doc.pageAtIndex(0).thumbnailOfSizeForBox($.NSMakeSize(1024, 595), $.kPDFDisplayBoxMediaBox);
            var rep = $.NSBitmapImageRep.imageRepWithData(thumb.TIFFRepresentation);
            var whitePx = 0, inkPx = 0;
            for (var y = 12; y < 380; y += 2) {
              for (var x = 40; x < 980; x += 2) {
                var c = rep.colorAtXY(x, y);
                if (c.redComponent > 0.95 && c.alphaComponent > 0.95) whitePx++;
                if (c.redComponent < 0.4 && c.alphaComponent > 0.9) inkPx++;
              }
            }
            return JSON.stringify({ pages: Number(doc.pageCount), whitePx: whitePx, inkPx: inkPx });
          }
        `, '--', pdfPath], { encoding: 'utf8' }).trim();
        const inspected = JSON.parse(inspectOut) as { pages: number; whitePx: number; inkPx: number };
        assert.ok(inspected.pages >= 1);
        assert.ok(inspected.whitePx > 1000, `expected white paper pixels, got ${inspectOut}`);
        assert.ok(inspected.inkPx > 50, `expected black ink pixels, got ${inspectOut}`);
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    } else {
      execFileSync('/usr/bin/perl', ['-c'], { input: plSource, stdio: 'pipe' });
    }
  }
});

test('horizontal offset clamps to +-3.5mm safe band, 40-char product codes wrap without truncation, and Windows installer stops stale helper before health check', () => {
  assert.equal(clampSlipConfig({ offsetXMm: 5 }).offsetXMm, 3.5);
  assert.equal(clampSlipConfig({ offsetXMm: -5 }).offsetXMm, -3.5);
  assert.equal(clampSlipConfig({ offsetYMm: 5 }).offsetYMm, 3.5);
  assert.equal(clampSlipConfig({ salesRowsPerPage: 20 }).salesRowsPerPage, 15);
  assert.equal(clampSlipConfig({ transferRowsPerPage: 20 }).transferRowsPerPage, 20);
  assert.equal(clampSlipConfig({ transferRowsPerPage: 25 }).transferRowsPerPage, 20);

  const source = salesFixture();
  const baseLine = source.document.lines[0]!;
  const codeA = 'JY2026-AUTUMN-WINTER-LONG-STYLE-CODE-01A';
  const codeB = 'JY2026-AUTUMN-WINTER-LONG-STYLE-CODE-01B';
  const doc = salesDocumentOutput({
    ...source,
    document: {
      ...source.document,
      lines: [
        { ...baseLine, id: '00000000-0000-0000-0000-000000004001' as typeof baseLine.id, skuId: '00000000-0000-0000-0000-000000005001' as typeof baseLine.skuId, snapshot: { ...baseLine.snapshot, productCode: codeA, productName: '超长款号测试大衣甲款' } },
        { ...baseLine, id: '00000000-0000-0000-0000-000000004002' as typeof baseLine.id, skuId: '00000000-0000-0000-0000-000000005002' as typeof baseLine.skuId, snapshot: { ...baseLine.snapshot, productCode: codeB, productName: '超长款号测试大衣乙款' } },
      ],
    },
  });
  const pages = paginateSlipDocument(doc.slipPrint!, { ...DEFAULT_SLIP_PRINT_CONFIG, salesRowsPerPage: 5 });
  assert.equal(pages.length, 2, 'two 40-char product-code rows wrap to 3 visual lines each and split across 2 pages');
  const html = createDocumentPrintHtml(doc, { ...DEFAULT_SLIP_PRINT_CONFIG, salesRowsPerPage: 5 });
  assert.match(html, new RegExp(`<td class="center num-cell">${codeA}</td>`));
  assert.match(html, new RegExp(`<td class="center num-cell">${codeB}</td>`));

  const winBat = buildLocalPrintHelperScript('windows').content;
  assert.doesNotMatch(winBat, /Get-NetTCPConnection|Stop-Process/);
  assert.match(winBat, /\/health' -TimeoutSec 20/);
  assert.match(winBat, /\/shutdown/);
  assert.match(winBat, /if\(Test-Path -LiteralPath \$pf\)\{Remove-Item -LiteralPath \$pf -Force -ErrorAction SilentlyContinue\};exit 0/);
  assert.match(winBat, /\[int\]\$r\.pid -eq \$want/);
  for (const line of winBat.split('\r\n')) {
    assert.ok(line.length < 1000, `Windows .bat line too long: ${line.length}`);
    if (line.startsWith('powershell -NoProfile -Command ')) {
      assert.match(line, /;exit 0"/, 'every PowerShell -Command line must explicitly exit 0 on success');
    }
  }
});

test('settlement continuation pages paginate by visual lines and split oversized 1000-char historical snapshots across pages without clipping', () => {
  const source = salesFixture();
  const baseSettle = source.document.settlements[0]!;
  const hugeAcct = '杭州九堡服装城收款专户'.repeat(100); // 1000 CJK chars (2000 display units -> 7 continuation slices)
  const settlements = [{
    ...baseSettle,
    id: '00000000-0000-0000-0000-000000006001' as typeof baseSettle.id,
    lineNo: 1,
    amount: '12345',
  }];
  const settlementNames = [{
    ...source.settlementNames[0]!,
    settlementId: settlements[0]!.id,
    accountNameSnapshot: hugeAcct,
    methodNameSnapshot: '银行转账',
  }];
  const doc = salesDocumentOutput({
    ...source,
    settlementNames,
    document: { ...source.document, settlements },
  });
  const pages = paginateSlipDocument(doc.slipPrint!, DEFAULT_SLIP_PRINT_CONFIG);
  assert.equal(pages[0]!.settlements.length, 0, 'oversized settlement moves to continuation pages');
  const contPages = pages.filter(p => !p.isGoodsPage);
  assert.ok(contPages.length >= 7, `1000-CJK-char account splits across >=7 pages, got ${contPages.length}`);
  const allSlices = contPages.flatMap(p => p.settlements);
  assert.equal(allSlices.map(s => s.accountName).join(''), hugeAcct, 'every character of 1000-char account snapshot is preserved');
  assert.equal(allSlices[0]!.seq, '1');
  assert.equal(allSlices[0]!.amountText, '-123.45');
  assert.ok(allSlices.slice(1).every(s => s.seq === '续' && s.amountText === ''));
});

test('oversized 240-char historical size snapshot compacts table header tag and preserves full text across row slices', () => {
  const source = salesFixture();
  const baseLine = source.document.lines[0]!;
  const hugeSize = '特体定制尺码说明'.repeat(30); // 240 CJK chars
  const sizes = ['码#1', 'S2', 'S3', 'S4', 'S5', 'S6', 'S7', hugeSize];
  const lines = sizes.map((sizeName, idx) => ({
    ...baseLine,
    id: `00000000-0000-0000-0000-0000000070${String(idx).padStart(2, '0')}` as typeof baseLine.id,
    skuId: `00000000-0000-0000-0000-0000000080${String(idx).padStart(2, '0')}` as typeof baseLine.skuId,
    quantity: '1',
    dealPrice: '10000',
    lineAmount: '10000',
    isGift: false,
    snapshot: { ...baseLine.snapshot, productCode: 'DZ-240', productName: '定制大衣', colorName: '藏青', sizeName },
  }));
  const doc = salesDocumentOutput({
    ...source,
    document: { ...source.document, header: { ...source.document.header, businessType: 'SALE', grossAmount: '80000', orderDiscount: '0', netDue: '80000' }, lines },
  });
  const pages = paginateSlipDocument(doc.slipPrint!, DEFAULT_SLIP_PRINT_CONFIG);
  assert.ok(pages.every(p => p.headerSizes.every(h => h.length <= 12)), 'every size column header stays compact <= 12 chars');
  assert.equal(new Set(pages[0]!.headerSizes.filter(Boolean)).size, 9, 'compact tag avoids colliding with literal size 码#1');
  assert.ok(pages[0]!.headerSizes.includes('码#1') && pages[0]!.headerSizes.includes('码#2'));
  const combinedColor = pages.flatMap(p => p.entries).filter(e => e.kind === 'row').map(e => e.row.colorLabel).join('');
  assert.ok(combinedColor.includes(`[码#2:${hugeSize}]`), 'full 240-char historical size name is preserved across row slices');
  assert.equal(pages[0]!.pageQuantity, '8');
  assert.equal(pages[0]!.pageAmountText, '800.00');
  const html = createDocumentPrintHtml(doc);
  assert.match(html, /<th class="size-head">码#2<\/th>/);

  const multilineAcct = Array.from({ length: 40 }, (_, i) => `户${i}`).join('\n');
  const mlDoc = salesDocumentOutput({
    ...source,
    settlementNames: [{ ...source.settlementNames[0]!, accountNameSnapshot: multilineAcct }],
  });
  const mlPages = paginateSlipDocument(mlDoc.slipPrint!, DEFAULT_SLIP_PRINT_CONFIG);
  const mlReq = buildLocalPrintBridgeRequest(mlDoc.slipPrint!, mlPages, DEFAULT_SLIP_PRINT_CONFIG, 'EPSON');
  const printedAccounts = mlReq.pages.flatMap(page => page.settlements).map(settlement => settlement.account).join('');
  assert.equal(printedAccounts, multilineAcct.replaceAll('\n', '↵'), 'account text keeps all characters with inline newline markers');
});

test('sales slip preserves non-gift quantity summary for mixed gift orders and marks unknown gift intent as 未记录', () => {
  const source = salesFixture();
  const baseLine = source.document.lines[0]!;
  const paidGiftDoc = salesDocumentOutput({
    ...source,
    document: {
      ...source.document,
      header: { ...source.document.header, businessType: 'SALE', grossAmount: '20000', orderDiscount: '0', netDue: '20000' },
      lines: [
        { ...baseLine, id: '00000000-0000-0000-0000-000000009001' as typeof baseLine.id, skuId: '00000000-0000-0000-0000-000000009101' as typeof baseLine.skuId, quantity: '1', dealPrice: '20000', lineAmount: '20000', isGift: false, snapshot: { ...baseLine.snapshot, productName: '茄克', sizeName: '170/M' } },
        { ...baseLine, id: '00000000-0000-0000-0000-000000009002' as typeof baseLine.id, skuId: '00000000-0000-0000-0000-000000009102' as typeof baseLine.skuId, quantity: '1', dealPrice: '0', lineAmount: '0', isGift: true, snapshot: { ...baseLine.snapshot, productName: '袜子', sizeName: '无尺码' } },
      ],
    },
  });
  const html = createDocumentPrintHtml(paidGiftDoc);
  assert.match(html, /数量（不含赠品）：1/);
  const unpricedHtml = createDocumentPrintHtml(paidGiftDoc, { ...DEFAULT_SLIP_PRINT_CONFIG, hideSalesPrice: true });
  assert.match(unpricedHtml, /数量（不含赠品）：1/);
  const pages = paginateSlipDocument(paidGiftDoc.slipPrint!, DEFAULT_SLIP_PRINT_CONFIG);
  assert.deepEqual(pages[0]!.headerSizes, ['170/\nM', ...Array(9).fill(''), '无尺码']);
  assert.deepEqual(paidGiftDoc.slipPrint!.rows.map(row => row.quantities), [
    ['1', ...Array(10).fill('')], [...Array(10).fill(''), '1'],
  ]);
  assert.deepEqual(pages[0]!.entries.map(entry => entry.kind === 'row' && entry.row.productName), ['茄克', '袜子（赠品）']);
  assert.doesNotMatch(html + unpricedHtml, /尺码组切换/);
  const req = buildLocalPrintBridgeRequest(paidGiftDoc.slipPrint!, pages, DEFAULT_SLIP_PRINT_CONFIG, 'EPSON');
  assert.ok(JSON.stringify(req.pages).includes('数量（不含赠品）：1'));

  const unknownGiftDoc = salesDocumentOutput({
    ...source,
    document: {
      ...source.document,
      header: { ...source.document.header, businessType: 'SALE' },
      lines: [{ ...baseLine, quantity: '3', isGift: null }],
    },
  });
  assert.match(createDocumentPrintHtml(unknownGiftDoc), /数量（不含赠品）：未记录/);

  // Saved sizes differing only by embedded newline vs space stay distinct columns with unambiguous attribution
  const nlCollisionDoc = salesDocumentOutput({
    ...source,
    document: {
      ...source.document,
      lines: [
        { ...baseLine, id: '00000000-0000-0000-0000-000000009201' as typeof baseLine.id, skuId: '00000000-0000-0000-0000-000000009301' as typeof baseLine.skuId, quantity: '-2', snapshot: { ...baseLine.snapshot, sizeName: '定制\n加长' } },
        { ...baseLine, id: '00000000-0000-0000-0000-000000009202' as typeof baseLine.id, skuId: '00000000-0000-0000-0000-000000009302' as typeof baseLine.skuId, quantity: '-3', snapshot: { ...baseLine.snapshot, sizeName: '定制 加长' } },
        { ...baseLine, id: '00000000-0000-0000-0000-000000009203' as typeof baseLine.id, skuId: '00000000-0000-0000-0000-000000009303' as typeof baseLine.skuId, quantity: '-4', snapshot: { ...baseLine.snapshot, sizeName: '定制↵加长' } },
      ],
    },
  });
  const nlPages = paginateSlipDocument(nlCollisionDoc.slipPrint!, DEFAULT_SLIP_PRINT_CONFIG);
  const nonEmptyHeaders = nlPages[0]!.headerSizes.slice(0, 10).filter(Boolean);
  assert.equal(nonEmptyHeaders.length, 3);
  assert.equal(new Set(nonEmptyHeaders).size, 3, 'all 3 visually similar saved sizes get distinct column headers');
  const nlReq = buildLocalPrintBridgeRequest(nlCollisionDoc.slipPrint!, nlPages, DEFAULT_SLIP_PRINT_CONFIG, 'EPSON');
  assert.deepEqual(nlReq.pages[0]!.columns.slice(4, 7).map(label => label.replace(/\n/g, '')), ['码#1', '定制 加长', '码#2']);
  assert.doesNotMatch(nlReq.pages[0]!.rows[0]!.cells.join(''), /[\r\n]/);

  const bridge = { connected: true, printers: [{ name: 'Adobe PDF', isDefault: false }, { name: 'EPSON LQ-630K', isDefault: true }] };
  assert.equal(resolveLocalPrinterName('', bridge), 'EPSON LQ-630K');
  assert.equal(resolveLocalPrinterName('RemovedPrinter', bridge), 'EPSON LQ-630K');
  assert.equal(resolveLocalPrinterName('Adobe PDF', bridge), 'Adobe PDF');
  assert.equal(resolveLocalPrinterName('EPSON LQ-630K', { connected: true, printers: [] }), '');
  assert.equal(resolveLocalPrinterName('EPSON LQ-630K', { connected: false, printers: bridge.printers }), '');
});

test('11 transfer lines merge into ten rows on one page', () => {
  const source = transferFixture();
  const baseLine = source.document.lines[0]!, baseSku = source.catalog.skus[0]!, group = source.catalog.sizeGroups[0]!;
  const members = ['165/S', '170/M', '175/L', '180/XL', '185/2XL', '190/3XL', '195/4XL', '200/5XL', '205/6XL'].map((name, idx) => ({
    sizeId: uuid(60 + idx) as typeof baseSku.sizeId, code: name, name, displayOrder: idx,
  }));
  const skus = Array.from({ length: 11 }, (_, idx) => {
    const productIndex = Math.min(idx, 9);
    return {
      ...baseSku,
      skuId: uuid(100 + idx) as typeof baseSku.skuId,
      productId: uuid(200 + productIndex) as typeof baseSku.productId,
      productCode: productIndex === 9 ? 'MS6323863-黑红' : `305MS535308${productIndex + 1}`,
      productName: '休闲夹克',
      colorName: '上青色',
      fitName: 'A版',
      sizeId: members[idx === 10 ? 8 : idx % 8]!.sizeId,
    };
  });
  const lines = skus.map((sku, idx) => ({
    ...baseLine, id: uuid(300 + idx) as typeof baseLine.id, lineNo: idx + 1, skuId: sku.skuId, quantity: '1',
  }));
  const doc = transferDocumentOutput({ ...source, catalog: { skus, sizeGroups: [{ ...group, members }] }, document: { ...source.document, lines } });
  const pages = paginateSlipDocument(doc.slipPrint!, DEFAULT_SLIP_PRINT_CONFIG);
  assert.equal(pages.length, 1);
  assert.deepEqual(pages[0]!.entries.map(entry => entry.kind === 'group' ? entry.sizes[0] : entry.seq), [
    '1', '2', '3', '4', '5', '6', '7', '8', '9', '10',
  ]);
  assert.equal(pages[0]!.pageQuantity, '11');
  assert.ok(pages[0]!.headerSizes.includes('205/\n6XL'));
  assert.equal(doc.slipPrint!.rows[9]!.rowQuantity, '2');
});

const topSizeNames = ['160/XS', '165/S', '170/M', '175/L', '180/XL', '185/2XL', '190/3XL', '195/4XL', '200/5XL', '205/6XL', '无尺码'];

test('transfer retains all eleven members of a size group with only one transferred size', () => {
  const source = transferFixture(), baseLine = source.document.lines[0]!, baseSku = source.catalog.skus[0]!, group = source.catalog.sizeGroups[0]!;
  const members = topSizeNames.map((name, index) => ({ sizeId: uuid(60 + index) as typeof baseSku.sizeId, code: name, name, displayOrder: index }));
  const doc = transferDocumentOutput({ ...source,
    catalog: { skus: [{ ...baseSku, sizeId: members[5]!.sizeId }], sizeGroups: [{ ...group, name: '男装上衣尺码', members }] },
    document: { ...source.document, lines: [{ ...baseLine, quantity: '1' }] },
  });
  const slip = doc.slipPrint!, pages = paginateSlipDocument(slip, DEFAULT_SLIP_PRINT_CONFIG);
  assert.equal(slip.slotCount, 11);
  assert.equal(pages.length, 1);
  assert.equal(pages[0]!.pageQuantity, '1');
  assert.deepEqual(pages[0]!.entries.map(entry => entry.kind), ['row']);
  assert.deepEqual(pages[0]!.headerSizes.map(size => size.replace('\n', '')), topSizeNames);
  const quantities = ['', '', '', '', '', '1', '', '', '', '', ''];
  assert.deepEqual(slip.rows[0]!.quantities, quantities);
  assert.doesNotMatch(createDocumentPrintHtml(doc), /尺码组切换/);
  const request = buildLocalPrintBridgeRequest(slip, pages, DEFAULT_SLIP_PRINT_CONFIG, 'EPSON');
  assert.deepEqual(request.pages[0]!.columns.slice(4, 15), pages[0]!.headerSizes);
  assert.deepEqual(request.pages[0]!.rows[0]!.cells.slice(4, 15), quantities);
});

test('transfer unifies eleven sizes across sections and restores section headers above eleven sizes', () => {
  const source = transferFixture(), baseLine = source.document.lines[0]!, baseSku = source.catalog.skus[0]!, group = source.catalog.sizeGroups[0]!;
  const members = [...topSizeNames, '均码'].map((name, index) => ({
    sizeId: uuid(60 + index) as typeof baseSku.sizeId, code: name, name, displayOrder: index,
  }));
  const otherGroup = { ...group, sizeGroupId: uuid(99) as typeof group.sizeGroupId, name: '其他尺码', members: members.slice(10, 11) };
  const topGroup = { ...group, name: '男装上衣尺码', members: members.slice(0, 10) };
  const skus = members.slice(0, 11).map((member, index) => {
    const joined = [5, 6, 8, 9].includes(index);
    return { ...baseSku, sizeId: member.sizeId, skuId: uuid(100 + index) as typeof baseSku.skuId,
      sizeGroupId: index < 10 ? topGroup.sizeGroupId : otherGroup.sizeGroupId,
      productId: uuid(joined ? 220 : 200 + index) as typeof baseSku.productId,
      productCode: joined ? '026MS5133001' : `NJ${index}`, colorName: joined ? '藏红色' : '上青色', fitName: 'A版' };
  });
  const lines = skus.map((sku, index) => ({ ...baseLine, id: uuid(300 + index) as typeof baseLine.id, skuId: sku.skuId, lineNo: index + 1, quantity: index === 9 ? '2' : '1' }));
  const output = (otherMembers: typeof members) => transferDocumentOutput({ ...source,
    catalog: { skus, sizeGroups: [{ ...otherGroup, members: otherMembers }, topGroup] },
    document: { ...source.document, lines },
  });
  const doc = output(otherGroup.members), slip = doc.slipPrint!, pages = paginateSlipDocument(slip, DEFAULT_SLIP_PRINT_CONFIG);
  const joined = slip.rows.filter(row => row.productCode === '026MS5133001' && row.colorLabel === '藏红色/A版');
  assert.equal(joined.length, 1);
  assert.equal(joined[0]!.rowQuantity, '5');
  assert.deepEqual(joined[0]!.quantities, ['', '', '', '', '', '1', '1', '', '1', '2', '']);
  assert.equal(slip.rows.at(-1)!.quantities[10], '1');
  assert.ok(slip.rows.every(row => row.groupKey === joined[0]!.groupKey && row.sizes === joined[0]!.sizes));
  assert.equal(pages.length, 1);
  assert.equal(pages[0]!.pageQuantity, '12');
  assert.deepEqual(pages[0]!.headerSizes.map(size => size.replace('\n', '')), topSizeNames);
  assert.ok(pages[0]!.entries.every(entry => entry.kind === 'row'));

  const split = output(members.slice(10)).slipPrint!;
  const splitPages = paginateSlipDocument(split, DEFAULT_SLIP_PRINT_CONFIG);
  assert.equal(splitPages.length, 1);
  assert.equal(splitPages[0]!.pageQuantity, '12');
  const splitGroupHeaders = splitPages[0]!.entries.filter(entry => entry.kind === 'group');
  assert.equal(splitGroupHeaders.length, 1);
  assert.ok(splitGroupHeaders[0]!.sizes.includes('均码'));
  assert.equal(splitPages[0]!.headerSizes.at(-1), '无尺码');
  assert.equal(split.rows.at(-1)!.quantities[10], '1');

  const wide = transferDocumentOutput({ ...source,
    catalog: { skus: [{ ...skus[0]!, sizeGroupId: topGroup.sizeGroupId }], sizeGroups: [{ ...topGroup, members }] },
    document: { ...source.document, lines: lines.slice(0, 1) },
  }).slipPrint!;
  assert.deepEqual(wide.rows.map(row => [row.sizes[0], row.rowQuantity]), [['160/XS', '1'], ['均码', '0']]);
  assert.deepEqual(wide.rows[1]!.sizes, ['均码', ...Array(9).fill(''), '无尺码']);
});

test('transfer pins the second size chunk’s 无尺码 and quantity to slot eleven', () => {
  const source = transferFixture(), baseLine = source.document.lines[0]!, baseSku = source.catalog.skus[0]!;
  const regular = ['155/XXS', ...topSizeNames.slice(0, -1)];
  const members = [...regular, '无尺码'].map((name, index) => ({
    sizeId: uuid(60 + index) as typeof baseSku.sizeId, code: name, name, displayOrder: index,
  }));
  const skus = [members[10]!, members[11]!].map((member, index) => ({
    ...baseSku, sizeId: member.sizeId, skuId: uuid(100 + index) as typeof baseSku.skuId,
  }));
  const lines = skus.map((sku, index) => ({
    ...baseLine, id: uuid(200 + index) as typeof baseLine.id, lineNo: index + 1, skuId: sku.skuId, quantity: index === 0 ? '2' : '7',
  }));
  const slip = transferDocumentOutput({ ...source,
    catalog: { skus, sizeGroups: [{ ...source.catalog.sizeGroups[0]!, members }] },
    document: { ...source.document, lines },
  }).slipPrint!;
  const [page] = paginateSlipDocument(slip, DEFAULT_SLIP_PRINT_CONFIG);
  const blank = Array(10).fill('');
  assert.deepEqual(page!.headerSizes.map(size => size.replace('\n', '')), regular);
  assert.deepEqual(slip.rows[0]!.quantities, [...blank, '2']);
  assert.deepEqual(page!.entries.filter(entry => entry.kind === 'group').map(entry => entry.sizes), [[...blank, '无尺码']]);
  assert.deepEqual(slip.rows[1]!.quantities, [...blank, '7']);
});

test('transfer prints distinct size IDs with the same name in separate cells', () => {
  const source = transferFixture(), group = source.catalog.sizeGroups[0]!;
  const first = group.members[0]!, second = { ...group.members[1]!, name: first.name };
  const lines = source.document.lines.map((line, index) => ({ ...line, quantity: index === 0 ? '3' : '7' }));
  const sameGroup = transferDocumentOutput({ ...source, document: { ...source.document, lines },
    catalog: { ...source.catalog, sizeGroups: [{ ...group, members: [first, second] }] },
  }).slipPrint!;
  assert.equal(sameGroup.rows.length, 1);
  assert.deepEqual(sameGroup.rows[0]!.quantities, ['3', '7', ...Array(9).fill('')]);
  assert.equal(sameGroup.rows[0]!.rowQuantity, '10');

  const duplicateNoSize = transferDocumentOutput({ ...source, document: { ...source.document, lines },
    catalog: { ...source.catalog, sizeGroups: [{ ...group, members: [first, second].map(member => ({ ...member, name: '无尺码' })) }] },
  }).slipPrint!;
  assert.deepEqual(duplicateNoSize.rows[0]!.sizes, ['无尺码', '无尺码', ...Array(9).fill('')]);
  assert.deepEqual(duplicateNoSize.rows[0]!.quantities, ['3', '7', ...Array(9).fill('')]);

  const otherGroup = { ...group, sizeGroupId: uuid(99) as typeof group.sizeGroupId, name: '另一尺码组', members: [second] };
  const firstSku = source.catalog.skus[0]!, secondSku = source.catalog.skus[1]!;
  const acrossGroups = transferDocumentOutput({ ...source, document: { ...source.document, lines }, catalog: {
    skus: [firstSku, { ...secondSku, productId: uuid(98) as typeof secondSku.productId, sizeGroupId: otherGroup.sizeGroupId }],
    sizeGroups: [{ ...group, members: [first] }, otherGroup],
  } }).slipPrint!;
  const pages = paginateSlipDocument(acrossGroups, DEFAULT_SLIP_PRINT_CONFIG);
  assert.equal(pages.length, 1);
  assert.deepEqual(pages[0]!.entries.map(entry => entry.kind === 'group' ? entry.label : entry.row.quantities.filter(Boolean)), [['3'], '另一尺码组', ['7']]);
  assert.equal(pages[0]!.pageQuantity, '10');
});

test('20-row transfer fits on one 241x140mm sheet and v7 helpers use a safe top margin and single-stroke grids', async () => {
  const tSource = transferFixture();
  const baseLine = tSource.document.lines[0]!, baseSku = tSource.catalog.skus[0]!;
  const skus = Array.from({ length: 20 }, (_, idx) => ({
    ...baseSku,
    skuId: `00000000-0000-0000-0000-0000000200${String(idx).padStart(2, '0')}` as typeof baseSku.skuId,
    productId: `00000000-0000-0000-0000-0000000300${String(idx).padStart(2, '0')}` as typeof baseSku.productId,
    productCode: `305MS5353${String(idx + 81).padStart(3, '0')}`,
    productName: `调拨款${idx + 1}`,
    colorName: '上青色',
    fitName: 'A版',
  }));
  const twentyLines = skus.map((sku, idx) => ({
    ...baseLine,
    id: `00000000-0000-0000-0000-0000000100${String(idx).padStart(2, '0')}` as typeof baseLine.id,
    lineNo: idx + 1,
    skuId: sku.skuId,
    quantity: '2',
  }));
  const sizeGroups = tSource.catalog.sizeGroups.map(group => ({ ...group, members: topSizeNames.map((name, index) => ({
    sizeId: index === 5 ? baseSku.sizeId : uuid(160 + index) as typeof baseSku.sizeId, code: name, name, displayOrder: index,
  })) }));
  const tDoc = transferDocumentOutput({ ...tSource, catalog: { skus, sizeGroups }, document: { ...tSource.document, lines: twentyLines } });
  const tPages = paginateSlipDocument(tDoc.slipPrint!, DEFAULT_SLIP_PRINT_CONFIG);
  assert.equal(tPages.length, 1);
  assert.equal(tPages[0]!.entries.filter(e => e.kind === 'row').length, 20);
  const tReq = buildLocalPrintBridgeRequest(tDoc.slipPrint!, tPages, { ...DEFAULT_SLIP_PRINT_CONFIG, offsetYMm: 3.5 }, 'EPSON_LQ');
  assert.equal(tReq.paperWidthMm, 241);
  assert.equal(tReq.paperHeightMm, 140);
  assert.equal(tReq.pages[0]!.bodyFontPt, 8.5);
  assert.deepEqual(tReq.pages[0]!.columns.slice(4, 15).map(size => size.replace('\n', '')), topSizeNames);
  assert.match(createDocumentPrintHtml(tDoc, { offsetYMm: 3.5 }), /transform:translate\(0\.0mm,3\.5mm\);--body-font:8\.5pt;--row-h:4mm/);

  const voidTransferDoc = transferDocumentOutput({ ...tSource, catalog: { ...tSource.catalog, skus }, document: { ...tSource.document, header: { ...tSource.document.header, status: 'VOID' }, lines: twentyLines } });
  const voidPages = paginateSlipDocument(voidTransferDoc.slipPrint!, DEFAULT_SLIP_PRINT_CONFIG);
  assert.equal(voidPages.length, 2, 'VOID transfer reserves banner budget and overflows rows 19-20 to page 2');
  assert.equal(voidPages[0]!.entries.filter(e => e.kind === 'row').length, 18);

  const cjkCodeSkus = skus.map(sku => ({ ...sku, productCode: '春季男士修身夹克' }));
  const cjkCodeDoc = transferDocumentOutput({ ...tSource, catalog: { skus: cjkCodeSkus, sizeGroups }, document: { ...tSource.document, lines: twentyLines } });
  const cjkCodePages = paginateSlipDocument(cjkCodeDoc.slipPrint!, DEFAULT_SLIP_PRINT_CONFIG);
  assert.deepEqual(cjkCodePages.map(page => page.entries.length), [10, 10], 'Eight CJK characters in a product code use two visual lines per row');
  const cjkCodeJob = buildLocalPrintBridgeRequest(cjkCodeDoc.slipPrint!, cjkCodePages, DEFAULT_SLIP_PRINT_CONFIG, '');
  assert.equal(cjkCodeJob.pages[0]!.transferSummary, null);
  assert.equal(cjkCodeJob.pages[1]!.transferSummary?.[1], '整单调拨总数：40 件');

  const wideSkus = skus.map((sku, idx) => ({ ...sku, productName: 'W'.repeat(32), productCode: `W${idx}` }));
  const wideTransferDoc = transferDocumentOutput({ ...tSource, catalog: { ...tSource.catalog, skus: wideSkus }, document: { ...tSource.document, lines: twentyLines } });
  const widePages = paginateSlipDocument(wideTransferDoc.slipPrint!, DEFAULT_SLIP_PRINT_CONFIG);
  assert.ok(widePages.length >= 3, `32-wide-W names wrap multi-line and must split across >=3 pages, got ${widePages.length}`);

  const winPs1B64 = buildLocalPrintHelperScript('windows').content.split(/\r?\n::NAIJUE_B64_START::\r?\n/)[1]!.replace(/\s+/g, '');
  const winPs1 = Buffer.from(winPs1B64, 'base64').toString('utf8');
  assert.match(winPs1, /Naijue241x140.*949,551/);
  assert.match(winPs1, /\$doc\.DefaultPageSettings\.PaperSize=\$ps; \$doc\.DefaultPageSettings\.Margins=\$mg; \$doc\.DefaultPageSettings\.Landscape=\$false/);
  assert.match(winPs1, /add_QueryPageSettings\(\{ param\(\$s,\$e\); \$e\.PageSettings\.PaperSize=\$ps; \$e\.PageSettings\.Margins=\$mg; \$e\.PageSettings\.Landscape=\$false \}\)/);
  assert.match(winPs1, /add_PrintPage\(\{[\s\S]*?\$g\.ResetTransform\(\); \$g\.PageUnit=\[System\.Drawing\.GraphicsUnit\]::Display[\s\S]*?\$g\.TranslateTransform\(-\$hmx,-\$hmy\)/);
  assert.match(winPs1, /\$hmx=\[math\]::Min\(100\.0,\[math\]::Max\(0\.0,\[double\]\$e\.PageSettings\.HardMarginX\)\)/);
  assert.match(winPs1, /\$hmy=\[math\]::Max\(0\.0,\[double\]\$e\.PageSettings\.HardMarginY\)/);
  assert.match(winPs1, /\$ox=\(17\.0\+\[double\]\$job\.offsetXMm\)\*\$mmToUnit/);
  assert.ok(winPs1.includes('$oy=[math]::Max(($hmy+2.0*$mmToUnit),((11.5+[double]$job.offsetYMm)*$mmToUnit))'));
  assert.ok(winPs1.includes('$maxY=(134.5+[double]$job.offsetYMm)*$mmToUnit'));
  assert.ok(winPs1.includes('$headH=6.6*$mmToUnit'));
  assert.match(winPs1, /\$fTitle=.*?'SimSun',14,.*?::Bold.*?\$fMeta=.*?'SimSun',9,/);
  assert.match(winPs1, /\$fSmall=.*?'SimSun',8\.5,/);
  assert.match(winPs1, /\$fSizeHead=.*?if\(\$priced\)\{7\.5\}else\{8\}/);
  assert.match(winPs1, /\$p\.title,\$fTitle,\$brush,\[System\.Drawing\.RectangleF\]::new\(\$ox,\$oy,\$w,24\)/);
  assert.match(winPs1, /\$p\.pageLabel,\$fSmall,\$brush,\[System\.Drawing\.RectangleF\]::new\(\$ox,\$oy\+4,\$w,14\),\$sfR\); \$y=\$oy\+24/);
  assert.ok(winPs1.includes('$y+$row*14,$w/3,14'));
  assert.ok(winPs1.includes('$y+=30;'));
  assert.match(winPs1, /\$p\.transferSummary\[1\],\$fSmall,.*?\$y\+4,\$w\*0\.3,14\)/);
  assert.match(winPs1, /\$p\.address,\$fSmall,.*?\$maxY-14,\$w,14\)/);
  assert.ok(winPs1.includes('$baseRowH=$(if([float]$p.bodyFontPt -le 8.5){4.0}else{4.5})*$mmToUnit'));
  assert.match(winPs1, /\[System\.Drawing\.Pen\]::new\(\[System\.Drawing\.Color\]::Black,\s*0\.5\)/);
  assert.match(winPs1, /\$w=180\.0\*\$mmToUnit/);
  for (const [variable, alignment] of [['$sfLW', 'Near'], ['$sfCW', 'Center'], ['$sfRW', 'Far']]) {
    assert.ok(winPs1.includes(variable + '=[System.Drawing.StringFormat]::new([System.Drawing.StringFormat]::GenericTypographic); ' + variable + ".Alignment='" + alignment + "'; " + variable + ".LineAlignment='Center'"));
  }
  assert.match(winPs1, /\$cols\[\$cols\.Count-1\] -eq '金额'/);
  assert.match(winPs1, /DrawString\(\$sv\[\$c\],.*?\$srH\),\$sfCW\)/);
  assert.deepEqual(winPs1.match(/\.DrawRectangle\([^)]*\)/g), ['.DrawRectangle($pen,$ox,$y,$w,14)']);
  assert.ok(winPs1.includes('$g.DrawLine($pen,$ox,$y,$ox+$w,$y)'));
  assert.ok(winPs1.includes('$g.DrawLine($pen,$ox,$sy,$ox+$sw,$sy)'));
  for (const [y, width, height] of [['$y', '$w', '$headH'], ['$y', '$w', '$rowH'], ['$sy', '$sw', '$baseRowH'], ['$sy', '$sw', '$srH']]) {
    assert.ok(winPs1.includes(`$g.DrawLine($pen,$ox,${y}+${height},$ox+${width},${y}+${height})`));
  }
  assert.match(winPs1, /version=14;canSelfUpdate=\$true;paperSize='241x140mm'/);
  assert.ok(winPs1.includes("$iend=[byte[]]@(0x49,0x45,0x4e,0x44,0xae,0x42,0x60,0x82)"));
  assert.ok(winPs1.includes("$reSizeLbl='(^|[\\r\\n])([ \\t]*(?:号型/规格|号型/尺码|规格/号型|号型|尺码|规格)[ \\t]*[-:：;][ \\t]*)\\S[^\\r\\n]*'"));
  assert.ok(winPs1.includes("$reColor='(^|[\\r\\n])([ \\t]*颜色[ \\t]*[-:：;][ \\t]*)\\S[^\\r\\n]*'"));
  assert.ok(winPs1.includes("$reFit='(^|[\\r\\n])([ \\t]*版型[ \\t]*[-:：;][ \\t]*)\\S[^\\r\\n]*'"));
  assert.ok(winPs1.includes("elseif(([regex]::Matches($ns,$reSizeBare)).Count -eq 1)"));
  const extractPsRegex = (varName: string) => new RegExp(winPs1.match(new RegExp(`\\$${varName}='([^']+)'`))![1]!);
  const reSizeLbl = extractPsRegex('reSizeLbl'), reColor = extractPsRegex('reColor'), reFit = extractPsRegex('reFit');
  const reSizeBare = new RegExp(winPs1.match(/\$reSizeBare='([^']+)'/)![1]!, 'g');
  const multi = '品名：鹅绒服\r货号：732ER6568252\r颜色：黑色\r号型/规格：170/88A  (48)\r版型：舒适版';
  assert.equal(multi.replace(reColor, '$1$2雾霾蓝').replace(reSizeLbl, '$1$2185/100A(54)').replace(reFit, '$1$2A版'), '品名：鹅绒服\r货号：732ER6568252\r颜色：雾霾蓝\r号型/规格：185/100A(54)\r版型：A版');
  assert.equal('颜色：'.replace(reColor, '$1$2雾霾蓝'), '颜色：');
  assert.equal('170/88A   175/92A   180/96A'.match(reSizeBare)?.length, 3);
  assert.ok(winPs1.includes("if($req.method -eq 'POST' -and $req.path -eq '/self-update')"));
  assert.ok(winPs1.includes("if($req.method -eq 'POST' -and $req.path -eq '/printer-preferences')"));
  assert.ok(winPs1.includes("if([string]$n -ceq $want){$matched=[string]$n; break}"));
  assert.ok(winPs1.includes("Join-Path $env:WINDIR 'Sysnative\\cmd.exe'"));
  assert.ok(winPs1.includes("Join-Path $env:WINDIR 'System32\\cmd.exe'"));
  assert.ok(winPs1.includes("start \"\" printui.exe /e /n \"!NAIJUE_PRINTER!\""));
  assert.ok(winPs1.includes("$psi.UseShellExecute=$false; $psi.CreateNoWindow=$true; $psi.EnvironmentVariables['NAIJUE_PRINTER']=$matched"));
  assert.doesNotMatch(winPs1, /\$p\.footer|制单人|审核人|打印人|签收人/);

  const origFetch = globalThis.fetch;
  try {
    for (const [version, paperSize, current] of [
      [undefined, undefined, false], [1, '241x140mm', false], [2, '241x93mm', false],
      [2, '241x140mm', false], [3, '241x140mm', false], [4, '241x140mm', false],
      [5, '241x140mm', false], [6, '241x93mm', false], [6, '241x140mm', false], [7, '241x93mm', false], [7, '241x140mm', false], [8, '241x140mm', true], [9, '241x140mm', true], [10, '241x140mm', true], [11, '241x140mm', true], [12, '241x140mm', true], [13, '241x140mm', true], [14, '241x140mm', true],
    ] as const) {
      const printers = [{ name: 'EPSON', isDefault: true }];
      globalThis.fetch = async () => Response.json({ ok: true, service: 'naijue-print-helper', version, paperSize, platform: 'win32', printers });
      const status = await probeLocalPrintBridge();
      assert.deepEqual(status, { connected: current, ...(current ? {} : { outdated: true }), ...(current && Number(version) >= 9 ? { version: Number(version), bartenderReady: false } : {}), platform: 'win32', printers: current ? printers : [] });
    }
  } finally {
    globalThis.fetch = origFetch;
  }

  const macScript = buildLocalPrintHelperScript('macos').content;
  const [perlMatch, jxaMatch] = [...macScript.matchAll(/printf '%s' '([^']+)' \| \/usr\/bin\/base64 -d/g)];
  const plSource = Buffer.from(perlMatch![1]!, 'base64').toString('utf8');
  const jxa = Buffer.from(jxaMatch![1]!, 'base64').toString('utf8');
  assert.match(plSource, /media=Custom\.241x140mm/);
  assert.match(plSource, /version => 8, paperSize => '241x140mm'/);
  assert.match(jxa, /ox = \(17\.0 \+ offsetX\) \* ptPerMm/);
  assert.match(jxa, /oy = \(11\.5 \+ offsetY\) \* ptPerMm/);
  assert.match(jxa, /maxY = \(134\.5 \+ offsetY\) \* ptPerMm/);
  assert.match(jxa, /headH = 6\.6 \* ptPerMm/);
  assert.match(jxa, /drawTxt\(p\.title \|\| "", ox, oy, w, 18, 14, true,.*?y = oy \+ 19/);
  assert.match(jxa, /y \+ row \* 11, w \/ 3, 11, 9,/);
  assert.match(jxa, /y \+= 23;/);
  assert.match(jxa, /sizeFont = priced \? 7\.5 : 8/);
  assert.match(jxa, /p\.transferSummary\[1\].*?11, 8\.5, true/);
  assert.match(jxa, /p\.address.*?maxY - 11, w, 11, 8\.5/);
  assert.match(jxa, /baseRowH = \(bodyFont <= 8\.5 \? 4\.0 : 4\.5\) \* ptPerMm/);
  assert.match(jxa, /w = 180\.0 \* ptPerMm/);
  assert.match(jxa, /cols\[cols\.length - 1\] === "金额"/);
  assert.match(jxa, /drawTxt\(sv\[sfi\],.*?bodyFont, false, "center", true\)/);
  assert.equal(jxa.match(/\.bezierPathWithRect\(/g)?.length, 1, 'only the standalone void box uses a rectangle');
  assert.match(jxa, /NSBezierPath\.setDefaultLineWidth\(0\.5\)/);
  assert.match(jxa, /function drawLine\(x1, y1, x2, y2\)/);
  assert.ok(jxa.includes('drawLine(ox, y, ox + w, y)'));
  assert.ok(jxa.includes('drawLine(ox, sy, ox + sw, sy)'));
  for (const [y, width, height] of [['y', 'w', 'headH'], ['y', 'w', 'rowH'], ['sy', 'sw', 'baseRowH'], ['sy', 'sw', 'srH']]) {
    assert.ok(jxa.includes(`drawLine(ox, ${y} + ${height}, ox + ${width}, ${y} + ${height})`));
  }
  assert.doesNotMatch(jxa, /p\.footer|制单人|审核人|打印人|签收人/);
  if (process.platform === 'darwin') {
    let dir: string | null = null;
    try { dir = mkdtempSync(join(tmpdir(), 'naijue-20r-')); } catch (err) {
      const code = (err as NodeJS.ErrnoException | null)?.code;
      if (code !== 'EPERM' && code !== 'EACCES' && code !== 'EROFS') throw err;
    }
    if (dir) {
      try {
        const jxaPath = join(dir, 'render.js'), jsonPath = join(dir, 'job.json'), pdfPath = join(dir, 'out.pdf');
        writeFileSync(jxaPath, jxa);
        writeFileSync(jsonPath, JSON.stringify(tReq));
        execFileSync('/usr/bin/osascript', ['-l', 'JavaScript', jxaPath, jsonPath, pdfPath], { stdio: 'pipe' });
        const pageInk = execFileSync('/usr/bin/osascript', ['-l', 'JavaScript', '-e', `
          ObjC.import("Foundation"); ObjC.import("AppKit"); ObjC.import("PDFKit");
          function run(argv) {
            var doc = $.PDFDocument.alloc.initWithURL($.NSURL.fileURLWithPath(argv[0]));
            var page = doc.pageAtIndex(0), b = page.boundsForBox($.kPDFDisplayBoxMediaBox);
            var pw = Math.round(b.size.width * 3), ph = Math.round(b.size.height * 3);
            var thumb = page.thumbnailOfSizeForBox($.NSMakeSize(pw, ph), $.kPDFDisplayBoxMediaBox);
            var rep = $.NSBitmapImageRep.imageRepWithData(thumb.TIFFRepresentation);
            function ink(x1, y1, x2, y2) {
              var count = 0;
              for (var y = Math.round(y1*3); y < Math.round(y2*3); y += 2) for (var x = Math.round(x1*3); x < Math.round(x2*3); x += 2) if (rep.colorAtXY(x, y).redComponent < 0.5) count++;
              return count;
            }
            return JSON.stringify({ pages: Number(doc.pageCount), width: b.size.width, height: b.size.height,
              titleTop: ink(245, 45, 361, 51), titleBottom: ink(245, 53, 361, 60),
              headerTop: ink(241, 85, 260, 93), headerBottom: ink(241, 94, 260, 101),
              lastRow: ink(538, 330, 547, 338), summary: ink(465, 344, 558, 354),
              topMargin: ink(0, 0, b.size.width, 40), bottomMargin: ink(0, 355, b.size.width, b.size.height),
              leftMargin: ink(0, 0, 47, b.size.height), rightMargin: ink(560, 0, b.size.width, b.size.height) });
          }
        `, '--', pdfPath], { encoding: 'utf8' }).trim();
        const parsed = JSON.parse(pageInk) as Record<string, number>;
        assert.equal(parsed.pages, 1);
        assert.ok(Math.abs(parsed.width! - 683.15) < 0.01 && Math.abs(parsed.height! - 396.85) < 0.01, pageInk);
        for (const region of ['titleTop', 'titleBottom', 'headerTop', 'headerBottom', 'lastRow', 'summary']) {
          assert.ok(parsed[region]! > 0, `${region}: ${pageInk}`);
        }
        assert.deepEqual([parsed.topMargin, parsed.leftMargin, parsed.rightMargin, parsed.bottomMargin], [0, 0, 0, 0], pageInk);
      } finally { rmSync(dir, { recursive: true, force: true }); }
    }
  }

  const legacyClamped = clampSlipConfig({ rowsPerPage: 16 } as unknown as Record<string, unknown>);
  assert.equal(legacyClamped.salesRowsPerPage, 15);
  assert.equal(legacyClamped.transferRowsPerPage, 16);

  const sSource = salesFixture(), sBase = sSource.document.lines[0]!;
  const twentySales = Array.from({ length: 20 }, (_, idx) => ({
    ...sBase,
    id: `00000000-0000-0000-0000-0000000210${String(idx).padStart(2, '0')}` as typeof sBase.id,
    skuId: `00000000-0000-0000-0000-0000000220${String(idx).padStart(2, '0')}` as typeof sBase.skuId,
    quantity: '1',
    dealPrice: '10000',
    lineAmount: '10000',
    isGift: false,
    snapshot: { ...sBase.snapshot, productCode: `XS-${idx + 1}`, productName: `销货款${idx + 1}`, colorName: '黑', fitName: '常规', sizeName: '175/L' },
  }));
  const twentySalesDoc = salesDocumentOutput({ ...sSource, document: { ...sSource.document, header: { ...sSource.document.header, businessType: 'SALE', grossAmount: '200000', orderDiscount: '0', netDue: '200000' }, settlements: [], lines: twentySales } });
  const salesCapPages = paginateSlipDocument(twentySalesDoc.slipPrint!, { ...DEFAULT_SLIP_PRINT_CONFIG, salesRowsPerPage: 20 });
  assert.equal(salesCapPages.length, 2, 'priced sales slip caps at 15 rows per page so amount summary has space above the address');
  assert.equal(salesCapPages[0]!.entries.filter(e => e.kind === 'row').length, 15);

  const css = readFileSync(new URL('./document-output.css', import.meta.url), 'utf8');
  assert.match(css, /\.slip-title\{[^}]*font-size:18px;font-weight:700/);
  assert.match(css, /\.slip-meta\{[^}]*font-size:11\.5px/);
  for (const selector of ['pager', 'amount-box', 'address', 'void-banner', 'transfer-extra']) {
    assert.match(css, new RegExp(`\\.slip-${selector}\\{[^}]*font-size:11px`));
  }
  assert.match(css, /\.slip-sheet\{[^}]*aspect-ratio:241 \/ 140/);
  assert.match(css, /\.slip-sprocket\.left\{left:0;width:calc\(100% \* 17 \/ 241\)/);
  assert.match(css, /\.slip-sprocket\.right\{right:0;width:calc\(100% \* 44 \/ 241\)/);
  assert.match(css, /\.slip-printable\{position:absolute;left:calc\(100% \* 17 \/ 241\);width:calc\(100% \* 180 \/ 241\);top:0;bottom:0;padding:43px 0 21px/);
  assert.match(css, /\.slip-table td\{[^}]*vertical-align:middle;[^}]*height:var\(--slip-row-h\)/);
  assert.match(css, /\.slip-sub-group td\{height:25px\}/);
  assert.match(css, /td\.slip-num\{text-align:center;[^}]*word-break:break-all/);
  assert.match(css, /td\.slip-subtotal-label\{text-align:right/);
  assert.match(css, /\.slip-sub-group td:first-child\{text-align:left/);
  assert.match(css, /\.slip-sheet\.is-realistic \.slip-table th\{[^}]*background:/);

  const tsx = readFileSync(new URL('./document-output.tsx', import.meta.url), 'utf8');
  assert.match(tsx, /length: 11/);
  assert.match(tsx, /241×140mm/);
  assert.match(tsx, /左禁打区 17mm.*右安全留白 44mm/);
  assert.match(tsx, /'--slip-row-h': compact \? '15\.1px' : '17px'/);
  assert.match(tsx, /需要 v7/);
  assert.match(tsx, /v7 打印小助手/);
  assert.doesNotMatch(tsx, /制单人|审核人|打印人|签收人/);
  assert.match(tsx, /isTransfer \|\| isPurchase \? '4\. 单据抬头' : '4\. 单据抬头与底部地址'/);
  assert.match(tsx, /\{!isTransfer && !isPurchase && <label className="slip-check-card">/);
});

test('sales slip groups tops and pants into full size-group bands and fits 8 realistic 12-char-code lines on 1 page', () => {
  const source = salesFixture();
  const baseLine = source.document.lines[0]!;
  const upperGroupId = uuid(81) as never;
  const pantsGroupId = uuid(82) as never;
  const upperSizes = ['160/XS', '165/S', '170/M', '175/L', '180/XL', '185/2XL', '190/3XL', '195/4XL', '200/5XL', '205/6XL'];
  const pantsSizes = ['29', '30', '31', '32', '33', '34', '35', '36', '38', '40'];
  const lineSpecs = [
    { id: uuid(901), skuId: uuid(951), sg: pantsGroupId, code: '910KZ5589281', name: '休闲裤', color: '黑色', fit: 'A版', size: '31', qty: '1', price: '11000', amt: '11000' },
    { id: uuid(902), skuId: uuid(952), sg: pantsGroupId, code: '910KZ5589281', name: '休闲裤', color: '黑色', fit: 'A版', size: '32', qty: '1', price: '11000', amt: '11000' },
    { id: uuid(903), skuId: uuid(953), sg: upperGroupId, code: '305MS5393671', name: '羊毛衫', color: '咖啡色', fit: 'A版', size: '175/L', qty: '1', price: '11500', amt: '11500' },
    { id: uuid(904), skuId: uuid(954), sg: upperGroupId, code: '381MS5393281', name: '长袖中领针织衫', color: '碳灰色', fit: 'A版', size: '175/L', qty: '1', price: '8000', amt: '8000' },
    { id: uuid(905), skuId: uuid(955), sg: upperGroupId, code: '381MS5393281', name: '长袖中领针织衫', color: '酱紫色', fit: 'A版', size: '170/M', qty: '1', price: '8000', amt: '8000' },
    { id: uuid(906), skuId: uuid(956), sg: upperGroupId, code: '602YR5598372', name: '短款戴帽羽绒服', color: '黑色', fit: 'A版', size: '170/M', qty: '1', price: '31000', amt: '31000' },
    { id: uuid(907), skuId: uuid(957), sg: upperGroupId, code: '732ER5598675', name: '羽绒服', color: '深蓝色', fit: 'A版', size: '175/L', qty: '1', price: '34500', amt: '34500' },
    { id: uuid(908), skuId: uuid(958), sg: upperGroupId, code: '379CS5591882', name: '长袖加绒衬衫', color: '紫色', fit: 'A版', size: '175/L', qty: '1', price: '9000', amt: '9000' },
    { id: uuid(909), skuId: uuid(959), sg: pantsGroupId, code: '910KZ5399166', name: '牛仔裤', color: '浅蓝色', fit: 'A版', size: '31', qty: '1', price: '11500', amt: '11500' },
  ];
  const lineSizeGroupIds: Record<string, never> = {};
  const lines = lineSpecs.map((spec, idx) => {
    lineSizeGroupIds[spec.id] = spec.sg;
    return {
      ...baseLine,
      id: spec.id as typeof baseLine.id,
      skuId: spec.skuId as typeof baseLine.skuId,
      lineNo: idx + 1,
      quantity: spec.qty,
      dealPrice: spec.price,
      lineAmount: spec.amt,
      isGift: false,
      snapshot: { ...baseLine.snapshot, productCode: spec.code, productName: spec.name, colorName: spec.color, fitName: spec.fit, sizeName: spec.size },
    };
  });
  const doc = salesDocumentOutput({
    ...source,
    printCatalog: {
      lineSizeGroupIds,
      sizeGroups: [
        { sizeGroupId: pantsGroupId, code: 'PANTS', name: '男装裤子尺码', members: pantsSizes.map((name, i) => ({ sizeId: uuid(720 + i) as never, name, displayOrder: i + 1 })) },
        { sizeGroupId: upperGroupId, code: 'UPPER', name: '男装上衣尺码', members: upperSizes.map((name, i) => ({ sizeId: uuid(700 + i) as never, name, displayOrder: i + 1 })) },
      ],
    },
    document: { ...source.document, header: { ...source.document.header, businessType: 'SALE', grossAmount: '135500', orderDiscount: '0', netDue: '135500' }, lines },
  });
  const pages = paginateSlipDocument(doc.slipPrint!, DEFAULT_SLIP_PRINT_CONFIG);
  assert.equal(pages.length, 1, '8 realistic sales rows with 7-char names, 12-char codes and 1 size-group divider must fit on 1 page');
  assert.deepEqual(pages[0]!.headerSizes, [...upperSizes.map(s => s.replace('/', '/\n')), '无尺码']);
  const groupSwitches = pages[0]!.entries.filter(e => e.kind === 'group');
  assert.equal(groupSwitches.length, 1);
  assert.equal(groupSwitches[0]!.label, '男装裤子尺码');
  assert.deepEqual(groupSwitches[0]!.sizes, [...pantsSizes, '无尺码']);
  const html = createDocumentPrintHtml(doc);
  assert.match(html, /尺码组切换：男装裤子尺码/);
  assert.match(html, /<h1>杰威亚服饰 · 销货单<\/h1>/);

  // Legacy saved localStorage titles & address with 奈爵服饰 or 杰卫亚服饰 automatically migrate to 杰威亚服饰
  const migrated = clampSlipConfig({
    salesTitle: '奈爵服饰 · 销货单',
    transferTitle: '杰卫亚服饰 · 调拨单',
    purchaseTitle: '奈爵服饰 · 进货单',
    addressText: '地址：测试门店（杰卫亚服饰）',
  });
  assert.equal(migrated.salesTitle, '杰威亚服饰 · 销货单');
  assert.equal(migrated.transferTitle, '杰威亚服饰 · 调拨单');
  assert.equal(migrated.purchaseTitle, '杰威亚服饰 · 进货单');
  assert.equal(migrated.addressText, '地址：测试门店（杰威亚服饰）');

  // Historical snapshot size with trailing space ('无尺码 ') must never lose row quantity or amount
  const paddedNoSizeDoc = salesDocumentOutput({
    ...source,
    document: {
      ...source.document,
      header: { ...source.document.header, businessType: 'SALE', grossAmount: '30000', orderDiscount: '0', netDue: '30000' },
      lines: [
        { ...baseLine, id: uuid(981) as typeof baseLine.id, skuId: uuid(991) as typeof baseLine.skuId, lineNo: 1, quantity: '1', dealPrice: '10000', lineAmount: '10000', isGift: false, snapshot: { ...baseLine.snapshot, productCode: 'P1', productName: '上衣', colorName: '黑', fitName: 'A版', sizeName: '170/M' } },
        { ...baseLine, id: uuid(982) as typeof baseLine.id, skuId: uuid(992) as typeof baseLine.skuId, lineNo: 2, quantity: '2', dealPrice: '10000', lineAmount: '20000', isGift: false, snapshot: { ...baseLine.snapshot, productCode: 'P2', productName: '配饰', colorName: '黑', fitName: 'A版', sizeName: '无尺码 ' } },
      ],
    },
  });
  assert.deepEqual(paddedNoSizeDoc.slipPrint!.rows.map(r => [r.rowQuantity, r.rowAmount]), [['1', '100.00'], ['2', '200.00']]);

  // Historical zero-qty/zero-amount line in a >11-member size group must still render on its size slice
  const largeGroupId = uuid(85) as never;
  const twelveSizes = ['155/XXS', '160/XS', '165/S', '170/M', '175/L', '180/XL', '185/2XL', '190/3XL', '195/4XL', '200/5XL', '205/6XL', '210/7XL'];
  const zeroLineId = uuid(985) as typeof baseLine.id;
  const zeroBigGroupDoc = salesDocumentOutput({
    ...source,
    printCatalog: {
      lineSizeGroupIds: { [zeroLineId]: largeGroupId },
      sizeGroups: [{ sizeGroupId: largeGroupId, code: 'UPPER', name: '男装上衣尺码', members: twelveSizes.map((name, i) => ({ sizeId: uuid(750 + i) as never, name, displayOrder: i + 1 })) }],
    },
    document: {
      ...source.document,
      header: { ...source.document.header, businessType: 'SALE', grossAmount: '0', orderDiscount: '0', netDue: '0' },
      lines: [{ ...baseLine, id: zeroLineId, lineNo: 1, quantity: '0', dealPrice: '0', lineAmount: '0', isGift: false, snapshot: { ...baseLine.snapshot, productCode: 'Z1', productName: '历史零行', colorName: '黑', fitName: 'A版', sizeName: '170/M' } }],
    },
  });
  assert.equal(zeroBigGroupDoc.slipPrint!.rows.length, 1);
  assert.equal(zeroBigGroupDoc.slipPrint!.rows[0]!.productCode, 'Z1');
});

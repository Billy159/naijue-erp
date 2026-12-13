import { useEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import { UIButton } from './standard-controls.tsx';
import { StandardOverlay } from './standard-overlay.tsx';
import type { DocumentOutput } from './document-output-contracts.ts';
import { createDocumentPrintHtml, formatSlipSubtotalLabel, paginateSlipDocument, readSlipPrintConfig, resetSlipPrintConfig, resolveSlipTitle, saveSlipPrintConfig, SLIP_PRINTABLE_WIDTH_MM, slipBodyFontPt, slipColumnWidths, slipMetadata, slipVoidNotice, type SlipPrintConfig, type SlipPrintDocument, type SlipRenderedPage } from './slip-print.ts';
import { buildLocalPrintBridgeRequest, downloadLocalPrintHelper, isLocalPrintHelperOutdated, MAC_HELPER_INSTALL_COMMAND, probeLocalPrintBridge, resolveLocalPrinterName, selfUpdateLocalPrintHelper, sendToLocalPrintBridge, type LocalPrintBridgeStatus } from './local-print-bridge.ts';
import './document-output.css';
export { createDocumentPrintHtml };

const xmlHeader = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>';
function escape(value: string): string {
  if (/[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffe\uffff]/u.test(value)) throw new TypeError('Unsupported output text.');
  for (const character of value) { const point = character.codePointAt(0)!; if (point >= 0xd800 && point <= 0xdfff) throw new TypeError('Unpaired output surrogate.'); }
  return value.replace(/[&<>"']/g, character => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' })[character]!).replace(/\r/g, '&#13;');
}
const cellText = (value: string | null) => value === null ? '未记录' : value;
function rowsOf(document: DocumentOutput): readonly (readonly (string | null)[])[] {
  if (!document.id || !Number.isSafeInteger(document.version) || document.version < 1) throw new TypeError('Saved document required.');
  for (const section of document.sections) if (section.rows.some(row => row.length !== section.columns.length)) throw new TypeError('Incomplete output row.');
  return [[document.title], ...document.metadata, [], ...document.sections.flatMap(section => [[section.title], section.columns, ...section.rows, []]), ...document.totals, [], ...document.notes.map(note => [note])];
}
function column(index: number): string {
  let name = ''; for (index++; index; index = Math.floor((index - 1) / 26)) name = String.fromCharCode(65 + (index - 1) % 26) + name;
  return name;
}
const worksheetStart = xmlHeader + '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><cols><col min="1" max="32" width="22" customWidth="1"/></cols><sheetData>';
const worksheetEnd = '</sheetData></worksheet>';
function workbookCell(value: string | null, col: number, row: number): string {
  const text = cellText(value); if (text.length > 32_767) throw new TypeError('Workbook cell text exceeded.');
  return `<c r="${column(col)}${row}" t="inlineStr"><is><t xml:space="preserve">${escape(text)}</t></is></c>`;
}
function workbookFiles(data: string): readonly (readonly [string, string])[] {
  const relationships = 'http://schemas.openxmlformats.org/package/2006/relationships';
  const office = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
  return [
    ['[Content_Types].xml', xmlHeader + '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/></Types>'],
    ['_rels/.rels', xmlHeader + `<Relationships xmlns="${relationships}"><Relationship Id="rId1" Type="${office}/officeDocument" Target="xl/workbook.xml"/></Relationships>`],
    ['xl/workbook.xml', xmlHeader + `<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="${office}"><sheets><sheet name="已保存单据" sheetId="1" r:id="rId1"/></sheets></workbook>`],
    ['xl/_rels/workbook.xml.rels', xmlHeader + `<Relationships xmlns="${relationships}"><Relationship Id="rId1" Type="${office}/worksheet" Target="worksheets/sheet1.xml"/></Relationships>`],
    ['xl/worksheets/sheet1.xml', worksheetStart + data + worksheetEnd],
  ];
}
function zipHeader(length: number) { const bytes = new Uint8Array(length); return { bytes, view: new DataView(bytes.buffer) }; }
function zipChecksum(bytes: Uint8Array, value = 0xffffffff): number {
  for (const byte of bytes) { value ^= byte; for (let bit = 0; bit < 8; bit++) value = (value >>> 1) ^ ((value & 1) ? 0xedb88320 : 0); }
  return value;
}
function zipEntry(name: Uint8Array, size: number, checksum: number, offset: number) {
  const local = zipHeader(30), entry = zipHeader(46);
  local.view.setUint32(0, 0x04034b50, true); local.view.setUint16(4, 20, true); local.view.setUint16(6, 0x0800, true); local.view.setUint16(12, 33, true);
  local.view.setUint32(14, checksum, true); local.view.setUint32(18, size, true); local.view.setUint32(22, size, true); local.view.setUint16(26, name.length, true);
  entry.view.setUint32(0, 0x02014b50, true); entry.view.setUint16(4, 20, true); entry.view.setUint16(6, 20, true); entry.view.setUint16(8, 0x0800, true); entry.view.setUint16(14, 33, true);
  entry.view.setUint32(16, checksum, true); entry.view.setUint32(20, size, true); entry.view.setUint32(24, size, true); entry.view.setUint16(28, name.length, true); entry.view.setUint32(42, offset, true);
  return { local: local.bytes, entry: entry.bytes };
}
function zipEnd(count: number, directorySize: number, offset: number): Uint8Array<ArrayBuffer> {
  const end = zipHeader(22);
  end.view.setUint32(0, 0x06054b50, true); end.view.setUint16(8, count, true); end.view.setUint16(10, count, true); end.view.setUint32(12, directorySize, true); end.view.setUint32(16, offset, true);
  return end.bytes;
}
function zip(files: readonly (readonly [string, string])[]): Uint8Array<ArrayBuffer> {
  const encoder = new TextEncoder(), locals: Uint8Array[] = [], central: Uint8Array[] = []; let offset = 0;
  for (const [filename, content] of files) {
    const name = encoder.encode(filename), data = encoder.encode(content), checksum = (zipChecksum(data) ^ 0xffffffff) >>> 0;
    const headers = zipEntry(name, data.length, checksum, offset);
    locals.push(headers.local, name, data); central.push(headers.entry, name); offset += 30 + name.length + data.length;
  }
  const directorySize = central.reduce((sum, item) => sum + item.length, 0), end = zipEnd(files.length, directorySize, offset);
  const result = new Uint8Array(offset + directorySize + end.length); let at = 0;
  for (const part of [...locals, ...central, end]) { result.set(part, at); at += part.length; }
  return result;
}
export function createDocumentWorkbook(document: DocumentOutput): Uint8Array<ArrayBuffer> {
  return createWorkbookRows(rowsOf(document));
}
export function createWorkbookRows(rows: readonly (readonly (string | null)[])[]): Uint8Array<ArrayBuffer> {
  if (rows.length > 1_048_576 || rows.some(row => row.length > 16_384)) throw new TypeError('Workbook dimensions exceeded.');
  const data = rows.map((row, index) => `<row r="${index + 1}">${row.map((value, col) => workbookCell(value, col, index + 1)).join('')}</row>`).join('');
  return zip(workbookFiles(data));
}
function nextWorkbookRow(iterator: AsyncIterator<readonly (string | null)[]>, signal: AbortSignal): Promise<IteratorResult<readonly (string | null)[]>> {
  signal.throwIfAborted();
  return new Promise((resolve, reject) => {
    const abort = () => { signal.removeEventListener('abort', abort); reject(signal.reason); };
    signal.addEventListener('abort', abort, { once: true });
    Promise.resolve().then(() => { signal.throwIfAborted(); return iterator.next(); }).then(
      value => { signal.removeEventListener('abort', abort); resolve(value); },
      error => { signal.removeEventListener('abort', abort); reject(error); });
  });
}
export async function createWorkbookRowsAsync(
  rows: Iterable<readonly (string | null)[]> | AsyncIterable<readonly (string | null)[]>,
  options: { readonly signal: AbortSignal },
): Promise<Uint8Array<ArrayBuffer>> {
  const { signal } = options; signal.throwIfAborted();
  let deadline = performance.now() + 8;
  const checkpoint = async (force = false) => {
    signal.throwIfAborted();
    if (force || performance.now() >= deadline) {
      await new Promise<void>(resolve => setTimeout(resolve, 0));
      signal.throwIfAborted(); deadline = performance.now() + 8;
    }
  };
  await checkpoint(true);
  const asyncIterator = (rows as Partial<AsyncIterable<readonly (string | null)[]>>)[Symbol.asyncIterator]?.();
  const iterator = asyncIterator ?? (rows as Iterable<readonly (string | null)[]>)[Symbol.iterator]();
  const encoder = new TextEncoder(), locals: Uint8Array[] = [], central: Uint8Array[] = [];
  let offset = 0, rowNumber = 0, inputDone = false;
  const files = workbookFiles('');
  try {
    for (const [filename, content] of files) {
      const chunks: Uint8Array[] = []; let buffered = '', size = 0, checksum = 0xffffffff;
      const encode = async (text: string) => {
        signal.throwIfAborted(); const data = encoder.encode(text);
        size += data.length; if (size > 0xffffffff) throw new TypeError('Workbook ZIP size exceeded.');
        checksum = zipChecksum(data, checksum); chunks.push(data); await checkpoint();
      };
      const append = async (text: string) => {
        buffered += text;
        while (buffered.length >= 16_384) {
          const last = buffered.charCodeAt(16_383), end = last >= 0xd800 && last <= 0xdbff ? 16_383 : 16_384;
          await encode(buffered.slice(0, end)); buffered = buffered.slice(end);
        }
      };
      if (filename === 'xl/worksheets/sheet1.xml') {
        await append(worksheetStart);
        for (;;) {
          signal.throwIfAborted();
          const next = asyncIterator ? await nextWorkbookRow(asyncIterator, signal) : (iterator as Iterator<readonly (string | null)[]>).next();
          signal.throwIfAborted();
          if (next.done) { inputDone = true; break; }
          const row = next.value;
          if (++rowNumber > 1_048_576 || row.length > 16_384) throw new TypeError('Workbook dimensions exceeded.');
          await append(`<row r="${rowNumber}">`);
          for (let col = 0; col < row.length; col++) { signal.throwIfAborted(); await append(workbookCell(row[col]!, col, rowNumber)); }
          await append('</row>'); await checkpoint();
        }
        await append(worksheetEnd);
      } else await append(content);
      if (buffered) await encode(buffered);
      const name = encoder.encode(filename), headers = zipEntry(name, size, (checksum ^ 0xffffffff) >>> 0, offset);
      locals.push(headers.local, name); for (const chunk of chunks) locals.push(chunk);
      central.push(headers.entry, name); offset += 30 + name.length + size;
      if (offset > 0xffffffff) throw new TypeError('Workbook ZIP size exceeded.');
      await checkpoint();
    }
    const directorySize = central.reduce((sum, item) => sum + item.length, 0), end = zipEnd(files.length, directorySize, offset);
    if (offset + directorySize + end.length > 0xffffffff) throw new TypeError('Workbook ZIP size exceeded.');
    await checkpoint(true);
    const result = new Uint8Array(offset + directorySize + end.length); let at = 0;
    for (const parts of [locals, central, [end]]) for (const part of parts) {
      for (let index = 0; index < part.length; index += 65_536) {
        signal.throwIfAborted(); const chunk = part.subarray(index, index + 65_536); result.set(chunk, at); at += chunk.length; await checkpoint();
      }
    }
    signal.throwIfAborted(); return result;
  } finally {
    if (!inputDone) {
      try { const closing = iterator.return?.(); if (closing) void Promise.resolve(closing).catch(() => {}); } catch { /* Preserve the original output failure. */ }
    }
  }
}
function SlipSprocketStrip({ side }: { readonly side: 'left' | 'right' }) {
  return <div className={`slip-sprocket ${side}`} aria-hidden="true">{Array.from({ length: 11 }, (_, idx) => <span key={idx} className="slip-hole" />)}<span className="slip-safe-label">{side === 'left' ? '左禁打区 17mm' : '右安全留白 44mm'}</span></div>;
}
function SlipPreviewSheet({ slip, page, config }: { readonly slip: SlipPrintDocument; readonly page: SlipRenderedPage; readonly config: SlipPrintConfig }) {
  const title = resolveSlipTitle(slip, config), voidBanner = slipVoidNotice(slip), showPrice = (slip.kind === 'sales' && !config.hideSalesPrice) || (slip.kind === 'purchase' && !config.hidePurchasePrice);
  const totalCols = 4 + slip.slotCount + 1 + (showPrice ? 2 : 0), pxPerMm = 910 / 241;
  const tx = (config.offsetXMm * pxPerMm).toFixed(1), ty = (config.offsetYMm * pxPerMm).toFixed(1);
  const compact = slipBodyFontPt(slip, page) <= 8.5, subtotalLabel = formatSlipSubtotalLabel(slip, page, showPrice);
  return <article className={`slip-sheet ${config.viewMode === 'realistic' ? 'is-realistic' : 'is-print-only'}`} aria-label={`第 ${page.pageIndex + 1} 页打印预览`}>
    <SlipSprocketStrip side="left" /><SlipSprocketStrip side="right" />
    <div className="slip-printable" style={{ transform: `translate(${tx}px, ${ty}px)`, fontSize: compact ? '11.5px' : '12px', '--slip-row-h': compact ? '15.1px' : '17px', '--slip-size-font': showPrice ? '7.5pt' : '8pt' } as CSSProperties}>
      <div className="slip-head-bar"><div className="slip-title">{title}</div><span className="slip-pager">第 {page.pageIndex + 1} / {page.totalPages} 页</span></div>
      {voidBanner && <div className="slip-void-banner">{voidBanner}</div>}
      <div className="slip-meta">{slipMetadata(slip).map(([label, value]) => <div key={label} title={value}><strong>{label}：</strong>{value}</div>)}</div>
      <div className="slip-body">
        {page.isGoodsPage && <table className="slip-table"><colgroup>{slipColumnWidths(showPrice).map((width, index) => <col key={index} style={{ width: `${100 * width / SLIP_PRINTABLE_WIDTH_MM}%` }} />)}</colgroup><thead><tr><th>序</th><th>存货名称</th><th>款号</th><th>颜色/版型</th>{page.headerSizes.map((s, i) => <th key={i} className="slip-size-head">{s}</th>)}<th>数量</th>{showPrice && <><th>单价</th><th>金额</th></>}</tr></thead><tbody>
          {page.entries.length === 0 ? <tr><td colSpan={totalCols} className="slip-num">没有已记录明细</td></tr> : page.entries.map((entry, idx) => entry.kind === 'group'
            ? <tr key={`g-${idx}`} className="slip-sub-group"><td colSpan={4}>尺码组切换：{entry.label}</td>{entry.sizes.map((s, i) => <td key={i} className="slip-num slip-size-head">{s}</td>)}<td className="slip-num">小计</td>{showPrice && <><td className="slip-num">单价</td><td className="slip-num">金额</td></>}</tr>
            : <tr key={`r-${idx}`}><td className="slip-num">{entry.seq}</td><td className="slip-num" title={entry.row.productName}>{entry.row.productName}</td><td className="slip-num" title={entry.row.productCode}>{entry.row.productCode}</td><td className="slip-num" title={entry.row.colorLabel}>{entry.row.colorLabel}</td>{entry.row.quantities.map((q, i) => <td key={i} className="slip-num">{q}</td>)}<td className="slip-num slip-bold">{entry.row.rowQuantity}</td>{showPrice && <><td className="slip-num">{entry.row.unitPrice ?? ''}</td><td className="slip-num">{entry.row.rowAmount ?? ''}</td></>}</tr>)}
          <tr className="slip-bold"><td colSpan={4 + slip.slotCount} className="slip-subtotal-label">{subtotalLabel}</td><td className="slip-num">{page.pageQuantity}</td>{showPrice && <><td /><td className="slip-num">{page.pageAmountText ?? ''}</td></>}</tr>
        </tbody></table>}
        {showPrice && slip.sales && (page.settlements.length > 0 || page.isLastPage) && <>{!page.isGoodsPage && <div className="slip-settle-cont-title">收退款明细（续页）</div>}<div className="slip-sales-extra">{page.settlements.length > 0 ? <table className={`slip-table slip-settle${page.isGoodsPage ? '' : ' is-full'}`}><colgroup><col style={{ width: '10%' }} /><col style={{ width: '24%' }} /><col /><col style={{ width: '26%' }} /></colgroup><thead><tr><th>序号</th><th>结算方式</th><th>账号名称</th><th>收款金额</th></tr></thead><tbody>{page.settlements.map((s, idx) => <tr key={`s-${idx}`}><td className="slip-num">{s.seq}</td><td className="slip-num">{s.methodName}</td><td className="slip-num" title={s.accountName}>{s.accountName}</td><td className="slip-num">{s.amountText}</td></tr>)}</tbody></table> : <div />}{page.isLastPage && <div className="slip-amount-box"><div>整单商品金额：<strong>{slip.sales.grossAmountText}</strong></div><div>抹零优惠：<strong>{slip.sales.orderDiscountText}</strong>　应结金额：<strong>{slip.sales.netDueText}</strong></div></div>}</div></>}
        {page.isLastPage && slip.kind === 'transfer' && slip.transfer && <div className="slip-transfer-extra"><span>{slip.transfer.summaryText ? <><strong>商品汇总：</strong>{slip.transfer.summaryText}</> : null}</span><span><strong>整单调拨总数：</strong>{slip.totalQuantity} 件</span></div>}
        {page.isLastPage && slip.kind === 'purchase' && slip.purchase && <div className="slip-transfer-extra"><span><strong>数量汇总：</strong>{slip.purchase.qtySummaryText}</span>{showPrice && <span><strong>应付净额：</strong>¥{slip.purchase.totalAmountText}</span>}</div>}
      </div>
      {slip.kind === 'sales' && config.showAddress && config.addressText.trim() && <div className="slip-address slip-ellipsis">{config.addressText.trim()}</div>}
    </div>
  </article>;
}
function filename(document: DocumentOutput): string { return `${document.kind === 'sales' ? '销货单' : document.kind === 'purchase' ? '进货单' : '调拨单'}-${document.number.replace(/[<>:"/\\|?*\u0000-\u001f]/g, '_').slice(0, 100)}-v${document.version}.xlsx`; }
export function DocumentOutputActions({ sourceKey, getDocument, loadDocument, exportWorkbook, exportLabel = '导出', exportDisabled = false, exportDisabledReason, onExportError, unavailableReason = '保存并读取单据后可导出和打印', printFirst = false, hideExport = false, exportActionRef }: {
  readonly sourceKey: string; readonly getDocument?: () => DocumentOutput; readonly loadDocument?: (signal: AbortSignal) => Promise<DocumentOutput>;
  readonly exportWorkbook?: (signal: AbortSignal) => Promise<{ readonly filename: string; readonly bytes: Uint8Array<ArrayBuffer> }>;
  readonly exportLabel?: string; readonly exportDisabled?: boolean; readonly exportDisabledReason?: string; readonly onExportError?: (error: unknown) => void; readonly unavailableReason?: string;
  readonly printFirst?: boolean; readonly hideExport?: boolean; readonly exportActionRef?: { current: (() => void) | null };
}) {
  const enabled = !!(getDocument || loadDocument), current = useRef({ sourceKey, enabled }), pending = useRef<AbortController | null>(null);
  current.current = { sourceKey, enabled };
  const [loading, setLoading] = useState(false), [preview, setPreview] = useState<{ key: string; data: DocumentOutput } | null>(null), [config, setConfig] = useState<SlipPrintConfig>(() => readSlipPrintConfig()), [settingsOpen, setSettingsOpen] = useState(false);
  const [bridge, setBridge] = useState<LocalPrintBridgeStatus>({ connected: false, printers: [] }), [printing, setPrinting] = useState(false), [notice, setNotice] = useState<string | null>(null), [error, setError] = useState(false), [loadedHtml, setLoadedHtml] = useState('');
  const frame = useRef<HTMLIFrameElement>(null);
  useEffect(() => { setLoading(false); return () => { pending.current?.abort(); pending.current = null; }; }, [sourceKey, enabled]);
  async function withDocument(work: (data: DocumentOutput) => void) {
    if (!enabled || pending.current) return;
    if (getDocument) { try { work(getDocument()); } catch { setError(true); } return; }
    if (!loadDocument) return;
    const controller = new AbortController(); pending.current = controller; setLoading(true); setError(false);
    const active = () => !controller.signal.aborted && current.current.enabled && current.current.sourceKey === sourceKey;
    try { const data = await loadDocument(controller.signal); if (active()) work(data); } catch { if (active()) setError(true); } finally { if (pending.current === controller) { pending.current = null; setLoading(false); } }
  }
  const visible = enabled && preview?.key === sourceKey, slip = visible ? preview?.data.slipPrint : undefined;
  const pages = useMemo(() => (slip ? paginateSlipDocument(slip, config) : []), [slip, config]);
  const printHtml = useMemo(() => (visible && preview ? createDocumentPrintHtml(preview.data, config) : ''), [visible, preview, config]);
  const ready = visible && printHtml !== '' && loadedHtml === printHtml;
  const activePrinterName = resolveLocalPrinterName(config.printerName, bridge);
  const refreshBridge = async (signal?: AbortSignal) => {
    const status = await probeLocalPrintBridge(signal); if (signal?.aborted) return; setBridge(status);
    setConfig(prev => { const next = resolveLocalPrinterName(prev.printerName, status); return next && next !== prev.printerName ? { ...prev, printerName: next } : prev; });
  };
  useEffect(() => { if (!enabled || preview && preview.key !== sourceKey) { setPreview(null); setLoadedHtml(''); setError(false); setNotice(null); } }, [enabled, sourceKey, preview]);
  useEffect(() => { if (!visible) return; setNotice(null); const c = new AbortController(); void refreshBridge(c.signal); return () => c.abort(); }, [visible]);
  const browserPrint = () => { if (!visible || !ready || printing) return; try { if (!frame.current?.contentWindow) throw new Error(); frame.current.contentWindow.focus(); frame.current.contentWindow.print(); } catch { setError(true); } };
  const executePrint = async () => {
    if (!visible || !preview || printing) return;
    if (bridge.connected && slip) {
      const targetPrinter = activePrinterName;
      if (!targetPrinter) { setNotice('未检测到可用本机打印机，请先检查打印机或改用浏览器打印。'); return; }
      setPrinting(true); setNotice(null);
      try { await sendToLocalPrintBridge(buildLocalPrintBridgeRequest(slip, pages, config, targetPrinter)); setNotice(`已直接发送到「${targetPrinter}」（241×140mm，共 ${pages.length} 页）。`); }
      catch (err) { setNotice(err instanceof Error && err.name === 'AbortError' ? '本机打印小助手响应超时，任务可能已进入打印机队列。请先核对纸张是否已打出，避免重复打印；若确认未出纸，可点下方「改用浏览器打印窗口」。' : `${err instanceof Error ? err.message : '本机打印小助手发送失败'}，请核对打印机状态后重试，或点击「改用浏览器打印窗口」。`); }
      finally { setPrinting(false); }
      return;
    }
    browserPrint();
  };
  const executePrintRef = useRef(executePrint); executePrintRef.current = executePrint;
  useEffect(() => {
    if (!visible) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') { event.preventDefault(); setPreview(null); setLoadedHtml(''); return; }
      const tag = (event.target as HTMLElement | null)?.tagName;
      if (event.key === 'Enter' && !event.isComposing && event.keyCode !== 229 && tag !== 'INPUT' && tag !== 'TEXTAREA' && tag !== 'SELECT' && tag !== 'BUTTON' && tag !== 'SUMMARY') { event.preventDefault(); void executePrintRef.current(); }
    };
    window.addEventListener('keydown', onKey); return () => window.removeEventListener('keydown', onKey);
  }, [visible]);
  const downloadBytes = (bytes: Uint8Array<ArrayBuffer>, file: string) => {
    let url: string | null = null;
    try { url = URL.createObjectURL(new Blob([bytes], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' })); const link = document.createElement('a'); link.href = url; link.download = file; link.hidden = true; document.body.append(link); try { link.click(); } finally { link.remove(); } const completed = url; setTimeout(() => URL.revokeObjectURL(completed), 1000); url = null; setError(false); } catch { setError(true); } finally { if (url) URL.revokeObjectURL(url); }
  };
  const download = (data: DocumentOutput) => downloadBytes(createDocumentWorkbook(data), filename(data));
  const runExport = async () => {
    if (!exportWorkbook) { await withDocument(download); return; }
    if (!enabled || pending.current) return;
    const controller = new AbortController(); pending.current = controller; setLoading(true); setError(false);
    const active = () => !controller.signal.aborted && current.current.enabled && current.current.sourceKey === sourceKey;
    try { const result = await exportWorkbook(controller.signal); if (active()) downloadBytes(result.bytes, result.filename); } catch (err) { if (active()) { onExportError?.(err); setError(true); } } finally { if (pending.current === controller) { pending.current = null; setLoading(false); } }
  };
  if (exportActionRef) exportActionRef.current = (!enabled || loading || exportDisabled) ? null : () => { void runExport(); };
  const exportBtn = hideExport ? null : <UIButton type="button" className="iw-text-button" disabled={!enabled || loading || exportDisabled} title={!enabled ? unavailableReason : exportDisabled ? exportDisabledReason : undefined} onClick={() => void runExport()}>{loading && exportWorkbook ? '导出中…' : exportLabel}</UIButton>;
  const printBtn = <UIButton type="button" className="iw-text-button" disabled={!enabled || loading} title={!enabled ? unavailableReason : undefined} onClick={() => void withDocument(data => { setConfig(readSlipPrintConfig()); setSettingsOpen(false); setLoadedHtml(''); setPreview({ key: sourceKey, data }); setError(false); })}>打印</UIButton>;
  return <>{printFirst ? <>{printBtn}{exportBtn}</> : <>{exportBtn}{printBtn}</>}
    {loading && <span role="status">正在核对单据…</span>}{error && <span className="document-output-error" role="alert">单据输出未完成，请检查当前单据后重试。</span>}
    {visible && preview && (() => {
      const isTransfer = preview.data.kind === 'transfer', isPurchase = preview.data.kind === 'purchase';
      const currentRowsPerPage = isTransfer ? config.transferRowsPerPage : isPurchase ? config.purchaseRowsPerPage : config.salesRowsPerPage;
      return <StandardOverlay title={isTransfer ? '调拨单打印预览' : isPurchase ? '进货单打印预览' : '销货单打印预览'} label="单据打印预览" closeLabel="关闭打印预览" width="min(96vw, 1320px)" close={() => { setPreview(null); setLoadedHtml(''); }}>
      <div className="slip-preview-topbar">
        <div className="slip-preview-summary"><span>共 {pages.length || 1} 页 · 241×140mm（宽边进纸，每页最多 {currentRowsPerPage} 行）</span><span className={`slip-bridge-pill ${bridge.connected ? 'is-online' : ''}`}>{bridge.connected ? `小助手直出：${activePrinterName || '未检测到打印机'}` : bridge.outdated ? '需升级小助手（需要 v7，当前使用浏览器打印）' : '浏览器打印模式'}</span></div>
        <div className="slip-preview-actions">
          <div className="slip-view-switch" role="group" aria-label="预览模式"><button type="button" className={config.viewMode === 'print-only' ? 'is-active' : ''} onClick={() => setConfig(prev => ({ ...prev, viewMode: 'print-only' }))}>实际出纸线条</button><button type="button" className={config.viewMode === 'realistic' ? 'is-active' : ''} onClick={() => setConfig(prev => ({ ...prev, viewMode: 'realistic' }))}>拟真粉红联单</button></div>
          <UIButton type="button" className="iw-button" onClick={() => setSettingsOpen(open => !open)}>{settingsOpen ? '收起设置' : '打印与版面设置'}</UIButton>
          <UIButton type="button" className="iw-button iw-primary" disabled={printing || (!bridge.connected && !ready)} onClick={() => void executePrint()}>{printing ? '正在发送…' : bridge.connected ? '立即打印 (Enter)' : '打开打印窗口 (Enter)'}</UIButton>
        </div>
      </div>
      {notice && <div className="slip-preview-notice" role="status"><span>{notice}</span>{bridge.connected && !printing && <button type="button" className="slip-link-btn" onClick={browserPrint}>改用浏览器打印窗口</button>}</div>}
      <div className="slip-preview-body">
        <div className="slip-canvas-scroll">{slip ? pages.map((page, idx) => <div key={page.pageIndex} className="slip-page-wrap"><SlipPreviewSheet slip={slip} page={page} config={config} />{idx < pages.length - 1 && <div className="slip-tear-divider"><span>第 {idx + 1} 页结束 · 140mm 横向撕纸齿孔线 · 第 {idx + 2} 页开始</span></div>}</div>) : null}</div>
        {settingsOpen && <aside className="slip-settings-panel" aria-label="本机打印与版面设置">
          <div className="slip-settings-head"><strong>本机打印与版面设置</strong><span>配置保存在当前电脑</span></div>
          <section className="slip-settings-section"><div className="slip-settings-row"><strong>1. 本机默认打印机</strong><button type="button" className="slip-link-btn" onClick={() => void refreshBridge()}>重新检测</button></div>{bridge.connected ? <>{bridge.printers.length > 0 ? <select aria-label="本机默认打印机" value={activePrinterName} onChange={e => setConfig(prev => ({ ...prev, printerName: e.target.value }))}>{bridge.printers.map(p => <option key={p.name} value={p.name}>{p.name}{p.isDefault ? '（系统默认）' : ''}</option>)}</select> : <div className="slip-helper-box"><p>已连接本机打印小助手，但未检测到可用打印机，请先检查系统打印机设置或改用浏览器打印。</p></div>}<div className="slip-helper-btns">{bridge.canSelfUpdate && isLocalPrintHelperOutdated(bridge) && <button type="button" className="slip-link-btn" onClick={() => { setNotice('正在一键在线升级本机小助手…'); void selfUpdateLocalPrintHelper(bridge).then(st => { setBridge(st); setNotice(`本机小助手已在线升级至 v${st.version ?? ''} 并自动重启`); }).catch(err => setNotice(err instanceof Error ? err.message : '在线升级失败')); }}>一键在线升级</button>}<button type="button" className="slip-link-btn" onClick={() => downloadLocalPrintHelper('windows')}>更新 Windows 脚本</button><button type="button" className="slip-link-btn" onClick={() => { downloadLocalPrintHelper('macos'); setNotice(`Mac 脚本已下载，请在终端执行：${MAC_HELPER_INSTALL_COMMAND}`); }}>更新 Mac 脚本</button></div></> : <div className="slip-helper-box"><p>{bridge.outdated ? '当前使用浏览器打印。下载并运行下方安装脚本，升级到支持 241×140mm 的 v7 打印小助手。' : '未检测到本机打印小助手，当前走浏览器弹窗打印。仓库电脑安装一次小助手即可绑死针式机一键直出：'}</p><div className="slip-helper-btns"><button type="button" className="slip-mini-btn" onClick={() => downloadLocalPrintHelper('windows')}>下载 Windows 安装脚本</button><button type="button" className="slip-mini-btn" onClick={() => { downloadLocalPrintHelper('macos'); setNotice(`Mac 脚本已下载，请在终端执行：${MAC_HELPER_INSTALL_COMMAND}`); }}>下载 Mac 安装脚本</button></div><small className="slip-helper-tip">Mac 下载后在终端执行：<code>{MAC_HELPER_INSTALL_COMMAND}</code></small></div>}</section>
          <details className="slip-settings-section slip-offset-details"><summary className="slip-offset-summary"><strong>2. 针式机走纸微调（毫米）</strong><span className="slip-offset-badge">{config.offsetXMm.toFixed(1)} / {config.offsetYMm.toFixed(1)} mm ▾</span></summary><div className="slip-offset-body"><div className="slip-settings-row"><span>左右平移（防压孔边）</span><span>{config.offsetXMm > 0 ? '+' : ''}{config.offsetXMm.toFixed(1)} mm</span></div><input type="range" min={-3.5} max={3.5} step={0.5} value={config.offsetXMm} onChange={e => setConfig(prev => ({ ...prev, offsetXMm: Number(e.target.value) }))} /><div className="slip-settings-row"><span>上下平移（对齐撕边线）</span><span>{config.offsetYMm > 0 ? '+' : ''}{config.offsetYMm.toFixed(1)} mm</span></div><input type="range" min={-3.5} max={3.5} step={0.5} value={config.offsetYMm} onChange={e => setConfig(prev => ({ ...prev, offsetYMm: Number(e.target.value) }))} /><button type="button" className="slip-link-btn" onClick={() => setConfig(prev => ({ ...prev, offsetXMm: 0, offsetYMm: 0 }))}>偏移归零</button></div></details>
          <section className="slip-settings-section"><strong className="slip-section-title">3. 版面与内容开关</strong><div className="slip-settings-row"><span>每页最多打印商品行数</span><strong>{currentRowsPerPage} 行/页</strong></div><input type="range" min={4} max={isTransfer || isPurchase ? 20 : 15} step={1} value={currentRowsPerPage} onChange={e => { const val = Number(e.target.value); setConfig(prev => isTransfer ? { ...prev, transferRowsPerPage: val } : isPurchase ? { ...prev, purchaseRowsPerPage: val } : { ...prev, salesRowsPerPage: val }); }} />{!isTransfer && !isPurchase && <label className="slip-check-card"><input type="checkbox" checked={config.hideSalesPrice} onChange={e => setConfig(prev => ({ ...prev, hideSalesPrice: e.target.checked }))} /><span><strong>销货单隐藏单价、金额与收款</strong><small>只打款号、颜色和各尺码件数，不改动单据抬头</small></span></label>}{isPurchase && <label className="slip-check-card"><input type="checkbox" checked={config.hidePurchasePrice} onChange={e => setConfig(prev => ({ ...prev, hidePurchasePrice: e.target.checked }))} /><span><strong>进货单隐藏单价与金额</strong><small>仓库点货时不显示进货单价与应付金额，保留单据抬头</small></span></label>}</section>
          <section className="slip-settings-section"><strong className="slip-section-title">{isTransfer || isPurchase ? '4. 单据抬头' : '4. 单据抬头与底部地址'}</strong>{isTransfer ? <label className="slip-field"><span>调拨单抬头</span><input type="text" value={config.transferTitle} onChange={e => setConfig(prev => ({ ...prev, transferTitle: e.target.value }))} /></label> : isPurchase ? <label className="slip-field"><span>进货单抬头</span><input type="text" value={config.purchaseTitle} onChange={e => setConfig(prev => ({ ...prev, purchaseTitle: e.target.value }))} /></label> : <><label className="slip-field"><span>销货单抬头</span><input type="text" value={config.salesTitle} onChange={e => setConfig(prev => ({ ...prev, salesTitle: e.target.value }))} /></label><label className="slip-inline-check"><input type="checkbox" checked={config.showAddress} onChange={e => setConfig(prev => ({ ...prev, showAddress: e.target.checked }))} /><span>销货单底部打印仓库/门店地址电话</span></label><textarea rows={2} value={config.addressText} onChange={e => setConfig(prev => ({ ...prev, addressText: e.target.value }))} /></>}</section>
          <div className="slip-settings-footer"><UIButton type="button" className="iw-button iw-primary" onClick={() => { const saved = saveSlipPrintConfig(activePrinterName ? { ...config, printerName: activePrinterName } : config); setConfig(saved); setNotice('已保存为当前电脑的默认打印设置。'); }}>保存为本机默认</UIButton><UIButton type="button" className="iw-button" onClick={() => { const reset = resetSlipPrintConfig(), defPrinter = resolveLocalPrinterName('', bridge); setConfig(defPrinter ? { ...reset, printerName: defPrinter } : reset); setNotice('已恢复默认打印设置。'); }}>恢复默认</UIButton></div>
          {bridge.connected && <button type="button" className="slip-mini-btn slip-full-btn" disabled={printing || !ready} onClick={browserPrint}>改用浏览器打印窗口</button>}
        </aside>}
      </div>
      <iframe ref={frame} className="document-output-hidden-frame" title="已保存单据打印内容" sandbox="allow-same-origin allow-modals" srcDoc={printHtml} onLoad={() => { if (current.current.sourceKey === preview.key && current.current.enabled && frame.current?.getAttribute('srcdoc') === printHtml) setLoadedHtml(printHtml); }} />
    </StandardOverlay>;
    })()}
  </>;
}

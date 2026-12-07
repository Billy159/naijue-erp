import { useEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import { StandardOverlay } from './standard-overlay.tsx';
import type { DocumentOutput } from './document-output-contracts.ts';
import { createDocumentPrintHtml, formatSlipSubtotalLabel, paginateSlipDocument, readSlipPrintConfig, resetSlipPrintConfig, resolveSlipTitle, saveSlipPrintConfig, SLIP_PRINTABLE_WIDTH_MM, slipBodyFontPt, slipColumnWidths, slipMetadata, slipVoidNotice, type SlipPrintConfig, type SlipPrintDocument, type SlipRenderedPage } from './slip-print.ts';
import { buildLocalPrintBridgeRequest, downloadLocalPrintHelper, MAC_HELPER_INSTALL_COMMAND, probeLocalPrintBridge, resolveLocalPrinterName, sendToLocalPrintBridge, type LocalPrintBridgeStatus } from './local-print-bridge.ts';
import './document-output.css';
export { createDocumentPrintHtml };

const xmlHeader = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>';
const worksheetStart = xmlHeader + '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><cols><col min="1" max="32" width="22" customWidth="1"/></cols><sheetData>';
const worksheetEnd = '</sheetData></worksheet>';
function escapeXml(v: string): string {
  if (/[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffe\uffff]/u.test(v)) throw new TypeError('Unsupported output text.');
  for (const c of v) { const cp = c.codePointAt(0)!; if (cp >= 0xd800 && cp <= 0xdfff) throw new TypeError('Unpaired output surrogate.'); }
  return v.replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' })[c]!).replace(/\r/g, '&#13;');
}
function colName(i: number) { let n = ''; for (i++; i; i = Math.floor((i - 1) / 26)) n = String.fromCharCode(65 + (i - 1) % 26) + n; return n; }
function workbookCell(v: string | null, col: number, row: number): string {
  const t = v === null ? '未记录' : v; if (t.length > 32_767) throw new TypeError('Workbook cell text exceeded.');
  return `<c r="${colName(col)}${row}" t="inlineStr"><is><t xml:space="preserve">${escapeXml(t)}</t></is></c>`;
}
function workbookFiles(data: string): readonly (readonly [string, string])[] {
  const rel = 'http://schemas.openxmlformats.org/package/2006/relationships', off = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
  return [
    ['[Content_Types].xml', xmlHeader + '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/></Types>'],
    ['_rels/.rels', xmlHeader + `<Relationships xmlns="${rel}"><Relationship Id="rId1" Type="${off}/officeDocument" Target="xl/workbook.xml"/></Relationships>`],
    ['xl/workbook.xml', xmlHeader + `<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="${off}"><sheets><sheet name="已保存单据" sheetId="1" r:id="rId1"/></sheets></workbook>`],
    ['xl/_rels/workbook.xml.rels', xmlHeader + `<Relationships xmlns="${rel}"><Relationship Id="rId1" Type="${off}/worksheet" Target="worksheets/sheet1.xml"/></Relationships>`],
    ['xl/worksheets/sheet1.xml', worksheetStart + data + worksheetEnd],
  ];
}
const zipHdr = (len: number) => { const bytes = new Uint8Array(len); return { bytes, view: new DataView(bytes.buffer) }; };
function zipCrc(bytes: Uint8Array, v = 0xffffffff): number { for (const b of bytes) { v ^= b; for (let i = 0; i < 8; i++) v = (v >>> 1) ^ ((v & 1) ? 0xedb88320 : 0); } return v; }
function zipEntry(name: Uint8Array, size: number, crc: number, off: number) {
  const l = zipHdr(30), e = zipHdr(46);
  l.view.setUint32(0, 0x04034b50, true); l.view.setUint16(4, 20, true); l.view.setUint16(6, 0x0800, true); l.view.setUint16(12, 33, true); l.view.setUint32(14, crc, true); l.view.setUint32(18, size, true); l.view.setUint32(22, size, true); l.view.setUint16(26, name.length, true);
  e.view.setUint32(0, 0x02014b50, true); e.view.setUint16(4, 20, true); e.view.setUint16(6, 20, true); e.view.setUint16(8, 0x0800, true); e.view.setUint16(14, 33, true); e.view.setUint32(16, crc, true); e.view.setUint32(20, size, true); e.view.setUint32(24, size, true); e.view.setUint16(28, name.length, true); e.view.setUint32(42, off, true);
  return { local: l.bytes, entry: e.bytes };
}
function zipEnd(count: number, dirSize: number, off: number): Uint8Array<ArrayBuffer> {
  const e = zipHdr(22); e.view.setUint32(0, 0x06054b50, true); e.view.setUint16(8, count, true); e.view.setUint16(10, count, true); e.view.setUint32(12, dirSize, true); e.view.setUint32(16, off, true); return e.bytes;
}
export function createDocumentWorkbook(doc: DocumentOutput): Uint8Array<ArrayBuffer> {
  if (!doc.id || !Number.isSafeInteger(doc.version) || doc.version < 1) throw new TypeError('Saved document required.');
  for (const s of doc.sections) if (s.rows.some(r => r.length !== s.columns.length)) throw new TypeError('Incomplete output row.');
  return createWorkbookRows([[doc.title], ...doc.metadata, [], ...doc.sections.flatMap(s => [[s.title], s.columns, ...s.rows, []]), ...doc.totals, [], ...doc.notes.map(n => [n])]);
}
export function createWorkbookRows(rows: readonly (readonly (string | null)[])[]): Uint8Array<ArrayBuffer> {
  if (rows.length > 1_048_576 || rows.some(r => r.length > 16_384)) throw new TypeError('Workbook dimensions exceeded.');
  const enc = new TextEncoder(), locals: Uint8Array[] = [], central: Uint8Array[] = [], files = workbookFiles(rows.map((r, i) => `<row r="${i + 1}">${r.map((v, c) => workbookCell(v, c, i + 1)).join('')}</row>`).join(''));
  let off = 0;
  for (const [fn, content] of files) { const name = enc.encode(fn), data = enc.encode(content), h = zipEntry(name, data.length, (zipCrc(data) ^ 0xffffffff) >>> 0, off); locals.push(h.local, name, data); central.push(h.entry, name); off += 30 + name.length + data.length; }
  const dirSize = central.reduce((s, x) => s + x.length, 0), end = zipEnd(files.length, dirSize, off), res = new Uint8Array(off + dirSize + end.length);
  let at = 0; for (const p of [...locals, ...central, end]) { res.set(p, at); at += p.length; } return res;
}
const SlipSprocketStrip = ({ side }: { readonly side: 'left' | 'right' }) => <div className={`slip-sprocket ${side}`} aria-hidden="true">{Array.from({ length: 11 }, (_, i) => <span key={i} className="slip-hole" />)}<span className="slip-safe-label">{side === 'left' ? '左禁打区 17mm' : '右安全留白 44mm'}</span></div>;
function SlipPreviewSheet({ slip, page, config }: { readonly slip: SlipPrintDocument; readonly page: SlipRenderedPage; readonly config: SlipPrintConfig }) {
  const title = resolveSlipTitle(slip, config), voidBanner = slipVoidNotice(slip), showPrice = slip.kind === 'sales' && !config.hideSalesPrice;
  const totalCols = 4 + slip.slotCount + 1 + (showPrice ? 2 : 0), pxPerMm = 910 / 241, tx = (config.offsetXMm * pxPerMm).toFixed(1), ty = (config.offsetYMm * pxPerMm).toFixed(1);
  const compact = slipBodyFontPt(slip, page) <= 8.5, subtotalLabel = formatSlipSubtotalLabel(slip, page, showPrice);
  return <article className={`slip-sheet ${config.viewMode === 'realistic' ? 'is-realistic' : 'is-print-only'}`} aria-label={`第 ${page.pageIndex + 1} 页打印预览`}>
    <SlipSprocketStrip side="left" /><SlipSprocketStrip side="right" />
    <div className="slip-printable" style={{ transform: `translate(${tx}px, ${ty}px)`, fontSize: compact ? '11.5px' : '12px', '--slip-row-h': compact ? '15.1px' : '17px', '--slip-size-font': showPrice ? '7.5pt' : '8pt' } as CSSProperties}>
      <div className="slip-head-bar"><div className="slip-title">{title}</div><span className="slip-pager">第 {page.pageIndex + 1} / {page.totalPages} 页</span></div>
      {voidBanner && <div className="slip-void-banner">{voidBanner}</div>}
      <div className="slip-meta">{slipMetadata(slip).map(([l, v]) => <div key={l} title={v}><strong>{l}：</strong>{v}</div>)}</div>
      <div className="slip-body">
        {page.isGoodsPage && <table className="slip-table"><colgroup>{slipColumnWidths(showPrice).map((w, i) => <col key={i} style={{ width: `${100 * w / SLIP_PRINTABLE_WIDTH_MM}%` }} />)}</colgroup><thead><tr><th>序</th><th>存货名称</th><th>款号</th><th>颜色/版型</th>{page.headerSizes.map((s, i) => <th key={i} className="slip-size-head">{s}</th>)}<th>数量</th>{showPrice && <><th>单价</th><th>金额</th></>}</tr></thead><tbody>
          {!page.entries.length ? <tr><td colSpan={totalCols} className="slip-num">没有已记录明细</td></tr> : page.entries.map((e, i) => e.kind === 'group'
            ? <tr key={`g-${i}`} className="slip-sub-group"><td colSpan={4}>尺码组切换：{e.label}</td>{e.sizes.map((s, j) => <td key={j} className="slip-num slip-size-head">{s}</td>)}<td className="slip-num">小计</td>{showPrice && <><td className="slip-num">单价</td><td className="slip-num">金额</td></>}</tr>
            : <tr key={`r-${i}`}><td className="slip-num">{e.seq}</td><td className="slip-num" title={e.row.productName}>{e.row.productName}</td><td className="slip-num" title={e.row.productCode}>{e.row.productCode}</td><td className="slip-num" title={e.row.colorLabel}>{e.row.colorLabel}</td>{e.row.quantities.map((q, j) => <td key={j} className="slip-num">{q}</td>)}<td className="slip-num slip-bold">{e.row.rowQuantity}</td>{showPrice && <><td className="slip-num">{e.row.unitPrice ?? ''}</td><td className="slip-num">{e.row.rowAmount ?? ''}</td></>}</tr>)}
          <tr className="slip-bold"><td colSpan={4 + slip.slotCount} className="slip-subtotal-label">{subtotalLabel}</td><td className="slip-num">{page.pageQuantity}</td>{showPrice && <><td /><td className="slip-num">{page.pageAmountText ?? ''}</td></>}</tr>
        </tbody></table>}
        {showPrice && slip.sales && (page.settlements.length > 0 || page.isLastPage) && <>{!page.isGoodsPage && <div className="slip-settle-cont-title">收退款明细（续页）</div>}<div className="slip-sales-extra">{page.settlements.length > 0 ? <table className={`slip-table slip-settle${page.isGoodsPage ? '' : ' is-full'}`}><colgroup><col style={{ width: '10%' }} /><col style={{ width: '24%' }} /><col /><col style={{ width: '26%' }} /></colgroup><thead><tr><th>序号</th><th>结算方式</th><th>账号名称</th><th>收款金额</th></tr></thead><tbody>{page.settlements.map((s, i) => <tr key={`s-${i}`}><td className="slip-num">{s.seq}</td><td className="slip-num">{s.methodName}</td><td className="slip-num" title={s.accountName}>{s.accountName}</td><td className="slip-num">{s.amountText}</td></tr>)}</tbody></table> : <div />}{page.isLastPage && <div className="slip-amount-box"><div>整单商品金额：<strong>{slip.sales.grossAmountText}</strong></div><div>抹零优惠：<strong>{slip.sales.orderDiscountText}</strong>　应结金额：<strong>{slip.sales.netDueText}</strong></div></div>}</div></>}
        {page.isLastPage && slip.kind === 'transfer' && slip.transfer && <div className="slip-transfer-extra"><span>{slip.transfer.summaryText ? <><strong>商品汇总：</strong>{slip.transfer.summaryText}</> : null}</span><span><strong>整单调拨总数：</strong>{slip.totalQuantity} 件</span></div>}
      </div>
      {slip.kind === 'sales' && config.showAddress && config.addressText.trim() && <div className="slip-address slip-ellipsis">{config.addressText.trim()}</div>}
    </div>
  </article>;
}
const docFilename = (d: DocumentOutput) => `${d.kind === 'sales' ? '销货单' : '调拨单'}-${d.number.replace(/[<>:"/\\|?*\u0000-\u001f]/g, '_').slice(0, 100)}-v${d.version}.xlsx`;
export function DocumentOutputActions({ sourceKey, getDocument, loadDocument, unavailableReason = '保存并读取单据后可导出和打印' }: { readonly sourceKey: string; readonly getDocument?: () => DocumentOutput; readonly loadDocument?: (signal: AbortSignal) => Promise<DocumentOutput>; readonly unavailableReason?: string }) {
  const enabled = !!(getDocument || loadDocument), cur = useRef({ sourceKey, enabled }), pending = useRef<AbortController | null>(null);
  cur.current = { sourceKey, enabled };
  const [loading, setLoading] = useState(false), [preview, setPreview] = useState<{ key: string; data: DocumentOutput } | null>(null), [config, setConfig] = useState<SlipPrintConfig>(() => readSlipPrintConfig()), [settingsOpen, setSettingsOpen] = useState(false);
  const [bridge, setBridge] = useState<LocalPrintBridgeStatus>({ connected: false, printers: [] }), [printing, setPrinting] = useState(false), [notice, setNotice] = useState<string | null>(null), [error, setError] = useState(false), [loadedHtml, setLoadedHtml] = useState('');
  const frame = useRef<HTMLIFrameElement>(null);
  useEffect(() => { setLoading(false); return () => { pending.current?.abort(); pending.current = null; }; }, [sourceKey, enabled]);
  async function withDoc(work: (d: DocumentOutput) => void) {
    if (!enabled || pending.current) return;
    if (getDocument) { try { work(getDocument()); } catch { setError(true); } return; }
    if (!loadDocument) return;
    const ctrl = new AbortController(); pending.current = ctrl; setLoading(true); setError(false);
    const active = () => !ctrl.signal.aborted && cur.current.enabled && cur.current.sourceKey === sourceKey;
    try { const data = await loadDocument(ctrl.signal); if (active()) work(data); } catch { if (active()) setError(true); } finally { if (pending.current === ctrl) { pending.current = null; setLoading(false); } }
  }
  const visible = enabled && preview?.key === sourceKey, slip = visible ? preview?.data.slipPrint : undefined;
  const pages = useMemo(() => slip ? paginateSlipDocument(slip, config) : [], [slip, config]);
  const printHtml = useMemo(() => visible && preview ? createDocumentPrintHtml(preview.data, config) : '', [visible, preview, config]);
  const ready = visible && printHtml !== '' && loadedHtml === printHtml, activePrinter = resolveLocalPrinterName(config.printerName, bridge);
  const refreshBridge = async (signal?: AbortSignal) => {
    const status = await probeLocalPrintBridge(signal); if (signal?.aborted) return; setBridge(status);
    setConfig(prev => { const next = resolveLocalPrinterName(prev.printerName, status); return next && next !== prev.printerName ? { ...prev, printerName: next } : prev; });
  };
  useEffect(() => { if (!enabled || preview && preview.key !== sourceKey) { setPreview(null); setLoadedHtml(''); setError(false); setNotice(null); } }, [enabled, sourceKey, preview]);
  useEffect(() => { if (!visible) return; setNotice(null); const c = new AbortController(); void refreshBridge(c.signal); return () => c.abort(); }, [visible]);
  const browserPrint = () => { if (!visible || !ready || printing) return; try { if (!frame.current?.contentWindow) throw Error(); frame.current.contentWindow.focus(); frame.current.contentWindow.print(); } catch { setError(true); } };
  const executePrint = async () => {
    if (!visible || !preview || printing) return;
    if (bridge.connected && slip) {
      if (!activePrinter) { setNotice('未检测到可用本机打印机，请先检查打印机或改用浏览器打印。'); return; }
      setPrinting(true); setNotice(null);
      try { await sendToLocalPrintBridge(buildLocalPrintBridgeRequest(slip, pages, config, activePrinter)); setNotice(`已直接发送到「${activePrinter}」（241×140mm，共 ${pages.length} 页）。`); }
      catch (e) { setNotice(e instanceof Error && e.name === 'AbortError' ? '本机打印小助手响应超时，任务可能已进入打印机队列。请先核对纸张是否已打出，避免重复打印；若确认未出纸，可点下方「改用浏览器打印窗口」。' : `${e instanceof Error ? e.message : '本机打印小助手发送失败'}，请核对打印机状态后重试，或点击「改用浏览器打印窗口」。`); }
      finally { setPrinting(false); }
      return;
    }
    browserPrint();
  };
  const execRef = useRef(executePrint); execRef.current = executePrint;
  useEffect(() => {
    if (!visible) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') { e.preventDefault(); setPreview(null); setLoadedHtml(''); return; }
      if (e.key === 'Enter' && !e.isComposing && e.keyCode !== 229 && !['INPUT', 'TEXTAREA', 'SELECT', 'BUTTON', 'SUMMARY'].includes((e.target as HTMLElement | null)?.tagName ?? '')) { e.preventDefault(); void execRef.current(); }
    };
    window.addEventListener('keydown', onKey); return () => window.removeEventListener('keydown', onKey);
  }, [visible]);
  const download = (d: DocumentOutput) => {
    let url: string | null = null;
    try { url = URL.createObjectURL(new Blob([createDocumentWorkbook(d)], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' })); const a = document.createElement('a'); a.href = url; a.download = docFilename(d); a.hidden = true; document.body.append(a); try { a.click(); } finally { a.remove(); } const done = url; setTimeout(() => URL.revokeObjectURL(done), 1000); url = null; setError(false); }
    catch { setError(true); } finally { if (url) URL.revokeObjectURL(url); }
  };
  return <><button type="button" className="btn iw-text-button" disabled={!enabled || loading} title={!enabled ? unavailableReason : undefined} onClick={() => void withDoc(download)}>导出</button>
    <button type="button" className="btn iw-text-button" disabled={!enabled || loading} title={!enabled ? unavailableReason : undefined} onClick={() => void withDoc(d => { setConfig(readSlipPrintConfig()); setSettingsOpen(false); setLoadedHtml(''); setPreview({ key: sourceKey, data: d }); setError(false); })}>打印</button>
    {loading && <span role="status">正在核对单据…</span>}{error && <span className="document-output-error" role="alert">单据输出未完成，请检查当前单据后重试。</span>}
    {visible && preview && (() => {
      const isTransfer = preview.data.kind === 'transfer', rowsPerPage = isTransfer ? config.transferRowsPerPage : config.salesRowsPerPage;
      return <StandardOverlay title={isTransfer ? '调拨单打印预览' : '销货单打印预览'} label="单据打印预览" closeLabel="关闭打印预览" width="min(96vw, 1320px)" close={() => { setPreview(null); setLoadedHtml(''); }}>
        <div className="slip-preview-topbar">
          <div className="slip-preview-summary"><span>共 {pages.length || 1} 页 · 241×140mm（宽边进纸，每页最多 {rowsPerPage} 行）</span><span className={`slip-bridge-pill ${bridge.connected ? 'is-online' : ''}`}>{bridge.connected ? `小助手直出：${activePrinter || '未检测到打印机'}` : bridge.outdated ? '需升级小助手（需要 v7，当前使用浏览器打印）' : '浏览器打印模式'}</span></div>
          <div className="slip-preview-actions">
            <div className="slip-view-switch" role="group" aria-label="预览模式"><button type="button" className={config.viewMode === 'print-only' ? 'is-active' : ''} onClick={() => setConfig(p => ({ ...p, viewMode: 'print-only' }))}>实际出纸线条</button><button type="button" className={config.viewMode === 'realistic' ? 'is-active' : ''} onClick={() => setConfig(p => ({ ...p, viewMode: 'realistic' }))}>拟真粉红联单</button></div>
            <button type="button" className="btn iw-button" onClick={() => setSettingsOpen(o => !o)}>{settingsOpen ? '收起设置' : '打印与版面设置'}</button>
            <button type="button" className="btn primary iw-button iw-primary" disabled={printing || (!bridge.connected && !ready)} onClick={() => void executePrint()}>{printing ? '正在发送…' : bridge.connected ? '立即打印 (Enter)' : '打开打印窗口 (Enter)'}</button>
          </div>
        </div>
        {notice && <div className="slip-preview-notice" role="status"><span>{notice}</span>{bridge.connected && !printing && <button type="button" className="slip-link-btn" onClick={browserPrint}>改用浏览器打印窗口</button>}</div>}
        <div className="slip-preview-body">
          <div className="slip-canvas-scroll">{slip ? pages.map((p, i) => <div key={p.pageIndex} className="slip-page-wrap"><SlipPreviewSheet slip={slip} page={p} config={config} />{i < pages.length - 1 && <div className="slip-tear-divider"><span>第 {i + 1} 页结束 · 140mm 横向撕纸齿孔线 · 第 {i + 2} 页开始</span></div>}</div>) : null}</div>
          {settingsOpen && <aside className="slip-settings-panel" aria-label="本机打印与版面设置">
            <div className="slip-settings-head"><strong>本机打印与版面设置</strong><span>配置保存在当前电脑</span></div>
            <section className="slip-settings-section"><div className="slip-settings-row"><strong>1. 本机默认打印机</strong><button type="button" className="slip-link-btn" onClick={() => void refreshBridge()}>重新检测</button></div>{bridge.connected ? <>{bridge.printers.length > 0 ? <select aria-label="本机默认打印机" value={activePrinter} onChange={e => setConfig(p => ({ ...p, printerName: e.target.value }))}>{bridge.printers.map(p => <option key={p.name} value={p.name}>{p.name}{p.isDefault ? '（系统默认）' : ''}</option>)}</select> : <div className="slip-helper-box"><p>已连接本机打印小助手，但未检测到可用打印机，请先检查系统打印机设置或改用浏览器打印。</p></div>}<div className="slip-helper-btns"><button type="button" className="slip-link-btn" onClick={() => downloadLocalPrintHelper('windows')}>更新 Windows 脚本</button><button type="button" className="slip-link-btn" onClick={() => { downloadLocalPrintHelper('macos'); setNotice(`Mac 脚本已下载，请在终端执行：${MAC_HELPER_INSTALL_COMMAND}`); }}>更新 Mac 脚本</button></div></> : <div className="slip-helper-box"><p>{bridge.outdated ? '当前使用浏览器打印。下载并运行下方安装脚本，升级到支持 241×140mm 的 v7 打印小助手。' : '未检测到本机打印小助手，当前走浏览器弹窗打印。仓库电脑安装一次小助手即可绑死针式机一键直出：'}</p><div className="slip-helper-btns"><button type="button" className="slip-mini-btn" onClick={() => downloadLocalPrintHelper('windows')}>下载 Windows 安装脚本</button><button type="button" className="slip-mini-btn" onClick={() => { downloadLocalPrintHelper('macos'); setNotice(`Mac 脚本已下载，请在终端执行：${MAC_HELPER_INSTALL_COMMAND}`); }}>下载 Mac 安装脚本</button></div><small className="slip-helper-tip">Mac 下载后在终端执行：<code>{MAC_HELPER_INSTALL_COMMAND}</code></small></div>}</section>
            <details className="slip-settings-section slip-offset-details"><summary className="slip-offset-summary"><strong>2. 针式机走纸微调（毫米）</strong><span className="slip-offset-badge">{config.offsetXMm.toFixed(1)} / {config.offsetYMm.toFixed(1)} mm ▾</span></summary><div className="slip-offset-body"><div className="slip-settings-row"><span>左右平移（防压孔边）</span><span>{config.offsetXMm > 0 ? '+' : ''}{config.offsetXMm.toFixed(1)} mm</span></div><input type="range" min={-3.5} max={3.5} step={0.5} value={config.offsetXMm} onChange={e => setConfig(p => ({ ...p, offsetXMm: Number(e.target.value) }))} /><div className="slip-settings-row"><span>上下平移（对齐撕边线）</span><span>{config.offsetYMm > 0 ? '+' : ''}{config.offsetYMm.toFixed(1)} mm</span></div><input type="range" min={-3.5} max={3.5} step={0.5} value={config.offsetYMm} onChange={e => setConfig(p => ({ ...p, offsetYMm: Number(e.target.value) }))} /><button type="button" className="slip-link-btn" onClick={() => setConfig(p => ({ ...p, offsetXMm: 0, offsetYMm: 0 }))}>偏移归零</button></div></details>
            <section className="slip-settings-section"><strong className="slip-section-title">3. 版面与内容开关</strong><div className="slip-settings-row"><span>每页最多打印商品行数</span><strong>{rowsPerPage} 行/页</strong></div><input type="range" min={4} max={isTransfer ? 20 : 15} step={1} value={rowsPerPage} onChange={e => { const val = Number(e.target.value); setConfig(p => isTransfer ? { ...p, transferRowsPerPage: val } : { ...p, salesRowsPerPage: val }); }} />{!isTransfer && <label className="slip-check-card"><input type="checkbox" checked={config.hideSalesPrice} onChange={e => setConfig(p => ({ ...p, hideSalesPrice: e.target.checked }))} /><span><strong>销货单隐藏单价、金额与收款</strong><small>只打款号、颜色和各尺码件数，不改动单据抬头</small></span></label>}</section>
            <section className="slip-settings-section"><strong className="slip-section-title">{isTransfer ? '4. 单据抬头' : '4. 单据抬头与底部地址'}</strong>{isTransfer ? <label className="slip-field"><span>调拨单抬头</span><input type="text" value={config.transferTitle} onChange={e => setConfig(p => ({ ...p, transferTitle: e.target.value }))} /></label> : <><label className="slip-field"><span>销货单抬头</span><input type="text" value={config.salesTitle} onChange={e => setConfig(p => ({ ...p, salesTitle: e.target.value }))} /></label><label className="slip-inline-check"><input type="checkbox" checked={config.showAddress} onChange={e => setConfig(p => ({ ...p, showAddress: e.target.checked }))} /><span>销货单底部打印仓库/门店地址电话</span></label><textarea rows={2} value={config.addressText} onChange={e => setConfig(p => ({ ...p, addressText: e.target.value }))} /></>}</section>
            <div className="slip-settings-footer"><button type="button" className="btn primary iw-button iw-primary" onClick={() => { setConfig(saveSlipPrintConfig(activePrinter ? { ...config, printerName: activePrinter } : config)); setNotice('已保存为当前电脑的默认打印设置。'); }}>保存为本机默认</button><button type="button" className="btn iw-button" onClick={() => { const r = resetSlipPrintConfig(), dp = resolveLocalPrinterName('', bridge); setConfig(dp ? { ...r, printerName: dp } : r); setNotice('已恢复默认打印设置。'); }}>恢复默认</button></div>
            {bridge.connected && <button type="button" className="slip-mini-btn slip-full-btn" disabled={printing || !ready} onClick={browserPrint}>改用浏览器打印窗口</button>}
          </aside>}
        </div>
        <iframe ref={frame} className="document-output-hidden-frame" title="已保存单据打印内容" sandbox="allow-same-origin allow-modals" srcDoc={printHtml} onLoad={() => { if (cur.current.sourceKey === preview.key && cur.current.enabled && frame.current?.getAttribute('srcdoc') === printHtml) setLoadedHtml(printHtml); }} />
      </StandardOverlay>;
    })()}
  </>;
}

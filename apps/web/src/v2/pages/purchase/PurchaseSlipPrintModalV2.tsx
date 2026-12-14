import { useEffect, useMemo, useRef, useState } from 'react';
import { Slider, Switch } from '@arco-design/web-react';
import { purchaseDocumentOutput } from '../../../components/document-output-contracts.ts';
import {
  buildLocalPrintBridgeRequest, downloadLocalPrintHelper, isLocalPrintHelperOutdated, MAC_HELPER_INSTALL_COMMAND,
  probeLocalPrintBridge, resolveLocalPrinterName, selfUpdateLocalPrintHelper, sendToLocalPrintBridge, type LocalPrintBridgeStatus,
} from '../../../components/local-print-bridge.ts';
import {
  createDocumentPrintHtml, formatSlipSubtotalLabel, paginateSlipDocument, readSlipPrintConfig, resetSlipPrintConfig,
  resolveSlipTitle, saveSlipPrintConfig, slipMetadata, slipVoidNotice, type SlipPrintConfig, type SlipPrintDocument, type SlipRenderedPage,
} from '../../../components/slip-print.ts';
import type { PurchaseDetailDto } from '../../../purchases/contracts.ts';
import { UiAlertBar, UiButton, UiFilterInput, UiModal, UiSelect } from '../../ui/index.ts';

function PurchaseSlipPagePreview(p: { slip: SlipPrintDocument; page: SlipRenderedPage; title: string; meta: readonly { readonly label: string; readonly value: string }[]; voidBanner: string | null; showPrice: boolean; offsetXMm: number; offsetYMm: number }) {
  const headerSizes = p.page.headerSizes.length > 0 ? p.page.headerSizes : ['160/XS', '165/S', '170/M', '175/L', '180/XL', '185/2XL', '190/3XL', '195/4XL', '200/5XL', '205/6XL', '无尺码'];
  const pxPerMm = 860 / 241, tx = (p.offsetXMm * pxPerMm).toFixed(1), ty = (p.offsetYMm * pxPerMm).toFixed(1);
  const subtotalLabel = formatSlipSubtotalLabel(p.slip, p.page, p.showPrice);
  const fmtHead = (s: string) => (s.includes('\n') ? s : s.replace('/', '/\n'));

  return (
    <div className="nj-theme nj-slip-canvas">
      <article className="nj-slip-sheet" aria-label={`进货单第 ${p.page.pageIndex + 1} 页针式联单打印预览`}>
        <div className="nj-slip-guide is-left" aria-hidden="true"><span>左禁打区 17mm</span></div>
        <div className="nj-slip-guide is-right" aria-hidden="true"><span>右安全留白 44mm</span></div>
        <div className="nj-slip-printable" style={{ transform: `translate(${tx}px, ${ty}px)` }}>
          <div className="nj-slip-head"><h4 className="nj-slip-title">{p.title}</h4><span className="nj-slip-pager">第 {p.page.pageIndex + 1} / {p.page.totalPages} 页</span></div>
          {p.voidBanner ? <div className="nj-slip-void">{p.voidBanner}</div> : null}
          <div className="nj-slip-meta">{p.meta.map(it => <div key={it.label} className="nj-slip-meta-item" title={it.value}><strong>{it.label}：</strong><span>{it.value || '—'}</span></div>)}</div>
          <table className={`nj-slip-table pu-slip-table${p.showPrice ? ' has-price' : ''}`}>
            <colgroup>
              <col className="nj-slip-c-seq" /><col className="nj-slip-c-name" /><col className="nj-slip-c-code" /><col className="nj-slip-c-spec" />
              {headerSizes.map((_, i) => <col key={i} className="nj-slip-c-size" />)}
              <col className="nj-slip-c-qty" />
              {p.showPrice ? <><col className="pu-slip-c-price" /><col className="pu-slip-c-amount" /></> : null}
            </colgroup>
            <thead>
              <tr>
                <th>序</th><th>存货名称</th><th>款号</th><th>颜色/版型</th>
                {headerSizes.map((s, i) => <th key={i} className="nj-slip-size-th">{fmtHead(s)}</th>)}
                <th>数量</th>{p.showPrice ? <><th>单价</th><th>金额</th></> : null}
              </tr>
            </thead>
            <tbody>
              {p.page.entries.length === 0 ? (
                <tr><td colSpan={5 + headerSizes.length + (p.showPrice ? 2 : 0)} className="nj-slip-empty">没有已记录明细</td></tr>
              ) : p.page.entries.map((entry, idx) => entry.kind === 'group' ? (
                <tr key={`g-${idx}`} className="nj-slip-group-row">
                  <td colSpan={4} className="is-left">尺码组切换：{entry.label}</td>
                  {headerSizes.map((_, i) => <td key={i} className="nj-slip-size-th">{fmtHead(entry.sizes[i] ?? '')}</td>)}
                  <td>小计</td>{p.showPrice ? <><td>单价</td><td>金额</td></> : null}
                </tr>
              ) : (
                <tr key={`r-${idx}`}>
                  <td>{entry.seq}</td><td className="is-left" title={entry.row.productName}>{entry.row.productName}</td>
                  <td title={entry.row.productCode}>{entry.row.productCode}</td><td title={entry.row.colorLabel}>{entry.row.colorLabel}</td>
                  {headerSizes.map((_, i) => <td key={i}>{entry.row.quantities[i] || ''}</td>)}
                  <td className="is-bold">{entry.row.rowQuantity}</td>
                  {p.showPrice ? <><td>{entry.row.unitPrice ?? ''}</td><td>{entry.row.rowAmount ?? ''}</td></> : null}
                </tr>
              ))}
              <tr className="nj-slip-total-row">
                <td colSpan={4 + headerSizes.length} className="is-right">{subtotalLabel}</td>
                <td className="is-bold">{p.page.pageQuantity}</td>
                {p.showPrice ? <><td /><td className="is-bold">{p.page.pageAmountText ?? ''}</td></> : null}
              </tr>
            </tbody>
          </table>
          {p.page.isLastPage && p.slip.purchase ? (
            <div className="nj-slip-foot">
              <span><strong>数量汇总：</strong>{p.slip.purchase.qtySummaryText}</span>
              {p.showPrice ? <span><strong>应付净额：</strong>¥{p.slip.purchase.totalAmountText}</span> : null}
            </div>
          ) : null}
        </div>
      </article>
    </div>
  );
}

export function PurchaseSlipPrintModalV2(p: { visible: boolean; detail: PurchaseDetailDto | null; onClose: () => void }) {
  const [config, setConfig] = useState<SlipPrintConfig>(() => readSlipPrintConfig());
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [bridge, setBridge] = useState<LocalPrintBridgeStatus>({ connected: false, printers: [] });
  const [detecting, setDetecting] = useState(false);
  const [detectStatus, setDetectStatus] = useState('');
  const [printing, setPrinting] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [loadedHtml, setLoadedHtml] = useState('');
  const frameRef = useRef<HTMLIFrameElement>(null);

  const output = useMemo(() => (p.visible && p.detail ? purchaseDocumentOutput(p.detail) : null), [p.visible, p.detail]);
  const slip = output?.slipPrint;
  const pages = useMemo(() => (slip ? paginateSlipDocument(slip, config) : []), [slip, config]);
  const printHtml = useMemo(() => (output ? createDocumentPrintHtml(output, config) : ''), [output, config]);
  const ready = Boolean(p.visible && printHtml && loadedHtml === printHtml);
  const activePrinter = resolveLocalPrinterName(config.printerName, bridge);
  const isMac = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/i.test(navigator.userAgent);

  const refreshBridge = async (signal?: AbortSignal, showHint = false) => {
    if (showHint) setDetecting(true);
    try {
      const st = await probeLocalPrintBridge(signal);
      if (signal?.aborted) return;
      setBridge(st);
      setConfig(prev => { const next = resolveLocalPrinterName(prev.printerName, st); return next && next !== prev.printerName ? { ...prev, printerName: next } : prev; });
      if (showHint) setDetectStatus(st.connected ? `已重新检测（发现 ${st.printers.length} 台打印机）` : '未检测到本机打印小助手');
    } finally { if (showHint && !signal?.aborted) setDetecting(false); }
  };

  useEffect(() => {
    if (!p.visible) return;
    setConfig(readSlipPrintConfig()); setSettingsOpen(false); setNotice(null); setDetectStatus(''); setLoadedHtml('');
    const ctrl = new AbortController(); void refreshBridge(ctrl.signal, false); return () => ctrl.abort();
  }, [p.visible, p.detail?.document.header.id, p.detail?.document.header.version]);

  const browserPrint = () => {
    if (!p.visible || !ready || printing) return;
    try { frameRef.current?.contentWindow?.focus(); frameRef.current?.contentWindow?.print(); }
    catch { setNotice('无法打开浏览器打印窗口，请重试。'); }
  };

  const executePrint = async () => {
    if (!p.visible || !output || printing) return;
    if (bridge.connected && slip) {
      if (!activePrinter) { setNotice('未检测到可用本机打印机，请先检查打印机或改用浏览器打印。'); return; }
      setPrinting(true); setNotice(null);
      try {
        await sendToLocalPrintBridge(buildLocalPrintBridgeRequest(slip, pages, config, activePrinter));
        setNotice(`已直接发送到「${activePrinter}」（241×140mm，共 ${pages.length} 页）。`);
      } catch (err) {
        setNotice(err instanceof Error && err.name === 'AbortError'
          ? '等待打印结果超时，打印机可能已经开始出纸，请先确认是否已出纸再决定是否重打。'
          : err instanceof Error ? err.message : '本机打印小助手发送失败，可改用浏览器打印窗口。');
      } finally { setPrinting(false); }
      return;
    }
    browserPrint();
  };

  const executeRef = useRef(executePrint); executeRef.current = executePrint;
  useEffect(() => {
    if (!p.visible) return;
    const onKey = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement | null)?.tagName;
      if (e.key === 'Enter' && !e.isComposing && e.keyCode !== 229 && !['INPUT', 'TEXTAREA', 'SELECT', 'BUTTON'].includes(tag ?? '')) { e.preventDefault(); void executeRef.current(); }
    };
    window.addEventListener('keydown', onKey); return () => window.removeEventListener('keydown', onKey);
  }, [p.visible]);

  if (!p.visible || !slip || !output) return null;
  const title = resolveSlipTitle(slip, config), voidBanner = slipVoidNotice(slip);
  const metaItems = slipMetadata(slip).map(([label, value]) => ({ label, value }));
  const showPrice = !config.hidePurchasePrice;

  return (
    <UiModal visible={p.visible} title="进货单打印预览" width="min(96vw, 1280px)" onCancel={p.onClose} footer={null}>
      <div className="td-print-wrap">
        <div className="td-print-main">
          <div className="td-print-bar">
            <span>共 {pages.length || 1} 页 · 241×140mm（宽边进纸，每页最多 {config.purchaseRowsPerPage} 行）</span>
            <span className={`td-print-pill ${bridge.connected ? 'is-online' : ''}`}>{bridge.connected ? `小助手直出：${activePrinter || '未检测到打印机'}` : bridge.outdated ? '需升级小助手（当前使用浏览器打印）' : '浏览器打印模式'}</span>
            <div style={{ marginLeft: 'auto', display: 'flex', gap: 8 }}>
              <UiButton onClick={() => setSettingsOpen(v => !v)}>{settingsOpen ? '收起设置' : '打印与版面设置'}</UiButton>
              <UiButton type="primary" loading={printing} disabled={printing || (!bridge.connected && !ready)} onClick={() => void executePrint()}>{printing ? '正在发送…' : bridge.connected ? '立即打印 (Enter)' : '打开打印窗口 (Enter)'}</UiButton>
            </div>
          </div>
          {notice ? <UiAlertBar tone="info" label="打印" onClose={() => setNotice(null)} actions={bridge.connected && !printing ? <UiButton type="text" onClick={browserPrint}>改用浏览器打印窗口</UiButton> : undefined}>{notice}</UiAlertBar> : null}
          <div className="td-print-pages">
            {pages.map(pg => <PurchaseSlipPagePreview key={pg.pageIndex} slip={slip} page={pg} title={title} meta={metaItems} voidBanner={voidBanner} showPrice={showPrice} offsetXMm={config.offsetXMm} offsetYMm={config.offsetYMm} />)}
          </div>
        </div>
        {settingsOpen ? (
          <aside className="td-print-settings" aria-label="本机打印与版面设置">
            <div className="td-print-helper-row"><strong>本机打印与版面设置</strong><span className="nj-muted" style={{ fontSize: 11 }}>保存在当前电脑</span></div>
            <div className="td-print-field">
              <div className="td-print-helper-row"><span className="td-print-field-label">1. 本机默认打印机</span><UiButton type="text" disabled={detecting} onClick={() => void refreshBridge(undefined, true)}>{detecting ? '检测中…' : '重新检测'}</UiButton></div>
              {detectStatus ? <span className="td-print-detect-status">{detectStatus}</span> : null}
              {bridge.connected ? (
                <>
                  {bridge.printers.length > 0 ? <UiSelect ariaLabel="本机默认打印机" value={activePrinter} choices={bridge.printers.map(pr => ({ value: pr.name, label: `${pr.name}${pr.isDefault ? '（系统默认）' : ''}` }))} onChange={printerName => setConfig(prev => ({ ...prev, printerName }))} /> : <span className="nj-muted" style={{ fontSize: 12 }}>已连接小助手，但未检测到可用打印机。</span>}
                  <div className="td-print-helper-btns">
                    {bridge.canSelfUpdate && isLocalPrintHelperOutdated(bridge) ? <UiButton onClick={() => { setNotice('正在在线升级本机小助手…'); void selfUpdateLocalPrintHelper(bridge).then(st => { setBridge(st); setNotice(`本机小助手已升级至 v${st.version ?? ''} 并自动重启`); }).catch(err => setNotice(err instanceof Error ? err.message : '在线升级失败')); }}>一键在线升级</UiButton> : null}
                    <UiButton onClick={() => { downloadLocalPrintHelper(isMac ? 'macos' : 'windows'); if (isMac) setNotice(`Mac 脚本已下载，请在终端执行：${MAC_HELPER_INSTALL_COMMAND}`); }}>{isMac ? '更新 Mac 脚本' : '更新 Windows 脚本'}</UiButton>
                  </div>
                </>
              ) : (
                <>
                  <span className="nj-muted" style={{ fontSize: 12 }}>未检测到本机打印小助手，当前走浏览器打印窗口。安装一次即可绑死针式机直出：</span>
                  <div className="td-print-helper-btns"><UiButton onClick={() => { downloadLocalPrintHelper(isMac ? 'macos' : 'windows'); if (isMac) setNotice(`Mac 脚本已下载，请在终端执行：${MAC_HELPER_INSTALL_COMMAND}`); }}>{isMac ? '下载 Mac 安装脚本' : '下载 Windows 安装脚本'}</UiButton></div>
                  {isMac ? <span className="td-print-helper-tip">Mac 终端执行：<code>{MAC_HELPER_INSTALL_COMMAND}</code></span> : null}
                </>
              )}
            </div>
            <div className="td-print-field">
              <div className="td-print-helper-row"><span className="td-print-field-label">2. 针式机走纸微调（毫米）</span><UiButton type="text" onClick={() => setConfig(prev => ({ ...prev, offsetXMm: 0, offsetYMm: 0 }))}>偏移归零</UiButton></div>
              <div className="td-print-slider-row"><span>左右平移（防压孔边）</span><span>{config.offsetXMm > 0 ? '+' : ''}{config.offsetXMm.toFixed(1)} mm</span></div>
              <Slider min={-3.5} max={3.5} step={0.5} value={config.offsetXMm} onChange={v => setConfig(prev => ({ ...prev, offsetXMm: Number(v) }))} />
              <div className="td-print-slider-row"><span>上下平移（对齐撕边线）</span><span>{config.offsetYMm > 0 ? '+' : ''}{config.offsetYMm.toFixed(1)} mm</span></div>
              <Slider min={-3.5} max={3.5} step={0.5} value={config.offsetYMm} onChange={v => setConfig(prev => ({ ...prev, offsetYMm: Number(v) }))} />
            </div>
            <div className="td-print-field">
              <div className="td-print-slider-row"><span className="td-print-field-label">3. 每页最多打印行数</span><strong>{config.purchaseRowsPerPage} 行/页</strong></div>
              <Slider min={4} max={20} step={1} value={config.purchaseRowsPerPage} onChange={v => setConfig(prev => ({ ...prev, purchaseRowsPerPage: Number(v) }))} />
            </div>
            <div className="td-print-field">
              <span className="td-print-field-label">4. 单据抬头与金额显示</span>
              <UiFilterInput value={config.purchaseTitle} onChange={purchaseTitle => setConfig(prev => ({ ...prev, purchaseTitle }))} allowClear aria-label="进货单抬头" />
              <label className="pu-slip-switch-row"><span>隐藏进货单价与金额</span><Switch size="small" checked={config.hidePurchasePrice} onChange={hidePurchasePrice => setConfig(prev => ({ ...prev, hidePurchasePrice }))} /></label>
            </div>
            <div className="td-print-settings-btns">
              <UiButton type="primary" onClick={() => { setConfig(saveSlipPrintConfig(activePrinter ? { ...config, printerName: activePrinter } : config)); setNotice('已保存为本机默认打印设置。'); }}>保存为本机默认</UiButton>
              <UiButton onClick={() => { const reset = resetSlipPrintConfig(); const def = resolveLocalPrinterName('', bridge); setConfig(def ? { ...reset, printerName: def } : reset); setNotice('已恢复默认打印设置。'); }}>恢复默认</UiButton>
            </div>
            {bridge.connected ? <UiButton disabled={printing || !ready} onClick={browserPrint} style={{ width: '100%' }}>改用浏览器打印窗口</UiButton> : null}
          </aside>
        ) : null}
      </div>
      <iframe ref={frameRef} className="td-hidden-print-frame" title="进货单打印内容" sandbox="allow-same-origin allow-modals" srcDoc={printHtml} onLoad={() => { if (frameRef.current?.getAttribute('srcdoc') === printHtml) setLoadedHtml(printHtml); }} />
    </UiModal>
  );
}

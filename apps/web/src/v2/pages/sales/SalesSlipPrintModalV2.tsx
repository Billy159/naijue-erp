import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Slider } from '@arco-design/web-react';
import { salesDocumentOutput } from '../../../components/document-output-contracts.ts';
import {
  buildLocalPrintBridgeRequest,
  downloadLocalPrintHelper,
  isLocalPrintHelperOutdated,
  MAC_HELPER_INSTALL_COMMAND,
  probeLocalPrintBridge,
  resolveLocalPrinterName,
  selfUpdateLocalPrintHelper,
  sendToLocalPrintBridge,
  type LocalPrintBridgeStatus,
} from '../../../components/local-print-bridge.ts';
import {
  createDocumentPrintHtml,
  formatSlipSubtotalLabel,
  paginateSlipDocument,
  readSlipPrintConfig,
  resetSlipPrintConfig,
  resolveSlipTitle,
  saveSlipPrintConfig,
  slipMetadata,
  slipVoidNotice,
  type SlipPrintConfig,
  type SlipPrintDocument,
  type SlipRenderedPage,
} from '../../../components/slip-print.ts';
import type { SalesDetailDto } from '../../../sales/contracts.ts';
import { UiAlertBar, UiButton, UiFilterInput, UiModal, UiSelect, UiSwitch } from '../../ui/index.ts';

function SalesSlipSheetPreview(p: {
  title: string;
  meta: readonly { label: string; value: string }[];
  slip: SlipPrintDocument;
  page: SlipRenderedPage;
  showPrice: boolean;
  voidNotice: string | null;
  addressText: string | null;
  offsetXMm: number;
  offsetYMm: number;
}) {
  const { page, slip, showPrice } = p;
  const headerSizes = page.headerSizes.length > 0
    ? page.headerSizes
    : Array.from({ length: slip.slotCount }, (_, i) => (i === slip.slotCount - 1 ? '无尺码' : ''));
  const slotCount = headerSizes.length;
  const pxPerMm = 840 / 241;
  const tx = (p.offsetXMm * pxPerMm).toFixed(1);
  const ty = (p.offsetYMm * pxPerMm).toFixed(1);
  const totalCols = 4 + slotCount + 1 + (showPrice ? 2 : 0);

  return (
    <div className="nj-theme nj-slip-canvas">
      <article className="nj-slip-sheet" aria-label="241×140mm 销货单针式联单打印预览">
        <div className="nj-slip-guide is-left" aria-hidden="true">
          <span>左禁打区 17mm</span>
        </div>
        <div className="nj-slip-guide is-right" aria-hidden="true">
          <span>右安全留白 44mm</span>
        </div>

        <div className="nj-slip-printable" style={{ transform: `translate(${tx}px, ${ty}px)` }}>
          <div className="nj-slip-head">
            <h4 className="nj-slip-title">{p.title}</h4>
            <span className="nj-slip-pager">第 {page.pageIndex + 1} / {page.totalPages} 页</span>
          </div>

          {p.voidNotice ? <div className="nj-slip-void">{p.voidNotice}</div> : null}

          <div className="nj-slip-meta">
            {p.meta.map(item => (
              <div key={item.label} className="nj-slip-meta-item" title={item.value}>
                <strong>{item.label}：</strong>
                <span>{item.value || '—'}</span>
              </div>
            ))}
          </div>

          {page.isGoodsPage ? (
            <table className="nj-slip-table">
              <colgroup>
                <col className="sales-slip-c-seq" />
                <col className="sales-slip-c-name" />
                <col className="sales-slip-c-code" />
                <col className="sales-slip-c-spec" />
                {headerSizes.map((_, i) => <col key={i} className="sales-slip-c-size" />)}
                <col className="sales-slip-c-qty" />
                {showPrice ? <col className="sales-slip-c-price" /> : null}
                {showPrice ? <col className="sales-slip-c-amount" /> : null}
              </colgroup>
              <thead>
                <tr>
                  <th>序</th>
                  <th>存货名称</th>
                  <th>款号</th>
                  <th>颜色/版型</th>
                  {headerSizes.map((s, i) => (
                    <th key={i} className="nj-slip-size-th">{s}</th>
                  ))}
                  <th>数量</th>
                  {showPrice ? <th>单价</th> : null}
                  {showPrice ? <th>金额</th> : null}
                </tr>
              </thead>
              <tbody>
                {page.entries.length === 0 ? (
                  <tr>
                    <td colSpan={totalCols} className="nj-slip-empty">没有已记录明细</td>
                  </tr>
                ) : (
                  page.entries.map((entry, idx) => (
                    entry.kind === 'group' ? (
                      <tr key={`g-${idx}`} className="nj-slip-group-row">
                        <td colSpan={4} className="is-left">尺码组切换：{entry.label}</td>
                        {entry.sizes.map((s, i) => (
                          <td key={i} className="nj-slip-size-th">{s}</td>
                        ))}
                        <td>小计</td>
                        {showPrice ? <td>单价</td> : null}
                        {showPrice ? <td>金额</td> : null}
                      </tr>
                    ) : (
                      <tr key={`r-${idx}`}>
                        <td>{entry.seq}</td>
                        <td className="is-left" title={entry.row.productName}>{entry.row.productName}</td>
                        <td title={entry.row.productCode}>{entry.row.productCode}</td>
                        <td title={entry.row.colorLabel}>{entry.row.colorLabel}</td>
                        {entry.row.quantities.map((q, i) => (
                          <td key={i}>{q || ''}</td>
                        ))}
                        <td className="is-bold">{entry.row.rowQuantity}</td>
                        {showPrice ? <td>{entry.row.unitPrice ?? ''}</td> : null}
                        {showPrice ? <td>{entry.row.rowAmount ?? ''}</td> : null}
                      </tr>
                    )
                  ))
                )}
                <tr className="nj-slip-total-row">
                  <td colSpan={4 + slotCount} className="is-right">
                    {formatSlipSubtotalLabel(slip, page, showPrice)}
                  </td>
                  <td className="is-bold">{page.pageQuantity}</td>
                  {showPrice ? <td /> : null}
                  {showPrice ? <td className="is-bold">{page.pageAmountText ?? ''}</td> : null}
                </tr>
              </tbody>
            </table>
          ) : null}

          {showPrice && slip.sales && (page.settlements.length > 0 || page.isLastPage) ? (
            <>
              {!page.isGoodsPage ? <div className="sales-slip-cont-title">收退款明细（续页）</div> : null}
              <div className="sales-slip-extra">
                {page.settlements.length > 0 ? (
                  <table className="sales-slip-settle-table">
                    <thead>
                      <tr>
                        <th style={{ width: '12%' }}>序号</th>
                        <th style={{ width: '24%' }}>结算方式</th>
                        <th>账号名称</th>
                        <th style={{ width: '26%' }}>收款金额</th>
                      </tr>
                    </thead>
                    <tbody>
                      {page.settlements.map((s, idx) => (
                        <tr key={idx}>
                          <td>{s.seq}</td>
                          <td>{s.methodName}</td>
                          <td>{s.accountName}</td>
                          <td>{s.amountText}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                ) : <div />}

                {page.isLastPage ? (
                  <div className="sales-slip-amount-box">
                    <div>整单商品金额：<strong>{slip.sales.grossAmountText}</strong></div>
                    <div>
                      抹零优惠：<strong>{slip.sales.orderDiscountText}</strong>
                      {'　'}应结金额：<strong>{slip.sales.netDueText}</strong>
                    </div>
                  </div>
                ) : null}
              </div>
            </>
          ) : null}

          {p.addressText ? <div className="sales-slip-address" title={p.addressText}>{p.addressText}</div> : null}
        </div>
      </article>
    </div>
  );
}

export function SalesSlipPrintModalV2(p: {
  visible: boolean;
  detail: SalesDetailDto | null;
  onClose: () => void;
}) {
  const [config, setConfig] = useState<SlipPrintConfig>(() => readSlipPrintConfig());
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [bridge, setBridge] = useState<LocalPrintBridgeStatus>({ connected: false, printers: [] });
  const [detecting, setDetecting] = useState(false);
  const [detectStatus, setDetectStatus] = useState('');
  const [printing, setPrinting] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [loadedHtml, setLoadedHtml] = useState('');
  const frameRef = useRef<HTMLIFrameElement>(null);

  const output = useMemo(() => (p.visible && p.detail ? salesDocumentOutput(p.detail) : null), [p.visible, p.detail]);
  const slip = output?.slipPrint;
  const pages = useMemo(() => (slip ? paginateSlipDocument(slip, config) : []), [slip, config]);
  const printHtml = useMemo(() => (output ? createDocumentPrintHtml(output, config) : ''), [output, config]);
  const ready = Boolean(p.visible && printHtml && loadedHtml === printHtml);
  const activePrinter = resolveLocalPrinterName(config.printerName, bridge);
  const isMac = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/i.test(navigator.userAgent);

  const refreshBridge = async (signal?: AbortSignal, showHint = false) => {
    if (showHint) {
      setDetecting(true);
      setDetectStatus('检测中…');
    }
    try {
      const st = await probeLocalPrintBridge(signal);
      if (signal?.aborted) return;
      setBridge(st);
      setConfig(prev => {
        const next = resolveLocalPrinterName(prev.printerName, st);
        return next && next !== prev.printerName ? { ...prev, printerName: next } : prev;
      });
      if (showHint) {
        setDetectStatus(st.connected ? `已检测到 ${st.printers.length} 台打印机` : '未检测到本机打印小助手');
      }
    } finally {
      if (!signal?.aborted && showHint) setDetecting(false);
    }
  };

  useEffect(() => {
    if (!p.visible) return;
    setConfig(readSlipPrintConfig());
    setSettingsOpen(false);
    setNotice(null);
    setDetectStatus('');
    setLoadedHtml('');
    const ctrl = new AbortController();
    void refreshBridge(ctrl.signal, false);
    return () => ctrl.abort();
  }, [p.visible, p.detail?.document.header.id, p.detail?.document.header.version]);

  const browserPrint = () => {
    if (!p.visible || !ready || printing) return;
    try {
      frameRef.current?.contentWindow?.focus();
      frameRef.current?.contentWindow?.print();
    } catch {
      setNotice('无法打开浏览器打印窗口，请重试。');
    }
  };

  const executePrint = async () => {
    if (!p.visible || !output || printing) return;
    if (bridge.connected && slip) {
      if (!activePrinter) {
        setNotice('未检测到可用本机打印机，请先检查打印机或改用浏览器打印。');
        return;
      }
      setPrinting(true);
      setNotice(null);
      try {
        await sendToLocalPrintBridge(buildLocalPrintBridgeRequest(slip, pages, config, activePrinter));
        setNotice(`已直接发送到「${activePrinter}」（241×140mm，共 ${pages.length} 页）。`);
      } catch (err) {
        if (err instanceof Error && err.name === 'AbortError') {
          setNotice('等待打印结果超时，打印机可能已经开始出纸，请先确认是否已出纸再决定是否重打。');
        } else {
          setNotice(err instanceof Error ? err.message : '本机打印小助手发送失败，可改用浏览器打印窗口。');
        }
      } finally {
        setPrinting(false);
      }
      return;
    }
    browserPrint();
  };

  const executeRef = useRef(executePrint);
  executeRef.current = executePrint;

  useEffect(() => {
    if (!p.visible) return;
    const onKey = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement | null)?.tagName;
      if (e.key === 'Enter' && !e.isComposing && e.keyCode !== 229 && tag !== 'INPUT' && tag !== 'TEXTAREA' && tag !== 'SELECT' && tag !== 'BUTTON') {
        e.preventDefault();
        void executeRef.current();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [p.visible]);

  if (!p.visible || !slip || !output) return null;
  const title = resolveSlipTitle(slip, config);
  const voidBanner = slipVoidNotice(slip);
  const metaItems = slipMetadata(slip).map(([label, value]) => ({ label, value }));
  const showPrice = !config.hideSalesPrice;
  const addressText = config.showAddress && config.addressText.trim() ? config.addressText.trim() : null;

  return (
    <UiModal
      visible={p.visible}
      title="销货单打印预览"
      width="min(96vw, 1280px)"
      onCancel={p.onClose}
      footer={null}
    >
      <div className="td-print-wrap">
        <div className="td-print-main">
          <div className="td-print-bar">
            <span>共 {pages.length || 1} 页 · 241×140mm（宽边进纸，每页最多 {config.salesRowsPerPage} 行）</span>
            <span className={`td-print-pill ${bridge.connected ? 'is-online' : ''}`}>
              {bridge.connected ? `小助手直出：${activePrinter || '未检测到打印机'}` : bridge.outdated ? '需升级小助手（当前使用浏览器打印）' : '浏览器打印模式'}
            </span>
            <div style={{ marginLeft: 'auto', display: 'flex', gap: 8 }}>
              <UiButton onClick={() => setSettingsOpen(v => !v)}>
                {settingsOpen ? '收起设置' : '打印与版面设置'}
              </UiButton>
              <UiButton type="primary" loading={printing} disabled={printing || (!bridge.connected && !ready)} onClick={() => void executePrint()}>
                {printing ? '正在发送…' : bridge.connected ? '立即打印' : '打开打印窗口'}
              </UiButton>
            </div>
          </div>

          {notice ? (
            <UiAlertBar
              tone="info"
              label="打印"
              onClose={() => setNotice(null)}
              actions={bridge.connected && !printing ? <UiButton type="text" onClick={browserPrint}>改用浏览器打印窗口</UiButton> : undefined}
            >
              {notice}
            </UiAlertBar>
          ) : null}

          <div className="td-print-pages">
            {pages.map(pg => (
              <SalesSlipSheetPreview
                key={pg.pageIndex}
                title={title}
                meta={metaItems}
                slip={slip}
                page={pg}
                showPrice={showPrice}
                voidNotice={voidBanner}
                addressText={addressText}
                offsetXMm={config.offsetXMm}
                offsetYMm={config.offsetYMm}
              />
            ))}
          </div>
        </div>

        {settingsOpen ? (
          <aside className="td-print-settings" aria-label="本机打印与版面设置">
            <div className="td-print-helper-row">
              <strong>本机打印与版面设置</strong>
              <span className="nj-muted" style={{ fontSize: 11 }}>保存在当前电脑</span>
            </div>

            <div className="td-print-field">
              <div className="td-print-helper-row">
                <span className="td-print-field-label">1. 本机默认打印机</span>
                <UiButton type="text" disabled={detecting} onClick={() => void refreshBridge(undefined, true)}>
                  {detecting ? '检测中…' : '重新检测'}
                </UiButton>
              </div>
              {detectStatus ? <span className="td-print-detect-status">{detectStatus}</span> : null}
              {bridge.connected ? (
                <>
                  {bridge.printers.length > 0 ? (
                    <UiSelect
                      ariaLabel="本机默认打印机"
                      value={activePrinter}
                      choices={bridge.printers.map(pr => ({ value: pr.name, label: `${pr.name}${pr.isDefault ? '（系统默认）' : ''}` }))}
                      onChange={printerName => setConfig(prev => ({ ...prev, printerName }))}
                    />
                  ) : (
                    <span className="nj-muted" style={{ fontSize: 12 }}>已连接小助手，但未检测到可用打印机。</span>
                  )}
                  <div className="td-print-helper-btns">
                    {bridge.canSelfUpdate && isLocalPrintHelperOutdated(bridge) ? (
                      <UiButton
                        onClick={() => {
                          setNotice('正在在线升级本机小助手…');
                          void selfUpdateLocalPrintHelper(bridge)
                            .then(st => { setBridge(st); setNotice(`本机小助手已升级至 v${st.version ?? ''} 并自动重启`); })
                            .catch(err => setNotice(err instanceof Error ? err.message : '在线升级失败'));
                        }}
                      >
                        一键在线升级
                      </UiButton>
                    ) : null}
                    <UiButton
                      onClick={() => {
                        downloadLocalPrintHelper(isMac ? 'macos' : 'windows');
                        if (isMac) setNotice(`Mac 脚本已下载，请在终端执行：${MAC_HELPER_INSTALL_COMMAND}`);
                      }}
                    >
                      {isMac ? '更新 Mac 脚本' : '更新 Windows 脚本'}
                    </UiButton>
                  </div>
                </>
              ) : (
                <>
                  <span className="nj-muted" style={{ fontSize: 12 }}>
                    未检测到本机打印小助手，当前走浏览器打印窗口。安装一次即可绑死针式机直出：
                  </span>
                  <div className="td-print-helper-btns">
                    <UiButton
                      onClick={() => {
                        downloadLocalPrintHelper(isMac ? 'macos' : 'windows');
                        if (isMac) setNotice(`Mac 脚本已下载，请在终端执行：${MAC_HELPER_INSTALL_COMMAND}`);
                      }}
                    >
                      {isMac ? '下载 Mac 安装脚本' : '下载 Windows 安装脚本'}
                    </UiButton>
                  </div>
                  {isMac ? <span className="td-print-helper-tip">Mac 终端执行：<code>{MAC_HELPER_INSTALL_COMMAND}</code></span> : null}
                </>
              )}
            </div>

            <div className="td-print-field">
              <div className="td-print-helper-row">
                <span className="td-print-field-label">2. 针式机走纸微调（毫米）</span>
                <UiButton type="text" onClick={() => setConfig(prev => ({ ...prev, offsetXMm: 0, offsetYMm: 0 }))}>偏移归零</UiButton>
              </div>
              <div className="td-print-slider-row">
                <span>左右平移（防压孔边）</span>
                <span>{config.offsetXMm > 0 ? '+' : ''}{config.offsetXMm.toFixed(1)} mm</span>
              </div>
              <Slider min={-3.5} max={3.5} step={0.5} value={config.offsetXMm} onChange={v => setConfig(prev => ({ ...prev, offsetXMm: Number(v) }))} />
              <div className="td-print-slider-row">
                <span>上下平移（对齐撕边线）</span>
                <span>{config.offsetYMm > 0 ? '+' : ''}{config.offsetYMm.toFixed(1)} mm</span>
              </div>
              <Slider min={-3.5} max={3.5} step={0.5} value={config.offsetYMm} onChange={v => setConfig(prev => ({ ...prev, offsetYMm: Number(v) }))} />
            </div>

            <div className="td-print-field">
              <div className="td-print-slider-row">
                <span className="td-print-field-label">3. 每页最多打印行数</span>
                <strong>{config.salesRowsPerPage} 行/页</strong>
              </div>
              <Slider min={4} max={15} step={1} value={config.salesRowsPerPage} onChange={v => setConfig(prev => ({ ...prev, salesRowsPerPage: Number(v) }))} />
            </div>

            <div className="td-print-field">
              <span className="td-print-field-label">4. 单据抬头与内容</span>
              <UiFilterInput
                value={config.salesTitle}
                onChange={salesTitle => setConfig(prev => ({ ...prev, salesTitle }))}
                allowClear
                aria-label="销货单抬头"
              />
              <div className="sales-slip-switch-row">
                <span>隐藏价格、金额与收款</span>
                <UiSwitch
                  size="small"
                  ariaLabel="隐藏价格、金额与收款"
                  checked={config.hideSalesPrice}
                  onChange={hideSalesPrice => setConfig(prev => ({ ...prev, hideSalesPrice }))}
                />
              </div>
              <div className="sales-slip-switch-row">
                <span>显示底部地址与电话</span>
                <UiSwitch
                  size="small"
                  ariaLabel="显示底部地址与电话"
                  checked={config.showAddress}
                  onChange={showAddress => setConfig(prev => ({ ...prev, showAddress }))}
                />
              </div>
              {config.showAddress ? (
                <UiFilterInput
                  value={config.addressText}
                  onChange={addressText => setConfig(prev => ({ ...prev, addressText }))}
                  allowClear
                  aria-label="联单底部地址"
                />
              ) : null}
            </div>

            <div className="td-print-settings-btns">
              <UiButton
                type="primary"
                onClick={() => {
                  const saved = saveSlipPrintConfig(activePrinter ? { ...config, printerName: activePrinter } : config);
                  setConfig(saved);
                  setNotice('已保存为本机默认打印设置。');
                }}
              >
                保存为本机默认
              </UiButton>
              <UiButton
                onClick={() => {
                  const reset = resetSlipPrintConfig();
                  const def = resolveLocalPrinterName('', bridge);
                  setConfig(def ? { ...reset, printerName: def } : reset);
                  setNotice('已恢复默认打印设置。');
                }}
              >
                恢复默认
              </UiButton>
            </div>
            {bridge.connected ? (
              <UiButton disabled={printing || !ready} onClick={browserPrint} style={{ width: '100%' }}>
                改用浏览器打印窗口
              </UiButton>
            ) : null}
          </aside>
        ) : null}
      </div>

      <iframe
        ref={frameRef}
        className="td-hidden-print-frame"
        title="销货单打印内容"
        sandbox="allow-same-origin allow-modals"
        srcDoc={printHtml}
        onLoad={() => {
          if (frameRef.current?.getAttribute('srcdoc') === printHtml) setLoadedHtml(printHtml);
        }}
      />
    </UiModal>
  );
}

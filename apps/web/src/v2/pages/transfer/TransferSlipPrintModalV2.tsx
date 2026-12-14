import { useEffect, useMemo, useRef, useState } from 'react';
import { Slider } from '@arco-design/web-react';
import { transferDocumentOutput } from '../../../components/document-output-contracts.ts';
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
  paginateSlipDocument,
  readSlipPrintConfig,
  resetSlipPrintConfig,
  resolveSlipTitle,
  saveSlipPrintConfig,
  slipMetadata,
  slipVoidNotice,
  type SlipPrintConfig,
} from '../../../components/slip-print.ts';
import type { TransferDetailDto } from '../../../transfers/contracts.ts';
import { UiAlertBar, UiButton, UiFilterInput, UiModal, UiSelect, UiSlipPrintPreview, type UiSlipPrintRow, type UiSlipPrintSection } from '../../ui/index.ts';

export function TransferSlipPrintModalV2(p: {
  visible: boolean;
  detail: TransferDetailDto | null;
  onClose: () => void;
}) {
  const [config, setConfig] = useState<SlipPrintConfig>(() => readSlipPrintConfig());
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [bridge, setBridge] = useState<LocalPrintBridgeStatus>({ connected: false, printers: [] });
  const [detectStatus, setDetectStatus] = useState('');
  const [printing, setPrinting] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [loadedHtml, setLoadedHtml] = useState('');
  const frameRef = useRef<HTMLIFrameElement>(null);

  const output = useMemo(() => (p.visible && p.detail ? transferDocumentOutput(p.detail) : null), [p.visible, p.detail]);
  const slip = output?.slipPrint;
  const pages = useMemo(() => (slip ? paginateSlipDocument(slip, config) : []), [slip, config]);
  const printHtml = useMemo(() => (output ? createDocumentPrintHtml(output, config) : ''), [output, config]);
  const ready = Boolean(p.visible && printHtml && loadedHtml === printHtml);
  const activePrinter = resolveLocalPrinterName(config.printerName, bridge);
  const isMac = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/i.test(navigator.userAgent);

  const refreshBridge = async (signal?: AbortSignal, showHint = false) => {
    const st = await probeLocalPrintBridge(signal);
    if (signal?.aborted) return;
    setBridge(st);
    setConfig(prev => {
      const next = resolveLocalPrinterName(prev.printerName, st);
      return next && next !== prev.printerName ? { ...prev, printerName: next } : prev;
    });
    if (showHint) {
      setDetectStatus(st.connected ? `已重新检测（发现 ${st.printers.length} 台打印机）` : '未检测到本机打印小助手');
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

  const renderedPages = useMemo(() => {
    if (!slip) return [];
    return pages.map(pg => {
      const sections: UiSlipPrintSection[] = [];
      let current: { sizeGroupId: string; sizeGroupName: string; sizes: readonly string[]; rows: UiSlipPrintRow[] } | null = null;
      pg.entries.forEach((entry, idx) => {
        if (entry.kind === 'group') {
          current = {
            sizeGroupId: `p${pg.pageIndex}-g${idx}`,
            sizeGroupName: entry.label,
            sizes: entry.sizes,
            rows: [],
          };
          sections.push(current);
          return;
        }
        if (!current) {
          current = {
            sizeGroupId: `p${pg.pageIndex}-head`,
            sizeGroupName: entry.row.groupLabel,
            sizes: pg.headerSizes,
            rows: [],
          };
          sections.push(current);
        }
        current.rows.push({
          key: `p${pg.pageIndex}-r${idx}`,
          seq: entry.seq,
          productCode: entry.row.productCode,
          productName: entry.row.productName,
          spec: entry.row.colorLabel,
          quantities: entry.row.quantities,
          rowTotal: Number(entry.row.rowQuantity) || 0,
        });
      });
      return { page: pg, sections };
    });
  }, [slip, pages]);

  if (!p.visible || !slip || !output) return null;
  const title = resolveSlipTitle(slip, config);
  const voidBanner = slipVoidNotice(slip);
  const metaItems = slipMetadata(slip).map(([label, value]) => ({ label, value }));

  return (
    <UiModal
      visible={p.visible}
      title="调拨单打印预览"
      width="min(96vw, 1280px)"
      onCancel={p.onClose}
      footer={null}
    >
      <div className="td-print-wrap">
        <div className="td-print-main">
          <div className="td-print-bar">
            <span>共 {pages.length || 1} 页 · 241×140mm（宽边进纸，每页最多 {config.transferRowsPerPage} 行）</span>
            <span className={`td-print-pill ${bridge.connected ? 'is-online' : ''}`}>
              {bridge.connected ? `小助手直出：${activePrinter || '未检测到打印机'}` : bridge.outdated ? '需升级小助手（当前使用浏览器打印）' : '浏览器打印模式'}
            </span>
            <div style={{ marginLeft: 'auto', display: 'flex', gap: 8 }}>
              <UiButton onClick={() => setSettingsOpen(v => !v)}>
                {settingsOpen ? '收起设置' : '打印与版面设置'}
              </UiButton>
              <UiButton type="primary" loading={printing} disabled={printing || (!bridge.connected && !ready)} onClick={() => void executePrint()}>
                {printing ? '正在发送…' : bridge.connected ? '立即打印 (Enter)' : '打开打印窗口 (Enter)'}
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
            {renderedPages.length === 0 ? (
              <UiSlipPrintPreview
                title={title}
                meta={metaItems}
                sections={[]}
                totalQuantity={Number(slip.totalQuantity) || 0}
                {...(slip.transfer?.summaryText ? { summaryText: slip.transfer.summaryText } : {})}
                {...(voidBanner ? { voidNotice: voidBanner } : {})}
                rowsPerPage={config.transferRowsPerPage}
                offsetXMm={config.offsetXMm}
                offsetYMm={config.offsetYMm}
              />
            ) : (
              renderedPages.map(({ page: pg, sections }) => (
                <UiSlipPrintPreview
                  key={pg.pageIndex}
                  title={title}
                  meta={metaItems}
                  sections={sections}
                  pageNumber={pg.pageIndex + 1}
                  totalPages={pg.totalPages}
                  pageTotalQuantity={Number(pg.pageQuantity) || 0}
                  totalQuantity={Number(slip.totalQuantity) || 0}
                  showDocumentFooter={pg.isLastPage}
                  {...(pg.isLastPage && slip.transfer?.summaryText ? { summaryText: slip.transfer.summaryText } : {})}
                  {...(voidBanner ? { voidNotice: voidBanner } : {})}
                  rowsPerPage={Math.max(config.transferRowsPerPage, pg.entries.length)}
                  offsetXMm={config.offsetXMm}
                  offsetYMm={config.offsetYMm}
                />
              ))
            )}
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
                <UiButton type="text" onClick={() => void refreshBridge(undefined, true)}>重新检测</UiButton>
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
                <strong>{config.transferRowsPerPage} 行/页</strong>
              </div>
              <Slider min={4} max={20} step={1} value={config.transferRowsPerPage} onChange={v => setConfig(prev => ({ ...prev, transferRowsPerPage: Number(v) }))} />
            </div>

            <div className="td-print-field">
              <span className="td-print-field-label">4. 单据抬头</span>
              <UiFilterInput
                value={config.transferTitle}
                onChange={transferTitle => setConfig(prev => ({ ...prev, transferTitle }))}
                allowClear
                aria-label="调拨单抬头"
              />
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
        title="调拨单打印内容"
        sandbox="allow-same-origin allow-modals"
        srcDoc={printHtml}
        onLoad={() => {
          if (frameRef.current?.getAttribute('srcdoc') === printHtml) setLoadedHtml(printHtml);
        }}
      />
    </UiModal>
  );
}

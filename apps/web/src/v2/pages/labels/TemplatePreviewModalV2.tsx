import { useEffect, useState } from 'react';
import {
  downloadLocalPrintHelper,
  previewLabelViaBridge,
  probeLocalPrintBridge,
  type LocalPrintBridgeStatus,
} from '../../../components/local-print-bridge.ts';
import {
  formatLabelSizeText,
  labelTemplateCacheKey,
  syncTemplatesToLocalBridge,
  type LabelApiClient,
  type LabelKind,
  type LabelProductWorkspace,
} from '../../../app/runtime/labels/api.ts';
import { UiButton, UiModal, UiStatusTag } from '../../ui/index.ts';
import { pickSampleForTemplate } from './labels-core.ts';

export interface TemplatePreviewTarget {
  readonly ws: LabelProductWorkspace;
  readonly template: NonNullable<LabelProductWorkspace['template']>;
}

export interface TemplatePreviewModalV2Props {
  readonly target: TemplatePreviewTarget | null;
  readonly api: LabelApiClient;
  readonly bridge: LocalPrintBridgeStatus;
  readonly onBridgeChange: (next: LocalPrintBridgeStatus) => void;
  readonly onOpenInBarTender: (productId: string, kind: LabelKind, template: NonNullable<LabelProductWorkspace['template']>) => void;
  readonly onClose: () => void;
}

export function TemplatePreviewModalV2({
  target,
  api,
  bridge,
  onBridgeChange,
  onOpenInBarTender,
  onClose,
}: TemplatePreviewModalV2Props) {
  const [pngUrl, setPngUrl] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [retrySeq, setRetrySeq] = useState(0);

  const bridgeReady = bridge.connected && (bridge.version ?? 0) >= 9 && bridge.bartenderReady === true;

  useEffect(() => {
    if (!target) {
      setPngUrl(null);
      setError(null);
      setLoading(false);
      return;
    }
    let cancelled = false;
    const ctrl = new AbortController();
    setPngUrl(null);
    setError(null);
    setLoading(true);
    void (async () => {
      try {
        const st = await probeLocalPrintBridge(ctrl.signal);
        if (cancelled) return;
        onBridgeChange(st);
        if (!st.connected || (st.version ?? 0) < 9 || !st.bartenderReady) {
          setError('未连接本机 Windows 打印小助手，暂无法由 BarTender 实时渲染 PNG 样张。');
          return;
        }
        const shaMap = await syncTemplatesToLocalBridge(api, [target.template], ctrl.signal);
        const actualSha = shaMap.get(labelTemplateCacheKey(target.template)) ?? target.template.sha256;
        const sample = pickSampleForTemplate(target.ws, target.template.labelKind);
        const res = await previewLabelViaBridge(
          {
            sha256: actualSha,
            barcode: target.template.labelKind === 'PRICE_TAG' ? sample.mainBarcode : null,
            sizeText: formatLabelSizeText(sample.offlineModel, sample.offlineSpec, sample.sizeName),
            colorText: sample.colorName,
            fitText: sample.fitName,
          },
          ctrl.signal,
        );
        if (!cancelled) setPngUrl(res.pngDataUrl || null);
      } catch (err) {
        if (!cancelled && !ctrl.signal.aborted) {
          setError(err instanceof Error ? err.message : '加载实景样张失败');
        }
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
      ctrl.abort();
    };
  }, [api, target, retrySeq]);

  if (!target) return null;

  const sample = pickSampleForTemplate(target.ws, target.template.labelKind);
  const isPrice = target.template.labelKind === 'PRICE_TAG';

  return (
    <UiModal
      visible
      width={620}
      className="nj-theme lbl-preview-modal"
      escToExit
      maskClosable
      onCancel={onClose}
      title={
        <span className="lbl-print-head-title">
          <span>查看{isPrice ? '价格牌' : '洗水唛'}模板</span>
          <span className="lbl-print-head-sub">
            {target.template.fileName} · v{target.template.version}
            {target.template.careWidth ? ` · 宽 ${target.template.careWidth}` : ''}
          </span>
        </span>
      }
      footer={
        <>
          <UiButton onClick={() => onOpenInBarTender(target.ws.productId, target.template.labelKind, target.template)}>
            {bridgeReady ? '在 BarTender 中打开' : '下载 .btw 模板'}
          </UiButton>
          <UiButton type="primary" onClick={onClose}>关闭</UiButton>
        </>
      }
    >
      <div className={`lbl-preview-stage${!loading && !pngUrl ? ' is-disconnected' : ''}`}>
        {loading ? (
          <div style={{ width: '100%', maxWidth: 320, display: 'flex', flexDirection: 'column', gap: 10 }} role="status" aria-busy="true">
            <span className="nj-skeleton" style={{ width: '100%', height: 140 }} />
            <span className="nj-skeleton" style={{ width: '68%', height: 12 }} />
          </div>
        ) : pngUrl ? (
          <img src={pngUrl} alt="BarTender 实景样张" className="lbl-preview-img" />
        ) : (
          <div className="lbl-preview-disconnected">
            <UiStatusTag tone="warning" label="未连打印小助手" />
            <p className="lbl-preview-disconnected-desc">
              {error ?? '在 Windows 电脑启动打印小助手并启用 BarTender 10.1 后，这里会直接渲染真实 PNG 样张。'}
            </p>
            <div className="lbl-preview-disconnected-actions">
              <UiButton type="secondary" onClick={() => downloadLocalPrintHelper('windows')}>下载 Windows 小助手</UiButton>
              <UiButton type="secondary" onClick={() => setRetrySeq(v => v + 1)}>重新检测</UiButton>
            </div>
          </div>
        )}
      </div>

      <div className="lbl-replace-strip">
        <div className="lbl-replace-title">样张示例替换字段（成分、价格与静态表沿用原 .btw 不动）</div>
        <div className="lbl-replace-grid">
          <div className="lbl-replace-cell">
            <small>颜色 / 版型</small>
            <strong>{sample.colorName} / {sample.fitName}</strong>
          </div>
          <div className="lbl-replace-cell">
            <small>线下号型 / 规格</small>
            <strong>{formatLabelSizeText(sample.offlineModel, sample.offlineSpec, sample.sizeName)}</strong>
          </div>
          <div className="lbl-replace-cell">
            <small>{isPrice ? '主条码' : '洗水唛带宽'}</small>
            <strong className="lbl-mono">
              {isPrice ? (sample.mainBarcode || '无条码') : (target.template.careWidth || '未标注')}
            </strong>
          </div>
        </div>
      </div>
    </UiModal>
  );
}

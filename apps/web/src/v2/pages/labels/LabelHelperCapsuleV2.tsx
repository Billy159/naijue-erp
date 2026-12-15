import { useState } from 'react';
import { Popover } from '@arco-design/web-react';
import {
  downloadLocalPrintHelper,
  isLocalPrintHelperOutdated,
  probeLocalPrintBridge,
  selfUpdateLocalPrintHelper,
  type LocalPrintBridgeStatus,
} from '../../../components/local-print-bridge.ts';
import { UiButton } from '../../ui/index.ts';

export interface LabelHelperCapsuleV2Props {
  readonly bridge: LocalPrintBridgeStatus;
  readonly onBridgeChange: (next: LocalPrintBridgeStatus) => void;
  readonly onNotify: (message: string, tone?: 'info' | 'success' | 'warning' | 'danger') => void;
}

export function LabelHelperCapsuleV2({ bridge, onBridgeChange, onNotify }: LabelHelperCapsuleV2Props) {
  const [open, setOpen] = useState(false);
  const [probing, setProbing] = useState(false);
  const [updating, setUpdating] = useState(false);

  const bridgeReady = bridge.connected && (bridge.version ?? 0) >= 9 && bridge.bartenderReady === true;
  const outdated = isLocalPrintHelperOutdated(bridge);
  const canUpgrade = bridge.connected && bridge.canSelfUpdate === true && outdated;

  const handleProbe = async () => {
    setProbing(true);
    try {
      const next = await probeLocalPrintBridge();
      onBridgeChange(next);
      if (next.connected && (next.version ?? 0) >= 9 && next.bartenderReady) {
        onNotify(`已检测到本机打印小助手 v${next.version}`, 'success');
      } else if (next.connected) {
        onNotify(`检测到本机小助手 v${next.version ?? 0}，但未就绪 BarTender 10.1 环境`, 'warning');
      } else {
        onNotify('未检测到本机打印小助手（127.0.0.1:19877）', 'warning');
      }
      setOpen(false);
    } finally {
      setProbing(false);
    }
  };

  const handleSelfUpdate = async () => {
    if (updating) return;
    setUpdating(true);
    try {
      const next = await selfUpdateLocalPrintHelper(bridge);
      onBridgeChange(next);
      onNotify(`本机小助手已在线升级至 v${next.version ?? ''} 并自动重启`, 'success');
      setOpen(false);
    } catch (err) {
      onNotify(err instanceof Error ? err.message : '在线升级失败', 'danger');
    } finally {
      setUpdating(false);
    }
  };

  const triggerLabel = bridgeReady
    ? `小助手 v${bridge.version}`
    : bridge.connected
      ? '小助手待升级'
      : '未连小助手';

  return (
    <Popover
      trigger="click"
      position="br"
      popupVisible={open}
      onVisibleChange={setOpen}
      className="nj-theme nj-popup"
      content={
        <div className="lbl-helper-popover">
          <div className="lbl-helper-popover-head">
            <span className="lbl-helper-popover-title">
              <span className={`lbl-helper-dot ${bridgeReady ? 'is-ok' : 'is-warn'}`} />
              <span>
                {bridgeReady
                  ? `本机小助手 v${bridge.version} 已就绪`
                  : bridge.connected
                    ? `检测到旧版或非 BarTender 环境（v${bridge.version ?? 0}）`
                    : '本机打印小助手未连接'}
              </span>
            </span>
          </div>
          <p className="lbl-helper-popover-desc">
            {bridgeReady
              ? '已连接 127.0.0.1:19877 · BarTender 10.1 可用。换新电脑使用时可在此直接下载安装包。'
              : '未检测到可用的 Windows 打印小助手（127.0.0.1:19877）。平时仍可正常查看配置或直接下载 .btw 模板，需出纸或看实景样张时请启动小助手。'}
          </p>
          <div className="lbl-helper-popover-actions">
            {canUpgrade ? (
              <UiButton type="primary" loading={updating} onClick={() => void handleSelfUpdate()}>
                {updating ? '升级中…' : '一键在线升级'}
              </UiButton>
            ) : null}
            <UiButton
              onClick={() => {
                downloadLocalPrintHelper('windows');
                setOpen(false);
              }}
            >
              下载 Windows 小助手
            </UiButton>
            <UiButton loading={probing} onClick={() => void handleProbe()}>
              {probing ? '检测中…' : '重新检测'}
            </UiButton>
          </div>
        </div>
      }
    >
      <span>
        <UiButton
          type="secondary"
          className={`lbl-helper-trigger ${bridgeReady ? 'is-ready' : bridge.connected ? 'is-warn' : ''}`}
          aria-label="打印小助手状态"
        >
          <span className={`lbl-helper-dot ${bridgeReady ? 'is-ok' : bridge.connected ? 'is-warn' : ''}`} />
          <span>{triggerLabel}</span>
          {canUpgrade ? <span className="lbl-helper-upgrade-pill">可升级</span> : null}
        </UiButton>
      </span>
    </Popover>
  );
}

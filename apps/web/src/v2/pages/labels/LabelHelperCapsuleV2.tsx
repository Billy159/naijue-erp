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
        onNotify(`检测到旧版打印小助手 v${next.version ?? 0}，请升级 Windows 小助手`, 'warning');
      } else {
        onNotify('未检测到本机打印小助手，请确认已在 Windows 电脑启动', 'warning');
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
      : '未连小助手 · 点击处理';
  const capsuleOk = bridgeReady && !canUpgrade;

  return (
    <Popover
      trigger="click"
      position="br"
      popupVisible={open}
      onVisibleChange={setOpen}
      className="nj-theme nj-popup"
      content={
        <div className="lbl-helper-popover">
          <div className="lbl-helper-popover-title">
            <span className={`lbl-helper-dot ${capsuleOk ? 'is-ok' : 'is-warn'}`} />
            <span>
              {bridgeReady
                ? (canUpgrade ? `本机打印小助手 v${bridge.version}（有新版本可升级）` : `本机打印小助手 v${bridge.version} 已就绪`)
                : bridge.connected
                  ? `检测到旧版打印小助手（v${bridge.version ?? 0}）`
                  : '本机打印小助手未连接'}
            </span>
          </div>
          <p className="lbl-helper-popover-desc">
            {bridgeReady
              ? (canUpgrade
                ? '检测到新版打印小助手，建议点击下方「一键在线升级」以支持洗水唛号型与规格独立分框替换。'
                : '已连接本机打印服务，可正常预览样张与直接出纸。换新电脑使用时可在此重新下载安装。')
              : '出纸打印和查看实物样张需在 Windows 电脑启动打印小助手；平时维护号型或下载模板文件不受影响。'}
          </p>
          <div className="lbl-helper-popover-actions">
            <UiButton loading={probing} onClick={() => void handleProbe()}>
              {probing ? '检测中…' : '重新检测'}
            </UiButton>
            {canUpgrade ? (
              <UiButton type="primary" loading={updating} onClick={() => void handleSelfUpdate()}>
                {updating ? '升级中…' : '一键在线升级'}
              </UiButton>
            ) : (
              <UiButton
                type={bridgeReady ? 'secondary' : 'primary'}
                onClick={() => {
                  downloadLocalPrintHelper('windows');
                  setOpen(false);
                }}
              >
                下载 Windows 小助手
              </UiButton>
            )}
          </div>
        </div>
      }
    >
      <span>
        <UiButton
          type="secondary"
          className={`lbl-helper-trigger ${capsuleOk ? 'is-ready' : 'is-warn'}`}
          aria-label="打印小助手状态"
        >
          <span className={`lbl-helper-dot ${capsuleOk ? 'is-ok' : 'is-warn'}`} />
          <span>{triggerLabel}</span>
          {canUpgrade ? <span className="lbl-helper-upgrade-pill">可升级</span> : null}
        </UiButton>
      </span>
    </Popover>
  );
}

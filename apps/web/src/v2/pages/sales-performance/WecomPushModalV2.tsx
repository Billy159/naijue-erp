import { useEffect, useMemo, useState } from 'react';
import { Input } from '@arco-design/web-react';
import type { PerformancePeriodMode, SalesPerformanceReport, SaveWecomPerformanceSettingsInput, WecomPerformanceSettingsView } from '../../../../../../packages/application/src/sales-performance-ports.ts';
import { UiAlertBar, UiButton, UiModal, UiSegmented, UiSelect, UiSwitch, type UiSelectChoice } from '../../ui/index.ts';
import { describeWecomStatus, evaluateManualPushGuard, formatHallLabel, formatMoneyDisplay, isZeroHallRow, MODE_LABELS, PUSH_TIME_OPTIONS } from './core.ts';

export interface WecomPushModalV2Props { readonly visible: boolean; readonly isAdmin: boolean; readonly settings: WecomPerformanceSettingsView | null; readonly report: SalesPerformanceReport | null; readonly mode: PerformancePeriodMode; readonly anchorDate: string; readonly reportLoading: boolean; readonly reportError: string | null; readonly saving: boolean; readonly pushing: boolean; readonly error: string | null; readonly onClose: () => void; readonly onSave: (input: SaveWecomPerformanceSettingsInput) => Promise<void>; readonly onPushNow: () => Promise<void>; }
const TIME_CHOICES: readonly UiSelectChoice[] = PUSH_TIME_OPTIONS.map(t => ({ value: t, label: t }));
const CHANNEL_TABS = [{ value: 'wxpusher', label: '微信推送（WxPusher）' }, { value: 'wecom', label: '企微内部群机器人' }] as const;
const normalizeListInput = (s: string) => s.split(/[\s,，;；]+/).map(x => x.trim()).filter(Boolean).join(',');

export function WecomPushModalV2(p: WecomPushModalV2Props) {
  const [channelTab, setChannelTab] = useState<'wxpusher' | 'wecom'>('wxpusher');
  const [draftWebhook, setDraftWebhook] = useState(''), [draftClearWebhook, setDraftClearWebhook] = useState(false);
  const [draftWxToken, setDraftWxToken] = useState(''), [draftClearWxpusher, setDraftClearWxpusher] = useState(false);
  const [draftWxTopics, setDraftWxTopics] = useState(''), [draftWxUids, setDraftWxUids] = useState('');
  const [draftDaily, setDraftDaily] = useState(false), [draftWeekly, setDraftWeekly] = useState(false), [draftMonthly, setDraftMonthly] = useState(false), [draftPushTime, setDraftPushTime] = useState('22:00');
  const [confirmPushOpen, setConfirmPushOpen] = useState(false);

  const savedTopicsStr = useMemo(() => (p.settings?.wxpusherTopicIds ?? []).join(', '), [p.settings]);
  const savedUidsStr = useMemo(() => (p.settings?.wxpusherUids ?? []).join(', '), [p.settings]);

  useEffect(() => {
    if (!p.visible) { setConfirmPushOpen(false); return; }
    setChannelTab(!p.settings?.wxpusherConfigured && p.settings?.webhookConfigured ? 'wecom' : 'wxpusher');
    setDraftWebhook(''); setDraftClearWebhook(false);
    setDraftWxToken(''); setDraftClearWxpusher(false);
    setDraftWxTopics(savedTopicsStr); setDraftWxUids(savedUidsStr);
    setDraftDaily(p.settings?.dailyEnabled ?? false);
    setDraftWeekly(p.settings?.weeklyEnabled ?? false);
    setDraftMonthly(p.settings?.monthlyEnabled ?? false);
    setDraftPushTime(p.settings?.pushTime ?? '22:00');
  }, [p.visible, p.settings, savedTopicsStr, savedUidsStr]);

  const wxpusherDirty = Boolean(draftWxToken.trim()) || normalizeListInput(draftWxTopics) !== normalizeListInput(savedTopicsStr) || normalizeListInput(draftWxUids) !== normalizeListInput(savedUidsStr);
  const statusInfo = useMemo(() => describeWecomStatus(p.settings), [p.settings]);
  const pushGuard = useMemo(() => evaluateManualPushGuard({
    isAdmin: p.isAdmin, settings: p.settings, report: p.report, loading: p.reportLoading, error: p.reportError,
    draftWebhook, draftClearWebhook, draftWxpusherDirty: wxpusherDirty, draftClearWxpusher, wecomSaving: p.saving, wecomPushing: p.pushing,
  }), [p.isAdmin, p.settings, p.report, p.reportLoading, p.reportError, draftWebhook, draftClearWebhook, wxpusherDirty, draftClearWxpusher, p.saving, p.pushing]);
  if (!p.isAdmin) return null;

  const activeMode = p.report?.period.mode ?? p.mode, activePeriodLabel = p.report?.period.displayLabel ?? p.anchorDate;
  const hasEffectiveWecom = !draftClearWebhook && (Boolean(draftWebhook.trim()) || Boolean(p.settings?.webhookConfigured));
  const hasEffectiveWx = !draftClearWxpusher && (Boolean(draftWxToken.trim()) || Boolean(p.settings?.wxpusherAppTokenConfigured)) && (Boolean(normalizeListInput(draftWxTopics)) || Boolean(normalizeListInput(draftWxUids)));
  const missingAnyChannelForSchedule = (draftDaily || draftWeekly || draftMonthly) && !hasEffectiveWecom && !hasEffectiveWx;
  const targetChannelDesc = p.settings?.wxpusherConfigured && p.settings?.webhookConfigured ? '个人微信（WxPusher）及企业微信群' : p.settings?.wxpusherConfigured ? '个人微信（WxPusher 订阅成员）' : '企业微信群';
  const submitSave = () => {
    if (!p.isAdmin || p.saving || p.pushing) return;
    void p.onSave({
      webhookUrl: draftClearWebhook ? null : (draftWebhook.trim() || null),
      clearWebhook: draftClearWebhook,
      wxpusherAppToken: draftClearWxpusher ? null : (draftWxToken.trim() || null),
      clearWxpusher: draftClearWxpusher,
      wxpusherTopicIds: draftClearWxpusher ? [] : draftWxTopics,
      wxpusherUids: draftClearWxpusher ? [] : draftWxUids,
      dailyEnabled: draftDaily, weeklyEnabled: draftWeekly, monthlyEnabled: draftMonthly, pushTime: draftPushTime,
    });
  };
  const busy = p.saving || p.pushing;
  const activeHallCount = Math.max(0, (p.report?.summary.hallCount ?? 0) - (p.report?.summary.zeroHallCount ?? 0));

  return (
    <>
      <UiModal visible={p.visible} title="业绩推送设置（微信 / 企微）" width={860} className="sp-wecom-modal" maskClosable={!busy} escToExit={!busy && !confirmPushOpen} onCancel={() => { if (!busy) p.onClose(); }}
        footer={<div className="sp-modal-footer"><UiButton disabled={!pushGuard.allowed} loading={p.pushing} title={pushGuard.disabledReason} onClick={() => { if (pushGuard.allowed) setConfirmPushOpen(true); }}>{pushGuard.buttonLabel}</UiButton><div className="sp-modal-footer-right"><UiButton disabled={busy} onClick={p.onClose}>取消</UiButton><UiButton type="primary" loading={p.saving} disabled={p.pushing} onClick={submitSave}>{p.saving ? '保存中…' : '保存设置'}</UiButton></div></div>}>
        <div className="sp-wecom-grid">
          <div className="sp-wecom-form">
            {p.error ? <UiAlertBar tone="danger" label="操作失败">{p.error}</UiAlertBar> : statusInfo.lastFailedReason ? <UiAlertBar tone="warning" label="上次发送失败">{statusInfo.lastLogText}：{statusInfo.lastFailedReason}</UiAlertBar> : null}
            <div className="sp-channel-tabs">
              <UiSegmented ariaLabel="推送通道" block value={channelTab} onChange={setChannelTab} items={CHANNEL_TABS.map(t => ({ value: t.value, label: `${t.label}${t.value === 'wxpusher' && p.settings?.wxpusherConfigured ? ' · 已配' : t.value === 'wecom' && p.settings?.webhookConfigured ? ' · 已配' : ''}` }))} />
            </div>
            {channelTab === 'wxpusher' ? (
              <div className="sp-channel-box">
                <div className="sp-form-block">
                  <div className="sp-form-label">
                    <label htmlFor="sp-wx-token">WxPusher AppToken</label>
                    {p.settings?.wxpusherAppTokenConfigured ? <UiButton type="text" status={draftClearWxpusher ? 'default' : 'danger'} className="sp-inline-text-btn" disabled={busy} onClick={() => setDraftClearWxpusher(v => { const next = !v; if (next) { setDraftWxToken(''); setDraftWxTopics(''); setDraftWxUids(''); } else { setDraftWxTopics(savedTopicsStr); setDraftWxUids(savedUidsStr); } return next; })}>{draftClearWxpusher ? '撤销清空' : '清空微信推送'}</UiButton> : null}
                  </div>
                  <div className="nj-theme nj-filter-control"><Input id="sp-wx-token" value={draftWxToken} disabled={draftClearWxpusher || busy} placeholder={p.settings?.wxpusherAppTokenMasked ? `已配置：${p.settings.wxpusherAppTokenMasked}（留空保持不变）` : 'AT_xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx'} onChange={setDraftWxToken} /></div>
                </div>
                <div className="sp-form-block">
                  <label htmlFor="sp-wx-topics" className="sp-form-label">主题 ID（推荐，个人微信扫码即订阅）</label>
                  <div className="nj-theme nj-filter-control"><Input id="sp-wx-topics" value={draftWxTopics} disabled={draftClearWxpusher || busy} placeholder="如 12345（多个用逗号隔开，最多 5 个）" onChange={setDraftWxTopics} /></div>
                </div>
                <div className="sp-form-block">
                  <label htmlFor="sp-wx-uids" className="sp-form-label">或指定接收人 UID（可选）</label>
                  <div className="nj-theme nj-filter-control"><Input id="sp-wx-uids" value={draftWxUids} disabled={draftClearWxpusher || busy} placeholder="如 UID_xxxx（多个用逗号隔开）" onChange={setDraftWxUids} /></div>
                  <div className={draftClearWxpusher ? 'sp-hint-danger' : 'nj-muted sp-channel-note'}>{draftClearWxpusher ? '已标记清空：点击「保存设置」后将清除微信推送配置。' : '在 wxpusher.zjiecode.com 建应用和主题后粘贴，不用固定 IP；团队成员个人微信扫主题二维码即可直收。'}</div>
                </div>
              </div>
            ) : (
              <div className="sp-channel-box">
                <div className="sp-form-block">
                  <label htmlFor="sp-wecom-webhook" className="sp-form-label">企业微信内部群 Webhook 地址</label>
                  <div className="nj-theme nj-filter-control"><Input id="sp-wecom-webhook" value={draftWebhook} disabled={draftClearWebhook || busy} placeholder={p.settings?.webhookMasked ? `已配置：${p.settings.webhookMasked}（留空保持不变）` : 'https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=...'} onChange={setDraftWebhook} /></div>
                  <div className="sp-webhook-hint"><span className={draftClearWebhook ? 'sp-hint-danger' : 'nj-muted'}>{draftClearWebhook ? '已标记清空：点击「保存设置」后将清除已保存的群机器人地址。' : '仅企业微信内部群支持添加群机器人；如同时配置微信推送，将双通道同步发送。'}</span>{p.settings?.webhookConfigured ? <UiButton type="text" status={draftClearWebhook ? 'default' : 'danger'} className="sp-inline-text-btn" disabled={busy} onClick={() => setDraftClearWebhook(v => { const next = !v; if (next) setDraftWebhook(''); return next; })}>{draftClearWebhook ? '撤销清空' : '清空已保存地址'}</UiButton> : null}</div>
                </div>
              </div>
            )}
            <div className="sp-form-block">
              <div className="sp-form-label">自动推送计划<span className="sp-form-label-sub">仅正式环境自动发送，重启防漏发防重发</span></div>
              <div className="sp-switch-list">{([['每日业绩报告', '每天发送当天全公司及各营业厅业绩', draftDaily, setDraftDaily], ['每周业绩报告', '每周日加发一条（统计周一至周日）', draftWeekly, setDraftWeekly], ['每月业绩报告', '每月最后一天加发一条（1 号至月末）', draftMonthly, setDraftMonthly]] as const).map(([title, desc, checked, setter]) => <div key={title} className="sp-switch-row"><div><div className="sp-switch-title">{title}</div><div className="sp-switch-desc">{desc}</div></div><UiSwitch size="small" checked={checked} disabled={busy} ariaLabel={title} onChange={setter} /></div>)}</div>
              {missingAnyChannelForSchedule ? <div className="sp-hint-warning">开启自动推送前，请先完善微信推送（WxPusher）或企业微信群机器人配置。</div> : null}
            </div>
            <div className="sp-switch-row sp-time-row"><div><div className="sp-switch-title">每日推送时间</div><div className="sp-switch-desc">日 / 周 / 月报统一按此时间发送</div></div><div className="sp-time-select"><UiSelect ariaLabel="每日推送时间" value={draftPushTime} choices={TIME_CHOICES} showSearch={false} disabled={busy} onChange={v => { if (v) setDraftPushTime(v); }} /></div></div>
          </div>
          <div className="sp-wecom-preview">
            <div className="sp-preview-head"><strong>{channelTab === 'wxpusher' ? '个人微信卡片预览' : '企微群消息预览'}</strong><span className="nj-muted">每天 {draftPushTime} 自动发送</span></div>
            <div className="sp-preview-bubble">
              <div className="sp-preview-title">【{MODE_LABELS[activeMode]}】{activePeriodLabel}</div>
              <div className="sp-preview-total"><div><strong>全公司合计</strong>：净销 <strong>{formatMoneyDisplay(p.report?.summary.netSalesAmount ?? '0.00')}</strong>（{p.report?.summary.netQty ?? '0'}件 · {activeHallCount}/{p.report?.summary.hallCount ?? 0}厅）</div><div className="nj-muted">销 {formatMoneyDisplay(p.report?.summary.salesAmount ?? '0.00')}（{p.report?.summary.salesQty ?? '0'}件）｜退 {formatMoneyDisplay(p.report?.summary.returnAmount ?? '0.00')}（{p.report?.summary.returnQty ?? '0'}件）</div></div>
              <div className="sp-preview-halls">{(p.report?.rows ?? []).slice(0, 5).map(r => <div key={r.hallKey} className={`sp-preview-hall ${isZeroHallRow(r) ? 'is-zero' : ''}`}><div><strong>{formatHallLabel(r)}</strong>：净 <strong>{formatMoneyDisplay(r.netSalesAmount)}</strong>（{r.netQty}件）</div><div className="nj-muted">销 {formatMoneyDisplay(r.salesAmount)}（{r.salesQty}件）｜退 {formatMoneyDisplay(r.returnAmount)}（{r.returnQty}件）</div></div>)}{(p.report?.rows.length ?? 0) > 5 ? <div className="nj-muted">… 其余 {(p.report?.rows.length ?? 0) - 5} 个营业厅（共 {p.report?.rows.length} 个）</div> : null}</div>
              <div className="sp-preview-foot"><div className="nj-muted">定时推送 · 截至 {draftPushTime} 已审核数据</div><div className="sp-num-primary">点此打开系统查看各营业厅商品明细 ›</div></div>
            </div>
          </div>
        </div>
      </UiModal>
      <UiModal visible={confirmPushOpen} title="确认立即补发业绩报告？" width={440} onCancel={() => { if (!p.pushing) setConfirmPushOpen(false); }} footer={<><UiButton disabled={p.pushing} onClick={() => setConfirmPushOpen(false)}>取消</UiButton><UiButton type="primary" loading={p.pushing} onClick={() => { setConfirmPushOpen(false); void p.onPushNow(); }}>确认发送</UiButton></>}>
        <p className="sp-confirm-copy">即将向<strong>{targetChannelDesc}</strong>发送<strong>【{MODE_LABELS[activeMode]}】{activePeriodLabel}</strong>的全公司及各营业厅已审核业绩数据，发送后无法撤回，确认继续吗？</p>
      </UiModal>
    </>
  );
}

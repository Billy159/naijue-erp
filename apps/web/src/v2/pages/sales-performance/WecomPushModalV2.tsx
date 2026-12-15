import { useEffect, useMemo, useState } from 'react';
import { Input, Switch } from '@arco-design/web-react';
import type { PerformancePeriodMode, SalesPerformanceReport, SaveWecomPerformanceSettingsInput, WecomPerformanceSettingsView } from '../../../../../../packages/application/src/sales-performance-ports.ts';
import { UiAlertBar, UiButton, UiModal, UiSelect, type UiSelectChoice } from '../../ui/index.ts';
import { describeWecomStatus, evaluateManualPushGuard, formatHallLabel, formatMoneyDisplay, isZeroHallRow, MODE_LABELS, PUSH_TIME_OPTIONS } from './core.ts';

export interface WecomPushModalV2Props { readonly visible: boolean; readonly isAdmin: boolean; readonly settings: WecomPerformanceSettingsView | null; readonly report: SalesPerformanceReport | null; readonly mode: PerformancePeriodMode; readonly anchorDate: string; readonly reportLoading: boolean; readonly reportError: string | null; readonly saving: boolean; readonly pushing: boolean; readonly error: string | null; readonly onClose: () => void; readonly onSave: (input: SaveWecomPerformanceSettingsInput) => Promise<void>; readonly onPushNow: () => Promise<void>; }
const TIME_CHOICES: readonly UiSelectChoice[] = PUSH_TIME_OPTIONS.map(t => ({ value: t, label: t }));
export function WecomPushModalV2(p: WecomPushModalV2Props) {
  const [draftWebhook, setDraftWebhook] = useState(''), [draftClearWebhook, setDraftClearWebhook] = useState(false), [draftDaily, setDraftDaily] = useState(false), [draftWeekly, setDraftWeekly] = useState(false), [draftMonthly, setDraftMonthly] = useState(false), [draftPushTime, setDraftPushTime] = useState('22:00'), [confirmPushOpen, setConfirmPushOpen] = useState(false);
  useEffect(() => { if (!p.visible) { setConfirmPushOpen(false); return; } setDraftWebhook(''); setDraftClearWebhook(false); setDraftDaily(p.settings?.dailyEnabled ?? false); setDraftWeekly(p.settings?.weeklyEnabled ?? false); setDraftMonthly(p.settings?.monthlyEnabled ?? false); setDraftPushTime(p.settings?.pushTime ?? '22:00'); }, [p.visible, p.settings]);
  const statusInfo = useMemo(() => describeWecomStatus(p.settings), [p.settings]), pushGuard = useMemo(() => evaluateManualPushGuard({ isAdmin: p.isAdmin, settings: p.settings, report: p.report, loading: p.reportLoading, error: p.reportError, draftWebhook, draftClearWebhook, wecomSaving: p.saving, wecomPushing: p.pushing }), [p.isAdmin, p.settings, p.report, p.reportLoading, p.reportError, draftWebhook, draftClearWebhook, p.saving, p.pushing]);
  if (!p.isAdmin) return null;
  const activeMode = p.report?.period.mode ?? p.mode, activePeriodLabel = p.report?.period.displayLabel ?? p.anchorDate;
  const missingWebhookForSchedule = (draftDaily || draftWeekly || draftMonthly) && (draftClearWebhook || (!draftWebhook.trim() && !p.settings?.webhookConfigured));
  const submitSave = () => { if (!p.isAdmin || p.saving || p.pushing) return; void p.onSave({ webhookUrl: draftClearWebhook ? null : (draftWebhook.trim() || null), clearWebhook: draftClearWebhook, dailyEnabled: draftDaily, weeklyEnabled: draftWeekly, monthlyEnabled: draftMonthly, pushTime: draftPushTime }); };
  return (
    <>
      <UiModal visible={p.visible} title="企业微信群机器人推送设置" width={820} className="sp-wecom-modal" maskClosable={!p.saving && !p.pushing} escToExit={!p.saving && !p.pushing && !confirmPushOpen} onCancel={() => { if (!p.saving && !p.pushing) p.onClose(); }}
        footer={<div className="sp-modal-footer"><UiButton disabled={!pushGuard.allowed} loading={p.pushing} title={pushGuard.disabledReason} onClick={() => { if (pushGuard.allowed) setConfirmPushOpen(true); }}>{pushGuard.buttonLabel}</UiButton><div className="sp-modal-footer-right"><UiButton disabled={p.saving || p.pushing} onClick={p.onClose}>取消</UiButton><UiButton type="primary" loading={p.saving} disabled={p.pushing} onClick={submitSave}>{p.saving ? '保存中…' : '保存设置'}</UiButton></div></div>}>
        <div className="sp-wecom-grid">
          <div className="sp-wecom-form">
            {p.error ? <UiAlertBar tone="danger" label="操作失败">{p.error}</UiAlertBar> : statusInfo.lastFailedReason ? <UiAlertBar tone="warning" label="上次发送失败">{statusInfo.lastLogText}：{statusInfo.lastFailedReason}</UiAlertBar> : null}
            <div className="sp-form-block">
              <label htmlFor="sp-wecom-webhook" className="sp-form-label">群机器人 Webhook 地址</label>
              <div className="nj-theme nj-filter-control"><Input id="sp-wecom-webhook" value={draftWebhook} disabled={draftClearWebhook || p.saving || p.pushing} placeholder={p.settings?.webhookMasked ? `已配置：${p.settings.webhookMasked}（留空保持不变）` : 'https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=...'} onChange={setDraftWebhook} /></div>
              <div className="sp-webhook-hint"><span className={draftClearWebhook ? 'sp-hint-danger' : 'nj-muted'}>{draftClearWebhook ? '已标记清空：点击「保存设置」后将清除已保存的群机器人地址。' : p.settings?.webhookConfigured ? '在企业微信群右上角「添加群机器人」获取；为保护密钥，已保存地址脱敏显示。' : '在企业微信群右上角「添加群机器人」复制 Webhook 地址粘贴到此处。'}</span>{p.settings?.webhookConfigured ? <UiButton type="text" status={draftClearWebhook ? 'default' : 'danger'} className="sp-inline-text-btn" disabled={p.saving || p.pushing} onClick={() => setDraftClearWebhook(v => { const next = !v; if (next) setDraftWebhook(''); return next; })}>{draftClearWebhook ? '撤销清空' : '清空已保存地址'}</UiButton> : null}</div>
            </div>
            <div className="sp-form-block">
              <div className="sp-form-label">自动推送计划<span className="sp-form-label-sub">仅正式环境自动发送，重启防漏发防重发</span></div>
              <div className="sp-switch-list">{([['每日业绩报告', '每天发送当天全公司及各营业厅业绩', draftDaily, setDraftDaily], ['每周业绩报告', '每周日加发一条（统计周一至周日）', draftWeekly, setDraftWeekly], ['每月业绩报告', '每月最后一天加发一条（1 号至月末）', draftMonthly, setDraftMonthly]] as const).map(([title, desc, checked, setter]) => <div key={title} className="sp-switch-row"><div><div className="sp-switch-title">{title}</div><div className="sp-switch-desc">{desc}</div></div><Switch size="small" checked={checked} disabled={p.saving || p.pushing} aria-label={title} onChange={setter} /></div>)}</div>
              {missingWebhookForSchedule ? <div className="sp-hint-warning">开启自动推送前，请先填写有效的企业微信群机器人地址。</div> : null}
            </div>
            <div className="sp-switch-row sp-time-row"><div><div className="sp-switch-title">每日推送时间</div><div className="sp-switch-desc">日 / 周 / 月报统一按此时间发送</div></div><div className="sp-time-select"><UiSelect ariaLabel="每日推送时间" value={draftPushTime} choices={TIME_CHOICES} showSearch={false} disabled={p.saving || p.pushing} onChange={v => { if (v) setDraftPushTime(v); }} /></div></div>
          </div>
          <div className="sp-wecom-preview">
            <div className="sp-preview-head"><strong>企微群消息效果预览</strong><span className="nj-muted">每天 {draftPushTime} 自动发送</span></div>
            <div className="sp-preview-bubble">
              <div className="sp-preview-title">【{MODE_LABELS[activeMode]}】{activePeriodLabel}</div>
              <div className="sp-preview-total"><div><strong>全公司合计</strong>：净销 <strong className="sp-num-primary">{formatMoneyDisplay(p.report?.summary.netSalesAmount ?? '0.00')}</strong>（{p.report?.summary.netQty ?? '0'}件）</div><div className="nj-muted">销 {formatMoneyDisplay(p.report?.summary.salesAmount ?? '0.00')}（{p.report?.summary.salesQty ?? '0'}件）｜退 {formatMoneyDisplay(p.report?.summary.returnAmount ?? '0.00')}（{p.report?.summary.returnQty ?? '0'}件）</div></div>
              <div className="sp-preview-halls">{(p.report?.rows ?? []).slice(0, 5).map(r => <div key={r.hallKey} className={`sp-preview-hall ${isZeroHallRow(r) ? 'is-zero' : ''}`}><div><strong>{formatHallLabel(r)}</strong>：净 <strong>{formatMoneyDisplay(r.netSalesAmount)}</strong>（{r.netQty}件）</div><div className="nj-muted">销 {formatMoneyDisplay(r.salesAmount)}（{r.salesQty}件）｜退 {formatMoneyDisplay(r.returnAmount)}（{r.returnQty}件）</div></div>)}{(p.report?.rows.length ?? 0) > 5 ? <div className="nj-muted">… 其余 {(p.report?.rows.length ?? 0) - 5} 个营业厅（共 {p.report?.rows.length} 个）</div> : null}</div>
              <div className="sp-preview-foot"><div className="nj-muted">定时推送 · 截至 {draftPushTime} 已审核数据</div><div className="sp-num-primary">点此打开系统查看各营业厅商品明细 ›</div></div>
            </div>
          </div>
        </div>
      </UiModal>
      <UiModal visible={confirmPushOpen} title="确认立即补发到企业微信群？" width={440} onCancel={() => { if (!p.pushing) setConfirmPushOpen(false); }} footer={<><UiButton disabled={p.pushing} onClick={() => setConfirmPushOpen(false)}>取消</UiButton><UiButton type="primary" loading={p.pushing} onClick={() => { setConfirmPushOpen(false); void p.onPushNow(); }}>确认发送</UiButton></>}>
        <p className="sp-confirm-copy">即将向企业微信群发送<strong>【{MODE_LABELS[activeMode]}】{activePeriodLabel}</strong>的全公司及各营业厅已审核业绩数据，发送后无法撤回，确认继续吗？</p>
      </UiModal>
    </>
  );
}

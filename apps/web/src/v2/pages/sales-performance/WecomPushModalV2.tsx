import { useEffect, useMemo, useState } from 'react';
import { Input } from '@arco-design/web-react';
import type { WecomPushPreviewView, PerformancePeriodMode, SalesPerformanceReport, SaveWecomPerformanceSettingsInput, WecomPerformanceSettingsView } from '../../../../../../packages/application/src/sales-performance-ports.ts';
import { UiAlertBar, UiButton, UiModal, UiSelect, UiSwitch, type UiSelectChoice } from '../../ui/index.ts';
import { describeWecomStatus, evaluateManualPushGuard, formatMoneyDisplay, MODE_LABELS, PUSH_TIME_OPTIONS } from './core.ts';

export interface WecomPushModalV2Props { readonly preview?: WecomPushPreviewView | null; readonly previewError?: string | null; readonly visible: boolean; readonly isAdmin: boolean; readonly settings: WecomPerformanceSettingsView | null; readonly report: SalesPerformanceReport | null; readonly mode: PerformancePeriodMode; readonly anchorDate: string; readonly reportLoading: boolean; readonly reportError: string | null; readonly saving: boolean; readonly pushing: boolean; readonly error: string | null; readonly onClose: () => void; readonly onSave: (input: SaveWecomPerformanceSettingsInput) => Promise<void>; readonly onPushNow: () => Promise<void>; }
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
      <UiModal visible={p.visible} title="企业微信群机器人推送设置" width={860} className="sp-wecom-modal" maskClosable={!p.saving && !p.pushing} escToExit={!p.saving && !p.pushing && !confirmPushOpen} onCancel={() => { if (!p.saving && !p.pushing) p.onClose(); }}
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
              <div className="sp-switch-list">{([['每日业绩报告', '每天发送当天全公司及各营业厅业绩', draftDaily, setDraftDaily], ['每周业绩报告', '每周日加发一条（统计周一至周日）', draftWeekly, setDraftWeekly], ['每月业绩报告', '每月最后一天加发一条（1 号至月末）', draftMonthly, setDraftMonthly]] as const).map(([title, desc, checked, setter]) => <div key={title} className="sp-switch-row"><div><div className="sp-switch-title">{title}</div><div className="sp-switch-desc">{desc}</div></div><UiSwitch size="small" checked={checked} disabled={p.saving || p.pushing} ariaLabel={title} onChange={setter} /></div>)}</div>
              {missingWebhookForSchedule ? <div className="sp-hint-warning">开启自动推送前，请先填写有效的企业微信群机器人地址。</div> : null}
            </div>
            <div className="sp-switch-row sp-time-row"><div><div className="sp-switch-title">每日推送时间</div><div className="sp-switch-desc">日 / 周 / 月报统一按此时间发送</div></div><div className="sp-time-select"><UiSelect ariaLabel="每日推送时间" value={draftPushTime} choices={TIME_CHOICES} showSearch={false} disabled={p.saving || p.pushing} onChange={v => { if (v) setDraftPushTime(v); }} /></div></div>
          </div>
          <div className="sp-wecom-preview">
            <div className="sp-preview-head"><strong>企微原生图文战报卡（第三版）</strong><span className="nj-muted">每天 {draftPushTime} 自动发送</span></div>
            {!p.preview ? <div className="sp-preview-bubble" role="status">{p.previewError ?? '正在加载实时战报…'}</div> : <div className="sp-preview-bubble sp-news-card">
              <div className={`sp-news-source ${p.preview.card.template_card.source.desc_color === 2 ? 'is-alert' : ''}`}><span className="sp-news-brand">杰</span>{p.preview.card.template_card.source.desc}</div>
              <div className="sp-preview-title">{p.preview.card.template_card.main_title.title}</div>
              <div className="sp-news-subtitle">{p.preview.card.template_card.main_title.desc}</div>
              <div className="sp-news-banner">
                <div className="sp-news-hero">
                  <div className="sp-news-hero-left"><div>全公司净销售额</div><strong>{formatMoneyDisplay(p.preview.banner.netSalesAmount)}</strong></div>
                  <div className="sp-news-hero-right"><span className={`sp-news-pill ${!/^-?0\.00$/.test(p.preview.banner.returnAmount) ? 'is-return' : ''}`}>{/^-?0\.00$/.test(p.preview.banner.returnAmount) ? '本期零退货' : `退 ${formatMoneyDisplay(p.preview.banner.returnAmount)}${p.preview.banner.returnRatePct ? ` · ${p.preview.banner.returnRatePct}` : ''}`}</span><small>{p.preview.banner.activeHallCount} / {p.preview.banner.totalHallCount} 厅开单{p.preview.banner.mtdCompact ? ` · 月累 ${p.preview.banner.mtdCompact.startsWith('-') ? `-¥${p.preview.banner.mtdCompact.slice(1)}` : `¥${p.preview.banner.mtdCompact}`}` : p.preview.banner.deltaPct ? ` · 较上期 ${p.preview.banner.deltaPct}` : ''}</small></div>
                </div>
                <div className="sp-news-bars"><div className="sp-news-bars-heading"><span>前 6 名净销售额占比{p.preview.banner.bars.some(b => b.highReturn) ? '（红条含大额退货）' : ''}</span><span>净销售额</span></div>{p.preview.banner.bars.length ? p.preview.banner.bars.map((b, index) => <div className="sp-news-bar-row" key={index}><span title={b.name}>{index + 1}. {b.name}</span><div className="sp-news-bar-track"><i style={{ width: `${b.sharePct}%`, background: b.highReturn ? '#F53F3F' : '#165DFF' }} /></div><span>{b.netFormatted.startsWith('-') ? `-¥${b.netFormatted.slice(1)}` : `¥${b.netFormatted}`}</span></div>) : <div className="sp-news-empty">本期暂无已审核销售记录</div>}</div>
              </div>
              <div className="sp-news-alert">{p.preview.card.template_card.vertical_content_list?.map(v => <div key={v.title}><strong>{v.title}</strong><p>{v.desc}</p></div>) ?? <p>{p.preview.card.template_card.sub_title_text}</p>}</div>
              <dl className="sp-news-summary">{p.preview.card.template_card.horizontal_content_list.map(v => <div key={v.keyname}><dt>{v.keyname}</dt><dd>{v.value}</dd></div>)}</dl>
              <div className="sp-preview-foot">{p.preview.card.template_card.jump_list.map(j => <div className="sp-num-primary" key={j.url}>{j.title} ›</div>)}</div>
              {!p.preview.hasPublicImageOrigin ? <small className="nj-muted">当前未配置公网 HTTPS 地址，实际发送为原生文字卡片。</small> : null}
            </div>}

          </div>
        </div>
      </UiModal>
      <UiModal visible={confirmPushOpen} title="确认立即补发到企业微信群？" width={440} onCancel={() => { if (!p.pushing) setConfirmPushOpen(false); }} footer={<><UiButton disabled={p.pushing} onClick={() => setConfirmPushOpen(false)}>取消</UiButton><UiButton type="primary" loading={p.pushing} onClick={() => { setConfirmPushOpen(false); void p.onPushNow(); }}>确认发送</UiButton></>}>
        <p className="sp-confirm-copy">即将向企业微信群发送<strong>【{MODE_LABELS[activeMode]}】{activePeriodLabel}</strong>的全公司及各营业厅已审核业绩数据，发送后无法撤回，确认继续吗？</p>
      </UiModal>
    </>
  );
}

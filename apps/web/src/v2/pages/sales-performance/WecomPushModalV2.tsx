import { useEffect, useMemo, useState } from 'react';
import { Input } from '@arco-design/web-react';
import type { WecomPushPreviewView, PerformancePeriodMode, SalesPerformanceReport, SaveWecomPerformanceSettingsInput, WecomPerformanceSettingsView, WecomPushDayMode } from '../../../../../../packages/application/src/sales-performance-ports.ts';
import { UiAlertBar, UiButton, UiModal, UiSelect, UiSwitch, type UiSelectChoice } from '../../ui/index.ts';
import { describeWecomStatus, evaluateManualPushGuard, formatMoneyDisplay, MODE_LABELS, PUSH_TIME_OPTIONS, renderHallChips } from './core.ts';

export interface WecomPushModalV2Props { readonly preview?: WecomPushPreviewView | null; readonly previewError?: string | null; readonly visible: boolean; readonly isAdmin: boolean; readonly settings: WecomPerformanceSettingsView | null; readonly report: SalesPerformanceReport | null; readonly mode: PerformancePeriodMode; readonly anchorDate: string; readonly reportLoading: boolean; readonly reportError: string | null; readonly saving: boolean; readonly pushing: boolean; readonly error: string | null; readonly onClose: () => void; readonly onSave: (input: SaveWecomPerformanceSettingsInput) => Promise<void>; readonly onPushNow: () => Promise<void>; }
const TIME_CHOICES: readonly UiSelectChoice[] = PUSH_TIME_OPTIONS.map(t => ({ value: t, label: t }));
export function WecomPushModalV2(p: WecomPushModalV2Props) {
  const [draftWebhook, setDraftWebhook] = useState(''), [draftClearWebhook, setDraftClearWebhook] = useState(false), [draftDaily, setDraftDaily] = useState(false), [draftWeekly, setDraftWeekly] = useState(false), [draftMonthly, setDraftMonthly] = useState(false), [draftPushTime, setDraftPushTime] = useState('22:00'), [confirmPushOpen, setConfirmPushOpen] = useState(false);
  const [draftPushDayMode, setDraftPushDayMode] = useState<WecomPushDayMode>('SAME_DAY');
  useEffect(() => { if (!p.visible) { setConfirmPushOpen(false); return; } setDraftWebhook(''); setDraftClearWebhook(false); setDraftDaily(p.settings?.dailyEnabled ?? false); setDraftWeekly(p.settings?.weeklyEnabled ?? false); setDraftMonthly(p.settings?.monthlyEnabled ?? false); setDraftPushTime(p.settings?.pushTime ?? '22:00'); setDraftPushDayMode(p.settings?.pushDayMode ?? 'SAME_DAY'); }, [p.visible, p.settings]);
  const statusInfo = useMemo(() => describeWecomStatus(p.settings), [p.settings]), pushGuard = useMemo(() => evaluateManualPushGuard({ isAdmin: p.isAdmin, settings: p.settings, report: p.report, loading: p.reportLoading, error: p.reportError, draftWebhook, draftClearWebhook, wecomSaving: p.saving, wecomPushing: p.pushing }), [p.isAdmin, p.settings, p.report, p.reportLoading, p.reportError, draftWebhook, draftClearWebhook, p.saving, p.pushing]);
  if (!p.isAdmin) return null;
  const activeMode = p.report?.period.mode ?? p.mode, activePeriodLabel = p.report?.period.displayLabel ?? p.anchorDate;
  const missingWebhookForSchedule = (draftDaily || draftWeekly || draftMonthly) && (draftClearWebhook || (!draftWebhook.trim() && !p.settings?.webhookConfigured));
  const previousDay = draftPushDayMode === 'PREVIOUS_DAY';
  const submitSave = () => { if (!p.isAdmin || p.saving || p.pushing) return; void p.onSave({ webhookUrl: draftClearWebhook ? null : (draftWebhook.trim() || null), clearWebhook: draftClearWebhook, dailyEnabled: draftDaily, weeklyEnabled: draftWeekly, monthlyEnabled: draftMonthly, pushTime: draftPushTime, pushDayMode: draftPushDayMode }); };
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
              <div className="sp-switch-list">
                <div className="sp-switch-row sp-push-day-row">
                  <div>
                    <div className="sp-switch-title">发送哪天的数据</div>
                    <div className="sp-switch-desc">选择当晚发今天的数据，还是第二天发昨天的数据</div>
                  </div>
                  <div className="sp-seg-group" role="group" aria-label="发送哪天的数据">
                    {([['SAME_DAY', '发当天数据'], ['PREVIOUS_DAY', '发昨天数据']] as const).map(([mode, label]) => (
                      <button key={mode} type="button" className={`sp-seg-btn ${draftPushDayMode === mode ? 'is-active' : ''}`} aria-pressed={draftPushDayMode === mode} disabled={p.saving || p.pushing} onClick={() => setDraftPushDayMode(mode)}>{label}</button>
                    ))}
                  </div>
                </div>
                {([
                  ['每日业绩报告', previousDay ? '次日定时发送昨日全公司及各营业厅完整业绩' : '每天定时发送今日全公司及各营业厅业绩', draftDaily, setDraftDaily],
                  ['每周业绩报告', previousDay ? '每周一加发一条（统计上周一至上周日完整 7 天）' : '每周日加发一条（统计本周一至周日 7 天）', draftWeekly, setDraftWeekly],
                  ['每月业绩报告', previousDay ? '每月 1 号加发一条（统计上月 1 号至月末整月）' : '每月最后一天加发一条（统计本月 1 号至月末）', draftMonthly, setDraftMonthly],
                ] as const).map(([title, desc, checked, setter]) => (
                  <div key={title} className="sp-switch-row">
                    <div><div className="sp-switch-title">{title}</div><div className="sp-switch-desc">{desc}</div></div>
                    <UiSwitch size="small" checked={checked} disabled={p.saving || p.pushing} ariaLabel={title} onChange={setter} />
                  </div>
                ))}
              </div>
              {missingWebhookForSchedule ? <div className="sp-hint-warning">开启自动推送前，请先填写有效的企业微信群机器人地址。</div> : null}
            </div>
            <div className="sp-switch-row sp-time-row"><div><div className="sp-switch-title">每日推送时间</div><div className="sp-switch-desc">日 / 周 / 月报统一按此时间发送</div></div><div className="sp-time-select"><UiSelect ariaLabel="每日推送时间" value={draftPushTime} choices={TIME_CHOICES} showSearch={false} disabled={p.saving || p.pushing} onChange={v => { if (v) setDraftPushTime(v); }} /></div></div>
          </div>
          <div className="sp-wecom-preview">
            <div className="sp-preview-head"><strong>企微战报预览（手机大字高清长图）</strong><span className="nj-muted">{previousDay ? '次日' : '当天'} {draftPushTime} 自动发图</span></div>
            {!p.preview ? <div className="sp-preview-bubble" role="status">{p.previewError ?? '正在加载实时战报…'}</div> : <div className="sp-preview-bubble sp-news-card">
              <div className="sp-v5-hero">
                <div className="sp-v5-top"><span className="sp-news-source"><span className="sp-news-brand">杰</span>杰威亚服饰 · 业绩{activeMode === 'DAY' ? '日报' : activeMode === 'WEEK' ? '周报' : '月报'}</span><span className="sp-v5-date">{p.preview.poster.dateBadge}</span></div>
                <div className="sp-v5-main"><div className="sp-v5-k">全公司净销售额</div><div className="sp-v5-num-row"><strong>{formatMoneyDisplay(p.preview.poster.netSalesAmount)}</strong>{p.preview.poster.periodDeltaPct ? <span className={`sp-v5-delta ${p.preview.poster.periodDeltaPct.startsWith('-') ? 'is-down' : 'is-up'}`}>{p.preview.poster.periodDeltaPct.startsWith('-') ? '▼' : '▲'} {p.preview.poster.periodDeltaLabel} {p.preview.poster.periodDeltaPct}</span> : null}</div><div className="sp-v5-sub">{p.preview.poster.hqSummary ? `门店 ${formatMoneyDisplay(p.preview.poster.retailNetSalesAmount)} + 总仓 ${formatMoneyDisplay(p.preview.poster.hqSummary.netSalesAmount)} · ` : ''}主装 {p.preview.poster.mainNetQty} 件{p.preview.poster.mainUnitAvgPrice ? `（均价 ¥${p.preview.poster.mainUnitAvgPrice}）` : ''}</div></div>
                <div className="sp-v5-metrics"><div><span>{activeMode === 'DAY' ? '今日' : activeMode === 'WEEK' ? '本周' : '本月'}销售</span><strong>{formatMoneyDisplay(p.preview.poster.salesAmount)}</strong><small>售 {p.preview.poster.salesQty} 件</small></div><div><span>{activeMode === 'DAY' ? '今日' : activeMode === 'WEEK' ? '本周' : '本月'}退货</span><strong className={!/^-?0\.00$/.test(p.preview.poster.returnAmount) ? 'sp-num-neg' : 'sp-num-muted'}>{formatMoneyDisplay(p.preview.poster.returnAmount)}</strong><small>{!/^-?0\.00$/.test(p.preview.poster.returnAmount) ? `退 ${p.preview.poster.returnQty} 件${p.preview.poster.returnRatePct ? ` · ${p.preview.poster.returnRatePct}` : ''}` : '零退货'}</small></div><div><span>门店开单</span><strong className="sp-num-primary">{p.preview.poster.retailActiveCount} / {p.preview.poster.retailTotalCount}</strong><small>{Math.max(0, p.preview.poster.retailTotalCount - p.preview.poster.retailActiveCount)} 厅挂零</small></div></div>
                {p.preview.poster.mtdCompact ? <div className="sp-v5-mtd"><span>本月累计 <strong>{p.preview.poster.mtdCompact.startsWith('-') ? `-¥${p.preview.poster.mtdCompact.slice(1)}` : `¥${p.preview.poster.mtdCompact}`}</strong></span><span>{[p.preview.poster.mtdMomPct ? `比上月 ${p.preview.poster.mtdMomPct}` : '', p.preview.poster.mtdYoyPct ? `比去年 ${p.preview.poster.mtdYoyPct}` : ''].filter(Boolean).join(' · ')}</span></div> : null}
              </div>
              {p.preview.poster.zeroStreakAlerts.length > 0 || p.preview.poster.highReturnAlerts.length > 0 ? <div className="sp-v5-alert">{p.preview.poster.zeroStreakAlerts.length > 0 ? <div><span className="sp-v5-tag is-warn">连挂≥3天</span>{p.preview.poster.zeroStreakAlerts.slice(0, 3).map(a => `${a.hallName}(${a.zeroDays}天)`).join('、')}</div> : null}{p.preview.poster.highReturnAlerts.length > 0 ? <div><span className="sp-v5-tag is-red">大额退货</span>{p.preview.poster.highReturnAlerts.slice(0, 2).map(a => `${a.hallName}${a.isHq ? '(总仓)' : ''} 退${formatMoneyDisplay(a.returnAmount)}`).join('、')}</div> : null}</div> : null}
              <div className="sp-v5-stores"><div className="sp-news-bars-heading"><span>有业绩门店（全部 {p.preview.poster.stores.length} 厅 · 不含总仓与闭店）</span><span>净销</span></div>{p.preview.poster.stores.length ? p.preview.poster.stores.map((s, i) => <div className="sp-v5-srow" key={s.hallName}><div className="sp-v5-stop"><span><strong>{i + 1}. {s.hallName}</strong></span><span><strong>{formatMoneyDisplay(s.netSalesAmount)}</strong> <small>{s.netQty}件</small></span></div><div className="sp-news-bar-track"><i style={{ width: `${s.sharePct}%`, background: s.highReturn ? '#F53F3F' : '#165DFF' }} /></div><div className="sp-v5-chips">{renderHallChips({ mtdRank: s.mtdRank, mtdRankDelta: s.mtdRankDelta, mtdIsNew: s.mtdIsNew, momPct: s.momPct, yoyPct: s.yoyPct }).map((c, ci) => <span key={ci} className={c.cls}>{c.text}</span>)}</div></div>) : <div className="sp-news-empty">本期暂无零售门店开单记录</div>}</div>
              {p.preview.poster.zeroHalls.length > 0 ? <div className="sp-v5-zeros"><div className="sp-news-bars-heading"><span>{activeMode === 'DAY' ? '今日' : activeMode === 'WEEK' ? '本周' : '本月'}零业绩门店（全部 {p.preview.poster.zeroHalls.length} 厅）</span><span>红框为连挂≥3天</span></div><div className="sp-v5-zgrid">{p.preview.poster.zeroHalls.map(z => <span key={z.hallName} className={z.zeroDays !== null && z.zeroDays >= 3 ? 'is-danger' : ''}>{z.hallName}{z.zeroDays !== null ? ` (${z.zeroDays}天)` : ''}</span>)}</div></div> : null}
              {p.preview.poster.hqSummary ? <div className="sp-v5-hq">总仓不参与排行：{p.preview.poster.hqSummary.hallName} 净 {formatMoneyDisplay(p.preview.poster.hqSummary.netSalesAmount)}</div> : null}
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

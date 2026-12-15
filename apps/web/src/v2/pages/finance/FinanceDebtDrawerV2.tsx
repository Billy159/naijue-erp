import type { FinanceReferencesResult } from '../../../../../../packages/application/src/finance-ports.ts';
import type { FinanceAdjustDirection, FinancePartyKind } from '../../../../../../packages/domain/src/finance.ts';
import { UiAlertBar, UiButton, UiCheckbox, UiDatePicker, UiDrawer, UiFilterInput, UiMoneyInput, UiSegmented, UiSelect, UiStatusTag, type UiSelectChoice } from '../../ui/index.ts';
import { computeDebtPreviewAfter, formatSignedYuanMinor, toMinorBig } from './finance-v2-core.ts';

export interface DebtEditingTarget {
  readonly id: string; readonly version: number; readonly number: string; readonly status: 'DRAFT' | 'APPROVED' | 'VOID';
  readonly origPartyKey: string; readonly origDirection: FinanceAdjustDirection; readonly origSignedMinor: bigint;
  readonly origDate: string; readonly origAmount: string; readonly origNote: string; readonly origIncludeInProfit: boolean;
}

export interface FinanceDebtDrawerV2Props {
  readonly visible: boolean; readonly editing: DebtEditingTarget | null; readonly viewOnly: boolean; readonly dirty: boolean;
  readonly copiedFrom: string | null; readonly copyWarning: string | null; readonly copySeq: number;
  readonly partyKey: string; readonly date: string; readonly side: 'RECEIVABLE' | 'PAYABLE' | null;
  readonly amount: string; readonly note: string; readonly includeInProfit: boolean; readonly busy: boolean; readonly uncertain: boolean;
  readonly error: string | null; readonly hasSelectedPartyView: boolean; readonly refs: FinanceReferencesResult | null;
  readonly allPartyChoices: readonly UiSelectChoice[];
  readonly onPartyChange: (nextKey: string) => void; readonly onDateChange: (nextDate: string) => void; readonly onSideChange: (nextSide: 'RECEIVABLE' | 'PAYABLE') => void;
  readonly onAmountChange: (nextAmount: string) => void; readonly onNoteChange: (nextNote: string) => void; readonly onIncludeInProfitChange: (checked: boolean) => void;
  readonly onRequestClose: () => void; readonly onEnterEdit: () => void; readonly onCancelEdit: () => void; readonly onCopyAsNew: () => void;
  readonly onSubmit: (keepNext: boolean) => void; readonly onRequestVoid: (target: { readonly id: string; readonly version: number; readonly number: string }) => void;
  readonly onAbandonUncertain: () => void;
  readonly onJumpPartyLedger: (target: { readonly partyKind: FinancePartyKind; readonly partyId: string; readonly code: string; readonly name: string; readonly isRetail?: boolean | undefined }) => void;
}

export function FinanceDebtDrawerV2(p: FinanceDebtDrawerV2Props) {
  if (!p.visible) return null;
  const locked = p.busy || p.uncertain, fieldDisabled = locked || p.viewOnly;
  const partyObj = p.refs?.parties.find(pt => `${pt.kind}:${pt.id}` === p.partyKey) ?? null;
  const previewAfter = computeDebtPreviewAfter({ partyNetReceivable: partyObj?.netReceivable, debtSide: p.side, debtAmount: p.amount, sameEditingParty: Boolean(p.editing && p.editing.origPartyKey === p.partyKey), origSignedMinor: p.editing?.origSignedMinor ?? 0n });
  const statusTag = p.editing ? (p.editing.status === 'VOID' ? <UiStatusTag tone="neutral" label="已作废" /> : p.viewOnly ? <UiStatusTag tone="success" label="已入账" /> : <UiStatusTag tone="info" label="编辑中" />) : <UiStatusTag tone="neutral" label="不动资金账户" />;

  const footerNode = (
    <div className="fin-v2-drawer-foot">
      <div className="fin-v2-drawer-foot-left">{p.editing && p.editing.status !== 'VOID' ? <UiButton status="danger" disabled={locked} onClick={() => p.onRequestVoid({ id: p.editing!.id, version: p.editing!.version, number: p.editing!.number })}>作废单据</UiButton> : !p.editing ? <UiButton disabled={locked} onClick={p.onRequestClose}>取消</UiButton> : null}</div>
      <div className="fin-v2-drawer-foot-right">
        {p.editing && p.viewOnly ? (
          <>
            <UiButton disabled={locked} onClick={p.onCopyAsNew}>复制为新单</UiButton>
            {p.editing.status !== 'VOID' ? <UiButton type="primary" disabled={locked} onClick={p.onEnterEdit}>编辑</UiButton> : null}
          </>
        ) : p.editing ? (
          <>
            <UiButton disabled={locked} onClick={p.onCopyAsNew}>复制为新单</UiButton>
            <UiButton disabled={locked} onClick={p.onCancelEdit}>取消</UiButton>
            <UiButton type="primary" loading={p.busy} disabled={p.busy} onClick={() => p.onSubmit(false)}>{p.busy ? '保存中…' : p.uncertain ? '重试保存' : '保存'}</UiButton>
          </>
        ) : (
          <>
            <UiButton disabled={locked} onClick={() => p.onSubmit(true)}>保存并再记一笔</UiButton>
            <UiButton type="primary" loading={p.busy} disabled={p.busy} onClick={() => p.onSubmit(false)}>{p.busy ? '保存中…' : p.uncertain ? '重试保存' : '保存'}</UiButton>
          </>
        )}
      </div>
    </div>
  );

  return (
    <UiDrawer visible width={600} maskClosable={!locked && !p.dirty} escToExit={!locked} closable={!locked} closeLabel="关闭欠账单抽屉" className={`fin-v2-drawer--debt ${p.viewOnly ? 'fin-v2-drawer-readonly' : 'fin-v2-drawer-form'}`} bodyClassName="fin-v2-drawer-body" onClose={() => { if (!locked) p.onRequestClose(); }} title={<div className="td-head-left"><span className="td-doc-no">{p.editing ? `${p.viewOnly ? '查看' : '编辑'}欠账单 · ${p.editing.number}` : '登记欠账'}</span>{statusTag}{p.dirty && !p.viewOnly ? <span className="td-save-state is-dirty">· 有未保存修改</span> : null}</div>} footer={footerNode}>
      {p.error ? <UiAlertBar tone="danger" label="提示">{p.error}</UiAlertBar> : null}
      {!p.editing && p.copiedFrom ? <UiAlertBar tone="info" label="复制提示">已复制自 <strong>{p.copiedFrom}</strong>：日期已设为今天，金额已清空</UiAlertBar> : null}
      {!p.editing && p.copyWarning ? <UiAlertBar tone="warning" label="核对提醒">{p.copyWarning}</UiAlertBar> : null}
      {p.uncertain ? <div data-finance-uncertain="true"><UiAlertBar tone="danger" label="提交结果待确认" actions={<UiButton disabled={p.busy} onClick={p.onAbandonUncertain}>放弃并刷新</UiButton>}>上次提交结果待确认：表单已锁定原内容，请点「重试保存」取回结果；若确认已入账可放弃关闭。</UiAlertBar></div> : null}
      <fieldset disabled={fieldDisabled} className="fin-v2-form-fieldset">
        <div className="fin-v2-drawer-section fin-v2-drawer-section--first">
          <div className="fin-v2-grid-2">
            <div className="fin-v2-field"><span className="fin-v2-field-label">往来单位（供应商 / 客户）<span className="fin-v2-req">*</span></span><UiSelect choices={p.allPartyChoices} value={p.partyKey} onChange={p.onPartyChange} popupMatchWidth={false} popupMinWidth={380} highlightMatch placeholder="搜索往来单位名称或编码…" disabled={fieldDisabled} ariaLabel="欠账往来单位" /></div>
            <div className="fin-v2-field"><span className="fin-v2-field-label">业务日期<span className="fin-v2-req">*</span></span><UiDatePicker ariaLabel="业务日期" disabled={fieldDisabled} value={p.date} onChange={v => { if (v) p.onDateChange(v); }} /></div>
          </div>
          {partyObj ? (() => {
            const pNetM = toMinorBig(partyObj.netReceivable);
            return (
              <div className="fin-v2-callout">
                <span>当前往来余额：<strong className={pNetM < 0n ? 'fin-v2-neg' : pNetM > 0n ? 'fin-v2-pos' : ''}>{formatSignedYuanMinor(pNetM)}</strong>（{pNetM === 0n ? '已结清' : pNetM < 0n ? '应付' : '应收'}）</span>
                {p.editing && p.viewOnly && !p.hasSelectedPartyView ? <UiButton type="text" disabled={locked} onClick={() => p.onJumpPartyLedger({ partyKind: partyObj.kind, partyId: partyObj.id, code: partyObj.code, name: partyObj.name, isRetail: partyObj.isRetail })}>查看对账明细 →</UiButton> : null}
              </div>
            );
          })() : null}
        </div>
        <div className="fin-v2-drawer-section">
          <div className="fin-v2-grid-even">
            <div className="fin-v2-field"><span className="fin-v2-field-label">类型<span className="fin-v2-req">*</span></span><UiSegmented className="fin-v2-debt-seg" ariaLabel="欠账类型" disabled={fieldDisabled} value={p.side} onChange={p.onSideChange} items={[{ value: 'RECEIVABLE', label: '+ 应收', tone: 'primary' }, { value: 'PAYABLE', label: '- 应付', tone: 'danger' }]} /></div>
            <div className="fin-v2-field"><span className="fin-v2-field-label">金额<span className="fin-v2-req">*</span></span><UiMoneyInput key={`debt-amt-${p.copySeq}`} value={p.amount} onChange={p.onAmountChange} disabled={fieldDisabled} ariaLabel="登记欠款金额" autoFocus={!p.editing} /></div>
          </div>
          <div className="fin-v2-field"><span className="fin-v2-field-label">备注说明</span><UiFilterInput value={p.note} disabled={fieldDisabled} onChange={p.onNoteChange} placeholder="选填，如 员工工资/社保挂账、坏账核销、质量扣款" aria-label="备注说明" /></div>
          <div className="fin-v2-field">
            <UiCheckbox checked={p.includeInProfit} disabled={fieldDisabled} onChange={p.onIncludeInProfitChange}>计入经营利润表（坏账核销 / 结账抹零）</UiCheckbox>
            {p.includeInProfit && p.side ? <span className="fin-v2-muted" style={{ fontSize: 12 }}>{p.side === 'PAYABLE' ? '将按负损益（减少利润、核销应收）计入经营利润表；客户坏账请选择「- 应付」' : '将按正损益（增加利润、减免应付）计入经营利润表；客户坏账请选择「- 应付」'}</span> : null}
          </div>
        </div>
      </fieldset>
      {!p.viewOnly && previewAfter ? <UiAlertBar tone="info" label="余额预览">保存后：「{partyObj?.name}」期末余额：<strong>{previewAfter}</strong></UiAlertBar> : null}
    </UiDrawer>
  );
}

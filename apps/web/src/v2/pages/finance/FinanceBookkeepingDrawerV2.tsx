import { useMemo, type Dispatch, type SetStateAction } from 'react';
import type { FinanceReferencesResult } from '../../../../../../packages/application/src/finance-ports.ts';
import { STAT_GROUP_LABELS, formatMoney, formatSignedBalance, formatSignedYuan } from '../../../finance/client.ts';
import { UiAlertBar, UiButton, UiDatePicker, UiDrawer, UiFilterInput, UiStatusTag, type UiSelectChoice } from '../../ui/index.ts';
import { absBigInt, computePaymentOffsetPreview, computeQuickFillDebtAmount, drawerTitleFor, formatMinorDecimal, nextDraftKey, parseExactMoneyMinor, sumMinorDrafts, toMinorBig, type BookkeepingEditorState, type LineDraft } from './finance-v2-core.ts';
import { FinanceAmountInput, FinanceSegmented, FinanceWideSelect, buildAccountChoices } from './finance-v2-shared.tsx';

export interface FinanceBookkeepingDrawerV2Props {
  readonly editor: BookkeepingEditorState; readonly refs: FinanceReferencesResult | null; readonly dirty: boolean; readonly drawerErr: string | null;
  readonly saving: boolean; readonly uncertainAction: 'SAVE_AND_APPROVE' | 'SAVE_DRAFT' | null;
  readonly setEditor: Dispatch<SetStateAction<BookkeepingEditorState | null>>;
  readonly onClearError: () => void; readonly onRequestClose: () => void; readonly onEnterEdit: () => void; readonly onCancelEdit: () => void;
  readonly onCopyAsNew: () => void; readonly onSubmit: (action: 'SAVE_AND_APPROVE' | 'SAVE_DRAFT', keepNext?: boolean) => void;
  readonly onRequestVoid: (target: BookkeepingEditorState) => void; readonly onAbandonUncertain: () => void;
}

export function FinanceBookkeepingDrawerV2(p: FinanceBookkeepingDrawerV2Props) {
  const { editor, refs, dirty, drawerErr, saving, uncertainAction, setEditor, onClearError, onRequestClose, onEnterEdit, onCancelEdit, onCopyAsNew, onSubmit, onRequestVoid, onAbandonUncertain } = p;
  const isExpenseFamily = editor.docKind === 'EXPENSE' || editor.docKind === 'PAYMENT';
  const isIncomeFamily = editor.docKind === 'RECEIPT' || editor.docKind === 'OTHER_INCOME';
  const isTransfer = editor.docKind === 'ACCOUNT_TRANSFER', isLineDoc = editor.docKind === 'EXPENSE' || editor.docKind === 'OTHER_INCOME';
  const isViewMode = editor.mode === 'VIEW', editorLocked = saving || uncertainAction !== null, fieldDisabled = editorLocked || isViewMode;
  const canEdit = Boolean(editor.id && editor.status !== 'VOID');

  const sortedParties = useMemo(() => {
    if (!refs) return [];
    const preferSupplier = editor.docKind === 'PAYMENT' || editor.docKind === 'EXPENSE', curPartyKey = editor.partyKey;
    return refs.parties.filter(pt => pt.enabled || `${pt.kind}:${pt.id}` === curPartyKey).sort((a, b) => {
      if (Boolean(a.isRetail) !== Boolean(b.isRetail)) return a.isRetail ? 1 : -1;
      const rank = (k: 'SUPPLIER' | 'CUSTOMER') => (preferSupplier ? (k === 'SUPPLIER' ? 0 : 1) : (k === 'CUSTOMER' ? 0 : 1));
      if (rank(a.kind) !== rank(b.kind)) return rank(a.kind) - rank(b.kind);
      const absA = absBigInt(toMinorBig(a.netReceivable)), absB = absBigInt(toMinorBig(b.netReceivable));
      if ((absA > 0n) !== (absB > 0n)) return absA > 0n ? -1 : 1;
      return a.name.localeCompare(b.name, 'zh-CN');
    });
  }, [refs, editor.docKind, editor.partyKey]);

  const partyChoices = useMemo<readonly UiSelectChoice[]>(() => sortedParties.map(pt => ({
    value: `${pt.kind}:${pt.id}`, label: `${pt.code} ${pt.name}${pt.enabled ? '' : '（已停用）'}`,
    badge: pt.isRetail ? '零售' : pt.kind === 'SUPPLIER' ? '供应商' : '客户',
    meta: formatSignedYuan(pt.netReceivable, { showPlus: true, zeroText: '已结清' }),
    search: `${pt.code} ${pt.name} ${pt.kind === 'SUPPLIER' ? '供应商' : '客户'}`,
  })), [sortedParties]);

  const hallChoices = useMemo<readonly UiSelectChoice[]>(() => (refs?.halls ?? []).filter(h => h.enabled || h.id === editor.hallId).map(h => ({ value: h.id, label: h.enabled ? h.name : `${h.name}（已撤柜）`, badge: '门店', search: h.name })), [refs, editor.hallId]);

  const accountChoices = useMemo(() => {
    const keepIds: string[] = [];
    if (editor.fromAccountId) keepIds.push(editor.fromAccountId);
    if (editor.toAccountId) keepIds.push(editor.toAccountId);
    for (const s of editor.settlements) if (s.paymentAccountId) keepIds.push(s.paymentAccountId);
    return buildAccountChoices(refs, { showBalance: true, includeDisabled: false, alwaysIncludeAccountIds: keepIds });
  }, [refs, editor.fromAccountId, editor.toAccountId, editor.settlements]);

  const catList = useMemo(() => {
    if (!refs || !isLineDoc) return [];
    const kind = editor.docKind === 'EXPENSE' ? 'EXPENSE' : 'INCOME', curSet = new Set(editor.lines.map(l => l.categoryId));
    return refs.categories.filter(c => c.kind === kind && ((c.isLeaf && c.enabled) || curSet.has(c.id)));
  }, [refs, isLineDoc, editor.docKind, editor.lines]);

  const catChoices = useMemo<readonly UiSelectChoice[]>(() => catList.map(c => ({
    value: c.id, label: `${c.code} ${c.name}${c.enabled ? '' : '（历史旧项）'}`,
    ...(c.includeInProfit ? {} : { badge: '不计利润' }), meta: STAT_GROUP_LABELS[c.statGroup],
    search: `${c.code} ${c.name} ${STAT_GROUP_LABELS[c.statGroup]}`,
  })), [catList]);

  const effectiveUnpaid = editor.unpaidCredit && editor.settlements.every(s => !s.paymentAccountId && !s.amount.trim());
  const lineMinor = sumMinorDrafts(editor.lines), settleMinor = effectiveUnpaid ? 0n : sumMinorDrafts(editor.settlements);
  const offsetPreview = computePaymentOffsetPreview(settleMinor, editor.discountAmount), splitDiffMinor = lineMinor - settleMinor;
  const selectedParty = sortedParties.find(pt => `${pt.kind}:${pt.id}` === editor.partyKey) ?? null;
  const partyNetMinor = selectedParty ? (parseExactMoneyMinor(selectedParty.netReceivable) ?? 0n) : 0n;
  const canQuickFillDebt = !editor.id && !isViewMode && selectedParty !== null && editor.settlements.length <= 1 && ((editor.docKind === 'PAYMENT' && partyNetMinor < 0n) || (editor.docKind === 'RECEIPT' && partyNetMinor > 0n));
  const showLinePurpose = isLineDoc && (editor.lines.length > 1 || editor.lines.some(l => l.purpose.trim() !== ''));
  const showSplitAccounts = editor.settlements.length > 1 || (isLineDoc && editor.splitMode && !editor.isPartialCredit && !effectiveUnpaid);

  const updateLine = (key: string, patch: Partial<LineDraft>) => setEditor(prev => {
    if (!prev) return prev;
    const prevLineMinor = sumMinorDrafts(prev.lines), nextLines = prev.lines.map(l => (l.key === key ? { ...l, ...patch } : l));
    let nextSettlements = prev.settlements;
    if (!prev.splitMode && !prev.unpaidCredit && !prev.isPartialCredit && prev.settlements.length === 1 && patch.amount !== undefined) {
      const curStr = prev.settlements[0]!.amount.trim(), curMinor = parseExactMoneyMinor(curStr);
      if (curStr === '' || curMinor === prevLineMinor) { const nextSum = sumMinorDrafts(nextLines); nextSettlements = [{ ...prev.settlements[0]!, amount: nextSum !== 0n ? formatMinorDecimal(nextSum) : '' }]; }
    }
    return { ...prev, lines: nextLines, settlements: nextSettlements };
  });

  const removeLine = (lineKey: string) => setEditor(prev => {
    if (!prev || prev.lines.length <= 1) return prev;
    const prevLineM = sumMinorDrafts(prev.lines), nextLines = prev.lines.filter(l => l.key !== lineKey);
    let nextSet = prev.settlements;
    if (!prev.splitMode && !prev.unpaidCredit && !prev.isPartialCredit && prev.settlements.length === 1) {
      const curStr = prev.settlements[0]!.amount.trim(), curM = parseExactMoneyMinor(curStr);
      if (curStr === '' || curM === prevLineM) { const ns = sumMinorDrafts(nextLines); nextSet = [{ ...prev.settlements[0]!, amount: ns !== 0n ? formatMinorDecimal(ns) : '' }]; }
    }
    return { ...prev, lines: nextLines, settlements: nextSet };
  });

  const switchFamilyKind = (nextKind: 'EXPENSE' | 'PAYMENT' | 'RECEIPT' | 'OTHER_INCOME') => {
    if (editorLocked || editor.docKind === nextKind) return;
    onClearError();
    setEditor(prev => {
      if (!prev) return prev;
      const firstExpCat = (refs?.recentExpenseCategoryIds ?? []).find(id => refs?.categories.some(c => c.id === id && c.enabled && c.isLeaf)) ?? refs?.categories.find(c => c.kind === 'EXPENSE' && c.enabled && c.isLeaf)?.id ?? '';
      const nextLines = nextKind === 'EXPENSE' && prev.lines.length === 0 ? [{ key: nextDraftKey(), categoryId: firstExpCat, amount: '', purpose: '' }] : nextKind === 'OTHER_INCOME' && prev.lines.length === 0 ? [{ key: nextDraftKey(), categoryId: '', amount: '', purpose: '' }] : prev.lines;
      const toLineDoc = nextKind === 'EXPENSE' || nextKind === 'OTHER_INCOME', lineSum = sumMinorDrafts(nextLines);
      const nextSet = toLineDoc && prev.settlements.length === 1 ? [{ ...prev.settlements[0]!, amount: lineSum !== 0n ? formatMinorDecimal(lineSum) : '' }] : prev.settlements;
      return { ...prev, docKind: nextKind, unpaidCredit: false, isPartialCredit: false, splitMode: prev.settlements.length > 1, partyKey: toLineDoc ? '' : prev.partyKey, lines: nextLines, settlements: nextSet };
    });
  };

  const addAccountSplit = () => setEditor(prev => {
    if (!prev) return prev;
    const lm = isLineDoc ? sumMinorDrafts(prev.lines) : 0n;
    const base = prev.settlements.length === 1 && isLineDoc && !prev.splitMode && !prev.isPartialCredit && !prev.unpaidCredit && !prev.settlements[0]!.amount.trim() && lm !== 0n ? [{ ...prev.settlements[0]!, amount: formatMinorDecimal(lm) }] : prev.settlements;
    return { ...prev, splitMode: true, settlements: [...base, { key: nextDraftKey(), paymentAccountId: '', amount: '' }] };
  });

  const fillFullDebt = () => {
    if (!selectedParty || partyNetMinor === 0n) return;
    setEditor(prev => {
      if (!prev) return prev;
      const { amount, keepDiscount } = computeQuickFillDebtAmount(partyNetMinor, prev.discountAmount);
      return { ...prev, discountAmount: keepDiscount ? prev.discountAmount : '', settlements: [{ ...(prev.settlements[0] ?? { key: nextDraftKey(), paymentAccountId: '', amount: '' }), amount }] };
    });
  };

  const statusTag = editor.status === 'VOID' ? <UiStatusTag tone="neutral" label="已作废" /> : editor.status === 'DRAFT' ? <UiStatusTag tone="warning" label="草稿" /> : editor.id ? (isViewMode ? <UiStatusTag tone="success" label="已入账" /> : <span className="fin-v2-tag fin-v2-tag--primary">编辑中</span>) : null;
  const footerNode = (
    <div className="fin-v2-drawer-foot">
      <div className="fin-v2-drawer-foot-left">{editor.id ? (canEdit ? <UiButton status="danger" disabled={editorLocked} onClick={() => onRequestVoid(editor)}>作废单据</UiButton> : null) : <UiButton disabled={editorLocked} onClick={onRequestClose}>取消</UiButton>}</div>
      <div className="fin-v2-drawer-foot-right">
        {editor.id && isViewMode ? (
          <><UiButton className="fin-v2-btn-soft" disabled={editorLocked} onClick={onCopyAsNew}>复制为新单</UiButton><UiButton disabled={editorLocked} onClick={onRequestClose}>关闭</UiButton>{canEdit ? <UiButton type="primary" disabled={editorLocked} onClick={onEnterEdit}>编辑</UiButton> : null}</>
        ) : editor.id ? (
          <><UiButton className="fin-v2-btn-soft" disabled={editorLocked} onClick={onCopyAsNew}>复制为新单</UiButton><UiButton disabled={editorLocked} onClick={onCancelEdit}>取消</UiButton>{editor.status === 'DRAFT' && !isTransfer ? <UiButton disabled={saving || (uncertainAction !== null && uncertainAction !== 'SAVE_DRAFT')} onClick={() => onSubmit('SAVE_DRAFT')}>{uncertainAction === 'SAVE_DRAFT' ? '重试暂存' : '暂存草稿'}</UiButton> : null}<UiButton type="primary" loading={saving} disabled={saving || (uncertainAction !== null && uncertainAction !== 'SAVE_AND_APPROVE')} onClick={() => onSubmit('SAVE_AND_APPROVE')}>{saving ? '保存中…' : uncertainAction === 'SAVE_AND_APPROVE' ? '重试保存' : '保存'}</UiButton></>
        ) : (
          <><UiButton className="fin-v2-btn-soft" disabled={saving || (uncertainAction !== null && uncertainAction !== 'SAVE_AND_APPROVE')} onClick={() => onSubmit('SAVE_AND_APPROVE', true)}>保存并再记一笔</UiButton><UiButton type="primary" loading={saving} disabled={saving || (uncertainAction !== null && uncertainAction !== 'SAVE_AND_APPROVE')} onClick={() => onSubmit('SAVE_AND_APPROVE')}>{saving ? '保存中…' : uncertainAction === 'SAVE_AND_APPROVE' ? '重试保存' : '保存'}</UiButton></>
        )}
      </div>
    </div>
  );

  return (
    <UiDrawer visible width={640} maskClosable={!editorLocked && !dirty} escToExit={!editorLocked} closable={!editorLocked} closeLabel="关闭单据抽屉" className={isViewMode ? 'fin-v2-drawer-readonly' : 'fin-v2-drawer-form'} bodyClassName="fin-v2-drawer-body" onClose={() => { if (!editorLocked) onRequestClose(); }} title={<div className="td-head-left"><span className="td-doc-no">{drawerTitleFor(editor)}</span>{statusTag}{dirty && !isViewMode ? <span className="td-save-state is-dirty">· 有未保存修改</span> : null}</div>} footer={footerNode}>
      {!editor.id && isExpenseFamily ? <FinanceSegmented ariaLabel="支出子类型" disabled={editorLocked} value={editor.docKind as 'EXPENSE' | 'PAYMENT'} onChange={switchFamilyKind} items={[{ value: 'EXPENSE', label: '费用单（日常付款）' }, { value: 'PAYMENT', label: '付款单（往来付款）' }]} /> : !editor.id && isIncomeFamily ? <FinanceSegmented ariaLabel="收入子类型" disabled={editorLocked} value={editor.docKind as 'RECEIPT' | 'OTHER_INCOME'} onChange={switchFamilyKind} items={[{ value: 'RECEIPT', label: '收款单（往来收款）' }, { value: 'OTHER_INCOME', label: '收入单（日常收款）' }]} /> : null}
      {drawerErr ? <UiAlertBar tone="danger" label="提示">{drawerErr}</UiAlertBar> : null}
      {isViewMode ? <UiAlertBar tone="info" label="只读查看">当前为只读查看状态，不可修改；如需调整请点右下角「编辑」。</UiAlertBar> : null}
      {!editor.id && editor.copiedFromNumber ? <UiAlertBar tone="info" label="复制提示">已复制自 <strong>{editor.copiedFromNumber}</strong>：日期已设为今天，金额与抹零已清空</UiAlertBar> : null}
      {!editor.id && editor.copyWarning ? <UiAlertBar tone="warning" label="核对提醒">{editor.copyWarning}</UiAlertBar> : null}
      {uncertainAction ? <div data-finance-uncertain="true"><UiAlertBar tone="danger" label="提交结果待确认" actions={<UiButton disabled={saving} onClick={onAbandonUncertain}>放弃并返回列表</UiButton>}>上次提交结果待确认：表单已锁定原内容，请点「重试保存」取回结果防重复记账；若已确认入账可放弃关闭。</UiAlertBar></div> : null}

      <fieldset disabled={fieldDisabled} className="fin-v2-form-fieldset">
        {(editor.docKind === 'EXPENSE' || editor.docKind === 'OTHER_INCOME') ? (() => {
          const isExp = editor.docKind === 'EXPENSE';
          return (
            <>
              {isExp ? (
                <>
                  <div className="fin-v2-field"><span className="fin-v2-field-label">费用归属<span className="fin-v2-req">*</span></span><FinanceSegmented block ariaLabel="费用归属" disabled={fieldDisabled} value={editor.scopeMode} onChange={v => setEditor({ ...editor, scopeMode: v, hallId: v === 'HQ' ? '' : editor.hallId })} items={[{ value: 'HQ', label: '总部公共' }, { value: 'HALL', label: '指定门店' }]} /></div>
                  {editor.scopeMode === 'HALL' ? <div className="fin-v2-field"><span className="fin-v2-field-label">选择营业厅<span className="fin-v2-req">*</span></span><FinanceWideSelect choices={hallChoices} value={editor.hallId} onChange={v => setEditor({ ...editor, hallId: v })} placeholder="搜索并选择归属营业厅…" disabled={fieldDisabled} ariaLabel="归属营业厅" /></div> : null}
                </>
              ) : null}
              <div className="fin-v2-box">
                <div className="fin-v2-box-head"><label>{isExp ? '费用明细' : '收入明细'}<span className="fin-v2-req">*</span></label>{!isViewMode ? <UiButton type="text" disabled={editorLocked} onClick={() => setEditor({ ...editor, lines: [...editor.lines, { key: nextDraftKey(), categoryId: isExp ? (catList[0]?.id ?? '') : '', amount: '', purpose: '' }] })}>{isExp ? '+ 添加费用明细' : '+ 添加收入明细'}</UiButton> : null}</div>
                {showLinePurpose ? <div className="fin-v2-line-cols"><span>{isExp ? '费用项目' : '收入项目'}</span><span>用途 / 说明（选填）</span><span className="fin-v2-num">金额</span><span /></div> : null}
                {editor.lines.map((line, idx) => showLinePurpose ? (
                  <div key={line.key} className="fin-v2-line-row">
                    <FinanceWideSelect choices={catChoices} value={line.categoryId} onChange={v => updateLine(line.key, { categoryId: v })} placeholder={isExp ? '搜索费用项目…' : '搜索收入项目…'} disabled={fieldDisabled} ariaLabel={isExp ? '费用项目' : '收入项目'} />
                    <UiFilterInput allowClear={false} value={line.purpose} disabled={fieldDisabled} onChange={v => updateLine(line.key, { purpose: v })} placeholder="用途说明" aria-label={`明细用途 ${idx + 1}`} />
                    <FinanceAmountInput key={`${line.key}-${editor.copySeq}`} value={line.amount} onChange={v => updateLine(line.key, { amount: v })} disabled={fieldDisabled} ariaLabel={isExp ? '支出金额' : '收入金额'} autoFocus={idx === 0 && !editor.id} />
                    {!isViewMode && editor.lines.length > 1 ? <button type="button" className="fin-v2-del-icon" title="删除行" aria-label="删除行" disabled={editorLocked} onClick={() => removeLine(line.key)}>×</button> : <span />}
                  </div>
                ) : (
                  <div key={line.key} className="fin-v2-grid-main">
                    <FinanceWideSelect choices={catChoices} value={line.categoryId} onChange={v => updateLine(line.key, { categoryId: v })} placeholder={isExp ? '搜索费用项目编码或名称…' : '搜索收入项目（如 利息、租金、贷款）…'} disabled={fieldDisabled} ariaLabel={isExp ? '费用项目' : '收入项目'} />
                    <FinanceAmountInput key={`${line.key}-${editor.copySeq}`} value={line.amount} onChange={v => updateLine(line.key, { amount: v })} disabled={fieldDisabled} ariaLabel={isExp ? '支出金额' : '收入金额'} autoFocus={idx === 0 && !editor.id} />
                  </div>
                ))}
                {editor.lines.length > 1 ? <div className="fin-v2-box-foot"><span>共 {editor.lines.length} 笔{isExp ? '费用' : '收入'}明细</span><span>{isExp ? '费用' : '收入'}总额 <strong>¥{formatMoney(formatMinorDecimal(lineMinor))}</strong></span></div> : null}
              </div>
              <div className="fin-v2-box">
                <div className="fin-v2-box-head"><label>{isExp ? (showSplitAccounts ? '付款账户拆分' : '付款账户与日期') : (showSplitAccounts ? '收款账户拆分' : '收款账户与日期')}<span className="fin-v2-req">*</span></label>{!isViewMode ? <UiButton type="text" disabled={editorLocked} onClick={addAccountSplit}>+ 添加账户拆分</UiButton> : null}</div>
                {!showSplitAccounts ? (
                  <div className="fin-v2-grid-main">
                    <FinanceWideSelect choices={accountChoices} value={editor.settlements[0]?.paymentAccountId ?? ''} onChange={v => setEditor({ ...editor, settlements: editor.settlements.map((s, i) => (i === 0 ? { ...s, paymentAccountId: v, paymentMethodId: v === s.paymentAccountId ? s.paymentMethodId : null } : s)) })} placeholder="搜索账户名称或尾号…" disabled={fieldDisabled} ariaLabel={isExp ? '付款账户' : '收款账户'} />
                    <UiDatePicker ariaLabel="单据日期" disabled={fieldDisabled} value={editor.businessDate} onChange={v => { if (v) setEditor({ ...editor, businessDate: v }); }} />
                  </div>
                ) : (
                  <>
                    {editor.settlements.map((s, idx) => (
                      <div key={s.key} className="fin-v2-sub-line">
                        <FinanceWideSelect choices={accountChoices} value={s.paymentAccountId} onChange={v => setEditor({ ...editor, settlements: editor.settlements.map(x => (x.key === s.key ? { ...x, paymentAccountId: v, paymentMethodId: v === x.paymentAccountId ? x.paymentMethodId : null } : x)) })} placeholder={`${isExp ? '付款' : '收款'}账户 ${idx + 1}`} disabled={fieldDisabled} ariaLabel={`${isExp ? '付款' : '收款'}账户 ${idx + 1}`} />
                        <FinanceAmountInput value={s.amount} onChange={v => setEditor({ ...editor, settlements: editor.settlements.map(x => (x.key === s.key ? { ...x, amount: v } : x)) })} disabled={fieldDisabled} ariaLabel={`${isExp ? '付款' : '收款'}金额 ${idx + 1}`} />
                        {!isViewMode && editor.settlements.length > 1 ? <button type="button" className="fin-v2-del-icon" title="删除账户" aria-label="删除账户" disabled={editorLocked} onClick={() => setEditor(prev => {
                          if (!prev) return prev;
                          const next = prev.settlements.filter(x => x.key !== s.key);
                          if (next.length === 1) {
                            const lm = sumMinorDrafts(prev.lines), remMinor = parseExactMoneyMinor(next[0]!.amount);
                            if (prev.docKind === 'EXPENSE' && prev.partyKey) { const backToUnpaid = prev.unpaidCredit && !next[0]!.paymentAccountId && !next[0]!.amount.trim(); return { ...prev, splitMode: false, isPartialCredit: !backToUnpaid && (prev.isPartialCredit || remMinor !== lm), settlements: next }; }
                            return { ...prev, splitMode: !(remMinor !== null && remMinor === lm), settlements: next };
                          }
                          return { ...prev, settlements: next };
                        })}>×</button> : <span />}
                      </div>
                    ))}
                    <div className="fin-v2-box-foot">
                      <span className="fin-v2-inline-disc"><span>单据日期</span><span className="fin-v2-inline-date"><UiDatePicker ariaLabel="单据日期" disabled={fieldDisabled} value={editor.businessDate} onChange={v => { if (v) setEditor({ ...editor, businessDate: v }); }} /></span></span>
                      <span className={splitDiffMinor === 0n && lineMinor !== 0n ? 'fin-v2-pos' : 'fin-v2-neg'}>已分摊 ¥{formatMoney(formatMinorDecimal(settleMinor))}{splitDiffMinor === 0n && lineMinor !== 0n ? '（已平账 ✓）' : `（差额 ¥${formatMoney(formatMinorDecimal(splitDiffMinor))}）`}</span>
                    </div>
                  </>
                )}
              </div>
              {isExp && (editor.isPartialCredit || (editor.unpaidCredit && !effectiveUnpaid)) && editor.settlements.length <= 1 ? (
                <div className="fin-v2-grid-main">
                  <div className="fin-v2-field"><span className="fin-v2-field-label">历史往来单位</span><FinanceWideSelect choices={partyChoices} value={editor.partyKey} allowClear placeholder="无（全额现结）" disabled={fieldDisabled} ariaLabel="部分挂账往来单位" onChange={v => setEditor(prev => { if (!prev) return prev; const lm = sumMinorDrafts(prev.lines); return { ...prev, partyKey: v, unpaidCredit: Boolean(v) && prev.unpaidCredit, isPartialCredit: Boolean(v) && prev.isPartialCredit, splitMode: false, settlements: !v && prev.settlements.length === 1 ? [{ ...prev.settlements[0]!, amount: lm !== 0n ? formatMinorDecimal(lm) : '' }] : prev.settlements }; })} /></div>
                  <div className="fin-v2-field"><span className="fin-v2-field-label">本次实付金额<span className="fin-v2-req">*</span></span><FinanceAmountInput value={editor.settlements[0]?.amount ?? ''} onChange={v => setEditor({ ...editor, settlements: editor.settlements.map((s, i) => (i === 0 ? { ...s, amount: v } : s)) })} disabled={fieldDisabled} ariaLabel="部分挂账实付金额" /></div>
                </div>
              ) : null}
              <div className="fin-v2-field"><span className="fin-v2-field-label">备注说明</span><UiFilterInput allowClear={false} value={editor.note} disabled={fieldDisabled} onChange={v => setEditor({ ...editor, note: v })} placeholder={isExp ? '选填，如 过路费、11月专柜扣点及水电' : '选填，如 季度存款利息、场地租金'} aria-label="备注说明" /></div>
            </>
          );
        })() : null}

        {(editor.docKind === 'PAYMENT' || editor.docKind === 'RECEIPT') ? (() => {
          const isPay = editor.docKind === 'PAYMENT';
          return (
            <>
              <div className="fin-v2-grid-main">
                <div className="fin-v2-field"><span className="fin-v2-field-label">往来单位（供应商 / 客户）<span className="fin-v2-req">*</span></span><FinanceWideSelect choices={partyChoices} value={editor.partyKey} onChange={v => setEditor({ ...editor, partyKey: v })} placeholder="搜索往来单位名称或编码…" disabled={fieldDisabled} ariaLabel="往来单位" /></div>
                <div className="fin-v2-field"><span className="fin-v2-field-label">单据日期<span className="fin-v2-req">*</span></span><UiDatePicker ariaLabel="单据日期" disabled={fieldDisabled} value={editor.businessDate} onChange={v => { if (v) setEditor({ ...editor, businessDate: v }); }} /></div>
              </div>
              {selectedParty ? (
                <div className="fin-v2-callout">
                  <span>{isPay ? (partyNetMinor < 0n ? <>当前应付欠款：<strong className="fin-v2-neg">{formatSignedYuan(selectedParty.netReceivable, { showPlus: true })}</strong></> : <>当前往来余额：<strong>{formatSignedBalance(selectedParty.netReceivable).text}</strong></>) : (partyNetMinor > 0n ? <>当前应收欠款：<strong className="fin-v2-primary">{formatSignedYuan(selectedParty.netReceivable, { showPlus: true })}</strong></> : <>当前往来余额：<strong>{formatSignedBalance(selectedParty.netReceivable).text}</strong></>)}</span>
                  {canQuickFillDebt ? <UiButton type="text" disabled={editorLocked} onClick={fillFullDebt}>一键填入全部欠款</UiButton> : null}
                </div>
              ) : null}
              <div className="fin-v2-box">
                <div className="fin-v2-box-head"><label>{isPay ? '付款方式与实付明细' : '收款方式与实收明细'}<span className="fin-v2-req">*</span></label>{!isViewMode ? <UiButton type="text" disabled={editorLocked} onClick={addAccountSplit}>+ 添加账户拆分</UiButton> : null}</div>
                {editor.settlements.length <= 1 ? (
                  <div className="fin-v2-grid-main">
                    <FinanceWideSelect choices={accountChoices} value={editor.settlements[0]?.paymentAccountId ?? ''} onChange={v => setEditor({ ...editor, settlements: editor.settlements.map((s, i) => (i === 0 ? { ...s, paymentAccountId: v, paymentMethodId: v === s.paymentAccountId ? s.paymentMethodId : null } : s)) })} placeholder="搜索账户名称或尾号…" disabled={fieldDisabled} ariaLabel={isPay ? '付款账户' : '收款账户'} />
                    <FinanceAmountInput key={`pay-amt-${editor.copySeq}`} value={editor.settlements[0]?.amount ?? ''} onChange={v => setEditor({ ...editor, settlements: editor.settlements.map((s, i) => (i === 0 ? { ...s, amount: v } : s)) })} disabled={fieldDisabled} ariaLabel={isPay ? '实付金额' : '实收金额'} autoFocus={!editor.id} />
                  </div>
                ) : editor.settlements.map((s, idx) => (
                  <div key={s.key} className="fin-v2-sub-line">
                    <FinanceWideSelect choices={accountChoices} value={s.paymentAccountId} onChange={v => setEditor({ ...editor, settlements: editor.settlements.map(x => (x.key === s.key ? { ...x, paymentAccountId: v, paymentMethodId: v === x.paymentAccountId ? x.paymentMethodId : null } : x)) })} placeholder={`账户 ${idx + 1}`} disabled={fieldDisabled} ariaLabel={`结算账户 ${idx + 1}`} />
                    <FinanceAmountInput key={idx === 0 ? `pay-split-0-${editor.copySeq}` : s.key} value={s.amount} onChange={v => setEditor({ ...editor, settlements: editor.settlements.map(x => (x.key === s.key ? { ...x, amount: v } : x)) })} disabled={fieldDisabled} ariaLabel={`账户金额 ${idx + 1}`} autoFocus={idx === 0 && !editor.id} />
                    {!isViewMode ? <button type="button" className="fin-v2-del-icon" title="删除账户" aria-label="删除账户" disabled={editorLocked} onClick={() => setEditor({ ...editor, settlements: editor.settlements.filter(x => x.key !== s.key) })}>×</button> : <span />}
                  </div>
                ))}
                <div className="fin-v2-box-foot">
                  <span className="fin-v2-inline-disc"><span>抹零</span><FinanceAmountInput value={offsetPreview.isNegative ? '0.00' : editor.discountAmount} onChange={v => setEditor({ ...editor, discountAmount: v })} disabled={fieldDisabled || offsetPreview.isNegative} placeholder={offsetPreview.isNegative ? '红字锁0' : '0.00'} ariaLabel="抹零金额" /></span>
                  <span>{settleMinor < 0n ? <>本次红字冲回 <strong className="fin-v2-neg">¥{formatMoney(formatMinorDecimal(-settleMinor))}</strong></> : offsetPreview.discountMinor > 0n ? <>{isPay ? '实付' : '实收'} ¥{formatMoney(formatMinorDecimal(settleMinor))} + 抹零 ¥{formatMoney(formatMinorDecimal(offsetPreview.discountMinor))} = 冲抵 <strong>¥{formatMoney(formatMinorDecimal(offsetPreview.offsetTotalMinor))}</strong></> : <>本次共冲抵欠款 <strong>¥{formatMoney(formatMinorDecimal(offsetPreview.offsetTotalMinor))}</strong></>}</span>
                </div>
              </div>
              <div className="fin-v2-field"><span className="fin-v2-field-label">备注说明</span><UiFilterInput allowClear={false} value={editor.note} disabled={fieldDisabled} onChange={v => setEditor({ ...editor, note: v })} placeholder={isPay ? '选填，如 结清12月货款 / 退还往来款' : '选填，如 结清11月专柜回款 / 收回往来款'} aria-label="备注说明" /></div>
            </>
          );
        })() : null}

        {isTransfer ? (
          <>
            <div className="fin-v2-field"><span className="fin-v2-field-label">转出账户<span className="fin-v2-req">*</span></span><FinanceWideSelect choices={accountChoices} value={editor.fromAccountId} onChange={v => setEditor({ ...editor, fromAccountId: v })} placeholder="搜索转出账户名称或尾号…" disabled={fieldDisabled} ariaLabel="转出账户" /></div>
            <div className="fin-v2-field"><span className="fin-v2-field-label">转入账户<span className="fin-v2-req">*</span></span><FinanceWideSelect choices={accountChoices} value={editor.toAccountId} onChange={v => setEditor({ ...editor, toAccountId: v })} placeholder="搜索转入账户名称或尾号…" disabled={fieldDisabled} ariaLabel="转入账户" /></div>
            <div className="fin-v2-grid-main">
              <div className="fin-v2-field"><span className="fin-v2-field-label">转账金额<span className="fin-v2-req">*</span></span><FinanceAmountInput key={`tr-amt-${editor.copySeq}`} value={editor.transferAmount} onChange={v => setEditor({ ...editor, transferAmount: v })} disabled={fieldDisabled} ariaLabel="转账金额" autoFocus={!editor.id} /></div>
              <div className="fin-v2-field"><span className="fin-v2-field-label">单据日期<span className="fin-v2-req">*</span></span><UiDatePicker ariaLabel="转账日期" disabled={fieldDisabled} value={editor.businessDate} onChange={v => { if (v) setEditor({ ...editor, businessDate: v }); }} /></div>
            </div>
            <div className="fin-v2-field"><span className="fin-v2-field-label">备注说明</span><UiFilterInput allowClear={false} value={editor.note} disabled={fieldDisabled} onChange={v => setEditor({ ...editor, note: v })} placeholder="选填，如 商场11月结款回公户" aria-label="备注说明" /></div>
          </>
        ) : null}
      </fieldset>
      {editor.sourceNumber || editor.creatorName ? <div className="fin-v2-drawer-meta-foot">{editor.creatorName ? `制单人：${editor.creatorName}` : ''}{editor.sourceNumber ? `${editor.creatorName ? ' ｜ ' : ''}原始历史单号：${editor.sourceNumber}` : ''}</div> : null}
    </UiDrawer>
  );
}

import { useMemo, type Dispatch, type SetStateAction } from 'react';
import type { FinanceDocumentDetail, FinanceReferencesResult } from '../../../../../../packages/application/src/finance-ports.ts';
import { PARTY_KIND_LABELS, STAT_GROUP_LABELS, formatMoney, formatSignedBalance, formatSignedYuan } from '../../../finance/client.ts';
import { UiAlertBar, UiButton, UiDatePicker, UiDescriptions, UiDrawer, UiFilterInput, UiMoneyInput, UiSegmented, UiSelect, UiStatusTag, UiWarehousePicker, type UiSelectChoice } from '../../ui/index.ts';
import { computePaymentOffsetPreview, computeQuickFillDebtAmount, drawerTitleFor, formatMinorDecimal, formatYuanExact, nextDraftKey, parseExactMoneyMinor, sumMinorDrafts, transitionBookkeepingCreateKind, type BookkeepingEditorState, type LineDraft } from './finance-v2-core.ts';
import { FinanceAccountPairFieldsV2, buildFinanceHallPickerOptions, buildPartyChoices } from './finance-v2-shared.tsx';

export interface FinanceBookkeepingDrawerV2Props {
  readonly editor: BookkeepingEditorState; readonly originalDetail?: FinanceDocumentDetail | null | undefined;
  readonly refs: FinanceReferencesResult | null; readonly currentHallId?: string | null | undefined;
  readonly dirty: boolean; readonly drawerErr: string | null;
  readonly saving: boolean; readonly uncertainAction: 'SAVE_AND_APPROVE' | 'SAVE_DRAFT' | null;
  readonly setEditor: Dispatch<SetStateAction<BookkeepingEditorState | null>>;
  readonly onSwitchCreateKind?: ((nextKind: 'EXPENSE' | 'PAYMENT' | 'RECEIPT' | 'OTHER_INCOME') => void) | undefined;
  readonly onClearError: () => void; readonly onRequestClose: () => void; readonly onEnterEdit: () => void; readonly onCancelEdit: () => void;
  readonly onCopyAsNew: () => void; readonly onSubmit: (action: 'SAVE_AND_APPROVE' | 'SAVE_DRAFT', keepNext?: boolean) => void;
  readonly onRequestVoid: (target: BookkeepingEditorState) => void; readonly onAbandonUncertain: () => void;
}

export function FinanceBookkeepingDrawerV2(p: FinanceBookkeepingDrawerV2Props) {
  const { editor, originalDetail, refs, currentHallId, dirty, drawerErr, saving, uncertainAction, setEditor, onSwitchCreateKind, onClearError, onRequestClose, onEnterEdit, onCancelEdit, onCopyAsNew, onSubmit, onRequestVoid, onAbandonUncertain } = p;
  const isExpenseFamily = editor.docKind === 'EXPENSE' || editor.docKind === 'PAYMENT';
  const isIncomeFamily = editor.docKind === 'RECEIPT' || editor.docKind === 'OTHER_INCOME';
  const isTransfer = editor.docKind === 'ACCOUNT_TRANSFER', isLineDoc = editor.docKind === 'EXPENSE' || editor.docKind === 'OTHER_INCOME';
  const isViewMode = editor.mode === 'VIEW', editorLocked = saving || uncertainAction !== null, fieldDisabled = editorLocked || isViewMode;
  const canEdit = Boolean(editor.id && editor.status !== 'VOID');

  const partyChoices = useMemo(() => buildPartyChoices(refs, {
    preferKind: editor.docKind === 'PAYMENT' || editor.docKind === 'EXPENSE' ? 'SUPPLIER' : 'CUSTOMER',
    alwaysIncludeKey: editor.partyKey,
  }), [refs, editor.docKind, editor.partyKey]);

  const hallPickerOptions = useMemo(
    () => buildFinanceHallPickerOptions(refs?.halls ?? [], currentHallId, { alwaysIncludeIds: editor.hallId ? [editor.hallId] : [] }),
    [refs, currentHallId, editor.hallId],
  );

  const catList = useMemo(() => {
    if (!refs || !isLineDoc) return [];
    const kind = editor.docKind === 'EXPENSE' ? 'EXPENSE' : 'INCOME', curSet = new Set(editor.lines.map(l => l.categoryId));
    return refs.categories.filter(c => c.kind === kind && ((c.isLeaf && c.enabled) || curSet.has(c.id)));
  }, [refs, isLineDoc, editor.docKind, editor.lines]);

  const catChoices = useMemo<readonly UiSelectChoice[]>(() => catList.map(c => ({
    value: c.id, label: `${c.code} ${c.name}${c.enabled ? '' : '（历史旧项）'}`,
    ...(c.includeInProfit ? {} : { badge: '不计利润', badgeTone: 'neutral' as const }),
    meta: STAT_GROUP_LABELS[c.statGroup], muted: !c.enabled,
    search: `${c.code} ${c.name} ${STAT_GROUP_LABELS[c.statGroup]}`,
  })), [catList]);

  const effectiveUnpaid = editor.unpaidCredit && editor.settlements.every(s => !s.paymentAccountId && !s.amount.trim());
  const lineMinor = sumMinorDrafts(editor.lines), settleMinor = effectiveUnpaid ? 0n : sumMinorDrafts(editor.settlements);
  const offsetPreview = computePaymentOffsetPreview(settleMinor, editor.discountAmount), splitDiffMinor = lineMinor - settleMinor;
  const selectedParty = refs?.parties.find(pt => `${pt.kind}:${pt.id}` === editor.partyKey) ?? null;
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
    if (onSwitchCreateKind) {
      onSwitchCreateKind(nextKind);
      return;
    }
    setEditor(prev => (prev ? transitionBookkeepingCreateKind(prev, nextKind, refs) : prev));
  };

  const addAccountSplit = () => setEditor(prev => {
    if (!prev) return prev;
    const lm = isLineDoc ? sumMinorDrafts(prev.lines) : 0n;
    const base = prev.settlements.length === 1 && isLineDoc && !prev.splitMode && !prev.isPartialCredit && !prev.unpaidCredit && !prev.settlements[0]!.amount.trim() && lm !== 0n ? [{ ...prev.settlements[0]!, amount: formatMinorDecimal(lm) }] : prev.settlements;
    return { ...prev, splitMode: true, settlements: [...base, { key: nextDraftKey(), paymentAccountId: '', paymentMethodId: null, amount: '' }] };
  });

  const fillFullDebt = () => {
    if (!selectedParty || partyNetMinor === 0n) return;
    setEditor(prev => {
      if (!prev) return prev;
      const { amount, keepDiscount } = computeQuickFillDebtAmount(partyNetMinor, prev.discountAmount);
      return { ...prev, discountAmount: keepDiscount ? prev.discountAmount : '', settlements: [{ ...(prev.settlements[0] ?? { key: nextDraftKey(), paymentAccountId: '', paymentMethodId: null, amount: '' }), amount }] };
    });
  };

  const updateSettlementAccount = (idxOrKey: number | string, next: { readonly methodId: string; readonly accountId: string }) => setEditor(prev => {
    if (!prev) return prev;
    return {
      ...prev,
      settlements: prev.settlements.map((s, idx) => {
        const hit = typeof idxOrKey === 'number' ? idx === idxOrKey : s.key === idxOrKey;
        if (!hit) return s;
        return { ...s, paymentAccountId: next.accountId, paymentMethodId: next.methodId || null };
      }),
    };
  });

  const statusTag = editor.status === 'VOID' ? <UiStatusTag tone="neutral" label="已作废" /> : editor.status === 'DRAFT' ? <UiStatusTag tone="warning" label="草稿" /> : editor.id ? (isViewMode ? <UiStatusTag tone="success" label="已入账" /> : <UiStatusTag tone="info" label="编辑中" />) : null;
  const footerNode = (
    <div className="fin-v2-drawer-foot">
      <div className="fin-v2-drawer-foot-left">{editor.id ? (canEdit ? <UiButton status="danger" disabled={editorLocked} onClick={() => onRequestVoid(editor)}>作废单据</UiButton> : null) : <UiButton disabled={editorLocked} onClick={onRequestClose}>取消</UiButton>}</div>
      <div className="fin-v2-drawer-foot-right">
        {editor.id && isViewMode ? (
          <>
            <UiButton disabled={editorLocked} onClick={onCopyAsNew}>复制为新单</UiButton>
            {canEdit ? <UiButton type="primary" disabled={editorLocked} onClick={onEnterEdit}>编辑</UiButton> : null}
          </>
        ) : editor.id ? (
          <>
            <UiButton disabled={editorLocked} onClick={onCopyAsNew}>复制为新单</UiButton>
            <UiButton disabled={editorLocked} onClick={onCancelEdit}>取消</UiButton>
            {editor.status === 'DRAFT' && !isTransfer ? <UiButton disabled={saving || (uncertainAction !== null && uncertainAction !== 'SAVE_DRAFT')} onClick={() => onSubmit('SAVE_DRAFT')}>{uncertainAction === 'SAVE_DRAFT' ? '重试暂存' : '暂存草稿'}</UiButton> : null}
            <UiButton type="primary" loading={saving} disabled={saving || (uncertainAction !== null && uncertainAction !== 'SAVE_AND_APPROVE')} onClick={() => onSubmit('SAVE_AND_APPROVE')}>{saving ? '保存中…' : uncertainAction === 'SAVE_AND_APPROVE' ? '重试保存' : '保存'}</UiButton>
          </>
        ) : (
          <>
            <UiButton disabled={saving || (uncertainAction !== null && uncertainAction !== 'SAVE_AND_APPROVE')} onClick={() => onSubmit('SAVE_AND_APPROVE', true)}>保存并再记一笔</UiButton>
            <UiButton type="primary" loading={saving} disabled={saving || (uncertainAction !== null && uncertainAction !== 'SAVE_AND_APPROVE')} onClick={() => onSubmit('SAVE_AND_APPROVE')}>{saving ? '保存中…' : uncertainAction === 'SAVE_AND_APPROVE' ? '重试保存' : '保存'}</UiButton>
          </>
        )}
      </div>
    </div>
  );

  const resolveAccountLabel = (accountId: string, methodId?: string | null, fallbackName?: string | null, fallbackMethod?: string | null) => {
    const acc = refs?.accounts.find(a => a.id === accountId);
    return { name: fallbackName || acc?.name || '未指定账户', method: fallbackMethod || (methodId ? refs?.paymentMethods?.find(pm => pm.id === methodId)?.name : undefined) || acc?.paymentMethodName || '' };
  };
  const resolveScopeLabel = () => editor.docKind === 'OTHER_INCOME' ? '总部公共' : editor.scopeMode === 'HALL' ? (originalDetail?.hallName || refs?.halls.find(h => h.id === editor.hallId)?.name || '指定门店') : editor.originalScopeKind === 'WAREHOUSE' ? '仓库公共' : '总部公共';
  const resolvePartyLabel = () => selectedParty ? `${selectedParty.name}（${selectedParty.isRetail ? '零售' : PARTY_KIND_LABELS[selectedParty.kind]}）` : originalDetail?.partyName ? (originalDetail.partyKind ? `${originalDetail.partyName}（${PARTY_KIND_LABELS[originalDetail.partyKind]}）` : originalDetail.partyName) : '—';
  const renderPartyBalanceText = (isPay: boolean) => selectedParty ? (
    <span>{isPay ? (partyNetMinor < 0n ? <>当前应付欠款：<strong className="fin-v2-neg">{formatSignedYuan(selectedParty.netReceivable, { showPlus: true })}</strong></> : <>当前往来余额：<strong className={partyNetMinor > 0n ? 'fin-v2-pos' : ''}>{formatSignedBalance(selectedParty.netReceivable).text}</strong></>) : (partyNetMinor > 0n ? <>当前应收欠款：<strong className="fin-v2-pos">{formatSignedYuan(selectedParty.netReceivable, { showPlus: true })}</strong></> : <>当前往来余额：<strong className={partyNetMinor < 0n ? 'fin-v2-neg' : ''}>{formatSignedBalance(selectedParty.netReceivable).text}</strong></>)}</span>
  ) : null;
  const renderOffsetSummary = (isPay: boolean) => (
    <span>{settleMinor < 0n ? <>本次红字冲回 <strong className="fin-v2-neg">¥{formatMoney(formatMinorDecimal(-settleMinor))}</strong></> : offsetPreview.discountMinor > 0n ? <>{isPay ? '实付' : '实收'} ¥{formatMoney(formatMinorDecimal(settleMinor))} + 抹零 ¥{formatMoney(formatMinorDecimal(offsetPreview.discountMinor))} = 冲抵 <strong className="fin-v2-strong">¥{formatMoney(formatMinorDecimal(offsetPreview.offsetTotalMinor))}</strong></> : <>本次共冲抵欠款 <strong className="fin-v2-strong">¥{formatMoney(formatMinorDecimal(offsetPreview.offsetTotalMinor))}</strong></>}</span>
  );
  const renderViewSettleList = (detailSettlesById: Map<string, FinanceDocumentDetail['settlements'][number]>, fallbackAmt?: string) => (
    <div className="fin-v2-view-list">
      {editor.settlements.map(s => {
        const orig = detailSettlesById.get(s.key), info = resolveAccountLabel(s.paymentAccountId, s.paymentMethodId, orig?.paymentAccountName, orig?.paymentMethodName);
        const amtText = s.amount.trim() ? formatYuanExact(s.amount) : formatYuanExact(fallbackAmt ?? '0');
        const amtMinor = parseExactMoneyMinor(s.amount) ?? 0n;
        return (
          <div key={s.key} className="fin-v2-view-row">
            <div className="fin-v2-view-row-main"><span className="fin-v2-view-row-title">{info.name}</span>{info.method ? <span className="fin-v2-view-row-sub">{info.method}</span> : null}</div>
            <span className={`fin-v2-view-row-amt${!fallbackAmt && amtMinor < 0n ? ' fin-v2-neg' : ''}`}>{amtText}</span>
          </div>
        );
      })}
    </div>
  );

  const renderViewModeContent = () => {
    if (isTransfer) {
      const f = resolveAccountLabel(editor.fromAccountId, editor.fromPaymentMethodId, originalDetail?.fromAccountName), t = resolveAccountLabel(editor.toAccountId, editor.toPaymentMethodId, originalDetail?.toAccountName);
      return <div className="fin-v2-view-sheet"><UiDescriptions column={2} data={[{ label: '转出账户', value: f.method ? `${f.method} · ${f.name}` : f.name }, { label: '转入账户', value: t.method ? `${t.method} · ${t.name}` : t.name }, { label: '转账金额', value: <strong className="fin-v2-strong">{formatYuanExact(editor.transferAmount)}</strong> }, { label: '单据日期', value: editor.businessDate }, { label: '备注说明', value: editor.note.trim() || '—', span: 2 }]} /></div>;
    }
    const detailSettlesById = new Map((originalDetail?.settlements ?? []).map(s => [s.id, s]));
    if (isLineDoc) {
      const isExp = editor.docKind === 'EXPENSE', detailLinesById = new Map((originalDetail?.lines ?? []).map(l => [l.id, l]));
      return (
        <div className="fin-v2-view-sheet">
          <UiDescriptions column={2} data={[{ label: isExp ? '费用归属' : '收入归属', value: isExp ? resolveScopeLabel() : '总部公共' }, { label: '单据日期', value: editor.businessDate }, ...(isExp && editor.partyKey ? [{ label: '历史往来单位', value: resolvePartyLabel(), span: 2 }] : []), { label: '备注说明', value: editor.note.trim() || '—', span: 2 }]} />
          <div className="fin-v2-drawer-section">
            <div className="fin-v2-view-section-title">{isExp ? '费用明细' : '收入明细'}</div>
            <div className="fin-v2-view-list">
              {editor.lines.map(line => {
                const orig = detailLinesById.get(line.key), cat = refs?.categories.find(c => c.id === line.categoryId), title = orig ? `${orig.categoryCode} ${orig.categoryName}` : cat ? `${cat.code} ${cat.name}` : '未指定项目';
                return (
                  <div key={line.key} className="fin-v2-view-row">
                    <div className="fin-v2-view-row-main"><span className="fin-v2-view-row-title">{title}</span>{line.purpose.trim() ? <span className="fin-v2-view-row-sub">{line.purpose.trim()}</span> : null}</div>
                    <span className={`fin-v2-view-row-amt${(parseExactMoneyMinor(line.amount) ?? 0n) < 0n ? ' fin-v2-neg' : ''}`}>{formatYuanExact(line.amount)}</span>
                  </div>
                );
              })}
            </div>
            {editor.lines.length > 1 ? <div className="fin-v2-section-foot"><span>共 {editor.lines.length} 笔{isExp ? '费用' : '收入'}明细</span><span>{isExp ? '费用' : '收入'}总额 <strong>¥{formatMoney(formatMinorDecimal(lineMinor))}</strong></span></div> : null}
          </div>
          <div className="fin-v2-drawer-section">
            <div className="fin-v2-view-section-title">{isExp ? '付款方式与账户' : '收款方式与账户'}</div>
            {effectiveUnpaid ? <div className="fin-v2-callout"><span>挂账未付（待后续往来付款结清）</span></div> : renderViewSettleList(detailSettlesById, formatMinorDecimal(lineMinor))}
            {editor.settlements.length > 1 ? <div className="fin-v2-section-foot"><span>共 {editor.settlements.length} 个账户</span><span>合计 <strong>¥{formatMoney(formatMinorDecimal(settleMinor))}</strong></span></div> : null}
          </div>
        </div>
      );
    }
    const isPay = editor.docKind === 'PAYMENT';
    return (
      <div className="fin-v2-view-sheet">
        <UiDescriptions column={2} data={[{ label: '往来单位', value: resolvePartyLabel() }, { label: '单据日期', value: editor.businessDate }, { label: '备注说明', value: editor.note.trim() || '—', span: 2 }]} />
        {selectedParty ? <div className="fin-v2-callout">{renderPartyBalanceText(isPay)}</div> : null}
        <div className="fin-v2-drawer-section">
          <div className="fin-v2-view-section-title">{isPay ? '付款方式与实付明细' : '收款方式与实收明细'}</div>
          {renderViewSettleList(detailSettlesById)}
          <div className="fin-v2-section-foot"><span>抹零 <strong>¥{formatMoney(formatMinorDecimal(offsetPreview.discountMinor))}</strong></span>{renderOffsetSummary(isPay)}</div>
        </div>
      </div>
    );
  };

  return (
    <UiDrawer visible width={640} maskClosable={!editorLocked && !dirty} escToExit={!editorLocked} closable={!editorLocked} closeLabel="关闭单据抽屉" className={`fin-v2-drawer--form ${isViewMode ? 'fin-v2-drawer-readonly' : 'fin-v2-drawer-form'}`} bodyClassName="fin-v2-drawer-body" onClose={() => { if (!editorLocked) onRequestClose(); }} title={<div className="td-head-left"><span className="td-doc-no">{drawerTitleFor(editor)}</span>{statusTag}{dirty && !isViewMode ? <span className="td-save-state is-dirty">· 有未保存修改</span> : null}</div>} footer={footerNode}>
      {!editor.id && (isExpenseFamily || isIncomeFamily) ? (
        <div className="fin-v2-drawer-type-row">
          {isExpenseFamily ? <UiSegmented ariaLabel="支出子类型" disabled={editorLocked} value={editor.docKind as 'EXPENSE' | 'PAYMENT'} onChange={switchFamilyKind} items={[{ value: 'EXPENSE', label: '费用单（日常付款）' }, { value: 'PAYMENT', label: '付款单（往来付款）' }]} />
            : <UiSegmented ariaLabel="收入子类型" disabled={editorLocked} value={editor.docKind as 'RECEIPT' | 'OTHER_INCOME'} onChange={switchFamilyKind} items={[{ value: 'RECEIPT', label: '收款单（往来收款）' }, { value: 'OTHER_INCOME', label: '收入单（日常收款）' }]} />}
        </div>
      ) : null}
      {drawerErr ? <UiAlertBar tone="danger" label="提示">{drawerErr}</UiAlertBar> : null}
      {!editor.id && editor.copiedFromNumber ? <UiAlertBar tone="info" label="复制提示">已复制自 <strong>{editor.copiedFromNumber}</strong>：日期已设为今天，金额与抹零已清空</UiAlertBar> : null}
      {!editor.id && editor.copyWarning ? <UiAlertBar tone="warning" label="核对提醒">{editor.copyWarning}</UiAlertBar> : null}
      {uncertainAction ? <div data-finance-uncertain="true"><UiAlertBar tone="danger" label="提交结果待确认" actions={<UiButton disabled={saving} onClick={onAbandonUncertain}>放弃并返回列表</UiButton>}>上次提交结果待确认：表单已锁定原内容，请点「重试保存」取回结果防重复记账；若已确认入账可放弃关闭。</UiAlertBar></div> : null}

      {isViewMode ? renderViewModeContent() : (
      <fieldset disabled={fieldDisabled} className="fin-v2-form-fieldset">
        {(editor.docKind === 'EXPENSE' || editor.docKind === 'OTHER_INCOME') ? (() => {
          const isExp = editor.docKind === 'EXPENSE';
          const firstSettle = editor.settlements[0];
          return (
            <>
              <div className="fin-v2-drawer-section fin-v2-drawer-section--first">
                {isExp ? (
                  <>
                    <div className="fin-v2-grid-even">
                      <div className="fin-v2-field">
                        <span className="fin-v2-field-label">费用归属<span className="fin-v2-req">*</span></span>
                        <UiSegmented ariaLabel="费用归属" disabled={fieldDisabled} value={editor.scopeMode} onChange={v => setEditor({ ...editor, scopeMode: v, hallId: v === 'HQ' ? '' : editor.hallId })} items={[{ value: 'HQ', label: '总部公共' }, { value: 'HALL', label: '指定门店' }]} />
                      </div>
                      <div className="fin-v2-field">
                        <span className="fin-v2-field-label">单据日期<span className="fin-v2-req">*</span></span>
                        <UiDatePicker ariaLabel="单据日期" disabled={fieldDisabled} value={editor.businessDate} onChange={v => { if (v) setEditor({ ...editor, businessDate: v }); }} />
                      </div>
                    </div>
                    {editor.scopeMode === 'HALL' ? (
                      <div className="fin-v2-field">
                        <span className="fin-v2-field-label">归属营业厅<span className="fin-v2-req">*</span></span>
                        <UiWarehousePicker {...hallPickerOptions} mode="single" label="归属营业厅" valueKey="id" value={editor.hallId ? [editor.hallId] : []} disabled={fieldDisabled} placeholder="选择归属营业厅" onChange={ids => setEditor({ ...editor, hallId: ids[0] ?? '' })} />
                      </div>
                    ) : null}
                  </>
                ) : (
                  <div className="fin-v2-grid-even">
                    <div className="fin-v2-field">
                      <span className="fin-v2-field-label">单据日期<span className="fin-v2-req">*</span></span>
                      <UiDatePicker ariaLabel="单据日期" disabled={fieldDisabled} value={editor.businessDate} onChange={v => { if (v) setEditor({ ...editor, businessDate: v }); }} />
                    </div>
                  </div>
                )}
              </div>

              <div className="fin-v2-drawer-section">
                <div className="fin-v2-section-head">
                  <label>{isExp ? '费用明细' : '收入明细'}<span className="fin-v2-req">*</span></label>
                  {!isViewMode ? <UiButton type="text" disabled={editorLocked} onClick={() => setEditor({ ...editor, lines: [...editor.lines, { key: nextDraftKey(), categoryId: isExp ? (catList[0]?.id ?? '') : '', amount: '', purpose: '' }] })}>{isExp ? '+ 添加费用明细' : '+ 添加收入明细'}</UiButton> : null}
                </div>
                {showLinePurpose ? <div className="fin-v2-line-cols"><span>{isExp ? '费用项目' : '收入项目'}</span><span>用途 / 说明（选填）</span><span className="fin-v2-num">金额</span><span /></div> : null}
                {editor.lines.map((line, idx) => showLinePurpose ? (
                  <div key={line.key} className="fin-v2-line-row">
                    <UiSelect choices={catChoices} value={line.categoryId} onChange={v => updateLine(line.key, { categoryId: v })} popupMatchWidth showSelectedBadge highlightMatch placeholder={isExp ? '搜索费用项目…' : '搜索收入项目…'} disabled={fieldDisabled} ariaLabel={isExp ? '费用项目' : '收入项目'} />
                    <UiFilterInput value={line.purpose} disabled={fieldDisabled} onChange={v => updateLine(line.key, { purpose: v })} placeholder="用途说明" aria-label={`明细用途 ${idx + 1}`} />
                    <UiMoneyInput key={`${line.key}-${editor.copySeq}`} value={line.amount} onChange={v => updateLine(line.key, { amount: v })} disabled={fieldDisabled} ariaLabel={isExp ? '支出金额' : '收入金额'} autoFocus={idx === 0 && !editor.id} />
                    {!isViewMode && editor.lines.length > 1 ? <UiButton type="text" status="danger" className="fin-v2-del-btn" title="删除行" aria-label="删除行" disabled={editorLocked} onClick={() => removeLine(line.key)}>×</UiButton> : <span />}
                  </div>
                ) : (
                  <div key={line.key} className="fin-v2-grid-2">
                    <UiSelect choices={catChoices} value={line.categoryId} onChange={v => updateLine(line.key, { categoryId: v })} popupMatchWidth showSelectedBadge highlightMatch placeholder={isExp ? '搜索费用项目编码或名称…' : '搜索收入项目（如 利息、租金、贷款）…'} disabled={fieldDisabled} ariaLabel={isExp ? '费用项目' : '收入项目'} />
                    <UiMoneyInput key={`${line.key}-${editor.copySeq}`} value={line.amount} onChange={v => updateLine(line.key, { amount: v })} disabled={fieldDisabled} ariaLabel={isExp ? '支出金额' : '收入金额'} autoFocus={idx === 0 && !editor.id} />
                  </div>
                ))}
                {editor.lines.length > 1 ? <div className="fin-v2-section-foot"><span>共 {editor.lines.length} 笔{isExp ? '费用' : '收入'}明细</span><span>{isExp ? '费用' : '收入'}总额 <strong>¥{formatMoney(formatMinorDecimal(lineMinor))}</strong></span></div> : null}
              </div>

              <div className="fin-v2-drawer-section">
                {!showSplitAccounts ? (
                  <>
                    <div className="fin-v2-section-head">
                      <label>{isExp ? '付款方式与账户' : '收款方式与账户'}<span className="fin-v2-req">*</span></label>
                      {!isViewMode ? <UiButton type="text" disabled={editorLocked} onClick={addAccountSplit}>+ 添加账户拆分</UiButton> : null}
                    </div>
                    <FinanceAccountPairFieldsV2 refs={refs} autoSelectSingle methodId={firstSettle?.paymentMethodId ?? ''} accountId={firstSettle?.paymentAccountId ?? ''} disabled={fieldDisabled} methodPlaceholder={isExp ? '付款方式' : '收款方式'} accountPlaceholder="搜索账户名称或尾号…" ariaLabelPrefix={isExp ? '付款账户' : '收款账户'} onChange={next => updateSettlementAccount(0, next)} />
                  </>
                ) : (
                  <div className="fin-v2-settle-panel">
                    <div className="fin-v2-section-head">
                      <label>{isExp ? '付款账户拆分' : '收款账户拆分'}<span className="fin-v2-req">*</span></label>
                      {!isViewMode ? <UiButton type="text" disabled={editorLocked} onClick={addAccountSplit}>+ 添加账户拆分</UiButton> : null}
                    </div>
                    {editor.settlements.map((s, idx) => (
                      <div key={s.key} className="fin-v2-split-row">
                        <FinanceAccountPairFieldsV2 refs={refs} autoSelectSingle methodId={s.paymentMethodId ?? ''} accountId={s.paymentAccountId} amount={s.amount} disabled={fieldDisabled} methodPlaceholder="方式" accountPlaceholder={`${isExp ? '付款' : '收款'}账户 ${idx + 1}`} ariaLabelPrefix={`${isExp ? '付款' : '收款'}账户 ${idx + 1}`} onChange={next => updateSettlementAccount(s.key, next)} onAmountChange={v => setEditor({ ...editor, settlements: editor.settlements.map(x => (x.key === s.key ? { ...x, amount: v } : x)) })} />
                        {!isViewMode && editor.settlements.length > 1 ? <UiButton type="text" status="danger" className="fin-v2-del-btn" title="删除账户" aria-label="删除账户" disabled={editorLocked} onClick={() => setEditor(prev => {
                          if (!prev) return prev;
                          const next = prev.settlements.filter(x => x.key !== s.key);
                          if (next.length === 1) {
                            const lm = sumMinorDrafts(prev.lines), remMinor = parseExactMoneyMinor(next[0]!.amount);
                            if (prev.docKind === 'EXPENSE' && prev.partyKey) { const backToUnpaid = prev.unpaidCredit && !next[0]!.paymentAccountId && !next[0]!.amount.trim(); return { ...prev, splitMode: false, isPartialCredit: !backToUnpaid && (prev.isPartialCredit || remMinor !== lm), settlements: next }; }
                            return { ...prev, splitMode: !(remMinor !== null && remMinor === lm), settlements: next };
                          }
                          return { ...prev, settlements: next };
                        })}>×</UiButton> : <span />}
                      </div>
                    ))}
                    <div className="fin-v2-settle-panel-foot">
                      <span>共 {editor.settlements.length} 个账户</span>
                      <span className={splitDiffMinor === 0n && lineMinor !== 0n ? 'fin-v2-pos' : 'fin-v2-neg'}>已分摊 ¥{formatMoney(formatMinorDecimal(settleMinor))}{splitDiffMinor === 0n && lineMinor !== 0n ? '（已平账 ✓）' : `（差额 ¥${formatMoney(formatMinorDecimal(splitDiffMinor))}）`}</span>
                    </div>
                  </div>
                )}
              </div>

              {isExp && (editor.isPartialCredit || (editor.unpaidCredit && !effectiveUnpaid)) && editor.settlements.length <= 1 ? (
                <div className="fin-v2-drawer-section">
                  <div className="fin-v2-grid-2">
                    <div className="fin-v2-field"><span className="fin-v2-field-label">历史往来单位</span><UiSelect choices={partyChoices} value={editor.partyKey} allowClear popupMatchWidth highlightMatch placeholder="无（全额现结）" disabled={fieldDisabled} ariaLabel="部分挂账往来单位" onChange={v => setEditor(prev => { if (!prev) return prev; const lm = sumMinorDrafts(prev.lines); return { ...prev, partyKey: v, unpaidCredit: Boolean(v) && prev.unpaidCredit, isPartialCredit: Boolean(v) && prev.isPartialCredit, splitMode: false, settlements: !v && prev.settlements.length === 1 ? [{ ...prev.settlements[0]!, amount: lm !== 0n ? formatMinorDecimal(lm) : '' }] : prev.settlements }; })} /></div>
                    <div className="fin-v2-field"><span className="fin-v2-field-label">本次实付金额<span className="fin-v2-req">*</span></span><UiMoneyInput value={editor.settlements[0]?.amount ?? ''} onChange={v => setEditor({ ...editor, settlements: editor.settlements.map((s, i) => (i === 0 ? { ...s, amount: v } : s)) })} disabled={fieldDisabled} ariaLabel="部分挂账实付金额" /></div>
                  </div>
                </div>
              ) : null}

              <div className="fin-v2-drawer-section">
                <div className="fin-v2-field"><span className="fin-v2-field-label">备注说明</span><UiFilterInput value={editor.note} disabled={fieldDisabled} onChange={v => setEditor({ ...editor, note: v })} placeholder={isExp ? '选填，如 过路费、11月专柜扣点及水电' : '选填，如 季度存款利息、场地租金'} aria-label="备注说明" /></div>
              </div>
            </>
          );
        })() : null}

        {(editor.docKind === 'PAYMENT' || editor.docKind === 'RECEIPT') ? (() => {
          const isPay = editor.docKind === 'PAYMENT';
          return (
            <>
              <div className="fin-v2-drawer-section fin-v2-drawer-section--first">
                <div className="fin-v2-grid-party">
                  <div className="fin-v2-field"><span className="fin-v2-field-label">往来单位（供应商 / 客户）<span className="fin-v2-req">*</span></span><UiSelect choices={partyChoices} value={editor.partyKey} onChange={v => setEditor({ ...editor, partyKey: v })} popupMatchWidth highlightMatch placeholder="搜索往来单位名称或编码…" disabled={fieldDisabled} ariaLabel="往来单位" /></div>
                  <div className="fin-v2-field"><span className="fin-v2-field-label">单据日期<span className="fin-v2-req">*</span></span><UiDatePicker ariaLabel="单据日期" disabled={fieldDisabled} value={editor.businessDate} onChange={v => { if (v) setEditor({ ...editor, businessDate: v }); }} /></div>
                </div>
                {selectedParty ? (
                  <div className="fin-v2-callout">
                    {renderPartyBalanceText(isPay)}
                    {canQuickFillDebt ? <UiButton type="text" disabled={editorLocked} onClick={fillFullDebt}>一键填入全部欠款</UiButton> : null}
                  </div>
                ) : null}
              </div>

              <div className="fin-v2-settle-panel">
                <div className="fin-v2-section-head">
                  <label>{isPay ? '付款方式与实付明细' : '收款方式与实收明细'}<span className="fin-v2-req">*</span></label>
                  {!isViewMode ? <UiButton type="text" disabled={editorLocked} onClick={addAccountSplit}>+ 添加账户拆分</UiButton> : null}
                </div>
                {editor.settlements.length <= 1 ? (
                  <FinanceAccountPairFieldsV2 refs={refs} autoSelectSingle methodId={editor.settlements[0]?.paymentMethodId ?? ''} accountId={editor.settlements[0]?.paymentAccountId ?? ''} amount={editor.settlements[0]?.amount ?? ''} amountKey={`pay-amt-${editor.copySeq}`} autoFocusAmount={!editor.id} disabled={fieldDisabled} methodPlaceholder={isPay ? '付款方式' : '收款方式'} accountPlaceholder="搜索账户名称或尾号…" ariaLabelPrefix={isPay ? '付款账户' : '收款账户'} onChange={next => updateSettlementAccount(0, next)} onAmountChange={v => setEditor({ ...editor, settlements: editor.settlements.map((s, i) => (i === 0 ? { ...s, amount: v } : s)) })} />
                ) : editor.settlements.map((s, idx) => (
                  <div key={s.key} className="fin-v2-split-row">
                    <FinanceAccountPairFieldsV2 refs={refs} autoSelectSingle methodId={s.paymentMethodId ?? ''} accountId={s.paymentAccountId} amount={s.amount} amountKey={idx === 0 ? `pay-split-0-${editor.copySeq}` : s.key} autoFocusAmount={idx === 0 && !editor.id} disabled={fieldDisabled} methodPlaceholder="方式" accountPlaceholder={`账户 ${idx + 1}`} ariaLabelPrefix={`结算账户 ${idx + 1}`} onChange={next => updateSettlementAccount(s.key, next)} onAmountChange={v => setEditor({ ...editor, settlements: editor.settlements.map(x => (x.key === s.key ? { ...x, amount: v } : x)) })} />
                    {!isViewMode ? <UiButton type="text" status="danger" className="fin-v2-del-btn" title="删除账户" aria-label="删除账户" disabled={editorLocked} onClick={() => setEditor({ ...editor, settlements: editor.settlements.filter(x => x.key !== s.key) })}>×</UiButton> : <span />}
                  </div>
                ))}
                <div className="fin-v2-settle-panel-foot">
                  <span className="fin-v2-inline-disc"><span>抹零</span><UiMoneyInput compact value={offsetPreview.isNegative ? '0.00' : editor.discountAmount} onChange={v => setEditor({ ...editor, discountAmount: v })} disabled={fieldDisabled || offsetPreview.isNegative} placeholder={offsetPreview.isNegative ? '红字锁0' : '0.00'} ariaLabel="抹零金额" /></span>
                  {renderOffsetSummary(isPay)}
                </div>
              </div>

              <div className="fin-v2-drawer-section">
                <div className="fin-v2-field"><span className="fin-v2-field-label">备注说明</span><UiFilterInput value={editor.note} disabled={fieldDisabled} onChange={v => setEditor({ ...editor, note: v })} placeholder={isPay ? '选填，如 结清12月货款 / 退还往来款' : '选填，如 结清11月专柜回款 / 收回往来款'} aria-label="备注说明" /></div>
              </div>
            </>
          );
        })() : null}

        {isTransfer ? (
          <>
            <div className="fin-v2-drawer-section fin-v2-drawer-section--first">
              <div className="fin-v2-field">
                <span className="fin-v2-field-label">转出账户<span className="fin-v2-req">*</span></span>
                <FinanceAccountPairFieldsV2 refs={refs} autoSelectSingle methodId={editor.fromPaymentMethodId ?? ''} accountId={editor.fromAccountId} disabled={fieldDisabled} methodPlaceholder="转出方式" accountPlaceholder="搜索转出账户名称或尾号…" ariaLabelPrefix="转出账户" onChange={({ methodId, accountId }) => setEditor({ ...editor, fromPaymentMethodId: methodId || null, fromAccountId: accountId })} />
              </div>
              <div className="fin-v2-field">
                <span className="fin-v2-field-label">转入账户<span className="fin-v2-req">*</span></span>
                <FinanceAccountPairFieldsV2 refs={refs} autoSelectSingle methodId={editor.toPaymentMethodId ?? ''} accountId={editor.toAccountId} disabled={fieldDisabled} methodPlaceholder="转入方式" accountPlaceholder="搜索转入账户名称或尾号…" ariaLabelPrefix="转入账户" onChange={({ methodId, accountId }) => setEditor({ ...editor, toPaymentMethodId: methodId || null, toAccountId: accountId })} />
              </div>
            </div>
            <div className="fin-v2-drawer-section">
              <div className="fin-v2-grid-even">
                <div className="fin-v2-field"><span className="fin-v2-field-label">转账金额<span className="fin-v2-req">*</span></span><UiMoneyInput key={`tr-amt-${editor.copySeq}`} value={editor.transferAmount} onChange={v => setEditor({ ...editor, transferAmount: v })} disabled={fieldDisabled} ariaLabel="转账金额" autoFocus={!editor.id} /></div>
                <div className="fin-v2-field"><span className="fin-v2-field-label">单据日期<span className="fin-v2-req">*</span></span><UiDatePicker ariaLabel="转账日期" disabled={fieldDisabled} value={editor.businessDate} onChange={v => { if (v) setEditor({ ...editor, businessDate: v }); }} /></div>
              </div>
              <div className="fin-v2-field"><span className="fin-v2-field-label">备注说明</span><UiFilterInput value={editor.note} disabled={fieldDisabled} onChange={v => setEditor({ ...editor, note: v })} placeholder="选填，如 商场11月结款回公户" aria-label="备注说明" /></div>
            </div>
          </>
        ) : null}
      </fieldset>
      )}
      {(editor.sourceNumber || editor.creatorName) ? <div className="fin-v2-drawer-meta-foot">{editor.creatorName ? `制单人：${editor.creatorName}` : ''}{editor.sourceNumber ? ` ｜ 原始历史单号：${editor.sourceNumber}` : ''}</div> : null}
    </UiDrawer>
  );
}

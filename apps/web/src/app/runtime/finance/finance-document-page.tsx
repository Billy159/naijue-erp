import { useEffect, useMemo, useRef, useState } from 'react';
import { ConfirmDialog } from '../common/confirm-dialog.tsx';
import {
  ADJUST_DIRECTION_META,
  DOC_KIND_LABELS,
  DOC_STATUS_LABELS,
  FinanceHttpError,
  PARTY_KIND_LABELS,
  STAT_GROUP_LABELS,
  formatMoney,
  formatSignedBalance,
  todayIso,
  type FinanceHttpClient,
} from '../../../finance/client.ts';
import type {
  FinanceDocumentDetail,
  FinanceDocumentDraftValues,
  FinanceDocumentListPage,
  FinanceReferencesResult,
} from '../../../../../../packages/application/src/finance-ports.ts';
import {
  FINANCE_ADJUST_DIRECTIONS,
  type FinanceAdjustDirection,
  type FinanceDocKind,
  type FinanceDocStatus,
  type FinanceOriginKind,
  type FinancePartyKind,
  type FinanceScopeKind,
} from '../../../../../../packages/domain/src/finance.ts';

interface LineDraft {
  categoryId: string;
  amount: string;
  purpose: string;
}

interface SettlementDraft {
  paymentAccountId: string;
  amount: string;
}

interface EditorDraft {
  id: string | null;
  number: string | null;
  version: number | null;
  status: FinanceDocStatus;
  originKind: FinanceOriginKind;
  sourceNumber: string | null;
  businessDate: string;
  partyKind: FinancePartyKind;
  partyId: string;
  adjustDirection: FinanceAdjustDirection;
  scopeKind: FinanceScopeKind;
  hallId: string;
  fromAccountId: string;
  toAccountId: string;
  totalAmount: string;
  discountAmount: string;
  note: string;
  lines: LineDraft[];
  settlements: SettlementDraft[];
}

export interface FinanceDocumentPageProps {
  readonly docKind: FinanceDocKind;
  readonly initialDocId: string | null;
  readonly client: FinanceHttpClient;
  readonly newRequestKey: () => string;
  readonly pendingWriteKeys?: Map<string, string>;
  readonly onUnresolvedWriteChange?: (unresolved: boolean) => void;
  readonly onAccessFailure: (kind: 'unauthenticated' | 'forbidden') => void;
  readonly onOpenDocument: (docKind: FinanceDocKind, id: string | null) => void;
  readonly notify?: ((message: string) => void) | undefined;
}

const DOC_SUBTITLES: Readonly<Record<FinanceDocKind, string>> = Object.freeze({
  PAYMENT: '向供应商付货款、还银行借款或向其他往来付款，自动冲减应付或增加应收（不需手工核销单据）',
  RECEIPT: '收到客户回款、退回押金或借入银行贷款，自动冲减应收或增加应付',
  PARTY_ADJUST: '不动资金账户，直接登记或调整往来单位的应收/应付余额（替代原其他应收单与应付单）',
  EXPENSE: '登记工资、商场扣点、房租水电、快递物流等经营费用；商场扣费直接选 9xxxx 收银台一步完成',
  OTHER_INCOME: '登记利息收入、房租收入、返利等非销售零星收入并计入资金账户',
  ACCOUNT_TRANSFER: '资金账户间 1:1 等额划转（如商场 9xxxx 收银台打款到工行对公卡、银行互转、提现）',
});

function createBlankDraft(docKind: FinanceDocKind, refs: FinanceReferencesResult | null): EditorDraft {
  const defaultAccount = refs?.accounts.find(a => a.enabled)?.id ?? '';
  const defaultSecondAccount = refs?.accounts.find(a => a.enabled && a.id !== defaultAccount)?.id ?? '';
  const catKind = docKind === 'OTHER_INCOME' ? 'INCOME' : 'EXPENSE';
  const defaultCategory = refs?.categories.find(c => c.kind === catKind && c.enabled && c.isLeaf)?.id
    ?? refs?.categories.find(c => c.kind === catKind && c.enabled)?.id
    ?? '';
  return {
    id: null,
    number: null,
    version: null,
    status: 'DRAFT',
    originKind: 'NATIVE',
    sourceNumber: null,
    businessDate: todayIso(),
    partyKind: docKind === 'RECEIPT' ? 'CUSTOMER' : 'SUPPLIER',
    partyId: '',
    adjustDirection: 'PAYABLE_UP',
    scopeKind: 'HQ',
    hallId: '',
    fromAccountId: defaultAccount,
    toAccountId: defaultSecondAccount,
    totalAmount: '',
    discountAmount: '0.00',
    note: '',
    lines: docKind === 'EXPENSE' || docKind === 'OTHER_INCOME' ? [{ categoryId: defaultCategory, amount: '', purpose: '' }] : [],
    settlements: docKind === 'PAYMENT' || docKind === 'RECEIPT' || docKind === 'EXPENSE' || docKind === 'OTHER_INCOME'
      ? [{ paymentAccountId: defaultAccount, amount: '' }]
      : [],
  };
}

function detailToDraft(d: FinanceDocumentDetail): EditorDraft {
  return {
    id: d.id,
    number: d.number,
    version: d.version,
    status: d.status,
    originKind: d.originKind,
    sourceNumber: d.sourceNumber,
    businessDate: d.businessDate,
    partyKind: d.partyKind ?? 'SUPPLIER',
    partyId: d.partyId ?? '',
    adjustDirection: d.adjustDirection ?? 'PAYABLE_UP',
    scopeKind: d.scopeKind ?? 'HQ',
    hallId: d.hallId ?? '',
    fromAccountId: d.fromAccountId ?? '',
    toAccountId: d.toAccountId ?? '',
    totalAmount: d.totalAmount,
    discountAmount: d.discountAmount,
    note: d.note ?? '',
    lines: d.lines.map(l => ({ categoryId: l.categoryId, amount: l.amount, purpose: l.purpose ?? '' })),
    settlements: d.settlements.map(s => ({ paymentAccountId: s.paymentAccountId, amount: s.amount })),
  };
}

function sumDraftAmounts(items: readonly { amount: string }[]): number {
  let sum = 0;
  for (const row of items) {
    const v = Number(row.amount);
    if (Number.isFinite(v) && v > 0) sum += Math.round(v * 100);
  }
  return sum / 100;
}

export function FinanceDocumentPage(props: FinanceDocumentPageProps) {
  const { docKind, client, newRequestKey, pendingWriteKeys, onUnresolvedWriteChange, onAccessFailure, onOpenDocument, notify } = props;
  const label = DOC_KIND_LABELS[docKind];

  const [refs, setRefs] = useState<FinanceReferencesResult | null>(null);
  const [mode, setMode] = useState<'list' | 'editor'>(props.initialDocId ? 'editor' : 'list');
  const [filterDraft, setFilterDraft] = useState({
    status: 'ALL' as FinanceDocStatus | 'ALL',
    originKind: 'ALL' as FinanceOriginKind | 'ALL',
    dateFrom: '',
    dateTo: '',
    search: '',
  });
  const [appliedFilter, setAppliedFilter] = useState({
    status: 'ALL' as FinanceDocStatus | 'ALL',
    originKind: 'ALL' as FinanceOriginKind | 'ALL',
    dateFrom: '',
    dateTo: '',
    search: '',
    page: 1,
    pageSize: 20 as 20 | 50 | 100,
  });
  const [listPage, setListPage] = useState<FinanceDocumentListPage | null>(null);
  const [listLoading, setListLoading] = useState(false);
  const [listError, setListError] = useState<string | null>(null);

  const [draft, setDraft] = useState<EditorDraft | null>(null);
  const [detailMeta, setDetailMeta] = useState<FinanceDocumentDetail | null>(null);
  const [editorLoading, setEditorLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [hasUnresolvedWrite, setHasUnresolvedWrite] = useState(false);
  const [unresolvedAction, setUnresolvedAction] = useState<'SAVE_DRAFT' | 'SAVE_AND_APPROVE' | 'APPROVE' | 'UNAPPROVE' | 'VOID' | null>(null);
  const [editorError, setEditorError] = useState<string | null>(null);
  const [catKeyword, setCatKeyword] = useState('');
  const [partyKeyword, setPartyKeyword] = useState('');
  const [confirmAction, setConfirmAction] = useState<'UNAPPROVE' | 'VOID' | null>(null);
  // Preserve stable requestKey across retries of identical payload so lost responses never create duplicate documents
  const pendingRequestRef = useRef<{ fingerprint: string; key: string } | null>(null);

  const updateUnresolvedWrite = (busy: boolean) => {
    setHasUnresolvedWrite(busy);
    onUnresolvedWriteChange?.(busy);
  };

  const handleError = (err: unknown, setter: (msg: string) => void) => {
    if (err instanceof FinanceHttpError && (err.kind === 'unauthenticated' || err.kind === 'forbidden')) {
      onAccessFailure(err.kind);
    }
    setter(err instanceof Error ? err.message : '请求处理失败，请重试');
  };

  const loadRefs = async () => {
    try {
      const r = await client.readReferences();
      setRefs(r);
      return r;
    } catch (err) {
      handleError(err, setListError);
      return null;
    }
  };

  const loadList = async (q: typeof appliedFilter) => {
    setListLoading(true);
    setListError(null);
    try {
      const page = await client.listDocuments({
        docKind,
        status: q.status,
        originKind: q.originKind,
        dateFrom: q.dateFrom || null,
        dateTo: q.dateTo || null,
        search: q.search.trim(),
        page: q.page,
        pageSize: q.pageSize,
      });
      setListPage(page);
      setAppliedFilter(q);
    } catch (err) {
      handleError(err, setListError);
    } finally {
      setListLoading(false);
    }
  };

  const openDetail = async (id: string) => {
    setMode('editor');
    setEditorLoading(true);
    setEditorError(null);
    try {
      const [d] = await Promise.all([client.getDocumentDetail(id), refs ? Promise.resolve(refs) : loadRefs()]);
      setDetailMeta(d);
      setDraft(detailToDraft(d));
    } catch (err) {
      handleError(err, setEditorError);
    } finally {
      setEditorLoading(false);
    }
  };

  const openCreate = async () => {
    setEditorError(null);
    setDetailMeta(null);
    const r = refs ?? await loadRefs();
    setDraft(createBlankDraft(docKind, r));
    setMode('editor');
    onOpenDocument(docKind, null);
  };

  useEffect(() => {
    void loadRefs();
    if (props.initialDocId) {
      void openDetail(props.initialDocId);
    } else {
      setMode('list');
      void loadList(appliedFilter);
    }
  }, [docKind, props.initialDocId]);

  const categoryKind = docKind === 'OTHER_INCOME' ? 'INCOME' : 'EXPENSE';
  const filteredCategories = useMemo(() => {
    const list = (refs?.categories ?? []).filter(c => c.kind === categoryKind && c.enabled);
    const kw = catKeyword.trim().toLowerCase();
    if (!kw) return list;
    return list.filter(c => c.name.toLowerCase().includes(kw) || c.code.toLowerCase().includes(kw));
  }, [refs, categoryKind, catKeyword]);

  const quickExpenseCategories = useMemo(() => {
    if (docKind !== 'EXPENSE' || !refs) return [];
    const byId = new Map(refs.categories.map(c => [c.id, c]));
    const picked = refs.recentExpenseCategoryIds.map(id => byId.get(id)).filter((c): c is NonNullable<typeof c> => Boolean(c && c.enabled));
    if (picked.length >= 6) return picked.slice(0, 8);
    const defaults = refs.categories.filter(c => c.kind === 'EXPENSE' && c.enabled && /工资|扣点|房租|电费|物业|快递|运费|差旅/.test(c.name));
    const merged = [...picked];
    for (const c of defaults) if (!merged.some(m => m.id === c.id)) merged.push(c);
    return merged.slice(0, 8);
  }, [refs, docKind]);

  const filteredParties = useMemo(() => {
    if (!refs || !draft) return [];
    const kw = partyKeyword.trim().toLowerCase();
    return refs.parties.filter(p => p.kind === draft.partyKind && (p.enabled || p.id === draft.partyId) && (!kw || p.name.toLowerCase().includes(kw) || p.code.toLowerCase().includes(kw)));
  }, [refs, draft?.partyKind, draft?.partyId, partyKeyword]);

  const selectedParty = useMemo(() => {
    if (!refs || !draft || !draft.partyId) return null;
    return refs.parties.find(p => p.kind === draft.partyKind && p.id === draft.partyId) ?? null;
  }, [refs, draft?.partyKind, draft?.partyId]);

  const fromAcc = useMemo(() => refs?.accounts.find(a => a.id === draft?.fromAccountId) ?? null, [refs, draft?.fromAccountId]);
  const toAcc = useMemo(() => refs?.accounts.find(a => a.id === draft?.toAccountId) ?? null, [refs, draft?.toAccountId]);

  const computedTotal = useMemo(() => {
    if (!draft) return 0;
    if (docKind === 'EXPENSE' || docKind === 'OTHER_INCOME') return sumDraftAmounts(draft.lines);
    if (docKind === 'PAYMENT' || docKind === 'RECEIPT') return sumDraftAmounts(draft.settlements);
    const v = Number(draft.totalAmount);
    return Number.isFinite(v) && v > 0 ? v : 0;
  }, [draft, docKind]);

  const companionPartyDelta = useMemo(() => {
    if (!draft?.id || detailMeta?.id !== draft.id || !detailMeta.companionPartyDelta) return 0;
    const n = Number(detailMeta.companionPartyDelta);
    return Number.isFinite(n) ? n : 0;
  }, [draft?.id, detailMeta]);

  const projectedPartyBalance = useMemo(() => {
    if (!selectedParty || !draft) return null;
    const base = Number(selectedParty.netReceivable);
    const disc = Number(draft.discountAmount || 0);
    const amt = computedTotal;
    if (docKind === 'PAYMENT') return base + amt + (Number.isFinite(disc) ? disc : 0) + companionPartyDelta;
    if (docKind === 'RECEIPT') return base - amt - (Number.isFinite(disc) ? disc : 0) + companionPartyDelta;
    if (docKind === 'PARTY_ADJUST') {
      return ((draft.adjustDirection === 'RECEIVABLE_UP' || draft.adjustDirection === 'PAYABLE_DOWN') ? base + amt : base - amt) + companionPartyDelta;
    }
    return base;
  }, [selectedParty, draft, computedTotal, docKind, companionPartyDelta]);

  const buildPayloadValues = (d: EditorDraft): FinanceDocumentDraftValues => {
    const isLineDoc = docKind === 'EXPENSE' || docKind === 'OTHER_INCOME';
    const isSettleDoc = docKind === 'PAYMENT' || docKind === 'RECEIPT' || isLineDoc;
    const totalNum = isLineDoc ? sumDraftAmounts(d.lines) : (docKind === 'PAYMENT' || docKind === 'RECEIPT' ? sumDraftAmounts(d.settlements) : Number(d.totalAmount));
    const totalStr = isSettleDoc
      ? (Number.isFinite(totalNum) && totalNum > 0 ? totalNum.toFixed(2) : '0.00')
      : d.totalAmount.trim();

    // For NATIVE EXPENSE/OTHER_INCOME with a single untouched blank settlement row, auto-sync to line total.
    // Never silently drop a row with a cleared amount so backend validation catches incomplete edits.
    const settlements = isSettleDoc
      ? d.settlements.map(s => {
          const rawAmt = s.amount.trim();
          const amount = isLineDoc && d.originKind === 'NATIVE' && d.settlements.length === 1 && rawAmt === ''
            ? totalStr
            : rawAmt;
          return {
            paymentAccountId: s.paymentAccountId,
            paymentMethodId: refs?.accounts.find(a => a.id === s.paymentAccountId)?.paymentMethodId ?? null,
            amount,
          };
        })
      : [];

    return {
      docKind,
      businessDate: d.businessDate,
      partyKind: docKind === 'PAYMENT' || docKind === 'RECEIPT' || docKind === 'PARTY_ADJUST' ? d.partyKind : null,
      partyId: docKind === 'PAYMENT' || docKind === 'RECEIPT' || docKind === 'PARTY_ADJUST' ? (d.partyId || null) : null,
      adjustDirection: docKind === 'PARTY_ADJUST' ? d.adjustDirection : null,
      scopeKind: docKind === 'EXPENSE' ? d.scopeKind : null,
      hallId: docKind === 'EXPENSE' && d.scopeKind === 'HALL' ? (d.hallId || null) : null,
      fromAccountId: docKind === 'ACCOUNT_TRANSFER' ? (d.fromAccountId || null) : null,
      toAccountId: docKind === 'ACCOUNT_TRANSFER' ? (d.toAccountId || null) : null,
      totalAmount: totalStr,
      discountAmount: docKind === 'PAYMENT' || docKind === 'RECEIPT' ? (d.discountAmount.trim() || '0.00') : '0.00',
      note: d.note.trim() || null,
      lines: isLineDoc ? d.lines.map(l => ({ categoryId: l.categoryId, amount: l.amount.trim(), purpose: l.purpose.trim() || null })) : [],
      settlements,
    };
  };

  const saveDocument = async (action: 'SAVE_DRAFT' | 'SAVE_AND_APPROVE') => {
    if (!draft || saving) return;
    setSaving(true);
    setUnresolvedAction(action);
    updateUnresolvedWrite(true);
    setEditorError(null);
    const values = buildPayloadValues(draft);
    const fingerprint = JSON.stringify({ action, id: draft.id, expectedVersion: draft.version, values });
    const cachedKey = pendingWriteKeys?.get(fingerprint)
      ?? (pendingRequestRef.current?.fingerprint === fingerprint ? pendingRequestRef.current.key : undefined);
    const requestKey = cachedKey ?? newRequestKey();
    pendingWriteKeys?.set(fingerprint, requestKey);
    pendingRequestRef.current = { fingerprint, key: requestKey };
    try {
      const res = await client.executeDocumentCommand({
        action,
        requestKey,
        id: draft.id,
        expectedVersion: draft.version,
        values,
      });
      pendingWriteKeys?.delete(fingerprint);
      pendingRequestRef.current = null;
      setUnresolvedAction(null);
      updateUnresolvedWrite(false);
      notify?.(action === 'SAVE_AND_APPROVE' ? `${label} ${res.number} 已保存并审核，余额已实时更新。` : `${label} ${res.number} 草稿已保存。`);
      await Promise.all([loadRefs(), openDetail(res.documentId)]);
      onOpenDocument(docKind, res.documentId);
    } catch (err) {
      if (err instanceof FinanceHttpError && (err.kind === 'invalid' || err.kind === 'conflict' || err.kind === 'forbidden' || err.kind === 'unauthenticated' || err.kind === 'not-found')) {
        pendingWriteKeys?.delete(fingerprint);
        pendingRequestRef.current = null;
        setUnresolvedAction(null);
        updateUnresolvedWrite(false);
        handleError(err, setEditorError);
      } else {
        handleError(err, msg => setEditorError(`${msg}（单据可能已提交，已锁定当前内容防重复记账，请点击「重试原提交」）`));
      }
    } finally {
      setSaving(false);
    }
  };

  const runLifecycle = async (action: 'APPROVE' | 'UNAPPROVE' | 'VOID') => {
    if (!draft?.id || !draft.version || saving) return;
    setConfirmAction(null);
    setSaving(true);
    setUnresolvedAction(action);
    updateUnresolvedWrite(true);
    setEditorError(null);
    const fingerprint = JSON.stringify({ action, id: draft.id, expectedVersion: draft.version });
    const requestKey = pendingWriteKeys?.get(fingerprint) ?? newRequestKey();
    pendingWriteKeys?.set(fingerprint, requestKey);
    try {
      const res = await client.executeDocumentCommand({
        action,
        requestKey,
        id: draft.id,
        expectedVersion: draft.version,
      });
      pendingWriteKeys?.delete(fingerprint);
      setUnresolvedAction(null);
      updateUnresolvedWrite(false);
      const msg = action === 'APPROVE' ? `单据 ${res.number} 已审核生效。`
        : action === 'UNAPPROVE' ? `单据 ${res.number} 已弃审恢复草稿，现在可直接修改后重新审核。`
        : `单据 ${res.number} 已作废。`;
      notify?.(msg);
      await Promise.all([loadRefs(), openDetail(res.documentId)]);
    } catch (err) {
      if (err instanceof FinanceHttpError && (err.kind === 'invalid' || err.kind === 'conflict' || err.kind === 'forbidden' || err.kind === 'unauthenticated' || err.kind === 'not-found')) {
        pendingWriteKeys?.delete(fingerprint);
        setUnresolvedAction(null);
        updateUnresolvedWrite(false);
        handleError(err, setEditorError);
      } else {
        handleError(err, msg => setEditorError(`${msg}（操作结果未确认，请点击「重试原提交」以防重复执行）`));
      }
    } finally {
      setSaving(false);
    }
  };

  const backToList = () => {
    if (saving || hasUnresolvedWrite) return;
    setMode('list');
    setDraft(null);
    setDetailMeta(null);
    onOpenDocument(docKind, null);
    void loadList(appliedFilter);
  };

  if (mode === 'editor') {
    const editable = draft !== null && draft.status === 'DRAFT' && !hasUnresolvedWrite;
    return (
      <div className="fin-page" data-finance-view={`${docKind}-editor`}>
        <div className="fin-head">
          <div>
            <h1>
              {draft?.number ? `${label} · ${draft.number}` : `新建${label}`}
              {draft && <span className={`fin-badge ${draft.status.toLowerCase()}`}>{DOC_STATUS_LABELS[draft.status]}</span>}
              {draft?.originKind === 'TPLUS_HISTORY' && <span className="fin-badge tplus">T+历史迁移</span>}
            </h1>
            <div className="fin-sub">{DOC_SUBTITLES[docKind]}</div>
          </div>
          <div className="fin-actions">
            <button className="btn" type="button" onClick={backToList} disabled={saving || hasUnresolvedWrite}>返回列表</button>
            {hasUnresolvedWrite && unresolvedAction && (
              <button
                className="btn primary"
                type="button"
                disabled={saving}
                onClick={() => {
                  if (unresolvedAction === 'SAVE_DRAFT' || unresolvedAction === 'SAVE_AND_APPROVE') {
                    void saveDocument(unresolvedAction);
                  } else {
                    void runLifecycle(unresolvedAction);
                  }
                }}
              >
                重试原提交
              </button>
            )}
            {editable && (
              <>
                <button className="btn" type="button" onClick={() => void saveDocument('SAVE_DRAFT')} disabled={saving}>保存草稿</button>
                <button className="btn primary" type="button" onClick={() => void saveDocument('SAVE_AND_APPROVE')} disabled={saving}>保存并审核</button>
              </>
            )}
            {!hasUnresolvedWrite && draft?.id && draft.status === 'DRAFT' && (
              <button className="btn" type="button" style={{ color: '#d9534f', borderColor: '#ffccc7' }} onClick={() => setConfirmAction('VOID')} disabled={saving}>作废</button>
            )}
            {!hasUnresolvedWrite && draft?.id && draft.status === 'APPROVED' && (
              <button className="btn" type="button" style={{ color: '#d9534f', borderColor: '#ffccc7' }} onClick={() => setConfirmAction('UNAPPROVE')} disabled={saving}>弃审修改</button>
            )}
          </div>
        </div>

        {editorLoading && <div className="fin-card">正在读取单据信息…</div>}
        {editorError && <div className="fin-banner danger" role="alert">{editorError}</div>}

        {!editorLoading && draft && (
          <>
            {draft.status === 'APPROVED' && (
              <div className="fin-banner warn">
                <span>
                  {draft.originKind === 'TPLUS_HISTORY'
                    ? `这是从 T+ 迁移的历史已审核单据${draft.sourceNumber ? `（原单号：${draft.sourceNumber}）` : ''}，如需修正金额、账户或分类，点击右上角「弃审修改」即可解锁编辑。`
                    : '该单据已审核生效，金额已计入往来余额与资金流水。如需修改，请先点击右上角「弃审修改」。'}
                </span>
                <span>制单：{detailMeta?.creatorName ?? '—'} · 审核：{detailMeta?.approverName ?? '—'}</span>
              </div>
            )}

            <div className="fin-card" style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
              <div className="fin-grid-3">
                <div className="fin-field">
                  <label>业务日期 *</label>
                  <input className="fin-input" type="date" value={draft.businessDate} disabled={!editable} onChange={e => setDraft(v => v ? { ...v, businessDate: e.target.value } : null)} />
                </div>

                {(docKind === 'PAYMENT' || docKind === 'RECEIPT' || docKind === 'PARTY_ADJUST') && (
                  <>
                    <div className="fin-field">
                      <label>往来方类型 *</label>
                      <select className="fin-select" value={draft.partyKind} disabled={!editable} onChange={e => setDraft(v => v ? { ...v, partyKind: e.target.value as FinancePartyKind, partyId: '' } : null)}>
                        <option value="SUPPLIER">供应商</option>
                        <option value="OTHER_PARTY">其他往来（个人/借贷/押金）</option>
                        <option value="CUSTOMER">客户</option>
                      </select>
                    </div>
                    <div className="fin-field">
                      <label>往来单位 * {editable && <input className="fin-input" style={{ height: 24, marginLeft: 6, width: 120 }} placeholder="筛选单位" value={partyKeyword} onChange={e => setPartyKeyword(e.target.value)} />}</label>
                      <select className="fin-select" value={draft.partyId} disabled={!editable} onChange={e => setDraft(v => v ? { ...v, partyId: e.target.value } : null)}>
                        <option value="">请选择往来单位…</option>
                        {filteredParties.map(p => (
                          <option key={p.id} value={p.id}>{p.name} ({p.code})</option>
                        ))}
                      </select>
                    </div>
                  </>
                )}

                {docKind === 'EXPENSE' && (
                  <>
                    <div className="fin-field">
                      <label>费用归属 *</label>
                      <div style={{ display: 'flex', gap: 6 }}>
                        <button type="button" className={`fin-tab ${draft.scopeKind === 'HALL' ? 'active' : ''}`} disabled={!editable} onClick={() => setDraft(v => v ? { ...v, scopeKind: 'HALL' } : null)}>指定营业厅</button>
                        <button type="button" className={`fin-tab ${draft.scopeKind === 'HQ' ? 'active' : ''}`} disabled={!editable} onClick={() => setDraft(v => v ? { ...v, scopeKind: 'HQ', hallId: '' } : null)}>公司总部 / 公共费用</button>
                      </div>
                    </div>
                    {draft.scopeKind === 'HALL' && (
                      <div className="fin-field">
                        <label>归属营业厅 *</label>
                        <select className="fin-select" value={draft.hallId} disabled={!editable} onChange={e => setDraft(v => v ? { ...v, hallId: e.target.value } : null)}>
                          <option value="">请选择营业厅…</option>
                          {(refs?.halls ?? []).filter(h => h.enabled || h.id === draft.hallId).map(h => (
                            <option key={h.id} value={h.id}>{h.name}</option>
                          ))}
                        </select>
                      </div>
                    )}
                  </>
                )}
              </div>

              {selectedParty && (docKind === 'PAYMENT' || docKind === 'RECEIPT' || docKind === 'PARTY_ADJUST') && (() => {
                const cur = formatSignedBalance(selectedParty.netReceivable);
                const nextBal = projectedPartyBalance !== null ? formatSignedBalance(projectedPartyBalance.toFixed(2)) : null;
                return (
                  <div className="fin-banner">
                    <div>
                      <strong>{selectedParty.name}</strong> 当前往来总余额：
                      <strong style={{ marginLeft: 6, color: cur.tone === 'payable' ? '#d9534f' : cur.tone === 'receivable' ? '#165dff' : '#009a29' }}>
                        {cur.label} ¥{cur.amount}
                      </strong>
                    </div>
                    {editable && nextBal && computedTotal > 0 && (
                      <div>
                        本单审核后预计：
                        <strong style={{ marginLeft: 6, color: nextBal.tone === 'payable' ? '#d9534f' : nextBal.tone === 'receivable' ? '#165dff' : '#009a29' }}>
                          {nextBal.label} ¥{nextBal.amount}
                        </strong>
                        {companionPartyDelta !== 0 && (
                          <span className="fin-sub" style={{ marginLeft: 6 }}>
                            （含联动历史折让调账 ¥{formatMoney(Math.abs(companionPartyDelta))}）
                          </span>
                        )}
                      </div>
                    )}
                  </div>
                );
              })()}

              {docKind === 'PARTY_ADJUST' && (
                <>
                  <div className="fin-field">
                    <label>选择挂账方向 *</label>
                    <div className="fin-dir-grid">
                      {FINANCE_ADJUST_DIRECTIONS.map(dir => {
                        const meta = ADJUST_DIRECTION_META[dir];
                        return (
                          <button key={dir} type="button" disabled={!editable} className={`fin-dir-card ${draft.adjustDirection === dir ? 'active' : ''}`} onClick={() => setDraft(v => v ? { ...v, adjustDirection: dir } : null)}>
                            <strong>{meta.label}</strong>
                            <span>{meta.hint}</span>
                            <small>{meta.example}</small>
                          </button>
                        );
                      })}
                    </div>
                  </div>
                  <div className="fin-field" style={{ maxWidth: 280 }}>
                    <label>挂账金额 (元) *</label>
                    <input className="fin-input" type="number" step="0.01" min="0.01" value={draft.totalAmount} disabled={!editable} placeholder="0.00" onChange={e => setDraft(v => v ? { ...v, totalAmount: e.target.value } : null)} />
                  </div>
                </>
              )}

              {docKind === 'ACCOUNT_TRANSFER' && (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
                  <div className="fin-transfer-box">
                    <div className="fin-transfer-side">
                      <strong>转出账户（钱从哪出）</strong>
                      <select className="fin-select" value={draft.fromAccountId} disabled={!editable} onChange={e => setDraft(v => v ? { ...v, fromAccountId: e.target.value } : null)}>
                        <option value="">请选择转出账户…</option>
                        {(refs?.accounts ?? []).filter(a => a.enabled || a.id === draft.fromAccountId).map(a => (
                          <option key={a.id} value={a.id}>{a.name}（当前余额 ¥{formatMoney(a.currentBalance)}）</option>
                        ))}
                      </select>
                      {fromAcc && <div className="fin-sub">当前余额：¥{formatMoney(fromAcc.currentBalance)}{editable && computedTotal > 0 ? ` → 转出后预计：¥${formatMoney(Number(fromAcc.currentBalance) - computedTotal)}` : ''}</div>}
                    </div>
                    <div className="fin-transfer-arrow">→</div>
                    <div className="fin-transfer-side">
                      <strong>转入账户（钱到哪去）</strong>
                      <select className="fin-select" value={draft.toAccountId} disabled={!editable} onChange={e => setDraft(v => v ? { ...v, toAccountId: e.target.value } : null)}>
                        <option value="">请选择转入账户…</option>
                        {(refs?.accounts ?? []).filter(a => a.enabled || a.id === draft.toAccountId).map(a => (
                          <option key={a.id} value={a.id}>{a.name}（当前余额 ¥{formatMoney(a.currentBalance)}）</option>
                        ))}
                      </select>
                      {toAcc && <div className="fin-sub">当前余额：¥{formatMoney(toAcc.currentBalance)}{editable && computedTotal > 0 ? ` → 转入后预计：¥${formatMoney(Number(toAcc.currentBalance) + computedTotal)}` : ''}</div>}
                    </div>
                  </div>
                  <div className="fin-field" style={{ maxWidth: 280 }}>
                    <label>划转金额 (元) *</label>
                    <input className="fin-input" type="number" step="0.01" min="0.01" value={draft.totalAmount} disabled={!editable} placeholder="0.00" onChange={e => setDraft(v => v ? { ...v, totalAmount: e.target.value } : null)} />
                  </div>
                </div>
              )}

              {(docKind === 'EXPENSE' || docKind === 'OTHER_INCOME') && (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                  <div className="fin-head">
                    <strong>{docKind === 'EXPENSE' ? '费用项目明细（保留 T+ 全部 159 个费用项）' : '收入项目明细'}</strong>
                    {editable && (
                      <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
                        <input className="fin-input" style={{ width: 180 }} placeholder="搜索费用/收入项目…" value={catKeyword} onChange={e => setCatKeyword(e.target.value)} />
                        <button type="button" className="btn" onClick={() => setDraft(v => v ? { ...v, lines: [...v.lines, { categoryId: filteredCategories[0]?.id ?? '', amount: '', purpose: '' }] } : null)}>+ 添加一行</button>
                      </div>
                    )}
                  </div>
                  {editable && quickExpenseCategories.length > 0 && (
                    <div className="fin-pills">
                      <span style={{ fontSize: 12, color: '#86909c', alignSelf: 'center' }}>常用项目：</span>
                      {quickExpenseCategories.map(cat => (
                        <button key={cat.id} type="button" className="fin-pill" onClick={() => {
                          setDraft(v => {
                            if (!v) return null;
                            const next = [...v.lines];
                            const emptyIdx = next.findIndex(l => !l.amount);
                            if (emptyIdx >= 0) next[emptyIdx] = { ...next[emptyIdx]!, categoryId: cat.id };
                            else next.push({ categoryId: cat.id, amount: '', purpose: '' });
                            return { ...v, lines: next };
                          });
                        }}>{cat.name}</button>
                      ))}
                    </div>
                  )}
                  <div className="fin-table-wrap">
                    <table className="fin-table">
                      <thead>
                        <tr><th>项目类别 *</th><th style={{ width: 160 }}>金额 (元) *</th><th>用途说明</th>{editable && <th style={{ width: 64 }}>操作</th>}</tr>
                      </thead>
                      <tbody>
                        {draft.lines.map((line, idx) => (
                          <tr key={idx}>
                            <td>
                              <select className="fin-select" style={{ width: '100%' }} value={line.categoryId} disabled={!editable} onChange={e => setDraft(v => { if (!v) return null; const lines = [...v.lines]; lines[idx] = { ...lines[idx]!, categoryId: e.target.value }; return { ...v, lines }; })}>
                                <option value="">请选择项目…</option>
                                {filteredCategories.map(c => (
                                  <option key={c.id} value={c.id}>{c.code} {c.name}（{STAT_GROUP_LABELS[c.statGroup]}）</option>
                                ))}
                              </select>
                            </td>
                            <td>
                              <input className="fin-input" style={{ width: '100%' }} type="number" step="0.01" min="0.01" value={line.amount} disabled={!editable} placeholder="0.00" onChange={e => setDraft(v => { if (!v) return null; const lines = [...v.lines]; lines[idx] = { ...lines[idx]!, amount: e.target.value }; return { ...v, lines }; })} />
                            </td>
                            <td>
                              <input className="fin-input" style={{ width: '100%' }} value={line.purpose} disabled={!editable} placeholder="例如：11月商场扣点、顺丰发货运费" onChange={e => setDraft(v => { if (!v) return null; const lines = [...v.lines]; lines[idx] = { ...lines[idx]!, purpose: e.target.value }; return { ...v, lines }; })} />
                            </td>
                            {editable && (
                              <td>
                                {draft.lines.length > 1 && <button type="button" className="fin-link-btn danger" onClick={() => setDraft(v => v ? { ...v, lines: v.lines.filter((_, i) => i !== idx) } : null)}>删除</button>}
                              </td>
                            )}
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>
              )}

              {(docKind === 'PAYMENT' || docKind === 'RECEIPT' || docKind === 'EXPENSE' || docKind === 'OTHER_INCOME') && (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                  <div className="fin-head">
                    <strong>
                      {docKind === 'PAYMENT' || docKind === 'EXPENSE' ? '付款资金账户' : '收款资金账户'}
                      {docKind === 'EXPENSE' && <span className="fin-sub" style={{ marginLeft: 8 }}>提示：商场从货款里直接扣费时，选对应的 9xxxx 商场收银台账户即可一步扣账</span>}
                    </strong>
                    {editable && (
                      <button type="button" className="btn" onClick={() => setDraft(v => v ? { ...v, settlements: [...v.settlements, { paymentAccountId: refs?.accounts.find(a => a.enabled)?.id ?? '', amount: '' }] } : null)}>+ 拆多账户结算</button>
                    )}
                  </div>
                  <div className="fin-table-wrap">
                    <table className="fin-table">
                      <thead>
                        <tr><th>资金账户 *</th><th style={{ width: 180 }}>本次结算金额 (元) *</th>{editable && <th style={{ width: 64 }}>操作</th>}</tr>
                      </thead>
                      <tbody>
                        {draft.settlements.length === 0 ? (
                          <tr>
                            <td colSpan={editable ? 3 : 2} className="fin-empty">
                              该历史单据原无现结账户流水（未付差额已记入往来挂账单）
                            </td>
                          </tr>
                        ) : draft.settlements.map((s, idx) => (
                          <tr key={idx}>
                            <td>
                              <select className="fin-select" style={{ width: '100%' }} value={s.paymentAccountId} disabled={!editable} onChange={e => setDraft(v => { if (!v) return null; const settlements = [...v.settlements]; settlements[idx] = { ...settlements[idx]!, paymentAccountId: e.target.value }; return { ...v, settlements }; })}>
                                <option value="">请选择资金账户…</option>
                                {(refs?.accounts ?? []).filter(a => a.enabled || a.id === s.paymentAccountId).map(a => (
                                  <option key={a.id} value={a.id}>{a.name}（余额 ¥{formatMoney(a.currentBalance)}）</option>
                                ))}
                              </select>
                            </td>
                            <td>
                              <input
                                className="fin-input"
                                style={{ width: '100%' }}
                                type="number"
                                step="0.01"
                                min="0.01"
                                disabled={!editable}
                                value={draft.originKind === 'NATIVE' && (docKind === 'EXPENSE' || docKind === 'OTHER_INCOME') && draft.settlements.length === 1 && !s.amount ? (computedTotal > 0 ? computedTotal.toFixed(2) : '') : s.amount}
                                placeholder={computedTotal > 0 ? computedTotal.toFixed(2) : '0.00'}
                                onChange={e => setDraft(v => { if (!v) return null; const settlements = [...v.settlements]; settlements[idx] = { ...settlements[idx]!, amount: e.target.value }; return { ...v, settlements }; })}
                              />
                            </td>
                            {editable && (
                              <td>
                                {(draft.settlements.length > 1 || (draft.originKind === 'TPLUS_HISTORY' && (docKind === 'EXPENSE' || docKind === 'OTHER_INCOME'))) && (
                                  <button type="button" className="fin-link-btn danger" onClick={() => setDraft(v => v ? { ...v, settlements: v.settlements.filter((_, i) => i !== idx) } : null)}>删除</button>
                                )}
                              </td>
                            )}
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>
              )}

              <div className="fin-grid-2">
                {(docKind === 'PAYMENT' || docKind === 'RECEIPT') && (
                  <div className="fin-field">
                    <label>抹零 / 折让金额 (元，可选)</label>
                    <input className="fin-input" type="number" step="0.01" min="0" value={draft.discountAmount} disabled={!editable} placeholder="0.00" onChange={e => setDraft(v => v ? { ...v, discountAmount: e.target.value } : null)} />
                  </div>
                )}
                <div className="fin-field" style={{ gridColumn: docKind === 'PAYMENT' || docKind === 'RECEIPT' ? undefined : '1 / -1' }}>
                  <label>摘要备注</label>
                  <textarea className="fin-textarea" value={draft.note} disabled={!editable} placeholder="可填写打款事由、银行回单备注等…" onChange={e => setDraft(v => v ? { ...v, note: e.target.value } : null)} />
                </div>
              </div>

              <div className="fin-banner" style={{ background: '#f7f8fa', borderColor: '#e5e6eb' }}>
                <span>单据合计金额：<strong style={{ fontSize: 16 }}>¥{formatMoney(computedTotal)}</strong></span>
                {(docKind === 'PAYMENT' || docKind === 'RECEIPT') && Number(draft.discountAmount || 0) > 0 && (
                  <span>含抹零折让：¥{formatMoney(draft.discountAmount)} · 累计冲减往来：<strong>¥{formatMoney(computedTotal + Number(draft.discountAmount || 0))}</strong></span>
                )}
              </div>
            </div>
          </>
        )}

        {confirmAction && draft && (
          <ConfirmDialog
            tone="danger"
            title={confirmAction === 'UNAPPROVE' ? '确认弃审这张单据吗？' : '确认作废这张草稿单据吗？'}
            confirmLabel={confirmAction === 'UNAPPROVE' ? '确认弃审' : '确认作废'}
            onCancel={() => setConfirmAction(null)}
            onConfirm={() => void runLifecycle(confirmAction)}
          >
            <p>
              {confirmAction === 'UNAPPROVE'
                ? `弃审后，单据 ${draft.number} 将撤回对往来余额和资金账户的影响，并恢复为草稿状态供您修改后重新审核。`
                : `作废后，草稿单据 ${draft.number} 将不可再修改或审核，但会保留记录备查。`}
            </p>
          </ConfirmDialog>
        )}
      </div>
    );
  }

  const totalPages = Math.max(1, Math.ceil((listPage?.total ?? 0) / appliedFilter.pageSize));
  return (
    <div className="fin-page" data-finance-view={`${docKind}-list`}>
      <div className="fin-head">
        <div>
          <h1>{label}</h1>
          <div className="fin-sub">{DOC_SUBTITLES[docKind]}</div>
        </div>
        <div className="fin-actions">
          <button className="btn primary" type="button" onClick={() => void openCreate()}>+ 新建{label}</button>
        </div>
      </div>

      <div className="fin-kpi-grid">
        <div className="fin-kpi">
          <span className="fin-kpi-label">筛选范围内单据数</span>
          <span className="fin-kpi-value">{listPage?.total ?? 0} 张</span>
          <span className="fin-kpi-sub">已审核 {listPage?.summary.approvedCount ?? 0} 张 · 草稿 {listPage?.summary.draftCount ?? 0} 张</span>
        </div>
        <div className="fin-kpi">
          <span className="fin-kpi-label">有效单据总金额</span>
          <span className="fin-kpi-value">¥{formatMoney(listPage?.summary.totalAmount)}</span>
          {(docKind === 'PAYMENT' || docKind === 'RECEIPT') && (
            <span className="fin-kpi-sub">累计抹零折让 ¥{formatMoney(listPage?.summary.totalDiscount)}</span>
          )}
        </div>
      </div>

      <div className="fin-card">
        <div className="fin-toolbar">
          <div className="fin-filters">
            <div className="fin-field">
              <label>开始日期</label>
              <input className="fin-input" type="date" value={filterDraft.dateFrom} onChange={e => setFilterDraft(v => ({ ...v, dateFrom: e.target.value }))} />
            </div>
            <div className="fin-field">
              <label>结束日期</label>
              <input className="fin-input" type="date" value={filterDraft.dateTo} onChange={e => setFilterDraft(v => ({ ...v, dateTo: e.target.value }))} />
            </div>
            <div className="fin-field">
              <label>单据状态</label>
              <select className="fin-select" value={filterDraft.status} onChange={e => setFilterDraft(v => ({ ...v, status: e.target.value as FinanceDocStatus | 'ALL' }))}>
                <option value="ALL">全部状态</option>
                <option value="APPROVED">已审核</option>
                <option value="DRAFT">草稿</option>
                <option value="VOID">已作废</option>
              </select>
            </div>
            <div className="fin-field">
              <label>单据来源</label>
              <select className="fin-select" value={filterDraft.originKind} onChange={e => setFilterDraft(v => ({ ...v, originKind: e.target.value as FinanceOriginKind | 'ALL' }))}>
                <option value="ALL">全部来源</option>
                <option value="NATIVE">本系统新建</option>
                <option value="TPLUS_HISTORY">T+ 历史迁移</option>
              </select>
            </div>
            <div className="fin-field" style={{ minWidth: 200 }}>
              <label>关键词</label>
              <input className="fin-input" placeholder="单号 / 往来单位 / 费用项 / 备注" value={filterDraft.search} onChange={e => setFilterDraft(v => ({ ...v, search: e.target.value }))} />
            </div>
          </div>
          <div className="fin-actions">
            <button className="btn primary" type="button" onClick={() => void loadList({ ...filterDraft, page: 1, pageSize: appliedFilter.pageSize })} disabled={listLoading}>查询</button>
            <button className="btn" type="button" onClick={() => {
              const blank = { status: 'ALL' as const, originKind: 'ALL' as const, dateFrom: '', dateTo: '', search: '' };
              setFilterDraft(blank);
              void loadList({ ...blank, page: 1, pageSize: appliedFilter.pageSize });
            }} disabled={listLoading}>重置</button>
          </div>
        </div>
      </div>

      {listError && <div className="fin-banner danger" role="alert">{listError}</div>}

      <div className="fin-card">
        <div className="fin-table-wrap">
          <table className="fin-table">
            <thead>
              <tr>
                <th>单据编号</th>
                <th>业务日期</th>
                {(docKind === 'PAYMENT' || docKind === 'RECEIPT' || docKind === 'PARTY_ADJUST') && <th>往来单位</th>}
                {docKind === 'PARTY_ADJUST' && <th>挂账方向</th>}
                {docKind === 'EXPENSE' && <th>费用归属</th>}
                {(docKind === 'EXPENSE' || docKind === 'OTHER_INCOME') && <th>收支项目</th>}
                {docKind !== 'PARTY_ADJUST' && <th>{docKind === 'ACCOUNT_TRANSFER' ? '转出 → 转入账户' : '资金账户'}</th>}
                <th className="fin-num">金额 (元)</th>
                {(docKind === 'PAYMENT' || docKind === 'RECEIPT') && <th className="fin-num">抹零折让</th>}
                <th>状态</th>
                <th>备注</th>
                <th>操作</th>
              </tr>
            </thead>
            <tbody>
              {listLoading && <tr><td colSpan={10}>正在加载单据…</td></tr>}
              {!listLoading && (listPage?.items.length ?? 0) === 0 && <tr><td colSpan={10}>暂无符合条件的{label}，点击右上角「+ 新建{label}」开始记账。</td></tr>}
              {!listLoading && (listPage?.items ?? []).map(item => (
                <tr key={item.id}>
                  <td>
                    <button type="button" className="fin-link-btn" onClick={() => { onOpenDocument(docKind, item.id); void openDetail(item.id); }}>{item.number}</button>
                    {item.originKind === 'TPLUS_HISTORY' && <span className="fin-badge tplus">T+历史</span>}
                  </td>
                  <td>{item.businessDate}</td>
                  {(docKind === 'PAYMENT' || docKind === 'RECEIPT' || docKind === 'PARTY_ADJUST') && (
                    <td>{item.partyName ?? '—'}{item.partyKind ? <span className="fin-sub" style={{ marginLeft: 4 }}>({PARTY_KIND_LABELS[item.partyKind]})</span> : null}</td>
                  )}
                  {docKind === 'PARTY_ADJUST' && <td>{item.adjustDirection ? ADJUST_DIRECTION_META[item.adjustDirection].label : '—'}</td>}
                  {docKind === 'EXPENSE' && <td>{item.scopeKind === 'HQ' ? '公司总部 / 公共费用' : (item.hallName ?? '营业厅')}</td>}
                  {(docKind === 'EXPENSE' || docKind === 'OTHER_INCOME') && <td className="fin-wrap">{item.categorySummary || '—'}</td>}
                  {docKind !== 'PARTY_ADJUST' && <td className="fin-wrap">{item.accountSummary || '—'}</td>}
                  <td className="fin-num"><strong>¥{formatMoney(item.totalAmount)}</strong></td>
                  {(docKind === 'PAYMENT' || docKind === 'RECEIPT') && <td className="fin-num">{Number(item.discountAmount) > 0 ? `¥${formatMoney(item.discountAmount)}` : '—'}</td>}
                  <td><span className={`fin-badge ${item.status.toLowerCase()}`}>{DOC_STATUS_LABELS[item.status]}</span></td>
                  <td className="fin-wrap">{item.note || '—'}</td>
                  <td>
                    <button type="button" className="fin-link-btn" onClick={() => { onOpenDocument(docKind, item.id); void openDetail(item.id); }}>
                      {item.status === 'DRAFT' ? '编辑' : '查看 / 弃审'}
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <div className="fin-pager">
          <span>共 {listPage?.total ?? 0} 条 · 第 {appliedFilter.page} / {totalPages} 页</span>
          <div className="fin-actions">
            <button className="btn" type="button" disabled={listLoading || appliedFilter.page <= 1} onClick={() => void loadList({ ...appliedFilter, page: appliedFilter.page - 1 })}>上一页</button>
            <button className="btn" type="button" disabled={listLoading || appliedFilter.page >= totalPages} onClick={() => void loadList({ ...appliedFilter, page: appliedFilter.page + 1 })}>下一页</button>
          </div>
        </div>
      </div>
    </div>
  );
}

import { useEffect, useMemo, useRef, useState } from 'react';
import { createLabelApiClient, type LabelKind, type LabelPrintBatchResult } from '../../../labels/api.ts';
import {
  isValidDocumentLabelQuantity,
  mergeDocumentLabelLines,
  type DocumentLabelLineInput,
  type MergedDocumentLabelRow,
} from '../../ui/document-modal-core.ts';
import { UiAlertBar, UiButton, UiCellLink, UiDetailTable, UiFilterInput, UiModal } from '../../ui/index.ts';
import { LabelPrintModalV2 } from './LabelPrintModalV2.tsx';

export {
  isValidDocumentLabelQuantity,
  mergeDocumentLabelLines,
  type DocumentLabelLineInput,
  type MergedDocumentLabelRow,
};

export interface DocumentLabelModalRequest {
  readonly kind: 'whole' | 'row';
  readonly title: string;
  readonly labelKind?: LabelKind;
  readonly allowKindSwitch?: boolean;
  readonly sessionScope?: string;
  readonly lines: readonly DocumentLabelLineInput[];
}

export function DocumentLabelModalHostV2(p: {
  request: DocumentLabelModalRequest | null;
  onClose: () => void;
}) {
  const api = useMemo(() => createLabelApiClient(), []);
  const { rows: mergedRows, overLimit } = useMemo(
    () => (p.request ? mergeDocumentLabelLines(p.request.lines) : { rows: [], overLimit: false }),
    [p.request],
  );
  const [selectedKind, setSelectedKind] = useState<LabelKind>('PRICE_TAG');
  const [qtys, setQtys] = useState<Record<string, string>>({});
  const [resolving, setResolving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const resolveCtrlRef = useRef<AbortController | null>(null);
  const [batch, setBatch] = useState<{
    res: LabelPrintBatchResult;
    items: readonly { skuId: string; quantity: number }[];
    title: string;
    sessionScope?: string;
  } | null>(null);

  useEffect(() => {
    resolveCtrlRef.current?.abort();
    resolveCtrlRef.current = null;
    if (!p.request) {
      setBatch(null);
      setError(null);
      setResolving(false);
      return;
    }
    const reqKind = p.request.labelKind ?? 'PRICE_TAG';
    setError(null);
    setSelectedKind(reqKind);
    if (p.request.kind === 'row') {
      const init: Record<string, string> = {};
      for (const r of mergedRows) init[r.skuId] = r.rawQtyText;
      setQtys(init);
      return;
    }
    const kindLabel = reqKind === 'PRICE_TAG' ? '吊牌' : '洗水唛';
    if (overLimit || mergedRows.length === 0) {
      setError(overLimit ? '单据存在无效或超过 1,000,000 的明细数量，请改用单行选码打印。' : `当前单据暂无可打印${kindLabel}的商品明细。`);
      return;
    }
    const req = p.request;
    const ctrl = new AbortController();
    setResolving(true);
    const items = mergedRows.map(r => ({ skuId: r.skuId, quantity: Math.max(1, Math.round(r.quantity)) }));
    void api.resolvePrintBatch({ labelKind: reqKind, items }, ctrl.signal)
      .then(res => {
        if (!ctrl.signal.aborted) {
          setBatch({ res, items, title: req.title, ...(req.sessionScope ? { sessionScope: req.sessionScope } : {}) });
        }
      })
      .catch(err => {
        if (!ctrl.signal.aborted) setError(err instanceof Error ? err.message : `加载${kindLabel}打印数据失败`);
      })
      .finally(() => {
        if (!ctrl.signal.aborted) setResolving(false);
      });
    return () => {
      ctrl.abort();
      resolveCtrlRef.current?.abort();
      resolveCtrlRef.current = null;
    };
  }, [p.request, api]);

  const resolveItems = async (kind: LabelKind, items: readonly { skuId: string; quantity: number }[]) => {
    const req = p.request;
    if (!req) return;
    if (items.length === 0) {
      setError('请至少填写一个尺码的打印张数。');
      return;
    }
    resolveCtrlRef.current?.abort();
    const ctrl = new AbortController();
    resolveCtrlRef.current = ctrl;
    setResolving(true);
    setError(null);
    const kindName = kind === 'PRICE_TAG' ? '吊牌' : '洗水唛';
    try {
      const res = await api.resolvePrintBatch({ labelKind: kind, items }, ctrl.signal);
      if (ctrl.signal.aborted) return;
      const batchTitle = req.allowKindSwitch ? `${req.title} · 打印${kindName}` : req.title;
      const batchScope = req.sessionScope ? (req.allowKindSwitch ? `${req.sessionScope}:${kind}` : req.sessionScope) : undefined;
      setBatch({ res, items, title: batchTitle, ...(batchScope ? { sessionScope: batchScope } : {}) });
    } catch (err) {
      if (!ctrl.signal.aborted) setError(err instanceof Error ? err.message : `加载${kindName}打印数据失败`);
    } finally {
      if (resolveCtrlRef.current === ctrl) resolveCtrlRef.current = null;
      if (!ctrl.signal.aborted) setResolving(false);
    }
  };

  if (!p.request) return null;

  if (batch) {
    return (
      <LabelPrintModalV2
        api={api}
        batch={batch.res}
        requestedItems={batch.items}
        title={batch.title}
        {...(batch.sessionScope ? { sessionScope: batch.sessionScope } : {})}
        onClose={() => { setBatch(null); p.onClose(); }}
      />
    );
  }

  if (p.request.kind === 'whole') {
    const kindLabel = (p.request.labelKind ?? 'PRICE_TAG') === 'PRICE_TAG' ? '吊牌' : '洗水唛';
    return (
      <UiModal
        visible
        title={p.request.title}
        width={460}
        onCancel={() => { if (!resolving) p.onClose(); }}
        footer={<UiButton disabled={resolving} onClick={p.onClose}>关闭</UiButton>}
      >
        {resolving ? (
          <div className="nj-muted" style={{ padding: '16px 0' }}>正在准备整单{kindLabel}打印数据…</div>
        ) : error ? (
          <UiAlertBar tone="danger" label="打印提示">{error}</UiAlertBar>
        ) : null}
      </UiModal>
    );
  }

  const hasInvalid = mergedRows.some(r => !isValidDocumentLabelQuantity(qtys[r.skuId] ?? ''));
  const activeKindLabel = selectedKind === 'PRICE_TAG' ? '吊牌' : '洗水唛';
  const submitLabel = p.request.allowKindSwitch ? `预览并打印选中${activeKindLabel}` : '预览并打印选中尺码';

  return (
    <UiModal
      visible
      title={`打印${activeKindLabel} · ${p.request.title}`}
      width={560}
      onCancel={() => { if (!resolving) p.onClose(); }}
      footer={
        <>
          <UiButton disabled={resolving} onClick={p.onClose}>取消</UiButton>
          <UiButton
            type="primary"
            loading={resolving}
            onClick={() => {
              if (hasInvalid) {
                setError('存在无效或超过 1,000,000 的打印张数，请先修正为整数。');
                return;
              }
              const items = mergedRows
                .map(r => ({ skuId: r.skuId, quantity: Number((qtys[r.skuId] ?? '').trim() || 0) }))
                .filter(it => Number.isSafeInteger(it.quantity) && it.quantity > 0);
              void resolveItems(selectedKind, items);
            }}
          >
            {resolving ? '准备中…' : submitLabel}
          </UiButton>
        </>
      }
    >
      <div className="td-modal-stack">
        {p.request.allowKindSwitch ? (
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12 }}>
            <span className="nj-muted" style={{ fontSize: 12 }}>选择标签类型</span>
            <div className="pu-label-kind-tabs" role="tablist" aria-label="标签类型">
              {([['PRICE_TAG', '吊牌（价格牌）'], ['CARE_LABEL', '洗水唛']] as const).map(([k, lbl]) => (
                <button
                  key={k}
                  type="button"
                  role="tab"
                  aria-selected={selectedKind === k}
                  className={`pu-label-kind-tab${selectedKind === k ? ' is-active' : ''}`}
                  disabled={resolving}
                  onClick={() => { setError(null); setSelectedKind(k); }}
                >
                  {lbl}
                </button>
              ))}
            </div>
          </div>
        ) : null}
        {error ? <UiAlertBar tone="danger" label="提示">{error}</UiAlertBar> : null}
        <UiDetailTable
          rowKey={r => r.skuId}
          data={[...mergedRows]}
          scroll={{ y: 320 }}
          columns={[
            { title: '尺码', dataIndex: 'sizeName', width: 100 },
            { title: '本单数量', dataIndex: 'rawQtyText', width: 92, align: 'right' as const },
            {
              title: '本次打印张数',
              dataIndex: 'skuId',
              width: 130,
              render: (_: unknown, r) => (
                <div className="td-label-qty-input">
                  <UiFilterInput
                    value={qtys[r.skuId] ?? ''}
                    onChange={val => { setError(null); setQtys(prev => ({ ...prev, [r.skuId]: val })); }}
                    aria-label={`${r.sizeName} 打印张数`}
                  />
                </div>
              ),
            },
            {
              title: '快捷操作',
              dataIndex: 'op',
              width: 88,
              align: 'right' as const,
              render: (_: unknown, r) => (
                <UiCellLink
                  disabled={resolving}
                  onClick={() => {
                    const raw = (qtys[r.skuId] ?? '').trim();
                    if (!isValidDocumentLabelQuantity(raw) || (raw !== '' && Number(raw) <= 0)) {
                      setError('打印张数必须为 1 ~ 1,000,000 之间的正整数。');
                      return;
                    }
                    void resolveItems(selectedKind, [{ skuId: r.skuId, quantity: raw === '' ? 1 : Number(raw) }]);
                  }}
                >
                  只打此码
                </UiCellLink>
              ),
            },
          ]}
        />
      </div>
    </UiModal>
  );
}

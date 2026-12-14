import { useEffect, useMemo, useRef, useState } from 'react';
import { createLabelApiClient, type LabelPrintBatchResult } from '../../../app/runtime/labels/api.ts';
import { LabelPrintModal } from '../../../app/runtime/labels/label-print-modal.tsx';
import { ensureLabelPrintingStyles } from '../../../app/runtime/labels/styles.ts';
import { UiAlertBar, UiButton, UiCellLink, UiDetailTable, UiFilterInput, UiModal } from '../../ui/index.ts';

export interface V2LabelLineInput {
  readonly skuId: string;
  readonly productCode: string;
  readonly productName: string;
  readonly colorName: string;
  readonly fitName: string;
  readonly sizeName: string;
  readonly quantity: string;
}

interface MergedLabelRow {
  readonly skuId: string;
  readonly productCode: string;
  readonly productName: string;
  readonly colorName: string;
  readonly fitName: string;
  readonly sizeName: string;
  readonly quantity: number;
  readonly rawQtyText: string;
}

export function mergeV2LabelLines(lines: readonly V2LabelLineInput[]): { readonly rows: readonly MergedLabelRow[]; readonly overLimit: boolean } {
  const bySku = new Map<string, Omit<MergedLabelRow, 'quantity' | 'rawQtyText'> & { sum: bigint }>();
  let overLimit = false;
  for (const ln of lines) {
    const s = ln.quantity.trim().replace(/^-/, '');
    if (!s || s === '0') continue;
    if (!/^[0-9]+$/.test(s)) { overLimit = true; continue; }
    const q = BigInt(s);
    const nextSum = (bySku.get(ln.skuId)?.sum ?? 0n) + q;
    if (nextSum > 1_000_000n) overLimit = true;
    bySku.set(ln.skuId, {
      skuId: ln.skuId,
      productCode: ln.productCode,
      productName: ln.productName,
      colorName: ln.colorName,
      fitName: ln.fitName,
      sizeName: ln.sizeName,
      sum: nextSum,
    });
  }
  return {
    rows: [...bySku.values()].map(x => ({
      skuId: x.skuId,
      productCode: x.productCode,
      productName: x.productName,
      colorName: x.colorName,
      fitName: x.fitName,
      sizeName: x.sizeName,
      quantity: x.sum <= 1_000_000n ? Number(x.sum) : 0,
      rawQtyText: x.sum.toString(),
    })),
    overLimit,
  };
}

export interface LabelModalRequest {
  readonly kind: 'whole' | 'row';
  readonly title: string;
  readonly sessionScope?: string;
  readonly lines: readonly V2LabelLineInput[];
}

export function TransferLabelModalHostV2(p: {
  request: LabelModalRequest | null;
  onClose: () => void;
}) {
  const api = useMemo(() => createLabelApiClient(), []);
  const { rows: mergedRows, overLimit } = useMemo(
    () => (p.request ? mergeV2LabelLines(p.request.lines) : { rows: [], overLimit: false }),
    [p.request],
  );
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
    ensureLabelPrintingStyles();
    setError(null);
    if (p.request.kind === 'row') {
      const init: Record<string, string> = {};
      for (const r of mergedRows) init[r.skuId] = r.rawQtyText;
      setQtys(init);
      return;
    }
    // Whole-document print: resolve directly into hardware LabelPrintModal
    if (overLimit || mergedRows.length === 0) {
      setError(overLimit ? '单据存在无效或超过 1,000,000 的明细数量，请改用单行选码打印。' : '当前单据暂无可打印吊牌的商品明细。');
      return;
    }
    const req = p.request;
    const ctrl = new AbortController();
    setResolving(true);
    const items = mergedRows.map(r => ({ skuId: r.skuId, quantity: Math.max(1, Math.round(r.quantity)) }));
    void api.resolvePrintBatch({ labelKind: 'PRICE_TAG', items }, ctrl.signal)
      .then(res => {
        if (ctrl.signal.aborted) return;
        setBatch({ res, items, title: req.title, ...(req.sessionScope ? { sessionScope: req.sessionScope } : {}) });
      })
      .catch(err => {
        if (!ctrl.signal.aborted) setError(err instanceof Error ? err.message : '加载吊牌打印数据失败');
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

  const isValidQty = (raw: string) => {
    const t = raw.trim();
    return t === '' || (/^[0-9]+$/.test(t) && Number(t) <= 1_000_000);
  };

  const resolveItems = async (items: readonly { skuId: string; quantity: number }[]) => {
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
    try {
      const res = await api.resolvePrintBatch({ labelKind: 'PRICE_TAG', items }, ctrl.signal);
      if (ctrl.signal.aborted) return;
      setBatch({ res, items, title: req.title, ...(req.sessionScope ? { sessionScope: req.sessionScope } : {}) });
    } catch (err) {
      if (!ctrl.signal.aborted) setError(err instanceof Error ? err.message : '加载吊牌打印数据失败');
    } finally {
      if (resolveCtrlRef.current === ctrl) resolveCtrlRef.current = null;
      if (!ctrl.signal.aborted) setResolving(false);
    }
  };

  if (!p.request) return null;

  if (batch) {
    return (
      <LabelPrintModal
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
    return (
      <UiModal
        visible
        title={p.request.title}
        width={460}
        onCancel={() => { if (!resolving) p.onClose(); }}
        footer={<UiButton disabled={resolving} onClick={p.onClose}>关闭</UiButton>}
      >
        {resolving ? (
          <div className="nj-muted" style={{ padding: '16px 0' }}>正在准备整单吊牌打印数据…</div>
        ) : error ? (
          <UiAlertBar tone="danger" label="打印提示">{error}</UiAlertBar>
        ) : null}
      </UiModal>
    );
  }

  const hasInvalid = mergedRows.some(r => !isValidQty(qtys[r.skuId] ?? ''));

  return (
    <UiModal
      visible
      title={`打印吊牌 · ${p.request.title}`}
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
              void resolveItems(items);
            }}
          >
            {resolving ? '准备中…' : '预览并打印选中尺码'}
          </UiButton>
        </>
      }
    >
      <div className="td-modal-stack">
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
                    if (!isValidQty(raw) || (raw !== '' && Number(raw) <= 0)) {
                      setError('打印张数必须为 1 ~ 1,000,000 之间的正整数。');
                      return;
                    }
                    void resolveItems([{ skuId: r.skuId, quantity: raw === '' ? 1 : Number(raw) }]);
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

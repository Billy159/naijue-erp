import { useEffect, useRef, useState } from 'react';
import { Button, Popover } from '@arco-design/web-react';
import type { TransferDetailDto } from '../../../transfers/contracts.ts';
import { HttpQueryError } from '../../../transport/http-query.ts';
import { UiButton, UiCategorySummary } from '../../ui/index.ts';
import type { NormalTransferRow, V2TransferSession } from './session.ts';

type TransferCategorySummary = TransferDetailDto['categorySummary'];

function formatCategoryValue(raw: string): string {
  return raw.startsWith('-') ? raw.slice(1) : raw;
}

export function TransferListCategoryCell(p: {
  row: NormalTransferRow;
  session: V2TransferSession;
  denied: (error: HttpQueryError) => void;
}) {
  const summary = p.row.categorySummary;
  const [open, setOpen] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(false);
  const [staleNotice, setStaleNotice] = useState('');
  const [extraItems, setExtraItems] = useState<readonly { id: string; label: string; value: string }[] | null>(null);
  const fetchCtrlRef = useRef<AbortController | null>(null);

  useEffect(() => () => {
    fetchCtrlRef.current?.abort();
    fetchCtrlRef.current = null;
  }, []);

  if (p.row.dataset === 'HISTORY' || !summary || summary.basis === 'UNKNOWN') {
    return <span className="nj-muted">历史未记录分类</span>;
  }
  if (summary.items.length === 0) {
    return <span className="nj-muted">无商品明细</span>;
  }

  const visible = summary.items.slice(0, 3);
  const categoryCount = Number(summary.categoryCount ?? 0);
  const hiddenCount = summary.hasMore ? Math.max(1, categoryCount - visible.length) : 0;

  const loadMore = async () => {
    if (!p.session.scope.active) return;
    fetchCtrlRef.current?.abort();
    const ctrl = new AbortController();
    fetchCtrlRef.current = ctrl;
    const signal = AbortSignal.any([p.session.scope.signal, ctrl.signal]);
    setLoading(true);
    setError(false);
    setStaleNotice('');
    try {
      const res = await p.session.readCategories({
        parameters: { transferId: p.row.documentId },
        signal,
        identity: p.session.scope.identity,
        routeInstanceId: p.session.scope.routeInstanceId,
        entityId: p.row.documentId,
      });
      if (signal.aborted) return;
      const latest = res.summary;
      const latestItems = latest?.items ?? [];
      const versionChanged = res.effectiveVersion !== undefined && res.effectiveVersion !== null && res.effectiveVersion !== p.row.version;
      const countChanged = latest?.categoryCount !== undefined && latest.categoryCount !== null && Number(latest.categoryCount) !== categoryCount;
      const firstThreeChanged = visible.some((v, idx) => {
        const cur = latestItems[idx];
        return !cur || cur.categoryId !== v.categoryId || cur.value !== v.value;
      });
      if (versionChanged || countChanged || firstThreeChanged) {
        setStaleNotice('单据分类已变化，请刷新列表。');
      }
      const firstIds = new Set(visible.map(i => i.categoryId));
      const items = latestItems
        .filter(item => !firstIds.has(item.categoryId))
        .map((item, idx) => ({
          id: item.categoryId ?? `extra-${idx}`,
          label: item.categoryName ?? '待确认分类',
          value: formatCategoryValue(item.value),
        }));
      setExtraItems(items);
    } catch (err) {
      if (ctrl.signal.aborted) return;
      if (err instanceof HttpQueryError && ['unauthenticated', 'forbidden'].includes(err.kind)) {
        p.denied(err);
        return;
      }
      setError(true);
    } finally {
      if (fetchCtrlRef.current === ctrl) {
        fetchCtrlRef.current = null;
        setLoading(false);
      }
    }
  };

  return (
    <div className="nj-theme nj-categories" onClick={e => e.stopPropagation()}>
      {visible.map((item, idx) => (
        <span key={item.categoryId ?? idx} className="nj-category-pill">
          {item.categoryName ?? '待确认分类'} {formatCategoryValue(item.value)}
        </span>
      ))}
      {hiddenCount > 0 && p.row.dataset === 'LIVE' ? (
        <Popover
          trigger="click"
          position="bottom"
          popupVisible={open}
          className="nj-theme nj-popup"
          onVisibleChange={next => {
            setOpen(next);
            if (!next) {
              fetchCtrlRef.current?.abort();
              fetchCtrlRef.current = null;
              setLoading(false);
              return;
            }
            if (extraItems === null && !loading) void loadMore();
          }}
          content={
            <div className="nj-category-popover" onClick={e => e.stopPropagation()}>
              {staleNotice ? <div style={{ color: '#d45b00', fontSize: 12 }}>{staleNotice}</div> : null}
              {loading ? (
                <div className="nj-muted">正在读取商品分类…</div>
              ) : error ? (
                <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                  <span className="nj-muted">读取失败</span>
                  <UiButton type="text" onClick={() => void loadMore()}>重试</UiButton>
                </div>
              ) : extraItems && extraItems.length > 0 ? (
                extraItems.map(it => (
                  <div key={it.id}>
                    <span>{it.label}</span>
                    <strong>{it.value}</strong>
                  </div>
                ))
              ) : (
                <div className="nj-muted">暂无更多分类</div>
              )}
            </div>
          }
        >
          <Button type="text" className="nj-category-more">+{hiddenCount} 更多</Button>
        </Popover>
      ) : null}
    </div>
  );
}

export function TransferDetailCategoryFooter(p: { summary: TransferCategorySummary | undefined }) {
  const s = p.summary;
  if (!s || s.basis === 'UNKNOWN' || s.items.length === 0) return null;
  const items = s.items.map(item => ({
    label: item.categoryName ?? '待确认分类',
    count: Number(formatCategoryValue(item.value)) || 0,
  }));
  return <UiCategorySummary items={items} unit={s.metric === 'PRODUCT_COUNT' ? '款' : '件'} visibleLimit={8} collapsedVisible={6} />;
}

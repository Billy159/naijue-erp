import { useState } from 'react';
import { Popover } from '@arco-design/web-react';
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
  const [extraItems, setExtraItems] = useState<readonly { id: string; label: string; value: string }[] | null>(null);

  if (p.row.dataset === 'HISTORY' || !summary) {
    return <span className="nj-muted">历史未记录分类</span>;
  }
  if (summary.basis === 'UNKNOWN' || summary.items.length === 0) {
    return <span className="nj-muted">无商品明细</span>;
  }

  const visible = summary.items.slice(0, 3);
  const categoryCount = Number(summary.categoryCount ?? 0);
  const hiddenCount = summary.hasMore ? Math.max(1, categoryCount - visible.length) : 0;

  const loadMore = async () => {
    if (!p.session.scope.active) return;
    setLoading(true);
    setError(false);
    try {
      const res = await p.session.readCategories({
        parameters: { transferId: p.row.documentId },
        signal: p.session.scope.signal,
        identity: p.session.scope.identity,
        routeInstanceId: p.session.scope.routeInstanceId,
        entityId: p.row.documentId,
      });
      if (!p.session.scope.active) return;
      const firstIds = new Set(visible.map(i => i.categoryId));
      const items = (res.summary?.items ?? [])
        .filter(item => !firstIds.has(item.categoryId))
        .map((item, idx) => ({
          id: item.categoryId ?? `extra-${idx}`,
          label: item.categoryName ?? '待确认分类',
          value: formatCategoryValue(item.value),
        }));
      setExtraItems(items);
    } catch (err) {
      if (err instanceof HttpQueryError && ['unauthenticated', 'forbidden'].includes(err.kind)) {
        p.denied(err);
        return;
      }
      setError(true);
    } finally {
      setLoading(false);
    }
  };

  return (
    <span className="nj-category-list" onClick={e => e.stopPropagation()}>
      {visible.map((item, idx) => (
        <span key={item.categoryId ?? idx} className="nj-category-tag">
          {item.categoryName ?? '待确认分类'} {formatCategoryValue(item.value)}
        </span>
      ))}
      {hiddenCount > 0 && p.row.dataset === 'LIVE' ? (
        <Popover
          trigger="click"
          position="bottom"
          popupVisible={open}
          className="nj-theme nj-popup nj-category-popover"
          onVisibleChange={next => {
            setOpen(next);
            if (next && extraItems === null && !loading) void loadMore();
          }}
          content={
            <div className="nj-v2-popover-tags" onClick={e => e.stopPropagation()}>
              <div className="nj-v2-popover-tags__head">其余商品分类（{hiddenCount} 类）</div>
              {loading ? (
                <span className="nj-muted">正在读取商品分类…</span>
              ) : error ? (
                <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                  <span className="nj-muted">读取失败</span>
                  <UiButton type="text" onClick={() => void loadMore()}>重试</UiButton>
                </div>
              ) : extraItems && extraItems.length > 0 ? (
                <div className="nj-v2-popover-tags__grid">
                  {extraItems.map(it => (
                    <span key={it.id} className="nj-category-tag">{it.label} {it.value}</span>
                  ))}
                </div>
              ) : (
                <span className="nj-muted">暂无更多分类</span>
              )}
            </div>
          }
        >
          <button type="button" className="nj-category-more">+{hiddenCount} 更多</button>
        </Popover>
      ) : null}
    </span>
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

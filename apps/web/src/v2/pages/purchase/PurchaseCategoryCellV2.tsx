import { useState } from 'react';
import { Button, Popover } from '@arco-design/web-react';
import type { PurchaseCategorySummaryDto } from '../../../purchases/contracts.ts';
import { UiCategorySummary } from '../../ui/index.ts';
const absVal = (raw: string) => (raw.startsWith('-') ? raw.slice(1) : raw);
export function PurchaseListCategoryCellV2({ summary }: { summary: PurchaseCategorySummaryDto | undefined }) {
  const [open, setOpen] = useState(false);
  if (!summary) return <span className="nj-muted">—</span>;
  if (summary.basis === 'UNKNOWN') return <span className="nj-muted">历史未记录分类</span>;
  if (summary.items.length === 0) return <span className="nj-muted">无商品明细</span>;
  const visible = summary.items.slice(0, 3), extra = summary.items.slice(3);
  return (
    <div className="nj-theme nj-categories" onClick={e => e.stopPropagation()}>
      {visible.map((it, idx) => <span key={it.categoryId ?? idx} className="nj-category-pill">{it.categoryName ?? '待确认分类'} {absVal(it.value)}</span>)}
      {extra.length > 0 ? (
        <Popover
          trigger="click" position="bottom" popupVisible={open} className="nj-theme nj-popup" onVisibleChange={setOpen}
          content={<div className="nj-category-popover" onClick={e => e.stopPropagation()}>{extra.map((it, i) => <div key={it.categoryId ?? `e-${i}`}><span>{it.categoryName ?? '待确认分类'}</span><strong>{absVal(it.value)}</strong></div>)}</div>}
        >
          <Button type="text" className="nj-category-more">+{extra.length} 更多</Button>
        </Popover>
      ) : null}
    </div>
  );
}
export function PurchaseDetailCategoryFooterV2({ summary }: { summary: PurchaseCategorySummaryDto | undefined }) {
  if (!summary) return null;
  if (summary.basis === 'UNKNOWN') return <span className="nj-muted" style={{ fontSize: 12 }}>历史未记录分类</span>;
  if (summary.items.length === 0) return null;
  const items = summary.items.map(it => ({ label: it.categoryName ?? '待确认分类', count: Number(absVal(it.value)) || 0 }));
  return <UiCategorySummary items={items} unit={summary.metric === 'PRODUCT_COUNT' ? '款' : '件'} visibleLimit={6} collapsedVisible={4} />;
}

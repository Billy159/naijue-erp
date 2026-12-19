import React from 'react';
import { Button, Pagination, Popover, Select, Tag } from '@arco-design/web-react';
import type { UiButtonProps } from './controls.tsx';
import { popupAlign } from './tokens.ts';

const cx = (...classes: (string | false | undefined)[]) => classes.filter(Boolean).join(' ');

export type UiListPageProps = React.HTMLAttributes<HTMLElement>;

export function UiListPage({ className, ...props }: UiListPageProps) {
  return <main {...props} className={cx('nj-theme', 'nj-list-page', className)} />;
}

export interface UiPageHeaderProps {
  title: React.ReactNode;
  actions?: React.ReactNode;
  className?: string;
  actionsClassName?: string;
}

export function UiPageHeader({ title, actions, className, actionsClassName }: UiPageHeaderProps) {
  return (
    <header className={cx('nj-theme', 'nj-page-header', className)}>
      <h1>{title}</h1>
      {actions != null && <div className={cx('nj-header-actions', actionsClassName)}>{actions}</div>}
    </header>
  );
}

export type UiFilterRegionProps = React.HTMLAttributes<HTMLElement>;

export function UiFilterRegion({ className, ...props }: UiFilterRegionProps) {
  return <section {...props} className={cx('nj-theme', 'nj-filter-region', className)} />;
}

export interface UiBatchBarProps {
  label: React.ReactNode;
  children?: React.ReactNode;
  actions?: React.ReactNode;
  tone?: 'primary' | 'success';
  className?: string;
}

/** The caller supplies the summary, permissions and actions for its selection scope. */
export function UiBatchBar({ label, children, actions, tone = 'primary', className }: UiBatchBarProps) {
  return (
    <div className={cx('nj-theme', 'nj-batch-bar', `nj-batch-${tone}`, className)}>
      <div className="nj-batch-info">
        <Tag>{label}</Tag>
        <span role="status" aria-atomic="true">{children}</span>
      </div>
      {actions != null && <div className="nj-batch-actions">{actions}</div>}
    </div>
  );
}

export type UiCellLinkProps = Omit<UiButtonProps, 'type'> & {
  variant?: 'number' | 'action';
};

export function UiCellLink({ className, variant = 'action', ...props }: UiCellLinkProps) {
  return <Button {...(props as any)} type="text" className={cx('nj-theme', 'nj-cell-link', `nj-cell-${variant}`, className)} />;
}

export interface UiStatusTagProps {
  tone: 'success' | 'warning' | 'neutral' | 'info' | 'danger' | 'accent';
  label: React.ReactNode;
  className?: string;
}

export function UiStatusTag({ tone, label, className }: UiStatusTagProps) {
  return (
    <span className={cx('nj-theme', 'nj-status-tag', `nj-status-${tone}`, className)}>
      <i aria-hidden="true" />{label}
    </span>
  );
}

export interface UiCategoryItem {
  key?: React.Key;
  label: string;
  count: number;
}

export interface UiCategorySummaryProps {
  items: readonly UiCategoryItem[];
  visibleLimit?: number;
  collapsedVisible?: number;
  unit?: string;
  className?: string;
  classNames?: { item?: string; more?: string; popup?: string; popupContent?: string };
  renderMoreLabel?: (hiddenCount: number) => React.ReactNode;
}

export function UiCategorySummary({
  items, visibleLimit = 3, collapsedVisible = 2, unit = '', className, classNames, renderMoreLabel,
}: UiCategorySummaryProps) {
  const visible = items.length > visibleLimit ? items.slice(0, Math.max(0, collapsedVisible)) : items;
  const hiddenCount = items.length - visible.length;
  return (
    <div className={cx('nj-theme', 'nj-categories', className)}>
      {visible.map(item => (
        <span className={cx('nj-category-pill', classNames?.item)} key={item.key ?? item.label}>
          {item.label} {item.count}
        </span>
      ))}
      {hiddenCount > 0 && (
        <Popover
          trigger="click"
          position="bottom"
          className={cx('nj-popup', classNames?.popup)}
          content={
            <div className={cx('nj-category-popover', classNames?.popupContent)}>
              {items.map(item => (
                <div key={item.key ?? item.label}>
                  <span>{item.label}</span>
                  <strong>{item.count}{unit && ` ${unit}`}</strong>
                </div>
              ))}
            </div>
          }
        >
          <Button type="text" className={cx('nj-category-more', classNames?.more)}>
            {renderMoreLabel ? renderMoreLabel(hiddenCount) : `+${hiddenCount} 更多`}
          </Button>
        </Popover>
      )}
    </div>
  );
}

export interface UiSortHeadingProps {
  label: string;
  direction?: 'ascending' | 'descending';
  onClick: () => void;
  className?: string;
  arrowsClassName?: string;
}

export function UiSortHeading({ label, direction, onClick, className, arrowsClassName }: UiSortHeadingProps) {
  return (
    <button
      type="button"
      className={cx('nj-theme', 'nj-sort-heading', !!direction && 'is-sorted', className)}
      aria-label={`按${label}排序`}
      onClick={onClick}
    >
      <span>{label}</span>
      <span className={cx('nj-sort-arrows', arrowsClassName)} aria-hidden="true">
        <svg width="7" height="4.5" viewBox="0 0 8 5">
          <path d="M4 0 8 5H0Z" fill={direction === 'ascending' ? 'currentColor' : 'var(--nj-color-text-disabled)'} />
        </svg>
        <svg width="7" height="4.5" viewBox="0 0 8 5">
          <path d="M0 0H8L4 5Z" fill={direction === 'descending' ? 'currentColor' : 'var(--nj-color-text-disabled)'} />
        </svg>
      </span>
    </button>
  );
}

export interface UiDataColumn<Row> {
  key: React.Key;
  header: React.ReactNode;
  render: (row: Row) => React.ReactNode;
  className?: string;
  headerClassName?: string;
  headerAriaSort?: React.AriaAttributes['aria-sort'];
  cellTitle?: (row: Row) => string | undefined;
}

export interface UiDataTableProps<Row> {
  rows: readonly Row[];
  columns: readonly UiDataColumn<Row>[];
  rowKey: (row: Row) => React.Key;
  loading?: boolean;
  empty?: React.ReactNode;
  ariaLabel?: string;
  scrollRef?: React.Ref<HTMLDivElement>;
  className?: string;
  tableClassName?: string;
  rowClassName?: (row: Row) => string | undefined;
  isRowSelected?: (row: Row) => boolean;
  isRowInteractive?: (row: Row) => boolean;
  onRowClick?: (row: Row, event: React.MouseEvent<HTMLTableRowElement>) => void;
  selectionTone?: 'primary' | 'success';
}

const INTERACTIVE_CELL = [
  'button', 'a', 'input', 'label', 'select', 'textarea', 'summary', '[contenteditable]',
  '[role="checkbox"]', '[role="button"]', '[role="link"]', '[role="combobox"]', '[role="switch"]',
].join(',');

/** Native column sizing. The caller owns paging, sorting and selection. */
export function UiDataTable<Row>({
  rows, columns, rowKey, loading, empty, ariaLabel = '数据列表', scrollRef, className, tableClassName,
  rowClassName, isRowSelected, isRowInteractive, onRowClick, selectionTone = 'primary',
}: UiDataTableProps<Row>) {
  function renderRow(row: Row) {
    const clickable = !!onRowClick && (isRowInteractive?.(row) ?? true);
    function handleClick(event: React.MouseEvent<HTMLTableRowElement>) {
      const target = event.target as Element;
      // Popovers rendered through React portals still bubble to their owning row.
      if (event.defaultPrevented || !event.currentTarget.contains(target) || target.closest(INTERACTIVE_CELL)) return;
      onRowClick?.(row, event);
    }
    return (
      <tr
        key={rowKey(row)}
        className={cx(clickable && 'nj-row-interactive', !!isRowSelected?.(row) && 'nj-row-selected', rowClassName?.(row))}
        onClick={clickable ? handleClick : undefined}
      >
        {columns.map(column => (
          <td key={column.key} className={column.className} title={column.cellTitle?.(row)}>{column.render(row)}</td>
        ))}
      </tr>
    );
  }

  return (
    <div
      ref={scrollRef}
      className={cx('nj-theme', 'nj-table-surface', `nj-selection-${selectionTone}`, className)}
      role="region"
      aria-label={ariaLabel}
      aria-busy={!!loading}
      tabIndex={0}
    >
      {loading || rows.length ? (
        <table className={cx('nj-native-table', tableClassName)}>
          <thead>
            <tr>
              {columns.map(column => (
                <th key={column.key} scope="col" className={column.headerClassName} aria-sort={column.headerAriaSort}>
                  {column.header}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>{loading ? Array.from({ length: 12 }, (_, i) =>
            <tr key={i} aria-hidden="true">{columns.map((c,j) =>
              <td key={c.key} className={c.className}><span className="nj-skeleton" style={{ width: (48 + (j*13 + i*7)%39) + '%' }} /></td>
            )}</tr>) : rows.map(renderRow)}</tbody>
        </table>
      ) : empty}
    </div>
  );
}

export interface UiEmptyProps {
  message: React.ReactNode;
  actions?: React.ReactNode;
  className?: string;
}

export function UiEmpty({ message, actions, className }: UiEmptyProps) {
  return (
    <div className={cx('nj-theme', 'nj-empty', className)}>
      <svg width="52" height="44" viewBox="0 0 52 44" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinejoin="round" aria-hidden="true">
        <rect x="12" y="4" width="28" height="30" rx="3" fill="var(--nj-color-surface)" />
        <path d="M18 12h16m-16 6h10" strokeLinecap="round" />
        <path d="M5 25h13l3 5h10l3-5h13v12a3 3 0 0 1-3 3H8a3 3 0 0 1-3-3Z" fill="var(--nj-color-fill)" />
        <path d="M5 25l7-10m28 0 7 10"/>
      </svg>
      <p role="status">{message}</p>{actions}
    </div>
  );
}

export interface UiPaginationProps {
  total: number;
  totalPages?: number;
  current: number;
  pageSize: number;
  onPageChange: (page: number) => void;
  onPageSizeChange: (pageSize: number) => void;
  pageSizes?: readonly number[];
  unit?: string;
  pageSizeAriaLabel?: string;
  totalLabel?: React.ReactNode;
  summary?: React.ReactNode;
  pageSummary?: React.ReactNode;
  className?: string;
  classNames?: { left?: string; right?: string; summary?: string; pageSummary?: string; popup?: string };
}

const DEFAULT_SIZES = [20, 50, 100, 200];
const positiveInteger = (value: number) => Number.isSafeInteger(value) && value > 0;

// Arco page items already handle Enter. Add Space without dispatching a second Enter click.
function handlePagerKey(event: React.KeyboardEvent<HTMLElement>) {
  const target = event.target as HTMLElement;
  if (event.key !== ' ' || !target.classList.contains('arco-pagination-item')) return;
  event.preventDefault();
  if (!event.repeat) target.click();
}

/** Controlled pagination. Page size changes and result-set changes are separate actions. */
export function UiPagination({
  total, totalPages, current, pageSize, onPageChange, onPageSizeChange, pageSizes = DEFAULT_SIZES,
  unit = '条', pageSizeAriaLabel = '每页条数', totalLabel, summary, pageSummary, className, classNames,
}: UiPaginationProps) {
  const count = positiveInteger(total) ? total : 0;
  const sizes = new Set(pageSizes.filter(positiveInteger));
  const size = positiveInteger(pageSize) ? pageSize : (sizes.values().next().value ?? DEFAULT_SIZES[0]!);
  sizes.add(size);
  const pages = totalPages !== undefined && positiveInteger(totalPages) ? totalPages : Math.ceil(count / size);
  const pagerTotal = totalPages !== undefined && positiveInteger(totalPages) ? pages * size : count;
  const rawCurrent = positiveInteger(current) ? current : 1;
  const page = Math.min(rawCurrent, Math.max(1, pages));

  return (
    <footer className={cx('nj-theme', 'nj-pagination-footer', className)}>
      <div className={cx('nj-pagination-left', classNames?.left)}>
        {sizes.size > 1 ? (
          <Select
            aria-label={pageSizeAriaLabel}
            size="small"
            value={size}
            triggerProps={{
              className: cx('nj-popup', 'nj-page-size-popup', classNames?.popup),
              position: 'tl', popupAlign, autoAlignPopupWidth: true, duration: 0,
            }}
            onChange={next => { if (next !== size) onPageSizeChange(next); }}
            options={Array.from(sizes, value => ({ value, label: `${value}${unit}/页` }))}
          />
        ) : (
          <span className="nj-page-size-fixed" aria-label={pageSizeAriaLabel}>{size}{unit}/页</span>
        )}
        <span>{totalLabel ?? `共 ${count} ${unit}`}</span>
      </div>
      <div className={cx('nj-pagination-right', classNames?.right)}>
        {summary != null && <span className={cx('nj-pagination-summary', classNames?.summary)}>{summary}</span>}
        {pages > 0 && <nav aria-label="分页" className="nj-pager" data-many={pages > 4} onKeyDown={handlePagerKey}>
          <Pagination
            current={page}
            pageSize={size}
            total={pagerTotal}
            onChange={next => { if (next >= 1 && next <= pages && next !== rawCurrent) onPageChange(next); }}
            size="small"
            icons={{ prev: '上一页', next: '下一页' }}
          />
        </nav>}
        {(pages > 0 || pageSummary != null) && <span aria-live="polite" className={cx('nj-page-summary', classNames?.pageSummary)}>
          {pageSummary ?? `第 ${page} / ${pages} 页`}
        </span>}
      </div>
    </footer>
  );
}

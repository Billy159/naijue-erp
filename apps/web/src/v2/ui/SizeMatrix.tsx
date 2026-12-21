import React, { useEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import { Trigger } from '@arco-design/web-react';
import { UiButton } from './controls.tsx';
import {
  computeMatrixMinWidth,
  formatMatrixSubtotal,
  isTransientNegativeInput,
  isValidMatrixQty,
  partitionExtraColumns,
} from './size-matrix-math.ts';
import { popupAlign } from './tokens.ts';

export {
  computeMatrixMinWidth,
  formatMatrixSubtotal,
  isTransientNegativeInput,
  isValidMatrixQty,
  MAX_SIGNED_BIGINT,
  MIN_REVERSIBLE_BIGINT,
  partitionExtraColumns,
  sumMatrixRow,
} from './size-matrix-math.ts';

export interface UiSizeMatrixSize {
  id: string;
  name: string;
}

export interface UiSizeMatrixCellMeta {
  readonly hint?: string;
  readonly hintTone?: 'default' | 'transfer' | 'danger';
  readonly cellTone?: 'transfer' | 'danger';
  readonly warning?: boolean;
}

export interface UiSizeMatrixRow {
  key: string;
  productId: string;
  productCode: string;
  productName: string;
  color: string;
  fit: string;
  quantities: Record<string, string>;
  quantityDisplay?: Readonly<Record<string, string>>;
  sizeMeta?: Readonly<Record<string, UiSizeMatrixCellMeta>>;
  availableSizeIds?: readonly string[];
  replacementNotice?: string;
  hideView?: boolean;
}

export interface UiSizeMatrixSection {
  sizeGroupId: string;
  sizeGroupName: string;
  sizes: readonly UiSizeMatrixSize[];
  rows: readonly UiSizeMatrixRow[];
}

export interface UiSizeMatrixEntryRow {
  sizeGroupId: string;
  sizes: readonly UiSizeMatrixSize[];
  productNode: ReactNode;
  hintText?: string;
}

export interface UiSizeMatrixRowError {
  color?: string;
  fit?: string;
  qty?: string;
  /** Per-extra-column error messages keyed by UiSizeMatrixExtraColumn.key */
  extra?: Readonly<Record<string, string>>;
}

export interface UiSizeMatrixCellHint {
  readonly text: string;
  readonly tone: 'warning' | 'danger';
  readonly title?: string;
}

export interface UiSizeMatrixExtraColumn {
  readonly key: string;
  readonly title: ReactNode;
  readonly width?: number | string;
  readonly align?: 'left' | 'center' | 'right';
  readonly placement?: 'before-subtotal' | 'after-subtotal';
  readonly className?: string;
  readonly render: (
    row: UiSizeMatrixRow,
    ctx: { readonly editable: boolean; readonly disabled: boolean; readonly error?: string },
  ) => ReactNode;
  readonly renderEntry?: () => ReactNode;
}

export interface UiSizeMatrixProps {
  sections: readonly UiSizeMatrixSection[];
  editable?: boolean;
  disabled?: boolean;
  /** Allow signed non-zero negative integers in size cells (e.g. sales returns/exchanges). Defaults to false. */
  allowNegative?: boolean;
  /** Optional custom columns inserted beside the subtotal column (e.g. unit price, line amount, direction tag). */
  extraColumns?: readonly UiSizeMatrixExtraColumn[];
  pageSize?: number;
  emptyText?: string;
  autoFocusRowKey?: string;
  activeRowKey?: string;
  rowErrors?: Record<string, UiSizeMatrixRowError>;
  cellHints?: Readonly<Record<string, Readonly<Record<string, UiSizeMatrixCellHint>>>>;
  entryError?: string;
  onQuantityChange?: (rowKey: string, sizeId: string, value: string) => void;
  renderProductCell?: (row: UiSizeMatrixRow) => ReactNode;
  renderProductExtra?: (row: UiSizeMatrixRow) => ReactNode;
  renderColorCell?: (row: UiSizeMatrixRow) => ReactNode;
  renderFitCell?: (row: UiSizeMatrixRow) => ReactNode;
  onReplaceSpec?: (row: UiSizeMatrixRow, kind: 'color' | 'fit') => void;
  onViewProduct?: (row: UiSizeMatrixRow) => void;
  renderViewPopover?: (row: UiSizeMatrixRow) => ReactNode;
  renderExpandedRow?: (row: UiSizeMatrixRow) => ReactNode;
  onPrintRowLabel?: (row: UiSizeMatrixRow) => void;
  renderRowLabelAction?: (row: UiSizeMatrixRow) => ReactNode;
  printRowLabelText?: string;
  printRowDisabled?: (row: UiSizeMatrixRow) => string | false;
  onDeleteRow?: (row: UiSizeMatrixRow) => void;
  onEnterAfterLastQty?: () => void;
  entryRow?: UiSizeMatrixEntryRow;
  className?: string;
}

function extraColStyle(width?: number | string): CSSProperties {
  if (width === undefined) return { width: '88px' };
  return { width: typeof width === 'number' ? `${width}px` : width };
}

function extraAlignClass(align: 'left' | 'center' | 'right' = 'right'): string {
  return `nj-mx-extra-align--${align}`;
}

export function UiSizeMatrix({
  sections,
  editable = false,
  disabled = false,
  allowNegative = false,
  extraColumns,
  pageSize = 60,
  emptyText = '暂无商品明细，请在下方录入行选择商品或点击右上角扫码录入。',
  autoFocusRowKey,
  activeRowKey,
  rowErrors,
  cellHints,
  entryError,
  onQuantityChange,
  renderProductCell,
  renderProductExtra,
  renderColorCell,
  renderFitCell,
  onReplaceSpec,
  onViewProduct,
  renderViewPopover,
  renderExpandedRow,
  onPrintRowLabel,
  renderRowLabelAction,
  printRowLabelText = '吊牌',
  printRowDisabled,
  onDeleteRow,
  onEnterAfterLastQty,
  entryRow,
  className = '',
}: UiSizeMatrixProps) {
  const rootRef = useRef<HTMLDivElement>(null);
  const [page, setPage] = useState(1);
  const [expandedKey, setExpandedKey] = useState<string | null>(null);
  const [focusedQtyKey, setFocusedQtyKey] = useState<string | null>(null);

  useEffect(() => {
    if (!autoFocusRowKey || !editable) return;
    requestAnimationFrame(() => {
      const rowEl = rootRef.current?.querySelector<HTMLTableRowElement>(
        `tr[data-nj-mx-row="${CSS.escape(autoFocusRowKey)}"]`,
      );
      if (!rowEl) return;
      const missingSpec = rowEl.querySelector<HTMLElement>(
        '[data-nj-spec-empty="true"] .arco-select-view, [data-nj-spec-empty="true"] input',
      );
      if (missingSpec) {
        missingSpec.focus();
        return;
      }
      const target = rowEl.querySelector<HTMLInputElement>(
        'input[data-nj-mx-qty="true"]:not([disabled])',
      );
      if (target) {
        target.focus();
        target.select();
      }
    });
  }, [autoFocusRowKey, editable]);

  const flatKeys = useMemo(
    () => sections.flatMap(sec => sec.rows.map(r => r.key)),
    [sections],
  );
  const needsPagination = !editable && flatKeys.length > pageSize;
  const totalPages = Math.max(1, Math.ceil(flatKeys.length / pageSize));
  const safePage = Math.min(page, totalPages);
  const visibleKeys = useMemo(() => {
    if (!needsPagination) return null;
    return new Set(flatKeys.slice((safePage - 1) * pageSize, safePage * pageSize));
  }, [needsPagination, flatKeys, safePage, pageSize]);

  const maxCols = useMemo(
    () => Math.max(
      0,
      ...sections.map(s => s.sizes.length),
      entryRow ? entryRow.sizes.length : 0,
    ),
    [sections, entryRow],
  );

  const MATRIX_FOCUSABLE_SELECTOR =
    'input[data-nj-mx-qty="true"]:not([disabled]), .nj-mx-extra-td input:not([disabled]):not([type="hidden"]), .nj-mx-extra-td select:not([disabled]), .nj-mx-extra-td [data-nj-mx-focusable="true"]:not([disabled])';

  function handleCellKeyDown(event: React.KeyboardEvent<HTMLElement>) {
    if (event.defaultPrevented || event.nativeEvent.isComposing || event.keyCode === 229) return;
    if (event.key !== 'Enter' && event.key !== 'Tab') return;
    const target = event.target instanceof HTMLElement ? event.target : null;
    if (!target) return;
    const controls = Array.from(rootRef.current?.querySelectorAll<HTMLElement>(MATRIX_FOCUSABLE_SELECTOR) ?? []);
    const idx = controls.indexOf(target);
    if (idx < 0) return;
    const next = controls[idx + (event.shiftKey ? -1 : 1)];
    if (next) {
      event.preventDefault();
      next.focus();
      if (next instanceof HTMLInputElement) next.select();
    } else if (!event.shiftKey && event.key === 'Enter' && onEnterAfterLastQty) {
      event.preventDefault();
      onEnterAfterLastQty();
    }
  }

  const { beforeSubtotal: beforeSubtotalCols, afterSubtotal: afterSubtotalCols } = useMemo(
    () => partitionExtraColumns(extraColumns),
    [extraColumns],
  );
  const hasAfterSubtotal = afterSubtotalCols.length > 0;
  const subtotalStickyClass = hasAfterSubtotal ? 'nj-mx-grid-cell nj-mx-subtotal-col' : 'nj-mx-sticky-right-2';
  const actionStickyClass = hasAfterSubtotal ? 'nj-mx-sticky-right-1 nj-mx-action-divider' : 'nj-mx-sticky-right-1';

  const entryAttachedToSectionId = useMemo(() => {
    if (!editable || !entryRow) return null;
    const lastSec = sections[sections.length - 1];
    if (lastSec && lastSec.sizeGroupId === entryRow.sizeGroupId) return lastSec.sizeGroupId;
    return null;
  }, [editable, entryRow, sections]);

  function renderEntryTr(sizes: readonly UiSizeMatrixSize[], gapCount: number) {
    if (!editable || !entryRow) return null;
    return (
      <tr key="__entry__" className="nj-mx-entry-tr">
        <td colSpan={3} className={`nj-mx-sticky-left-1 nj-mx-entry-cell${entryError ? ' nj-mx-cell-err' : ''}`}>
          <div className={`nj-field-err-wrap nj-mx-entry-anchor${entryError ? ' is-field-error' : ''}`}>
            <svg className="nj-mx-entry-search-icon" width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.3" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><circle cx="11" cy="11" r="8" /><path d="m21 21-4.3-4.3" /></svg>
            {entryRow.productNode}
            {entryError ? <span className="nj-err-bubble nj-err-bubble--top" role="alert">{entryError}</span> : null}
          </div>
        </td>
        {sizes.map(sz => (
          <td key={sz.id} className="nj-mx-size-td nj-mx-grid-cell nj-mx-entry-blank" aria-hidden="true" />
        ))}
        {Array.from({ length: gapCount }, (_, i) => (
          <td key={`eg-${i}`} className="nj-mx-size-gap nj-mx-grid-cell nj-mx-entry-blank" aria-hidden="true" />
        ))}
        {beforeSubtotalCols.map(col => (
          <td
            key={`eb-${col.key}`}
            className={`nj-mx-extra-td nj-mx-grid-cell nj-mx-entry-blank ${extraAlignClass(col.align)}${col.className ? ` ${col.className}` : ''}`}
            aria-hidden={col.renderEntry ? undefined : true}
          >
            {col.renderEntry?.() ?? null}
          </td>
        ))}
        <td className={`${subtotalStickyClass} nj-mx-num nj-mx-entry-blank`} aria-hidden="true" />
        {afterSubtotalCols.map(col => (
          <td
            key={`ea-${col.key}`}
            className={`nj-mx-extra-td nj-mx-grid-cell nj-mx-entry-blank ${extraAlignClass(col.align)}${col.className ? ` ${col.className}` : ''}`}
            aria-hidden={col.renderEntry ? undefined : true}
          >
            {col.renderEntry?.() ?? null}
          </td>
        ))}
        <td className={`${actionStickyClass} nj-mx-action-td nj-mx-entry-hint`}>
          {entryRow.hintText ? <span>{entryRow.hintText}</span> : null}
        </td>
      </tr>
    );
  }

  const showRequired = Boolean(editable || entryRow);
  const hasAnyRows = flatKeys.length > 0;
  const hasAnyCellHints = Boolean(cellHints && Object.keys(cellHints).length > 0);

  return (
    <div ref={rootRef} className={`nj-theme nj-matrix${editable ? ' is-editable' : ''}${className ? ` ${className}` : ''}`}>
      <div className={`nj-matrix__scroll${!editable && hasAnyCellHints ? ' has-cell-hints' : ''}`} tabIndex={0} aria-label="商品数量矩阵，可横向与纵向滚动">
        {!hasAnyRows && !entryRow ? (
          <div className="nj-matrix__empty">{emptyText}</div>
        ) : (
          <>
            {sections.map(section => {
              const rows = visibleKeys
                ? section.rows.filter(r => visibleKeys.has(r.key))
                : section.rows;
              if (!rows.length) return null;
              const sizes = section.sizes;
              const gapCount = Math.max(0, maxCols - sizes.length);
              const tableMinWidth = computeMatrixMinWidth(sizes.length + gapCount, extraColumns);
              return (
                <section className="nj-matrix__section" key={section.sizeGroupId}>
                  <table className="nj-matrix__table" style={{ minWidth: `${tableMinWidth}px` }}>
                    <colgroup>
                      <col className="nj-mx-col-product" />
                      <col className="nj-mx-col-color" />
                      <col className="nj-mx-col-fit" />
                      {sizes.map(sz => <col key={sz.id} className="nj-mx-col-size" />)}
                      {Array.from({ length: gapCount }, (_, i) => <col key={`g-${i}`} className="nj-mx-col-size" />)}
                      {beforeSubtotalCols.map(col => <col key={`cb-${col.key}`} className="nj-mx-col-extra" style={extraColStyle(col.width)} />)}
                      <col className="nj-mx-col-subtotal" />
                      {afterSubtotalCols.map(col => <col key={`ca-${col.key}`} className="nj-mx-col-extra" style={extraColStyle(col.width)} />)}
                      <col className="nj-mx-col-action" />
                    </colgroup>
                    <thead>
                      <tr>
                        <th className="nj-mx-sticky-left-1">款号／商品名称 {showRequired ? <em className="td-req">*</em> : null}</th>
                        <th className="nj-mx-sticky-left-2">颜色 {showRequired ? <em className="td-req">*</em> : null}</th>
                        <th className="nj-mx-sticky-left-3">版型 {showRequired ? <em className="td-req">*</em> : null}</th>
                        {sizes.map(sz => (
                          <th key={sz.id} className="nj-mx-size-th nj-mx-grid-cell">{sz.name}</th>
                        ))}
                        {Array.from({ length: gapCount }, (_, i) => (
                          <th key={`gh-${i}`} className="nj-mx-size-gap nj-mx-grid-cell" aria-hidden="true" />
                        ))}
                        {beforeSubtotalCols.map(col => (
                          <th key={`hb-${col.key}`} className={`nj-mx-extra-th nj-mx-grid-cell ${extraAlignClass(col.align)}${col.className ? ` ${col.className}` : ''}`}>
                            {col.title}
                          </th>
                        ))}
                        <th className={`${subtotalStickyClass} nj-mx-num`}>小计</th>
                        {afterSubtotalCols.map(col => (
                          <th key={`ha-${col.key}`} className={`nj-mx-extra-th nj-mx-grid-cell ${extraAlignClass(col.align)}${col.className ? ` ${col.className}` : ''}`}>
                            {col.title}
                          </th>
                        ))}
                        <th className={`${actionStickyClass} nj-mx-action-th`}>操作</th>
                      </tr>
                    </thead>
                    <tbody>
                      {rows.map(row => {
                        const subtotalQuantities = editable && allowNegative && focusedQtyKey?.startsWith(`${row.key}::`)
                          ? (() => {
                              const activeSizeId = focusedQtyKey.slice(row.key.length + 2);
                              const activeRaw = row.quantities[activeSizeId] ?? '';
                              return isTransientNegativeInput(activeRaw, true)
                                ? { ...row.quantities, [activeSizeId]: '' }
                                : row.quantities;
                            })()
                          : row.quantities;
                        const subtotalMeta = formatMatrixSubtotal(subtotalQuantities, allowNegative);
                        const printDisabledReason = printRowDisabled?.(row) ?? false;
                        const rowErr = rowErrors?.[row.key];
                        const firstAvailIdx = sizes.findIndex(sz => !row.availableSizeIds || row.availableSizeIds.includes(sz.id));
                        const isExpanded = Boolean(renderExpandedRow && expandedKey === row.key);
                        const isActiveView = Boolean(activeRowKey && activeRowKey === row.key);
                        const hasSizeMeta = Boolean(editable && row.sizeMeta && Object.keys(row.sizeMeta).length > 0);
                        const hasProductExtra = Boolean(renderProductExtra);
                        const rowCls = [
                          isExpanded ? 'is-expanded' : isActiveView ? 'is-active-view' : '',
                          hasSizeMeta ? 'has-size-meta' : '',
                          hasProductExtra ? 'has-product-extra' : '',
                        ].filter(Boolean).join(' ') || undefined;
                        const totalSpan = 5 + sizes.length + gapCount + beforeSubtotalCols.length + afterSubtotalCols.length;
                        return (
                          <React.Fragment key={row.key}>
                          <tr data-nj-mx-row={row.key} className={rowCls}>
                            <td className={`nj-mx-sticky-left-1${editable && renderProductCell ? ' nj-mx-inline-spec-td' : ''}`}>
                              {editable && renderProductCell ? (
                                renderProductCell(row)
                              ) : (
                                <div className="nj-mx-product-cell">
                                  <strong className="nj-mx-code" title={row.productCode}>{row.productCode}</strong>
                                  <span className="nj-mx-name" title={row.productName}>{row.productName}</span>
                                </div>
                              )}
                              {renderProductExtra ? renderProductExtra(row) : null}
                              {row.replacementNotice ? (
                                <div className="nj-mx-warn-note">{row.replacementNotice}</div>
                              ) : null}
                            </td>
                            <td className={`nj-mx-sticky-left-2${editable && renderColorCell ? ' nj-mx-inline-spec-td' : ''}${rowErr?.color ? ' nj-mx-cell-err' : ''}`}>
                              <div className={`nj-field-err-wrap${rowErr?.color ? ' is-field-error' : ''}`}>
                                {editable && renderColorCell ? (
                                  renderColorCell(row)
                                ) : editable && onReplaceSpec ? (
                                  <button
                                    type="button"
                                    className="nj-mx-spec-btn"
                                    disabled={disabled}
                                    title={`修改颜色（当前：${row.color}）`}
                                    onClick={() => onReplaceSpec(row, 'color')}
                                  >
                                    <span className="nj-mx-spec-val">{row.color}</span>
                                    <span className="nj-mx-spec-mark" aria-hidden="true">改</span>
                                  </button>
                                ) : (
                                  <span title={row.color}>{row.color}</span>
                                )}
                                {rowErr?.color ? <span className="nj-err-bubble nj-err-bubble--bottom" role="alert">{rowErr.color}</span> : null}
                              </div>
                            </td>
                            <td className={`nj-mx-sticky-left-3${editable && renderFitCell ? ' nj-mx-inline-spec-td' : ''}${rowErr?.fit ? ' nj-mx-cell-err' : ''}`}>
                              <div className={`nj-field-err-wrap${rowErr?.fit ? ' is-field-error' : ''}`}>
                                {editable && renderFitCell ? (
                                  renderFitCell(row)
                                ) : editable && onReplaceSpec ? (
                                  <button
                                    type="button"
                                    className="nj-mx-spec-btn"
                                    disabled={disabled}
                                    title={`修改版型（当前：${row.fit}）`}
                                    onClick={() => onReplaceSpec(row, 'fit')}
                                  >
                                    <span className="nj-mx-spec-val">{row.fit}</span>
                                    <span className="nj-mx-spec-mark" aria-hidden="true">改</span>
                                  </button>
                                ) : (
                                  <span title={row.fit}>{row.fit}</span>
                                )}
                                {rowErr?.fit ? <span className="nj-err-bubble nj-err-bubble--bottom" role="alert">{rowErr.fit}</span> : null}
                              </div>
                            </td>
                            {sizes.map((sz, szIdx) => {
                              const available = !row.availableSizeIds || row.availableSizeIds.includes(sz.id);
                              const raw = row.quantities[sz.id] ?? '';
                              const trimmed = raw.trim();
                              const displayText = row.quantityDisplay?.[sz.id];
                              const cellMeta = row.sizeMeta?.[sz.id];
                              const cellKey = `${row.key}::${sz.id}`;
                              const transientMinus = editable && focusedQtyKey === cellKey && isTransientNegativeInput(raw, allowNegative);
                              const invalid = editable && !transientMinus && !isValidMatrixQty(raw, true, allowNegative);
                              const isNegative = allowNegative && trimmed.startsWith('-') && isValidMatrixQty(raw, false, true);
                              const showQtyBubble = Boolean(editable && rowErr?.qty && szIdx === (firstAvailIdx >= 0 ? firstAvailIdx : 0));
                              const cellHint = !showQtyBubble ? cellHints?.[row.key]?.[sz.id] : undefined;
                              const showHintBubble = Boolean(cellHint);
                              return (
                                <td
                                  key={sz.id}
                                  className={`nj-mx-size-td nj-mx-grid-cell${cellMeta?.cellTone ? ` is-${cellMeta.cellTone}` : ''} ${!available ? 'nj-mx-size-blank' : ''}${showQtyBubble || showHintBubble ? ' nj-mx-cell-err' : ''}`}
                                >
                                  {available ? (
                                    editable ? (
                                      <div className={`nj-mx-qty-wrap${cellMeta ? ' has-meta' : ''}`}>
                                        {cellMeta?.hint ? (
                                          <span className={`nj-mx-size-hint${cellMeta.warning ? ' is-warning' : ''}${cellMeta.hintTone && cellMeta.hintTone !== 'default' ? ` is-${cellMeta.hintTone}` : ''}`}>{cellMeta.hint}</span>
                                        ) : null}
                                        <input
                                          type="text"
                                          inputMode={allowNegative ? 'text' : 'numeric'}
                                          data-nj-mx-qty="true"
                                          data-row-key={row.key}
                                          data-size-id={sz.id}
                                          aria-label={`${row.productCode} ${row.color} ${row.fit} ${sz.name} 数量`}
                                          className={`nj-mx-qty-input ${invalid || showQtyBubble || cellHint?.tone === 'danger' ? 'is-invalid' : cellHint?.tone === 'warning' ? 'is-warn' : ''}${cellMeta?.cellTone && !invalid && !showQtyBubble && !cellHint ? ` is-${cellMeta.cellTone}` : cellMeta?.warning && !invalid && !showQtyBubble && !cellHint ? ' is-warning' : ''}${isNegative ? ' is-negative' : ''}`}
                                          value={raw}
                                          disabled={disabled}
                                          onFocus={() => setFocusedQtyKey(cellKey)}
                                          onBlur={() => setFocusedQtyKey(prev => (prev === cellKey ? null : prev))}
                                          onKeyDown={e => handleCellKeyDown(e)}
                                          onChange={e => onQuantityChange?.(row.key, sz.id, e.target.value)}
                                        />
                                        {showQtyBubble ? (
                                          <span className="nj-err-bubble nj-err-bubble--bottom nj-err-bubble--left" role="alert">{rowErr?.qty}</span>
                                        ) : cellHint ? (
                                          <span
                                            className={`nj-err-bubble nj-err-bubble--bottom nj-err-bubble--left${cellHint.tone === 'warning' ? ' nj-err-bubble--warning' : ''}`}
                                            role="status"
                                            {...(cellHint.title ? { title: cellHint.title } : {})}
                                          >
                                            {cellHint.text}
                                          </span>
                                        ) : null}
                                      </div>
                                    ) : cellHint ? (
                                      <div className="nj-mx-qty-wrap" style={{ display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
                                        <span className={`${(displayText || (trimmed && trimmed !== '0' && trimmed !== '-0')) ? 'nj-mx-qty-val' : 'nj-mx-qty-zero'}${isNegative ? ' is-negative' : ''}`}>
                                          {displayText || (trimmed && trimmed !== '0' && trimmed !== '-0' ? trimmed : '')}
                                        </span>
                                        <span
                                          className={`nj-err-bubble nj-err-bubble--bottom nj-err-bubble--left${cellHint.tone === 'warning' ? ' nj-err-bubble--warning' : ''}`}
                                          role="status"
                                          {...(cellHint.title ? { title: cellHint.title } : {})}
                                        >
                                          {cellHint.text}
                                        </span>
                                      </div>
                                    ) : cellMeta?.hint ? (
                                      <div className="nj-mx-ro-meta">
                                        <span className={`${(displayText || (trimmed && trimmed !== '0' && trimmed !== '-0')) ? 'nj-mx-qty-val' : 'nj-mx-qty-zero'}${isNegative ? ' is-negative' : ''}`}>
                                          {displayText || (trimmed && trimmed !== '0' && trimmed !== '-0' ? trimmed : '')}
                                        </span>
                                        <span className={`nj-mx-size-hint${cellMeta.hintTone && cellMeta.hintTone !== 'default' ? ` is-${cellMeta.hintTone}` : ''}`}>{cellMeta.hint}</span>
                                      </div>
                                    ) : (
                                      <span className={`${(displayText || (trimmed && trimmed !== '0' && trimmed !== '-0')) ? 'nj-mx-qty-val' : 'nj-mx-qty-zero'}${isNegative ? ' is-negative' : ''}`}>
                                        {displayText || (trimmed && trimmed !== '0' && trimmed !== '-0' ? trimmed : '')}
                                      </span>
                                    )
                                  ) : null}
                                </td>
                              );
                            })}
                            {Array.from({ length: gapCount }, (_, i) => (
                              <td key={`gd-${i}`} className="nj-mx-size-gap nj-mx-grid-cell" aria-hidden="true" />
                            ))}
                            {beforeSubtotalCols.map(col => {
                              const cellErr = rowErr?.extra?.[col.key];
                              return (
                                <td
                                  key={`db-${col.key}`}
                                  className={`nj-mx-extra-td nj-mx-grid-cell ${extraAlignClass(col.align)}${col.className ? ` ${col.className}` : ''}${cellErr ? ' nj-mx-cell-err' : ''}`}
                                  onKeyDown={editable ? handleCellKeyDown : undefined}
                                >
                                  <div className={`nj-field-err-wrap${cellErr ? ' is-field-error' : ''}`}>
                                    {col.render(row, { editable, disabled, ...(cellErr ? { error: cellErr } : {}) })}
                                    {cellErr ? <span className="nj-err-bubble nj-err-bubble--bottom" role="alert">{cellErr}</span> : null}
                                  </div>
                                </td>
                              );
                            })}
                            <td className={`${subtotalStickyClass} nj-mx-num nj-mx-subtotal${subtotalMeta.negative ? ' is-negative' : ''}`}>
                              {subtotalMeta.text}
                            </td>
                            {afterSubtotalCols.map(col => {
                              const cellErr = rowErr?.extra?.[col.key];
                              return (
                                <td
                                  key={`da-${col.key}`}
                                  className={`nj-mx-extra-td nj-mx-grid-cell ${extraAlignClass(col.align)}${col.className ? ` ${col.className}` : ''}${cellErr ? ' nj-mx-cell-err' : ''}`}
                                  onKeyDown={editable ? handleCellKeyDown : undefined}
                                >
                                  <div className={`nj-field-err-wrap${cellErr ? ' is-field-error' : ''}`}>
                                    {col.render(row, { editable, disabled, ...(cellErr ? { error: cellErr } : {}) })}
                                    {cellErr ? <span className="nj-err-bubble nj-err-bubble--bottom" role="alert">{cellErr}</span> : null}
                                  </div>
                                </td>
                              );
                            })}
                            <td className={`${actionStickyClass} nj-mx-action-td`}>
                              <div className="nj-mx-row-actions">
                                {renderExpandedRow ? (
                                  <button
                                    type="button"
                                    className="nj-mx-link"
                                    disabled={disabled}
                                    aria-expanded={isExpanded}
                                    onClick={() => setExpandedKey(prev => (prev === row.key ? null : row.key))}
                                  >
                                    {isExpanded ? '收起' : '查看'}
                                  </button>
                                ) : renderViewPopover ? (
                                  <Trigger
                                    trigger="click"
                                    position="lt"
                                    popupAlign={popupAlign}
                                    className="nj-popup"
                                    duration={0}
                                    popup={() => (
                                      <div className="nj-mx-view-pop" role="dialog" aria-label={`${row.productCode} 商品资料`}>
                                        {renderViewPopover(row)}
                                      </div>
                                    )}
                                  >
                                    <button
                                      type="button"
                                      className="nj-mx-link"
                                      disabled={disabled}
                                    >
                                      查看
                                    </button>
                                  </Trigger>
                                ) : onViewProduct && !row.hideView ? (
                                  <button
                                    type="button"
                                    className="nj-mx-link"
                                    disabled={disabled}
                                    aria-pressed={isActiveView}
                                    onClick={() => onViewProduct(row)}
                                  >
                                    {isActiveView ? '收起' : '查看'}
                                  </button>
                                ) : null}
                                {renderRowLabelAction ? renderRowLabelAction(row) : onPrintRowLabel ? (
                                  <button
                                    type="button"
                                    className="nj-mx-link"
                                    disabled={disabled || Boolean(printDisabledReason)}
                                    title={typeof printDisabledReason === 'string' ? printDisabledReason : '选码打印吊牌'}
                                    onClick={() => onPrintRowLabel(row)}
                                  >
                                    {printRowLabelText}
                                  </button>
                                ) : null}
                                {editable && onDeleteRow ? (
                                  <button
                                    type="button"
                                    className="nj-mx-link nj-mx-link--danger"
                                    disabled={disabled}
                                    onClick={() => onDeleteRow(row)}
                                  >
                                    删除
                                  </button>
                                ) : null}
                              </div>
                            </td>
                          </tr>
                          {isExpanded && renderExpandedRow ? (
                            <tr className="nj-mx-expand-tr">
                              <td colSpan={totalSpan} className="nj-mx-expand-td">
                                <div className="nj-mx-expand-inner">{renderExpandedRow(row)}</div>
                              </td>
                            </tr>
                          ) : null}
                          </React.Fragment>
                        );
                      })}
                      {entryAttachedToSectionId === section.sizeGroupId
                        ? renderEntryTr(sizes, gapCount)
                        : null}
                    </tbody>
                  </table>
                </section>
              );
            })}

            {editable && entryRow && !entryAttachedToSectionId ? (
              <section className="nj-matrix__section nj-matrix__section--entry">
                <table
                  className="nj-matrix__table"
                  style={{ minWidth: `${computeMatrixMinWidth(Math.max(entryRow.sizes.length, maxCols), extraColumns)}px` }}
                >
                  <colgroup>
                    <col className="nj-mx-col-product" />
                    <col className="nj-mx-col-color" />
                    <col className="nj-mx-col-fit" />
                    {entryRow.sizes.map(sz => <col key={sz.id} className="nj-mx-col-size" />)}
                    {Array.from({ length: Math.max(0, maxCols - entryRow.sizes.length) }, (_, i) => <col key={`egc-${i}`} className="nj-mx-col-size" />)}
                    {beforeSubtotalCols.map(col => <col key={`ecb-${col.key}`} className="nj-mx-col-extra" style={extraColStyle(col.width)} />)}
                    <col className="nj-mx-col-subtotal" />
                    {afterSubtotalCols.map(col => <col key={`eca-${col.key}`} className="nj-mx-col-extra" style={extraColStyle(col.width)} />)}
                    <col className="nj-mx-col-action" />
                  </colgroup>
                  <thead>
                    <tr>
                      <th className="nj-mx-sticky-left-1">款号／商品名称 {showRequired ? <em className="td-req">*</em> : null}</th>
                      <th className="nj-mx-sticky-left-2">颜色 {showRequired ? <em className="td-req">*</em> : null}</th>
                      <th className="nj-mx-sticky-left-3">版型 {showRequired ? <em className="td-req">*</em> : null}</th>
                      {entryRow.sizes.map(sz => (
                        <th key={sz.id} className="nj-mx-size-th nj-mx-grid-cell">{sz.name}</th>
                      ))}
                      {Array.from({ length: Math.max(0, maxCols - entryRow.sizes.length) }, (_, i) => (
                        <th key={`egh-${i}`} className="nj-mx-size-gap nj-mx-grid-cell" aria-hidden="true" />
                      ))}
                      {beforeSubtotalCols.map(col => (
                        <th key={`ehb-${col.key}`} className={`nj-mx-extra-th nj-mx-grid-cell ${extraAlignClass(col.align)}${col.className ? ` ${col.className}` : ''}`}>
                          {col.title}
                        </th>
                      ))}
                      <th className={`${subtotalStickyClass} nj-mx-num`}>小计</th>
                      {afterSubtotalCols.map(col => (
                        <th key={`eha-${col.key}`} className={`nj-mx-extra-th nj-mx-grid-cell ${extraAlignClass(col.align)}${col.className ? ` ${col.className}` : ''}`}>
                          {col.title}
                        </th>
                      ))}
                      <th className={`${actionStickyClass} nj-mx-action-th`}>操作</th>
                    </tr>
                  </thead>
                  <tbody>
                    {renderEntryTr(entryRow.sizes, Math.max(0, maxCols - entryRow.sizes.length))}
                  </tbody>
                </table>
              </section>
            ) : null}
          </>
        )}
      </div>

      {needsPagination ? (
        <div className="nj-matrix__pager" role="navigation" aria-label="商品明细分页">
          <span className="nj-matrix__pager-info">长单据按 {pageSize} 组/页展示，共 {flatKeys.length} 组</span>
          <div className="nj-matrix__pager-btns">
            <UiButton disabled={safePage <= 1} onClick={() => setPage(p => Math.max(1, p - 1))}>上一页</UiButton>
            <span className="nj-matrix__pager-num">第 {safePage} / {totalPages} 页</span>
            <UiButton disabled={safePage >= totalPages} onClick={() => setPage(p => Math.min(totalPages, p + 1))}>下一页</UiButton>
          </div>
        </div>
      ) : null}
    </div>
  );
}

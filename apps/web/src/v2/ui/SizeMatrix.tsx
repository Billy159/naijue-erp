import React, { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Trigger } from '@arco-design/web-react';
import { UiButton } from './controls.tsx';
import { popupAlign } from './tokens.ts';

export interface UiSizeMatrixSize {
  id: string;
  name: string;
}

export interface UiSizeMatrixRow {
  key: string;
  productId: string;
  productCode: string;
  productName: string;
  color: string;
  fit: string;
  quantities: Record<string, string>;
  availableSizeIds?: readonly string[];
  replacementNotice?: string;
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
}

export interface UiSizeMatrixProps {
  sections: readonly UiSizeMatrixSection[];
  editable?: boolean;
  disabled?: boolean;
  pageSize?: number;
  emptyText?: string;
  autoFocusRowKey?: string;
  activeRowKey?: string;
  rowErrors?: Record<string, UiSizeMatrixRowError>;
  entryError?: string;
  onQuantityChange?: (rowKey: string, sizeId: string, value: string) => void;
  renderProductCell?: (row: UiSizeMatrixRow) => ReactNode;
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

const MAX_SIGNED_BIGINT = 9223372036854775807n;

function isValidQty(raw: string, allowEmpty: boolean): boolean {
  const s = raw.trim();
  if (s === '') return allowEmpty;
  if (!/^[1-9]\d{0,18}$/.test(s)) return false;
  return BigInt(s) <= MAX_SIGNED_BIGINT;
}

function sumRow(quantities: Record<string, string>): bigint | null {
  let total = 0n;
  for (const raw of Object.values(quantities)) {
    const s = raw.trim();
    if (!s) continue;
    if (!/^[1-9]\d{0,18}$/.test(s)) return null;
    const n = BigInt(s);
    if (n > MAX_SIGNED_BIGINT) return null;
    total += n;
  }
  return total;
}

export function UiSizeMatrix({
  sections,
  editable = false,
  disabled = false,
  pageSize = 60,
  emptyText = '暂无商品明细，请在下方录入行选择商品或点击右上角扫码录入。',
  autoFocusRowKey,
  activeRowKey,
  rowErrors,
  entryError,
  onQuantityChange,
  renderProductCell,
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

  function handleKeyDown(event: React.KeyboardEvent<HTMLInputElement>) {
    if (event.nativeEvent.isComposing || event.keyCode === 229) return;
    if (event.key !== 'Enter' && event.key !== 'Tab') return;
    const inputs = Array.from(rootRef.current?.querySelectorAll<HTMLInputElement>('input[data-nj-mx-qty="true"]:not([disabled])') ?? []);
    const idx = inputs.indexOf(event.currentTarget);
    if (idx < 0) return;
    const next = inputs[idx + (event.shiftKey ? -1 : 1)];
    if (next) {
      event.preventDefault();
      next.focus();
      next.select();
    } else if (!event.shiftKey && event.key === 'Enter' && onEnterAfterLastQty) {
      event.preventDefault();
      onEnterAfterLastQty();
    }
  }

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
        <td className={`nj-mx-sticky-left-1 nj-mx-entry-cell${entryError ? ' nj-mx-cell-err' : ''}`}>
          <div className={`nj-field-err-wrap${entryError ? ' is-field-error' : ''}`}>
            {entryRow.productNode}
            {entryError ? <span className="nj-err-bubble nj-err-bubble--top" role="alert">{entryError}</span> : null}
          </div>
        </td>
        <td className="nj-mx-sticky-left-2 nj-mx-entry-blank" aria-hidden="true" />
        <td className="nj-mx-sticky-left-3 nj-mx-entry-blank" aria-hidden="true" />
        {sizes.map(sz => (
          <td key={sz.id} className="nj-mx-size-td nj-mx-grid-cell nj-mx-entry-blank" aria-hidden="true" />
        ))}
        {Array.from({ length: gapCount }, (_, i) => (
          <td key={`eg-${i}`} className="nj-mx-size-gap nj-mx-grid-cell nj-mx-entry-blank" aria-hidden="true" />
        ))}
        <td className="nj-mx-sticky-right-2 nj-mx-num nj-mx-entry-blank" aria-hidden="true" />
        <td className="nj-mx-sticky-right-1 nj-mx-action-td nj-mx-entry-hint">
          {entryRow.hintText ? <span>{entryRow.hintText}</span> : null}
        </td>
      </tr>
    );
  }

  const hasAnyRows = flatKeys.length > 0;

  return (
    <div ref={rootRef} className={`nj-theme nj-matrix ${className}`}>
      <div className="nj-matrix__scroll" tabIndex={0} aria-label="调拨数量矩阵，可横向与纵向滚动">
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
              return (
                <section className="nj-matrix__section" key={section.sizeGroupId}>
                  <table className="nj-matrix__table">
                    <colgroup>
                      <col className="nj-mx-col-product" />
                      <col className="nj-mx-col-color" />
                      <col className="nj-mx-col-fit" />
                      {sizes.map(sz => <col key={sz.id} className="nj-mx-col-size" />)}
                      {Array.from({ length: gapCount }, (_, i) => <col key={`g-${i}`} className="nj-mx-col-size" />)}
                      <col className="nj-mx-col-subtotal" />
                      <col className="nj-mx-col-action" />
                    </colgroup>
                    <thead>
                      <tr>
                        <th className="nj-mx-sticky-left-1">款号／商品名称</th>
                        <th className="nj-mx-sticky-left-2">颜色</th>
                        <th className="nj-mx-sticky-left-3">版型</th>
                        {sizes.map(sz => (
                          <th key={sz.id} className="nj-mx-size-th nj-mx-grid-cell">{sz.name}</th>
                        ))}
                        {Array.from({ length: gapCount }, (_, i) => (
                          <th key={`gh-${i}`} className="nj-mx-size-gap nj-mx-grid-cell" aria-hidden="true" />
                        ))}
                        <th className="nj-mx-sticky-right-2 nj-mx-num">小计</th>
                        <th className="nj-mx-sticky-right-1 nj-mx-action-th">操作</th>
                      </tr>
                    </thead>
                    <tbody>
                      {rows.map(row => {
                        const subtotal = sumRow(row.quantities);
                        const printDisabledReason = printRowDisabled?.(row) ?? false;
                        const rowErr = rowErrors?.[row.key];
                        const firstAvailIdx = sizes.findIndex(sz => !row.availableSizeIds || row.availableSizeIds.includes(sz.id));
                        const isExpanded = Boolean(renderExpandedRow && expandedKey === row.key);
                        const isActiveView = Boolean(activeRowKey && activeRowKey === row.key);
                        const totalSpan = 5 + sizes.length + gapCount;
                        return (
                          <React.Fragment key={row.key}>
                          <tr data-nj-mx-row={row.key} className={isExpanded ? 'is-expanded' : isActiveView ? 'is-active-view' : undefined}>
                            <td className={`nj-mx-sticky-left-1${editable && renderProductCell ? ' nj-mx-inline-spec-td' : ''}`}>
                              {editable && renderProductCell ? (
                                renderProductCell(row)
                              ) : (
                                <div className="nj-mx-product-cell">
                                  <strong className="nj-mx-code" title={row.productCode}>{row.productCode}</strong>
                                  <span className="nj-mx-name" title={row.productName}>{row.productName}</span>
                                </div>
                              )}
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
                              const invalid = editable && !isValidQty(raw, true);
                              const showQtyBubble = Boolean(editable && rowErr?.qty && szIdx === (firstAvailIdx >= 0 ? firstAvailIdx : 0));
                              return (
                                <td
                                  key={sz.id}
                                  className={`nj-mx-size-td nj-mx-grid-cell ${!available ? 'nj-mx-size-blank' : ''}${showQtyBubble ? ' nj-mx-cell-err' : ''}`}
                                >
                                  {available ? (
                                    editable ? (
                                      <div className="nj-mx-qty-wrap">
                                        <input
                                          type="text"
                                          inputMode="numeric"
                                          data-nj-mx-qty="true"
                                          data-row-key={row.key}
                                          data-size-id={sz.id}
                                          aria-label={`${row.productCode} ${row.color} ${row.fit} ${sz.name} 数量`}
                                          className={`nj-mx-qty-input ${invalid || showQtyBubble ? 'is-invalid' : ''}`}
                                          value={raw}
                                          disabled={disabled}
                                          onKeyDown={e => handleKeyDown(e)}
                                          onChange={e => onQuantityChange?.(row.key, sz.id, e.target.value)}
                                        />
                                        {showQtyBubble ? (
                                          <span className="nj-err-bubble nj-err-bubble--bottom nj-err-bubble--left" role="alert">{rowErr?.qty}</span>
                                        ) : null}
                                      </div>
                                    ) : (
                                      <span className={raw && raw !== '0' ? 'nj-mx-qty-val' : 'nj-mx-qty-zero'}>
                                        {raw && raw !== '0' ? raw : ''}
                                      </span>
                                    )
                                  ) : null}
                                </td>
                              );
                            })}
                            {Array.from({ length: gapCount }, (_, i) => (
                              <td key={`gd-${i}`} className="nj-mx-size-gap nj-mx-grid-cell" aria-hidden="true" />
                            ))}
                            <td className="nj-mx-sticky-right-2 nj-mx-num nj-mx-subtotal">
                              {subtotal === null ? '—' : subtotal > 0n ? subtotal.toString() : ''}
                            </td>
                            <td className="nj-mx-sticky-right-1 nj-mx-action-td">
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
                                ) : onViewProduct ? (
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
                <table className="nj-matrix__table">
                  <colgroup>
                    <col className="nj-mx-col-product" />
                    <col className="nj-mx-col-color" />
                    <col className="nj-mx-col-fit" />
                    {entryRow.sizes.map(sz => <col key={sz.id} className="nj-mx-col-size" />)}
                    {Array.from({ length: Math.max(0, maxCols - entryRow.sizes.length) }, (_, i) => <col key={`egc-${i}`} className="nj-mx-col-size" />)}
                    <col className="nj-mx-col-subtotal" />
                    <col className="nj-mx-col-action" />
                  </colgroup>
                  <thead>
                    <tr>
                      <th className="nj-mx-sticky-left-1">款号／商品名称</th>
                      <th className="nj-mx-sticky-left-2">颜色</th>
                      <th className="nj-mx-sticky-left-3">版型</th>
                      {entryRow.sizes.map(sz => (
                        <th key={sz.id} className="nj-mx-size-th nj-mx-grid-cell">{sz.name}</th>
                      ))}
                      {Array.from({ length: Math.max(0, maxCols - entryRow.sizes.length) }, (_, i) => (
                        <th key={`egh-${i}`} className="nj-mx-size-gap nj-mx-grid-cell" aria-hidden="true" />
                      ))}
                      <th className="nj-mx-sticky-right-2 nj-mx-num">小计</th>
                      <th className="nj-mx-sticky-right-1 nj-mx-action-th">操作</th>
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
        <div className="nj-matrix__pager" role="navigation" aria-label="调拨明细分页">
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

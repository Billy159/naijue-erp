import { Fragment, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode, type RefObject } from 'react';
import { Button, Trigger } from '@arco-design/web-react';
import { INVENTORY_MAX_SELECTIONS } from '../../../../../../packages/application/src/inventory-query-validation.ts';
import { compareSizeGroupRank } from '../../../../../../packages/domain/src/size-group-order.ts';
import type {
  InventoryCellTarget,
  InventoryColorFit,
  InventoryDisplaySettings,
  InventoryPageRows,
  InventoryProduct,
  Selection,
  StockTotal,
} from '../../../inventory/contracts.ts';
import {
  identifiedDisplaySources,
  projectInventoryColors,
  type InventoryDisplayColor,
} from '../../../inventory/display-projection.ts';
import { inventoryMatrixDimensions } from '../../../inventory/matrix-geometry.ts';
import { cellLabel, formatQuantity, matrixCellLabel, matrixTotalLabel } from '../../../inventory/model.ts';
import {
  InventoryWindowModel,
  inventorySectionKey,
  inventorySectionScrollLeft,
  type InventoryLogicalCell,
  type InventoryWindowLayout,
  type InventoryWindowRow,
  type InventoryWindowViewport,
} from '../../../inventory/windowing/model.ts';
import { createInventoryRenderPlan, type InventoryColumnPart } from '../../../inventory/windowing/render-plan.ts';
import { observeInventoryFontGeometry } from '../../../app/runtime/inventory/font-measurement.ts';
import { inventoryMeasurementKey } from '../../../app/runtime/inventory/measurement-key.ts';
import { UiCellLink, UiCheckbox, UiFilterInput } from '../../ui/index.ts';
import { INVENTORY_POPUP_ALIGN, normalizeFilterSelectionIds, type ColorOptionSummary } from './preferences.ts';

export interface InventoryMatrixV2Props {
  readonly visible: boolean;
  readonly data: InventoryPageRows;
  readonly settings: InventoryDisplaySettings;
  readonly viewport: RefObject<HTMLDivElement | null>;
  readonly foldProducts: ReadonlySet<string>;
  readonly foldColors: ReadonlySet<string>;
  readonly activeProductId?: string | null;
  readonly colorOptions?: readonly ColorOptionSummary[];
  readonly activeColors?: readonly Selection[];
  readonly onApplyColors?: (colors: readonly Selection[]) => void;
  readonly toggleProduct: (id: string) => void;
  readonly toggleColor: (id: string) => void;
  readonly onCell: (targets: readonly InventoryCellTarget[]) => void;
  readonly onProduct: (product: Selection) => void;
}

type SectionPadding = readonly [before: number, after: number];

const SPACER = <span className="inv-mx-fold-spacer" aria-hidden="true" />;

function FoldCaret({ expanded }: { expanded: boolean }) {
  return (
    <svg
      width="11"
      height="11"
      viewBox="0 0 12 12"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.75"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      {expanded ? <path d="M2.5 4.25 6 7.75 9.5 4.25" /> : <path d="M4.25 2.5 7.75 6 4.25 9.5" />}
    </svg>
  );
}

function FoldButton(p: { expanded: boolean; label: string; focusKey: string; onClick: () => void }) {
  return (
    <button
      data-runtime-fold={p.focusKey}
      type="button"
      className="inv-mx-fold"
      aria-label={(p.expanded ? '折叠' : '展开') + p.label}
      aria-expanded={p.expanded}
      onClick={p.onClick}
    >
      <FoldCaret expanded={p.expanded} />
    </button>
  );
}

function IndentCell({ control, label }: { control: ReactNode; label: ReactNode }) {
  return (
    <div className="inv-mx-indent">
      {control}
      <span className="inv-mx-indent-text">{label}</span>
    </div>
  );
}

function ProductColorHeaderFilter(p: {
  options: readonly ColorOptionSummary[];
  active: readonly Selection[];
  onApply: (colors: readonly Selection[]) => void;
}) {
  const triggerRef = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const [search, setSearch] = useState('');
  const [draftIds, setDraftIds] = useState<readonly string[]>(() => p.active.map(x => x.id));

  const mergedOptions = useMemo(() => {
    const byId = new Map(p.options.map(opt => [opt.id, opt]));
    for (const sel of p.active) {
      if (!byId.has(sel.id)) byId.set(sel.id, { id: sel.id, label: sel.label });
    }
    return [...byId.values()];
  }, [p.options, p.active]);

  const term = search.trim().toLowerCase();
  const filtered = useMemo(
    () => (term ? mergedOptions.filter(opt => opt.label.toLowerCase().includes(term)) : mergedOptions),
    [mergedOptions, term],
  );
  const draftSet = useMemo(() => new Set(draftIds), [draftIds]);
  const allFilteredChecked = filtered.length > 0 && filtered.every(opt => draftSet.has(opt.id));

  const commitDraft = (ids: readonly string[]) => {
    const normalized = normalizeFilterSelectionIds(ids, mergedOptions.length, INVENTORY_MAX_SELECTIONS);
    const nextIds = normalized.ok ? normalized.ids : ids;
    const prevSorted = [...new Set(p.active.map(x => x.id))].sort();
    const nextSorted = [...new Set(nextIds)].sort();
    if (prevSorted.length === nextSorted.length && prevSorted.every((id, idx) => id === nextSorted[idx])) return;
    const labelMap = new Map(mergedOptions.map(opt => [opt.id, opt.label]));
    p.onApply(nextIds.map(id => ({ id, label: labelMap.get(id) ?? id })));
  };

  const handleOpenChange = (next: boolean) => {
    if (next === open) return;
    if (next) {
      setDraftIds(p.active.map(x => x.id));
      setSearch('');
      setOpen(true);
    } else {
      setOpen(false);
      setSearch('');
      commitDraft(draftIds);
    }
  };

  const toggleId = (id: string, checked: boolean) => {
    setDraftIds(old => {
      const next = new Set(old);
      if (checked) next.add(id);
      else next.delete(id);
      return [...next];
    });
  };

  const toggleFilteredAll = () => {
    if (!term) {
      setDraftIds([]);
      return;
    }
    setDraftIds(old => {
      const next = new Set(old);
      if (allFilteredChecked) {
        for (const opt of filtered) next.delete(opt.id);
      } else {
        for (const opt of filtered) next.add(opt.id);
      }
      return [...next];
    });
  };

  const activeCount = p.active.length;
  const activeTitle = activeCount > 0 ? `按颜色筛选（已选：${p.active.map(x => x.label).join('、')}）` : '按当前货品颜色筛选';

  const panel = (
    <div
      className="nj-select-panel inv-v2-color-panel"
      role="dialog"
      aria-label="筛选颜色"
      onKeyDown={e => {
        if (e.key === 'Escape') {
          e.stopPropagation();
          handleOpenChange(false);
          triggerRef.current?.focus();
        }
      }}
    >
      <div className="nj-select-heading">
        <span>
          {term
            ? `匹配 ${filtered.length} 项`
            : draftIds.length > 0
              ? `已选 ${draftIds.length} / ${mergedOptions.length} 项`
              : `共 ${mergedOptions.length} 项`}
        </span>
        {term ? (
          filtered.length > 0 ? (
            <Button type="text" size="mini" onMouseDown={e => e.preventDefault()} onClick={toggleFilteredAll}>
              {allFilteredChecked ? '取消全选' : '全选'}
            </Button>
          ) : null
        ) : draftIds.length > 0 ? (
          <Button type="text" size="mini" onMouseDown={e => e.preventDefault()} onClick={() => setDraftIds([])}>
            清空
          </Button>
        ) : null}
      </div>
      {mergedOptions.length > 6 ? (
        <div className="inv-v2-color-search">
          <UiFilterInput
            value={search}
            placeholder="搜索颜色"
            aria-label="搜索颜色"
            onChange={setSearch}
            onPressEnter={() => {
              handleOpenChange(false);
              triggerRef.current?.focus();
            }}
          />
        </div>
      ) : null}
      <div className="nj-select-menu inv-v2-color-menu" role="listbox" aria-label="颜色选项" aria-multiselectable="true">
        {filtered.length === 0 ? (
          <div className="inv-v2-color-empty">没有匹配的颜色</div>
        ) : (
          filtered.map(opt => {
            const checked = draftSet.has(opt.id);
            return (
              <div key={opt.id} className={`inv-v2-option-row${checked ? ' is-selected' : ''}`}>
                <UiCheckbox checked={checked} onChange={next => toggleId(opt.id, next)}>
                  <span className="nj-choice">
                    <span title={opt.label}>{opt.label}</span>
                    {opt.knownQuantity !== undefined ? <small>{formatQuantity(opt.knownQuantity)} 件</small> : null}
                  </span>
                </UiCheckbox>
              </div>
            );
          })
        )}
      </div>
    </div>
  );

  return (
    <Trigger
      trigger="click"
      position="bl"
      className="nj-popup"
      classNames="nj-instant"
      duration={0}
      popupAlign={INVENTORY_POPUP_ALIGN}
      escToClose
      popupVisible={open}
      onVisibleChange={handleOpenChange}
      popup={() => panel}
    >
      <button
        ref={triggerRef}
        type="button"
        className={`inv-mx-col-filter${activeCount > 0 ? ' is-active' : ''}${open ? ' is-open' : ''}`}
        aria-label={activeTitle}
        aria-expanded={open}
        title={activeTitle}
      >
        <span>颜色</span>
        {activeCount > 0 ? (
          <span className="inv-mx-col-badge">{activeCount}</span>
        ) : (
          <svg width="11" height="11" viewBox="0 0 12 12" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <path d="M1.5 2.25h9l-3.4 4.1v3.15l-2.2-1.1V6.35l-3.4-4.1Z" />
          </svg>
        )}
      </button>
    </Trigger>
  );
}

const metaKey = (product: InventoryProduct, fit: string | undefined) => JSON.stringify(['meta', product.id, fit ?? null]);

function paddingCell(tag: 'th' | 'td', width: number) {
  if (width <= 0) return null;
  return tag === 'th' ? (
    <th aria-hidden data-inventory-spacing style={{ width, minWidth: 0, padding: 0 }} />
  ) : (
    <td aria-hidden data-inventory-spacing style={{ width, minWidth: 0, padding: 0 }} />
  );
}

function paddingColumn(width: number) {
  return width > 0 ? <col style={{ width }} /> : null;
}

function ProductIdentity(p: {
  product: InventoryProduct;
  settings: InventoryDisplaySettings;
  meta: boolean;
  fit?: string;
  onProduct: (product: Selection) => void;
}) {
  const extraFields = [
    ['supplier', '供应商', p.product.supplierLabel],
    ['fit', '版型', p.fit],
    ['sizeGroup', '尺码组', p.product.sizeGroup.label],
    ['season', '季节', p.product.seasonLabel],
  ] as const;
  const extras = p.meta ? extraFields.filter(([key, , value]) => p.settings[key] && value !== undefined) : [];
  const categoryText = p.product.categoryLabel || '未设置';

  return (
    <>
      <div className="inv-mx-prod">
        <div className="inv-mx-prod-head">
          <UiCellLink
            variant="number"
            className="inv-mx-prod-code"
            title={`查看商品资料：${p.product.code}`}
            onClick={() => p.onProduct({ id: p.product.id, label: p.product.code })}
          >
            {p.product.code}
          </UiCellLink>
          {p.meta && p.settings.category ? (
            <span className="inv-mx-prod-cat" title={`分类：${categoryText}`}>
              {categoryText}
            </span>
          ) : null}
        </div>
        <span className="inv-mx-prod-name" title={p.product.name}>
          {p.product.name}
        </span>
      </div>
      {extras.length > 0 ? (
        <div className="inv-mx-meta">
          {extras.map(([key, label, value]) => (
            <span key={key}>
              <em>{label}</em> {value || '未设置'}
            </span>
          ))}
        </div>
      ) : null}
    </>
  );
}

export function InventoryMatrixSkeleton({ label = '正在查询库存…' }: { label?: string }) {
  return (
    <div className="inv-v2-skeleton" role="status" aria-label={label} aria-busy="true">
      <div className="inv-v2-skel-head">
        <span className="nj-skel-bar" style={{ width: 96, height: 13 }} />
        <span className="nj-skel-bar" style={{ width: 42, height: 13 }} />
        <span className="nj-skel-bar" style={{ width: 64, height: 13 }} />
        {Array.from({ length: 8 }, (_, idx) => (
          <span key={idx} className="nj-skel-bar" style={{ width: '58%', height: 13, margin: '0 auto' }} />
        ))}
        <span className="nj-skel-bar" style={{ width: 34, height: 13, margin: '0 auto' }} />
        <span className="nj-skel-bar" style={{ width: 32, height: 13, margin: '0 auto' }} />
      </div>
      {Array.from({ length: 12 }, (_, rowIdx) => (
        <div key={rowIdx} className="inv-v2-skel-row">
          <span className="nj-skel-bar" style={{ width: `${66 + (rowIdx % 3) * 10}%`, height: 14 }} />
          <span className="nj-skel-bar" style={{ width: 52, height: 14 }} />
          <span className="nj-skel-bar" style={{ width: `${68 + (rowIdx % 4) * 6}%`, height: 14 }} />
          {Array.from({ length: 8 }, (_, colIdx) => (
            <span
              key={colIdx}
              className="nj-skel-bar"
              style={{ width: `${38 + ((rowIdx * 7 + colIdx * 11) % 34)}%`, height: 14, margin: '0 auto' }}
            />
          ))}
          <span className="nj-skel-bar" style={{ width: 36, height: 14, margin: '0 auto' }} />
          <span className="nj-skel-bar" style={{ width: 30, height: 14, margin: '0 auto' }} />
        </div>
      ))}
    </div>
  );
}

export function InventoryMatrixV2(p: InventoryMatrixV2Props) {
  const pendingFocus = useRef<{ key: string; top: number; left: number } | null>(null);
  const toggleProduct = (id: string) => {
    const el = p.viewport.current;
    pendingFocus.current = { key: 'p:' + id, top: el?.scrollTop ?? 0, left: el?.scrollLeft ?? 0 };
    p.toggleProduct(id);
  };
  const toggleColor = (id: string) => {
    const el = p.viewport.current;
    pendingFocus.current = { key: 'c:' + id, top: el?.scrollTop ?? 0, left: el?.scrollLeft ?? 0 };
    p.toggleColor(id);
  };

  const host = useRef<HTMLDivElement>(null);
  const probe = useRef<HTMLDivElement>(null);
  const hoveredCol = useRef<{ sectionKey: string; sizeId: string } | null>(null);

  const paintColHover = (target: { sectionKey: string; sizeId: string } | null) => {
    const root = host.current;
    if (!root) return;
    for (const el of root.querySelectorAll('.inv-col-hover')) el.classList.remove('inv-col-hover');
    if (!target) return;
    for (const sec of root.querySelectorAll<HTMLElement>('[data-section-key]')) {
      if (sec.dataset.sectionKey !== target.sectionKey) continue;
      for (const cell of sec.querySelectorAll<HTMLElement>('[data-size-id]')) {
        if (cell.dataset.sizeId === target.sizeId) cell.classList.add('inv-col-hover');
      }
    }
  };

  const setColHover = (next: { sectionKey: string; sizeId: string } | null) => {
    const prev = hoveredCol.current;
    if (prev?.sectionKey === next?.sectionKey && prev?.sizeId === next?.sizeId) return;
    hoveredCol.current = next;
    paintColHover(next);
  };

  const [geometry, setGeometry] = useState<{
    data: InventoryPageRows;
    measurementKey: string;
    fontRevision: number;
    layout: InventoryWindowLayout;
    gap: number;
    fixed: number[];
    width: number;
  } | null>(null);
  const [viewport, setViewport] = useState<InventoryWindowViewport | null>(null);
  const [focus, setFocus] = useState<InventoryLogicalCell | null>(null);
  const [fontRevision, setFontRevision] = useState(0);

  const measurementKey = inventoryMeasurementKey(p.settings);
  const baseDimensions = inventoryMatrixDimensions(p.settings);
  const compact = baseDimensions.compact;
  const fixedColumnWidths = [
    compact ? 216 : 232,
    baseDimensions.fixedColumns[1],
    baseDimensions.fixedColumns[2],
    baseDimensions.fixedColumns[3],
    baseDimensions.fixedColumns[4],
  ] as const;
  const fixedWidth = fixedColumnWidths.reduce((sum, width) => sum + width, 0);
  const minimumSizeWidth = baseDimensions.minimumSizeWidth;
  const geometryStyle = (tableWidth: number, viewportWidth?: number) =>
    ({
      '--inv-table-width': `${tableWidth}px`,
      '--inv-col-identity': `${fixedColumnWidths[0]}px`,
      ...(viewportWidth ? { '--inv-viewport-width': `${viewportWidth}px` } : {}),
    }) as CSSProperties;

  useLayoutEffect(() => {
    const doc = p.viewport.current?.ownerDocument;
    const win = doc?.defaultView;
    if (!doc || !win) return;
    return observeInventoryFontGeometry(
      doc.fonts,
      fn => win.requestAnimationFrame(fn),
      id => win.cancelAnimationFrame(id),
      () => setFontRevision(n => n + 1),
    );
  }, [p.viewport]);

  const sections = useMemo(() => {
    const map = new Map<string, InventoryProduct[]>();
    for (const product of p.data.products) {
      const key = inventorySectionKey(product);
      const group = map.get(key);
      if (group) group.push(product);
      else map.set(key, [product]);
    }
    return [...map].sort((a, b) => compareSizeGroupRank(a[1][0]?.sizeGroup, b[1][0]?.sizeGroup));
  }, [p.data]);

  const projections = useMemo(() => new WeakMap<InventoryProduct, readonly InventoryDisplayColor[]>(), [p.data]);
  const projectColors = (product: InventoryProduct) => {
    let colors = projections.get(product);
    if (!colors) {
      colors = projectInventoryColors(product);
      projections.set(product, colors);
    }
    return colors;
  };

  useLayoutEffect(() => {
    const el = p.viewport.current;
    if (!el) return;
    let frame = 0;
    const update = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        if (!el.clientWidth || !el.clientHeight) return;
        setViewport({
          scrollLeft: el.scrollLeft,
          scrollTop: el.scrollTop,
          width: el.clientWidth,
          height: el.clientHeight,
          fixedLeadingWidth: 0,
          fixedTrailingWidth: 0,
          stickyHeaderOffset: 0,
          overscanRows: 3,
          overscanColumns: 1,
        });
      });
    };
    const ro = new ResizeObserver(update);
    ro.observe(el);
    el.addEventListener('scroll', update, { passive: true });
    update();
    return () => {
      cancelAnimationFrame(frame);
      ro.disconnect();
      el.removeEventListener('scroll', update);
    };
  }, [p.viewport]);

  useLayoutEffect(() => {
    if (!p.visible || !viewport?.width || !probe.current || !p.viewport.current?.clientWidth) return;
    const heights = new Map<string, number>();
    const sizes = new Map<string, number[]>();
    let fixed: number[] = [];
    let gap = 0;

    for (const section of probe.current.querySelectorAll<HTMLElement>('[data-probe-section]')) {
      const key = section.dataset.probeSection!;
      const header = section.querySelector('thead tr')!;
      const widths = [...header.children].map(el => el.getBoundingClientRect().width);
      if (widths.some(x => x <= 0)) return;
      fixed = [...widths.slice(0, 3), ...widths.slice(-2)];
      sizes.set(key, widths.slice(3, -2));
      heights.set(JSON.stringify(['section', key]), header.getBoundingClientRect().height);
      heights.set(JSON.stringify(['section-description', key]), section.querySelector('[data-probe-desc]')?.getBoundingClientRect().height ?? 0);
      gap = Math.max(gap, parseFloat(getComputedStyle(section).marginBottom) || 0);
    }

    for (const row of probe.current.querySelectorAll<HTMLElement>('[data-probe-row]')) {
      const h = row.getBoundingClientRect().height;
      if (h <= 0) return;
      heights.set(row.dataset.probeRow!, h);
    }

    const first = sections[0];
    if (!first) return;
    const layout: InventoryWindowLayout = {
      heights: {
        'section-description': p.settings.sizeDescription ? heights.get(JSON.stringify(['section-description', first[0]]))! : 0,
        'section-header': heights.get(JSON.stringify(['section', first[0]]))!,
        warehouse: heights.get('warehouse')!,
        'color-total': heights.get('color-total')!,
        'product-total': heights.get('product-total')!,
      },
      sizeWidth: (_size, index, key) => sizes.get(key)![index]!,
      measuredRowHeight: row => {
        if (!('product' in row)) return heights.get(row.key);
        const show =
          row.kind === 'warehouse'
            ? row.firstInProduct || (p.settings.fit && row.firstInColorFit)
            : row.kind === 'color-total'
              ? row.reason === 'collapsed' && (row.firstInProduct || p.settings.fit)
              : row.reason === 'collapsed';
        return show ? heights.get(metaKey(row.product, 'group' in row && p.settings.fit ? row.group.fit.label : undefined)) : undefined;
      },
      subtotal: p.settings.subtotal,
      total: p.settings.total,
      hideFit: !p.settings.fit,
      hideKnownZeroRows: true,
      collapsedProducts: p.foldProducts,
      collapsedColors: p.foldColors,
    };
    setGeometry({ data: p.data, measurementKey, fontRevision, layout, gap, fixed, width: viewport.width });
  }, [p.data, measurementKey, sections, viewport?.width, geometry === null, p.visible, fontRevision]);

  const current = geometry?.data === p.data && geometry.measurementKey === measurementKey ? geometry : null;
  const model = useMemo(
    () =>
      current
        ? new InventoryWindowModel(p.data, {
            ...current.layout,
            subtotal: p.settings.subtotal,
            total: p.settings.total,
            collapsedProducts: p.foldProducts,
            collapsedColors: p.foldColors,
          })
        : null,
    [current, p.data, p.foldProducts, p.foldColors, p.settings.subtotal, p.settings.total],
  );
  const view =
    viewport && current
      ? {
          ...viewport,
          fixedLeadingWidth: current.fixed.slice(0, 3).reduce((a, b) => a + b, 0),
          fixedTrailingWidth: current.fixed.slice(3).reduce((a, b) => a + b, 0),
        }
      : null;
  const plan = model && view ? createInventoryRenderPlan(model, view, current!.gap, focus, { clampSectionsX: true }) : null;

  useLayoutEffect(() => {
    paintColHover(hoveredCol.current);
    const pending = pendingFocus.current;
    const el = p.viewport.current;
    if (!pending || !host.current || !el) return;
    [...host.current.querySelectorAll<HTMLElement>('[data-runtime-fold]')]
      .find(x => x.dataset.runtimeFold === pending.key)
      ?.focus({ preventScroll: true });
    el.scrollTop = pending.top;
    el.scrollLeft = pending.left;
    pendingFocus.current = null;
  }, [plan]);

  const columns = (sizes: InventoryProduct['sizes']): InventoryColumnPart[] =>
    sizes.map((size, index) => ({ kind: 'column', column: { size, index, left: index * minimumSizeWidth, width: minimumSizeWidth } }));

  const canFilterColor = Boolean(
    p.onApplyColors && ((p.colorOptions?.length ?? 0) > 1 || (p.activeColors?.length ?? 0) > 0),
  );

  const header = (cols: readonly InventoryColumnPart[], padding: SectionPadding = [0, 0], isProbe = false) => (
    <thead>
      <tr>
        <th className="inv-col-product">款号／商品名称</th>
        <th className="inv-col-color">
          {!isProbe && canFilterColor && p.onApplyColors ? (
            <ProductColorHeaderFilter
              options={p.colorOptions ?? []}
              active={p.activeColors ?? []}
              onApply={p.onApplyColors}
            />
          ) : (
            '颜色'
          )}
        </th>
        <th className="inv-col-warehouse">仓库</th>
        {paddingCell('th', padding[0])}
        {cols.map(part =>
          part.kind === 'gap' ? (
            <th key={'gap' + part.start} colSpan={part.count} aria-hidden style={{ width: part.width, minWidth: 0, padding: 0, border: 0 }} />
          ) : (
            <th key={part.column.size.id} className="inv-col-size" data-size-id={part.column.size.id}>
              {part.column.size.label}
            </th>
          ),
        )}
        {paddingCell('th', padding[1])}
        <th className="inv-col-total">合计</th>
        <th className="inv-col-action">操作</th>
      </tr>
    </thead>
  );

  const colgroup = (cols: readonly InventoryColumnPart[], padding: SectionPadding = [0, 0]) => (
    <colgroup>
      <col style={{ width: current?.fixed[0] ?? fixedColumnWidths[0] }} />
      <col style={{ width: current?.fixed[1] ?? fixedColumnWidths[1] }} />
      <col style={{ width: current?.fixed[2] ?? fixedColumnWidths[2] }} />
      {paddingColumn(padding[0])}
      {cols.map(part =>
        part.kind === 'gap' ? (
          <col key={'gap' + part.start} span={part.count} style={{ width: part.width / part.count }} />
        ) : (
          <col key={part.column.size.id} style={{ width: part.column.width }} />
        ),
      )}
      {paddingColumn(padding[1])}
      <col style={{ width: current?.fixed[3] ?? fixedColumnWidths[3] }} />
      <col style={{ width: current?.fixed[4] ?? fixedColumnWidths[4] }} />
    </colgroup>
  );

  const probeStyle = (count: number): CSSProperties => {
    const width = fixedWidth + count * minimumSizeWidth;
    return { ...geometryStyle(width), width, minWidth: 0 };
  };

  const totalRow = (
    product: InventoryProduct,
    cols: readonly InventoryColumnPart[],
    totals: Readonly<Record<string, StockTotal>>,
    total: StockTotal,
    kind: 'subtotal' | 'total',
    identity: ReactNode,
    color: ReactNode = '',
    warehouse: ReactNode = '',
    folded = false,
    probeName?: string,
    padding: SectionPadding = [0, 0],
  ) => {
    const isActive = p.activeProductId === product.id;
    const rowCls = [
      kind === 'subtotal' ? 'inv-row-subtotal' : 'inv-row-total',
      folded ? 'inv-row-folded' : '',
      isActive ? 'inv-row-active' : '',
    ]
      .filter(Boolean)
      .join(' ');
    return (
      <tr className={rowCls} data-probe-row={probeName} data-inventory-product={product.id}>
        <td className="inv-col-product">{identity}</td>
        <td className="inv-col-color">{color}</td>
        <td className="inv-col-warehouse">{warehouse}</td>
        {paddingCell('td', padding[0])}
        {cols.map(part =>
          part.kind === 'gap' ? (
            <td key={'gap' + part.start} colSpan={part.count} aria-hidden style={{ width: part.width, minWidth: 0, padding: 0, border: 0 }} />
          ) : (
            <td key={part.column.size.id} className="inv-col-size inv-tabular" data-size-id={part.column.size.id}>
              {matrixTotalLabel(totals[part.column.size.id]!)}
            </td>
          ),
        )}
        {paddingCell('td', padding[1])}
        <td className="inv-col-total inv-tabular">{matrixTotalLabel(total)}</td>
        <td className="inv-col-action">
          {folded ? (
            <UiCellLink onClick={() => p.onProduct({ id: product.id, label: product.code })}>
              {isActive ? '查看中' : '查看'}
            </UiCellLink>
          ) : null}
        </td>
      </tr>
    );
  };

  const dataRow = (
    product: InventoryProduct,
    group: InventoryColorFit | InventoryDisplayColor,
    row: (InventoryColorFit | InventoryDisplayColor)['rows'][number],
    cols: readonly InventoryColumnPart[],
    first: boolean,
    firstColor: boolean,
    key: string,
    probeName?: string,
    padding: SectionPadding = [0, 0],
  ) => {
    const fit = group.fit?.label;
    const isActive = p.activeProductId === product.id;
    return (
      <tr className={isActive ? 'inv-row-active' : undefined} data-probe-row={probeName} data-inventory-product={product.id}>
        <td className="inv-col-product">
          <ProductIdentity
            product={product}
            settings={p.settings}
            meta={first || (p.settings.fit && firstColor)}
            {...(fit ? { fit } : {})}
            onProduct={p.onProduct}
          />
        </td>
        <td className="inv-col-color">
          <IndentCell
            control={first ? <FoldButton expanded label={product.code} focusKey={'p:' + product.id} onClick={() => toggleProduct(product.id)} /> : SPACER}
            label={group.color.label}
          />
        </td>
        <td className="inv-col-warehouse" title={row.warehouse.label}>
          <IndentCell
            control={firstColor ? <FoldButton expanded label={group.color.label} focusKey={'c:' + key} onClick={() => toggleColor(key)} /> : SPACER}
            label={row.warehouse.label}
          />
        </td>
        {paddingCell('td', padding[0])}
        {cols.map(part => {
          if (part.kind === 'gap') {
            return <td key={'gap' + part.start} colSpan={part.count} aria-hidden style={{ width: part.width, minWidth: 0, padding: 0, border: 0 }} />;
          }
          const size = part.column.size;
          const cell = row.cells[size.id]!;
          const sources = () =>
            'sources' in cell
              ? identifiedDisplaySources(cell)
              : cell.skuId !== null
                ? [{ productId: product.id, color: group.color, fit: group.fit!, size, warehouse: row.warehouse, cell: { ...cell, skuId: cell.skuId } }]
                : [];
          const targets = (): readonly InventoryCellTarget[] =>
            sources().map(s => ({
              productId: product.id,
              productLabel: product.code,
              color: s.color,
              fit: s.fit,
              size: s.size,
              warehouse: s.warehouse,
              skuId: s.cell.skuId,
              readReference: p.data.readReference,
            }));
          const address = (): InventoryLogicalCell | null => {
            const firstSrc = sources()[0];
            return firstSrc
              ? { productId: product.id, colorId: group.color.id, fitId: firstSrc.fit.id, warehouseId: row.warehouse.id, sizeId: size.id }
              : null;
          };
          const label = matrixCellLabel(cell);
          const aria = cellLabel(cell);
          const stateCls = cell.state === 'known' ? (cell.quantity === '0' ? 'is-zero' : cell.quantity.startsWith('-') ? 'is-minus' : '') : 'is-unknown';
          const cls = `inv-col-size inv-tabular${stateCls ? ` ${stateCls}` : ''}`;
          return sources().length === 0 ? (
            <td key={size.id} className={cls} data-size-id={size.id}>
              {label}
            </td>
          ) : (
            <td key={size.id} className={cls} data-size-id={size.id}>
              <button
                type="button"
                className="inv-mx-cell-btn"
                aria-label={`库存${aria}`}
                onFocus={() => setFocus(address())}
                onClick={() => p.onCell(targets())}
              >
                {label}
              </button>
            </td>
          );
        })}
        {paddingCell('td', padding[1])}
        <td className="inv-col-total inv-tabular">{matrixTotalLabel(row.total)}</td>
        <td className="inv-col-action">
          <UiCellLink onClick={() => p.onProduct({ id: product.id, label: product.code })}>
            {isActive ? '查看中' : '查看'}
          </UiCellLink>
        </td>
      </tr>
    );
  };

  const renderRow = (row: InventoryWindowRow, cols: readonly InventoryColumnPart[], padding: SectionPadding) => {
    if (!('product' in row)) return null;
    const product = row.product;
    const fold = <FoldButton expanded={!p.foldProducts.has(product.id)} label={product.code} focusKey={'p:' + product.id} onClick={() => toggleProduct(product.id)} />;
    if (row.kind === 'product-total') {
      return totalRow(
        product,
        cols,
        product.sizeTotals,
        product.total,
        'total',
        row.reason === 'collapsed' ? <ProductIdentity product={product} settings={p.settings} meta onProduct={p.onProduct} /> : '商品合计',
        row.reason === 'collapsed' ? <IndentCell control={fold} label="所有颜色" /> : '',
        row.reason === 'collapsed' ? <IndentCell control={SPACER} label="所有库存" /> : '',
        row.reason === 'collapsed',
        undefined,
        padding,
      );
    }
    const group = p.settings.fit ? row.group : projectColors(product).find(x => x.color.id === row.group.color.id)!;
    if (row.kind === 'warehouse') {
      return dataRow(
        product,
        group,
        group.rows.find(x => x.warehouse.id === row.source.warehouse.id)!,
        cols,
        row.firstInProduct,
        row.firstInColorFit,
        row.groupKey,
        undefined,
        padding,
      );
    }
    return totalRow(
      product,
      cols,
      group.sizeTotals,
      group.total,
      'subtotal',
      row.reason === 'collapsed' ? (
        <ProductIdentity
          product={product}
          settings={p.settings}
          meta={row.firstInProduct || p.settings.fit}
          {...(group.fit ? { fit: group.fit.label } : {})}
          onProduct={p.onProduct}
        />
      ) : (
        '颜色小计'
      ),
      row.reason === 'collapsed' ? <IndentCell control={row.firstInProduct ? fold : SPACER} label={group.color.label} /> : '',
      row.reason === 'collapsed' ? (
        <IndentCell control={<FoldButton expanded={false} label={group.color.label} focusKey={'c:' + row.groupKey} onClick={() => toggleColor(row.groupKey)} />} label="所有库存" />
      ) : (
        ''
      ),
      row.reason === 'collapsed',
      undefined,
      padding,
    );
  };

  const needsMeasurement =
    !!viewport?.width
    && (!geometry
      || geometry.data !== p.data
      || geometry.measurementKey !== measurementKey
      || geometry.width !== viewport.width
      || geometry.fontRevision !== fontRevision);

  const measurement = needsMeasurement ? (
    <div
      ref={probe}
      aria-hidden
      inert
      style={{
        position: 'fixed',
        top: 0,
        left: 0,
        width: viewport?.width ?? p.viewport.current?.clientWidth ?? 0,
        visibility: 'hidden',
        pointerEvents: 'none',
      }}
    >
      {sections.map(([key, products], index) => {
        const first = products[0]!;
        const cols = columns(first.sizes);
        const g = first.colorFits.find(x => x.rows.length > 0) ?? first.colorFits[0];
        const r = g?.rows[0];
        return (
          <section key={key} className="inv-mx-section" data-matrix-compact={compact || undefined} data-probe-section={key} style={probeStyle(first.sizes.length)}>
            <div className="inv-mx-group-bar" data-probe-desc hidden={!p.settings.sizeDescription}>
              <div className="inv-mx-group-bar-inner">
                <strong>{first.sizeGroup.label}</strong>
                <small>{first.sizes.map(x => x.label).join(' / ')}</small>
              </div>
            </div>
            <table className="inv-mx-table">
              {colgroup(cols)}
              {header(cols, [0, 0], true)}
              <tbody>
                {index === 0 ? (
                  <>
                    {g && r
                      ? dataRow(first, g, r, cols, false, false, '', 'warehouse')
                      : totalRow(first, cols, first.sizeTotals, first.total, 'total', <ProductIdentity product={first} settings={p.settings} meta={false} onProduct={p.onProduct} />, '', '', false, 'warehouse')}
                    {totalRow(first, cols, first.sizeTotals, first.total, 'subtotal', '颜色小计', '', '', false, 'color-total')}
                    {totalRow(first, cols, first.sizeTotals, first.total, 'total', '商品合计', '', '', false, 'product-total')}
                  </>
                ) : null}
                {products.flatMap(product => {
                  const groups = p.settings.fit
                    ? [...new Map(product.colorFits.map(cf => [cf.fit.id, cf])).values()]
                    : [product.colorFits.find(x => x.rows.length > 0) ?? product.colorFits[0]!];
                  return [
                    ...(p.settings.fit
                      ? [
                          <Fragment key={metaKey(product, undefined)}>
                            {totalRow(product, cols, product.sizeTotals, product.total, 'total', <ProductIdentity product={product} settings={p.settings} meta onProduct={p.onProduct} />, '', '', true, metaKey(product, undefined))}
                          </Fragment>,
                        ]
                      : []),
                    ...groups
                      .filter(Boolean)
                      .map(group =>
                        group.rows[0] ? (
                          <Fragment key={metaKey(product, p.settings.fit ? group.fit.label : undefined)}>
                            {dataRow(product, group, group.rows[0], cols, true, true, '', metaKey(product, p.settings.fit ? group.fit.label : undefined))}
                          </Fragment>
                        ) : null,
                      ),
                  ];
                })}
              </tbody>
            </table>
          </section>
        );
      })}
    </div>
  ) : null;

  if (!plan || !model || !view || !current) {
    return (
      <>
        {measurement}
        <InventoryMatrixSkeleton label="正在整理库存…" />
      </>
    );
  }

  const measuredFixedWidth = current.fixed.reduce((sum, width) => sum + width, 0);
  const sizeEnvelope = model.sections.reduce((max, section) => Math.max(max, section.sizeExtent), Math.max(0, view.width - measuredFixedWidth));
  const envelopeWidth = measuredFixedWidth + sizeEnvelope;

  return (
    <>
      {measurement}
      <div
        ref={host}
        className="inv-mx-host"
        data-inventory-windowed="measured"
        style={{ height: plan.height, position: 'relative', width: '100%' }}
        onMouseOver={e => {
          const cell = (e.target as Element | null)?.closest?.('[data-size-id]') as HTMLElement | null;
          const sec = cell?.closest<HTMLElement>('[data-section-key]');
          setColHover(cell?.dataset.sizeId && sec?.dataset.sectionKey ? { sectionKey: sec.dataset.sectionKey, sizeId: cell.dataset.sizeId } : null);
        }}
        onMouseLeave={() => setColHover(null)}
      >
        {plan.sections.map(entry => {
          const product = entry.section.products[0]!;
          const availablePadding = Math.max(0, sizeEnvelope - entry.section.sizeExtent);
          const before = Math.min(availablePadding, Math.max(0, view.scrollLeft - inventorySectionScrollLeft(view, entry.section.sizeExtent)));
          const padding: SectionPadding = [before, availablePadding - before];
          const paddingCount = padding.filter(pixels => pixels > 0).length;
          return (
            <section
              className="inv-mx-section"
              data-matrix-compact={compact || undefined}
              data-section-key={entry.section.key}
              data-inventory-size-group={product.sizeGroup.label}
              key={entry.section.key}
              style={{ ...geometryStyle(envelopeWidth, view.width), position: 'absolute', top: entry.top, left: 0 }}
            >
              <div className="inv-mx-group-bar" hidden={!p.settings.sizeDescription}>
                <div className="inv-mx-group-bar-inner">
                  <strong>{product.sizeGroup.label}</strong>
                  <small>{product.sizes.map(x => x.label).join(' / ')}</small>
                </div>
              </div>
              <table className="inv-mx-table">
                {colgroup(entry.columns, padding)}
                {header(entry.columns, padding, false)}
                <tbody>
                  {entry.body.map(part =>
                    part.kind === 'gap' ? (
                      <tr key={'gap' + part.start} aria-hidden>
                        <td colSpan={product.sizes.length + 5 + paddingCount} style={{ height: part.height, minWidth: 0, padding: 0, border: 0 }} />
                      </tr>
                    ) : (
                      <Fragment key={part.row.key}>{renderRow(part.row, entry.columns, padding)}</Fragment>
                    ),
                  )}
                </tbody>
              </table>
            </section>
          );
        })}
      </div>
    </>
  );
}

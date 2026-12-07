import { inventorySourceRowVisible } from '../index.ts';
import type { InventoryCellTarget, InventoryColorFit, InventoryPageView, InventoryProduct, InventoryRow, InventorySize, StockCell } from '../index.ts';

export interface InventoryWindowLayout { readonly hideKnownZeroRows?: boolean; readonly heights: Readonly<Record<InventoryWindowRow['kind'], number>>; readonly measuredRowHeight?: (row: InventoryWindowRowContent) => number | undefined; readonly sizeWidth: number | ((size: InventorySize, index: number, sectionKey: string) => number); readonly subtotal: boolean; readonly total: boolean; readonly hideFit?: boolean; readonly collapsedProducts: ReadonlySet<string>; readonly collapsedColors: ReadonlySet<string> }
interface RowBase { readonly key: string; readonly index: number; readonly sectionIndex: number; readonly top: number; readonly height: number }
export type InventoryWindowRow =
  | (RowBase & { readonly kind: 'section-description' | 'section-header' })
  | (RowBase & { readonly kind: 'warehouse'; readonly product: InventoryProduct; readonly group: InventoryColorFit; readonly source: InventoryRow; readonly groupKey: string; readonly rowIndexInGroup: number; readonly firstInProduct: boolean; readonly firstInColorFit: boolean })
  | (RowBase & { readonly kind: 'color-total'; readonly product: InventoryProduct; readonly group: InventoryColorFit; readonly groupKey: string; readonly reason: 'collapsed' | 'subtotal'; readonly firstInProduct: boolean; readonly firstInColorFit: boolean })
  | (RowBase & { readonly kind: 'product-total'; readonly product: InventoryProduct; readonly reason: 'collapsed' | 'total'; readonly firstInProduct: boolean });
export interface InventoryWindowSection { readonly key: string; readonly index: number; readonly products: readonly InventoryProduct[]; readonly sizes: readonly InventorySize[]; readonly startRow: number; readonly endRow: number; readonly top: number; readonly height: number; readonly headerHeight: number; readonly headerRow: number; readonly headerTop: number; readonly sizeExtent: number }
export interface InventoryWindowViewport { readonly scrollLeft: number; readonly scrollTop: number; readonly width: number; readonly height: number; readonly fixedLeadingWidth: number; readonly fixedTrailingWidth: number; readonly stickyHeaderOffset: number; readonly overscanRows: number; readonly overscanColumns: number }
export interface AxisWindow { readonly start: number; readonly end: number; readonly before: number; readonly after: number; readonly totalExtent: number }
export interface InventoryWindowColumn { readonly index: number; readonly size: InventorySize; readonly left: number; readonly width: number }
export interface InventorySectionWindow { readonly section: InventoryWindowSection; readonly range: AxisWindow; readonly columns: readonly InventoryWindowColumn[]; readonly fixedLeadingWidth: number; readonly fixedTrailingWidth: number }
export interface InventoryViewportWindow { readonly range: AxisWindow; readonly rows: readonly InventoryWindowRow[]; readonly sections: readonly InventorySectionWindow[]; readonly stickyHeader: { readonly row: InventoryWindowRow; readonly section: InventoryWindowSection; readonly top: number } | null }
export interface InventoryLogicalCell { readonly productId: string; readonly colorId: string; readonly fitId: string; readonly warehouseId: string; readonly sizeId: string }
export interface InventoryCellLocation { readonly address: InventoryLogicalCell; readonly product: InventoryProduct; readonly group: InventoryColorFit; readonly source: InventoryRow; readonly size: InventorySize; readonly cell: StockCell; readonly sectionIndex: number; readonly columnIndex: number; readonly rowIndex: number | null; readonly reveal: { readonly productId: string | null; readonly colorFitKey: string | null } }
export type InventoryScrollPlan = { readonly kind: 'hidden'; readonly location: InventoryCellLocation } | { readonly kind: 'visible'; readonly location: InventoryCellLocation; readonly scrollTop: number; readonly scrollLeft: number };
export type ScrollAlignment = 'nearest' | 'start' | 'center' | 'end';
export type InventoryFocusDirection = 'left' | 'right' | 'up' | 'down' | 'row-start' | 'row-end';
export interface InventoryScrollAnchor { readonly rowKey: string; readonly sectionKey: string; readonly productId: string | null; readonly colorFitKey: string | null; readonly offsetWithinRow: number; readonly insetBelowChrome: number; readonly headerContext: { readonly sectionKey: string; readonly mode: 'pinned' | 'push-off' } | null }
export type InventoryWindowRowContent = InventoryWindowRow extends infer Row ? Row extends InventoryWindowRow ? Omit<Row, keyof RowBase> & Pick<Row, 'key'> : never : never;

export const MAX_INVENTORY_OVERSCAN = 100;
export const validateInventoryWindowViewport = (v: InventoryWindowViewport) => validateViewport(v);
export const inventoryColorFitKey = (productId: string, colorId: string, fitId: string) => JSON.stringify([productId, colorId, fitId]);
export const inventorySectionKey = (product: InventoryProduct) => JSON.stringify([product.sizeGroup.id, product.sizes.map(s => [s.id, s.label])]);
const warehouseKey = (groupKey: string, warehouseId: string) => JSON.stringify([groupKey, warehouseId]);
interface SectionIndex { readonly section: InventoryWindowSection; readonly offsets: readonly number[]; readonly sizeIndices: ReadonlyMap<string, number>; readonly warehouseRows: readonly number[] }
interface GroupIndex { readonly product: InventoryProduct; readonly group: InventoryColorFit; readonly sectionIndex: number; readonly warehouses: ReadonlyMap<string, InventoryRow>; readonly displayKey: string }

export class InventoryWindowModel {
  readonly data: InventoryPageView; readonly rows: readonly InventoryWindowRow[]; readonly sections: readonly InventoryWindowSection[]; readonly totalHeight: number;
  readonly metadata: { readonly productCount: number; readonly groupCount: number; readonly indexedWarehouseRows: number; readonly rowCount: number; readonly columnCount: number; readonly allocatedCellDescriptors: 0 };
  readonly #rowOffsets: readonly number[]; readonly #sectionIndices: readonly SectionIndex[]; readonly #groups: ReadonlyMap<string, GroupIndex>; readonly #visibleWarehouses: ReadonlyMap<string, number>;
  readonly #rowIndices: ReadonlyMap<string, number>; readonly #productFirstRows: ReadonlyMap<string, number>; readonly #collapsedProducts: ReadonlySet<string>; readonly #collapsedColors: ReadonlySet<string>;
  readonly #hideFit: boolean; readonly #displayGroups: ReadonlyMap<string, readonly GroupIndex[]>;

  constructor(data: InventoryPageView, layout: InventoryWindowLayout) {
    for (const k of ['section-header', 'warehouse', 'color-total', 'product-total'] as const) positive(layout.heights[k], 'row height');
    nonnegative(layout.heights['section-description'], 'optional section description height');
    this.data = data; this.#collapsedProducts = new Set(layout.collapsedProducts); this.#collapsedColors = new Set(layout.collapsedColors); this.#hideFit = layout.hideFit === true;
    const grouped = new Map<string, InventoryProduct[]>();
    for (const p of data.products) { const k = inventorySectionKey(p), arr = grouped.get(k); if (arr) arr.push(p); else grouped.set(k, [p]); }
    const rows: InventoryWindowRow[] = [], offsets = [0], sectionIndices: SectionIndex[] = [], groups = new Map<string, GroupIndex>(), visibleWarehouses = new Map<string, number>(), productFirstRows = new Map<string, number>();
    let indexedWarehouseRows = 0, columnCount = 0;
    const append = (sectionIndex: number, row: InventoryWindowRowContent) => {
      const h = layout.measuredRowHeight?.(row) ?? layout.heights[row.kind]; positive(h, 'row height');
      const top = offsets[offsets.length - 1]!, bottom = top + h;
      if (!Number.isSafeInteger(Math.ceil(bottom))) throw new RangeError('Row extent exceeds safe geometry.');
      rows.push(Object.freeze({ ...row, index: rows.length, sectionIndex, top, height: h }) as InventoryWindowRow); offsets.push(bottom);
    };
    for (const [key, products] of grouped) {
      const index = sectionIndices.length, startRow = rows.length, top = offsets[offsets.length - 1]!, sizes = products[0]!.sizes, sizeOffsets = [0], sizeIndices = new Map<string, number>();
      for (const [si, sz] of sizes.entries()) {
        const w = typeof layout.sizeWidth === 'number' ? layout.sizeWidth : layout.sizeWidth(sz, si, key); positive(w, 'size width');
        const right = sizeOffsets[sizeOffsets.length - 1]! + w;
        if (!Number.isSafeInteger(Math.ceil(right))) throw new RangeError('Column extent exceeds safe geometry.');
        sizeOffsets.push(right); sizeIndices.set(sz.id, si);
      }
      columnCount += sizes.length;
      const warehouseRows: number[] = [];
      if (layout.heights['section-description'] > 0) append(index, { kind: 'section-description', key: JSON.stringify(['section-description', key]) });
      const headerRow = rows.length, headerTop = offsets[offsets.length - 1]!;
      append(index, { kind: 'section-header', key: JSON.stringify(['section', key]) });
      for (const product of products) {
        const collapsed = this.#collapsedProducts.has(product.id), productStart = rows.length;
        for (const group of product.colorFits) {
          const gk = inventoryColorFitKey(product.id, group.color.id, group.fit.id), dk = this.#hideFit ? JSON.stringify([product.id, group.color.id, null]) : gk;
          groups.set(gk, { product, group, sectionIndex: index, warehouses: new Map(group.rows.map(r => [r.warehouse.id, r])), displayKey: dk });
          indexedWarehouseRows += group.rows.length;
        }
        const dg = new Map<string, InventoryColorFit[]>();
        for (const g of product.colorFits) { const k = this.#hideFit ? g.color.id : inventoryColorFitKey(product.id, g.color.id, g.fit.id), arr = dg.get(k); if (arr) arr.push(g); else dg.set(k, [g]); }
        for (const related of dg.values()) {
          const group = related[0]!, groupKey = this.#hideFit ? JSON.stringify([product.id, group.color.id, null]) : inventoryColorFitKey(product.id, group.color.id, group.fit.id);
          const displayRows = [...new Map(related.flatMap(part => part.rows.filter(r => !layout.hideKnownZeroRows || inventorySourceRowVisible(r)).map(r => [r.warehouse.id, r] as const))).values()];
          if (layout.hideKnownZeroRows && !displayRows.length || collapsed) continue;
          if (this.#collapsedColors.has(groupKey)) {
            append(index, { kind: 'color-total', key: JSON.stringify(['color-total', groupKey]), product, group, groupKey, reason: 'collapsed', firstInProduct: rows.length === productStart, firstInColorFit: true });
          } else {
            for (const [ri, source] of displayRows.entries()) {
              for (const part of related) { const k = inventoryColorFitKey(product.id, part.color.id, part.fit.id); if (groups.get(k)!.warehouses.has(source.warehouse.id)) visibleWarehouses.set(warehouseKey(k, source.warehouse.id), rows.length); }
              warehouseRows.push(rows.length);
              append(index, { kind: 'warehouse', key: JSON.stringify(['warehouse', product.id, group.color.id, this.#hideFit ? null : group.fit.id, source.warehouse.id]), product, group, source, groupKey, rowIndexInGroup: ri, firstInProduct: rows.length === productStart, firstInColorFit: ri === 0 });
            }
            if (layout.subtotal) append(index, { kind: 'color-total', key: JSON.stringify(['color-total', groupKey]), product, group, groupKey, reason: 'subtotal', firstInProduct: rows.length === productStart, firstInColorFit: displayRows.length === 0 });
          }
        }
        if (collapsed || layout.total) append(index, { kind: 'product-total', key: JSON.stringify(['product-total', product.id]), product, reason: collapsed ? 'collapsed' : 'total', firstInProduct: rows.length === productStart });
        if (rows.length > productStart) productFirstRows.set(product.id, productStart);
      }
      const section = Object.freeze({ key, index, products: Object.freeze(products), sizes, startRow, endRow: rows.length, top, height: offsets[offsets.length - 1]! - top, headerHeight: rows[headerRow]!.height, headerRow, headerTop, sizeExtent: sizeOffsets[sizeOffsets.length - 1]! });
      sectionIndices.push({ section, offsets: sizeOffsets, sizeIndices, warehouseRows });
    }
    this.rows = Object.freeze(rows); this.sections = Object.freeze(sectionIndices.map(e => e.section)); this.totalHeight = offsets[offsets.length - 1]!;
    this.#rowOffsets = offsets; this.#sectionIndices = sectionIndices; this.#groups = groups; this.#visibleWarehouses = visibleWarehouses; this.#rowIndices = new Map(rows.map(r => [r.key, r.index])); this.#productFirstRows = productFirstRows;
    const displayGroups = new Map<string, GroupIndex[]>();
    for (const e of groups.values()) { const arr = displayGroups.get(e.displayKey); if (arr) arr.push(e); else displayGroups.set(e.displayKey, [e]); }
    this.#displayGroups = displayGroups;
    this.metadata = Object.freeze({ productCount: data.products.length, groupCount: groups.size, indexedWarehouseRows, rowCount: rows.length, columnCount, allocatedCellDescriptors: 0 });
  }
  window(vp: InventoryWindowViewport, clampSectionsX = false): InventoryViewportWindow {
    validateViewport(vp);
    const range = axisWindow(this.#rowOffsets, vp.scrollTop, vp.height, vp.overscanRows), rows = this.rows.slice(range.start, range.end), pinned = this.#stickyHeader(vp);
    const ids = new Set(rows.map(r => r.sectionIndex)); if (pinned) ids.add(pinned.section.index);
    const sections = [...ids].sort((a, b) => a - b).map(idx => {
      const e = this.#sectionIndices[idx]!, sl = clampSectionsX ? inventorySectionScrollLeft(vp, e.section.sizeExtent) : vp.scrollLeft;
      const r = axisWindow(e.offsets, sl, Math.max(0, vp.width - vp.fixedLeadingWidth - vp.fixedTrailingWidth), vp.overscanColumns), columns: InventoryWindowColumn[] = [];
      for (let i = r.start; i < r.end; i++) columns.push({ index: i, size: e.section.sizes[i]!, left: e.offsets[i]!, width: e.offsets[i + 1]! - e.offsets[i]! });
      return { section: e.section, range: r, columns, fixedLeadingWidth: vp.fixedLeadingWidth, fixedTrailingWidth: vp.fixedTrailingWidth };
    });
    return { range, rows, sections, stickyHeader: pinned };
  }
  column(sectionIndex: number, index: number): InventoryWindowColumn | null {
    const e = this.#sectionIndices[sectionIndex], size = e?.section.sizes[index];
    return e && size ? { index, size, left: e.offsets[index]!, width: e.offsets[index + 1]! - e.offsets[index]! } : null;
  }
  resolveCell(a: InventoryLogicalCell): InventoryCellLocation | null {
    const gk = inventoryColorFitKey(a.productId, a.colorId, a.fitId), e = this.#groups.get(gk); if (!e) return null;
    const source = e.warehouses.get(a.warehouseId), col = this.#sectionIndices[e.sectionIndex]!.sizeIndices.get(a.sizeId);
    if (!source || col === undefined) return null;
    const cell = source.cells[a.sizeId]; if (!cell) throw new TypeError('Unvalidated inventory cell: missing is never zero.');
    return { address: a, product: e.product, group: e.group, source, size: e.product.sizes[col]!, cell, sectionIndex: e.sectionIndex, columnIndex: col, rowIndex: this.#visibleWarehouses.get(warehouseKey(gk, a.warehouseId)) ?? null, reveal: { productId: this.#collapsedProducts.has(a.productId) ? a.productId : null, colorFitKey: this.#collapsedColors.has(e.displayKey) ? e.displayKey : null } };
  }
  #displayAddress(a: InventoryLogicalCell): InventoryLogicalCell | null {
    if (!this.#hideFit) { const c = this.resolveCell(a)?.cell; return c && c.skuId !== null ? a : null; }
    const parts = this.#displayGroups.get(JSON.stringify([a.productId, a.colorId, null])) ?? [];
    for (const e of [...parts.filter(p => p.group.fit.id === a.fitId), ...parts.filter(p => p.group.fit.id !== a.fitId)]) {
      const c = e.warehouses.get(a.warehouseId)?.cells[a.sizeId]; if (c && c.skuId !== null) return { ...a, fitId: e.group.fit.id };
    }
    return null;
  }
  cellTarget(a: InventoryLogicalCell): InventoryCellTarget | null {
    const c = this.resolveCell(a);
    return !c || c.cell.skuId === null ? null : { productId: c.product.id, productLabel: `${c.product.code} ${c.product.name}`, color: c.group.color, fit: c.group.fit, size: c.size, warehouse: c.source.warehouse, skuId: c.cell.skuId, readReference: this.data.readReference };
  }
  moveFocus(a: InventoryLogicalCell, dir: InventoryFocusDirection, steps = 1): InventoryLogicalCell | null {
    if (!Number.isSafeInteger(steps) || steps < 1) throw new RangeError('Focus steps must be a positive integer.');
    const loc = this.resolveCell(a); if (!loc || loc.rowIndex === null) return null;
    const sec = this.#sectionIndices[loc.sectionIndex]!; let cur = a;
    for (let s = 0; s < steps; s++) {
      let next: InventoryLogicalCell | null = null;
      if (dir === 'left' || dir === 'right' || dir === 'row-start' || dir === 'row-end') {
        const from = sec.sizeIndices.get(cur.sizeId)!, rev = dir === 'left' || dir === 'row-end', start = dir === 'row-start' ? 0 : dir === 'row-end' ? sec.section.sizes.length - 1 : from + (rev ? -1 : 1);
        for (let i = start; i >= 0 && i < sec.section.sizes.length; i += rev ? -1 : 1) { const cand = this.#displayAddress({ ...cur, sizeId: sec.section.sizes[i]!.id }); if (cand) { next = cand; break; } }
      } else {
        const ri = this.resolveCell(cur)!.rowIndex!, start = bound(sec.warehouseRows, ri, false), delta = dir === 'up' ? -1 : 1;
        for (let i = start + delta; i >= 0 && i < sec.warehouseRows.length; i += delta) {
          const row = this.rows[sec.warehouseRows[i]!]!; if (row.kind !== 'warehouse') throw new Error('Invalid warehouse row index.');
          const cand = this.#displayAddress({ productId: row.product.id, colorId: row.group.color.id, fitId: this.#hideFit ? cur.fitId : row.group.fit.id, warehouseId: row.source.warehouse.id, sizeId: cur.sizeId });
          if (cand) { next = cand; break; }
        }
      }
      if (!next) break; cur = next;
    }
    return cur;
  }
  scrollToCell(a: InventoryLogicalCell, vp: InventoryWindowViewport, align: ScrollAlignment = 'nearest'): InventoryScrollPlan | null {
    validateViewport(vp); const loc = this.resolveCell(a); if (!loc) return null; if (loc.rowIndex === null) return { kind: 'hidden', location: loc };
    const row = this.rows[loc.rowIndex]!, sec = this.#sectionIndices[loc.sectionIndex]!, left = sec.offsets[loc.columnIndex]!;
    return { kind: 'visible', location: loc, scrollTop: alignScroll(vp.scrollTop, row.top, row.height, vp.height, vp.stickyHeaderOffset + sec.section.headerHeight, this.totalHeight, align), scrollLeft: alignScroll(vp.scrollLeft, left, sec.offsets[loc.columnIndex + 1]! - left, Math.max(0, vp.width - vp.fixedLeadingWidth - vp.fixedTrailingWidth), 0, sec.section.sizeExtent, align) };
  }
  captureScrollAnchor(vp: InventoryWindowViewport): InventoryScrollAnchor | null {
    validateViewport(vp); if (!this.rows.length || vp.height === 0) return null;
    const hdr = this.#stickyHeader(vp), edge = Math.max(vp.stickyHeaderOffset, hdr ? hdr.top + hdr.section.headerHeight : 0), pos = vp.scrollTop + edge;
    const row = this.rows[Math.min(this.rows.length - 1, Math.max(0, bound(this.#rowOffsets, pos, true) - 1))]!;
    return { rowKey: row.key, sectionKey: this.sections[row.sectionIndex]!.key, productId: 'product' in row ? row.product.id : null, colorFitKey: row.kind === 'warehouse' || row.kind === 'color-total' ? row.groupKey : null, offsetWithinRow: Math.min(row.height, Math.max(0, pos - row.top)), insetBelowChrome: edge - vp.stickyHeaderOffset, headerContext: hdr ? { sectionKey: hdr.section.key, mode: hdr.top < vp.stickyHeaderOffset ? 'push-off' : 'pinned' } : null };
  }
  restoreScrollAnchor(anchor: InventoryScrollAnchor, vp: InventoryWindowViewport): number | null {
    validateViewport(vp); nonnegative(anchor.offsetWithinRow, 'anchor offset'); nonnegative(anchor.insetBelowChrome, 'anchor inset');
    let idx = this.#rowIndices.get(anchor.rowKey); const exact = idx !== undefined;
    if (idx === undefined && anchor.colorFitKey) idx = this.#rowIndices.get(JSON.stringify(['color-total', anchor.colorFitKey]));
    if (idx === undefined && anchor.productId) idx = this.#productFirstRows.get(anchor.productId);
    if (idx === undefined) idx = this.sections.find(s => s.key === anchor.sectionKey)?.startRow;
    if (idx === undefined) return null;
    const row = this.rows[idx]!, hdr = anchor.headerContext ? this.sections.find(s => s.key === anchor.headerContext!.sectionKey) ?? this.sections[row.sectionIndex]! : null;
    const inset = vp.stickyHeaderOffset + (!hdr ? 0 : anchor.headerContext!.mode === 'pinned' ? hdr.headerHeight : Math.min(anchor.insetBelowChrome, hdr.headerHeight));
    return Math.min(Math.max(0, this.totalHeight - vp.height), Math.max(0, row.top + (exact ? Math.min(row.height, anchor.offsetWithinRow) : 0) - inset));
  }
  #stickyHeader(vp: InventoryWindowViewport): InventoryViewportWindow['stickyHeader'] {
    const pos = vp.scrollTop + vp.stickyHeaderOffset; let lo = 0, hi = this.sections.length;
    while (lo < hi) { const mid = (lo + hi) >>> 1; if (this.sections[mid]!.top <= pos) lo = mid + 1; else hi = mid; }
    const sec = this.sections[lo - 1];
    if (!sec || pos < sec.headerTop || pos >= sec.top + sec.height || vp.height === 0) return null;
    return { row: this.rows[sec.headerRow]!, section: sec, top: Math.min(vp.stickyHeaderOffset, sec.top + sec.height - vp.scrollTop - sec.headerHeight) };
  }
}
export const inventorySectionScrollLeft = (vp: InventoryWindowViewport, sizeExtent: number) => Math.min(vp.scrollLeft, Math.max(0, sizeExtent - Math.max(0, vp.width - vp.fixedLeadingWidth - vp.fixedTrailingWidth)));
const positive = (v: number, n: string) => { if (!Number.isFinite(v) || v <= 0) throw new RangeError(`${n} must be finite and positive.`); };
const nonnegative = (v: number, n: string) => { if (!Number.isFinite(v) || v < 0) throw new RangeError(`${n} must be finite and nonnegative.`); };
function validateViewport(vp: InventoryWindowViewport) {
  for (const f of ['scrollLeft', 'scrollTop', 'width', 'height', 'fixedLeadingWidth', 'fixedTrailingWidth', 'stickyHeaderOffset'] as const) nonnegative(vp[f], f);
  for (const v of [vp.overscanRows, vp.overscanColumns]) if (!Number.isSafeInteger(v) || v < 0 || v > MAX_INVENTORY_OVERSCAN) throw new RangeError(`Overscan must be an integer from 0 to ${MAX_INVENTORY_OVERSCAN}.`);
}
function bound(values: readonly number[], target: number, upper: boolean): number {
  let lo = 0, hi = values.length;
  while (lo < hi) { const mid = (lo + hi) >>> 1; if (upper ? values[mid]! <= target : values[mid]! < target) lo = mid + 1; else hi = mid; }
  return lo;
}
function axisWindow(offsets: readonly number[], scroll: number, vp: number, overscan: number): AxisWindow {
  const count = offsets.length - 1, totalExtent = offsets[count]!, pos = Math.min(scroll, totalExtent), vs = Math.min(count, Math.max(0, bound(offsets, pos, true) - 1));
  if (!count || vp === 0 || pos >= totalExtent) return { start: vs, end: vs, before: offsets[vs]!, after: totalExtent - offsets[vs]!, totalExtent };
  const ve = Math.min(count, bound(offsets, Math.min(totalExtent, pos + vp), false)), start = Math.max(0, vs - overscan), end = Math.min(count, ve + overscan);
  return { start, end, before: offsets[start]!, after: totalExtent - offsets[end]!, totalExtent };
}
function alignScroll(cur: number, start: number, extent: number, vp: number, inset: number, total: number, align: ScrollAlignment): number {
  const avail = Math.max(0, vp - inset);
  let target = cur;
  if (align === 'start' || extent > avail) target = start - inset;
  else if (align === 'center') target = start - inset - (avail - extent) / 2;
  else if (align === 'end') target = start + extent - vp;
  else if (start < cur + inset) target = start - inset;
  else if (start + extent > cur + vp) target = start + extent - vp;
  return Math.min(Math.max(0, total - vp), Math.max(0, target));
}
export type InventoryColumnPart = { readonly kind: 'column'; readonly column: InventoryWindowColumn } | { readonly kind: 'gap'; readonly start: number; readonly count: number; readonly width: number };
export type InventoryBodyPart = { readonly kind: 'row'; readonly row: InventoryWindowRow } | { readonly kind: 'gap'; readonly start: number; readonly height: number };
export interface InventoryRenderSection { readonly section: InventoryWindowSection; readonly top: number; readonly columns: readonly InventoryColumnPart[]; readonly body: readonly InventoryBodyPart[] }
export interface InventoryRenderPlan { readonly height: number; readonly sections: readonly InventoryRenderSection[] }

export function inventoryModelViewport(m: InventoryWindowModel, vp: InventoryWindowViewport, gap: number): InventoryWindowViewport {
  validateGap(m, gap); validateInventoryWindowViewport(vp);
  if (!Number.isFinite(vp.scrollTop + vp.height)) throw new RangeError('Viewport extent must remain finite.');
  const top = toModelPos(m, vp.scrollTop, gap);
  return { ...vp, scrollTop: top, height: Math.max(0, toModelPos(m, vp.scrollTop + vp.height, gap) - top) };
}
export function inventoryDOMScrollTop(m: InventoryWindowModel, top: number, gap: number): number {
  validateGap(m, gap);
  if (!Number.isFinite(top) || top < 0) throw new RangeError('Scroll position must be finite and nonnegative.');
  let idx = 0; for (const s of m.sections) { if (s.top > top) break; idx = s.index; }
  const res = top + idx * gap; if (!Number.isSafeInteger(Math.ceil(res))) throw new RangeError('Scroll extent exceeds safe geometry.'); return res;
}
export function createInventoryRenderPlan(m: InventoryWindowModel, vp: InventoryWindowViewport, gap: number, focus: InventoryLogicalCell | null = null, opts?: { readonly clampSectionsX?: boolean }): InventoryRenderPlan {
  const win = m.window(inventoryModelViewport(m, vp, gap), opts?.clampSectionsX), focused = focus ? m.resolveCell(focus) : null;
  const ids = new Set(win.sections.map(e => e.section.index)); if (focused?.rowIndex !== null && focused?.rowIndex !== undefined) ids.add(focused.sectionIndex);
  const sections = [...ids].sort((a, b) => a - b).map(idx => {
    const sec = m.sections[idx]!, vis = win.sections.find(e => e.section.index === idx), cols = new Map(vis?.columns.map(c => [c.index, c]));
    if (focused?.sectionIndex === idx && focused.rowIndex !== null) { const c = m.column(idx, focused.columnIndex)!; cols.set(c.index, c); }
    const parts: InventoryColumnPart[] = []; let nc = 0, left = 0;
    for (const c of [...cols.values()].sort((a, b) => a.index - b.index)) {
      if (c.index > nc) parts.push({ kind: 'gap', start: nc, count: c.index - nc, width: c.left - left });
      parts.push({ kind: 'column', column: c }); nc = c.index + 1; left = c.left + c.width;
    }
    if (nc < sec.sizes.length) parts.push({ kind: 'gap', start: nc, count: sec.sizes.length - nc, width: sec.sizeExtent - left });
    const rows = new Map(win.rows.filter(r => r.sectionIndex === idx && r.index > sec.headerRow).map(r => [r.index, r]));
    if (focused?.sectionIndex === idx && focused.rowIndex !== null) rows.set(focused.rowIndex, m.rows[focused.rowIndex]!);
    const body: InventoryBodyPart[] = []; let top = sec.headerTop + sec.headerHeight, nr = sec.headerRow + 1;
    for (const r of [...rows.values()].sort((a, b) => a.index - b.index)) {
      if (r.top > top) body.push({ kind: 'gap', start: nr, height: r.top - top });
      body.push({ kind: 'row', row: r }); top = r.top + r.height; nr = r.index + 1;
    }
    if (top < sec.top + sec.height) body.push({ kind: 'gap', start: nr, height: sec.top + sec.height - top });
    return { section: sec, top: sec.top + idx * gap, columns: parts, body };
  });
  return { height: m.totalHeight + m.sections.length * gap, sections };
}
function validateGap(m: InventoryWindowModel, gap: number) {
  if (!Number.isFinite(gap) || gap < 0) throw new RangeError('Measured section gap must be finite and nonnegative.');
  if (!Number.isSafeInteger(Math.ceil(m.totalHeight + m.sections.length * gap))) throw new RangeError('Section extent exceeds safe geometry.');
}
function toModelPos(m: InventoryWindowModel, top: number, gap: number): number {
  let lo = 0, hi = m.sections.length;
  while (lo < hi) { const mid = Math.floor((lo + hi) / 2); if (m.sections[mid]!.top + mid * gap <= top) lo = mid + 1; else hi = mid; }
  const s = m.sections[Math.max(0, lo - 1)];
  return s ? Math.min(s.top + s.height, Math.max(s.top, top - s.index * gap)) : 0;
}

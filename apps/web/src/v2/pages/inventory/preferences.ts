import { hasAnyStaffRole, type RoleSubject } from '../../../../../../packages/domain/src/roles.ts';
import {
  defaultDisplaySettings,
  emptyInventoryFilter,
  type Candidate,
  type InventoryDisplaySettings,
  type InventoryFilter,
  type InventoryPageSize,
  type InventoryParameters,
  type InventoryProduct,
  type Selection,
} from '../../../inventory/contracts.ts';
import { inventorySourceRowVisible } from '../../../inventory/display-projection.ts';
import type { InventoryLedgerEntry } from '../../../inventory/ledger-contracts.ts';
import { inventoryColorFitKey } from '../../../inventory/windowing/model.ts';
import type { ProductionHostConfiguration } from '../../../production-host/configuration.ts';
import type { UiFilterChoice } from '../../ui/filters.tsx';

export interface InventoryRouteState {
  readonly mode: 'list';
  readonly productContext?: Selection;
}

const DISPLAY_PREF_PREFIX = 'naijue:inventory-display:v1:';
const LAST_QUERY_PREFIX = 'naijue:inventory-last-query:v2:';

export function readInventoryDisplayPreferences(accountId: string): InventoryDisplaySettings {
  const result = { ...defaultDisplaySettings };
  try {
    const raw: unknown = JSON.parse(localStorage.getItem(DISPLAY_PREF_PREFIX + accountId) ?? 'null');
    if (raw && typeof raw === 'object') {
      for (const name of Object.keys(defaultDisplaySettings) as (keyof InventoryDisplaySettings)[]) {
        const value = (raw as Record<string, unknown>)[name];
        if (typeof value === 'boolean') result[name] = value;
      }
    }
  } catch { /* ignore */ }
  return result;
}

export function saveInventoryDisplayPreferences(accountId: string, value: InventoryDisplaySettings): void {
  const safe = Object.fromEntries(
    (Object.keys(defaultDisplaySettings) as (keyof InventoryDisplaySettings)[]).map(name => [name, Boolean(value[name])]),
  );
  try { localStorage.setItem(DISPLAY_PREF_PREFIX + accountId, JSON.stringify(safe)); } catch { /* ignore */ }
}

export function effectiveInventoryDisplaySettings(raw: InventoryDisplaySettings, showSupplier: boolean): InventoryDisplaySettings {
  return showSupplier ? raw : { ...raw, supplier: false };
}

export function mergeInventoryDisplaySettingsUpdate(
  currentRaw: InventoryDisplaySettings,
  next: InventoryDisplaySettings,
  showSupplier: boolean,
): InventoryDisplaySettings {
  return showSupplier ? next : { ...next, supplier: currentRaw.supplier };
}

const isSelectionList = (value: unknown): value is Selection[] =>
  Array.isArray(value) && value.every(item => item && typeof item === 'object' && typeof (item as Selection).id === 'string' && (item as Selection).id.trim().length > 0 && typeof (item as Selection).label === 'string');

const isValidPageSize = (value: unknown): value is InventoryPageSize => value === 100 || value === 200 || value === 500;

export function readLastInventoryQuerySnapshot(accountId: string): InventoryParameters | null {
  try {
    const raw: unknown = JSON.parse(sessionStorage.getItem(LAST_QUERY_PREFIX + accountId) ?? 'null');
    if (!raw || typeof raw !== 'object') return null;
    const obj = raw as Partial<InventoryParameters>;
    if (!obj.filter || typeof obj.filter !== 'object' || typeof obj.page !== 'number' || !Number.isSafeInteger(obj.page) || obj.page < 1 || !isValidPageSize(obj.pageSize)) return null;
    const filterRecord = obj.filter as unknown as Record<string, unknown>;
    const normalized: Record<string, Selection[]> = {};
    for (const key of Object.keys(emptyInventoryFilter()) as (keyof InventoryFilter)[]) {
      const list = filterRecord[key];
      if (!isSelectionList(list)) return null;
      normalized[key] = list.map(item => ({ id: item.id, label: item.label }));
    }
    if (filterRecord.colors !== undefined) {
      if (!isSelectionList(filterRecord.colors)) return null;
      normalized.colors = filterRecord.colors.map(item => ({ id: item.id, label: item.label }));
    }
    return { filter: normalized as unknown as InventoryFilter, page: obj.page, pageSize: obj.pageSize };
  } catch { return null; }
}

export function saveLastInventoryQuerySnapshot(accountId: string, parameters: InventoryParameters | null): void {
  try {
    if (!parameters) sessionStorage.removeItem(LAST_QUERY_PREFIX + accountId);
    else sessionStorage.setItem(LAST_QUERY_PREFIX + accountId, JSON.stringify(parameters));
  } catch { /* ignore */ }
}

export function parseInventoryRouteHash(rawHash: string): InventoryRouteState {
  const clean = rawHash.replace(/^#/, '');
  const qIndex = clean.indexOf('?');
  if (qIndex < 0) return { mode: 'list' };
  try {
    const params = new URLSearchParams(clean.slice(qIndex + 1));
    const productId = (params.get('productId') ?? '').trim();
    if (!productId) return { mode: 'list' };
    const productLabel = (params.get('productLabel') ?? productId).trim() || productId;
    return { mode: 'list', productContext: { id: productId, label: productLabel } };
  } catch { return { mode: 'list' }; }
}

export function formatInventoryRouteHash(state: InventoryRouteState): string {
  if (!state.productContext?.id) return '#inventory';
  const params = new URLSearchParams({ productId: state.productContext.id });
  if (state.productContext.label && state.productContext.label !== state.productContext.id) params.set('productLabel', state.productContext.label);
  return `#inventory?${params.toString()}`;
}

export function normalizeFilterSelectionIds(
  ids: readonly string[],
  allChoiceCount: number,
  maxSelections = 100,
): { readonly ok: true; readonly ids: readonly string[] } | { readonly ok: false; readonly message: string } {
  const unique = [...new Set(ids)];
  if (allChoiceCount > 0 && unique.length >= allChoiceCount) return { ok: true, ids: [] };
  if (unique.length > maxSelections) return { ok: false, message: `单次最多选择 ${maxSelections} 项，已保留原选择；如需全选请直接清空该条件。` };
  return { ok: true, ids: unique };
}

export function buildCategoryFilterChoices(items: readonly Candidate[]): readonly UiFilterChoice[] {
  const activeItems = items.filter(item => !item.disabled);
  const byId = new Map(activeItems.map(item => [item.id, item]));
  const roots: Candidate[] = [];
  const childrenByParent = new Map<string, Candidate[]>();
  for (const item of activeItems) {
    if (!item.parentId || !byId.has(item.parentId)) {
      if (item.parentId && item.parentLabel) {
        const list = childrenByParent.get(item.parentId);
        if (list) list.push(item); else childrenByParent.set(item.parentId, [item]);
      } else roots.push(item);
    } else {
      const list = childrenByParent.get(item.parentId);
      if (list) list.push(item); else childrenByParent.set(item.parentId, [item]);
    }
  }
  const ordered: UiFilterChoice[] = [];
  const visited = new Set<string>();
  for (const root of roots) {
    visited.add(root.id);
    ordered.push({ value: root.id, label: root.label, search: root.label });
    for (const child of childrenByParent.get(root.id) ?? []) {
      visited.add(child.id);
      ordered.push({ value: child.id, label: child.label, display: child.label, meta: root.label, search: `${root.label} ${child.label}` });
    }
  }
  for (const item of activeItems) {
    if (visited.has(item.id)) continue;
    visited.add(item.id);
    ordered.push({ value: item.id, label: item.label, ...(item.parentLabel ? { meta: item.parentLabel, search: `${item.parentLabel} ${item.label}` } : { search: item.label }) });
  }
  return ordered;
}

export function canOpenLedgerSource(
  entry: InventoryLedgerEntry,
  subject: RoleSubject,
  routes: Pick<ProductionHostConfiguration['routes'], 'sales' | 'transfers'>,
): boolean {
  if (!entry.display?.sourceNumber) return false;
  const source = entry.source;
  if (source.kind === 'SALES') return Boolean(routes.sales) && source.salesId !== null;
  if (source.kind === 'TRANSFER') {
    return Boolean(routes.transfers) && source.transferId !== null && hasAnyStaffRole(subject, 'ADMIN', 'WAREHOUSE', 'SALESPERSON');
  }
  if (source.kind === 'PURCHASE') {
    return Boolean(routes.transfers) && source.purchaseId !== null && hasAnyStaffRole(subject, 'ADMIN', 'WAREHOUSE');
  }
  return false;
}

export interface ColorOptionSummary {
  readonly id: string;
  readonly label: string;
  readonly knownQuantity?: string;
}

export function collectPageColorSummaries(products: readonly InventoryProduct[]): readonly ColorOptionSummary[] {
  const byId = new Map<string, { label: string; sum: bigint }>();
  for (const product of products) {
    for (const group of product.colorFits) {
      if (!group.rows.some(inventorySourceRowVisible)) continue;
      const qty = BigInt(group.total.knownQuantity);
      const existing = byId.get(group.color.id);
      if (existing) existing.sum += qty;
      else byId.set(group.color.id, { label: group.color.label, sum: qty });
    }
  }
  return [...byId.entries()].map(([id, item]) => ({ id, label: item.label, knownQuantity: item.sum.toString() }));
}

export function collectAllColorFoldKeys(products: readonly InventoryProduct[], showFit: boolean): ReadonlySet<string> {
  const keys = new Set<string>();
  for (const product of products) {
    for (const group of product.colorFits) {
      if (!group.rows.some(inventorySourceRowVisible)) continue;
      keys.add(showFit ? inventoryColorFitKey(product.id, group.color.id, group.fit.id) : JSON.stringify([product.id, group.color.id, null]));
    }
  }
  return keys;
}

export function filterColorsSignature(filter: InventoryFilter): string {
  return JSON.stringify({
    products: filter.products.map(x => x.id),
    categories: filter.categories.map(x => x.id),
    warehouses: filter.warehouses.map(x => x.id),
    suppliers: filter.suppliers.map(x => x.id),
    fits: filter.fits.map(x => x.id),
    seasons: filter.seasons.map(x => x.id),
  });
}

export interface CategoryTreeLeaf {
  readonly id: string;
  readonly label: string;
}

export interface CategoryTreeNode {
  readonly id: string;
  readonly label: string;
  readonly children: readonly CategoryTreeLeaf[];
}

export function buildCategoryTree(items: readonly Candidate[]): readonly CategoryTreeNode[] {
  const active = items.filter(item => !item.disabled);
  const byId = new Map(active.map(item => [item.id, item]));
  const roots: Candidate[] = [];
  const childrenByParent = new Map<string, CategoryTreeLeaf[]>();

  for (const item of active) {
    if (item.parentId && byId.has(item.parentId)) {
      const list = childrenByParent.get(item.parentId);
      const leaf = { id: item.id, label: item.label };
      if (list) list.push(leaf);
      else childrenByParent.set(item.parentId, [leaf]);
    } else {
      roots.push(item);
    }
  }

  return roots.map(root => ({
    id: root.id,
    label: root.label,
    children: childrenByParent.get(root.id) ?? [],
  }));
}

export function isAllCategoryTreeSelected(
  ids: readonly string[],
  tree: readonly CategoryTreeNode[],
): boolean {
  if (tree.length === 0) return false;
  const set = new Set(ids);
  return tree.every(root => set.has(root.id));
}

export function normalizeCategoryTreeIds(
  rawIds: readonly string[],
  tree: readonly CategoryTreeNode[],
  collapseAll = true,
): readonly string[] {
  const set = new Set(rawIds);
  for (const root of tree) {
    if (set.has(root.id)) {
      for (const child of root.children) set.delete(child.id);
    } else if (root.children.length > 0 && root.children.every(child => set.has(child.id))) {
      for (const child of root.children) set.delete(child.id);
      set.add(root.id);
    }
  }
  if (collapseAll && tree.length > 0 && tree.every(root => set.has(root.id))) return [];
  return [...set];
}

export function toggleCategoryTreeParent(
  currentIds: readonly string[],
  parentId: string,
  tree: readonly CategoryTreeNode[],
  collapseAll = true,
): readonly string[] {
  const root = tree.find(node => node.id === parentId);
  if (!root) return currentIds;
  const set = new Set(currentIds);
  if (set.has(parentId)) {
    set.delete(parentId);
    for (const child of root.children) set.delete(child.id);
  } else {
    set.add(parentId);
    for (const child of root.children) set.delete(child.id);
  }
  return normalizeCategoryTreeIds([...set], tree, collapseAll);
}

export function toggleCategoryTreeChild(
  currentIds: readonly string[],
  parentId: string,
  childId: string,
  tree: readonly CategoryTreeNode[],
  collapseAll = true,
): readonly string[] {
  const root = tree.find(node => node.id === parentId);
  if (!root) return currentIds;
  const set = new Set(currentIds);
  if (set.has(parentId)) {
    set.delete(parentId);
    for (const child of root.children) {
      if (child.id !== childId) set.add(child.id);
    }
  } else if (set.has(childId)) {
    set.delete(childId);
  } else {
    set.add(childId);
  }
  return normalizeCategoryTreeIds([...set], tree, collapseAll);
}

export const INVENTORY_POPUP_ALIGN = { top: 4, bottom: 4 } as const;

export function computeVisibleTagCount(labels: readonly string[], containerWidth: number): number {
  if (labels.length <= 1) return labels.length;
  const available = Math.max(80, containerWidth - 44);
  let used = 0;
  let count = 0;
  for (let i = 0; i < labels.length; i++) {
    const label = labels[i]!;
    let charPx = 0;
    for (const ch of label) charPx += ch.charCodeAt(0) > 127 ? 12 : 7;
    const tagW = Math.min(Math.max(28, charPx + 14), available);
    const remaining = labels.length - (i + 1);
    const moreW = remaining > 0 ? 28 : 0;
    const gap = count > 0 ? 4 : 0;
    if (count > 0 && used + gap + tagW + moreW > available) break;
    used += gap + tagW;
    count++;
  }
  return Math.max(1, count);
}

export type InventoryViewLevel = 'warehouse' | 'color' | 'product';

export function resolveInventoryViewLevel(p: {
  productCount: number;
  foldProductsCount: number;
  foldColors: ReadonlySet<string>;
  allColorFoldKeys: ReadonlySet<string>;
}): InventoryViewLevel | null {
  if (p.productCount > 0 && p.foldProductsCount === p.productCount) return 'product';
  if (p.foldProductsCount === 0 && p.allColorFoldKeys.size > 0 && [...p.allColorFoldKeys].every(k => p.foldColors.has(k))) {
    return 'color';
  }
  if (p.foldProductsCount === 0 && p.foldColors.size === 0) return 'warehouse';
  return null;
}

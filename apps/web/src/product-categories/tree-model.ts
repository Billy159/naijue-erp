import type { CategoryOrderCommand } from '../../../../packages/application/src/catalogue-maintenance-service.ts';
import type { CatalogueSettingsCategory } from '../product-settings/index.ts';

export interface CategoryTreeIndex { readonly byId: ReadonlyMap<string, CatalogueSettingsCategory>; readonly children: ReadonlyMap<string | null, readonly CatalogueSettingsCategory[]> }
export interface CategoryTreeRow { readonly item: CatalogueSettingsCategory; readonly depth: number; readonly position: number; readonly siblings: number; readonly expanded: boolean }
export function categoryTreeIndex(items: readonly CatalogueSettingsCategory[]): CategoryTreeIndex {
  const byId = new Map(items.map(i => [i.id, i])), children = new Map<string | null, CatalogueSettingsCategory[]>();
  for (const i of items) { const list = children.get(i.parentId) ?? []; list.push(i); children.set(i.parentId, list); }
  for (const list of children.values()) list.sort((a, b) => a.displayOrder - b.displayOrder || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  return { byId, children };
}
export function categoryPath(index: CategoryTreeIndex, id: string): readonly CatalogueSettingsCategory[] {
  const path: CatalogueSettingsCategory[] = [], seen = new Set<string>();
  for (let cur = index.byId.get(id); cur && !seen.has(cur.id); cur = cur.parentId === null ? undefined : index.byId.get(cur.parentId)) { path.push(cur); seen.add(cur.id); }
  return path.reverse();
}
function matchingCategoryPaths(index: CategoryTreeIndex, query: string): ReadonlySet<string> {
  const matching = new Set<string>(), visited: CatalogueSettingsCategory[] = [];
  const pending = (index.children.get(null) ?? []).map(item => ({ item, path: item.name.toLocaleLowerCase() }));
  while (pending.length) {
    const { item, path } = pending.pop()!; visited.push(item);
    if (path.includes(query)) matching.add(item.id);
    for (const c of index.children.get(item.id) ?? []) pending.push({ item: c, path: `${path} / ${c.name.toLocaleLowerCase()}` });
  }
  for (let i = visited.length - 1; i >= 0; i--) { const it = visited[i]!; if (matching.has(it.id) && it.parentId !== null) matching.add(it.parentId); }
  return matching;
}
export function visibleCategoryRows(index: CategoryTreeIndex, expanded: ReadonlySet<string>, search: string): readonly CategoryTreeRow[] {
  const query = search.trim().toLocaleLowerCase(), matching = query ? matchingCategoryPaths(index, query) : new Set<string>();
  const result: CategoryTreeRow[] = [], roots = index.children.get(null) ?? [];
  const pending = roots.map((item, pos) => ({ item, depth: 0, position: pos + 1, siblings: roots.length })).reverse();
  while (pending.length) {
    const row = pending.pop()!; if (query && !matching.has(row.item.id)) continue;
    const kids = index.children.get(row.item.id) ?? [], open = query ? kids.some(c => matching.has(c.id)) : expanded.has(row.item.id);
    result.push({ ...row, expanded: open });
    if (open) for (let i = kids.length - 1; i >= 0; i--) pending.push({ item: kids[i]!, depth: row.depth + 1, position: i + 1, siblings: kids.length });
  }
  return result;
}
export function categoryReorderDraft(index: CategoryTreeIndex, movedId: string, targetId: string, placement: 'before' | 'after'): Omit<Extract<CategoryOrderCommand, { readonly action: 'REORDER' }>, 'requestKey'> | null {
  const moved = index.byId.get(movedId), target = index.byId.get(targetId);
  if (!moved || !target || movedId === targetId || moved.parentId !== target.parentId) return null;
  const siblings = index.children.get(moved.parentId) ?? [], orderedIds = siblings.filter(i => i.id !== movedId).map(i => i.id);
  const pos = orderedIds.indexOf(targetId); if (pos < 0) return null;
  orderedIds.splice(pos + (placement === 'after' ? 1 : 0), 0, movedId);
  return orderedIds.every((id, i) => id === siblings[i]?.id) ? null : { action: 'REORDER', parentId: moved.parentId, movedId, expectedSiblings: siblings.map(i => ({ id: i.id, expectedVersion: i.version })), orderedIds };
}
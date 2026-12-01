import type { CurrentFormSku } from '../../../../packages/application/src/current-form-ports.ts';
export type DocumentFitChoice = { readonly id: string; readonly name: string };
export type DocumentFitSku = Pick<CurrentFormSku, 'colorId' | 'fitId' | 'fitName'>;

// Only the complete, authorized SKU page sequence can supply optional fit
// markers. A label, legacy page, or inconsistent snapshot cannot prove A.
export function standardDocumentFitSkus(skus: readonly CurrentFormSku[]): readonly DocumentFitSku[] {
  const markers = new Map<string, boolean>();
  for (const sku of skus) {
    if (typeof sku.standardFit !== 'boolean' || (markers.has(sku.fitId) && markers.get(sku.fitId) !== sku.standardFit)) return [];
    markers.set(sku.fitId, sku.standardFit);
  }
  return skus.filter(sku => sku.standardFit === true).map(({ colorId, fitId, fitName }) => ({ colorId, fitId, fitName }));
}

export function defaultDocumentFit(skus: readonly DocumentFitSku[], colorId?: string): DocumentFitChoice | null {
  if (!colorId) return null;
  const choices = new Map(skus.filter(sku => sku.colorId === colorId)
    .map(sku => [sku.fitId, { id: sku.fitId, name: sku.fitName }]));
  return choices.size === 1 ? choices.values().next().value ?? null : null;
}

export function documentSpecOptions<T extends Pick<CurrentFormSku, 'fitId' | 'colorId'>>(rows: readonly T[], kind: 'color' | 'fit', selection?: {
  readonly color: Pick<DocumentFitChoice, 'id'> | null; readonly fit: Pick<DocumentFitChoice, 'id'> | null; readonly defaultFit?: Pick<DocumentFitChoice, 'id'> | null;
} | null): readonly T[] {
  if (kind === 'fit') return selection?.color ? rows.filter(row => row.colorId === selection.color!.id) : rows;
  // Automatic A is a preference, not a filter that can hide valid colors.
  if (!selection?.fit || selection.fit === selection.defaultFit) return rows;
  return rows.filter(row => row.fitId === selection.fit!.id);
}

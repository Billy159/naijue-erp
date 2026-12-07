import { requireDomain } from '../../domain/src/errors.ts';
import { entityId } from '../../domain/src/values.ts';
import type { ActorContext } from './ports.ts';

export interface DocumentSpecification {
  readonly productId: string; readonly colorId: string; readonly fitId: string; readonly sizeId: string;
}
export type DocumentSkuSelection = { readonly skuId: string; readonly spec?: never }
  | { readonly spec: DocumentSpecification; readonly skuId?: never };
export interface DocumentSpecificationSaveScope {
  readonly kind: 'SALES' | 'TRANSFER' | 'PURCHASE'; readonly documentId: string; readonly operationId: string;
  readonly actor: ActorContext; readonly completedAt: string;
}
export interface DocumentSpecificationResolution {
  readonly scope: DocumentSpecificationSaveScope;
  readonly selections: readonly DocumentSkuSelection[];
  readonly newId: (kind: 'sku' | 'operation' | 'barcode') => string;
}
export function parseDocumentSkuSelection(input: unknown): DocumentSkuSelection {
  requireDomain(input !== null && typeof input === 'object' && Object.getPrototypeOf(input) === Object.prototype,
    'INVALID_HTTP_INPUT', 'Explicit SKU or product specification required');
  const row = input as Record<string, unknown>;
  const keys = Object.keys(row);
  requireDomain(keys.length === 1, 'INVALID_HTTP_INPUT', 'Select exactly one native SKU or specification');
  if (Object.hasOwn(row, 'skuId')) {
    requireDomain(typeof row.skuId === 'string', 'INVALID_HTTP_INPUT', 'Actual SKU identity required');
    return Object.freeze({ skuId: entityId('sku', row.skuId) });
  }
  requireDomain(Object.hasOwn(row, 'spec'), 'INVALID_HTTP_INPUT', 'Own specification data required');
  const value = row.spec as Record<string, unknown>;
  requireDomain(value !== null && typeof value === 'object' && Object.getPrototypeOf(value) === Object.prototype
    && Object.keys(value).length === 4, 'INVALID_HTTP_INPUT', 'Exact product/color/fit/size selection required');
  const out: Record<string, string> = {};
  for (const [key, kind] of [['productId', 'product'], ['colorId', 'color'], ['fitId', 'fit'], ['sizeId', 'size']] as const) {
    requireDomain(Object.hasOwn(value, key) && typeof value[key] === 'string', 'INVALID_HTTP_INPUT', 'Actual specification identities required');
    out[key] = entityId(kind, value[key] as string);
  }
  return Object.freeze({ spec: Object.freeze(out as unknown as DocumentSpecification) });
}
export function documentCreatedSkuCode(skuId:string):string {
  return `NJNEW-${entityId('sku',skuId).replaceAll('-','')}`;
}

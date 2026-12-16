import type { DocumentCategorySummary, DocumentProductSummary, SalesQueryFilter, SalesSummary, SalesSummaryQuantities } from './sales-query-ports.ts';
import type { TransferQueryFilter, TransferSummary } from './transfer-query-ports.ts';
export type DraftApprovalFlag = 'BELOW_MINIMUM_PRICE' | 'GIFT_OR_ZERO' | 'INSUFFICIENT_STOCK';
export interface OrdinaryDocumentIdentity {
  readonly dataset: 'LIVE'; readonly batchId: null; readonly documentId: string; readonly effectiveVersion: number;
  readonly productSummary: DocumentProductSummary; readonly categorySummary: DocumentCategorySummary;
  readonly draftApprovalFlags?: readonly DraftApprovalFlag[];
}
export type OrdinarySalesSummary = SalesSummary & OrdinaryDocumentIdentity & { readonly currentPureReturn?: true; readonly currentCategoryNames?: readonly string[] };
export type OrdinaryTransferSummary = TransferSummary & OrdinaryDocumentIdentity;
export interface OrdinaryDocumentPage<T, TTotals = unknown> {
  readonly profile: 'ORDINARY_DOCUMENT_LIST_V1'; readonly page: number; readonly pageSize: number;
  readonly exactTotal: bigint; readonly readRevision: string; readonly items: readonly T[];
  readonly draftCount?: bigint; readonly totals?: TTotals;
}
export interface OrdinarySalesTotalsQuery { readonly filter: SalesQueryFilter; readonly expectedRevision: string }
export interface OrdinarySalesTotals extends SalesSummaryQuantities { readonly grossAmount: bigint; readonly orderDiscount: bigint; readonly netDue: bigint }
export interface OrdinaryTransferTotalsQuery { readonly filter: TransferQueryFilter; readonly expectedRevision: string }
export interface OrdinaryTransferTotals { readonly totalQuantity: bigint }
export interface OrdinaryDocumentTotals<T> {
  readonly profile: 'ORDINARY_DOCUMENT_TOTALS_V1'; readonly readRevision: string; readonly exactTotal: bigint; readonly totals: T;
}

import { invalidSalesQuery, parseSalesListQuery } from './sales-query-validation.ts';
import { invalidTransferQuery, parseTransferListQuery } from './transfer-query-validation.ts';
function envelope(value: unknown, invalid: () => never): { filter: unknown; expectedRevision: string } {
  if (!value || typeof value !== 'object' || Array.isArray(value) || Object.getPrototypeOf(value) !== Object.prototype) invalid();
  const row = value as Record<string, unknown>;
  if (Object.keys(row).length !== 2 || !Object.hasOwn(row, 'filter') || !Object.hasOwn(row, 'expectedRevision')
    || typeof row.expectedRevision !== 'string' || !/^[a-f0-9]{64}$/.test(row.expectedRevision)) invalid();
  return { filter: row.filter, expectedRevision: row.expectedRevision as string };
}
export function parseOrdinarySalesTotalsQuery(value: unknown): OrdinarySalesTotalsQuery {
  const row = envelope(value, invalidSalesQuery);
  return Object.freeze({ filter: parseSalesListQuery({ filter: row.filter, page: 1, pageSize: 20 }).filter, expectedRevision: row.expectedRevision });
}
export function parseOrdinaryTransferTotalsQuery(value: unknown): OrdinaryTransferTotalsQuery {
  const row = envelope(value, invalidTransferQuery);
  return Object.freeze({ filter: parseTransferListQuery({ filter: row.filter, page: 1, pageSize: 20 }).filter, expectedRevision: row.expectedRevision });
}

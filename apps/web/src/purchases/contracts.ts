import type { DocumentStatus, PurchaseBusinessType } from '../../../../packages/domain/src/documents.ts';
import type { TransferCatalogSizeGroup, TransferCatalogSku, TransferWarehouseReference } from '../../../../packages/application/src/transfer-query-ports.ts';

export type PurchaseStatus = DocumentStatus;
export type { PurchaseBusinessType };
export interface PurchaseFilterDraft {
  readonly startDate: string | null;
  readonly endDate: string | null;
  readonly businessTypes: readonly PurchaseBusinessType[];
  readonly statuses: readonly PurchaseStatus[];
  readonly suppliers: readonly { readonly id: string; readonly name: string }[];
  readonly warehouses: readonly { readonly id: string; readonly name: string }[];
  readonly products: readonly { readonly id: string; readonly label: string }[];
  readonly responsible: { readonly id: string; readonly name: string } | null;
  readonly keyword: string;
}
export function emptyPurchaseFilter(): PurchaseFilterDraft {
  return { startDate: null, endDate: null, businessTypes: [], statuses: [], suppliers: [], warehouses: [], products: [], responsible: null, keyword: '' };
}
export interface PurchaseCategorySummaryDto {
  readonly categoryCount?: string | null;
  readonly basis: 'CURRENT' | 'UNKNOWN';
  readonly metric: 'QUANTITY' | 'PRODUCT_COUNT';
  readonly items: readonly { readonly categoryId: string | null; readonly categoryName: string | null; readonly value: string }[];
  readonly hasMore: boolean;
}
export interface PurchaseSummaryDto {
  readonly id: string; readonly number: string; readonly businessType: PurchaseBusinessType;
  readonly businessDate: string; readonly supplierId: string; readonly supplierCode: string; readonly supplierName: string;
  readonly warehouseId: string; readonly warehouseName: string;
  readonly status: PurchaseStatus; readonly version: number; readonly totalAmount: string;
  readonly incomingQuantity: string; readonly returnQuantity: string; readonly netQuantity: string;
  readonly productSummary: string | null; readonly categorySummary?: PurchaseCategorySummaryDto; readonly note: string | null;
  readonly responsibleStaffId: string | null; readonly responsibleName: string | null;
  readonly createdByAccountId: string | null; readonly createdByName: string | null;
  readonly approvedByName: string | null; readonly createdAt: string | null; readonly updatedAt: string | null;
}
export interface PurchaseListPageDto {
  readonly page: number; readonly pageSize: number; readonly exactTotal: string;
  readonly items: readonly PurchaseSummaryDto[];
}
export interface PurchaseTotalsDto {
  readonly documentCount: string; readonly incomingQuantity: string; readonly returnQuantity: string;
  readonly netQuantity: string; readonly totalAmount: string;
}
export interface PurchaseLineDto {
  readonly id: string; readonly purchaseId: string; readonly lineNo: number;
  readonly skuId: string; readonly quantity: string; readonly unitPrice: string; readonly lineAmount: string;
  readonly isCurrent: boolean;
  readonly snapshot: {
    readonly productCode: string | null; readonly productName: string | null; readonly colorName: string | null;
    readonly fitName: string | null; readonly sizeName: string | null; readonly barcode: string | null;
  };
}
export interface PurchaseHeaderDto {
  readonly id: string; readonly number: string; readonly businessType: PurchaseBusinessType;
  readonly businessDate: string; readonly supplierId: string; readonly warehouseId: string;
  readonly status: PurchaseStatus; readonly version: number; readonly totalAmount: string;
  readonly responsibleStaffId: string | null; readonly note: string | null;
  readonly createdByAccountId: string | null; readonly createdAt: string | null; readonly updatedAt: string | null;
  readonly approvedByAccountId: string | null; readonly approvedAt: string | null;
}
export interface PurchaseDetailDto {
  readonly document: { readonly header: PurchaseHeaderDto; readonly lines: readonly PurchaseLineDto[] };
  readonly stockBasis: 'RUNTIME_LEDGER' | 'CUTOFF_HISTORY';
  readonly references: {
    readonly supplierCode: string; readonly supplierName: string; readonly warehouseName: string; readonly hallName: string;
    readonly responsibleName: string | null; readonly createdByName: string | null; readonly approvedByName: string | null;
  };
  readonly catalog: { readonly skus: readonly TransferCatalogSku[]; readonly sizeGroups: readonly TransferCatalogSizeGroup[] };
  readonly categorySummary?: PurchaseCategorySummaryDto;
}
export interface PurchaseHistoryEntryDto {
  readonly id: string; readonly operationId: string; readonly actorAccountId: string;
  readonly actorName: string | null; readonly action: 'SAVE' | 'APPROVE' | 'UNAPPROVE' | 'VOID';
  readonly occurredAt: string; readonly oldVersion: number | null; readonly newVersion: number;
}
export interface PurchaseHistoryPageDto {
  readonly purchaseId: string; readonly page: number; readonly pageSize: number; readonly exactTotal: string;
  readonly items: readonly PurchaseHistoryEntryDto[];
}
export interface PurchaseWarehousePageDto {
  readonly page: number; readonly pageSize: number; readonly exactTotal: string;
  readonly items: readonly TransferWarehouseReference[];
}
export interface PurchaseResponsibleStaffPageDto {
  readonly page: number; readonly pageSize: number; readonly exactTotal: string;
  readonly items: readonly { readonly id: string; readonly name: string }[];
}
export interface PurchaseSupplierCandidateDto {
  readonly id: string; readonly code: string; readonly name: string; readonly enabled: boolean;
}
export interface PurchaseProductDefaultDto {
  readonly productId: string; readonly purchasePrice: string | null;
  readonly supplierId: string | null; readonly supplierName: string | null; readonly supplierEnabled: boolean | null;
}
export interface PurchaseCommandResultDto {
  readonly operationId: string; readonly purchaseId: string; readonly version: number;
  readonly status: PurchaseStatus; readonly ledgerEntryIds: readonly string[];
}
export interface PurchaseSaveLineInput {
  readonly lineId?: string;
  readonly skuId?: string;
  readonly spec?: { readonly productId: string; readonly colorId: string; readonly fitId: string; readonly sizeId: string };
  readonly quantity: string;
  readonly unitPrice: string;
}
export interface PurchaseSaveInput {
  readonly purchaseId: string | null;
  readonly expectedVersion: number | null;
  readonly businessDate: string;
  readonly businessType: PurchaseBusinessType;
  readonly supplierId: string;
  readonly warehouseId: string;
  readonly responsibleStaffId?: string | null;
  readonly note: string | null;
  readonly lines: readonly PurchaseSaveLineInput[];
}
export const purchaseStatusLabels: Readonly<Record<PurchaseStatus, string>> = { DRAFT: '未审核', APPROVED: '已审核', VOID: '已作废' };
export const purchaseBusinessTypeLabels: Readonly<Record<PurchaseBusinessType, string>> = { PURCHASE: '普通采购', RETURN: '采购退货' };

export function formatPurchaseMoney(minor: string): string {
  const n = BigInt(minor), neg = n < 0n, abs = neg ? -n : n;
  return `${neg ? '-' : ''}${(abs / 100n).toString().replace(/\B(?=(\d{3})+(?!\d))/g, ',')}.${String(abs % 100n).padStart(2, '0')}`;
}
export function formatPurchaseDecimal(minor: string): string {
  const n = BigInt(minor), neg = n < 0n, abs = neg ? -n : n;
  return `${neg ? '-' : ''}${abs / 100n}.${String(abs % 100n).padStart(2, '0')}`;
}
export function parsePriceToMinor(raw: string): bigint | null {
  const s = raw.trim();
  if (!/^(?:0|[1-9]\d{0,15})(?:\.\d{1,2})?$/.test(s)) return null;
  const [w = '0', f = ''] = s.split('.');
  return BigInt(w) * 100n + BigInt(f.padEnd(2, '0'));
}

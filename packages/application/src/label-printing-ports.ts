import { createHash } from "node:crypto";
import type { ActorContext } from "./ports.ts";

export type LabelKind = "PRICE_TAG" | "CARE_LABEL";
export type GarmentScope = "ALL" | "TOP" | "BOTTOM";
export const LABEL_TEMPLATE_MAX_BYTES = 5 * 1024 * 1024;

export interface BtwDetectedFields {
  readonly zlibOk: boolean; readonly hasNamedBarcode: boolean; readonly hasNamedSize: boolean;
  readonly hasColorLine: boolean; readonly hasFitLine: boolean; readonly hasModelPattern: boolean;
  readonly hasBarcodeValue: boolean; readonly warning: string | null;
}
export interface LabelTemplateMeta {
  readonly id: string; readonly productId: string; readonly labelKind: LabelKind; readonly fileName: string;
  readonly careWidth: string | null; readonly sha256: string; readonly byteSize: number; readonly version: number;
  readonly detectedFields: BtwDetectedFields; readonly updatedByName: string; readonly updatedAt: string;
}
export interface LabelProductSearchItem {
  readonly productId: string; readonly productCode: string; readonly productName: string;
  readonly categoryName: string; readonly seasonName?: string; readonly sizeGroupName?: string;
  readonly retailPrice: string | null; readonly template: LabelTemplateMeta | null;
}
export interface LabelSizeColumn { readonly sizeId: string; readonly sizeCode: string; readonly sizeName: string; readonly displayOrder: number; }
export interface LabelSkuCell {
  readonly skuId: string; readonly sizeId: string; readonly mainBarcode: string | null;
  readonly offlineModel: string; readonly offlineSpec: string;
  readonly mappingSource: "PRODUCT_OVERRIDE" | "GROUP_FIT_DEFAULT" | "GROUP_DEFAULT" | "FALLBACK";
}
export interface LabelMatrixRow { readonly colorId: string; readonly colorName: string; readonly fitId: string; readonly fitName: string; readonly cells: readonly LabelSkuCell[]; }
export interface LabelProductWorkspace {
  readonly productId: string; readonly productCode: string; readonly productName: string; readonly categoryName: string;
  readonly garmentScope: "TOP" | "BOTTOM"; readonly sizeGroupId: string; readonly sizeGroupName: string;
  readonly retailPrice: string | null; readonly labelKind: LabelKind; readonly template: LabelTemplateMeta | null;
  readonly sizes: readonly LabelSizeColumn[]; readonly rows: readonly LabelMatrixRow[];
  readonly fits: readonly { readonly fitId: string; readonly fitName: string }[];
  readonly fitSizeMappings: readonly {
    readonly fitId: string; readonly fitName: string;
    readonly items: readonly { readonly sizeId: string; readonly sizeName: string; readonly offlineModel: string; readonly offlineSpec: string; readonly overrideModel: string; readonly overrideSpec: string; readonly isOverridden: boolean; readonly sampleBarcode: string | null }[];
  }[];
}
export interface LabelTemplateListItem { readonly productId: string; readonly productCode: string; readonly productName: string; readonly categoryName: string; readonly template: LabelTemplateMeta | null; }
export interface LabelTemplateListResult { readonly items: readonly LabelTemplateListItem[]; readonly total: number; readonly page: number; readonly pageSize: number; }
export interface LabelSizeDefaultGroup {
  readonly sizeGroupId: string; readonly sizeGroupName: string; readonly sizes: readonly LabelSizeColumn[];
  readonly fits: readonly { readonly fitId: string; readonly fitName: string }[];
  readonly mappings: readonly { readonly fitId: string | null; readonly garmentScope: GarmentScope; readonly sizeId: string; readonly offlineModel: string; readonly offlineSpec: string }[];
}
export interface LabelPrintBatchReadyItem {
  readonly skuId: string; readonly productId: string; readonly productCode: string; readonly productName: string;
  readonly colorName: string; readonly fitName: string; readonly sizeId: string; readonly sizeName: string;
  readonly offlineModel: string; readonly offlineSpec: string; readonly mainBarcode: string | null;
  readonly quantity: number; readonly template: LabelTemplateMeta;
}
export interface LabelPrintBatchMissingTemplate { readonly productId: string; readonly productCode: string; readonly productName: string; readonly reason: string; }
export interface LabelPrintBatchMissingBarcode { readonly skuId: string; readonly productCode: string; readonly productName: string; readonly colorName: string; readonly fitName: string; readonly sizeName: string; }
export interface LabelPrintBatchResult { readonly labelKind: LabelKind; readonly readyItems: readonly LabelPrintBatchReadyItem[]; readonly missingTemplates: readonly LabelPrintBatchMissingTemplate[]; readonly missingBarcodes: readonly LabelPrintBatchMissingBarcode[]; }
export interface LabelTemplateBinary { readonly fileName: string; readonly sha256: string; readonly byteSize: number; readonly bytes: Buffer; }

export interface LabelPrintingStorePort {
  searchProducts(actor: ActorContext, input: { readonly search: string; readonly labelKind: LabelKind; readonly page: number; readonly pageSize: number }): Promise<{ readonly items: readonly LabelProductSearchItem[]; readonly total: number }>;
  readProductWorkspace(actor: ActorContext, productId: string, labelKind: LabelKind): Promise<LabelProductWorkspace>;
  listTemplates(actor: ActorContext, input: { readonly labelKind: LabelKind; readonly search: string; readonly status: "ALL" | "READY" | "MISSING"; readonly careWidth: string | null; readonly page: number; readonly pageSize: number }): Promise<LabelTemplateListResult>;
  uploadTemplate(actor: ActorContext, input: { readonly productId: string; readonly labelKind: LabelKind; readonly fileName: string; readonly careWidth: string | null; readonly expectedTemplateId?: string | null; readonly expectedSha256?: string | null; readonly expectedVersion?: number | null; readonly bytes: Buffer }): Promise<LabelTemplateMeta>;
  downloadTemplate(actor: ActorContext, productId: string, labelKind: LabelKind): Promise<LabelTemplateBinary>;
  deleteTemplate(actor: ActorContext, productId: string, labelKind: LabelKind): Promise<void>;
  readDefaultSizeMappings(actor: ActorContext): Promise<{ readonly groups: readonly LabelSizeDefaultGroup[] }>;
  saveDefaultSizeMappings(actor: ActorContext, input: { readonly sizeGroupId: string; readonly fitId: string | null; readonly garmentScope: GarmentScope; readonly items: readonly { readonly sizeId: string; readonly offlineModel: string; readonly offlineSpec: string }[] }): Promise<void>;
  saveProductSizeOverrides(actor: ActorContext, input: { readonly productId: string; readonly fitId: string; readonly items: readonly { readonly sizeId: string; readonly offlineModel: string; readonly offlineSpec: string }[] }): Promise<void>;
  resetProductSizeOverrides(actor: ActorContext, productId: string, fitId: string | null): Promise<void>;
  resolvePrintBatch(actor: ActorContext, input: { readonly labelKind: LabelKind; readonly items: readonly { readonly skuId: string; readonly quantity: number }[] }): Promise<LabelPrintBatchResult>;
}

export function computeSha256Hex(bytes: Buffer): string {
  return createHash("sha256").update(bytes).digest("hex");
}
export function inferGarmentScopeFromCategory(categoryName: string): "TOP" | "BOTTOM" {
  return /裤|裙|下装/.test(categoryName) ? "BOTTOM" : "TOP";
}

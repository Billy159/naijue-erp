import { DomainError } from "../../domain/src/errors.ts";
import type { ActorContext } from "./ports.ts";

export interface CatalogBarcodeIndex {
  readonly skus: readonly { id: string; skuCode?: string; standardFit: boolean; usable: boolean; productId: string; colorId: string; fitId: string; sizeId: string;
    colorName: string; fitName: string; sizeName: string; mainBarcode: string | null; enabled: boolean }[];
  readonly barcodes: readonly { barcode: string; skuId: string; productId: string; kind: "MAIN" | "LEGACY"; enabled: boolean }[];
}
export interface CatalogBootstrapQueryInput { readonly includeBarcodeIndex?: boolean; readonly ifNoneMatchStamp?: string | null }
export interface CatalogBootstrapProductRecord {
  readonly id: string; readonly code: string; readonly name: string; readonly systemCode: string;
  readonly sizeGroupId?: string; readonly minimumPrice?: string | null; readonly categoryId?: string; readonly categoryIdx: number; readonly seasonIdx: number; readonly supplierIdx: number; readonly retailPrice: string;
  readonly year?: string; readonly thickness?: string; readonly collarPantsType?: string;
  readonly colorIdxs: readonly number[]; readonly fitIdxs: readonly number[];
  readonly disabled?: true; readonly hasImages?: true;
}
export interface CatalogBootstrapWarehouseRecord {
  readonly id: string; readonly name: string; readonly hallId: string; readonly hallName: string; readonly hallEnabled: boolean;
}
export type CatalogBootstrapResponse =
  | { readonly unchanged: true; readonly stamp: string }
  | {
      readonly unchanged: false; readonly stamp: string; readonly canSeeSupplyChain: boolean;
      readonly categories: readonly string[]; readonly seasons: readonly string[]; readonly suppliers: readonly string[];
      readonly colors: readonly string[]; readonly fits: readonly string[];
      readonly products: readonly CatalogBootstrapProductRecord[]; readonly warehouses: readonly CatalogBootstrapWarehouseRecord[];
      readonly baseStamp?: string; readonly barcodeIndex?: CatalogBarcodeIndex;
      readonly transferWarehouseIds?: readonly string[];
    };
export interface CatalogBootstrapReader {
  readBootstrap(actor: ActorContext, input: CatalogBootstrapQueryInput, signal: AbortSignal): Promise<CatalogBootstrapResponse>;
}

export function parseCatalogBootstrapQuery(raw: unknown): CatalogBootstrapQueryInput {
  if (raw === undefined || raw === null) return { ifNoneMatchStamp: null };
  if (typeof raw !== "object" || Array.isArray(raw) || Object.getPrototypeOf(raw) !== Object.prototype) {
    throw new DomainError("INVALID_CATALOG_BOOTSTRAP_QUERY", "Catalog bootstrap query must be a JSON object");
  }
  const obj = raw as Record<string, unknown>;
  for (const key of Object.keys(obj)) {
    if (key !== "ifNoneMatchStamp" && key !== "includeBarcodeIndex") {
      throw new DomainError("INVALID_CATALOG_BOOTSTRAP_QUERY", "Unexpected catalog bootstrap query field");
    }
  }
  if (obj.includeBarcodeIndex !== undefined && typeof obj.includeBarcodeIndex !== "boolean") {
    throw new DomainError("INVALID_CATALOG_BOOTSTRAP_QUERY", "Invalid barcode index flag");
  }
  const flag = obj.includeBarcodeIndex === undefined ? {} : { includeBarcodeIndex: obj.includeBarcodeIndex };
  const stamp = obj.ifNoneMatchStamp;
  if (stamp === undefined || stamp === null || stamp === "") return { ...flag, ifNoneMatchStamp: null };
  if (typeof stamp !== "string" || stamp.length > 256) {
    throw new DomainError("INVALID_CATALOG_BOOTSTRAP_QUERY", "Invalid catalog bootstrap stamp");
  }
  return { ...flag, ifNoneMatchStamp: stamp };
}

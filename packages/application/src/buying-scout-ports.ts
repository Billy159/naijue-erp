import type { ProductImageMetadata } from "./product-query-ports.ts";

export type ScoutInput = {
  supplierId?: string; supplierName?: string; purchasePrice?: number | null;
  status?: "MUST" | "WAIT" | "HAGGLE" | "DROP"; tags?: string[]; note?: string;
};
export class ScoutError extends Error {
  code: string;
  status: number;
  constructor(code: string, message: string, status = 400) {
    super(message);
    this.code = code;
    this.status = status;
  }
}

export interface ScoutProduct {
  productId: string; productCode: string; name: string; categoryName: string;
  year: number | null; collar: string; purchasePrice: number | null;
  sold: number; stock: number; avgDealPrice: number | null; sellThroughPct: number;
  score: number; images: ProductImageMetadata[]; colorIds: string[];
}
type Breakdown = { name: string; sold: number; stock: number };
type Row = Record<string, unknown>;
export interface BuyingScoutStore {
  catalog(category: "short" | "long" | "all"): Promise<ScoutProduct[]>;
  detail(id: string): Promise<ScoutProduct & {
    colors: Breakdown[]; sizes: Breakdown[]; halls: { name: string; sold: number; avgDealPrice: number | null }[];
  }>;
  getPublicToken(): Promise<string>;
  productImage(source: "main" | "color", id: string): Promise<Row>;
  board(photoBase?: string): Promise<{ suppliers: Row[]; items: Row[] }>;
  addSupplier(name: string, account: string | null): Promise<Row>;
  save(input: ScoutInput, account: string | null, id?: string): Promise<Row>;
  checkPhotoCapacity(itemId: string): Promise<void>;
  addPhoto(itemId: string, file: { id: string; filePath: string; thumbPath: string; mime: string; byteSize: number }, photoBase?: string): Promise<Row>;
  file(id: string): Promise<Row>;
  remove(id: string, kind: "items" | "photos"): Promise<string[]>;
}

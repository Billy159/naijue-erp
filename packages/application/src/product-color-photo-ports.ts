export type ColorPhotoSlot = "FRONT" | "BACK" | "HANG_TAG" | "DETAIL";
export type ColorPhotoSource = "MOBILE" | "WEB";
export type ColorPhotoMime = "image/png" | "image/jpeg" | "image/webp";
export type RetouchedImageRole = "MAIN" | "WHITE_BACKGROUND" | "HANG_TAG" | "DETAIL" | "COLOR";
export interface RetouchedProductImageRow { readonly id: string; readonly productId: string; readonly role: RetouchedImageRole | null; readonly colorId: string | null; readonly fileRef: string; readonly mime: ColorPhotoMime; readonly byteSize: number; readonly displayOrder: number; readonly createdAt: string }
export interface ProductColorPhotoRow { readonly id: string; readonly productId: string; readonly colorId: string; readonly slot: ColorPhotoSlot; readonly filePath: string; readonly thumbPath: string; readonly mime: ColorPhotoMime; readonly byteSize: number; readonly displayOrder: number; readonly source: ColorPhotoSource; readonly createdAt: string }
export interface ProductColorPhotoSummary { readonly productId: string; readonly productCode: string; readonly productName: string; readonly colorId: string; readonly colorName: string; readonly lastPurchaseDate: string | null; readonly hasFront: boolean; readonly hasBack: boolean; readonly hasHangTag: boolean; readonly detailCount: number; readonly totalCount: number; readonly isComplete: boolean; readonly retouchedCount?: number; readonly retouchedFileRefs?: readonly string[]; readonly exactBarcodeMatch?: boolean }
export interface ProductColorPhotoQueueResult { readonly pendingCount: number; readonly doneCount: number; readonly hasMore: boolean; readonly items: readonly ProductColorPhotoSummary[] }
export interface ProductColorGroup { readonly colorId: string; readonly colorName: string; readonly front: ProductColorPhotoRow | null; readonly back: ProductColorPhotoRow | null; readonly hangTag: ProductColorPhotoRow | null; readonly details: readonly ProductColorPhotoRow[]; readonly isComplete: boolean }
export interface ProductColorPhotosDetail { readonly productId: string; readonly productCode: string; readonly productName: string; readonly colors: readonly ProductColorGroup[]; readonly retouchedImages?: readonly RetouchedProductImageRow[] }
export class ProductColorPhotoError extends Error {
  readonly code: string; readonly status: number;
  constructor(code: string, message: string, status: number) { super(message); this.code = code; this.status = status; }
}
export interface DecodedColorPhoto { readonly original: { readonly bytes: Buffer; readonly mime: ColorPhotoMime; readonly byteSize: bigint }; readonly thumbnail: { readonly bytes: Buffer } }
export interface ColorPhotoCodecPort { decode(input: Uint8Array, declaredMime: string, signal: AbortSignal): Promise<DecodedColorPhoto> }
export interface ProductColorPhotoStorePort {
  getPublicToken(): Promise<string>;
  listQueue(input: { readonly tab: "pending" | "done"; readonly query: string; readonly limit: number; readonly offset?: number }): Promise<ProductColorPhotoQueueResult>;
  getProductColorPhotos(productId: string): Promise<ProductColorPhotosDetail>;
  assertProductColorExists(productId: string, colorId: string): Promise<void>;
  savePhoto(input: { readonly id: string; readonly productId: string; readonly colorId: string; readonly slot: ColorPhotoSlot; readonly filePath: string; readonly thumbPath: string; readonly mime: ColorPhotoMime; readonly byteSize: number; readonly source: ColorPhotoSource; readonly uploadedByAccountId: string | null }): Promise<{ readonly photo: ProductColorPhotoRow; readonly replacedFiles: readonly string[] }>;
  deletePhoto(photoId: string, productId?: string): Promise<{ readonly deleted: boolean; readonly filesToRemove: readonly string[] }>;
  getPhotoById(photoId: string): Promise<ProductColorPhotoRow | null>;
  getRetouchedImageById?(imageId: string): Promise<RetouchedProductImageRow | null>;
}

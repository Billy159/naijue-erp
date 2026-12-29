export type ChatgptImageRole = "MAIN" | "WHITE_BACKGROUND" | "HANG_TAG" | "DETAIL" | "COLOR";
export const CHATGPT_IMAGE_ROLE_LIMITS = { MAIN: 6, WHITE_BACKGROUND: 2, HANG_TAG: 1, DETAIL: 8, COLOR: 1 } as const;
export const CHATGPT_IMAGE_MAX_BATCH_ITEMS = 18;
export type ChatgptImageMime = "image/png" | "image/jpeg" | "image/webp";
export class ProductChatgptImageError extends Error {
  readonly code: string; readonly status: number;
  constructor(code: string, message: string, status: number) {
    super(message);
    this.code = code;
    this.status = status;
  }
}
export function chatgptSlot(role: unknown, displayOrder: unknown) {
  if (typeof role !== "string" || !Object.hasOwn(CHATGPT_IMAGE_ROLE_LIMITS, role)) {
    throw new ProductChatgptImageError("INVALID_ROLE", "图片类型无效", 400);
  }
  const key = role as ChatgptImageRole;
  if (typeof displayOrder !== "number" || !Number.isInteger(displayOrder) || displayOrder < 0 || displayOrder >= CHATGPT_IMAGE_ROLE_LIMITS[key]) {
    throw new ProductChatgptImageError("INVALID_SLOT", "图片位置超出范围", 400);
  }
  return { role: key, displayOrder };
}
export interface ChatgptImageItem { readonly id: string; readonly role: ChatgptImageRole; readonly displayOrder: number; readonly filePath: string; readonly thumbPath: string; readonly mime: ChatgptImageMime; readonly byteSize: number; }
export interface ProductChatgptImageRow extends ChatgptImageItem { readonly productId: string; readonly colorId: string; readonly createdAt: string; }
export interface ProductChatgptImageColorGroup { readonly colorId: string; readonly colorName: string; readonly images: readonly ProductChatgptImageRow[]; }
export interface ProductChatgptImagesDetail {
  readonly productId: string; readonly productCode: string; readonly productName: string; readonly colors: readonly ProductChatgptImageColorGroup[]; readonly images: readonly ProductChatgptImageRow[];
  readonly counts: Readonly<Record<ChatgptImageRole, number>>;
}
interface UploadTarget { readonly productId: string; readonly colorId: string; readonly uploadedByAccountId: string | null; }
export type ChatgptSlotInput = UploadTarget & ChatgptImageItem;
export interface ChatgptBatchInput extends UploadTarget { readonly replaceColorSet?: boolean; readonly items: readonly ChatgptImageItem[]; }
export interface ProductChatgptImageStorePort {
  assertProductColorExists(productId: string, colorId: string): Promise<void>;
  listByProduct(productId: string): Promise<ProductChatgptImagesDetail>;
  getById(imageId: string): Promise<ProductChatgptImageRow | null>;
  saveSlot(input: ChatgptSlotInput): Promise<{ image: ProductChatgptImageRow; replacedFiles: readonly string[] }>;
  saveBatch(input: ChatgptBatchInput): Promise<{ images: readonly ProductChatgptImageRow[]; replacedFiles: readonly string[] }>;
  deleteById(productId: string, imageId: string): Promise<{ deletedFiles: readonly string[] }>;
  deleteColorSet(productId: string, colorId: string): Promise<{ deletedCount: number; deletedFiles: readonly string[] }>;
}

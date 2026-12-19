export type ColorPhotoSlot = 'FRONT' | 'BACK' | 'HANG_TAG' | 'DETAIL';
export type RetouchedImageRole = 'MAIN' | 'WHITE_BACKGROUND' | 'HANG_TAG' | 'DETAIL' | 'COLOR';
export interface RetouchedProductImageDto { readonly id: string; readonly productId: string; readonly role: RetouchedImageRole | null; readonly colorId: string | null; readonly mime: string; readonly byteSize: number; readonly displayOrder: number; readonly createdAt: string; readonly thumbnailUrl: string; readonly originalUrl: string }
export interface ColorPhotoDto { readonly id: string; readonly productId: string; readonly colorId: string; readonly slot: ColorPhotoSlot; readonly mime: string; readonly byteSize: number; readonly displayOrder: number; readonly source: 'MOBILE' | 'WEB'; readonly createdAt: string; readonly thumbnailUrl: string; readonly originalUrl: string }
export interface ColorPhotoGroupDto { readonly colorId: string; readonly colorName: string; readonly isComplete: boolean; readonly front: ColorPhotoDto | null; readonly back: ColorPhotoDto | null; readonly hangTag: ColorPhotoDto | null; readonly details: readonly ColorPhotoDto[] }
export interface ProductColorPhotosDto { readonly productId: string; readonly productCode: string; readonly productName: string; readonly colors: readonly ColorPhotoGroupDto[]; readonly retouchedImages?: readonly RetouchedProductImageDto[] }
export interface ColorPhotoQueueItemDto { readonly productId: string; readonly productCode: string; readonly productName: string; readonly colorId: string; readonly colorName: string; readonly lastPurchaseDate: string | null; readonly hasFront: boolean; readonly hasBack: boolean; readonly hasHangTag: boolean; readonly detailCount: number; readonly totalCount: number; readonly isComplete: boolean; readonly retouchedCount?: number; readonly exactBarcodeMatch?: boolean }
export interface ColorPhotoQueueDto { readonly pendingCount: number; readonly doneCount: number; readonly hasMore: boolean; readonly items: readonly ColorPhotoQueueItemDto[] }

async function compressViaCanvas(source: CanvasImageSource, w: number, h: number): Promise<Blob | null> {
  const scale = Math.min(1, 1600 / Math.max(w, h)), width = Math.max(1, Math.round(w * scale)), height = Math.max(1, Math.round(h * scale));
  const canvas = document.createElement('canvas'); canvas.width = width; canvas.height = height;
  const ctx = canvas.getContext('2d'); if (!ctx) return null;
  ctx.drawImage(source, 0, 0, width, height);
  for (const q of [0.8, 0.68, 0.55]) {
    const out = await new Promise<Blob | null>(resolve => canvas.toBlob(resolve, 'image/jpeg', q));
    if (out && (out.size <= 900_000 || q === 0.55) && out.size <= 8 * 1024 * 1024) return out;
  }
  return null;
}
export async function preparePhotoForUpload(file: File): Promise<{ readonly blob: Blob; readonly mime: 'image/jpeg' | 'image/png' | 'image/webp' }> {
  const supported = file.type === 'image/jpeg' || file.type === 'image/png' || file.type === 'image/webp';
  if (supported && file.size <= 600_000) return { blob: file, mime: file.type as 'image/jpeg' | 'image/png' | 'image/webp' };
  // Prefer HTMLImageElement over createImageBitmap to avoid Android/WeChat XWeb EXIF orientation crop/black-bar bugs.
  if (typeof Image === 'function' && typeof URL?.createObjectURL === 'function') {
    const url = URL.createObjectURL(file);
    try {
      const img = await new Promise<HTMLImageElement>((res, rej) => { const el = new Image(); el.onload = () => res(el); el.onerror = rej; el.src = url; });
      const out = await compressViaCanvas(img, img.naturalWidth || img.width, img.naturalHeight || img.height);
      if (out) return { blob: out, mime: 'image/jpeg' };
    } catch { /* fallback */ } finally { URL.revokeObjectURL(url); }
  }
  if (typeof createImageBitmap === 'function') {
    try {
      const bm = await createImageBitmap(file);
      try { const out = await compressViaCanvas(bm, bm.width, bm.height); if (out) return { blob: out, mime: 'image/jpeg' }; } finally { bm.close(); }
    } catch { /* fallback */ }
  }
  if (!supported) throw new Error('仅支持 JPG、PNG、WebP 图片格式');
  if (file.size > 8 * 1024 * 1024) throw new Error('图片超过 8MB，请换一张重试');
  return { blob: file, mime: file.type as 'image/jpeg' | 'image/png' | 'image/webp' };
}
async function parseJsonOrThrow<T>(res: Response): Promise<T> {
  const data = await res.json().catch(() => null) as { error?: { message?: string } } | null;
  if (!res.ok) throw new Error(data?.error?.message || `请求失败（${res.status}）`);
  return data as T;
}
export function createDesktopColorPhotoClient(baseUrl = '/api') {
  const base = baseUrl.replace(/\/$/, '');
  return {
    async getConfig(): Promise<{ readonly publicPath: string }> { return parseJsonOrThrow(await fetch(`${base}/product-color-photos/config`, { credentials: 'include' })); },
    async readProduct(productId: string): Promise<ProductColorPhotosDto> { return parseJsonOrThrow(await fetch(`${base}/products/${encodeURIComponent(productId)}/color-photos`, { credentials: 'include' })); },
    async upload(productId: string, colorId: string, slot: ColorPhotoSlot, file: File): Promise<ColorPhotoDto> {
      const prepared = await preparePhotoForUpload(file);
      const res = await fetch(`${base}/products/media/uploads`, { method: 'POST', credentials: 'include', headers: { 'content-type': prepared.mime, 'x-product-id': productId, 'x-color-id': colorId, 'x-color-photo-slot': slot }, body: prepared.blob });
      return (await parseJsonOrThrow<{ photo: ColorPhotoDto }>(res)).photo;
    },
    async remove(productId: string, photoId: string): Promise<void> { await parseJsonOrThrow(await fetch(`${base}/products/${encodeURIComponent(productId)}/color-photos/${encodeURIComponent(photoId)}`, { method: 'DELETE', credentials: 'include' })); },
  };
}
export function createPublicMobileColorPhotoClient(token: string) {
  const prefix = `/api/mobile-photos/public/${encodeURIComponent(token)}`;
  return {
    async readQueue(tab: 'pending' | 'done', query: string, offset = 0, limit = 100): Promise<ColorPhotoQueueDto> {
      const params = new URLSearchParams({ tab, limit: String(limit), offset: String(offset), ...(query.trim() ? { q: query.trim() } : {}) });
      return parseJsonOrThrow(await fetch(`${prefix}/queue?${params.toString()}`));
    },
    async readProduct(productId: string): Promise<ProductColorPhotosDto> { return parseJsonOrThrow(await fetch(`${prefix}/products/${encodeURIComponent(productId)}`)); },
    async upload(productId: string, colorId: string, slot: ColorPhotoSlot, file: File): Promise<ColorPhotoDto> {
      const prepared = await preparePhotoForUpload(file);
      const res = await fetch('/api/products/media/uploads', { method: 'POST', headers: { 'content-type': prepared.mime, 'x-mobile-photo-token': token, 'x-product-id': productId, 'x-color-id': colorId, 'x-color-photo-slot': slot }, body: prepared.blob });
      return (await parseJsonOrThrow<{ photo: ColorPhotoDto }>(res)).photo;
    },
    async remove(photoId: string): Promise<void> { await parseJsonOrThrow(await fetch(`${prefix}/photos/${encodeURIComponent(photoId)}`, { method: 'DELETE' })); },
  };
}

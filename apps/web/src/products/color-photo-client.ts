export type ColorPhotoSlot = 'FRONT' | 'BACK' | 'HANG_TAG' | 'DETAIL';

export interface ColorPhotoDto {
  readonly id: string;
  readonly productId: string;
  readonly colorId: string;
  readonly slot: ColorPhotoSlot;
  readonly mime: string;
  readonly byteSize: number;
  readonly displayOrder: number;
  readonly source: 'MOBILE' | 'WEB';
  readonly createdAt: string;
  readonly thumbnailUrl: string;
  readonly originalUrl: string;
}

export interface ColorPhotoGroupDto {
  readonly colorId: string;
  readonly colorName: string;
  readonly isComplete: boolean;
  readonly front: ColorPhotoDto | null;
  readonly back: ColorPhotoDto | null;
  readonly hangTag: ColorPhotoDto | null;
  readonly details: readonly ColorPhotoDto[];
}

export interface ProductColorPhotosDto {
  readonly productId: string;
  readonly productCode: string;
  readonly productName: string;
  readonly colors: readonly ColorPhotoGroupDto[];
}

export interface ColorPhotoQueueItemDto {
  readonly productId: string;
  readonly productCode: string;
  readonly productName: string;
  readonly colorId: string;
  readonly colorName: string;
  readonly lastPurchaseDate: string | null;
  readonly hasFront: boolean;
  readonly hasBack: boolean;
  readonly hasHangTag: boolean;
  readonly detailCount: number;
  readonly totalCount: number;
  readonly isComplete: boolean;
  readonly exactBarcodeMatch?: boolean;
}

export interface ColorPhotoQueueDto {
  readonly pendingCount: number;
  readonly doneCount: number;
  readonly hasMore: boolean;
  readonly items: readonly ColorPhotoQueueItemDto[];
}

export async function preparePhotoForUpload(file: File): Promise<{ readonly blob: Blob; readonly mime: 'image/jpeg' | 'image/png' | 'image/webp' }> {
  const supported = file.type === 'image/jpeg' || file.type === 'image/png' || file.type === 'image/webp';
  if (supported && file.size <= 1_500_000) {
    return { blob: file, mime: file.type as 'image/jpeg' | 'image/png' | 'image/webp' };
  }
  if (typeof createImageBitmap === 'function') {
    try {
      const bitmap = await createImageBitmap(file);
      try {
        const maxEdge = 2000;
        const scale = Math.min(1, maxEdge / Math.max(bitmap.width, bitmap.height));
        const width = Math.max(1, Math.round(bitmap.width * scale));
        const height = Math.max(1, Math.round(bitmap.height * scale));
        const canvas = document.createElement('canvas');
        canvas.width = width;
        canvas.height = height;
        const ctx = canvas.getContext('2d');
        if (ctx) {
          ctx.drawImage(bitmap, 0, 0, width, height);
          for (const q of [0.84, 0.72, 0.6]) {
            const out = await new Promise<Blob | null>(resolve => canvas.toBlob(resolve, 'image/jpeg', q));
            if (out && out.size <= 8 * 1024 * 1024) {
              return { blob: out, mime: 'image/jpeg' };
            }
          }
        }
      } finally {
        bitmap.close();
      }
    } catch {
      // fall through to raw file validation
    }
  }
  if (!supported) {
    throw new Error('仅支持 JPG、PNG、WebP 图片格式');
  }
  if (file.size > 8 * 1024 * 1024) {
    throw new Error('图片超过 8MB，请换一张重试');
  }
  return { blob: file, mime: file.type as 'image/jpeg' | 'image/png' | 'image/webp' };
}

async function parseJsonOrThrow<T>(res: Response): Promise<T> {
  const data = await res.json().catch(() => null) as { error?: { message?: string } } | null;
  if (!res.ok) {
    throw new Error(data?.error?.message || `请求失败（${res.status}）`);
  }
  return data as T;
}

export function createDesktopColorPhotoClient(baseUrl = '/api') {
  const base = baseUrl.replace(/\/$/, '');
  return {
    async getConfig(): Promise<{ readonly publicPath: string }> {
      const res = await fetch(`${base}/product-color-photos/config`, { credentials: 'include' });
      return parseJsonOrThrow(res);
    },
    async readProduct(productId: string): Promise<ProductColorPhotosDto> {
      const res = await fetch(`${base}/products/${encodeURIComponent(productId)}/color-photos`, { credentials: 'include' });
      return parseJsonOrThrow(res);
    },
    async upload(productId: string, colorId: string, slot: ColorPhotoSlot, file: File): Promise<ColorPhotoDto> {
      const prepared = await preparePhotoForUpload(file);
      const res = await fetch(`${base}/products/${encodeURIComponent(productId)}/color-photos/${encodeURIComponent(colorId)}/${slot}`, {
        method: 'POST',
        credentials: 'include',
        headers: { 'content-type': prepared.mime },
        body: prepared.blob,
      });
      const data = await parseJsonOrThrow<{ photo: ColorPhotoDto }>(res);
      return data.photo;
    },
    async remove(productId: string, photoId: string): Promise<void> {
      const res = await fetch(`${base}/products/${encodeURIComponent(productId)}/color-photos/${encodeURIComponent(photoId)}`, {
        method: 'DELETE',
        credentials: 'include',
      });
      await parseJsonOrThrow(res);
    },
  };
}

export function createPublicMobileColorPhotoClient(token: string) {
  const prefix = `/api/mobile-photos/public/${encodeURIComponent(token)}`;
  return {
    async readQueue(tab: 'pending' | 'done', query: string, offset = 0, limit = 100): Promise<ColorPhotoQueueDto> {
      const params = new URLSearchParams({
        tab,
        limit: String(limit),
        offset: String(offset),
        ...(query.trim() ? { q: query.trim() } : {}),
      });
      const res = await fetch(`${prefix}/queue?${params.toString()}`);
      return parseJsonOrThrow(res);
    },
    async readProduct(productId: string): Promise<ProductColorPhotosDto> {
      const res = await fetch(`${prefix}/products/${encodeURIComponent(productId)}`);
      return parseJsonOrThrow(res);
    },
    async upload(productId: string, colorId: string, slot: ColorPhotoSlot, file: File): Promise<ColorPhotoDto> {
      const prepared = await preparePhotoForUpload(file);
      const res = await fetch(`${prefix}/products/${encodeURIComponent(productId)}/colors/${encodeURIComponent(colorId)}/${slot}`, {
        method: 'POST',
        headers: { 'content-type': prepared.mime },
        body: prepared.blob,
      });
      const data = await parseJsonOrThrow<{ photo: ColorPhotoDto }>(res);
      return data.photo;
    },
    async remove(photoId: string): Promise<void> {
      const res = await fetch(`${prefix}/photos/${encodeURIComponent(photoId)}`, { method: 'DELETE' });
      await parseJsonOrThrow(res);
    },
  };
}

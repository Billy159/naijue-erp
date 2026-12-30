import { preparePhotoForUpload } from '../../../products/color-photo-client.ts';
import type { HttpQueryOptions } from '../../../transport/http-query.ts';

export type Photo = { id: string; thumbnailUrl: string; originalUrl: string };
export type Product = {
  productId: string; productCode: string; categoryName?: string; name: string; collar: string; year: number | null;
  purchasePrice: number | null; sold: number; stock: number; sellThroughPct: number;
  avgDealPrice: number | null; thumbnailUrl: string | null;
};
export type Catalog = {
  search?: string;
  summary: { totalCount: number; y26Count: number; withImageCount: number; collars: string[] };
  items: Product[];
};
type Breakdown = { name: string; sold: number; stock: number };
export type Detail = Product & {
  photos: Photo[]; colors: Breakdown[]; sizes: Breakdown[];
  halls: { name: string; sold: number; avgDealPrice: number | null }[];
};
export type Supplier = { id: string; name: string; colorHex: string };
export const statuses = { MUST: '🔥 必拿', WAIT: '🤔 待定', HAGGLE: '⚖️ 谈价', DROP: '❌ 放弃' };
export type Status = keyof typeof statuses;
export type Item = {
  id: string; supplierId: string; purchasePrice: number | null; tags: string[];
  note: string; status: Status; photos: Photo[];
};
type Input = Partial<Omit<Item, 'id' | 'photos'>> & { supplierName?: string };
export type Board = { suppliers: Supplier[]; items: Item[] };
export type Api = ReturnType<typeof scoutApi>;

export function scoutApi(http: HttpQueryOptions, token?: string) {
  const base = http.origin + http.basePath + '/buying-scout/' + (token ? 'public/' + encodeURIComponent(token) + '/' : '');
  async function request<T>(path: string, method = 'GET', body?: unknown): Promise<T> {
    const res = await http.fetch(base + path, {
      method, credentials: token ? 'omit' : 'same-origin',
      ...(body instanceof Blob ? { body, headers: { 'Content-Type': body.type } } :
        body === undefined ? {} : { body: JSON.stringify(body), headers: { 'Content-Type': 'application/json' } }),
    });
    const data = await res.json().catch(() => null);
    if (!res.ok || !data) throw new Error(data?.error?.message || '请求失败，请稍后重试');
    return data as T;
  }
  return {
    publicLink: () => request<{ path: string }>('public-link'),
    catalog: (filters: Record<string,string>) => request<Catalog>('catalog?' + new URLSearchParams(filters)),
    detail: (id: string) => request<Detail>('catalog/' + id),
    board: () => request<Board>('board'),
    supplier: (name: string) => request<Supplier>('suppliers', 'POST', { name }),
    create: (value: Input) => request<Omit<Item,'photos'>>('items', 'POST', value),
    patch: (id: string, value: Input) => request<Omit<Item,'photos'>>('items/' + id, 'PATCH', value),
    remove: (kind: 'items' | 'photos', id: string) => request(kind + '/' + id, 'DELETE'),
    prepare: async (file: File) => (await preparePhotoForUpload(file, true)).blob,
    upload: (id: string, photo: Blob) => request<Photo>('items/' + id + '/photos', 'POST', photo),
  };
}

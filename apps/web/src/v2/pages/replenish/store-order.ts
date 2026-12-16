import type { ReplenishmentStoreOption } from '../../../../../../packages/application/src/replenishment-contracts.ts';
import { ReplenishmentHttpError } from '../../../replenishment/public-http-client.ts';
import { inferWarehouseCity, inferWarehouseInitials, inferWarehouseProvince } from '../../ui/warehouse-region.ts';

export interface OrderedStoreChoice {
  readonly value: string;
  readonly label: string;
  readonly meta?: string;
  readonly badge?: string;
  readonly search: string;
}

export function buildOrderedStoreChoices(
  stores: readonly ReplenishmentStoreOption[],
  currentHallId: string | null,
): OrderedStoreChoice[] {
  const list = stores.map(store => {
    const province = inferWarehouseProvince(store.hallName);
    const city = inferWarehouseCity(store.hallName);
    const isZj = province === '浙江' || (!province && city === '杭州');
    return {
      store,
      isMine: Boolean(currentHallId && store.hallId === currentHallId),
      provinceRank: isZj ? 0 : province ? 1 : 2,
      province: isZj ? '浙江' : province,
      isHz: city === '杭州',
      isMain: store.hallName.includes('多立方'),
      city,
      initials: inferWarehouseInitials(store.hallName, city),
    };
  });
  list.sort((a, b) =>
    Number(b.isMine) - Number(a.isMine)
    || a.provinceRank - b.provinceRank
    || a.province.localeCompare(b.province, 'zh-CN')
    || Number(b.isHz) - Number(a.isHz)
    || Number(b.isMain) - Number(a.isMain)
    || a.city.localeCompare(b.city, 'zh-CN')
    || a.store.hallName.localeCompare(b.store.hallName, 'zh-CN'));
  return list.map(i => ({
    value: i.store.hallId,
    label: i.store.hallName,
    ...(i.city ? { meta: i.city } : {}),
    ...(i.isMine ? { badge: '我的营业厅' } : {}),
    search: `${i.store.hallName} ${i.province} ${i.city} ${i.initials}${i.isMine ? ' 我的营业厅 本厅' : ''}`,
  }));
}

export interface MobileCartItem { readonly skuId: string; readonly productCode: string; readonly productName: string; readonly colorName: string; readonly sizeName: string; readonly quantity: number; readonly stockRef: string | null }
export interface PendingMobileCreate { key: string; hallId: string; authorName: string; note: string; cart: Record<string, MobileCartItem> }
const LS_MOBILE_PENDING_CREATE_PREFIX = 'naijue.replenish.public.pendingCreate.';

export function mobilePendingTokenScope(token: string | undefined): string {
  const raw = (token ?? '').trim();
  if (!raw) return 'default';
  let h1 = 0x811c9dc5;
  let h2 = 0x9e3779b9;
  for (let i = 0; i < raw.length; i++) {
    const ch = raw.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 0x01000193) >>> 0;
    h2 = Math.imul(h2 ^ (ch + i), 0x85ebca6b) >>> 0;
  }
  return `${h1.toString(36)}-${h2.toString(36)}`;
}

const mobilePendingCreatePrefixFor = (tokenScope: string) => `${LS_MOBILE_PENDING_CREATE_PREFIX}${tokenScope}.`;

export function loadMobilePendingCreate(tokenScope: string): PendingMobileCreate | null {
  const prefix = mobilePendingCreatePrefixFor(tokenScope);
  try {
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      if (!k || !k.startsWith(prefix)) continue;
      const p = JSON.parse(localStorage.getItem(k) ?? 'null') as Partial<PendingMobileCreate> | null;
      if (p && typeof p.key === 'string' && p.key && typeof p.hallId === 'string' && typeof p.authorName === 'string' && typeof p.note === 'string' && p.cart && typeof p.cart === 'object') {
        return { key: p.key, hallId: p.hallId, authorName: p.authorName, note: p.note, cart: p.cart as Record<string, MobileCartItem> };
      }
    }
  } catch {}
  return null;
}

export function saveMobilePendingCreate(tokenScope: string, v: PendingMobileCreate): void {
  try { localStorage.setItem(`${mobilePendingCreatePrefixFor(tokenScope)}${v.key}`, JSON.stringify(v)); } catch {}
}

export function removeMobilePendingCreate(tokenScope: string, key: string): void {
  try { localStorage.removeItem(`${mobilePendingCreatePrefixFor(tokenScope)}${key}`); } catch {}
}

export function shouldClearMobilePendingSubmit(err: unknown): boolean {
  if (!(err instanceof ReplenishmentHttpError)) return false;
  if (err.status === 401) return true;
  if (err.status === 409 && (err.code === 'ORDER_DELETED' || err.code === 'ORDER_WITHDRAWN' || err.code === 'REQUEST_KEY_CONFLICT')) {
    return true;
  }
  return err.status >= 400 && err.status < 500 && err.status !== 408 && err.status !== 429;
}

import type { ReplenishmentStoreOption } from '../../../../../../packages/application/src/replenishment-contracts.ts';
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

export interface WarehouseOptions {
  warehouses: readonly { id: string; name: string; province?: string; city: string; initials?: string }[];
  mainWarehouseId?: string;
  employeeWarehouseId?: string;
}

export function orderedWarehouses(options: WarehouseOptions) {
  const isZhejiang = (w: WarehouseOptions['warehouses'][number]) =>
    w.province === '浙江' || (!w.province && w.city === '杭州');
  const provinceRank = (w: WarehouseOptions['warehouses'][number]) =>
    isZhejiang(w) ? 0 : w.province ? 1 : 2;
  const provinceName = (w: WarehouseOptions['warehouses'][number]) =>
    isZhejiang(w) ? '浙江' : (w.province ?? '');
  return [...options.warehouses].sort((a, b) =>
    Number(b.id === options.employeeWarehouseId) - Number(a.id === options.employeeWarehouseId)
    || provinceRank(a) - provinceRank(b)
    || provinceName(a).localeCompare(provinceName(b), 'zh-CN')
    || Number(b.city === '杭州') - Number(a.city === '杭州')
    || Number(b.id === options.mainWarehouseId) - Number(a.id === options.mainWarehouseId)
    || a.city.localeCompare(b.city, 'zh-CN')
    || a.name.localeCompare(b.name, 'zh-CN'),
  );
}

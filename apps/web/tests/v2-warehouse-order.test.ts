import test from 'node:test';
import assert from 'node:assert/strict';
import { orderedWarehouses } from '../src/v2/ui/warehouse-order.ts';
import { findMainWarehouseId, inferWarehouseCity, inferWarehouseProvince, orderedResponsibleStaff } from '../src/v2/pages/transfer/warehouse-region.ts';

test('orderedWarehouses puts Zhejiang first, Hangzhou first within Zhejiang, 多立方总仓 at top of Hangzhou, and groups other provinces', () => {
  const raw = [
    { id: 'w-hf1', name: '合肥银泰中心ST仓库' },
    { id: 'w-wx1', name: '江阴国购ST仓库' },
    { id: 'w-tz1', name: '台州临海银泰ST仓库' },
    { id: 'w-hz-dq', name: '丁桥店XM仓库' },
    { id: 'w-la1', name: '六安百大解放路ST仓库' },
    { id: 'w-hz-main', name: '杭州多立方总仓' },
    { id: 'w-jh1', name: '金华银泰ST仓库' },
    { id: 'w-hz-xh', name: '杭州西湖文化ST仓库' },
    { id: 'w-sh1', name: '上海南京路仓库' },
    { id: 'w-nb1', name: '宁海大厦ST仓库' },
  ];
  const mainWarehouseId = findMainWarehouseId(raw);
  assert.equal(mainWarehouseId, 'w-hz-main');

  const warehouses = raw.map(w => ({
    ...w,
    province: inferWarehouseProvince(w.name),
    city: inferWarehouseCity(w.name),
  }));

  const sorted = orderedWarehouses({ warehouses, mainWarehouseId });
  const names = sorted.map(w => w.name);

  assert.equal(names[0], '杭州多立方总仓');
  assert.deepEqual(sorted.slice(0, 3).map(w => w.city), ['杭州', '杭州', '杭州']);
  assert.ok(sorted.slice(0, 6).every(w => w.province === '浙江'));
  const nonZjProvinces = sorted.slice(6).map(w => w.province);
  assert.equal(nonZjProvinces.filter(p => p === '安徽').length, 2);
  const firstAh = nonZjProvinces.indexOf('安徽');
  assert.equal(nonZjProvinces[firstAh + 1], '安徽', 'same-province warehouses must be contiguous');

  const withEmp = orderedWarehouses({ warehouses, mainWarehouseId, employeeWarehouseId: 'w-nb1' });
  assert.equal(withEmp[0]!.id, 'w-nb1');
  assert.equal(withEmp[1]!.id, 'w-hz-main');

  // Even if another Hangzhou warehouse omits province, 多立方总仓 still stays #1
  const mixed = orderedWarehouses({
    mainWarehouseId: 'w-hz-main',
    warehouses: [
      { id: 'w-hz-no-prov', name: '杭州未标省仓库', city: '杭州' },
      { id: 'w-hz-main', name: '杭州多立方总仓', province: '浙江', city: '杭州' },
    ],
  });
  assert.equal(mixed[0]!.id, 'w-hz-main');
});

test('orderedResponsibleStaff pins self and same hall first, then sorts by store following warehouse province/city order', () => {
  const staff = [
    { id: 's-yk', name: '曹鲜莉', hallId: 'h-yk', hallName: '永康南龙ST' },
    { id: 's-hf', name: '王一', hallId: 'h-hf', hallName: '合肥银泰中心ST' },
    { id: 's-hz-lp', name: '陈景芳', hallId: 'h-lp', hallName: '杭州临平银泰ST' },
    { id: 's-hq-2', name: '陈建华', hallId: null, hallName: null },
    { id: 's-wx', name: '李二', hallId: 'h-wx', hallName: '江阴国购ST' },
    { id: 's-hq-me', name: '陈泽浩', hallId: null, hallName: null },
    { id: 's-hz-xh', name: '陈迭娅', hallId: 'h-xh', hallName: '杭州西湖文化ST' },
    { id: 's-jh', name: '陈彩玉', hallId: 'h-jh', hallName: '金华银泰ST' },
    { id: 's-nb-1', name: '赵六', hallId: 'h-nb', hallName: '宁海大厦ST' },
    { id: 's-nb-2', name: '钱七', hallId: 'h-nb', hallName: '宁海大厦ST' },
  ];

  // HQ account: self -> all HQ -> Hangzhou stores -> Zhejiang other cities -> Anhui -> Jiangsu
  const hqSorted = orderedResponsibleStaff(staff, { currentEmployeeId: 's-hq-me', currentHallId: null });
  assert.deepEqual(
    hqSorted.map(s => s.id),
    ['s-hq-me', 's-hq-2', 's-hz-lp', 's-hz-xh', 's-jh', 's-yk', 's-nb-2', 's-nb-1', 's-hf', 's-wx'],
  );

  // Store account (宁海大厦ST): self -> same store colleague -> HQ -> Hangzhou -> rest of Zhejiang -> Anhui -> Jiangsu
  const storeSorted = orderedResponsibleStaff(staff, { currentEmployeeId: 's-nb-1', currentHallId: 'h-nb' });
  assert.deepEqual(
    storeSorted.map(s => s.id),
    ['s-nb-1', 's-nb-2', 's-hq-2', 's-hq-me', 's-hz-lp', 's-hz-xh', 's-jh', 's-yk', 's-hf', 's-wx'],
  );
});

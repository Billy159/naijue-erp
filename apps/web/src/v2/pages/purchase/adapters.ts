import { useEffect, useMemo, useState } from 'react';
import type { TransferWarehouseReference } from '../../../../../../packages/application/src/transfer-query-ports.ts';
import { effectiveOperationalRole } from '../../../../../../packages/domain/src/roles.ts';
import type { AuthenticationPrincipal } from '../../../authentication/contracts.ts';
import type { ReadScope } from '../../../loading/read-scope.ts';
import type { PurchaseSupplierCandidateDto } from '../../../purchases/contracts.ts';
import type { PurchaseHttpClient } from '../../../purchases/http-client.ts';
import { createCurrentFormHttpReader } from '../../../current-form/http-reader.ts';
import { createStaffSettingsHttpReader } from '../../../staff-settings/http-client.ts';
import { HttpQueryError, type HttpQueryOptions } from '../../../transport/http-query.ts';
import type { WarehouseOptions } from '../../ui/index.ts';
import {
  findMainWarehouseId, groupRetouchedImages, inferWarehouseCity, inferWarehouseInitials,
  inferWarehouseProvince, isSameResponsibleHall, orderedResponsibleStaff,
  useProductArchive, useRemoteProductSearch,
} from '../transfer/adapters.ts';
export {
  findMainWarehouseId, groupRetouchedImages, inferWarehouseCity, inferWarehouseInitials,
  inferWarehouseProvince, isSameResponsibleHall, orderedResponsibleStaff,
  useProductArchive, useRemoteProductSearch,
};
const SUPPLIER_CITY_TOKENS: readonly (readonly [string, string])[] = [
  ['石家庄', '石家庄'], ['哈尔滨', '哈尔滨'], ['呼和浩特', '呼和浩特'], ['乌鲁木齐', '乌鲁木齐'], ['连云港', '连云港'], ['秦皇岛', '秦皇岛'], ['张家港', '张家港'],
  ['濮院', '濮院'], ['桐乡', '桐乡'], ['屠甸', '桐乡'], ['海宁', '海宁'], ['平湖', '平湖'], ['嘉兴', '嘉兴'], ['杭州', '杭州'], ['四季青', '杭州'], ['九堡', '杭州'],
  ['温州', '温州'], ['苍南', '温州'], ['瑞安', '瑞安'], ['乐清', '温州'], ['台州', '台州'], ['义乌', '义乌'], ['宁波', '宁波'], ['绍兴', '绍兴'], ['柯桥', '绍兴'], ['湖州', '湖州'], ['织里', '湖州'], ['金华', '金华'], ['诸暨', '诸暨'], ['慈溪', '宁波'], ['余姚', '宁波'],
  ['常熟', '常熟'], ['尚湖', '常熟'], ['苏州', '苏州'], ['盛泽', '苏州'], ['无锡', '无锡'], ['南京', '南京'], ['常州', '常州'], ['南通', '南通'], ['徐州', '徐州'], ['扬州', '扬州'], ['镇江', '镇江'], ['泰州', '泰州'], ['盐城', '盐城'], ['昆山', '昆山'],
  ['普宁', '普宁'], ['广州', '广州'], ['番禺', '广州'], ['十三行', '广州'], ['沙河', '广州'], ['佛山', '佛山'], ['中山', '中山'], ['深圳', '深圳'], ['东莞', '东莞'], ['虎门', '东莞'], ['大朗', '东莞'], ['惠州', '惠州'], ['汕头', '汕头'], ['揭阳', '揭阳'], ['潮州', '潮州'], ['珠海', '珠海'], ['江门', '江门'],
  ['石狮', '石狮'], ['泉州', '泉州'], ['晋江', '晋江'], ['厦门', '厦门'], ['福州', '福州'], ['漳州', '漳州'], ['福鼎', '福鼎'], ['莆田', '莆田'],
  ['北京', '北京'], ['上海', '上海'], ['天津', '天津'], ['重庆', '重庆'], ['廊坊', '廊坊'], ['永清', '永清'], ['辛集', '辛集'], ['保定', '保定'], ['沧州', '沧州'], ['白沟', '白沟'], ['清河', '清河'], ['西柳', '西柳'], ['辽源', '辽源'], ['沈阳', '沈阳'], ['大连', '大连'],
  ['武汉', '武汉'], ['成都', '成都'], ['长沙', '长沙'], ['郑州', '郑州'], ['西安', '西安'], ['济南', '济南'], ['青岛', '青岛'], ['即墨', '青岛'], ['烟台', '烟台'], ['威海', '威海'], ['合肥', '合肥'], ['南昌', '南昌'],
];
const SUPPLIER_PROVINCE_TOKENS = ['浙江', '江苏', '广东', '福建', '河北', '山东', '河南', '湖南', '湖北', '四川', '辽宁', '吉林', '黑龙江', '安徽', '江西', '山西', '陕西', '广西', '云南', '贵州', '海南'] as const;
export function inferSupplierCity(name: string): string | undefined {
  let bestIdx = Number.POSITIVE_INFINITY, bestCity: string | undefined;
  for (const [token, city] of SUPPLIER_CITY_TOKENS) {
    const idx = name.indexOf(token);
    if (idx >= 0 && idx < bestIdx) { bestIdx = idx; bestCity = city; }
  }
  if (bestCity) return bestCity;
  for (const prov of SUPPLIER_PROVINCE_TOKENS) {
    const idx = name.indexOf(prov);
    if (idx >= 0 && idx < bestIdx) { bestIdx = idx; bestCity = prov; }
  }
  return bestCity;
}
export function buildSupplierChoice(s: { readonly id: string; readonly name: string; readonly code?: string }, fallbackMeta?: string) {
  const city = inferSupplierCity(s.name), meta = city ?? fallbackMeta;
  return { value: s.id, label: s.name, ...(meta ? { meta } : {}), search: `${s.name} ${city ?? ''} ${s.code ?? ''}`.trim() };
}
export function pickDefaultPurchaseWarehouse(warehouses: readonly { readonly id: string; readonly name: string }[]): { readonly id: string; readonly name: string } | null {
  if (!warehouses.length) return null;
  const hit = warehouses.find(w => w.name === '多立方总仓') ?? warehouses.find(w => w.name === '杭州多立方总仓')
    ?? warehouses.find(w => w.name.includes('多立方总仓')) ?? warehouses.find(w => w.name.includes('总仓')) ?? warehouses[0]!;
  return { id: hit.id, name: hit.name };
}
export function buildWarehouseOptions(
  list: readonly { readonly id: string; readonly name: string; readonly hallId?: string; readonly hallName?: string }[],
  hallId: string | null,
): WarehouseOptions {
  const empWh = hallId ? list.find(w => w.hallId === hallId) : undefined;
  const mainWarehouseId = findMainWarehouseId(list);
  return {
    employeeWarehouseId: empWh?.id ?? '',
    ...(mainWarehouseId ? { mainWarehouseId } : {}),
    warehouses: list.map(w => {
      const province = inferWarehouseProvince(w.name, w.hallName);
      const city = inferWarehouseCity(w.name, w.hallName);
      return { id: w.id, name: w.name, ...(province ? { province } : {}), city, initials: inferWarehouseInitials(w.name, city, w.hallName) };
    }),
  };
}
export function usePurchaseWarehouses(p: { client: PurchaseHttpClient; scope: ReadScope; hallId: string | null; enabled?: boolean; denied: (error: HttpQueryError) => void }) {
  const enabled = p.enabled ?? true;
  const [warehouses, setWarehouses] = useState<readonly TransferWarehouseReference[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(false);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    if (!enabled || !p.scope.active) return;
    const ctrl = new AbortController(), signal = AbortSignal.any([p.scope.signal, ctrl.signal]);
    setLoading(true); setError(false);
    void (async () => {
      try {
        const all: TransferWarehouseReference[] = [];
        for (let page = 1; page <= 20; page++) {
          const res = await p.client.readWarehouses('', page, 100, signal);
          if (signal.aborted) return;
          all.push(...res.items);
          if (BigInt(all.length) >= BigInt(res.exactTotal) || res.items.length === 0) break;
        }
        if (!signal.aborted) setWarehouses([...new Map(all.map(w => [w.id, w])).values()]);
      } catch (err) { if (!signal.aborted) { if (err instanceof HttpQueryError && ['unauthenticated', 'forbidden'].includes(err.kind)) p.denied(err); else setError(true); } }
      finally { if (!signal.aborted) setLoading(false); }
    })();
    return () => ctrl.abort();
  }, [enabled, p.client, p.scope, p.denied, attempt]);
  const byId = useMemo(() => new Map(warehouses.map(w => [w.id, w])), [warehouses]);
  const warehouseOptions = useMemo(() => buildWarehouseOptions(warehouses, p.hallId), [warehouses, p.hallId]);
  return { warehouses, byId, warehouseOptions, loading, error, retry: () => setAttempt(n => n + 1) };
}
export function usePurchaseSuppliers(p: { client: PurchaseHttpClient; scope: ReadScope; enabled?: boolean; denied: (error: HttpQueryError) => void }) {
  const enabled = p.enabled ?? true;
  const [suppliers, setSuppliers] = useState<readonly PurchaseSupplierCandidateDto[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(false);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    if (!enabled || !p.scope.active) return;
    const ctrl = new AbortController(), signal = AbortSignal.any([p.scope.signal, ctrl.signal]);
    setLoading(true); setError(false);
    void (async () => {
      try {
        const all: PurchaseSupplierCandidateDto[] = [];
        for (let page = 1; page <= 20; page++) {
          const res = await p.client.readSuppliers('', page, 100, signal);
          if (signal.aborted) return;
          all.push(...res.items);
          if (all.length >= res.total || res.items.length === 0) break;
        }
        if (!signal.aborted) setSuppliers([...new Map(all.map(s => [s.id, s])).values()]);
      } catch (err) { if (!signal.aborted) { if (err instanceof HttpQueryError && ['unauthenticated', 'forbidden'].includes(err.kind)) p.denied(err); else setError(true); } }
      finally { if (!signal.aborted) setLoading(false); }
    })();
    return () => ctrl.abort();
  }, [enabled, p.client, p.scope, p.denied, attempt]);
  const byId = useMemo(() => new Map(suppliers.map(s => [s.id, s])), [suppliers]);
  return { suppliers, byId, loading, error, retry: () => setAttempt(n => n + 1) };
}
export interface PurchaseResponsibleOption { readonly id: string; readonly name: string; readonly hallId: string | null; readonly hallName: string | null; readonly hallKnown?: boolean }
export function usePurchaseResponsibleStaff(p: { client: PurchaseHttpClient; http: HttpQueryOptions; principal: AuthenticationPrincipal; scope: ReadScope; enabled?: boolean; denied: (error: HttpQueryError) => void }) {
  const enabled = p.enabled ?? true;
  const [staff, setStaff] = useState<readonly PurchaseResponsibleOption[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const staffReader = useMemo(() => createStaffSettingsHttpReader(p.http), [p.http]);
  const currentFormReader = useMemo(() => createCurrentFormHttpReader(p.http), [p.http]);
  useEffect(() => {
    if (!enabled || !p.scope.active) return;
    const ctrl = new AbortController();
    const signal = AbortSignal.any([p.scope.signal, ctrl.signal]);
    setLoading(true); setError(false);
    void (async () => {
      try {
        const collected: { id: string; name: string }[] = [];
        for (let page = 1; page <= 20; page++) {
          const res = await p.client.readResponsibleStaff('', page, 100, signal);
          if (signal.aborted) return;
          collected.push(...res.items);
          if (BigInt(collected.length) >= BigInt(res.exactTotal) || res.items.length === 0) break;
        }
        const role = effectiveOperationalRole(p.principal) ?? p.principal.role;
        const hallById = new Map<string, { hallId: string | null; hallName: string | null }>();
        let hallEnriched = false;
        if (role === 'ADMIN') {
          try {
            for (let page = 1; page <= 20; page++) {
              const res = await staffReader.readList({
                parameters: { search: '', page, pageSize: 20, employmentStatus: '在职', role: '', hallId: null, loginStatus: '' },
                signal, identity: p.scope.identity, routeInstanceId: p.scope.routeInstanceId, entityId: null,
              });
              if (signal.aborted) return;
              for (const item of res.items) hallById.set(item.id, { hallId: item.hall?.id ?? null, hallName: item.hall?.name ?? null });
              hallEnriched = true;
              if (page * 20 >= res.total || res.items.length === 0) break;
            }
          } catch { /* optional hall enrichment */ }
        } else if (role === 'WAREHOUSE' || role === 'SALESPERSON') {
          try {
            for (let page = 1; page <= 20; page++) {
              const res = await currentFormReader.readSalesReferences(
                { kind: 'salesperson', hallId: null, search: '', page, pageSize: 20 },
                signal,
              );
              if (signal.aborted) return;
              for (const item of res.items) hallById.set(item.id, { hallId: item.hallId ?? null, hallName: item.hallName ?? null });
              hallEnriched = true;
              const total = Number(res.exactTotal);
              if (!Number.isSafeInteger(total) || page * 20 >= total || res.items.length === 0) break;
            }
          } catch { /* optional hall enrichment */ }
        }
        if (!signal.aborted) {
          const unique = [...new Map(collected.map(it => [it.id, it])).values()];
          setStaff(unique.map(it => {
            const meta = hallById.get(it.id);
            return {
              id: it.id, name: it.name,
              hallId: meta?.hallId ?? (it.id === p.principal.staffId ? p.principal.hallId : null),
              hallName: meta?.hallName ?? null,
              hallKnown: hallEnriched && hallById.has(it.id),
            };
          }));
        }
      } catch (err) {
        if (!signal.aborted) {
          if (err instanceof HttpQueryError && ['unauthenticated', 'forbidden'].includes(err.kind)) p.denied(err);
          else setError(true);
        }
      } finally { if (!signal.aborted) setLoading(false); }
    })();
    return () => ctrl.abort();
  }, [enabled, p.client, p.scope, p.principal, staffReader, currentFormReader, p.denied, attempt]);
  return { staff, loading, error, retry: () => setAttempt(n => n + 1) };
}

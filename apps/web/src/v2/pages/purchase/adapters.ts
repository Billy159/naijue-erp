import { useEffect, useMemo, useState } from 'react';
import type { TransferWarehouseReference } from '../../../../../../packages/application/src/transfer-query-ports.ts';
import { effectiveOperationalRole } from '../../../../../../packages/domain/src/roles.ts';
import type { AuthenticationPrincipal } from '../../../authentication/contracts.ts';
import type { ReadScope } from '../../../loading/read-scope.ts';
import type { PurchaseSupplierCandidateDto } from '../../../purchases/contracts.ts';
import type { PurchaseHttpClient } from '../../../purchases/http-client.ts';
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
export interface PurchaseResponsibleOption { readonly id: string; readonly name: string; readonly hallId: string | null; readonly hallName: string | null }
export function usePurchaseResponsibleStaff(p: { client: PurchaseHttpClient; http: HttpQueryOptions; principal: AuthenticationPrincipal; scope: ReadScope; enabled?: boolean; denied: (error: HttpQueryError) => void }) {
  const enabled = p.enabled ?? true;
  const [staff, setStaff] = useState<readonly PurchaseResponsibleOption[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const staffReader = useMemo(() => createStaffSettingsHttpReader(p.http), [p.http]);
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
        const hallById = new Map<string, { hallId: string | null; hallName: string | null }>();
        if ((effectiveOperationalRole(p.principal) ?? p.principal.role) === 'ADMIN') {
          try {
            for (let page = 1; page <= 20; page++) {
              const res = await staffReader.readList({
                parameters: { search: '', page, pageSize: 20, employmentStatus: '在职', role: '', hallId: null, loginStatus: '' },
                signal, identity: p.scope.identity, routeInstanceId: p.scope.routeInstanceId, entityId: null,
              });
              if (signal.aborted) return;
              for (const item of res.items) hallById.set(item.id, { hallId: item.hall?.id ?? null, hallName: item.hall?.name ?? null });
              if (page * 20 >= res.total || res.items.length === 0) break;
            }
          } catch { /* optional hall enrichment */ }
        }
        if (!signal.aborted) {
          const unique = [...new Map(collected.map(it => [it.id, it])).values()];
          setStaff(unique.map(it => {
            const meta = hallById.get(it.id);
            return { id: it.id, name: it.name, hallId: meta?.hallId ?? (it.id === p.principal.staffId ? p.principal.hallId : null), hallName: meta?.hallName ?? null };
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
  }, [enabled, p.client, p.scope, p.principal, staffReader, p.denied, attempt]);
  return { staff, loading, error, retry: () => setAttempt(n => n + 1) };
}

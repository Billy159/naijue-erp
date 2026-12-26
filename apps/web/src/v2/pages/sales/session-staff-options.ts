import { effectiveOperationalRole } from '../../../../../../packages/domain/src/roles.ts';
import type { createCurrentFormHttpReader } from '../../../current-form/http-reader.ts';
import type { ReadScope } from '../../../loading/read-scope.ts';
import { createStaffSettingsHttpReader } from '../../../staff-settings/http-client.ts';
import { HttpQueryError } from '../../../transport/http-query.ts';
import type { V2Session } from '../../app/runtime.ts';
import { type V2SalesStaffOption } from './sales-matrix-operations.ts';

export function createSalesStaffOptionsReader(
  runtime: V2Session, scope: ReadScope, current: ReturnType<typeof createCurrentFormHttpReader>,
) {
  const staffReader = createStaffSettingsHttpReader(runtime.http);

  return async (signal: AbortSignal): Promise<readonly V2SalesStaffOption[]> => {
    const auth = runtime.auth.getSnapshot();
    if (signal.aborted) throw new HttpQueryError('aborted', 'QUERY_ABORTED');
    if (auth.phase !== 'authenticated' || !auth.principal) throw new HttpQueryError('unauthenticated', 'UNAUTHENTICATED');
    const op = effectiveOperationalRole(auth.principal);
    if (!scope.active) throw new HttpQueryError('forbidden', 'FORBIDDEN');
    const collected: V2SalesStaffOption[] = [];
    for (let page = 1; page <= 20; page++) {
      if (op === 'ADMIN') {
        const res = await staffReader.readList({
          parameters: { search: '', page, pageSize: 20, employmentStatus: '在职', role: '', hallId: null, loginStatus: '' },
          signal,
          identity: scope.identity,
          routeInstanceId: scope.routeInstanceId,
          entityId: null,
        });
        if (signal.aborted) return [];
        for (const item of res.items) {
          collected.push({
            id: item.id,
            name: item.name,
            hallId: item.hall?.id ?? null,
            hallName: item.hall?.name ?? null,
            role: item.role || null,
          });
        }
        if (page * 20 >= res.total || res.items.length === 0) break;
      } else {
        const res = await current.readSalesReferences({ kind: 'salesperson', hallId: null, search: '', page, pageSize: 20 }, signal);
        if (signal.aborted) return [];
        const total = Number(res.exactTotal);
        for (const item of res.items) {
          collected.push({
            id: item.id,
            name: item.name,
            hallId: item.hallId ?? null,
            hallName: item.hallName ?? null,
            role: null,
          });
        }
        if (!Number.isSafeInteger(total) || page * 20 >= total || res.items.length === 0) break;
      }
    }
    return collected;
  };
}

import { entityId, version as nativeVersion, type EntityId, type Version } from '../../../../packages/domain/src/values.ts';
import type { QueryRead } from '../loading/latest-query.ts';
import { createHttpJsonQuery, type HttpQueryOptions } from './http-query.ts';
import { exactRecord, expectedPageRowCount, isIsoTimestamp } from './response-validation.ts';

export type DocumentHistoryAction = 'SAVE' | 'APPROVE' | 'UNAPPROVE' | 'VOID';

export interface DocumentHistoryEntry {
  readonly id: EntityId<'audit'>;
  readonly operationId: EntityId<'operation'>;
  readonly actorAccountId: EntityId<'account'>;
  readonly action: DocumentHistoryAction;
  readonly occurredAt: string;
  readonly oldVersion: Version | null;
  readonly newVersion: Version;
}

function checkedAuditVersion(value: unknown): Version {
  if (!Number.isSafeInteger(value) || (value as number) < 1) throw new TypeError('Invalid audit version.');
  return nativeVersion(value as number);
}

function checkedAuditId(value: unknown): EntityId<'audit'> {
  if (typeof value !== 'string') throw new TypeError('Invalid audit identity.');
  return entityId('audit', value);
}

export function createDocumentHistoryHttpReader<
  TIdKey extends 'salesId' | 'transferId',
  TPageSize extends number,
  TQuery extends Record<TIdKey, string> & { readonly page: number; readonly pageSize: TPageSize },
>(
  options: HttpQueryOptions,
  config: {
    readonly endpoint: '/sales/history/query' | '/transfers/history/query';
    readonly idKey: TIdKey;
    readonly label: string;
    readonly parseQuery: (input: unknown) => TQuery;
  },
): {
  readHistory(
    read: QueryRead<TQuery>,
  ): Promise<
    Record<TIdKey, string> & {
      readonly page: number;
      readonly pageSize: TPageSize;
      readonly exactTotal: string;
      readonly items: readonly DocumentHistoryEntry[];
    }
  >;
} {
  const http = createHttpJsonQuery(options);
  return Object.freeze({
    readHistory(read: QueryRead<TQuery>) {
      const query = config.parseQuery({ ...read.parameters });
      const targetId = query[config.idKey];
      return http.post(config.endpoint, query, read.signal, value => {
        const row = exactRecord(value, [config.idKey, 'page', 'pageSize', 'exactTotal', 'items'], `Invalid ${config.label} history.`);
        if (
          row[config.idKey] !== targetId ||
          row.page !== query.page ||
          row.pageSize !== query.pageSize ||
          typeof row.exactTotal !== 'string' ||
          !/^(?:0|[1-9]\d{0,19})$/.test(row.exactTotal) ||
          !Array.isArray(row.items)
        ) {
          throw new TypeError('Wrong history target/page.');
        }
        if (row.items.length !== expectedPageRowCount(row.exactTotal, query.page, query.pageSize)) {
          throw new TypeError('Incomplete history page.');
        }
        const items = row.items.map((entry: unknown): DocumentHistoryEntry => {
          const item = exactRecord(
            entry,
            ['id', 'operationId', 'actorAccountId', 'action', 'occurredAt', 'oldVersion', 'newVersion'],
            `Invalid ${config.label} history.`,
          );
          if (!['SAVE', 'APPROVE', 'UNAPPROVE', 'VOID'].includes(item.action as string) || !isIsoTimestamp(item.occurredAt)) {
            throw new TypeError('Invalid audit action/time.');
          }
          const newVersion = checkedAuditVersion(item.newVersion);
          const oldVersion = item.oldVersion === null ? null : checkedAuditVersion(item.oldVersion);
          return Object.freeze({
            id: checkedAuditId(item.id),
            operationId: entityId('operation', checkedAuditId(item.operationId)),
            actorAccountId: entityId('account', checkedAuditId(item.actorAccountId)),
            action: item.action as DocumentHistoryAction,
            occurredAt: item.occurredAt,
            oldVersion,
            newVersion,
          });
        });
        if (new Set(items.map(item => item.id)).size !== items.length) throw new TypeError('Duplicate audit identity.');
        return Object.freeze({
          [config.idKey]: targetId,
          page: query.page,
          pageSize: query.pageSize,
          exactTotal: row.exactTotal,
          items: Object.freeze(items),
        }) as Record<TIdKey, string> & {
          readonly page: number;
          readonly pageSize: TPageSize;
          readonly exactTotal: string;
          readonly items: readonly DocumentHistoryEntry[];
        };
      });
    },
  });
}

/** Only the model members consumed by the TypeScript capacity fixture. The
 * branded token still comes from the isolated host module, never this type. */
import type {EventEmitter} from 'node:events';
import type {PgSalesPool} from '../../adapters/postgres/src/sales-unit-of-work.ts';
import type {
  Fresh35OrdinaryConnection,
  admitFresh35SyntheticOrdinaryPoolV1,
  closeFresh35OrdinaryAdmissionV2,
} from '../../tools/unified-import/fresh35-host-session.mjs';

export const ordinaryHostUrl: string;
export function model(options: {synthetic: true; recordParentPrivate?: boolean; pollFixtureWatches?: boolean}): Promise<{
  api: {
    admitFresh35SyntheticOrdinaryPoolV1: typeof admitFresh35SyntheticOrdinaryPoolV1;
    closeFresh35OrdinaryAdmissionV2: typeof closeFresh35OrdinaryAdmissionV2;
    expire(): void;
    modelWatchedPaths(): string[];
    activeWatchers(): number;
    firstWatcher(): EventEmitter | undefined;
  };
  moduleURL: string;
  hostPath: string;
  connection: Fresh35OrdinaryConnection;
  row: {
    database: string;
    sessionUser: string;
    databaseOid: string;
    postmasterStart: string;
  };
  client(): Awaited<ReturnType<PgSalesPool['connect']>>;
  dispose(): Promise<void>;
}>;

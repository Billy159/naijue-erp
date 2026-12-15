import { createContext, useContext, useSyncExternalStore, type ReactNode } from 'react';
import type { ReplicaSession } from './common/session.ts';

export { createReplicaSession } from './common/session.ts';
export type { ReplicaSession } from './common/session.ts';

const SessionContext = createContext<ReplicaSession | null>(null);

export function ReplicaSessionProvider({ session, children }: { readonly session: ReplicaSession; readonly children: ReactNode }) {
  return <SessionContext.Provider value={session}>{children}</SessionContext.Provider>;
}

export function useReplicaSession(): ReplicaSession {
  const session = useContext(SessionContext);
  if (!session) throw new Error('The copied Demo host must provide its session.');
  return session;
}

export function useReplicaAuthentication() {
  const { auth } = useReplicaSession();
  return useSyncExternalStore(auth.subscribe, auth.getSnapshot, auth.getSnapshot);
}

export { mountNormalReplica } from './common/runtime-host.tsx';
export type { ReadyPageOptions, MountedReplicaPage } from './common/ready-pages.tsx';

export async function createReplicaWorkbook(rows: AsyncIterable<readonly string[]> | readonly (readonly string[])[], title: string, signal?: AbortSignal): Promise<Uint8Array<ArrayBuffer>> {
  return (await import('../../workbook/xlsx-workbook.ts')).createOriginalWorkbook(rows, title, signal);
}

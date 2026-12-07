export { createReplicaSession, type ReplicaSession } from './common/core.ts';
export { mountNormalReplica } from './common/runtime-host.tsx';
export type { ReadyPageOptions, MountedReplicaPage } from './common/ui.tsx';
export async function createReplicaWorkbook(rows: AsyncIterable<readonly string[]> | readonly (readonly string[])[], title: string, signal?: AbortSignal): Promise<Uint8Array<ArrayBuffer>> {
  return (await import('./common/original-workbook.ts')).createOriginalWorkbook(rows, title, signal);
}

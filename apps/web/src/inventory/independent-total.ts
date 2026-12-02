import type { InventoryParameters, InventoryReader, StockTotal } from './contracts.ts';
import type { ReadScope } from '../loading/read-scope.ts';

export type IndependentTotalState = { readonly phase: 'idle' | 'loading' | 'error' }
  | { readonly phase: 'ready'; readonly total: StockTotal };

/** One summary per explicit applied search. Navigation never invokes start.
 * Tokens protect query switches even if an injected transport ignores abort. */
export function createIndependentInventoryTotal(scope: ReadScope, reader: InventoryReader,
  update: (result: IndependentTotalState) => void, onError: (error: unknown) => void) {
  let current: AbortController | null = null;
  const cancel = () => { const old = current; current = null; old?.abort(); };
  return {
    reset() { cancel(); update({ phase: 'idle' }); },
    cancel,
    async start(parameters: Readonly<InventoryParameters>) {
      if (!scope.active || !reader.readTotal) return;
      cancel();
      const request = new AbortController(); current = request;
      const signal = AbortSignal.any([request.signal, scope.signal]);
      const isCurrent = () => current === request && !signal.aborted;
      update({ phase: 'loading' });
      try {
        const total = await reader.readTotal({ parameters, signal, identity: scope.identity,
          routeInstanceId: scope.routeInstanceId, entityId: scope.entityId });
        if (isCurrent()) update({ phase: 'ready', total });
      } catch (error) {
        if (isCurrent()) { update({ phase: 'error' }); onError(error); }
      } finally { if (current === request) current = null; }
    }
  };
}

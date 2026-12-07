import type { CurrentFormPage, CurrentFormSku } from '../../../../packages/application/src/current-form-ports.ts';

export interface ReadIdentity { readonly accountId: string; readonly sessionRevision: string; readonly permissionRevision: string; readonly role?: string }

export class ReadScope {
  readonly identity: ReadIdentity; readonly routeInstanceId: string; readonly entityId: string | null;
  readonly #controller = new AbortController(); readonly #release: () => void;
  constructor(identity: ReadIdentity, routeInstanceId: string, entityId: string | null, release: () => void) {
    this.identity = Object.freeze({ ...identity }); this.routeInstanceId = routeInstanceId; this.entityId = entityId; this.#release = release;
  }
  get signal(): AbortSignal { return this.#controller.signal; }
  get active(): boolean { return !this.signal.aborted; }
  dispose(): void { if (!this.active) return; this.#release(); this.#controller.abort(); }
}
export class ReadContext {
  #identity: ReadIdentity | null = null;
  readonly #scopes = new Set<ReadScope>();
  constructor(identity?: ReadIdentity) { if (identity) this.replaceIdentity(identity); }
  replaceIdentity(identity: ReadIdentity | null): void {
    const next = identity ? validatedIdentity(identity) : null;
    this.#identity = null;
    for (const scope of [...this.#scopes]) scope.dispose();
    this.#identity = next;
  }
  createScope(routeInstanceId: string, entityId: string | null = null): ReadScope {
    if (!this.#identity) throw new Error('An active read identity is required.');
    if (!routeInstanceId.trim()) throw new Error('A route instance ID is required.');
    let scope: ReadScope;
    scope = new ReadScope(this.#identity, routeInstanceId, entityId, () => this.#scopes.delete(scope));
    this.#scopes.add(scope); return scope;
  }
  clear(): void { this.replaceIdentity(null); }
}
function validatedIdentity(identity: ReadIdentity): ReadIdentity {
  for (const v of [identity.accountId, identity.sessionRevision, identity.permissionRevision]) if (typeof v !== 'string' || !v.trim()) throw new Error('Identity fields must be non-empty revisions.');
  return Object.freeze({ accountId: identity.accountId, sessionRevision: identity.sessionRevision, permissionRevision: identity.permissionRevision, ...(identity.role === undefined ? {} : { role: identity.role }) });
}
export class InactiveReadScopeError extends Error {
  constructor() { super('The read scope is no longer active.'); this.name = 'InactiveReadScopeError'; }
}
export function snapshotQueryParameters<T>(parameters: T): Readonly<T> {
  const ancestors = new Set<object>();
  const copy = (value: unknown): unknown => {
    if (value === null || value === undefined || typeof value === 'string' || typeof value === 'boolean' || (typeof value === 'number' && Number.isFinite(value))) return value;
    if (typeof value !== 'object') throw new TypeError('Read parameters must contain only plain finite values.');
    if (ancestors.has(value)) throw new TypeError('Read parameters cannot be cyclic.');
    if (!Array.isArray(value) && Object.getPrototypeOf(value) !== Object.prototype && Object.getPrototypeOf(value) !== null) throw new TypeError('Convert dates and other objects to explicit plain read parameters.');
    ancestors.add(value);
    let result: unknown;
    if (Array.isArray(value)) result = value.map(copy);
    else {
      if (Object.getOwnPropertySymbols(value).length > 0) throw new TypeError('Read parameter keys must be strings.');
      const target: Record<string, unknown> = Object.create(null) as Record<string, unknown>;
      for (const k of Object.keys(value)) target[k] = copy((value as Record<string, unknown>)[k]);
      result = target;
    }
    ancestors.delete(value); return Object.freeze(result);
  };
  return copy(parameters) as Readonly<T>;
}
export interface QueryExecution<P> { readonly sequence: number; readonly parameters: Readonly<P> }
export interface QuerySuccess<P, D> extends QueryExecution<P> { readonly data: D }
export interface QuerySnapshot<P, D> { readonly phase: 'idle' | 'loading' | 'success' | 'error' | 'stale' | 'disposed'; readonly request: QueryExecution<P> | null; readonly success: QuerySuccess<P, D> | null; readonly error: unknown | null }
export type QueryOutcome<D> = { readonly status: 'success'; readonly data: D } | { readonly status: 'error'; readonly error: unknown } | { readonly status: 'discarded'; readonly reason: 'superseded' | 'disposed' | 'older-version' };
export interface QueryRead<P> { readonly parameters: Readonly<P>; readonly signal: AbortSignal; readonly identity: ReadIdentity; readonly routeInstanceId: string; readonly entityId: string | null }
export interface LatestQueryOptions<P, D> { readonly scope: ReadScope; readonly execute: (read: QueryRead<P>) => Promise<D>; readonly versionOf?: (data: D) => bigint; readonly onSubscriberError?: (error: unknown) => void }

export class LatestQuery<P, D> {
  readonly #options: LatestQueryOptions<P, D>; readonly #listeners = new Set<() => void>(); readonly #onScopeAbort = () => this.dispose();
  #sequence = 0; #controller: AbortController | null = null; #knownVersion: bigint | null = null;
  #snapshot: QuerySnapshot<P, D> = Object.freeze({ phase: 'idle', request: null, success: null, error: null });
  constructor(options: LatestQueryOptions<P, D>) {
    this.#options = Object.freeze({ ...options });
    options.scope.signal.addEventListener('abort', this.#onScopeAbort, { once: true });
    if (!options.scope.active) this.dispose();
  }
  getSnapshot = (): QuerySnapshot<P, D> => this.#snapshot;
  subscribe = (l: () => void): (() => void) => { if (this.#snapshot.phase === 'disposed') return () => {}; this.#listeners.add(l); return () => { this.#listeners.delete(l); }; };
  async run(parameters: P): Promise<QueryOutcome<D>> {
    if (!this.#options.scope.active || this.#snapshot.phase === 'disposed') return { status: 'discarded', reason: 'disposed' };
    const exec = Object.freeze({ sequence: ++this.#sequence, parameters: snapshotQueryParameters(parameters) });
    this.#controller?.abort(); const ctrl = new AbortController(); this.#controller = ctrl;
    this.#publish({ phase: 'loading', request: exec, success: this.#snapshot.success, error: null });
    try {
      const early = this.#discarded(exec.sequence); if (early) return early;
      const data = await abortableRead(() => this.#options.execute({ parameters: exec.parameters, signal: ctrl.signal, identity: this.#options.scope.identity, routeInstanceId: this.#options.scope.routeInstanceId, entityId: this.#options.scope.entityId }), ctrl.signal);
      const disc = this.#discarded(exec.sequence); if (disc) return disc;
      const ver = this.#version(data);
      if (ver !== null && this.#knownVersion !== null && ver < this.#knownVersion) { this.#publish({ phase: 'stale', request: exec, success: this.#snapshot.success, error: null }); return this.#discarded(exec.sequence) ?? { status: 'discarded', reason: 'older-version' }; }
      if (ver !== null) this.#knownVersion = ver;
      this.#publish({ phase: 'success', request: exec, success: Object.freeze({ ...exec, data }), error: null });
      return this.#discarded(exec.sequence) ?? { status: 'success', data };
    } catch (error: unknown) {
      const disc = this.#discarded(exec.sequence); if (disc) return disc;
      this.#publish({ phase: 'error', request: exec, success: this.#snapshot.success, error });
      return this.#discarded(exec.sequence) ?? { status: 'error', error };
    } finally { if (this.#controller === ctrl) this.#controller = null; }
  }
  acceptAuthoritative(parameters: P, data: D): void {
    if (!this.#options.scope.active || this.#snapshot.phase === 'disposed') throw new InactiveReadScopeError();
    const snapshot = snapshotQueryParameters(parameters), ver = this.#version(data);
    if (ver !== null && this.#knownVersion !== null && ver < this.#knownVersion) throw new Error('An authoritative response cannot regress the known entity version.');
    const exec = Object.freeze({ sequence: ++this.#sequence, parameters: snapshot });
    this.#controller?.abort(); this.#controller = null; if (ver !== null) this.#knownVersion = ver;
    this.#publish({ phase: 'success', request: exec, success: Object.freeze({ ...exec, data }), error: null });
  }
  cancel(): void { if (this.#snapshot.phase === 'disposed') return; ++this.#sequence; this.#controller?.abort(); this.#controller = null; const s = this.#snapshot.success; this.#publish({ phase: s ? 'success' : 'idle', request: s, success: s, error: null }); }
  dispose(): void { if (this.#snapshot.phase === 'disposed') return; ++this.#sequence; this.#controller?.abort(); this.#controller = null; this.#knownVersion = null; this.#options.scope.signal.removeEventListener('abort', this.#onScopeAbort); this.#publish({ phase: 'disposed', request: null, success: null, error: null }); this.#listeners.clear(); }
  #version(data: D): bigint | null { if (!this.#options.versionOf) return null; const v = this.#options.versionOf(data); if (typeof v !== 'bigint' || v < 0n) throw new TypeError('Entity versions must be non-negative bigints.'); return v; }
  #discarded(seq: number): QueryOutcome<D> | null { return !this.#options.scope.active || this.#snapshot.phase === 'disposed' ? { status: 'discarded', reason: 'disposed' } : seq !== this.#sequence ? { status: 'discarded', reason: 'superseded' } : null; }
  #publish(s: QuerySnapshot<P, D>): void { this.#snapshot = Object.freeze(s); for (const l of [...this.#listeners]) try { l(); } catch (e: unknown) { try { this.#options.onSubscriberError?.(e); } catch {} } }
}
function abortableRead<T>(start: () => Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const aborted = () => reject(new InactiveReadScopeError());
    signal.addEventListener('abort', aborted, { once: true });
    if (signal.aborted) { signal.removeEventListener('abort', aborted); aborted(); return; }
    let read: Promise<T>; try { read = start(); } catch (e: unknown) { signal.removeEventListener('abort', aborted); reject(e); return; }
    Promise.resolve(read).then(resolve, reject).finally(() => signal.removeEventListener('abort', aborted));
  });
}
export class BoundedReadPool {
 #active=0;readonly #waiters=new Set<()=>void>();
 readonly limit:number;constructor(limit=4){this.limit=limit;}
 async read<T>(signal:AbortSignal,work:()=>Promise<T>):Promise<T>{
  signal.throwIfAborted();
  while(this.#active>=this.limit){await new Promise<void>((resolve,reject)=>{const wake=()=>{cleanup();resolve();},abort=()=>{cleanup();reject(signal.reason);},cleanup=()=>{this.#waiters.delete(wake);signal.removeEventListener('abort',abort);};this.#waiters.add(wake);signal.addEventListener('abort',abort,{once:true});if(signal.aborted)abort();});signal.throwIfAborted();}
  signal.throwIfAborted();this.#active++;
  return new Promise<T>((resolve,reject)=>{const abort=()=>reject(signal.reason);signal.addEventListener('abort',abort,{once:true});Promise.resolve().then(()=>{signal.throwIfAborted();return work();}).then(value=>{if(!signal.aborted)resolve(value);},reject).finally(()=>{signal.removeEventListener('abort',abort);this.#active--;for(const wake of [...this.#waiters])wake();});});
 }
}
export async function runBoundedReads<T,R>(items:readonly T[],signal:AbortSignal,work:(item:T,index:number,signal:AbortSignal)=>Promise<R>):Promise<R[]>{
 const results:R[]=new Array(items.length);let next=0;const own=new AbortController(),combined=AbortSignal.any([signal,own.signal]);
 await Promise.all(Array.from({length:Math.min(4,items.length)},async()=>{try{for(;;){combined.throwIfAborted();const index=next++;if(index>=items.length)return;results[index]=await work(items[index]!,index,combined);combined.throwIfAborted();}}catch(error){own.abort(error);throw error;}}));return results;
}
export async function readCompleteSkuPages(pool:BoundedReadPool,signal:AbortSignal,read:(page:number,signal:AbortSignal)=>Promise<CurrentFormPage<CurrentFormSku>>,firstPage:number,productId:string,sizeGroupId:string):Promise<{first:CurrentFormPage<CurrentFormSku>;items:readonly CurrentFormSku[]}>{
 const first=await pool.read(signal,()=>read(firstPage,signal));
 if(typeof first.exactTotal!=='bigint'||first.exactTotal<0n||first.exactTotal>5000n)throw new Error('SKU_READ_BUDGET_EXCEEDED');
 const pages=Math.max(1,Number((first.exactTotal+19n)/20n));if(pages>250||firstPage>pages)throw new Error('SKU_READ_BUDGET_EXCEEDED');
 const check=(data:CurrentFormPage<CurrentFormSku>,page:number)=>{if(data.page!==page||data.pageSize!==20||data.exactTotal!==first.exactTotal||data.items.length!==Math.min(20,Math.max(0,Number(first.exactTotal)-(page-1)*20)))throw new Error('SKU_PAGE_INCOMPLETE');return data;};check(first,firstPage);
 const indices=Array.from({length:pages},(_,i)=>i+1).filter(page=>page!==firstPage);
 const rest=await runBoundedReads(indices,signal,async(page,_index,operationSignal)=>check(await pool.read(operationSignal,()=>read(page,operationSignal)),page));signal.throwIfAborted();
 const all=[first,...rest].sort((a,b)=>a.page-b.page).flatMap(data=>data.items),ids=new Set<string>(),coordinates=new Set<string>();
 for(const sku of all){const key=JSON.stringify([sku.colorId,sku.fitId,sku.sizeId]);if(sku.productId!==productId||sku.sizeGroupId!==sizeGroupId||ids.has(sku.id)||coordinates.has(key))throw new Error('SKU_SET_INCONSISTENT');ids.add(sku.id);coordinates.add(key);}
 if(BigInt(all.length)!==first.exactTotal)throw new Error('SKU_SET_INCOMPLETE');return {first,items:all};
}

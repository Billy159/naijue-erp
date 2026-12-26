import type { ReadScope } from '../loading/read-scope.ts';
import type { SettingsErrors } from './stores/maintenance-contracts.ts';

export function immutableClone<T>(value: T): T {
  const copy: T = structuredClone(value);
  const freeze = (item: unknown): void => {
    if (!item || typeof item !== 'object' || Object.isFrozen(item)) return;
    for (const child of Object.values(item)) freeze(child);
    Object.freeze(item);
  };
  freeze(copy);
  return copy;
}

interface WriteState<C, R, E> {
  readonly phase: 'idle' | 'submitting' | 'uncertain' | 'recovering' | 'rejected' | 'committed';
  readonly command: C | null;
  readonly result: R | null;
  readonly error: E | null;
}
interface EditorSnapshot<D, C, R, E> {
  readonly draft: Readonly<D> | null;
  readonly errors: SettingsErrors;
  readonly dirty: boolean;
  readonly closePrompt: boolean;
  readonly disposed: boolean;
  readonly write: WriteState<C, R, E>;
}
export interface MaintenanceOptions<K, Client, R> {
  readonly client: Client;
  readonly newRequestKey: () => string;
  readonly writesEnabled: () => boolean;
  readonly onAccessFailure: (kind: 'unauthenticated' | 'forbidden') => void;
  readonly onCommitted?: (kind: K, result: R) => void;
  readonly hasOtherUnresolvedWrite?: () => boolean;
}
interface Client<K, C> {
  execute(kind: K, command: C, signal: AbortSignal): Promise<unknown>;
  receipt(kind: K, command: C, signal: AbortSignal): Promise<unknown>;
}
interface MaintenanceDomain<K, Entry, D, C, R, E> {
  readonly mismatch: string;
  draft(record: Entry | null): D;
  validate(kind: K, draft: Readonly<D>, record: Entry | null): SettingsErrors;
  command(kind: K, draft: Readonly<D>, record: Entry | null, newRequestKey: () => string): C;
  result(value: unknown, kind: K, command: C): R;
  receipt(value: unknown, kind: K, command: C): { readonly result: R };
  invalidCommand(): E;
  failure(error: unknown, outcome: 'uncertain' | 'read'): E;
}
const emptyWrite = () => Object.freeze({ phase: 'idle' as const, command: null, result: null, error: null });

export class KindedMaintenanceEditorController<K, Entry extends { readonly kind: K }, D extends object, C, R, E extends { kind: string; outcome: string }> {
  readonly #domain: MaintenanceDomain<K, Entry, D, C, R, E>;
  readonly kind: K;
  #record: Entry | null;
  readonly scope: ReadScope;
  readonly #options: MaintenanceOptions<K, Client<K, C>, R> | undefined;
  readonly #listeners = new Set<() => void>();
  #baseline: Readonly<D> | null;
  #snapshot: EditorSnapshot<D, C, R, E>;
  readonly #abort = () => this.dispose();
  constructor(scope: ReadScope, kind: K, record: Entry | null, options: MaintenanceOptions<K, Client<K, C>, R> | undefined, domain: MaintenanceDomain<K, Entry, D, C, R, E>) {
    if (record && record.kind !== kind) throw new TypeError(domain.mismatch);
    this.#domain = domain;
    this.scope = scope; this.kind = kind; this.#record = immutableClone(record); this.#options = options;
    this.#baseline = immutableClone(domain.draft(record));
    this.#snapshot = Object.freeze({ draft: this.#baseline, errors: Object.freeze({}), dirty: false, closePrompt: false, disposed: false, write: emptyWrite() });
    scope.signal.addEventListener('abort', this.#abort, { once: true });
    if (!scope.active) this.dispose();
  }
  getSnapshot = (): EditorSnapshot<D, C, R, E> => this.#snapshot;
  get record(): Entry | null { return this.#record; }
  subscribe = (listener: () => void): (() => void) => { if (this.#snapshot.disposed) return () => {}; this.#listeners.add(listener); return () => { this.#listeners.delete(listener); }; };
  get writesEnabled(): boolean { return this.scope.active && !this.#snapshot.disposed && this.#options?.writesEnabled() === true; }
  get hasUnresolvedWrite(): boolean { return ['submitting', 'uncertain', 'recovering'].includes(this.#snapshot.write.phase); }
  get locked(): boolean { return this.hasUnresolvedWrite || this.#snapshot.write.phase === 'committed'; }
  update(patch: Partial<D>): void {
    if (!this.scope.active || this.#snapshot.disposed || !this.#snapshot.draft || this.locked) return;
    const draft = immutableClone({ ...this.#snapshot.draft, ...patch });
    this.#publish({ ...this.#snapshot, draft, errors: Object.freeze({}), dirty: JSON.stringify(draft) !== JSON.stringify(this.#baseline), closePrompt: false });
  }
  validate(): SettingsErrors {
    if (!this.#snapshot.draft || this.#snapshot.disposed) return Object.freeze({});
    const errors = Object.freeze({ ...this.#domain.validate(this.kind, this.#snapshot.draft, this.record) });
    this.#publish({ ...this.#snapshot, errors }); return errors;
  }
  async submit(): Promise<void> {
    const options = this.#options, draft = this.#snapshot.draft;
    if (!options || !draft || !this.writesEnabled || this.locked || Object.keys(this.validate()).length) return;
    if (this.record && !this.#snapshot.dirty) return;
    let command: C;
    try {
      command = immutableClone(this.#domain.command(this.kind, draft, this.record, () => options.newRequestKey()));
    } catch {
      this.#publish({ ...this.#snapshot, write: { phase: 'rejected', command: null, result: null, error: this.#domain.invalidCommand() } }); return;
    }
    this.#publish({ ...this.#snapshot, closePrompt: false, write: { phase: 'submitting', command, result: null, error: null } });
    try {
      const result = await options.client.execute(this.kind, command, this.scope.signal);
      if (!this.scope.active || this.#snapshot.disposed) return;
      this.#commit(command, this.#domain.result(result, this.kind, command));
    } catch (error: unknown) {
      if (!this.scope.active || this.#snapshot.disposed) return;
      const safe = this.#domain.failure(error, 'uncertain');
      const uncertain = !['not-sent', 'rejected'].includes(safe.outcome);
      this.#publish({ ...this.#snapshot, write: { phase: uncertain ? 'uncertain' : 'rejected', command, result: null, error: safe } });
      this.#accessFailure(safe);
    }
  }
  async recover(): Promise<void> {
    const options = this.#options, command = this.#snapshot.write.command;
    if (!options || !command || !this.scope.active || this.#snapshot.disposed || this.#snapshot.write.phase !== 'uncertain') return;
    this.#publish({ ...this.#snapshot, write: { phase: 'recovering', command, result: null, error: null } });
    try {
      const result = await options.client.receipt(this.kind, command, this.scope.signal);
      if (!this.scope.active || this.#snapshot.disposed) return;
      this.#commit(command, this.#domain.receipt(result, this.kind, command).result);
    } catch (error: unknown) {
      if (!this.scope.active || this.#snapshot.disposed) return;
      const safe = this.#domain.failure(error, 'read');
      this.#publish({ ...this.#snapshot, write: { phase: 'uncertain', command, result: null, error: safe } }); this.#accessFailure(safe);
    }
  }
  requestClose(): boolean {
    if (this.#snapshot.disposed) return true;
    if (this.hasUnresolvedWrite) return false;
    if (!this.#snapshot.dirty) { this.dispose(); return true; }
    this.#publish({ ...this.#snapshot, closePrompt: true }); return false;
  }
  keepEditing(): void { if (!this.#snapshot.disposed) this.#publish({ ...this.#snapshot, closePrompt: false }); }
  discard(): boolean { if (this.hasUnresolvedWrite) return false; this.dispose(); return true; }
  canLeave(): boolean { return !this.hasUnresolvedWrite && !this.#snapshot.dirty; }
  dispose(): void {
    if (this.#snapshot.disposed) return;
    this.scope.signal.removeEventListener('abort', this.#abort); this.#baseline = null; this.#record = null;
    this.#publish({ draft: null, errors: Object.freeze({}), dirty: false, closePrompt: false, disposed: true, write: emptyWrite() }); this.#listeners.clear();
  }
  #commit(command: C, result: R): void {
    this.#publish({ ...this.#snapshot, dirty: false, closePrompt: false, write: { phase: 'committed', command, result, error: null } });
    try { this.#options?.onCommitted?.(this.kind, result); } catch { /* A host refresh failure cannot undo a proven commit. */ }
  }
  #accessFailure(error: E): void {
    if (error.kind !== 'unauthenticated' && error.kind !== 'forbidden') return;
    if (error.kind === 'forbidden' && (this.hasUnresolvedWrite || this.#options?.hasOtherUnresolvedWrite?.())) return;
    this.scope.dispose();
    try { this.#options?.onAccessFailure(error.kind); } catch { /* Scope is already cleared. */ }
  }
  #publish(snapshot: EditorSnapshot<D, C, R, E>): void {
    this.#snapshot = Object.freeze({ ...snapshot, write: Object.freeze(snapshot.write) });
    for (const listener of [...this.#listeners]) { try { listener(); } catch { /* Identity cleanup must still finish. */ } }
  }
}

interface WorkspaceEditor {
  getSnapshot(): { readonly disposed: boolean };
  readonly hasUnresolvedWrite: boolean;
  canLeave(): boolean;
  requestClose(): boolean;
  discard(): boolean;
  dispose(): void;
}

export function createKindedMaintenanceWorkspace<K extends string, Entry, Editor extends WorkspaceEditor, View>(
  scope: ReadScope,
  empty: Record<K, null>,
  createView: (initialTab?: K) => View,
  createEditor: (kind: K, record: Entry | null, hasOtherUnresolvedWrite: () => boolean) => Editor,
) {
  let snapshot: Readonly<Record<K, Editor | null>> = Object.freeze(empty);
  let viewState: View | null = null;
  const kinds = Object.keys(empty) as K[];
  const hasUnresolvedWrite = () => kinds.some(kind => snapshot[kind]?.hasUnresolvedWrite);
  const listeners = new Set<() => void>();
  const notify = () => { for (const listener of [...listeners]) { try { listener(); } catch { /* Consumer only. */ } } };
  const matches = (other: ReadScope) => scope.active && other.active
    && (['accountId', 'sessionRevision', 'permissionRevision'] as const).every(key => scope.identity[key] === other.identity[key]);
  const close = (kind: K): boolean => {
    const editor = snapshot[kind];
    if (editor && !editor.getSnapshot().disposed && !editor.canLeave()) { editor.requestClose(); return false; }
    if (editor && !editor.discard()) return false;
    snapshot = Object.freeze({ ...snapshot, [kind]: null }); notify(); return true;
  };
  scope.signal.addEventListener('abort', () => {
    for (const kind of kinds) snapshot[kind]?.dispose();
    snapshot = Object.freeze({ ...empty });
    viewState = null;
    notify();
    listeners.clear();
  }, { once: true });
  return Object.freeze({
    scope, matches, close, hasUnresolvedWrite,
    getViewState: (initialTab?: K): View | null => scope.active ? viewState ??= createView(initialTab) : null,
    getSnapshot: () => snapshot,
    subscribe: (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; },
    open(kind: K, record: Entry | null): Editor | null {
      if (!scope.active || !kinds.includes(kind)) return null;
      const previous = snapshot[kind];
      if (previous && !previous.canLeave()) { previous.requestClose(); return null; }
      previous?.dispose();
      const editor = createEditor(kind, record, hasUnresolvedWrite);
      snapshot = Object.freeze({ ...snapshot, [kind]: editor });
      notify();
      return editor;
    },
    canLeave: () => kinds.every(kind => snapshot[kind]?.canLeave() ?? true),
    dispose: () => scope.dispose(),
  });
}

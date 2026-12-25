import type { ReadScope } from '../loading/read-scope.ts';
import type { TransferCommandWorkspace } from '../transfers/commands/controller.ts';
import type { TransferProposalSession } from './transfer-proposal.ts';

export interface TransferCreateSnapshot { readonly preparing: boolean; readonly notice: string | null; readonly disposed: boolean; readonly nativeHandoff: boolean }
export class TransferNewDocumentSession {
  readonly proposal: TransferProposalSession; readonly workspace: TransferCommandWorkspace;
  readonly #scope: ReadScope;
  readonly #listeners = new Set<() => void>(); #unsubscribe: () => void;
  #request: AbortController | null = null; #sequence = 0;
  #state: TransferCreateSnapshot = Object.freeze({ preparing: false, notice: null, disposed: false, nativeHandoff: false });
  constructor(options: { readonly proposal: TransferProposalSession; readonly workspace: TransferCommandWorkspace; readonly scope: ReadScope }) {
    if (!options.workspace.matchesIdentity(options.scope) || !options.proposal.matchesIdentity(options.scope)) throw new TypeError('Proposal and commands must share current identity.');
    this.proposal = options.proposal; this.workspace = options.workspace; this.#scope = options.scope;
    let previous = this.proposal.getSnapshot();
    this.#unsubscribe = this.proposal.subscribe(() => {
      const state = this.proposal.getSnapshot();
      if (state.disposed) this.dispose();
      else if (state.draft !== previous.draft || state.pending !== previous.pending || state.pendingRows !== previous.pendingRows || state.replacement !== previous.replacement) { previous = state; this.cancelPreparation(); }
    });
    this.#scope.signal.addEventListener('abort', this.dispose, { once: true });
  }
  readonly getSnapshot = (): TransferCreateSnapshot => this.#state;
  readonly subscribe = (listener: () => void): (() => void) => { this.#listeners.add(listener); return () => { this.#listeners.delete(listener); }; };
  #publish(patch: Partial<TransferCreateSnapshot>): void { this.#state = Object.freeze({ ...this.#state, ...patch }); for (const listener of [...this.#listeners]) { try { listener(); } catch { /* preserve cleanup */ } } }
  cancelPreparation(): void { this.#sequence++; this.#request?.abort(); this.#request = null; if (!this.#state.disposed) this.#publish({ preparing: false, notice: null }); }
  reset(): boolean {
    if (this.#state.disposed || this.#state.preparing || this.workspace.hasUnresolvedWrite) return false;
    this.cancelPreparation();
    this.#publish({ nativeHandoff: false, notice: null });
    return true;
  }
  async save(): Promise<boolean> {
    if (this.#state.disposed || this.#state.preparing || !this.#scope.active || this.#state.nativeHandoff
      || this.workspace.getSnapshot().editor || !this.workspace.canLeave()) return false;
    const intent = this.proposal.saveProposal(null); if (!intent) return false;
    const captured = this.proposal.getSnapshot(), sequence = ++this.#sequence, request = new AbortController(); this.#request = request;
    this.#publish({ preparing: true, notice: null });
    try {
      return await this.workspace.submitProposal(intent, () => !this.#state.disposed && this.#scope.active && !request.signal.aborted && sequence === this.#sequence
        && this.proposal.getSnapshot().draft === captured.draft && this.proposal.getSnapshot().pending === captured.pending && this.proposal.getSnapshot().pendingRows === captured.pendingRows && this.proposal.getSnapshot().matrixQuantities === captured.matrixQuantities && this.proposal.getSnapshot().replacement === captured.replacement);
    } finally {
      if (this.#request === request) this.#request = null;
      if (!this.#request && !this.#state.disposed) this.#publish({ preparing: false, nativeHandoff: !!this.workspace.getSnapshot().editor || this.workspace.hasUnresolvedWrite, notice: this.workspace.getSnapshot().write.phase === 'rejected' ? this.workspace.getSnapshot().notice : null });
    }
  }
  readonly dispose = (): void => {
    if (this.#state.disposed) return;
    this.cancelPreparation(); this.#unsubscribe(); this.#scope.signal.removeEventListener('abort', this.dispose);
    this.#publish({ disposed: true, preparing: false, notice: null }); this.#listeners.clear();
  };
}

export type PopupCloseReason = 'close' | 'replaced' | 'outside' | 'escape' | 'scope-disposed' | 'owner-disposed' | 'session-disposed';

export interface PopupOwnership {
  readonly active: boolean;
  close(): boolean;
  dispose(): boolean;
}

export interface PopupRequest {
  readonly signal: AbortSignal;
  readonly onClose: (reason: PopupCloseReason) => void;
}

interface OwnedPopup {
  readonly ownership: PopupOwnership;
  readonly release: (reason: PopupCloseReason) => boolean;
}

export class ExclusivePopupController {
  #current: OwnedPopup | null = null;
  #disposed = false;
  #generation = 0;

  get active(): PopupOwnership | null { return this.#current?.ownership ?? null; }
  get disposed(): boolean { return this.#disposed; }

  open(request: PopupRequest): PopupOwnership | null {
    if (this.#disposed || request.signal.aborted) return null;
    const generation = ++this.#generation;
    this.#current?.release('replaced');
    if (this.#disposed || request.signal.aborted || generation !== this.#generation) return null;
    let notify: PopupRequest['onClose'] | null = request.onClose;
    const requestSignal = request.signal;
    let signal: AbortSignal | null = requestSignal;
    const controller = this;
    const release = (reason: PopupCloseReason): boolean => {
      if (controller.#current !== record) return false;
      controller.#current = null;
      signal?.removeEventListener('abort', onAbort);
      signal = null;
      const callback = notify;
      notify = null;
      callback?.(reason);
      return true;
    };
    const ownership: PopupOwnership = Object.freeze({
      get active() { return controller.#current === record; },
      close: () => release('close'),
      dispose: () => release('owner-disposed'),
    });
    const record: OwnedPopup = { ownership, release };
    const onAbort = () => { release('scope-disposed'); };
    this.#current = record;
    requestSignal.addEventListener('abort', onAbort, { once: true });
    if (requestSignal.aborted) release('scope-disposed');
    return ownership.active ? ownership : null;
  }

  close(): boolean { return this.#current?.release('close') ?? false; }

  outside(inside: PopupOwnership | null): boolean {
    if (!this.#current || this.#current.ownership === inside) return false;
    return this.#current.release('outside');
  }

  escape(): boolean { return this.#current?.release('escape') ?? false; }

  dispose(): void {
    if (this.#disposed) return;
    this.#disposed = true;
    this.#generation++;
    this.#current?.release('session-disposed');
  }
}

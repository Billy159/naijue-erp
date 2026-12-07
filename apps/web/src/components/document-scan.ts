import { parseCurrentFormBarcodeQuery, type CurrentFormBarcodeContext, type CurrentFormBarcodeQuery, type CurrentFormBarcodeResult, type CurrentFormSku } from '../../../../packages/application/src/current-form-ports.ts';
import type { ReadScope } from '../loading/index.ts';
import { HttpQueryError } from '../transport/index.ts';

export interface DocumentScanTarget { readonly key: string; readonly context: CurrentFormBarcodeContext }
export interface DocumentScanRow { readonly key: string; readonly sku: CurrentFormSku; readonly quantity: string }
export interface DocumentScanOptions {
  readonly timeoutMs?: number;
  readonly scope: ReadScope;
  readonly target: () => DocumentScanTarget | null;
  readonly resolve: (query: CurrentFormBarcodeQuery, signal: AbortSignal) => Promise<CurrentFormBarcodeResult>;
  readonly apply: (result: Extract<CurrentFormBarcodeResult, { state: 'FOUND' }>) => { readonly ok: boolean; readonly message: string };
  readonly onAccessFailure?: (error: import('../transport/index.ts').HttpQueryError) => void;
}
export interface DocumentScanSnapshot {
  readonly phase: 'idle' | 'loading' | 'accepted' | 'not-found' | 'unavailable' | 'error' | 'blocked' | 'disposed';
  readonly barcode: string; readonly message: string;
}
export class DocumentScanController {
  readonly #options: DocumentScanOptions; readonly #listeners = new Set<() => void>();
  #request: AbortController | null = null;
  #state: DocumentScanSnapshot = Object.freeze({ phase: 'idle', barcode: '', message: '扫描条码，回车录入；成功后可继续扫描。' });
  constructor(options: DocumentScanOptions) {
    if (options.timeoutMs !== undefined && (!Number.isSafeInteger(options.timeoutMs) || options.timeoutMs < 1 || options.timeoutMs > 120_000)) throw new TypeError('Invalid scan lookup timeout.');
    this.#options = options; options.scope.signal.addEventListener('abort', this.dispose, { once: true }); if (!options.scope.active) this.dispose();
  }
  readonly getSnapshot = () => this.#state;
  readonly subscribe = (l: () => void) => { this.#listeners.add(l); return () => { this.#listeners.delete(l); }; };
  #publish(phase: DocumentScanSnapshot['phase'], barcode: string, message: string) { this.#state = Object.freeze({ phase, barcode, message }); for (const l of [...this.#listeners]) try { l(); } catch {} }
  async scan(barcode: string): Promise<boolean> {
    if (!this.#options.scope.active || this.#state.phase === 'disposed' || this.#request) return false;
    const target = this.#options.target(); if (!target) { this.#publish('blocked', barcode, '请先选择本单所需的营业厅和仓库。'); return false; }
    let query; try { query = parseCurrentFormBarcodeQuery({ context: target.context, barcode }); } catch { this.#publish('blocked', barcode, '请输入有效原条码；不支持控制字符或超过 512 个字符。'); return false; }
    const req = new AbortController(); this.#request = req;
    const signal = AbortSignal.any([req.signal, this.#options.scope.signal]), deadline = this.#options.timeoutMs === undefined ? null : performance.now() + this.#options.timeoutMs;
    let timedOut = false, timer: ReturnType<typeof setTimeout> | undefined, detach = () => {};
    this.#publish('loading', barcode, '正在核对当前条码与实际规格…');
    try {
      const result = await new Promise<Awaited<ReturnType<DocumentScanOptions['resolve']>>>((resolve, reject) => {
        const interrupted = () => reject(new HttpQueryError(timedOut ? 'timeout' : 'aborted', timedOut ? 'SCAN_LOOKUP_TIMEOUT' : 'SCAN_LOOKUP_ABORTED'));
        signal.addEventListener('abort', interrupted, { once: true }); detach = () => signal.removeEventListener('abort', interrupted);
        if (signal.aborted) { interrupted(); return; }
        if (this.#options.timeoutMs !== undefined) timer = setTimeout(() => { timedOut = true; req.abort(); }, this.#options.timeoutMs);
        Promise.resolve().then(() => this.#options.resolve(query, signal)).then(resolve, reject);
      });
      if (deadline !== null && performance.now() >= deadline) { timedOut = true; req.abort(); throw new HttpQueryError('timeout', 'SCAN_LOOKUP_TIMEOUT'); }
      if (signal.aborted || this.#request !== req || !this.#options.scope.active) return false;
      if (this.#options.target()?.key !== target.key) { this.#publish('blocked', barcode, '当前单据输入或目标已改变，请重新扫描。'); return false; }
      if (result.barcode !== barcode) throw new TypeError('Wrong exact barcode result.');
      if (result.state === 'NOT_FOUND') { this.#publish('not-found', barcode, '未找到这个原条码，未录入任何明细。'); return false; }
      if (result.state === 'UNAVAILABLE') { this.#publish('unavailable', barcode, '这个条码或规格当前不可用，未录入明细。'); return false; }
      if (result.state !== 'FOUND') throw new TypeError('Unknown exact barcode state.');
      const applied = this.#options.apply(result);
      if (signal.aborted || this.getSnapshot().phase === 'disposed') return false;
      this.#publish(applied.ok ? 'accepted' : 'blocked', barcode, applied.message); return applied.ok;
    } catch (error) {
      if (timedOut && this.#request === req && this.#options.scope.active) { this.#publish('error', barcode, '条码核对超时，未录入明细。请检查连接后重新扫码。'); return false; }
      if (signal.aborted || this.#request !== req || !this.#options.scope.active) return false;
      if (error instanceof HttpQueryError && (error.kind === 'unauthenticated' || error.kind === 'forbidden')) { this.#options.scope.dispose(); try { this.#options.onAccessFailure?.(error); } catch {} return false; }
      this.#publish('error', barcode, '条码核对未完成，未录入明细。保留原码，可再次回车重试。'); return false;
    } finally { clearTimeout(timer); detach(); if (this.#request === req) this.#request = null; }
  }
  readonly dispose = () => { if (this.#state.phase === 'disposed') return; this.#request?.abort(); this.#request = null; this.#options.scope.signal.removeEventListener('abort', this.dispose); this.#publish('disposed', '', '扫码已关闭。'); this.#listeners.clear(); };
}

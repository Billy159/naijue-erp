import type { HotScan } from '../catalog/hot-index.ts';
import type { CurrentFormBarcodeContext, CurrentFormBarcodeQuery, CurrentFormBarcodeResult } from '../../../../packages/application/src/current-form-ports.ts';
import type { ReadScope } from '../loading/read-scope.ts';

interface DocumentScanTarget { readonly key: string; readonly context: CurrentFormBarcodeContext }
export interface DocumentScanOptions {
  readonly timeoutMs?: number;
  readonly scope: ReadScope;
  readonly target: () => DocumentScanTarget | null;
  readonly resolve: (query: CurrentFormBarcodeQuery, signal: AbortSignal) => Promise<CurrentFormBarcodeResult | HotScan>;
  readonly apply: (result: Extract<CurrentFormBarcodeResult, { state: 'FOUND' }> | HotScan) => { readonly ok: boolean; readonly message: string };
  readonly onAccessFailure?: (error: import('../transport/http-query.ts').HttpQueryError) => void;
}
export interface DocumentScanSnapshot {
  readonly phase: 'idle' | 'loading' | 'accepted' | 'not-found' | 'unavailable' | 'error' | 'blocked' | 'disposed';
  readonly barcode: string; readonly message: string;
}

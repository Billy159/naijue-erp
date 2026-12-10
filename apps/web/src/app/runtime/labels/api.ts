import type {
  GarmentScope,
  LabelKind,
  LabelPrintBatchResult,
  LabelProductSearchItem,
  LabelProductWorkspace,
  LabelSizeDefaultGroup,
  LabelTemplateListResult,
  LabelTemplateMeta,
} from '../../../../../../packages/application/src/label-printing-ports.ts';
import {
  checkLabelBridgeCache,
  putLabelBridgeCache,
} from '../../../components/local-print-bridge.ts';
import { HttpQueryError } from '../../../transport/http-query.ts';

export type {
  GarmentScope,
  LabelKind,
  LabelPrintBatchResult,
  LabelProductSearchItem,
  LabelProductWorkspace,
  LabelSizeDefaultGroup,
  LabelTemplateListResult,
  LabelTemplateMeta,
};

let activeLabelPrintCount = 0;
export function isLabelPrintActive(): boolean { return activeLabelPrintCount > 0; }
export function setLabelPrintActive(active: boolean): void { activeLabelPrintCount = Math.max(0, activeLabelPrintCount + (active ? 1 : -1)); }

export interface LabelApiClient {
  searchProducts(input: { search: string; labelKind: LabelKind; page?: number; pageSize?: number }, signal?: AbortSignal): Promise<{ readonly items: readonly LabelProductSearchItem[]; readonly total: number }>;
  readProductWorkspace(productId: string, labelKind: LabelKind, signal?: AbortSignal): Promise<LabelProductWorkspace>;
  listTemplates(input: { labelKind: LabelKind; search?: string; status?: 'ALL' | 'READY' | 'MISSING'; careWidth?: string | null; page?: number; pageSize?: number }, signal?: AbortSignal): Promise<LabelTemplateListResult>;
  uploadTemplate(input: { productId: string; labelKind: LabelKind; fileName: string; careWidth?: string | null; expectedTemplateId?: string | null; expectedSha256?: string | null; expectedVersion?: number | null; bytes: ArrayBuffer | Uint8Array }, signal?: AbortSignal): Promise<LabelTemplateMeta>;
  downloadTemplateBytes(productId: string, labelKind: LabelKind, signal?: AbortSignal): Promise<{ readonly bytes: Uint8Array; readonly sha256: string | null }>;
  deleteTemplate(productId: string, labelKind: LabelKind, signal?: AbortSignal): Promise<void>;
  readDefaultSizeMappings(signal?: AbortSignal): Promise<{ readonly groups: readonly LabelSizeDefaultGroup[] }>;
  saveDefaultSizeMappings(input: { sizeGroupId: string; fitId: string | null; garmentScope: GarmentScope; items: readonly { sizeId: string; offlineModel: string; offlineSpec: string }[] }, signal?: AbortSignal): Promise<void>;
  saveProductSizeOverrides(input: { productId: string; fitId: string; items: readonly { sizeId: string; offlineModel: string; offlineSpec: string }[] }, signal?: AbortSignal): Promise<void>;
  resetProductSizeOverrides(productId: string, fitId: string | null, signal?: AbortSignal): Promise<void>;
  resolvePrintBatch(input: { labelKind: LabelKind; items: readonly { skuId: string; quantity: number }[] }, signal?: AbortSignal): Promise<LabelPrintBatchResult>;
}

function normalizeBaseUrl(apiBase: string): string {
  return apiBase.replace(/\/+$/, '');
}

async function parseErrorMessage(response: Response): Promise<string> {
  try {
    const data = await response.json() as { error?: { message?: string }; message?: string };
    const msg = data?.error?.message ?? data?.message;
    if (typeof msg === 'string' && msg.trim().length > 0) return msg.trim();
  } catch { /* ignore */ }
  return `请求失败（HTTP ${response.status}）`;
}

let defaultLabelApiBase = '/api';
export function setDefaultLabelApiBase(basePath: string): void {
  if (typeof basePath === 'string') defaultLabelApiBase = normalizeBaseUrl(basePath.trim());
}
export function createLabelApiClient(apiBase?: string, onAccessFailure?: (error: HttpQueryError) => void): LabelApiClient {
  const base = normalizeBaseUrl(apiBase ?? defaultLabelApiBase);

  async function throwResponseError(res: Response): Promise<never> {
    if (res.status === 401 || res.status === 403) {
      const err = res.status === 401
        ? new HttpQueryError('unauthenticated', 'UNAUTHENTICATED', 401)
        : new HttpQueryError('forbidden', 'FORBIDDEN', 403);
      onAccessFailure?.(err);
      throw err;
    }
    throw new Error(await parseErrorMessage(res));
  }

  async function postJson<T>(path: string, body: unknown, signal?: AbortSignal): Promise<T> {
    const res = await fetch(`${base}${path}`, {
      method: 'POST',
      credentials: 'include',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      signal: signal ?? null,
    });
    if (!res.ok) await throwResponseError(res);
    return res.json() as Promise<T>;
  }

  return {
    searchProducts(input, signal) {
      return postJson('/labels/products/search', input, signal);
    },
    readProductWorkspace(productId, labelKind, signal) {
      return postJson('/labels/products/workspace', { productId, labelKind }, signal);
    },
    listTemplates(input, signal) {
      return postJson('/labels/templates/query', input, signal);
    },
    async uploadTemplate(input, signal) {
      const headers: Record<string, string> = {
        'Content-Type': 'application/octet-stream',
        'X-Label-Filename': encodeURIComponent(input.fileName),
      };
      if (input.careWidth && input.careWidth.trim().length > 0) {
        headers['X-Label-Care-Width'] = encodeURIComponent(input.careWidth.trim());
      }
      if (input.expectedTemplateId) {
        headers['X-Label-Expected-Id'] = input.expectedTemplateId;
      }
      if (input.expectedSha256) {
        headers['X-Label-Expected-Sha256'] = input.expectedSha256;
      }
      if (input.expectedVersion != null) {
        headers['X-Label-Expected-Version'] = String(input.expectedVersion);
      }
      const res = await fetch(`${base}/labels/templates/${encodeURIComponent(input.productId)}/${encodeURIComponent(input.labelKind)}/upload`, {
        method: 'POST',
        credentials: 'include',
        headers,
        body: input.bytes instanceof Uint8Array ? input.bytes.slice() : input.bytes,
        signal: signal ?? null,
      });
      if (!res.ok) await throwResponseError(res);
      const data = await res.json() as { template: LabelTemplateMeta };
      return data.template;
    },
    async downloadTemplateBytes(productId, labelKind, signal) {
      const res = await fetch(`${base}/labels/templates/${encodeURIComponent(productId)}/${encodeURIComponent(labelKind)}/file`, {
        method: 'GET',
        credentials: 'include',
        signal: signal ?? null,
      });
      if (!res.ok) await throwResponseError(res);
      return { bytes: new Uint8Array(await res.arrayBuffer()), sha256: res.headers.get('X-Label-Sha256') };
    },
    async deleteTemplate(productId, labelKind, signal) {
      await postJson('/labels/templates/delete', { productId, labelKind }, signal);
    },
    readDefaultSizeMappings(signal) {
      return postJson('/labels/size-defaults/query', {}, signal);
    },
    async saveDefaultSizeMappings(input, signal) {
      await postJson('/labels/size-defaults/save', input, signal);
    },
    async saveProductSizeOverrides(input, signal) {
      await postJson('/labels/product-overrides/save', input, signal);
    },
    async resetProductSizeOverrides(productId, fitId, signal) {
      await postJson('/labels/product-overrides/reset', { productId, fitId }, signal);
    },
    resolvePrintBatch(input, signal) {
      return postJson('/labels/print-batch/resolve', input, signal);
    },
  };
}

export function uint8ToBase64(bytes: Uint8Array): string {
  let binary = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    const sub = bytes.subarray(i, Math.min(i + chunk, bytes.length));
    binary += String.fromCharCode(...sub);
  }
  return btoa(binary);
}

export function base64ToUint8(b64: string): Uint8Array {
  const binary = atob(b64);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) out[i] = binary.charCodeAt(i);
  return out;
}

export async function downloadBtwFileToBrowser(api: LabelApiClient, productId: string, labelKind: LabelKind, fileName: string): Promise<void> {
  const { bytes } = await api.downloadTemplateBytes(productId, labelKind);
  const blob = new Blob([bytes.slice()], { type: 'application/octet-stream' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = fileName || `${labelKind.toLowerCase()}.btw`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

export function labelTemplateCacheKey(meta: Pick<LabelTemplateMeta, 'productId' | 'labelKind'>): string {
  return `${meta.productId}:${meta.labelKind}`;
}

export async function syncTemplatesToLocalBridge(
  api: LabelApiClient,
  templates: readonly LabelTemplateMeta[],
  signal?: AbortSignal,
): Promise<ReadonlyMap<string, string>> {
  const uniqueByProduct = new Map<string, LabelTemplateMeta>();
  for (const t of templates) {
    const k = labelTemplateCacheKey(t);
    if (!uniqueByProduct.has(k)) uniqueByProduct.set(k, t);
  }
  const resolvedSha = new Map<string, string>();
  const allHashes = [...new Set([...uniqueByProduct.values()].map(t => t.sha256))];
  if (allHashes.length === 0) return resolvedSha;
  const cached = new Set(await checkLabelBridgeCache(allHashes, signal));
  for (const [key, meta] of uniqueByProduct.entries()) {
    if (cached.has(meta.sha256)) { resolvedSha.set(key, meta.sha256); continue; }
    const dl = await api.downloadTemplateBytes(meta.productId, meta.labelKind, signal);
    if (dl.sha256 && dl.sha256 !== meta.sha256) {
      throw new Error(`模板「${meta.fileName}」已更新为新版本，请关闭并重新打开打印预览核对后再打印`);
    }
    const actualSha = dl.sha256 || meta.sha256;
    if (!cached.has(actualSha)) {
      await putLabelBridgeCache({ sha256: actualSha, fileName: meta.fileName, bytesBase64: uint8ToBase64(dl.bytes) }, signal);
      cached.add(actualSha);
    }
    resolvedSha.set(key, actualSha);
  }
  return resolvedSha;
}

export function formatLabelSizeText(offlineModel: string, offlineSpec: string, sizeName: string): string {
  const model = offlineModel.trim();
  const spec = offlineSpec.trim();
  if (model && spec && model !== spec) return `${model}(${spec})`;
  return model || spec || sizeName;
}

export function pickPreferredLabelPrinter(
  printers: readonly { readonly name: string; readonly isDefault: boolean }[],
  labelKind: LabelKind,
): string {
  const key = labelKind === 'PRICE_TAG' ? 'naijue.label.pricePrinter' : 'naijue.label.carePrinter';
  try {
    const saved = localStorage.getItem(key);
    if (saved && printers.some(p => p.name === saved)) return saved;
  } catch { /* ignore */ }
  const preferred = printers.find(p => /T-4503|Bar\s*Code|TSC|Gprinter|POSTEK|Zebra/i.test(p.name));
  if (preferred) return preferred.name;
  return (printers.find(p => p.isDefault) ?? printers[0])?.name ?? '';
}

export function savePreferredLabelPrinter(labelKind: LabelKind, printerName: string): void {
  const key = labelKind === 'PRICE_TAG' ? 'naijue.label.pricePrinter' : 'naijue.label.carePrinter';
  try { localStorage.setItem(key, printerName); } catch { /* ignore */ }
}

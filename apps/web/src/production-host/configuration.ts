export interface ProductionHostConfiguration {
  readonly kind: 'naijue-erp-production-host';
  readonly http: { readonly origin: string; readonly originMode?: 'same-origin'; readonly basePath: '/api' };
  readonly assets: { readonly basePath: string };
  readonly session: { readonly verifyOnMount: true };
}

function invalid(): never {
  throw new TypeError('Explicit public production-host configuration is required.');
}

function record(value: unknown, required: readonly string[], optional: readonly string[] = []): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value) || required.some(key => !Object.hasOwn(value, key))
    || Object.keys(value).some(key => !required.includes(key) && !optional.includes(key))) {
    return invalid();
  }
  return value as Record<string, unknown>;
}

export function parseProductionHostConfiguration(value: unknown, pageOrigin?: string): ProductionHostConfiguration {
  const row = record(value, ['kind', 'http', 'assets', 'session']);
  const mode = record(row.http, ['basePath'], ['origin', 'originMode']);
  const portable = mode.originMode === 'same-origin';
  const http = record(mode, portable ? ['originMode', 'basePath'] : ['origin', 'basePath']);
  const assets = record(row.assets, ['basePath']);
  const session = record(row.session, ['verifyOnMount']);

  const address = portable ? pageOrigin : http.origin;
  if (typeof address !== 'string') return invalid();
  let origin: URL;
  try { origin = new URL(address); } catch { return invalid(); }

  if (
    row.kind !== 'naijue-erp-production-host'
    || origin.protocol !== 'https:'
    || origin.origin !== address
    || origin.username
    || origin.password
    || (portable && (typeof assets.basePath !== 'string' || !/^\/assets\/[A-Za-z0-9][A-Za-z0-9_-]{0,79}\/$/.test(assets.basePath)))
    || http.basePath !== '/api'
    || session.verifyOnMount !== true
    || typeof assets.basePath !== 'string'
    || !/^\/assets\/(?:[A-Za-z0-9_-]+\/)*$/.test(assets.basePath)
  ) {
    return invalid();
  }

  return Object.freeze({
    kind: row.kind,
    http: Object.freeze({
      origin: address,
      basePath: http.basePath,
      ...(portable ? { originMode: 'same-origin' as const } : {}),
    }),
    assets: Object.freeze({ basePath: assets.basePath }),
    session: Object.freeze({ verifyOnMount: true as const }),
  });
}

export function productionAssetUrl(configuration: ProductionHostConfiguration, filename: string): string {
  return new URL(`${configuration.assets.basePath}${filename}`, configuration.http.origin).href;
}

/** Build-time only. Never serialize the verification-only URL into a release. */
export const BUILD_VALIDATION_ORIGIN = 'https://same-origin.invalid';

export function serializeHostConfiguration(configuration: ProductionHostConfiguration) {
  if (!configuration.http.originMode) return configuration;
  return { ...configuration, http: { originMode: configuration.http.originMode, basePath: configuration.http.basePath } };
}

export function releaseAssetReference(configuration: ProductionHostConfiguration, filename: string) {
  return configuration.http.originMode ? configuration.assets.basePath + filename : productionAssetUrl(configuration, filename);
}

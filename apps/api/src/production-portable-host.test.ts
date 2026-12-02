import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { createProductionRequestHandler } from './production-application-host.ts';
import {
  parseProductionRuntimeConfiguration,
  parseProductionRuntime35Configuration,
  productionRuntime35HostConfiguration,
  PRODUCTION_PUBLIC_ORIGIN,
} from './production-provider-composition.ts';

const TEST_ORIGIN = 'https://100.91.40.86:18443';

function exact35Config(root: string, overrides: Record<string, unknown> = {}) {
  return {
    schemaVersion: 1,
    profile: 'source-confirmed-native-exact35-v1',
    documentCommands: 'NATIVE_RUNTIME',
    publicOrigin: TEST_ORIGIN,
    http: { host: '127.0.0.1', port: 3101, acceptedHosts: ['100.91.40.86:18443'] },
    assets: { root, entry: 'index.html' },
    build: { sourceCommit: 'a'.repeat(40), buildId: 'rel-20261202-01' },
    postgres: {
      target: {
        host: '127.0.0.1',
        port: 5433,
        database: 'erp_fresh35_20261110_r3',
        user: 'erp35_runtime_20261110_r3',
        password: 'TEST-ONLY',
        ssl: false,
      },
      max: 10,
      maxPendingAcquisitions: 20,
      connectionTimeoutMillis: 1000,
      acquisitionTimeoutMillis: 1000,
      queryTimeoutMillis: 1100,
      statementTimeoutMillis: 900,
      lockTimeoutMillis: 800,
      idleInTransactionTimeoutMillis: 1000,
      idlePoolTimeoutMillis: 1000,
      disposeGraceMillis: 0,
      disposeTimeoutMillis: 1000,
    },
    authentication: {
      sessionTtlSeconds: 900,
      policy: 'source-confirmed-v1',
      passwordWork: { maxConcurrent: 1, maxAnonymous: 1, retryAfterSeconds: 1 },
      loginAdmission: {
        global: { burst: 10, tokens: 10, intervalMillis: 1000 },
        source: { burst: 10, tokens: 10, intervalMillis: 1000 },
        sourceAccount: { burst: 10, tokens: 10, intervalMillis: 1000 },
        entryTtlMillis: 1000,
        maxEntries: 100,
        maxRetryAfterSeconds: 1,
      },
    },
    productMedia: { root: '/private/media', rootKey: 'fresh35-first-production-20261110-r3' },
    organizationMaintenance: true,
    catalogueMaintenance: true,
    paymentMaintenance: true,
    partyMaintenance: true,
    staffMaintenance: true,
    productMaintenance: true,
    staffCredentialRequestKeyFile: '/private/app-private/staff-credential-request-key.bin',
    ...overrides,
  };
}

test('prod and test share identical Exact35 schema, roles, maintenance and blue/green ports', () => {
  const testCfg = parseProductionRuntime35Configuration(exact35Config('/not-used'));
  assert.equal(testCfg.publicOrigin, TEST_ORIGIN);
  assert.equal(testCfg.http.host, '127.0.0.1');
  assert.equal(testCfg.http.port, 3101);
  assert.equal(testCfg.postgres.target.database, 'erp_fresh35_20261110_r3');
  assert.equal(testCfg.staffMaintenance, true);

  const prodCfg = parseProductionRuntime35Configuration(exact35Config('/not-used', {
    publicOrigin: PRODUCTION_PUBLIC_ORIGIN,
    http: { host: '127.0.0.1', port: 3001, acceptedHosts: ['1n5635n614.goho.co'] },
    postgres: { ...exact35Config('/not-used').postgres, target: { ...exact35Config('/not-used').postgres.target, port: 5432 } },
  }));
  assert.equal(prodCfg.publicOrigin, PRODUCTION_PUBLIC_ORIGIN);
  assert.equal(prodCfg.http.port, 3001);

  assert.throws(() => parseProductionRuntime35Configuration(exact35Config('/not-used', { publicOrigin: 'http://100.91.40.86:18443' })), TypeError);
  assert.throws(() => parseProductionRuntime35Configuration(exact35Config('/not-used', { http: { host: '10.0.0.1', port: 3001, acceptedHosts: ['100.91.40.86:18443'] } })), TypeError);
  assert.throws(() => parseProductionRuntime35Configuration(exact35Config('/not-used', { http: { host: '127.0.0.1', port: 80, acceptedHosts: ['100.91.40.86:18443'] } })), TypeError);
});

test('homepage revalidates on refresh and API fingerprint matches the same build', async () => {
  const root = await mkdtemp(path.join(await realpath(tmpdir()), 'naijue-portable-'));
  try {
    await writeFile(path.join(root, 'index.html'), '<!doctype html>');
    const api = {
      trustedOrigin: TEST_ORIGIN,
      app: {
        server: { listening: false },
        routing(_req: IncomingMessage, res: ServerResponse) {
          res.writeHead(200, { 'cache-control': 'no-store' });
          res.end('ok');
        },
      },
      async close() {},
    };
    const configuration = productionRuntime35HostConfiguration(exact35Config(root));
    assert.equal(parseProductionRuntimeConfiguration(configuration).publicOrigin, TEST_ORIGIN);
    const handle = await createProductionRequestHandler({ api: api as never, configuration });
    function request(url: string, host = '100.91.40.86:18443') {
      const headers: Record<string, unknown> = {};
      let status = 0;
      handle({ url, method: 'GET', headers: { host } } as IncomingMessage, {
        setHeader(key: string, value: string) { headers[key] = value; },
        writeHead(code: number, values: Record<string, unknown>) { status = code; Object.assign(headers, values); },
        end() {},
      } as unknown as ServerResponse);
      return { status, headers };
    }
    for (const result of [request('/'), request('/api/auth/session')]) {
      assert.equal(result.status, 200);
      assert.equal(result.headers['cache-control'], 'no-store');
      assert.equal(result.headers['x-naijue-build'], 'rel-20261202-01');
    }
    assert.equal(request('/', new URL(PRODUCTION_PUBLIC_ORIGIN).host).status, 400);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

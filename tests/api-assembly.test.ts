import { startupChecks } from './support/startup-checks.ts';
import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import * as api from '../apps/api/src/create-app.ts';
import { REQUIRED_NAIJUE_TABLES } from '../adapters/postgres/src/db-runtime-session.ts';
import {
  PRODUCTION_PUBLIC_ORIGIN,
  createProductionApplicationApi,
  parseProductionServerConfiguration,
  productionApplicationOptions,
} from '../apps/api/src/production-provider-composition.ts';

function baseConfig() {
  return {
    schemaVersion: 1 as const,
    profile: 'source-confirmed-native-v1' as const,
    documentCommands: 'NATIVE_RUNTIME' as const,
    publicOrigin: PRODUCTION_PUBLIC_ORIGIN,
    http: { host: '0.0.0.0' as const, port: 3000, acceptedHosts: ['1n5635n614.goho.co'] },
    assets: { root: '/unopened', entry: 'index.html' },
    build: { sourceCommit: 'f'.repeat(40), buildId: 'SYNTHETIC' },
    authentication: {
      sessionTtlSeconds: 900,
      policy: 'source-confirmed-v1' as const,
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
    postgres: {
      target: {
        host: 'synthetic.invalid',
        port: 5432,
        database: 'synthetic_test',
        user: 'runtime',
        password: 'not-a-secret',
        ssl: false as const,
      },
      max: 1,
      maxPendingAcquisitions: 2,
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
  };
}

test('exact35 full maintenance composes application with owned bounded pool and all current routes', async () => {
  const config = baseConfig();
  const capacity = { async acquire() { return { assertValid() {}, release() {} }; }, close() {} };
  const original = productionApplicationOptions(config, capacity);
  const calls: string[] = [];
  let releases = 0;
  let ends = 0;

  class Client extends EventEmitter {
    readyForQuery = true;
    private status = 'I';
    private readonlyTx = false;
    getTransactionStatus() { return this.status; }
    async query(sql: string, values: unknown[] = []) {
      calls.push(sql);
      if (sql.startsWith('BEGIN')) {
        this.status = 'T';
        this.readonlyTx = sql.includes('READ ONLY');
        return { rows: [], rowCount: 0, command: 'BEGIN' };
      }
      if (sql === 'ROLLBACK' || sql === 'COMMIT') {
        this.status = 'I';
        return { rows: [], rowCount: 0, command: sql };
      }
      if (sql.startsWith('SET search_path') || sql.startsWith('SET ROLE') || sql.startsWith('SET LOCAL ROLE')) {
        return { rows: [], rowCount: 0, command: 'SET' };
      }
      if (/posting:guards|startup:anchor|barcode-successor-v1|ordinary27-product-(season|write)-contract|ordinary27-maintenance:retained-guards/.test(sql)) {
        return { rows: [startupChecks], rowCount: 1, command: 'SELECT' };
      }
      if (sql.includes('startup:schema-ready')) {
        return { rows: [{ existing_tables: [...REQUIRED_NAIJUE_TABLES], business_ready: true }], rowCount: 1, command: 'SELECT' };
      }
      if (sql.includes('runtime27-command:identity')) {
        return {
          rows: [{
            database: 'synthetic_test',
            role: 'erp_unified27_runtime_2393dbc6db9581c2',
            session_user: 'runtime',
            server_port: 5432,
            row_security: 'on',
            search_path: 'pg_catalog',
            replication_role: 'origin',
            superuser: false,
            bypass: false,
            session_superuser: false,
            session_bypass: false,
            runtime_inherit: false,
            runtime_membership: false,
            can_create: false,
            gate_ok: true,
            read_only: this.readonlyTx ? 'on' : 'off',
            isolation: this.readonlyTx ? 'repeatable read' : 'read committed',
          }],
          rowCount: 1,
          command: 'SELECT',
        };
      }
      const account = '00000000-0000-4000-8000-000000000101';
      const staff = '00000000-0000-4000-8000-000000000102';
      if (sql.includes('auth:session-snapshot') || sql.includes('auth:query-session-snapshot')) {
        return { rows: [{ account_id: account, staff_id: staff, login_name: 'synthetic', login_enabled: true, auth_version: 1, role: 'ADMIN', employment_status: '在职', hall_id: null, hall_enabled: null, staff_name: 'synthetic', token_hash: values[0], session_account_id: account, session_auth_version: 1, created_at: '2020-01-01T00:00:00.000Z', expires_at: '2099-01-01T00:00:00.000Z', revoked_at: null }], rowCount: 1, command: 'SELECT' };
      }
      if (sql.includes('FROM naijue_erp.auth_session')) {
        return { rows: [{ token_hash: values[0], account_id: account, auth_version: 1, created_at: '2020-01-01T00:00:00.000Z', expires_at: '2099-01-01T00:00:00.000Z', revoked_at: null }], rowCount: 1, command: 'SELECT' };
      }
      if (sql.includes('current-form:identity') || sql.includes('application-read:identity')) {
        return { rows: [{ account_id: account, staff_id: staff, login_enabled: true, role: 'ADMIN', employment_status: '在职', hall_id: null, native_hall_id: null, hall_enabled: null }], rowCount: 1, command: 'SELECT' };
      }
      if (sql.includes('import_source_row')) throw Error('SYNTHETIC: ordinary role has no source access');
      const productId = '00000000-0000-4000-8000-000000000103';
      const skuId = '00000000-0000-4000-8000-000000000104';
      const groupId = '00000000-0000-4000-8000-000000000105';
      const sizeId = '00000000-0000-4000-8000-000000000106';
      const product = { id: productId, product_code: 'SYNTHETIC', name: 'Synthetic product', retail_price: null, enabled: true, size_group_id: groupId, category_id: '00000000-0000-4000-8000-000000000107', category_name: null };
      if (sql.includes('current-form:barcode-warehouses')) {
        return { rows: (values[0] as string[]).map(id => ({ id, hall_id: '00000000-0000-4000-8000-000000000110', native_hall_id: '00000000-0000-4000-8000-000000000110', enabled: true, has_nonzero_inventory: false })), rowCount: 2, command: 'SELECT' };
      }
      if (sql.includes('current-form:barcode */')) {
        const rows = values[0] === 'SYNTHETIC-001'
          ? [{ binding_id: '00000000-0000-4000-8000-000000000111', barcode: 'SYNTHETIC-001', barcode_kind: 'MAIN', binding_enabled: true, id: skuId, sku_code: 'SYNTHETIC-SKU', product_id: productId, product_code: product.product_code, product_name: product.name, color_id: '00000000-0000-4000-8000-000000000108', color_name: 'Synthetic color', fit_id: '00000000-0000-4000-8000-000000000109', fit_name: 'Synthetic fit', size_id: sizeId, size_name: 'Synthetic size', size_group_id: groupId, member_size_id: sizeId, sku_enabled: true, product_enabled: true, color_enabled: true, fit_enabled: true, references_retained: true }]
          : [];
        return { rows, rowCount: rows.length, command: 'SELECT' };
      }
      if (sql.includes('current-form:count')) return { rows: [{ total: '1' }], rowCount: 1, command: 'SELECT' };
      if (sql.includes('current-form:page') || sql.includes('current-form:saved-edit-products')) return { rows: [product], rowCount: 1, command: 'SELECT' };
      if (sql.includes('current-form:sku-batch')) {
        return { rows: [{ id: skuId, sku_code: 'SYNTHETIC-SKU', product_id: productId, product_code: product.product_code, product_name: product.name, color_id: '00000000-0000-4000-8000-000000000108', color_name: 'Synthetic color', fit_id: '00000000-0000-4000-8000-000000000109', fit_name: 'Synthetic fit', size_id: sizeId, size_name: 'Synthetic size', size_group_id: groupId, member_size_id: sizeId, sku_enabled: true, product_enabled: true, color_enabled: true, fit_enabled: true }], rowCount: 1, command: 'SELECT' };
      }
      if (sql.includes('FROM naijue_erp.user_account a JOIN naijue_erp.staff')) {
        return { rows: [{ account_id: account, staff_id: staff, login_name: 'synthetic', password_hash: 'synthetic', login_enabled: true, auth_version: 1, role: 'ADMIN', employment_status: '在职', hall_id: null, hall_enabled: null, staff_name: 'synthetic' }], rowCount: 1, command: 'SELECT' };
      }
      if (sql.includes('auth:query-session-snapshot')) {
        return { rows: [{ account_id: account, staff_id: staff, login_name: 'synthetic', login_enabled: true, auth_version: 1, role: 'ADMIN', employment_status: '在职', hall_id: null, hall_enabled: null, staff_name: 'synthetic', token_hash: values[0], session_account_id: account, session_auth_version: 1, created_at: '2020-01-01T00:00:00.000Z', expires_at: '2099-01-01T00:00:00.000Z', revoked_at: null }], rowCount: 1, command: 'SELECT' };
      }
      if (sql.includes('FROM naijue_erp.color WHERE')) {
        assert.match(sql, /deleted_at IS NULL/);
        return sql.startsWith('SELECT count') ? { rows: [{ total: '0' }], rowCount: 1, command: 'SELECT' } : { rows: [], rowCount: 0, command: 'SELECT' };
      }
      if (sql.includes('product-management:count')) return { rows: [{ exact_total: '0', invalid_category_tree: false }], rowCount: 1, command: 'SELECT' };
      if (sql.includes('product-management:ordinary-stock-coverage')) return { rows: [{ invalid_size: false, missing_sizes: false, invalid_balance: false }], rowCount: 1, command: 'SELECT' };
      if (sql.includes('product-management:page')) return { rows: [], rowCount: 0, command: 'SELECT' };
      throw Error('Unexpected ' + sql);
    }
    release(error?: unknown) {
      assert.ok(error === undefined || error === true);
      releases++;
    }
  }
  class Driver extends EventEmitter {
    async connect() { return new Client(); }
    async end() { ends++; }
  }

  const ready = await api.createPostgresApplicationApi(
    {
      ...original,
      productMaintenance: true,
      organizationMaintenance: true,
      catalogueMaintenance: true,
      paymentMaintenance: true,
      partyMaintenance: true,
      staffMaintenance: { credentialRequestTag: null },
    },
    () => new Driver(),
    { root: '/unopened-private-media', rootKey: 'private35', publicRoots: [config.assets.root] },
  );

  try {
    for (const url of ['/catalogue/categories/commands', '/organization/halls/commands', '/staff/commands', '/payment/methods/commands', '/customers/commands', '/products/v2/commands', '/product-management/query']) {
      assert.notEqual((await ready.app.inject({ method: 'POST', url, payload: {} })).statusCode, 404, url);
    }
    assert.ok(ready.app.hasRoute({ method: 'POST', url: '/sales/query' }));
    assert.ok(ready.app.hasRoute({ method: 'POST', url: '/transfers/query' }));
    assert.ok(ready.app.hasRoute({ method: 'POST', url: '/sales/history/query' }));
    assert.equal(ready.app.hasRoute({ method: 'POST', url: '/imported-history/sales/query' }), false);

    const headers = { origin: PRODUCTION_PUBLIC_ORIGIN, cookie: '__Host-naijue_session=' + 'A'.repeat(43) };
    const colorResp = await ready.app.inject({ method: 'POST', url: '/catalogue-settings-read/colors/query', headers, payload: { search: '', page: 1, pageSize: 20 } });
    assert.equal(colorResp.statusCode, 200, colorResp.body);
    assert.deepEqual(colorResp.json().items, []);

    const productResp = await ready.app.inject({ method: 'POST', url: '/current-form/products/query', headers, payload: { context: { kind: 'TRANSFER' }, search: 'SYNTHETIC', page: 1, pageSize: 20 } });
    assert.equal(productResp.statusCode, 200, productResp.body);
    assert.equal(productResp.json().items[0].retailPrice, null);

    const batchResp = await ready.app.inject({ method: 'POST', url: '/current-form/saved-edit-sku-batch-v2/query', headers, payload: { context: { kind: 'TRANSFER' }, skuIds: ['00000000-0000-4000-8000-000000000104'] } });
    assert.equal(batchResp.statusCode, 200, batchResp.body);

    const scanContext = { kind: 'TRANSFER', fromWarehouseId: '00000000-0000-4000-8000-000000000112', toWarehouseId: '00000000-0000-4000-8000-000000000113' };
    const scanResp = await ready.app.inject({ method: 'POST', url: '/current-form/barcode/query', headers, payload: { context: scanContext, barcode: 'SYNTHETIC-001' } });
    assert.equal(scanResp.statusCode, 200, scanResp.body);
    assert.equal(scanResp.json().state, 'FOUND');

    const missing = await ready.app.inject({ method: 'POST', url: '/current-form/barcode/query', headers, payload: { context: scanContext, barcode: 'NOT-FOUND' } });
    assert.equal(missing.statusCode, 200);
    assert.equal(missing.json().state, 'NOT_FOUND');

    const empty = await ready.app.inject({ method: 'POST', url: '/current-form/barcode/query', headers, payload: { context: scanContext, barcode: '' } });
    assert.equal(empty.statusCode, 400);

    const pmResp = await ready.app.inject({
      method: 'POST',
      url: '/product-management/query',
      headers,
      payload: { filter: { productIds: [], categoryIds: [], years: [], seasonIds: [], supplierIds: [], fitIds: [], thicknesses: [], shapeCodes: [] }, page: 1, pageSize: 100 },
    });
    assert.equal(pmResp.statusCode, 200, pmResp.body);
    assert.equal(await ready.readiness!(), true);
  } finally {
    await ready.close();
  }
  assert.ok(releases >= 2);
  assert.equal(ends, 1);

  const exact35Cfg = {
    ...config,
    profile: 'source-confirmed-native-exact35-v1' as const,
    productMedia: { root: '/unopened-private-media', rootKey: 'private35' },
  };
  assert.equal(parseProductionServerConfiguration(exact35Cfg).profile, 'source-confirmed-native-exact35-v1');
  const viaFactory = await createProductionApplicationApi(exact35Cfg, () => new Driver(), null, capacity);
  try {
    assert.equal(await viaFactory.readiness!(), true);
  } finally {
    await viaFactory.close();
  }
});

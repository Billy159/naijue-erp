#!/usr/bin/env node
import { execFileSync } from 'node:child_process';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import pg from 'pg';
import { BoundedPostgresPool } from '../adapters/postgres/src/bounded-pool.ts';
import { createDbRuntimeSession, verifyDatabaseSchemaReady, REQUIRED_NAIJUE_TABLES } from '../adapters/postgres/src/db-runtime-session.ts';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const MIGRATIONS_DIR = path.join(ROOT, 'adapters/postgres/migrations');
const ADMIN_URL = process.env.NAIJUE_TEST_PG_URL ?? 'postgresql://postgres:postgres@127.0.0.1:5432/postgres';
const SUFFIX = `${process.pid}_${Date.now()}`;
const DB_NAME = `naijue_ci_verify_${SUFFIX}`;
const TEMP_RUNTIME_ROLE = `naijue_ci_rt_${SUFFIX}`;
const TEMP_RUNTIME_PASS = `ci_rt_${SUFFIX}`;

const adminUrl = new URL(ADMIN_URL);
const targetUrl = new URL(ADMIN_URL);
targetUrl.pathname = `/${DB_NAME}`;

const adminPool = new pg.Pool({ connectionString: adminUrl.toString(), max: 2 });
try {
  // Create only missing schema roles (never alter existing cluster roles' passwords or limits)
  for (const [role, opts] of [
    ['erp35_admin_20261110_r3', 'LOGIN SUPERUSER'],
    ['erp35_owner_20261110_r3', 'LOGIN NOSUPERUSER NOINHERIT NOCREATEROLE NOCREATEDB NOBYPASSRLS'],
    ['erp35_controller_20261110_r3', 'LOGIN NOSUPERUSER NOINHERIT NOCREATEROLE NOCREATEDB NOBYPASSRLS'],
    ['erp35_runtime_20261110_r3', 'LOGIN NOSUPERUSER NOINHERIT NOCREATEROLE NOCREATEDB NOBYPASSRLS CONNECTION LIMIT 32'],
    ['erp35_t15_business_export_20261130', 'LOGIN NOSUPERUSER NOINHERIT NOCREATEROLE NOCREATEDB NOBYPASSRLS'],
    ['erp_unified27_importer_2393dbc6db9581c2', 'NOLOGIN NOSUPERUSER NOINHERIT NOCREATEROLE NOCREATEDB NOBYPASSRLS'],
    ['erp_unified27_initializer_2393dbc6db9581c2', 'NOLOGIN NOSUPERUSER NOINHERIT NOCREATEROLE NOCREATEDB NOBYPASSRLS'],
    ['erp_unified27_runtime_2393dbc6db9581c2', 'NOLOGIN NOSUPERUSER NOINHERIT NOCREATEROLE NOCREATEDB NOBYPASSRLS'],
  ]) {
    const exists = await adminPool.query('SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = $1', [role]);
    if (exists.rowCount === 0) await adminPool.query(`CREATE ROLE ${role} ${opts}`);
  }
  await adminPool.query(`CREATE ROLE ${TEMP_RUNTIME_ROLE} LOGIN PASSWORD '${TEMP_RUNTIME_PASS}' NOSUPERUSER NOINHERIT NOCREATEROLE NOCREATEDB NOBYPASSRLS CONNECTION LIMIT 32`);
  await adminPool.query(`GRANT erp_unified27_runtime_2393dbc6db9581c2 TO ${TEMP_RUNTIME_ROLE}`);
  await adminPool.query(`CREATE DATABASE ${DB_NAME} OWNER erp35_owner_20261110_r3`);

  const files = fs.readdirSync(MIGRATIONS_DIR).filter(f => f.endsWith('.sql')).sort();
  assert.ok(files.length >= 2, 'Expected baseline and dictionary migrations');
  for (const file of files) {
    const full = path.join(MIGRATIONS_DIR, file);
    const sql = fs.readFileSync(full, 'utf8');
    const migrationClient = new pg.Client({ connectionString: targetUrl.toString() });
    await migrationClient.connect();
    try {
      await migrationClient.query(sql);
    } finally {
      await migrationClient.end();
    }
  }

  const targetPool = new pg.Pool({ connectionString: targetUrl.toString(), max: 4 });
  try {
    const counts = (await targetPool.query(`
      SELECT
        (SELECT count(*)::int FROM pg_catalog.pg_class c JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = 'naijue_erp' AND c.relkind = 'r') AS tables,
        (SELECT count(*)::int FROM pg_catalog.pg_proc p JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace WHERE n.nspname = 'naijue_erp') AS funcs,
        (SELECT count(*)::int FROM naijue_erp.size_group) AS size_groups,
        (SELECT count(*)::int FROM naijue_erp.season) AS seasons
    `)).rows[0];
    assert.ok(counts.tables >= REQUIRED_NAIJUE_TABLES.length, `Expected >= ${REQUIRED_NAIJUE_TABLES.length} tables, got ${counts.tables}`);
    assert.ok(counts.funcs >= 166, `Expected >= 166 functions, got ${counts.funcs}`);
    assert.ok(counts.size_groups >= 2, `Expected >= 2 builtin size groups, got ${counts.size_groups}`);
    assert.ok(counts.seasons >= 4, `Expected >= 4 builtin seasons, got ${counts.seasons}`);

    // Verify isolated ephemeral runtime login role + BoundedPostgresPool + createDbRuntimeSession reuse + startup readiness check
    const runtimeUrl = new URL(targetUrl.toString());
    const serverPort = Number((await targetPool.query('SELECT COALESCE(inet_server_port(), current_setting($$port$$)::int) AS port')).rows[0].port);
    let setupSqlCount = 0;
    const ownedPool = new BoundedPostgresPool({
      target: {
        host: runtimeUrl.hostname,
        port: Number(runtimeUrl.port || 5432),
        database: DB_NAME,
        user: TEMP_RUNTIME_ROLE,
        password: TEMP_RUNTIME_PASS,
        ssl: false,
      },
      max: 4,
      maxPendingAcquisitions: 8,
      connectionTimeoutMillis: 5000,
      acquisitionTimeoutMillis: 5000,
      queryTimeoutMillis: 15000,
      statementTimeoutMillis: 10000,
      lockTimeoutMillis: 3000,
      idleInTransactionTimeoutMillis: 10000,
      idlePoolTimeoutMillis: 10000,
      disposeGraceMillis: 500,
      disposeTimeoutMillis: 3000,
    }, options => {
      const realPool = new pg.Pool(options);
      const wrapped = new WeakMap();
      return {
        on: (ev, fn) => realPool.on(ev, fn),
        end: () => realPool.end(),
        async connect() {
          const client = await realPool.connect();
          if (!wrapped.has(client)) {
            const origQuery = client.query.bind(client);
            client.query = (sql, values) => {
              if (typeof sql === 'string' && (sql.startsWith('SET ROLE') || sql.startsWith('SET search_path') || sql.includes('runtime27-command:identity'))) {
                setupSqlCount++;
              }
              return origQuery(sql, values);
            };
            wrapped.set(client, true);
          }
          return client;
        },
      };
    });
    try {
      const issuer = createDbRuntimeSession(ownedPool, {
        database: DB_NAME,
        user: TEMP_RUNTIME_ROLE,
        port: serverPort,
      });
      // Lease 1: initializes role/search_path/identity (3 setup SQLs), runs BEGIN + assertReady (+1 identity SQL) + ROLLBACK, returns to pool
      const c1 = await issuer.pool.connect();
      assert.equal(setupSqlCount, 3, `Expected 3 setup queries on first connect, got ${setupSqlCount}`);
      let pid1;
      try {
        await c1.query('BEGIN ISOLATION LEVEL READ COMMITTED');
        await issuer.runtime27.assertReady(c1, 'DOCUMENT_COMMAND');
        pid1 = (await c1.query('SELECT pg_backend_pid() AS pid')).rows[0].pid;
        await c1.query('ROLLBACK');
      } finally {
        c1.release();
      }
      const countBeforeLease2 = setupSqlCount;
      // Lease 2: reuses exact same physical backend PID AND runs 0 connect setup SQLs
      const c2 = await issuer.pool.connect();
      assert.equal(setupSqlCount, countBeforeLease2, 'Expected 0 repeated connect setup queries on pooled reuse');
      try {
        const row2 = (await c2.query('SELECT pg_backend_pid() AS pid, current_user::text AS role')).rows[0];
        assert.equal(row2.pid, pid1, 'Expected healthy release to reuse physical backend connection');
        assert.equal(row2.role, 'erp_unified27_runtime_2393dbc6db9581c2');
      } finally {
        c2.release();
      }
      await verifyDatabaseSchemaReady(issuer.pool);
    } finally {
      await ownedPool.dispose();
    }
    await (await import('../tests/password-change-postgres-verification.test.ts')).verifyPasswordChangePostgres(targetPool, fs.readFileSync(path.join(MIGRATIONS_DIR, '0038_user_account_must_change_password.sql'), 'utf8'));

    const readPushDayMode = async () => (await targetPool.query(
      "SELECT push_day_mode FROM naijue_erp.sales_performance_wecom_config WHERE id = 'default'",
    )).rows[0]?.push_day_mode;
    assert.equal(await readPushDayMode(), 'SAME_DAY');
    await targetPool.query("UPDATE naijue_erp.sales_performance_wecom_config SET push_day_mode = 'PREVIOUS_DAY' WHERE id = 'default'");
    await targetPool.query(fs.readFileSync(path.join(MIGRATIONS_DIR, '0041_wecom_push_day_mode.sql'), 'utf8'));
    assert.equal(await readPushDayMode(), 'PREVIOUS_DAY');
    await assert.rejects(
      targetPool.query("UPDATE naijue_erp.sales_performance_wecom_config SET push_day_mode = 'INVALID' WHERE id = 'default'"),
      { code: '23514', constraint: 'sales_performance_wecom_push_day_mode_check' },
    );
    const reentry = ['0043_perf_100x_set_ops_and_read_models.sql', '0044_perf_v2_catalog_domain_and_indexes.sql', '0045_payroll_custom_cap_and_paid.sql'];
    for (const migration of reentry) await targetPool.query(fs.readFileSync(path.join(MIGRATIONS_DIR, migration), 'utf8'));
    execFileSync(process.execPath, [path.join(ROOT, 'scripts/verify-perf-100x.mjs')], {
      env: { ...process.env, NAIJUE_VERIFY_PG_URL: targetUrl.toString() }, stdio: 'inherit',
    });
    console.log(JSON.stringify({ status: 'POSTGRES_SCHEMA_VERIFIED', reentry, migrations: files, ...counts }));
  } finally {
    await targetPool.end();
  }
} finally {
  await adminPool.query(`SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = $1 AND pid <> pg_backend_pid()`, [DB_NAME]).catch(() => {});
  await adminPool.query(`DROP DATABASE IF EXISTS ${DB_NAME}`).catch(() => {});
  await adminPool.query(`DROP ROLE IF EXISTS ${TEMP_RUNTIME_ROLE}`).catch(() => {});
  await adminPool.end();
}

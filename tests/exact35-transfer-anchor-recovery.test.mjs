import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { readPublishedDocumentInventoryAnchor } from '../adapters/postgres/src/published-document-inventory-anchor-reader.ts';
import { renderExact35TransferAnchorRecovery } from '../scripts/release/unified-install/exact35-transfer-anchor-recovery.mjs';
import { ids, sid } from './support/synthetic-transfer.ts';

const database = 'synthetic_exact35_anchor';
const bin = process.env.EXACT35_RECOVERY_PG_BIN;
const pgSource = path => readFile(new URL('../adapters/postgres/' + path, import.meta.url), 'utf8');
const literal = value => "'" + String(value).replaceAll("'", "''") + "'";

function triggerDefinition(source, name) {
  const pattern = new RegExp('CREATE (?:OR REPLACE )?FUNCTION naijue_erp\\.' + name + '\\(\\)'
    + ' RETURNS trigger[\\s\\S]*? AS \\$\\$[\\s\\S]*?\\$\\$;');
  const match = source.match(pattern);
  assert.ok(match, name);
  return match[0];
}

test('renderer binds a target name and accepts only the reviewed source bytes', async t => {
  const sql = await renderExact35TransferAnchorRecovery(database);
  assert.equal(await renderExact35TransferAnchorRecovery(database), sql);
  assert.notEqual(await renderExact35TransferAnchorRecovery('another_isolated_target'), sql);
  await assert.rejects(renderExact35TransferAnchorRecovery("x';COMMIT;--"), /DATABASE_REQUIRED/);
  const copied = await mkdtemp(join(tmpdir(), 'exact35-render-'));
  t.after(() => rm(copied, { recursive: true, force: true }));
  const directory = join(copied, 'adapters/postgres/patches');
  await mkdir(directory, { recursive: true });
  const files = ['0027_standard_import_initialization.sql', '0027_published_settlement_identity_successor.sql',
    '0027_standard_import_whole_package_search_path_v2.sql', '0035_historical_sales_hall_successor.sql'];
  for (const file of files) {
    const source = await pgSource('patches/' + file);
    await writeFile(join(directory, file), source + (file === files[3] ? '\n' : ''));
  }
  await assert.rejects(renderExact35TransferAnchorRecovery(database, copied), /SOURCE_DIFFERS: 0035_/);
});

test('PG17 opens the unchanged EXACT35 anchor only after the exact repair', { skip: !bin }, async t => {
  const home = await mkdtemp(join(tmpdir(), 'exact35-anchor-'));
  const port = String(20000 + process.pid % 20000);
  const data = join(home, 'data');
  function pg(program, args, input) {
    const result = spawnSync(join(bin, program), args, { input, encoding: 'utf8', timeout: 30000 });
    assert.ifError(result.error);
    return result;
  }
  function sql(input, { db = database, role = 'fixture_owner', error } = {}) {
    const result = pg('psql', ['-XqAtw', '-v', 'ON_ERROR_STOP=1', '-h', home, '-p', port, '-U', role, '-d', db], input);
    if (error) {
      assert.notEqual(result.status, 0);
      assert.match(result.stderr, error);
    } else {
      assert.equal(result.status, 0, result.stderr);
    }
    return result.stdout.trim();
  }
  let started = false;
  t.after(async () => {
    if (started) assert.equal(pg('pg_ctl', ['-D', data, '-m', 'fast', '-w', 'stop']).status, 0);
    await rm(home, { recursive: true, force: true });
  });
  assert.equal(pg('initdb', ['-D', data, '-U', 'fixture_admin', '--auth-local=trust',
    '--auth-host=scram-sha-256', '--locale=C', '--no-sync']).status, 0);
  const boot = pg('pg_ctl', ['-D', data, '-l', join(home, 'server.log'),
    '-o', `-h '' -k ${home} -p ${port}`, '-w', 'start']);
  assert.equal(boot.status, 0, boot.stderr);
  started = true;
  sql(`CREATE ROLE fixture_owner LOGIN NOSUPERUSER;
CREATE ROLE fixture_reader LOGIN NOSUPERUSER;
CREATE DATABASE ${database} OWNER fixture_owner;`, { db: 'postgres', role: 'fixture_admin' });
  assert.match(sql('SHOW server_version;'), /^17\./);

  const [sales, unified, initialization, settlement, hall] = await Promise.all([
    pgSource('migrations/0001_runtime_sales.sql'),
    pgSource('migrations/0027_unified_business_documents.sql'),
    pgSource('patches/0027_standard_import_initialization.sql'),
    pgSource('patches/0027_standard_import_settlement_identity_successor.sql'),
    pgSource('patches/hall-finalize-165-forward-inner.sql'),
  ]);
  const proof = hall.match(/\$ddl_9\$(CREATE OR REPLACE FUNCTION naijue_erp\.standard_import_record_proof[\s\S]*?)\$ddl_9\$/);
  assert.ok(proof);
  const ledgerChecks = unified.match(/ALTER TABLE naijue_erp\.inventory_ledger ADD CONSTRAINT ledger_reversal_evidence_xor[\s\S]*?AND source_transfer_line_id IS NOT NULL;/);
  assert.ok(ledgerChecks);
  const definitions = [
    triggerDefinition(initialization, 'guard_unified_document'),
    triggerDefinition(settlement, 'guard_retained_settlement_identity'),
    triggerDefinition(sales, 'reject_immutable_change'),
    ...['validate_unified_baseline_reversal', 'validate_unified_ordinary_operation'].map(name => triggerDefinition(unified, name)),
  ].map(definition => definition.replace(/SET search_path\s*=\s*pg_catalog,\s*naijue_erp(?:,\s*pg_temp)?/i,
    'SET search_path=pg_catalog, naijue_erp'));
  const op = sid('operation', 880), batch = sid('operation', 881), baseline = sid('operation', 882);
  const completed = '2026-01-01T00:00:00Z', digest = '2'.repeat(64);
  const line = { id: sid('transferLine', 883), transfer_id: ids.transfer, line_no: 1,
    sku_id: ids.sku, quantity: '2', is_current: true };
  sql(`CREATE SCHEMA naijue_erp;
SET search_path=naijue_erp,pg_catalog;
CREATE TABLE schema_migration(version int);
INSERT INTO schema_migration VALUES (27);
CREATE TABLE sales_header(id uuid, hall_id uuid);
CREATE TABLE sales_settlement(id uuid);
CREATE TABLE transfer_header(id uuid, stock_basis text, import_batch_id uuid, status text, version int,
  business_date date, from_warehouse_id uuid, to_warehouse_id uuid);
CREATE TABLE import_record(id uuid);
CREATE TABLE import_batch(id uuid, inventory_mode text, mapping_version text, status text,
  source_hash text, cutoff_at timestamptz, completed_at timestamptz);
CREATE TABLE operation_receipt(id uuid, target_type text, target_id uuid, action text, status text,
  actor_account_id uuid, completed_at timestamptz, result_data jsonb);
CREATE TABLE audit_change(operation_id uuid, actor_account_id uuid, occurred_at timestamptz, old_version int, new_version int,
  object_type text, object_id uuid, action text, before_values jsonb, after_values jsonb);
CREATE TABLE inventory_ledger(operation_id uuid, event_kind text, baseline_anchor_operation_id uuid, reverses_entry_id uuid,
  source_sales_line_id uuid, source_transfer_line_id uuid, endpoint text);
CREATE TABLE inventory_balance(last_operation_id uuid);
INSERT INTO import_batch VALUES
  ('${baseline}', 'CUTOFF_STOCK_BASELINE', 'SYNTHETIC', 'IMPORTED', '${digest}', '${completed}', '${completed}'),
  ('${batch}', 'DOCUMENT_CONVERSION', 'DOCUMENT_CONVERSION_V1', 'IMPORTED', '${digest}', '${completed}', '${completed}');
INSERT INTO transfer_header VALUES ('${ids.transfer}', 'CUTOFF_HISTORY', '${batch}', 'DRAFT', 1,
  '2025-12-01', '${ids.fromWarehouse}', '${ids.toWarehouse}');
WITH payload AS (
 SELECT jsonb_build_object('header', to_jsonb(h), 'lines', ${literal(JSON.stringify([line]))}::jsonb, 'settlements', '[]'::jsonb) AS snapshot,
   jsonb_build_object('state','CONFIRMED','baselineBatchId','${baseline}','baselineManifestSha256','${digest}',
      'cutoffAt','${completed}','coverageDigest','${digest}') AS coverage FROM transfer_header h
), audited AS (
 INSERT INTO audit_change SELECT '${op}', '${ids.account}', '${completed}', NULL, 1,
   'TRANSFER','${ids.transfer}','MIGRATE_DOCUMENT',NULL,snapshot || jsonb_build_object('baseline',coverage) FROM payload
)
INSERT INTO operation_receipt SELECT '${op}','TRANSFER','${ids.transfer}','MIGRATE_DOCUMENT','COMMITTED','${ids.account}','${completed}',
 jsonb_build_object('operationId','${op}','transferId','${ids.transfer}','batchId','${batch}','baseline',coverage,
   'ledgerEntryIds','[]'::jsonb,'version',1,'status','DRAFT','exposureDigest',encode(sha256(convert_to(snapshot::text,'UTF8')),'hex')) FROM payload;
${definitions.join('\n')}
${proof[1]};
REVOKE EXECUTE ON ALL FUNCTIONS IN SCHEMA naijue_erp FROM PUBLIC;
CREATE UNIQUE INDEX document_migration_anchor_once ON operation_receipt(target_type,target_id) WHERE action='MIGRATE_DOCUMENT';
${ledgerChecks[0]}
CREATE TRIGGER sales_cutoff_freeze BEFORE INSERT OR UPDATE OR DELETE ON sales_header
  FOR EACH ROW EXECUTE FUNCTION guard_unified_document();
CREATE TRIGGER transfer_header_provenance BEFORE INSERT OR UPDATE OR DELETE ON transfer_header
  FOR EACH ROW EXECUTE FUNCTION guard_unified_document();
CREATE TRIGGER baseline_reversal_source BEFORE INSERT ON inventory_ledger FOR EACH ROW EXECUTE FUNCTION validate_unified_baseline_reversal();
CREATE CONSTRAINT TRIGGER unified_ordinary_operation_consistency AFTER INSERT ON operation_receipt DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW WHEN(NEW.target_type IN ('SALES','TRANSFER')) EXECUTE FUNCTION validate_unified_ordinary_operation();
CREATE TRIGGER immutable_receipt BEFORE UPDATE OR DELETE ON operation_receipt FOR EACH ROW EXECUTE FUNCTION reject_immutable_change();
CREATE TRIGGER immutable_audit BEFORE UPDATE OR DELETE ON audit_change FOR EACH ROW EXECUTE FUNCTION reject_immutable_change();
CREATE TRIGGER retained_settlement_identity BEFORE INSERT ON sales_settlement FOR EACH ROW EXECUTE FUNCTION guard_retained_settlement_identity();
GRANT USAGE ON SCHEMA naijue_erp TO fixture_reader;
GRANT SELECT ON ALL TABLES IN SCHEMA naijue_erp TO fixture_reader;`);
  const recovery = await renderExact35TransferAnchorRecovery(database);
  const readAnchor = (prefix = '', suffix = '', role = 'fixture_reader') => readPublishedDocumentInventoryAnchor(
    async (statement, values) => {
      const query = statement.replace(/\$([1-3])\b/g, (_, param) => literal(values[Number(param) - 1]));
      const data = sql(`${prefix} SELECT row_to_json(anchor) FROM (${query}) anchor; ${suffix}`, { role });
      const rows = data ? [JSON.parse(data)] : [];
      assert.equal(rows[0]?.anchor_valid, true);
      return { rows };
    }, 'TRANSFER', ids.transfer, 'EXACT35');
  const expectInvalid = () => assert.rejects(readAnchor(), { code: 'INVALID_BASELINE_ANCHOR' });
  const catalog = (routineChanges = false) => sql(`SELECT jsonb_agg(${routineChanges ? 'to_jsonb(p)' : "to_jsonb(p)-ARRAY['prosrc','proconfig']"} ORDER BY p.oid)
    FROM pg_proc p WHERE p.pronamespace='naijue_erp'::regnamespace;
    SELECT jsonb_agg(to_jsonb(t) ORDER BY t.oid) FROM pg_trigger t JOIN pg_class c ON c.oid=t.tgrelid
      WHERE c.relnamespace='naijue_erp'::regnamespace;
    SELECT to_jsonb(h) FROM naijue_erp.transfer_header h;
    SELECT to_jsonb(r) FROM naijue_erp.operation_receipt r;
    SELECT to_jsonb(a) FROM naijue_erp.audit_change a;`);
  const initial = catalog(true);
  const preserved = catalog();

  await expectInvalid();
  sql(recovery, { role: 'fixture_reader', error: /TARGET_DIFFERS/ });
  sql(await renderExact35TransferAnchorRecovery('other_isolated_database'), { error: /TARGET_DIFFERS/ });
  sql('BEGIN; ALTER TABLE naijue_erp.sales_header ALTER COLUMN hall_id SET NOT NULL;\n' + recovery,
    { error: /SALES_HALL_COMPANION_DIFFERS/ });
  sql('BEGIN; ALTER FUNCTION naijue_erp.validate_unified_ordinary_operation() SET search_path TO pg_catalog;\n' + recovery,
    { error: /PREDECESSOR_DIFFERS: naijue_erp.validate_unified_ordinary_operation/ });
  const changedBody = definitions.at(-1).replace('CREATE FUNCTION', 'CREATE OR REPLACE FUNCTION')
    .replace(' AS $$', () => ' AS $$/* unexpected body */');
  sql('BEGIN;\n' + changedBody + '\n' + recovery,
    { error: /PREDECESSOR_DIFFERS: naijue_erp.validate_unified_ordinary_operation/ });
  assert.equal(catalog(true), initial);

  const trial = await readAnchor('BEGIN;\n' + recovery, 'ROLLBACK;', 'fixture_owner');
  assert.equal(trial.receipt.id, op);
  assert.equal(catalog(true), initial);
  await expectInvalid();

  sql('BEGIN;\n' + recovery + 'COMMIT;');
  assert.equal((await readAnchor()).receipt.id, op);
  assert.equal(catalog(), preserved);
  assert.notEqual(catalog(true), initial);
  sql(recovery, { error: /PREDECESSOR_DIFFERS/ });
  assert.equal((await readAnchor()).receipt.id, op);
});

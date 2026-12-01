/** Render the reviewed five-routine repair for an explicitly selected existing
 * isolated database. The caller owns the connection, physical identity check,
 * transaction outcome and readback. Native35 installation never calls this. */
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { applyRetirementSourceReplacement } from './fresh35-retirement-source.mjs';

const root = fileURLToPath(new URL('../../../', import.meta.url));
const patchDirectory = 'adapters/postgres/patches';
const sourcePins = {
  '0027_standard_import_initialization.sql': '680fdac8120d35122f8414924ed40fb175c1533a7cfd6b656077cec7242332f1',
  '0027_published_settlement_identity_successor.sql': '317a8aee1ba8cd3d26faab32d7b4710ee9369650468753a5777f3d213107be2b',
  '0027_standard_import_whole_package_search_path_v2.sql': '5f15bcfb6196431aa279dde8d5e05d37ece152fc19d32c0ffbba810ddfec5ef4',
  '0035_historical_sales_hall_successor.sql': '0c9101adf318f72f61e2c1256ba7c160933b1411453c7e7f89684dc2ecc0edd1',
};
const predecessorPath = 'search_path=pg_catalog, naijue_erp';
const successorPath = predecessorPath + ', pg_temp';
const document = 'naijue_erp.guard_unified_document()';
const settlement = 'naijue_erp.guard_retained_settlement_identity()';
const changes = [
  [document, 'fa51aa3c79074a829c685127f6638152e26def788d919c19eb38bfffcb50f961',
             'ff462d6a8a30eadea0d98991818cf15c9fd907db0d00956b3be51193846d3e83'],
  [settlement, '3bd3d7cb19a1418ffe340cd72eda7fe8ec7b43023461f763b74a2d54b5ddc345',
               '73bde63d2dd84da3c5ad491f2b073344c2c6639e667f443f622c5b8d5ed006f6'],
  ['naijue_erp.reject_immutable_change()', '3daef49e525ad973be82350a1551e979198d21ff58f3f1bb92a4f7292e4d038c'],
  ['naijue_erp.validate_unified_baseline_reversal()', 'e79f446269183dc9af235f7408344462e933f4ddd687231a671fc8b195923aed'],
  ['naijue_erp.validate_unified_ordinary_operation()', '4df5ec2f7c3a25d2461a56586f83f20d63773f01e6ca80b9c45429676a1969a4'],
];
const sha256 = value => createHash('sha256').update(value).digest('hex');
const requireSource = (ok, detail) => {
  if (!ok) throw new Error('EXACT35_TRANSFER_RECOVERY_SOURCE_DIFFERS: ' + detail);
};
function payload(sql, tag) {
  const parts = sql.split('$' + tag + '$');
  requireSource(parts.length === 3, tag);
  return JSON.parse(parts[1]);
}
function body(sql, signature) {
  const header = 'CREATE OR REPLACE FUNCTION ' + signature + ' RETURNS trigger';
  const parts = sql.split(header);
  requireSource(parts.length === 2, signature);
  const match = parts[1].match(/^[^;]*? AS \$\$([\s\S]*?)\$\$;/);
  requireSource(match, signature);
  return match[1];
}

export async function renderExact35TransferAnchorRecovery(database, sourceRoot = root) {
  if (typeof database !== 'string' || !/^[a-z_][a-z_0-9]{0,62}$/.test(database)) {
    throw new Error('EXACT35_TRANSFER_RECOVERY_DATABASE_REQUIRED');
  }
  const sources = new Map(await Promise.all(Object.entries(sourcePins).map(async ([file, digest]) => {
    const sql = await readFile(resolve(sourceRoot, patchDirectory, file), 'utf8');
    requireSource(sha256(sql) === digest, file);
    return [file, sql];
  })));
  const hall = payload(sources.get('0035_historical_sales_hall_successor.sql'), 'hall_source_changes');
  const documentChange = hall.find(row => row.signature === document);
  const pathsPayload = sources.get('0027_standard_import_whole_package_search_path_v2.sql')
    .match(/\$pins\$(\[[\s\S]*?\])\$pins\$/);
  requireSource(pathsPayload, 'whole-package search paths');
  const paths = JSON.parse(pathsPayload[1]);
  const successorBodies = new Map([
    [document, applyRetirementSourceReplacement(body(sources.get('0027_standard_import_initialization.sql'), document), documentChange)],
    [settlement, body(sources.get('0027_published_settlement_identity_successor.sql'), settlement)],
  ]);
  const routines = changes.map(([signature, before, after = before]) => {
    const wholePin = paths.find(row => row.signature === signature);
    requireSource(wholePin?.sha256 === (signature === settlement ? after : before), signature);
    const nextBody = successorBodies.get(signature);
    requireSource(before === after || sha256(nextBody) === after, signature);
    return { signature, before, after, nextBody };
  });
  const hallProof = hall.find(row => row.signature === 'naijue_erp.standard_import_record_proof(pg_catalog.uuid)');
  const input = JSON.stringify({ database, routines, hallProofDigest: hallProof.successor_sha256 });
  requireSource(!input.includes('$exact35_spec$') && !input.includes('$exact35_recovery$'), 'SQL delimiter');

  return `-- Execute inside the already-bound isolated database transaction as its schema owner.
-- Read back the production anchor predicate before committing.
DO $exact35_recovery$
DECLARE
  spec constant jsonb := $exact35_spec$${input}$exact35_spec$;
  before_path constant text[] := ARRAY['${predecessorPath}'];
  after_path constant text[] := ARRAY['${successorPath}'];
  schema_owner oid;
  item jsonb;
  routine oid;
  proc pg_catalog.pg_proc%ROWTYPE;
  prior jsonb := '{}'::jsonb;
  definition text;
  before_body text;
BEGIN
  PERFORM pg_catalog.set_config('search_path', 'pg_catalog, naijue_erp, pg_temp', true);
  SELECT nspowner INTO schema_owner FROM pg_namespace WHERE nspname = 'naijue_erp';
  IF current_database() IS DISTINCT FROM spec->>'database'
    OR schema_owner IS DISTINCT FROM current_user::regrole::oid THEN
    RAISE EXCEPTION 'EXACT35_TRANSFER_RECOVERY_TARGET_DIFFERS';
  END IF;

  -- The new shared guard also executes for sales. Its reviewed companion already
  -- has to be present. The accepted proof successors are 0035, 161 and 165/166.
  IF NOT EXISTS (SELECT 1 FROM pg_attribute
    WHERE attrelid = to_regclass('naijue_erp.sales_header') AND attname = 'hall_id'
      AND atttypid = 'pg_catalog.uuid'::regtype AND attnum > 0 AND NOT attisdropped AND NOT attnotnull)
    OR NOT EXISTS (SELECT 1 FROM pg_proc
      WHERE oid = to_regprocedure('naijue_erp.standard_import_record_proof(pg_catalog.uuid)')
        AND proowner = schema_owner AND prosecdef AND prorettype = 'pg_catalog.jsonb'::regtype
        AND prokind = 'f' AND provolatile = 's' AND NOT proleakproof AND prosqlbody IS NULL
        AND prolang = (SELECT oid FROM pg_language WHERE lanname = 'plpgsql')
        AND cardinality(proconfig) = 2 AND proconfig @> ARRAY[after_path[1], 'TimeZone=UTC']
        AND encode(sha256(convert_to(prosrc, 'UTF8')), 'hex') IN (
          spec->>'hallProofDigest',
          '35d2bc55ad8c8f48d5e0d3bf41f20b0cb1c3a98537468a4ab3075e8662abdfc4',
          'a65b8d9360b782fcb291cee9c679416ec4355fd7bc467ae952cb5febe15a6566')) THEN
    RAISE EXCEPTION 'EXACT35_TRANSFER_RECOVERY_SALES_HALL_COMPANION_DIFFERS';
  END IF;

  FOR item IN SELECT value FROM jsonb_array_elements(spec->'routines') LOOP
    routine := to_regprocedure(item->>'signature');
    SELECT p.* INTO proc FROM pg_proc p JOIN pg_language l ON l.oid = p.prolang
      WHERE p.oid = routine AND p.proowner = schema_owner AND p.prokind = 'f'
        AND NOT p.prosecdef AND p.provolatile = 'v' AND NOT p.proleakproof
        AND p.prosqlbody IS NULL AND l.lanname = 'plpgsql'
        AND p.prorettype = 'pg_catalog.trigger'::regtype AND p.proconfig = before_path;
    IF NOT FOUND OR encode(sha256(convert_to(proc.prosrc, 'UTF8')), 'hex') IS DISTINCT FROM item->>'before' THEN
      RAISE EXCEPTION 'EXACT35_TRANSFER_RECOVERY_PREDECESSOR_DIFFERS: %', item->>'signature';
    END IF;
    prior := prior || jsonb_build_object(item->>'signature', to_jsonb(proc) - ARRAY['prosrc','proconfig']);
  END LOOP;

  FOR item IN SELECT value FROM jsonb_array_elements(spec->'routines') LOOP
    routine := to_regprocedure(item->>'signature');
    IF item ? 'nextBody' THEN
      SELECT prosrc INTO STRICT before_body FROM pg_proc WHERE oid = routine;
      definition := pg_get_functiondef(routine);
      IF length(definition) - length(replace(definition, before_body, '')) <> length(before_body)
        OR strpos(item->>'nextBody', '$function$') <> 0 THEN
        RAISE EXCEPTION 'EXACT35_TRANSFER_RECOVERY_DEFINITION_DIFFERS: %', item->>'signature';
      END IF;
      EXECUTE replace(definition, before_body, item->>'nextBody');
    END IF;
    EXECUTE 'ALTER FUNCTION ' || (item->>'signature') || ' SET search_path TO pg_catalog, naijue_erp, pg_temp';
    SELECT * INTO STRICT proc FROM pg_proc WHERE oid = routine;
    IF to_jsonb(proc) - ARRAY['prosrc','proconfig'] IS DISTINCT FROM prior->(item->>'signature')
      OR proc.proconfig IS DISTINCT FROM after_path
      OR encode(sha256(convert_to(proc.prosrc, 'UTF8')), 'hex') IS DISTINCT FROM item->>'after' THEN
      RAISE EXCEPTION 'EXACT35_TRANSFER_RECOVERY_POSTCONDITION_DIFFERS: %', item->>'signature';
    END IF;
  END LOOP;
END
$exact35_recovery$;
`;
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  if (process.argv.length !== 4 || !process.argv[3].startsWith('/')) {
    throw new Error('Usage: node exact35-transfer-anchor-recovery.mjs ISOLATED_DATABASE_NAME ABS_NATIVE35_SOURCE_ROOT');
  }
  process.stdout.write(await renderExact35TransferAnchorRecovery(process.argv[2], process.argv[3]));

}

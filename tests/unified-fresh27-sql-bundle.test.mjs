import test from 'node:test';
import assert from 'node:assert/strict';
import { renderFresh27SqlBundle } from '../scripts/release/unified-install/fresh27-sql-bundle.mjs';
test('fresh baseline emits source48 graph and exact V22 body without private physical identity', async () => { const x = await renderFresh27SqlBundle(process.cwd()); assert.equal(x.files.length, 48); const v = x.files.find(f => f.path.includes('v22-')); assert.ok(v.sql.includes('FRESH27_V22_PARENT_REQUIRED')); assert.ok(!v.sql.includes("current_database()<>'erp_rewrite_20261022_r1'")); assert.ok(v.sql.includes('fullBinding')); assert.equal(x.files.filter(f => f.kind === 'PORTABLE_SUCCESSOR').length, 4); assert.ok(x.sql.includes('SYNTHETIC_NEW_EMPTY_INSTALL_REQUIRED')); });
test('local role renderer rejects inherited ownership and SET-only privileged role chains', async () => { const { readFile } = await import('node:fs/promises'); const s = await readFile('scripts/release/unified-install/render-whole-package-local.mjs', 'utf8'); assert.match(s, /CONNECTION LIMIT 0/); assert.match(s, /pg_has_role\(r.oid,relowner,'USAGE'\)/); assert.match(s, /pg_has_role\(r.oid,reachable.oid,'MEMBER'\)/); assert.match(s, /has_parameter_privilege\(reachable.oid/); });
test('LOGIN controller is distinct from NOLOGIN limit-zero protected roles', async () => { const { readFile } = await import('node:fs/promises'); const s = await readFile('scripts/release/unified-install/render-whole-package-local.mjs', 'utf8'); assert.match(s, /IF NOT r.rolcanlogin OR/); assert.doesNotMatch(s, /IF NOT r.rolconnlimit/); });
test('protected NOLOGIN roles reject preexisting incoming memberships', async () => { const { readFile } = await import('node:fs/promises'); const s = await readFile('scripts/release/unified-install/render-whole-package-local.mjs', 'utf8'); assert.match(s, /member=r.oid OR roleid=r.oid/); assert.match(s, /UNEXPECTED_EXISTING_CONTROLLER_MEMBERSHIP/); assert.match(s, /m.member<>r.oid OR m.admin_option OR m.inherit_option OR NOT m.set_option/); });
test('combined installer includes exact barcode successor before hardening and fixed runtime permission companion', async () => { const { mkdtemp, readFile, rm } = await import('node:fs/promises'); const { tmpdir } = await import('node:os'); const { join } = await import('node:path'); const { renderWholeLocal } = await import('../scripts/release/unified-install/render-whole-package-local.mjs'); const parent = await mkdtemp(join(tmpdir(), 'whole-render-test-')); try {
    const dir = join(parent, 'bundle');
    const manifest = await renderWholeLocal(dir);
    const sql = await readFile(join(dir, '01-schema-and-whole.sql'), 'utf8');
    const barcode = sql.indexOf('-- adapters/postgres/patches/0027_document_specification_barcodes_successor.sql');
    const paths = sql.indexOf('-- adapters/postgres/patches/0027_standard_import_whole_package_search_path_v2.sql');
    assert.ok(barcode > 0 && paths > barcode);
    assert.ok(sql.includes('\\set runtime_role erp_unified27_runtime_2393dbc6db9581c2'));
    const companion = await readFile('adapters/postgres/patches/0027_document_specification_barcodes_permissions.psql', 'utf8');
    assert.ok(sql.includes(companion));
    assert.ok(sql.endsWith(await readFile('adapters/postgres/patches/0027_product_maintenance_permissions.psql', 'utf8')));
    assert.ok(manifest.pins.some(p => p.kind === 'FIXED_RUNTIME_PERMISSION_COMPANION'));
    assert.equal(manifest.engineExecuted, false);
}
finally {
    await rm(parent, { recursive: true, force: true });
} });
test('controller gets only explicit physical-identity reader needed by install and import gate', async () => { const { readFile } = await import('node:fs/promises'); const s = await readFile('scripts/release/unified-install/render-whole-package-local.mjs', 'utf8'); assert.match(s, /GRANT EXECUTE ON FUNCTION pg_catalog\.pg_control_system\(\) TO %I/); assert.doesNotMatch(s, /GRANT pg_monitor/); });
test('owner checks migration lineage and empty business tables; controller gate reads no application rows', async () => { const { readFile } = await import('node:fs/promises'); const s = await readFile('scripts/release/unified-install/render-whole-package-local.mjs', 'utf8'); assert.match(s, /WHOLE_INSTALL_MIGRATION_LINEAGE/); assert.match(s, /WHOLE_INSTALL_BUSINESS_TABLE_NOT_EMPTY/); const { WHOLE_CATALOG_QUERY } = await import('../scripts/release/unified-install/whole-catalog-gate.mjs'); assert.doesNotMatch(WHOLE_CATALOG_QUERY, /FROM naijue_erp\.schema_migration/); });
test('explicit local new-empty target binds name and OID without changing synthetic default', async () => { const x = await renderFresh27SqlBundle(process.cwd(), { database_name: 'naijue_local', database_oid: '12345' }); assert.match(x.sql, /current_database\(\)<>'naijue_local'/); assert.match(x.sql, /oid::text<>'12345'/); assert.ok(x.sql.includes("nspname='naijue_erp'")); await assert.rejects(renderFresh27SqlBundle(process.cwd(), { database_name: 'postgres', database_oid: '123' })); await assert.rejects(renderFresh27SqlBundle(process.cwd(), { database_name: "bad';", database_oid: '123' })); });
test('application login receives only explicit runtime SET capability, separate from import controller', async () => { const { readFile } = await import('node:fs/promises'); const s = await readFile('scripts/release/unified-install/render-whole-package-local.mjs', 'utf8'); assert.match(s, /whole.install_runtime_login/); assert.match(s, /GRANT erp_unified27_runtime_2393dbc6db9581c2 TO %I WITH INHERIT FALSE, SET TRUE/); assert.match(s, /ORDINARY_SEPARATE_RUNTIME_LOGIN_REQUIRED/); assert.match(s, /pg_has_role\(app.oid,reachable.oid,'MEMBER'\)/); });
test('runtime login cannot retain direct or PUBLIC-effective ERP data privileges before SET ROLE', async () => { const { readFile } = await import('node:fs/promises'); const s = await readFile('scripts/release/unified-install/render-whole-package-local.mjs', 'utf8'); for (const pattern of [/has_table_privilege\(app.oid,c.oid/, /has_any_column_privilege\(app.oid,c.oid/, /has_sequence_privilege\(app.oid,c.oid/])
    assert.match(s, pattern); const { WHOLE_CATALOG_QUERY } = await import('../scripts/release/unified-install/whole-catalog-gate.mjs'); assert.match(WHOLE_CATALOG_QUERY, /UNION ALL SELECT \* FROM application/); assert.match(WHOLE_CATALOG_QUERY, /'runtime_login'/); });
test('PG17 MAINTAIN is rejected along with all other table rights on capability and application principals', async () => { const { readFile } = await import('node:fs/promises'); for (const p of ['scripts/release/unified-install/render-whole-package-local.mjs', 'scripts/release/unified-install/whole-catalog-gate.mjs', 'adapters/postgres/patches/0027_standard_import_whole_package_access_v2.sql', 'adapters/postgres/patches/0027_standard_import_whole_package_preflight_v2.sql']) {
    const s = await readFile(p, 'utf8');
    assert.match(s, /SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER,MAINTAIN/, p);
    assert.doesNotMatch(s, /REFERENCES,TRIGGER'/, p);
} });
test('whole-only installation revokes legacy direct entries while retaining owner-internal kernels and original installer', async () => {
    const { readFile } = await import('node:fs/promises');
    const s = await readFile('adapters/postgres/patches/0027_standard_import_whole_package_access_v2.sql', 'utf8');
    for (const name of ['standard_initialize_current_admin', 'standard_import_master_chunk', 'standard_import_baseline_keys', 'standard_import_document_chunk', 'standard_publish_import', 'standard_import_status', 'standard_import_inspect_target', 'standard_import_verify'])
        assert.ok(s.includes(`REVOKE EXECUTE ON FUNCTION naijue_erp.${name}(jsonb,text)`), name);
    const legacy = await readFile('adapters/postgres/patches/0027_standard_import_initialization.sql', 'utf8');
    assert.match(legacy, /GRANT EXECUTE ON FUNCTION naijue_erp.standard_initialize_current_admin/);
    const kernel = await readFile('adapters/postgres/patches/0027_standard_import_whole_package_v2.sql', 'utf8');
    assert.match(kernel, /SECURITY DEFINER/);
    assert.match(kernel, /standard_whole_package_command_v2/);
    const { WHOLE_CATALOG_QUERY } = await import('../scripts/release/unified-install/whole-catalog-gate.mjs');
    assert.match(WHOLE_CATALOG_QUERY, /standard_initialize_current_admin\(jsonb,text\)/);
    assert.match(WHOLE_CATALOG_QUERY, /has_function_privilege\(r.oid/);
});

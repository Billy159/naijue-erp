/** Invoked against the isolated ephemeral database by verify:postgres, never a production database. */
import assert from 'node:assert/strict';
import type { Pool } from 'pg';
import { PostgresAuthenticationStore } from '../adapters/postgres/src/auth-store.ts';
import { createAuthenticationService } from '../packages/authentication/src/service.ts';
import { createSourceAuthenticationPolicy } from '../packages/authentication/src/source-policy.ts';

export async function verifyPasswordChangePostgres(pool: Pool, migration: string) {
  const staffId = '00000000-0000-4000-8000-000000000038', accountId = '00000000-0000-4000-8000-000000000039';
  const adminStaffId = '00000000-0000-4000-8000-00000000003a', adminAccountId = '00000000-0000-4000-8000-00000000003b';
  const oldHash = `naijue:scrypt:1:32768:8:1:${'1'.repeat(32)}:${'2'.repeat(128)}`;
  const newHash = `naijue:scrypt:1:32768:8:1:${'3'.repeat(32)}:${'4'.repeat(128)}`;
  const client = await pool.connect();
  try {
    // Seed synthetic identities without manufacturing import/audit records. Restore all triggers before exercising writes.
    await client.query('BEGIN; SET LOCAL session_replication_role = replica');
    await client.query("INSERT INTO naijue_erp.staff(id,name,role,roles,employment_status,version) VALUES($1,'SYNTHETIC','WAREHOUSE',ARRAY['WAREHOUSE'],'在职',1),($2,'SYNTHETIC-ADMIN','ADMIN',ARRAY['ADMIN'],'在职',1)", [staffId, adminStaffId]);
    await client.query("INSERT INTO naijue_erp.user_account(id,staff_id,login_name,password_hash,login_password,login_enabled,must_change_password,auth_version,version,created_at,updated_at) VALUES($1,$2,'SYNTHETIC-PASSWORD-38',$3,'12345678',true,false,1,1,now(),now()),($4,$5,'SYNTHETIC-ADMIN-38',$3,'12345678',true,true,1,1,now(),now())", [accountId, staffId, oldHash, adminAccountId, adminStaffId]);
    await client.query('COMMIT');
    await client.query(migration); await client.query(migration);
    assert.equal((await client.query('SELECT must_change_password FROM naijue_erp.user_account WHERE id=$1', [accountId])).rows[0].must_change_password, true);
    assert.equal((await client.query('SELECT must_change_password FROM naijue_erp.user_account WHERE id=$1', [adminAccountId])).rows[0].must_change_password, false);
    for (const signature of ['maintenance_staff_accounts(uuid)', 'guard_maintenance_account_event()', 'validate_maintenance_root_commit()', 'standard_admin_provision_only_v1(jsonb,text)', 'standard_admin_provision_proof_v1(uuid,text,jsonb,boolean)']) {
      const definition = (await client.query('SELECT pg_get_functiondef($1::regprocedure) AS definition', [`naijue_erp.${signature}`])).rows[0].definition;
      assert.match(definition, /'must_change_password'/);
      assert.doesNotMatch(definition, /'must_change_password','must_change_password'/);
    }
  } finally { client.release(); }
  const store = new PostgresAuthenticationStore(pool);
  const service = createAuthenticationService({store, now: () => new Date().toISOString(), policy: createSourceAuthenticationPolicy(3600),
    passwords: {async hash() {return newHash;}, async verify(password, hash) {return password === '12345678' && hash === oldHash || password === 'synthetic-new-password' && hash === newHash;}}});
  const first = await service.login('SYNTHETIC-PASSWORD-38', '12345678');
  const second = await service.login('SYNTHETIC-PASSWORD-38', '12345678');
  assert.equal(first.principal.mustChangePassword, true);
  const renewed = await service.changeOwnPassword(first.token, undefined, 'synthetic-new-password');
  assert.ok(renewed); assert.equal(renewed.principal.authVersion, 2); assert.equal(renewed.principal.mustChangePassword, undefined);
  assert.equal(await service.resolve(first.token), null); assert.equal(await service.resolve(second.token), null);
  assert.deepEqual(await service.resolve(renewed.token), renewed.principal);
  const row = (await pool.query('SELECT login_password,must_change_password,password_hash,auth_version FROM naijue_erp.user_account WHERE id=$1', [accountId])).rows[0];
  assert.deepEqual(row, {login_password: 'synthetic-new-password', must_change_password: false, password_hash: newHash, auth_version: 2});
  const c = await pool.connect(); try {await c.query(migration);} finally {c.release();}
  assert.equal((await service.resolve(renewed.token))?.mustChangePassword, undefined);
}

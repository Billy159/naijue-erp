import { lstat, readFile, realpath, stat } from 'node:fs/promises';
import { networkInterfaces } from 'node:os';
import type { BoundedPostgresPool } from '../../../adapters/postgres/src/bounded-pool.ts';
import type { VerifiedIsolatedCapacityTarget } from './capacity-runtime-probe.ts';

export const root645Database = 'erp_fresh35_20261110_r3';
export const root645Login = 'erp35_runtime_20261110_r3';
const data = '/run/root645-acceptance/pgdata';
const systemIdentifier = '7706545564479176741';
const role = 'erp_unified27_runtime_2393dbc6db9581c2';
const databaseOid = '16393';

export interface Root645DocumentWorkCopy {
  readonly device: bigint;
  readonly inode: bigint;
  readonly port: number;
}

function requireWorkCopy(value: unknown): asserts value {
  if (!value) throw new Error('ROOT645_ACCEPTANCE_WORK_COPY_REQUIRED');
}

export function isRoot645WorkCopy(device: bigint, inode: bigint): boolean {
  return device === 66304n && inode === 14575512n;
}

export function isRoot645Loopback(interfaces: readonly string[]): boolean {
  return interfaces.length === 1 && interfaces[0] === 'lo';
}

export async function requireRoot645Postmaster(port: number, documents?: Root645DocumentWorkCopy): Promise<string> {
  requireWorkCopy(documents === undefined || port === documents.port);
  requireWorkCopy(process.platform === 'linux' && process.getuid?.() === 61035 && process.geteuid?.() === 61035
    && !Object.keys(process.env).some(name => name.startsWith('NAIJUE_')));
  const devices = (await readFile('/proc/net/dev', 'utf8')).split('\n').slice(2)
    .filter(line => line.includes(':')).map(line => line.split(':', 1)[0]!.trim());
  const interfaces = Object.entries(networkInterfaces());
  requireWorkCopy(isRoot645Loopback(devices) && isRoot645Loopback(interfaces.map(([name]) => name))
    && interfaces.every(([, entries]) => entries?.every(entry => entry.internal)));
  const info = await lstat(data, { bigint: true });
  const expectedVolume = documents === undefined ? isRoot645WorkCopy(info.dev, info.ino)
    : !isRoot645WorkCopy(info.dev, info.ino) && info.dev === documents.device && info.ino === documents.inode;
  requireWorkCopy(info.isDirectory() && expectedVolume
    && info.uid === 61035n && info.gid === 61035n && (info.mode & 0o777n) === 0o700n
    && await realpath(data) === data);
  const control = await readFile(data + '/global/pg_control');
  requireWorkCopy(control.byteLength === 8192 && control.readBigUInt64LE().toString() === systemIdentifier);
  const pidfile = data + '/postmaster.pid';
  const raw = await readFile(pidfile, 'utf8');
  const [pid, directory, started, actualPort, , , , state] = raw.split('\n');
  requireWorkCopy(pid && /^[1-9]\d{0,7}$/.test(pid) && directory === data
    && started && /^[1-9]\d{8,11}$/.test(started) && actualPort === String(port) && state?.trim() === 'ready');
  const running = await stat('/proc/' + pid + '/cwd', { bigint: true });
  requireWorkCopy(running.dev === info.dev && running.ino === info.ino && raw === await readFile(pidfile, 'utf8'));
  return started;
}

export async function verifyRoot645Database(pool: BoundedPostgresPool, port: number,
  documents?: Root645DocumentWorkCopy): Promise<VerifiedIsolatedCapacityTarget> {
  const started = await requireRoot645Postmaster(port, documents);
  const client = await pool.connect();
  let began = false;
  try {
    await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
    began = true;
    const { rows } = await client.query(`SELECT pg_postmaster_start_time()::text AS postmaster_start, current_database()= $1
      AND current_user=$2 AND session_user=$2 AND inet_server_port()=$3
      AND host(inet_server_addr())='127.0.0.1' AND host(inet_client_addr())='127.0.0.1'
      AND (SELECT oid::text FROM pg_catalog.pg_database WHERE datname=current_database())=$4
      AND (pg_catalog.pg_control_system()).system_identifier::text=$5
      AND floor(extract(epoch FROM pg_postmaster_start_time()))::text=$6
      AND current_setting('server_version_num')='170011' AND NOT pg_is_in_recovery()
      AND current_setting('row_security')='on' AND current_setting('session_replication_role')='origin'
      AND NOT r.rolsuper AND NOT r.rolinherit AND NOT r.rolbypassrls AND NOT r.rolreplication
      AND NOT r.rolcreatedb AND NOT r.rolcreaterole AND r.rolcanlogin
      AND (SELECT count(*)=1 AND bool_and(parent.rolname=$7 AND m.set_option
         AND NOT m.admin_option AND NOT m.inherit_option)
        FROM pg_catalog.pg_auth_members m JOIN pg_catalog.pg_roles parent ON parent.oid=m.roleid
        WHERE m.member=r.oid) AS bound
      FROM pg_catalog.pg_roles r WHERE r.rolname=session_user`,
    [root645Database,root645Login,port,databaseOid,systemIdentifier,started,role]);
    const identity = rows[0];
    requireWorkCopy(rows.length === 1 && identity?.bound === true && typeof identity.postmaster_start === 'string'
      && identity.postmaster_start.length > 0);
    await client.query('SET LOCAL ROLE ' + role);
    const check = await client.query(`SELECT current_user=$1
      AND current_setting('transaction_read_only')='on'
      AND row_security_active('naijue_erp.sales_header'::regclass)
      AND row_security_active('naijue_erp.transfer_header'::regclass)
      AND row_security_active('naijue_erp.inventory_balance'::regclass) AS restricted`,[role]);
    requireWorkCopy(check.rows.length === 1 && check.rows[0]?.restricted === true
      && started === await requireRoot645Postmaster(port, documents));
    return Object.freeze({
      pool, target: Object.freeze({ host: '127.0.0.1', port, database: root645Database, role: root645Login,
        databaseOid, postmasterStart: identity.postmaster_start }),
      async assertCurrent() {
        requireWorkCopy(await requireRoot645Postmaster(port, documents) === started);
      },
    });
  } finally {
    try { if (began) await client.query('ROLLBACK'); }
    finally { client.release(true); }
  }
}

const queries = new Set([
  '/api/inventory/query', '/api/inventory/candidates/query', '/api/inventory/ledger/query',
  '/api/sales/query', '/api/sales/detail/query', '/api/sales/references/query',
  '/api/transfers/query', '/api/transfers/detail/query', '/api/transfers/warehouses/query',
  '/api/current-form/saved-edit-sku-batch-v2/query',
  '/api/product-management/query', '/api/product-management/candidates/query',
  '/api/products/basics/query', '/api/products/images/query', '/api/products/image/query',
  '/api/products/specifications/query', '/api/products/prices/query', '/api/products/barcodes/query',
  '/api/products/stock/query', '/api/products/stock-overview/query',
  '/api/catalogue-settings-read/categories/query', '/api/catalogue-settings-read/colors/query',
  '/api/catalogue-settings-read/fits/query',
  '/api/dictionary-read/size-groups/query', '/api/dictionary-read/seasons/query',
  '/api/dictionary-read/barcode-schemes/query', '/api/dictionary-read/barcode-scheme/query',
]);

export function permitsRoot645Api(method: string | undefined, url: string): boolean {
  if (method === 'GET') return url === '/api/auth/session';
  return method === 'POST' && (url === '/api/auth/login' || url === '/api/auth/logout' || queries.has(url));
}

const documentQueries = new Set([
  '/api/sales/totals/query', '/api/sales/history/query', '/api/transfers/history/query',
  '/api/current-form/sales-references/query', '/api/current-form/transfer-warehouses/query',
  '/api/current-form/products/query', '/api/current-form/product-skus/query',
  '/api/current-form/sku-batch/query', '/api/current-form/barcode/query',
]);

export function permitsRoot645DocumentApi(method: string | undefined, url: string): boolean {
  if (permitsRoot645Api(method, url)) return true;
  if (method === 'POST') return documentQueries.has(url)
    || /^\/api\/(?:sales|transfers)\/(?:commands|prepare-create|prepare-existing)$/.test(url);
  // Receipts have one URL-encoded path segment. The command plugin validates its decoded key and owner.
  return method === 'GET' && /^\/api\/(?:sales|transfers)\/receipts\/(?:[A-Za-z0-9._:-]|%3[Aa]){1,200}$/.test(url);
}

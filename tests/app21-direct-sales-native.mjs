import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { PostgresOrdinaryDocumentListReader as Reader } from '../adapters/postgres/src/ordinary-document-list-reader.ts';
const pg=await import(process.env.APP21_PG_DRIVER), {Client}=pg.default??pg;
const port=Number(process.env.APP21_PG_PORT);
assert.ok(Number.isInteger(port)&&port>=54000&&port<=58999);
const db=new Client({host:'127.0.0.1',port,user:'app21_sales_synth',
 password:readFileSync(process.env.APP21_PG_PASS_FILE,'utf8').trim(),database:'app21_synthetic_sales',
 statement_timeout:2000,query_timeout:2500,connectionTimeoutMillis:1500});
const id=n=>'00000000-0000-0000-0000-'+String(n).padStart(12,'0');
await db.connect();
try {
 assert.deepEqual((await db.query("SELECT current_database() AS db,current_setting('cluster_name') AS tag,current_setting('server_version_num') AS version,to_regnamespace('naijue_erp') AS schema")).rows,
   [{db:'app21_synthetic_sales',tag:'app21_sales_synth',version:'170011',schema:null}]);
 await db.query(`
CREATE ROLE sales_fixture_read NOLOGIN;
GRANT sales_fixture_read TO CURRENT_USER;
CREATE SCHEMA naijue_erp;
SET search_path=naijue_erp,public;
CREATE FUNCTION i(i int) RETURNS uuid LANGUAGE sql IMMUTABLE AS 'SELECT (''00000000-0000-0000-0000-''||lpad(i::text,12,''0''))::uuid';
CREATE FUNCTION standard_business_ready() RETURNS boolean LANGUAGE sql STABLE AS 'SELECT true';
CREATE TABLE hall(id uuid PRIMARY KEY,name text,enabled boolean);
CREATE TABLE warehouse(id uuid PRIMARY KEY,hall_id uuid,name text);
CREATE TABLE customer(id uuid PRIMARY KEY,name text);
CREATE TABLE staff(id uuid PRIMARY KEY,name text,role text,employment_status text,hall_id uuid);
CREATE TABLE user_account(id uuid PRIMARY KEY,staff_id uuid,login_enabled boolean);
CREATE TABLE sales_header(id uuid PRIMARY KEY,stock_basis text,number text,business_type text,business_date date,hall_id uuid,warehouse_id uuid,customer_id uuid,salesperson_id uuid,status text,version integer,responsible_staff_id uuid,created_by_staff_id uuid,gross_amount numeric,order_discount numeric,net_due numeric,created_at timestamptz,updated_at timestamptz,published boolean);
CREATE TABLE sales_line(id uuid PRIMARY KEY,sales_id uuid,is_current boolean,line_no integer,quantity numeric,is_gift boolean,sku_id uuid,product_code_snapshot text,product_name_snapshot text);
CREATE TABLE sku(id uuid PRIMARY KEY,product_id uuid);
CREATE TABLE product(id uuid PRIMARY KEY,category_id uuid);
CREATE TABLE product_category(id uuid PRIMARY KEY,name text);
ALTER TABLE sales_header ENABLE ROW LEVEL SECURITY;
CREATE POLICY fixture_published_only ON sales_header FOR SELECT TO sales_fixture_read USING(published);
GRANT USAGE ON SCHEMA naijue_erp TO sales_fixture_read;
GRANT SELECT ON ALL TABLES IN SCHEMA naijue_erp TO sales_fixture_read;
INSERT INTO hall VALUES(i(1),'单据厅',true),(i(2),'仓所属厅',true);
INSERT INTO warehouse VALUES(i(101),i(2),'保存仓');
INSERT INTO customer VALUES(i(111),'合成客户');
INSERT INTO staff VALUES(i(21),'admin','ADMIN','在职',null),(i(22),'seller','SALESPERSON','在职',i(1));
INSERT INTO user_account VALUES(i(11),i(21),true),(i(12),i(22),true);
INSERT INTO sales_header VALUES
 (i(201),'CUTOFF_HISTORY','STORED','SALE','2026-01-02',i(1),i(101),i(111),null,'DRAFT',1,null,null,2,0,2,'2026-01-02Z',null,true),
 (i(202),'CUTOFF_HISTORY','NULL','SALE','2026-01-02',null,i(101),i(111),null,'DRAFT',1,null,null,2,0,2,'2026-01-02Z',null,true),
 (i(203),'RUNTIME_LEDGER','OTHER','SALE','2026-01-02',i(2),i(101),i(111),null,'DRAFT',1,null,null,2,0,2,null,null,true),
 (i(204),'CUTOFF_HISTORY','UNPUBLISHED','SALE','2026-01-02',i(1),i(101),i(111),null,'DRAFT',1,null,null,2,0,2,'2026-01-03Z',null,false);
INSERT INTO sales_line VALUES(i(301),i(201),true,1,9007199254740993,false,null,'P','fixture');
`);
 const calls=[];
 const client={query(sql,values=[]){calls.push(sql); return db.query(sql,values)},release(error){assert.equal(error,undefined)}};
 const reader=new Reader({async connect(){return client}},{profile:'source-confirmed-unified-native-v1',
  runtime27:{profile:'EXACT27',contract:'UNIFIED_ORDINARY_RUNTIME27_V1',async assertReady(actual,purpose){
   assert.equal(actual,client);assert.equal(purpose,'ORDINARY_DOCUMENT_READ');await actual.query('SET LOCAL ROLE sales_fixture_read');
  }}});
 const filter={startDate:null,endDate:null,statuses:[],businessTypes:[],hallIds:[],salespersonIds:[],customerIds:[],warehouseIds:[],number:null};
 async function list(role,page=1,where=filter){
  const admin=role==='ADMIN',hallId=admin?null:id(1);
  return reader.readSalesList({actor:{accountId:id(admin?11:12),hallId,role},scope:admin?{kind:'all'}:{kind:'restricted',clauses:[{hallId}]},
   parameters:{filter:where,page,pageSize:20},signal:new AbortController().signal});
 }
 const a=await list('ADMIN');
 assert.equal(a.exactTotal,3n);
 assert.deepEqual(a.items.map(r=>[r.number,r.hallId,r.hallName,r.warehouseId,r.warehouseName]),[
  ['STORED',id(1),'单据厅',id(101),'保存仓'],['NULL',null,null,id(101),'保存仓'],['OTHER',id(2),'仓所属厅',id(101),'保存仓']
 ]);
 assert.equal(a.items[0].quantity,9007199254740993n);
 assert.equal(a.items[0].categorySummary.basis,'UNKNOWN');
 assert.ok(a.items.every(r=>!Object.hasOwn(r,'historicalHallEvidence')&&!Object.hasOwn(r,'historicalHallDiffersFromCurrent')));
 assert.deepEqual((await list('SALESPERSON')).items.map(r=>r.number),['STORED']);
 assert.equal((await list('ADMIN',2)).exactTotal,3n);
 assert.deepEqual((await list('ADMIN',2)).items,[]);
 assert.deepEqual((await list('ADMIN',1,{...filter,hallIds:[id(2)],warehouseIds:[id(101)]})).items.map(r=>r.number),['OTHER']);
 assert.ok(calls.every(s=>!/audit_change|operation_receipt|historical_hall|hall_results/.test(s)));
 assert.equal(calls.filter(s=>s==='COMMIT').length,5);
 console.log(JSON.stringify({engine:'PostgreSQL 17.11',readerInvocations:5,readOnlyPolicy:'synthetic purpose-built RLS',admin:'3 exact rows, one null hall, one warehouse belongs to different hall',salesperson:'1 exact hall row',historicalTables:'not installed or accessed',driverQueryTimeoutMs:2500,statementTimeoutMs:2000}));
} finally {await db.end();}

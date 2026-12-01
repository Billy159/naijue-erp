import assert from 'node:assert/strict';
import test from 'node:test';
import Fastify from 'fastify';
import { PostgresCurrentFormReader } from '../../../adapters/postgres/src/current-form-reader.ts';
import { entityId } from '../../../packages/domain/src/values.ts';
import { DomainError } from '../../../packages/domain/src/errors.ts';
import { createCurrentFormHttpPlugin } from './current-form-http.ts';
import { createCurrentFormHttpReader } from '../../web/src/current-form/http-reader.ts';

const principal = entityId('account','00000000-0000-4000-8000-000000000001');
const self = entityId('staff','00000000-0000-4000-8000-000000000002');
const other = entityId('staff','00000000-0000-4000-8000-000000000003');
const actor = { accountId: principal, hallId: null };
const body = {kind:'salesperson',hallId:null,search:'',page:1,pageSize:20} as const;
const url = '/current-form/sales-references/query';
const headers = {'content-type':'application/json','x-naijue-current-form-salesperson':'self-v1'};
const report = (rows: Record<string,unknown>[]) => ({rows,rowCount:rows.length});
const row = (id: typeof self = self) => ({id,name:'同名员工',code:null,hall_id:null,hall_name:null,payment_method_id:null,payment_method_name:null});

test('self salesperson HTTP uses one eligible staff lookup, not an empty directory search', async t => {
 const app=Fastify();t.after(()=>app.close());
 const seen:{sql:string;values:readonly unknown[]}[]=[];
 let eligible=true,enabled=true,allowed=true,forged=false,auth=true,checked=0;
 const repo=new PostgresCurrentFormReader({async connect(){return {
  async query(sql:string,values:readonly unknown[] = []){
   seen.push({sql,values});
   if(sql.includes('current-form:identity'))return report([{account_id:principal,staff_id:self,login_enabled:true,role:'ADMIN',employment_status:enabled?'在职':'离职',hall_id:null,native_hall_id:null,hall_enabled:null}]);
   if(sql.includes('current-form:self-salesperson'))return report(eligible?[row(forged?other:self)]:[]);
   if(sql.includes('current-form:count'))return report([{total:'2'}]);
   if(sql.includes('current-form:page'))return report([row(),row(other)]);
   return report([]);
  },release(){}
 };}},{async authorize(context,intent){
  checked++;assert.equal(context.identity.staffId,self);assert.deepEqual(intent,{kind:'sales-references',parameters:body});
  if(!allowed)throw new DomainError('FORBIDDEN','synthetic denied');
  return {kind:'all'};
 }});
 app.register(createCurrentFormHttpPlugin({reader:repo,authenticate:async()=>auth?actor:null}));
 const client=createCurrentFormHttpReader({origin:'https://synthetic.invalid',basePath:'',fetch:async (input,init)=>{
  const h: Record<string,string> = {}; new Headers(init.headers).forEach((value,key)=>{h[key]=value;});
  assert.equal(new URL(input).pathname,url);
  assert.deepEqual(JSON.parse(String(init.body)),body);
  assert.equal(h['x-naijue-current-form-salesperson'],'self-v1');
  const r=await app.inject({method:'POST',url,headers:h,payload:String(init.body)});
  return new Response(r.body,{status:r.statusCode,headers:{'content-type':'application/json'}});
 }});
 const signal=new AbortController().signal;
 assert.equal((await client.readAuthenticatedSalesperson(signal))?.id,self);
 assert.equal(checked,1);
 const reads=seen.filter(entry=>entry.sql.includes('current-form:'));
 assert.equal(reads.length,2);
 assert.match(reads[1]!.sql,/r\.id = \$1::uuid AND r\.employment_status = '在职'/);
 assert.deepEqual(reads[1]!.values,[self]);
 assert.ok(!seen.some(entry=>entry.sql.includes('current-form:count')||entry.sql.includes('current-form:page')));
 eligible=false;
 assert.equal(await client.readAuthenticatedSalesperson(signal),null,'no eligible self leaves default unset');
 eligible=true;forged=true;
 await assert.rejects(client.readAuthenticatedSalesperson(signal),{code:'INTERNAL_ERROR'});
 forged=false;
 let before=seen.filter(entry=>entry.sql.includes('current-form:self-salesperson')).length;
 allowed=false;
 await assert.rejects(client.readAuthenticatedSalesperson(signal),{code:'FORBIDDEN'});
 allowed=true;enabled=false;
 await assert.rejects(client.readAuthenticatedSalesperson(signal),{code:'FORBIDDEN'});
 enabled=true;auth=false;
 await assert.rejects(client.readAuthenticatedSalesperson(signal),{code:'UNAUTHENTICATED'});
 auth=true;
 assert.equal(seen.filter(entry=>entry.sql.includes('current-form:self-salesperson')).length,before);
 for(const invalid of [{...body, staffId:other},{...body,page:2},{...body,search:'other'},{...body,kind:'hall'},{...body,hallId:other}]){
  assert.equal((await app.inject({method:'POST',url,headers,payload:invalid})).statusCode,400);
 }
 assert.equal(seen.filter(entry=>entry.sql.includes('current-form:self-salesperson')).length,before);
 const manual=await app.inject({method:'POST',url,headers:{'content-type':'application/json'},payload:body});
 assert.equal(manual.statusCode,200);
 assert.equal(manual.json().exactTotal,'2');
 assert.deepEqual(manual.json().items.map((item:{id:string})=>item.id),[self,other]);
});

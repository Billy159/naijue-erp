import assert from 'node:assert/strict';
import test from 'node:test';
import {PostgresSalesQueryReader} from '../adapters/postgres/src/sales-query-reader.ts';
import {PostgresTransferQueryReader} from '../adapters/postgres/src/transfer-query-reader.ts';
const id=(n:number)=>'00000000-0000-0000-0000-'+String(n).padStart(12,'0');
const actor={accountId:id(1),hallId:id(2),role:'SALESPERSON' as const};
const row=(n:number)=>({id:id(n),operation_id:id(301+n),actor_account_id:id(1),action:'SAVE',occurred_at:'2026-10-30T12:30:40.000000Z',old_version:null,new_version:1});
for(const kind of ['sales','transfer'] as const){
 function fixture(exactTotal:string,rows:Record<string,unknown>[],hidden=false){
  const sql:string[]=[]; const args:unknown[][]=[];
  const client={async query(text:string,values:unknown[]=[]){
   sql.push(text);args.push([...values]); let result:Record<string,unknown>[]=[];
   if(text.includes('read-authorization:identity'))result=[{account_id:id(1),staff_id:id(5),login_enabled:true,role:'SALESPERSON',employment_status:'在职',hall_id:id(2),native_hall_id:id(2),hall_enabled:true}];
   else if(text.includes('ordinary-detail:ready'))result=[{business_ready:true}];
   else if(text.startsWith('SELECT h.id'))result=hidden?[]:[{id:id(9)}];
   else if(text.startsWith('SELECT COUNT'))result=[{exact_total:exactTotal}];
   else if(text.startsWith('SELECT a.id'))result=rows;
   else assert.match(text,/^(BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY|COMMIT|ROLLBACK)$/);
   return {rows:result,rowCount:result.length};
  },release(){}};
  const p={async connect(){return client}};
  const options={profile:'source-confirmed-unified-native-v1' as const,runtime27:{profile:'EXACT27' as const,contract:'UNIFIED_ORDINARY_RUNTIME27_V1' as const,async assertReady(c:object,op:string){assert.equal(c,client);assert.equal(op,'ORDINARY_DOCUMENT_READ')}}};
  const signal=new AbortController().signal;
  const run=(page:number)=>kind==='sales'?new PostgresSalesQueryReader(p,options).readHistory({actor:actor as never,scope:{kind:'restricted',clauses:[{hallId:id(2) as never}]},signal,parameters:{salesId:id(9) as never,page,pageSize:20}})
   :new PostgresTransferQueryReader(p,options).readHistory({actor:actor as never,scope:{kind:'restricted',clauses:[{fromHallId:id(2) as never},{toHallId:id(2) as never}]},signal,parameters:{transferId:id(9) as never,page,pageSize:20}});
  return {run,sql,args};
 }
 test(kind+' operation-history exact last page, authorized empty, and one snapshot/identical filters',async()=>{
   for(const [all,rows,page] of [['21',[row(21)],2],['21',[],3],['0',[],1],['9007199254740993',Array.from({length:20},(_,i)=>row(39-i)),2]] as const){
    const f=fixture(all,[...rows]);const data=await f.run(page);assert.equal(data.exactTotal,BigInt(all));assert.equal(data.items.length,rows.length);
    const count=f.sql.findIndex(s=>s.startsWith('SELECT COUNT'));const p=f.sql.findIndex(s=>s.startsWith('SELECT a.id'));
    assert.ok(f.sql[p]!.includes(f.sql[count]!.slice(f.sql[count]!.indexOf('FROM '))));
    assert.match(f.sql[count]!,/a.action IN \('SAVE','APPROVE','UNAPPROVE','VOID'\)/);
    assert.match(f.sql[count]!, kind==='sales'?/h\.hall_id=\$/ : /fw\.hall_id=\$|fw\.hall_id = \$/);
    assert.deepEqual(f.args[p]!.slice(0,-2),f.args[count]);assert.equal(f.sql.at(-1),'COMMIT');
   }
 });
 test(kind+' operation-history rejects synthetic count/page disagreement and duplicate/hidden identities',async()=>{
   for(const [all,rows,page] of [['21',[],2],['22',[row(21)],2],['20',[row(21)],2],['22',[row(21),row(21)],2]] as const){
    const f=fixture(all,[...rows]);await assert.rejects(f.run(page),{code:'INVALID_DATABASE_VALUE'});assert.equal(f.sql.at(-1),'ROLLBACK');
   }
   const hidden=fixture('0',[],true);await assert.rejects(hidden.run(1),{code:'DOCUMENT_NOT_FOUND'});
   assert.ok(!hidden.sql.some(s=>s.includes('audit_change')));
 });
}

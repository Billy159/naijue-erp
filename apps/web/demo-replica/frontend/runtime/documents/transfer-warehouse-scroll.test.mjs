import test from 'node:test';
import assert from 'node:assert/strict';
import {TransferProposalSession} from '../../../../src/current-form/transfer-proposal.ts';
import {ReadContext} from '../../../../src/loading/read-scope.ts';

const id=n=>`10000000-1000-4000-8000-${String(n).padStart(12,'0')}`;
const rows=Array.from({length:34},(_,i)=>({id:id(i+1),name:'Test warehouse '+(i+1),hallId:id(90),hallName:'Test',enabled:true,hallEnabled:true,hasNonzeroInventory:false}));
const result=(page,items,total)=>({page,pageSize:20,exactTotal:BigInt(total),items});
function make(readTransferWarehouses){
 const context=new ReadContext({accountId:id(99),sessionRevision:'test',permissionRevision:'test'});
 return new TransferProposalSession(context.createScope('qa-warehouse-picker'),{readTransferWarehouses});
}
test('warehouse scroll appends once, retains prior rows on failure, and retries the same page',async()=>{
 const reads=[];let fail=true;
 const model=make(async ({page})=>{
  reads.push(page);
  if(page===2&&fail){fail=false;throw Error('synthetic read failure');}
  return result(page,rows.slice((page-1)*20,page*20),rows.length);
 });
 await model.openPicker('FROM');
 await Promise.all([model.loadMoreWarehouses(),model.loadMoreWarehouses()]);
 assert.deepEqual(reads,[1,2]);assert.equal(model.getSnapshot().picker.phase,'error');
 assert.deepEqual(model.getSnapshot().picker.result.items,rows.slice(0,20));
 await model.retry();await model.loadMoreWarehouses();
 assert.deepEqual(reads,[1,2,2]);assert.deepEqual(model.getSnapshot().picker.result.items,rows);
 assert.equal(await model.select(id(34)),true);
 await model.openPicker('TO');
 await model.loadMoreWarehouses();
 assert.equal(await model.select(id(34)),false,'same outbound and inbound remains invalid');
});
test('slow old page cannot replace new search or append after switching direction',async()=>{
 let finish;
 const model=make(({direction,page,search})=>{
  if(direction==='FROM'&&page===2)return new Promise(resolve=>{finish=()=>resolve(result(2,rows.slice(20),rows.length));});
  if(search)return Promise.resolve(result(1,[rows[30]],1));
  return Promise.resolve(result(1,rows.slice(0,20),rows.length));
 });
 await model.openPicker('FROM');const pending=model.loadMoreWarehouses();
 await model.search('31');finish();await pending;
 assert.deepEqual(model.getSnapshot().picker.result.items,[rows[30]]);
 await model.openPicker('FROM');const switched=model.loadMoreWarehouses();
 await model.openPicker('TO');finish();await switched;
 assert.equal(model.getSnapshot().picker.kind,'TO');
 assert.deepEqual(model.getSnapshot().picker.result.items,rows.slice(0,20));
});

import test from 'node:test';
import assert from 'node:assert/strict';
import { createStandardCatalogue27TransactionProof } from '../adapters/postgres/src/standard-catalogue-completeness27.ts';
import { entityId } from '../packages/domain/src/values.ts';
const product = entityId('product','00000000-0000-4000-8000-000000000001');
const sku = entityId('sku','00000000-0000-4000-8000-000000000002');
function make(bad=false, onLocked?: (observe:(visible:boolean)=>void)=>void) {
 let active=true; const seen:string[]=[];
 const client={async query(sql:string) { seen.push(sql); if(/import_record|import_source_row|audit_change|operation_receipt/.test(sql)) throw Error('OFFLINE_SOURCE_NOT_AVAILABLE');
  if(sql.includes('business-catalogue27:append-baseline'))return {rows:[{id:product,version:1}],rowCount:1};
  if(sql.includes('business-catalogue27:products'))return {rows:[{product_id:product}],rowCount:1};
  if(sql.includes('business-catalogue27:skus'))return {rows:bad?[]:[{sku_id:sku,product_id:product}],rowCount:bad?0:1};
  throw Error('UNEXPECTED_SQL'); },release(){}};
 const pair=createStandardCatalogue27TransactionProof(client,{profile:'EXACT27',contract:'STANDARD_RUNTIME27_COMMAND_V1',async assertReady(c,p,observe){assert.equal(c,client);assert.equal(p,'CATALOGUE_READ');if(observe)onLocked?.(observe);}},()=>{assert.ok(active)});
 return {pair,seen,close(){active=false}};
}
test('ordinary published business SKU works when offline source tables are unavailable',async()=>{const f=make();await f.pair.assertExistingSkus([sku]);assert.ok(f.seen.every(s=>!/import_record|import_source_row|audit_change|operation_receipt/.test(s)))});
test('ordinary business catalogue rejects missing SKU/product relationship',async()=>{const f=make(true);await assert.rejects(f.pair.assertExistingSkus([sku]),{code:'NATIVE_CATALOGUE_FACTS_UNAVAILABLE'})});
test('ordinary business baseline prepares a bounded same-transaction document append without import evidence',async()=>{
 const f=make(); await f.pair.captureDocumentAppendBaseline([product]);
 await assert.rejects(f.pair.assertPendingCapacity({kind:'PRODUCT',action:'EDIT',targetId:product,oldVersion:2,newVersion:3,operationId:'00000000-0000-4000-8000-000000000005',beforeValues:{version:2,skus:[]},afterValues:{version:3,skus:[]}} as never));
});

test('locked catalogue rows still require current visibility at each original check',async()=>{
  let visible:boolean|undefined=true;
  let checks=0;
  const f=make(false,observe=>{checks++;if(visible!==undefined)observe(visible);});
  await f.pair.assertExistingSkus([sku]);
  await f.pair.assertExistingSkus([sku]);
  assert.equal(f.seen.length,2);
  assert.equal(checks,2);
  visible=false;
  await assert.rejects(f.pair.assertExistingSkus([sku]),{code:'NATIVE_CATALOGUE_FACTS_UNAVAILABLE',message:'Visible SKU and its actual product required'});
  await assert.rejects(f.pair.verifier.assertComplete({query:f.pair.query,productIds:[product]}),{code:'NATIVE_CATALOGUE_FACTS_UNAVAILABLE',message:'Visible retained product required'});
  visible=undefined;
  await f.pair.assertExistingSkus([sku]);
  assert.equal(f.seen.length,4);
  visible=true;
  await f.pair.captureDocumentAppendBaseline([product]);
  const before=f.seen.length;
  await f.pair.assertExistingSkus([sku]);
  assert.equal(f.seen.length,before+2);
  f.close();
  await assert.rejects(f.pair.assertExistingSkus([sku]));
});

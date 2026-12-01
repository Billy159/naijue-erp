import test from 'node:test';
import assert from 'node:assert/strict';
import Fastify from 'fastify';
import { createCurrentFormHttpPlugin } from './current-form-http.ts';
import { createCurrentFormHttpReader } from '../../web/src/current-form/http-reader.ts';
import { entityId } from '../../../packages/domain/src/values.ts';
import type { CurrentFormReader, CurrentFormSku } from '../../../packages/application/src/current-form-ports.ts';

const uid = (n:number) => '00000000-0000-4000-8000-'+String(n).padStart(12,'0');
const actor = { accountId:entityId('account',uid(1)),hallId:null };
const row:CurrentFormSku = {id:entityId('sku',uid(2)),skuCode:'SYN',productId:entityId('product',uid(3)),productCode:'P',productName:'Synthetic',
 colorId:entityId('color',uid(4)),colorName:'Blue',fitId:entityId('fit',uid(5)),fitName:'Renamed fit',
 sizeId:entityId('size',uid(6)),sizeName:'S',sizeGroupId:entityId('sizeGroup',uid(7)),barcodeAvailability:'UNAVAILABLE'};
const query = {context:{kind:'TRANSFER' as const},productId:row.productId,page:1,pageSize:20 as const};
const path='/current-form/product-skus/query';
test('fit marker is opt-in response metadata on the unchanged authenticated SKU payload',async t=>{
 const app=Fastify();t.after(()=>app.close());let loggedIn=true;const requested:boolean[]=[];
 const unexpected=async()=>assert.fail('unexpected endpoint');
 const adapter:CurrentFormReader={readSalesReferences:unexpected,readTransferWarehouses:unexpected,readProducts:unexpected,readSkuBatch:unexpected,
  async readProductSkus(got,params,_signal,marked){assert.deepEqual(got,actor);assert.deepEqual(params,query);requested.push(marked===true);
   return {page:1,pageSize:20,exactTotal:1n,items:[marked?{...row,standardFit:true}:row]};}};
 app.register(createCurrentFormHttpPlugin({authenticate:async()=>loggedIn?actor:null,reader:adapter}));
 const post=(headers:Record<string,string>={})=>app.inject({method:'POST',url:path,payload:query,headers:{'content-type':'application/json',...headers}});
 const legacy=await post();const native=await post({'x-naijue-current-form-sku-fit':'canonical-v1'});
 assert.equal(legacy.statusCode,200);assert.equal(native.statusCode,200);
 assert.deepEqual(legacy.json(),native.json());assert.equal(legacy.headers['x-naijue-standard-fit-skus'],undefined);
 assert.equal(native.headers['x-naijue-standard-fit-skus'],row.id);
 const make=(marker?:string)=>createCurrentFormHttpReader({origin:'https://synthetic.invalid',basePath:'',async fetch(_url,options){
  const requestedHeaders:Record<string,string>={};new Headers(options.headers).forEach((value,key)=>{requestedHeaders[key]=value;});const reply=await post(requestedHeaders);
  const headers=new Headers({'content-type':'application/json'});
  if(marker)headers.set('x-naijue-standard-fit-skus',marker);
  return new Response(reply.body,{headers,status:reply.statusCode});
 }});
 assert.equal((await make(row.id).readProductSkus(query,new AbortController().signal)).items[0]?.standardFit,true);
 assert.equal((await make('-').readProductSkus(query,new AbortController().signal)).items[0]?.standardFit,false);
 for(const absent of [undefined,uid(9),row.id+','+row.id]){
  assert.equal((await make(absent).readProductSkus(query,new AbortController().signal)).items[0]?.standardFit,undefined);
 }
 loggedIn=false;assert.equal((await post({'x-naijue-current-form-sku-fit':'canonical-v1'})).statusCode,401);
 assert.deepEqual(requested,[false,true,true,true,true,true,true]);
});

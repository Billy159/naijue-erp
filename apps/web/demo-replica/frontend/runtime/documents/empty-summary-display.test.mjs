// Synthetic DOM correctness only; no database, listener, browser geometry or external reads.
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import test from 'node:test';
import { build } from 'esbuild';
import { JSDOM } from 'jsdom';

test('document lists and read-only price grids distinguish pending, missing, and known zero', async t => {
 const here=path.dirname(fileURLToPath(import.meta.url));
 const temp=await mkdtemp(path.resolve(here,'../../../../../../node_modules/.empty-summary-'));
 const dom=new JSDOM('<div id="root"></div>',{url:'https://synthetic-blank-display.invalid',pretendToBeVisual:true});
 const globals=new Map();
 const install=(key,value)=>{globals.set(key,Object.getOwnPropertyDescriptor(globalThis,key));Object.defineProperty(globalThis,key,{configurable:true,writable:true,value});};
 for(const key of ['window','document','HTMLElement','HTMLInputElement','HTMLIFrameElement','HTMLTextAreaElement','HTMLSelectElement','HTMLButtonElement','Node','Element','SVGElement','Event','MouseEvent','MutationObserver','ShadowRoot','getComputedStyle','requestAnimationFrame','cancelAnimationFrame','navigator'])install(key,dom.window[key]);
 for(const [key,value] of Object.entries({innerWidth:1200,innerHeight:800,pageXOffset:0,pageYOffset:0,IS_REACT_ACT_ENVIRONMENT:true,ResizeObserver:class{observe(){}unobserve(){}disconnect(){}}}))install(key,value);
 window.scrollTo=()=>{};
 window.ResizeObserver=globalThis.ResizeObserver;
 window.matchMedia=media=>({matches:false,media,addListener(){},removeListener(){},addEventListener(){},removeEventListener(){}});
 window.HTMLCanvasElement.prototype.getContext=()=>({measureText:text=>({width:String(text).length*7})});
 let cleanup;
 try {
  const output=path.join(temp,'entry.mjs');
  await build({stdin:{contents:`export {SalesList,newSalesListViewState} from './sales-list.tsx';
export {TransfersList,newTransferListViewState} from './transfers-list.tsx';
export {ProductDetail,priceFields} from '../products/detail.tsx';
export {View as NativePrices} from '../../../../src/products/product-page-prices.tsx';
export {ReadScope} from '../../../../src/loading/read-scope.ts';`,resolveDir:here,loader:'tsx'},outfile:output,bundle:true,platform:'node',format:'esm',jsx:'automatic',
   define:{setTimeout:'window.setTimeout',clearTimeout:'window.clearTimeout'},external:['react','react-dom','react-dom/*'],
   banner:{js:"import {createRequire} from 'node:module'; const require=createRequire(import.meta.url);"},
   plugins:[{name:'omit-test-css',setup(b){b.onResolve({filter:/\.css(?:\?inline)?$/},a=>({path:a.path,namespace:'omit-test-css'}));b.onLoad({filter:/.*/,namespace:'omit-test-css'},()=>({contents:'export default "";'}));}}]});
  const api=await import(pathToFileURL(output).href),{act,createElement:h}=await import('react'),{createRoot}=await import('react-dom/client');
  const host=document.getElementById('root'),id='10000000-0000-4000-8000-000000000001';
  const scope=()=>new api.ReadScope({accountId:id,sessionRevision:'synthetic',permissionRevision:'synthetic'},'empty-display',id,()=>{});
  const noAction=()=>assert.fail('no external or write action expected');
  const idle={phase:'idle',request:null,success:null,error:null};
  const store=initial=>{let value=initial;const listeners=new Set();return {getSnapshot:()=>value,subscribe(fn){listeners.add(fn);return()=>listeners.delete(fn);},cancel(){},set(next){value=next;for(const fn of listeners)fn();}};};
  const mount=async(C,props,s)=>{const root=createRoot(host);cleanup=async()=>{await act(async()=>root.unmount());s.dispose();cleanup=undefined;};await act(async()=>root.render(h(C,props)));};
  for(const kind of ['sales','transfer'])await t.test(kind+' list omits filter totals while keeping the document count',async()=>{
   const s=scope(),isSales=kind==='sales',view=isSales?api.newSalesListViewState():api.newTransferListViewState();
   const data={page:1,pageSize:20,exactTotal:'0',readRevision:'current',items:[]};
   const query=store({...idle,phase:'loading'});
   const refs={readWarehouses:noAction,readReferences:noAction};
   const props={session:{scope:s,list:isSales?{list:query}:query,references:refs,categoryDetails:store(idle)},view,references:refs,canCreate:false,open:noAction,create:noAction,denied:noAction,onAccessFailure:noAction};
   await mount(isSales?api.SalesList:api.TransfersList,props,s);
   const assertNoTotals=()=>{
    assert.equal(host.querySelector('[aria-label="'+(isSales?'销货单':'调拨单')+'筛选合计"]'),null);
    assert.doesNotMatch(host.textContent,/筛选(?:数量)?合计|合计尚未就绪/);
   };
   try{
    assertNoTotals();
    await act(async()=>query.set({...idle,phase:'success',success:{sequence:1,data:{...data,totals:{quantity:'316943',totalQuantity:'316943'}},parameters:{pageSize:20}}}));
    assertNoTotals();
    assert.match(host.querySelector('.tc-list-pagination').textContent,/共 0 张/);
   }finally{await cleanup();}
  });
  await t.test('sales product cells show only current category names, even when historical category quantity is unknown',async()=>{
   const {summary}=await import('../../../../src/sales/tests/fixtures.ts');
   const s=scope(),view=api.newSalesListViewState(),query=store({...idle,phase:'loading'}),refs={readReferences:noAction};
   const props={session:{scope:s,list:{list:query}},view,references:refs,canCreate:false,open:noAction,create:noAction,denied:noAction,onAccessFailure:noAction};
   const source=summary(),row={...source,documentId:source.id,effectiveVersion:source.version,dataset:'LIVE',batchId:null,
     quantity:null,incomingQuantity:null,outgoingQuantity:null,
     categorySummary:{basis:'UNKNOWN',metric:'QUANTITY',categoryCount:null,items:[],hasMore:false},currentCategoryNames:['西服','长裤']};
   await mount(api.SalesList,props,s);
   try {
    const renderRows=async(names,sequence)=>act(async()=>query.set({...idle,phase:'success',success:{sequence,data:{page:1,pageSize:20,exactTotal:'1',items:[{...row,currentCategoryNames:names}]},parameters:{pageSize:20}}}));
    await renderRows(['西服','长裤'],1);
    assert.deepEqual([...host.querySelectorAll('tbody .tc-product-tag')].map(tag=>tag.textContent),['西服','长裤']);
    assert.doesNotMatch(host.textContent,/历史未记录分类/);
    await renderRows([],2);
    assert.equal(host.querySelector('tbody .tc-product-tags').textContent,'—');
   }finally{await cleanup();}
  });
  for(const kind of ['replica','native'])await t.test(kind+' read-only prices show blank and preserve zero',async()=>{
   const s=scope(),prices=Object.fromEntries(api.priceFields.map(([key])=>[key,null]));
   prices.retail_price='0.00';prices.minimum_price='12.50';
   const props={scope:s,reader:{prices:{read:async()=>({productId:id,version:1,prices})}},product:{id,label:'合成款'},http:{},close:noAction,onAccessFailure:noAction,onOpenInventory:noAction};
   await mount(kind==='replica'?api.ProductDetail:api.NativePrices,props,s);
   try{
    if(kind==='replica'){
     const tab=[...host.querySelectorAll('[role=tab]')].find(el=>el.textContent==='价格');assert.ok(tab);
     await act(async()=>tab.click());
    }
    const grid=host.querySelector('.pc-price-table');assert.ok(grid);
    assert.deepEqual([...grid.querySelectorAll('tbody td')].map(td=>td.textContent),['','0.00','','','','','','','12.50']);
    assert.match(host.textContent,/空白表示未设置；0 表示价格为零/);
   }finally{await cleanup();}
  });
 }finally{
  if(cleanup)await cleanup();
  dom.window.close();
  for(const [key,desc] of globals)desc?Object.defineProperty(globalThis,key,desc):delete globalThis[key];
  await rm(temp,{recursive:true,force:true});
 }
});

import test from 'node:test';
import assert from 'node:assert/strict';
import {salesQuantitySummary,salesExchangeSummary,unchangedSalesCategorySummary} from './sales-detail-summary.ts';
test('sale units include gifts while incoming/outgoing exclude gifts; BigInt never rounds',()=>{
 const rows=[{quantity:'9007199254740993',isGift:false},{quantity:'-2',isGift:false},{quantity:'3',isGift:true},{quantity:'-1',isGift:true}];
 assert.deepEqual(salesQuantitySummary(rows),{quantity:'9007199254740993',giftQuantity:'2',incoming:'2',outgoing:'9007199254740993'});
 assert.equal(salesQuantitySummary(null),null);assert.equal(salesQuantitySummary([{quantity:'1.',isGift:false}]),null);
 assert.deepEqual(salesQuantitySummary([]),{quantity:'0',giftQuantity:'0',incoming:'0',outgoing:'0'});
});
test('return/exchange direction is net due, never settlement difference; unknown remains unknown',()=>{
 assert.equal(salesExchangeSummary('-23900'),'应退 ¥239.00');assert.equal(salesExchangeSummary('23900'),'应收 ¥239.00');assert.equal(salesExchangeSummary('0'),'差额 ¥0.00');
 assert.equal(salesExchangeSummary(undefined),'差额 —');assert.equal(salesExchangeSummary('invalid'),'差额 —');
});

test('draft category display uses actual product/category identity, not equal labels; unpriced is not zero quantity',async()=>{
 const {salesDraftCategories}=await import('./sales-detail-summary.ts');
 const rows=[{product:{id:'p1',category:{id:'c1',label:'同名'}},quantity:'2',isGift:false},{product:{id:'p2',category:{id:'c2',label:'同名'}},quantity:'3',isGift:false},{product:{id:'p1',category:{id:'c1',label:'同名'}},quantity:'9',isGift:true}];
 assert.deepEqual(salesDraftCategories(rows),{basis:'CURRENT',metric:'QUANTITY',categoryCount:'2',hasMore:false,items:[{categoryId:'c1',categoryName:'同名',value:'2'},{categoryId:'c2',categoryName:'同名',value:'3'}]});
 assert.equal(salesDraftCategories([{...rows[0],quantity:'1.'}]),undefined);
 assert.deepEqual(salesDraftCategories([{product:{id:'p3'},quantity:'1',isGift:false}]).items,[{categoryId:null,categoryName:null,value:'1'}]);
});
test('historical signed flow shows both directions even with unknown gifts and net-zero same SKU',async()=>{
 const {salesSignedFlowSummary}=await import('./sales-detail-summary.ts');assert.equal(typeof salesSignedFlowSummary,'function');
 assert.deepEqual(salesSignedFlowSummary([{quantity:'3',isGift:null},{quantity:'-3',isGift:null}]),{sold:'3',returned:'3',net:'0'});
});

test('only complete authoritative current categories survive unchanged edit rows',()=>{
 const product={id:'product'},sku={id:'sku',productId:product.id,colorId:'white',fitId:'a-fit',sizeId:'m'};
 const original={id:'row-1',skuId:sku.id,quantity:'2',isGift:false,isCurrent:true};
 const summary={basis:'CURRENT',metric:'QUANTITY',categoryCount:'1',hasMore:false,items:[{categoryId:'shirts',categoryName:'衬衫',value:'2'}]};
 const detail={stockBasis:'RUNTIME_LEDGER',document:{header:{businessType:'SALE'},lines:[original]},categorySummary:summary};
 const row={key:original.id,sourceLine:original,sku,product,quantity:'2',isGift:false,dealPrice:'1.00'};
 const blank={query:'',product:null,sku:null,color:null,fit:null,size:null,quantity:'1'};
 const base={draft:{businessType:'SALE',lines:[row],note:'',orderDiscount:'0.00'},entries:{OUT:[blank],IN:[]},lineEdit:null};
 const merge=(line,draft={})=>({...base,draft:{...base.draft,lines:line?[{...row,...line}]:[],...draft}});
 const current=(patch={})=>({...row,original:row,color:{id:sku.colorId},fit:{id:sku.fitId},size:{id:sku.sizeId},...patch});
 assert.equal(unchangedSalesCategorySummary(detail,base),summary);
 assert.equal(unchangedSalesCategorySummary(detail,merge({dealPrice:'8.00'},{note:'仅改备注',orderDiscount:'1.00',settlements:[{amount:'5.00'}]})),summary);
 assert.equal(unchangedSalesCategorySummary(detail,{...base,lineEdit:current({dealPrice:'10.00'})}),summary,'opening the same SKU or editing its price is not a spec change');
 assert.equal(unchangedSalesCategorySummary(detail,{...base,entries:{OUT:[{...blank,query:'searching'}]}}),summary,'a query without a selected product does not change category contributions');
 const unknown={...summary,items:[{categoryId:null,categoryName:null,value:'2'}]};
 assert.equal(unchangedSalesCategorySummary({...detail,categorySummary:unknown},base),unknown,'retain the server’s explicit unknown category');
 for(const state of [
  merge({quantity:'3'}),merge({quantity:'2.'}),merge({isGift:true}),merge({key:'other-row'}),
  merge({sku:{...sku,id:'changed-sku'}}),merge({sourceLine:{...original,skuId:'unrelated'}}),merge({sku:null}),merge(null),merge({}, {businessType:'RETURN'}),
  {...base,entries:{OUT:[{...blank,product}]}},
  {...base,lineEdit:current({sku:null})},
  {...base,lineEdit:current({sku:{...sku,id:'changed'}})},
  {...base,lineEdit:current({color:{id:'black'}})},
  {...base,lineEdit:current({quantity:'3'})},
  {...base,lineEdit:current({isGift:true})},
 ])assert.equal(unchangedSalesCategorySummary(detail,state),undefined,'do not copy an aggregate across a changed or incomplete contributing line');
 for(const unsafe of [
  undefined,{...detail,stockBasis:'CUTOFF_HISTORY'},
  {...detail,categorySummary:{...summary,basis:'UNKNOWN'}},
  {...detail,categorySummary:{...summary,hasMore:true}},
  {...detail,categorySummary:{...summary,categoryCount:null}},
  {...detail,categorySummary:{...summary,metric:'PRODUCT_COUNT'}},
  {...detail,document:{...detail.document,lines:[{...original,isCurrent:false}]}},
 ])assert.equal(unchangedSalesCategorySummary(unsafe,base),undefined,'only validated current complete detail');
});

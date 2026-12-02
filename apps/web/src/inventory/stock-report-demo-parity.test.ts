import assert from 'node:assert/strict';
import test from 'node:test';
import { inventorySourceRowVisible } from './display-projection.ts';
import { yintaiProductRows, yintaiInventoryHeader } from './yintai-workbook.ts';
import type { InventoryProduct, InventoryRow } from './contracts.ts';
const total=(knownQuantity:string,unknownCells=0)=>({knownQuantity,unknownCells,completeness:unknownCells?'incomplete' as const:'complete' as const});
const row=(id:string,cells:InventoryRow['cells'],quantity='0',unknown=0):InventoryRow=>({warehouse:{id,label:id},cells,total:total(quantity,unknown)});
const zero=row('金华',{s:{state:'known',quantity:'0',skuId:'123'}});
const offsetting=row('杭州',{s:{state:'known',quantity:'5',skuId:'123'},t:{state:'known',quantity:'-5',skuId:'234'}});
const unknown=row('绍兴',{s:{state:'unknown',skuId:'123'}},'0',1);
test('inventory report hides only known-zero rows; preserves net-zero movement and unknown',()=>{
 assert.equal(inventorySourceRowVisible(zero),false);assert.equal(inventorySourceRowVisible(offsetting),true);assert.equal(inventorySourceRowVisible(unknown),true);
});
test('Yintai template keeps columns, leading barcode zero, FIT identities, known sum and unknown',()=>{
 const p={code:'MS1',name:'衬衫',categoryLabel:'男装',sizes:[{id:'s',label:'170'},{id:'t',label:'175'}],colorFits:[
  {color:{label:'黑色'},rows:[zero,offsetting]},{color:{label:'黑色'},rows:[row('金华',{s:{state:'known',quantity:'2',skuId:'345'}},'2')]},
 ]} as unknown as InventoryProduct;
 const fields={systemCode:'0008',retailPrice:'299.00',barcodes:new Map([['123','0000123'],['234','0000234'],['345','0000345']])};
 assert.deepEqual(yintaiInventoryHeader,['默认条形码','款号','商品名称','系统货号','存货分类','零售价(主)','颜色','尺码','现存量(主)','主计量']);
 assert.deepEqual([...yintaiProductRows(p,fields)].map(r=>[r[0],r[3],r[8]]),[['0000123','0008','5'],['0000234','0008','-5'],['0000345','0008','2']]);
 const uncertain={...p,colorFits:[{...p.colorFits[0]!,rows:[zero,offsetting,unknown]}]};
 assert.equal([...yintaiProductRows(uncertain,fields)][0]?.[8],'未知');
});

test('Yintai XLSX keeps text identity and omits unproven quantities', async ()=>{
 const {createOriginalWorkbook}=await import('../../demo-replica/frontend/runtime/common/original-workbook.ts');
 const {createRequire}=await import('node:module'), JSZip=createRequire(import.meta.url)('jszip');
 const p={code:'MS1',name:'衬衫',categoryLabel:'男装',sizes:[{id:'s',label:'170'},{id:'t',label:'175'}],colorFits:[
  {color:{label:'黑色'},rows:[zero,offsetting,unknown]},{color:{label:'黑色'},rows:[row('金华',{s:{state:'known',quantity:'2',skuId:'345'}},'2')]},
 ]} as unknown as InventoryProduct;
 const fields={systemCode:'0008',retailPrice:null,barcodes:new Map([['123','0000123'],['234','0000234'],['345','0000345']])};
 const bytes=await createOriginalWorkbook([yintaiInventoryHeader,...yintaiProductRows(p,fields)],'银泰库存');
 const zip=await JSZip.loadAsync(bytes), sheet=await zip.file('xl/worksheets/sheet1.xml').async('string');
 assert.match(sheet, /r="A2"[^>]*t="inlineStr"[^>]*><is><t[^>]*>0000123</);
 assert.match(sheet, /r="I2"[^>]*><is><t[^>]*>未知</);
 assert.match(sheet, /r="I3"[^>]*><is><t[^>]*>-5</);
 assert.match(sheet, /r="F2"[^>]*><is><t[^>]*><\/t>/);
 assert.match(sheet, /r="A4"[^>]*><is><t[^>]*>0000345</);
});

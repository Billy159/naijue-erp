import assert from 'node:assert/strict';
import test from 'node:test';
import { inventorySourceRowVisible } from './display-projection.ts';
import { yintaiProductRows, yintaiInventoryHeader, yintaiInventoryWorkbookRows } from './yintai-workbook.ts';
import type { InventoryOutputReader, InventoryProduct, InventoryRow } from './contracts.ts';
const total=(knownQuantity:string,unknownCells=0)=>({knownQuantity,unknownCells,completeness:unknownCells?'incomplete' as const:'complete' as const});
const row=(id:string,cells:InventoryRow['cells'],quantity='0',unknown=0):InventoryRow=>({warehouse:{id,label:id},cells,total:total(quantity,unknown)});
const zero=row('金华',{s:{state:'known',quantity:'0',skuId:'123'}});
const offsetting=row('杭州',{s:{state:'known',quantity:'5',skuId:'123'},t:{state:'known',quantity:'-5',skuId:'234'}});
const unknown=row('绍兴',{s:{state:'unknown',skuId:'123'}},'0',1);
test('inventory report hides only known-zero rows; preserves net-zero movement and unknown',()=>{
 assert.equal(inventorySourceRowVisible(zero),false);assert.equal(inventorySourceRowVisible(offsetting),true);assert.equal(inventorySourceRowVisible(unknown),true);
});
test('Yintai template omits zero-stock rows, keeps leading barcode zero, FIT identities, non-zero sum and unknown',()=>{
 const p={code:'MS1',name:'衬衫',categoryLabel:'男装',sizes:[{id:'s',label:'170'},{id:'t',label:'175'}],colorFits:[
  {color:{label:'黑色'},rows:[zero,offsetting]},{color:{label:'黑色'},rows:[row('金华',{s:{state:'known',quantity:'2',skuId:'345'}},'2')]},
 ]} as unknown as InventoryProduct;
 const fields={systemCode:'0008',retailPrice:'299.00',barcodes:new Map([['123','0000123'],['234','0000234'],['345','0000345']])};
 assert.deepEqual(yintaiInventoryHeader,['默认条形码','款号','商品名称','系统货号','存货分类','零售价(主)','颜色','尺码','现存量(主)','主计量']);
 assert.deepEqual([...yintaiProductRows(p,fields)].map(r=>[r[0],r[3],r[8]]),[['0000123','0008','5'],['0000234','0008','-5'],['0000345','0008','2']]);
 const netZero={code:'MS2',name:'零库存',categoryLabel:'男装',sizes:[{id:'s',label:'170'},{id:'t',label:'175'}],colorFits:[
  {color:{label:'黑色'},rows:[row('杭州',{s:{state:'known',quantity:'3',skuId:'123'},t:{state:'known',quantity:'0',skuId:'234'}},'3'),row('金华',{s:{state:'known',quantity:'-3',skuId:'123'},t:{state:'known',quantity:'0',skuId:'234'}},'-3')]},
 ]} as unknown as InventoryProduct;
 assert.deepEqual([...yintaiProductRows(netZero,fields)],[]);
 const uncertain={...p,colorFits:[{...p.colorFits[0]!,rows:[zero,offsetting,unknown]}]};
 assert.equal([...yintaiProductRows(uncertain,fields)][0]?.[8],'未知');
});

test('Yintai streaming export consumes inline metadata in one stream without per-product base/barcode fetches', async () => {
 const barcode512 = 'B'.repeat(512);
 const p = {
  id: '00000000-0000-4000-8000-000000000001', code: 'MS1', name: '衬衫', categoryLabel: '男装', supplierLabel: '', seasonLabel: '',
  systemCode: 'SYS-1', retailPrice: '299.00', sizeGroup: { id: 'g', label: '上衣' },
  sizes: [{ id: 's', label: '170' }, { id: 't', label: '175' }],
  colorFits: [{
   color: { id: 'c', label: '黑色' }, fit: { id: 'f', label: 'A版' },
   rows: [{ warehouse: { id: 'w', label: '总仓' }, cells: { s: { state: 'known', skuId: 'sku-s', quantity: '4' }, t: { state: 'known', skuId: 'sku-t', quantity: '0' } }, total: total('4') }],
   sizeTotals: { s: total('4'), t: total('0') }, total: total('4'),
   skus: [{ sizeId: 's', skuId: 'sku-s', mainBarcode: barcode512 }, { sizeId: 't', skuId: 'sku-t', mainBarcode: null }],
  }],
  sizeTotals: { s: total('4'), t: total('0') }, total: total('4'),
 } as unknown as InventoryProduct;
 const inventory: InventoryOutputReader = {
  readOutput: async () => { throw new Error('Should stream'); },
  async *streamOutput() {
   yield { kind: 'summary', readReference: 'R1', exactTotalProducts: 1, warehouseLabels: ['总仓'], allMatchesTotal: total('4') };
   yield { kind: 'product', product: p };
   yield { kind: 'complete', readReference: 'R1', exactTotalProducts: 1, warehouseLabels: ['总仓'], allMatchesTotal: total('4') };
  },
 };
 const rows: (readonly string[])[] = [];
 for await (const r of yintaiInventoryWorkbookRows(inventory, { parameters: {} as never, signal: new AbortController().signal, identity: { accountId: 'a', sessionRevision: '1', permissionRevision: '1' }, routeInstanceId: 'r', entityId: null }, {
  base: { read: async () => { throw new Error('Must not fetch product base'); } },
  barcodes: { read: async () => { throw new Error('Must not fetch product barcodes'); } },
 })) rows.push(r);
 assert.equal(rows.length, 2);
 assert.deepEqual(rows[1], [barcode512, 'MS1', '衬衫', 'SYS-1', '男装', '299.00', '黑色', '170', '4', '']);
});

test('Yintai XLSX keeps text identity and omits unproven quantities', async ()=>{
 const {createOriginalWorkbook}=await import('../app/runtime/common/original-workbook.ts');
 const {createRequire}=await import('node:module'), JSZip=createRequire(import.meta.url)('jszip');
 const p={code:'MS1',name:'衬衫',categoryLabel:'男装',sizes:[{id:'s',label:'170'},{id:'t',label:'175'}],colorFits:[
  {color:{label:'黑色'},rows:[zero,offsetting,unknown]},{color:{label:'黑色'},rows:[row('金华',{s:{state:'known',quantity:'2',skuId:'345'}},'2')]},
 ]} as unknown as InventoryProduct;
 const fields={systemCode:'0008',retailPrice:null,barcodes:new Map([['123','0000123'],['234','0000234'],['345','0000345']])};
 const bytes=await createOriginalWorkbook([yintaiInventoryHeader,...yintaiProductRows(p,fields)],'银泰库存');
 const zip=await JSZip.loadAsync(bytes), sheet=await zip.file('xl/worksheets/sheet1.xml').async('string'), sst=await zip.file('xl/sharedStrings.xml').async('string');
 const strings=[...sst.matchAll(/<si><t[^>]*>([\s\S]*?)<\/t><\/si>/g)].map(m=>m[1]!);
 const cellValue=(ref:string)=>{const m=sheet.match(new RegExp(`r="${ref}"[^>]*t="s"><v>(\\d+)</v>`));return m?strings[Number(m[1])]:'';};
 assert.equal(cellValue('A2'), '0000123');
 assert.equal(cellValue('I2'), '未知');
 assert.equal(cellValue('I3'), '-5');
 assert.equal(cellValue('F2'), '');
 assert.equal(cellValue('A4'), '0000345');
});

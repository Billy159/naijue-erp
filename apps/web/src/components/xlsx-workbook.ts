import { InventoryOutputBudget } from '../inventory/output-budget.ts';
import { buildNativeZip } from './native-zip.ts';
const XML_RE=/[&<>"'\x00-\x08\x0B\x0C\x0E-\x1F]/;
const xml=(v:unknown)=>{if(v===''||v==null)return '';const s=typeof v==='string'?v:String(v);return XML_RE.test(s)?s.replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&apos;'}[c]!)).replace(/[\x00-\x08\x0B\x0C\x0E-\x1F]/g,''):s;};
const colName=(n:number)=>{let s='';for(n++;n;n=Math.floor((n-1)/26))s=String.fromCharCode(65+(n-1)%26)+s;return s;};
const COLS:readonly string[]=Array.from({length:128},(_,i)=>colName(i)),col=(n:number)=>n<COLS.length?COLS[n]!:colName(n);
export type WorkbookRows = AsyncIterable<readonly string[]> | readonly (readonly string[])[];
const checkpoint=(signal?:AbortSignal)=>{if(signal?.aborted)throw signal.reason??new DOMException('已取消导出。','AbortError');};
const yieldTask=()=>new Promise<void>(resolve=>setTimeout(resolve,0));
export function sanitizeWorksheetTitle(raw: string): string {
 const cleaned = Array.from(String(raw ?? ''))
  .map(ch => (/[:\\/?*\[\]\x00-\x1F\x7F]/.test(ch) ? '_' : ch))
  .join('')
  .replace(/^'+|'+$/g, '')
  .trim();
 const sliced = Array.from(cleaned).slice(0, 31).join('').replace(/^'+|'+$/g, '').trim();
 return sliced || 'Sheet1';
}
export async function createOriginalWorkbook(rows:WorkbookRows,title:string,signal?:AbortSignal):Promise<Uint8Array<ArrayBuffer>> {
checkpoint(signal);const budget=new InventoryOutputBudget(),head='<?xml version="1.0" encoding="UTF-8" standalone="yes"?>',safeTitle=sanitizeWorksheetTitle(title);
const staticEntries=[
 {name:'[Content_Types].xml',data:head+'<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/><Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/><Override PartName="/xl/sharedStrings.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sharedStrings+xml"/></Types>'},
 {name:'_rels/.rels',data:head+'<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>'},
 {name:'xl/workbook.xml',data:head+'<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="'+xml(safeTitle)+'" sheetId="1" r:id="rId1"/></sheets></workbook>'},
 {name:'xl/_rels/workbook.xml.rels',data:head+'<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/><Relationship Id="rId3" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/sharedStrings" Target="sharedStrings.xml"/></Relationships>'},
 {name:'xl/styles.xml',data:head+'<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><fonts count="1"><font><sz val="11"/><name val="Arial"/></font></fonts><fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills><borders count="1"><border/></borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs><cellXfs count="3"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/><xf numFmtId="2" fontId="0" fillId="0" borderId="0" applyNumberFormat="1"/><xf numFmtId="49" fontId="0" fillId="0" borderId="0" applyNumberFormat="1"/></cellXfs><cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>'},
];
const sharedIndex=new Map<string,number>(),sharedXml:string[]=[];let totalSharedRefs=0;
const intern=(value:unknown):number=>{
 const key=typeof value==='string'?value:String(value??'');
 let idx=sharedIndex.get(key);
 if(idx===undefined){idx=sharedXml.length;sharedIndex.set(key,idx);const item=`<si><t xml:space="preserve">${xml(key)}</t></si>`;budget.reserveXml(item);sharedXml.push(item);}
 totalSharedRefs++;return idx;
};
let rowBatch:string[]=[],sheetChunks:string[]=[],index=0,lastYield=performance.now();
for await (const row of rows) {
 checkpoint(signal);budget.reserveRow(row);index++;const idx=String(index);let rowXml=`<row r="${idx}">`;
 for(let j=0;j<row.length;j++){const v=row[j];rowXml+=v===''?`<c r="${col(j)}${idx}" s="2"/>`:`<c r="${col(j)}${idx}" s="2" t="s"><v>${intern(v)}</v></c>`;}
 rowXml+='</row>';budget.reserveXml(rowXml);rowBatch.push(rowXml);
 if(rowBatch.length>=2048){sheetChunks.push(rowBatch.join(''));rowBatch=[];}
 if((index&63)===0&&performance.now()-lastYield>=16){await yieldTask();checkpoint(signal);lastYield=performance.now();}
}
if(rowBatch.length){sheetChunks.push(rowBatch.join(''));rowBatch=[];}
checkpoint(signal);
const sheetOpen=head+'<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetViews><sheetView workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews><cols><col min="1" max="15" width="22" customWidth="1"/></cols><sheetData>',sheetClose='</sheetData></worksheet>';
const sstOpen=head+`<sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" count="${totalSharedRefs}" uniqueCount="${sharedXml.length}">`,sstClose='</sst>';
budget.reserveXml(sheetOpen+sheetClose+sstOpen+sstClose);
const sstXml=sstOpen+sharedXml.join('')+sstClose;sharedXml.length=0;sharedIndex.clear();
const sheetXml=sheetOpen+sheetChunks.join('')+sheetClose;sheetChunks=[];
return buildNativeZip([...staticEntries,{name:'xl/sharedStrings.xml',data:sstXml},{name:'xl/worksheets/sheet1.xml',data:sheetXml}],{reserveBytes:n=>budget.reserveZip(n),...(signal?{signal}:{})});
}

export const createXlsxWorkbook = createOriginalWorkbook;

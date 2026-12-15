import { InventoryOutputBudget } from '../inventory/output-budget.ts';
import JSZip from 'jszip';
const XML_RE=/[&<>"'\x00-\x08\x0B\x0C\x0E-\x1F]/,UTF8=new TextEncoder();
const xml=(v:unknown)=>{if(v===''||v==null)return '';const s=typeof v==='string'?v:String(v);return XML_RE.test(s)?s.replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&apos;'}[c]!)).replace(/[\x00-\x08\x0B\x0C\x0E-\x1F]/g,''):s;};
const colName=(n:number)=>{let s='';for(n++;n;n=Math.floor((n-1)/26))s=String.fromCharCode(65+(n-1)%26)+s;return s;};
const COLS:readonly string[]=Array.from({length:128},(_,i)=>colName(i)),col=(n:number)=>n<COLS.length?COLS[n]!:colName(n);
export type WorkbookRows = AsyncIterable<readonly string[]> | readonly (readonly string[])[];
const checkpoint=(signal?:AbortSignal)=>{if(signal?.aborted)throw signal.reason??new DOMException('已取消导出。','AbortError');};
const yieldTask=()=>new Promise<void>(resolve=>setTimeout(resolve,0));
const CRC32=new Uint32Array(256);for(let i=0;i<256;i++){let c=i;for(let k=0;k<8;k++)c=(c&1)?(0xedb88320^(c>>>1)):(c>>>1);CRC32[i]=c>>>0;}
function crc32(b:Uint8Array):number{let c=0xffffffff;for(let i=0;i<b.length;i++)c=CRC32[(c^b[i]!)&0xff]!^(c>>>8);return (c^0xffffffff)>>>0;}
async function deflateRaw(input:Uint8Array,budget:InventoryOutputBudget,signal?:AbortSignal):Promise<Uint8Array>{
 checkpoint(signal);const cs=new CompressionStream('deflate-raw'),w=cs.writable.getWriter(),r=cs.readable.getReader(),chunks:Uint8Array[]=[];let total=0,writeErr:unknown;
 const onAbort=()=>{void r.cancel().catch(()=>{});void w.abort().catch(()=>{});};
 signal?.addEventListener('abort',onAbort,{once:true});
 const wp=(async()=>{try{await w.write(input as Uint8Array<ArrayBuffer>);await w.close();}catch(e){writeErr=e;}})();
 try{for(;;){checkpoint(signal);const {done,value}=await r.read();if(done)break;checkpoint(signal);budget.reserveZip(value.byteLength);chunks.push(value);total+=value.byteLength;}await wp;checkpoint(signal);if(writeErr!==undefined)throw writeErr;}
 catch(e){try{await r.cancel();}catch{}try{await w.abort();}catch{}await wp;checkpoint(signal);throw e;}
 finally{signal?.removeEventListener('abort',onAbort);}
 if(chunks.length===1)return chunks[0]!;const out=new Uint8Array(total);let off=0;for(let i=0;i<chunks.length;i++){out.set(chunks[i]!,off);off+=chunks[i]!.byteLength;}return out;
}
async function buildZipNative(entries:readonly {readonly name:string;readonly data:string}[],budget:InventoryOutputBudget,signal?:AbortSignal):Promise<Uint8Array<ArrayBuffer>>{
 const enc:{n:Uint8Array;crc:number;u:number;c:Uint8Array;off:number}[]=[];let local=0,central=0;
 for(let i=0;i<entries.length;i++){const e=entries[i]!,n=UTF8.encode(e.name),raw=UTF8.encode(e.data),c=await deflateRaw(raw,budget,signal),hl=30+n.byteLength,cl=46+n.byteLength;budget.reserveZip(hl+cl);enc.push({n,crc:crc32(raw),u:raw.byteLength,c,off:local});local+=hl+c.byteLength;central+=cl;}
 budget.reserveZip(22);checkpoint(signal);const out=new Uint8Array(new ArrayBuffer(local+central+22)),v=new DataView(out.buffer);let p=0;
 for(const e of enc){v.setUint32(p,0x04034b50,true);v.setUint16(p+4,20,true);v.setUint16(p+6,0x0800,true);v.setUint16(p+8,8,true);v.setUint16(p+12,0x0021,true);v.setUint32(p+14,e.crc,true);v.setUint32(p+18,e.c.byteLength,true);v.setUint32(p+22,e.u,true);v.setUint16(p+26,e.n.byteLength,true);p+=30;out.set(e.n,p);p+=e.n.byteLength;out.set(e.c,p);p+=e.c.byteLength;}
 for(const e of enc){v.setUint32(p,0x02014b50,true);v.setUint16(p+4,20,true);v.setUint16(p+6,20,true);v.setUint16(p+8,0x0800,true);v.setUint16(p+10,8,true);v.setUint16(p+14,0x0021,true);v.setUint32(p+16,e.crc,true);v.setUint32(p+20,e.c.byteLength,true);v.setUint32(p+24,e.u,true);v.setUint16(p+28,e.n.byteLength,true);v.setUint32(p+42,e.off,true);p+=46;out.set(e.n,p);p+=e.n.byteLength;}
 v.setUint32(p,0x06054b50,true);v.setUint16(p+8,enc.length,true);v.setUint16(p+10,enc.length,true);v.setUint32(p+12,central,true);v.setUint32(p+16,local,true);return out;
}
const deflateRawSupport=new WeakMap<Function,boolean>();
function supportsDeflateRaw():boolean{
 const CS=globalThis.CompressionStream;if(typeof CS!=='function')return false;
 const cached=deflateRawSupport.get(CS);if(cached!==undefined)return cached;
 try{const probe=new CS('deflate-raw');void probe.readable.cancel().catch(()=>{});deflateRawSupport.set(CS,true);return true;}catch{deflateRawSupport.set(CS,false);return false;}
}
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
if(supportsDeflateRaw())return buildZipNative([...staticEntries,{name:'xl/sharedStrings.xml',data:sstXml},{name:'xl/worksheets/sheet1.xml',data:sheetXml}],budget,signal);
const z=new JSZip();for(const e of staticEntries)z.file(e.name,e.data);z.file('xl/sharedStrings.xml',sstXml);z.file('xl/worksheets/sheet1.xml',sheetXml);
return new Promise((resolve,reject)=>{
 const stream=z.generateInternalStream({type:'uint8array',compression:'DEFLATE'});let chunks:Uint8Array[]=[],size=0,settled=false;
 const cleanup=()=>signal?.removeEventListener('abort',abort),fail=(error:unknown)=>{if(settled)return;settled=true;stream.pause();chunks=[];cleanup();reject(error);},abort=()=>fail(signal?.reason??new DOMException('已取消导出。','AbortError'));
 signal?.addEventListener('abort',abort,{once:true});
 stream.on('data',chunk=>{if(settled)return;try{checkpoint(signal);budget.reserveZip(chunk.byteLength);chunks.push(chunk);size+=chunk.byteLength;}catch(error){fail(error);}});
 stream.on('error',fail);
 stream.on('end',()=>{if(settled)return;if(signal?.aborted){abort();return;}settled=true;cleanup();const result=new Uint8Array(size);let offset=0;for(const chunk of chunks){result.set(chunk,offset);offset+=chunk.byteLength;}chunks=[];resolve(result);});
 if(signal?.aborted)abort();else stream.resume();
});
}

export const createXlsxWorkbook = createOriginalWorkbook;

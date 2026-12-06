export const inventoryOutputLimits=Object.freeze({rows:50000,cells:1000000,rowBytes:64*1024*1024,xmlBytes:128*1024*1024,zipBytes:32*1024*1024});
export class InventoryOutputTooLargeError extends Error{constructor(){super('当前结果行数过多，请缩小筛选范围后再导出或打印。');this.name='InventoryOutputTooLargeError';}}
function utf8Bytes(s:string):number{let b=0;for(let i=0;i<s.length;i++){const c=s.charCodeAt(i);if(c<0x80)b++;else if(c<0x800)b+=2;else if(c>=0xd800&&c<=0xdbff&&i+1<s.length&&s.charCodeAt(i+1)>=0xdc00&&s.charCodeAt(i+1)<=0xdfff){b+=4;i++;}else b+=3;}return b;}
function jsonRowBytes(row:readonly string[]):number{
 let b=row.length>1?row.length+1:2;
 for(let r=0;r<row.length;r++){const s=row[r]!;b+=2;for(let i=0;i<s.length;i++){const c=s.charCodeAt(i);if(c<0x80)b+=c===0x22||c===0x5c?2:c<0x20?(c===8||c===9||c===10||c===12||c===13?2:6):1;else if(c<0x800)b+=2;else if(c>=0xd800&&c<=0xdbff){const n=i+1<s.length?s.charCodeAt(i+1):0;if(n>=0xdc00&&n<=0xdfff){b+=4;i++;}else b+=6;}else b+=c>=0xdc00&&c<=0xdfff?6:3;}}
 return b;
}
export class InventoryOutputBudget{
 #rows=0;#cells=0;#rowBytes=0;#xmlBytes=0;#zipBytes=0;
 reserveRow(row:readonly string[]):void{this.#rows++;this.#cells+=row.length;this.#rowBytes+=jsonRowBytes(row);if(this.#rows>inventoryOutputLimits.rows||this.#cells>inventoryOutputLimits.cells||this.#rowBytes>inventoryOutputLimits.rowBytes)throw new InventoryOutputTooLargeError();}
 reserveXml(xml:string):void{this.#xmlBytes+=utf8Bytes(xml);if(this.#xmlBytes>inventoryOutputLimits.xmlBytes)throw new InventoryOutputTooLargeError();}
 reserveZip(bytes:number):void{this.#zipBytes+=bytes;if(this.#zipBytes>inventoryOutputLimits.zipBytes)throw new InventoryOutputTooLargeError();}
}
export function assertInventoryDownloadSize(bytes:number):void{if(bytes>inventoryOutputLimits.zipBytes)throw new InventoryOutputTooLargeError();}

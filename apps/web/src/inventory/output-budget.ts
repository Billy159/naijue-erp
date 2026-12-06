export const inventoryOutputLimits=Object.freeze({rows:50000,cells:1000000,rowBytes:64*1024*1024,xmlBytes:128*1024*1024,zipBytes:32*1024*1024});
export class InventoryOutputTooLargeError extends Error{constructor(){super('当前结果行数过多，请缩小筛选范围后再导出或打印。');this.name='InventoryOutputTooLargeError';}}
const encoder=new TextEncoder();
export class InventoryOutputBudget{
 #rows=0;#cells=0;#rowBytes=0;#xmlBytes=0;#zipBytes=0;
 reserveRow(row:readonly string[]):void{this.#rows++;this.#cells+=row.length;this.#rowBytes+=encoder.encode(JSON.stringify(row)).byteLength;if(this.#rows>inventoryOutputLimits.rows||this.#cells>inventoryOutputLimits.cells||this.#rowBytes>inventoryOutputLimits.rowBytes)throw new InventoryOutputTooLargeError();}
 reserveXml(xml:string):void{this.#xmlBytes+=encoder.encode(xml).byteLength;if(this.#xmlBytes>inventoryOutputLimits.xmlBytes)throw new InventoryOutputTooLargeError();}
 reserveZip(bytes:number):void{this.#zipBytes+=bytes;if(this.#zipBytes>inventoryOutputLimits.zipBytes)throw new InventoryOutputTooLargeError();}
}
export function assertInventoryDownloadSize(bytes:number):void{if(bytes>inventoryOutputLimits.zipBytes)throw new InventoryOutputTooLargeError();}

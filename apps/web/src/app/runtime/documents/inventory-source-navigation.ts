import type { InventoryLedgerEntry } from '../../../inventory/ledger-contracts.ts';
import type { ReadScope } from '../../../loading/read-scope.ts';
import type { QueryRead } from '../../../loading/latest-query.ts';
import { HttpQueryError, type HttpQueryOptions } from '../../../transport/http-query.ts';
import { createSalesHttpReader } from '../../../sales/http-reader.ts';
import { createTransferHttpReader } from '../../../transfers/http-reader.ts';
import { createPurchaseHttpClient } from '../../../purchases/http-client.ts';
import { createStocktakeHttpClient } from '../stocktake/client.ts';
import { entityId } from '../../../../../../packages/domain/src/values.ts';

export async function resolveInventorySourceRoute({ http, scope, entry, signal: clickSignal }: {
 readonly http: HttpQueryOptions; readonly scope: ReadScope; readonly entry: InventoryLedgerEntry; readonly signal?: AbortSignal;
}): Promise<string | null> {
 const signal=clickSignal?AbortSignal.any([scope.signal,clickSignal]):scope.signal;
 const active=()=>scope.active&&!signal.aborted;
 if(!active())return null;
 const source=entry.source;
 let kind:'sales'|'transfers'|'purchases'|'stocktakes',id:string;
 try{
  if(source.kind==='SALES'&&source.salesId!==null){kind='sales';id=entityId('sales',source.salesId);}
  else if(source.kind==='TRANSFER'&&source.transferId!==null){kind='transfers';id=entityId('transfer',source.transferId);}
  else if(source.kind==='PURCHASE'&&source.purchaseId!==null){kind='purchases';id=entityId('purchase',source.purchaseId);}
  else if(source.kind==='STOCKTAKE'&&source.stocktakeId!==null){kind='stocktakes';id=entityId('stocktake',source.stocktakeId);}
  else return null;
 }catch{return null;}
 const read=<P>(parameters:P):QueryRead<P>=>({parameters,signal,identity:scope.identity,routeInstanceId:scope.routeInstanceId,entityId:scope.entityId});
 try{
  let route:string;
  if(kind==='sales'){
   const detail=await createSalesHttpReader(http).readDetail(read({salesId:entityId('sales',id)}));
   route='sales/view/'+encodeURIComponent(detail.document.header.id);
  }else if(kind==='transfers'){
   const detail=await createTransferHttpReader(http).readDetail(read({transferId:entityId('transfer',id)}));
   route='transfer/view/'+encodeURIComponent(detail.document.header.id);
  }else if(kind==='purchases'){
   const detail=await createPurchaseHttpClient(http).readDetail(id,signal);
   route='purchase/'+(detail.document.header.status==='DRAFT'?'edit/':'view/')+encodeURIComponent(detail.document.header.id);
  }else{
   const detail=await createStocktakeHttpClient(http).readDetail(id,signal);
   route='stocktake/'+(detail.header.status==='DRAFT'?'edit/':'view/')+encodeURIComponent(detail.header.id);
  }
  return active()?route:null;
 }catch(error){if(!active()||error instanceof HttpQueryError&&error.kind==='not-found')return null;throw error;}
}

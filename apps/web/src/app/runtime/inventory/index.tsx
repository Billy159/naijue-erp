import { createProductFullPageHttpReader } from "../../../products/product-page-http-reader.ts";
import { createRoot } from 'react-dom/client';
import { createProductHttpReader } from '../../../transport/product-http-reader.ts';
import { createInventoryHttpReader } from '../../../transport/inventory-http-reader.ts';
import { createInventoryOutputReader } from '../../../inventory/output-adapter.ts';
import { createInventoryLedgerHttpReader } from '../../../inventory/ledger-http-reader.ts';
import type { HttpQueryOptions } from '../../../transport/http-query.ts';
import { InventoryPage, type InventoryPageProps } from './page.tsx';
export type { InventoryProductContext, InventoryQuerySnapshot } from './page.tsx';
export type InventoryMountOptions=Omit<InventoryPageProps,'reader'|'outputReader'|'ledgerReader'|'productReader'|'yintaiReader'>&{http:HttpQueryOptions};
/** F1/C normal #inventory entry calls this once per existing route ReadScope.
 * It mounts only the original inventory body inside the original #page. */
export function mountInventoryPage(host:HTMLElement,options:InventoryMountOptions):()=>void{
 const {http,...props}=options;const root=createRoot(host);root.render(<InventoryPage {...props} reader={createInventoryHttpReader(http)} productReader={createProductHttpReader(http)} yintaiReader={createProductFullPageHttpReader(http,["barcodes"])} outputReader={createInventoryOutputReader(http)} ledgerReader={createInventoryLedgerHttpReader(http)}/>);let disposed=false;
 return()=>{if(disposed)return;disposed=true;root.unmount();};
}

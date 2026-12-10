import {useMemo} from 'react';
import {createInventoryHttpReader} from '../../../transport/inventory-http-reader.ts';
import {TransfersList} from './transfers-list.tsx';
import type {Options} from './transfers-page-contracts.ts';
import {effectiveOperationalRole} from '../../../../../../packages/domain/src/roles.ts';
export default function ListPage(p:Options){
 const opRole=effectiveOperationalRole(p.principal)??p.principal.role;
 const inventoryReader=useMemo(()=>createInventoryHttpReader(p.http),[p.http]);
 const batchApprove=opRole!=='FINANCE'?{
  http:p.http,
  newRequestKey:p.newRequestKey,
  canApproveRow:(row:import('./normal-list-reader.ts').NormalTransferRow)=>opRole!=='SALESPERSON'||row.createdByAccountId===p.principal.accountId,
 }:undefined;
 return <TransfersList session={p.session} view={p.view} canCreate={p.manualCreate} {...(batchApprove?{batchApprove}:{})} productSearch={{reader:inventoryReader,productReader:p.productReader}} yintaiExport={{http:p.http}} create={()=>p.navigate('transfer/new')} open={row=>{p.session.selection.row=row;p.navigate('transfer/view/'+encodeURIComponent(row.documentId));}} denied={p.denied}/>;
}

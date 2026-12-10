import {useMemo} from 'react';
import {createInventoryHttpReader} from '../../../transport/inventory-http-reader.ts';
import {SalesList} from './sales-list.tsx';
import type {Options} from './sales-page-contracts.ts';
import {effectiveOperationalRole} from '../../../../../../packages/domain/src/roles.ts';
export default function ListPage(p:Options){
 const opRole=effectiveOperationalRole(p.principal)??p.principal.role,financeReadOnly=opRole==='FINANCE';
 const inventoryReader=useMemo(()=>createInventoryHttpReader(p.http),[p.http]);
 const batchApprove=(opRole==='ADMIN'||opRole==='WAREHOUSE')?{
  http:p.http,
  newRequestKey:p.newRequestKey,
  canApproveRow:()=>true,
 }:undefined;
 return <SalesList session={p.session} view={p.view} references={p.references} canCreate={p.manualCreate&&!financeReadOnly} {...(batchApprove?{batchApprove}:{})} productSearch={{reader:inventoryReader,productReader:p.productReader}} open={row=>{p.session.selection.row=row;p.navigate((!financeReadOnly&&row.status==='DRAFT'&&p.existingEdit&&opRole!=='SALESPERSON'?'sales/edit/':'sales/view/')+encodeURIComponent(row.documentId));}} create={()=>p.navigate('sales/new')} onAccessFailure={p.denied}/>;
}

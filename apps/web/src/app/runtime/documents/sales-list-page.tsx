import {SalesList} from './sales-list.tsx';
import type {Options} from './sales-page-contracts.ts';
import {effectiveOperationalRole} from '../../../../../../packages/domain/src/roles.ts';
export default function ListPage(p:Options){
 const opRole=effectiveOperationalRole(p.principal)??p.principal.role,financeReadOnly=opRole==='FINANCE';
 const batchApprove=!financeReadOnly?{
  http:p.http,
  newRequestKey:p.newRequestKey,
  canApproveRow:(row:import('./normal-list-reader.ts').NormalSalesRow)=>opRole!=='SALESPERSON'||(p.principal.hallId!==null&&row.hallId===p.principal.hallId),
 }:undefined;
 return <SalesList session={p.session} view={p.view} references={p.references} canCreate={p.manualCreate&&!financeReadOnly} {...(batchApprove?{batchApprove}:{})} open={row=>{p.session.selection.row=row;p.navigate((!financeReadOnly&&row.status==='DRAFT'&&p.existingEdit&&opRole!=='SALESPERSON'?'sales/edit/':'sales/view/')+encodeURIComponent(row.documentId));}} create={()=>p.navigate('sales/new')} onAccessFailure={p.denied}/>;
}

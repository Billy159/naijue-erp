import {SalesList} from './sales-list.tsx';
import type {Options} from './sales-page-contracts.ts';
export default function ListPage(p:Options){const financeReadOnly=p.principal.role==='FINANCE';return <SalesList session={p.session} view={p.view} references={p.references} canCreate={p.manualCreate&&!financeReadOnly} open={row=>{p.session.selection.row=row;p.navigate((!financeReadOnly&&row.status==='DRAFT'&&p.existingEdit&&p.principal.role!=='SALESPERSON'?'sales/edit/':'sales/view/')+encodeURIComponent(row.documentId));}} create={()=>p.navigate('sales/new')} onAccessFailure={p.denied}/>;}

import {SalesList} from './sales-list.tsx';
import type {Options} from './sales-page-contracts.ts';
export default function ListPage(p:Options){return <SalesList session={p.session} view={p.view} references={p.references} canCreate={p.manualCreate} open={row=>{p.session.selection.row=row;p.navigate((row.status==='DRAFT'&&p.existingEdit&&(p.principal.role!=='SALESPERSON'||p.principal.hallId!==null&&row.hallId===p.principal.hallId)?'sales/edit/':'sales/view/')+encodeURIComponent(row.documentId));}} create={()=>p.navigate('sales/new')} onAccessFailure={p.denied}/>;}

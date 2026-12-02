import {TransfersList} from './transfers-list.tsx';
import type {Options} from './transfers-page-contracts.ts';
export default function ListPage(p:Options){return <TransfersList session={p.session} view={p.view} canCreate={p.manualCreate} create={()=>p.navigate('transfer/new')} open={row=>{p.session.selection.row=row;p.navigate('transfer/view/'+encodeURIComponent(row.documentId));}} denied={p.denied}/>;}

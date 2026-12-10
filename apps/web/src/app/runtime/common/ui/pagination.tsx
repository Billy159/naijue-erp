import { useEffect, useReducer, useState, Fragment, type ReactNode } from 'react';
import Select from '@arco-design/web-react/es/Select';
import { SourceControl } from './source-control.tsx';
import { singleCss } from './control-css.ts';
interface SingleChoiceProps {label:string;value:string;items:readonly {value:string;label:string}[];change:(value:string)=>void;pagination?:boolean;disabled?:boolean;searchable?:boolean}
export function SingleChoice(p:SingleChoiceProps){return <SourceControl css={singleCss}>{portal=><SingleChoiceContent {...p} portal={portal}/>}</SourceControl>;}
function SingleChoiceContent(p:SingleChoiceProps&{portal:HTMLElement}){
 const [open,setOpen]=useState(false),[mounted,setMounted]=useState(false),[,refreshPortal]=useReducer(value=>value+1,0);
 useEffect(()=>{setMounted(true);},[]);
 useEffect(()=>{if(p.disabled)setOpen(false);},[p.disabled]);
 useEffect(()=>{if(!mounted||!open||p.disabled)return;let active=true;queueMicrotask(()=>{if(active)refreshPortal();});return()=>{active=false;};},[mounted,open,p.disabled]);
 return <Select disabled={!!p.disabled} className={p.pagination?'ui-page-size-select':'ui-flat-select'} aria-label={p.label} value={p.value} options={p.items.map(x=>({...x}))} showSearch={!!p.searchable} {...(!p.pagination&&!p.disabled?{renderFormat:(_option:unknown,value:unknown)=>{const selected=p.items.find(item=>item.value===value);return selected?.value?<span className="ui-single-tag">{selected.label}</span>:selected?.label??'';}}:{})} filterOption={(input,option)=>String((option.props as {children?:unknown;label?:unknown}).children??(option.props as {label?:unknown}).label??'').toLocaleLowerCase().includes(input.trim().toLocaleLowerCase())} getPopupContainer={()=>p.portal} triggerProps={{position:'bl'}} popupVisible={mounted&&open&&!p.disabled} onVisibleChange={setOpen} unmountOnExit onChange={value=>{p.change(value);setOpen(false);}}/>;
}
export interface PaginationProps {documentNavigation?:boolean;documentNavigationLabel?:string;page:number;size:number;total:number|bigint|null;totalPages?:number|undefined;change:(page:number)=>void;sizeChange?:(size:number)=>void;ledger?:boolean;busy?:boolean;unit?:'款'|'张'|'条'|'户'|'笔';pageSizes?:readonly number[];className?:string;selectLabel?:string;summary?:ReactNode;hideTotal?:boolean}
export function Pagination(p:PaginationProps){
 const unit=p.unit??'款',sizes=p.pageSizes??[100,200,500];
 const total=BigInt(p.total??0),pages=p.totalPages!==undefined?BigInt(Math.max(1,p.totalPages)):((total+BigInt(p.size)-1n)/BigInt(p.size)||1n);const [jump,setJump]=useState(String(p.page));useEffect(()=>setJump(String(p.page)),[p.page]);const nums=[...new Set([1,p.page-1,p.page,p.page+1,...(pages<=BigInt(Number.MAX_SAFE_INTEGER)?[Number(pages)]:[])])].filter(x=>x>=1&&BigInt(x)<=pages).sort((a,b)=>a-b);let previous=0;
 const go=()=>{if(p.busy||!/^\d+$/.test(jump))return;const requested=BigInt(jump),target=requested<1n?1n:requested>pages?pages:requested;if(target<=BigInt(Number.MAX_SAFE_INTEGER)){setJump(String(target));p.change(Number(target));}};
 const hasSummary=!p.ledger&&p.summary!==undefined&&p.summary!==null&&p.summary!==false;
 return <div className={['iw-pagination',hasSummary?'iw-pagination-with-summary':'',p.className].filter(Boolean).join(' ')}>
 {!p.ledger&&<div className="ui-single-host"><SingleChoice pagination label={p.selectLabel??'每页商品款数'} disabled={p.busy||!p.sizeChange} value={String(p.size)} items={sizes.map(x=>({value:String(x),label:x+unit+'/页'}))} change={x=>p.sizeChange?.(Number(x))}/></div>}
 {!p.ledger&&!p.hideTotal&&p.total!==null&&<span>共 {String(total)} {unit}</span>}
 {hasSummary&&<div className="iw-pagination-summary" role="status">{p.summary}</div>}
 {p.total!==null&&(pages>1n||p.documentNavigation)&&<div className="actions" role={p.documentNavigation?'navigation':undefined} aria-label={p.documentNavigation?(p.documentNavigationLabel??'销货单列表分页'):undefined}><button className="btn iw-page-arrow" aria-label="上一页" disabled={p.busy||p.page<=1} onClick={()=>p.change(p.page-1)}>{p.documentNavigation?'上一页':'‹'}</button>{nums.map(n=>{const gap=n-previous>1;previous=n;return <Fragment key={n}>{gap&&<span className="iw-page-ellipsis">…</span>}<button className="btn iw-page-number" aria-label={'第'+n+'页'} aria-current={n===p.page?'page':undefined} disabled={p.busy||p.documentNavigation&&total===0n} onClick={()=>p.change(n)}>{n}</button></Fragment>;})}<button className="btn iw-page-arrow" aria-label="下一页" disabled={p.busy||BigInt(p.page)>=pages} onClick={()=>p.change(p.page+1)}>{p.documentNavigation?'下一页':'›'}</button>{p.documentNavigation&&<span>第 {p.page} / {String(pages)} 页</span>}{!p.ledger&&!p.documentNavigation&&<><label className="iw-jump">跳至 <input type="text" inputMode="numeric" aria-label="目标页码" value={jump} onChange={e=>setJump(e.target.value)} onKeyDown={event=>{
   if(event.key!=='Enter'||event.nativeEvent.isComposing||event.nativeEvent.keyCode===229)return;
   event.preventDefault();
   go();
 }}/> 页</label><button className="btn iw-jump-go" disabled={p.busy} onClick={go}>跳转</button></>}</div>}
 </div>;
}

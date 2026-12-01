import {candidateQuery,useCandidateScroll,CandidateScrollStatus,scrollCandidateEnd} from '../common/ui/candidate-scroll.tsx';
import { renderTreeFilterTag } from '../common/ui/tree-filter-tag.tsx';
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode, type ComponentType } from 'react';
import DatePicker from '@arco-design/web-react/es/DatePicker';
import Select from '@arco-design/web-react/es/Select';
import type {SelectProps} from '@arco-design/web-react/es/Select';
import {ALL_FILTER_VALUE,checkedFilterValues,resolveFilterSelection} from '../inventory/filter-selection.ts';
import TreeSelect from '@arco-design/web-react/es/TreeSelect';
import { SourceControl } from '../common/ui/source-control.tsx';
import { dateCss, filterCss } from '../inventory/source-control-css.ts';
import { singleCss } from '../common/ui/control-css.ts';
import type { ReadScope } from '../../../../src/loading/read-scope.ts';
import type { SalesReference, SalesReferenceKind, SalesReferenceReader } from '../../../../src/sales/contracts.ts';
import { HttpQueryError } from '../../../../src/transport/http-query.ts';

// Original transfer-date.jsx viewport correction; only this document control uses it.
const documentDateCss=dateCss.replace('#portal .arco-trigger{','#portal .arco-trigger{left:var(--transfer-popup-left)!important;');
interface SourceDateProps{label:string;value:string;change?:(value:string)=>void;required?:boolean;disabled?:boolean}
export function SourceDate(p:SourceDateProps) {
 return <SourceControl css={documentDateCss}>{(portal,host)=><DocumentDateControl {...p} portal={portal} host={host}/>}</SourceControl>;
}
function DocumentDateControl(p:SourceDateProps&{portal:HTMLElement;host:HTMLElement}){
 const align=()=>p.portal.style.setProperty('--transfer-popup-left',Math.max(8,Math.min(p.host.getBoundingClientRect().left,innerWidth-275))+'px');
 useLayoutEffect(()=>{align();p.host.addEventListener('pointerdown',align,true);p.host.addEventListener('focusin',align);return()=>{p.host.removeEventListener('pointerdown',align,true);p.host.removeEventListener('focusin',align);};},[p.portal,p.host]);
 return <DatePicker value={p.value} format="YYYY-MM-DD" placeholder={p.label} aria-label={p.label} allowClear={!p.required} disabled={p.disabled??false} getPopupContainer={()=>p.portal} onVisibleChange={align} {...(p.change?{onChange:(value:string|string[])=>p.change!(typeof value==='string'?value:'')}:{})}/>;
}
const ClearableSelect=Select as unknown as ComponentType<Omit<SelectProps,'value'>&{value:SelectProps['value']|undefined}>;
export function SourceSingle(p:{label:string;value:string;items:readonly{value:string;label:string}[];change?:(value:string)=>void;disabled?:boolean;clearable?:boolean;placeholder?:string}) {
 return <div className="ui-single-host"><SourceControl css={singleCss}>{portal=><ClearableSelect className="ui-flat-select" aria-label={p.label} value={p.value||undefined} placeholder={p.placeholder??'请选择'+p.label} options={[...p.items]} disabled={p.disabled??false} allowClear={p.clearable??!!p.change} showSearch={false} getPopupContainer={()=>portal} {...(p.change?{onChange:(value:unknown)=>p.change!(typeof value==='string'?value:'')}:{})} renderFormat={()=> <span className="ui-single-tag">{p.items.find(x=>x.value===p.value)?.label??p.value}</span>}/>}</SourceControl></div>;
}
export function SourceMulti(p:{resetKey?:number;label:string;selected:readonly SalesReference[];items:readonly SalesReference[];change:(selected:readonly SalesReference[])=>void;open?:()=>void;close?:()=>void;search?:(value:string)=>void;footer?:ReactNode;next?:()=>void;loading?:boolean;allLabel?:string;loadAll?:()=>Promise<readonly SalesReference[]>;itemsComplete?:boolean;failure?:(error:unknown)=>void}) {
 const [emptyIntent,setEmptyIntent]=useState(false);
 const popupOpen=useRef(false),searchText=useRef('');
 const allLabel=p.allLabel??'全部'+p.label,[text,setText]=useState(''),[pending,setPending]=useState(false),[error,setError]=useState(''),sequence=useRef(0),resetEpoch=useRef(p.resetKey);resetEpoch.current=p.resetKey;
 // A parent reset retires pending full-range materialization and clears its local intent.
 useEffect(()=>{sequence.current++;setPending(false);setEmptyIntent(false);searchText.current='';setText('');setError('');},[p.resetKey]);
 const selectionKey=JSON.stringify(p.selected.map(item=>item.id));useEffect(()=>{sequence.current++;setPending(false);},[selectionKey]);useEffect(()=>()=>{sequence.current++;},[]);
 const values=new Map(p.items.map(x=>[x.id,x]));for(const x of p.selected)if(!values.has(x.id))values.set(x.id,x);
 const complete=p.itemsComplete??!p.search,value=p.selected.length?p.selected:emptyIntent?[]:null,choices=[...values.values()];
 const matchCount=complete&&!p.search?p.items.filter(item=>item.label.includes(text)).length:null;
 // Remote replies already contain matched nodes. Arco's local mode caches hit IDs
 // against the old tree during typing and can hide brand-new matching rows.
 const displayed=p.search&&text.trim()?p.items:choices;
 return <SourceControl css={filterCss}>{(portal,host)=><TreeSelect renderTag={renderTreeFilterTag} className={value===null?'inv-all-selected':''} aria-label={p.label+'，多选'} style={{width:'100%'}} treeData={[{key:ALL_FILTER_VALUE,value:ALL_FILTER_VALUE,title:allLabel},...displayed.map(x=>({key:x.id,value:x.id,title:x.label}))]} treeCheckable multiple treeCheckStrictly treeCheckedStrategy={TreeSelect.SHOW_ALL} showSearch={{retainInputValueWhileSelect:false}} inputValue={text} onInputValueChange={value=>{if(resetEpoch.current!==p.resetKey)return;searchText.current=value;setText(value);}} {...(p.search?{onSearch:(value:string)=>{if(popupOpen.current&&searchText.current===value&&resetEpoch.current===p.resetKey)p.search?.(value);}}:{filterTreeNode:(input:string,node:{props:{title?:ReactNode}})=>String(node.props.title).includes(input)})} value={checkedFilterValues(value,choices,complete)} placeholder={'搜索'+p.label} allowClear onClear={()=>{setEmptyIntent(true);p.change([]);}} disabled={pending} loading={pending||p.loading===true} maxTagCount={{count:1,render:count=>!p.selected.length?null:<span className="inv-filter-count">+{count} 更多</span>,showPopover:false}} renderFormat={(_,id)=>typeof id==='string'&&id===ALL_FILTER_VALUE?allLabel:values.get(typeof id==='string'?id:String(id.value))?.label??''} getPopupContainer={()=>portal} triggerProps={{position:'bl',autoAlignPopupWidth:false,popupStyle:{width:Math.min(Math.max(host.getBoundingClientRect().width,300),Math.max(180,innerWidth-host.getBoundingClientRect().left-12))}}} onVisibleChange={visible=>{popupOpen.current=visible;if(visible)p.open?.();else p.close?.();}} onChange={(raw,extra)=>{
  if(resetEpoch.current!==p.resetKey)return;
  const own=++sequence.current,current=()=>own===sequence.current&&resetEpoch.current===p.resetKey;setError('');setPending(true);
  void resolveFilterSelection(value,choices,raw,extra,p.loadAll??(()=>complete?Promise.resolve(p.items):Promise.reject(new Error('Incomplete document filter candidates'))),complete).then(next=>{if(current()){p.change(next??[]);setPending(false);setEmptyIntent(next!==null&&next.length===0);}}).catch(error=>{if(current()){p.failure?.(error);setPending(false);setError('完整筛选项读取失败，原选择已保留。');}}).finally(()=>{if(current())setPending(false);});
 }} dropdownRender={menu=><><div className="inv-filter-tools">{matchCount!==null&&<>匹配 {matchCount} 项 · </>}{value===null?allLabel:'已选 '+p.selected.length+' 项'}</div>{p.next?<div onScrollCapture={event=>scrollCandidateEnd(event.target,p.next!)}>{menu}</div>:menu}{error&&<p role="alert">{error}</p>}{p.footer}</>}/>}</SourceControl>;
}
export function SalesReferenceFilter(p:{resetKey?:number;scope:ReadScope;reader:SalesReferenceReader;kind:SalesReferenceKind;label:string;selected:readonly SalesReference[];change:(value:readonly SalesReference[])=>void;onAccessFailure:(error:HttpQueryError)=>void}) {
 const query=useMemo(()=>candidateQuery(p.scope,read=>p.reader.readReferences({...read,parameters:{...read.parameters,kind:p.kind,pageSize:20}})),[p.scope,p.reader,p.kind]);
 const {state,data,run,next,retry}=useCandidateScroll(query);
 useEffect(()=>query.cancel(),[query,p.resetKey]);
 useEffect(()=>{if(state.error instanceof HttpQueryError&&['unauthenticated','forbidden'].includes(state.error.kind))p.onAccessFailure(state.error);},[state.error]);
 const loadAll=async()=>{const items:SalesReference[]=[];let total:string|null=null;for(let page=1;;page++){const data=await p.reader.readReferences({parameters:{kind:p.kind,search:'',page,pageSize:20},signal:p.scope.signal,identity:p.scope.identity,routeInstanceId:p.scope.routeInstanceId,entityId:null});if(!p.scope.active)throw Error('Retired filter');if(total!==null&&total!==data.exactTotal)throw Error('Filter changed');total=data.exactTotal;items.push(...data.items);if(BigInt(page)*20n>=BigInt(total)){if(BigInt(items.length)!==BigInt(total)||new Set(items.map(row=>row.id)).size!==items.length)throw Error('Incomplete filter candidates');return items;}}};
 return <SourceMulti {...(p.resetKey===undefined?{}:{resetKey:p.resetKey})} failure={error=>{if(error instanceof HttpQueryError&&['unauthenticated','forbidden'].includes(error.kind))p.onAccessFailure(error);}} loadAll={loadAll} label={p.label} selected={p.selected} items={data?.items??[]} change={p.change} open={()=>run()} close={()=>query.cancel()} search={value=>run(value)} next={next} loading={state.phase==='loading'} footer={<>{state.phase==='success'&&data?.exactTotal==='0'&&<div className="inv-filter-empty">没有匹配结果</div>}<CandidateScrollStatus hasRows={!!data?.items.length} phase={state.phase} message="候选读取失败" retry={retry}/></>}/>;
}

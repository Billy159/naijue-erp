import Empty from '@arco-design/web-react/es/Empty';
import arcoCss from '../../styles/arco-shadow.css?inline';
import Select from '@arco-design/web-react/es/Select';
import arcoEmptyCss from '@arco-design/web-react/es/Empty/style/index.css?inline';
import { useEffect, useMemo, useSyncExternalStore, useLayoutEffect, useRef, useState, useReducer, Fragment, useId, Component, Suspense, lazy, type ReactNode, type RefObject, type ComponentType, type FormEventHandler, type MouseEventHandler } from 'react';
import { LatestQuery, type QueryRead, type ReadScope } from '../../../loading/index.ts';
import { createPortal } from 'react-dom';
import { createRoot } from 'react-dom/client';
import { SelectionBudgetError, areAllMatchedSelected, deselectAllMatchedItems, orderPinnedFilterItems, sanitizeFilterSearch, selectAllMatchedItems, toggleFilterItem, type FilterChoice, type Selection } from '../../../inventory/index.ts';
export type {ReadyPageOptions,MountedReplicaPage} from './core.ts';

export const singleCss = `
:host{display:block;width:100%;min-width:0;font:13px Arial,"PingFang SC","Microsoft YaHei",sans-serif;color:var(--ca-ink);--arcoblue-6:var(--ca-primary-rgb);--primary-6:var(--ca-primary-rgb);--color-text-1:var(--ca-ink);--color-text-2:var(--ca-ink-2)}
#root{width:100%;min-width:0}#portal{position:fixed;inset:0;z-index:2000;pointer-events:none}#portal>*{pointer-events:auto}
.arco-select{display:block;width:100%;font-size:13px}.arco-select .arco-select-view{box-sizing:border-box;height:32px;min-height:32px;max-height:32px;border:1px solid transparent;border-radius:var(--ca-radius-control);background:var(--ca-surface-muted);box-shadow:none}
.arco-select-size-default.arco-select-single .arco-select-view{padding-inline:3px}
.arco-select-size-default.arco-select-single.ui-page-size-select .arco-select-view{padding-inline:11px 9px}
.arco-select:hover .arco-select-view{border-color:var(--ca-control-hover-border);background:var(--ca-surface-muted)}
.arco-select.arco-select-focused .arco-select-view{border-color:var(--ca-control-focus-border);background:var(--ca-surface-muted);box-shadow:none}
.arco-select-view .arco-select-view-value{display:flex;align-items:center;min-width:0;overflow:hidden}
.ui-single-tag{box-sizing:border-box;display:inline-flex;align-items:center;max-width:100%;height:23px;padding:1px 7px;overflow:hidden;border-radius:3px;background:#fff;color:var(--ca-ink);text-overflow:ellipsis;white-space:nowrap;font:400 13px Arial,"PingFang SC",sans-serif}
.ui-single-tag:empty{display:none}
.ui-page-size-select .ui-single-tag{padding-left:7px;background:transparent}
.arco-select-multiple:not(.arco-select-disabled) .arco-select-view .arco-input-tag-tag{height:23px;line-height:23px;border:0;border-radius:3px;background:var(--ca-surface,#fff);color:var(--ca-ink)}
:host([data-ui-transfer-creator]) .arco-select .arco-select-view{border-color:var(--ca-control-border)!important;background:#fff!important}
:host([data-ui-transfer-creator]) .arco-select:hover .arco-select-view,:host([data-ui-transfer-creator]) .arco-select.arco-select-focused .arco-select-view,:host([data-ui-transfer-creator]) .arco-select:focus-within .arco-select-view{border-color:var(--ca-control-hover-border)!important;background:#fff!important;box-shadow:none!important;outline:0!important}
:host([data-ui-transfer-creator]) .arco-select-view input{outline:0!important;box-shadow:none!important}
:host([data-ui-transfer-creator]) .ui-single-tag{background:transparent!important}
:host([data-ui-transfer-fit]) .arco-select .arco-select-view{background:var(--ca-surface-muted)!important}
:host([data-ui-transfer-fit]) .ui-single-tag{background:transparent!important}
.arco-select-view input{min-width:28px;font-size:13px;background:transparent}.arco-select-view input::placeholder{color:var(--ca-ink-3)}.arco-select .arco-icon-hover{color:var(--ca-ink-2)}
.arco-select-popup{box-sizing:border-box;padding:4px;border:1px solid var(--ca-popover-border);border-radius:var(--ca-radius-card);background:#fff;box-shadow:var(--ca-shadow-float)}.arco-select-popup-inner{max-height:288px;overflow:auto}.arco-select-option-wrapper{height:30px!important;min-height:30px!important;max-height:30px!important;padding:0 4px!important}.arco-select-option{box-sizing:border-box;height:30px!important;min-height:30px!important;max-height:30px!important;padding:0 8px!important;line-height:30px!important;color:var(--ca-ink)!important;background:#fff;font-size:13px!important;font-weight:400!important}.arco-select-option-selected{background:var(--ca-surface-subtle)!important;font-weight:400!important}.arco-select-option-hover,.arco-select-option:hover{background:var(--ca-popover-hover)!important}.arco-select-option-disabled{color:var(--ca-disabled-ink)!important}
.arco-select-option-content{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.arco-select-popup .arco-empty{font-size:13px}
.arco-select-optgroup-label,.arco-select-popup .arco-select-group-title{padding:5px 12px;color:var(--ca-ink-3);font-size:11px;background:var(--ca-surface-subtle)}
.ui-select-recommendation{padding:8px 10px;border-bottom:1px solid var(--ca-line);background:var(--ca-surface-subtle);color:var(--ca-ink);font-size:12px}.ui-select-recommendation small{display:block;margin-bottom:3px;color:var(--ca-ink-3)}.ui-select-recommendation-row{display:flex;align-items:center;justify-content:space-between;gap:8px}.ui-select-recommendation-row span{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.ui-select-recommendation-row button{flex:none;padding:2px 4px;border:0;background:transparent;color:var(--ca-primary);font:inherit;cursor:pointer}
`;

export const emptyCss = `:host{display:flex;align-items:center;justify-content:center;width:100%;height:100%;font:13px Arial,"PingFang SC","Microsoft YaHei",sans-serif;color:var(--ca-ink)}.arco-empty{padding:0}.arco-empty .arco-empty-wrapper{color:var(--ca-ink-3)}.arco-empty .arco-empty-image{font-size:56px;line-height:1;margin-bottom:12px}.arco-empty .arco-icon{width:1em;height:1em}.arco-empty .arco-empty-description{font-size:13px;color:var(--ca-ink-2)}.inv-empty-copy{display:flex;flex-direction:column;align-items:center;gap:6px}.inv-empty-copy strong{font-size:15px;line-height:22px;font-weight:600;color:var(--ca-ink)}.inv-empty-copy span{line-height:20px;color:var(--ca-ink-2)}`;
export const candidateMenuCss = `#portal :is(.arco-select-popup,.arco-tree-select-popup){background:var(--erp-candidate-surface,#fff)}#portal .arco-select-popup .arco-select-option-wrapper,#portal .arco-select-popup .arco-select-option{block-size:var(--erp-candidate-row-height,32px)!important;min-block-size:var(--erp-candidate-row-height,32px)!important;max-block-size:var(--erp-candidate-row-height,32px)!important}#portal .arco-select-popup .arco-select-option{line-height:var(--erp-candidate-row-height,32px)!important}#portal .arco-tree-select-popup .arco-tree-node{box-sizing:border-box;min-block-size:var(--erp-candidate-row-height,32px)}`;
export const ExpandCaret = ({ direction }: { readonly direction: 'down' | 'up' | 'right' }) => <svg aria-hidden="true" focusable="false" data-expand-caret={direction} width="8" height="8" viewBox="0 0 8 8" style={{ flexShrink: 0, verticalAlign: 'middle' }}><path d="M.5 2h7L4 6Z" transform={direction === 'up' ? 'rotate(180 4 4)' : direction === 'right' ? 'rotate(-90 4 4)' : undefined} fill="currentColor" /></svg>;
export interface FilterTreeNode { readonly key:string; readonly value:string; readonly title:string; readonly disabled?:boolean; readonly children?:readonly FilterTreeNode[]; }
export interface FilterMultiSelectProps {
 readonly portal:HTMLElement; readonly host:HTMLElement; readonly label:string; readonly ariaLabel?:string; readonly allLabel:string;
 readonly searchPlaceholder?:string; readonly countUnit?:string; readonly summaryUnit?:string; readonly selected:readonly Selection[];
 readonly items:readonly FilterChoice[]; readonly treeNodes?:readonly FilterTreeNode[]; readonly totalCount:number|null; readonly search:string;
 readonly searchMaxLength?:number; readonly loading?:boolean; readonly disabled?:boolean; readonly maxSelections?:number; readonly resetEpoch?:number;
 readonly emptyMessage?:string; readonly status?:ReactNode; readonly footer?:ReactNode;
 readonly onOpenChange?:(open:boolean)=>void; readonly onSearchChange:(value:string)=>void; readonly onLoadMore?:()=>void;
 readonly onLoadAllMatches?:(search:string,signal:AbortSignal,mode:'select'|'deselect')=>Promise<readonly FilterChoice[]>;
 readonly onChange:(next:readonly Selection[]|null)=>void; readonly onError?:(message:string)=>void; readonly onUnhandledError?:(error:unknown)=>void;
}
type PopupBox={readonly left:number;readonly width:number;readonly top?:number;readonly bottom?:number};
function computePopupBox(host:HTMLElement):PopupBox{
 const r=host.getBoundingClientRect(),vw=window.innerWidth||1280,vh=window.innerHeight||800;
 const width=Math.min(Math.max(r.width,312),Math.max(180,vw-16)),left=Math.max(8,Math.min(r.left,vw-width-8));
 return vh-r.bottom-8<220&&r.top-8>vh-r.bottom-8?{left,width,bottom:Math.max(8,vh-r.top+4)}:{left,width,top:Math.max(8,r.bottom+4)};
}
function highlightMatch(text:string,term:string):ReactNode{
 if(!term)return text;
 const lt=text.toLocaleLowerCase(),lq=term.toLocaleLowerCase();let start=0,idx=lt.indexOf(lq,start);
 if(idx===-1)return text;
 const parts:ReactNode[]=[];
 while(idx!==-1){if(idx>start)parts.push(text.slice(start,idx));parts.push(<mark key={idx} className="fms-hit">{text.slice(idx,idx+term.length)}</mark>);start=idx+term.length;idx=lt.indexOf(lq,start);}
 if(start<text.length)parts.push(text.slice(start));return parts;
}
const CheckboxGlyph=({checked}:{checked:boolean})=><span className={checked?'fms-box fms-box-checked':'fms-box'} aria-hidden="true">{checked&&<svg viewBox="0 0 12 12" width="10" height="10" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M2.2 6.2L4.9 8.9 9.8 3.3"/></svg>}</span>;
export function FilterMultiSelect(p:FilterMultiSelectProps){
 const [open,setOpen]=useState(false),[box,setBox]=useState<PopupBox>(()=>computePopupBox(p.host)),[pinnedIds,setPinnedIds]=useState<ReadonlySet<string>>(()=>new Set()),[expanded,setExpanded]=useState<ReadonlySet<string>>(()=>new Set()),[batchBusy,setBatchBusy]=useState<'select'|'deselect'|null>(null),[resolvedMatches,setResolvedMatches]=useState<{search:string;items:readonly FilterChoice[]}|null>(null);
 const triggerBtnRef=useRef<HTMLButtonElement|null>(null),searchRef=useRef<HTMLInputElement|null>(null),popupRef=useRef<HTMLDivElement|null>(null),batchAbortRef=useRef<AbortController|null>(null),batchGenRef=useRef(0),focusFrameRef=useRef<number|null>(null),prevTrimmedRef=useRef(''),latest=useRef(p);latest.current=p;
 const trimmed=p.search.trim(),maxSelections=p.maxSelections??Infinity,searchMaxLength=p.searchMaxLength??200,countUnit=p.countUnit??'项',summaryUnit=p.summaryUnit??'项';
 const selectedIds=useMemo(()=>new Set(p.selected.map(i=>i.id)),[p.selected]),selectedOrNull:readonly Selection[]|null=p.selected.length>0?p.selected:null;
 const cancelBatch=()=>{batchGenRef.current++;batchAbortRef.current?.abort();batchAbortRef.current=null;setBatchBusy(null);};
 const closePopup=(restoreFocus=false)=>{cancelBatch();if(focusFrameRef.current!==null){cancelAnimationFrame(focusFrameRef.current);focusFrameRef.current=null;}setOpen(false);if(latest.current.search!=='')latest.current.onSearchChange('');latest.current.onOpenChange?.(false);if(restoreFocus)triggerBtnRef.current?.focus({preventScroll:true});};
 const openPopup=()=>{if(p.disabled)return;cancelBatch();setPinnedIds(new Set(p.selected.map(i=>i.id)));if(p.treeNodes?.length){const next=new Set<string>();for(const r of p.treeNodes)if(r.children?.some(c=>selectedIds.has(c.value)))next.add(r.key);setExpanded(next);}setBox(computePopupBox(p.host));setOpen(true);p.onOpenChange?.(true);focusFrameRef.current=requestAnimationFrame(()=>{focusFrameRef.current=null;searchRef.current?.focus({preventScroll:true});});};
 useEffect(()=>{if(open&&prevTrimmedRef.current!==''&&trimmed==='')setPinnedIds(new Set(latest.current.selected.map(i=>i.id)));prevTrimmedRef.current=trimmed;},[open,trimmed]);
 useEffect(()=>{cancelBatch();setResolvedMatches(null);},[trimmed,p.resetEpoch,p.totalCount,open]);
 useEffect(()=>{if(p.resetEpoch!==undefined&&open)closePopup(false);},[p.resetEpoch]);
 useEffect(()=>{if(p.disabled&&open)closePopup(false);},[p.disabled,open]);
 useEffect(()=>()=>{batchGenRef.current++;batchAbortRef.current?.abort();if(focusFrameRef.current!==null)cancelAnimationFrame(focusFrameRef.current);},[]);
 useEffect(()=>{if(!open||!p.treeNodes?.length||selectedIds.size===0)return;setExpanded(old=>{let changed=false;const next=new Set(old);for(const r of p.treeNodes!)if(r.children?.some(c=>selectedIds.has(c.value))&&!next.has(r.key)){next.add(r.key);changed=true;}return changed?next:old;});},[open,p.treeNodes,selectedIds]);
 useLayoutEffect(()=>{
  if(!open)return;const sync=()=>setBox(computePopupBox(p.host));sync();
  const onPointer=(e:PointerEvent)=>{const path=typeof e.composedPath==='function'?e.composedPath():[];if(path.includes(p.host)||(popupRef.current&&path.includes(popupRef.current)))return;closePopup(false);};
  const onKey=(e:KeyboardEvent)=>{if(e.key==='Escape'){e.preventDefault();closePopup(true);}};
  const onScroll=(e:Event)=>{if(popupRef.current&&e.target instanceof Node&&popupRef.current.contains(e.target))return;sync();};
  document.addEventListener('pointerdown',onPointer,true);document.addEventListener('keydown',onKey,true);window.addEventListener('resize',sync);window.addEventListener('scroll',onScroll,true);
  return()=>{document.removeEventListener('pointerdown',onPointer,true);document.removeEventListener('keydown',onKey,true);window.removeEventListener('resize',sync);window.removeEventListener('scroll',onScroll,true);};
 },[open,p.host]);
 const orderedFlat=useMemo(()=>p.treeNodes?[]:trimmed?p.items:orderPinnedFilterItems(p.items,p.selected,pinnedIds),[p.treeNodes,trimmed,p.items,p.selected,pinnedIds]);
 const loadedMatches=useMemo<readonly FilterChoice[]>(()=>!trimmed?[]:p.items.filter(i=>!i.disabled),[trimmed,p.items]);
 const hasResolved=!!trimmed&&resolvedMatches?.search===trimmed;
 const activeMatches=hasResolved?resolvedMatches!.items:loadedMatches;
 const matchesComplete=!trimmed?true:hasResolved||p.totalCount===null||p.items.length>=p.totalCount||!p.onLoadAllMatches;
 const matchActionCount=trimmed?(matchesComplete?activeMatches.length:(p.totalCount??activeMatches.length)):0;
 const allMatchesSelected=trimmed&&matchesComplete&&areAllMatchedSelected(selectedOrNull,activeMatches);
 const canBatchDeselect=!!trimmed&&p.selected.length>0;
 const commitRestoreAll=()=>{cancelBatch();p.onChange(null);};
 const commitToggleItem=(item:FilterChoice)=>{if(item.disabled)return;cancelBatch();try{p.onChange(toggleFilterItem(selectedOrNull,item,maxSelections));}catch(e){if(e instanceof SelectionBudgetError)p.onError?.(e.message);else p.onUnhandledError?.(e);}};
 const commitBatchMatches=async(mode:'select'|'deselect')=>{
  if(!trimmed||batchBusy!==null||matchActionCount<=0)return;
  const apply=(cur:readonly Selection[]|null,list:readonly FilterChoice[])=>mode==='deselect'?deselectAllMatchedItems(cur,list):selectAllMatchedItems(cur,list,maxSelections);
  if(matchesComplete||!p.onLoadAllMatches){try{p.onChange(apply(selectedOrNull,activeMatches));}catch(e){if(e instanceof SelectionBudgetError)p.onError?.(e.message);else p.onUnhandledError?.(e);}return;}
  cancelBatch();const gen=++batchGenRef.current,controller=new AbortController();batchAbortRef.current=controller;setBatchBusy(mode);
  try{
   const full=await p.onLoadAllMatches(trimmed,controller.signal,mode);
   if(controller.signal.aborted||batchGenRef.current!==gen)return;
   const enabled=full.filter(i=>!i.disabled),cur=latest.current.selected.length>0?latest.current.selected:null;
   setResolvedMatches({search:trimmed,items:enabled});
   latest.current.onChange(apply(cur,enabled));
  }catch(e){if(controller.signal.aborted||batchGenRef.current!==gen)return;if(e instanceof SelectionBudgetError)latest.current.onError?.(e.message);else if(latest.current.onUnhandledError)latest.current.onUnhandledError(e);else latest.current.onError?.('读取匹配项失败，当前选择已保留，请重试。');}
  finally{if(batchAbortRef.current===controller){batchAbortRef.current=null;setBatchBusy(null);}}
 };
 const first=p.selected[0],hasRows=p.treeNodes?p.treeNodes.length>0:orderedFlat.length>0;
 const triggerClass=['fms-trigger',p.selected.length>0?'fms-trigger-active':'',open?'fms-trigger-open':'',p.disabled?'fms-trigger-disabled':''].filter(Boolean).join(' ');
 const popupStyle:React.CSSProperties={left:`${box.left}px`,width:`${box.width}px`,...(box.top!==undefined?{top:`${box.top}px`}:{}),...(box.bottom!==undefined?{bottom:`${box.bottom}px`}:{})};
 return <>
  <div className={triggerClass}>
   <button ref={triggerBtnRef} type="button" className="fms-trigger-btn" aria-label={p.ariaLabel??`${p.label}，多选`} aria-haspopup="listbox" aria-expanded={open} disabled={p.disabled===true} onClick={()=>open?closePopup(false):openPopup()}>
    <span className="fms-trigger-label" title={p.selected.length>0?p.selected.map(x=>x.label).join('、'):p.allLabel}>{p.selected.length===0?<span className="fms-placeholder">{p.allLabel}</span>:p.selected.length===1&&first?<span className="fms-single">{first.label}</span>:first?<><span className="fms-first">{first.label}</span><span className="fms-rest">{` 等 ${p.selected.length} ${summaryUnit}`}</span></>:null}</span>
    {(p.selected.length===0||p.disabled)&&<span className="fms-caret" aria-hidden="true"><svg viewBox="0 0 12 12" width="12" height="12" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">{open?<path d="M2.5 7.5L6 4l3.5 3.5"/>:<path d="M2.5 4.5L6 8l3.5-3.5"/>}</svg></span>}
   </button>
   {p.selected.length>0&&!p.disabled&&<button type="button" className="fms-trigger-clear" aria-label={`恢复${p.allLabel}`} title={`恢复${p.allLabel}`} onMouseDown={e=>e.preventDefault()} onClick={e=>{e.stopPropagation();commitRestoreAll();}}><svg viewBox="0 0 14 14" width="14" height="14" aria-hidden="true"><circle cx="7" cy="7" r="6.5" fill="currentColor"/><path d="M4.6 4.6l4.8 4.8M9.4 4.6l-4.8 4.8" stroke="#fff" strokeWidth="1.4" strokeLinecap="round"/></svg></button>}
  </div>
  {open&&createPortal(<div ref={popupRef} className="fms-popup" style={popupStyle} role="dialog" aria-label={`${p.label}筛选`}>
   <div className="fms-search-wrap">
    <input ref={searchRef} type="text" className="fms-search-input" autoComplete="off" value={p.search} maxLength={searchMaxLength} placeholder={p.searchPlaceholder??`搜索${p.label}…`} aria-label={`搜索${p.label}`} onChange={e=>p.onSearchChange(sanitizeFilterSearch(e.target.value,searchMaxLength))}/>
    {p.search?<button type="button" className="fms-search-clear" aria-label="清空搜索词" onMouseDown={e=>e.preventDefault()} onClick={()=>{p.onSearchChange('');searchRef.current?.focus({preventScroll:true});}}><svg viewBox="0 0 14 14" width="14" height="14" aria-hidden="true"><circle cx="7" cy="7" r="6.5" fill="currentColor"/><path d="M4.6 4.6l4.8 4.8M9.4 4.6l-4.8 4.8" stroke="#fff" strokeWidth="1.4" strokeLinecap="round"/></svg></button>
    :<span className="fms-search-icon" aria-hidden="true"><svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round"><circle cx="7" cy="7" r="4.8"/><path d="M10.7 10.7L14 14"/></svg></span>}
   </div>
   <div className="fms-toolbar">
    {!trimmed?(p.selected.length===0?<><span>{p.totalCount!==null?`共 ${p.totalCount} ${countUnit}`:p.loading?'正在读取…':'请选择'}</span><span>当前：全部</span></>:<><span>{`已选 ${p.selected.length} 项`}</span><button type="button" className="fms-link-btn" onMouseDown={e=>e.preventDefault()} onClick={commitRestoreAll}>恢复全部</button></>)
     :<><span>{p.totalCount!==null?`匹配 ${p.totalCount} 项`:p.loading?'正在搜索…':'搜索结果'}</span>{matchActionCount>0&&<span className="fms-toolbar-actions">{batchBusy?<button type="button" className="fms-link-btn" disabled>{batchBusy==='deselect'?'正在取消…':'正在选中…'}</button>:matchesComplete?<button type="button" className="fms-link-btn" disabled={p.loading===true} onMouseDown={e=>e.preventDefault()} onClick={()=>void commitBatchMatches(allMatchesSelected?'deselect':'select')}>{allMatchesSelected?`取消这 ${matchActionCount} 项`:`全选这 ${matchActionCount} 项`}</button>:<><button type="button" className="fms-link-btn" disabled={p.loading===true} onMouseDown={e=>e.preventDefault()} onClick={()=>void commitBatchMatches('select')}>{`全选这 ${matchActionCount} 项`}</button>{canBatchDeselect&&<button type="button" className="fms-link-btn" disabled={p.loading===true} onMouseDown={e=>e.preventDefault()} onClick={()=>void commitBatchMatches('deselect')}>{`取消这 ${matchActionCount} 项`}</button>}</>}</span>}</>}
   </div>
   <div className="fms-list" role="listbox" aria-multiselectable="true" onScroll={e=>{if(!p.onLoadMore)return;const el=e.currentTarget;if(el.clientHeight>0&&el.scrollHeight-el.scrollTop-el.clientHeight<48)p.onLoadMore();}}>
    {!trimmed&&<><button type="button" role="option" aria-selected={p.selected.length===0} className={p.selected.length===0?'fms-row fms-row-selected':'fms-row'} onClick={commitRestoreAll}><CheckboxGlyph checked={p.selected.length===0}/><span className="fms-row-label">{p.allLabel}</span></button><div className="fms-divider"/></>}
    {p.treeNodes?p.treeNodes.map(root=>{const hasC=!!root.children?.length,exp=!!trimmed||expanded.has(root.key),rc=selectedIds.has(root.value);return <div key={root.key} className="fms-tree-group"><div className={rc?'fms-row fms-tree-row fms-row-selected':'fms-row fms-tree-row'}>{hasC?<button type="button" className="fms-tree-toggle" aria-label={exp?`收起${root.title}`:`展开${root.title}`} aria-expanded={exp} onClick={()=>setExpanded(old=>{const n=new Set(old);if(n.has(root.key))n.delete(root.key);else n.add(root.key);return n;})}><svg viewBox="0 0 12 12" width="11" height="11" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">{exp?<path d="M2.5 4.5L6 8l3.5-3.5"/>:<path d="M4.5 2.5L8 6l-3.5 3.5"/>}</svg></button>:<span className="fms-tree-spacer" aria-hidden="true"/>}<button type="button" role="option" aria-selected={rc} disabled={root.disabled===true} className="fms-tree-pick" onClick={()=>commitToggleItem({id:root.value,label:root.title,...(root.disabled?{disabled:true}:{})})}><CheckboxGlyph checked={rc}/><span className="fms-row-label" title={root.title}>{highlightMatch(root.title,trimmed)}</span></button></div>{hasC&&exp&&root.children!.map(child=>{const cc=selectedIds.has(child.value);return <button key={child.key} type="button" role="option" aria-selected={cc} disabled={child.disabled===true} className={cc?'fms-row fms-tree-child fms-row-selected':'fms-row fms-tree-child'} onClick={()=>commitToggleItem({id:child.value,label:child.title,...(child.disabled?{disabled:true}:{})})}><CheckboxGlyph checked={cc}/><span className="fms-row-label" title={child.title}>{highlightMatch(child.title,trimmed)}</span></button>;})}</div>;})
     :orderedFlat.map(item=>{const c=selectedIds.has(item.id),dis='disabled'in item&&item.disabled===true;return <button key={item.id} type="button" role="option" aria-selected={c} disabled={dis} className={c?'fms-row fms-row-selected':'fms-row'} onClick={()=>commitToggleItem(item)}><CheckboxGlyph checked={c}/><span className="fms-row-label" title={item.label}>{highlightMatch(item.label,trimmed)}</span></button>;})}
    {!hasRows&&!p.loading&&!p.status&&p.emptyMessage&&<div className="inv-filter-empty">{p.emptyMessage}</div>}
    {p.status}{p.footer}
   </div>
   {trimmed&&hasRows&&<div className="fms-search-note">关闭面板后自动清空搜索词</div>}
  </div>,p.portal)}
 </>;
}
export type CandidateScrollParameters = { search: string; page: number };
type CandidatePage<T> = { readonly page: number; readonly items: readonly T[]; readonly exactTotal?: string | bigint; readonly total?: number };
const totalOf = (p: CandidatePage<unknown>) => BigInt(p.exactTotal ?? p.total ?? 0);
export const mergeCandidateRows = <T extends { readonly id: string }>(prior: readonly T[], next: readonly T[]): readonly T[] => [...new Map([...prior, ...next].map(r => [r.id, r])).values()];
export function candidateQuery<T extends { readonly id: string }, D extends CandidatePage<T>>(scope: ReadScope, execute: (read: QueryRead<CandidateScrollParameters>) => Promise<D>) {
  const query: LatestQuery<CandidateScrollParameters, D> = new LatestQuery({ scope, execute: async read => {
    const prev = query.getSnapshot().success, data = await execute(read);
    if (read.parameters.page === 1) return data;
    if (!prev || prev.parameters.search !== read.parameters.search || prev.data.page + 1 !== data.page) throw Error('Candidate page is no longer current');
    return { ...data, items: mergeCandidateRows(prev.data.items, data.items) };
  } });
  return query;
}
const idle = { phase: 'idle' as const, request: null, success: null, error: null }, getIdle = () => idle, neverSub = () => () => {};
export function useCandidateScroll<D extends CandidatePage<{ readonly id: string }>>(query: LatestQuery<CandidateScrollParameters, D> | null) {
  const state = useSyncExternalStore(query?.subscribe ?? neverSub, query?.getSnapshot ?? getIdle, query?.getSnapshot ?? getIdle);
  useEffect(() => () => query?.dispose(), [query]);
  const current = (s: typeof state) => s.request && s.success?.parameters.search === s.request.parameters.search && (s.request.parameters.page > 1 || s.phase === 'success') ? s.success.data : undefined;
  const run = (search = '') => void query?.run({ search, page: 1 });
  const next = () => { if (!query) return; const live = query.getSnapshot(), data = current(live); if (live.phase === 'success' && data && BigInt(data.page) * 20n < totalOf(data)) void query.run({ search: live.success!.parameters.search, page: data.page + 1 }); };
  const retry = () => { const live = query?.getSnapshot(); if (live?.phase === 'error' && live.request) void query!.run(live.request.parameters); };
  return { state, data: current(state), run, next, retry };
}
export function scrollCandidateEnd(target: unknown, next: () => void) {
  if (target instanceof HTMLElement && target.clientHeight > 0 && target.scrollHeight > target.clientHeight && target.scrollHeight - target.scrollTop - target.clientHeight <= 24) next();
}
export function CandidateScrollStatus({ phase, hasRows, retry, message }: { phase: string | undefined; hasRows: boolean; retry: () => void; message: string }) {
  return phase === 'error' ? <div className="inv-filter-tools" role="alert">{message} <button type="button" className="btn" onMouseDown={e => e.preventDefault()} onClick={retry}>重试</button></div> : hasRows && phase === 'loading' ? <div className="inv-filter-tools" role="status">正在加载更多…</div> : null;
}
const arcoCssText = typeof arcoCss === 'string' ? arcoCss : '';
const sourceArcoCss=arcoCssText.replace(/\bbody\s*\{/g,':host {');
const sourceSheets=new WeakMap<Document,Map<string,CSSStyleSheet>>();
function sharedSourceSheet(doc:Document,css:string):CSSStyleSheet {
 let sheets=sourceSheets.get(doc);if(!sheets){sheets=new Map();sourceSheets.set(doc,sheets);}
 let sheet=sheets.get(css);if(!sheet){sheet=new doc.defaultView!.CSSStyleSheet();sheet.replaceSync(css);sheets.set(css,sheet);}return sheet;
}
export function SourceControl(p:{css:string;attributes?:Record<string,string>;children:(portal:HTMLElement,host:HTMLElement)=>ReactNode}) {
 const host=useRef<HTMLDivElement>(null),[nodes,setNodes]=useState<{app:HTMLElement;portal:HTMLElement;host:HTMLElement}|null>(null);
 useLayoutEffect(()=>{
  const el=host.current!,doc=el.ownerDocument,shadow=el.shadowRoot??el.attachShadow({mode:'open'}),app=doc.createElement('div'),portal=doc.createElement('div');
  const controlCss=p.css+candidateMenuCss;
  let releaseStyles:()=>void;
  if('adoptedStyleSheets' in shadow&&typeof doc.defaultView?.CSSStyleSheet.prototype.replaceSync==='function'){
   const sheets=[sharedSourceSheet(doc,sourceArcoCss),sharedSourceSheet(doc,controlCss)];
   shadow.adoptedStyleSheets=[...shadow.adoptedStyleSheets,...sheets];
   releaseStyles=()=>{shadow.adoptedStyleSheets=shadow.adoptedStyleSheets.filter(sheet=>!sheets.includes(sheet));};
  }else{
   const style=doc.createElement('style'),local=doc.createElement('style');style.textContent=sourceArcoCss;local.textContent=controlCss;shadow.append(style,local);releaseStyles=()=>{style.remove();local.remove();};
  }
  app.id='root';portal.id='portal';shadow.append(app,portal);setNodes({app,portal,host:el});
  return()=>{releaseStyles();app.remove();portal.remove();};
 },[p.css]);
 return <div ref={host} {...p.attributes}>{nodes&&createPortal(p.children(nodes.portal,nodes.host),nodes.app)}</div>;
}
export function SourceEmpty(p:{title:string;description:string}) {return <div id="inventory-arco-empty" className="iw-empty-host"><SourceControl css={emptyCss}>{()=> <Empty description={<div className="inv-empty-copy"><strong>{p.title}</strong><span>{p.description}</span></div>}/>}</SourceControl></div>;}
interface SingleChoiceProps {label:string;value:string;items:readonly {value:string;label:string}[];change:(value:string)=>void;pagination?:boolean;disabled?:boolean;searchable?:boolean}
export function SingleChoice(p:SingleChoiceProps){return <SourceControl css={singleCss}>{portal=><SingleChoiceContent {...p} portal={portal}/>}</SourceControl>;}
function SingleChoiceContent(p:SingleChoiceProps&{portal:HTMLElement}){
 const [open,setOpen]=useState(false),[mounted,setMounted]=useState(false),[,refreshPortal]=useReducer(value=>value+1,0);
 useEffect(()=>{setMounted(true);},[]);
 useEffect(()=>{if(p.disabled)setOpen(false);},[p.disabled]);
 useEffect(()=>{if(!mounted||!open||p.disabled)return;let active=true;queueMicrotask(()=>{if(active)refreshPortal();});return()=>{active=false;};},[mounted,open,p.disabled]);
 return <Select disabled={!!p.disabled} className={p.pagination?'ui-page-size-select':'ui-flat-select'} aria-label={p.label} value={p.value} options={p.items.map(x=>({...x}))} showSearch={!!p.searchable} {...(!p.pagination&&!p.disabled?{renderFormat:(_option:unknown,value:unknown)=>{const selected=p.items.find(item=>item.value===value);return selected?.value?<span className="ui-single-tag">{selected.label}</span>:selected?.label??'';}}:{})} filterOption={(input,option)=>String((option.props as {children?:unknown;label?:unknown}).children??(option.props as {label?:unknown}).label??'').toLocaleLowerCase().includes(input.trim().toLocaleLowerCase())} getPopupContainer={()=>p.portal} triggerProps={{position:'bl'}} popupVisible={mounted&&open&&!p.disabled} onVisibleChange={setOpen} unmountOnExit onChange={value=>{p.change(value);setOpen(false);}}/>;
}
export interface PaginationProps {documentNavigation?:boolean;documentNavigationLabel?:string;page:number;size:number;total:number|bigint|null;change:(page:number)=>void;sizeChange?:(size:number)=>void;ledger?:boolean;busy?:boolean;unit?:'款'|'张'|'条';pageSizes?:readonly number[];className?:string;selectLabel?:string;summary?:ReactNode}
export function Pagination(p:PaginationProps){
 const unit=p.unit??'款',sizes=p.pageSizes??[100,200,500];
 const total=BigInt(p.total??0),pages=(total+BigInt(p.size)-1n)/BigInt(p.size)||1n;const [jump,setJump]=useState(String(p.page));useEffect(()=>setJump(String(p.page)),[p.page]);const nums=[...new Set([1,p.page-1,p.page,p.page+1,...(pages<=BigInt(Number.MAX_SAFE_INTEGER)?[Number(pages)]:[])])].filter(x=>x>=1&&BigInt(x)<=pages).sort((a,b)=>a-b);let previous=0;
 const go=()=>{if(p.busy||!/^\d+$/.test(jump))return;const requested=BigInt(jump),target=requested<1n?1n:requested>pages?pages:requested;if(target<=BigInt(Number.MAX_SAFE_INTEGER)){setJump(String(target));p.change(Number(target));}};
 const hasSummary=!p.ledger&&p.summary!==undefined&&p.summary!==null&&p.summary!==false;
 return <div className={['iw-pagination',hasSummary?'iw-pagination-with-summary':'',p.className].filter(Boolean).join(' ')}>
 {!p.ledger&&<div className="ui-single-host"><SingleChoice pagination label={p.selectLabel??'每页商品款数'} disabled={p.busy||!p.sizeChange} value={String(p.size)} items={sizes.map(x=>({value:String(x),label:x+unit+'/页'}))} change={x=>p.sizeChange?.(Number(x))}/></div>}
 {!p.ledger&&p.total!==null&&<span>共 {String(total)} {unit}</span>}
 {hasSummary&&<div className="iw-pagination-summary" role="status">{p.summary}</div>}
 {p.total!==null&&(pages>1n||p.documentNavigation)&&<div className="actions" role={p.documentNavigation?'navigation':undefined} aria-label={p.documentNavigation?(p.documentNavigationLabel??'销货单列表分页'):undefined}><button className="btn iw-page-arrow" aria-label="上一页" disabled={p.busy||p.page<=1} onClick={()=>p.change(p.page-1)}>{p.documentNavigation?'上一页':'‹'}</button>{nums.map(n=>{const gap=n-previous>1;previous=n;return <Fragment key={n}>{gap&&<span className="iw-page-ellipsis">…</span>}<button className="btn iw-page-number" aria-label={'第'+n+'页'} aria-current={n===p.page?'page':undefined} disabled={p.busy||p.documentNavigation&&total===0n} onClick={()=>p.change(n)}>{n}</button></Fragment>;})}<button className="btn iw-page-arrow" aria-label="下一页" disabled={p.busy||BigInt(p.page)>=pages} onClick={()=>p.change(p.page+1)}>{p.documentNavigation?'下一页':'›'}</button>{p.documentNavigation&&<span>第 {p.page} / {String(pages)} 页</span>}{!p.ledger&&!p.documentNavigation&&<><label className="iw-jump">跳至 <input type="text" inputMode="numeric" aria-label="目标页码" value={jump} onChange={e=>setJump(e.target.value)} onKeyDown={event=>{
   if(event.key!=='Enter'||event.nativeEvent.isComposing||event.nativeEvent.keyCode===229)return;
   event.preventDefault();
   go();
 }}/> 页</label><button className="btn iw-jump-go" disabled={p.busy} onClick={go}>跳转</button></>}</div>}
 </div>;
}
const categoryCss = `
:host{display:block;min-width:0;width:100%;font:13px Arial,"PingFang SC","Microsoft YaHei",sans-serif;color:var(--ca-ink);--arcoblue-6:var(--ca-primary-rgb);--primary-6:var(--ca-primary-rgb);--color-text-1:var(--ca-ink);--color-text-2:var(--ca-ink-2);--color-border-2:var(--ca-control-border)}
#root{width:100%;min-width:0}#portal{position:fixed;inset:0;z-index:1600;pointer-events:none}#portal>*{pointer-events:auto}
.arco-select,.arco-cascader,.arco-input-wrapper{width:100%;font-size:13px}
.arco-select-view,.arco-cascader-view,.arco-input-wrapper{box-sizing:border-box;min-height:32px;height:32px;border:1px solid transparent!important;border-radius:var(--ca-radius-control)!important;background:var(--ca-surface-muted)!important;box-shadow:none!important}
.arco-select:hover .arco-select-view,.arco-cascader:hover .arco-cascader-view,.arco-input-wrapper:hover{border-color:var(--ca-control-border-hover)!important}
.arco-select.arco-select-focused .arco-select-view,.arco-cascader.arco-cascader-focused .arco-cascader-view,.arco-input-wrapper:focus-within{border-color:var(--ca-control-focus-border)!important;box-shadow:none!important}
.arco-select-view-input,.arco-cascader-view-input,.arco-input-inner{font-size:13px!important}
.arco-select-view-tag,.arco-input-tag-tag{height:23px;line-height:23px;background:var(--ca-surface)!important;color:var(--ca-ink)!important;border:0!important}
.arco-trigger-popup{z-index:1600;max-width:calc(100vw - 24px)}
.arco-select-popup,.arco-cascader-popup{border:1px solid var(--ca-popover-border);border-radius:var(--ca-radius-card);box-shadow:var(--ca-shadow-float);background:var(--ca-popover-bg)}
.arco-select-option,.arco-cascader-option{min-height:30px;font-size:13px}
.arco-select-option:hover,.arco-cascader-option:hover{background:var(--ca-popover-hover)}
.arco-tree{font-size:13px}.arco-tree-node{min-height:30px;color:var(--ca-ink)}.arco-tree-node:hover{background:var(--ca-surface-subtle)}.arco-tree-node-selected{background:var(--ca-primary-selected)!important;color:var(--ca-primary-ink)}.arco-tree-node-title{font-size:13px}.arco-tree-node-drag-icon{color:var(--ca-ink-3)}
.product-tree-search{margin:8px 0}.arco-input-wrapper.product-tree-search{width:100%}
`;
export const originalCategoryControlCss = arcoCssText + categoryCss;
interface PagerOptions {
 page:number; size:number; total:number; button:(text:string,action:string,extra?:string,style?:string)=>string;
 pageAction:string; prevAction:string; nextAction:string; jumpAction:string; selectId:string; jumpId:string;
 sizes?:number[]; unit?:string; selectAria?:string; className?:string; showJump?:boolean;
}
function paginationMarkup({page,size,total,button,pageAction,prevAction,nextAction,jumpAction,selectId,jumpId,sizes=[100,200,500],unit='款',selectAria='每页商品款数',className='',showJump=true}: PagerOptions){
 const pages=Math.max(1,Math.ceil(total/size)),nums=new Set([1,pages,page-1,page,page+1].filter(n=>n>=1&&n<=pages));let previous=0;
 const numbered=[...nums].sort((a,b)=>a-b).map(n=>{const gap=n-previous>1?'<span class="iw-page-ellipsis">…</span>':'';previous=n;return gap+button(String(n),pageAction,`data-page="${n}" aria-label="第${n}页" ${n===page?'aria-current="page"':''}`,'iw-page-number')}).join('');
 const options=sizes.map(n=>`<option value="${n}" ${size===n?'selected':''}>${n}${unit}/页</option>`).join('');
 return `<div class="iw-pagination ${className}"><select id="${selectId}" class="iw-select" aria-label="${selectAria}">${options}</select><span>共 ${total.toLocaleString('zh-CN')} ${unit}</span>${pages>1?`<div class="actions">${button('‹',prevAction,page<=1?'disabled':'aria-label="上一页"','iw-page-arrow')}${numbered}${button('›',nextAction,page>=pages?'disabled':'aria-label="下一页"','iw-page-arrow')}${showJump?`<label class="iw-jump">跳至 <input id="${jumpId}" type="text" inputmode="numeric" aria-label="目标页码" value="${page}"> 页</label>${button('跳转',jumpAction,'','iw-jump-go')}`:''}</div>`:''}</div>`;
}
export const renderOriginalPager = (options: Record<string, unknown>): string => paginationMarkup(options as unknown as PagerOptions);

export function mountOriginalEmpty(host: HTMLElement): () => void {
 const shadow=host.shadowRoot??host.attachShadow({mode:'open'}),style=document.createElement('style'),app=document.createElement('div');
 style.textContent=(typeof arcoEmptyCss==='string'?arcoEmptyCss:'')+emptyCss;
 shadow.append(style,app);const root=createRoot(app);root.render(<Empty description={<div className="inv-empty-copy"><strong>{host.dataset.title}</strong><span>{host.dataset.description}</span></div>}/>);
 return()=>{root.unmount();style.remove();app.remove();};
}
export const ReplicaBrand = () => <div className="brand" aria-label="奈爵服饰"><span className="brand-mark" aria-hidden="true">奈</span><span className="brand-name">奈爵服饰</span></div>;
type TabOptions<K extends string> = { label: string; items: readonly (readonly [K, string])[]; selected: K; onSelect: (key: K) => void; className: 'tabs' | 'bs-tabs' };
export type RuntimeTabs = { header: ReactNode; panel: { role: 'tabpanel'; id: string; 'aria-labelledby': string; tabIndex: 0 } };
export function useRuntimeTabs<K extends string>(options: TabOptions<K>): RuntimeTabs {
  const id = useId(), trigger = useRef<HTMLButtonElement | null>(null);
  return { header: <TabHeader {...options} id={id} trigger={trigger} />, panel: { role: 'tabpanel', id: `${id}-panel-${options.selected}`, 'aria-labelledby': `${id}-tab-${options.selected}`, tabIndex: 0 } };
}
function TabHeader<K extends string>(p: TabOptions<K> & { id: string; trigger: RefObject<HTMLButtonElement | null> }) {
  const [focused, setFocused] = useState<K | null>(null), stop = p.items.some(([k]) => k === focused) ? focused : p.selected, List = p.className === 'bs-tabs' ? 'nav' : 'div';
  return <><List className={p.className} role="tablist" aria-label={p.label} onBlur={e => { if (!e.currentTarget.contains(e.relatedTarget)) setFocused(null); }}>
    {p.items.map(([key, label], i) => <button key={key} type="button" role="tab" id={`${p.id}-tab-${key}`} aria-controls={`${p.id}-panel-${key}`} aria-selected={key === p.selected} tabIndex={key === stop ? 0 : -1} className={p.className === 'tabs' && key === p.selected ? 'active' : undefined}
      ref={node => { const prev = p.trigger.current; if (!node || !prev || prev.id !== node.id || key !== p.selected) return; p.trigger.current = null; if (!prev.isConnected && node.ownerDocument.activeElement === node.ownerDocument.body) node.focus({ preventScroll: true }); }}
      onFocus={() => setFocused(key)}
      onKeyDown={e => {
        if (e.nativeEvent.isComposing || e.altKey || e.metaKey || e.ctrlKey) return;
        const last = p.items.length - 1, target = e.key === 'ArrowRight' ? (i === last ? 0 : i + 1) : e.key === 'ArrowLeft' ? (i === 0 ? last : i - 1) : e.key === 'Home' ? 0 : e.key === 'End' ? last : -1;
        if (target < 0) return; e.preventDefault(); e.currentTarget.ownerDocument.getElementById(`${p.id}-tab-${p.items[target]![0]}`)?.focus();
      }}
      onClick={e => { if (key === p.selected) return; p.trigger.current = e.currentTarget === e.currentTarget.ownerDocument.activeElement ? e.currentTarget : null; p.onSelect(key); }}>{label}</button>)}
  </List>{p.items.filter(([k]) => k !== p.selected).map(([k]) => <div key={k} role="tabpanel" hidden id={`${p.id}-panel-${k}`} aria-labelledby={`${p.id}-tab-${k}`} />)}</>;
}
export const SettingsTabPanel = ({ tabs, children }: { tabs?: RuntimeTabs | undefined; children: ReactNode }) => tabs ? <div className="bs-tab-panel" {...tabs.panel}>{children}</div> : <>{children}</>;
interface BoundaryProps {children:ReactNode;failed:()=>void;fallback:ReactNode}
export class LeafErrorBoundary extends Component<BoundaryProps,{failed:boolean}>{
 override state={failed:false};
 static getDerivedStateFromError(){return {failed:true};}
 override componentDidCatch(){this.props.failed();}
 override render(){return this.state.failed?this.props.fallback:this.props.children;}
}
export function AsyncLeaf<P extends object>(p:{load:()=>Promise<{default:ComponentType<P>}>;scope:ReadScope;label:string;children:(Leaf:ComponentType<P>)=>ReactNode;pending?:ReactNode;recovery?:ReactNode;close?:()=>void;closeLabel?:string;failed?:()=>void;retry?:()=>boolean}){
 const [Leaf,setLeaf]=useState(()=>lazy(p.load)),[attempt,setAttempt]=useState(0),[closed,setClosed]=useState(false),[active,setActive]=useState(p.scope.active);
 useEffect(()=>{const abort=()=>setActive(false);p.scope.signal.addEventListener('abort',abort,{once:true});if(!p.scope.active)abort();return()=>p.scope.signal.removeEventListener('abort',abort);},[p.scope]);
 const retry=()=>{if(!p.scope.active||p.retry?.()===false)return;setLeaf(()=>lazy(p.load));setAttempt(value=>value+1);setClosed(false);};
 if(!active||!p.scope.active)return null;
 if(closed)return <button type="button" className="btn" onClick={retry}>重新打开{p.label}</button>;
 const fallback=<><span role="alert">{p.label}加载失败，当前输入已保留。<button type="button" className="btn" onClick={retry}>重试{p.label}</button><button type="button" className="btn" onClick={()=>{if(!p.scope.active)return;if(p.close)p.close();else setClosed(true);}}>{p.closeLabel??'关闭'}</button></span>{p.recovery}</>;
 return <LeafErrorBoundary key={attempt} failed={()=>{if(p.scope.active)p.failed?.();}} fallback={fallback}><Suspense fallback={<>{p.pending??<span role="status">正在加载{p.label}…</span>}{p.close&&<button type="button" className="btn" onClick={()=>{if(p.scope.active)p.close?.();}}>{p.closeLabel??'关闭'}</button>}</>}>{p.children(Leaf)}</Suspense></LeafErrorBoundary>;
}
export const unsavedChanges = { leaveTitle: '还没保存，要离开吗？', leaveBody: '离开后，这次改的内容不会保留。', discardTitle: '放弃这次修改吗？', discardBody: '这次改的内容不会保留。' } as const;
export const uncertainOperation = { title: '正在确认保存结果', body: '网络响应较慢，系统正在自动核对是否已保存成功；已填内容不会丢失。', check: '立即核对', retry: '重新提交' } as const;
export const showNativeModal = (dialog: HTMLDialogElement) => { if (!dialog.open) dialog.showModal(); };
export const closeNativeModal = (dialog: HTMLDialogElement) => { if (dialog.open) dialog.close(); };
export const restoreModalTrigger = (trigger: Element | null) => { if (trigger instanceof HTMLElement && trigger.isConnected) trigger.focus({ preventScroll: true }); };
type ConfirmDialogProps = { title: string; children: ReactNode; onCancel: () => void; onConfirm: () => void; cancelLabel?: string; confirmLabel?: string; confirmDisabled?: boolean; tone?: 'normal' | 'danger'; variant?: 'sales' | 'transfer' };
export function SaleDialog(p: { title: string; children: ReactNode; footer?: ReactNode; close: () => void; className?: string; variant?: 'sales' | 'transfer' }) {
  const transfer = p.variant === 'transfer', id = transfer ? 'tc-dialog' : 'sale-dialog', node = useRef<HTMLDialogElement>(null), origin = useRef<Element | null>(null);
  useLayoutEffect(() => { origin.current = document.activeElement; const d = node.current!; showNativeModal(d); d.querySelector<HTMLElement>('[data-confirm-cancel]')?.focus({ preventScroll: true }); return () => { closeNativeModal(d); restoreModalTrigger(origin.current); }; }, []);
  return <dialog ref={node} id={id} className={p.className ?? ''} aria-labelledby={id + '-title'} onCancel={e => { e.preventDefault(); p.close(); }}><header><h2 id={id + '-title'}>{p.title}</h2><button type="button" className="btn ui-icon" data-ui-icon="close" aria-label="关闭" title="关闭" onClick={p.close}><svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="m6 6 12 12M18 6 6 18"/></svg></button></header><div className={transfer ? 'tc-dialog-body' : 'sale-dialog-body'}>{p.children}</div>{p.footer && <footer>{p.footer}</footer>}</dialog>;
}
export function ConfirmDialog({ title, children, onCancel, onConfirm, cancelLabel = '取消', confirmLabel = '确定', confirmDisabled = false, tone = 'normal', variant }: ConfirmDialogProps) {
  return <SaleDialog title={title} close={onCancel} className={tone === 'danger' ? 'erp-confirm erp-confirm-danger' : 'erp-confirm'} {...(variant === undefined ? {} : { variant })} footer={<><button type="button" className="btn" data-confirm-cancel onClick={onCancel}>{cancelLabel}</button><button type="button" className={tone === 'danger' ? 'btn danger' : 'btn primary'} data-confirm-action disabled={confirmDisabled} onClick={onConfirm}>{confirmLabel}</button></>}>{children}</SaleDialog>;
}
export interface LoginViewProps { readonly username?: string; readonly remembered?: boolean; readonly message?: string; readonly passwordVisible?: boolean; readonly busy?: boolean; readonly onSubmit: FormEventHandler<HTMLFormElement>; readonly onTogglePassword: MouseEventHandler<HTMLButtonElement> }
export function LoginView({ username = '', remembered = false, message = '', passwordVisible = false, busy = false, onSubmit, onTogglePassword }: LoginViewProps) {
  const passwordId = useId();
  return <section className="login-overlay iw-arco-controls"><form className="login-panel" onSubmit={onSubmit}><ReplicaBrand /><h1>登录</h1><label>登录账号<input name="username" autoComplete="username" required autoFocus={!username} defaultValue={username} /></label><div className="login-password-field"><label htmlFor={passwordId}>密码</label><div className="login-password"><input id={passwordId} name="password" type={passwordVisible ? 'text' : 'password'} autoComplete="current-password" required autoFocus={!!username} /><button className="btn" type="button" data-show aria-label={passwordVisible ? '隐藏密码' : '显示密码'} aria-controls={passwordId} onClick={onTogglePassword}>{passwordVisible ? '隐藏' : '显示'}</button></div></div><label className="remember"><input type="checkbox" name="remember" defaultChecked={remembered} />记住账号</label><div className="basic-error" role="alert">{message}</div><button className="btn primary" disabled={busy}>{busy ? '登录中…' : '登录'}</button><p><small>忘记密码请联系管理员重置</small></p></form></section>;
}

import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import type { Selection } from '../../../../inventory/contracts.ts';
import { SelectionBudgetError, areAllMatchedSelected, deselectAllMatchedItems, orderPinnedFilterItems, sanitizeFilterSearch, selectAllMatchedItems, toggleFilterItem, type FilterChoice } from '../../../../inventory/filter-selection.ts';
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
 const width=Math.min(Math.max(r.width,280),Math.max(180,vw-16)),left=Math.max(8,Math.min(r.left,vw-width-8));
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
 const [open,setOpen]=useState(false),[allDismissed,setAllDismissed]=useState(false),[hostWidth,setHostWidth]=useState(()=>p.host.getBoundingClientRect().width||240),[box,setBox]=useState<PopupBox>(()=>computePopupBox(p.host)),[pinnedIds,setPinnedIds]=useState<ReadonlySet<string>>(()=>new Set()),[expanded,setExpanded]=useState<ReadonlySet<string>>(()=>new Set()),[batchBusy,setBatchBusy]=useState<'select'|'deselect'|null>(null),[resolvedMatches,setResolvedMatches]=useState<{search:string;items:readonly FilterChoice[]}|null>(null),[activeIdx,setActiveIdx]=useState(-1);
 const inputRef=useRef<HTMLInputElement|null>(null),popupRef=useRef<HTMLDivElement|null>(null),batchAbortRef=useRef<AbortController|null>(null),batchGenRef=useRef(0),focusFrameRef=useRef<number|null>(null),suppressFocusOpenRef=useRef(false),prevTrimmedRef=useRef(''),latest=useRef(p);latest.current=p;
 const trimmed=p.search.trim(),maxSelections=p.maxSelections??Infinity,searchMaxLength=p.searchMaxLength??200,countUnit=p.countUnit??'项',summaryUnit=p.summaryUnit??'项';
 const selectedIds=useMemo(()=>new Set(p.selected.map(i=>i.id)),[p.selected]),selectedOrNull:readonly Selection[]|null=p.selected.length>0?p.selected:null;
 const cancelBatch=()=>{batchGenRef.current++;batchAbortRef.current?.abort();batchAbortRef.current=null;setBatchBusy(null);};
 const closePopup=(restoreFocus=false)=>{cancelBatch();if(focusFrameRef.current!==null){cancelAnimationFrame(focusFrameRef.current);focusFrameRef.current=null;}setOpen(false);setAllDismissed(false);setActiveIdx(-1);if(latest.current.search!=='')latest.current.onSearchChange('');latest.current.onOpenChange?.(false);if(restoreFocus&&inputRef.current){suppressFocusOpenRef.current=true;inputRef.current.focus({preventScroll:true});queueMicrotask(()=>{suppressFocusOpenRef.current=false;});}};
 const openPopup=()=>{if(p.disabled)return;suppressFocusOpenRef.current=false;cancelBatch();setPinnedIds(new Set(p.selected.map(i=>i.id)));setActiveIdx(-1);if(p.treeNodes?.length){const next=new Set<string>();for(const r of p.treeNodes)if(r.children?.some(c=>selectedIds.has(c.value)))next.add(r.key);setExpanded(next);}setBox(computePopupBox(p.host));setOpen(true);p.onOpenChange?.(true);focusFrameRef.current=requestAnimationFrame(()=>{focusFrameRef.current=null;inputRef.current?.focus({preventScroll:true});});};
 useLayoutEffect(()=>{const syncW=()=>setHostWidth(p.host.getBoundingClientRect().width||240);syncW();if(typeof ResizeObserver==='undefined')return;const ro=new ResizeObserver(syncW);ro.observe(p.host);return()=>ro.disconnect();},[p.host]);
 useEffect(()=>{if(open&&prevTrimmedRef.current!==''&&trimmed==='')setPinnedIds(new Set(latest.current.selected.map(i=>i.id)));prevTrimmedRef.current=trimmed;},[open,trimmed]);
 useEffect(()=>{cancelBatch();setResolvedMatches(null);},[trimmed,p.resetEpoch,p.totalCount,open]);
 useEffect(()=>{if(p.resetEpoch!==undefined&&open)closePopup(false);},[p.resetEpoch]);
 useEffect(()=>{if(p.disabled&&open)closePopup(false);},[p.disabled,open]);
 useEffect(()=>{if(p.selected.length>0&&allDismissed)setAllDismissed(false);},[p.selected.length,allDismissed]);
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
 const visibleChoices=useMemo<readonly FilterChoice[]>(()=>{
  if(!p.treeNodes)return orderedFlat;
  const out:FilterChoice[]=[];
  for(const root of p.treeNodes){out.push({id:root.value,label:root.title,...(root.disabled?{disabled:true}:{})});if(root.children?.length&&(trimmed||expanded.has(root.key)))for(const child of root.children)out.push({id:child.value,label:child.title,...(child.disabled?{disabled:true}:{})});}
  return out;
 },[p.treeNodes,orderedFlat,trimmed,expanded]);
 const loadedMatches=useMemo<readonly FilterChoice[]>(()=>!trimmed?[]:p.items.filter(i=>!i.disabled),[trimmed,p.items]);
 const matchedIdSet=useMemo(()=>new Set(loadedMatches.map(i=>i.id)),[loadedMatches]);
 useEffect(()=>{
  if(!open||!trimmed){setActiveIdx(-1);return;}
  setActiveIdx(visibleChoices.findIndex(c=>!c.disabled&&matchedIdSet.has(c.id)));
 },[open,trimmed,visibleChoices,matchedIdSet]);
 const hasResolved=!!trimmed&&resolvedMatches?.search===trimmed;
 const activeMatches=hasResolved?resolvedMatches!.items:loadedMatches;
 const matchesComplete=!trimmed?true:hasResolved||p.totalCount===null||p.items.length>=p.totalCount||!p.onLoadAllMatches;
 const matchActionCount=trimmed?(matchesComplete?activeMatches.length:(p.totalCount??activeMatches.length)):0;
 const allMatchesSelected=trimmed&&matchesComplete&&areAllMatchedSelected(selectedOrNull,activeMatches);
 const canBatchDeselect=!!trimmed&&p.selected.length>0;
 const commitRestoreAll=()=>{cancelBatch();setAllDismissed(false);p.onChange(null);};
 const commitToggleItem=(item:FilterChoice)=>{if(item.disabled)return;cancelBatch();try{p.onChange(toggleFilterItem(selectedOrNull,item,maxSelections));if(latest.current.search!=='')requestAnimationFrame(()=>inputRef.current?.select());}catch(e){if(e instanceof SelectionBudgetError)p.onError?.(e.message);else p.onUnhandledError?.(e);}};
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
 const moveHighlight=(delta:1|-1)=>{
  const n=visibleChoices.length;if(n===0)return;
  for(let step=1;step<=n;step++){
   const next=activeIdx<0?(delta>0?step-1:n-step):(activeIdx+delta*step+n*step)%n;
   if(!visibleChoices[next]?.disabled){setActiveIdx(next);return;}
  }
 };
 const handleInputKeyDown=(e:React.KeyboardEvent<HTMLInputElement>)=>{
  if(e.key==='ArrowDown'){e.preventDefault();if(!open)openPopup();else moveHighlight(1);}
  else if(e.key==='ArrowUp'){e.preventDefault();if(!open)openPopup();else moveHighlight(-1);}
  else if(e.key==='Enter'&&open){const target=visibleChoices[activeIdx];if(target&&!target.disabled){e.preventDefault();commitToggleItem(target);}}
  else if(e.key==='Backspace'&&p.search===''&&!p.disabled){
   if(p.selected.length>0){e.preventDefault();cancelBatch();const next=p.selected.slice(0,-1);if(next.length===0&&open)setAllDismissed(true);p.onChange(next.length?next:null);}
   else if(!allDismissed){e.preventDefault();setAllDismissed(true);if(!open)openPopup();}
  }
  else if(e.key==='Tab'&&open){closePopup(false);}
 };
 const visibleTagLimit=useMemo(()=>{
  if(p.selected.length<=1)return 1;
  const cap=Math.min(open?2:3,p.selected.length),reserve=(open?54:0)+36;
  for(let n=cap;n>1;n--){
   const sum=p.selected.slice(0,n).reduce((acc,x)=>acc+Math.min(x.label.length*13+24,118),0)+(n-1)*4+(p.selected.length>n?28:0);
   if(sum+reserve<=hostWidth)return n;
  }
  return 1;
 },[p.selected,open,hostWidth]);
 const shownTags=p.selected.slice(0,visibleTagLimit),hiddenTagCount=p.selected.length-shownTags.length;
 const showAllTag=p.selected.length===0&&!allDismissed&&p.search==='';
 const hasRows=p.treeNodes?p.treeNodes.length>0:orderedFlat.length>0,hasTags=shownTags.length>0||showAllTag;
 const activeId=activeIdx>=0&&activeIdx<visibleChoices.length?visibleChoices[activeIdx]?.id:undefined;
 const triggerClass=['fms-trigger',hasTags?'fms-trigger-has-tags':'',open?'fms-trigger-open':'',p.disabled?'fms-trigger-disabled':''].filter(Boolean).join(' ');
 const triggerTitle=p.selected.length>0?p.selected.map(x=>x.label).join('、'):p.allLabel;
 const inputPlaceholder=showAllTag?(open?'搜索…':''):shownTags.length>0?(open?'搜索…':''):(open?(p.searchPlaceholder??`搜索${p.label}…`):p.allLabel);
 const popupStyle:React.CSSProperties={left:`${box.left}px`,width:`${box.width}px`,...(box.top!==undefined?{top:`${box.top}px`}:{}),...(box.bottom!==undefined?{bottom:`${box.bottom}px`}:{})};
 return <>
  <div className={triggerClass} title={triggerTitle}>
   <div className="fms-trigger-field" onClick={()=>{if(p.disabled)return;if(!open)openPopup();else inputRef.current?.focus({preventScroll:true});}}>
    {showAllTag&&<span className="fms-tag fms-tag-all"><span className="fms-tag-label">{p.allLabel}</span>{!p.disabled&&<button type="button" className="fms-tag-close" aria-label={`关闭${p.allLabel}`} onMouseDown={e=>e.preventDefault()} onClick={e=>{e.stopPropagation();setAllDismissed(true);if(!open)openPopup();else inputRef.current?.focus({preventScroll:true});}}>×</button>}</span>}
    {shownTags.map(tag=><span key={tag.id} className="fms-tag" title={tag.label}><span className="fms-tag-label">{tag.label}</span>{!p.disabled&&<button type="button" className="fms-tag-close" aria-label={`移除${tag.label}`} onMouseDown={e=>e.preventDefault()} onClick={e=>{e.stopPropagation();cancelBatch();const next=p.selected.filter(x=>x.id!==tag.id);if(next.length===0&&open)setAllDismissed(true);p.onChange(next.length?next:null);}}>×</button>}</span>)}
    {hiddenTagCount>0&&<span className="fms-tag-more">{`+${hiddenTagCount}`}</span>}
    <input ref={inputRef} type="text" role="combobox" className="fms-trigger-input" autoComplete="off" value={p.search} maxLength={searchMaxLength} disabled={p.disabled===true} placeholder={inputPlaceholder} aria-label={p.ariaLabel??`${p.label}，多选`} aria-haspopup="listbox" aria-expanded={open} onFocus={()=>{if(suppressFocusOpenRef.current){suppressFocusOpenRef.current=false;return;}if(!open&&!p.disabled)openPopup();}} onKeyDown={handleInputKeyDown} onChange={e=>{if(!open&&!p.disabled)openPopup();p.onSearchChange(sanitizeFilterSearch(e.target.value,searchMaxLength));}}/>
   </div>
   {p.search&&!p.disabled?<button type="button" className="fms-trigger-clear fms-search-clear-btn" aria-label="清空搜索词" title="清空搜索词" onMouseDown={e=>e.preventDefault()} onClick={e=>{e.stopPropagation();p.onSearchChange('');inputRef.current?.focus({preventScroll:true});}}><svg viewBox="0 0 14 14" width="14" height="14" aria-hidden="true"><circle cx="7" cy="7" r="6.5" fill="currentColor"/><path d="M4.6 4.6l4.8 4.8M9.4 4.6l-4.8 4.8" stroke="#fff" strokeWidth="1.4" strokeLinecap="round"/></svg></button>
    :p.selected.length>0&&!p.disabled?<button type="button" className="fms-trigger-clear" aria-label={`恢复${p.allLabel}`} title={`恢复${p.allLabel}`} onMouseDown={e=>e.preventDefault()} onClick={e=>{e.stopPropagation();commitRestoreAll();}}><svg viewBox="0 0 14 14" width="14" height="14" aria-hidden="true"><circle cx="7" cy="7" r="6.5" fill="currentColor"/><path d="M4.6 4.6l4.8 4.8M9.4 4.6l-4.8 4.8" stroke="#fff" strokeWidth="1.4" strokeLinecap="round"/></svg></button>
    :<button type="button" className="fms-trigger-toggle" tabIndex={-1} aria-label={open?`收起${p.label}列表`:`展开${p.label}列表`} disabled={p.disabled===true} onMouseDown={e=>e.preventDefault()} onClick={e=>{e.stopPropagation();if(open)closePopup(false);else openPopup();}}><span className="fms-caret" aria-hidden="true"><svg viewBox="0 0 12 12" width="12" height="12" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">{open?<path d="M2.5 7.5L6 4l3.5 3.5"/>:<path d="M2.5 4.5L6 8l3.5-3.5"/>}</svg></span></button>}
  </div>
  {open&&createPortal(<div ref={popupRef} className="fms-popup" style={popupStyle} role="dialog" aria-label={`${p.label}筛选`}>
   <div className="fms-toolbar">
    {trimmed?<>
     <span>{p.totalCount!==null?`匹配 ${p.totalCount} 项`:p.loading?'正在搜索…':'搜索结果'}</span>
     {matchActionCount>0&&<span className="fms-toolbar-actions">{batchBusy?<button type="button" className="fms-link-btn" disabled>{batchBusy==='deselect'?'正在取消…':'正在选中…'}</button>:matchesComplete?<button type="button" className="fms-link-btn" disabled={p.loading===true} onMouseDown={e=>e.preventDefault()} onClick={()=>void commitBatchMatches(allMatchesSelected?'deselect':'select')}>{allMatchesSelected?'取消全选':'全选'}</button>:<><button type="button" className="fms-link-btn" disabled={p.loading===true} onMouseDown={e=>e.preventDefault()} onClick={()=>void commitBatchMatches('select')}>全选</button>{canBatchDeselect&&<button type="button" className="fms-link-btn" disabled={p.loading===true} onMouseDown={e=>e.preventDefault()} onClick={()=>void commitBatchMatches('deselect')}>取消全选</button>}</>}</span>}
    </>:<>
     <span>{p.selected.length>0?`已选 ${p.selected.length} ${summaryUnit}`:p.totalCount!==null?`共 ${p.totalCount} ${countUnit}`:p.loading?'正在读取…':''}</span>
     <span className="fms-toolbar-actions"><button type="button" className="fms-link-btn" onMouseDown={e=>e.preventDefault()} onClick={()=>{commitRestoreAll();closePopup(false);}}>全选</button></span>
    </>}
   </div>
   <div className="fms-list" role="listbox" aria-multiselectable="true" onScroll={e=>{if(!p.onLoadMore)return;const el=e.currentTarget;if(el.clientHeight>0&&el.scrollHeight-el.scrollTop-el.clientHeight<48)p.onLoadMore();}}>
    {p.treeNodes?p.treeNodes.map(root=>{const hasC=!!root.children?.length,exp=!!trimmed||expanded.has(root.key),rc=selectedIds.has(root.value),rhi=activeId===root.value;return <div key={root.key} className="fms-tree-group"><div className={['fms-row','fms-tree-row',rc?'fms-row-selected':'',rhi?'fms-row-active':''].filter(Boolean).join(' ')}>{hasC?<button type="button" className="fms-tree-toggle" aria-label={exp?`收起${root.title}`:`展开${root.title}`} aria-expanded={exp} onMouseDown={e=>e.preventDefault()} onClick={()=>setExpanded(old=>{const n=new Set(old);if(n.has(root.key))n.delete(root.key);else n.add(root.key);return n;})}><svg viewBox="0 0 12 12" width="11" height="11" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">{exp?<path d="M2.5 4.5L6 8l3.5-3.5"/>:<path d="M4.5 2.5L8 6l-3.5 3.5"/>}</svg></button>:<span className="fms-tree-spacer" aria-hidden="true"/>}<button type="button" role="option" aria-selected={rc} disabled={root.disabled===true} className="fms-tree-pick" onMouseDown={e=>e.preventDefault()} onClick={()=>commitToggleItem({id:root.value,label:root.title,...(root.disabled?{disabled:true}:{})})}><CheckboxGlyph checked={rc}/><span className="fms-row-label" title={root.title}>{highlightMatch(root.title,trimmed)}</span></button></div>{hasC&&exp&&root.children!.map(child=>{const cc=selectedIds.has(child.value),chi=activeId===child.value;return <button key={child.key} type="button" role="option" aria-selected={cc} disabled={child.disabled===true} className={['fms-row','fms-tree-child',cc?'fms-row-selected':'',chi?'fms-row-active':''].filter(Boolean).join(' ')} onMouseDown={e=>e.preventDefault()} onClick={()=>commitToggleItem({id:child.value,label:child.title,...(child.disabled?{disabled:true}:{})})}><CheckboxGlyph checked={cc}/><span className="fms-row-label" title={child.title}>{highlightMatch(child.title,trimmed)}</span></button>;})}</div>;})
     :orderedFlat.map((item,idx)=>{const c=selectedIds.has(item.id),dis='disabled'in item&&item.disabled===true,hi=activeIdx===idx;return <button key={item.id} type="button" role="option" aria-selected={c} disabled={dis} className={['fms-row',c?'fms-row-selected':'',hi?'fms-row-active':''].filter(Boolean).join(' ')} onMouseEnter={()=>setActiveIdx(idx)} onMouseDown={e=>e.preventDefault()} onClick={()=>commitToggleItem(item)}><CheckboxGlyph checked={c}/><span className="fms-row-label" title={item.label}>{highlightMatch(item.label,trimmed)}</span></button>;})}
    {!hasRows&&!p.loading&&!p.status&&p.emptyMessage&&<div className="inv-filter-empty">{p.emptyMessage}</div>}
    {p.status}{p.footer}
   </div>
  </div>,p.portal)}
 </>;
}

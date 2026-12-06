import type { Selection } from './contracts.ts';
export class SelectionBudgetError extends Error {constructor(maximum:number){super(`最多${maximum}项，当前选择已保留。`);}}
export function assertSelectionBudget(value:readonly Selection[]|null,maximum:number):void{if(value&&new Set(value.map(item=>item.id)).size>maximum)throw new SelectionBudgetError(maximum);}
export function pasteCodes(raw:string,maximum:number,maxLength:number):string[]{if(new TextEncoder().encode(raw).byteLength>65536)throw new Error('一次粘贴的内容太多，请分批粘贴，当前选择已保留。');const codes=[...new Set(raw.split(/[\s,，;；、]+/).filter(Boolean))];if(codes.length>maximum)throw new SelectionBudgetError(maximum);if(codes.some(code=>code.length>maxLength||/[\u0000-\u001f\u007f]/.test(code)))throw new Error('款号长度或字符不符合查询要求，当前选择已保留。');return codes;}
export const ALL_FILTER_VALUE='__inventory_all__';
export type FilterChoice=Selection&{readonly disabled?:boolean};
export const sanitizeFilterSearch=(raw:string,maxLength:number):string=>raw.replace(/[\u0000-\u001f\u007f]/g,'').slice(0,maxLength);
export function toggleFilterItem(current:readonly Selection[]|null,item:FilterChoice,maxSelections=Infinity):readonly Selection[]|null{
 if(item.disabled)return current;
 const list=current??[];
 if(list.some(entry=>entry.id===item.id)){const next=list.filter(entry=>entry.id!==item.id);return next.length>0?next:null;}
 const next=[...list,{id:item.id,label:item.label}];assertSelectionBudget(next,maxSelections);return next;
}
export function areAllMatchedSelected(current:readonly Selection[]|null,matched:readonly FilterChoice[]):boolean{
 const enabled=matched.filter(item=>!item.disabled);
 if(enabled.length===0||!current||current.length===0)return false;
 const selectedIds=new Set(current.map(item=>item.id));
 return enabled.every(item=>selectedIds.has(item.id));
}
export function selectAllMatchedItems(current:readonly Selection[]|null,matched:readonly FilterChoice[],maxSelections=Infinity):readonly Selection[]|null{
 const enabled=matched.filter(item=>!item.disabled);
 if(enabled.length===0)return current;
 const list=current??[],merged=new Map<string,Selection>(list.map(entry=>[entry.id,entry]));
 for(const item of enabled)if(!merged.has(item.id))merged.set(item.id,{id:item.id,label:item.label});
 const next=[...merged.values()];assertSelectionBudget(next,maxSelections);return next.length>0?next:null;
}
export function deselectAllMatchedItems(current:readonly Selection[]|null,matched:readonly FilterChoice[]):readonly Selection[]|null{
 if(!current||current.length===0)return null;
 const ids=new Set(matched.filter(item=>!item.disabled).map(item=>item.id));
 if(ids.size===0)return current;
 const next=current.filter(item=>!ids.has(item.id));
 return next.length>0?next:null;
}
export function toggleAllMatchedItems(current:readonly Selection[]|null,matched:readonly FilterChoice[],maxSelections=Infinity):readonly Selection[]|null{
 const enabled=matched.filter(item=>!item.disabled);
 if(enabled.length===0)return current;
 return areAllMatchedSelected(current,enabled)?deselectAllMatchedItems(current,enabled):selectAllMatchedItems(current,enabled,maxSelections);
}
export function orderPinnedFilterItems<T extends FilterChoice>(items:readonly T[],selected:readonly Selection[],pinnedIds:ReadonlySet<string>):readonly (T|Selection)[]{
 const byId=new Map<string,T|Selection>(items.map(item=>[item.id,item]));
 for(const item of selected)if(!byId.has(item.id))byId.set(item.id,item);
 const ordered:(T|Selection)[]=[],seen=new Set<string>();
 for(const item of selected)if(pinnedIds.has(item.id)&&!seen.has(item.id)){const row=byId.get(item.id);if(row){ordered.push(row);seen.add(item.id);}}
 for(const id of pinnedIds)if(!seen.has(id)){const row=byId.get(id);if(row){ordered.push(row);seen.add(id);}}
 for(const item of items)if(!seen.has(item.id)){ordered.push(item);seen.add(item.id);}
 return ordered;
}

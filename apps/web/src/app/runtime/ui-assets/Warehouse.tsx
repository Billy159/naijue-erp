import React from 'react';
import {UiFilterSelect} from './filters.tsx';
import {UiSelect} from './controls.tsx';

export interface WarehouseOptions {
  warehouses: readonly {id:string;name:string;city:string;initials?:string}[];
  mainWarehouseId?:string;
  employeeWarehouseId?:string;
}

export function orderedWarehouses(options: WarehouseOptions) {
  return [...options.warehouses].sort((a, b) =>
    Number(b.id === options.employeeWarehouseId) - Number(a.id === options.employeeWarehouseId)
    || Number(b.id === options.mainWarehouseId) - Number(a.id === options.mainWarehouseId)
    || Number(b.city === '杭州') - Number(a.city === '杭州')
    || a.city.localeCompare(b.city, 'zh-CN') || a.name.localeCompare(b.name, 'zh-CN')
  );
}


export interface UiWarehousePickerProps extends WarehouseOptions {
  id?:string;
  label:string;
  /** Defaults to stable IDs. Only use name for legacy lists with unique names. */
  valueKey?:'id'|'name';
  /** Defaults to multiple for list filters; set single for document headers. */
  mode?:'multiple'|'single';
  excludeIds?:readonly string[];
  disabled?:boolean;
  placeholder?:string;
  value:string[];
  onChange:(values:string[])=>void;
  recentIds?:readonly string[];
}

export function UiWarehousePicker({id,label,value,onChange,valueKey='id',mode='multiple',excludeIds=[],disabled=false,placeholder,recentIds=[],...options}:UiWarehousePickerProps){
  const excluded=new Set(excludeIds);
  const allOrdered=orderedWarehouses(options);
  if(mode==='single'){
    const singleChoices=allOrdered.map(w=>{
      const isExcluded=excluded.has(w.id)||excluded.has(w[valueKey]);
      return {
        value:w[valueKey],
        label:w.name,
        meta:isExcluded?`已选 · ${w.city}`:w.city,
        search:[w.name,w.city,w.initials].join(' '),
        ...(w.id===options.employeeWarehouseId ? { badge:'我的仓库' } : {}),
        disabled:isExcluded,
      };
    });
    return <UiSelect {...(id ? { id } : {})} ariaLabel={label} value={value[0]??''} onChange={next=>onChange(next?[next]:[])}
      choices={singleChoices} placeholder={placeholder??`选择${label}`} disabled={disabled} allowClear showSearch />;
  }
  const ordered=allOrdered.filter(w=>!excluded.has(w.id)&&!excluded.has(w[valueKey]));
  const choices=ordered.map(w=>({
    value:w[valueKey], label:w.name, meta:w.city, search:[w.name,w.city,w.initials].join(' '),
    ...(w.id===options.employeeWarehouseId ? { badge:'我的仓库' } : {}),
  }));
  const quickValues=recentIds.filter(key=>key!==options.employeeWarehouseId)
    .flatMap(key=>ordered.filter(w=>w.id===key).map(w=>w[valueKey]));
  return <UiFilterSelect {...(id ? { id } : {})} label={label} value={value} onChange={onChange}
    choices={choices} quickValues={quickValues} searchPlaceholder="仓名 / 城市 / 首字母" placeholder={placeholder??'全部仓库'} metaTone="muted"/>;
}

type Recent = Record<string,string[]>;
function readRecent(key:string):Recent {
  try {
    const saved=JSON.parse(localStorage.getItem(key)||'{}');
    return Object.fromEntries(Object.entries(saved).filter((pair):pair is [string,string[]]=>Array.isArray(pair[1])&&pair[1].every(id=>typeof id==='string')));
  } catch { return {}; }
}

/** Supply an account-scoped key. Commit only applied queries, never tentative changes. */
export function useWarehouseHistory(key:string){
  const [state,set]=React.useState(()=>({key,recent:readRecent(key)}));
  const recent=key===state.key?state.recent:readRecent(key);
  function commit(fields:Recent){
    const next={...recent};
    for(const [field,ids] of Object.entries(fields)){
      if(ids.length && ids.length<=3)next[field]=[...new Set([...ids,...(recent[field]??[])])].slice(0,3);
    }
    set({key,recent:next});
    try {localStorage.setItem(key,JSON.stringify(next));} catch {}
  }
  return {recent,commit};
}

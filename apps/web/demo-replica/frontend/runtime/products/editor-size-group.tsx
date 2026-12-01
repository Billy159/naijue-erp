import { useEffect, useState, type ReactNode } from 'react';
import type { ProductEditorCapability } from '../../../../src/products/product-editor-contracts.ts';
import type { ReadScope } from '../../../../src/loading/read-scope.ts';
import type { DictionarySizeGroup } from '../../../../../../packages/application/src/dictionary-read-ports.ts';
import type { HttpQueryError } from '../../../../src/transport/http-query.ts';
import { useProductRead, ReadNotice } from './read.tsx';

export interface EditorSizeGroupRead {
 readonly group: DictionarySizeGroup | null;
 readonly phase: string;
 readonly retry: () => void;
 readonly cancel: () => void;
}

/** The editor owns one reader, keyed by selected group. Switching consumer tabs
 * leaves this read active; changing the group or closing the editor cancels it. */
export function EditorSizeGroupSource(p:{scope:ReadScope;reader:ProductEditorCapability['dictionaryReader'];id:string;name:string;active:boolean;denied:(e:HttpQueryError)=>void;children:(read:EditorSizeGroupRead)=>ReactNode}){
 const [started,setStarted]=useState(p.active);
 useEffect(()=>{if(p.active&&!started)setStarted(true);},[p.active,started]);
 const parameters={groupId:p.id,search:p.name};
 const {query,snapshot}=useProductRead(p.scope,async read=>{
  for(let page=1;;page++){
   read.signal.throwIfAborted();
   const data=await p.reader.readSizeGroups({...read,parameters:{search:read.parameters.search,page,pageSize:100}});
   read.signal.throwIfAborted();
   const group=data.items.find(item=>item.id===read.parameters.groupId);
   if(group)return group;
   if(page*data.pageSize>=data.total)return null;
  }
 },parameters,!!p.id&&(p.active||started),p.denied);
 return p.children({group:p.scope.active&&snapshot.phase==='success'&&snapshot.success?.parameters.groupId===p.id?snapshot.success.data:null,phase:snapshot.phase,
  retry:()=>{if(p.id)void query.run(parameters);},cancel:()=>query.cancel()});
}
export function GroupMembers(p:{active:boolean;read:EditorSizeGroupRead;children:(members:ReactNode)=>ReactNode}){
 if(!p.active)return null;
 const {group,phase,retry,cancel}=p.read;
 return p.children(<><ReadNotice phase={phase} retry={retry} cancel={cancel}/>{group&&<small className="hint">{group.sizes.map(x=>x.name).join(' / ')||'该组没有有效尺码'}</small>}{phase==='success'&&!group&&<small className="hint">所属尺码组资料未取得</small>}</>);
}

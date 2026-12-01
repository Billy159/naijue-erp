import {useEffect,useSyncExternalStore} from 'react';
import {LatestQuery,type QueryRead} from '../../../../../src/loading/latest-query.ts';
import type {ReadScope} from '../../../../../src/loading/read-scope.ts';

export type CandidateScrollParameters = {search:string;page:number};
type CandidatePage<T> = {readonly page:number;readonly items:readonly T[];readonly exactTotal?:string|bigint;readonly total?:number};
const totalOf=(page:CandidatePage<unknown>)=>BigInt(page.exactTotal??page.total??0);
export function mergeCandidateRows<T extends {readonly id:string}>(prior:readonly T[],next:readonly T[]):readonly T[]{
 return [...new Map([...prior,...next].map(row=>[row.id,row])).values()];
}

export function candidateQuery<T extends {readonly id:string},D extends CandidatePage<T>>(
 scope:ReadScope, execute:(read:QueryRead<CandidateScrollParameters>)=>Promise<D>,
){
 const query:LatestQuery<CandidateScrollParameters,D> = new LatestQuery({scope,execute:async read=>{
  const previous=query.getSnapshot().success;
  const data=await execute(read);
  if(read.parameters.page===1)return data;
  if(!previous||previous.parameters.search!==read.parameters.search||previous.data.page+1!==data.page)throw Error('Candidate page is no longer current');
  return {...data,items:mergeCandidateRows(previous.data.items,data.items)};
 }});
 return query;
}

const idle={phase:'idle' as const,request:null,success:null,error:null};
const getIdle=()=>idle,neverSubscribe=()=>()=>{};

export function useCandidateScroll<D extends CandidatePage<{readonly id:string}>>(query:LatestQuery<CandidateScrollParameters,D>|null){
 const state=useSyncExternalStore(query?.subscribe??neverSubscribe,query?.getSnapshot??getIdle,query?.getSnapshot??getIdle);
 useEffect(()=>()=>query?.dispose(),[query]);
 const currentData=(snapshot:typeof state)=>snapshot.request&&snapshot.success?.parameters.search===snapshot.request.parameters.search
  && (snapshot.request.parameters.page>1||snapshot.phase==='success') ? snapshot.success.data : undefined;
 const run=(search='')=>void query?.run({search,page:1});
 const next=()=>{
  if(!query)return;
  const live=query.getSnapshot(),data=currentData(live);
  if(live.phase==='success'&&data&&BigInt(data.page)*20n<totalOf(data))void query.run({search:live.success!.parameters.search,page:data.page+1});
 };
 const retry=()=>{if(!query)return;const live=query.getSnapshot();if(live.phase==='error'&&live.request)void query.run(live.request.parameters);};
 return {state,data:currentData(state),run,next,retry};
}

export function scrollCandidateEnd(target:unknown,next:()=>void){
 if(target instanceof HTMLElement&&target.clientHeight>0&&target.scrollHeight>target.clientHeight
  && target.scrollHeight-target.scrollTop-target.clientHeight<=24)next();
}

export function CandidateScrollStatus({phase,hasRows,retry,message}:{phase:string|undefined;hasRows:boolean;retry:()=>void;message:string}){
 return phase==='error'?<div className="inv-filter-tools" role="alert">{message} <button type="button" className="btn" onMouseDown={e=>e.preventDefault()} onClick={retry}>重试</button></div>
  : hasRows&&phase==='loading'?<div className="inv-filter-tools" role="status">正在加载更多…</div>:null;
}

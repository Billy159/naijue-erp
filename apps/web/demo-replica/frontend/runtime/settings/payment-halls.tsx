import {candidateQuery,useCandidateScroll,scrollCandidateEnd,CandidateScrollStatus,type CandidateScrollParameters} from '../common/ui/candidate-scroll.tsx';
import { Select } from '@arco-design/web-react';
import { useEffect, useReducer, useState } from 'react';
import { LatestQuery } from '../../../../src/loading/latest-query.ts';
import type { ReadScope } from '../../../../src/loading/read-scope.ts';
import type { SettingsDirectoryPage, SettingsDirectoryReader, SettingsReference } from '../../../../src/settings/stores/maintenance-contracts.ts';
import { readMessage, settingsSingleCss } from './controls.tsx';
import { SourceControl } from '../common/ui/source-control.tsx';
import './payment-halls.css';
/** The approved fund-account multi-hall field; all selected native references survive paging. */
type Props={scope:ReadScope;reader:SettingsDirectoryReader|undefined;selected:readonly SettingsReference[];disabled:boolean;onChange:(halls:readonly SettingsReference[])=>void};
const controlCss=settingsSingleCss+'.arco-select.arco-select-multiple .arco-select-view{height:auto;max-height:none;min-height:32px}';
export default function PaymentHalls(props:Props){return <SourceControl css={controlCss} attributes={{className:"bs-multi runtime-payment-halls"}}>{(portal,host)=><PaymentHallsBody {...props} portal={portal} host={host}/>}</SourceControl>;}
function PaymentHallsBody(props:Props & {portal:HTMLElement;host:HTMLElement}){
 const [binding,setBinding]=useState<{scope:ReadScope;reader:SettingsDirectoryReader;query:LatestQuery<CandidateScrollParameters,SettingsDirectoryPage>}|null>(null);
 useEffect(()=>{if(!props.reader){setBinding(null);return;}const reader=props.reader,query=candidateQuery(props.scope,read=>reader.read('halls',{...read.parameters,pageSize:20,hallId:null},read.signal));setBinding({scope:props.scope,reader,query});return()=>query.dispose();},[props.scope,props.reader]);
 const query=binding?.scope===props.scope&&binding.reader===props.reader?binding.query:null;
 const {state,data,run,next,retry}=useCandidateScroll(query);
 const [open,setOpen]=useState(false),[mounted,setMounted]=useState(false),[,refreshPortal]=useReducer(value=>value+1,0);
 useEffect(()=>{setMounted(true);},[]);useEffect(()=>{if(props.disabled)setOpen(false);},[props.disabled]);useEffect(()=>{if(!open||!mounted||props.disabled)return;let active=true;queueMicrotask(()=>{if(active)refreshPortal();});return()=>{active=false;};},[open,mounted,props.disabled]);
 const selected=new Map(props.selected.map(hall=>[hall.id,hall])),options=new Map(selected);for(const hall of data?.items??[])options.set(hall.id,hall);
 return <Select mode="multiple" aria-label="适用营业厅" value={props.selected.map(hall=>hall.id)} options={[...options.values()].map(hall=>({value:hall.id,label:hall.name??'名称未提供'}))} placeholder="请选择营业厅" showSearch filterOption={false} allowClear disabled={props.disabled||(!query&&props.selected.length===0)} loading={state.phase==='loading'} popupVisible={mounted&&open&&!props.disabled&&!!query} unmountOnExit getPopupContainer={()=>props.portal} triggerProps={{position:'bl'}}
 onVisibleChange={visible=>{setOpen(visible);if(visible&&!props.disabled)run();else query?.cancel();}} onSearch={search=>{if(open&&!props.disabled)run(search);}}
 onChange={(value:unknown)=>{if(props.disabled||!Array.isArray(value)||value.some(id=>typeof id!=='string')||new Set(value).size!==value.length)return;const currentIds=new Set(data?.items.map(hall=>hall.id)??[]);if(value.some(id=>!selected.has(id)&&!currentIds.has(id)))return;props.onChange(value.map(id=>options.get(id)!).filter(Boolean));}}
 onPopupScroll={target=>scrollCandidateEnd(target,next)} dropdownRender={menu=><>{menu}<CandidateScrollStatus phase={state.phase} hasRows={!!data?.items.length} message={readMessage(state.error)} retry={retry}/></>}/>;
}

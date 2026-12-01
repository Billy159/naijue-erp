import {candidateQuery,useCandidateScroll,CandidateScrollStatus,scrollCandidateEnd} from '../common/ui/candidate-scroll.tsx';
import {useMemo,useState,useEffect,type ComponentType} from 'react';
import Select from '@arco-design/web-react/es/Select';
import type {SelectProps} from '@arco-design/web-react/es/Select';
const EmployeeSelect=Select as unknown as ComponentType<Omit<SelectProps,'value'>&{value:SelectProps['value']|undefined}>;
import type {DocumentResponsibleStaffCapability} from '../../../../src/application/contracts.ts';
import type {ReadScope} from '../../../../src/loading/read-scope.ts';
import {HttpQueryError} from '../../../../src/transport/http-query.ts';
import { SourceControl } from '../common/ui/source-control.tsx';
import { singleCss } from '../common/ui/control-css.ts';
export function ResponsibleSelect(p:{scope:ReadScope;capability:DocumentResponsibleStaffCapability;selected:{id:string;name:string}|null;disabled:boolean;change:(item:{id:string;name:string})=>void;denied:(error:HttpQueryError)=>void;clear?:()=>void;onIntent?:()=>void}){
 const query=useMemo(()=>candidateQuery(p.scope,read=>p.capability.readCandidates({...read,parameters:{...read.parameters,pageSize:20}})),[p.scope,p.capability]);
 const {state,data,run,next,retry}=useCandidateScroll(query);
 const [visible,setVisible]=useState(false);useEffect(()=>{if(state.error instanceof HttpQueryError&&['unauthenticated','forbidden'].includes(state.error.kind))p.denied(state.error);},[state.error]);
 const rows=data?.items??[],options=p.selected&&!rows.some(item=>item.id===p.selected!.id)?[p.selected,...rows]:rows;
 return <SourceControl css={singleCss}>{(portal,host)=><EmployeeSelect className="ui-flat-select" aria-label="负责人" value={p.selected?.id} allowClear={!!p.clear} {...(p.clear?{onClear:()=>{p.onIntent?.();p.clear?.();setVisible(false);query.cancel();}}:{})} placeholder="未指定负责人" disabled={p.disabled} popupVisible={visible} showSearch filterOption={false} loading={state.phase==='loading'} getPopupContainer={()=>portal} triggerProps={{position:'bl',autoAlignPopupWidth:false,popupStyle:{width:Math.min(Math.max(host.getBoundingClientRect().width,300),Math.max(180,innerWidth-host.getBoundingClientRect().left-12))}}} renderFormat={()=><span className="ui-single-tag">{p.selected?.name??''}</span>} onVisibleChange={value=>{if(value)p.onIntent?.();setVisible(value);if(value)run();else query.cancel();}} onSearch={search=>run(search)} onChange={id=>{const selected=rows.find(item=>item.id===id);if(selected){p.onIntent?.();p.change(selected);setVisible(false);query.cancel();}}} onPopupScroll={target=>scrollCandidateEnd(target,next)} dropdownRender={menu=><>{menu}<CandidateScrollStatus hasRows={rows.length>0} phase={state.phase} message="员工资料读取失败" retry={retry}/></>}>{options.map(item=><Select.Option key={item.id} value={item.id} disabled={!rows.some(row=>row.id===item.id)}>{item.name}</Select.Option>)}</EmployeeSelect>}</SourceControl>;
}

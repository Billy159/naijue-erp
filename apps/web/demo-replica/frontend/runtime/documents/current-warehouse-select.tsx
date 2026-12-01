import {candidateQuery,useCandidateScroll,CandidateScrollStatus,scrollCandidateEnd} from '../common/ui/candidate-scroll.tsx';
import {useMemo,useState,useEffect,type ComponentType} from 'react';
import Select from '@arco-design/web-react/es/Select';
import type {SelectProps} from '@arco-design/web-react/es/Select';
const WarehouseSelect=Select as unknown as ComponentType<Omit<SelectProps,'value'>&{value:SelectProps['value']|undefined}>;
import type {ReadScope} from '../../../../src/loading/read-scope.ts';
import type {createCurrentFormHttpReader} from '../../../../src/current-form/http-reader.ts';
import {HttpQueryError} from '../../../../src/transport/http-query.ts';
import { SourceControl } from '../common/ui/source-control.tsx';
import { singleCss } from '../common/ui/control-css.ts';
/** Current explicit header selection; never used to manufacture a historical matrix catalog. */
export function CurrentWarehouseSelect(p:{scope:ReadScope;reader:ReturnType<typeof createCurrentFormHttpReader>;direction:'FROM'|'TO';selected:{id:string;name:string};opposite:string;disabled:boolean;change:(item:{id:string;name:string})=>void;denied:(error:HttpQueryError)=>void}){
 const query=useMemo(()=>candidateQuery(p.scope,read=>p.reader.readTransferWarehouses({direction:p.direction,...read.parameters,pageSize:20},read.signal)),[p.scope,p.reader,p.direction]);
 const {state,data,run,next,retry}=useCandidateScroll(query);
 const [visible,setVisible]=useState(false);useEffect(()=>{if(state.error instanceof HttpQueryError&&['unauthenticated','forbidden'].includes(state.error.kind))p.denied(state.error);},[state.error]);
 const items=data?.items??[];
 return <SourceControl css={singleCss}>{(portal,host)=><WarehouseSelect className="ui-flat-select" aria-label={p.direction==='FROM'?'调出仓库':'调入仓库'} value={p.selected.id||undefined} allowClear placeholder={p.direction==='FROM'?'搜索调出仓库':'搜索调入仓库'} onClear={()=>p.change({id:'',name:''})} disabled={p.disabled} popupVisible={visible} showSearch filterOption={false} loading={state.phase==='loading'} getPopupContainer={()=>portal} triggerProps={{position:'bl',autoAlignPopupWidth:false,popupStyle:{width:Math.min(Math.max(host.getBoundingClientRect().width,300),Math.max(180,innerWidth-host.getBoundingClientRect().left-12))}}} renderFormat={()=><span className="ui-single-tag">{p.selected.name}</span>} onVisibleChange={value=>{setVisible(value);if(value)run();else query.cancel();}} onSearch={search=>run(search)} onChange={id=>{const row=items.find(item=>item.id===id);if(row&&row.id!==p.opposite){p.change(row);setVisible(false);query.cancel();}}} onPopupScroll={target=>scrollCandidateEnd(target,next)} dropdownRender={menu=><>{menu}<CandidateScrollStatus hasRows={items.length>0} phase={state.phase} message="仓库资料读取失败" retry={retry}/></>}>{items.map(item=><Select.Option key={item.id} value={item.id} disabled={item.id===p.opposite}>{item.name}</Select.Option>)}</WarehouseSelect>}</SourceControl>;
}

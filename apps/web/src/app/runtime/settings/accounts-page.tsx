import { SettingsDialog } from './settings-dialog.tsx';
import { ModalLoadingSkeleton } from '../common/loading-states.tsx';
import { SettingsTabPanel, type RuntimeTabs } from '../common/tabs.tsx';
import { Button, Empty, Input, Table, Tag } from '@arco-design/web-react';
import { IconSearch } from '@arco-design/web-react/icon';
import { useEffect, useLayoutEffect, useReducer, useRef, useState, useSyncExternalStore } from 'react';
import { LatestQuery, type QuerySnapshot } from '../../../loading/latest-query.ts';
import { HttpQueryError } from '../../../transport/http-query.ts';
import { initialAccountSettingsQuery, type AccountIntent, type AccountSettingsProps, type AccountSettingsQuery, type AccountSettingsReader, type AccountSettingsRecord } from '../../../account-settings/contracts.ts';
import { AccountSettingsController, createAccountSettingsViewState } from '../../../account-settings/controller.ts';
import type { SettingsAuditCapability } from '../../../settings/audit/contracts.ts';
import { Pager, readMessage, SmallSelect } from './controls.tsx';
import '../../basic-settings-v2.css';
import './settings-runtime.css';
export type Props=AccountSettingsProps&{audit?:SettingsAuditCapability;tabs?: RuntimeTabs};
type Page=Awaited<ReturnType<AccountSettingsReader['readList']>>;
type Reads={list:LatestQuery<AccountSettingsQuery,Page>;detail:LatestQuery<{id:string},AccountSettingsRecord|null>};
const idle=Object.freeze({phase:'idle' as const,request:null,success:null,error:null}),noSubscribe=()=>()=>{};
export function AccountsRuntime(props:Props){return <AccountPage key={`${props.scope.routeInstanceId}:${props.scope.identity.accountId}:${props.scope.identity.sessionRevision}:${props.scope.identity.permissionRevision}`} {...props}/>;}
function AccountPage(props:Props){
 const workspace=props.workspace?.matches(props.scope)?props.workspace:undefined,[view]=useState(()=>workspace?.getViewState()??createAccountSettingsViewState());
 const [binding,setBinding]=useState<{scope:Props['scope'];reader:Props['reader'];queries:Reads}|null>(null);
 useEffect(()=>{if(!props.reader||!props.scope.active){setBinding(null);return;}const reader=props.reader,queries:Reads={list:new LatestQuery({scope:props.scope,execute:read=>reader.readList(read)}),detail:new LatestQuery({scope:props.scope,execute:read=>reader.readDetail(read)})};setBinding({scope:props.scope,reader,queries});void queries.list.run(view.executed);return()=>{queries.list.dispose();queries.detail.dispose();};},[props.scope,props.reader,view]);
 const queries=binding?.scope===props.scope&&binding.reader===props.reader?binding.queries:null;
 const list=useSyncExternalStore<QuerySnapshot<AccountSettingsQuery,Page>>(queries?.list.subscribe??noSubscribe,queries?.list.getSnapshot??(()=>idle),queries?.list.getSnapshot??(()=>idle));
 const detail=useSyncExternalStore<QuerySnapshot<{id:string},AccountSettingsRecord|null>>(queries?.detail.subscribe??noSubscribe,queries?.detail.getSnapshot??(()=>idle),queries?.detail.getSnapshot??(()=>idle));
 const sessionEditor=useSyncExternalStore(workspace?.subscribe??noSubscribe,workspace?.getSnapshot??(()=>null),workspace?.getSnapshot??(()=>null));
 const [local,setLocal]=useState<AccountSettingsController|null>(null),editor=workspace?sessionEditor:local,[selected,setSelected]=useState<{id:string;intent:AccountIntent}|null>(null),[,redraw]=useReducer(value=>value+1,0);
 const [form,setForm]=useState<typeof import('./account-form.tsx')|null>(null),[formError,setFormError]=useState(false),[attempt,retry]=useReducer(value=>value+1,0);
 const [audit,setAudit]=useState<typeof import('./audit-drawer.tsx')|null>(null),[auditOpen,setAuditOpen]=useState(false),[auditError,setAuditError]=useState(false),[auditAttempt,retryAudit]=useReducer(value=>value+1,0);
 const editorState=useSyncExternalStore(editor?.subscribe??noSubscribe,editor?.getSnapshot??(()=>null),editor?.getSnapshot??(()=>null));
 const table=useRef<HTMLDivElement>(null),trigger=useRef<HTMLElement|null>(null),refreshed=useRef<string|null>(null),[redacted,setRedacted]=useState(false),needsForm=!!(editor||selected);
 const denied=list.phase==='error'&&list.error instanceof HttpQueryError&&['forbidden','unauthenticated'].includes(list.error.kind);
 useEffect(()=>{if(denied)setRedacted(true);else if(list.phase==='success')setRedacted(false);},[denied,list.phase]);
 useEffect(()=>{const error=list.error??detail.error;if(error instanceof HttpQueryError&&(error.kind==='unauthenticated'||error.kind==='forbidden')){if(error.kind==='forbidden'&&workspace?.hasUnresolvedWrite())return;if(error.kind==='unauthenticated')workspace?.dispose();props.scope.dispose();props.onAccessFailure(error.kind);}},[list.error,detail.error,workspace,props.scope,props.onAccessFailure]);
 useEffect(()=>{if(!needsForm||form)return;let active=true;setFormError(false);void import('./account-form.tsx').then(module=>{if(active&&props.scope.active)setForm(module);},()=>{if(active&&props.scope.active)setFormError(true);});return()=>{active=false;};},[needsForm,form,attempt,props.scope]);
 useEffect(()=>{if(!auditOpen||audit)return;let active=true;setAuditError(false);void import('./audit-drawer.tsx').then(module=>{if(active&&props.scope.active)setAudit(module);},()=>{if(active&&props.scope.active)setAuditError(true);});return()=>{active=false;};},[auditOpen,audit,auditAttempt,props.scope]);
 useEffect(()=>()=>local?.dispose(),[local]);
 useLayoutEffect(()=>{if(table.current&&list.phase==='success'){table.current.scrollTop=view.tableScroll.top;table.current.scrollLeft=view.tableScroll.left;}},[list.phase,list.success,view]);
 const run=(query:AccountSettingsQuery)=>{view.executed={...query};void queries?.list.run(view.executed);};
 useEffect(()=>{const current=list.phase==='success'?list.success:null;if(current&&current.parameters.page>Math.max(1,Math.ceil(current.data.total/current.parameters.pageSize)))run({...current.parameters,page:Math.max(1,Math.ceil(current.data.total/current.parameters.pageSize))});},[list.phase,list.success,queries]);
 useEffect(()=>{const result=editorState?.write.phase==='committed'?editorState.write.result:null;if(result&&refreshed.current!==result.operationId){refreshed.current=result.operationId;run(view.executed);}},[editorState?.write,queries]);
 const restore=()=>queueMicrotask(()=>{if(trigger.current?.isConnected)trigger.current.focus({preventScroll:true});});
 const close=()=>{if(workspace&&!workspace.close())return;if(!workspace){local?.dispose();setLocal(null);}setSelected(null);queries?.detail.cancel();restore();};
 const onRecord=(record:AccountSettingsRecord)=>{const intent=selected?.intent??'EDIT';if(workspace)workspace.open(record,intent);else setLocal(new AccountSettingsController(props.scope,record,intent));setSelected(null);queries?.detail.cancel();};
 const activate=(id:string|null,intent:AccountIntent='CREATE')=>{if(!props.canPrepare)return;trigger.current=document.activeElement instanceof HTMLElement?document.activeElement:null;if(id){setSelected({id,intent});void queries?.detail.run({id});}else if(workspace)workspace.open(null);else setLocal(new AccountSettingsController(props.scope,null));};
 if(!props.scope.active||list.phase==='disposed')return null;
 const current=redacted||denied?null:list.success,data=current?.data,applied=current?.parameters??view.executed,busy=list.phase==='loading';
 const update=(patch:Partial<AccountSettingsQuery>)=>{view.draft={...view.draft,...patch};redraw();};
 return <div id="basic-settings-v2"><section className="bs-page iw-workbench iw-arco-controls runtime-settings"><header className="bs-head iw-head"><h1>{props.tabs?'员工与账号':'登录账号'}</h1><div className="bs-head-actions"><Button type="text" disabled={!props.audit} onClick={()=>{trigger.current=document.activeElement instanceof HTMLElement?document.activeElement:null;setAuditOpen(true);}}>操作记录</Button><Button type="primary" disabled={!props.canPrepare||!props.staffReader} onClick={()=>activate(null)}>新增账号</Button></div></header>{props.tabs?.header}
 <SettingsTabPanel tabs={props.tabs}><div className="bs-toolbar"><div className="bs-filter-fields"><div className="bs-filter search"><Input className="iw-arco-input iw-search-input" aria-label="搜索登录账号" placeholder="搜索登录账号" suffix={<IconSearch/>} value={view.draft.search} allowClear onChange={search=>update({search})}/></div><div className="bs-filter"><SmallSelect label="登录权限" value={view.draft.status} items={[{value:'normal',label:'已开通'},{value:'disabled',label:'已关闭'},{value:'all',label:'全部登录权限'}]} onChange={status=>{if(status==='normal'||status==='disabled'||status==='all')update({status});}}/></div></div><div className="bs-toolbar-actions iw-query-actions"><Button className="btn primary" type="primary" onClick={()=>{view.tableScroll.top=0;run({...view.draft,page:1,pageSize:applied.pageSize});}}>查询</Button><Button className="btn iw-reset" onClick={()=>{view.draft={...initialAccountSettingsQuery,pageSize:applied.pageSize};view.tableScroll.top=0;redraw();run(view.draft);}}>重置</Button></div></div>
 {!props.reader&&<p className="runtime-settings-note" role="status">登录账号读取尚未接入。</p>}{!workspace&&<p className="runtime-settings-note" role="status">账号维护保存尚未接入。</p>}{list.phase==='error'&&<div className="bs-error" role="alert">{readMessage(list.error)}<Button onClick={()=>run(list.request?.parameters??view.executed)}>重试</Button></div>}
 <div ref={table} className="bs-table-wrap iw-arco-table" onScroll={event=>{view.tableScroll.top=event.currentTarget.scrollTop;view.tableScroll.left=event.currentTarget.scrollLeft;}}><Table<AccountSettingsRecord> size="small" rowKey="id" pagination={false} loading={busy} data={[...(data?.items??[])]} noDataElement={<Empty description="暂无符合条件的数据"/>} columns={[
 {title:'所属员工',render:(_,row)=>row.staff.name},{title:'登录账号',dataIndex:'loginName'},{title:'角色',render:(_,row)=>props.roles.find(role=>role.value===row.staff.role)?.label??'未提供'},{title:'员工状态',render:(_,row)=><Tag className={`iw-status ${row.staff.employmentStatus==='在职'?'normal':'off'}`}>{row.staff.employmentStatus||'未提供'}</Tag>},{title:'登录权限',render:(_,row)=><Tag className={`iw-status ${row.loginEnabled?'normal':'off'}`}>{row.loginEnabled?'已开通':'已关闭'}</Tag>},{title:'操作',width:210,render:(_,row)=><div className="bs-row-actions">{(['EDIT',row.loginEnabled?'DISABLE':'RESTORE','RESET_PASSWORD'] as const).map(intent=><Button key={intent} type="text" size="small" disabled={!props.canPrepare||busy} onClick={()=>activate(row.id,intent)}>{intent==='EDIT'?'编辑':intent==='DISABLE'?'禁用':intent==='RESTORE'?'启用':'重置密码'}</Button>)}</div>}]}/></div>
 <Pager total={data?.total??0} page={applied.page} size={applied.pageSize} disabled={busy} onPage={page=>run({...applied,page})} onSize={pageSize=>run({...applied,page:1,pageSize})}/>
 {needsForm&&(form?<form.default {...props} editor={editor??null} detail={queries?.detail??null} intent={selected?.intent??'CREATE'} onRecord={onRecord} close={close}/>:<SettingsDialog visible className="bs-modal iw-arco-modal iw-arco-controls" title="登录账号" onCancel={()=>{if(!editor||editor.discard())close();}} footer={<Button onClick={()=>{if(!editor||editor.discard())close();}}>取消</Button>}>{formError?<p className="bs-error" role="alert">没打开，填好的内容还在。<Button onClick={retry}>重试</Button></p>:<ModalLoadingSkeleton variant="form" label="正在加载…" />}</SettingsDialog>)}
 {auditOpen&&props.audit&&(audit?<audit.default scope={props.scope} capability={props.audit} onAccessFailure={props.onAccessFailure} close={()=>{setAuditOpen(false);restore();}}/>:<SettingsDialog visible title="基础设置操作记录" onCancel={()=>{setAuditOpen(false);restore();}} footer={<Button onClick={()=>{setAuditOpen(false);restore();}}>取消</Button>}>{auditError?<p className="bs-error" role="alert">操作记录没打开。<Button onClick={retryAudit}>重试</Button></p>:<ModalLoadingSkeleton variant="list" label="正在加载操作记录…" />}</SettingsDialog>)}
 </SettingsTabPanel></section></div>;
}
export default AccountsRuntime;

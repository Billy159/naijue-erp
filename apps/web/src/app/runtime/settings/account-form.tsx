import {candidateQuery,useCandidateScroll,CandidateScrollStatus,type CandidateScrollParameters} from '../common/ui/candidate-scroll.tsx';
import { unsavedChanges, uncertainOperation } from '../common/dialog-copy.ts';
import { ConfirmDialog } from '../common/confirm-dialog.tsx';
import { ModalLoadingSkeleton } from '../common/loading-states.tsx';
import { SettingsDialog } from './settings-dialog.tsx';
import { Button, Input, Switch } from '@arco-design/web-react';
import { useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from 'react';
import { LatestQuery } from '../../../loading/latest-query.ts';
import type { AccountIntent, AccountSettingsProps, AccountSettingsRecord, AccountStaffCandidate } from '../../../account-settings/contracts.ts';
import type { StaffSettingsPage } from '../../../staff-settings/contracts.ts';
import { AccountSettingsController, accountRejectionMessage } from '../../../account-settings/controller.ts';
import { accountStaffCandidate } from '../../../account-settings/response-validation.ts';
import { readMessage, SmallSelect } from './controls.tsx';
interface Props extends AccountSettingsProps{editor:AccountSettingsController|null;detail:LatestQuery<{id:string},AccountSettingsRecord|null>|null;intent:AccountIntent;onRecord:(record:AccountSettingsRecord)=>void;close:()=>void;}
function Field(props:{title:string;required?:boolean;error?:string|undefined;children:ReactNode}){return <div className="bs-field iw-form-field" role="group" aria-label={props.title}><span>{props.title}{props.required&&<i> *</i>}</span>{props.children}{props.error&&<small className="bs-error" role="alert">{props.error}</small>}</div>;}
export default function AccountForm(props:Props){return props.editor?<Editor {...props} editor={props.editor}/>:props.detail?<Detail {...props} detail={props.detail}/>:null;}
function Detail(props:Props&{detail:NonNullable<Props['detail']>}){
 const state=useSyncExternalStore(props.detail.subscribe,props.detail.getSnapshot,props.detail.getSnapshot),delivered=useRef(false);
 useEffect(()=>{if(!delivered.current&&state.phase==='success'&&state.success?.data){delivered.current=true;props.onRecord(state.success.data);}},[state,props.onRecord]);
 return <SettingsDialog visible className="bs-modal iw-arco-modal iw-arco-controls" title="登录账号" onCancel={props.close} footer={<Button onClick={props.close}>取消</Button>}>{state.phase==='loading'||state.phase==='idle'?<ModalLoadingSkeleton variant="form" label="正在加载账号资料…" />:state.phase==='error'?<p className="bs-error" role="alert">{readMessage(state.error)}<Button onClick={()=>{if(state.request)void props.detail.run(state.request.parameters);}}>重试</Button></p>:state.success?.data?<ModalLoadingSkeleton variant="form" label="正在打开…" />:<p role="status">找不到这个账号。</p>}</SettingsDialog>;
}
function Editor(props:Props&{editor:AccountSettingsController}){
 const {editor}=props,state=useSyncExternalStore(editor.subscribe,editor.getSnapshot,editor.getSnapshot),password=useRef<HTMLDivElement>(null),[passwordKey,setPasswordKey]=useState(0),confirmed=useRef(false),autoRecovered=useRef<string|null>(null);
 useEffect(()=>()=>editor.passwordInputDetached(),[editor]);
 useEffect(()=>{if(state.write.phase==='committed'&&state.readback.phase==='idle')void editor.readback();if(state.write.phase==='committed'&&state.readback.phase==='ready'&&!confirmed.current){confirmed.current=true;props.close();}},[state.write.phase,state.readback.phase,editor,props.close]);
 useEffect(()=>{
  const key=state.write.original?.requestKey??null;
  if(state.write.phase!=='uncertain'||!key){if(state.write.phase==='idle'||state.write.phase==='committed')autoRecovered.current=null;return;}
  if(autoRecovered.current!==key){autoRecovered.current=key;void editor.recover();}
 },[state.write.phase,state.write.original?.requestKey,editor]);
 if(state.disposed||!state.draft)return null;
 const draft=state.draft,locked=editor.locked,editing=editor.intent==='CREATE'||editor.intent==='EDIT',withPassword=editor.intent==='CREATE'||editor.intent==='RESET_PASSWORD',role=props.roles.find(role=>role.value===draft.staff?.role)?.label??'—';
 const cancel=()=>{if(editor.requestClose())props.close();},submit=()=>{const value=password.current?.querySelector('input')?.value??'';if(Object.keys(editor.validate(value.length>0)).length)return;void editor.submit(value);setPasswordKey(value=>value+1);};
 return <><SettingsDialog visible className="bs-modal iw-arco-modal iw-arco-controls runtime-settings" title={{CREATE:'新增账号',EDIT:'编辑账号',DISABLE:'要关闭登录权限吗？',RESTORE:'要开通登录权限吗？',RESET_PASSWORD:'重置密码'}[editor.intent]} autoFocus={false} onCancel={cancel} onOk={submit} confirmLoading={['checking','submitting','recovering'].includes(state.write.phase)} okText={{CREATE:'保存',EDIT:'保存',DISABLE:'确认关闭',RESTORE:'确定',RESET_PASSWORD:'保存'}[editor.intent]} okButtonProps={{...(editor.intent==='DISABLE'?{status:'danger' as const}:{}),disabled:!editor.writesEnabled||locked}}>
 <div className="bs-form-fields iw-form-fields"><Field title="所属员工" required={editor.intent==='CREATE'} error={state.errors.staff}>{editor.intent==='CREATE'?<StaffPicker {...props} selected={draft.staff} disabled={locked} onChange={staff=>editor.selectStaff(staff)}/>:<div className="bs-readonly">{draft.staff?.name??'—'}</div>}</Field>
 {draft.staff&&<Field title="员工资料"><div className="bs-readonly">{role} · {draft.staff.employmentStatus||'—'}</div></Field>}
 <Field title="登录账号" required={editing} error={state.errors.loginName}>{editing?<Input className="iw-arco-input" aria-label="登录账号" value={draft.loginName} autoComplete="off" disabled={locked} onChange={loginName=>editor.update({loginName})}/>:<div className="bs-readonly">{draft.loginName}</div>}</Field>
 {editing&&<Field title="登录权限" error={state.errors.loginEnabled}><div className="bs-switch"><Switch aria-label="登录权限" checked={draft.loginEnabled} disabled={locked} onChange={loginEnabled=>editor.update({loginEnabled})}/><span>{draft.loginEnabled?'已开通':'已关闭'}</span></div></Field>}
 {withPassword&&<Field title={editor.intent==='CREATE'?'初始密码':'新密码'} required error={state.errors.password}><div ref={password}><Input.Password key={passwordKey} className="iw-arco-input" aria-label={editor.intent==='CREATE'?'初始密码':'新密码'} defaultValue="" autoComplete="new-password" disabled={locked} onChange={value=>editor.setPasswordIntent(value.length>0)}/></div></Field>}</div>
 {(editor.intent==='DISABLE'||editor.intent==='RESTORE')&&<p>{editor.intent==='DISABLE'?'关闭后不能登录，之前的单据还在。':'开通后，员工可按原有权限登录。'}</p>}
 {editor.intent==='RESET_PASSWORD'&&<p className="runtime-settings-note" role="status">保存后该员工需使用新密码重新登录。</p>}
 {Object.entries(state.errors).filter(([key])=>!['staff','loginName','loginEnabled','password'].includes(key)).map(([key,error])=><p key={key} className="bs-error" role="alert">{error}</p>)}
 {!editor.writesEnabled&&<p className="runtime-settings-note" role="status">账号维护保存尚未接入。</p>}{state.needsPasswordReentry&&!locked&&<p className="bs-error" role="status">密码已从输入框清除，请重新输入后再提交。</p>}
 {state.write.phase==='rejected'&&<p className="bs-error" role="alert">{accountRejectionMessage(state.write.error?.code??'')}</p>}
 {state.write.phase==='uncertain'&&<section className="bs-error" role="alert"><p>{uncertainOperation.body}</p><Button onClick={()=>{void editor.recover();}}>{uncertainOperation.check}</Button></section>}
 {state.write.phase==='committed'&&<p role="status">{state.readback.phase==='error'?'已保存，暂时看不到最新资料。':'已保存，正在刷新…'}{state.readback.phase==='error'&&<Button onClick={()=>{void editor.readback();}}>重试</Button>}</p>}
 </SettingsDialog>{state.closePrompt&&<ConfirmDialog tone="danger" title={unsavedChanges.discardTitle} cancelLabel="继续编辑" confirmLabel="放弃修改" onCancel={()=>editor.keepEditing()} onConfirm={()=>{if(editor.discard())props.close();}}><p>{unsavedChanges.discardBody}</p></ConfirmDialog>}</>;
}
function StaffPicker(props:Props&{selected:AccountStaffCandidate|null;disabled:boolean;onChange:(staff:AccountStaffCandidate)=>void}){
 const [binding,setBinding]=useState<{scope:Props['scope'];reader:Props['staffReader'];query:LatestQuery<CandidateScrollParameters,StaffSettingsPage>}|null>(null),[opened,setOpened]=useState(false);
 useEffect(()=>{if(!props.staffReader){setBinding(null);return;}const reader=props.staffReader,query=candidateQuery(props.scope,read=>reader.readList({...read,parameters:{...read.parameters,pageSize:20,role:'',hallId:null,employmentStatus:'在职',loginStatus:''}}));setBinding({scope:props.scope,reader,query});return()=>query.dispose();},[props.scope,props.staffReader]);
 const query=binding?.scope===props.scope&&binding.reader===props.staffReader?binding.query:null;
 const {state,data,run,next,retry}=useCandidateScroll(query);
 const options=new Map<string,{value:string;label:string;disabled?:boolean}>();if(props.selected)options.set(props.selected.id,{value:props.selected.id,label:props.selected.name});for(const staff of data?.items??[])options.set(staff.id,{value:staff.id,label:staff.name,disabled:staff.account!==null});
 return <SmallSelect label="所属员工" placeholder="请选择员工" value={props.selected?.id??''} items={[...options.values()]} disabled={props.disabled||!query} loading={state.phase==='loading'} search remote onOpen={()=>{setOpened(true);if(!props.disabled)run();}} onClose={()=>{setOpened(false);query?.cancel();}} onSearch={search=>{if(opened&&!props.disabled)run(search);}} onChange={id=>{const record=data?.items.find(staff=>staff.id===id&&staff.account===null);if(record)props.onChange(accountStaffCandidate(record));}}
 next={next} footer={<CandidateScrollStatus phase={state.phase} hasRows={!!data?.items.length} message={readMessage(state.error)} retry={retry}/>}/>;
}

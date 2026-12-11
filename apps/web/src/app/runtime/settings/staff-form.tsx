import { unsavedChanges, uncertainOperation } from '../common/dialog-copy.ts';
import { ConfirmDialog } from '../common/confirm-dialog.tsx';
import { ModalLoadingSkeleton } from '../common/loading-states.tsx';
import { SettingsDialog } from './settings-dialog.tsx';
import { Button, Checkbox, Input, Switch } from '@arco-design/web-react';
import { useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from 'react';
import type { LatestQuery } from '../../../loading/latest-query.ts';
import type { StaffSettingsProps, StaffSettingsRecord } from '../../../staff-settings/contracts.ts';
import { staffRejectionMessage, type StaffSettingsController, type StaffEditorIntent } from '../../../staff-settings/controller.ts';
import { readMessage, ReferenceSelect } from './controls.tsx';
interface Props extends StaffSettingsProps{editor:StaffSettingsController|null;detail:LatestQuery<{id:string},StaffSettingsRecord|null>|null;intent:StaffEditorIntent;onRecord:(record:StaffSettingsRecord)=>void;close:()=>void;}
function Field(props:{title:string;required?:boolean;error?:string|undefined;children:ReactNode}){return <div className="bs-field iw-form-field" role="group" aria-label={props.title}><span>{props.title}{props.required&&<i> *</i>}</span>{props.children}{props.error&&<small className="bs-error" role="alert">{props.error}</small>}</div>;}
export default function StaffForm(props:Props){return props.editor?<Editor {...props} editor={props.editor}/>:props.detail?<Detail {...props} detail={props.detail}/>:null;}
function Detail(props:Props&{detail:NonNullable<Props['detail']>}){
 const state=useSyncExternalStore(props.detail.subscribe,props.detail.getSnapshot,props.detail.getSnapshot),delivered=useRef(false);
 useEffect(()=>{if(!delivered.current&&state.phase==='success'&&state.success?.data){delivered.current=true;props.onRecord(state.success.data);}},[state,props.onRecord]);
 return <SettingsDialog visible className="bs-modal bs-modal-staff iw-arco-modal iw-arco-controls" title="员工资料" onCancel={props.close} footer={<Button onClick={props.close}>取消</Button>}>{state.phase==='loading'||state.phase==='idle'?<ModalLoadingSkeleton variant="form" label="正在加载员工资料…" />:state.phase==='error'?<p className="bs-error" role="alert">{readMessage(state.error)}<Button onClick={()=>{if(state.request)void props.detail.run(state.request.parameters);}}>重试</Button></p>:state.success?.data?<ModalLoadingSkeleton variant="form" label="正在打开…" />:<p role="status">找不到这名员工。</p>}</SettingsDialog>;
}
function Editor(props:Props&{editor:StaffSettingsController}){
 const {editor}=props,state=useSyncExternalStore(editor.subscribe,editor.getSnapshot,editor.getSnapshot),rawSavedPassword=editor.record?.account?.loginPassword??'',savedPassword=/[\r\n]/.test(rawSavedPassword)?'':rawSavedPassword,[passwordValue,setPasswordValue]=useState(savedPassword),[passwordError,setPasswordError]=useState<string|undefined>(undefined),confirmed=useRef(false),autoRecovered=useRef<string|null>(null);
 useEffect(()=>{setPasswordValue(savedPassword);setPasswordError(undefined);},[editor,savedPassword]);
 useEffect(()=>()=>editor.passwordInputDetached(),[editor]);
 useEffect(()=>{if(state.write.phase==='committed'&&state.readback.phase==='idle')void editor.readback();if(state.write.phase==='committed'&&state.readback.phase==='ready'&&!confirmed.current){confirmed.current=true;props.close();}},[state.write.phase,state.readback.phase,editor,props.close]);
 useEffect(()=>{
  const key=state.write.original?.requestKey??null;
  if(state.write.phase!=='uncertain'||!key){if(state.write.phase==='idle'||state.write.phase==='committed')autoRecovered.current=null;return;}
  if(autoRecovered.current!==key){autoRecovered.current=key;void editor.recover();}
 },[state.write.phase,state.write.original?.requestKey,editor]);
 if(state.disposed||!state.draft)return null;
 const draft=state.draft,record=editor.record,editing=editor.intent==='edit',hadAccount=!!record?.account,locked=editor.locked;
 const selectedRoles=draft.roles.length>0?draft.roles:(draft.role?[draft.role]:[]);
 const recordRoles=record?(record.roles&&record.roles.length>0?record.roles:(record.role?[record.role]:[])):[];
 const requiresHall=selectedRoles.some(value=>props.roles.find(role=>role.value===value)?.requiresHall===true);
 const cancel=()=>{if(editor.requestClose())props.close();};
 const submit=()=>{const value=hadAccount&&savedPassword&&passwordValue===savedPassword?'':passwordValue;if(value.length>0&&value.length<8){setPasswordError('密码至少需要 8 位。');return;}setPasswordError(undefined);if(Object.keys(editor.validate(value.length>0)).length)return;void editor.submit(value);};
 const roles=props.roles.map(role=>({value:role.value,label:role.label}));
 for(const value of selectedRoles){if(!roles.some(role=>role.value===value))roles.unshift({value,label:'原角色未配置'});}
 const willForceRelogin=editing&&hadAccount&&(JSON.stringify(selectedRoles)!==JSON.stringify(recordRoles)||(draft.hall?.id??null)!==(record?.hall?.id??null)||state.passwordIntent);
 return <><SettingsDialog visible className={`bs-modal iw-arco-modal iw-arco-controls runtime-settings${editing?' bs-modal-staff':''}`} title={editing?`${record?'编辑':'新增'}员工`:editor.intent==='LEAVE'?'要办理离职吗？':'要恢复在职吗？'} autoFocus={false} onCancel={cancel} onOk={submit} confirmLoading={['submitting','recovering'].includes(state.write.phase)} okText={editing?'保存':editor.intent==='LEAVE'?'确认离职':'确定'} okButtonProps={{...(editor.intent==='LEAVE'?{status:'danger' as const}:{}),disabled:!editor.writesEnabled||locked}}>
 {editing?<div className="bs-form-fields iw-form-fields bs-staff-fields"><Field title="姓名" required error={state.errors.name}><Input className="iw-arco-input" aria-label="姓名" value={draft.name} disabled={locked} onChange={name=>editor.update({name})} autoComplete="off"/></Field><Field title="角色（可多选）" required error={state.errors.role}><Checkbox.Group value={[...selectedRoles]} disabled={locked} onChange={values=>editor.update({roles:values.map(String)})} style={{display:'flex',flexWrap:'wrap',gap:'8px 16px',padding:'4px 0'}}>{roles.map(role=><Checkbox key={role.value} value={role.value}>{role.label}</Checkbox>)}</Checkbox.Group></Field>
 <Field title="所属营业厅" required={requiresHall} error={state.errors.hall}><ReferenceSelect scope={props.scope} reader={props.directory} kind="halls" label="所属营业厅" selected={draft.hall} required={requiresHall} disabled={locked} onChange={hall=>editor.update({hall})}/></Field><Field title="联系方式" error={state.errors.contact}><Input className="iw-arco-input" aria-label="联系方式" value={draft.contact} disabled={locked} onChange={contact=>editor.update({contact})}/></Field>
 {!record&&<div className="bs-wide"><Checkbox checked={draft.loginEnabled} disabled={locked} onChange={loginEnabled=>{editor.update({loginEnabled,...(!loginEnabled?{loginName:''}:{})});if(!loginEnabled){setPasswordValue('');setPasswordError(undefined);}}}>同步开通登录账号</Checkbox></div>}
 {record&&!hadAccount&&!draft.loginEnabled&&<Field title="登录账号"><div className="bs-readonly">未开通</div></Field>}
 {(hadAccount||draft.loginEnabled)&&<Field title="登录账号" required error={state.errors.loginName}><Input className="iw-arco-input" aria-label="登录账号" value={draft.loginName} disabled={locked} onChange={loginName=>editor.update({loginName})} autoComplete="off"/></Field>}
 {(hadAccount||draft.loginEnabled)&&<Field title={hadAccount?'登录密码':'初始密码'} required={!hadAccount} error={passwordError??state.errors.password}><Input className="iw-arco-input" aria-label={hadAccount?'登录密码':'初始密码'} value={passwordValue} autoComplete="off" disabled={locked} placeholder={hadAccount?'留空保留原密码（至少 8 位）':'请输入初始密码（至少 8 位）'} onChange={value=>{setPasswordValue(value);setPasswordError(undefined);editor.setPasswordIntent(hadAccount?value.length>0&&value!==savedPassword:value.length>0);}}/></Field>}
 {record&&<Field title="登录权限" error={state.errors.loginEnabled}><div className="bs-switch"><Switch aria-label="登录权限" checked={draft.loginEnabled} disabled={locked||record.employmentStatus==='离职'} onChange={loginEnabled=>editor.update({loginEnabled})}/><span>{draft.loginEnabled?'已开通':'已关闭'}</span></div></Field>}
 </div>:<p>{editor.intent==='LEAVE'?`「${record?.name??''}」离职后不能登录，之前的单据还在。`:`「${record?.name??''}」恢复在职后还是不能登录。要登录，请到员工资料里开通。`}</p>}
 {willForceRelogin&&<p className="runtime-settings-note" role="status">保存后该员工需重新登录，新权限或新密码才会生效。</p>}
 {!editor.writesEnabled&&<p className="runtime-settings-note" role="status">这里暂时不能保存。</p>}
 {state.needsPasswordReentry&&!locked&&<p className="bs-error" role="status">上次提交未完成，请核对密码后重试。{hadAccount&&<Button type="text" onClick={()=>{editor.cancelPasswordReset();setPasswordValue(savedPassword);setPasswordError(undefined);}}>不改密码</Button>}</p>}
 {state.write.phase==='rejected'&&<p className="bs-error" role="alert">{staffRejectionMessage(state.write.error?.code??'')}</p>}
 {state.write.phase==='uncertain'&&<section className="bs-error" role="alert"><p>{uncertainOperation.body}</p><Button onClick={()=>{void editor.recover();}}>{uncertainOperation.check}</Button></section>}
 {state.write.phase==='committed'&&<p role="status">{state.readback.phase==='error'?'已保存，暂时看不到最新资料。':'已保存，正在刷新…'}{state.readback.phase==='error'&&<Button onClick={()=>{void editor.readback();}}>重试</Button>}</p>}
 </SettingsDialog>{state.closePrompt&&<ConfirmDialog tone="danger" title={unsavedChanges.discardTitle} cancelLabel="继续编辑" confirmLabel="放弃修改" onCancel={()=>editor.keepEditing()} onConfirm={()=>{if(editor.discard())props.close();}}><p>{unsavedChanges.discardBody}</p></ConfirmDialog>}</>;
}

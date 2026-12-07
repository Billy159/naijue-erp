import { unsavedChanges, uncertainOperation } from '../common/dialog-copy.ts';
import { ConfirmDialog } from '../common/confirm-dialog.tsx';
import { ModalLoadingSkeleton } from '../common/loading-states.tsx';
import { SettingsDialog } from './settings-dialog.tsx';
import { Button, Input, Switch } from '@arco-design/web-react';
import { useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from 'react';
import type { LatestQuery } from '../../../loading/latest-query.ts';
import type { PaymentSettingsKind, PaymentSettingsProps, PaymentSettingsRecord } from '../../../payment-settings/contracts.ts';
import { PaymentSettingsController, paymentRejectionMessage } from '../../../payment-settings/controller.ts';
import { ReferenceSelect, readMessage } from './controls.tsx';
interface Props extends PaymentSettingsProps{kind:PaymentSettingsKind;editor:PaymentSettingsController|null;detail:LatestQuery<{id:string},PaymentSettingsRecord|null>|null;onRecord:(record:PaymentSettingsRecord)=>void;close:(readbackConfirmed?:true)=>void;}
const names={methods:'收款方式',accounts:'资金账户'} as const;
function Field(props:{title:string;required?:boolean;error?:string|undefined;children:ReactNode}){return <div className="bs-field iw-form-field" role="group" aria-label={props.title}><span>{props.title}{props.required&&<i> *</i>}</span>{props.children}{props.error&&<small className="bs-error" role="alert">{props.error}</small>}</div>;}
export default function PaymentForm(props:Props){return props.editor?<Editor {...props} editor={props.editor}/>:props.detail?<Detail {...props} detail={props.detail}/>:null;}
function Detail(props:Props&{detail:NonNullable<Props['detail']>}){
 const state=useSyncExternalStore(props.detail.subscribe,props.detail.getSnapshot,props.detail.getSnapshot),delivered=useRef(false);
 useEffect(()=>{if(!delivered.current&&state.phase==='success'&&state.success?.data){delivered.current=true;props.onRecord(state.success.data);}},[state,props.onRecord]);
 return <SettingsDialog visible className="bs-modal iw-arco-modal iw-arco-controls" title={`编辑${names[props.kind]}`} autoFocus={false} onCancel={()=>props.close()} footer={<Button onClick={()=>props.close()}>取消</Button>}>{state.phase==='loading'||state.phase==='idle'?<ModalLoadingSkeleton variant="form" label={`正在加载${names[props.kind]}…`} />:state.phase==='error'?<p className="bs-error" role="alert">{readMessage(state.error)}<Button onClick={()=>{if(state.request)void props.detail.run(state.request.parameters);}}>重试</Button></p>:state.success?.data?<ModalLoadingSkeleton variant="form" label="正在打开…" />:<p role="status">找不到这条资料。</p>}</SettingsDialog>;
}
function Editor(props:Props&{editor:PaymentSettingsController}){
 const {editor,kind}=props,state=useSyncExternalStore(editor.subscribe,editor.getSnapshot,editor.getSnapshot),confirmed=useRef(false),close=useRef(props.close),autoRecovered=useRef<string|null>(null);
 close.current=props.close;
 const result=state.write.phase==='committed'?state.write.result:null;
 useEffect(()=>{if(!result||confirmed.current)return;confirmed.current=true;close.current(true);},[result]);
 useEffect(()=>{
  const key=state.write.command?.requestKey??null;
  if(state.write.phase!=='uncertain'||!key){if(state.write.phase==='idle'||state.write.phase==='committed')autoRecovered.current=null;return;}
  if(autoRecovered.current!==key){autoRecovered.current=key;void editor.recover();}
 },[state.write.phase,state.write.command?.requestKey,editor]);
 if(state.disposed||!state.draft)return null;
 const draft=state.draft,editing=editor.record!==null,locked=editor.locked,cancel=()=>{if(state.write.phase==='committed'){props.close(true);return;}if(editor.requestClose())props.close();};
 return <><SettingsDialog visible className="bs-modal iw-arco-modal iw-arco-controls runtime-settings" title={`${editing?'编辑':'新增'}${names[kind]}`} autoFocus={false} onCancel={cancel} onOk={()=>{void editor.submit();}} confirmLoading={['submitting','recovering'].includes(state.write.phase)} okText="保存" okButtonProps={{disabled:!editor.writesEnabled||locked}}>
 <div className="bs-form-fields iw-form-fields"><Field title={kind==='accounts'?'账户名称':'名称'} required error={state.errors.name}><Input className="iw-arco-input" aria-label={kind==='accounts'?'账户名称':'名称'} value={draft.name} disabled={locked} autoComplete="off" onChange={name=>editor.update({name})}/></Field>
 {kind==='accounts'&&<><Field title="所属收款方式" required={!editing} error={state.errors.method}>{editing?<div className="bs-readonly">{draft.method?.name??'—'}</div>:<ReferenceSelect scope={props.scope} reader={props.directory} kind="payment-methods" label="所属收款方式" selected={draft.method} required disabled={locked} onChange={method=>editor.update({method})}/>}</Field>
 </>}
 {editing&&<Field title="使用状态"><div className="bs-switch"><Switch aria-label="使用状态" checked={draft.enabled} disabled={locked} onChange={enabled=>editor.update({enabled})}/><span>{draft.enabled?'正常':'已停用'}</span></div>{!draft.enabled&&<small>停用后新单据不能再选此{names[kind]}，历史记录不变。</small>}</Field>}</div>
 {!editor.writesEnabled&&<p className="runtime-settings-note" role="status">这里暂时不能保存。</p>}{state.write.phase==='rejected'&&<p className="bs-error" role="alert">{paymentRejectionMessage(state.write.error?.code??'')}</p>}
 {state.write.phase==='uncertain'&&<section className="bs-error" role="alert"><p>{uncertainOperation.body}</p><Button onClick={()=>{void editor.recover();}}>{uncertainOperation.check}</Button></section>}
 </SettingsDialog>{state.closePrompt&&<ConfirmDialog tone="danger" title={unsavedChanges.discardTitle} cancelLabel="继续编辑" confirmLabel="放弃修改" onCancel={()=>editor.keepEditing()} onConfirm={()=>{if(editor.discard())props.close();}}><p>{unsavedChanges.discardBody}</p></ConfirmDialog>}</>;
}

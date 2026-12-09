import { CUSTOMER_PRICE_TIER_OPTIONS, DEFAULT_CUSTOMER_PRICE_TIER, customerPriceTierLabel, isCustomerPriceTier } from '../../../../../../packages/application/src/customer-pricing.ts';
import { unsavedChanges, uncertainOperation } from '../common/dialog-copy.ts';
import { ConfirmDialog } from '../common/confirm-dialog.tsx';
import { ModalLoadingSkeleton } from '../common/loading-states.tsx';
import { SettingsDialog } from './settings-dialog.tsx';
import { Button, Input, Select, Switch } from '@arco-design/web-react';
import { useEffect, useRef, useSyncExternalStore, type ReactNode } from 'react';
import { partyLabels } from '../../../parties/contracts.ts';
import { rejectionMessage, type PartyMaintenanceController } from '../../../parties/controller.ts';
import { validCreditLimitInput, validName } from '../../../parties/response-validation.ts';

function Field(props:{title:string;required?:boolean;children:ReactNode}){return <div className="bs-field iw-form-field" role="group" aria-label={props.title}><span>{props.title}{props.required&&<i> *</i>}</span>{props.children}</div>;}
export default function PartyForm(props:{controller:PartyMaintenanceController}){
  const {controller}=props,state=useSyncExternalStore(controller.subscribe,controller.getSnapshot,controller.getSnapshot),editor=state.editor,write=state.write,label=partyLabels[controller.kind],autoChecked=useRef<string|null>(null);
  useEffect(()=>{
    const key=write.command?.requestKey??null;
    if(write.phase!=='uncertain'||!key){if(write.phase==='idle'||write.phase==='committed')autoChecked.current=null;return;}
    if(autoChecked.current!==key){autoChecked.current=key;void controller.checkReceipt();}
  },[write.phase,write.command?.requestKey,controller]);
  if(!editor||state.disposed||!controller.scope.active)return null;
  const editing=editor.action==='CREATE'||editor.action==='EDIT',pending=['submitting','checking','replaying'].includes(write.phase),uncertain=write.phase==='uncertain',locked=pending||uncertain||editor.phase!=='ready';
  const isCustomer=controller.kind==='CUSTOMER',recTier=editor.record?.priceTier??DEFAULT_CUSTOMER_PRICE_TIER,recCredit=editor.record?.creditLimit??'',trimmedCredit=editor.draftCreditLimit.trim();
  const unchangedEdit=editor.action==='EDIT'&&editor.record?.name===editor.draftName&&editor.record.enabled===editor.draftEnabled&&(!isCustomer||(editor.draftPriceTier===recTier&&trimmedCredit===recCredit));
  return <><SettingsDialog visible className="bs-modal iw-arco-modal iw-arco-controls runtime-settings" title={`${{CREATE:'新增',EDIT:'编辑',DISABLE:'要停用',RESTORE:'要恢复'}[editor.action]}${label}${editing?'':'吗？'}`} autoFocus={false} onCancel={()=>{controller.requestClose();}} onOk={()=>{void controller.submit();}} confirmLoading={pending} okText={editing?'保存':editor.action==='DISABLE'?'确认停用':'确定'} okButtonProps={{...(editor.action==='DISABLE'?{status:'danger' as const}:{}),disabled:locked||!validName(editor.draftName)||(isCustomer&&editing&&!validCreditLimitInput(trimmedCredit))||!!editor.current||unchangedEdit}}>
    {editor.phase==='loading'?<ModalLoadingSkeleton variant="form" label={`正在读取当前${label}…`} />:<>
    {editor.phase==='error'&&<p className="bs-error" role="alert">{editor.readError?.kind==='not-found'?'找不到这条资料。':'没打开，填好的内容还在。'}<Button type="text" onClick={()=>{void controller.retryDetail();}}>重试</Button></p>}
    <div className="bs-form-fields iw-form-fields"><Field title="名称" required>{editing?<Input className="iw-arco-input" aria-label="名称" value={editor.draftName} autoComplete="off" disabled={locked} onChange={name=>controller.editName(name)}/>:<div className="bs-readonly">{editor.record?.name??'尚未读取'}</div>}</Field>
      <Field title="编码"><div className="bs-readonly" role="textbox" aria-label="编码" aria-readonly="true">{editor.record?.code??'保存后生成'}</div></Field>
      {isCustomer&&<Field title="客户价格等级">{editing?<Select className="iw-arco-select" aria-label="客户价格等级" value={editor.draftPriceTier} disabled={locked} onChange={value=>{if(isCustomerPriceTier(value))controller.editPriceTier(value);}}>{CUSTOMER_PRICE_TIER_OPTIONS.map(opt=><Select.Option key={opt.value} value={opt.value}>{opt.label}</Select.Option>)}</Select>:<div className="bs-readonly">{customerPriceTierLabel(editor.record?.priceTier)}</div>}</Field>}
      {isCustomer&&<Field title="销售信用额度">{editing?<Input className="iw-arco-input" aria-label="销售信用额度" placeholder="留空表示不限额度，超额时开单仅提醒不拦截" value={editor.draftCreditLimit} autoComplete="off" disabled={locked} onChange={value=>controller.editCreditLimit(value)}/>:<div className="bs-readonly">{editor.record?.creditLimit!=null?'¥'+editor.record.creditLimit:'不限'}</div>}</Field>}
      {editor.action==='EDIT'&&<Field title="使用状态"><div className="bs-switch"><Switch aria-label="使用状态" checked={editor.draftEnabled} disabled={locked} onChange={enabled=>controller.editEnabled(enabled)}/><span>{editor.draftEnabled?'正常':'已停用'}</span></div></Field>}
    </div></>}
    {!editing&&editor.phase==='ready'&&<p>{editor.action==='DISABLE'?`停用后不能再选这个${label}，以前的单据还在。`:`恢复后，又能选这个${label}。`}</p>}
    {state.notice&&<p className="bs-error" role="alert">{state.notice}</p>}
    {write.phase==='rejected'&&<section className="bs-error" role="alert"><p>{rejectionMessage(write.error?.code??'')}</p>{editor.id&&<Button onClick={()=>{void controller.readCurrent();}}>看最新资料</Button>}</section>}
    {uncertain&&<section className="bs-error" role="alert"><p>{uncertainOperation.body}</p><div className="bs-row-actions"><Button onClick={()=>{void controller.checkReceipt();}}>{uncertainOperation.check}</Button><Button onClick={()=>{void controller.replayOriginal();}}>{uncertainOperation.retry}</Button></div></section>}
    {editor.current&&<section className="runtime-settings-note" role="status"><p>资料已更新：{editor.current.name} · {editor.current.enabled?'正常':'已停用'}。你填的内容还在。</p><Button onClick={()=>controller.prepareCurrentVersion()}>用新资料</Button></section>}
  </SettingsDialog>{editor.closePrompt&&<ConfirmDialog tone="danger" title={unsavedChanges.discardTitle} cancelLabel="继续编辑" confirmLabel="放弃修改" onCancel={()=>controller.keepEditing()} onConfirm={()=>controller.discardEditor()}><p>{unsavedChanges.discardBody}</p></ConfirmDialog>}</>;
}

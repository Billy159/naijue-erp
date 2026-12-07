import { Button, Checkbox, Input, Switch } from '@arco-design/web-react';
import { useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from 'react';
import type { LatestQuery, ReadScope } from '../../../loading/index.ts';
import { partyLabels, rejectionMessage, validName, type PartyMaintenanceController } from '../../../parties/index.ts';
import { PaymentSettingsController, paymentRejectionMessage, type PaymentSettingsKind, type PaymentSettingsProps, type PaymentSettingsRecord } from '../../../payment-settings/index.ts';
import { StoreMaintenanceController, storeRejectionMessage, type SettingsDirectoryReader, type StoreSettingsDetail, type StoreSettingsDetailQuery, type StoreSettingsEntry, type StoreSettingsKind } from '../../../settings/stores/index.ts';
import { staffRejectionMessage, type StaffEditorIntent, type StaffSettingsController, type StaffSettingsProps, type StaffSettingsRecord } from '../../../staff-settings/index.ts';
import { ConfirmDialog, uncertainOperation, unsavedChanges } from '../common/ui.tsx';
import { ReferenceSelect, SettingsDialog, SmallSelect, readMessage } from './shared.tsx';

const storeNames = { stores: '营业厅', warehouses: '仓库' } as const;
const paymentNames = { methods: '收款方式', accounts: '资金账户' } as const;

function Field(p: { title: string; required?: boolean; error?: string | undefined; children: ReactNode }) {
  return <div className="bs-field iw-form-field" role="group" aria-label={p.title}><span>{p.title}{p.required && <i> *</i>}</span>{p.children}{p.error && <small className="bs-error" role="alert">{p.error}</small>}</div>;
}
function useAutoRecover(phase: string, key: string | null, recover: () => Promise<unknown>) {
  const seen = useRef<string | null>(null);
  useEffect(() => {
    if (phase !== 'uncertain' || !key) { if (phase === 'idle' || phase === 'committed') seen.current = null; return; }
    if (seen.current !== key) { seen.current = key; void recover(); }
  }, [phase, key, recover]);
}
function DetailDialog<P, D, R>(p: { detail: LatestQuery<P, D>; extract: (d: D) => R | null; title: string; missing: string; className?: string; onRecord: (r: R) => void; close: () => void }) {
  const state = useSyncExternalStore(p.detail.subscribe, p.detail.getSnapshot, p.detail.getSnapshot), done = useRef(false);
  const found = state.success ? p.extract(state.success.data) : null;
  useEffect(() => { if (!done.current && state.phase === 'success' && found) { done.current = true; p.onRecord(found); } }, [state, found, p.onRecord]);
  return <SettingsDialog visible className={p.className ?? 'bs-modal iw-arco-modal iw-arco-controls'} title={p.title} autoFocus={false} onCancel={p.close} footer={<Button onClick={p.close}>取消</Button>}>
    {state.phase === 'loading' || state.phase === 'idle' ? <p role="status">正在加载…</p> : state.phase === 'error' ? <p className="bs-error" role="alert">{readMessage(state.error)}<Button type="text" onClick={() => { if (state.request) void p.detail.run(state.request.parameters); }}>重试</Button></p> : <p role="status">{found ? '正在打开…' : p.missing}</p>}
  </SettingsDialog>;
}
const DiscardPrompt = (p: { open: boolean; keep: () => void; discard: () => void }) => p.open ? <ConfirmDialog tone="danger" title={unsavedChanges.discardTitle} cancelLabel="继续编辑" confirmLabel="放弃修改" onCancel={p.keep} onConfirm={p.discard}><p>{unsavedChanges.discardBody}</p></ConfirmDialog> : null;

export interface StoreFormProps { scope: ReadScope; kind: StoreSettingsKind; editor: StoreMaintenanceController | null; detail: LatestQuery<StoreSettingsDetailQuery, StoreSettingsDetail> | null; directory: SettingsDirectoryReader | undefined; onRecord: (r: StoreSettingsEntry) => void; onSaved: () => void; close: () => void }
export function StoreFormDialog(props: StoreFormProps) {
  if (props.editor) return <StoreEditor key={props.editor.record?.id ?? 'new'} {...props} editor={props.editor}/>;
  return props.detail ? <DetailDialog detail={props.detail} extract={d => d.item} title={`编辑${storeNames[props.kind]}`} missing="找不到这条资料。" onRecord={props.onRecord} close={props.close}/> : null;
}
function StoreEditor(props: StoreFormProps & { editor: StoreMaintenanceController }) {
  const { editor, kind } = props, state = useSyncExternalStore(editor.subscribe, editor.getSnapshot, editor.getSnapshot), committed = useRef(false);
  useEffect(() => { if (state.write.phase === 'committed' && !committed.current) { committed.current = true; props.onSaved(); props.close(); } }, [state.write.phase, props.onSaved, props.close]);
  useAutoRecover(state.write.phase, state.write.command?.requestKey ?? null, () => editor.recover());
  if (state.disposed || !state.draft) return null;
  const draft = state.draft, editing = editor.record !== null, locked = editor.locked;
  return <><SettingsDialog className="bs-modal iw-arco-modal iw-arco-controls runtime-settings" visible title={`${editing ? '编辑' : '新增'}${storeNames[kind]}`} onCancel={() => { if (editor.requestClose()) props.close(); }} onOk={() => void editor.submit()} confirmLoading={state.write.phase === 'submitting' || state.write.phase === 'recovering'} okText="保存" autoFocus={false} okButtonProps={{ disabled: !editor.writesEnabled || locked }}>
    <div className="bs-form-fields iw-form-fields"><Field title="名称" required error={state.errors.name}><Input className="iw-arco-input" aria-label="名称" value={draft.name} autoComplete="off" disabled={locked} onChange={name => editor.update({ name })}/></Field>
      {kind === 'stores' ? <><Field title="默认零售客户" error={state.errors.customer}><ReferenceSelect scope={props.scope} reader={props.directory} kind="customers" label="默认零售客户" selected={draft.customer} disabled={locked} onChange={customer => editor.update({ customer })}/></Field>
        {editing && <Field title="默认出库仓" error={state.errors.warehouse}><ReferenceSelect scope={props.scope} reader={props.directory} kind="warehouses" label="默认出库仓" selected={draft.warehouse} hallId={editor.record?.id ?? null} disabled={locked} onChange={warehouse => editor.update({ warehouse })}/></Field>}</>
        : <Field title="所属营业厅" required error={state.errors.hall}><ReferenceSelect scope={props.scope} reader={props.directory} kind="halls" label="所属营业厅" selected={draft.hall} required disabled={locked} onChange={hall => editor.update({ hall })}/></Field>}
      {editing && <Field title="使用状态"><div className="bs-switch"><Switch aria-label="使用状态" checked={draft.enabled} disabled={locked} onChange={enabled => editor.update({ enabled })}/><span>{draft.enabled ? '正常' : '已停用'}</span></div>{!draft.enabled && <small>停用后新单据将不能再选择此{storeNames[kind]}，历史单据不受影响。</small>}</Field>}
    </div>
    {!editor.writesEnabled && <p className="runtime-settings-note" role="status">这里暂时不能保存。</p>}
    {state.write.phase === 'rejected' && <p className="bs-error" role="alert">{storeRejectionMessage(state.write.error?.code ?? '')}</p>}
    {(state.write.phase === 'uncertain' || state.write.phase === 'recovering') && <div className="bs-error" role="alert">{uncertainOperation.body}<Button type="text" loading={state.write.phase === 'recovering'} disabled={state.write.phase === 'recovering'} onClick={() => void editor.recover()}>{uncertainOperation.check}</Button></div>}
  </SettingsDialog><DiscardPrompt open={state.closePrompt} keep={() => editor.keepEditing()} discard={() => { if (editor.discard()) props.close(); }}/></>;
}

export function PartyForm(props: { controller: PartyMaintenanceController }) {
  const { controller } = props, state = useSyncExternalStore(controller.subscribe, controller.getSnapshot, controller.getSnapshot), editor = state.editor, write = state.write, label = partyLabels[controller.kind];
  useAutoRecover(write.phase, write.command?.requestKey ?? null, () => controller.checkReceipt());
  if (!editor || state.disposed || !controller.scope.active) return null;
  const editing = editor.action === 'CREATE' || editor.action === 'EDIT', pending = ['submitting', 'checking', 'replaying'].includes(write.phase), uncertain = write.phase === 'uncertain', locked = pending || uncertain || editor.phase !== 'ready';
  return <><SettingsDialog visible className="bs-modal iw-arco-modal iw-arco-controls runtime-settings" title={`${{ CREATE: '新增', EDIT: '编辑', DISABLE: '要停用', RESTORE: '要恢复' }[editor.action]}${label}${editing ? '' : '吗？'}`} autoFocus={false} onCancel={() => { controller.requestClose(); }} onOk={() => void controller.submit()} confirmLoading={pending} okText={editing ? '保存' : editor.action === 'DISABLE' ? '确认停用' : '确定'} okButtonProps={{ ...(editor.action === 'DISABLE' ? { status: 'danger' as const } : {}), disabled: locked || !validName(editor.draftName) || !!editor.current || editor.action === 'EDIT' && editor.record?.name === editor.draftName && editor.record.enabled === editor.draftEnabled }}>
    {editor.phase === 'loading' && <p role="status">正在读取当前{label}…</p>}
    {editor.phase === 'error' && <p className="bs-error" role="alert">{editor.readError?.kind === 'not-found' ? '找不到这条资料。' : '没打开，填好的内容还在。'}<Button type="text" onClick={() => void controller.retryDetail()}>重试</Button></p>}
    <div className="bs-form-fields iw-form-fields"><Field title="名称" required>{editing ? <Input className="iw-arco-input" aria-label="名称" value={editor.draftName} autoComplete="off" disabled={locked} onChange={name => controller.editName(name)}/> : <div className="bs-readonly">{editor.record?.name ?? '尚未读取'}</div>}</Field>
      <Field title="编码"><div className="bs-readonly" role="textbox" aria-label="编码" aria-readonly="true">{editor.record?.code ?? '保存后生成'}</div></Field>
      {editor.action === 'EDIT' && <Field title="使用状态"><div className="bs-switch"><Switch aria-label="使用状态" checked={editor.draftEnabled} disabled={locked} onChange={enabled => controller.editEnabled(enabled)}/><span>{editor.draftEnabled ? '正常' : '已停用'}</span></div></Field>}
    </div>
    {!editing && editor.phase === 'ready' && <p>{editor.action === 'DISABLE' ? `停用后不能再选这个${label}，以前的单据还在。` : `恢复后，又能选这个${label}。`}</p>}
    {state.notice && <p className="bs-error" role="alert">{state.notice}</p>}
    {write.phase === 'rejected' && <section className="bs-error" role="alert"><p>{rejectionMessage(write.error?.code ?? '')}</p>{editor.id && <Button onClick={() => void controller.readCurrent()}>看最新资料</Button>}</section>}
    {uncertain && <section className="bs-error" role="alert"><p>{uncertainOperation.body}</p><div className="bs-row-actions"><Button onClick={() => void controller.checkReceipt()}>{uncertainOperation.check}</Button><Button onClick={() => void controller.replayOriginal()}>{uncertainOperation.retry}</Button></div></section>}
    {editor.current && <section className="runtime-settings-note" role="status"><p>资料已更新：{editor.current.name} · {editor.current.enabled ? '正常' : '已停用'}。你填的内容还在。</p><Button onClick={() => controller.prepareCurrentVersion()}>用新资料</Button></section>}
  </SettingsDialog><DiscardPrompt open={editor.closePrompt} keep={() => controller.keepEditing()} discard={() => { controller.discardEditor(); }}/></>;
}

export interface PaymentFormProps extends PaymentSettingsProps { kind: PaymentSettingsKind; editor: PaymentSettingsController | null; detail: LatestQuery<{ id: string }, PaymentSettingsRecord | null> | null; onRecord: (r: PaymentSettingsRecord) => void; close: (readbackConfirmed?: true) => void }
export function PaymentForm(props: PaymentFormProps) {
  if (props.editor) return <PaymentEditor {...props} editor={props.editor}/>;
  return props.detail ? <DetailDialog detail={props.detail} extract={d => d} title={`编辑${paymentNames[props.kind]}`} missing="找不到这条资料。" onRecord={props.onRecord} close={() => props.close()}/> : null;
}
function PaymentEditor(props: PaymentFormProps & { editor: PaymentSettingsController }) {
  const { editor, kind } = props, state = useSyncExternalStore(editor.subscribe, editor.getSnapshot, editor.getSnapshot), confirmed = useRef(false), close = useRef(props.close);
  close.current = props.close;
  const result = state.write.phase === 'committed' ? state.write.result : null;
  useEffect(() => { if (!result || confirmed.current) return; confirmed.current = true; close.current(true); }, [result]);
  useAutoRecover(state.write.phase, state.write.command?.requestKey ?? null, () => editor.recover());
  if (state.disposed || !state.draft) return null;
  const draft = state.draft, editing = editor.record !== null, locked = editor.locked;
  return <><SettingsDialog visible className="bs-modal iw-arco-modal iw-arco-controls runtime-settings" title={`${editing ? '编辑' : '新增'}${paymentNames[kind]}`} autoFocus={false} onCancel={() => { if (state.write.phase === 'committed') props.close(true); else if (editor.requestClose()) props.close(); }} onOk={() => void editor.submit()} confirmLoading={['submitting', 'recovering'].includes(state.write.phase)} okText="保存" okButtonProps={{ disabled: !editor.writesEnabled || locked }}>
    <div className="bs-form-fields iw-form-fields"><Field title={kind === 'accounts' ? '账户名称' : '名称'} required error={state.errors.name}><Input className="iw-arco-input" aria-label={kind === 'accounts' ? '账户名称' : '名称'} value={draft.name} disabled={locked} autoComplete="off" onChange={name => editor.update({ name })}/></Field>
      {kind === 'accounts' && <Field title="所属收款方式" required={!editing} error={state.errors.method}>{editing ? <div className="bs-readonly">{draft.method?.name ?? '—'}</div> : <ReferenceSelect scope={props.scope} reader={props.directory} kind="payment-methods" label="所属收款方式" selected={draft.method} required disabled={locked} onChange={method => editor.update({ method })}/>}</Field>}
      {editing && <Field title="使用状态"><div className="bs-switch"><Switch aria-label="使用状态" checked={draft.enabled} disabled={locked} onChange={enabled => editor.update({ enabled })}/><span>{draft.enabled ? '正常' : '已停用'}</span></div>{!draft.enabled && <small>停用后新单据不能再选此{paymentNames[kind]}，历史记录不变。</small>}</Field>}
    </div>
    {!editor.writesEnabled && <p className="runtime-settings-note" role="status">这里暂时不能保存。</p>}{state.write.phase === 'rejected' && <p className="bs-error" role="alert">{paymentRejectionMessage(state.write.error?.code ?? '')}</p>}
    {state.write.phase === 'uncertain' && <section className="bs-error" role="alert"><p>{uncertainOperation.body}</p><Button onClick={() => void editor.recover()}>{uncertainOperation.check}</Button></section>}
  </SettingsDialog><DiscardPrompt open={state.closePrompt} keep={() => editor.keepEditing()} discard={() => { if (editor.discard()) props.close(); }}/></>;
}

export interface StaffFormProps extends StaffSettingsProps { editor: StaffSettingsController | null; detail: LatestQuery<{ id: string }, StaffSettingsRecord | null> | null; intent: StaffEditorIntent; onRecord: (r: StaffSettingsRecord) => void; close: () => void }
export function StaffForm(props: StaffFormProps) {
  if (props.editor) return <StaffEditor {...props} editor={props.editor}/>;
  return props.detail ? <DetailDialog detail={props.detail} extract={d => d} className="bs-modal bs-modal-staff iw-arco-modal iw-arco-controls" title="员工资料" missing="找不到这名员工。" onRecord={props.onRecord} close={props.close}/> : null;
}
function StaffEditor(props: StaffFormProps & { editor: StaffSettingsController }) {
  const { editor } = props, state = useSyncExternalStore(editor.subscribe, editor.getSnapshot, editor.getSnapshot), password = useRef<HTMLDivElement>(null), [passwordKey, setPasswordKey] = useState(0), confirmed = useRef(false);
  useEffect(() => () => editor.passwordInputDetached(), [editor]);
  useEffect(() => { if (state.write.phase === 'committed' && state.readback.phase === 'idle') void editor.readback(); if (state.write.phase === 'committed' && state.readback.phase === 'ready' && !confirmed.current) { confirmed.current = true; props.close(); } }, [state.write.phase, state.readback.phase, editor, props.close]);
  useAutoRecover(state.write.phase, state.write.original?.requestKey ?? null, () => editor.recover());
  if (state.disposed || !state.draft) return null;
  const draft = state.draft, record = editor.record, editing = editor.intent === 'edit', hadAccount = !!record?.account, locked = editor.locked, requiresHall = props.roles.find(r => r.value === draft.role)?.requiresHall === true;
  const submit = () => { const value = password.current?.querySelector('input')?.value ?? ''; if (Object.keys(editor.validate(value.length > 0)).length) return; void editor.submit(value); setPasswordKey(v => v + 1); };
  const roles = props.roles.map(r => ({ value: r.value, label: r.label })); if (draft.role && !roles.some(r => r.value === draft.role)) roles.unshift({ value: draft.role, label: '原角色未配置' });
  const willForceRelogin = editing && hadAccount && (draft.role !== record?.role || (draft.hall?.id ?? null) !== (record?.hall?.id ?? null) || state.passwordIntent);
  return <><SettingsDialog visible className={`bs-modal iw-arco-modal iw-arco-controls runtime-settings${editing ? ' bs-modal-staff' : ''}`} title={editing ? `${record ? '编辑' : '新增'}员工` : editor.intent === 'LEAVE' ? '要办理离职吗？' : '要恢复在职吗？'} autoFocus={false} onCancel={() => { if (editor.requestClose()) props.close(); }} onOk={submit} confirmLoading={['submitting', 'recovering'].includes(state.write.phase)} okText={editing ? '保存' : editor.intent === 'LEAVE' ? '确认离职' : '确定'} okButtonProps={{ ...(editor.intent === 'LEAVE' ? { status: 'danger' as const } : {}), disabled: !editor.writesEnabled || locked }}>
    {editing ? <div className="bs-form-fields iw-form-fields bs-staff-fields"><Field title="姓名" required error={state.errors.name}><Input className="iw-arco-input" aria-label="姓名" value={draft.name} disabled={locked} onChange={name => editor.update({ name })} autoComplete="off"/></Field><Field title="角色" required error={state.errors.role}><SmallSelect label="角色" placeholder="请选择" value={draft.role} items={roles} disabled={locked} onChange={role => editor.update({ role })}/></Field>
      <Field title="所属营业厅" required={requiresHall} error={state.errors.hall}><ReferenceSelect scope={props.scope} reader={props.directory} kind="halls" label="所属营业厅" selected={draft.hall} required={requiresHall} disabled={locked} onChange={hall => editor.update({ hall })}/></Field><Field title="联系方式" error={state.errors.contact}><Input className="iw-arco-input" aria-label="联系方式" value={draft.contact} disabled={locked} onChange={contact => editor.update({ contact })}/></Field>
      {!record && <div className="bs-wide"><Checkbox checked={draft.loginEnabled} disabled={locked} onChange={loginEnabled => { editor.update({ loginEnabled, ...(!loginEnabled ? { loginName: '' } : {}) }); if (!loginEnabled) setPasswordKey(v => v + 1); }}>同步开通登录账号</Checkbox></div>}
      {record && !hadAccount && !draft.loginEnabled && <Field title="登录账号"><div className="bs-readonly">未开通</div></Field>}
      {(hadAccount || draft.loginEnabled) && <Field title="登录账号" required error={state.errors.loginName}><Input className="iw-arco-input" aria-label="登录账号" value={draft.loginName} disabled={locked} onChange={loginName => editor.update({ loginName })} autoComplete="off"/></Field>}
      {(hadAccount || draft.loginEnabled) && <Field title={hadAccount ? '重置密码' : '初始密码'} required={!hadAccount} error={state.errors.password}><div ref={password}><Input.Password key={passwordKey} className="iw-arco-input" aria-label={hadAccount ? '重置密码' : '初始密码'} defaultValue="" autoComplete="new-password" disabled={locked} placeholder={hadAccount ? '留空保留原密码' : ''} onChange={v => editor.setPasswordIntent(v.length > 0)}/></div></Field>}
      {record && <Field title="登录权限" error={state.errors.loginEnabled}><div className="bs-switch"><Switch aria-label="登录权限" checked={draft.loginEnabled} disabled={locked || record.employmentStatus === '离职'} onChange={loginEnabled => editor.update({ loginEnabled })}/><span>{draft.loginEnabled ? '已开通' : '已关闭'}</span></div></Field>}
    </div> : <p>{editor.intent === 'LEAVE' ? `「${record?.name ?? ''}」离职后不能登录，之前的单据还在。` : `「${record?.name ?? ''}」恢复在职后还是不能登录。要登录，请到员工资料里开通。`}</p>}
    {willForceRelogin && <p className="runtime-settings-note" role="status">保存后该员工需重新登录，新权限或新密码才会生效。</p>}
    {!editor.writesEnabled && <p className="runtime-settings-note" role="status">这里暂时不能保存。</p>}
    {state.needsPasswordReentry && !locked && <p className="bs-error" role="status">密码已清空，请再输一次。{hadAccount && <Button type="text" onClick={() => { editor.cancelPasswordReset(); setPasswordKey(v => v + 1); }}>不改密码</Button>}</p>}
    {state.write.phase === 'rejected' && <p className="bs-error" role="alert">{staffRejectionMessage(state.write.error?.code ?? '')}</p>}
    {state.write.phase === 'uncertain' && <section className="bs-error" role="alert"><p>{uncertainOperation.body}</p><Button onClick={() => void editor.recover()}>{uncertainOperation.check}</Button></section>}
    {state.write.phase === 'committed' && <p role="status">{state.readback.phase === 'error' ? '已保存，暂时看不到最新资料。' : '已保存，正在刷新…'}{state.readback.phase === 'error' && <Button onClick={() => void editor.readback()}>重试</Button>}</p>}
  </SettingsDialog><DiscardPrompt open={state.closePrompt} keep={() => editor.keepEditing()} discard={() => { if (editor.discard()) props.close(); }}/></>;
}

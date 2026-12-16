import { unsavedChanges, uncertainOperation } from '../common/dialog-copy.ts';
import { ConfirmDialog } from '../common/confirm-dialog.tsx';
import { SettingsDialog } from './settings-dialog.tsx';
import { ModalLoadingSkeleton } from '../common/loading-states.tsx';
import { Button, Input, Radio, Switch } from '@arco-design/web-react';
import { useEffect, useRef, useSyncExternalStore, type ReactNode } from 'react';
import type { ReadScope } from '../../../loading/read-scope.ts';
import type { LatestQuery } from '../../../loading/latest-query.ts';
import type { StoreSettingsDetail, StoreSettingsDetailQuery, StoreSettingsEntry, StoreSettingsKind } from '../../../settings/stores/contracts.ts';
import type { SettingsDirectoryReader } from '../../../settings/stores/maintenance-contracts.ts';
import { StoreMaintenanceController, storeRejectionMessage } from '../../../settings/stores/maintenance-controller.ts';
import { ReferenceSelect, readMessage } from './controls.tsx';

interface Props {
  scope: ReadScope; kind: StoreSettingsKind; editor: StoreMaintenanceController | null;
  detail: LatestQuery<StoreSettingsDetailQuery, StoreSettingsDetail> | null;
  directory: SettingsDirectoryReader | undefined;
  onRecord: (record: StoreSettingsEntry) => void; onSaved: () => void; close: () => void;
}
const names = { stores: '营业厅', warehouses: '仓库' } as const;
function Field(props: { title: string; required?: boolean; error?: string | undefined; children: ReactNode }) {
  return <div className="bs-field iw-form-field" role="group" aria-label={props.title}><span>{props.title}{props.required && <i> *</i>}</span>{props.children}{props.error && <small className="bs-error" role="alert">{props.error}</small>}</div>;
}
export default function StoreFormDialog(props: Props) {
  if (props.editor) return <Editor key={props.editor.record?.id ?? 'new'} {...props} editor={props.editor}/>;
  return props.detail ? <Detail {...props} detail={props.detail}/> : null;
}
function Detail(props: Props & { detail: NonNullable<Props['detail']> }) {
  const state = useSyncExternalStore(props.detail.subscribe, props.detail.getSnapshot, props.detail.getSnapshot);
  const delivered = useRef(false);
  useEffect(() => { if (!delivered.current && state.phase === 'success' && state.success?.data.item) { delivered.current = true; props.onRecord(state.success.data.item); } }, [state, props.onRecord]);
  return <SettingsDialog visible className="bs-modal iw-arco-modal iw-arco-controls" title={`编辑${names[props.kind]}`} autoFocus={false} footer={<Button onClick={props.close}>取消</Button>} onCancel={props.close}>
    {state.phase === 'loading' || state.phase === 'idle' ? <ModalLoadingSkeleton variant="form" label={`正在加载${names[props.kind]}…`} /> : state.phase === 'error' ? <p className="bs-error" role="alert">{readMessage(state.error)}<Button type="text" onClick={() => { if (state.request) void props.detail.run(state.request.parameters); }}>重试</Button></p> : state.success?.data.item ? <ModalLoadingSkeleton variant="form" label="正在打开…" /> : <p role="status">找不到这条资料。</p>}
  </SettingsDialog>;
}
function Editor(props: Props & { editor: StoreMaintenanceController }) {
  const { editor, kind } = props;
  const state = useSyncExternalStore(editor.subscribe, editor.getSnapshot, editor.getSnapshot), committed = useRef(false), autoRecovered = useRef<string | null>(null);
  useEffect(() => { if (state.write.phase === 'committed' && !committed.current) { committed.current = true; props.onSaved(); props.close(); } }, [state.write.phase, props.onSaved, props.close]);
  useEffect(() => {
    const key = state.write.command?.requestKey ?? null;
    if (state.write.phase !== 'uncertain' || !key) { if (state.write.phase === 'idle' || state.write.phase === 'committed') autoRecovered.current = null; return; }
    if (autoRecovered.current !== key) { autoRecovered.current = key; void editor.recover(); }
  }, [state.write.phase, state.write.command?.requestKey, editor]);
  if (state.disposed || !state.draft) return null;
  const draft = state.draft, editing = editor.record !== null, locked = editor.locked;
  const cancel = () => { if (editor.requestClose()) props.close(); };
  return <><SettingsDialog className="bs-modal iw-arco-modal iw-arco-controls runtime-settings" visible title={`${editing ? '编辑' : '新增'}${names[kind]}`} onCancel={cancel} onOk={() => { void editor.submit(); }} confirmLoading={state.write.phase === 'submitting' || state.write.phase === 'recovering'}
    okText="保存" autoFocus={false} okButtonProps={{ disabled: !editor.writesEnabled || locked }}>
    <div className="bs-form-fields iw-form-fields"><Field title="名称" required error={state.errors.name}><Input className="iw-arco-input" aria-label="名称" value={draft.name} autoComplete="off" disabled={locked} onChange={name => editor.update({ name })}/></Field>
      {kind === 'stores' ? <><Field title="默认零售客户" error={state.errors.customer}><ReferenceSelect scope={props.scope} reader={props.directory} kind="customers" label="默认零售客户" selected={draft.customer} disabled={locked} onChange={customer => editor.update({ customer })}/></Field>
        {editing && <Field title="默认出库仓" error={state.errors.warehouse}><ReferenceSelect scope={props.scope} reader={props.directory} kind="warehouses" label="默认出库仓" selected={draft.warehouse} hallId={editor.record?.id ?? null} disabled={locked} onChange={warehouse => editor.update({ warehouse })}/></Field>}
        <Field title="收银模式"><Radio.Group value={draft.cashierMode} disabled={locked} onChange={v => editor.update({ cashierMode: v === 'SELF' ? 'SELF' : 'MALL' })}><Radio value="MALL">商场收银</Radio><Radio value="SELF">自收银</Radio></Radio.Group></Field>
        <Field title="调拨允许负库存"><div className="bs-switch"><Switch aria-label="调拨允许负库存" checked={draft.allowNegativeStock} disabled={locked} onChange={allowNegativeStock => editor.update({ allowNegativeStock })}/><span>{draft.allowNegativeStock ? '允许' : '不允许'}</span></div></Field></>
        : <Field title="所属营业厅" required error={state.errors.hall}><ReferenceSelect scope={props.scope} reader={props.directory} kind="halls" label="所属营业厅" selected={draft.hall} required disabled={locked} onChange={hall => editor.update({ hall })}/></Field>}
      {editing && <Field title="使用状态"><div className="bs-switch"><Switch aria-label="使用状态" checked={draft.enabled} disabled={locked} onChange={enabled => editor.update({ enabled })}/><span>{draft.enabled ? '正常' : '已停用'}</span></div>{!draft.enabled && <small>停用后新单据将不能再选择此{names[kind]}，历史单据不受影响。</small>}</Field>}
    </div>
    {!editor.writesEnabled && <p className="runtime-settings-note" role="status">这里暂时不能保存。</p>}
    {state.write.phase === 'rejected' && <p className="bs-error" role="alert">{storeRejectionMessage(state.write.error?.code ?? '')}</p>}
    {(state.write.phase === 'uncertain' || state.write.phase === 'recovering') && <div className="bs-error" role="alert">{uncertainOperation.body}<Button type="text" loading={state.write.phase === 'recovering'} disabled={state.write.phase === 'recovering'} onClick={() => { void editor.recover(); }}>{uncertainOperation.check}</Button></div>}
  </SettingsDialog>{state.closePrompt && <ConfirmDialog tone="danger" title={unsavedChanges.discardTitle} cancelLabel="继续编辑" confirmLabel="放弃修改" onCancel={() => editor.keepEditing()} onConfirm={() => { if (editor.discard()) props.close(); }}><p>{unsavedChanges.discardBody}</p></ConfirmDialog>}</>;
}

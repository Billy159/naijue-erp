import { useEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from 'react';
import Input from '@arco-design/web-react/es/Input';
import Modal from '@arco-design/web-react/es/Modal';
import { LatestQuery, type QueryRead } from '../../../loading/latest-query.ts';
import { InlineLoadingNotice } from '../common/loading-states.tsx';
import { HttpQueryError } from '../../../transport/http-query.ts';
import { CatalogueEditorController, type CatalogueEditorDraft } from '../../../product-settings/catalogue-maintenance-state.ts';
import type { CatalogueMaintenanceCommand, CatalogueMaintenanceResult } from '../../../product-settings/catalogue-maintenance-http-client.ts';
import type { CatalogueMaintenanceCapability } from '../../../product-settings/colors/contracts.ts';
import type { CataloguePageOptions } from './entry.tsx';
import { unsavedChanges } from '../common/dialog-copy.ts';
import { ConfirmDialog } from '../common/confirm-dialog.tsx';
import { Pagination } from '../common/ui/pagination.tsx';

export const tabs = [['colors', '颜色'], ['groups', '尺码组'], ['fits', '版型'], ['seasons', '季节']] as const;
export function Head({ title, children }: { title: string; children?: ReactNode }) {
  return <div className="gold-head iw-head pc-page-head"><h1>{title}</h1><div className="actions iw-head-actions">{children}</div></div>;
}
export const maintenanceUnavailable = '当前入口的维护尚未接通，资料以只读方式显示。';
export function MaintenanceNotice({ capability, inline = false }: { capability: CatalogueMaintenanceCapability | undefined; inline?: boolean }) {
  return capability ? null : inline
    ? <span className="hint" role="status">{maintenanceUnavailable}</span>
    : <div className="hint spaced" role="status">{maintenanceUnavailable}</div>;
}
const sourceModalCss = `
.pc-arco-modal,.pc-arco-modal .arco-modal{width:min(480px,94vw)!important;border-radius:4px;padding:0;color:var(--ca-ink);font:13px var(--ca-font-sans)}
.pc-arco-modal.pc-wide,.pc-arco-modal.pc-wide .arco-modal{width:min(780px,94vw)!important}
.pc-arco-modal .arco-modal-header{height:auto;min-height:43px;padding:11px 14px;border-bottom:1px solid var(--ca-line)}
.pc-arco-modal .arco-modal-title{font-size:16px;font-weight:600}
.pc-arco-modal .arco-modal-content{padding:12px 14px;max-height:min(65vh,650px);overflow:auto;border-bottom:0}
.pc-arco-modal .arco-modal-footer{padding:9px 14px;border-top:1px solid var(--ca-line)}
.pc-arco-modal .pc-modal-foot{display:flex;align-items:center;justify-content:flex-end;gap:8px}
.pc-arco-modal .pc-delete-left{margin-right:auto;color:var(--ca-critical)}
.pc-arco-modal .pc-modal-body .field{display:flex;flex-direction:column;gap:4px;margin:0 0 9px;color:var(--ca-ink-2);font-size:12px}
.pc-arco-modal .pc-modal-body input{box-sizing:border-box;height:32px;font-size:13px}
.pc-arco-modal .pc-modal-body .pc-arco-host{margin:4px 0 12px}
.pc-arco-modal .pc-spec-transfer{min-height:320px;height:auto;margin:0 0 8px}
.pc-arco-modal .pc-spec-transfer .arco-transfer{width:100%;min-height:296px;font-size:13px}
.pc-arco-modal .pc-spec-transfer .arco-transfer-view{min-width:0;flex:1;height:296px;border-color:var(--ca-line)}
.pc-arco-modal .pc-spec-transfer .arco-transfer-view-content-item{min-height:31px}
.pc-arco-modal .pc-spec-transfer .arco-transfer-view-header{background:var(--ca-table-head)}
`;
export function SourceModal({ title, children, footer, close, wide = false }: { title: string; children: ReactNode; footer: ReactNode; close: () => void; wide?: boolean }) {
  return <>
    <style>{sourceModalCss}</style>
    <Modal visible title={title} footer={<div className="pc-modal-foot">{footer}</div>} className={"pc-arco-modal iw-arco-controls" + (wide ? " pc-wide" : "")} maskClosable={false} unmountOnExit onCancel={close} onOk={close}><div className="pc-modal-body">{children}</div></Modal>
  </>;
}
export function useRead<P, D>(options: Pick<CataloguePageOptions, 'scope' | 'onAccessFailure'>, execute: (read: QueryRead<P>) => Promise<D>, initial: P) {
  const query = useMemo(() => new LatestQuery({ scope: options.scope, execute }), [options.scope, execute]);
  const snapshot = useSyncExternalStore(query.subscribe, query.getSnapshot, query.getSnapshot);
  useEffect(() => { void query.run(initial); return () => query.dispose(); }, [query]);
  useEffect(() => {
    const error = snapshot.error as { kind?: string } | null;
    if (error?.kind === 'unauthenticated' || error?.kind === 'forbidden') {
      options.scope.dispose(); options.onAccessFailure(error.kind);
    }
  }, [snapshot.error, options]);
  return { query, snapshot };
}
export function ReadNotice({ phase, error, retry, cancel }: { phase: string; error: unknown; retry: () => void; cancel: () => void }) {
  if (phase === 'loading') return <InlineLoadingNotice label="正在读取资料…" onCancel={cancel} />;
  const message = error instanceof HttpQueryError ? ({ unauthenticated: '登录已失效，请重新登录。', forbidden: '没有读取此资料的权限。', unavailable: '资料尚未准备好，请稍后重试。', 'not-implemented': '此读取能力尚未接入。', timeout: '读取超时，请重试。', network: '无法连接服务器，请重试。', 'malformed-response': '服务器返回的资料不完整，请重试。', 'too-large': '资料超出安全读取上限，未截断显示。' } as Readonly<Record<string, string>>)[error.kind] ?? '资料读取失败，请重试。' : '资料读取失败，请重试。';
  return <div className="inline-error" role={phase === 'error' ? 'alert' : 'status'}>{phase === 'error' || phase === 'stale' || phase === 'idle' ? <>{phase === 'idle' ? '尚未读取资料。' : phase === 'stale' && !error ? '本次读取已停止，仍显示上次成功读取的资料。' : message} <button className="btn ghost" onClick={retry}>重试加载资料</button></> : null}</div>;
}
export function Pager({ options, page, pageSize, total, change, disabled = false }: { options: CataloguePageOptions; page: number; pageSize: 20 | 50 | 100; total: number; change: (page: number, size: 20 | 50 | 100) => void; disabled?: boolean }) {
  const busy = disabled || !options.scope.active;
  return <Pagination page={page} size={pageSize} total={total} busy={busy} unit="条" pageSizes={[20, 50, 100]} className="pc-pagination pc-settings-pagination" selectLabel="商品设置每页条数"
    change={next => { if (!busy && Number.isSafeInteger(next) && next > 0 && next <= Math.max(1, Math.ceil(total / pageSize))) change(next, pageSize); }}
    sizeChange={size => { if (!busy && (size === 20 || size === 50 || size === 100)) change(1, size); }} />;
}

export function useCommand(options: CataloguePageOptions, capability: CatalogueMaintenanceCapability | undefined) {
  const borrowed = capability ? options.commandOwners?.[capability.kind] : undefined;
  const controller = useMemo(() => borrowed ?? (capability ? new CatalogueEditorController({ ...capability, scope: options.scope, onAccessFailure: error => { options.scope.dispose(); options.onAccessFailure(error.kind === 'unauthenticated' ? 'unauthenticated' : 'forbidden'); } }) : null), [options.scope, capability, borrowed]);
  useEffect(() => () => { if (!borrowed) controller?.dispose(); }, [controller, borrowed]);
  const state = useSyncExternalStore(controller?.subscribe ?? (() => () => {}), controller?.getSnapshot ?? (() => null), controller?.getSnapshot ?? (() => null));
  return { controller, state };
}
export function Recovery({ controller }: { controller: CatalogueEditorController }) {
  const state = controller.getSnapshot();
  const autoChecked = useRef<string | null>(null);
  useEffect(() => {
    const key = state.command?.requestKey ?? null;
    if (state.phase !== 'uncertain' || !key) { if (state.phase === 'idle' || state.phase === 'committed') autoChecked.current = null; return; }
    if (autoChecked.current !== key) { autoChecked.current = key; void controller.recover(); }
  }, [state.phase, state.command?.requestKey, controller]);
  return <div className="inline-error" role="alert">{state.phase === 'submitting' ? '正在保存…' : state.phase === 'checking' ? '网络较慢，正在自动确认保存结果…' : state.phase === 'uncertain' ? '网络响应较慢，已填内容已保留。' : state.error?.message}
    {state.phase === 'uncertain' && <> <button className="btn ghost" onClick={() => { if (controller.getSnapshot().phase === 'uncertain') void controller.recover(); }}>重新核对</button><button className="btn ghost" onClick={() => { if (controller.getSnapshot().phase === 'uncertain') void controller.retryOriginal(); }}>重新提交</button></>}</div>;
}

export function EntryEditor({ options, capability, entry, resumeCommand, close, saved, guard }: {
  options: CataloguePageOptions; capability: CatalogueMaintenanceCapability;
  entry: { id: string; name: string; code: string; enabled: boolean; version: number } | null;
  resumeCommand?: CatalogueMaintenanceCommand;
  close: () => void; saved: (result: CatalogueMaintenanceResult, action: string, code: string) => Promise<boolean | string>;
  guard: (value: (() => boolean) | null, locked?: boolean) => void;
}) {
  const resumedValues = resumeCommand && 'values' in resumeCommand && 'code' in resumeCommand.values ? resumeCommand.values : null;
  const [name, setName] = useState(resumedValues?.name ?? entry?.name ?? ''), [code, setCode] = useState(resumedValues?.code ?? entry?.code ?? ''), [enabled, setEnabled] = useState(resumedValues?.enabled ?? entry?.enabled ?? true), [confirm, setConfirm] = useState(resumeCommand?.action === 'DELETE'), [discardConfirm, setDiscardConfirm] = useState(false), [error, setError] = useState('');
  const { controller, state } = useCommand(options, capability);
  const dirty = name !== (entry?.name ?? '') || code !== (entry?.code ?? '') || (!!entry && enabled !== entry.enabled);
  const busy = !!state && !['idle', 'rejected'].includes(state.phase);
  const finishing = useRef(false);
  const title = capability.kind === 'COLOR' ? '颜色' : '版型';
  useEffect(() => { guard(() => !dirty && !busy, busy); return () => guard(null); }, [guard, dirty, busy]);
  async function finish() {
    if (!state?.result || !state.command || finishing.current) return;
    finishing.current = true;
    setError('');
    try {
      const { result, command } = state;
      const confirmed = await saved(result, command.action, code.trim());
      if (!options.scope.active) return;
      if (typeof confirmed === 'string') { setError(confirmed); return; }
      if (confirmed) {
        if (controller?.getSnapshot().phase === 'committed') controller.resetAfterReload(result.targetId, result.version);
        close();
      }
    } catch {
      if (options.scope.active) setError('保存已提交，最新资料读取失败，请重试读取。');
    } finally { finishing.current = false; }
  }
  useEffect(() => { if (state?.phase === 'committed') void finish(); }, [state]);
  const submit = async (deleting = false) => {
    if (!controller || busy) return;
    if (!deleting && (!name.trim() || !code.trim())) { setError('请填写必填资料'); return; }
    if (!deleting && capability.kind === 'FIT' && (!entry || code.trim() !== entry.code) && !/^[356789]$/.test(code.trim())) { setError('版型代码请填写 3、5、6、7、8 或 9。'); return; }
    const target = entry ?? (resumeCommand && 'id' in resumeCommand ? { id: resumeCommand.id, version: resumeCommand.expectedVersion } : null);
    const action = deleting ? 'DELETE' : entry ? 'EDIT' : 'CREATE';
    if (!capability.allowedActions.includes(action)) return;
    if (deleting && !target) return;
    const draft: CatalogueEditorDraft = deleting && target ? { action: 'DELETE', id: target.id, expectedVersion: target.version }
      : entry ? { action: 'EDIT', id: entry.id, expectedVersion: entry.version, values: { name: name.trim(), code: code.trim(), enabled } }
      : { action: 'CREATE', values: { name: name.trim(), code: code.trim(), enabled: true } };
    setError(''); try { await controller.submit(draft); } catch (value) { setError(value instanceof Error ? value.message : '请求未发送'); }
  };
  const cancel = () => { if (busy) return; if (dirty) setDiscardConfirm(true); else close(); };
  return <><SourceModal title={confirm ? `删除${title}？` : `${entry ? '编辑' : '新增'}${title}`} close={cancel} footer={<>
    {!confirm && entry && capability.allowedActions.includes('DELETE') && <button className="btn ghost pc-danger pc-delete-left" disabled={busy} onClick={() => setConfirm(true)}>删除</button>}
    <button className="btn" disabled={busy} onClick={() => confirm && entry ? setConfirm(false) : cancel()}>取消</button>
    <button className={`btn ${confirm ? 'pc-danger-solid' : 'primary'}`} disabled={busy || !capability.allowedActions.includes(confirm ? 'DELETE' : entry ? 'EDIT' : 'CREATE')} onClick={() => void submit(confirm)}>{confirm ? '确认删除' : busy ? '保存中…' : '保存'}</button>
  </>}>
    {confirm ? <p>还在使用的{title}不能删，若暂不使用可改为「已停用」。</p> : <form id="pc-dict-form" onSubmit={event => { event.preventDefault(); void submit(); }}>
      <div className="field"><span className="pc-field-caption">{title}名称</span><div id="pc-dict-name"><Input name="name" value={name} maxLength={40} disabled={busy || !capability.allowedActions.includes(entry ? 'EDIT' : 'CREATE')} onChange={setName} /></div></div>
      <div className="field"><span className="pc-field-caption">{title}代码</span><div id="pc-dict-code"><Input name="code" value={code} maxLength={12} {...(capability.kind === 'FIT' ? { placeholder: '请填写 3、5、6、7、8 或 9' } : {})} disabled={busy || !capability.allowedActions.includes(entry ? 'EDIT' : 'CREATE')} onChange={setCode} /></div></div>
      {entry && <div className="field"><span className="pc-field-caption">使用状态</span><label style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}><input type="checkbox" checked={enabled} disabled={busy || !capability.allowedActions.includes('EDIT')} onChange={event => setEnabled(event.target.checked)} /><span>{enabled ? '正常（可在商品中使用）' : '已停用（新商品不可再选）'}</span></label></div>}
    </form>}
    <div className="inline-error" role="alert">{error}</div>{controller && <Recovery controller={controller} />}
    {state?.phase === 'committed' && <div className="inline-error">保存已提交，正在刷新列表…<button className="btn ghost" onClick={() => void finish()}>重新读取</button></div>}
  </SourceModal>{discardConfirm && <ConfirmDialog tone="danger" title={unsavedChanges.discardTitle} cancelLabel="继续编辑" confirmLabel="放弃修改" onCancel={() => setDiscardConfirm(false)} onConfirm={() => { setDiscardConfirm(false); close(); }}><p>{unsavedChanges.discardBody}</p></ConfirmDialog>}</>;
}

import Input from '@arco-design/web-react/es/Input';
import Modal from '@arco-design/web-react/es/Modal';
import type { ReplicaSession } from '../common/core.ts';
import type { ProductionHostConfiguration } from '../../../production-host/configuration.ts';
import { createCatalogueMaintenanceHttpClient, CatalogueEditorController, createCatalogueSettingsHttpReader, createDictionaryHttpReader, type CatalogueMaintenanceAction, type CatalogueMaintenanceCommand, type CatalogueMaintenanceCapability, type CatalogueEditorDraft, type CatalogueMaintenanceResult, type CatalogueSettingsCategory, type CatalogueSettingsStatus, type CatalogueSettingsTreeQuery, type CategoryOrderResult, type CatalogueSettingsEntry, type CatalogueSettingsPage, type DictionaryPage, type DictionarySeason, type DictionarySizeGroup, type ProductSettingTab, type DictionaryBarcodeSchemeDetail, type DictionaryListQuery, type DictionarySchemeQuery } from '../../../product-settings/index.ts';
import { useEffect, useMemo, useRef, useState, useSyncExternalStore, useCallback, useLayoutEffect, type ReactNode } from 'react';
import { LatestQuery, type QueryRead, type ReadScope } from '../../../loading/index.ts';
import { HttpQueryError, type HttpQueryOptions } from '../../../transport/index.ts';
import { unsavedChanges, ConfirmDialog, Pagination, useRuntimeTabs, type RuntimeTabs } from '../common/ui.tsx';
import { createPortal } from 'react-dom';
import { createRoot } from 'react-dom/client';
import { Tree } from '@arco-design/web-react';
import { categoryPath, categoryReorderDraft, categoryTreeIndex, visibleCategoryRows } from '../../../product-categories/tree-model.ts';

type Kind = 'CATEGORY' | 'COLOR' | 'FIT';
export function createCatalogueCommandSession(session: ReplicaSession, flags: ProductionHostConfiguration['routes']['maintenance'], newRequestKey: () => string,
  retain: (kind: Kind, command: CatalogueMaintenanceCommand) => void) {
  const auth = session.auth.getSnapshot();
  if (auth.phase !== 'authenticated' || !auth.principal || !['ADMIN', 'WAREHOUSE'].includes(auth.principal.role)) throw new Error('当前账号未获资料维护能力。');
  const scope = session.reads.createScope('replica-catalogue-commands');
  const maintenance: NonNullable<CatalogueRuntimeOptions['maintenance']> = {};
  const commandOwners: NonNullable<CatalogueRuntimeOptions['commandOwners']> = {};
  for (const [kind, flag] of [['CATEGORY', flags?.categories], ['COLOR', flags?.colors], ['FIT', flags?.fits]] as const) {
    if (flag !== true) continue;
    const order = kind === 'CATEGORY' && flags?.categoryOrderReady === true;
    const allowedActions: readonly CatalogueMaintenanceAction[] = order ? ['CREATE', 'EDIT', 'DELETE', 'REORDER', 'UNDO_REORDER'] : ['CREATE', 'EDIT', 'DELETE'];
    const base = { client: createCatalogueMaintenanceHttpClient(session.http, kind), allowedActions, newRequestKey, onRecoveryRequired: (command: CatalogueMaintenanceCommand) => retain(kind, command) };
    const capability: CatalogueMaintenanceCapability = kind === 'CATEGORY' ? { ...base, kind, ...(order ? { categoryOrderReady: true as const } : {}) } : { ...base, kind };
    maintenance[kind] = capability;
    commandOwners[kind] = new CatalogueEditorController({ ...capability, scope, onAccessFailure: error => session.onAccessFailure(error) });
  }
  return {
    scope, maintenance, commandOwners,
    hasUnresolvedWrite: () => scope.active && Object.values(commandOwners).some(controller => ['submitting', 'checking', 'uncertain', 'committed'].includes(controller.getSnapshot().phase)),
    dispose: () => scope.dispose(),
  };
}
export type CatalogueCommandSession = ReturnType<typeof createCatalogueCommandSession>;
export const tabs = [['colors', '颜色'], ['groups', '尺码组'], ['fits', '版型'], ['seasons', '季节']] as const;
export const Head = ({ title, children }: { title: string; children?: ReactNode }) => <div className="gold-head iw-head pc-page-head"><h1>{title}</h1><div className="actions iw-head-actions">{children}</div></div>;
export const maintenanceUnavailable = '当前入口的维护尚未接通，资料以只读方式显示。';
const sourceModalCss = `.pc-arco-modal,.pc-arco-modal .arco-modal{width:min(480px,94vw)!important;border-radius:4px;padding:0;color:var(--ca-ink);font:13px var(--ca-font-sans)}.pc-arco-modal.pc-wide,.pc-arco-modal.pc-wide .arco-modal{width:min(780px,94vw)!important}.pc-arco-modal .arco-modal-header{height:auto;min-height:43px;padding:11px 14px;border-bottom:1px solid var(--ca-line)}.pc-arco-modal .arco-modal-title{font-size:16px;font-weight:600}.pc-arco-modal .arco-modal-content{padding:12px 14px;max-height:min(65vh,650px);overflow:auto;border-bottom:0}.pc-arco-modal .arco-modal-footer{padding:9px 14px;border-top:1px solid var(--ca-line)}.pc-arco-modal .pc-modal-foot{display:flex;align-items:center;justify-content:flex-end;gap:8px}.pc-arco-modal .pc-delete-left{margin-right:auto;color:var(--ca-critical)}.pc-arco-modal .pc-modal-body .field{display:flex;flex-direction:column;gap:4px;margin:0 0 9px;color:var(--ca-ink-2);font-size:12px}.pc-arco-modal .pc-modal-body input{box-sizing:border-box;height:32px;font-size:13px}.pc-arco-modal .pc-modal-body .pc-arco-host{margin:4px 0 12px}.pc-arco-modal .pc-spec-transfer{min-height:320px;height:auto;margin:0 0 8px}.pc-arco-modal .pc-spec-transfer .arco-transfer{width:100%;min-height:296px;font-size:13px}.pc-arco-modal .pc-spec-transfer .arco-transfer-view{min-width:0;flex:1;height:296px;border-color:var(--ca-line)}.pc-arco-modal .pc-spec-transfer .arco-transfer-view-content-item{min-height:31px}.pc-arco-modal .pc-spec-transfer .arco-transfer-view-header{background:var(--ca-table-head)}`;
export const SourceModal = ({ title, children, footer, close, wide = false }: { title: string; children: ReactNode; footer: ReactNode; close: () => void; wide?: boolean }) => <><style>{sourceModalCss}</style><Modal visible title={title} footer={<div className="pc-modal-foot">{footer}</div>} className={'pc-arco-modal iw-arco-controls' + (wide ? ' pc-wide' : '')} maskClosable={false} unmountOnExit onCancel={close} onOk={close}><div className="pc-modal-body">{children}</div></Modal></>;
export function useRead<P, D>(options: Pick<CataloguePageOptions, 'scope' | 'onAccessFailure'>, execute: (read: QueryRead<P>) => Promise<D>, initial: P) {
  const query = useMemo(() => new LatestQuery({ scope: options.scope, execute }), [options.scope, execute]);
  const snapshot = useSyncExternalStore(query.subscribe, query.getSnapshot, query.getSnapshot);
  useEffect(() => { void query.run(initial); return () => query.dispose(); }, [query]);
  useEffect(() => { const e = snapshot.error as { kind?: string } | null; if (e?.kind === 'unauthenticated' || e?.kind === 'forbidden') { options.scope.dispose(); options.onAccessFailure(e.kind); } }, [snapshot.error, options]);
  return { query, snapshot };
}
export function ReadNotice({ phase, error, retry, cancel }: { phase: string; error: unknown; retry: () => void; cancel: () => void }) {
  const msg = error instanceof HttpQueryError ? ({ unauthenticated: '登录已失效，请重新登录。', forbidden: '没有读取此资料的权限。', unavailable: '资料尚未准备好，请稍后重试。', 'not-implemented': '此读取能力尚未接入。', timeout: '读取超时，请重试。', network: '无法连接服务器，请重试。', 'malformed-response': '服务器返回的资料不完整，请重试。', 'too-large': '资料超出安全读取上限，未截断显示。' } as Readonly<Record<string, string>>)[error.kind] ?? '资料读取失败，请重试。' : '资料读取失败，请重试。';
  return <div className="inline-error" role="status">{phase === 'loading' ? <>正在读取资料… <button className="btn ghost" onClick={cancel}>取消</button></> : phase === 'error' || phase === 'stale' || phase === 'idle' ? <>{phase === 'idle' ? '尚未读取资料。' : phase === 'stale' && !error ? '本次读取已停止，仍显示上次成功读取的资料。' : msg} <button className="btn ghost" onClick={retry}>重试加载资料</button></> : null}</div>;
}
export function Pager({ options, page, pageSize, total, change, disabled = false }: { options: CataloguePageOptions; page: number; pageSize: 20 | 50 | 100; total: number; change: (page: number, size: 20 | 50 | 100) => void; disabled?: boolean }) {
  const busy = disabled || !options.scope.active;
  return <Pagination page={page} size={pageSize} total={total} busy={busy} unit="条" pageSizes={[20, 50, 100]} className="pc-pagination pc-settings-pagination" selectLabel="商品设置每页条数"
    change={n => { if (!busy && Number.isSafeInteger(n) && n > 0 && n <= Math.max(1, Math.ceil(total / pageSize))) change(n, pageSize); }}
    sizeChange={s => { if (!busy && (s === 20 || s === 50 || s === 100)) change(1, s); }} />;
}
export function useCommand(options: CataloguePageOptions, capability: CatalogueMaintenanceCapability | undefined) {
  const borrowed = capability ? options.commandOwners?.[capability.kind] : undefined;
  const controller = useMemo(() => borrowed ?? (capability ? new CatalogueEditorController({ ...capability, scope: options.scope, onAccessFailure: e => { options.scope.dispose(); options.onAccessFailure(e.kind === 'unauthenticated' ? 'unauthenticated' : 'forbidden'); } }) : null), [options.scope, capability, borrowed]);
  useEffect(() => () => { if (!borrowed) controller?.dispose(); }, [controller, borrowed]);
  const state = useSyncExternalStore(controller?.subscribe ?? (() => () => {}), controller?.getSnapshot ?? (() => null), controller?.getSnapshot ?? (() => null));
  return { controller, state };
}
export function Recovery({ controller }: { controller: CatalogueEditorController }) {
  const state = controller.getSnapshot(), autoChecked = useRef<string | null>(null);
  useEffect(() => {
    const key = state.command?.requestKey ?? null;
    if (state.phase !== 'uncertain' || !key) { if (state.phase === 'idle' || state.phase === 'committed') autoChecked.current = null; return; }
    if (autoChecked.current !== key) { autoChecked.current = key; void controller.recover(); }
  }, [state.phase, state.command?.requestKey, controller]);
  return <div className="inline-error" role="alert">{state.phase === 'submitting' ? '正在保存…' : state.phase === 'checking' ? '网络较慢，正在自动确认保存结果…' : state.phase === 'uncertain' ? '网络响应较慢，已填内容已保留。' : state.error?.message}{state.phase === 'uncertain' && <> <button className="btn ghost" onClick={() => { if (controller.getSnapshot().phase === 'uncertain') void controller.recover(); }}>重新核对</button><button className="btn ghost" onClick={() => { if (controller.getSnapshot().phase === 'uncertain') void controller.retryOriginal(); }}>重新提交</button></>}</div>;
}
export function EntryEditor({ options, capability, entry, resumeCommand, close, saved, guard }: { options: CataloguePageOptions; capability: CatalogueMaintenanceCapability; entry: { id: string; name: string; code: string; enabled: boolean; version: number } | null; resumeCommand?: CatalogueMaintenanceCommand; close: () => void; saved: (result: CatalogueMaintenanceResult, action: string, code: string) => Promise<boolean | string>; guard: (value: (() => boolean) | null, locked?: boolean) => void }) {
  const rv = resumeCommand && 'values' in resumeCommand && 'code' in resumeCommand.values ? resumeCommand.values : null;
  const [name, setName] = useState(rv?.name ?? entry?.name ?? ''), [code, setCode] = useState(rv?.code ?? entry?.code ?? ''), [enabled, setEnabled] = useState(rv?.enabled ?? entry?.enabled ?? true), [confirm, setConfirm] = useState(resumeCommand?.action === 'DELETE'), [discardConfirm, setDiscardConfirm] = useState(false), [error, setError] = useState('');
  const { controller, state } = useCommand(options, capability), dirty = name !== (entry?.name ?? '') || code !== (entry?.code ?? '') || (!!entry && enabled !== entry.enabled), busy = !!state && !['idle', 'rejected'].includes(state.phase), finishing = useRef(false), title = capability.kind === 'COLOR' ? '颜色' : '版型';
  useEffect(() => { guard(() => !dirty && !busy, busy); return () => guard(null); }, [guard, dirty, busy]);
  async function finish() {
    if (!state?.result || !state.command || finishing.current) return;
    finishing.current = true; setError('');
    try {
      const ok = await saved(state.result, state.command.action, code.trim()); if (!options.scope.active) return;
      if (typeof ok === 'string') setError(ok); else if (ok) { if (controller?.getSnapshot().phase === 'committed') controller.resetAfterReload(state.result.targetId, state.result.version); close(); }
    } catch { if (options.scope.active) setError('保存已提交，最新资料读取失败，请重试读取。'); }
    finally { finishing.current = false; }
  }
  useEffect(() => { if (state?.phase === 'committed') void finish(); }, [state]);
  const submit = async (deleting = false) => {
    if (!controller || busy) return;
    if (!deleting && (!name.trim() || !code.trim())) { setError('请填写必填资料'); return; }
    if (!deleting && capability.kind === 'FIT' && (!entry || code.trim() !== entry.code) && !/^[356789]$/.test(code.trim())) { setError('版型代码请填写 3、5、6、7、8 或 9。'); return; }
    const target = entry ?? (resumeCommand && 'id' in resumeCommand ? { id: resumeCommand.id, version: resumeCommand.expectedVersion } : null), action = deleting ? 'DELETE' : entry ? 'EDIT' : 'CREATE';
    if (!capability.allowedActions.includes(action) || deleting && !target) return;
    const draft: CatalogueEditorDraft = deleting && target ? { action: 'DELETE', id: target.id, expectedVersion: target.version } : entry ? { action: 'EDIT', id: entry.id, expectedVersion: entry.version, values: { name: name.trim(), code: code.trim(), enabled } } : { action: 'CREATE', values: { name: name.trim(), code: code.trim(), enabled: true } };
    setError(''); try { await controller.submit(draft); } catch (v) { setError(v instanceof Error ? v.message : '请求未发送'); }
  };
  const cancel = () => { if (busy) return; if (dirty) setDiscardConfirm(true); else close(); };
  return <><SourceModal title={confirm ? `删除${title}？` : `${entry ? '编辑' : '新增'}${title}`} close={cancel} footer={<>
    {!confirm && entry && capability.allowedActions.includes('DELETE') && <button className="btn ghost pc-danger pc-delete-left" disabled={busy} onClick={() => setConfirm(true)}>删除</button>}
    <button className="btn" disabled={busy} onClick={() => confirm && entry ? setConfirm(false) : cancel()}>取消</button>
    <button className={`btn ${confirm ? 'pc-danger-solid' : 'primary'}`} disabled={busy || !capability.allowedActions.includes(confirm ? 'DELETE' : entry ? 'EDIT' : 'CREATE')} onClick={() => void submit(confirm)}>{confirm ? '确认删除' : busy ? '保存中…' : '保存'}</button>
  </>}>
    {confirm ? <p>还在使用的{title}不能删，若暂不使用可改为「已停用」。</p> : <form id="pc-dict-form" onSubmit={e => { e.preventDefault(); void submit(); }}>
      <div className="field"><span className="pc-field-caption">{title}名称</span><div id="pc-dict-name"><Input name="name" value={name} maxLength={40} disabled={busy || !capability.allowedActions.includes(entry ? 'EDIT' : 'CREATE')} onChange={setName} /></div></div>
      <div className="field"><span className="pc-field-caption">{title}代码</span><div id="pc-dict-code"><Input name="code" value={code} maxLength={12} {...(capability.kind === 'FIT' ? { placeholder: '请填写 3、5、6、7、8 或 9' } : {})} disabled={busy || !capability.allowedActions.includes(entry ? 'EDIT' : 'CREATE')} onChange={setCode} /></div></div>
      {entry && <div className="field"><span className="pc-field-caption">使用状态</span><label style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}><input type="checkbox" checked={enabled} disabled={busy || !capability.allowedActions.includes('EDIT')} onChange={e => setEnabled(e.target.checked)} /><span>{enabled ? '正常（可在商品中使用）' : '已停用（新商品不可再选）'}</span></label></div>}
    </form>}
    <div className="inline-error" role="alert">{error}</div>{controller && <Recovery controller={controller} />}
    {state?.phase === 'committed' && <div className="inline-error">保存已提交，正在刷新列表…<button className="btn ghost" onClick={() => void finish()}>重新读取</button></div>}
  </SourceModal>{discardConfirm && <ConfirmDialog tone="danger" title={unsavedChanges.discardTitle} cancelLabel="继续编辑" confirmLabel="放弃修改" onCancel={() => setDiscardConfirm(false)} onConfirm={() => { setDiscardConfirm(false); close(); }}><p>{unsavedChanges.discardBody}</p></ConfirmDialog>}</>;
}
type Draft = { name: string; parentId: string | null; displayOrder: number; original: CatalogueSettingsCategory | null };
type CategoryNotice = { kind: 'status' | 'error'; message: string };
interface NativeTreeNode { key: string; title: string; children: NativeTreeNode[] }
function SourceTree({ css, children }: { css: string; children: ReactNode }) {
  const host = useRef<HTMLDivElement>(null), [target, setTarget] = useState<HTMLElement | null>(null);
  useLayoutEffect(() => { const sh = host.current!.shadowRoot ?? host.current!.attachShadow({ mode: 'open' }), st = document.createElement('style'), r = document.createElement('div'); st.textContent = css; r.id = 'root'; sh.replaceChildren(st, r); setTarget(r); }, [css]);
  return <div id="pc-arco-tree" className="pc-category-tree-host" ref={host}>{target && createPortal(children, target)}</div>;
}
function SourceEmpty({ options, empty }: { options: CataloguePageOptions; empty: boolean }) {
  const host = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => { const release = options.mountEmpty(host.current!); return () => { queueMicrotask(release); }; }, [options]);
  return <div id="pc-category-empty" ref={host} className="iw-empty-host" data-state={empty ? 'empty' : 'idle'} data-title={empty ? '暂无分类' : '选择分类'} data-description={empty ? '当前可读取范围内没有分类。' : '从左侧选择分类查看资料，或新增一级分类。'} />;
}
function Categories({ options }: { options: CataloguePageOptions }) {
  const execute = useMemo(() => (read: QueryRead<CatalogueSettingsTreeQuery>) => options.catalogue.readCategories(read), [options]);
  const { query, snapshot } = useRead(options, execute, {}), capability = options.maintenance?.CATEGORY, { controller, state } = useCommand(options, capability);
  const [selected, setSelected] = useState<string | null>(null), [draft, setDraft] = useState<Draft | null>(null), [search, setSearch] = useState(''), [expanded, setExpanded] = useState<string[]>([]);
  const [notice, setNotice] = useState<CategoryNotice | null>(null), [deleting, setDeleting] = useState(false), [deferred, setDeferred] = useState<(() => void) | null>(null), [readingBack, setReadingBack] = useState(false), [lastOrder, setLastOrder] = useState<CategoryOrderResult | null>(null);
  const finishing = useRef(false), notified = useRef(new Set<string>()), submittedRead = useRef<unknown>(null);
  const data = snapshot.success?.data, index = useMemo(() => categoryTreeIndex(data?.items ?? []), [data]);
  const fresh = snapshot.phase === 'success', empty = fresh && data?.items.length === 0, busy = !!state && !['idle', 'rejected'].includes(state.phase), dirty = !!draft && (draft.original === null || draft.name !== draft.original.name);
  const canWrite = (a: 'CREATE' | 'EDIT' | 'DELETE' | 'REORDER' | 'UNDO_REORDER') => options.scope.active && fresh && !busy && capability?.allowedActions.includes(a) === true;
  const setRecord = useCallback((it: CatalogueSettingsCategory | undefined) => { setSelected(it?.id ?? null); setDraft(it ? { name: it.name, parentId: it.parentId, displayOrder: it.displayOrder, original: it } : null); }, []);
  useEffect(() => {
    if (!fresh || !data || draft) return;
    const cmd = state?.command;
    if (cmd && ['submitting', 'checking', 'uncertain', 'committed'].includes(state.phase)) {
      if ((cmd.action === 'CREATE' || cmd.action === 'EDIT') && 'parentId' in cmd.values) {
        const orig = cmd.action === 'EDIT' ? data.items.find(i => i.id === cmd.id) : undefined;
        if (cmd.action === 'CREATE' || orig) { setSelected(orig?.id ?? null); setDraft({ ...cmd.values, original: orig ? { ...orig, version: cmd.action === 'EDIT' ? cmd.expectedVersion : orig.version } : null }); return; }
      }
      if (cmd.action === 'DELETE') { setRecord(data.items.find(i => i.id === cmd.id)); setDeleting(true); return; }
    }
    setRecord(data.items.find(i => i.id === selected) ?? index.children.get(null)?.[0]);
  }, [data, fresh, draft, selected, setRecord, index, state]);
  useEffect(() => {
    options.onCanLeaveChange(() => !dirty && !busy);
    options.onCanDiscardChange?.(() => { const live = controller?.getSnapshot(); return dirty && options.scope.active && (!live || ['idle', 'rejected'].includes(live.phase)); });
    return () => { options.onCanLeaveChange(null); options.onCanDiscardChange?.(null); };
  }, [options, dirty, busy, controller]);
  const request = (act: () => void) => { if (!busy) dirty ? setDeferred(() => act) : act(); };
  const sameOrder = (saved: CategoryOrderResult) => !!data && saved.order.members.every(m => { const c = index.byId.get(m.id); return c?.parentId === saved.order.parentId && c.version === m.version && c.displayOrder === m.displayOrder; }) && (index.children.get(saved.order.parentId) ?? []).length === saved.order.members.length;
  async function finish() {
    const cur = controller?.getSnapshot(); if (!controller || cur?.phase !== 'committed' || !cur.result || !cur.command || finishing.current) return;
    finishing.current = true; setReadingBack(true); const { result, command } = cur;
    try {
      if (!notified.current.has(result.operationId)) { notified.current.add(result.operationId); options.onChanged('CATEGORY'); }
      setNotice({ kind: 'status', message: '已提交，正在读取最新目录。' });
      const out = await query.run({});
      if (out.status === 'success' && options.scope.active) {
        if ('order' in result) {
          const members = out.data.items.filter(i => i.parentId === result.order.parentId), matches = members.length === result.order.members.length && result.order.members.every(m => members.some(i => i.id === m.id && i.version === m.version && i.displayOrder === m.displayOrder));
          setLastOrder(command.action === 'REORDER' && matches ? result : null); controller.resetAfterOrderReload();
          if (!dirty) setRecord(out.data.items.find(i => i.id === selected));
          setNotice({ kind: 'status', message: matches ? command.action === 'REORDER' ? '同级顺序已调整，可撤销最近一次排序。' : '已撤销最近一次排序。' : '排序已提交，目录随后发生变化；请按当前目录继续操作。' });
        } else {
          const item = out.data.items.find(i => i.id === result.targetId);
          if (command.action === 'DELETE' ? !item : item && item.version >= result.version) { controller.resetAfterReload(result.targetId, item?.version ?? result.version); setDeleting(false); setRecord(item); setNotice({ kind: 'status', message: command.action === 'DELETE' ? '已删除' : '分类已保存' }); }
          else setNotice({ kind: 'error', message: command.action === 'DELETE' ? '删除操作已提交，但该分类仍出现在最新目录中，请重新读取目录。' : '保存已提交，最新目录版本尚未确认，请重新读取目录。' });
        }
      } else setNotice({ kind: 'error', message: '操作已提交，最新目录读取失败，请重新读取目录。' });
    } finally { finishing.current = false; setReadingBack(false); }
  }
  useEffect(() => { if (state?.phase === 'committed') void finish(); }, [state]);
  async function submit(cmd: CatalogueEditorDraft) { if (!controller) return; submittedRead.current = snapshot.success; setNotice(null); try { await controller.submit(cmd); } catch (e) { setNotice({ kind: 'error', message: e instanceof Error ? e.message : '请求未发送' }); } }
  const create = (parentId: string | null) => request(() => { if (!canWrite('CREATE')) return; setDraft({ name: '', parentId, displayOrder: (index.children.get(parentId) ?? []).reduce((m, i) => Math.max(m, i.displayOrder + 1), 0), original: null }); });
  const save = () => { if (!draft || !draft.name.trim() || !canWrite(draft.original ? 'EDIT' : 'CREATE')) { setNotice({ kind: 'error', message: '分类名称必填' }); return; } const values = { name: draft.name.trim(), parentId: draft.parentId, displayOrder: draft.displayOrder }; void submit(draft.original ? { action: 'EDIT', id: draft.original.id, expectedVersion: draft.original.version, values } : { action: 'CREATE', values }); };
  const conflictNeedsRead = state?.phase === 'rejected' && ['CATEGORY_ORDER_CONFLICT', 'CATEGORY_UNDO_CONFLICT', 'VERSION_CONFLICT'].includes(state.error?.code ?? '') && snapshot.success === submittedRead.current;
  const readyOrder = capability?.kind === 'CATEGORY' && capability.categoryOrderReady === true && canWrite('REORDER') && capability.allowedActions.includes('UNDO_REORDER') && state?.error?.code !== 'CATALOGUE_ORDER_NOT_READY' && !conflictNeedsRead;
  const matching = useMemo(() => search.trim() ? new Set(visibleCategoryRows(index, new Set(), search).map(r => r.item.id)) : null, [data, index, search]);
  const visibleTree = useMemo(() => {
    const nodes = new Map<string, NativeTreeNode>();
    for (const i of data?.items ?? []) if (!matching || matching.has(i.id)) nodes.set(i.id, { key: i.id, title: i.name, children: [] });
    const roots: NativeTreeNode[] = [];
    for (const [parent, children] of index.children) for (const i of children) { const row = nodes.get(i.id); if (row) parent === null ? roots.push(row) : nodes.get(parent)?.children.push(row); }
    return roots;
  }, [data, matching, index]);
  const selectedItem = selected ? index.byId.get(selected) : undefined;
  return <div className="pc-workbench pc-categories"><Head title="商品分类">
    {lastOrder && <button className="btn ghost" disabled={!readyOrder || !sameOrder(lastOrder)} onClick={() => request(() => void submit({ action: 'UNDO_REORDER', originalOperationId: lastOrder.operationId, expectedSiblings: (index.children.get(lastOrder.order.parentId) ?? []).map(i => ({ id: i.id, expectedVersion: i.version })) }))}>撤销排序</button>}
    {capability?.allowedActions.includes('CREATE') && <><button className="btn ghost" disabled={!canWrite('CREATE')} onClick={() => create(null)}>新增一级分类</button><button className="btn ghost" disabled={!canWrite('CREATE') || !selectedItem || selectedItem.parentId !== null} onClick={() => create(selectedItem!.id)}>新增下级分类</button></>}
  </Head><div className="pc-category-layout"><aside className="pc-filter-tree"><SourceTree css={options.categoryControlCss}>
    <Input.Search className="product-tree-search" placeholder="搜索分类" value={search} onChange={setSearch} allowClear />
    <Tree animation={false} blockNode draggable={readyOrder === true && !dirty} selectedKeys={selected ? [selected] : []} expandedKeys={matching ? [...matching] : expanded} treeData={visibleTree} onSelect={keys => { if (keys[0]) request(() => { setRecord(index.byId.get(String(keys[0]))); setSearch(''); }); }} onExpand={keys => setExpanded(keys.map(String))}
      allowDrop={({ dragNode, dropNode, dropPosition }) => !!readyOrder && !dirty && dropPosition !== 0 && index.byId.get(String(dragNode?.key))?.parentId === index.byId.get(String(dropNode?.key))?.parentId}
      onDrop={({ dragNode, dropNode, dropPosition }) => { if (!readyOrder || dirty || !dragNode || !dropNode || dropPosition === 0) return; const next = categoryReorderDraft(index, String(dragNode.key), String(dropNode.key), dropPosition < 0 ? 'before' : 'after'); if (next) void submit(next); }} />
  </SourceTree></aside><section className="pc-editor-body pc-category-detail">{draft ? <form id="pc-category-form" onSubmit={e => { e.preventDefault(); save(); }}><div className="pc-category-detail-head"><h2>{draft.original ? '分类资料' : '新增分类'}</h2>{capability && <div><button type="button" className="btn ghost" disabled={busy} onClick={() => setRecord(selectedItem)}>取消</button><button className="btn primary" disabled={!canWrite(draft.original ? 'EDIT' : 'CREATE')}>保存</button></div>}</div>
    <div className="pc-category-facts"><div className="field"><span>分类路径</span><p className="pc-text-block">{draft.parentId === null ? '一级分类' : categoryPath(index, draft.original?.id ?? draft.parentId).map(i => i.name).join(' / ')}</p></div><div className="field"><span className="pc-field-caption">分类名称</span><input data-cat="name" value={draft.name} required maxLength={40} disabled={!canWrite(draft.original ? 'EDIT' : 'CREATE')} onChange={e => setDraft({ ...draft, name: e.target.value })} /></div><div className="field"><span>商品数量</span><p className="pc-text-block">{draft.original?.productCount === null ? '—' : `${draft.original?.productCount ?? 0} 款`}</p></div><div className="field"><span>下级分类数量</span><p className="pc-text-block">{draft.original?.childCount ?? 0} 个</p></div></div>
    {draft.original && capability?.allowedActions.includes('DELETE') && <div className="pc-delete-zone"><button type="button" className="btn ghost pc-danger" disabled={!canWrite('DELETE')} onClick={() => { if (canWrite('DELETE')) setDeleting(true); }}>删除分类</button></div>}
  </form> : <><h2>分类资料</h2><SourceEmpty key={empty ? 'empty' : 'selection'} options={options} empty={empty} /></>}
    <div hidden={deleting && state?.phase === 'committed'} id="pc-category-error" className={notice?.kind === 'error' ? 'inline-error' : 'hint'} role={notice?.kind === 'error' ? 'alert' : 'status'}>{notice?.message}</div>{controller && <Recovery controller={controller} />}
    {state?.phase === 'rejected' && <button className="btn ghost" onClick={() => request(() => { setDraft(null); void query.run({}); })}>读取最新目录</button>}
    <ReadNotice phase={snapshot.phase} error={snapshot.error} retry={() => state?.phase === 'committed' ? void finish() : void query.run({})} cancel={() => query.cancel()} />
    {state?.phase === 'committed' && !deleting && <button className="btn ghost" disabled={readingBack} onClick={() => void finish()}>重新读取目录</button>}
  </section></div>
    {deleting && <SourceModal title="删除分类？" close={() => { if (!busy) setDeleting(false); }} footer={<><button className="btn" disabled={busy} onClick={() => setDeleting(false)}>取消</button><button className="btn pc-danger-solid" disabled={busy} onClick={() => { if (draft?.original && canWrite('DELETE')) void submit({ action: 'DELETE', id: draft.original.id, expectedVersion: draft.original.version }); }}>确定</button></>}><p>分类里还有商品或下级分类，就不能删除。</p>{controller && <Recovery controller={controller} />}{state?.phase === 'committed' && <div className={notice?.kind === 'error' ? 'inline-error' : 'hint'} role={notice?.kind === 'error' ? 'alert' : 'status'}>{notice?.message ?? '删除操作已提交，正在读取最新目录。'} <button className="btn ghost" type="button" disabled={readingBack || !options.scope.active} onClick={() => void finish()}>重新读取目录</button></div>}</SourceModal>}
    {deferred && <ConfirmDialog title={unsavedChanges.discardTitle} tone="danger" onCancel={() => setDeferred(null)} confirmDisabled={busy} onConfirm={() => { const act = deferred; setDeferred(null); act(); }}><p>{unsavedChanges.discardBody}</p></ConfirmDialog>}
  </div>;
}
export function mountCategoryPage(host: HTMLElement, options: CataloguePageOptions) { const root = createRoot(host); root.render(<Categories options={options} />); return () => root.unmount(); }
type Query = { search: string; page: number; pageSize: 20 | 50 | 100; status?: CatalogueSettingsStatus };
type Page = CatalogueSettingsPage<CatalogueSettingsEntry> | DictionaryPage<DictionarySeason> | DictionaryPage<DictionarySizeGroup>;
const initialDict: Query = { search: '', page: 1, pageSize: 20 };
function Settings({ options }: { options: CataloguePageOptions }) {
  const allowedTabs = tabs.filter(([k]) => options.allowedSettingTabs?.includes(k) ?? true);
  const [tab, setTab] = useState<ProductSettingTab>(() => {
    for (const [k, t] of [['COLOR', 'colors'], ['FIT', 'fits']] as const) if (allowedTabs.some(([ak]) => ak === t) && ['submitting', 'checking', 'uncertain', 'committed'].includes(options.commandOwners?.[k]?.getSnapshot().phase ?? '')) return t;
    return options.initialSettingTab ?? allowedTabs[0]![0];
  }), [deferred, setDeferred] = useState<ProductSettingTab | null>(null), [pageSizes, setPageSizes] = useState<Partial<Record<ProductSettingTab, Query['pageSize']>>>({}), [locked, setLocked] = useState(false);
  const guard = useRef<(() => boolean) | null>(null);
  const receiveGuard = useCallback((v: (() => boolean) | null, p = false) => { guard.current = v; setLocked(p); }, []);
  useEffect(() => { options.onCanLeaveChange(() => guard.current?.() ?? true); return () => options.onCanLeaveChange(null); }, [options]);
  const choose = (next: ProductSettingTab) => { if (next === tab || !allowedTabs.some(([k]) => k === next)) return; if (guard.current && !guard.current()) setDeferred(next); else setTab(next); };
  const group = useRuntimeTabs({ label: '商品设置', items: allowedTabs, selected: tab, onSelect: choose, className: 'tabs' });
  return <div className="pc-workbench pc-settings-page"><Head title="商品设置" /><section className="pc-settings">
    {group.header}
    <Dictionary panel={group.panel} key={tab} options={options} tab={tab} pageSize={pageSizes[tab] ?? 20} rememberSize={s => setPageSizes(p => ({ ...p, [tab]: s }))} guard={receiveGuard} />
    {deferred && <ConfirmDialog title={unsavedChanges.discardTitle} tone="danger" onCancel={() => setDeferred(null)} confirmDisabled={locked} onConfirm={() => { setTab(deferred); setDeferred(null); }}><p>{unsavedChanges.discardBody}</p></ConfirmDialog>}
  </section></div>;
}
function Dictionary({ options, tab, guard, pageSize, rememberSize, panel }: { panel: RuntimeTabs['panel']; pageSize: Query['pageSize']; rememberSize: (s: Query['pageSize']) => void; options: CataloguePageOptions; tab: ProductSettingTab; guard: (v: (() => boolean) | null, locked?: boolean) => void }) {
  const kind = tab === 'colors' ? 'COLOR' : tab === 'fits' ? 'FIT' : null;
  const execute = useMemo(() => (read: QueryRead<Query>): Promise<Page> => tab === 'colors' ? options.catalogue.readColors(read) : tab === 'fits' ? options.catalogue.readFits(read) : tab === 'groups' ? options.dictionaries.readSizeGroups({ ...read, parameters: { search: read.parameters.search, page: read.parameters.page, pageSize: read.parameters.pageSize } }) : options.dictionaries.readSeasons({ ...read, parameters: { search: read.parameters.search, page: read.parameters.page, pageSize: read.parameters.pageSize } }), [tab, options]);
  const initialQuery = useMemo<Query>(() => kind ? { ...initialDict, pageSize, status: 'normal' } : { ...initialDict, pageSize }, [kind, pageSize]);
  const { query, snapshot } = useRead(options, execute, initialQuery);
  const [search, setSearch] = useState(''), [status, setStatus] = useState<CatalogueSettingsStatus>('normal'), [editing, setEditing] = useState<{ entry: CatalogueSettingsEntry | null; resumeCommand?: CatalogueMaintenanceCommand } | null>(null), [notice, setNotice] = useState('');
  const changedOps = useRef(new Set<string>()), readback = useRef<{ seq: number; ctrl: AbortController | null }>({ seq: 0, ctrl: null });
  useEffect(() => () => { readback.current.seq++; readback.current.ctrl?.abort(); }, []);
  const params = snapshot.request?.parameters ?? initialQuery, data = snapshot.success?.data, fresh = snapshot.phase === 'success';
  const capability = kind ? options.maintenance?.[kind] : undefined, owner = kind ? options.commandOwners?.[kind] : undefined;
  const cmdState = useSyncExternalStore(owner?.subscribe ?? (() => () => {}), owner?.getSnapshot ?? (() => null), owner?.getSnapshot ?? (() => null));
  useEffect(() => {
    const cmd = cmdState?.command;
    if (editing || !cmd || !['submitting', 'checking', 'uncertain', 'committed'].includes(cmdState.phase)) return;
    if (cmd.action === 'CREATE') setEditing({ entry: null, resumeCommand: cmd });
    else if (cmd.action === 'EDIT' && 'code' in cmd.values) setEditing({ entry: { id: cmd.id, version: cmd.expectedVersion, ...cmd.values }, resumeCommand: cmd });
    else if (cmd.action === 'DELETE') {
      const t = data?.items.find(i => i.id === cmd.id);
      setEditing({ entry: t && 'code' in t && typeof t.code === 'string' && 'version' in t && typeof t.version === 'number' && 'enabled' in t && typeof t.enabled === 'boolean' ? { id: t.id, name: t.name, code: t.code, version: t.version, enabled: t.enabled } : null, resumeCommand: cmd });
    }
  }, [cmdState, editing, data]);
  const label = tabs.find(([k]) => k === tab)![1], read = (next: Query) => { rememberSize(next.pageSize); void query.run(next); };
  async function saved(result: CatalogueMaintenanceResult, action: string) {
    if (!kind || !options.scope.active) return false;
    readback.current.ctrl?.abort(); const ctrl = new AbortController(), seq = ++readback.current.seq; readback.current.ctrl = ctrl;
    const signal = AbortSignal.any([options.scope.signal, ctrl.signal, AbortSignal.timeout(30_000)]), cur = () => options.scope.active && readback.current.seq === seq && !signal.aborted;
    try {
      if (!changedOps.current.has(result.operationId)) { changedOps.current.add(result.operationId); options.onChanged(kind); }
      if (action !== 'DELETE') {
        const { item } = await options.catalogue.readById({ parameters: { kind: kind === 'COLOR' ? 'colors' : 'fits', id: result.targetId }, signal, identity: options.scope.identity, routeInstanceId: options.scope.routeInstanceId, entityId: null });
        if (!cur()) return false;
        if (!item || item.version < result.version) { setNotice('保存已提交，最新资料版本尚未读回。'); return false; }
      }
      if (!cur()) return false;
      let out = await query.run({ ...params }); if (!cur()) return false;
      if (out.status === 'success' && out.data.page > Math.max(1, Math.ceil(out.data.total / out.data.pageSize))) out = await query.run({ ...params, page: Math.max(1, Math.ceil(out.data.total / out.data.pageSize)) });
      if (!cur()) return false;
      if (out.status !== 'success') { setNotice('保存已提交，当前列表尚未读回。'); return false; }
      setNotice(action === 'DELETE' ? '已删除' : '已保存'); return true;
    } catch (e) {
      if (!options.scope.active || readback.current.seq !== seq || ctrl.signal.aborted) return false;
      const f = (e as { kind?: string }).kind; if (!signal.aborted && (f === 'unauthenticated' || f === 'forbidden')) { options.scope.dispose(); options.onAccessFailure(f); return false; }
      setNotice('保存已提交，最新资料读取失败，请重试读取。'); return false;
    } finally { if (readback.current.seq === seq) readback.current.ctrl = null; ctrl.abort(); }
  }
  const canCreate = !!capability?.allowedActions.includes('CREATE'), canEditRow = !!capability?.allowedActions.some(a => a === 'EDIT' || a === 'DELETE');
  return <div className="pc-editor-body pc-settings-body" {...panel}>
    <div className="pc-section-line"><div style={{ display: 'flex', alignItems: 'center', gap: 8, flex: '1 1 auto', minWidth: 0 }}><input id="pc-dict-search" type="search" placeholder={`搜索${label}名称${kind ? '或编码' : ''}`} value={search} onChange={e => { const v = e.target.value; setSearch(v); read({ search: v, page: 1, pageSize: params.pageSize, ...(kind ? { status } : {}) }); }} />{kind && <select id="pc-dict-status" aria-label="状态" value={status} style={{ height: 32, minWidth: 92 }} onChange={e => { const next = e.target.value; if (next === 'normal' || next === 'disabled' || next === 'all') { setStatus(next); read({ search, page: 1, pageSize: params.pageSize, status: next }); } }}><option value="normal">正常</option><option value="disabled">已停用</option><option value="all">全部</option></select>}</div>{kind && canCreate && <button className="btn primary" disabled={!fresh} onClick={() => { if (fresh) setEditing({ entry: null }); }}>新增{label}</button>}</div>
    <table data-has-operations={kind && canEditRow ? '' : undefined}><thead><tr>{(tab === 'groups' ? ['尺码组', '包含尺码'] : tab === 'seasons' ? ['季节'] : canEditRow ? ['名称', '编码', '状态', '操作'] : ['名称', '编码', '状态']).map(t => <th key={t} className={kind && t === '操作' ? 'ui-action-cell' : undefined}>{t}</th>)}</tr></thead><tbody>{data?.items.map(i => <tr key={i.id}><td>{i.name}</td>{'sizes' in i ? <td>{i.sizes.map(s => s.name).join('、')}</td> : 'code' in i ? <><td>{i.code}</td><td>{'enabled' in i ? (i.enabled ? '正常' : '已停用') : '正常'}</td>{canEditRow && <td className="ui-action-cell"><button className="btn ghost" disabled={!fresh} onClick={() => { if (fresh) setEditing({ entry: i }); }}>编辑</button></td>}</> : null}</tr>)}</tbody></table>
    {fresh && data?.total === 0 && <div className="empty">没有匹配的数据</div>}
    {data && <Pager options={options} disabled={!fresh} page={data.page} pageSize={data.pageSize} total={data.total} change={(page, pageSize) => read({ search: params.search, page, pageSize, ...(kind ? { status: params.status ?? status } : {}) })} />}
    <ReadNotice phase={snapshot.phase} error={snapshot.error} retry={() => read({ ...params })} cancel={() => query.cancel()} /><div role="status" className="hint spaced">{notice}</div>
    {editing && capability && <EntryEditor options={options} capability={capability} entry={editing.entry} {...(editing.resumeCommand ? { resumeCommand: editing.resumeCommand } : {})} guard={guard} close={() => setEditing(null)} saved={saved} />}
  </div>;
}
export function mountDictionaryPage(host: HTMLElement, options: CataloguePageOptions) { const root = createRoot(host); root.render(<Settings options={options} />); return () => root.unmount(); }
const initial: DictionaryListQuery = { search: '', page: 1, pageSize: 20 };
const historicalCaption = (color: number, size: number) => ({
  rule: `识别码1＋存货默认条码原值＋颜色${color}＋尺码${size}`,
  length: '随默认条码长度', applicability: '历史商品使用',
});
const demoSchemes: ReadonlyMap<string, { name: string; rule: string; length: string; applicability: string; status?: string }> = new Map([
  ['0e70e45e-1a51-4d44-afe8-0002cf3fb7ef', { name: '2026 条码方案', rule: '识别码1＋版型1＋系统货号7＋颜色3＋尺码3', length: '15 位', applicability: '西服、西裤及其子分类默认' }],
  ['9c584ada-9d42-4159-9e51-208577657021', { name: '2023年条码方案', rule: '前缀9＋系统货号原值＋颜色码＋尺码码', length: '按原编码长度', status: '当前可用', applicability: '其他分类默认' }],
  ['48c4fe44-7521-44c1-a0e3-c547a1691028', { name: '2021年版型条码方案', ...historicalCaption(3, 2) }],
  ['bc7ff32c-1025-4c30-8950-0b33a492c538', { name: '2021年条码方案', ...historicalCaption(3, 2) }],
  ['82656465-2758-4be8-a965-412a971e9c4b', { name: '2020年新方案', ...historicalCaption(1, 2) }],
  ['c0b009e7-6f61-447a-b87e-ceea62711ec9', { name: '2018年货品', ...historicalCaption(1, 2) }],
]);
function Schemes({ options }: { options: CataloguePageOptions }) {
  const execute = useMemo(() => (read: QueryRead<DictionaryListQuery>) => options.dictionaries.readBarcodeSchemes(read), [options]);
  const { query, snapshot } = useRead(options, execute, initial);
  const [selected, setSelected] = useState<string | null>(null);
  const data = snapshot.success?.data, parameters = snapshot.request?.parameters ?? initial;
  const nativeRows = data?.items ?? [];
  const nativeById = new Map(nativeRows.map(scheme => [scheme.id, scheme]));
  const completeDemoList = data?.page === 1 && data.total === demoSchemes.size
    && nativeRows.length === demoSchemes.size && [...demoSchemes.keys()].every(id => nativeById.has(id));
  const rows = completeDemoList ? [...demoSchemes.keys()].map(id => nativeById.get(id)!) : nativeRows;
  return <div className="pc-workbench pc-schemes-page"><Head title="条码方案" /><section className="pc-schemes"><div className="table-scroll"><table className="pc-data-table"><thead><tr>{['方案名称', '条码类型', '编码规则', '总长度', '状态', '适用范围', '操作'].map(title => <th key={title} className={title === '操作' ? 'ui-action-cell' : undefined}>{title}</th>)}</tr></thead><tbody>{rows.map(scheme => {
    const demo = demoSchemes.get(scheme.id), name = demo?.name ?? scheme.name;
    return <tr key={scheme.id}><td>{name}</td><td>{demo ? 'Code128' : scheme.barcodeType}</td><td>{demo?.rule ?? scheme.ruleDescription}</td><td>{demo?.length ?? (scheme.codeLength === null ? '未知' : `${scheme.codeLength} 位`)}</td><td>{demo?.status ?? (scheme.status === 'CURRENT' ? '当前' : '历史')}</td><td>{demo?.applicability ?? scheme.applicability ?? '未知'}</td><td className="ui-action-cell"><button className="btn ghost" disabled={snapshot.phase !== 'success'} aria-label={`查看方案：${name}`} onClick={() => { if (snapshot.phase === 'success') setSelected(scheme.id); }}>查看</button></td></tr>;
  })}</tbody></table></div>
    {snapshot.phase === 'success' && data?.total === 0 && <div className="empty">没有匹配的数据</div>}
    <p className="hint spaced pc-scheme-note">历史商品使用已确认的条码记录，商品段采用 T+ 存货默认条码完整原值。历史数据已定稿，不自动重新生成条码。新增商品：西服、西裤及其子分类默认使用 2026 方案，其他分类默认使用 2023 方案；手动选择方案时，以所选方案为准。</p>
    {data && !completeDemoList && <Pager options={options} disabled={snapshot.phase !== 'success'} page={data.page} pageSize={data.pageSize} total={data.total} change={(page, pageSize) => void query.run({ ...parameters, page, pageSize })} />}
    <ReadNotice phase={snapshot.phase} error={snapshot.error} retry={() => void query.run({ ...parameters })} cancel={() => query.cancel()} />
  </section>{selected && <SchemeDetail key={selected} options={options} id={selected} close={() => setSelected(null)} />}</div>;
}
/** Exported for the original product barcode consumer: the same lazy, read-only
 * detail, not a second scheme DTO or an executable rule interpreter. */
type DetailOptions = Pick<CataloguePageOptions, 'scope' | 'onAccessFailure' | 'dictionaries'>;
export function SchemeDetail({ options, id, close }: { options: DetailOptions; id: string; close: () => void }) {
  const execute = useMemo(() => (read: QueryRead<DictionarySchemeQuery>) => options.dictionaries.readBarcodeScheme(read), [options]);
  const { query, snapshot } = useRead<DictionarySchemeQuery, DictionaryBarcodeSchemeDetail | null>(options, execute, { schemeId: id });
  const scheme = snapshot.success?.data;
  return <SourceModal title="查看条码方案" close={close} footer={<button className="btn" onClick={close}>关闭</button>}>
    {scheme && <dl className="pc-rule"><dt>方案名称</dt><dd>{scheme.name}</dd><dt>条码类型</dt><dd>{scheme.barcodeType}</dd><dt>原方案说明</dt><dd>{scheme.ruleDescription}</dd><dt>新增生成结构</dt><dd>{scheme.generationRule?.basis==='CURRENT_GENERATION'?scheme.generationRule.segments.map(segment=><div key={segment.key}>{segment.key==='prefix'?`固定前缀 ${segment.literal}`:({fit:'实际SKU版型码',product:'手填系统货号',color:'颜色码',size:'尺码码'})[segment.key]+'（按原编码拼接，不补位）'}</div>):'结构未提供；保留原说明，不按当前规则推断或重建历史条码。'}</dd><dt>原标注长度（非生成限制）</dt><dd>{scheme.codeLength === null ? '未知' : `${scheme.codeLength} 位`}</dd></dl>}
    {snapshot.phase === 'success' && !scheme && <div className="empty">方案不存在</div>}
    <ReadNotice phase={snapshot.phase} error={snapshot.error} retry={() => void query.run({ schemeId: id })} cancel={() => query.cancel()} />
  </SourceModal>;
}
export function mountSchemePage(host: HTMLElement, options: CataloguePageOptions) { const root = createRoot(host); root.render(<Schemes options={options} />); return () => root.unmount(); }
export function mountDetail(host: HTMLElement, id: string, options: DetailOptions, close: () => void) { const root = createRoot(host); root.render(<SchemeDetail id={id} options={options} close={close} />); return () => root.unmount(); }
export interface CatalogueRuntimeOptions {
  readonly scope: ReadScope; readonly http: HttpQueryOptions; readonly initialSettingTab?: ProductSettingTab; readonly allowedSettingTabs?: readonly ProductSettingTab[];
  readonly maintenance?: Partial<Record<'CATEGORY' | 'COLOR' | 'FIT', CatalogueMaintenanceCapability>>; readonly commandOwners?: Partial<Record<'CATEGORY' | 'COLOR' | 'FIT', CatalogueEditorController>>;
  readonly onAccessFailure: (kind: 'unauthenticated' | 'forbidden') => void; readonly onCanLeaveChange: (guard: (() => boolean) | null) => void;
  readonly onCanDiscardChange?: (guard: (() => boolean) | null) => void; readonly onChanged: (kind: 'CATEGORY' | 'COLOR' | 'FIT') => void;
  readonly renderPager?: (options: Record<string, unknown>) => string; readonly categoryControlCss: string; readonly mountEmpty: (host: HTMLElement) => () => void;
}
export type CataloguePageOptions = CatalogueRuntimeOptions & { readonly catalogue: ReturnType<typeof createCatalogueSettingsHttpReader>; readonly dictionaries: ReturnType<typeof createDictionaryHttpReader> };
const bindRelease = (scope: ReadScope, release: () => void) => {
  let disposed = false; const dispose = () => { if (!disposed) { disposed = true; release(); } };
  scope.signal.addEventListener('abort', dispose, { once: true }); return () => { scope.signal.removeEventListener('abort', dispose); dispose(); };
};
export async function mountCatalogue(host: HTMLElement, route: 'product-categories' | 'product-settings' | 'barcode-schemes', options: CatalogueRuntimeOptions): Promise<() => void> {
  if (route === 'product-settings') {
    const allowed = options.allowedSettingTabs ?? ['colors', 'groups', 'fits', 'seasons'];
    if (!allowed.length || allowed.some(t => !['colors', 'groups', 'fits', 'seasons'].includes(t)) || (options.initialSettingTab !== undefined && !allowed.includes(options.initialSettingTab))) throw new TypeError('Initial product setting tab must belong to the allowed settings.');
    options = { ...options, allowedSettingTabs: [...allowed] };
  }
  for (const k of ['CATEGORY', 'COLOR', 'FIT'] as const) { const c = options.maintenance?.[k]; if (c && (c.kind !== k || c.client.kind !== k)) throw new TypeError('Catalogue maintenance kind does not match this route capability.'); }
  const mountFn = route === 'product-categories' ? mountCategoryPage : route === 'product-settings' ? mountDictionaryPage : mountSchemePage;
  if (!options.scope.active) return () => {};
  return bindRelease(options.scope, mountFn(host, { ...options, catalogue: createCatalogueSettingsHttpReader(options.http), dictionaries: createDictionaryHttpReader(options.http, { schemeSegments: true }) }));
}
export async function mountBarcodeSchemeDetail(host: HTMLElement, schemeId: string, options: Pick<CatalogueRuntimeOptions, 'scope' | 'http' | 'onAccessFailure'>, close: () => void): Promise<() => void> {
  if (!options.scope.active) return () => {};
  return bindRelease(options.scope, mountDetail(host, schemeId, { scope: options.scope, onAccessFailure: options.onAccessFailure, dictionaries: createDictionaryHttpReader(options.http, { schemeSegments: true }) }, close));
}

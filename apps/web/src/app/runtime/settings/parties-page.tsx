import { SettingsDialog } from './settings-dialog.tsx';
import { ModalLoadingSkeleton } from '../common/loading-states.tsx';
import { useRuntimeTabs, SettingsTabPanel, type RuntimeTabs } from '../common/tabs.tsx';
import { Button, Empty, Input, Table, Tag } from '@arco-design/web-react';
import { IconSearch } from '@arco-design/web-react/icon';
import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react';
import { PartyClientError, partyLabels, type PartyKind, type PartyRecord } from '../../../parties/contracts.ts';
import type { PartyMaintenanceController, PartyWorkspace } from '../../../parties/controller.ts';
import type { SettingsAuditCapability } from '../../../settings/audit/contracts.ts';
import type { HttpQueryOptions } from '../../../transport/http-query.ts';
import { createFinanceHttpClient, FinanceHttpError } from '../../../finance/client.ts';
import type { OtherPartyRecord } from '../../../../../../packages/application/src/finance-ports.ts';
import { OTHER_PARTY_CATEGORIES, type OtherPartyCategory } from '../../../../../../packages/domain/src/finance.ts';
import { Pager, SmallSelect } from './controls.tsx';
import '../../basic-settings-v2.css';
import './settings-runtime.css';

export interface OtherPartyTabConfig {
  readonly http: HttpQueryOptions;
  readonly newRequestKey: () => string;
  readonly onAccessFailure: (kind: 'unauthenticated' | 'forbidden') => void;
}
export interface PartyRuntimeProps {
  workspace: PartyWorkspace; readOnly?: true;
  audit?: SettingsAuditCapability & { onAccessFailure: (kind: 'unauthenticated' | 'forbidden') => void };
  otherParty?: OtherPartyTabConfig | undefined;
}
function hasPendingPartyEditorReadback(controller:PartyMaintenanceController):boolean {const state=controller.getSnapshot();return !!state.editor&&state.write.phase==='committed';}
export function hasPendingPartyReadback(workspace:PartyWorkspace):boolean {return (['CUSTOMER','SUPPLIER'] as const).some(kind=>hasPendingPartyEditorReadback(workspace.get(kind)));}
export function PartiesRuntime(props: PartyRuntimeProps & { initialTab?: PartyKind | 'OTHER_PARTY'; onOtherPartyLockChange?: (locked: boolean) => void }) {
  const [kind, setKind] = useState<PartyKind | 'OTHER_PARTY'>(props.initialTab ?? 'CUSTOMER');
  const [otherLocked, setOtherLocked] = useState(false);
  const handleOtherLock = (next: boolean) => { setOtherLocked(next); props.onOtherPartyLockChange?.(next); };
  const items: readonly (readonly [PartyKind | 'OTHER_PARTY', string])[] = props.otherParty
    ? [['CUSTOMER', partyLabels.CUSTOMER], ['SUPPLIER', partyLabels.SUPPLIER], ['OTHER_PARTY', '其他往来']]
    : [['CUSTOMER', partyLabels.CUSTOMER], ['SUPPLIER', partyLabels.SUPPLIER]];
  const tabs = useRuntimeTabs({
    label: '往来单位',
    items,
    selected: kind,
    onSelect: tab => {
      if (tab === kind || hasPendingPartyReadback(props.workspace)) return;
      if (kind === 'OTHER_PARTY') {
        if (otherLocked) return;
      } else {
        const active = props.workspace.get(kind);
        if (!active.canLeave()) { active.requestClose(); return; }
      }
      setKind(tab);
    },
    className: 'bs-tabs',
  });
  if (kind === 'OTHER_PARTY' && props.otherParty) {
    return <OtherPartyRuntime config={props.otherParty} readOnly={props.readOnly} tabs={tabs} onLockChange={handleOtherLock} />;
  }
  return <PartyRuntime {...props} kind={kind === 'OTHER_PARTY' ? 'CUSTOMER' : kind} tabs={tabs}/>;
}

type PendingOtherPartyCommand =
  | { readonly action: 'CREATE'; readonly code: string | null; readonly name: string; readonly category: OtherPartyCategory; readonly enabled: boolean }
  | { readonly action: 'EDIT'; readonly id: string; readonly expectedVersion: number; readonly name: string; readonly category: OtherPartyCategory; readonly enabled: boolean };

function OtherPartyRuntime({ config, readOnly, tabs, onLockChange }: { readonly config: OtherPartyTabConfig; readonly readOnly?: true | undefined; readonly tabs: RuntimeTabs; readonly onLockChange: (locked: boolean) => void }) {
  const client = useRef(createFinanceHttpClient(config.http)).current;
  const [draft, setDraft] = useState<{ search: string; category: OtherPartyCategory | 'ALL'; enabled: 'ALL' | 'ENABLED' | 'DISABLED' }>({ search: '', category: 'ALL', enabled: 'ENABLED' });
  const [applied, setApplied] = useState({ search: '', category: 'ALL' as OtherPartyCategory | 'ALL', enabled: 'ENABLED' as 'ALL' | 'ENABLED' | 'DISABLED', page: 1, pageSize: 20 as 20 | 50 | 100 });
  const [rows, setRows] = useState<readonly OtherPartyRecord[]>([]);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [editing, setEditing] = useState<{ mode: 'CREATE' | 'EDIT'; record: OtherPartyRecord | null; code: string; name: string; category: OtherPartyCategory; enabled: boolean } | null>(null);
  const [saving, setSaving] = useState(false);
  const [formErr, setFormErr] = useState<string | null>(null);
  const [unresolvedSubmit, setUnresolvedSubmit] = useState<{ readonly payload: PendingOtherPartyCommand; readonly requestKey: string } | null>(null);
  const locked = saving || unresolvedSubmit !== null;
  const onLockChangeRef = useRef(onLockChange);
  onLockChangeRef.current = onLockChange;

  useEffect(() => {
    onLockChangeRef.current(locked);
    return () => onLockChangeRef.current(false);
  }, [locked]);

  const load = async (q: typeof applied) => {
    setLoading(true); setError(null);
    try {
      const page = await client.listOtherParties(q);
      setRows(page.items); setTotal(page.total); setApplied(q);
    } catch (err) {
      if (err instanceof FinanceHttpError && (err.kind === 'unauthenticated' || err.kind === 'forbidden')) config.onAccessFailure(err.kind);
      setError(err instanceof Error ? err.message : '读取其他往来失败，请重试。');
    } finally { setLoading(false); }
  };

  useEffect(() => { void load(applied); }, []);

  const submitForm = async () => {
    if (!editing || saving) return;
    let payload: PendingOtherPartyCommand;
    let requestKey: string;
    if (unresolvedSubmit) {
      payload = unresolvedSubmit.payload;
      requestKey = unresolvedSubmit.requestKey;
    } else {
      const name = editing.name.trim();
      if (!name) { setFormErr('请输入往来名称'); return; }
      payload = editing.mode === 'CREATE'
        ? { action: 'CREATE' as const, code: editing.code.trim() || null, name, category: editing.category, enabled: editing.enabled }
        : { action: 'EDIT' as const, id: editing.record?.id ?? '', expectedVersion: editing.record?.version ?? 0, name, category: editing.category, enabled: editing.enabled };
      requestKey = config.newRequestKey();
      setUnresolvedSubmit({ payload, requestKey });
    }
    setSaving(true); setFormErr(null);
    try {
      await client.executeOtherPartyCommand({ ...payload, requestKey });
      setUnresolvedSubmit(null);
      setEditing(null);
      await load(applied);
    } catch (err) {
      if (err instanceof FinanceHttpError && (err.kind === 'unauthenticated' || err.kind === 'forbidden')) config.onAccessFailure(err.kind);
      const definite = err instanceof FinanceHttpError && (err.kind === 'invalid' || err.kind === 'conflict' || err.kind === 'forbidden' || err.kind === 'unauthenticated' || err.kind === 'not-found');
      if (definite) setUnresolvedSubmit(null);
      setFormErr(
        definite
          ? (err instanceof Error ? err.message : '保存失败')
          : `${err instanceof Error ? err.message : '保存结果未确认'}。表单已锁定，请点击「重试原提交」使用原请求确认结果，避免重复新建。`,
      );
    } finally { setSaving(false); }
  };

  return <div id="basic-settings-v2"><section className="bs-page iw-workbench iw-arco-controls runtime-settings" data-settings-area="other-parties">
    <header className="bs-head iw-head"><h1>往来单位</h1><div className="bs-head-actions">
      <Button type="primary" disabled={readOnly === true || locked} onClick={() => { setFormErr(null); setEditing({ mode: 'CREATE', record: null, code: '', name: '', category: '个人及内部', enabled: true }); }}>新增其他往来</Button>
    </div></header>
    {tabs.header}
    <SettingsTabPanel tabs={tabs}>
      <div className="bs-toolbar">
        <div className="bs-filter-fields">
          <div className="bs-filter search"><Input className="iw-arco-input iw-search-input" size="default" aria-label="搜索名称或编码" placeholder="搜索个人、银行借贷或押金往来" value={draft.search} onChange={search => setDraft(v => ({ ...v, search }))} suffix={<IconSearch />} allowClear /></div>
          <div className="bs-filter"><SmallSelect label="分类" value={draft.category} items={[{ value: 'ALL', label: '全部分类' }, ...OTHER_PARTY_CATEGORIES.map(c => ({ value: c, label: c }))]} onChange={category => setDraft(v => ({ ...v, category: category as OtherPartyCategory | 'ALL' }))} /></div>
          <div className="bs-filter"><SmallSelect label="状态" value={draft.enabled} items={[{ value: 'ENABLED', label: '正常' }, { value: 'DISABLED', label: '已停用' }, { value: 'ALL', label: '全部' }]} onChange={enabled => setDraft(v => ({ ...v, enabled: enabled as 'ALL' | 'ENABLED' | 'DISABLED' }))} /></div>
        </div>
        <div className="bs-toolbar-actions iw-query-actions">
          <Button className="btn primary" type="primary" onClick={() => void load({ ...draft, search: draft.search.trim(), page: 1, pageSize: applied.pageSize })}>查询</Button>
          <Button className="btn iw-reset" onClick={() => { const next = { search: '', category: 'ALL' as const, enabled: 'ENABLED' as const }; setDraft(next); void load({ ...next, page: 1, pageSize: applied.pageSize }); }}>重置</Button>
        </div>
      </div>
      {error && <div className="runtime-settings-note" role="alert">{error}</div>}
      <div className="bs-table-wrap iw-arco-table"><Table<OtherPartyRecord> rowKey="id" size="small" data={[...rows]} loading={loading} pagination={false} noDataElement={<Empty description="暂无其他往来数据" />} columns={[
        { title: '名称', dataIndex: 'name' },
        { title: '编码', dataIndex: 'code', width: 130 },
        { title: '分类', dataIndex: 'category', width: 130 },
        { title: '状态', width: 100, render: (_, row) => <Tag className={`iw-status ${row.enabled ? 'normal' : 'off'}`}>{row.enabled ? '正常' : '已停用'}</Tag> },
        { title: '操作', width: 90, render: (_, row) => <div className="bs-row-actions"><Button type="text" size="small" disabled={readOnly === true || loading || locked} onClick={() => { setFormErr(null); setEditing({ mode: 'EDIT', record: row, code: row.code, name: row.name, category: row.category, enabled: row.enabled }); }}>编辑</Button></div> },
      ]} /></div>
      <Pager total={total} page={applied.page} size={applied.pageSize} disabled={loading} onPage={page => void load({ ...applied, page })} onSize={pageSize => void load({ ...applied, page: 1, pageSize })} />
      {editing && <SettingsDialog visible className="bs-modal iw-arco-modal iw-arco-controls" title={editing.mode === 'CREATE' ? '新增其他往来' : '编辑其他往来'} closable={!locked} escToExit={!locked} onCancel={() => { if (!locked) setEditing(null); }} footer={<><Button onClick={() => { if (!locked) setEditing(null); }} disabled={locked}>取消</Button><Button type="primary" loading={saving} onClick={() => void submitForm()}>{unresolvedSubmit ? '重试原提交' : '保存'}</Button></>}>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
          {editing.mode === 'CREATE' && <label style={{ display: 'flex', flexDirection: 'column', gap: 4 }}><span>编码（留空自动生成 WL-XXXX）</span><Input disabled={locked} value={editing.code} onChange={code => setEditing(v => v ? { ...v, code } : null)} placeholder="例如 WL-0001" /></label>}
          <label style={{ display: 'flex', flexDirection: 'column', gap: 4 }}><span>名称 *</span><Input disabled={locked} value={editing.name} onChange={name => setEditing(v => v ? { ...v, name } : null)} placeholder="例如：叶雪洁、工行6385奈爵对公、某商场押金" /></label>
          <label style={{ display: 'flex', flexDirection: 'column', gap: 4 }}><span>分类</span><SmallSelect label="分类" disabled={locked} value={editing.category} items={OTHER_PARTY_CATEGORIES.map(c => ({ value: c, label: c }))} onChange={category => setEditing(v => v ? { ...v, category: category as OtherPartyCategory } : null)} /></label>
          <label style={{ display: 'flex', alignItems: 'center', gap: 8 }}><input type="checkbox" disabled={locked} checked={editing.enabled} onChange={e => setEditing(v => v ? { ...v, enabled: e.target.checked } : null)} /><span>启用该往来对象</span></label>
          {formErr && <p role="alert" style={{ color: '#d9534f', margin: 0 }}>{formErr}</p>}
        </div>
      </SettingsDialog>}
    </SettingsTabPanel>
  </section></div>;
}
export function CustomerRuntime(props: PartyRuntimeProps) { return <PartyRuntime {...props} kind="CUSTOMER"/>; }
export function SupplierRuntime(props: PartyRuntimeProps) { return <PartyRuntime {...props} kind="SUPPLIER"/>; }
export function PartyRuntime(props: PartyRuntimeProps & { kind: PartyKind; tabs?: RuntimeTabs }) {
  if (!props.workspace.scope.active) return null;
  const controller = props.workspace.get(props.kind);
  return <PartyPage key={controller.instanceId} {...props} controller={controller}/>;
}
function PartyPage(props: PartyRuntimeProps & { controller: PartyMaintenanceController; tabs?: RuntimeTabs }) {
  const { controller } = props, label = partyLabels[controller.kind];
  const state = useSyncExternalStore(controller.subscribe, controller.getSnapshot, controller.getSnapshot);
  const query = useSyncExternalStore(controller.list.subscribe, controller.list.getSnapshot, controller.list.getSnapshot);
  const table = useRef<HTMLDivElement>(null), trigger = useRef<HTMLElement | null>(null), attached = useRef(false), lastCommit = useRef<string | null>(null);
  const [formModule, setFormModule] = useState<typeof import('./party-form.tsx') | null>(null), [formError, setFormError] = useState(false), [formAttempt, setFormAttempt] = useState(0);
  const [auditOpen, setAuditOpen] = useState(false), [auditModule, setAuditModule] = useState<typeof import('./audit-drawer.tsx') | null>(null), [auditError, setAuditError] = useState(false), [auditAttempt, setAuditAttempt] = useState(0);
  const [redacted, setRedacted] = useState(false);
  const [readback,setReadback]=useState<'idle'|'loading'|'error'>('idle'),[readbackAttempt,retryReadback]=useState(0);
  const committed=state.write.phase==='committed'?state.write.result:null;
  const denied = query.phase === 'error' && query.error instanceof PartyClientError && ['forbidden','unauthenticated'].includes(query.error.kind);
  useEffect(() => { if (denied) setRedacted(true); else if (query.phase === 'success') setRedacted(false); }, [denied, query.phase]);
  useEffect(() => {
    attached.current = true; let current = true; const committedOnMount = controller.getSnapshot().write.phase === 'committed';
    queueMicrotask(() => { if (current && !committedOnMount && controller.scope.active) void controller.queryList(controller.executedQuery); });
    return () => { current = false; attached.current = false; controller.suspend(); queueMicrotask(() => { if (!attached.current&&!hasPendingPartyEditorReadback(controller)) controller.leaveRoute(); }); };
  }, [controller]);
  const editorOpen = !!state.editor;
  useEffect(() => {
    if (!editorOpen || formModule) return;
    let active = true; setFormError(false);
    void import('./party-form.tsx').then(module => { if (active && controller.scope.active) setFormModule(module); }, () => { if (active && controller.scope.active) setFormError(true); });
    return () => { active = false; };
  }, [editorOpen, formModule, formAttempt, controller]);
  useEffect(() => {
    if (!auditOpen || auditModule) return;
    let active = true; setAuditError(false);
    void import('./audit-drawer.tsx').then(module => { if (active && controller.scope.active) setAuditModule(module); }, () => { if (active && controller.scope.active) setAuditError(true); });
    return () => { active = false; };
  }, [auditOpen, auditModule, auditAttempt, controller]);
  const restoreFocus = () => queueMicrotask(() => { if (trigger.current?.isConnected) trigger.current.focus({ preventScroll: true }); });
  const wasEditor = useRef(false);
  useEffect(() => { if (wasEditor.current && !state.editor) restoreFocus(); wasEditor.current = !!state.editor; }, [state.editor]);
  useEffect(() => {
    const result = state.write.phase === 'committed' ? state.write.result : null;
    if (result && lastCommit.current !== result.operationId) { lastCommit.current = result.operationId; void controller.queryList(controller.executedQuery); }
  }, [state.write, controller]);
  useEffect(()=>{if(!committed||!state.editor)return;controller.discardEditor();},[committed,state.editor,controller]);
  useLayoutEffect(() => { if (table.current && query.phase === 'success') { table.current.scrollTop = controller.tableScroll.top; table.current.scrollLeft = controller.tableScroll.left; } }, [query.phase, query.success, controller]);
  if (state.disposed || !controller.scope.active) return null;
  const current = redacted || denied ? null : query.success, data = current?.data;
  const applied = current?.parameters ?? query.request?.parameters ?? controller.executedQuery;
  const busy = query.phase === 'loading', blocked = props.readOnly === true || controller.hasUnresolvedWrite || !!committed&&!!state.editor;
  const activate = (work: () => void) => { if (blocked) return; trigger.current = document.activeElement instanceof HTMLElement ? document.activeElement : null; work(); };
  const readError = query.error instanceof PartyClientError ? query.error.kind === 'forbidden' ? '无权读取此资料。' : query.error.kind === 'unauthenticated' ? '登录已失效。' : '资料读取失败，请重试。' : '资料读取失败，请重试。';
  return <div id="basic-settings-v2"><section className="bs-page iw-workbench iw-arco-controls runtime-settings" data-settings-area="parties"><header className="bs-head iw-head"><h1>{props.tabs ? '往来单位' : label}</h1><div className="bs-head-actions"><Button type="text" disabled={!props.audit} onClick={() => { trigger.current = document.activeElement instanceof HTMLElement ? document.activeElement : null; setAuditOpen(true); }}>操作记录</Button><Button type="primary" disabled={blocked} onClick={() => activate(() => { controller.openCreate(); })}>新增{label}</Button></div></header>
    {props.tabs?.header}<SettingsTabPanel tabs={props.tabs}><div className="bs-toolbar"><div className="bs-filter-fields"><div className="bs-filter search"><Input className="iw-arco-input iw-search-input" size="default" aria-label="搜索名称或编码" placeholder="搜索名称或编码" value={state.filterDraft.search} onChange={search => controller.setFilterDraft({ ...state.filterDraft, search })} suffix={<IconSearch/>} allowClear/></div><div className="bs-filter"><SmallSelect label="状态" value={state.filterDraft.enabled} items={[{ value:'ENABLED',label:'正常' },{ value:'DISABLED',label:'已停用' },{ value:'ALL',label:'全部' }]} onChange={enabled => { if (enabled === 'ALL' || enabled === 'ENABLED' || enabled === 'DISABLED') controller.setFilterDraft({ ...state.filterDraft, enabled }); }}/></div></div>
      <div className="bs-toolbar-actions iw-query-actions"><Button className="btn primary" type="primary" onClick={() => { controller.tableScroll.top = 0; void controller.queryList({ ...state.filterDraft,search:state.filterDraft.search.trim(),page:1,pageSize:applied.pageSize }); }}>查询</Button><Button className="btn iw-reset" onClick={() => { controller.setFilterDraft({search:'',enabled:'ENABLED'});controller.tableScroll.top=0;void controller.queryList({search:'',enabled:'ENABLED',page:1,pageSize:applied.pageSize}); }}>重置</Button></div></div>
    {props.readOnly && <p className="runtime-settings-note" role="status">当前为只读权限，维护保存未开放。</p>}
    {query.phase === 'error' && <div className="runtime-settings-note" role="alert">{readError}{current && ' 仍显示上一次查询结果。'}<Button type="text" onClick={() => { void controller.queryList(query.request?.parameters ?? controller.executedQuery); }}>重试</Button></div>}
    <div ref={table} className="bs-table-wrap iw-arco-table" onScroll={event => { controller.tableScroll.top=event.currentTarget.scrollTop;controller.tableScroll.left=event.currentTarget.scrollLeft; }}><Table<PartyRecord> rowKey="id" size="small" data={[...(data?.items ?? [])]} loading={busy} pagination={false} noDataElement={<Empty description={query.phase==='error'?'资料尚未读取':'暂无符合条件的数据'}/>} columns={[
      {title:'名称',dataIndex:'name'}, {title:'编码',dataIndex:'code'}, {title:'状态',width:100,render:(_,row)=><Tag className={`iw-status ${row.enabled?'normal':'off'}`}>{row.enabled?'正常':'已停用'}</Tag>}, {title:'操作',width:76,render:(_,row)=><div className="bs-row-actions"><Button type="text" size="small" disabled={blocked||busy} onClick={()=>activate(()=>{void controller.openExisting(row.id,'EDIT');})}>编辑</Button></div>}
    ]}/></div>
    <Pager total={data?.total??0} page={applied.page} size={applied.pageSize} disabled={busy} onPage={page=>{void controller.queryList({...applied,page});}} onSize={pageSize=>{void controller.queryList({...applied,page:1,pageSize});}}/>
    {state.write.phase!=='committed' && state.editor && (!props.readOnly || controller.hasUnresolvedWrite) && (formModule ? <formModule.default controller={controller}/> : <SettingsDialog visible className="bs-modal iw-arco-modal iw-arco-controls" title={`${state.editor.action==='CREATE'?'新增':'编辑'}${label}`} autoFocus={false} onCancel={()=>{controller.discardEditor();}} footer={<Button onClick={()=>{controller.discardEditor();}}>取消</Button>}>
      {formError?<p className="bs-error" role="alert">没打开，填好的内容还在。<Button type="text" onClick={()=>setFormAttempt(value=>value+1)}>重试</Button></p>:<ModalLoadingSkeleton variant="form" label="正在加载…" />}</SettingsDialog>)}
    {committed&&state.editor&&<SettingsDialog visible className="bs-modal iw-arco-modal iw-arco-controls" title="已保存" onCancel={()=>{controller.discardEditor();}} footer={<Button onClick={()=>{controller.discardEditor();}}>关闭</Button>}><p role={readback==='error'?'alert':'status'}>{readback==='error'?'已保存，正在刷新列表…':'已保存'}</p>{readback==='error'&&<Button onClick={()=>retryReadback(value=>value+1)}>重试</Button>}</SettingsDialog>}
    {auditOpen&&props.audit&&(auditModule?<auditModule.default scope={controller.scope} capability={props.audit} onAccessFailure={props.audit.onAccessFailure} close={()=>{setAuditOpen(false);restoreFocus();}}/>:<SettingsDialog visible title="基础设置操作记录" onCancel={()=>{setAuditOpen(false);restoreFocus();}} footer={<Button onClick={()=>{setAuditOpen(false);restoreFocus();}}>取消</Button>}>{auditError?<p className="bs-error" role="alert">操作记录没打开。<Button type="text" onClick={()=>setAuditAttempt(value=>value+1)}>重试</Button></p>:<ModalLoadingSkeleton variant="list" label="正在加载操作记录…" />}</SettingsDialog>)}
  </SettingsTabPanel></section></div>;
}

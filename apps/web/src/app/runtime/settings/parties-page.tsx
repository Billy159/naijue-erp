import { customerPriceTierLabel } from '../../../../../../packages/application/src/customer-pricing.ts';
import { SettingsDialog } from './settings-dialog.tsx';
import { ModalLoadingSkeleton } from '../common/loading-states.tsx';
import { useRuntimeTabs, SettingsTabPanel, type RuntimeTabs } from '../common/tabs.tsx';
import { Button, Empty, Input, Table, Tag } from '@arco-design/web-react';
import { IconSearch } from '@arco-design/web-react/icon';
import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react';
import { PartyClientError, partyLabels, type PartyKind, type PartyRecord } from '../../../parties/contracts.ts';
import type { PartyMaintenanceController, PartyWorkspace } from '../../../parties/controller.ts';
import type { SettingsAuditCapability } from '../../../settings/audit/contracts.ts';
import { Pager, SmallSelect } from './controls.tsx';
import '../../basic-settings-v2.css';
import './settings-runtime.css';

export interface PartyRuntimeProps {
  workspace: PartyWorkspace; readOnly?: true;
  audit?: SettingsAuditCapability & { onAccessFailure: (kind: 'unauthenticated' | 'forbidden') => void };
}
function hasPendingPartyEditorReadback(controller:PartyMaintenanceController):boolean {const state=controller.getSnapshot();return !!state.editor&&state.write.phase==='committed';}
export function hasPendingPartyReadback(workspace:PartyWorkspace):boolean {return (['CUSTOMER','SUPPLIER'] as const).some(kind=>hasPendingPartyEditorReadback(workspace.get(kind)));}
export function PartiesRuntime(props: PartyRuntimeProps & { initialTab?: PartyKind }) {
  const [kind, setKind] = useState<PartyKind>(props.initialTab ?? 'CUSTOMER');
  const tabs = useRuntimeTabs({ label: '往来单位', items: (['CUSTOMER', 'SUPPLIER'] as const).map(key => [key, partyLabels[key]] as const), selected: kind, onSelect: tab => { if(tab===kind||hasPendingPartyReadback(props.workspace))return; const active=props.workspace.get(kind); if (!active.canLeave()) { active.requestClose(); return; } setKind(tab); }, className: 'bs-tabs' });
  return <PartyRuntime {...props} kind={kind} tabs={tabs}/>;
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
      {title:'名称',dataIndex:'name'}, {title:'编码',dataIndex:'code'},
      ...(controller.kind==='CUSTOMER'?[
        {title:'客户价格等级',render:(_:unknown,row:PartyRecord)=>customerPriceTierLabel(row.priceTier)},
        {title:'销售信用额度',align:'right' as const,render:(_:unknown,row:PartyRecord)=>{if(row.creditLimit==null)return <span className="sale-muted">不限</span>;const [whole='0',frac='00']=row.creditLimit.split('.');return `¥${whole.replace(/\B(?=(\d{3})+(?!\d))/g,',')}.${frac.padEnd(2,'0').slice(0,2)}`;}}
      ]:[]),
      {title:'状态',width:100,render:(_,row)=><Tag className={`iw-status ${row.enabled?'normal':'off'}`}>{row.enabled?'正常':'已停用'}</Tag>}, {title:'操作',width:76,render:(_,row)=><div className="bs-row-actions"><Button type="text" size="small" disabled={blocked||busy} onClick={()=>activate(()=>{void controller.openExisting(row.id,'EDIT');})}>编辑</Button></div>}
    ]}/></div>
    <Pager total={data?.total??0} page={applied.page} size={applied.pageSize} disabled={busy} onPage={page=>{void controller.queryList({...applied,page});}} onSize={pageSize=>{void controller.queryList({...applied,page:1,pageSize});}}/>
    {state.write.phase!=='committed' && state.editor && (!props.readOnly || controller.hasUnresolvedWrite) && (formModule ? <formModule.default controller={controller}/> : <SettingsDialog visible className="bs-modal iw-arco-modal iw-arco-controls" title={`${state.editor.action==='CREATE'?'新增':'编辑'}${label}`} autoFocus={false} onCancel={()=>{controller.discardEditor();}} footer={<Button onClick={()=>{controller.discardEditor();}}>取消</Button>}>
      {formError?<p className="bs-error" role="alert">没打开，填好的内容还在。<Button type="text" onClick={()=>setFormAttempt(value=>value+1)}>重试</Button></p>:<ModalLoadingSkeleton variant="form" label="正在加载…" />}</SettingsDialog>)}
    {committed&&state.editor&&<SettingsDialog visible className="bs-modal iw-arco-modal iw-arco-controls" title="已保存" onCancel={()=>{controller.discardEditor();}} footer={<Button onClick={()=>{controller.discardEditor();}}>关闭</Button>}><p role={readback==='error'?'alert':'status'}>{readback==='error'?'已保存，正在刷新列表…':'已保存'}</p>{readback==='error'&&<Button onClick={()=>retryReadback(value=>value+1)}>重试</Button>}</SettingsDialog>}
    {auditOpen&&props.audit&&(auditModule?<auditModule.default scope={controller.scope} capability={props.audit} onAccessFailure={props.audit.onAccessFailure} close={()=>{setAuditOpen(false);restoreFocus();}}/>:<SettingsDialog visible title="基础设置操作记录" onCancel={()=>{setAuditOpen(false);restoreFocus();}} footer={<Button onClick={()=>{setAuditOpen(false);restoreFocus();}}>取消</Button>}>{auditError?<p className="bs-error" role="alert">操作记录没打开。<Button type="text" onClick={()=>setAuditAttempt(value=>value+1)}>重试</Button></p>:<ModalLoadingSkeleton variant="list" label="正在加载操作记录…" />}</SettingsDialog>)}
  </SettingsTabPanel></section></div>;
}

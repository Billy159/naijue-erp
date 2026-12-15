import { unsavedChanges } from '../common/dialog-copy.ts';
import { useRuntimeTabs, type RuntimeTabs } from '../common/tabs.tsx';
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { createRoot } from 'react-dom/client';
import { ConfirmDialog } from '../common/confirm-dialog.tsx';
import type { QueryRead } from '../../../loading/latest-query.ts';
import type { CatalogueSettingsEntry, CatalogueSettingsPage, CatalogueSettingsStatus } from '../../../product-settings/colors/contracts.ts';
import type { DictionaryPage, DictionarySeason, DictionarySizeGroup, ProductSettingTab } from '../../../product-settings/size-groups/contracts.ts';
import type { CatalogueMaintenanceCommand, CatalogueMaintenanceResult } from '../../../product-settings/catalogue-maintenance-http-client.ts';
import type { CataloguePageOptions } from './entry.tsx';
import { EntryEditor, Head, MaintenanceNotice, Pager, ReadNotice, maintenanceUnavailable, tabs, useRead } from './source-controls.tsx';
import { SmallSelect } from '../settings/controls.tsx';

type Query = { search: string; page: number; pageSize: 20 | 50 | 100; status?: CatalogueSettingsStatus };
type Page = CatalogueSettingsPage<CatalogueSettingsEntry> | DictionaryPage<DictionarySeason> | DictionaryPage<DictionarySizeGroup>;
const initial: Query = { search: '', page: 1, pageSize: 20 };
function Settings({ options }: { options: CataloguePageOptions }) {
  const allowedTabs = tabs.filter(([key]) => options.allowedSettingTabs?.includes(key) ?? true);
  const [tab, setTab] = useState<ProductSettingTab>(() => {
    for (const [kind, target] of [['COLOR', 'colors'], ['FIT', 'fits']] as const) if (allowedTabs.some(([key]) => key === target) && ['submitting', 'checking', 'uncertain', 'committed'].includes(options.commandOwners?.[kind]?.getSnapshot().phase ?? '')) return target;
    return options.initialSettingTab ?? allowedTabs[0]![0];
  }), [deferred, setDeferred] = useState<ProductSettingTab | null>(null);
  const [pageSizes,setPageSizes]=useState<Partial<Record<ProductSettingTab,Query['pageSize']>>>({});
  const guard = useRef<(() => boolean) | null>(null);
  const [locked, setLocked] = useState(false);
  const receiveGuard = useCallback((value: (() => boolean) | null, pending = false) => { guard.current = value; setLocked(pending); }, []);
  useEffect(() => { options.onCanLeaveChange(() => guard.current?.() ?? true); return () => options.onCanLeaveChange(null); }, [options]);
  const choose = (next: ProductSettingTab) => { if (next === tab || !allowedTabs.some(([key]) => key === next)) return; if (guard.current && !guard.current()) setDeferred(next); else setTab(next); };
  const group = useRuntimeTabs({ label: '商品设置', items: allowedTabs, selected: tab, onSelect: choose, className: 'tabs' });
  return <div className="pc-workbench pc-settings-page"><Head title="商品设置" /><section className="pc-settings">
    {group.header}
    <Dictionary panel={group.panel} key={tab} options={options} tab={tab} pageSize={pageSizes[tab]??20} rememberSize={size=>setPageSizes(sizes=>({...sizes,[tab]:size}))} guard={receiveGuard} />
    {deferred && <ConfirmDialog title={unsavedChanges.discardTitle} tone="danger" cancelLabel="继续编辑" confirmLabel="放弃修改" onCancel={() => setDeferred(null)} confirmDisabled={locked} onConfirm={() => { setTab(deferred); setDeferred(null); }}><p>{unsavedChanges.discardBody}</p></ConfirmDialog>}
  </section></div>;
}
function Dictionary({ options, tab, guard, pageSize, rememberSize, panel }: { panel: RuntimeTabs['panel']; pageSize:Query['pageSize']; rememberSize:(size:Query['pageSize'])=>void; options: CataloguePageOptions; tab: ProductSettingTab; guard: (value: (() => boolean) | null, locked?: boolean) => void }) {
  const kind = tab === 'colors' ? 'COLOR' : tab === 'fits' ? 'FIT' : null;
  const execute = useMemo(() => (read: QueryRead<Query>): Promise<Page> => tab === 'colors' ? options.catalogue.readColors(read) : tab === 'fits' ? options.catalogue.readFits(read) : tab === 'groups' ? options.dictionaries.readSizeGroups({ ...read, parameters: { search: read.parameters.search, page: read.parameters.page, pageSize: read.parameters.pageSize } }) : options.dictionaries.readSeasons({ ...read, parameters: { search: read.parameters.search, page: read.parameters.page, pageSize: read.parameters.pageSize } }), [tab, options]);
  const initialQuery = useMemo<Query>(() => kind ? { ...initial, pageSize, status: 'normal' } : { ...initial, pageSize }, [kind, pageSize]);
  const { query, snapshot } = useRead(options, execute, initialQuery);
  const [search, setSearch] = useState(''), [status, setStatus] = useState<CatalogueSettingsStatus>('normal'), [editing, setEditing] = useState<{ entry: CatalogueSettingsEntry | null; resumeCommand?: CatalogueMaintenanceCommand } | null>(null);
  const [notice, setNotice] = useState('');
  const changedOperations = useRef(new Set<string>());
  const readback = useRef<{ sequence: number; controller: AbortController | null }>({ sequence: 0, controller: null });
  useEffect(() => () => { readback.current.sequence++; readback.current.controller?.abort(); }, []);
  const parameters = snapshot.request?.parameters ?? initialQuery, data = snapshot.success?.data;
  const fresh = snapshot.phase === 'success';
  const capability = kind ? options.maintenance?.[kind] : undefined;
  const owner = kind ? options.commandOwners?.[kind] : undefined;
  const commandState = useSyncExternalStore(owner?.subscribe ?? (() => () => {}), owner?.getSnapshot ?? (() => null), owner?.getSnapshot ?? (() => null));
  useEffect(() => {
    const command = commandState?.command;
    if (editing || !command || !['submitting', 'checking', 'uncertain', 'committed'].includes(commandState.phase)) return;
    if (command.action === 'CREATE') { setEditing({ entry: null, resumeCommand: command }); return; }
    if (command.action === 'EDIT' && 'code' in command.values) setEditing({ entry: { id: command.id, version: command.expectedVersion, ...command.values }, resumeCommand: command });
    else if (command.action === 'DELETE') {
      const target = data?.items.find(item => item.id === command.id);
      setEditing({ entry: target && 'code' in target && typeof target.code === 'string' && 'version' in target && typeof target.version === 'number' && 'enabled' in target && typeof target.enabled === 'boolean'
        ? { id: target.id, name: target.name, code: target.code, version: target.version, enabled: target.enabled } : null, resumeCommand: command });
    }
  }, [commandState, editing, data]);
  const label = tabs.find(([key]) => key === tab)![1];
  const read = (next: Query) => { rememberSize(next.pageSize); void query.run(next); };
  async function saved(result: CatalogueMaintenanceResult, action: string) {
    if (!kind || !options.scope.active) return false;
    readback.current.controller?.abort();
    const controller = new AbortController(), sequence = ++readback.current.sequence;
    readback.current.controller = controller;
    const signal = AbortSignal.any([options.scope.signal, controller.signal, AbortSignal.timeout(30_000)]);
    const current = () => options.scope.active && readback.current.sequence === sequence && !signal.aborted;
    try {
      if (!changedOperations.current.has(result.operationId)) { changedOperations.current.add(result.operationId); options.onChanged(kind); }
      if (action !== 'DELETE') {
        const { item } = await options.catalogue.readById({
          parameters: { kind: kind === 'COLOR' ? 'colors' : 'fits', id: result.targetId },
          signal, identity: options.scope.identity, routeInstanceId: options.scope.routeInstanceId, entityId: null,
        });
        if (!current()) return false;
        if (!item || item.version < result.version) { setNotice('已保存成功，列表刷新未完成，请重试。'); return false; }
      }
      if (!current()) return false;
      let outcome = await query.run({ ...parameters });
      if (!current()) return false;
      if (outcome.status === 'success' && outcome.data.page > Math.max(1, Math.ceil(outcome.data.total / outcome.data.pageSize))) outcome = await query.run({ ...parameters, page: Math.max(1, Math.ceil(outcome.data.total / outcome.data.pageSize)) });
      if (!current()) return false;
      if (outcome.status !== 'success') { setNotice('已保存成功，列表刷新未完成，请重试。'); return false; }
      setNotice(action === 'DELETE' ? '已删除' : '已保存'); return true;
    } catch (error) {
      if (!options.scope.active || readback.current.sequence !== sequence || controller.signal.aborted) return false;
      const failure = (error as { kind?: string }).kind;
      if (!signal.aborted && (failure === 'unauthenticated' || failure === 'forbidden')) { options.scope.dispose(); options.onAccessFailure(failure); return false; }
      setNotice('保存已提交，最新资料读取失败，请重试读取。'); return false;
    } finally {
      if (readback.current.sequence === sequence) readback.current.controller = null;
      controller.abort();
    }
  }
  const canCreate = !!capability?.allowedActions.includes('CREATE');
  const canEditRow = !!capability?.allowedActions.some(action => action === 'EDIT' || action === 'DELETE');
  return <div className="pc-editor-body pc-settings-body" {...panel}>
    <div className="pc-section-line"><div style={{ display: 'flex', alignItems: 'center', gap: 8, flex: '1 1 auto', minWidth: 0 }}><input id="pc-dict-search" type="search" placeholder={`搜索${label}名称${kind ? '或编码' : ''}`} value={search} onChange={event => { const value = event.target.value; setSearch(value); read({ search: value, page: 1, pageSize: parameters.pageSize, ...(kind ? { status } : {}) }); }} />{kind && <div id="pc-dict-status" style={{ width: 108, flex: 'none' }}><SmallSelect label="状态" value={status} items={[{ value: 'normal', label: '正常' }, { value: 'disabled', label: '已停用' }, { value: 'all', label: '全部' }]} onChange={next => { if (next === 'normal' || next === 'disabled' || next === 'all') { setStatus(next); read({ search, page: 1, pageSize: parameters.pageSize, status: next }); } }} /></div>}</div>{kind && canCreate && <button className="btn primary" disabled={!fresh} onClick={() => { if (fresh) setEditing({ entry: null }); }}>新增{label}</button>}</div>
    <table data-has-operations={kind && canEditRow ? '' : undefined}><thead><tr>{(tab === 'groups' ? ['尺码组', '包含尺码'] : tab === 'seasons' ? ['季节'] : canEditRow ? ['名称', '编码', '状态', '操作'] : ['名称', '编码', '状态']).map(text => <th key={text} className={kind && text === '操作' ? 'ui-action-cell' : undefined}>{text}</th>)}</tr></thead><tbody>{data?.items.map(item => <tr key={item.id}><td>{item.name}</td>{'sizes' in item ? <td>{item.sizes.map(size => size.name).join('、')}</td> : 'code' in item ? <><td>{item.code}</td><td>{'enabled' in item ? (item.enabled ? '正常' : '已停用') : '正常'}</td>{canEditRow && <td className="ui-action-cell"><button className="btn ghost" disabled={!fresh} onClick={() => { if (fresh) setEditing({ entry: item }); }}>编辑</button></td>}</> : null}</tr>)}</tbody></table>
    {fresh && data?.total === 0 && <div className="empty">没有匹配的数据</div>}
    {data && <Pager options={options} disabled={!fresh} page={data.page} pageSize={data.pageSize} total={data.total} change={(page, pageSize) => read({ search: parameters.search, page, pageSize, ...(kind ? { status: parameters.status ?? status } : {}) })} />}
    <ReadNotice phase={snapshot.phase} error={snapshot.error} retry={() => read({ ...parameters })} cancel={() => query.cancel()} /><div role="status" className="hint spaced">{notice}</div>
    {editing && capability && <EntryEditor options={options} capability={capability} entry={editing.entry} {...(editing.resumeCommand ? { resumeCommand: editing.resumeCommand } : {})} guard={guard} close={() => setEditing(null)} saved={saved} />}
  </div>;
}
export function mount(host: HTMLElement, options: CataloguePageOptions) { const root = createRoot(host); root.render(<Settings options={options} />); return () => root.unmount(); }

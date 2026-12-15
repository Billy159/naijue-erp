import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { Input, Tree } from '@arco-design/web-react';
import type { ProductionHostConfiguration } from '../../../production-host/configuration.ts';
import type { AuthenticationPrincipal } from '../../../authentication/contracts.ts';
import { LatestQuery, type QueryRead } from '../../../loading/latest-query.ts';
import type { ReadScope } from '../../../loading/read-scope.ts';
import { categoryPath, categoryReorderDraft, categoryTreeIndex, visibleCategoryRows } from '../../../product-categories/tree-model.ts';
import {
  createCatalogueMaintenanceHttpClient,
  type CatalogueMaintenanceAction,
  type CatalogueMaintenanceResult,
  type CategoryOrderResult,
} from '../../../product-settings/catalogue-maintenance-http-client.ts';
import { CatalogueEditorController, type CatalogueEditorDraft } from '../../../product-settings/catalogue-maintenance-state.ts';
import type {
  CatalogueMaintenanceCapability,
  CatalogueSettingsCategory,
  CatalogueSettingsEntry,
  CatalogueSettingsPage,
  CatalogueSettingsStatus,
  CatalogueSettingsTreeQuery,
} from '../../../product-settings/colors/contracts.ts';
import { createCatalogueSettingsHttpReader } from '../../../product-settings/colors/http-reader.ts';
import type {
  DictionaryBarcodeScheme,
  DictionaryBarcodeSchemeDetail,
  DictionaryListQuery,
  DictionaryPage,
  DictionarySeason,
  DictionarySizeGroup,
  ProductSettingTab,
} from '../../../product-settings/size-groups/contracts.ts';
import { createDictionaryHttpReader } from '../../../product-settings/size-groups/http-reader.ts';
import type { HttpQueryOptions } from '../../../transport/http-query.ts';
import {
  UiAlertBar,
  UiButton,
  UiCheckbox,
  UiDataTable,
  UiDescriptions,
  UiEmpty,
  UiFilterInput,
  UiModal,
  UiPagination,
  UiSelect,
  UiStatusTag,
  type UiDataColumn,
} from '../../ui/index.ts';
import { isAccessDeniedError, readProductsErrorMessage } from './adapters.ts';
import { canMaintainCatalogue } from './routes-core.ts';

const newClientRequestKey = () =>
  typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
    ? crypto.randomUUID()
    : `req-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;

export function buildCatalogueCapability(p: {
  http: HttpQueryOptions;
  principal: AuthenticationPrincipal;
  configuration: ProductionHostConfiguration;
  kind: 'CATEGORY' | 'COLOR' | 'FIT';
}): CatalogueMaintenanceCapability | undefined {
  if (!canMaintainCatalogue(p.principal, p.configuration, p.kind)) return undefined;
  const order = p.kind === 'CATEGORY' && p.configuration.routes.maintenance?.categoryOrderReady === true;
  const allowedActions: readonly CatalogueMaintenanceAction[] = order
    ? ['CREATE', 'EDIT', 'DELETE', 'REORDER', 'UNDO_REORDER']
    : ['CREATE', 'EDIT', 'DELETE'];
  const base = {
    client: createCatalogueMaintenanceHttpClient(p.http, p.kind),
    allowedActions,
    newRequestKey: newClientRequestKey,
    onRecoveryRequired: () => {},
  };
  return p.kind === 'CATEGORY'
    ? { ...base, kind: 'CATEGORY', ...(order ? { categoryOrderReady: true as const } : {}) }
    : { ...base, kind: p.kind };
}

function useCatalogueController(
  scope: ReadScope,
  capability: CatalogueMaintenanceCapability | undefined,
  onAccessFailure: (kind: 'unauthenticated' | 'forbidden') => void,
) {
  const controller = useMemo(
    () => (capability
      ? new CatalogueEditorController({
          ...capability,
          scope,
          onAccessFailure: err => {
            scope.dispose();
            onAccessFailure(err.kind === 'unauthenticated' ? 'unauthenticated' : 'forbidden');
          },
        })
      : null),
    [scope, capability, onAccessFailure],
  );
  useEffect(() => () => controller?.dispose(), [controller]);
  const state = useSyncExternalStore(
    controller?.subscribe ?? (() => () => {}),
    controller?.getSnapshot ?? (() => null),
    controller?.getSnapshot ?? (() => null),
  );
  const autoCheckedRef = useRef<string | null>(null);
  useEffect(() => {
    const key = state?.command?.requestKey ?? null;
    if (!controller || state?.phase !== 'uncertain' || !key) {
      if (state?.phase === 'idle' || state?.phase === 'committed') autoCheckedRef.current = null;
      return;
    }
    if (autoCheckedRef.current !== key) {
      autoCheckedRef.current = key;
      void controller.recover();
    }
  }, [state?.phase, state?.command?.requestKey, controller]);
  return { controller, state };
}

/* =========================================================
 * 1. 商品分类维护面板（用于独立页面 & 合拢字典弹窗）
 * ========================================================= */
interface NativeTreeNode {
  key: string;
  title: string;
  children: NativeTreeNode[];
}

export function CategoryManagerPanelV2(p: {
  scope: ReadScope;
  http: HttpQueryOptions;
  principal: AuthenticationPrincipal;
  configuration: ProductionHostConfiguration;
  initialSelectedId?: string;
  onAccessFailure: (kind: 'unauthenticated' | 'forbidden') => void;
  onChanged?: () => void;
  onDirtyChange?: (dirty: boolean) => void;
}) {
  const catalogueReader = useMemo(() => createCatalogueSettingsHttpReader(p.http), [p.http]);
  const capability = useMemo(
    () => buildCatalogueCapability({ http: p.http, principal: p.principal, configuration: p.configuration, kind: 'CATEGORY' }),
    [p.http, p.principal, p.configuration],
  );
  const query = useMemo(
    () => new LatestQuery<CatalogueSettingsTreeQuery, { readonly items: readonly CatalogueSettingsCategory[] }>({
      scope: p.scope,
      execute: read => catalogueReader.readCategories(read),
    }),
    [p.scope, catalogueReader],
  );
  const snapshot = useSyncExternalStore(query.subscribe, query.getSnapshot, query.getSnapshot);
  useEffect(() => {
    void query.run({});
    return () => query.dispose();
  }, [query]);
  useEffect(() => {
    if (snapshot.phase === 'error' && isAccessDeniedError(snapshot.error)) {
      p.scope.dispose();
      p.onAccessFailure(snapshot.error.kind === 'unauthenticated' ? 'unauthenticated' : 'forbidden');
    }
  }, [snapshot.phase, snapshot.error, p.scope, p.onAccessFailure]);

  const { controller, state } = useCatalogueController(p.scope, capability, p.onAccessFailure);
  const [selectedId, setSelectedId] = useState<string | null>(p.initialSelectedId ?? null);
  const [draft, setDraft] = useState<{ name: string; parentId: string | null; displayOrder: number; original: CatalogueSettingsCategory | null } | null>(null);
  const [search, setSearch] = useState('');
  const [expanded, setExpanded] = useState<string[]>([]);
  const [notice, setNotice] = useState<{ kind: 'success' | 'error' | 'info'; message: string } | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [deferredAction, setDeferredAction] = useState<(() => void) | null>(null);
  const [readingBack, setReadingBack] = useState(false);
  const [lastOrder, setLastOrder] = useState<CategoryOrderResult | null>(null);

  const finishingRef = useRef(false);
  const notifiedOpsRef = useRef(new Set<string>());
  const submittedReadRef = useRef<unknown>(null);

  const data = snapshot.success?.data;
  const index = useMemo(() => categoryTreeIndex(data?.items ?? []), [data]);
  const fresh = snapshot.phase === 'success';
  const busy = Boolean(state && !['idle', 'rejected'].includes(state.phase));
  const dirty = Boolean(draft && (draft.original === null || draft.name !== draft.original.name));

  useEffect(() => {
    p.onDirtyChange?.(dirty || busy);
    return () => p.onDirtyChange?.(false);
  }, [dirty, busy, p.onDirtyChange]);

  const canWrite = (action: CatalogueMaintenanceAction) =>
    p.scope.active && fresh && !busy && capability?.allowedActions.includes(action) === true;

  const setRecord = useCallback((item: CatalogueSettingsCategory | undefined) => {
    setSelectedId(item?.id ?? null);
    setDraft(item ? { name: item.name, parentId: item.parentId, displayOrder: item.displayOrder, original: item } : null);
  }, []);

  useEffect(() => {
    if (!fresh || !data || draft) return;
    const hit = data.items.find(item => item.id === selectedId) ?? index.children.get(null)?.[0];
    setRecord(hit);
  }, [fresh, data, draft, selectedId, index, setRecord]);

  const guardSwitch = (action: () => void) => {
    if (busy) return;
    if (dirty) setDeferredAction(() => action);
    else action();
  };

  const sameOrder = (saved: CategoryOrderResult) =>
    Boolean(data)
    && saved.order.members.every(member => {
      const cur = index.byId.get(member.id);
      return cur?.parentId === saved.order.parentId && cur.version === member.version && cur.displayOrder === member.displayOrder;
    })
    && (index.children.get(saved.order.parentId) ?? []).length === saved.order.members.length;

  const finishCommitted = useCallback(async () => {
    const cur = controller?.getSnapshot();
    if (!controller || cur?.phase !== 'committed' || !cur.result || !cur.command || finishingRef.current) return;
    finishingRef.current = true;
    setReadingBack(true);
    const { result, command } = cur;
    try {
      if (!notifiedOpsRef.current.has(result.operationId)) {
        notifiedOpsRef.current.add(result.operationId);
        p.onChanged?.();
      }
      setNotice({ kind: 'info', message: '已提交，正在读取最新分类目录…' });
      const outcome = await query.run({});
      if (outcome.status === 'success' && p.scope.active) {
        if ('order' in result) {
          const members = outcome.data.items.filter(item => item.parentId === result.order.parentId);
          const matches = members.length === result.order.members.length
            && result.order.members.every(m => members.some(it => it.id === m.id && it.version === m.version && it.displayOrder === m.displayOrder));
          setLastOrder(command.action === 'REORDER' && matches ? result : null);
          controller.resetAfterOrderReload();
          const item = outcome.data.items.find(x => x.id === selectedId);
          if (!dirty) setRecord(item);
          setNotice({
            kind: 'success',
            message: matches
              ? (command.action === 'REORDER' ? '同级顺序已调整，可撤销最近一次排序。' : '已撤销最近一次排序。')
              : '排序已提交，目录随后发生变化，请按当前目录继续操作。',
          });
        } else {
          const item = outcome.data.items.find(x => x.id === result.targetId);
          if (command.action === 'DELETE' ? !item : item && item.version >= result.version) {
            controller.resetAfterReload(result.targetId, item?.version ?? result.version);
            setDeleting(false);
            setRecord(item ?? outcome.data.items[0]);
            setNotice({ kind: 'success', message: command.action === 'DELETE' ? '分类已删除。' : '分类已保存。' });
          } else {
            setNotice({
              kind: 'error',
              message: command.action === 'DELETE'
                ? '删除已提交，但该分类仍出现在目录中，请重新读取目录。'
                : '保存已提交，但最新目录版本尚未确认，请重新读取目录。',
            });
          }
        }
      } else {
        setNotice({ kind: 'error', message: '操作已提交，但最新目录读取失败，请重新读取目录。' });
      }
    } finally {
      finishingRef.current = false;
      setReadingBack(false);
    }
  }, [controller, p, query, selectedId, dirty, setRecord]);

  useEffect(() => {
    if (state?.phase === 'committed') void finishCommitted();
  }, [state, finishCommitted]);

  const submitCommand = async (command: CatalogueEditorDraft) => {
    if (!controller) return;
    submittedReadRef.current = snapshot.success;
    setNotice(null);
    try {
      await controller.submit(command);
    } catch (e) {
      setNotice({ kind: 'error', message: e instanceof Error ? e.message : '请求未发送' });
    }
  };

  const startCreate = (parentId: string | null) => guardSwitch(() => {
    if (!canWrite('CREATE')) return;
    const siblings = index.children.get(parentId) ?? [];
    setDraft({
      name: '',
      parentId,
      displayOrder: siblings.reduce((max, item) => Math.max(max, item.displayOrder + 1), 0),
      original: null,
    });
  });

  const handleSave = () => {
    if (!draft) return;
    if (!draft.name.trim()) {
      setNotice({ kind: 'error', message: '分类名称必填。' });
      return;
    }
    const action = draft.original ? 'EDIT' : 'CREATE';
    if (!canWrite(action)) return;
    const values = { name: draft.name.trim(), parentId: draft.parentId, displayOrder: draft.displayOrder };
    void submitCommand(
      draft.original
        ? { action: 'EDIT', id: draft.original.id, expectedVersion: draft.original.version, values }
        : { action: 'CREATE', values },
    );
  };

  const conflictNeedsRead = state?.phase === 'rejected'
    && ['CATEGORY_ORDER_CONFLICT', 'CATEGORY_UNDO_CONFLICT', 'VERSION_CONFLICT'].includes(state.error?.code ?? '')
    && snapshot.success === submittedReadRef.current;

  const readyOrder = capability?.kind === 'CATEGORY'
    && capability.categoryOrderReady === true
    && canWrite('REORDER')
    && capability.allowedActions.includes('UNDO_REORDER')
    && state?.error?.code !== 'CATALOGUE_ORDER_NOT_READY'
    && !conflictNeedsRead;

  const treeData = useMemo(() => {
    const rows = new Map<string, NativeTreeNode>((data?.items ?? []).map(item => [item.id, { key: item.id, title: item.name, children: [] }]));
    const roots: NativeTreeNode[] = [];
    for (const [parent, children] of index.children) {
      for (const item of children) {
        const row = rows.get(item.id)!;
        if (parent === null) roots.push(row);
        else rows.get(parent)?.children.push(row);
      }
    }
    return roots;
  }, [data, index]);

  const matching = useMemo(() => {
    if (!search.trim()) return null;
    return new Set(visibleCategoryRows(index, new Set(), search).map(r => r.item.id));
  }, [index, search]);

  const visibleTree = useMemo(() => {
    if (!matching) return treeData;
    const copies = new Map<string, NativeTreeNode>();
    for (const item of data?.items ?? []) {
      if (matching.has(item.id)) copies.set(item.id, { key: item.id, title: item.name, children: [] });
    }
    const roots: NativeTreeNode[] = [];
    for (const [parent, children] of index.children) {
      for (const item of children) {
        const row = copies.get(item.id);
        if (row) {
          if (parent === null) roots.push(row);
          else copies.get(parent)?.children.push(row);
        }
      }
    }
    return roots;
  }, [data, treeData, matching, index]);

  const selectedItem = selectedId ? index.byId.get(selectedId) : undefined;

  return (
    <div className="nj-prod-panel-fill">
      <div className="nj-prod-toolbar-strip">
        <div className="nj-prod-inline-row">
          <strong style={{ fontSize: 14 }}>商品分类树</strong>
          <span className="nj-prod-hint">
            {readyOrder ? '支持同级拖拽排序与多级维护' : '选择左侧分类查看或维护资料'}
          </span>
        </div>
        <div className="nj-prod-inline-row">
          {lastOrder ? (
            <UiButton
              disabled={!readyOrder || !sameOrder(lastOrder)}
              onClick={() => guardSwitch(() => void submitCommand({
                action: 'UNDO_REORDER',
                originalOperationId: lastOrder.operationId,
                expectedSiblings: (index.children.get(lastOrder.order.parentId) ?? []).map(it => ({ id: it.id, expectedVersion: it.version })),
              }))}
            >
              撤销排序
            </UiButton>
          ) : null}
          {capability?.allowedActions.includes('CREATE') ? (
            <>
              <UiButton disabled={!canWrite('CREATE')} onClick={() => startCreate(null)}>+ 新增一级分类</UiButton>
              <UiButton
                disabled={!canWrite('CREATE') || !selectedItem || selectedItem.parentId !== null}
                onClick={() => selectedItem && startCreate(selectedItem.id)}
              >
                + 新增下级分类
              </UiButton>
            </>
          ) : null}
        </div>
      </div>

      <div className="nj-prod-cat-mgr">
        <div className="nj-prod-cat-mgr-tree">
          <div className="nj-prod-tree-search" style={{ paddingTop: 10 }}>
            <UiFilterInput aria-label="搜索分类" placeholder="搜索分类…" value={search} onChange={setSearch} />
          </div>
          <div className="nj-prod-tree-scroll" style={{ padding: '4px 10px 12px' }}>
            {snapshot.phase === 'loading' && !data ? (
              <p className="nj-prod-hint" style={{ padding: 8 }}>正在读取分类…</p>
            ) : visibleTree.length === 0 ? (
              <UiEmpty message={search ? '没有匹配的分类' : '暂无商品分类'} />
            ) : (
              <Tree
                animation={false}
                blockNode
                draggable={readyOrder && !dirty}
                selectedKeys={selectedId ? [selectedId] : []}
                expandedKeys={matching ? [...matching] : expanded}
                treeData={visibleTree}
                onSelect={keys => {
                  if (keys[0]) {
                    guardSwitch(() => {
                      setRecord(index.byId.get(String(keys[0])));
                      setSearch('');
                    });
                  }
                }}
                onExpand={keys => setExpanded(keys.map(String))}
                allowDrop={({ dragNode, dropNode, dropPosition }) =>
                  Boolean(
                    readyOrder
                    && !dirty
                    && dropPosition !== 0
                    && index.byId.get(String(dragNode?.key))?.parentId === index.byId.get(String(dropNode?.key))?.parentId,
                  )
                }
                onDrop={({ dragNode, dropNode, dropPosition }) => {
                  if (!readyOrder || dirty || !dragNode || !dropNode || dropPosition === 0) return;
                  const next = categoryReorderDraft(index, String(dragNode.key), String(dropNode.key), dropPosition < 0 ? 'before' : 'after');
                  if (next) void submitCommand(next);
                }}
              />
            )}
          </div>
        </div>

        <div className="nj-prod-cat-mgr-detail">
          {snapshot.phase === 'error' ? (
            <UiAlertBar tone="danger" label="读取失败" actions={<UiButton type="text" onClick={() => void query.run({})}>重试</UiButton>}>
              {readProductsErrorMessage(snapshot.error, '分类目录读取失败')}
            </UiAlertBar>
          ) : null}

          {notice ? (
            <UiAlertBar
              tone={notice.kind === 'error' ? 'danger' : notice.kind === 'success' ? 'success' : 'info'}
              label={notice.kind === 'error' ? '提示' : '状态'}
              actions={state?.phase === 'committed' && !deleting ? <UiButton type="text" loading={readingBack} onClick={() => void finishCommitted()}>重新读取目录</UiButton> : undefined}
            >
              {notice.message}
            </UiAlertBar>
          ) : null}

          {state?.phase === 'rejected' && state.error ? (
            <UiAlertBar
              tone="danger"
              label="保存失败"
              actions={<UiButton type="text" onClick={() => guardSwitch(() => { setDraft(null); void query.run({}); })}>读取最新目录</UiButton>}
            >
              {state.error.message}
            </UiAlertBar>
          ) : null}

          {state?.phase === 'uncertain' || state?.phase === 'checking' ? (
            <UiAlertBar
              tone="warning"
              label="网络较慢"
              actions={
                <>
                  <UiButton type="text" disabled={state.phase === 'checking'} onClick={() => void controller?.recover()}>重新核对</UiButton>
                  <UiButton type="text" disabled={state.phase === 'checking'} onClick={() => void controller?.retryOriginal()}>重新提交</UiButton>
                </>
              }
            >
              {state.phase === 'checking' ? '正在自动确认保存结果…' : '网络响应较慢，已填内容已保留。'}
            </UiAlertBar>
          ) : null}

          {draft ? (
            <form
              onSubmit={e => { e.preventDefault(); handleSave(); }}
              style={{ display: 'flex', flexDirection: 'column', gap: 14, maxWidth: 520 }}
            >
              <div className="nj-prod-sec-head">
                <h4 className="nj-prod-sec-title">{draft.original ? '分类资料' : '新增分类'}</h4>
                {capability ? (
                  <div className="nj-prod-inline-row">
                    <UiButton disabled={busy || !dirty} onClick={() => setRecord(selectedItem)}>取消</UiButton>
                    <UiButton
                      type="primary"
                      htmlType="submit"
                      loading={busy}
                      disabled={!canWrite(draft.original ? 'EDIT' : 'CREATE')}
                    >
                      保存
                    </UiButton>
                  </div>
                ) : null}
              </div>

              <div className="nj-prod-form-grid">
                <div className="nj-prod-field nj-prod-span-2">
                  <span className="nj-prod-label">分类路径</span>
                  <span className="nj-prod-ro-val">
                    {draft.parentId === null
                      ? '一级分类'
                      : categoryPath(index, draft.original?.id ?? draft.parentId).map(x => x.name).join(' / ')}
                  </span>
                </div>
                <div className="nj-prod-field nj-prod-span-2">
                  <span className="nj-prod-label"><span>分类名称<i className="nj-prod-req">*</i></span></span>
                  <Input
                    className="nj-prod-input"
                    value={draft.name}
                    maxLength={40}
                    placeholder="请输入分类名称"
                    disabled={!canWrite(draft.original ? 'EDIT' : 'CREATE')}
                    onChange={v => setDraft(old => (old ? { ...old, name: v } : old))}
                  />
                </div>
                <div className="nj-prod-field">
                  <span className="nj-prod-label">关联商品数</span>
                  <span className="nj-prod-ro-val nj-tabular">
                    {draft.original?.productCount === null ? '—' : `${draft.original?.productCount ?? 0} 款`}
                  </span>
                </div>
                <div className="nj-prod-field">
                  <span className="nj-prod-label">下级分类数</span>
                  <span className="nj-prod-ro-val nj-tabular">{draft.original?.childCount ?? 0} 个</span>
                </div>
              </div>

              {draft.original && capability?.allowedActions.includes('DELETE') ? (
                <div style={{ paddingTop: 10, borderTop: '1px solid var(--nj-color-border-row)' }}>
                  <UiButton
                    status="danger"
                    disabled={!canWrite('DELETE')}
                    onClick={() => setDeleting(true)}
                  >
                    删除分类
                  </UiButton>
                </div>
              ) : null}
            </form>
          ) : (
            <UiEmpty message="从左侧选择一个分类查看资料，或点击上方新增一级分类。" />
          )}
        </div>
      </div>

      <UiModal
        visible={deleting}
        title="删除分类？"
        width={420}
        onCancel={() => { if (!busy) setDeleting(false); }}
        footer={
          <>
            <UiButton disabled={busy} onClick={() => setDeleting(false)}>取消</UiButton>
            {state?.phase === 'committed' ? (
              <UiButton type="primary" loading={readingBack} onClick={() => void finishCommitted()}>
                重新读取目录
              </UiButton>
            ) : (
              <UiButton
                type="primary"
                status="danger"
                loading={busy}
                onClick={() => {
                  if (draft?.original && canWrite('DELETE')) {
                    void submitCommand({ action: 'DELETE', id: draft.original.id, expectedVersion: draft.original.version });
                  }
                }}
              >
                确定删除
              </UiButton>
            )}
          </>
        }
      >
        <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
          <p style={{ margin: 0 }}>分类里还有商品或下级分类时，系统会阻止删除。确定要删除「{draft?.original?.name}」吗？</p>
          {state?.phase === 'rejected' && state.error ? (
            <p className="nj-prod-err-text" role="alert">{state.error.message}</p>
          ) : null}
          {state?.phase === 'committed' && notice ? (
            <p className="nj-prod-err-text" role="alert">{notice.message}</p>
          ) : null}
          {state?.phase === 'uncertain' || state?.phase === 'checking' ? (
            <UiAlertBar
              tone="warning"
              label="网络较慢"
              actions={
                <>
                  <UiButton type="text" disabled={state.phase === 'checking'} onClick={() => void controller?.recover()}>重新核对</UiButton>
                  <UiButton type="text" disabled={state.phase === 'checking'} onClick={() => void controller?.retryOriginal()}>重新提交</UiButton>
                </>
              }
            >
              {state.phase === 'checking' ? '正在自动确认删除结果…' : '网络响应较慢，请核对删除是否生效。'}
            </UiAlertBar>
          ) : null}
        </div>
      </UiModal>

      <UiModal
        visible={deferredAction !== null}
        title="要放弃未保存的分类修改吗？"
        width={420}
        onCancel={() => setDeferredAction(null)}
        footer={
          <>
            <UiButton onClick={() => setDeferredAction(null)}>继续编辑</UiButton>
            <UiButton
              type="primary"
              status="danger"
              onClick={() => {
                const run = deferredAction;
                setDeferredAction(null);
                run?.();
              }}
            >
              放弃修改
            </UiButton>
          </>
        }
      >
        <p style={{ margin: 0 }}>刚才改的分类内容还没保存，切换后会丢失。</p>
      </UiModal>
    </div>
  );
}

/* =========================================================
 * 2. 商品设置字典维护面板（颜色 / 尺码组 / 版型 / 季节）
 * ========================================================= */
type DictQuery = { search: string; page: number; pageSize: 20 | 50 | 100; status?: CatalogueSettingsStatus };
type DictRow = CatalogueSettingsEntry | DictionarySeason | DictionarySizeGroup;
type DictPage = CatalogueSettingsPage<CatalogueSettingsEntry> | DictionaryPage<DictionarySeason> | DictionaryPage<DictionarySizeGroup>;

export function DictionaryManagerPanelV2(p: {
  scope: ReadScope;
  http: HttpQueryOptions;
  principal: AuthenticationPrincipal;
  configuration: ProductionHostConfiguration;
  tab: ProductSettingTab;
  onAccessFailure: (kind: 'unauthenticated' | 'forbidden') => void;
  onChanged?: (kind: 'COLOR' | 'FIT') => void;
  onDirtyChange?: (dirty: boolean) => void;
}) {
  const catalogueReader = useMemo(() => createCatalogueSettingsHttpReader(p.http), [p.http]);
  const dictReader = useMemo(() => createDictionaryHttpReader(p.http), [p.http]);
  const kind = p.tab === 'colors' ? 'COLOR' : p.tab === 'fits' ? 'FIT' : null;
  const capability = useMemo(
    () => (kind ? buildCatalogueCapability({ http: p.http, principal: p.principal, configuration: p.configuration, kind }) : undefined),
    [p.http, p.principal, p.configuration, kind],
  );

  const execute = useCallback(
    (read: QueryRead<DictQuery>): Promise<DictPage> => {
      if (p.tab === 'colors') return catalogueReader.readColors(read);
      if (p.tab === 'fits') return catalogueReader.readFits(read);
      if (p.tab === 'groups') {
        return dictReader.readSizeGroups({
          ...read,
          parameters: { search: read.parameters.search, page: read.parameters.page, pageSize: read.parameters.pageSize },
        });
      }
      return dictReader.readSeasons({
        ...read,
        parameters: { search: read.parameters.search, page: read.parameters.page, pageSize: read.parameters.pageSize },
      });
    },
    [p.tab, catalogueReader, dictReader],
  );

  const query = useMemo(() => new LatestQuery<DictQuery, DictPage>({ scope: p.scope, execute }), [p.scope, execute]);
  const snapshot = useSyncExternalStore(query.subscribe, query.getSnapshot, query.getSnapshot);

  const [search, setSearch] = useState('');
  const [status, setStatus] = useState<CatalogueSettingsStatus>('normal');
  const [pageSize, setPageSize] = useState<20 | 50 | 100>(20);
  const [editing, setEditing] = useState<{ entry: CatalogueSettingsEntry | null } | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  useEffect(() => {
    setSearch('');
    setStatus('normal');
    setNotice(null);
    setEditing(null);
    void query.run({ search: '', page: 1, pageSize, ...(kind ? { status: 'normal' } : {}) });
    return () => query.dispose();
  }, [query, kind, pageSize]);

  useEffect(() => {
    if (snapshot.phase === 'error' && isAccessDeniedError(snapshot.error)) {
      p.scope.dispose();
      p.onAccessFailure(snapshot.error.kind === 'unauthenticated' ? 'unauthenticated' : 'forbidden');
    }
  }, [snapshot.phase, snapshot.error, p.scope, p.onAccessFailure]);

  const tabLabel = p.tab === 'colors' ? '颜色' : p.tab === 'fits' ? '版型' : p.tab === 'groups' ? '尺码组' : '季节';
  const data = snapshot.success?.data;
  const fresh = snapshot.phase === 'success';
  const curParams = snapshot.request?.parameters ?? { search, page: 1, pageSize, ...(kind ? { status } : {}) };
  const canCreate = Boolean(capability?.allowedActions.includes('CREATE'));
  const canEditRow = Boolean(capability?.allowedActions.some(a => a === 'EDIT' || a === 'DELETE'));

  const runRead = (next: DictQuery) => {
    setPageSize(next.pageSize);
    void query.run(next);
  };

  const handleSaved = async (result: CatalogueMaintenanceResult, action: string): Promise<boolean | string> => {
    if (!kind || !p.scope.active) return false;
    p.onChanged?.(kind);
    if (action !== 'DELETE') {
      try {
        const { item } = await catalogueReader.readById({
          parameters: { kind: kind === 'COLOR' ? 'colors' : 'fits', id: result.targetId },
          signal: p.scope.signal,
          identity: p.scope.identity,
          routeInstanceId: p.scope.routeInstanceId,
          entityId: null,
        });
        if (!item || item.version < result.version) return '保存已提交，最新资料版本尚未读回，请重试。';
      } catch (e) {
        if (isAccessDeniedError(e)) {
          p.scope.dispose();
          p.onAccessFailure(e.kind === 'unauthenticated' ? 'unauthenticated' : 'forbidden');
          return false;
        }
        return '保存已提交，最新资料读取失败，请重试。';
      }
    }
    const outcome = await query.run({ ...curParams });
    if (outcome.status !== 'success') return '保存已提交，但列表刷新失败，请重试。';
    setNotice(action === 'DELETE' ? `${tabLabel}已删除。` : `${tabLabel}已保存。`);
    return true;
  };

  const columns = useMemo<UiDataColumn<DictRow>[]>(() => {
    if (p.tab === 'groups') {
      return [
        {
          key: 'name',
          header: '尺码组',
          render: item => <span style={{ fontWeight: 500 }}>{item.name}</span>,
        },
        {
          key: 'sizes',
          header: '包含尺码',
          render: item => ('sizes' in item ? item.sizes.map(s => s.name).join(' / ') : '—'),
        },
      ];
    }
    if (p.tab === 'seasons') {
      return [
        {
          key: 'name',
          header: '季节名称',
          render: item => <span style={{ fontWeight: 500 }}>{item.name}</span>,
        },
      ];
    }
    const base: UiDataColumn<DictRow>[] = [
      {
        key: 'name',
        header: `${tabLabel}名称`,
        render: item => <span style={{ fontWeight: 500 }}>{item.name}</span>,
      },
      {
        key: 'code',
        header: '编码',
        render: item => <span className="nj-prod-mono">{'code' in item ? item.code : '—'}</span>,
      },
      {
        key: 'status',
        header: '状态',
        render: item => ('enabled' in item
          ? <UiStatusTag tone={item.enabled ? 'success' : 'neutral'} label={item.enabled ? '正常' : '已停用'} />
          : '—'),
      },
    ];
    if (canEditRow) {
      base.push({
        key: 'actions',
        header: '操作',
        headerClassName: 'nj-align-right',
        className: 'nj-align-right',
        render: item => ('code' in item ? (
          <UiButton type="text" disabled={!fresh} onClick={() => setEditing({ entry: item })}>
            编辑
          </UiButton>
        ) : null),
      });
    }
    return base;
  }, [p.tab, tabLabel, canEditRow, fresh]);

  return (
    <div className="nj-prod-panel-fill">
      <div className="nj-prod-toolbar-strip">
        <div className="nj-prod-inline-row" style={{ flex: '1 1 260px' }}>
          <div style={{ width: 220 }}>
            <UiFilterInput
              aria-label={`搜索${tabLabel}`}
              placeholder={`搜索${tabLabel}名称${kind ? '或编码' : ''}…`}
              value={search}
              onChange={v => {
                setSearch(v);
                runRead({ search: v, page: 1, pageSize, ...(kind ? { status } : {}) });
              }}
            />
          </div>
          {kind ? (
            <div style={{ width: 120 }}>
              <UiSelect
                ariaLabel="状态筛选"
                showSearch={false}
                value={status}
                choices={[
                  { value: 'normal', label: '正常' },
                  { value: 'disabled', label: '已停用' },
                  { value: 'all', label: '全部状态' },
                ]}
                onChange={v => {
                  if (v === 'normal' || v === 'disabled' || v === 'all') {
                    setStatus(v);
                    runRead({ search, page: 1, pageSize, status: v });
                  }
                }}
              />
            </div>
          ) : (
            <span className="nj-prod-hint">{tabLabel}为基础只读字典，用于商品建档与条码规则对照。</span>
          )}
        </div>
        {kind && canCreate ? (
          <UiButton type="primary" disabled={!fresh} onClick={() => setEditing({ entry: null })}>
            + 新增{tabLabel}
          </UiButton>
        ) : null}
      </div>

      {notice || snapshot.phase === 'error' ? (
        <div className="nj-prod-drawer-alerts" style={{ paddingBottom: 8 }}>
          {notice ? <UiAlertBar tone="success" label="操作完成">{notice}</UiAlertBar> : null}
          {snapshot.phase === 'error' ? (
            <UiAlertBar tone="danger" label="读取失败" actions={<UiButton type="text" onClick={() => runRead(curParams)}>重试</UiButton>}>
              {readProductsErrorMessage(snapshot.error, `${tabLabel}读取失败`)}
            </UiAlertBar>
          ) : null}
        </div>
      ) : null}

      <UiDataTable<DictRow>
        ariaLabel={`${tabLabel}列表`}
        columns={columns}
        rows={(data?.items ?? []) as readonly DictRow[]}
        rowKey={row => row.id}
        loading={snapshot.phase === 'loading' && !data}
        empty={<UiEmpty message={`暂无匹配的${tabLabel}`} />}
      />

      {data ? (
        <UiPagination
          total={data.total}
          current={data.page}
          pageSize={data.pageSize}
          pageSizes={[20, 50, 100]}
          unit="条"
          onPageChange={nextPage => runRead({ ...curParams, page: nextPage })}
          onPageSizeChange={nextSize => {
            if (nextSize === 20 || nextSize === 50 || nextSize === 100) {
              runRead({ ...curParams, page: 1, pageSize: nextSize });
            }
          }}
        />
      ) : null}

      {editing && capability ? (
        <DictionaryEntryModalV2
          scope={p.scope}
          capability={capability}
          entry={editing.entry}
          onAccessFailure={p.onAccessFailure}
          onSaved={handleSaved}
          onDirtyChange={p.onDirtyChange}
          onClose={() => setEditing(null)}
        />
      ) : null}
    </div>
  );
}

export function DictionaryEntryModalV2(p: {
  scope: ReadScope;
  capability: CatalogueMaintenanceCapability;
  entry: CatalogueSettingsEntry | null;
  onAccessFailure: (kind: 'unauthenticated' | 'forbidden') => void;
  onSaved: (result: CatalogueMaintenanceResult, action: string, code: string) => Promise<boolean | string>;
  onDirtyChange?: ((dirty: boolean) => void) | undefined;
  onClose: () => void;
}) {
  const [name, setName] = useState(p.entry?.name ?? '');
  const [code, setCode] = useState(p.entry?.code ?? '');
  const [enabled, setEnabled] = useState(p.entry?.enabled ?? true);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [discardConfirm, setDiscardConfirm] = useState(false);
  const [error, setError] = useState('');
  const { controller, state } = useCatalogueController(p.scope, p.capability, p.onAccessFailure);
  const finishingRef = useRef(false);

  const label = p.capability.kind === 'COLOR' ? '颜色' : '版型';
  const busy = Boolean(state && !['idle', 'rejected'].includes(state.phase));
  const dirty = name !== (p.entry?.name ?? '') || code !== (p.entry?.code ?? '') || (Boolean(p.entry) && enabled !== p.entry!.enabled);

  useEffect(() => {
    p.onDirtyChange?.(dirty || busy);
    return () => p.onDirtyChange?.(false);
  }, [dirty, busy, p.onDirtyChange]);

  const finish = useCallback(async () => {
    if (!state?.result || !state.command || finishingRef.current) return;
    finishingRef.current = true;
    setError('');
    try {
      const ok = await p.onSaved(state.result, state.command.action, code.trim());
      if (!p.scope.active) return;
      if (typeof ok === 'string') { setError(ok); return; }
      if (ok) {
        if (controller?.getSnapshot().phase === 'committed') {
          controller.resetAfterReload(state.result.targetId, state.result.version);
        }
        p.onClose();
      }
    } catch {
      if (p.scope.active) setError('保存已提交，最新资料读取失败，请重试。');
    } finally {
      finishingRef.current = false;
    }
  }, [state, p, code, controller]);

  useEffect(() => {
    if (state?.phase === 'committed') void finish();
  }, [state, finish]);

  const handleSubmit = async (deleting = false) => {
    if (!controller || busy) return;
    if (!deleting && (!name.trim() || !code.trim())) {
      setError(`请填写${label}名称和代码。`);
      return;
    }
    if (!deleting && p.capability.kind === 'FIT' && (!p.entry || code.trim() !== p.entry.code) && !/^[356789]$/.test(code.trim())) {
      setError('版型代码请填写 3、5、6、7、8 或 9。');
      return;
    }
    const action = deleting ? 'DELETE' : p.entry ? 'EDIT' : 'CREATE';
    if (!p.capability.allowedActions.includes(action)) return;
    const draft: CatalogueEditorDraft = deleting && p.entry
      ? { action: 'DELETE', id: p.entry.id, expectedVersion: p.entry.version }
      : p.entry
        ? { action: 'EDIT', id: p.entry.id, expectedVersion: p.entry.version, values: { name: name.trim(), code: code.trim(), enabled } }
        : { action: 'CREATE', values: { name: name.trim(), code: code.trim(), enabled: true } };
    setError('');
    try {
      await controller.submit(draft);
    } catch (e) {
      setError(e instanceof Error ? e.message : '请求未发送');
    }
  };

  const requestClose = () => {
    if (busy) return;
    if (dirty) setDiscardConfirm(true);
    else p.onClose();
  };

  return (
    <>
      <UiModal
        visible
        title={confirmDelete ? `删除${label}？` : `${p.entry ? '编辑' : '新增'}${label}`}
        width={440}
        onCancel={requestClose}
        footer={
          <div style={{ display: 'flex', alignItems: 'center', width: '100%', gap: 8 }}>
            {!confirmDelete && p.entry && p.capability.allowedActions.includes('DELETE') ? (
              <UiButton type="text" status="danger" disabled={busy} style={{ marginRight: 'auto' }} onClick={() => setConfirmDelete(true)}>
                删除
              </UiButton>
            ) : null}
            <UiButton disabled={busy} onClick={() => (confirmDelete && p.entry ? setConfirmDelete(false) : requestClose())}>取消</UiButton>
            <UiButton
              type="primary"
              status={confirmDelete ? 'danger' : 'default'}
              loading={busy}
              onClick={() => void handleSubmit(confirmDelete)}
            >
              {confirmDelete ? '确认删除' : '保存'}
            </UiButton>
          </div>
        }
      >
        <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
          {confirmDelete ? (
            <p style={{ margin: 0 }}>还在商品中使用的{label}无法删除；如暂时不用，建议改为「已停用」。</p>
          ) : (
            <>
              <div className="nj-prod-field">
                <span className="nj-prod-label"><span>{label}名称<i className="nj-prod-req">*</i></span></span>
                <Input
                  className="nj-prod-input"
                  value={name}
                  maxLength={40}
                  placeholder={`请输入${label}名称`}
                  disabled={busy}
                  onChange={v => { setName(v); setError(''); }}
                />
              </div>
              <div className="nj-prod-field">
                <span className="nj-prod-label"><span>{label}代码<i className="nj-prod-req">*</i></span></span>
                <Input
                  className="nj-prod-input"
                  value={code}
                  maxLength={12}
                  placeholder={p.capability.kind === 'FIT' ? '请填写 3、5、6、7、8 或 9' : `请输入${label}代码`}
                  disabled={busy}
                  onChange={v => { setCode(v); setError(''); }}
                />
              </div>
              {p.entry ? (
                <div className="nj-prod-field">
                  <span className="nj-prod-label">使用状态</span>
                  <UiCheckbox checked={enabled} disabled={busy} onChange={setEnabled}>
                    {enabled ? '正常（可在商品中使用）' : '已停用（新商品不可再选）'}
                  </UiCheckbox>
                </div>
              ) : null}
            </>
          )}
          {error || state?.error?.message ? <p className="nj-prod-err-text" role="alert">{error || state?.error?.message}</p> : null}
          {state?.phase === 'uncertain' || state?.phase === 'checking' ? (
            <UiAlertBar
              tone="warning"
              label="网络较慢"
              actions={
                <>
                  <UiButton type="text" disabled={state.phase === 'checking'} onClick={() => void controller?.recover()}>重新核对</UiButton>
                  <UiButton type="text" disabled={state.phase === 'checking'} onClick={() => void controller?.retryOriginal()}>重新提交</UiButton>
                </>
              }
            >
              {state.phase === 'checking' ? '正在自动确认保存结果…' : '网络响应较慢，请核对保存结果。'}
            </UiAlertBar>
          ) : null}
        </div>
      </UiModal>

      <UiModal
        visible={discardConfirm}
        title="要放弃未保存修改吗？"
        width={400}
        onCancel={() => setDiscardConfirm(false)}
        footer={
          <>
            <UiButton onClick={() => setDiscardConfirm(false)}>继续编辑</UiButton>
            <UiButton type="primary" status="danger" onClick={() => { setDiscardConfirm(false); p.onClose(); }}>放弃修改</UiButton>
          </>
        }
      >
        <p style={{ margin: 0 }}>刚才改的{label}信息还没保存，关闭后会丢失。</p>
      </UiModal>
    </>
  );
}

/* =========================================================
 * 3. 条码方案列表面板 & 详情查看弹窗
 * ========================================================= */
const HISTORICAL_CAPTION = (color: number, size: number) => ({
  rule: `识别码1＋存货默认条码原值＋颜色${color}＋尺码${size}`,
  length: '随默认条码长度',
  applicability: '历史商品使用',
});

const KNOWN_SCHEME_CAPTIONS: ReadonlyMap<string, { name: string; rule: string; length: string; applicability: string; status?: string }> = new Map([
  ['0e70e45e-1a51-4d44-afe8-0002cf3fb7ef', { name: '2026 条码方案', rule: '识别码1＋版型1＋系统货号7＋颜色3＋尺码3', length: '15 位', applicability: '西服、西裤及其子分类默认' }],
  ['9c584ada-9d42-4159-9e51-208577657021', { name: '2023年条码方案', rule: '前缀9＋系统货号原值＋颜色码＋尺码码', length: '按原编码长度', status: '当前可用', applicability: '其他分类默认' }],
  ['48c4fe44-7521-44c1-a0e3-c547a1691028', { name: '2021年版型条码方案', ...HISTORICAL_CAPTION(3, 2) }],
  ['bc7ff32c-1025-4c30-8950-0b33a492c538', { name: '2021年条码方案', ...HISTORICAL_CAPTION(3, 2) }],
  ['82656465-2758-4be8-a965-412a971e9c4b', { name: '2020年新方案', ...HISTORICAL_CAPTION(1, 2) }],
  ['c0b009e7-6f61-447a-b87e-ceea62711ec9', { name: '2018年货品', ...HISTORICAL_CAPTION(1, 2) }],
]);

export function BarcodeSchemeDetailModalV2(p: {
  scope: ReadScope;
  http: HttpQueryOptions;
  schemeId: string | null;
  onAccessFailure: (kind: 'unauthenticated' | 'forbidden') => void;
  onClose: () => void;
}) {
  const dictReader = useMemo(() => createDictionaryHttpReader(p.http, { schemeSegments: true }), [p.http]);
  const [scheme, setScheme] = useState<DictionaryBarcodeSchemeDetail | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    if (!p.schemeId || !p.scope.active) return;
    setLoading(true);
    setError(null);
    const query = new LatestQuery<{ readonly schemeId: string }, DictionaryBarcodeSchemeDetail | null>({ scope: p.scope, execute: read => dictReader.readBarcodeScheme(read) });
    try {
      const outcome = await query.run({ schemeId: p.schemeId });
      if (!p.scope.active) return;
      if (outcome.status === 'success') setScheme(outcome.data);
      else if (outcome.status === 'error') {
        if (isAccessDeniedError(outcome.error)) {
          p.scope.dispose();
          p.onAccessFailure(outcome.error.kind === 'unauthenticated' ? 'unauthenticated' : 'forbidden');
        } else {
          setError(readProductsErrorMessage(outcome.error, '条码方案读取失败'));
        }
      }
    } finally {
      query.dispose();
      setLoading(false);
    }
  }, [p.schemeId, p.scope, dictReader, p.onAccessFailure]);

  useEffect(() => {
    if (p.schemeId) void load();
    else setScheme(null);
  }, [p.schemeId, load]);

  return (
    <UiModal
      visible={p.schemeId !== null}
      title="查看条码方案"
      width={520}
      onCancel={p.onClose}
      footer={<UiButton onClick={p.onClose}>关闭</UiButton>}
    >
      {loading ? <p className="nj-prod-hint">正在读取条码方案…</p> : null}
      {error ? (
        <UiAlertBar tone="danger" label="读取失败" actions={<UiButton type="text" onClick={() => void load()}>重试</UiButton>}>
          {error}
        </UiAlertBar>
      ) : null}
      {!loading && !error && scheme ? (
        <UiDescriptions
          column={1}
          data={[
            { label: '方案名称', value: scheme.name },
            { label: '条码类型', value: scheme.barcodeType },
            { label: '原方案说明', value: scheme.ruleDescription },
            {
              label: '新增生成结构',
              value: scheme.generationRule?.basis === 'CURRENT_GENERATION'
                ? (
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 3 }}>
                    {scheme.generationRule.segments.map(seg => (
                      <span key={seg.key}>
                        {seg.key === 'prefix'
                          ? `固定前缀 ${seg.literal}`
                          : `${({ fit: '实际SKU版型码', product: '手填系统货号', color: '颜色码', size: '尺码码' } as const)[seg.key]}（按原编码拼接，不补位）`}
                      </span>
                    ))}
                  </div>
                )
                : '结构未提供；保留原说明，不按当前规则推断或重建历史条码。',
            },
            { label: '原标注长度', value: scheme.codeLength === null ? '未知' : `${scheme.codeLength} 位（非生成限制）` },
          ]}
        />
      ) : null}
      {!loading && !error && !scheme ? <UiEmpty message="未找到该条码方案。" /> : null}
    </UiModal>
  );
}

export function BarcodeSchemesPanelV2(p: {
  scope: ReadScope;
  http: HttpQueryOptions;
  initialSchemeId?: string;
  onAccessFailure: (kind: 'unauthenticated' | 'forbidden') => void;
}) {
  const dictReader = useMemo(() => createDictionaryHttpReader(p.http), [p.http]);
  const query = useMemo(
    () => new LatestQuery<DictionaryListQuery, DictionaryPage<DictionaryBarcodeScheme>>({
      scope: p.scope,
      execute: read => dictReader.readBarcodeSchemes(read),
    }),
    [p.scope, dictReader],
  );
  const snapshot = useSyncExternalStore(query.subscribe, query.getSnapshot, query.getSnapshot);
  const [selectedId, setSelectedId] = useState<string | null>(p.initialSchemeId ?? null);

  useEffect(() => {
    void query.run({ search: '', page: 1, pageSize: 20 });
    return () => query.dispose();
  }, [query]);

  useEffect(() => {
    if (snapshot.phase === 'error' && isAccessDeniedError(snapshot.error)) {
      p.scope.dispose();
      p.onAccessFailure(snapshot.error.kind === 'unauthenticated' ? 'unauthenticated' : 'forbidden');
    }
  }, [snapshot.phase, snapshot.error, p.scope, p.onAccessFailure]);

  const data = snapshot.success?.data;
  const nativeRows = data?.items ?? [];
  const nativeById = new Map(nativeRows.map(s => [s.id, s]));
  const isCompleteKnown = data?.page === 1
    && data.total === KNOWN_SCHEME_CAPTIONS.size
    && nativeRows.length === KNOWN_SCHEME_CAPTIONS.size
    && [...KNOWN_SCHEME_CAPTIONS.keys()].every(id => nativeById.has(id));
  const rows = isCompleteKnown ? [...KNOWN_SCHEME_CAPTIONS.keys()].map(id => nativeById.get(id)!) : nativeRows;

  const columns = useMemo<UiDataColumn<DictionaryBarcodeScheme>[]>(() => [
    {
      key: 'name',
      header: '方案名称',
      render: scheme => <span style={{ fontWeight: 500 }}>{KNOWN_SCHEME_CAPTIONS.get(scheme.id)?.name ?? scheme.name}</span>,
    },
    {
      key: 'barcodeType',
      header: '条码类型',
      render: scheme => (KNOWN_SCHEME_CAPTIONS.has(scheme.id) ? 'Code128' : scheme.barcodeType),
    },
    {
      key: 'rule',
      header: '编码规则',
      render: scheme => KNOWN_SCHEME_CAPTIONS.get(scheme.id)?.rule ?? scheme.ruleDescription,
    },
    {
      key: 'length',
      header: '总长度',
      render: scheme => KNOWN_SCHEME_CAPTIONS.get(scheme.id)?.length ?? (scheme.codeLength === null ? '未知' : `${scheme.codeLength} 位`),
    },
    {
      key: 'status',
      header: '状态',
      render: scheme => {
        const cap = KNOWN_SCHEME_CAPTIONS.get(scheme.id);
        const isCurrent = scheme.status === 'CURRENT';
        return <UiStatusTag tone={isCurrent ? 'success' : 'neutral'} label={cap?.status ?? (isCurrent ? '当前' : '历史')} />;
      },
    },
    {
      key: 'applicability',
      header: '适用范围',
      render: scheme => KNOWN_SCHEME_CAPTIONS.get(scheme.id)?.applicability ?? scheme.applicability ?? '未知',
    },
    {
      key: 'actions',
      header: '操作',
      headerClassName: 'nj-align-right',
      className: 'nj-align-right',
      render: scheme => <UiButton type="text" onClick={() => setSelectedId(scheme.id)}>查看</UiButton>,
    },
  ], []);

  return (
    <div className="nj-prod-panel-fill">
      {snapshot.phase === 'error' ? (
        <div className="nj-prod-drawer-alerts" style={{ paddingBottom: 8 }}>
          <UiAlertBar tone="danger" label="读取失败" actions={<UiButton type="text" onClick={() => void query.run({ search: '', page: 1, pageSize: 20 })}>重试</UiButton>}>
            {readProductsErrorMessage(snapshot.error, '条码方案读取失败')}
          </UiAlertBar>
        </div>
      ) : null}

      <UiDataTable<DictionaryBarcodeScheme>
        ariaLabel="条码方案列表"
        columns={columns}
        rows={rows}
        rowKey={row => row.id}
        loading={snapshot.phase === 'loading' && !data}
        empty={<UiEmpty message="暂无条码方案" />}
      />

      <div className="nj-prod-scheme-foot-note">
        <UiAlertBar tone="info" label="规则说明">
          历史商品使用已确认的条码记录，商品段采用 T+ 存货默认条码完整原值。历史数据已定稿，不自动重新生成条码。新增商品：西服、西裤及其子分类默认使用 2026 方案，其他分类默认使用 2023 方案；手动选择方案时，以所选方案为准。
        </UiAlertBar>
      </div>

      {data && !isCompleteKnown ? (
        <UiPagination
          total={data.total}
          current={data.page}
          pageSize={data.pageSize}
          pageSizes={[20, 50, 100]}
          unit="条"
          onPageChange={page => void query.run({ search: '', page, pageSize: data.pageSize })}
          onPageSizeChange={size => {
            if (size === 20 || size === 50 || size === 100) void query.run({ search: '', page: 1, pageSize: size });
          }}
        />
      ) : null}

      <BarcodeSchemeDetailModalV2
        scope={p.scope}
        http={p.http}
        schemeId={selectedId}
        onAccessFailure={p.onAccessFailure}
        onClose={() => setSelectedId(null)}
      />
    </div>
  );
}

/* =========================================================
 * 4. 合拢字典弹窗（纯两栏扁平字典：颜色 / 尺码组 / 版型 / 季节 / 条码方案）
 * ========================================================= */
export type DictModalTabKey = 'colors' | 'groups' | 'fits' | 'seasons' | 'schemes';

const DICT_MODAL_NAV: readonly { readonly key: DictModalTabKey; readonly label: string }[] = [
  { key: 'colors', label: '颜色' },
  { key: 'groups', label: '尺码组' },
  { key: 'fits', label: '版型' },
  { key: 'seasons', label: '季节' },
  { key: 'schemes', label: '条码方案' },
];

export function ProductDictModalV2(p: {
  visible: boolean;
  initialTab: DictModalTabKey;
  scope: ReadScope;
  http: HttpQueryOptions;
  principal: AuthenticationPrincipal;
  configuration: ProductionHostConfiguration;
  onAccessFailure: (kind: 'unauthenticated' | 'forbidden') => void;
  onCatalogueChanged: () => void;
  onClose: () => void;
}) {
  const [tab, setTab] = useState<DictModalTabKey>(p.initialTab);
  const [childDirty, setChildDirty] = useState(false);
  const [pendingSwitch, setPendingSwitch] = useState<(() => void) | null>(null);

  useEffect(() => {
    if (p.visible) {
      setTab(p.initialTab);
      setChildDirty(false);
    }
  }, [p.visible, p.initialTab]);

  const requestAction = (fn: () => void) => {
    if (childDirty) setPendingSwitch(() => fn);
    else fn();
  };

  return (
    <>
      <UiModal
        visible={p.visible}
        title="商品字典与条码方案"
        width={1060}
        className="nj-prod-dict-modal"
        maskClosable={!childDirty}
        onCancel={() => requestAction(p.onClose)}
        footer={null}
      >
        <div className="nj-prod-dict-shell">
          <nav className="nj-prod-dict-nav" aria-label="商品基础字典分组">
            <div className="nj-prod-dict-nav-title">基础字典与规则</div>
            {DICT_MODAL_NAV.map(item => (
              <button
                key={item.key}
                type="button"
                className={`nj-prod-dict-nav-item${tab === item.key ? ' is-active' : ''}`}
                onClick={() => {
                  if (item.key !== tab) requestAction(() => setTab(item.key));
                }}
              >
                <span>{item.label}</span>
              </button>
            ))}
          </nav>

          <div className="nj-prod-dict-content">
            {tab === 'schemes' ? (
              <BarcodeSchemesPanelV2
                scope={p.scope}
                http={p.http}
                onAccessFailure={p.onAccessFailure}
              />
            ) : (
              <DictionaryManagerPanelV2
                key={tab}
                scope={p.scope}
                http={p.http}
                principal={p.principal}
                configuration={p.configuration}
                tab={tab}
                onAccessFailure={p.onAccessFailure}
                onChanged={p.onCatalogueChanged}
                onDirtyChange={setChildDirty}
              />
            )}
          </div>
        </div>
      </UiModal>

      <UiModal
        visible={pendingSwitch !== null}
        title="当前字典有未保存修改"
        width={400}
        onCancel={() => setPendingSwitch(null)}
        footer={
          <>
            <UiButton onClick={() => setPendingSwitch(null)}>继续编辑</UiButton>
            <UiButton
              type="primary"
              status="danger"
              onClick={() => {
                const run = pendingSwitch;
                setPendingSwitch(null);
                setChildDirty(false);
                run?.();
              }}
            >
              放弃并离开
            </UiButton>
          </>
        }
      >
        <p style={{ margin: 0 }}>刚才修改的字典内容还没保存，离开后会丢失。</p>
      </UiModal>
    </>
  );
}

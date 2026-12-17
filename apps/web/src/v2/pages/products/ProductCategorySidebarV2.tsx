import './products.css';
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore, type CSSProperties } from 'react';
import { Dropdown, Menu } from '@arco-design/web-react';
import type { AuthenticationPrincipal } from '../../../authentication/contracts.ts';
import type { ReadScope } from '../../../loading/read-scope.ts';
import {
  categoryPath,
  categoryReorderDraft,
  categoryTreeIndex,
  visibleCategoryRows,
  type CategoryTreeIndex,
} from '../../../product-categories/tree-model.ts';
import type { CategoryOrderResult } from '../../../product-settings/catalogue-maintenance-http-client.ts';
import { CatalogueEditorController, type CatalogueEditorDraft } from '../../../product-settings/catalogue-maintenance-state.ts';
import type { CatalogueSettingsCategory } from '../../../product-settings/colors/contracts.ts';
import type { ProductionHostConfiguration } from '../../../production-host/configuration.ts';
import type { HttpQueryOptions } from '../../../transport/http-query.ts';
import { UiAlertBar, UiButton, UiFilterInput, UiModal } from '../../ui/index.ts';
import { buildCatalogueCapability } from './CataloguePanelsV2.tsx';
import { computeCategorySubtreeCounts } from './routes-core.ts';

export type CategoryModalState =
  | { kind: 'create'; parentId: string | null }
  | { kind: 'rename'; item: CatalogueSettingsCategory }
  | { kind: 'delete'; item: CatalogueSettingsCategory }
  | null;

export function useCategoryMaintenance(p: {
  scope: ReadScope;
  http: HttpQueryOptions;
  principal: AuthenticationPrincipal;
  configuration: ProductionHostConfiguration;
  categories: readonly CatalogueSettingsCategory[];
  selectedCategoryId?: string | null;
  onSelectCategory?: (categoryId: string | null) => void;
  onCatalogueChanged: () => void;
  onAccessFailure: (kind: 'unauthenticated' | 'forbidden') => void;
}) {
  const [modal, setModal] = useState<CategoryModalState>(null);
  const [nameInput, setNameInput] = useState('');
  const [formError, setFormError] = useState('');
  const [notice, setNotice] = useState<{ tone: 'success' | 'info' | 'danger'; text: string } | null>(null);
  const [lastOrder, setLastOrder] = useState<CategoryOrderResult | null>(null);
  const [dragId, setDragId] = useState<string | null>(null);
  const [dropHint, setDropHint] = useState<{ targetId: string; position: 'before' | 'after' } | null>(null);

  const capability = useMemo(
    () => buildCatalogueCapability({ http: p.http, principal: p.principal, configuration: p.configuration, kind: 'CATEGORY' }),
    [p.http, p.principal, p.configuration],
  );
  const controller = useMemo(
    () => (capability
      ? new CatalogueEditorController({
          ...capability,
          scope: p.scope,
          onAccessFailure: err => {
            p.scope.dispose();
            p.onAccessFailure(err.kind === 'unauthenticated' ? 'unauthenticated' : 'forbidden');
          },
        })
      : null),
    [capability, p.scope, p.onAccessFailure],
  );
  useEffect(() => () => controller?.dispose(), [controller]);
  const writeState = useSyncExternalStore(
    controller?.subscribe ?? (() => () => {}),
    controller?.getSnapshot ?? (() => null),
    controller?.getSnapshot ?? (() => null),
  );

  const autoRecoverRef = useRef<string | null>(null);
  useEffect(() => {
    const key = writeState?.command?.requestKey ?? null;
    if (!controller || writeState?.phase !== 'uncertain' || !key) {
      if (writeState?.phase === 'idle' || writeState?.phase === 'committed') autoRecoverRef.current = null;
      return;
    }
    if (autoRecoverRef.current !== key) {
      autoRecoverRef.current = key;
      void controller.recover();
    }
  }, [writeState?.phase, writeState?.command?.requestKey, controller]);

  const busy = Boolean(writeState && !['idle', 'rejected'].includes(writeState.phase));
  const index = useMemo(() => categoryTreeIndex(p.categories), [p.categories]);
  const subtreeCounts = useMemo(() => computeCategorySubtreeCounts(index), [index]);
  const handledOpRef = useRef<string | null>(null);

  const canCreate = Boolean(capability?.allowedActions.includes('CREATE'));
  const canEdit = Boolean(capability?.allowedActions.includes('EDIT'));
  const canDelete = Boolean(capability?.allowedActions.includes('DELETE'));
  const canManage = canCreate || canEdit || canDelete;
  const readyOrder = Boolean(
    capability?.kind === 'CATEGORY'
    && capability.categoryOrderReady === true
    && capability.allowedActions.includes('REORDER')
    && capability.allowedActions.includes('UNDO_REORDER')
    && writeState?.error?.code !== 'CATALOGUE_ORDER_NOT_READY',
  );

  const sameOrder = useCallback((saved: CategoryOrderResult) =>
    saved.order.members.every(member => {
      const cur = index.byId.get(member.id);
      return cur?.parentId === saved.order.parentId && cur.version === member.version && cur.displayOrder === member.displayOrder;
    }) && (index.children.get(saved.order.parentId) ?? []).length === saved.order.members.length,
  [index]);

  const flashNotice = useCallback((text: string, tone: 'success' | 'info' | 'danger' = 'success') => {
    setNotice({ tone, text });
    if (tone !== 'danger') {
      window.setTimeout(() => {
        setNotice(prev => (prev?.text === text ? null : prev));
      }, 2800);
    }
  }, []);

  useEffect(() => {
    if (writeState?.phase === 'committed' && writeState.result && handledOpRef.current !== writeState.result.operationId) {
      handledOpRef.current = writeState.result.operationId;
      const result = writeState.result;
      const cmd = writeState.command;
      if ('order' in result) {
        controller?.resetAfterOrderReload();
        setLastOrder(cmd?.action === 'REORDER' ? result : null);
        flashNotice(cmd?.action === 'REORDER' ? '同级顺序已调整。' : '已撤销最近一次排序。', 'success');
      } else {
        const deletingId = modal?.kind === 'delete' ? modal.item.id : null;
        controller?.resetAfterReload(result.targetId, result.version);
        setModal(null);
        setFormError('');
        setLastOrder(null);
        if (deletingId && p.selectedCategoryId === deletingId) p.onSelectCategory?.(null);
        flashNotice(cmd?.action === 'DELETE' ? '分类已删除。' : '分类已保存。', 'success');
      }
      p.onCatalogueChanged();
    }
  }, [writeState, controller, modal, p, flashNotice]);

  const submitCommand = useCallback(async (draft: CatalogueEditorDraft, isModalAction: boolean) => {
    if (!controller || busy) return;
    if (isModalAction) setFormError('');
    else setNotice(null);
    try {
      await controller.submit(draft);
    } catch (e) {
      const msg = e instanceof Error ? e.message : '操作失败，请重试。';
      if (isModalAction) setFormError(msg);
      else flashNotice(msg, 'danger');
    }
  }, [controller, busy, flashNotice]);

  const submitModal = useCallback(async () => {
    if (!controller || !modal || busy) return;
    setFormError('');
    let draft: CatalogueEditorDraft;
    if (modal.kind === 'delete') {
      draft = { action: 'DELETE', id: modal.item.id, expectedVersion: modal.item.version };
    } else {
      const trimmed = nameInput.trim();
      if (!trimmed) { setFormError('分类名称必填。'); return; }
      if (modal.kind === 'create') {
        const siblings = index.children.get(modal.parentId) ?? [];
        const displayOrder = siblings.reduce((max, x) => Math.max(max, x.displayOrder + 1), 0);
        draft = { action: 'CREATE', values: { name: trimmed, parentId: modal.parentId, displayOrder } };
      } else {
        draft = {
          action: 'EDIT',
          id: modal.item.id,
          expectedVersion: modal.item.version,
          values: { name: trimmed, parentId: modal.item.parentId, displayOrder: modal.item.displayOrder },
        };
      }
    }
    await submitCommand(draft, true);
  }, [controller, modal, busy, nameInput, index, submitCommand]);

  const undoLastOrder = useCallback(() => {
    if (!lastOrder || busy) return;
    const siblings = index.children.get(lastOrder.order.parentId) ?? [];
    void submitCommand({
      action: 'UNDO_REORDER',
      originalOperationId: lastOrder.operationId,
      expectedSiblings: siblings.map(it => ({ id: it.id, expectedVersion: it.version })),
    }, false);
  }, [lastOrder, busy, index, submitCommand]);

  const handleDropOnRow = useCallback((targetId: string, enabled: boolean) => {
    const sourceId = dragId;
    const hint = dropHint;
    setDragId(null);
    setDropHint(null);
    if (!enabled || !readyOrder || busy || !sourceId || !hint || hint.targetId !== targetId || sourceId === targetId) return;
    const draft = categoryReorderDraft(index, sourceId, targetId, hint.position);
    if (draft) void submitCommand(draft, false);
  }, [dragId, dropHint, readyOrder, busy, index, submitCommand]);

  const openCreate = useCallback((parentId: string | null) => {
    setNameInput('');
    setFormError('');
    setModal({ kind: 'create', parentId });
  }, []);

  const openRename = useCallback((item: CatalogueSettingsCategory) => {
    setNameInput(item.name);
    setFormError('');
    setModal({ kind: 'rename', item });
  }, []);

  const openDelete = useCallback((item: CatalogueSettingsCategory) => {
    setFormError('');
    setModal({ kind: 'delete', item });
  }, []);

  return {
    index,
    subtreeCounts,
    controller,
    writeState,
    busy,
    canCreate,
    canEdit,
    canDelete,
    canManage,
    readyOrder,
    canUndoOrder: Boolean(lastOrder && readyOrder && !busy && sameOrder(lastOrder)),
    modal,
    setModal,
    nameInput,
    setNameInput,
    formError,
    setFormError,
    notice,
    setNotice,
    dragId,
    setDragId,
    dropHint,
    setDropHint,
    openCreate,
    openRename,
    openDelete,
    submitModal,
    undoLastOrder,
    handleDropOnRow,
  };
}

export function CategoryActionModalV2(p: {
  index: CategoryTreeIndex;
  modal: CategoryModalState;
  busy: boolean;
  nameInput: string;
  formError: string;
  writeState: ReturnType<CatalogueEditorController['getSnapshot']> | null;
  controller: CatalogueEditorController | null;
  onNameChange: (v: string) => void;
  onClose: () => void;
  onSubmit: () => void;
}) {
  return (
    <UiModal
      visible={p.modal !== null}
      title={
        p.modal?.kind === 'delete'
          ? '删除分类？'
          : p.modal?.kind === 'rename'
            ? '重命名分类'
            : p.modal?.parentId
              ? '新增下级分类'
              : '新增一级分类'
      }
      width={420}
      onCancel={() => { if (!p.busy) p.onClose(); }}
      footer={
        <>
          <UiButton disabled={p.busy} onClick={p.onClose}>取消</UiButton>
          <UiButton
            type="primary"
            status={p.modal?.kind === 'delete' ? 'danger' : 'default'}
            loading={p.busy}
            onClick={p.onSubmit}
          >
            {p.modal?.kind === 'delete' ? '确认删除' : '保存'}
          </UiButton>
        </>
      }
    >
      <div className="td-doc-meta nj-prod-form-surface" style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
        {p.modal?.kind === 'delete' ? (
          <p style={{ margin: 0 }}>
            分类「{p.modal.item.name}」若还有商品或下级分类将无法删除。确定删除吗？
          </p>
        ) : (
          <>
            {p.modal?.kind === 'create' && p.modal.parentId ? (
              <p className="nj-prod-hint">
                上级分类：{categoryPath(p.index, p.modal.parentId).map(x => x.name).join(' / ')}
              </p>
            ) : null}
            <div className="nj-prod-field">
              <span className="nj-prod-label"><span>分类名称<i className="nj-prod-req">*</i></span></span>
              <UiFilterInput
                allowClear={false}
                value={p.nameInput}
                maxLength={40}
                autoFocus
                placeholder="请输入分类名称"
                disabled={p.busy}
                onChange={p.onNameChange}
                onPressEnter={p.onSubmit}
              />
            </div>
          </>
        )}
        {p.formError || p.writeState?.error?.message ? (
          <p className="nj-prod-err-text" role="alert">{p.formError || p.writeState?.error?.message}</p>
        ) : null}
        {p.writeState?.phase === 'uncertain' || p.writeState?.phase === 'checking' ? (
          <UiAlertBar
            tone="warning"
            label="结果确认中"
            actions={
              <>
                <UiButton type="text" disabled={p.writeState.phase === 'checking'} onClick={() => void p.controller?.recover()}>重新核对</UiButton>
                <UiButton type="text" disabled={p.writeState.phase === 'checking'} onClick={() => void p.controller?.retryOriginal()}>重新提交</UiButton>
              </>
            }
          >
            {p.writeState.phase === 'checking' ? '网络较慢，正在自动确认结果…' : '网络响应较慢，请核对刚才的操作结果。'}
          </UiAlertBar>
        ) : null}
      </div>
    </UiModal>
  );
}

export function ProductCategorySidebarV2(p: {
  scope: ReadScope;
  http: HttpQueryOptions;
  principal: AuthenticationPrincipal;
  configuration: ProductionHostConfiguration;
  categories: readonly CatalogueSettingsCategory[];
  loading: boolean;
  totalProducts: number | null;
  selectedCategoryId: string | null;
  onSelectCategory: (categoryId: string | null) => void;
  onCollapse?: () => void;
  onCatalogueChanged: () => void;
  onAccessFailure: (kind: 'unauthenticated' | 'forbidden') => void;
}) {
  const [managing, setManaging] = useState(false);
  const [search, setSearch] = useState('');
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(() => new Set());
  const maint = useCategoryMaintenance(p);
  const rows = useMemo(() => visibleCategoryRows(maint.index, expanded, search), [maint.index, expanded, search]);

  useEffect(() => {
    if (!maint.canManage && managing) setManaging(false);
  }, [maint.canManage, managing]);

  const toggleExpand = (id: string) => {
    setExpanded(prev => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const canDragRows = Boolean(managing && maint.readyOrder && !maint.busy && !search.trim());
  const hasInlineAlert = Boolean(
    maint.notice
    || (!maint.modal && maint.writeState?.phase === 'rejected' && maint.writeState.error)
    || (!maint.modal && (maint.writeState?.phase === 'uncertain' || maint.writeState?.phase === 'checking')),
  );

  return (
    <aside className="nj-prod-tree-aside" aria-label="商品分类树">
      <div className="nj-prod-tree-head">
        <span className={`nj-prod-tree-title${managing ? ' is-managing' : ''}`}>
          {managing ? '管理分类' : '商品分类'}
        </span>
        <div className="nj-prod-tree-head-ops">
          {managing ? (
            <>
              {maint.canCreate ? (
                <UiButton
                  type="text"
                  className="nj-prod-tree-op"
                  disabled={maint.busy}
                  onClick={() => maint.openCreate(null)}
                >
                  + 新增
                </UiButton>
              ) : null}
              {maint.canUndoOrder ? (
                <UiButton
                  type="text"
                  className="nj-prod-tree-op"
                  disabled={maint.busy}
                  onClick={maint.undoLastOrder}
                >
                  撤销
                </UiButton>
              ) : null}
              <UiButton
                type="text"
                className="nj-prod-tree-op is-done"
                disabled={maint.busy}
                onClick={() => { setManaging(false); maint.setNotice(null); maint.setDragId(null); maint.setDropHint(null); }}
              >
                完成
              </UiButton>
            </>
          ) : p.onCollapse ? (
            <UiButton
              type="text"
              className="nj-prod-tree-op is-muted"
              title="收起分类树"
              aria-label="收起分类树"
              onClick={p.onCollapse}
            >
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <path d="m15 18-6-6 6-6" />
              </svg>
            </UiButton>
          ) : null}
        </div>
      </div>

      <div className="nj-prod-tree-search">
        <UiFilterInput aria-label="搜索商品分类" placeholder="搜索分类…" value={search} onChange={setSearch} />
      </div>

      {hasInlineAlert ? (
        <div className="nj-prod-tree-alerts">
          {maint.notice ? (
            <UiAlertBar tone={maint.notice.tone} label={maint.notice.tone === 'danger' ? '提示' : '状态'}>
              {maint.notice.text}
            </UiAlertBar>
          ) : null}
          {!maint.modal && maint.writeState?.phase === 'rejected' && maint.writeState.error ? (
            <UiAlertBar
              tone="danger"
              label="操作失败"
              actions={<UiButton type="text" onClick={() => p.onCatalogueChanged()}>刷新</UiButton>}
            >
              {maint.writeState.error.message}
            </UiAlertBar>
          ) : null}
          {!maint.modal && (maint.writeState?.phase === 'uncertain' || maint.writeState?.phase === 'checking') ? (
            <UiAlertBar
              tone="warning"
              label="确认中"
              actions={
                <>
                  <UiButton type="text" disabled={maint.writeState.phase === 'checking'} onClick={() => void maint.controller?.recover()}>核对</UiButton>
                  <UiButton type="text" disabled={maint.writeState.phase === 'checking'} onClick={() => void maint.controller?.retryOriginal()}>重试</UiButton>
                </>
              }
            >
              {maint.writeState.phase === 'checking' ? '正在确认排序结果…' : '网络较慢，请核对结果。'}
            </UiAlertBar>
          ) : null}
        </div>
      ) : null}

      <div className="nj-prod-tree-scroll" role="tree" aria-label="商品分类列表">
        {!managing ? (
          <div
            role="treeitem"
            aria-selected={p.selectedCategoryId === null}
            tabIndex={0}
            className={`nj-prod-tree-row${p.selectedCategoryId === null ? ' is-active' : ''}`}
            onClick={() => p.onSelectCategory(null)}
            onKeyDown={e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); p.onSelectCategory(null); } }}
          >
            <span className="nj-prod-tree-caret is-spacer" />
            <span className="nj-prod-tree-label">全部商品</span>
            {p.totalProducts !== null ? <span className="nj-prod-tree-count">{p.totalProducts}</span> : null}
          </div>
        ) : null}

        {p.loading && p.categories.length === 0 ? (
          <p className="nj-prod-hint" style={{ padding: '8px 10px' }}>正在加载分类…</p>
        ) : null}

        {rows.map(row => {
          const item = row.item;
          const children = maint.index.children.get(item.id) ?? [];
          const hasChildren = children.length > 0;
          const count = maint.subtreeCounts.get(item.id) ?? item.productCount;
          const isActive = !managing && p.selectedCategoryId === item.id;
          const isDropBefore = maint.dropHint?.targetId === item.id && maint.dropHint.position === 'before';
          const isDropAfter = maint.dropHint?.targetId === item.id && maint.dropHint.position === 'after';
          const rowStyle = {
            paddingLeft: 6 + row.depth * 18,
            ...(row.depth > 0 ? { '--nj-guide-x': `${12 + (row.depth - 1) * 18}px` } : {}),
          } as CSSProperties;

          return (
            <div
              key={item.id}
              role="treeitem"
              aria-selected={isActive}
              aria-expanded={hasChildren ? row.expanded : undefined}
              tabIndex={0}
              draggable={canDragRows}
              className={[
                'nj-prod-tree-row',
                hasChildren && row.depth === 0 ? 'is-parent' : '',
                row.depth > 0 ? 'is-child' : '',
                isActive ? 'is-active' : '',
                managing ? 'is-org' : '',
                maint.dragId === item.id ? 'is-dragging' : '',
                isDropBefore ? 'is-drop-before' : '',
                isDropAfter ? 'is-drop-after' : '',
              ].filter(Boolean).join(' ')}
              style={rowStyle}
              onClick={() => {
                if (!managing) {
                  p.onSelectCategory(item.id);
                  if (hasChildren && !row.expanded) toggleExpand(item.id);
                } else if (hasChildren) {
                  toggleExpand(item.id);
                }
              }}
              onKeyDown={e => {
                if (e.key === 'Enter' || e.key === ' ') {
                  e.preventDefault();
                  if (!managing) {
                    p.onSelectCategory(item.id);
                    if (hasChildren && !row.expanded) toggleExpand(item.id);
                  } else if (hasChildren) {
                    toggleExpand(item.id);
                  }
                }
              }}
              onDragStart={e => {
                if (!canDragRows) return;
                maint.setDragId(item.id);
                e.dataTransfer.effectAllowed = 'move';
                try { e.dataTransfer.setData('text/plain', item.id); } catch { /* ignore */ }
              }}
              onDragOver={e => {
                if (!canDragRows || !maint.dragId || maint.dragId === item.id) return;
                const dragged = maint.index.byId.get(maint.dragId);
                if (!dragged || dragged.parentId !== item.parentId) return;
                e.preventDefault();
                e.dataTransfer.dropEffect = 'move';
                const rect = e.currentTarget.getBoundingClientRect();
                const pos: 'before' | 'after' = e.clientY < rect.top + rect.height / 2 ? 'before' : 'after';
                maint.setDropHint(prev => (prev?.targetId === item.id && prev.position === pos ? prev : { targetId: item.id, position: pos }));
              }}
              onDragLeave={() => maint.setDropHint(prev => (prev?.targetId === item.id ? null : prev))}
              onDrop={e => { e.preventDefault(); maint.handleDropOnRow(item.id, managing); }}
              onDragEnd={() => { maint.setDragId(null); maint.setDropHint(null); }}
            >
              {managing && maint.readyOrder ? (
                <span className="nj-prod-tree-grip" title="按住拖动调整同级顺序" aria-hidden="true">
                  <svg width="10" height="10" viewBox="0 0 24 24" fill="currentColor">
                    <circle cx="9" cy="6" r="1.8" /><circle cx="15" cy="6" r="1.8" />
                    <circle cx="9" cy="12" r="1.8" /><circle cx="15" cy="12" r="1.8" />
                    <circle cx="9" cy="18" r="1.8" /><circle cx="15" cy="18" r="1.8" />
                  </svg>
                </span>
              ) : null}

              {hasChildren ? (
                <button
                  type="button"
                  className="nj-prod-tree-caret"
                  aria-label={row.expanded ? `收起${item.name}` : `展开${item.name}`}
                  onClick={e => { e.stopPropagation(); toggleExpand(item.id); }}
                >
                  <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                    <path d={row.expanded ? 'm6 9 6 6 6-6' : 'm9 6 6 6-6 6'} />
                  </svg>
                </button>
              ) : (
                <span className="nj-prod-tree-caret is-spacer" />
              )}

              <span className="nj-prod-tree-label" title={item.name}>{item.name}</span>

              {!managing && count !== null ? (
                <span className="nj-prod-tree-count">{count}</span>
              ) : null}

              {managing ? (
                <span className="nj-prod-tree-org-ops" onClick={e => e.stopPropagation()}>
                  {count !== null ? <span className="nj-prod-tree-count">{count}</span> : null}
                  <Dropdown
                    trigger="click"
                    position="br"
                    droplist={
                      <Menu className="nj-theme nj-action-menu">
                        {maint.canCreate && item.parentId === null ? (
                          <Menu.Item
                            key="add-child"
                            onClick={() => {
                              setExpanded(prev => new Set([...prev, item.id]));
                              maint.openCreate(item.id);
                            }}
                          >
                            新增下级分类
                          </Menu.Item>
                        ) : null}
                        {maint.canEdit ? (
                          <Menu.Item key="rename" onClick={() => maint.openRename(item)}>
                            重命名
                          </Menu.Item>
                        ) : null}
                        {maint.canDelete ? (
                          <Menu.Item key="delete" className="nj-action-menu__danger" onClick={() => maint.openDelete(item)}>
                            删除分类
                          </Menu.Item>
                        ) : null}
                      </Menu>
                    }
                  >
                    <button
                      type="button"
                      className="nj-prod-tree-more-btn"
                      aria-label={`操作分类 ${item.name}`}
                      title="更多操作"
                    >
                      ···
                    </button>
                  </Dropdown>
                </span>
              ) : null}
            </div>
          );
        })}

        {!p.loading && search.trim() && rows.length === 0 ? (
          <p className="nj-prod-hint" style={{ padding: '8px 10px' }}>没有匹配的分类</p>
        ) : null}
      </div>

      <div className="nj-prod-tree-foot">
        <span className="nj-prod-hint" style={{ whiteSpace: 'nowrap' }}>共 {p.categories.length} 个分类</span>
        {maint.canManage && !managing ? (
          <UiButton type="text" disabled={maint.busy} onClick={() => setManaging(true)}>
            管理分类
          </UiButton>
        ) : null}
      </div>

      <CategoryActionModalV2
        index={maint.index}
        modal={maint.modal}
        busy={maint.busy}
        nameInput={maint.nameInput}
        formError={maint.formError}
        writeState={maint.writeState}
        controller={maint.controller}
        onNameChange={v => { maint.setNameInput(v); maint.setFormError(''); }}
        onClose={() => maint.setModal(null)}
        onSubmit={() => void maint.submitModal()}
      />
    </aside>
  );
}
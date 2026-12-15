import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { Dropdown, Input, Menu } from '@arco-design/web-react';
import type { AuthenticationPrincipal } from '../../../authentication/contracts.ts';
import type { ReadScope } from '../../../loading/read-scope.ts';
import { categoryPath, categoryReorderDraft, categoryTreeIndex, visibleCategoryRows } from '../../../product-categories/tree-model.ts';
import type { CategoryOrderResult } from '../../../product-settings/catalogue-maintenance-http-client.ts';
import { CatalogueEditorController, type CatalogueEditorDraft } from '../../../product-settings/catalogue-maintenance-state.ts';
import type { CatalogueSettingsCategory } from '../../../product-settings/colors/contracts.ts';
import type { ProductionHostConfiguration } from '../../../production-host/configuration.ts';
import type { HttpQueryOptions } from '../../../transport/http-query.ts';
import { UiAlertBar, UiButton, UiFilterInput, UiModal } from '../../ui/index.ts';
import { buildCatalogueCapability } from './CataloguePanelsV2.tsx';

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
  standalone?: boolean;
  onCatalogueChanged: () => void;
  onAccessFailure: (kind: 'unauthenticated' | 'forbidden') => void;
}) {
  const [managing, setManaging] = useState(Boolean(p.standalone));
  const [search, setSearch] = useState('');
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(() => new Set());
  const [modal, setModal] = useState<
    | { kind: 'create'; parentId: string | null }
    | { kind: 'rename'; item: CatalogueSettingsCategory }
    | { kind: 'delete'; item: CatalogueSettingsCategory }
    | null
  >(null);
  const [nameInput, setNameInput] = useState('');
  const [formError, setFormError] = useState('');
  const [orgNotice, setOrgNotice] = useState<{ tone: 'success' | 'info' | 'danger'; text: string } | null>(null);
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
  const rows = useMemo(() => visibleCategoryRows(index, expanded, search), [index, expanded, search]);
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
    setOrgNotice({ tone, text });
    if (tone !== 'danger') {
      window.setTimeout(() => {
        setOrgNotice(prev => (prev?.text === text ? null : prev));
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
        flashNotice(cmd?.action === 'REORDER' ? '同级顺序已调整，可点击撤销排序。' : '已撤销最近一次排序。', 'success');
      } else {
        const deletingId = modal?.kind === 'delete' ? modal.item.id : null;
        controller?.resetAfterReload(result.targetId, result.version);
        setModal(null);
        setFormError('');
        setLastOrder(null);
        if (deletingId && p.selectedCategoryId === deletingId) {
          p.onSelectCategory(null);
        }
        flashNotice(cmd?.action === 'DELETE' ? '分类已删除。' : '分类已保存。', 'success');
      }
      p.onCatalogueChanged();
    }
  }, [writeState, controller, modal, p, flashNotice]);

  useEffect(() => {
    if (!canManage && managing) setManaging(false);
  }, [canManage, managing]);

  const toggleExpand = (id: string) => {
    setExpanded(prev => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const submitCommand = async (draft: CatalogueEditorDraft, isModalAction: boolean) => {
    if (!controller || busy) return;
    if (isModalAction) setFormError('');
    else setOrgNotice(null);
    try {
      await controller.submit(draft);
    } catch (e) {
      const msg = e instanceof Error ? e.message : '操作失败，请重试。';
      if (isModalAction) setFormError(msg);
      else flashNotice(msg, 'danger');
    }
  };

  const submitModal = async () => {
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
  };

  const handleDropOnRow = (targetId: string) => {
    const sourceId = dragId;
    const hint = dropHint;
    setDragId(null);
    setDropHint(null);
    if (!managing || !readyOrder || busy || !sourceId || !hint || hint.targetId !== targetId || sourceId === targetId) return;
    const draft = categoryReorderDraft(index, sourceId, targetId, hint.position);
    if (draft) void submitCommand(draft, false);
  };

  const canUndoOrder = Boolean(lastOrder && readyOrder && !busy && sameOrder(lastOrder));
  const canDragRows = Boolean(managing && readyOrder && !busy && !search.trim());

  return (
    <aside className={`nj-prod-tree-aside${managing ? ' is-managing' : ''}${p.standalone ? ' is-standalone' : ''}`} aria-label="商品分类树">
      <div className="nj-prod-tree-head">
        <span className={`nj-prod-tree-title${managing ? ' is-managing' : ''}`}>
          {managing ? '整理分类' : '商品分类'}
        </span>
        <div className="nj-prod-tree-head-ops">
          {managing && !p.standalone ? (
            <button
              type="button"
              className="nj-prod-tree-icon-btn"
              disabled={busy}
              onClick={() => { setManaging(false); setOrgNotice(null); setDragId(null); setDropHint(null); }}
            >
              完成
            </button>
          ) : !p.standalone && p.onCollapse ? (
            <button
              type="button"
              className="nj-prod-tree-icon-btn is-muted"
              title="收起分类树"
              aria-label="收起分类树"
              onClick={p.onCollapse}
            >
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <path d="m15 18-6-6 6-6" />
              </svg>
            </button>
          ) : null}
        </div>
      </div>

      {managing ? (
        <div className="nj-prod-tree-org-bar">
          <div className="nj-prod-inline-row" style={{ gap: 6 }}>
            {canCreate ? (
              <UiButton
                type="secondary"
                disabled={busy}
                onClick={() => { setNameInput(''); setFormError(''); setModal({ kind: 'create', parentId: null }); }}
              >
                + 一级分类
              </UiButton>
            ) : null}
            {canUndoOrder && lastOrder ? (
              <UiButton
                disabled={busy}
                onClick={() => {
                  const siblings = index.children.get(lastOrder.order.parentId) ?? [];
                  void submitCommand({
                    action: 'UNDO_REORDER',
                    originalOperationId: lastOrder.operationId,
                    expectedSiblings: siblings.map(it => ({ id: it.id, expectedVersion: it.version })),
                  }, false);
                }}
              >
                撤销排序
              </UiButton>
            ) : null}
          </div>
          <p className="nj-prod-hint" style={{ fontSize: 11.5 }}>
            {readyOrder ? '同级可拖拽排序，点右侧 ··· 维护' : '点右侧 ··· 新增下级、改名或删除'}
          </p>
          {orgNotice ? (
            <UiAlertBar tone={orgNotice.tone} label={orgNotice.tone === 'danger' ? '提示' : '状态'}>
              {orgNotice.text}
            </UiAlertBar>
          ) : null}
          {!modal && writeState?.phase === 'rejected' && writeState.error ? (
            <UiAlertBar
              tone="danger"
              label="操作失败"
              actions={<UiButton type="text" onClick={() => p.onCatalogueChanged()}>刷新</UiButton>}
            >
              {writeState.error.message}
            </UiAlertBar>
          ) : null}
          {!modal && (writeState?.phase === 'uncertain' || writeState?.phase === 'checking') ? (
            <UiAlertBar
              tone="warning"
              label="确认中"
              actions={
                <>
                  <UiButton type="text" disabled={writeState.phase === 'checking'} onClick={() => void controller?.recover()}>核对</UiButton>
                  <UiButton type="text" disabled={writeState.phase === 'checking'} onClick={() => void controller?.retryOriginal()}>重试</UiButton>
                </>
              }
            >
              {writeState.phase === 'checking' ? '正在确认排序结果…' : '网络较慢，请核对结果。'}
            </UiAlertBar>
          ) : null}
        </div>
      ) : (
        <div className="nj-prod-tree-search">
          <UiFilterInput aria-label="搜索商品分类" placeholder="搜索分类…" value={search} onChange={setSearch} />
        </div>
      )}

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
          const children = index.children.get(item.id) ?? [];
          const hasChildren = children.length > 0;
          const isActive = !managing && p.selectedCategoryId === item.id;
          const isDropBefore = dropHint?.targetId === item.id && dropHint.position === 'before';
          const isDropAfter = dropHint?.targetId === item.id && dropHint.position === 'after';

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
                isActive ? 'is-active' : '',
                managing ? 'is-org' : '',
                dragId === item.id ? 'is-dragging' : '',
                isDropBefore ? 'is-drop-before' : '',
                isDropAfter ? 'is-drop-after' : '',
              ].filter(Boolean).join(' ')}
              style={{ paddingLeft: 6 + row.depth * 14 }}
              onClick={() => {
                if (!managing) p.onSelectCategory(item.id);
                else if (hasChildren) toggleExpand(item.id);
              }}
              onKeyDown={e => {
                if (e.key === 'Enter' || e.key === ' ') {
                  e.preventDefault();
                  if (!managing) p.onSelectCategory(item.id);
                  else if (hasChildren) toggleExpand(item.id);
                }
              }}
              onDragStart={e => {
                if (!canDragRows) return;
                setDragId(item.id);
                e.dataTransfer.effectAllowed = 'move';
                try { e.dataTransfer.setData('text/plain', item.id); } catch { /* ignore */ }
              }}
              onDragOver={e => {
                if (!canDragRows || !dragId || dragId === item.id) return;
                const dragged = index.byId.get(dragId);
                if (!dragged || dragged.parentId !== item.parentId) return;
                e.preventDefault();
                e.dataTransfer.dropEffect = 'move';
                const rect = e.currentTarget.getBoundingClientRect();
                const pos: 'before' | 'after' = e.clientY < rect.top + rect.height / 2 ? 'before' : 'after';
                setDropHint(prev => (prev?.targetId === item.id && prev.position === pos ? prev : { targetId: item.id, position: pos }));
              }}
              onDragLeave={() => {
                setDropHint(prev => (prev?.targetId === item.id ? null : prev));
              }}
              onDrop={e => {
                e.preventDefault();
                handleDropOnRow(item.id);
              }}
              onDragEnd={() => {
                setDragId(null);
                setDropHint(null);
              }}
            >
              {managing && readyOrder ? (
                <span className="nj-prod-tree-grip" title="按住拖动调整同级顺序" aria-hidden="true">
                  <svg width="11" height="11" viewBox="0 0 24 24" fill="currentColor">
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

              {!managing && item.productCount !== null ? (
                <span className="nj-prod-tree-count">{item.productCount}</span>
              ) : null}

              {managing ? (
                <span className="nj-prod-tree-org-ops" onClick={e => e.stopPropagation()}>
                  {item.productCount !== null ? <span className="nj-prod-tree-count">{item.productCount}</span> : null}
                  <Dropdown
                    trigger="click"
                    position="br"
                    droplist={
                      <Menu className="nj-theme nj-action-menu">
                        {canCreate && item.parentId === null ? (
                          <Menu.Item
                            key="add-child"
                            onClick={() => {
                              setExpanded(prev => new Set([...prev, item.id]));
                              setNameInput('');
                              setFormError('');
                              setModal({ kind: 'create', parentId: item.id });
                            }}
                          >
                            新增下级分类
                          </Menu.Item>
                        ) : null}
                        {canEdit ? (
                          <Menu.Item
                            key="rename"
                            onClick={() => { setNameInput(item.name); setFormError(''); setModal({ kind: 'rename', item }); }}
                          >
                            重命名
                          </Menu.Item>
                        ) : null}
                        {canDelete ? (
                          <Menu.Item
                            key="delete"
                            className="nj-action-menu__danger"
                            onClick={() => { setFormError(''); setModal({ kind: 'delete', item }); }}
                          >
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
        {canManage && !p.standalone ? (
          <UiButton
            type="text"
            disabled={busy}
            onClick={() => {
              if (managing) {
                setManaging(false);
                setOrgNotice(null);
              } else {
                setSearch('');
                setManaging(true);
              }
            }}
          >
            {managing ? '完成整理' : '管理分类'}
          </UiButton>
        ) : null}
      </div>

      <UiModal
        visible={modal !== null}
        title={
          modal?.kind === 'delete'
            ? '删除分类？'
            : modal?.kind === 'rename'
              ? '重命名分类'
              : modal?.parentId
                ? '新增下级分类'
                : '新增一级分类'
        }
        width={420}
        onCancel={() => { if (!busy) setModal(null); }}
        footer={
          <>
            <UiButton disabled={busy} onClick={() => setModal(null)}>取消</UiButton>
            <UiButton
              type="primary"
              status={modal?.kind === 'delete' ? 'danger' : 'default'}
              loading={busy}
              onClick={() => void submitModal()}
            >
              {modal?.kind === 'delete' ? '确认删除' : '保存'}
            </UiButton>
          </>
        }
      >
        <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
          {modal?.kind === 'delete' ? (
            <p style={{ margin: 0 }}>
              分类「{modal.item.name}」若还有商品或下级分类将无法删除。确定删除吗？
            </p>
          ) : (
            <>
              {modal?.kind === 'create' && modal.parentId ? (
                <p className="nj-prod-hint">
                  上级分类：{categoryPath(index, modal.parentId).map(x => x.name).join(' / ')}
                </p>
              ) : null}
              <div className="nj-prod-field">
                <span className="nj-prod-label"><span>分类名称<i className="nj-prod-req">*</i></span></span>
                <Input
                  className="nj-prod-input"
                  value={nameInput}
                  maxLength={40}
                  autoFocus
                  placeholder="请输入分类名称"
                  disabled={busy}
                  onChange={v => { setNameInput(v); setFormError(''); }}
                  onPressEnter={() => void submitModal()}
                />
              </div>
            </>
          )}
          {formError || writeState?.error?.message ? (
            <p className="nj-prod-err-text" role="alert">{formError || writeState?.error?.message}</p>
          ) : null}
          {writeState?.phase === 'uncertain' || writeState?.phase === 'checking' ? (
            <UiAlertBar
              tone="warning"
              label="结果确认中"
              actions={
                <>
                  <UiButton type="text" disabled={writeState.phase === 'checking'} onClick={() => void controller?.recover()}>重新核对</UiButton>
                  <UiButton type="text" disabled={writeState.phase === 'checking'} onClick={() => void controller?.retryOriginal()}>重新提交</UiButton>
                </>
              }
            >
              {writeState.phase === 'checking' ? '网络较慢，正在自动确认结果…' : '网络响应较慢，请核对刚才的操作结果。'}
            </UiAlertBar>
          ) : null}
        </div>
      </UiModal>
    </aside>
  );
}

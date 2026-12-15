import './products.css';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Tabs } from '@arco-design/web-react';
import { LatestQuery } from '../../../loading/latest-query.ts';
import { visibleCategoryRows } from '../../../product-categories/tree-model.ts';
type VisibleCategoryRow = ReturnType<typeof visibleCategoryRows>[number];
import type { CatalogueSettingsCategory } from '../../../product-settings/colors/contracts.ts';
import { createCatalogueSettingsHttpReader } from '../../../product-settings/colors/http-reader.ts';
import type { ProductSettingTab } from '../../../product-settings/size-groups/contracts.ts';
import type { V2RegisteredPageProps } from '../../app/registry.ts';
import {
  UiAlertBar,
  UiButton,
  UiCellLink,
  UiDataTable,
  UiEmpty,
  UiFilterInput,
  UiListPage,
  UiModal,
  UiPageHeader,
  type UiDataColumn,
} from '../../ui/index.ts';
import { isAccessDeniedError, readProductsErrorMessage } from './adapters.ts';
import { BarcodeSchemesPanelV2, DictionaryManagerPanelV2 } from './CataloguePanelsV2.tsx';
import { CategoryActionModalV2, useCategoryMaintenance } from './ProductCategorySidebarV2.tsx';
import {
  PRODUCT_SETTING_TABS,
  type BarcodeSchemesRouteState,
  type ProductCategoriesRouteState,
  type ProductSettingsRouteState,
} from './routes-core.ts';

export function ProductCategoriesPageV2(p: V2RegisteredPageProps<ProductCategoriesRouteState>) {
  const scope = useMemo(() => p.session.reads.createScope(`v2-product-categories:${p.principal.accountId}`), [p.session.reads, p.principal.accountId]);
  useEffect(() => () => scope.dispose(), [scope]);
  const reader = useMemo(() => createCatalogueSettingsHttpReader(p.session.http), [p.session.http]);
  const [categories, setCategories] = useState<readonly CatalogueSettingsCategory[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [search, setSearch] = useState('');
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(() => new Set());

  const onAccessFailure = useCallback((kind: 'unauthenticated' | 'forbidden') => {
    p.session.onAccessFailure({ kind });
  }, [p.session]);

  const categoriesQuery = useMemo(
    () => new LatestQuery<Record<string, never>, { readonly items: readonly CatalogueSettingsCategory[] }>({
      scope,
      execute: read => reader.readCategories(read),
    }),
    [scope, reader],
  );
  useEffect(() => () => categoriesQuery.dispose(), [categoriesQuery]);

  const load = useCallback(async () => {
    if (!scope.active) return;
    setLoading(true);
    setError(null);
    try {
      const outcome = await categoriesQuery.run({});
      if (!scope.active) return;
      if (outcome.status === 'success') setCategories(outcome.data.items);
      else if (outcome.status === 'error') {
        if (isAccessDeniedError(outcome.error)) onAccessFailure(outcome.error.kind === 'unauthenticated' ? 'unauthenticated' : 'forbidden');
        else setError(readProductsErrorMessage(outcome.error, '商品分类读取失败'));
      }
    } finally {
      if (scope.active && categoriesQuery.getSnapshot().phase !== 'loading') setLoading(false);
    }
  }, [scope, categoriesQuery, onAccessFailure]);

  useEffect(() => { void load(); }, [load]);

  const maint = useCategoryMaintenance({
    scope,
    http: p.session.http,
    principal: p.principal,
    configuration: p.configuration,
    categories,
    onCatalogueChanged: () => void load(),
    onAccessFailure,
  });

  const rows = useMemo(() => visibleCategoryRows(maint.index, expanded, search), [maint.index, expanded, search]);
  const parentIds = useMemo(
    () => categories.filter(c => (maint.index.children.get(c.id)?.length ?? 0) > 0).map(c => c.id),
    [categories, maint.index],
  );
  const allExpanded = parentIds.length > 0 && parentIds.every(id => expanded.has(id));

  const toggleExpand = useCallback((id: string) => {
    setExpanded(prev => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }, []);

  const columns = useMemo<readonly UiDataColumn<VisibleCategoryRow>[]>(() => {
    const cols: UiDataColumn<VisibleCategoryRow>[] = [
      {
        key: 'name',
        header: '分类名称',
        render: row => {
          const children = maint.index.children.get(row.item.id) ?? [];
          const hasChildren = children.length > 0;
          return (
            <div className="nj-prod-cat-cell" style={{ paddingLeft: row.depth * 24 }}>
              {hasChildren ? (
                <button
                  type="button"
                  className="nj-prod-tree-caret"
                  aria-label={row.expanded ? `收起${row.item.name}` : `展开${row.item.name}`}
                  onClick={e => { e.stopPropagation(); toggleExpand(row.item.id); }}
                >
                  <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                    <path d={row.expanded ? 'm6 9 6 6 6-6' : 'm9 6 6 6-6 6'} />
                  </svg>
                </button>
              ) : row.depth > 0 ? (
                <span className="nj-prod-cat-branch" aria-hidden="true">└</span>
              ) : (
                <span className="nj-prod-tree-caret is-spacer" />
              )}
              <span style={{ fontWeight: row.depth === 0 ? 500 : 400 }}>{row.item.name}</span>
            </div>
          );
        },
      },
      {
        key: 'level',
        header: '层级',
        headerClassName: 'nj-col-cat-level',
        className: 'nj-col-cat-level',
        render: row => (row.depth === 0 ? '一级分类' : row.depth === 1 ? '二级分类' : `${row.depth + 1} 级分类`),
      },
      {
        key: 'products',
        header: '商品数',
        headerClassName: 'nj-align-right nj-col-cat-count',
        className: 'nj-align-right nj-tabular nj-col-cat-count',
        render: row => {
          const total = maint.subtreeCounts.get(row.item.id) ?? row.item.productCount;
          if (total === null) return '—';
          const direct = row.item.productCount;
          return (
            <span title={direct !== null && direct !== total ? `当前分类直接挂载 ${direct} 款，含下级共 ${total} 款` : undefined}>
              {total}
            </span>
          );
        },
      },
      {
        key: 'children',
        header: '下级分类',
        headerClassName: 'nj-align-right nj-col-cat-children',
        className: 'nj-align-right nj-tabular nj-col-cat-children',
        render: row => {
          const n = maint.index.children.get(row.item.id)?.length ?? 0;
          return n > 0 ? `${n} 个` : '—';
        },
      },
    ];
    if (maint.canManage) {
      cols.push({
        key: 'actions',
        header: '操作',
        headerClassName: 'nj-align-right nj-col-cat-ops',
        className: 'nj-align-right nj-col-cat-ops',
        render: row => (
          <div className="nj-prod-inline-row" style={{ justifyContent: 'flex-end', gap: 12 }}>
            {maint.canCreate && row.item.parentId === null ? (
              <UiCellLink
                disabled={maint.busy}
                onClick={() => {
                  setExpanded(prev => new Set([...prev, row.item.id]));
                  maint.openCreate(row.item.id);
                }}
              >
                新增下级
              </UiCellLink>
            ) : null}
            {maint.canEdit ? (
              <UiCellLink disabled={maint.busy} onClick={() => maint.openRename(row.item)}>
                重命名
              </UiCellLink>
            ) : null}
            {maint.canDelete ? (
              <UiButton type="text" status="danger" disabled={maint.busy} onClick={() => maint.openDelete(row.item)}>
                删除
              </UiButton>
            ) : null}
          </div>
        ),
      });
    }
    return cols;
  }, [maint, toggleExpand]);

  return (
    <UiListPage>
      <UiPageHeader
        title="商品分类"
        actions={
          <div className="nj-prod-head-actions">
            <UiButton onClick={() => { window.location.hash = '#products'; }}>返回商品信息</UiButton>
            {maint.canCreate ? (
              <UiButton type="primary" disabled={maint.busy} onClick={() => maint.openCreate(null)}>
                + 新增一级分类
              </UiButton>
            ) : null}
          </div>
        }
      />

      <div className="nj-prod-toolbar-strip">
        <div className="nj-prod-inline-row">
          <div style={{ width: 240 }}>
            <UiFilterInput aria-label="搜索商品分类" placeholder="搜索分类名称…" value={search} onChange={setSearch} />
          </div>
          {parentIds.length > 0 ? (
            <UiButton
              type="text"
              onClick={() => setExpanded(allExpanded ? new Set() : new Set(parentIds))}
            >
              {allExpanded ? '收起全部' : '展开全部'}
            </UiButton>
          ) : null}
          {maint.canUndoOrder ? (
            <UiButton disabled={maint.busy} onClick={maint.undoLastOrder}>撤销排序</UiButton>
          ) : null}
        </div>
        <span className="nj-prod-hint">共 {categories.length} 个分类</span>
      </div>

      {error || maint.notice || (!maint.modal && (maint.writeState?.phase === 'rejected' || maint.writeState?.phase === 'uncertain' || maint.writeState?.phase === 'checking')) ? (
        <div className="nj-prod-drawer-alerts" style={{ paddingBottom: 8 }}>
          {error ? (
            <UiAlertBar tone="danger" label="读取失败" actions={<UiButton type="text" onClick={() => void load()}>重试</UiButton>}>{error}</UiAlertBar>
          ) : null}
          {maint.notice ? (
            <UiAlertBar tone={maint.notice.tone} label={maint.notice.tone === 'danger' ? '提示' : '状态'}>{maint.notice.text}</UiAlertBar>
          ) : null}
          {!maint.modal && maint.writeState?.phase === 'rejected' && maint.writeState.error ? (
            <UiAlertBar tone="danger" label="操作失败" actions={<UiButton type="text" onClick={() => void load()}>刷新</UiButton>}>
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
              {maint.writeState.phase === 'checking' ? '正在确认操作结果…' : '网络较慢，请核对结果。'}
            </UiAlertBar>
          ) : null}
        </div>
      ) : null}

      <UiDataTable<VisibleCategoryRow>
        ariaLabel="商品分类列表"
        tableClassName="nj-prod-cat-table"
        columns={columns}
        rows={rows}
        rowKey={r => r.item.id}
        loading={loading && categories.length === 0}
        empty={<UiEmpty message={search.trim() ? '没有匹配的分类' : '暂无商品分类'} />}
      />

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
    </UiListPage>
  );
}

export function ProductSettingsPageV2(p: V2RegisteredPageProps<ProductSettingsRouteState>) {
  const scope = useMemo(() => p.session.reads.createScope(`v2-product-settings:${p.principal.accountId}`), [p.session.reads, p.principal.accountId]);
  useEffect(() => () => scope.dispose(), [scope]);

  const allowedTabs = useMemo(() => {
    const cfg = p.configuration.routes.productSettings;
    if (!cfg) return PRODUCT_SETTING_TABS;
    const list = PRODUCT_SETTING_TABS.filter(t => cfg[t.key]);
    return list.length > 0 ? list : PRODUCT_SETTING_TABS;
  }, [p.configuration.routes.productSettings]);

  const [tab, setTab] = useState<ProductSettingTab>(() =>
    allowedTabs.some(t => t.key === p.initialRoute.tab) ? p.initialRoute.tab : allowedTabs[0]!.key,
  );
  const dirtyRef = useRef(false);
  const [pendingTab, setPendingTab] = useState<ProductSettingTab | null>(null);

  useEffect(() => {
    if (allowedTabs.some(t => t.key === p.initialRoute.tab)) {
      setTab(p.initialRoute.tab);
    }
  }, [p.initialRoute.tab, allowedTabs]);

  useEffect(() => {
    if (!p.registerLeaveGuard) return;
    p.registerLeaveGuard(() => ({ canLeave: !dirtyRef.current }));
    return () => p.registerLeaveGuard?.(() => ({ canLeave: true }));
  }, [p.registerLeaveGuard]);

  const onAccessFailure = useCallback((kind: 'unauthenticated' | 'forbidden') => {
    p.session.onAccessFailure({ kind });
  }, [p.session]);

  const selectTab = (next: ProductSettingTab) => {
    if (next === tab) return;
    if (dirtyRef.current) setPendingTab(next);
    else {
      setTab(next);
      p.onRouteChange({ tab: next });
    }
  };

  return (
    <UiListPage>
      <UiPageHeader
        title="商品设置"
        className="nj-settings-header-tabbed"
        actions={<UiButton onClick={() => { window.location.hash = '#products'; }}>返回商品信息</UiButton>}
      />
      <Tabs
        className="nj-theme nj-settings-arco-tabs"
        type="line"
        headerPadding={false}
        activeTab={tab}
        onChange={key => selectTab(key as ProductSettingTab)}
      >
        {allowedTabs.map(t => <Tabs.TabPane key={t.key} title={t.label} />)}
      </Tabs>
      <DictionaryManagerPanelV2
        key={tab}
        scope={scope}
        http={p.session.http}
        principal={p.principal}
        configuration={p.configuration}
        tab={tab}
        onAccessFailure={onAccessFailure}
        onDirtyChange={d => { dirtyRef.current = d; }}
      />
      <UiModal
        visible={pendingTab !== null}
        title="当前设置有未保存修改"
        width={400}
        onCancel={() => setPendingTab(null)}
        footer={
          <>
            <UiButton onClick={() => setPendingTab(null)}>继续编辑</UiButton>
            <UiButton
              type="primary"
              status="danger"
              onClick={() => {
                const next = pendingTab!;
                setPendingTab(null);
                dirtyRef.current = false;
                setTab(next);
                p.onRouteChange({ tab: next });
              }}
            >
              放弃并切换
            </UiButton>
          </>
        }
      >
        <p style={{ margin: 0 }}>刚才修改的字典内容还没保存，切换后会丢失。</p>
      </UiModal>
    </UiListPage>
  );
}

export function BarcodeSchemesPageV2(p: V2RegisteredPageProps<BarcodeSchemesRouteState>) {
  const scope = useMemo(() => p.session.reads.createScope(`v2-barcode-schemes:${p.principal.accountId}`), [p.session.reads, p.principal.accountId]);
  useEffect(() => () => scope.dispose(), [scope]);

  const onAccessFailure = useCallback((kind: 'unauthenticated' | 'forbidden') => {
    p.session.onAccessFailure({ kind });
  }, [p.session]);

  return (
    <UiListPage>
      <UiPageHeader
        title="条码方案"
        actions={<UiButton onClick={() => { window.location.hash = '#products'; }}>返回商品信息</UiButton>}
      />
      <BarcodeSchemesPanelV2
        scope={scope}
        http={p.session.http}
        {...(p.initialRoute.schemeId ? { initialSchemeId: p.initialRoute.schemeId } : {})}
        onAccessFailure={onAccessFailure}
      />
    </UiListPage>
  );
}
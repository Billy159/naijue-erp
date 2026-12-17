import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import type { Selection } from '../../../inventory/contracts.ts';
import { formatQuantity } from '../../../inventory/model.ts';
import { copyProductCode } from '../../../components/copy-product-code.ts';
import { LatestQuery } from '../../../loading/latest-query.ts';
import { categoryTreeIndex } from '../../../product-categories/tree-model.ts';
import type { CatalogueSettingsCategory } from '../../../product-settings/colors/contracts.ts';
import { createCatalogueSettingsHttpReader } from '../../../product-settings/colors/http-reader.ts';
import {
  emptyProductFilter,
  productFilterParameters,
  type ProductFilterDraft,
  type ProductManagementListPage,
  type ProductManagementListQuery,
  type ProductManagementPageSize,
} from '../../../products/contracts.ts';
import { createProductManagementHttpReader } from '../../../products/http-reader.ts';
import { canViewProductSupplier, canViewProductYear } from '../../../products/product-supplier-visibility.ts';
import { createProductManagementQuery, guardedProductManagementReader } from '../../../products/query-controller.ts';
import { HttpQueryError } from '../../../transport/http-query.ts';
import { createProductHttpReader } from '../../../transport/product-http-reader.ts';
import { createLazyV2Page, useIdlePreload } from '../../app/lazy-page.tsx';
import type { V2RegisteredPageProps } from '../../app/registry.ts';
import {
  UiAlertBar,
  UiButton,
  UiCellLink,
  UiDataTable,
  UiEmpty,
  UiFilterBar,
  UiFilterRegion,
  UiFilterSelect,
  UiListPage,
  UiPageHeader,
  UiPagination,
  UiProductPicker,
  type UiDataColumn,
  type UiFilterBarField,
  type UiFilterChoice,
} from '../../ui/index.ts';
import {
  isAccessDeniedError,
  readProductsErrorMessage,
  readProductsListSnapshot,
  saveProductsListSnapshot,
  useProductFilterCandidates,
  useProductManagementPicker,
} from './adapters.ts';
import type { DictModalTabKey } from './CataloguePanelsV2.tsx';
import { ProductCategorySidebarV2 } from './ProductCategorySidebarV2.tsx';

const ProductDictModalV2 = createLazyV2Page(
  () => import('./CataloguePanelsV2.tsx').then(m => m.ProductDictModalV2),
  { fallback: null },
);
const ProductWorkbenchDrawerV2 = createLazyV2Page(
  () => import('./ProductWorkbenchDrawerV2.tsx').then(m => m.ProductWorkbenchDrawerV2),
  { fallback: null },
);
import {
  SHAPE_LABEL_MAP,
  allowedShapeCodesForCategories,
  canMaintainProducts,
  collectCategorySubtreeIds,
  formatProductPrice,
  isKnownShapeCode,
  type ProductsRouteState,
} from './routes-core.ts';

type ProductManagementListItem = ProductManagementListPage['items'][number];

export function ProductsPageV2(p: V2RegisteredPageProps<ProductsRouteState>) {
  useIdlePreload([ProductWorkbenchDrawerV2]);
  const scope = useMemo(() => p.session.reads.createScope(`v2-products:${p.principal.accountId}`), [p.session.reads, p.principal.accountId]);
  useEffect(() => () => scope.dispose(), [scope]);

  const showSupplier = canViewProductSupplier(scope.identity);
  const showYear = canViewProductYear(scope.identity);
  const canCreate = canMaintainProducts(p.principal, p.configuration);

  const onAccessFailure = useCallback((kind: 'unauthenticated' | 'forbidden') => {
    p.session.onAccessFailure({ kind });
  }, [p.session]);

  const onHttpAccessFailure = useCallback((err: HttpQueryError) => {
    p.session.onAccessFailure({ kind: err.kind });
  }, [p.session]);

  const rawReader = useMemo(() => createProductManagementHttpReader(p.session.http), [p.session.http]);
  const reader = useMemo(() => guardedProductManagementReader(scope, rawReader, onHttpAccessFailure), [scope, rawReader, onHttpAccessFailure]);
  const productReader = useMemo(() => createProductHttpReader(p.session.http), [p.session.http]);
  const catalogueReader = useMemo(() => createCatalogueSettingsHttpReader(p.session.http), [p.session.http]);

  const [query] = useState(() => createProductManagementQuery(scope, reader));
  const listState = useSyncExternalStore(query.subscribe, query.getSnapshot, query.getSnapshot);

  // 恢复上次离开前的筛选、分页和左侧分类树状态
  const initialSnap = useMemo(() => readProductsListSnapshot(p.principal.accountId), [p.principal.accountId]);
  const [draft, setDraft] = useState<ProductFilterDraft>(() => initialSnap?.draft ?? emptyProductFilter());
  const [selectedTreeCatId, setSelectedTreeCatId] = useState<string | null>(() => initialSnap?.selectedTreeCatId ?? null);
  const [pageSize, setPageSize] = useState<ProductManagementPageSize>(() => initialSnap?.pageSize ?? 100);
  const [treeCollapsed, setTreeCollapsed] = useState<boolean>(() => initialSnap?.treeCollapsed ?? false);
  const [notice, setNotice] = useState<{ tone: 'info' | 'success' | 'warning'; text: string } | null>(null);

  // 分类树完整读取（同时服务左侧分类树 + 顶部多选分类筛选 + 建档台分类级联）
  const [categories, setCategories] = useState<readonly CatalogueSettingsCategory[]>([]);
  const [catLoading, setCatLoading] = useState(false);
  const [catalogueTick, setCatalogueTick] = useState(0);
  const [unfilteredTotal, setUnfilteredTotal] = useState<number | null>(null);

  const categoriesQuery = useMemo(
    () => new LatestQuery<Record<string, never>, { readonly items: readonly CatalogueSettingsCategory[] }>({
      scope,
      execute: read => catalogueReader.readCategories(read),
    }),
    [scope, catalogueReader],
  );
  useEffect(() => () => categoriesQuery.dispose(), [categoriesQuery]);

  const loadCategories = useCallback(async () => {
    if (!scope.active) return;
    setCatLoading(true);
    try {
      const outcome = await categoriesQuery.run({});
      if (!scope.active) return;
      if (outcome.status === 'success') setCategories(outcome.data.items);
      else if (outcome.status === 'error' && isAccessDeniedError(outcome.error)) onHttpAccessFailure(outcome.error);
    } finally {
      if (scope.active && categoriesQuery.getSnapshot().phase !== 'loading') setCatLoading(false);
    }
  }, [scope, categoriesQuery, onHttpAccessFailure]);

  useEffect(() => { void loadCategories(); }, [loadCategories, catalogueTick]);

  const categoryIndex = useMemo(() => categoryTreeIndex(categories), [categories]);
  const categoryMeta = useMemo(() => {
    const map = new Map<string, { label: string; parentLabel?: string }>();
    for (const c of categories) {
      const parentName = c.parentId ? categoryIndex.byId.get(c.parentId)?.name : undefined;
      map.set(c.id, { label: c.name, ...(parentName ? { parentLabel: parentName } : {}) });
    }
    return map;
  }, [categories, categoryIndex]);

  // 合拢字典弹窗 & 双栏建档台抽屉状态
  const [dictModal, setDictModal] = useState<{ visible: boolean; tab: DictModalTabKey }>({ visible: false, tab: 'colors' });
  const [drawerState, setDrawerState] = useState<ProductsRouteState>(p.initialRoute);
  const drawerDirtyRef = useRef(false);
  const drawerBusyBlockRef = useRef<{ readonly title: string; readonly reason: string } | null>(null);
  const onRouteChangeRef = useRef(p.onRouteChange);
  onRouteChangeRef.current = p.onRouteChange;
  const prevInitialRouteRef = useRef<ProductsRouteState | null>(null);

  useEffect(() => {
    if (prevInitialRouteRef.current === p.initialRoute) return;
    prevInitialRouteRef.current = p.initialRoute;
    if (!canCreate && p.initialRoute.mode === 'create') {
      setDrawerState({ mode: 'list' });
      onRouteChangeRef.current({ mode: 'list' });
      setNotice({ tone: 'warning', text: '当前账号无权新增商品。' });
      return;
    }
    setDrawerState(p.initialRoute);
  }, [p.initialRoute, canCreate]);

  useEffect(() => {
    if (!p.registerLeaveGuard) return;
    p.registerLeaveGuard(() => {
      if (drawerBusyBlockRef.current) {
        return {
          canLeave: false,
          blockedTitle: drawerBusyBlockRef.current.title,
          blockedReason: drawerBusyBlockRef.current.reason,
        };
      }
      if (drawerDirtyRef.current) {
        return {
          canLeave: false,
          forceDiscard: () => {
            drawerDirtyRef.current = false;
            setDrawerState({ mode: 'list' });
          },
        };
      }
      return { canLeave: true };
    });
    return () => p.registerLeaveGuard?.(() => ({ canLeave: true }));
  }, [p.registerLeaveGuard]);

  const showToast = useCallback((text: string, tone: 'info' | 'success' | 'warning' = 'info') => {
    setNotice({ tone, text });
    window.setTimeout(() => {
      setNotice(prev => (prev?.text === text ? null : prev));
    }, 3000);
  }, []);

  const candidates = useProductFilterCandidates({
    reader,
    scope,
    showYear,
    showSupplier,
    refreshTick: catalogueTick,
    denied: onHttpAccessFailure,
  });

  const picker = useProductManagementPicker({
    reader,
    productReader,
    scope,
    selected: draft.product,
    onBatchFeedback: msg => showToast(msg, 'warning'),
    denied: onHttpAccessFailure,
  });

  const buildFilterParams = useCallback((nextDraft: ProductFilterDraft) => {
    const base = productFilterParameters(nextDraft);
    const expandedCategoryIds = nextDraft.category.length > 0 && categories.length > 0
      ? [...new Set(nextDraft.category.flatMap(sel => collectCategorySubtreeIds(categoryIndex, sel.id)))]
      : base.categoryIds;
    return {
      ...base,
      categoryIds: expandedCategoryIds,
      ...(!showSupplier ? { supplierIds: [] } : {}),
      ...(!showYear ? { years: [] } : {}),
    };
  }, [categories.length, categoryIndex, showSupplier, showYear]);

  const persistSnapshot = useCallback((nextDraft: ProductFilterDraft, nextTreeId: string | null, nextPage: number, nextSize: ProductManagementPageSize, nextCollapsed: boolean) => {
    saveProductsListSnapshot(p.principal.accountId, {
      draft: nextDraft,
      selectedTreeCatId: nextTreeId,
      page: nextPage,
      pageSize: nextSize,
      treeCollapsed: nextCollapsed,
    });
  }, [p.principal.accountId]);

  const runListQuery = useCallback((nextQuery?: ProductManagementListQuery, meta?: { draft?: ProductFilterDraft; treeCatId?: string | null; collapsed?: boolean }) => {
    const effDraft = meta?.draft ?? draft;
    const effTreeId = meta?.treeCatId !== undefined ? meta.treeCatId : selectedTreeCatId;
    const effCollapsed = meta?.collapsed !== undefined ? meta.collapsed : treeCollapsed;
    const target: ProductManagementListQuery = nextQuery ?? {
      filter: buildFilterParams(effDraft),
      page: 1,
      pageSize,
    };
    persistSnapshot(effDraft, effTreeId, target.page, target.pageSize, effCollapsed);
    void query.run(target);
  }, [buildFilterParams, draft, selectedTreeCatId, treeCollapsed, pageSize, persistSnapshot, query]);

  // 初始查询（按恢复的快照）
  const mountedRef = useRef(false);
  useEffect(() => {
    mountedRef.current = true;
    queueMicrotask(() => {
      if (mountedRef.current && scope.active) {
        const snapDraft = initialSnap?.draft ?? emptyProductFilter();
        const snapPage = initialSnap?.page ?? 1;
        const snapSize = initialSnap?.pageSize ?? 100;
        void query.run({ filter: buildFilterParams(snapDraft), page: snapPage, pageSize: snapSize });
      }
    });
    return () => {
      mountedRef.current = false;
      query.cancel();
      queueMicrotask(() => { if (!mountedRef.current) query.dispose(); });
    };
  }, [query, scope]);

  // 点击左侧纯白分类树：同步写入顶部「商品分类」多选并立即查询
  const handleSelectTreeCategory = (catId: string | null) => {
    setSelectedTreeCatId(catId);
    const cat = catId ? categoryIndex.byId.get(catId) : null;
    const nextDraft: ProductFilterDraft = {
      ...draft,
      category: cat ? [{ id: cat.id, label: cat.name }] : [],
    };
    setDraft(nextDraft);
    runListQuery({
      filter: buildFilterParams(nextDraft),
      page: 1,
      pageSize,
    }, { draft: nextDraft, treeCatId: catId });
  };

  const handleReset = () => {
    const clean = emptyProductFilter();
    setDraft(clean);
    setSelectedTreeCatId(null);
    runListQuery({ filter: buildFilterParams(clean), page: 1, pageSize }, { draft: clean, treeCatId: null });
  };

  const openDrawer = (next: ProductsRouteState) => {
    setDrawerState(next);
    onRouteChangeRef.current(next);
  };

  const openProduct = (id: string) => {
    openDrawer({ mode: 'view', id });
  };

  const handleCatalogueChanged = useCallback(() => {
    setCatalogueTick(t => t + 1);
    runListQuery();
  }, [runListQuery]);

  // 多级分类多选下拉选项（保持树顺序 + 展示父分类 meta，和库存状况表一致）
  const categoryChoices: UiFilterChoice[] = useMemo(() => {
    const out: UiFilterChoice[] = [];
    const visit = (parentId: string | null, prefix: string) => {
      for (const item of categoryIndex.children.get(parentId) ?? []) {
        out.push({
          value: item.id,
          label: item.name,
          ...(prefix ? { meta: prefix, search: `${prefix} ${item.name}` } : { search: item.name }),
        });
        visit(item.id, prefix ? `${prefix} / ${item.name}` : item.name);
      }
    };
    visit(null, '');
    return out;
  }, [categoryIndex]);

  const yearChoices: UiFilterChoice[] = useMemo(() => candidates.years.map(x => ({ value: x.id, label: x.label })), [candidates.years]);
  const seasonChoices: UiFilterChoice[] = useMemo(() => candidates.seasons.map(x => ({ value: x.id, label: x.label })), [candidates.seasons]);
  const supplierChoices: UiFilterChoice[] = useMemo(() => candidates.suppliers.map(x => ({ value: x.id, label: x.label, search: x.label })), [candidates.suppliers]);
  const fitChoices: UiFilterChoice[] = useMemo(() => candidates.fits.map(x => ({ value: x.id, label: x.label })), [candidates.fits]);
  const thicknessChoices: UiFilterChoice[] = useMemo(() => candidates.thicknesses.map(x => ({ value: x.id, label: x.label })), [candidates.thicknesses]);

  const shapeChoices: UiFilterChoice[] = useMemo(() => {
    const allowed = allowedShapeCodesForCategories(draft.category, categoryMeta);
    return candidates.shapes
      .filter(item => !allowed || allowed.has(item.id) || !isKnownShapeCode(item.id))
      .map(item => ({ value: item.id, label: SHAPE_LABEL_MAP.get(item.id) ?? item.label }));
  }, [candidates.shapes, draft.category, categoryMeta]);

  const toSelections = (ids: readonly string[], source: readonly { id: string; label: string }[]): Selection[] => {
    const map = new Map(source.map(x => [x.id, x.label]));
    return ids.map(id => ({ id, label: map.get(id) ?? id }));
  };

  // 主行精简为商品、年份、季节（左侧分类树负责高频单选浏览）；多选分类与供应商/版型/厚薄/领型裤型收进高级筛选
  const primaryFields = useMemo<UiFilterBarField[]>(() => {
    const fields: UiFilterBarField[] = [
      {
        key: 'product',
        label: '商品',
        render: id => (
          <UiProductPicker
            id={id}
            products={picker.products}
            value={draft.product.map(x => x.id)}
            historyKey={`products-v2:${p.principal.accountId}`}
            placeholder="款号 / 名称 / 粘贴多款号"
            searchPage={picker.searchPage}
            resolveBatchCodes={picker.resolveBatchCodes}
            readDetail={picker.readDetail}
            onChange={ids => {
              const next = ids.map(pid => {
                const hit = picker.cacheRef.current.get(pid);
                const old = draft.product.find(x => x.id === pid);
                return { id: pid, label: hit?.styleCode || old?.label || pid };
              });
              setDraft(prev => ({ ...prev, product: next }));
            }}
          />
        ),
      },
    ];
    if (showYear) {
      fields.push({
        key: 'year',
        label: '年份',
        render: id => (
          <UiFilterSelect
            id={id}
            label="年份"
            placeholder="全部年份"
            allLabel="全部年份"
            value={draft.year.map(x => x.id)}
            choices={yearChoices}
            onChange={ids => setDraft(prev => ({ ...prev, year: toSelections(ids, candidates.years) }))}
          />
        ),
      });
    }
    fields.push({
      key: 'season',
      label: '季节',
      render: id => (
        <UiFilterSelect
          id={id}
          label="季节"
          placeholder="全部季节"
          allLabel="全部季节"
          value={draft.season.map(x => x.id)}
          choices={seasonChoices}
          onChange={ids => setDraft(prev => ({ ...prev, season: toSelections(ids, candidates.seasons) }))}
        />
      ),
    });
    return fields;
  }, [picker, draft, p.principal.accountId, showYear, yearChoices, seasonChoices, candidates]);

  const advancedFields = useMemo<UiFilterBarField[]>(() => {
    const fields: UiFilterBarField[] = [
      {
        key: 'category',
        label: '商品分类（多选）',
        active: draft.category.length > 1 || (draft.category.length === 1 && (treeCollapsed || !selectedTreeCatId)),
        render: id => (
          <UiFilterSelect
            id={id}
            label="商品分类（多选）"
            placeholder="全部分类"
            allLabel="全部分类"
            value={draft.category.map(x => x.id)}
            choices={categoryChoices}
            onChange={ids => {
              const nextCats = ids.map(cid => ({ id: cid, label: categoryIndex.byId.get(cid)?.name ?? cid }));
              setDraft(prev => ({ ...prev, category: nextCats }));
              setSelectedTreeCatId(nextCats.length === 1 ? nextCats[0]!.id : null);
            }}
          />
        ),
      },
    ];
    if (showSupplier) {
      fields.push({
        key: 'supplier',
        label: '供应商',
        active: draft.supplier.length > 0,
        render: id => (
          <UiFilterSelect
            id={id}
            label="供应商"
            placeholder="全部供应商"
            allLabel="全部供应商"
            value={draft.supplier.map(x => x.id)}
            choices={supplierChoices}
            onChange={ids => setDraft(prev => ({ ...prev, supplier: toSelections(ids, candidates.suppliers) }))}
          />
        ),
      });
    }
    fields.push(
      {
        key: 'fit',
        label: '版型',
        active: draft.fit.length > 0,
        render: id => (
          <UiFilterSelect
            id={id}
            label="版型"
            placeholder="全部版型"
            allLabel="全部版型"
            value={draft.fit.map(x => x.id)}
            choices={fitChoices}
            onChange={ids => setDraft(prev => ({ ...prev, fit: toSelections(ids, candidates.fits) }))}
          />
        ),
      },
      {
        key: 'thickness',
        label: '厚薄',
        active: draft.thickness.length > 0,
        render: id => (
          <UiFilterSelect
            id={id}
            label="厚薄"
            placeholder="全部厚薄"
            allLabel="全部厚薄"
            value={draft.thickness.map(x => x.id)}
            choices={thicknessChoices}
            onChange={ids => setDraft(prev => ({ ...prev, thickness: toSelections(ids, candidates.thicknesses) }))}
          />
        ),
      },
      {
        key: 'shape',
        label: '领型 / 裤型',
        active: draft.shape.length > 0,
        render: id => (
          <UiFilterSelect
            id={id}
            label="领型 / 裤型"
            placeholder="全部领型 / 裤型"
            allLabel="全部领型 / 裤型"
            value={draft.shape.map(x => x.id)}
            choices={shapeChoices}
            onChange={ids => setDraft(prev => ({ ...prev, shape: ids.map(code => ({ id: code, label: SHAPE_LABEL_MAP.get(code) ?? code })) }))}
          />
        ),
      },
    );
    return fields;
  }, [showSupplier, draft, treeCollapsed, selectedTreeCatId, categoryChoices, categoryIndex, supplierChoices, fitChoices, thicknessChoices, shapeChoices, candidates]);

  // 严格恢复线上习惯：点款号一键复制，点右侧「编辑 / 查看」进入双栏建档台
  const columns = useMemo<readonly UiDataColumn<ProductManagementListItem>[]>(() => {
    const cols: UiDataColumn<ProductManagementListItem>[] = [
      {
        key: 'code',
        header: '款号',
        headerClassName: 'nj-col-code',
        className: 'nj-col-code',
        render: row => (
          <button
            type="button"
            className="nj-prod-code-copy"
            title="点击复制款号"
            onClick={e => {
              e.stopPropagation();
              void copyProductCode(row.code, msg => showToast(msg, 'success'));
            }}
          >
            <span>{row.code}</span>
            <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
              <rect x="9" y="9" width="13" height="13" rx="2" />
              <path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1" />
            </svg>
          </button>
        ),
      },
      {
        key: 'name',
        header: '商品名称',
        headerClassName: 'nj-col-name',
        className: 'nj-col-name',
        render: row => <span className="nj-prod-ellipsis nj-prod-name-text" title={row.name}>{row.name}</span>,
      },
      {
        key: 'category',
        header: '商品分类',
        headerClassName: 'nj-col-category',
        className: 'nj-col-category',
        render: row => <span title={row.categoryLabel ?? ''}>{row.categoryLabel ?? '—'}</span>,
      },
      {
        key: 'yearSeason',
        header: showYear ? '年份 / 季节' : '季节',
        headerClassName: 'nj-col-season',
        className: 'nj-col-season',
        render: row => [showYear ? row.year : null, row.seasonLabel].filter(Boolean).join(' / ') || '—',
      },
    ];
    if (showSupplier) {
      cols.push({
        key: 'supplier',
        header: '供应商',
        headerClassName: 'nj-col-supplier',
        className: 'nj-col-supplier',
        render: row => <span className="nj-prod-ellipsis nj-prod-supplier-text" title={row.supplierLabel ?? ''}>{row.supplierLabel ?? '—'}</span>,
      });
    }
    cols.push(
      {
        key: 'fit',
        header: '版型',
        headerClassName: 'nj-col-fit',
        className: 'nj-col-fit',
        render: row => row.fits.map(f => f.label).join('、') || '—',
      },
      {
        key: 'thickness',
        header: '厚薄',
        headerClassName: 'nj-col-thickness',
        className: 'nj-col-thickness',
        render: row => row.thickness ?? '—',
      },
      {
        key: 'retailPrice',
        header: '零售价',
        headerClassName: 'nj-align-right nj-col-price',
        className: 'nj-tabular nj-align-right nj-col-price',
        render: row => formatProductPrice(row.retailPrice),
      },
      {
        key: 'totalStock',
        header: '总库存',
        headerClassName: 'nj-align-right nj-col-stock',
        className: 'nj-tabular nj-align-right nj-col-stock',
        render: row => (row.totalStock === null ? '未知' : formatQuantity(row.totalStock)),
      },
      {
        key: 'actions',
        header: '操作',
        headerClassName: 'nj-sticky-action-th',
        className: 'nj-sticky-action-td',
        render: row => (
          <UiCellLink onClick={e => { e.stopPropagation(); openProduct(row.id); }}>
            查看
          </UiCellLink>
        ),
      },
    );
    return cols;
  }, [showYear, showSupplier, canCreate, showToast]);

  const success = listState.success;
  const data = success?.data;
  const busy = listState.phase === 'loading';

  useEffect(() => {
    if (!success) return;
    const f = success.parameters.filter;
    const isUnfiltered = !f.productIds.length
      && !f.categoryIds.length
      && !f.years.length
      && !f.seasonIds.length
      && !f.supplierIds.length
      && !f.fitIds.length
      && !f.thicknesses.length
      && !f.shapeCodes.length;
    if (isUnfiltered) setUnfilteredTotal(success.data.exactTotal);
  }, [success]);

  const allProductsCount = useMemo(() => {
    if (unfilteredTotal !== null) return unfilteredTotal;
    if (categories.length === 0) return null;
    let hasNum = false;
    let sum = 0;
    for (const c of categories) {
      if (c.productCount !== null) {
        hasNum = true;
        sum += c.productCount;
      }
    }
    return hasNum ? sum : null;
  }, [unfilteredTotal, categories]);
  const currentFilterJson = JSON.stringify(buildFilterParams(draft));
  const appliedFilterJson = success ? JSON.stringify(success.parameters.filter) : null;
  const filterChanged = Boolean(appliedFilterJson && currentFilterJson !== appliedFilterJson);

  return (
    <UiListPage>
      <UiPageHeader
        title="商品信息"
        actions={
          <div className="nj-prod-head-actions">
            {treeCollapsed ? (
              <UiButton
                onClick={() => {
                  setTreeCollapsed(false);
                  persistSnapshot(draft, selectedTreeCatId, data?.page ?? 1, pageSize, false);
                }}
              >
                展开分类树
              </UiButton>
            ) : null}
            <UiButton onClick={() => setDictModal({ visible: true, tab: 'colors' })}>
              字典与条码方案
            </UiButton>
            {canCreate ? (
              <UiButton type="primary" onClick={() => openDrawer({ mode: 'create' })}>
                + 新增商品
              </UiButton>
            ) : null}
          </div>
        }
      />

      <div className="nj-prod-split">
        {!treeCollapsed ? (
          <ProductCategorySidebarV2
            scope={scope}
            http={p.session.http}
            principal={p.principal}
            configuration={p.configuration}
            categories={categories}
            loading={catLoading}
            totalProducts={allProductsCount}
            selectedCategoryId={selectedTreeCatId}
            onSelectCategory={handleSelectTreeCategory}
            onCollapse={() => {
              setTreeCollapsed(true);
              persistSnapshot(draft, selectedTreeCatId, data?.page ?? 1, pageSize, true);
            }}
            onCatalogueChanged={handleCatalogueChanged}
            onAccessFailure={onAccessFailure}
          />
        ) : null}

        <div className="nj-prod-main">
          <UiFilterRegion aria-label="商品筛选条件">
            <UiFilterBar
              fields={primaryFields}
              advancedFields={advancedFields}
              {...(filterChanged ? { actionHint: '筛选条件已修改，点击查询生效' } : {})}
              onQuery={() => runListQuery()}
              onReset={handleReset}
            />

            {notice || listState.phase === 'error' ? (
              <div className="nj-prod-alerts">
                {notice ? (
                  <UiAlertBar tone={notice.tone} label={notice.tone === 'success' ? '提示' : notice.tone === 'warning' ? '提醒' : '状态'}>
                    {notice.text}
                  </UiAlertBar>
                ) : null}
                {listState.phase === 'error' ? (
                  <UiAlertBar
                    tone="danger"
                    label="读取失败"
                    actions={<UiButton type="text" onClick={() => runListQuery(listState.request?.parameters)}>重试</UiButton>}
                  >
                    {readProductsErrorMessage(listState.error, '商品列表读取失败，请重试。')}
                  </UiAlertBar>
                ) : null}
              </div>
            ) : null}
          </UiFilterRegion>

          <UiDataTable<ProductManagementListItem>
            ariaLabel="商品信息列表"
            tableClassName="nj-prod-list-table"
            rows={data?.items ?? []}
            columns={columns}
            rowKey={r => r.id}
            loading={busy}
            isRowInteractive={() => true}
            onRowClick={row => openProduct(row.id)}
            empty={
              <UiEmpty
                message="暂无符合条件的商品"
                actions={<UiButton onClick={handleReset}>重置筛选</UiButton>}
              />
            }
          />

          <UiPagination
            total={data?.exactTotal ?? 0}
            current={data?.page ?? 1}
            pageSize={data?.pageSize ?? pageSize}
            pageSizes={[100, 200, 500]}
            unit="款"
            onPageChange={nextPage => {
              if (!busy && success) runListQuery({ ...success.parameters, page: nextPage });
            }}
            onPageSizeChange={nextSize => {
              if (!busy && (nextSize === 100 || nextSize === 200 || nextSize === 500)) {
                setPageSize(nextSize);
                if (success) runListQuery({ ...success.parameters, page: 1, pageSize: nextSize });
              }
            }}
          />
        </div>
      </div>

      {/* 合拢字典弹窗（颜色 / 尺码组 / 版型 / 季节 / 条码方案） */}
      {dictModal.visible ? (
        <ProductDictModalV2
          visible={dictModal.visible}
          initialTab={dictModal.tab}
          scope={scope}
          http={p.session.http}
          principal={p.principal}
          configuration={p.configuration}
          onAccessFailure={onAccessFailure}
          onCatalogueChanged={handleCatalogueChanged}
          onClose={() => setDictModal(prev => ({ ...prev, visible: false }))}
        />
      ) : null}

      {/* 四页签建档 / 只读查看抽屉 */}
      {drawerState.mode !== 'list' ? (
        <ProductWorkbenchDrawerV2
          visible
          mode={drawerState.mode}
          productId={drawerState.mode === 'view' || drawerState.mode === 'edit' ? drawerState.id : null}
          reads={p.session.reads}
          http={p.session.http}
          principal={p.principal}
          configuration={p.configuration}
          categories={categories}
          onAccessFailure={onAccessFailure}
          onDirtyChange={d => { drawerDirtyRef.current = d; }}
          onBusyReasonChange={b => { drawerBusyBlockRef.current = b; }}
          onSaved={() => {
            const wasEdit = drawerState.mode === 'edit';
            drawerDirtyRef.current = false;
            drawerBusyBlockRef.current = null;
            openDrawer({ mode: 'list' });
            if (wasEdit && success) {
              runListQuery({ ...success.parameters });
            } else {
              runListQuery();
            }
            void loadCategories();
            showToast('商品档案已保存。', 'success');
          }}
          onCatalogueChanged={handleCatalogueChanged}
          {...(drawerState.mode === 'view' && canCreate ? { onSwitchToEdit: () => openDrawer({ mode: 'edit', id: drawerState.id }) } : {})}
          onClose={() => {
            drawerDirtyRef.current = false;
            drawerBusyBlockRef.current = null;
            openDrawer({ mode: 'list' });
          }}
        />
      ) : null}
    </UiListPage>
  );
}

import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from 'react';
import { Cascader, Select, Tabs, Tag, type SelectProps } from '@arco-design/web-react';
import { BARCODE_SCHEMES } from '../../../../../../packages/application/src/barcode-generation.ts';
import { CATALOGUE_PRICE_KEYS, type CataloguePriceKey } from '../../../../../../packages/application/src/catalogue-price-input.ts';
import type { ProductPriceDetails } from '../../../../../../packages/application/src/product-details-query-ports.ts';
import { entityId } from '../../../../../../packages/domain/src/values.ts';
import type { AuthenticationPrincipal } from '../../../authentication/contracts.ts';
import { copyProductCode } from '../../../components/copy-product-code.ts';
import type { ProductBasics, ProductImages, ProductSpecifications } from '../../../inventory/product-contracts.ts';
import { LatestQuery } from '../../../loading/latest-query.ts';
import type { ReadContext, ReadScope } from '../../../loading/read-scope.ts';
import type { CatalogueMaintenanceResult } from '../../../product-settings/catalogue-maintenance-http-client.ts';
import type { CatalogueSettingsCategory, CatalogueSettingsEntry } from '../../../product-settings/colors/contracts.ts';
import { createCatalogueSettingsHttpReader } from '../../../product-settings/colors/http-reader.ts';
import type { DictionarySizeGroup } from '../../../product-settings/size-groups/contracts.ts';
import { createDictionaryHttpReader } from '../../../product-settings/size-groups/http-reader.ts';
import type { ProductionHostConfiguration } from '../../../production-host/configuration.ts';
import type {
  ProductBarcodeInput,
  ProductEditorDraft,
  ProductMaintenanceCandidateKind,
  ProductMaintenanceDetailV2,
  ProductMaintenanceReader,
  ProductWriteValuesV2,
} from '../../../products/product-editor-contracts.ts';
import { ProductEditorController, actualSpecSelection, hasUnresolvedSpecSelection } from '../../../products/product-editor-state.ts';
import {
  createProductEditorMediaHttpReader,
  createProductMaintenanceHttpClientV2,
  createProductMaintenanceHttpReaderV2,
  createProductMediaUploadHttpClient,
} from '../../../products/product-maintenance-http-client.ts';
import { createProductFullPageHttpReader } from '../../../products/product-page-http-reader.ts';
import { productRequiredFeedback } from '../../../products/product-required-feedback.ts';
import {
  canViewConfidentialProductPrices,
  canViewProductSupplier,
  canViewProductYear,
} from '../../../products/product-supplier-visibility.ts';
import { createProductHttpReader } from '../../../transport/product-http-reader.ts';
import type { HttpQueryError, HttpQueryOptions } from '../../../transport/http-query.ts';
import {
  UiAlertBar,
  UiButton,
  UiFilterInput,
  UiMoneyInput,
  UiSwitch,
  UiSegmented,
  UiDataTable,
  UiDrawer,
  UiModal,
  UiSelect,
  UiStatusTag,
  type UiDataColumn,
  type UiSelectChoice,
} from '../../ui/index.ts';
import {
  clearPendingProductCommand,
  isAccessDeniedError,
  readPendingProductCommand,
  readProductsErrorMessage,
  retainPendingProductCommand,
} from './adapters.ts';
import { BarcodeSchemeDetailModalV2, DictionaryEntryModalV2, buildCatalogueCapability } from './CataloguePanelsV2.tsx';
import { ProductEditorBarcodesPanelV2, ProductReadOnlyBarcodesPanelV2 } from './ProductBarcodesStockV2.tsx';
import { MobileColorPhotosPanelV2, RetouchedPhotosPanelV2, useV2EditorMedia, type MobilePhotoSummary } from './ProductMediaPanelsV2.tsx';
import {
  PRODUCT_PRICE_FIELDS,
  PRODUCT_THICKNESS_OPTIONS,
  canMaintainProductMedia,
  canMaintainProducts,
  extractDefaultSystemItemCode,
  formatProductPrice,
  isSuitCategoryPath,
  parsePastedPrices,
  resolveColorSwatchHex,
  resolveDefaultBarcodeSchemeId,
  shapeOptionsForCategoryPath,
  validateCreateRequiredFields,
  validateEditRequiredFields,
  historicalEmptyFields,
} from './routes-core.ts';

type DrawerTab = 'main' | 'specs' | 'prices' | 'images';
type MediaSubTab = 'retouched' | 'mobile';
function ProductCodeCopy({ code }: { code: string }) {
  const [copied, setCopied] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null), generation = useRef(0);
  useEffect(() => () => { generation.current++; if (timer.current) clearTimeout(timer.current); }, []);
  return <button type="button" className={`nj-prod-copy-icon${copied ? ' is-copied' : ''}`} aria-label={copied ? '已复制款号' : '复制款号'} title={copied ? '已复制款号' : '复制款号'} onClick={() => {
    const gen = ++generation.current;
    void copyProductCode(code, (_msg, ok) => { if (!ok || gen !== generation.current) return; if (timer.current) clearTimeout(timer.current); setCopied(true); timer.current = setTimeout(() => setCopied(false), 1600); });
  }}>{copied ? <svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M3.5 8.5 6.5 11.5 12.5 4.5" /></svg> : <svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><rect x="5.5" y="5.5" width="8" height="8" rx="1.5" /><path d="M10.5 5.5V3.5A1.5 1.5 0 0 0 9 2H3.5A1.5 1.5 0 0 0 2 3.5V9a1.5 1.5 0 0 0 1.5 1.5h2" /></svg>}</button>;
}
function ProductField({ className, error, children }: { className: string; error: boolean; children: ReactNode }) {
  return <div className={`${className} nj-field-err-wrap${error ? ' is-field-error' : ''}`}>{children}{error ? <span role="alert" className="nj-err-bubble nj-err-bubble--bottom nj-err-bubble--left">此项为必填，请补齐</span> : null}</div>;
}
const CORE_PRICE_FIELDS = PRODUCT_PRICE_FIELDS.filter(f => f.primary);
const WHOLESALE_PRICE_FIELDS = PRODUCT_PRICE_FIELDS.filter(f => !f.primary);
function mergeMapValues<V>(
  setter: React.Dispatch<React.SetStateAction<ReadonlyMap<string, V>>>,
  pairs: readonly (readonly [string, V])[],
) {
  if (!pairs.length) return;
  setter(prev => {
    let changed = false;
    const next = new Map(prev);
    for (const [k, v] of pairs) {
      if (next.get(k) !== v) { next.set(k, v); changed = true; }
    }
    return changed ? next : prev;
  });
}

const POPUP_ALIGN = { bottom: 4, top: 4 } as const;
const EMPTY_CODE_MAP: ReadonlyMap<string, string | null> = new Map();

const newReqKey = () =>
  typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
    ? crypto.randomUUID()
    : `prod-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;

const defaultYear = () => new Date().getFullYear();

const emptyWriteValues = (): ProductWriteValuesV2 => ({
  productCode: '',
  name: '',
  categoryId: '',
  supplierId: null,
  seasonIds: [],
  sizeGroupId: '',
  year: defaultYear(),
  systemItemCode: null,
  thickness: null,
  collarPantsType: null,
  defaultBarcodeSchemeId: null,
  enabled: true,
  prices: Object.fromEntries(CATALOGUE_PRICE_KEYS.map(k => [k, null])) as ProductWriteValuesV2['prices'],
});

interface CascaderNode {
  value: string;
  label: string;
  children?: CascaderNode[];
}

function buildCategoryCascaderOptions(rows: readonly CatalogueSettingsCategory[]): CascaderNode[] {
  const byId = new Map<string, CascaderNode>();
  for (const row of rows) byId.set(row.id, { value: row.id, label: row.name });
  const roots: CascaderNode[] = [];
  for (const row of rows) {
    const node = byId.get(row.id)!;
    if (row.parentId && byId.has(row.parentId)) {
      const parent = byId.get(row.parentId)!;
      (parent.children ??= []).push(node);
    } else {
      roots.push(node);
    }
  }
  return roots;
}

function resolveCategoryIdPath(rows: readonly CatalogueSettingsCategory[], targetId: string): string[] {
  if (!targetId) return [];
  const byId = new Map(rows.map(r => [r.id, r]));
  const path: string[] = [];
  let cur: string | null = targetId;
  while (cur && !path.includes(cur)) {
    path.unshift(cur);
    cur = byId.get(cur)?.parentId ?? null;
  }
  return path;
}

function resolveCategoryNamePath(rows: readonly CatalogueSettingsCategory[], targetId: string): string[] {
  if (!targetId) return [];
  const byId = new Map(rows.map(r => [r.id, r]));
  const names: string[] = [];
  let cur: string | null = targetId;
  const seen = new Set<string>();
  while (cur && !seen.has(cur)) {
    seen.add(cur);
    const hit = byId.get(cur);
    if (!hit) break;
    names.unshift(hit.name);
    cur = hit.parentId;
  }
  return names;
}

/* =========================================================
 * 远程搜索 + 滚动加载更多下拉（用于供应商单选 & 颜色/版型/季节多选）
 * 100% 复用 /v2/ nj-select 视觉与 nj-select-panel 弹层
 * ========================================================= */
function RemoteCandidateSelect(p: {
  scope: ReadScope;
  reader: ProductMaintenanceReader;
  kind: ProductMaintenanceCandidateKind;
  mode: 'single' | 'multiple';
  ariaLabel: string;
  placeholder: string;
  value: string | readonly string[];
  labels: ReadonlyMap<string, string>;
  disabled?: boolean;
  refreshTick?: number;
  showColorSwatch?: boolean;
  showCode?: boolean;
  popupPosition?: 'bl' | 'br';
  onLabels: (pairs: readonly (readonly [string, string])[]) => void;
  onCodes?: (pairs: readonly (readonly [string, string | null])[]) => void;
  onChange: (next: string[]) => void;
  denied: (err: HttpQueryError) => void;
}) {
  const [open, setOpen] = useState(false);
  const [items, setItems] = useState<readonly { id: string; name: string; code: string | null }[]>([]);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(1);
  const [loading, setLoading] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const abortRef = useRef<AbortController | null>(null);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const queryRef = useRef('');

  const load = useCallback((q: string, nextPage: number, append: boolean) => {
    if (!p.scope.active) return;
    abortRef.current?.abort();
    const ac = new AbortController();
    abortRef.current = ac;
    const signal = AbortSignal.any([p.scope.signal, ac.signal]);
    if (append) setLoadingMore(true);
    else setLoading(true);
    void p.reader.readCandidates({
      parameters: { kind: p.kind, search: q.trim(), page: nextPage, pageSize: 100 },
      signal,
      identity: p.scope.identity,
      routeInstanceId: p.scope.routeInstanceId,
      entityId: null,
    }).then(res => {
      if (signal.aborted) return;
      queryRef.current = q.trim();
      setPage(nextPage);
      setTotal(res.total);
      p.onLabels(res.items.map(it => [it.id, it.name] as const));
      p.onCodes?.(res.items.map(it => [it.id, it.code ?? null] as const));
      setItems(prev => {
        const mapped = res.items.map(it => ({ id: it.id, name: it.name, code: it.code ?? null }));
        if (!append) return mapped;
        const seen = new Set(prev.map(x => x.id));
        return [...prev, ...mapped.filter(x => !seen.has(x.id))];
      });
    }).catch(err => {
      if (!signal.aborted && isAccessDeniedError(err)) p.denied(err);
    }).finally(() => {
      if (abortRef.current === ac) {
        setLoading(false);
        setLoadingMore(false);
      }
    });
  }, [p.scope, p.reader, p.kind, p.onLabels, p.onCodes, p.denied]);

  useEffect(() => {
    if (!open) {
      abortRef.current?.abort();
      if (timerRef.current) clearTimeout(timerRef.current);
      return;
    }
    load('', 1, false);
    return () => {
      abortRef.current?.abort();
      if (timerRef.current) clearTimeout(timerRef.current);
    };
  }, [open, load, p.refreshTick]);

  const hasMore = items.length < total;
  const optionMap = useMemo(() => {
    const map = new Map<string, string>();
    const selectedIds = Array.isArray(p.value) ? p.value : (p.value ? [p.value] : []);
    for (const id of selectedIds) map.set(id, p.labels.get(id) ?? id);
    for (const it of items) map.set(it.id, it.name);
    return map;
  }, [items, p.value, p.labels]);

  const isMulti = p.mode === 'multiple';
  return (
    <div className={`nj-theme nj-filter-control${p.showColorSwatch ? ' nj-prod-color-select' : ''}`}>
      <Select
        className={`nj-theme nj-select${isMulti ? ' nj-prod-multiselect' : ''}`}
        {...(isMulti ? { mode: 'multiple' as const } : {})}
        suffixIcon={
          <svg className={`nj-original-caret${open ? ' is-open' : ''}`} width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <path d={open ? 'm6 15 6-6 6 6' : 'm6 9 6 6 6-6'} />
          </svg>
        }
        {...(p.showColorSwatch ? { renderTag: (tag: Parameters<NonNullable<SelectProps['renderTag']>>[0]) => {
          const key = String(tag.value);
          if (key === '__arco_value_tag_placeholder' || !optionMap.has(key)) {
            return <Tag className="arco-select-tag" closable={false}>{tag.label}</Tag>;
          }
          const label = optionMap.get(key) ?? key;
          return <Tag className="arco-select-tag" closable={tag.closable} onClose={tag.onClose}><span className="nj-prod-color-cell"><span className="nj-prod-swatch-dot" style={{ background: resolveColorSwatchHex(label) }} aria-hidden="true" /><span>{label}</span></span></Tag>;
        } } : {})}
        aria-label={p.ariaLabel}
        placeholder={p.placeholder}
        disabled={Boolean(p.disabled)}
        allowClear
        showSearch={isMulti ? { retainInputValueWhileSelect: true } : true}
        filterOption={false}
        animation={false}
        loading={loading}
        value={(isMulti ? (p.value as readonly string[]) : ((p.value as string) || undefined)) as any}
        onVisibleChange={setOpen}
        onSearch={(q, reason) => {
          if (reason && reason !== 'manual') return;
          if (timerRef.current) clearTimeout(timerRef.current);
          timerRef.current = setTimeout(() => load(q, 1, false), 150);
        }}
        onPopupScroll={el => {
          if (!el || !hasMore || loading || loadingMore) return;
          if (el.scrollTop + el.clientHeight >= el.scrollHeight - 36) {
            load(queryRef.current, page + 1, true);
          }
        }}
        triggerProps={{
          className: 'nj-popup',
          classNames: 'nj-instant',
          duration: 0,
          popupAlign: POPUP_ALIGN,
          position: p.popupPosition ?? 'bl',
          autoAlignPopupWidth: true,
          autoAlignPopupMinWidth: true,
        }}
        dropdownMenuClassName="nj-select-menu"
        dropdownMenuStyle={{ maxHeight: 'var(--nj-popup-max-height)' }}
        dropdownRender={menu => (
          <div className={isMulti ? 'nj-select-panel' : 'nj-select-panel nj-select-panel--single'}>
            {menu}
            {!loading && items.length > 0 && (hasMore || loadingMore) ? (
              <div className="nj-prod-select-foot">
                <span>{loadingMore ? '正在加载更多…' : `已显示 ${items.length} / ${total} 项`}</span>
                {hasMore && !loadingMore ? (
                  <UiButton type="text" onMouseDown={e => e.preventDefault()} onClick={() => load(queryRef.current, page + 1, true)}>
                    加载更多
                  </UiButton>
                ) : null}
              </div>
            ) : null}
          </div>
        )}
        renderFormat={(_opt, val) => optionMap.get(String(val ?? '')) ?? p.labels.get(String(val ?? '')) ?? String(val ?? '')}
        onChange={raw => {
          if (isMulti) {
            p.onChange(Array.isArray(raw) ? raw.map(String) : []);
          } else {
            p.onChange(raw ? [String(raw)] : []);
          }
        }}
      >
        {items.map(it => (
          <Select.Option key={it.id} value={it.id}>
            {p.showCode && it.code ? (
              <span className="nj-choice">
                {p.showColorSwatch ? (
                  <span className="nj-prod-color-cell">
                    <span className="nj-prod-swatch-dot" style={{ background: resolveColorSwatchHex(it.name) }} aria-hidden="true" />
                    <span title={it.name}>{it.name}</span>
                  </span>
                ) : (
                  <span title={it.name}>{it.name}</span>
                )}
                <small>{it.code}</small>
              </span>
            ) : p.showColorSwatch ? (
              <span className="nj-prod-color-cell">
                <span className="nj-prod-swatch-dot" style={{ background: resolveColorSwatchHex(it.name) }} aria-hidden="true" />
                <span title={it.name}>{it.name}</span>
              </span>
            ) : (
              it.name
            )}
          </Select.Option>
        ))}
      </Select>
    </div>
  );
}

/* =========================================================
 * 对外入口：根据权限自动路由到「四页签编辑/新建」或「四页签只读查看」
 * ========================================================= */
export function ProductWorkbenchDrawerV2(p: {
  visible: boolean;
  mode: 'create' | 'edit' | 'view';
  productId: string | null;
  reads: ReadContext;
  http: HttpQueryOptions;
  principal: AuthenticationPrincipal;
  configuration: ProductionHostConfiguration;
  categories: readonly CatalogueSettingsCategory[];
  onAccessFailure: (kind: 'unauthenticated' | 'forbidden') => void;
  onDirtyChange: (dirty: boolean) => void;
  onBusyReasonChange?: (reason: { readonly title: string; readonly reason: string } | null) => void;
  onSaved: (productId: string) => void;
  onCatalogueChanged: () => void;
  onSwitchToEdit?: () => void;
  onClose: () => void;
}) {
  const canEdit = canMaintainProducts(p.principal, p.configuration);
  const useEditor = canEdit && (p.mode === 'create' || p.mode === 'edit');
  const targetEntityId = p.mode === 'create' ? null : p.productId;
  const [sharedTab, setSharedTab] = useState<DrawerTab>('main');
  useEffect(() => { setSharedTab('main'); }, [targetEntityId]);
  const drawerScope = useMemo(
    () => (p.visible ? p.reads.createScope(`v2-products-drawer:${p.principal.accountId}:${p.mode}`, targetEntityId) : null),
    [p.visible, p.reads, p.principal.accountId, p.mode, targetEntityId],
  );
  useEffect(() => () => drawerScope?.dispose(), [drawerScope]);

  if (!p.visible || !drawerScope) return null;

  if (!useEditor) {
    if (!p.productId) return null;
    return (
      <ReadOnlyProductWorkbench
        key={p.productId}
        productId={p.productId}
        scope={drawerScope}
        http={p.http}
        principal={p.principal}
        configuration={p.configuration}
        canEdit={canEdit}
        activeTab={sharedTab}
        onTabChange={setSharedTab}
        {...(p.onSwitchToEdit ? { onSwitchToEdit: p.onSwitchToEdit } : {})}
        onAccessFailure={p.onAccessFailure}
        onClose={p.onClose}
      />
    );
  }

  return (
    <EditableProductWorkbench
      key={`${p.mode}:${p.productId ?? 'new'}`}
      productId={p.mode === 'create' ? null : p.productId}
      scope={drawerScope}
      http={p.http}
      principal={p.principal}
      configuration={p.configuration}
      categories={p.categories}
      activeTab={sharedTab}
      onTabChange={setSharedTab}
      onAccessFailure={p.onAccessFailure}
      onDirtyChange={p.onDirtyChange}
      {...(p.onBusyReasonChange ? { onBusyReasonChange: p.onBusyReasonChange } : {})}
      onSaved={p.onSaved}
      onCatalogueChanged={p.onCatalogueChanged}
      onClose={p.onClose}
    />
  );
}

/* =========================================================
 * A. 可编辑四页签建档抽屉（商品信息 / 商品价格 / 颜色与尺码 / 商品图片）
 * ========================================================= */
function EditableProductWorkbench(p: {
  productId: string | null;
  scope: ReadScope;
  http: HttpQueryOptions;
  principal: AuthenticationPrincipal;
  configuration: ProductionHostConfiguration;
  categories: readonly CatalogueSettingsCategory[];
  activeTab: DrawerTab;
  onTabChange: (tab: DrawerTab) => void;
  onAccessFailure: (kind: 'unauthenticated' | 'forbidden') => void;
  onDirtyChange: (dirty: boolean) => void;
  onBusyReasonChange?: (reason: { readonly title: string; readonly reason: string } | null) => void;
  onSaved: (productId: string) => void;
  onCatalogueChanged: () => void;
  onClose: () => void;
}) {
  const [reloadSeq, setReloadSeq] = useState(0);
  const [seedBaseline, setSeedBaseline] = useState<ProductMaintenanceDetailV2 | undefined>(undefined);

  return (
    <EditableProductWorkbenchSession
      {...p}
      key={`${p.productId ?? 'new'}:${reloadSeq}`}
      initialBaseline={seedBaseline}
      onReloadBaseline={next => {
        setSeedBaseline(next);
        setReloadSeq(n => n + 1);
      }}
    />
  );
}

function EditableProductWorkbenchSession(p: {
  productId: string | null;
  initialBaseline: ProductMaintenanceDetailV2 | undefined;
  onReloadBaseline: (baseline: ProductMaintenanceDetailV2) => void;
  scope: ReadScope;
  http: HttpQueryOptions;
  principal: AuthenticationPrincipal;
  configuration: ProductionHostConfiguration;
  categories: readonly CatalogueSettingsCategory[];
  activeTab: DrawerTab;
  onTabChange: (tab: DrawerTab) => void;
  onAccessFailure: (kind: 'unauthenticated' | 'forbidden') => void;
  onDirtyChange: (dirty: boolean) => void;
  onBusyReasonChange?: (reason: { readonly title: string; readonly reason: string } | null) => void;
  onSaved: (productId: string) => void;
  onCatalogueChanged: () => void;
  onClose: () => void;
}) {
  const reader = useMemo(() => createProductMaintenanceHttpReaderV2(p.http), [p.http]);
  const client = useMemo(() => createProductMaintenanceHttpClientV2(p.http), [p.http]);
  const productReader = useMemo(() => createProductHttpReader(p.http), [p.http]);
  const mediaReader = useMemo(() => createProductEditorMediaHttpReader(p.http), [p.http]);
  const mediaUpload = useMemo(
    () => (canMaintainProductMedia(p.principal, p.configuration) ? createProductMediaUploadHttpClient(p.http) : undefined),
    [p.http, p.principal, p.configuration],
  );
  const dictReader = useMemo(() => createDictionaryHttpReader(p.http), [p.http]);
  const catalogueReader = useMemo(() => createCatalogueSettingsHttpReader(p.http), [p.http]);

  const colorCapability = useMemo(
    () => buildCatalogueCapability({ http: p.http, principal: p.principal, configuration: p.configuration, kind: 'COLOR' }),
    [p.http, p.principal, p.configuration],
  );
  const fitCapability = useMemo(
    () => buildCatalogueCapability({ http: p.http, principal: p.principal, configuration: p.configuration, kind: 'FIT' }),
    [p.http, p.principal, p.configuration],
  );

  const deniedHttp = useCallback((err: HttpQueryError) => {
    p.onAccessFailure(err.kind === 'unauthenticated' ? 'unauthenticated' : 'forbidden');
  }, [p.onAccessFailure]);

  // 恢复未决提交（防止弱网切页后丢单或重复提交）
  const [originalCommand] = useState(() =>
    p.initialBaseline ? null : readPendingProductCommand(p.principal.accountId, p.productId),
  );
  const restoredDraft = useMemo(() => {
    if (!originalCommand || !('values' in originalCommand) || !('seasonIds' in originalCommand.values)) return null;
    const sel = 'skuSelection' in originalCommand && originalCommand.skuSelection
      ? { colors: [...originalCommand.skuSelection.colorIds], fits: [...originalCommand.skuSelection.fitIds] }
      : actualSpecSelection(originalCommand.skus);
    return { values: originalCommand.values as ProductWriteValuesV2, skus: originalCommand.skus, barcodes: originalCommand.barcodes, selection: sel };
  }, [originalCommand]);

  const [controller] = useState(() => new ProductEditorController({
    scope: p.scope,
    client,
    newRequestKey: newReqKey,
    onRecoveryRequired: cmd => retainPendingProductCommand(p.principal.accountId, cmd),
    onAccessFailure: err => p.onAccessFailure(err.kind === 'forbidden' ? 'forbidden' : 'unauthenticated'),
    ...(originalCommand ? { originalCommand } : {}),
  }));
  const writeState = useSyncExternalStore(controller.subscribe, controller.getSnapshot, controller.getSnapshot);
  useEffect(() => () => controller.dispose(), [controller]);

  // 自动恢复 uncertain 请求
  const autoRecoveredRef = useRef<string | null>(null);
  useEffect(() => {
    const key = writeState.command?.requestKey ?? null;
    if (writeState.phase !== 'uncertain' || !key) {
      if (writeState.phase === 'idle' || writeState.phase === 'committed') autoRecoveredRef.current = null;
      return;
    }
    if (autoRecoveredRef.current !== key) {
      autoRecoveredRef.current = key;
      void controller.recover();
    }
  }, [writeState.phase, writeState.command?.requestKey, controller]);

  const [base, setBase] = useState<ProductMaintenanceDetailV2 | null>(null);
  const [loadingDetail, setLoadingDetail] = useState(Boolean(p.productId && !p.initialBaseline && writeState.phase === 'idle'));
  const [detailError, setDetailError] = useState<string | null>(null);

  const [values, setValues] = useState<ProductWriteValuesV2>(() => restoredDraft?.values ?? emptyWriteValues());
  const [selection, setSelection] = useState<{ colors: string[]; fits: string[] }>(
    () => (restoredDraft ? { colors: [...restoredDraft.selection.colors], fits: [...restoredDraft.selection.fits] } : { colors: [], fits: [] }),
  );
  const [labels, setLabels] = useState<ReadonlyMap<string, string>>(() => new Map([[String(defaultYear()), String(defaultYear())]]));
  const [barcodeDraft, setBarcodeDraft] = useState<ProductBarcodeInput[]>([]);
  const [generateSkuIds, setGenerateSkuIds] = useState<string[]>(() =>
    originalCommand && 'generateBarcodeSkuIds' in originalCommand ? [...(originalCommand.generateBarcodeSkuIds ?? [])] : [],
  );
  const [dirty, setDirty] = useState(Boolean(restoredDraft));
  const { activeTab, onTabChange: setActiveTab } = p;
  const [mediaSubTab, setMediaSubTab] = useState<MediaSubTab>('retouched');
  const [schemeModalOpen, setSchemeModalOpen] = useState(false);
  const [colorCodes, setColorCodes] = useState<ReadonlyMap<string, string | null>>(() => new Map());
  const [fitCodes, setFitCodes] = useState<ReadonlyMap<string, string | null>>(() => new Map());
  const [fitDefaultPool, setFitDefaultPool] = useState<readonly { id: string; name: string; code: string | null }[]>([]);
  const tabBodyRef = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    if (tabBodyRef.current) tabBodyRef.current.scrollTop = 0;
  }, [activeTab]);
  const [error, setError] = useState('');
  const [priceNotice, setPriceNotice] = useState('');
  const [fieldErrors, setFieldErrors] = useState<string[]>([]);
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [mobileBusy, setMobileBusy] = useState(false);
  const [mobilePhotoSummary, setMobilePhotoSummary] = useState<MobilePhotoSummary>({ totalPhotos: 0, completeColors: 0, totalColors: 0 });
  const [specRefreshTick, setSpecRefreshTick] = useState(0);

  // 基础小字典（年份、尺码组、条码方案）
  const [sizeGroupOptions, setSizeGroupOptions] = useState<readonly DictionarySizeGroup[]>([]);
  const [yearOptions, setYearOptions] = useState<readonly { id: string; name: string }[]>([]);
  const [schemeOptions, setSchemeOptions] = useState<readonly { id: string; name: string }[]>([]);
  const [supplierOptions, setSupplierOptions] = useState<readonly { id: string; name: string; code: string | null }[]>([]);

  // 弹窗状态
  const [inlineModal, setInlineModal] = useState<'COLOR' | 'FIT' | null>(null);
  const [viewSchemeId, setViewSchemeId] = useState<string | null>(null);
  const [discardOpen, setDiscardOpen] = useState(false);
  const [reloadModalBaseline, setReloadModalBaseline] = useState<ProductMaintenanceDetailV2 | null>(null);
  const [barcodeFeedback, setBarcodeFeedback] = useState<{ targetId: string; missing: readonly string[]; reason: string; emptySpecs?: boolean } | null>(null);

  const schemeTouchedRef = useRef(false);
  const systemCodeTouchedRef = useRef(Boolean(restoredDraft?.values.systemItemCode));
  const fitTouchedRef = useRef(Boolean(restoredDraft?.selection.fits.length));
  const finishedRef = useRef(false);
  const finishingRef = useRef(false);
  const rejectedKeyRef = useRef<string | null>(null);

  const mergeLabels = useCallback((pairs: readonly (readonly [string, string])[]) => mergeMapValues(setLabels, pairs), []);
  const mergeColorCodes = useCallback((pairs: readonly (readonly [string, string | null])[]) => mergeMapValues(setColorCodes, pairs), []);
  const mergeFitCodes = useCallback((pairs: readonly (readonly [string, string | null])[]) => mergeMapValues(setFitCodes, pairs), []);

  const applyBaseline = useCallback((d: ProductMaintenanceDetailV2) => {
    setBase(d);
    setValues(d.values);
    setBarcodeDraft([]);
    setGenerateSkuIds([]);
    const spec = actualSpecSelection(d.skus);
    setSelection({ colors: [...spec.colors], fits: [...spec.fits] });
    const nextPairs: [string, string][] = [];
    for (const ref of [
      ...d.references.categoryPath,
      ...d.references.seasons,
      d.references.sizeGroup,
      ...(d.references.supplier ? [d.references.supplier] : []),
      ...(d.references.defaultBarcodeScheme ? [d.references.defaultBarcodeScheme] : []),
    ]) {
      nextPairs.push([ref.id, ref.name]);
    }
    mergeLabels(nextPairs);
    setDirty(false);
  }, [mergeLabels]);

  const detailQuery = useMemo(
    () => new LatestQuery<{ readonly productId: string }, ProductMaintenanceDetailV2>({
      scope: p.scope,
      execute: read => reader.readDetail(read),
    }),
    [p.scope, reader],
  );
  useEffect(() => () => detailQuery.dispose(), [detailQuery]);

  // 读取商品详情 + readProductSpecifications（关键：确保老商品已停用颜色/版型依然显示中文名，绝不出现 UUID！）
  const loadDetail = useCallback(async () => {
    if (!p.productId || !p.scope.active) return;
    setLoadingDetail(true);
    setDetailError(null);
    const specsReq = {
      parameters: { productId: p.productId },
      signal: p.scope.signal,
      identity: p.scope.identity,
      routeInstanceId: p.scope.routeInstanceId,
      entityId: p.productId,
    };
    try {
      const [detailOutcome, specsRes] = await Promise.all([
        detailQuery.run({ productId: p.productId }),
        productReader.readProductSpecifications(specsReq).catch(err => {
          if (isAccessDeniedError(err)) throw err;
          return null;
        }),
      ]);
      if (!p.scope.active) return;
      if (specsRes) {
        mergeLabels([
          ...specsRes.colors.map(x => [x.id, x.label] as const),
          ...specsRes.fits.map(x => [x.id, x.label] as const),
          ...specsRes.sizes.map(x => [x.id, x.label] as const),
        ]);
      }
      if (detailOutcome.status === 'success') {
        applyBaseline(detailOutcome.data);
      } else if (detailOutcome.status === 'error') {
        if (isAccessDeniedError(detailOutcome.error)) deniedHttp(detailOutcome.error);
        else setDetailError(readProductsErrorMessage(detailOutcome.error, '商品资料读取失败'));
      }
    } catch (err) {
      if (p.scope.active && isAccessDeniedError(err)) deniedHttp(err);
    } finally {
      if (p.scope.active && detailQuery.getSnapshot().phase !== 'loading') setLoadingDetail(false);
    }
  }, [p.productId, p.scope, detailQuery, productReader, applyBaseline, mergeLabels, deniedHttp]);

  const initializedRef = useRef(false);
  useEffect(() => {
    if (initializedRef.current) return;
    initializedRef.current = true;
    if (p.initialBaseline) {
      applyBaseline(p.initialBaseline);
      setLoadingDetail(false);
      if (p.productId) {
        void productReader.readProductSpecifications({
          parameters: { productId: p.productId },
          signal: p.scope.signal,
          identity: p.scope.identity,
          routeInstanceId: p.scope.routeInstanceId,
          entityId: p.productId,
        }).then(specsRes => {
          if (p.scope.active && specsRes) {
            mergeLabels([
              ...specsRes.colors.map(x => [x.id, x.label] as const),
              ...specsRes.fits.map(x => [x.id, x.label] as const),
              ...specsRes.sizes.map(x => [x.id, x.label] as const),
            ]);
          }
        }).catch(() => {});
      }
    } else if (p.productId && !originalCommand) {
      void loadDetail();
    }
  }, [p.productId, p.initialBaseline, originalCommand, applyBaseline, loadDetail, productReader, p.scope, mergeLabels]);

  // 加载轻量基础选项（年份、条码方案、版型默认池、尺码组）
  useEffect(() => {
    if (!p.scope.active) return;
    const ctrl = new AbortController();
    const signal = AbortSignal.any([p.scope.signal, ctrl.signal]);
    const fetchSmall = async (kind: ProductMaintenanceCandidateKind) => {
      const res = await reader.readCandidates({
        parameters: { kind, search: '', page: 1, pageSize: 100 },
        signal,
        identity: p.scope.identity,
        routeInstanceId: p.scope.routeInstanceId,
        entityId: null,
      });
      return res.items.map(it => ({ id: it.id, name: it.name, code: it.code ?? null }));
    };
    const fetchAllCandidates = async (kind: ProductMaintenanceCandidateKind) => {
      const all: { id: string; name: string; code: string | null }[] = [];
      for (let page = 1; page <= 10; page++) {
        const res = await reader.readCandidates({
          parameters: { kind, search: '', page, pageSize: 100 },
          signal,
          identity: p.scope.identity,
          routeInstanceId: p.scope.routeInstanceId,
          entityId: null,
        });
        if (signal.aborted) return [];
        all.push(...res.items.map(it => ({ id: it.id, name: it.name, code: it.code ?? null })));
        if (all.length >= res.total || res.items.length === 0) break;
      }
      return all;
    };
    const showSupplierOpt = canViewProductSupplier(p.scope.identity);
    void (async () => {
      try {
        const [years, schemes, fits, suppliers, groups] = await Promise.all([
          fetchSmall('years'),
          fetchSmall('barcode-schemes'),
          fetchSmall('fits'),
          showSupplierOpt ? fetchAllCandidates('suppliers') : Promise.resolve([]),
          (async () => {
            const all: DictionarySizeGroup[] = [];
            for (let page = 1; page <= 10; page++) {
              const res = await dictReader.readSizeGroups({
                parameters: { search: '', page, pageSize: 100 },
                signal,
                identity: p.scope.identity,
                routeInstanceId: p.scope.routeInstanceId,
                entityId: null,
              });
              if (signal.aborted) return [];
              all.push(...res.items);
              if (all.length >= res.total || res.items.length === 0) break;
            }
            return all;
          })(),
        ]);
        if (signal.aborted) return;
        setYearOptions(years);
        setSchemeOptions(schemes);
        setFitDefaultPool(fits);
        setSupplierOptions(suppliers);
        setSizeGroupOptions(groups);
        mergeFitCodes(fits.map(x => [x.id, x.code] as const));
        const extra: [string, string][] = [
          ...years.map(x => [x.id, x.name] as [string, string]),
          ...schemes.map(x => [x.id, x.name] as [string, string]),
          ...fits.map(x => [x.id, x.name] as [string, string]),
          ...suppliers.map(x => [x.id, x.name] as [string, string]),
        ];
        for (const g of groups) {
          extra.push([g.id, g.name]);
          for (const sz of g.sizes) extra.push([sz.id, sz.name]);
        }
        mergeLabels(extra);
      } catch (err) {
        if (!signal.aborted && isAccessDeniedError(err)) deniedHttp(err);
      }
    })();
    return () => ctrl.abort();
  }, [p.scope, reader, dictReader, mergeLabels, mergeFitCodes, deniedHttp]);

  // 分类路径 & 领型/裤型 & 新建默认条码方案 / 非西服默认 A 版联动
  const categoryNamePath = useMemo(() => {
    const fromTree = resolveCategoryNamePath(p.categories, values.categoryId);
    if (fromTree.length) return fromTree;
    if (base && base.values.categoryId === values.categoryId) {
      return base.references.categoryPath.map(x => x.name);
    }
    return [];
  }, [p.categories, values.categoryId, base]);

  const shapeOptions = useMemo(() => shapeOptionsForCategoryPath(categoryNamePath), [categoryNamePath]);
  const preferredSchemeId = useMemo(() => resolveDefaultBarcodeSchemeId(categoryNamePath), [categoryNamePath]);
  const isSuitCategory = useMemo(() => isSuitCategoryPath(categoryNamePath), [categoryNamePath]);

  useEffect(() => {
    if (p.productId || originalCommand || schemeTouchedRef.current) return;
    setValues(old => (old.defaultBarcodeSchemeId === preferredSchemeId ? old : { ...old, defaultBarcodeSchemeId: preferredSchemeId }));
  }, [p.productId, originalCommand, preferredSchemeId]);

  useEffect(() => {
    if (p.productId || originalCommand || fitTouchedRef.current || fitDefaultPool.length === 0) return;
    const preferredFit = fitDefaultPool.find(f => f.name === 'A版') ?? fitDefaultPool.find(f => f.name === '标准') ?? null;
    if (!preferredFit) return;
    if (isSuitCategory) {
      setSelection(prev => (prev.fits.length === 1 && prev.fits[0] === preferredFit.id ? { ...prev, fits: [] } : prev));
    } else {
      setSelection(prev => (prev.fits.length === 0 ? { ...prev, fits: [preferredFit.id] } : prev));
    }
  }, [p.productId, originalCommand, isSuitCategory, fitDefaultPool]);

  const writeBusy = !['idle', 'rejected'].includes(writeState.phase);
  const needsBaseline = writeState.phase === 'rejected' && Boolean(p.productId) && writeState.error?.code === 'VERSION_CONFLICT';
  const ready = !p.productId || Boolean(base) || (Boolean(restoredDraft) && writeBusy);

  const media = useV2EditorMedia({
    scope: p.scope,
    productId: p.productId,
    version: base?.version ?? null,
    mediaReader,
    mediaUpload,
    newRequestKey: newReqKey,
    controller,
    enabled: ready && !writeBusy,
    locked: writeBusy || !ready,
    onChanged: () => setDirty(true),
    denied: deniedHttp,
  });

  const mediaUploading = media.images.some(img => img.uploading) || mobileBusy;
  useEffect(() => {
    p.onDirtyChange(dirty);
    return () => p.onDirtyChange(false);
  }, [dirty, p.onDirtyChange]);

  useEffect(() => {
    if (!p.onBusyReasonChange) return;
    if (writeBusy) {
      p.onBusyReasonChange({
        title: '商品资料正在保存',
        reason: '系统正在保存商品资料或等待服务端确认结果，请稍候片刻，避免重复提交。',
      });
    } else if (mediaUploading) {
      p.onBusyReasonChange({
        title: '商品图片正在上传',
        reason: '仍有商品图片正在上传中，请等待上传完成或先取消上传后再离开。',
      });
    } else {
      p.onBusyReasonChange(null);
    }
    return () => p.onBusyReasonChange?.(null);
  }, [writeBusy, mediaUploading, p.onBusyReasonChange]);

  useEffect(() => {
    if (deleteOpen && (writeState.phase === 'uncertain' || writeState.phase === 'checking' || needsBaseline)) setDeleteOpen(false);
  }, [deleteOpen, writeState.phase, needsBaseline]);

  // VERSION_CONFLICT 自动拉最新基准
  useEffect(() => {
    if (writeState.phase !== 'rejected' || !p.productId || !writeState.command || rejectedKeyRef.current === writeState.command.requestKey) return;
    rejectedKeyRef.current = writeState.command.requestKey;
    if (needsBaseline) {
      void detailQuery.run({ productId: p.productId }).then(res => {
        if (p.scope.active && res.status === 'success') setReloadModalBaseline(res.data);
      });
    }
  }, [writeState, p.productId, p.scope, detailQuery, needsBaseline]);

  // 提交成功后清恢复缓存、读回最新资料并核对缺码
  useEffect(() => {
    if (writeState.phase !== 'committed' || !writeState.result || !writeState.command || finishedRef.current || finishingRef.current) return;
    clearPendingProductCommand(p.principal.accountId, writeState.command.requestKey);
    if (writeState.command.action === 'DELETE') {
      finishedRef.current = true;
      p.onSaved(writeState.result.targetId);
      return;
    }
    finishingRef.current = true;
    const { result, command } = writeState;
    void detailQuery.run({ productId: result.targetId }).then(outcome => {
      if (!p.scope.active) return;
      if (outcome.status !== 'success' || outcome.data.productId !== result.targetId || outcome.data.version < result.version) {
        setError('商品已保存，但最新资料尚未确认。请关闭后在列表核对，不要重复保存。');
        return;
      }
      finishedRef.current = true;
      const prior = base?.skus ?? [];
      if ('values' in command && outcome.data.version === result.version) {
        if (outcome.data.skus.length === 0) {
          setBarcodeFeedback({
            targetId: result.targetId,
            missing: [],
            emptySpecs: true,
            reason: '商品已保存，但还没有规格和条码。请补齐颜色、尺码组和版型后再生成条码。',
          });
          return;
        }
        const retained = new Set(prior.flatMap(s => (s.id ? [s.id] : [])));
        const fresh = command.action === 'CREATE' || base !== null
          ? outcome.data.skus.filter(s => s.id && !retained.has(s.id) && s.enabled)
          : [];
        const hasMain = (sku: typeof outcome.data.skus[number], activeOnly: boolean) =>
          outcome.data.barcodes.some(b =>
            b.kind === 'MAIN'
            && (!activeOnly || b.enabled)
            && b.colorId === sku.colorId
            && b.fitId === sku.fitId
            && b.sizeId === sku.sizeId,
          );
        const missing = new Set(fresh.filter(s => !hasMain(s, false)).map(s => s.skuCode));
        const requested = command.action === 'EDIT' && 'generateBarcodeSkuIds' in command ? command.generateBarcodeSkuIds ?? [] : [];
        for (const id of requested) {
          const sku = outcome.data.skus.find(r => r.id === id);
          if (!sku || !sku.enabled || !hasMain(sku, true)) missing.add(sku?.skuCode ?? id);
        }
        if (missing.size > 0) {
          setBarcodeFeedback({
            targetId: result.targetId,
            missing: [...missing],
            reason: '部分规格暂未生成主条码（可能缺少颜色/版型/尺码编码或条码冲突）。资料补齐后可在规格条码表一键补码。',
          });
          return;
        }
      }
      p.onSaved(result.targetId);
    }).finally(() => {
      finishingRef.current = false;
    });
  }, [writeState, p, detailQuery, base]);

  const updateValues = (patch: Partial<ProductWriteValuesV2>) => {
    setValues(old => ({ ...old, ...patch }));
    const labelsByKey: Record<string, string> = { productCode: '款号', name: '商品名称', categoryId: '商品分类', supplierId: '供应商', year: '年份', seasonIds: '季节', systemItemCode: '系统货号', sizeGroupId: '尺码组' };
    setFieldErrors(old => old.filter(label => !Object.keys(patch).some(key => labelsByKey[key] === label)));
    setDirty(true);
    setError('');
  };

  const handlePricePaste = (key: CataloguePriceKey, raw: string, preventDefault: () => void) => {
    if (!/[\t\r\n]/.test(raw) && !/^[¥￥]|,/.test(raw.trim())) return;
    preventDefault();
    const res = parsePastedPrices(raw, key, values.prices);
    if (!res.ok) {
      setError(res.message);
      return;
    }
    if (res.multiCell) {
      setPriceNotice('已按线上 9 项价格顺序自动填充粘贴的金额。');
      window.setTimeout(() => setPriceNotice(''), 3000);
    }
    updateValues({ prices: res.next });
  };

  const handleAddMainBarcode = async (skuId: string, barcode: string) => {
    if (!base || !base.values.defaultBarcodeSchemeId || dirty || writeBusy || needsBaseline || media.isUploading()) return;
    setError('');
    try {
      await controller.submit({
        action: 'EDIT',
        id: base.productId,
        expectedVersion: base.version,
        mainBarcodeAdditions: [{ skuId, barcode, schemeId: base.values.defaultBarcodeSchemeId }],
      });
    } catch (e) {
      setError(e instanceof Error ? e.message : '主条码保存失败。');
    }
  };

  const handleSubmit = async () => {
    if (writeBusy || needsBaseline || mobileBusy) return;
    setError('');
    let attempted: ProductEditorDraft | undefined;
    try {
      if (media.pending) {
        setError('请等待精修图片上传完成，或移除失败的图片。');
        setActiveTab('images');
        return;
      }
      const isNew = !base;
      const schemeId = isNew && !schemeTouchedRef.current ? preferredSchemeId : values.defaultBarcodeSchemeId;
      const missingBase = isNew ? validateCreateRequiredFields(values, true, visibility) : validateEditRequiredFields(values, initialValues, visibility);
      const missingSpec = isNew ? [
        !selection.colors.length && '颜色',
        !values.sizeGroupId && '尺码组',
        !selection.fits.length && '版型',
        !schemeId && '条码规则',
      ].filter(Boolean) as string[] : [];
      if (missingBase.length || missingSpec.length) {
        setError(`请补全必填资料：${[...missingBase, ...missingSpec].join('、')}。`);
        setFieldErrors([...missingBase, ...missingSpec]);
        setActiveTab(missingBase.length ? 'main' : 'specs');
        return;
      }
      const effectiveValues = isNew && !schemeTouchedRef.current
        ? { ...values, defaultBarcodeSchemeId: schemeId }
        : values;
      const common = {
        ...(media.changes.length ? { imageChanges: media.changes } : {}),
        values: effectiveValues,
        skus: base?.skus ?? restoredDraft?.skus ?? [],
        barcodes: [...(base?.barcodes ?? restoredDraft?.barcodes ?? []), ...barcodeDraft],
        ...(!base || hasUnresolvedSpecSelection(selection, base.skus)
          ? { skuSelection: { colorIds: selection.colors, fitIds: selection.fits } }
          : {}),
      };
      const draft: ProductEditorDraft = base
        ? {
            ...common,
            ...(generateSkuIds.length ? { generateBarcodeSkuIds: generateSkuIds } : {}),
            action: 'EDIT',
            id: base.productId,
            expectedVersion: base.version,
          }
        : {
            ...common,
            action: 'CREATE',
            values: { ...common.values, seasonIds: values.seasonIds ?? [] },
          };
      attempted = draft;
      await controller.submit(draft);
    } catch (e) {
      setError(productRequiredFeedback(attempted, e) ?? (e instanceof Error ? e.message : '商品保存失败。'));
    }
  };

  const handleInlineCreated = async (kind: 'COLOR' | 'FIT', result: CatalogueMaintenanceResult): Promise<boolean | string> => {
    try {
      const { item } = await catalogueReader.readById({
        parameters: { kind: kind === 'COLOR' ? 'colors' : 'fits', id: result.targetId },
        signal: p.scope.signal,
        identity: p.scope.identity,
        routeInstanceId: p.scope.routeInstanceId,
        entityId: null,
      });
      if (!item || item.version < result.version) return '已新增成功，列表刷新未完成，请点重试。';
      const entry = item as CatalogueSettingsEntry;
      mergeLabels([[entry.id, entry.name]]);
      if (kind === 'COLOR') mergeColorCodes([[entry.id, entry.code ?? null]]);
      else mergeFitCodes([[entry.id, entry.code ?? null]]);
      if (entry.enabled) {
        if (kind === 'COLOR') setSelection(prev => ({ ...prev, colors: [...new Set([...prev.colors, entry.id])] }));
        else {
          fitTouchedRef.current = true;
          setSelection(prev => ({ ...prev, fits: [...new Set([...prev.fits, entry.id])] }));
        }
        setDirty(true);
      }
      setSpecRefreshTick(n => n + 1);
      p.onCatalogueChanged();
      return true;
    } catch {
      return '已新增，但最新资料读取失败，请重试。';
    }
  };

  const cascaderOptions = useMemo(() => buildCategoryCascaderOptions(p.categories), [p.categories]);
  const categoryValuePath = useMemo(() => resolveCategoryIdPath(p.categories, values.categoryId), [p.categories, values.categoryId]);
  const currentSizeGroup = useMemo(() => sizeGroupOptions.find(g => g.id === values.sizeGroupId) ?? null, [sizeGroupOptions, values.sizeGroupId]);

  const isNew = !base;
  const initialValues = base?.values;
  const visibility = { supplier: canViewProductSupplier(p.scope.identity), year: canViewProductYear(p.scope.identity) };
  const legacyEmpty = initialValues ? historicalEmptyFields(initialValues).filter(label => label === '季节' || (label === '供应商' ? visibility.supplier : visibility.year)) : [];
  const effectiveSchemeId = isNew && !schemeTouchedRef.current ? preferredSchemeId : values.defaultBarcodeSchemeId;
  const requestClose = () => {
    if (writeBusy || mediaUploading) return;
    if (dirty) setDiscardOpen(true);
    else p.onClose();
  };

  const supplierChoices: UiSelectChoice[] = useMemo(() => {
    const list: UiSelectChoice[] = supplierOptions.map(s => ({ value: s.id, label: s.name, search: `${s.name} ${s.code ?? ''}`.trim() }));
    if (values.supplierId && !list.some(x => x.value === values.supplierId)) {
      const label = labels.get(values.supplierId) ?? values.supplierId;
      list.unshift({ value: values.supplierId, label, meta: '已留存', search: label });
    }
    return list;
  }, [supplierOptions, values.supplierId, labels]);

  const yearChoices: UiSelectChoice[] = useMemo(() => {
    const list: UiSelectChoice[] = yearOptions.map(y => ({ value: y.id, label: y.name }));
    const cur = values.year !== null ? String(values.year) : '';
    if (cur && !list.some(x => x.value === cur)) list.unshift({ value: cur, label: cur });
    return list;
  }, [yearOptions, values.year]);

  const sizeGroupChoices: UiSelectChoice[] = useMemo(() => {
    const list: UiSelectChoice[] = sizeGroupOptions.map(g => ({ value: g.id, label: g.name, meta: `${g.sizes.length}码`, search: g.name }));
    if (values.sizeGroupId && !list.some(x => x.value === values.sizeGroupId)) {
      list.unshift({ value: values.sizeGroupId, label: labels.get(values.sizeGroupId) ?? values.sizeGroupId });
    }
    return list;
  }, [sizeGroupOptions, values.sizeGroupId, labels]);

  const schemeChoices: UiSelectChoice[] = useMemo(() => {
    const list: UiSelectChoice[] = schemeOptions.map(s => ({ value: s.id, label: s.name }));
    if (effectiveSchemeId && !list.some(x => x.value === effectiveSchemeId)) {
      const fallback = effectiveSchemeId === BARCODE_SCHEMES.y2026 ? '2026 条码方案' : effectiveSchemeId === BARCODE_SCHEMES.y2023 ? '2023年条码方案' : effectiveSchemeId;
      list.unshift({ value: effectiveSchemeId, label: labels.get(effectiveSchemeId) ?? fallback });
    }
    return list;
  }, [schemeOptions, effectiveSchemeId, labels]);

  const activeSchemeLabel = useMemo(() => {
    if (!effectiveSchemeId) return '未设置';
    return schemeChoices.find(x => x.value === effectiveSchemeId)?.label ?? labels.get(effectiveSchemeId) ?? effectiveSchemeId;
  }, [effectiveSchemeId, schemeChoices, labels]);

  const mediaSegmented = (
    <UiSegmented<MediaSubTab>
      ariaLabel="商品图片分类"
      value={mediaSubTab}
      onChange={v => { if (!mediaUploading) setMediaSubTab(v); }}
      items={[
        { value: 'retouched', label: `精修图 (${media.totalCount})` },
        { value: 'mobile', label: `手机实拍图 (${mobilePhotoSummary.totalPhotos})` },
      ]}
    />
  );

  const handleProductCodeChange = (v: string) => {
    if (isNew && !systemCodeTouchedRef.current) {
      updateValues({ productCode: v, systemItemCode: extractDefaultSystemItemCode(v) });
    } else {
      updateValues({ productCode: v });
    }
  };

  return (
    <>
      <UiDrawer
        visible
        width="min(calc(100vw - 48px), 1080px)"
        className="nj-prod-drawer"
        closeLabel="返回商品列表"
        maskClosable={!dirty && !writeBusy}
        onClose={requestClose}
        title={
          <div className="td-head-left">
            <span className="td-doc-no">{isNew ? '新增商品' : values.productCode || '商品资料'}</span>
            {!isNew && values.productCode ? <ProductCodeCopy code={values.productCode} /> : null}
            {!isNew && values.name ? <span className="td-doc-no">· {values.name}</span> : null}
            {!isNew ? <UiStatusTag tone={values.enabled ? 'success' : 'neutral'} label={values.enabled ? '启用中' : '已停用'} /> : null}
            {dirty ? <span className="td-save-state is-dirty">· 有未保存修改</span> : null}
          </div>
        }
        extra={
          <div className="td-head-actions">
            {!isNew ? <UiButton status="danger" disabled={writeBusy || mediaUploading || needsBaseline} onClick={() => setDeleteOpen(true)}>删除商品</UiButton> : null}
            <UiButton type="primary" loading={writeBusy} disabled={!ready || needsBaseline || mediaUploading} onClick={() => void handleSubmit()}>{isNew ? '保存建档' : '保存修改'}</UiButton>
          </div>
        }
      >
        {(error || detailError || writeState.error?.message || writeState.phase === 'uncertain' || writeState.phase === 'checking' || barcodeFeedback || (!isNew && !selection.fits.length)) ? (
          <div className="nj-prod-drawer-alerts">
            {detailError ? <UiAlertBar tone="danger" label="读取失败" actions={<UiButton type="text" onClick={() => void loadDetail()}>重试</UiButton>}>{detailError}</UiAlertBar> : null}
            {!isNew && !selection.fits.length ? <UiAlertBar tone="info" label="版型提醒">未选择版型时，保存后暂不生成新规格和条码，补齐版型后即可补码。</UiAlertBar> : null}
            {error || (writeState.phase === 'rejected' && writeState.error?.message) ? (
              <UiAlertBar tone="danger" label="保存提示" actions={needsBaseline && reloadModalBaseline ? <UiButton type="text" onClick={() => p.onReloadBaseline(reloadModalBaseline)}>放弃修改并载入最新资料</UiButton> : undefined}>{error || writeState.error?.message}</UiAlertBar>
            ) : null}
            {writeState.phase === 'uncertain' || writeState.phase === 'checking' ? (
              <UiAlertBar tone="warning" label="结果确认中" actions={<><UiButton type="text" disabled={writeState.phase === 'checking'} onClick={() => void controller.recover()}>查一下结果</UiButton>{writeState.phase === 'uncertain' && writeState.recovery === 'absent' ? <UiButton type="text" onClick={() => void controller.retryOriginal()}>{writeState.command?.action === 'DELETE' ? '重新删除' : '重新保存'}</UiButton> : null}</>}>
                {writeState.phase === 'checking'
                  ? (writeState.command?.action === 'DELETE' ? '网络较慢，正在自动核对是否已删除…' : '网络较慢，正在自动核对是否已保存…')
                  : (writeState.command?.action === 'DELETE' ? '网络较慢，还不确定是否已删除；请先点「查一下结果」。' : '网络较慢，还不确定是否已保存；你填的内容还在，请先点「查一下结果」。')}
              </UiAlertBar>
            ) : null}
            {barcodeFeedback ? (
              <UiAlertBar tone="warning" label="条码提醒" actions={<UiButton type="primary" onClick={() => p.onSaved(barcodeFeedback.targetId)}>确认并刷新列表</UiButton>}>
                {barcodeFeedback.reason}{!barcodeFeedback.emptySpecs && barcodeFeedback.missing.length > 0 ? ` 未生成主码规格：${barcodeFeedback.missing.join('、')}` : ''}
              </UiAlertBar>
            ) : null}
          </div>
        ) : null}

        {loadingDetail ? (
          <div style={{ padding: 24, display: 'flex', flexDirection: 'column', gap: 12 }} aria-busy="true">
            <span className="nj-prod-hint">正在加载商品资料…</span>
            <span className="nj-skeleton" style={{ width: '40%', height: 18 }} />
            <span className="nj-skeleton" style={{ width: '100%', height: 32 }} />
          </div>
        ) : (
          <div className="nj-prod-drawer-shell">
            <Tabs className="nj-theme nj-prod-drawer-tabs" type="line" headerPadding={false} activeTab={activeTab} onChange={k => { if (!mediaUploading) setActiveTab(k as DrawerTab); }}>
              <Tabs.TabPane key="main" title="基础资料" />
              <Tabs.TabPane key="specs" title="规格与条码" />
              <Tabs.TabPane key="prices" title="商品价格" />
              <Tabs.TabPane key="images" title="商品图片" />
            </Tabs>

            <div ref={tabBodyRef} className={`nj-prod-tab-body${activeTab === 'specs' ? ' is-specs' : ''}`}>
              {activeTab === 'main' ? (
                <>
                  {legacyEmpty.length ? <UiAlertBar tone="info" label="老款兼容">该商品历史未填{legacyEmpty.join('、')}：编辑调价或传图可直接保存不卡住，也支持随时在此补齐。</UiAlertBar> : null}
                  <div className="td-doc-meta nj-prod-form-surface td-meta-grid-12 nj-prod-grid-12">
                    <ProductField error={fieldErrors.includes('款号')} className="nj-prod-field nj-prod-col-4">
                      <span className="nj-prod-label"><span>款号<i className="nj-prod-req">*</i></span></span>
                      <UiFilterInput aria-label="款号" value={values.productCode} readOnly={!isNew} disabled={!isNew || writeBusy} maxLength={40} placeholder="请输入款号（英文字母/数字/短横线）" onChange={handleProductCodeChange} onBlur={() => { if (!isNew) return; const norm = values.productCode.trim().toUpperCase(); if (norm !== values.productCode) updateValues(systemCodeTouchedRef.current ? { productCode: norm } : { productCode: norm, systemItemCode: extractDefaultSystemItemCode(norm) }); }} />
                    </ProductField>
                    <ProductField error={fieldErrors.includes('商品名称')} className="nj-prod-field nj-prod-col-4">
                      <span className="nj-prod-label"><span>商品名称<i className="nj-prod-req">*</i></span></span>
                      <UiFilterInput aria-label="商品名称" value={values.name} disabled={writeBusy} maxLength={80} placeholder="请输入商品名称" onChange={v => updateValues({ name: v })} />
                    </ProductField>
                    <ProductField error={fieldErrors.includes('系统货号')} className="nj-prod-field nj-prod-col-4">
                      <span className="nj-prod-label"><span>系统货号{isNew ? <i className="nj-prod-req">*</i> : null}</span><span className="nj-prod-hint">{isNew ? '自动取款号尾 7 位，可改' : '用于条码生成'}</span></span>
                      <UiFilterInput aria-label="系统货号" value={values.systemItemCode ?? ''} disabled={writeBusy} placeholder={isNew ? '输入款号自动提取尾 7 位' : '用于条码生成'} onChange={v => { systemCodeTouchedRef.current = true; updateValues({ systemItemCode: v || null }); }} />
                    </ProductField>
                    <ProductField error={fieldErrors.includes('商品分类')} className="nj-prod-field nj-prod-col-4">
                      <span className="nj-prod-label"><span>商品分类<i className="nj-prod-req">*</i></span></span>
                      <Cascader aria-label="商品分类" className="nj-theme nj-prod-cascader" options={cascaderOptions} value={(categoryValuePath.length > 0 ? categoryValuePath : undefined) as any} changeOnSelect expandTrigger="hover" allowClear showSearch={{ retainInputValueWhileSelect: false }} disabled={writeBusy} placeholder="请选择商品分类" suffixIcon={<svg className="nj-original-caret" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="m6 9 6 6 6-6" /></svg>} triggerProps={{ className: 'nj-popup nj-prod-cascader-popup', classNames: 'nj-instant', duration: 0, popupAlign: POPUP_ALIGN }} onChange={raw => { const path = (Array.isArray(raw) ? raw : [raw]).filter(Boolean).map(String); const nextCatId = path.at(-1) ?? ''; const nextShapes = shapeOptionsForCategoryPath(resolveCategoryNamePath(p.categories, nextCatId)); const keepShape = values.collarPantsType && nextShapes.some(([c]) => c === values.collarPantsType); updateValues({ categoryId: nextCatId, ...(keepShape ? {} : { collarPantsType: null }) }); }} />
                    </ProductField>
                    {visibility.supplier ? <ProductField error={fieldErrors.includes('供应商')} className="nj-prod-field nj-prod-col-4">
                      <span className="nj-prod-label"><span>供应商<i className="nj-prod-req">*</i></span>{legacyEmpty.includes('供应商') ? <small className="nj-prod-hint">老款原空允许暂存</small> : null}</span>
                      <UiSelect ariaLabel="供应商" allowClear showSearch popupMatchWidth={false} popupMinWidth={360} placeholder="搜索或选择供应商" disabled={writeBusy} value={values.supplierId ?? ''} choices={supplierChoices} onChange={id => updateValues({ supplierId: id || null })} />
                    </ProductField> : null}
                    {visibility.year ? <ProductField error={fieldErrors.includes('年份')} className="nj-prod-field nj-prod-col-2">
                      <span className="nj-prod-label"><span>年份<i className="nj-prod-req">*</i></span></span>
                      <UiSelect ariaLabel="年份" allowClear placeholder="选择年份" disabled={writeBusy} value={values.year === null ? '' : String(values.year)} choices={yearChoices} onChange={v => updateValues({ year: v ? Number(v) : null })} />
                    </ProductField> : null}
                    <ProductField error={fieldErrors.includes('季节')} className="nj-prod-field nj-prod-col-2">
                      <span className="nj-prod-label"><span>季节<i className="nj-prod-req">*</i></span></span>
                      <RemoteCandidateSelect scope={p.scope} reader={reader} kind="seasons" mode="multiple" popupPosition="br" ariaLabel="季节" placeholder="选择季节" disabled={writeBusy} value={values.seasonIds ?? []} labels={labels} onLabels={mergeLabels} onChange={ids => updateValues({ seasonIds: ids })} denied={deniedHttp} />
                    </ProductField>
                    <div className="nj-prod-field nj-prod-col-4">
                      <span className="nj-prod-label">厚薄</span>
                      <UiSelect ariaLabel="厚薄" allowClear showSearch={false} placeholder="选择厚薄" disabled={writeBusy} value={values.thickness ?? ''} choices={PRODUCT_THICKNESS_OPTIONS.map(t => ({ value: t, label: t }))} onChange={v => updateValues({ thickness: v || null })} />
                    </div>
                    <div className="nj-prod-field nj-prod-col-4">
                      <span className="nj-prod-label">领型 / 裤型</span>
                      <UiSelect ariaLabel="领型 / 裤型" allowClear placeholder={shapeOptions.length ? '选择领型 / 裤型' : '当前分类无此项'} disabled={writeBusy || shapeOptions.length === 0} value={values.collarPantsType ?? ''} choices={shapeOptions.map(([code, label]) => ({ value: code, label }))} onChange={v => updateValues({ collarPantsType: v || null })} />
                    </div>
                      <div className="nj-prod-field nj-prod-col-4">
                        <span className="nj-prod-label">商品状态</span>
                        <div style={{ height: 32, display: 'flex', alignItems: 'center' }}><UiSwitch checked={values.enabled} disabled={writeBusy} label={values.enabled ? '启用中（开单可选）' : '已停用（新单不可选）'} onChange={checked => updateValues({ enabled: checked })} /></div>
                      </div>
                  </div>

                </>
              ) : null}
              {activeTab === 'specs' ? (
                <>
                  <div className="td-doc-meta nj-prod-form-surface td-meta-grid-12 nj-prod-grid-12 nj-prod-spec-config">
                    <ProductField error={fieldErrors.includes('颜色')} className="nj-prod-field nj-prod-col-12">
                      <span className="nj-prod-label"><span>颜色<i className="nj-prod-req">*</i><small className="nj-prod-hint"> 已选 {selection.colors.length} 色</small></span>{colorCapability?.allowedActions.includes('CREATE') ? <UiButton type="text" className="nj-prod-label-action" disabled={writeBusy} onClick={() => setInlineModal('COLOR')}>+ 新增颜色</UiButton> : null}</span>
                      <RemoteCandidateSelect scope={p.scope} reader={reader} kind="colors" mode="multiple" showColorSwatch showCode ariaLabel="颜色" placeholder="搜索颜色名称或编码…" disabled={writeBusy} refreshTick={specRefreshTick} value={selection.colors} labels={labels} onLabels={mergeLabels} onCodes={mergeColorCodes} onChange={ids => { setSelection(prev => ({ ...prev, colors: ids })); setFieldErrors(old => old.filter(x => x !== '颜色')); setDirty(true); }} denied={deniedHttp} />
                    </ProductField>
                    <ProductField error={fieldErrors.includes('尺码组')} className="nj-prod-field nj-prod-col-6">
                      <span className="nj-prod-label"><span>尺码组<i className="nj-prod-req">*</i></span>{!isNew ? <span className="nj-prod-hint">已建档锁定</span> : null}</span>
                      <UiSelect ariaLabel="尺码组" placeholder="选择尺码组" disabled={writeBusy || !isNew} value={values.sizeGroupId} choices={sizeGroupChoices} onChange={v => updateValues({ sizeGroupId: v || '' })} />
                    </ProductField>
                    <ProductField error={fieldErrors.includes('版型')} className="nj-prod-field nj-prod-col-6">
                      <span className="nj-prod-label"><span>版型<i className="nj-prod-req">*</i></span>{fitCapability?.allowedActions.includes('CREATE') ? <UiButton type="text" className="nj-prod-label-action" disabled={writeBusy} onClick={() => setInlineModal('FIT')}>+ 新增版型</UiButton> : null}</span>
                      <RemoteCandidateSelect scope={p.scope} reader={reader} kind="fits" mode="multiple" ariaLabel="版型" placeholder="搜索或选择版型" disabled={writeBusy} refreshTick={specRefreshTick} value={selection.fits} labels={labels} onLabels={mergeLabels} onCodes={mergeFitCodes} onChange={ids => { fitTouchedRef.current = true; setSelection(prev => ({ ...prev, fits: ids })); setFieldErrors(old => old.filter(x => x !== '版型')); setDirty(true); }} denied={deniedHttp} />
                    </ProductField>
                  </div>
                  <ProductEditorBarcodesPanelV2 canSupplement={Boolean(base) && !writeBusy} canAddMain={Boolean(base?.values.defaultBarcodeSchemeId && !dirty && !writeBusy && !needsBaseline)} onAddMain={(skuId, bc) => void handleAddMainBarcode(skuId, bc)} skus={base?.skus ?? restoredDraft?.skus ?? []} barcodes={base?.barcodes ?? restoredDraft?.barcodes ?? []} draft={barcodeDraft} names={labels} sizeOrder={currentSizeGroup?.sizes.map(s => s.id)} schemeLabel={String(activeSchemeLabel)} onChangeScheme={() => setSchemeModalOpen(true)} missingSystemItemCode={!values.systemItemCode?.trim()} missingDefaultScheme={!effectiveSchemeId} generateSkuIds={generateSkuIds} onChangeGenerateSkuIds={ids => { setGenerateSkuIds(ids); setDirty(true); }} onChangeDraft={rows => { setBarcodeDraft(rows); setDirty(true); }} {...(!base ? { preview: { colorIds: selection.colors, fitIds: selection.fits, sizeIds: currentSizeGroup?.sizes.map(s => s.id) ?? [] }, previewConfig: { schemeId: effectiveSchemeId ?? null, systemItemCode: values.systemItemCode ?? null, colorCodes, fitCodes, sizeCodes: EMPTY_CODE_MAP } } : {})} />
                </>
              ) : null}

              {activeTab === 'prices' ? (
                <div className="td-doc-meta nj-prod-form-surface" style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
                  <div className="nj-prod-sec-head"><h4 className="nj-prod-sec-title">核心定价</h4><span className="nj-prod-hint">{priceNotice || '支持从 Excel 复制 9 行价格直接粘贴'}</span></div>
                  <div className="nj-prod-price-grid-3" role="group" aria-label="核心定价">
                    {CORE_PRICE_FIELDS.map(pf => (
                      <div key={pf.key} className="nj-prod-field" onPaste={e => handlePricePaste(pf.key, e.clipboardData.getData('text/plain'), () => e.preventDefault())}>
                        <span className="nj-prod-label">{pf.label}</span>
                        <UiMoneyInput ariaLabel={pf.label} placeholder="未设置" disabled={writeBusy} value={values.prices[pf.key] ?? ''} onChange={v => updateValues({ prices: { ...values.prices, [pf.key]: v === '' ? null : v } })} />
                      </div>
                    ))}
                  </div>
                  <div className="nj-prod-divider" />
                  <div className="nj-prod-sec-head"><h4 className="nj-prod-sec-title">渠道批发价（五至十级）</h4></div>
                  <div className="nj-prod-price-grid-3" role="group" aria-label="渠道批发价">
                    {WHOLESALE_PRICE_FIELDS.map(pf => (
                      <div key={pf.key} className="nj-prod-field" onPaste={e => handlePricePaste(pf.key, e.clipboardData.getData('text/plain'), () => e.preventDefault())}>
                        <span className="nj-prod-label">{pf.label}</span>
                        <UiMoneyInput ariaLabel={pf.label} placeholder="未设置" disabled={writeBusy} value={values.prices[pf.key] ?? ''} onChange={v => updateValues({ prices: { ...values.prices, [pf.key]: v === '' ? null : v } })} />
                      </div>
                    ))}
                  </div>
                </div>
              ) : null}

              <div style={{ display: activeTab === 'images' ? 'flex' : 'none', flexDirection: 'column', gap: 14 }}>
                <div style={{ display: mediaSubTab === 'retouched' ? 'block' : 'none' }}>
                  <RetouchedPhotosPanelV2 styleCode={values.productCode} images={media.images} colors={selection.colors.map(id => ({ id, label: labels.get(id) ?? id }))} onPickColors={() => setActiveTab('specs')} scope={p.scope} readOriginal={media.readOriginal} denied={deniedHttp} topBarLeft={mediaSegmented} loading={media.loading} loadError={media.loadError} onRetryLoad={() => void media.reload()} versionMismatch={media.versionMismatch} error={media.error} pendingUploads={media.pendingUploads} onRetryUpload={media.retryUpload} onRemoveUpload={media.removeUpload} {...(media.canEdit ? { edit: { add: media.add, setMain: media.setMain, remove: media.remove } } : { unavailableEditReason: writeBusy ? '正在保存，暂不能修改图片。' : !mediaUpload ? '当前入口未接通精修图上传能力。' : '图片资料还在同步中，请点刷新后再修改。' })} />
                </div>
                <div style={{ display: mediaSubTab === 'mobile' ? 'block' : 'none' }}>
                  <MobileColorPhotosPanelV2 productId={base?.productId ?? p.productId} baseUrl={p.http.basePath} canEdit={!writeBusy} topBarLeft={mediaSegmented} onAccessFailure={p.onAccessFailure} onSummaryChange={setMobilePhotoSummary} onBusyChange={setMobileBusy} />
                </div>
              </div>
            </div>
          </div>
        )}
      </UiDrawer>

      <UiModal visible={deleteOpen} title="删除商品？" width={420} onCancel={() => { if (!(writeState.phase === 'submitting' && writeState.command?.action === 'DELETE')) setDeleteOpen(false); }} footer={<><UiButton disabled={writeState.phase === 'submitting' && writeState.command?.action === 'DELETE'} onClick={() => setDeleteOpen(false)}>取消</UiButton><UiButton type="primary" status="danger" loading={writeState.phase === 'submitting' && writeState.command?.action === 'DELETE'} disabled={!base || writeBusy || mediaUploading || needsBaseline} onClick={() => { if (base && !writeBusy && !mediaUploading && !needsBaseline) void controller.submit({ action: 'DELETE', id: base.productId, expectedVersion: base.version }).catch(e => setError(e instanceof Error ? e.message : '删除失败')); }}>确认删除</UiButton></>}><p>确定删除商品「{values.productCode} · {values.name}」吗？此操作不可撤销。</p>{writeState.phase === 'rejected' && writeState.command?.action === 'DELETE' && !needsBaseline ? <UiAlertBar tone="danger" label="删除失败">{writeState.error?.message}</UiAlertBar> : null}</UiModal>
      <UiModal visible={schemeModalOpen} title="更改条码规则" width={440} onCancel={() => setSchemeModalOpen(false)} footer={<UiButton type="primary" onClick={() => setSchemeModalOpen(false)}>完成</UiButton>}>
        <div className="td-doc-meta nj-prod-form-surface" style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
          <div className="nj-prod-field">
            <span className="nj-prod-label"><span>条码规则</span>{effectiveSchemeId ? <UiButton type="text" className="nj-prod-label-action" onClick={() => setViewSchemeId(effectiveSchemeId)}>查看规则编码详情</UiButton> : null}</span>
            <UiSelect ariaLabel="条码规则" placeholder="选择条码规则" disabled={writeBusy} value={effectiveSchemeId ?? ''} choices={schemeChoices} onChange={v => { schemeTouchedRef.current = true; updateValues({ defaultBarcodeSchemeId: v || null }); }} />
          </div>
          <p className="nj-prod-hint">西服、西裤默认使用 2026 条码方案，其他分类默认使用 2023 年条码方案；已有商品修改规则仅影响以后新生成的条码，不会重算已有主条码。</p>
        </div>
      </UiModal>

      {inlineModal && (inlineModal === 'COLOR' ? colorCapability : fitCapability) ? <DictionaryEntryModalV2 scope={p.scope} capability={(inlineModal === 'COLOR' ? colorCapability : fitCapability)!} entry={null} onAccessFailure={p.onAccessFailure} onSaved={res => handleInlineCreated(inlineModal, res)} onClose={() => setInlineModal(null)} /> : null}
      <BarcodeSchemeDetailModalV2 scope={p.scope} http={p.http} schemeId={viewSchemeId} onAccessFailure={p.onAccessFailure} onClose={() => setViewSchemeId(null)} />
      <UiModal visible={discardOpen} title="商品资料还没保存" width={420} onCancel={() => setDiscardOpen(false)} footer={<><UiButton onClick={() => setDiscardOpen(false)}>继续编辑</UiButton><UiButton type="primary" status="danger" onClick={() => { setDiscardOpen(false); p.onClose(); }}>放弃修改</UiButton></>}>
        <p style={{ margin: 0 }}>刚才修改的商品资料尚未保存，直接关闭会丢失，要放弃修改吗？</p>
      </UiModal>
    </>
  );
}

/* =========================================================
 * B. 只读角色四页签商品档案抽屉（严格字段隔离 + 无尺码组老商品兜底）
 * ========================================================= */
function ReadOnlyProductWorkbench(p: {
  productId: string;
  scope: ReadScope;
  http: HttpQueryOptions;
  principal: AuthenticationPrincipal;
  configuration: ProductionHostConfiguration;
  canEdit: boolean;
  activeTab: DrawerTab;
  onTabChange: (tab: DrawerTab) => void;
  onSwitchToEdit?: () => void;
  onAccessFailure: (kind: 'unauthenticated' | 'forbidden') => void;
  onClose: () => void;
}) {
  const fullReader = useMemo(
    () => createProductFullPageHttpReader(p.http, ['prices', 'barcodes']),
    [p.http],
  );
  const deniedHttp = useCallback((err: HttpQueryError) => {
    p.onAccessFailure(err.kind === 'unauthenticated' ? 'unauthenticated' : 'forbidden');
  }, [p.onAccessFailure]);

  const showSupplier = canViewProductSupplier(p.scope.identity);
  const showYear = canViewProductYear(p.scope.identity);
  const showConfidentialPrices = canViewConfidentialProductPrices(p.scope.identity);

  const [basics, setBasics] = useState<ProductBasics | null>(null);
  const [specs, setSpecs] = useState<ProductSpecifications | null>(null);
  const [prices, setPrices] = useState<ProductPriceDetails | null>(null);
  const [images, setImages] = useState<ProductImages | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const { activeTab, onTabChange: setActiveTab } = p;
  const [mediaSubTab, setMediaSubTab] = useState<MediaSubTab>('retouched');
  const tabBodyRef = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    if (tabBodyRef.current) tabBodyRef.current.scrollTop = 0;
  }, [activeTab]);
  const [mobilePhotoSummary, setMobilePhotoSummary] = useState<MobilePhotoSummary>({ totalPhotos: 0, completeColors: 0, totalColors: 0 });
  const [viewSchemeId, setViewSchemeId] = useState<string | null>(null);

  const loadAll = useCallback(async () => {
    if (!p.scope.active) return;
    setLoading(true);
    setError(null);
    const pid = entityId('product', p.productId);
    const req = {
      parameters: { productId: pid },
      signal: p.scope.signal,
      identity: p.scope.identity,
      routeInstanceId: p.scope.routeInstanceId,
      entityId: p.productId,
    };
    try {
      const [b, s, pr, im] = await Promise.all([
        fullReader.base?.read(req) ?? Promise.resolve(null),
        fullReader.specs?.read(req).catch(err => { if (isAccessDeniedError(err)) throw err; return null; }) ?? Promise.resolve(null),
        fullReader.prices?.read(req).catch(err => { if (isAccessDeniedError(err)) throw err; return null; }) ?? Promise.resolve(null),
        fullReader.images?.read(req).catch(err => { if (isAccessDeniedError(err)) throw err; return null; }) ?? Promise.resolve(null),
      ]);
      if (!p.scope.active) return;
      setBasics(b);
      setSpecs(s);
      setPrices(pr);
      setImages(im);
    } catch (e) {
      if (!p.scope.active) return;
      if (isAccessDeniedError(e)) deniedHttp(e);
      else setError(readProductsErrorMessage(e, '商品资料读取失败'));
    } finally {
      if (p.scope.active) setLoading(false);
    }
  }, [p.productId, p.scope, fullReader, deniedHttp]);

  useEffect(() => { void loadAll(); }, [loadAll]);

  const visiblePriceFields = showConfidentialPrices
    ? PRODUCT_PRICE_FIELDS
    : PRODUCT_PRICE_FIELDS.filter(f => f.key === 'retail_price');

  const readOriginal = useCallback(async (imageId: string, signal: AbortSignal) => {
    if (!fullReader.images) throw new Error('原图读取不可用');
    return (await fullReader.images.readImage({
      parameters: { productId: entityId('product', p.productId), imageId },
      signal,
      identity: p.scope.identity,
      routeInstanceId: p.scope.routeInstanceId,
      entityId: p.productId,
    })).url;
  }, [fullReader.images, p.productId, p.scope]);

  type HistoricalSku = ProductSpecifications['skus'][number];
  const historicalSkuCols = useMemo<readonly UiDataColumn<HistoricalSku>[]>(() => [
    { key: 'id', header: '原始 SKU', className: 'nj-prod-mono', render: r => r.id },
    { key: 'color', header: '颜色', render: r => specs?.colors.find(x => x.id === r.colorId)?.label ?? '未提供' },
    { key: 'fit', header: '版型', render: r => specs?.fits.find(x => x.id === r.fitId)?.label ?? '未提供' },
    { key: 'size', header: '尺码', render: r => specs?.sizes.find(x => x.id === r.sizeId)?.label ?? '未提供' },
  ], [specs]);

  const roMediaSegmented = (
    <UiSegmented<MediaSubTab>
      ariaLabel="商品图片分类"
      value={mediaSubTab}
      onChange={setMediaSubTab}
      items={[
        { value: 'retouched', label: `精修图 (${images?.images.length ?? 0})` },
        { value: 'mobile', label: `手机实拍图 (${mobilePhotoSummary.totalPhotos})` },
      ]}
    />
  );

  return (
    <>
      <UiDrawer
        visible
        width="min(calc(100vw - 48px), 1080px)"
        className="nj-prod-drawer"
        closeLabel="返回商品列表"
        onClose={p.onClose}
        title={
          <div className="td-head-left">
            <span className="td-doc-no">{basics?.code ?? '商品档案'}</span>
            {basics?.code ? <ProductCodeCopy code={basics.code} /> : null}
            {basics?.name ? <span className="td-doc-no">· {basics.name}</span> : null}
            {!p.canEdit ? <UiStatusTag tone="neutral" label="只读查看" /> : null}
          </div>
        }
        {...(p.canEdit && p.onSwitchToEdit ? {
          extra: (
            <div className="td-head-actions">
              <UiButton type="primary" onClick={p.onSwitchToEdit}>编辑</UiButton>
            </div>
          ),
        } : {})}
      >
        {error ? <div className="nj-prod-drawer-alerts"><UiAlertBar tone="danger" label="读取失败" actions={<UiButton type="text" onClick={() => void loadAll()}>重试</UiButton>}>{error}</UiAlertBar></div> : null}

        {loading ? (
          <div style={{ padding: 24, display: 'flex', flexDirection: 'column', gap: 12 }} aria-busy="true">
            <span className="nj-prod-hint">正在读取商品档案…</span>
            <span className="nj-skeleton" style={{ width: '45%', height: 18 }} />
            <span className="nj-skeleton" style={{ width: '100%', height: 32 }} />
          </div>
        ) : (
          <div className="nj-prod-drawer-shell">
            <Tabs className="nj-theme nj-prod-drawer-tabs" type="line" headerPadding={false} activeTab={activeTab} onChange={k => setActiveTab(k as DrawerTab)}>
              <Tabs.TabPane key="main" title="基础资料" />
              <Tabs.TabPane key="specs" title="规格与条码" />
              <Tabs.TabPane key="prices" title="商品价格" />
              <Tabs.TabPane key="images" title="商品图片" />
            </Tabs>

            <div ref={tabBodyRef} className={`nj-prod-tab-body${activeTab === 'specs' ? ' is-specs' : ''}`}>
              {activeTab === 'main' ? (
                <>
                  <div className="td-meta-grid-12 nj-prod-grid-12">
                    <div className="nj-prod-field nj-prod-col-4"><span className="nj-prod-label">款号</span><span className="nj-prod-ro-val nj-tabular">{basics?.code ?? '—'}</span></div>
                    <div className="nj-prod-field nj-prod-col-4"><span className="nj-prod-label">商品名称</span><span className="nj-prod-ro-val">{basics?.name ?? '—'}</span></div>
                    <div className="nj-prod-field nj-prod-col-4"><span className="nj-prod-label">系统货号</span><span className="nj-prod-ro-val nj-prod-mono">{basics?.systemCode ?? '—'}</span></div>
                    <div className="nj-prod-field nj-prod-col-4"><span className="nj-prod-label">商品分类</span><span className="nj-prod-ro-val">{basics?.categoryLabel ?? '—'}</span></div>
                    {showSupplier ? <div className="nj-prod-field nj-prod-col-4"><span className="nj-prod-label">供应商</span><span className="nj-prod-ro-val">{basics?.supplierLabel ?? '—'}</span></div> : null}
                    {showYear ? <div className="nj-prod-field nj-prod-col-2"><span className="nj-prod-label">年份</span><span className="nj-prod-ro-val">{basics?.yearLabel ?? '—'}</span></div> : null}
                    <div className="nj-prod-field nj-prod-col-2"><span className="nj-prod-label">季节</span><span className="nj-prod-ro-val">{basics?.seasonLabel ?? '—'}</span></div>
                    <div className="nj-prod-field nj-prod-col-4"><span className="nj-prod-label">厚薄</span><span className="nj-prod-ro-val">{basics?.thickness ?? '—'}</span></div>
                    <div className="nj-prod-field nj-prod-col-4"><span className="nj-prod-label">领型 / 裤型</span><span className="nj-prod-ro-val">{basics?.collarPantsType ?? '—'}</span></div>

                  </div>
                </>
              ) : null}
              {activeTab === 'specs' ? (
                <>
                  <div className="td-meta-grid-12 nj-prod-grid-12 nj-prod-spec-config">
                    <div className="nj-prod-field nj-prod-col-12"><span className="nj-prod-label">颜色 · 已选 {specs?.colors.length ?? 0} 色</span><div className="nj-prod-inline-row">{specs?.colors.map(c => <Tag key={c.id} className="arco-select-tag"><span className="nj-prod-color-cell"><span className="nj-prod-swatch-dot" style={{ background: resolveColorSwatchHex(c.label) }} />{c.label}</span></Tag>)}</div></div>
                    <div className="nj-prod-field nj-prod-col-6"><span className="nj-prod-label">尺码组</span><span className="nj-prod-ro-val">{specs?.sizeGroup?.label ?? '未设置'}</span></div>
                    <div className="nj-prod-field nj-prod-col-6"><span className="nj-prod-label">版型</span><span className="nj-prod-ro-val">{specs?.fits.map(f => f.label).join('、') || '—'}</span></div>
                  </div>
                  {specs && specs.sizeGroup === null && specs.skus.length > 0 ? (
                    <details>
                      <summary className="nj-prod-hint" style={{ cursor: 'pointer' }}>原规格资料（尺码组资料未提供，原始身份保留 · 共 {specs.skus.length} 条）</summary>
                      <div className="nj-prod-table-box" style={{ marginTop: 6 }}><UiDataTable<HistoricalSku> ariaLabel="历史无尺码组原规格资料" rows={specs.skus} columns={historicalSkuCols} rowKey={r => r.id} /></div>
                    </details>
                  ) : null}
                  <ProductReadOnlyBarcodesPanelV2 scope={p.scope} http={p.http} productId={p.productId} reader={fullReader.barcodes} denied={deniedHttp} onViewScheme={setViewSchemeId} />
                </>
              ) : null}

              {activeTab === 'prices' ? (
                <>
                  <div className="nj-prod-sec-head"><h4 className="nj-prod-sec-title">核心定价</h4></div>
                  <div className="nj-prod-price-grid-3">
                    {visiblePriceFields.filter(f => f.primary).map(pf => {
                      const val = prices?.prices[pf.key] ?? (pf.key === 'retail_price' ? basics?.retailPrice ?? null : null);
                      return <div key={pf.key} className="nj-prod-field"><span className="nj-prod-label">{pf.label}</span><span className="nj-prod-ro-val nj-tabular" style={{ fontWeight: pf.key === 'retail_price' ? 600 : 500 }}>{val !== null && val !== '' ? `¥${formatProductPrice(val)}` : '—'}</span></div>;
                    })}
                  </div>
                  {showConfidentialPrices ? (
                    <>
                      <div className="nj-prod-divider" />
                      <div className="nj-prod-sec-head"><h4 className="nj-prod-sec-title">渠道批发价（五至十级）</h4></div>
                      <div className="nj-prod-price-grid-3">
                        {visiblePriceFields.filter(f => !f.primary).map(pf => {
                          const val = prices?.prices[pf.key] ?? null;
                          return <div key={pf.key} className="nj-prod-field"><span className="nj-prod-label">{pf.label}</span><span className="nj-prod-ro-val nj-tabular">{val !== null && val !== '' ? `¥${formatProductPrice(val)}` : '—'}</span></div>;
                        })}
                      </div>
                    </>
                  ) : null}
                </>
              ) : null}

              <div style={{ display: activeTab === 'images' ? 'flex' : 'none', flexDirection: 'column', gap: 14 }}>
                <div style={{ display: mediaSubTab === 'retouched' ? 'block' : 'none' }}><RetouchedPhotosPanelV2 styleCode={basics?.code ?? ''} images={images?.images ?? []} colors={specs?.colors ?? null} scope={p.scope} readOriginal={readOriginal} denied={deniedHttp} topBarLeft={roMediaSegmented} /></div>
                <div style={{ display: mediaSubTab === 'mobile' ? 'block' : 'none' }}><MobileColorPhotosPanelV2 productId={p.productId} baseUrl={p.http.basePath} canEdit={false} topBarLeft={roMediaSegmented} onAccessFailure={p.onAccessFailure} onSummaryChange={setMobilePhotoSummary} /></div>
              </div>
            </div>
          </div>
        )}
      </UiDrawer>
      <BarcodeSchemeDetailModalV2 scope={p.scope} http={p.http} schemeId={viewSchemeId} onAccessFailure={p.onAccessFailure} onClose={() => setViewSchemeId(null)} />
    </>
  );
}

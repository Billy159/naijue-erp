import './products.css';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Tabs } from '@arco-design/web-react';
import { LatestQuery } from '../../../loading/latest-query.ts';
import type { CatalogueSettingsCategory } from '../../../product-settings/colors/contracts.ts';
import { createCatalogueSettingsHttpReader } from '../../../product-settings/colors/http-reader.ts';
import type { ProductSettingTab } from '../../../product-settings/size-groups/contracts.ts';
import type { V2RegisteredPageProps } from '../../app/registry.ts';
import { UiAlertBar, UiButton, UiListPage, UiModal, UiPageHeader } from '../../ui/index.ts';
import { isAccessDeniedError, readProductsErrorMessage } from './adapters.ts';
import { BarcodeSchemesPanelV2, DictionaryManagerPanelV2 } from './CataloguePanelsV2.tsx';
import { ProductCategorySidebarV2 } from './ProductCategorySidebarV2.tsx';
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
  const [selectedId, setSelectedId] = useState<string | null>(p.initialRoute.selectedId ?? null);

  const onAccessFailure = useCallback((kind: 'unauthenticated' | 'forbidden') => {
    p.session.onAccessFailure({ kind });
  }, [p.session]);

  const load = useCallback(async () => {
    if (!scope.active) return;
    setLoading(true);
    setError(null);
    const q = new LatestQuery<Record<string, never>, { readonly items: readonly CatalogueSettingsCategory[] }>({
      scope,
      execute: read => reader.readCategories(read),
    });
    try {
      const outcome = await q.run({});
      if (!scope.active) return;
      if (outcome.status === 'success') setCategories(outcome.data.items);
      else if (outcome.status === 'error') {
        if (isAccessDeniedError(outcome.error)) onAccessFailure(outcome.error.kind === 'unauthenticated' ? 'unauthenticated' : 'forbidden');
        else setError(readProductsErrorMessage(outcome.error, '商品分类读取失败'));
      }
    } finally {
      q.dispose();
      if (scope.active) setLoading(false);
    }
  }, [scope, reader, onAccessFailure]);

  useEffect(() => { void load(); }, [load]);

  return (
    <UiListPage>
      <UiPageHeader
        title="商品分类"
        actions={<UiButton onClick={() => { window.location.hash = '#products'; }}>返回商品信息</UiButton>}
      />
      {error ? (
        <div className="nj-prod-drawer-alerts">
          <UiAlertBar tone="danger" label="读取失败" actions={<UiButton type="text" onClick={() => void load()}>重试</UiButton>}>{error}</UiAlertBar>
        </div>
      ) : null}
      <ProductCategorySidebarV2
        standalone
        scope={scope}
        http={p.session.http}
        principal={p.principal}
        configuration={p.configuration}
        categories={categories}
        loading={loading}
        totalProducts={null}
        selectedCategoryId={selectedId}
        onSelectCategory={setSelectedId}
        onCatalogueChanged={() => void load()}
        onAccessFailure={onAccessFailure}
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
    p.registerLeaveGuard?.(() => ({ canLeave: !dirtyRef.current }));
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

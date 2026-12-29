import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Tabs, Tag } from '@arco-design/web-react';
import type { ProductPriceDetails } from '../../../../../../packages/application/src/product-details-query-ports.ts';
import { entityId } from '../../../../../../packages/domain/src/values.ts';
import type { AuthenticationPrincipal } from '../../../authentication/contracts.ts';
import type { ProductBasics, ProductImages, ProductSpecifications } from '../../../inventory/product-contracts.ts';
import type { ReadScope } from '../../../loading/read-scope.ts';
import { createProductFullPageHttpReader } from '../../../products/product-page-http-reader.ts';
import { canViewConfidentialProductPrices, canViewProductSupplier, canViewProductYear } from '../../../products/product-supplier-visibility.ts';
import type { HttpQueryError, HttpQueryOptions } from '../../../transport/http-query.ts';
import { UiAlertBar, UiButton, UiSegmented, UiDataTable, UiDrawer, UiStatusTag, type UiDataColumn } from '../../ui/index.ts';
import { isAccessDeniedError, readProductsErrorMessage } from './adapters.ts';
import { BarcodeSchemeDetailModalV2 } from './CataloguePanelsV2.tsx';
import { ProductReadOnlyBarcodesPanelV2 } from './ProductBarcodesStockV2.tsx';
import { ProductImageLibrariesV2 } from './ChatgptImagesPanelV2.tsx';
import { MobileColorPhotosPanelV2, RetouchedPhotosPanelV2, type MobilePhotoSummary } from './ProductMediaPanelsV2.tsx';
import { PRODUCT_PRICE_FIELDS, formatProductPrice, resolveColorSwatchHex } from './routes-core.ts';
import { type DrawerTab, type MediaSubTab, ProductCodeCopy, PRICE_COLUMNS } from './ProductWorkbenchSharedV2.tsx';

/* =========================================================
 * B. 只读角色四页签商品档案抽屉（严格字段隔离 + 无尺码组老商品兜底）
 * ========================================================= */
export function ReadOnlyProductWorkbench(p: {
  productId: string;
  scope: ReadScope;
  http: HttpQueryOptions;
  principal: AuthenticationPrincipal;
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
                  <div className="nj-prod-sec-head"><h4 className="nj-prod-sec-title">{showConfidentialPrices ? '价格体系（按线上 9 项标准顺序）' : '零售定价'}</h4></div>
                  {showConfidentialPrices ? (
                    <div className="nj-prod-price-card">
                      {PRICE_COLUMNS.map((col, colIdx) => (
                        <div key={colIdx} className="nj-prod-price-col">
                          {col.map(pf => {
                            const val = prices?.prices[pf.key] ?? (pf.key === 'retail_price' ? basics?.retailPrice ?? null : null);
                            return <div key={pf.key} className={`nj-prod-price-row${pf.primary ? ' is-key' : ''}`}><span className="nj-prod-price-name"><span className="nj-prod-price-idx">{pf.index}</span><span>{pf.label}</span></span><span className="nj-prod-ro-val nj-tabular" style={{ fontWeight: pf.primary ? 600 : 500 }}>{val !== null && val !== '' ? `¥${formatProductPrice(val)}` : '—'}</span></div>;
                          })}
                        </div>
                      ))}
                    </div>
                  ) : (
                    <div className="nj-prod-price-card is-single">
                      {visiblePriceFields.map(pf => {
                        const val = prices?.prices[pf.key] ?? (pf.key === 'retail_price' ? basics?.retailPrice ?? null : null);
                        return <div key={pf.key} className="nj-prod-price-row is-key"><span className="nj-prod-price-name"><span className="nj-prod-price-idx">1</span><span>{pf.label}</span></span><span className="nj-prod-ro-val nj-tabular" style={{ fontWeight: 600 }}>{val !== null && val !== '' ? `¥${formatProductPrice(val)}` : '—'}</span></div>;
                      })}
                    </div>
                  )}
                </>
              ) : null}

              <div style={{ display: activeTab === 'images' ? 'flex' : 'none', flexDirection: 'column', gap: 14 }}>
                <div style={{ display: mediaSubTab === 'retouched' ? 'block' : 'none' }}>
                  <ProductImageLibrariesV2 key={p.productId} productId={p.productId} baseUrl={p.http.basePath}
                    topBarLeft={roMediaSegmented} onAccessFailure={p.onAccessFailure}>
                    <RetouchedPhotosPanelV2 styleCode={basics?.code ?? ''} images={images?.images ?? []} colors={specs?.colors ?? null} scope={p.scope} readOriginal={readOriginal} denied={deniedHttp} topBarLeft={roMediaSegmented} />
                  </ProductImageLibrariesV2>
                </div>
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

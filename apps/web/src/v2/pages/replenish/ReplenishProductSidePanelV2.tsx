import { useCallback, useEffect, useRef, useState } from 'react';
import { copyProductCode } from '../../../components/copy-product-code.ts';
import type { ProductBasics, ProductImageSummary, ProductReadOnlyReader, ProductSpecifications } from '../../../inventory/product-contracts.ts';
import type { ReadScope } from '../../../loading/read-scope.ts';
import { canViewProductSupplier, canViewProductYear } from '../../../products/product-supplier-visibility.ts';
import { HttpQueryError } from '../../../transport/http-query.ts';
import { UiButton, UiProductPhotos, type ProductPhotoGroup, type ProductPhotoRole } from '../../ui/index.ts';

const CLOSE_ICON = <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" aria-hidden="true"><path d="M4 4l8 8M12 4l-8 8" /></svg>;
const ROLES: readonly { role: ProductPhotoRole; label: string }[] = [
  { role: 'MAIN', label: '主图' },
  { role: 'WHITE_BACKGROUND', label: '白底图' },
  { role: 'HANG_TAG', label: '吊牌图' },
  { role: 'DETAIL', label: '详情图' },
];

function groupImages(code: string, images: readonly ProductImageSummary[] | undefined) {
  const imageIdByUrl = new Map<string, string>();
  const groups: ProductPhotoGroup[] = [];
  if (!images?.length) return { groups, imageIdByUrl };
  for (const { role, label } of ROLES) {
    const matched = images.filter(img => img.role === role);
    if (matched.length) {
      groups.push({
        role,
        label,
        photos: matched.map((img, i) => {
          imageIdByUrl.set(img.thumbnailUrl, img.id);
          return { url: img.thumbnailUrl, label: img.label || `${code} · ${label} ${i + 1}`, filename: `${code}_${label}_${i + 1}.jpg` };
        }),
      });
    }
  }
  return { groups, imageIdByUrl };
}

export interface ReplenishViewedProductTarget {
  readonly rowKey: string;
  readonly productId: string;
  readonly code: string;
  readonly name: string;
}

export function ReplenishProductSidePanelV2(p: {
  target: ReplenishViewedProductTarget;
  productReader: ProductReadOnlyReader;
  scope: ReadScope;
  denied: (error: HttpQueryError) => void;
  onClose: () => void;
}) {
  const [copied, setCopied] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [state, setState] = useState<{
    productId: string | null;
    basics: ProductBasics | null;
    specs: ProductSpecifications | null;
    groups: ProductPhotoGroup[];
    loading: boolean;
    error: boolean;
  }>({ productId: null, basics: null, specs: null, groups: [], loading: true, error: false });
  const idMapRef = useRef<{ productId: string | null; map: Map<string, string> }>({ productId: null, map: new Map() });
  const copyGenRef = useRef(0);
  const copyTimerRef = useRef<number | null>(null);

  useEffect(() => {
    copyGenRef.current += 1;
    if (copyTimerRef.current !== null) {
      window.clearTimeout(copyTimerRef.current);
      copyTimerRef.current = null;
    }
    setCopied(false);
    return () => {
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
        copyTimerRef.current = null;
      }
    };
  }, [p.target.productId]);

  useEffect(() => {
    if (!p.scope.active) return;
    const productId = p.target.productId;
    const ctrl = new AbortController();
    const signal = AbortSignal.any([p.scope.signal, ctrl.signal]);
    idMapRef.current = { productId, map: new Map() };
    setState({ productId, basics: null, specs: null, groups: [], loading: true, error: false });
    void (async () => {
      const req = { parameters: { productId }, signal, identity: p.scope.identity, routeInstanceId: p.scope.routeInstanceId, entityId: productId };
      let accessErr: HttpQueryError | null = null;
      const safe = async <T,>(t: Promise<T>): Promise<T | null> => {
        try {
          return await t;
        } catch (e) {
          if (e instanceof HttpQueryError && ['unauthenticated', 'forbidden'].includes(e.kind) && !accessErr) accessErr = e;
          return null;
        }
      };
      const [basics, specs, images] = await Promise.all([
        safe(p.productReader.readProductBasics(req)),
        safe(p.productReader.readProductSpecifications(req)),
        safe(p.productReader.readProductImages(req)),
      ]);
      if (signal.aborted) return;
      if (accessErr) {
        p.denied(accessErr);
        return;
      }
      if (!basics && !specs && !images) {
        setState({ productId, basics: null, specs: null, groups: [], loading: false, error: true });
        return;
      }
      const { groups, imageIdByUrl } = groupImages(basics?.code ?? p.target.code, images?.images);
      idMapRef.current = { productId, map: imageIdByUrl };
      setState({ productId, basics, specs, groups, loading: false, error: false });
    })();
    return () => ctrl.abort();
  }, [p.target.productId, p.target.code, p.productReader, p.scope, attempt, p.denied]);

  const downloadAll = useCallback(async (items: { url: string; filename: string }[]) => {
    const productId = p.target.productId;
    if (!p.scope.active) return;
    for (const item of items) {
      if (idMapRef.current.productId !== productId || !p.scope.active) return;
      let url = item.url;
      const imageId = idMapRef.current.map.get(item.url);
      if (imageId) {
        try {
          const orig = await p.productReader.readProductImage({
            parameters: { productId, imageId },
            signal: p.scope.signal,
            identity: p.scope.identity,
            routeInstanceId: p.scope.routeInstanceId,
            entityId: productId,
          });
          if (orig.url) url = orig.url;
        } catch {}
      }
      if (idMapRef.current.productId !== productId || !p.scope.active) return;
      const a = document.createElement('a');
      a.href = url;
      a.download = item.filename;
      a.rel = 'noopener';
      document.body.appendChild(a);
      a.click();
      a.remove();
      await new Promise(r => window.setTimeout(r, 120));
    }
  }, [p.target.productId, p.productReader, p.scope]);

  const loading = state.productId !== p.target.productId || state.loading;
  const code = state.basics?.code || p.target.code;
  const name = state.basics?.name || p.target.name;
  const priceRaw = state.basics?.retailPrice;
  const price = priceRaw ? (priceRaw.startsWith('¥') ? priceRaw : `¥${priceRaw}`) : '';
  const attrs: [string, string | null | undefined][] = [
    ['系统货号', state.basics?.systemCode],
    ['商品分类', state.basics?.categoryLabel],
    ...(canViewProductYear(p.scope.identity) ? [['年份', state.basics?.yearLabel] as [string, string | null | undefined]] : []),
    ['季节', state.basics?.seasonLabel],
    ['厚薄', state.basics?.thickness],
    ['领型 / 裤型', state.basics?.collarPantsType],
    ...(canViewProductSupplier(p.scope.identity) ? [['供应商', state.basics?.supplierLabel] as [string, string | null | undefined]] : []),
  ];
  const colors = state.specs?.colors.map(c => c.label) ?? [];
  const fits = state.specs?.fits.map(f => f.label) ?? [];
  const hasRetouched = state.groups.some(g => g.photos.length > 0);

  return (
    <aside
      className="td-scan-pane is-split"
      aria-label="商品资料侧拉窗"
      onKeyDown={e => {
        if (e.key === 'Escape' && !e.nativeEvent.isComposing) {
          e.preventDefault();
          e.stopPropagation();
          p.onClose();
        }
      }}
    >
      <div className="td-scan-head">
        <div className="td-scan-head-title">
          <strong>商品资料</strong>
          {code ? (
            <span className="rp-prod-code-group">
              <span className="rp-prod-code">{code}</span>
              <button
                type="button"
                className={`rp-prod-copy-icon${copied ? ' is-copied' : ''}`}
                aria-label={copied ? '已复制款号' : '复制款号'}
                title={copied ? '已复制款号' : '复制款号'}
                onClick={() => {
                  const gen = ++copyGenRef.current;
                  void copyProductCode(code, (_msg, ok) => {
                    if (!ok || copyGenRef.current !== gen) return;
                    if (copyTimerRef.current !== null) window.clearTimeout(copyTimerRef.current);
                    setCopied(true);
                    copyTimerRef.current = window.setTimeout(() => {
                      copyTimerRef.current = null;
                      if (copyGenRef.current === gen) setCopied(false);
                    }, 1600);
                  });
                }}
              >
                {copied ? (
                  <svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                    <path d="M3.5 8.5 6.5 11.5 12.5 4.5" />
                  </svg>
                ) : (
                  <svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                    <rect x="5.5" y="5.5" width="8" height="8" rx="1.5" />
                    <path d="M10.5 5.5V3.5A1.5 1.5 0 0 0 9 2H3.5A1.5 1.5 0 0 0 2 3.5V9a1.5 1.5 0 0 0 1.5 1.5h2" />
                  </svg>
                )}
              </button>
            </span>
          ) : null}
        </div>
        <UiButton type="text" className="nj-close-btn" onClick={p.onClose} aria-label="关闭商品资料">{CLOSE_ICON}</UiButton>
      </div>
      <div className="td-prod-side-body">
        {loading ? (
          <div className="td-skel-side" aria-label="正在读取商品资料" aria-busy="true">
            <div className="rp-prod-skel-head">
              <span className="nj-skel-bar" style={{ width: '58%', height: 22 }} />
              <span className="nj-skel-bar" style={{ width: 64, height: 20 }} />
            </div>
            <div className="td-prod-grid-2">
              {Array.from({ length: 6 }, (_, i) => (
                <div key={i} className="td-prod-kv-box">
                  <span className="nj-skel-bar" style={{ width: 48, height: 12 }} />
                  <span className="nj-skel-bar" style={{ width: '74%', height: 16, marginTop: 6 }} />
                </div>
              ))}
            </div>
          </div>
        ) : state.error ? (
          <div className="nj-muted rp-prod-error">
            商品资料读取失败。 <UiButton type="text" onClick={() => setAttempt(n => n + 1)}>重试</UiButton>
          </div>
        ) : (
          <>
            <div className="td-prod-title-bar">
              <div className="td-prod-title-left">
                <h4>{name}</h4>
                {!hasRetouched ? <span className="td-prod-no-img">暂无精修图</span> : null}
              </div>
              {price ? <span className="td-prod-price">{price}</span> : null}
            </div>
            {hasRetouched ? (
              <div className="td-prod-photo-section">
                <UiProductPhotos groups={state.groups} styleCode={code} zoomPosition="left" onDownloadAll={items => { void downloadAll(items); }} />
              </div>
            ) : null}
            <dl className="td-prod-grid-2">
              {attrs.map(([k, v]) => (
                <div key={k} className="td-prod-kv-box">
                  <dt>{k}</dt>
                  <dd className={v ? undefined : 'is-empty'}>{v || '—'}</dd>
                </div>
              ))}
            </dl>
            <div className="td-prod-spec-block">
              <div className="td-prod-spec-group">
                <span>颜色</span>
                <div className="td-prod-pills">
                  {colors.length ? colors.map(c => <span key={c} className="td-prod-pill">{c}</span>) : <span className="nj-muted">未设置</span>}
                </div>
              </div>
              <div className="td-prod-spec-group">
                <span>版型</span>
                <div className="td-prod-pills">
                  {fits.length ? fits.map(f => <span key={f} className="td-prod-pill">{f}</span>) : <span className="nj-muted">未设置</span>}
                </div>
              </div>
              <div className="td-prod-spec-group">
                <span>所属尺码组</span>
                <div className="td-prod-pills">
                  <span className="td-prod-pill" title={state.specs?.sizes.map(s => s.label).join(' / ') ?? ''}>{state.specs?.sizeGroup?.label ?? '—'}</span>
                </div>
              </div>
            </div>
          </>
        )}
      </div>
    </aside>
  );
}

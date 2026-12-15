import { useEffect, useRef, useState } from 'react';
import { copyProductCode } from '../../../components/copy-product-code.ts';
import type { Selection } from '../../../inventory/contracts.ts';
import type { ProductReadOnlyReader } from '../../../inventory/product-contracts.ts';
import type { ReadScope } from '../../../loading/read-scope.ts';
import { canViewProductSupplier, canViewProductYear } from '../../../products/product-supplier-visibility.ts';
import type { HttpQueryError } from '../../../transport/http-query.ts';
import { UiButton, UiDrawer, UiProductPhotos } from '../../ui/index.ts';
import { useProductArchive } from '../transfer/adapters.ts';

export interface InventoryProductDrawerV2Props {
  readonly product: Selection | null;
  readonly productReader: ProductReadOnlyReader;
  readonly scope: ReadScope;
  readonly denied: (error: HttpQueryError) => void;
  readonly onClose: () => void;
}

export function InventoryProductDrawerV2(p: InventoryProductDrawerV2Props) {
  const [copied, setCopied] = useState(false);
  const copyTimerRef = useRef<number | null>(null);
  const copyGenRef = useRef(0);
  const archive = useProductArchive({
    productId: p.product?.id ?? null,
    productReader: p.productReader,
    scope: p.scope,
    denied: p.denied,
  });

  useEffect(() => {
    setCopied(false);
    return () => {
      copyGenRef.current++;
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
        copyTimerRef.current = null;
      }
    };
  }, [p.product?.id]);

  const showSupplier = canViewProductSupplier(p.scope.identity);
  const showYear = canViewProductYear(p.scope.identity);

  const code = archive.basics?.code || p.product?.label || '';
  const name = archive.basics?.name || '—';
  const priceRaw = archive.basics?.retailPrice;
  const price = priceRaw ? (priceRaw.startsWith('¥') ? priceRaw : `¥${priceRaw}`) : '';

  const attrs: readonly [string, string | null | undefined][] = [
    ['系统货号', archive.basics?.systemCode],
    ['商品分类', archive.basics?.categoryLabel],
    ...(showYear ? [['年份', archive.basics?.yearLabel] as [string, string | null | undefined]] : []),
    ['季节', archive.basics?.seasonLabel],
    ['厚薄', archive.basics?.thickness],
    ['领型 / 裤型', archive.basics?.collarPantsType],
    ...(showSupplier ? [['供应商', archive.basics?.supplierLabel] as [string, string | null | undefined]] : []),
  ];

  const colors = archive.specs?.colors.map(c => c.label) ?? [];
  const fits = archive.specs?.fits.map(f => f.label) ?? [];
  const sizeGroupLabel = archive.specs?.sizeGroup?.label ?? '—';
  const sizeGroupTitle = archive.specs?.sizes.map(s => s.label).join(' / ') ?? '';
  const hasRetouched = archive.groups.some(g => g.photos.length > 0);

  return (
    <UiDrawer
      visible={p.product !== null}
      width={380}
      className="inv-v2-prod-drawer"
      closeLabel="关闭商品资料"
      onClose={p.onClose}
      title={
        <div className="inv-v2-prod-head-title">
          <strong>商品资料</strong>
          {code ? (
            <span className="inv-v2-prod-code-group">
              <span className="inv-v2-prod-code">{code}</span>
              <button
                type="button"
                className={`inv-v2-prod-copy-icon${copied ? ' is-copied' : ''}`}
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
      }
    >
      {archive.loading ? (
        <div className="inv-v2-prod-skel" aria-label="正在读取商品资料" aria-busy="true">
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 12 }}>
            <span className="nj-skel-bar" style={{ width: '60%', height: 20 }} />
            <span className="nj-skel-bar" style={{ width: 58, height: 18 }} />
          </div>
          <div className="inv-v2-prod-grid">
            {Array.from({ length: 6 }, (_, i) => (
              <div key={i} className="inv-v2-prod-kv">
                <span className="nj-skel-bar" style={{ width: 46, height: 11 }} />
                <span className="nj-skel-bar" style={{ width: '74%', height: 15, marginTop: 6 }} />
              </div>
            ))}
          </div>
          <div className="inv-v2-prod-specs">
            {Array.from({ length: 3 }, (_, i) => (
              <div key={i} className="inv-v2-prod-spec-group">
                <span className="nj-skel-bar" style={{ width: 44, height: 12 }} />
                <div style={{ display: 'flex', gap: 6, marginTop: 6 }}>
                  <span className="nj-skel-bar" style={{ width: 50, height: 22 }} />
                  <span className="nj-skel-bar" style={{ width: 50, height: 22 }} />
                  <span className="nj-skel-bar" style={{ width: 64, height: 22 }} />
                </div>
              </div>
            ))}
          </div>
        </div>
      ) : archive.error ? (
        <div className="nj-muted" style={{ padding: '20px 0' }}>
          商品资料读取失败。{' '}
          <UiButton type="text" onClick={archive.retry}>
            重试
          </UiButton>
        </div>
      ) : (
        <>
          <div className="inv-v2-prod-title-bar">
            <div className="inv-v2-prod-title-left">
              <h4>{name}</h4>
              {!hasRetouched ? <span className="inv-v2-prod-no-img">暂无精修图</span> : null}
            </div>
            {price ? <span className="inv-v2-prod-price">{price}</span> : null}
          </div>

          {hasRetouched ? (
            <div className="inv-v2-prod-photos">
              <UiProductPhotos
                groups={[...archive.groups]}
                styleCode={code}
                zoomPosition="left"
                onDownloadAll={items => {
                  void archive.downloadAll(items);
                }}
              />
            </div>
          ) : null}

          <dl className="inv-v2-prod-grid">
            {attrs.map(([label, val]) => (
              <div key={label} className="inv-v2-prod-kv">
                <dt>{label}</dt>
                <dd className={val ? undefined : 'is-empty'}>{val || '—'}</dd>
              </div>
            ))}
          </dl>

          <div className="inv-v2-prod-specs">
            <div className="inv-v2-prod-spec-group">
              <span>颜色</span>
              <div className="inv-v2-prod-pills">
                {colors.length ? colors.map(c => <span key={c} className="inv-v2-prod-pill">{c}</span>) : <span className="nj-muted">未设置</span>}
              </div>
            </div>
            <div className="inv-v2-prod-spec-group">
              <span>版型</span>
              <div className="inv-v2-prod-pills">
                {fits.length ? fits.map(f => <span key={f} className="inv-v2-prod-pill">{f}</span>) : <span className="nj-muted">未设置</span>}
              </div>
            </div>
            <div className="inv-v2-prod-spec-group">
              <span>所属尺码组</span>
              <div className="inv-v2-prod-pills">
                <span className="inv-v2-prod-pill" title={sizeGroupTitle}>
                  {sizeGroupLabel}
                </span>
              </div>
            </div>
          </div>
        </>
      )}
    </UiDrawer>
  );
}

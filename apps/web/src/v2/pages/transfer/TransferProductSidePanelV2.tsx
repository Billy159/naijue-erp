import { useEffect, useState } from 'react';
import { copyProductCode } from '../../../components/copy-product-code.ts';
import type { ProductReadOnlyReader } from '../../../inventory/product-contracts.ts';
import type { ReadScope } from '../../../loading/read-scope.ts';
import { canViewProductSupplier, canViewProductYear } from '../../../products/product-supplier-visibility.ts';
import type { HttpQueryError } from '../../../transport/http-query.ts';
import { UiButton, UiProductPhotos } from '../../ui/index.ts';
import { useProductArchive } from './adapters.ts';

const CLOSE_ICON = (
  <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" aria-hidden="true">
    <path d="M4 4l8 8M12 4l-8 8" />
  </svg>
);

export interface ViewedProductTarget {
  rowKey: string;
  productId: string;
  code: string;
  name: string;
}


export function ProductArchiveSidePanelV2(p: {
  target: ViewedProductTarget;
  productReader: ProductReadOnlyReader;
  scope: ReadScope;
  denied: (error: HttpQueryError) => void;
  onClose: () => void;
}) {
  const [copied, setCopied] = useState(false);
  const archive = useProductArchive({
    productId: p.target.productId,
    productReader: p.productReader,
    scope: p.scope,
    denied: p.denied,
  });

  useEffect(() => { setCopied(false); }, [p.target.productId]);

  const showSupplier = canViewProductSupplier(p.scope.identity);
  const showYear = canViewProductYear(p.scope.identity);
  const code = archive.basics?.code || p.target.code;
  const name = archive.basics?.name || p.target.name;
  const priceRaw = archive.basics?.retailPrice;
  const price = priceRaw ? (priceRaw.startsWith('¥') ? priceRaw : `¥${priceRaw}`) : '';

  const attrs: [string, string | null | undefined][] = [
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
    <aside className="td-scan-pane is-split" aria-label="商品资料侧拉窗">
      <div className="td-scan-head">
        <div className="td-scan-head-title">
          <strong>商品资料</strong>
          <UiButton
            type="text"
            className="td-prod-copy-btn"
            title="点击复制款号"
            onClick={() => {
              void copyProductCode(code, () => {
                setCopied(true);
                window.setTimeout(() => setCopied(false), 1600);
              });
            }}
          >
            {code}{copied ? ' · 已复制' : ''}
          </UiButton>
        </div>
        <UiButton type="text" className="nj-close-btn" onClick={p.onClose} aria-label="关闭商品资料">
          {CLOSE_ICON}
        </UiButton>
      </div>
      <div className="td-prod-side-body">
        {archive.loading ? (
          <div className="td-skel-side" aria-label="正在读取商品资料" aria-busy="true">
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 12 }}>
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
            <div className="td-prod-spec-block">
              {Array.from({ length: 3 }, (_, i) => (
                <div key={i} className="td-prod-spec-group">
                  <span className="nj-skel-bar" style={{ width: 44, height: 12 }} />
                  <div style={{ display: 'flex', gap: 6, marginTop: 6 }}>
                    <span className="nj-skel-bar" style={{ width: 52, height: 22 }} />
                    <span className="nj-skel-bar" style={{ width: 52, height: 22 }} />
                    <span className="nj-skel-bar" style={{ width: 64, height: 22 }} />
                  </div>
                </div>
              ))}
            </div>
          </div>
        ) : archive.error ? (
          <div className="nj-muted" style={{ padding: '20px 0' }}>
            商品资料读取失败。{' '}
            <UiButton type="text" onClick={archive.retry}>重试</UiButton>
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
                <UiProductPhotos
                  groups={archive.groups}
                  styleCode={code}
                  zoomPosition="left"
                  onDownloadAll={items => { void archive.downloadAll(items); }}
                />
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
                  <span className="td-prod-pill" title={sizeGroupTitle}>{sizeGroupLabel}</span>
                </div>
              </div>
            </div>
          </>
        )}
      </div>
    </aside>
  );
}


export function TransferDetailSkeletonV2({ label }: { label: string }) {
  return (
    <div className="td-skel-root" role="status" aria-label={label} aria-busy="true">
      <div className="td-doc-meta">
        <div className="td-meta-grid-12">
          <div className="td-meta-field td-col-2">
            <span className="nj-skel-bar" style={{ width: 54, height: 14 }} />
            <span className="nj-skel-bar" style={{ width: '100%', height: 32 }} />
          </div>
          <div className="td-meta-field td-col-2">
            <span className="nj-skel-bar" style={{ width: 46, height: 14 }} />
            <span className="nj-skel-bar" style={{ width: '100%', height: 32 }} />
          </div>
          <div className="td-meta-field td-col-4">
            <span className="nj-skel-bar" style={{ width: 48, height: 14 }} />
            <span className="nj-skel-bar" style={{ width: '100%', height: 32 }} />
          </div>
          <div className="td-meta-field td-col-4">
            <span className="nj-skel-bar" style={{ width: 48, height: 14 }} />
            <span className="nj-skel-bar" style={{ width: '100%', height: 32 }} />
          </div>
          <div className="td-meta-field td-col-12">
            <span className="nj-skel-bar" style={{ width: 32, height: 14 }} />
            <span className="nj-skel-bar" style={{ width: '100%', height: 32 }} />
          </div>
        </div>
      </div>

      <div className="td-section-bar">
        <div className="td-section-title">
          <span className="nj-skel-bar" style={{ width: 72, height: 18 }} />
          <span className="nj-skel-bar" style={{ width: 56, height: 14 }} />
        </div>
        <span className="nj-skel-bar" style={{ width: 96, height: 32 }} />
      </div>

      <div className="td-skel-table">
        <div className="td-skel-thead">
          <span className="nj-skel-bar" style={{ width: 92, height: 13 }} />
          <span className="nj-skel-bar" style={{ width: 34, height: 13 }} />
          <span className="nj-skel-bar" style={{ width: 34, height: 13 }} />
          {Array.from({ length: 7 }, (_, i) => (
            <span key={i} className="nj-skel-bar" style={{ width: '64%', height: 13, margin: '0 auto' }} />
          ))}
          <span className="nj-skel-bar" style={{ width: 28, height: 13, margin: '0 auto' }} />
          <span className="nj-skel-bar" style={{ width: 36, height: 13, margin: '0 auto' }} />
        </div>
        {Array.from({ length: 6 }, (_, rowIdx) => (
          <div key={rowIdx} className="td-skel-tr">
            <span className="nj-skel-bar" style={{ width: `${72 + (rowIdx % 3) * 8}%`, height: 15 }} />
            <span className="nj-skel-bar" style={{ width: 46, height: 15 }} />
            <span className="nj-skel-bar" style={{ width: 38, height: 15 }} />
            {Array.from({ length: 7 }, (_, colIdx) => (
              <span
                key={colIdx}
                className="nj-skel-bar"
                style={{ width: (rowIdx + colIdx) % 2 === 0 ? 24 : 18, height: 14, margin: '0 auto', opacity: (rowIdx + colIdx) % 3 === 0 ? 0.45 : 0.85 }}
              />
            ))}
            <span className="nj-skel-bar" style={{ width: 24, height: 15, margin: '0 auto' }} />
            <div style={{ display: 'flex', justifyContent: 'center', gap: 8 }}>
              <span className="nj-skel-bar" style={{ width: 28, height: 14 }} />
              <span className="nj-skel-bar" style={{ width: 28, height: 14 }} />
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}


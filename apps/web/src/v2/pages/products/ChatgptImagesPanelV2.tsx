import { useEffect, useState, type ReactNode } from 'react';
import { Image } from '@arco-design/web-react';
import { browserBusinessFetch } from '../../../transport/json-client.ts';
import { UiButton, UiSegmented } from '../../ui/index.ts';

const roles = [
  ['MAIN', '主图'], ['WHITE_BACKGROUND', '白底图'], ['HANG_TAG', '吊牌图'],
  ['DETAIL', '详情图'], ['COLOR', '颜色图'],
] as const;
type Photo = {
  id: string;
  role: typeof roles[number][0];
  thumbnailUrl: string;
  originalUrl: string;
};
type Color = { colorId: string; colorName: string; images: Photo[] };
type PanelProps = {
  productId: string;
  baseUrl: string;
  onAccessFailure: (kind: 'unauthenticated' | 'forbidden') => void;
  topBarLeft: ReactNode;
};

export function ProductImageLibrariesV2(p: Omit<PanelProps, 'productId'> & { productId: string | null; children: ReactNode }) {
  const [source, setSource] = useState<'gemini' | 'chatgpt'>('gemini');
  if (!p.productId) return p.children;
  return (
    <div className="nj-prod-media-block">
      <div className="nj-prod-media-toolbar">
        <UiSegmented ariaLabel="商品图库" value={source} onChange={setSource}
          items={[{ value: 'gemini', label: 'Gemini 图库' }, { value: 'chatgpt', label: 'ChatGPT 图库' }]} />
      </div>
      {/* Keep the editor and its pending uploads mounted while comparing images. */}
      <div hidden={source !== 'gemini'}>{p.children}</div>
      {source === 'chatgpt' && <ChatgptImagesPanelV2 productId={p.productId} baseUrl={p.baseUrl}
        onAccessFailure={p.onAccessFailure} topBarLeft={p.topBarLeft} />}
    </div>
  );
}

function ChatgptImagesPanelV2({ productId, baseUrl, onAccessFailure, topBarLeft }: PanelProps) {
  const root = baseUrl.replace(/\/+$/, '');
  const base = /^https?:\/\//i.test(root) ? root : '/' + (root.replace(/^\/+/, '') || 'api');
  const fileUrl = (url: string) => /^https?:\/\//i.test(url) ? url : base + '/' + url.replace(/^\/?(?:api\/)?/, '');
  const [colors, setColors] = useState<Color[] | 'loading' | 'error'>('loading');
  const [revision, setRevision] = useState(0);
  const [preview, setPreview] = useState<string | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    async function load() {
      setColors('loading');
      try {
        const response = await browserBusinessFetch()(`${base}/products/${encodeURIComponent(productId)}/chatgpt-images`, {
          method: 'GET', credentials: 'include', cache: 'no-store', signal,
        });
        if (signal.aborted) return;
        if (response.status === 401 || response.status === 403) {
          setColors('error');
          onAccessFailure(response.status === 401 ? 'unauthenticated' : 'forbidden');
          return;
        }
        if (!response.ok) throw new Error();
        const data = await response.json() as { colors: Color[] };
        if (!signal.aborted) setColors(data.colors.filter(color => color.images.length > 0));
      } catch {
        if (!signal.aborted) setColors('error');
      }
    }
    void load();
    return () => controller.abort();
  }, [base, productId, revision, onAccessFailure]);

  return (
    <div className="nj-prod-media-block">
      <div className="nj-prod-media-toolbar">
        {topBarLeft}
        <UiButton loading={colors === 'loading'} onClick={() => setRevision(n => n + 1)}>
          {colors === 'error' ? '重试' : '刷新'}
        </UiButton>
      </div>
      {colors === 'loading' ? <div role="status">正在加载图片…</div>
        : colors === 'error' ? <div role="alert">图片加载失败，请重试。</div>
        : !colors.length ? <div className="nj-prod-library-empty" role="status">暂无 ChatGPT 生成图片。上传后将按颜色展示在这里，线上默认展示 Gemini 图库。</div>
        : colors.map(color => (
          <section className="nj-prod-media-card" key={color.colorId} aria-label={color.colorName}>
            <div className="nj-prod-media-card-head">
              <span className="nj-prod-media-card-title">{color.colorName}</span>
            </div>
            <div className="nj-prod-photo-row">
              {roles.map(([role, label]) => {
                const photos = color.images.filter(photo => photo.role === role);
                return photos.length ? photos.map((photo, index) => (
                  <button type="button" className={`nj-prod-photo-tile${role === 'MAIN' ? ' is-main' : ''}`}
                    key={photo.id} onClick={() => setPreview(fileUrl(photo.originalUrl))}>
                    <img loading="lazy" src={fileUrl(photo.thumbnailUrl)} alt={`${color.colorName} ${label}${photos.length > 1 ? index + 1 : ''}`} />
                    <span aria-hidden className="nj-prod-photo-badge">{label}</span>
                  </button>
                )) : <span key={role} className="nj-prod-photo-tile nj-prod-library-missing">{label}暂无</span>;
              })}
            </div>
          </section>
        ))}
      {preview && <Image.Preview visible src={preview} getPopupContainer={() => document.body}
        onVisibleChange={visible => { if (!visible) setPreview(null); }} />}
    </div>
  );
}

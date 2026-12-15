import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Dropdown, Image, Menu, Trigger } from '@arco-design/web-react';
import type { ProductImageChange } from '../../../../../../packages/application/src/product-maintenance-ports.ts';
import type { ProductImageSummary } from '../../../inventory/product-contracts.ts';
import { LatestQuery } from '../../../loading/latest-query.ts';
import type { ReadScope } from '../../../loading/read-scope.ts';
import { preparePhotoForUpload, type ColorPhotoDto, type ColorPhotoSlot, type ProductColorPhotosDto } from '../../../products/color-photo-client.ts';
import {
  ProductMaintenanceError,
  type ProductEditorImage,
  type ProductEditorMediaReader,
  type ProductImageRole,
  type ProductMediaUploader,
} from '../../../products/product-editor-contracts.ts';
import type { ProductEditorController } from '../../../products/product-editor-state.ts';
import { HttpQueryError } from '../../../transport/http-query.ts';
import { UiAlertBar, UiButton, UiDataTable, UiStatusTag, type UiDataColumn } from '../../ui/index.ts';
import { isAccessDeniedError, pickCoverThumbnailUrl, readProductsErrorMessage } from './adapters.ts';

const RETOUCHED_ROLE_LIST: readonly { readonly role: Exclude<ProductImageRole, 'COLOR'>; readonly label: string }[] = [
  { role: 'MAIN', label: '主图' },
  { role: 'WHITE_BACKGROUND', label: '白底图' },
  { role: 'HANG_TAG', label: '吊牌图' },
  { role: 'DETAIL', label: '详情图' },
];

const FIXED_MOBILE_SLOTS: readonly {
  readonly slot: 'FRONT' | 'BACK' | 'HANG_TAG';
  readonly label: string;
  readonly key: 'front' | 'back' | 'hangTag';
}[] = [
  { slot: 'FRONT', label: '正面图', key: 'front' },
  { slot: 'BACK', label: '背面图', key: 'back' },
  { slot: 'HANG_TAG', label: '吊牌图', key: 'hangTag' },
];

async function compressImageIfNeeded(file: File): Promise<File> {
  if (file.size <= 8 * 1024 * 1024 || typeof createImageBitmap !== 'function') return file;
  try {
    const bitmap = await createImageBitmap(file);
    const maxEdge = 2400;
    const scale = Math.min(1, maxEdge / Math.max(bitmap.width, bitmap.height));
    const width = Math.max(1, Math.round(bitmap.width * scale));
    const height = Math.max(1, Math.round(bitmap.height * scale));
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d');
    if (!ctx) { bitmap.close(); return file; }
    ctx.drawImage(bitmap, 0, 0, width, height);
    bitmap.close();
    for (const quality of [0.85, 0.72]) {
      const blob = await new Promise<Blob | null>(resolve => canvas.toBlob(resolve, 'image/jpeg', quality));
      if (blob && blob.size <= 8 * 1024 * 1024) {
        return new File([blob], file.name.replace(/\.[^.]+$/, '') + '.jpg', { type: 'image/jpeg' });
      }
    }
  } catch { /* fall through */ }
  return file;
}

interface PendingUpload {
  readonly key: string;
  readonly file: File;
  readonly url: string;
  readonly role: ProductImageRole | null;
  readonly colorId: string | null;
  readonly replace: ProductEditorImage | null;
  readonly order: number;
  readonly uploadId: string | null;
  readonly error: string | null;
}

interface MetadataOverride {
  readonly id: string;
  readonly expectedVersion: number;
  readonly role: ProductImageRole | null;
  readonly colorId: string | null;
  readonly displayOrder: number;
}

export interface V2PhotoItem extends ProductImageSummary {
  readonly uploading?: boolean;
}

export function useV2EditorMedia(p: {
  scope: ReadScope;
  productId: string | null;
  version: number | null;
  mediaReader: ProductEditorMediaReader | undefined;
  mediaUpload: ProductMediaUploader | undefined;
  newRequestKey: () => string;
  controller: ProductEditorController;
  enabled: boolean;
  locked: boolean;
  onChanged: () => void;
  denied: (err: HttpQueryError) => void;
}) {
  const [uploads, setUploads] = useState<PendingUpload[]>([]);
  const [removed, setRemoved] = useState<ProductEditorImage[]>([]);
  const [promotedMainId, setPromotedMainId] = useState<string | null>(null);
  const [error, setError] = useState('');
  const [native, setNative] = useState<{ version: number; images: readonly ProductEditorImage[] } | null>(null);
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);

  const rowsRef = useRef(uploads);
  rowsRef.current = uploads;
  const urlsRef = useRef(new Set<string>());
  const requestsRef = useRef(new Map<string, AbortController>());
  const aliveRef = useRef(false);

  useEffect(() => {
    aliveRef.current = true;
    return () => {
      aliveRef.current = false;
      for (const req of requestsRef.current.values()) req.abort();
      queueMicrotask(() => {
        if (!aliveRef.current) {
          for (const url of urlsRef.current) URL.revokeObjectURL(url);
          urlsRef.current.clear();
        }
      });
    };
  }, []);

  const mediaQuery = useMemo(
    () => new LatestQuery<{ readonly productId: string }, { readonly productId: string; readonly version: number; readonly images: readonly ProductEditorImage[] } | null>({
      scope: p.scope,
      execute: read => (p.mediaReader ? p.mediaReader.readImages(read) : Promise.resolve(null)),
    }),
    [p.scope, p.mediaReader],
  );
  useEffect(() => () => mediaQuery.dispose(), [mediaQuery]);

  const reload = useCallback(async () => {
    if (!p.productId || !p.mediaReader || !p.scope.active) return;
    setLoading(true);
    setLoadError(null);
    try {
      const outcome = await mediaQuery.run({ productId: p.productId });
      if (!aliveRef.current || !p.scope.active) return;
      if (outcome.status === 'success' && outcome.data) {
        setNative({ version: outcome.data.version, images: outcome.data.images });
      } else if (outcome.status === 'error') {
        if (isAccessDeniedError(outcome.error)) {
          p.denied(outcome.error);
          p.scope.dispose();
        } else {
          setLoadError(readProductsErrorMessage(outcome.error, '图片资料读取失败'));
        }
      }
    } finally {
      if (aliveRef.current && mediaQuery.getSnapshot().phase !== 'loading') setLoading(false);
    }
  }, [p.productId, p.mediaReader, p.scope, p.denied, mediaQuery]);

  useEffect(() => {
    if (p.enabled && p.productId) void reload();
  }, [p.enabled, p.productId, p.version, reload]);

  const startUpload = useCallback(async (row: PendingUpload) => {
    if (!p.mediaUpload) return;
    const own = new AbortController();
    requestsRef.current.get(row.key)?.abort();
    requestsRef.current.set(row.key, own);
    const signal = AbortSignal.any([own.signal, p.scope.signal]);
    try {
      const prepared = await compressImageIfNeeded(row.file);
      if (signal.aborted || !aliveRef.current) return;
      if (prepared.size > 8 * 1024 * 1024) {
        setUploads(old => old.map(x => x.key === row.key ? { ...x, error: '图片太大，自动压缩后仍超过 8 MB，请换一张再试。' } : x));
        return;
      }
      const result = await p.mediaUpload({
        file: prepared,
        productId: p.productId,
        commandKey: p.controller.reserveRequestKey(),
        uploadKey: row.key,
        signal,
      });
      if (!signal.aborted && aliveRef.current) {
        setUploads(old => old.map(x => x.key === row.key ? { ...x, file: prepared, uploadId: result.uploadId, error: null } : x));
      }
    } catch (e) {
      if (signal.aborted || !aliveRef.current) return;
      if ((e instanceof HttpQueryError || e instanceof ProductMaintenanceError) && (e.kind === 'forbidden' || e.kind === 'unauthenticated')) {
        p.denied(e instanceof HttpQueryError ? e : new HttpQueryError(e.kind, e.code));
        p.scope.dispose();
      } else {
        setUploads(old => old.map(x => x.key === row.key ? { ...x, error: e instanceof Error ? e.message : '图片准备失败' } : x));
      }
    } finally {
      if (requestsRef.current.get(row.key) === own) requestsRef.current.delete(row.key);
    }
  }, [p.mediaUpload, p.productId, p.controller, p.scope, p.denied]);

  const removeUpload = useCallback((key: string) => {
    requestsRef.current.get(key)?.abort();
    requestsRef.current.delete(key);
    const row = rowsRef.current.find(x => x.key === key);
    if (row) {
      URL.revokeObjectURL(row.url);
      urlsRef.current.delete(row.url);
    }
    setUploads(old => old.filter(x => x.key !== key));
  }, []);

  const add = useCallback((files: File[], role: ProductImageRole | null, colorId: string | null, replaceId?: string) => {
    if (p.locked) return;
    setError('');
    const oldUpload = replaceId ? rowsRef.current.find(x => x.key === replaceId) : null;
    const replacement = oldUpload?.replace ?? (replaceId ? native?.images.find(x => x.id === replaceId) ?? null : null);
    if (!role && !replacement) {
      setError('新增图片请选择分类。');
      return;
    }
    if (p.productId && (!native || native.version !== p.version)) {
      setError('请先重新读取当前商品的图片资料。');
      return;
    }
    let nextOrder = Math.max(-1, ...(native?.images ?? []).map(x => x.displayOrder), ...rowsRef.current.map(x => x.order)) + 1;
    const picked = role === 'MAIN' ? files.slice(0, 1) : files;
    for (const rawFile of picked) {
      if (!['image/png', 'image/jpeg', 'image/webp'].includes(rawFile.type)) {
        setError('支持 PNG、JPEG、WebP 格式图片。');
        continue;
      }
      if (oldUpload) removeUpload(oldUpload.key);
      const key = p.newRequestKey();
      const url = URL.createObjectURL(rawFile);
      urlsRef.current.add(url);
      const row: PendingUpload = {
        key,
        file: rawFile,
        url,
        role,
        colorId,
        replace: replacement,
        order: replacement?.displayOrder ?? nextOrder++,
        uploadId: null,
        error: null,
      };
      if (role === 'MAIN' && !replacement) setPromotedMainId(null);
      setUploads(old => [
        ...(role === 'MAIN' && !replacement ? old.map(x => x.role === 'MAIN' ? { ...x, role: 'DETAIL' as const } : x) : old),
        row,
      ]);
      p.onChanged();
      void startUpload(row);
    }
  }, [p.locked, p.productId, p.version, p.newRequestKey, p.onChanged, native, removeUpload, startUpload]);

  const setMain = useCallback((id: string) => {
    if (p.locked) return;
    const pendingUpload = rowsRef.current.find(x => x.key === id);
    if (pendingUpload) {
      setPromotedMainId(null);
      setUploads(old => old.map(x => x.key === id ? { ...x, role: 'MAIN', colorId: null } : x.role === 'MAIN' ? { ...x, role: 'DETAIL' } : x));
      p.onChanged();
      return;
    }
    const existing = native?.images.find(x => x.id === id);
    if (!existing) return;
    setPromotedMainId(existing.role === 'MAIN' && existing.colorId === null ? null : existing.id);
    setUploads(old => old.map(x => x.role === 'MAIN' ? { ...x, role: 'DETAIL' } : x));
    p.onChanged();
  }, [p.locked, p.onChanged, native]);

  const remove = useCallback((id: string) => {
    if (p.locked) return;
    if (rowsRef.current.some(x => x.key === id)) {
      removeUpload(id);
    } else {
      const img = native?.images.find(x => x.id === id);
      if (img) setRemoved(old => [...old, img]);
      if (promotedMainId === id) setPromotedMainId(null);
    }
    p.onChanged();
  }, [p.locked, p.onChanged, native, promotedMainId, removeUpload]);

  const retryUpload = useCallback((key: string) => {
    const target = rowsRef.current.find(x => x.key === key);
    if (!target || p.locked) return;
    setUploads(old => old.map(x => x.key === key ? { ...x, error: null } : x));
    void startUpload(target);
  }, [p.locked, startUpload]);

  const hasPendingMain = uploads.some(x => x.role === 'MAIN');
  const activePromoted = promotedMainId
    && !removed.some(r => r.id === promotedMainId)
    && !uploads.some(u => u.replace?.id === promotedMainId)
    ? native?.images.find(x => x.id === promotedMainId) ?? null
    : null;

  const metadataChanges = useMemo<MetadataOverride[]>(() => {
    const list: MetadataOverride[] = [];
    for (const img of native?.images ?? []) {
      if (removed.some(r => r.id === img.id) || uploads.some(u => u.replace?.id === img.id)) continue;
      if (activePromoted && img.id === activePromoted.id) {
        if (img.role !== 'MAIN' || img.colorId !== null) {
          list.push({ id: img.id, expectedVersion: img.version, role: 'MAIN', colorId: null, displayOrder: img.displayOrder });
        }
      } else if (img.role === 'MAIN' && (hasPendingMain || activePromoted)) {
        list.push({ id: img.id, expectedVersion: img.version, role: 'DETAIL', colorId: null, displayOrder: img.displayOrder });
      }
    }
    return list;
  }, [native, removed, uploads, activePromoted, hasPendingMain]);

  const overrideMap = useMemo(() => new Map(metadataChanges.map(x => [x.id, x] as const)), [metadataChanges]);

  const changes = useMemo<ProductImageChange[]>(() => [
    ...removed.map(x => ({ action: 'REMOVE' as const, id: x.id, expectedVersion: x.version })),
    ...metadataChanges.map(x => ({ action: 'EDIT_METADATA' as const, ...x })),
    ...uploads.filter(x => x.uploadId).map(x => x.replace
      ? { action: 'REPLACE' as const, id: x.replace.id, expectedVersion: x.replace.version, uploadId: x.uploadId!, role: x.role, colorId: x.colorId, displayOrder: x.order }
      : { action: 'ADD' as const, uploadId: x.uploadId!, role: x.role!, colorId: x.colorId, displayOrder: x.order }),
  ], [removed, metadataChanges, uploads]);

  const images = useMemo<readonly V2PhotoItem[]>(() => [
    ...(native?.images ?? [])
      .filter(x => !removed.some(r => r.id === x.id) && !uploads.some(u => u.replace?.id === x.id))
      .map((x, index) => {
        const over = overrideMap.get(x.id);
        const effRole = over ? over.role : x.role;
        const effColor = over ? over.colorId : x.colorId;
        return {
          id: x.id,
          label: `${effRole ?? '未分类图片'} ${index + 1}`,
          thumbnailUrl: x.thumbnailState === 'READY' ? x.thumbnailUrl ?? '' : '',
          role: effRole,
          colorId: effColor,
        };
      }),
    ...uploads.map(x => ({
      id: x.key,
      label: x.file.name,
      thumbnailUrl: x.url,
      role: x.role,
      colorId: x.colorId,
      uploading: !x.uploadId && !x.error,
    })),
  ], [native, removed, uploads, overrideMap]);

  const readOriginal = useCallback(async (id: string, signal: AbortSignal): Promise<string> => {
    const local = uploads.find(x => x.key === id);
    if (local) return local.url;
    if (!p.mediaReader || !p.productId) throw new Error('原图读取尚未接入');
    return (await p.mediaReader.readOriginal({
      parameters: { productId: p.productId, imageId: id },
      signal,
      identity: p.scope.identity,
      routeInstanceId: p.scope.routeInstanceId,
      entityId: p.productId,
    })).url;
  }, [uploads, p.mediaReader, p.productId, p.scope]);

  const canEdit = Boolean(p.mediaUpload && !p.locked && (!p.productId || (native && native.version === p.version)));
  const versionMismatch = Boolean(p.productId && native && p.version !== null && native.version !== p.version);
  const coverUrl = useMemo(() => pickCoverThumbnailUrl(images), [images]);

  return {
    images,
    coverUrl,
    totalCount: images.length,
    loading,
    loadError,
    error,
    versionMismatch,
    canEdit,
    changes,
    pendingUploads: uploads.filter(x => !x.uploadId),
    pending: uploads.some(x => !x.uploadId),
    dirty: uploads.length > 0 || removed.length > 0 || metadataChanges.length > 0,
    isUploading: () => requestsRef.current.size > 0,
    reload,
    add,
    setMain,
    remove,
    removeUpload,
    retryUpload,
    readOriginal,
  };
}

export function RetouchedPhotosPanelV2(p: {
  styleCode: string;
  images: readonly V2PhotoItem[];
  colors: readonly { readonly id: string; readonly label: string }[] | null;
  onPickColors?: () => void;
  scope: ReadScope;
  readOriginal: (id: string, signal: AbortSignal) => Promise<string>;
  denied: (err: HttpQueryError) => void;
  loading?: boolean;
  loadError?: string | null;
  onRetryLoad?: () => void;
  versionMismatch?: boolean;
  error?: string;
  pendingUploads?: readonly PendingUpload[];
  onRetryUpload?: (key: string) => void;
  onRemoveUpload?: (key: string) => void;
  edit?: {
    add: (files: File[], role: ProductImageRole | null, colorId: string | null, replaceId?: string) => void;
    setMain: (id: string) => void;
    remove: (id: string) => void;
  };
  unavailableEditReason?: string;
}) {
  const [preview, setPreview] = useState<{ url: string; label: string } | null>(null);
  const [previewError, setPreviewError] = useState('');
  const [previewLoading, setPreviewLoading] = useState(false);
  const [downloading, setDownloading] = useState(false);
  const [downloadedCount, setDownloadedCount] = useState<number | null>(null);
  const previewAbortRef = useRef<AbortController | null>(null);

  useEffect(() => () => previewAbortRef.current?.abort(), []);

  const openOriginal = async (img: V2PhotoItem) => {
    previewAbortRef.current?.abort();
    const own = new AbortController();
    previewAbortRef.current = own;
    const signal = AbortSignal.any([own.signal, p.scope.signal]);
    setPreviewError('');
    setPreviewLoading(true);
    try {
      const url = await p.readOriginal(img.id, signal);
      if (!signal.aborted && previewAbortRef.current === own) {
        setPreview({ url, label: img.label });
      }
    } catch (e) {
      if (signal.aborted) return;
      if (isAccessDeniedError(e)) {
        p.denied(e);
        p.scope.dispose();
      } else {
        setPreviewError('原图读取失败，请重试。');
      }
    } finally {
      if (previewAbortRef.current === own) {
        previewAbortRef.current = null;
        setPreviewLoading(false);
      }
    }
  };

  const retouchedDownloadList = useMemo(() => {
    const out: { img: V2PhotoItem; filename: string }[] = [];
    for (const { role, label } of RETOUCHED_ROLE_LIST) {
      const matched = p.images.filter(x => x.role === role);
      matched.forEach((img, idx) => {
        out.push({ img, filename: `${p.styleCode || 'product'}_${label}_${idx + 1}.jpg` });
      });
    }
    return out;
  }, [p.images, p.styleCode]);

  const handleDownloadAll = async () => {
    if (!retouchedDownloadList.length || downloading) return;
    setDownloading(true);
    setPreviewError('');
    let count = 0;
    try {
      for (const item of retouchedDownloadList) {
        if (!p.scope.active) break;
        let url = item.img.thumbnailUrl;
        try {
          url = await p.readOriginal(item.img.id, p.scope.signal);
        } catch {
          if (!url) continue;
        }
        const a = document.createElement('a');
        a.href = url;
        a.download = item.filename;
        a.rel = 'noopener';
        document.body.appendChild(a);
        a.click();
        a.remove();
        count++;
        await new Promise(r => window.setTimeout(r, 90));
      }
      if (count > 0) {
        setDownloadedCount(count);
        window.setTimeout(() => setDownloadedCount(null), 2600);
      }
    } finally {
      setDownloading(false);
    }
  };

  const renderAddTile = (role: ProductImageRole, colorId: string | null = null) => {
    if (!p.edit) return null;
    const multiple = role !== 'MAIN' && role !== 'COLOR';
    return (
      <label className="nj-prod-photo-add">
        <span>+ 添加</span>
        <input
          type="file"
          accept="image/png,image/jpeg,image/webp"
          multiple={multiple}
          hidden
          onChange={e => {
            const files = e.target.files ? Array.from(e.target.files) : [];
            if (files.length) p.edit!.add(files, role, colorId);
            e.target.value = '';
          }}
        />
      </label>
    );
  };

  const renderTile = (img: V2PhotoItem, role: ProductImageRole | null) => {
    const thumbImg = <img src={img.thumbnailUrl} alt={img.label} loading="lazy" onClick={() => void openOriginal(img)} />;
    return (
      <div key={img.id} className="nj-prod-photo-tile">
        {img.thumbnailUrl ? (
          <Trigger trigger="hover" position="top" popupAlign={{ top: 8, bottom: 8, left: 8, right: 8 }} duration={0} popupHoverStay={false} popup={() => <div className="nj-photo-zoom-wrap"><img className="nj-photo-zoom" src={img.thumbnailUrl} alt={img.label} width={260} height={260} />{img.label ? <span className="nj-photo-zoom-cap">{img.label}</span> : null}</div>}>
            {thumbImg}
          </Trigger>
        ) : thumbImg}
        {img.uploading ? <span className="nj-prod-photo-uploading">上传中…</span> : null}
        {p.edit ? (
          <Dropdown trigger="click" position="br" droplist={
            <Menu className="nj-theme nj-action-menu">
              {role !== 'MAIN' ? <Menu.Item key="main" onClick={() => p.edit!.setMain(img.id)}>设为主图</Menu.Item> : null}
              <Menu.Item key="replace">
                <label style={{ display: 'block', cursor: 'pointer', width: '100%' }}>替换图片<input type="file" accept="image/png,image/jpeg,image/webp" hidden onChange={e => { const files = e.target.files ? Array.from(e.target.files) : []; if (files.length) p.edit!.add(files, role, img.colorId ?? null, img.id); e.target.value = ''; }} /></label>
              </Menu.Item>
              <Menu.Item key="remove" className="nj-action-menu__danger" onClick={() => p.edit!.remove(img.id)}>删除</Menu.Item>
            </Menu>
          }>
            <button type="button" className="nj-prod-photo-more" aria-label={`图片操作 ${img.label}`}>···</button>
          </Dropdown>
        ) : null}
      </div>
    );
  };

  const colors = p.colors ?? [];
  const unclassified = p.images.filter(x => !x.role);
  const unmatchedColors = p.images.filter(x => x.role === 'COLOR' && !colors.some(c => c.id === x.colorId));

  return (
    <div className="nj-prod-media-block">
      <div className="nj-prod-sec-head">
        <div className="nj-prod-inline-row">
          <h4 className="nj-prod-sec-title">精修图</h4>
          <span className="nj-prod-hint">对外展示</span>
        </div>
        {retouchedDownloadList.length > 0 ? (
          <UiButton type="secondary" loading={downloading} onClick={() => void handleDownloadAll()}>
            {downloadedCount ? `已开始下载 ${downloadedCount} 张` : `全部下载（${retouchedDownloadList.length}）`}
          </UiButton>
        ) : null}
      </div>

      {p.loading ? <p className="nj-prod-hint">正在读取精修图…</p> : null}
      {p.loadError ? (
        <UiAlertBar tone="danger" label="读取失败" actions={p.onRetryLoad ? <UiButton type="text" onClick={p.onRetryLoad}>重试</UiButton> : undefined}>
          {p.loadError}
        </UiAlertBar>
      ) : null}
      {p.versionMismatch ? (
        <UiAlertBar tone="warning" label="版本不一致" actions={p.onRetryLoad ? <UiButton type="text" onClick={p.onRetryLoad}>重新读取</UiButton> : undefined}>
          图片与商品版本不一致，请重新读取后再修改。
        </UiAlertBar>
      ) : null}
      {p.error ? <UiAlertBar tone="danger" label="图片提示">{p.error}</UiAlertBar> : null}
      {previewError ? <UiAlertBar tone="danger" label="预览提示">{previewError}</UiAlertBar> : null}
      {p.unavailableEditReason && !p.edit ? <p className="nj-prod-hint">{p.unavailableEditReason}</p> : null}

      <div className="nj-prod-retouched-grid">
        {RETOUCHED_ROLE_LIST.map(({ role, label }) => {
          const list = p.images.filter(x => x.role === role);
          return (
            <div key={role} className={`nj-prod-photo-group${list.length >= 3 ? ' is-wide' : ''}`}>
              <span className="nj-prod-photo-group-label">{label}{role === 'MAIN' ? '（单张）' : ''}</span>
              <div className="nj-prod-photo-row">
                {list.map(img => renderTile(img, role))}
                {renderAddTile(role)}
                {!p.edit && list.length === 0 ? <span className="nj-prod-hint">暂无</span> : null}
              </div>
            </div>
          );
        })}
      </div>

      {p.colors !== null ? (
        <div className="nj-prod-photo-group">
          <span className="nj-prod-photo-group-label">精修颜色图</span>
          {colors.length === 0 ? (
            <div className="nj-prod-inline-row">
              <span className="nj-prod-hint">{p.edit ? '尚未选择颜色，' : '暂无颜色配置'}</span>
              {p.edit && p.onPickColors ? (
                <UiButton type="text" onClick={p.onPickColors}>去「规格与条码」选颜色</UiButton>
              ) : null}
            </div>
          ) : (
            <div className="nj-prod-photo-row" style={{ gap: 12 }}>
              {colors.map(color => {
                const list = p.images.filter(x => x.role === 'COLOR' && x.colorId === color.id);
                return (
                  <div key={color.id} style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                    <span className="nj-prod-hint" style={{ color: 'var(--nj-color-text-secondary)', fontWeight: 500 }}>{color.label}</span>
                    <div className="nj-prod-photo-row">
                      {list.length > 0 ? list.map(img => renderTile(img, 'COLOR')) : (p.edit ? renderAddTile('COLOR', color.id) : <span className="nj-prod-hint">暂无</span>)}
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      ) : null}

      {unclassified.length > 0 ? (
        <div className="nj-prod-photo-group">
          <span className="nj-prod-photo-group-label">未分类图片</span>
          <div className="nj-prod-photo-row">{unclassified.map(img => renderTile(img, null))}</div>
        </div>
      ) : null}

      {unmatchedColors.length > 0 ? (
        <div className="nj-prod-photo-group">
          <span className="nj-prod-photo-group-label">{p.colors === null ? '颜色图（未分组）' : '未对应当前颜色的图片'}</span>
          <div className="nj-prod-photo-row">{unmatchedColors.map(img => renderTile(img, 'COLOR'))}</div>
        </div>
      ) : null}

      {p.pendingUploads?.map(u => (
        <div key={u.key} className="nj-prod-inline-row" style={{ fontSize: 12 }}>
          <span className={u.error ? 'nj-prod-err-text' : 'nj-prod-hint'}>{u.file.name}：{u.error ?? '正在上传…'}</span>
          {u.error && p.onRetryUpload ? <UiButton type="text" onClick={() => p.onRetryUpload!(u.key)}>重试上传</UiButton> : null}
          {p.onRemoveUpload ? <UiButton type="text" onClick={() => p.onRemoveUpload!(u.key)}>移除</UiButton> : null}
        </div>
      ))}

      {previewLoading ? <p className="nj-prod-hint">正在加载原图…</p> : null}
      {preview ? (
        <Image.Preview
          src={preview.url}
          visible
          onVisibleChange={v => { if (!v) setPreview(null); }}
          getPopupContainer={() => document.body}
        />
      ) : null}
    </div>
  );
}

export interface MobilePhotoSummary {
  readonly totalPhotos: number;
  readonly completeColors: number;
  readonly totalColors: number;
}

export function MobileColorPhotosPanelV2(p: {
  productId: string | null;
  baseUrl?: string;
  canEdit: boolean;
  onAccessFailure?: (kind: 'unauthenticated' | 'forbidden') => void;
  onSummaryChange?: (summary: MobilePhotoSummary) => void;
}) {
  const base = useMemo(() => (p.baseUrl ?? '/api').replace(/\/$/, ''), [p.baseUrl]);
  const [data, setData] = useState<ProductColorPhotosDto | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [previewUrl, setPreviewUrl] = useState<string | null>(null);
  const [copyStatus, setCopyStatus] = useState('');
  const loadAbortRef = useRef<AbortController | null>(null), actionAbortRef = useRef<AbortController | null>(null);
  const nextAbort = (ref: { current: AbortController | null }) => { ref.current?.abort(); const c = new AbortController(); ref.current = c; return c; };
  const isSilentAbort = (e: unknown, c: AbortController) => c.signal.aborted || (e instanceof DOMException && e.name === 'AbortError') || isAccessDeniedError(e);
  useEffect(() => () => { loadAbortRef.current?.abort(); actionAbortRef.current?.abort(); }, []);

  const requestJson = useCallback(async <T,>(url: string, init: RequestInit, signal: AbortSignal): Promise<T> => {
    const res = await fetch(url, { credentials: 'include', ...init, signal });
    const body = await res.json().catch(() => null) as { error?: { code?: string; message?: string } } | null;
    if (!res.ok) {
      const msg = body?.error?.message || `请求失败（${res.status}）`;
      if (res.status === 401 || res.status === 403) {
        const kind = res.status === 401 ? 'unauthenticated' : 'forbidden';
        p.onAccessFailure?.(kind);
        throw new HttpQueryError(kind, body?.error?.code ?? String(res.status), res.status);
      }
      throw new Error(msg);
    }
    return body as T;
  }, [p.onAccessFailure]);

  const reload = useCallback(async () => {
    loadAbortRef.current?.abort();
    if (!p.productId) { setData(null); p.onSummaryChange?.({ totalPhotos: 0, completeColors: 0, totalColors: 0 }); return; }
    const ctrl = nextAbort(loadAbortRef);
    setLoading(true); setError('');
    try {
      const res = await requestJson<ProductColorPhotosDto>(`${base}/products/${encodeURIComponent(p.productId)}/color-photos`, { method: 'GET' }, ctrl.signal);
      if (ctrl.signal.aborted) return;
      setData(res);
      const totalPhotos = res.colors.reduce((sum, c) => sum + (c.front ? 1 : 0) + (c.back ? 1 : 0) + (c.hangTag ? 1 : 0) + c.details.length, 0);
      p.onSummaryChange?.({ totalPhotos, completeColors: res.colors.filter(c => c.isComplete).length, totalColors: res.colors.length });
    } catch (e) {
      if (!isSilentAbort(e, ctrl)) setError(e instanceof Error ? e.message : '读取手机实拍图失败');
    } finally { if (loadAbortRef.current === ctrl) setLoading(false); }
  }, [base, p.productId, p.onSummaryChange, requestJson]);

  useEffect(() => { void reload(); return () => loadAbortRef.current?.abort(); }, [reload]);

  const copyUniversalLink = async () => {
    const ctrl = nextAbort(actionAbortRef);
    try {
      const cfg = await requestJson<{ readonly publicPath: string }>(`${base}/product-color-photos/config`, { method: 'GET' }, ctrl.signal);
      if (ctrl.signal.aborted) return;
      const url = `${location.origin}${cfg.publicPath}`;
      if (navigator.clipboard?.writeText) await navigator.clipboard.writeText(url);
      else { const ta = document.createElement('textarea'); ta.value = url; document.body.append(ta); ta.select(); document.execCommand('copy'); ta.remove(); }
      setCopyStatus('已复制通用拍照链接');
      window.setTimeout(() => setCopyStatus(''), 2500);
    } catch (e) {
      if (!isSilentAbort(e, ctrl)) setError(e instanceof Error ? e.message : '获取通用手机拍照链接失败');
    }
  };

  const handleUpload = async (colorId: string, slot: ColorPhotoSlot, fileList: FileList | null, detailRemaining = 5) => {
    if (!p.productId || !fileList?.length) return;
    const files = slot === 'DETAIL' ? Array.from(fileList).slice(0, Math.max(0, detailRemaining)) : [fileList[0]!];
    if (!files.length) return;
    const ctrl = nextAbort(actionAbortRef);
    setBusyKey(`${colorId}:${slot}`); setError('');
    let uploadedCount = 0;
    try {
      for (const f of files) {
        if (ctrl.signal.aborted) return;
        const prepared = await preparePhotoForUpload(f);
        if (ctrl.signal.aborted) return;
        await requestJson<{ photo: ColorPhotoDto }>(`${base}/products/media/uploads`, { method: 'POST', headers: { 'content-type': prepared.mime, 'x-product-id': p.productId, 'x-color-id': colorId, 'x-color-photo-slot': slot }, body: prepared.blob }, ctrl.signal);
        uploadedCount++;
      }
      if (!ctrl.signal.aborted) await reload();
    } catch (e) {
      if (isSilentAbort(e, ctrl)) return;
      if (uploadedCount > 0) await reload();
      setError(uploadedCount > 0 ? `已成功上传 ${uploadedCount} 张，后续失败：${e instanceof Error ? e.message : '图片上传失败'}` : (e instanceof Error ? e.message : '图片上传失败'));
    } finally { if (actionAbortRef.current === ctrl) setBusyKey(null); }
  };

  const handleDelete = async (photo: ColorPhotoDto) => {
    if (!p.productId) return;
    const ctrl = nextAbort(actionAbortRef);
    setBusyKey(`del:${photo.id}`); setError('');
    try {
      await requestJson<unknown>(`${base}/products/${encodeURIComponent(p.productId)}/color-photos/${encodeURIComponent(photo.id)}`, { method: 'DELETE' }, ctrl.signal);
      if (!ctrl.signal.aborted) await reload();
    } catch (e) {
      if (!isSilentAbort(e, ctrl)) setError(e instanceof Error ? e.message : '图片删除失败');
    } finally { if (actionAbortRef.current === ctrl) setBusyKey(null); }
  };

  const doneCount = data ? data.colors.filter(c => c.isComplete).length : 0;
  type ColorRow = ProductColorPhotosDto['colors'][number];

  const columns: UiDataColumn<ColorRow>[] = [
    {
      key: 'color',
      header: '颜色',
      render: c => {
        const total = (c.front ? 1 : 0) + (c.back ? 1 : 0) + (c.hangTag ? 1 : 0) + c.details.length;
        return (
          <div>
            <div style={{ fontWeight: 500 }}>{c.colorName}</div>
            <div className="nj-prod-inline-row" style={{ marginTop: 4, gap: 4 }}>
              <UiStatusTag
                tone={c.isComplete ? 'success' : total > 0 ? 'warning' : 'neutral'}
                label={c.isComplete ? '已拍齐' : total > 0 ? '待补拍' : '未拍'}
              />
              <span className="nj-prod-hint">{total}张</span>
            </div>
          </div>
        );
      },
    },
    ...FIXED_MOBILE_SLOTS.map(({ slot, label, key }): UiDataColumn<ColorRow> => ({
      key: slot,
      header: `${label} (1)`,
      render: c => {
        const photo = c[key];
        const isBusy = busyKey === `${c.colorId}:${slot}` || (photo && busyKey === `del:${photo.id}`);
        if (isBusy) {
          return <div className="nj-prod-photo-add" style={{ width: 66, height: 66, cursor: 'default' }}>处理中…</div>;
        }
        if (photo) {
          return (
            <div className="nj-prod-photo-slot-col">
              <div className="nj-prod-photo-slot-box">
                <img src={photo.thumbnailUrl} alt={`${c.colorName} ${label}`} onClick={() => setPreviewUrl(photo.originalUrl)} />
              </div>
              {p.canEdit ? (
                <div className="nj-prod-photo-slot-actions">
                  <label style={{ color: 'var(--nj-color-primary)' }}>
                    替换
                    <input type="file" accept="image/png,image/jpeg,image/webp" hidden onChange={e => { void handleUpload(c.colorId, slot, e.target.files); e.target.value = ''; }} />
                  </label>
                  <button type="button" style={{ color: 'var(--nj-color-error-text)' }} onClick={() => void handleDelete(photo)}>删除</button>
                </div>
              ) : null}
            </div>
          );
        }
        if (p.canEdit) {
          return (
            <label className="nj-prod-photo-add" style={{ width: 66, height: 66 }}>
              <span>+ 添加</span>
              <input type="file" accept="image/png,image/jpeg,image/webp" hidden onChange={e => { void handleUpload(c.colorId, slot, e.target.files); e.target.value = ''; }} />
            </label>
          );
        }
        return <span className="nj-prod-hint">暂无</span>;
      },
    })),
    {
      key: 'details',
      header: '细节图（3~5 张）',
      render: c => (
        <div className="nj-prod-photo-row">
          {c.details.map((d, idx) => (
            <div key={d.id} className="nj-prod-photo-slot-col">
              <div className="nj-prod-photo-slot-box">
                <img src={d.thumbnailUrl} alt={`${c.colorName} 细节图 ${idx + 1}`} onClick={() => setPreviewUrl(d.originalUrl)} />
                {busyKey === `del:${d.id}` ? <span className="nj-prod-photo-uploading">删除中</span> : null}
              </div>
              {p.canEdit ? (
                <div className="nj-prod-photo-slot-actions" style={{ justifyContent: 'center' }}>
                  <button type="button" style={{ color: 'var(--nj-color-error-text)' }} onClick={() => void handleDelete(d)}>删除</button>
                </div>
              ) : null}
            </div>
          ))}
          {busyKey === `${c.colorId}:DETAIL` ? (
            <div className="nj-prod-photo-add" style={{ width: 66, height: 66, cursor: 'default' }}>上传中…</div>
          ) : null}
          {p.canEdit && c.details.length < 5 ? (
            <label className="nj-prod-photo-add" style={{ width: 66, height: 66 }}>
              <span>+ 添加</span>
              <span style={{ fontSize: 10 }}>{c.details.length}/5</span>
              <input
                type="file"
                accept="image/png,image/jpeg,image/webp"
                multiple
                hidden
                onChange={e => { void handleUpload(c.colorId, 'DETAIL', e.target.files, 5 - c.details.length); e.target.value = ''; }}
              />
            </label>
          ) : null}
          {!p.canEdit && c.details.length === 0 ? <span className="nj-prod-hint">暂无细节图</span> : null}
        </div>
      ),
    },
  ];

  return (
    <div className="nj-prod-media-block">
      <div className="nj-prod-sec-head">
        <div className="nj-prod-inline-row">
          <h4 className="nj-prod-sec-title">手机实拍图（按颜色）</h4>
          <span className="nj-prod-hint">内部拍照{data ? ` · 共 ${data.colors.length} 色，${doneCount} 色已拍齐` : ''}</span>
        </div>
        {p.canEdit ? (
          <UiButton type="secondary" onClick={() => void copyUniversalLink()}>
            {copyStatus || '复制通用手机拍照链接（发微信）'}
          </UiButton>
        ) : null}
      </div>

      {error ? <UiAlertBar tone="danger" label="实拍图提示">{error}</UiAlertBar> : null}

      {!p.productId ? (
        <p className="nj-prod-hint">请先保存商品并配置颜色规格，保存后即可在手机端或此处按颜色上传实拍图。</p>
      ) : loading && !data ? (
        <p className="nj-prod-hint">正在读取手机实拍图…</p>
      ) : !data || !data.colors.length ? (
        <p className="nj-prod-hint">当前商品尚未生成颜色规格，请先在上方选择颜色并保存。</p>
      ) : (
        <div className="nj-prod-table-box">
          <UiDataTable<ColorRow>
            ariaLabel="手机实拍图按颜色表"
            columns={columns}
            rows={data.colors}
            rowKey={row => row.colorId}
          />
        </div>
      )}

      {previewUrl ? (
        <Image.Preview
          src={previewUrl}
          visible
          onVisibleChange={v => { if (!v) setPreviewUrl(null); }}
          getPopupContainer={() => document.body}
        />
      ) : null}
    </div>
  );
}

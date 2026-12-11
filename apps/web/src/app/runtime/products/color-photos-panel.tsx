import { useCallback, useEffect, useMemo, useState } from 'react';
import Image from '@arco-design/web-react/es/Image';
import {
  createDesktopColorPhotoClient,
  type ColorPhotoDto,
  type ColorPhotoSlot,
  type ProductColorPhotosDto,
} from '../../../products/color-photo-client.ts';

const FIXED_SLOTS: readonly { readonly slot: 'FRONT' | 'BACK' | 'HANG_TAG'; readonly label: string; readonly key: 'front' | 'back' | 'hangTag' }[] = [
  { slot: 'FRONT', label: '正面图', key: 'front' },
  { slot: 'BACK', label: '背面图', key: 'back' },
  { slot: 'HANG_TAG', label: '吊牌图', key: 'hangTag' },
];

export function ColorPhotosPanel(p: {
  readonly productId: string | null;
  readonly baseUrl?: string;
  readonly canEdit: boolean;
}) {
  const client = useMemo(() => createDesktopColorPhotoClient(p.baseUrl ?? '/api'), [p.baseUrl]);
  const [data, setData] = useState<ProductColorPhotosDto | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [previewUrl, setPreviewUrl] = useState<string | null>(null);
  const [copyStatus, setCopyStatus] = useState('');

  const reload = useCallback(async () => {
    if (!p.productId) {
      setData(null);
      return;
    }
    setLoading(true);
    setError('');
    try {
      const res = await client.readProduct(p.productId);
      setData(res);
    } catch (e) {
      setError(e instanceof Error ? e.message : '读取手机实拍图失败');
    } finally {
      setLoading(false);
    }
  }, [client, p.productId]);

  useEffect(() => {
    void reload();
  }, [reload]);

  const copyUniversalLink = async () => {
    try {
      const cfg = await client.getConfig();
      const url = `${location.origin}${cfg.publicPath}`;
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(url);
      } else {
        const ta = document.createElement('textarea');
        ta.value = url;
        document.body.append(ta);
        ta.select();
        document.execCommand('copy');
        ta.remove();
      }
      setCopyStatus('已复制通用拍照链接 ✓');
      window.setTimeout(() => setCopyStatus(''), 2500);
    } catch (e) {
      setError(e instanceof Error ? e.message : '获取通用手机拍照链接失败');
    }
  };

  const handleUpload = async (colorId: string, slot: ColorPhotoSlot, fileList: FileList | null, detailRemaining = 5) => {
    if (!p.productId || !fileList || fileList.length === 0) return;
    const files = slot === 'DETAIL' ? Array.from(fileList).slice(0, Math.max(0, detailRemaining)) : [fileList[0]!];
    if (files.length === 0) return;
    const key = `${colorId}:${slot}`;
    setBusyKey(key);
    setError('');
    let uploadedCount = 0;
    try {
      for (const file of files) {
        await client.upload(p.productId, colorId, slot, file);
        uploadedCount++;
      }
      await reload();
    } catch (e) {
      if (uploadedCount > 0) {
        await reload();
      }
      setError(uploadedCount > 0
        ? `已成功上传 ${uploadedCount} 张，后续失败：${e instanceof Error ? e.message : '图片上传失败'}`
        : (e instanceof Error ? e.message : '图片上传失败'));
    } finally {
      setBusyKey(null);
    }
  };

  const handleDelete = async (photo: ColorPhotoDto) => {
    if (!p.productId) return;
    setBusyKey(`del:${photo.id}`);
    setError('');
    try {
      await client.remove(p.productId, photo.id);
      await reload();
    } catch (e) {
      setError(e instanceof Error ? e.message : '图片删除失败');
    } finally {
      setBusyKey(null);
    }
  };

  const doneCount = data ? data.colors.filter(c => c.isComplete).length : 0;

  return (
    <section className="pc-photo-section" style={{ marginBottom: 16, paddingBottom: 16, borderBottom: '1px solid #e5e6eb' }}>
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 8, marginBottom: 10 }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          <h3 style={{ margin: 0 }}>手机实拍图（按颜色）</h3>
          {data && (
            <span className="hint" style={{ margin: 0 }}>
              共 {data.colors.length} 个颜色 · {doneCount} 色已拍齐
            </span>
          )}
        </div>
        {p.canEdit && (
          <button
            type="button"
            className="btn ghost"
            onClick={() => void copyUniversalLink()}
            style={{ color: '#165dff', fontWeight: 500, padding: '2px 8px' }}
          >
            {copyStatus || '📱 复制通用手机拍照链接（发微信）'}
          </button>
        )}
      </div>

      {error && <p className="inline-error" role="alert" style={{ marginBottom: 8 }}>{error}</p>}

      {!p.productId ? (
        <p className="hint">请先保存商品并配置颜色规格，保存后即可在手机端或此处按颜色上传实拍图。</p>
      ) : loading && !data ? (
        <p className="hint">正在读取手机实拍图…</p>
      ) : !data || data.colors.length === 0 ? (
        <p className="hint">当前商品尚未生成颜色规格，请先在规格页选择颜色并保存。</p>
      ) : (
        <div style={{ border: '1px solid #e5e6eb', borderRadius: 4, overflowX: 'auto' }}>
          <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 12, textAlign: 'left' }}>
            <thead>
              <tr style={{ background: '#f7f8fa', borderBottom: '1px solid #e5e6eb', color: '#4e5969' }}>
                <th style={{ padding: '8px 12px', fontWeight: 500, width: 130 }}>颜色</th>
                <th style={{ padding: '8px 10px', fontWeight: 500, width: 96 }}>正面图 (1)</th>
                <th style={{ padding: '8px 10px', fontWeight: 500, width: 96 }}>背面图 (1)</th>
                <th style={{ padding: '8px 10px', fontWeight: 500, width: 96 }}>吊牌图 (1)</th>
                <th style={{ padding: '8px 10px', fontWeight: 500 }}>细节图 / 详情图 (最多 5 张)</th>
              </tr>
            </thead>
            <tbody>
              {data.colors.map(c => {
                const total = (c.front ? 1 : 0) + (c.back ? 1 : 0) + (c.hangTag ? 1 : 0) + c.details.length;
                return (
                  <tr key={c.colorId} style={{ borderBottom: '1px solid #f2f3f5' }}>
                    <td style={{ padding: '10px 12px', verticalAlign: 'top' }}>
                      <div style={{ fontWeight: 500, color: '#1d2129' }}>{c.colorName}</div>
                      <div style={{ marginTop: 4, display: 'flex', alignItems: 'center', gap: 6 }}>
                        <span style={{ fontSize: 11, padding: '1px 6px', borderRadius: 3, background: c.isComplete ? '#e8ffea' : total > 0 ? '#fff7e8' : '#f2f3f5', color: c.isComplete ? '#00b42a' : total > 0 ? '#ff7d00' : '#86909c' }}>
                          {c.isComplete ? '已拍齐' : total > 0 ? '待补拍' : '未拍'}
                        </span>
                        <span style={{ color: '#86909c', fontSize: 11 }}>{total}张</span>
                      </div>
                    </td>

                    {FIXED_SLOTS.map(({ slot, label, key }) => {
                      const photo = c[key];
                      const isBusy = busyKey === `${c.colorId}:${slot}` || (photo && busyKey === `del:${photo.id}`);
                      return (
                        <td key={slot} style={{ padding: '10px', verticalAlign: 'top' }}>
                          {isBusy ? (
                            <div style={{ width: 68, height: 68, borderRadius: 4, border: '1px dashed #165dff', background: '#e8f3ff', color: '#165dff', display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: 11 }}>
                              处理中…
                            </div>
                          ) : photo ? (
                            <div style={{ display: 'flex', flexDirection: 'column', gap: 4, width: 68 }}>
                              <div style={{ position: 'relative', width: 68, height: 68, borderRadius: 4, overflow: 'hidden', border: '1px solid #e5e6eb', background: '#f7f8fa' }}>
                                <img
                                  src={photo.thumbnailUrl}
                                  alt={`${c.colorName} ${label}`}
                                  onClick={() => setPreviewUrl(photo.originalUrl)}
                                  style={{ width: '100%', height: '100%', objectFit: 'cover', cursor: 'pointer' }}
                                />
                              </div>
                              {p.canEdit && (
                                <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 11 }}>
                                  <label style={{ color: '#165dff', cursor: 'pointer' }}>
                                    替换
                                    <input type="file" accept="image/png,image/jpeg,image/webp" style={{ display: 'none' }} onChange={e => { void handleUpload(c.colorId, slot, e.target.files); e.target.value = ''; }} />
                                  </label>
                                  <button type="button" onClick={() => void handleDelete(photo)} style={{ border: 0, background: 'transparent', color: '#f53f3f', padding: 0, fontSize: 11, cursor: 'pointer' }}>
                                    删除
                                  </button>
                                </div>
                              )}
                            </div>
                          ) : p.canEdit ? (
                            <label style={{ width: 68, height: 68, borderRadius: 4, border: '1px dashed #c9cdd4', background: '#f7f8fa', color: '#86909c', display: 'flex', alignItems: 'center', justifyContent: 'center', cursor: 'pointer', fontSize: 12 }}>
                              + 添加
                              <input type="file" accept="image/png,image/jpeg,image/webp" style={{ display: 'none' }} onChange={e => { void handleUpload(c.colorId, slot, e.target.files); e.target.value = ''; }} />
                            </label>
                          ) : (
                            <div style={{ width: 68, height: 68, borderRadius: 4, border: '1px dashed #e5e6eb', background: '#fafafa', color: '#c9cdd4', display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: 11 }}>
                              暂无
                            </div>
                          )}
                        </td>
                      );
                    })}

                    <td style={{ padding: '10px', verticalAlign: 'top' }}>
                      <div style={{ display: 'flex', alignItems: 'flex-start', gap: 8, flexWrap: 'wrap' }}>
                        {c.details.map((d, idx) => (
                          <div key={d.id} style={{ display: 'flex', flexDirection: 'column', gap: 4, width: 68 }}>
                            <div style={{ position: 'relative', width: 68, height: 68, borderRadius: 4, overflow: 'hidden', border: '1px solid #e5e6eb', background: '#f7f8fa' }}>
                              <img
                                src={d.thumbnailUrl}
                                alt={`${c.colorName} 细节图 ${idx + 1}`}
                                onClick={() => setPreviewUrl(d.originalUrl)}
                                style={{ width: '100%', height: '100%', objectFit: 'cover', cursor: 'pointer' }}
                              />
                              {busyKey === `del:${d.id}` && (
                                <div style={{ position: 'absolute', inset: 0, background: 'rgba(255,255,255,0.7)', display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: 11, color: '#165dff' }}>删除中</div>
                              )}
                            </div>
                            {p.canEdit && (
                              <button type="button" onClick={() => void handleDelete(d)} style={{ border: 0, background: 'transparent', color: '#f53f3f', padding: 0, fontSize: 11, cursor: 'pointer', textAlign: 'center' }}>
                                删除
                              </button>
                            )}
                          </div>
                        ))}

                        {busyKey === `${c.colorId}:DETAIL` && (
                          <div style={{ width: 68, height: 68, borderRadius: 4, border: '1px dashed #165dff', background: '#e8f3ff', color: '#165dff', display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: 11 }}>
                            上传中…
                          </div>
                        )}

                        {p.canEdit && c.details.length < 5 && busyKey !== `${c.colorId}:DETAIL` && (
                          <label style={{ width: 68, height: 68, borderRadius: 4, border: '1px dashed #c9cdd4', background: '#f7f8fa', color: '#86909c', display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', cursor: 'pointer', fontSize: 12 }}>
                            <span>+ 添加</span>
                            <span style={{ fontSize: 10, color: '#c9cdd4' }}>{c.details.length}/5</span>
                            <input type="file" accept="image/png,image/jpeg,image/webp" multiple style={{ display: 'none' }} onChange={e => { void handleUpload(c.colorId, 'DETAIL', e.target.files, 5 - c.details.length); e.target.value = ''; }} />
                          </label>
                        )}

                        {!p.canEdit && c.details.length === 0 && (
                          <span className="hint" style={{ margin: 0 }}>暂无细节图</span>
                        )}
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}

      {previewUrl && (
        <Image.Preview
          src={previewUrl}
          visible
          onVisibleChange={visible => { if (!visible) setPreviewUrl(null); }}
          getPopupContainer={() => document.body}
        />
      )}
    </section>
  );
}

import { useEffect, useMemo, useRef, useState } from 'react';
import {
  formatLabelSizeText,
  type LabelApiClient,
  type LabelProductWorkspace,
} from '../../../app/runtime/labels/api.ts';
import {
  STANDARD_SIZE_PRESETS,
  type StandardSizePresetId,
} from '../../../app/runtime/labels/size-reference.ts';
import {
  UiAlertBar,
  UiButton,
  UiDrawer,
  UiModal,
  UiSelect,
  UiStatusTag,
  type UiSelectChoice,
} from '../../ui/index.ts';
import {
  applyStandardPresetToDraft,
  detectActiveSizeScheme,
  formatOverridePreviewText,
  isExplicitLabelClearToken,
  isSizeDraftDirty,
  type LabelSizeDraftEntry,
  type ProductSizeSchemeValue,
} from './labels-core.ts';

export interface ProductTemplateDrawerV2Props {
  readonly visible: boolean;
  readonly productId: string | null;
  readonly api: LabelApiClient;
  readonly canManageTemplates: boolean;
  readonly onDataChanged: (productId: string) => void;
  readonly onNotify: (message: string, tone?: 'info' | 'success' | 'warning' | 'danger') => void;
  readonly onDirtyChange?: (dirty: boolean) => void;
  readonly onClose: () => void;
  readonly reloadTick: number;
}

function buildBaselineDraft(ws: LabelProductWorkspace | null, fitId: string): Record<string, LabelSizeDraftEntry> {
  const out: Record<string, LabelSizeDraftEntry> = {};
  for (const item of ws?.fitSizeMappings.find(f => f.fitId === fitId)?.items ?? []) {
    out[item.sizeId] = { offlineModel: item.overrideModel, offlineSpec: item.overrideSpec };
  }
  return out;
}

function buildEmptyDraft(ws: LabelProductWorkspace | null): Record<string, LabelSizeDraftEntry> {
  const out: Record<string, LabelSizeDraftEntry> = {};
  for (const sz of ws?.sizes ?? []) {
    out[sz.sizeId] = { offlineModel: '', offlineSpec: '' };
  }
  return out;
}

export function ProductTemplateDrawerV2({
  visible,
  productId,
  api,
  canManageTemplates,
  onDataChanged,
  onNotify,
  onDirtyChange,
  onClose,
  reloadTick,
}: ProductTemplateDrawerV2Props) {
  const [ws, setWs] = useState<LabelProductWorkspace | null>(null);
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [fitId, setFitId] = useState('');
  const [baselineDraft, setBaselineDraft] = useState<Record<string, LabelSizeDraftEntry>>({});
  const [draft, setDraft] = useState<Record<string, LabelSizeDraftEntry>>({});
  const [editing, setEditing] = useState(false);
  const [saving, setSaving] = useState(false);
  const [discardAction, setDiscardAction] = useState<(() => void) | null>(null);

  const seqRef = useRef(0);
  const loadedProductRef = useRef<string | null>(null);
  const fitIdRef = useRef(fitId);
  fitIdRef.current = fitId;

  const baseWs = ws && ws.productId === productId ? ws : null;

  const loadDetail = async (
    pid: string,
    opts: { keepFitId?: string; preserveDraft?: boolean } = {},
  ) => {
    const seq = ++seqRef.current;
    setLoading(true);
    setLoadError(null);
    const sameProduct = loadedProductRef.current === pid;
    if (!sameProduct) {
      loadedProductRef.current = null;
      setWs(null);
      setFitId('');
      setBaselineDraft({});
      setDraft({});
      setEditing(false);
    }
    try {
      const nextWs = await api.readProductWorkspace(pid, 'PRICE_TAG');
      if (seqRef.current !== seq) return;
      loadedProductRef.current = nextWs.productId;
      setWs(nextWs);
      const desiredFit = opts.preserveDraft && sameProduct ? fitIdRef.current : opts.keepFitId;
      const nextFit = desiredFit && nextWs.fits.some(f => f.fitId === desiredFit)
        ? desiredFit
        : (nextWs.fits[0]?.fitId ?? '');
      const keptSameFit = Boolean(opts.preserveDraft && sameProduct && nextFit === fitIdRef.current);
      const nextBase = buildBaselineDraft(nextWs, nextFit);
      setBaselineDraft(nextBase);
      if (!keptSameFit) {
        setFitId(nextFit);
        setDraft(nextBase);
        setEditing(false);
      }
    } catch (err) {
      if (seqRef.current === seq) {
        setLoadError(err instanceof Error ? err.message : '加载本款号型配置失败');
      }
    } finally {
      if (seqRef.current === seq) setLoading(false);
    }
  };

  useEffect(() => {
    if (!visible) {
      seqRef.current++;
      setLoading(false);
      setLoadError(null);
      setDraft(baselineDraft);
      setEditing(false);
      setDiscardAction(null);
      return;
    }
    if (!productId) return;
    void loadDetail(productId, { preserveDraft: false });
  }, [visible, productId]);

  useEffect(() => {
    if (!visible || !productId || reloadTick === 0) return;
    void loadDetail(productId, { preserveDraft: true });
  }, [reloadTick]);

  const sizeIds = useMemo(() => (baseWs?.sizes ?? []).map(s => s.sizeId), [baseWs]);
  const isDirty = useMemo(
    () => Boolean(baseWs && fitId && isSizeDraftDirty(sizeIds, baselineDraft, draft)),
    [baseWs, fitId, sizeIds, baselineDraft, draft],
  );

  useEffect(() => {
    onDirtyChange?.(visible && isDirty);
    return () => onDirtyChange?.(false);
  }, [visible, isDirty, onDirtyChange]);

  const guardUnsaved = (action: () => void) => {
    if (saving) return;
    if (isDirty) {
      setDiscardAction(() => action);
      return;
    }
    action();
  };

  const applyFitSwitch = (nextFitId: string) => {
    setFitId(nextFitId);
    const nextBase = buildBaselineDraft(baseWs, nextFitId);
    setBaselineDraft(nextBase);
    setDraft(nextBase);
    setEditing(false);
  };

  const handleRequestFitSwitch = (nextFitId: string) => {
    if (nextFitId === fitId) return;
    guardUnsaved(() => applyFitSwitch(nextFitId));
  };

  const currentFitName = baseWs?.fits.find(f => f.fitId === fitId)?.fitName ?? '';
  const currentFitMappingItems = useMemo(
    () => baseWs?.fitSizeMappings.find(f => f.fitId === fitId)?.items ?? [],
    [baseWs, fitId],
  );

  const activeScheme = useMemo<ProductSizeSchemeValue>(
    () => (baseWs ? detectActiveSizeScheme(baseWs.sizes, currentFitName, draft) : 'GROUP_DEFAULT'),
    [baseWs, currentFitName, draft],
  );

  const handleSchemeChange = (val: string) => {
    if (!baseWs || !fitId || !val || val === 'CUSTOM') return;
    if (val === 'GROUP_DEFAULT') {
      setDraft(buildEmptyDraft(baseWs));
      setEditing(false);
      onNotify(`已切回「${baseWs.sizeGroupName}」默认号型，点击「保存」生效`, 'info');
      return;
    }
    const res = applyStandardPresetToDraft(val as StandardSizePresetId, currentFitName, baseWs.sizes, buildEmptyDraft(baseWs));
    if (res.filled === 0) {
      onNotify(`当前尺码组暂无可匹配「${res.presetLabel}」的尺码`, 'warning');
      return;
    }
    setDraft(res.next);
    onNotify(`已切换为「${res.presetLabel}」（匹配 ${res.filled} 码），点击「保存」生效`, 'success');
  };

  const handleSave = async () => {
    if (!baseWs || !fitId || !isDirty) return;
    const pid = baseWs.productId;
    setSaving(true);
    try {
      const hasAnyDraftOverride = baseWs.sizes.some(sz => {
        const entry = draft[sz.sizeId];
        return Boolean(entry && (entry.offlineModel.trim() !== '' || entry.offlineSpec.trim() !== ''));
      });
      if (!hasAnyDraftOverride) {
        await api.resetProductSizeOverrides(pid, fitId);
        onNotify('已恢复当前版型的尺码组默认号型', 'success');
      } else {
        await api.saveProductSizeOverrides({
          productId: pid,
          fitId,
          items: baseWs.sizes.map(sz => ({
            sizeId: sz.sizeId,
            offlineModel: draft[sz.sizeId]?.offlineModel ?? '',
            offlineSpec: draft[sz.sizeId]?.offlineSpec ?? '',
          })),
        });
        onNotify('已保存本款特例号型配置', 'success');
      }
      setEditing(false);
      onDataChanged(pid);
      await loadDetail(pid, { keepFitId: fitId, preserveDraft: false });
    } catch (err) {
      onNotify(err instanceof Error ? err.message : '保存本款号型失败', 'danger');
    } finally {
      setSaving(false);
    }
  };

  const fitChoices = useMemo<UiSelectChoice[]>(
    () => (baseWs?.fits ?? []).map(f => ({ value: f.fitId, label: f.fitName })),
    [baseWs],
  );

  const schemeChoices = useMemo<UiSelectChoice[]>(() => {
    const groupLabel = baseWs ? `尺码组默认（${baseWs.sizeGroupName}）` : '尺码组默认';
    const list: UiSelectChoice[] = [
      { value: 'GROUP_DEFAULT', label: groupLabel },
      ...STANDARD_SIZE_PRESETS.map(p => ({ value: p.id, label: p.label })),
    ];
    if (activeScheme === 'CUSTOM') {
      list.push({ value: 'CUSTOM', label: '自定义特例', disabled: true });
    }
    return list;
  }, [baseWs, activeScheme]);

  const busy = saving || loading;

  return (
    <>
      <UiDrawer
        visible={visible}
        width="min(780px, 84vw)"
        className="lbl-drawer lbl-drawer--override"
        closeLabel="关闭特例配置抽屉"
        maskClosable={!saving}
        escToExit={!saving}
        onClose={() => guardUnsaved(onClose)}
        title={
          <div style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}>
            <span>特例配置{baseWs ? ` · ${baseWs.productCode} ${baseWs.productName}` : ''}</span>
            {baseWs ? <UiStatusTag tone="neutral" label={baseWs.sizeGroupName} /> : null}
            {isDirty ? <span className="lbl-dirty-note">· 未保存</span> : null}
          </div>
        }
        footer={
          <div className="lbl-drawer-footer">
            <span className="lbl-section-note">
              {isDirty
                ? '号型方案已调整，请点击右侧「保存」使其生效'
                : '常规款保持「尺码组默认」即可；特殊款选标准预设或点「编辑特例」微调'}
            </span>
            <div style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}>
              <UiButton disabled={saving} onClick={() => guardUnsaved(onClose)}>关闭</UiButton>
              {canManageTemplates && baseWs && fitId ? (
                <UiButton
                  type="primary"
                  loading={saving}
                  disabled={busy || !isDirty}
                  title={!isDirty ? '当前无未保存修改' : undefined}
                  onClick={() => void handleSave()}
                >
                  {saving ? '保存中…' : '保存'}
                </UiButton>
              ) : null}
            </div>
          </div>
        }
      >
        <div className="lbl-drawer-stack">
          {loadError ? (
            <UiAlertBar
              tone="danger"
              label="读取失败"
              actions={productId ? <UiButton type="text" onClick={() => void loadDetail(productId, { preserveDraft: false })}>重试</UiButton> : null}
            >
              {loadError}
            </UiAlertBar>
          ) : null}

          {loading && !baseWs ? (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }} role="status" aria-busy="true">
              <span className="nj-skeleton" style={{ width: '48%', height: 28 }} />
              <span className="nj-skeleton" style={{ width: '100%', height: 260 }} />
            </div>
          ) : null}

          {baseWs ? (
            <section className="lbl-section">
              <div className="lbl-override-bar">
                <div className="lbl-override-controls">
                  {baseWs.fits.length > 0 ? (
                    <span className="lbl-inline-field">
                      <span>版型</span>
                      <UiSelect
                        value={fitId}
                        choices={fitChoices}
                        showSearch={false}
                        ariaLabel="当前版型"
                        className="lbl-fit-select"
                        popupMinWidth={124}
                        disabled={busy}
                        onChange={handleRequestFitSwitch}
                      />
                    </span>
                  ) : null}
                  {fitId ? (
                    <span className="lbl-inline-field">
                      <span>号型方案</span>
                      <UiSelect
                        value={activeScheme}
                        choices={schemeChoices}
                        showSearch={false}
                        ariaLabel="号型方案"
                        className="lbl-scheme-select"
                        popupMinWidth={256}
                        disabled={!canManageTemplates || busy}
                        onChange={handleSchemeChange}
                      />
                    </span>
                  ) : null}
                </div>

                {canManageTemplates && fitId ? (
                  <UiButton
                    type="secondary"
                    disabled={busy}
                    onClick={() => setEditing(prev => !prev)}
                  >
                    {editing ? '完成编辑' : '编辑特例'}
                  </UiButton>
                ) : null}
              </div>

              <div className="lbl-tpl-table-wrap">
                <table className="lbl-drawer-table">
                  <thead>
                    <tr>
                      <th style={{ width: 108 }}>线上尺码</th>
                      <th style={{ width: 204 }}>{editing ? '国标号型（留空跟默认，填 - 清空）' : '国标号型'}</th>
                      <th style={{ width: 152 }}>{editing ? '线下规格（留空跟默认，填 - 清空）' : '线下规格'}</th>
                      <th>实际打印显示</th>
                    </tr>
                  </thead>
                  <tbody>
                    {baseWs.sizes.map(sz => {
                      const cur = currentFitMappingItems.find(i => i.sizeId === sz.sizeId);
                      const draftModel = draft[sz.sizeId]?.offlineModel ?? '';
                      const draftSpec = draft[sz.sizeId]?.offlineSpec ?? '';
                      const tm = draftModel.trim();
                      const ts = draftSpec.trim();
                      const hasRowOverride = Boolean(tm || ts);
                      const explicitNoModel = isExplicitLabelClearToken(tm) || (!tm && (ts === '均码' || ts.includes('无尺码')));
                      const explicitNoSpec = isExplicitLabelClearToken(ts);
                      const clearedModel = !tm && !explicitNoModel && Boolean(cur?.overrideModel);
                      const clearedSpec = !ts && !explicitNoSpec && Boolean(cur?.overrideSpec);
                      const effModel = explicitNoModel ? '' : (tm || (clearedModel ? '' : (cur?.offlineModel || '')));
                      const effSpec = explicitNoSpec ? '' : (ts || (clearedSpec ? '' : (cur?.offlineSpec || '')));
                      const previewText = editing
                        ? formatOverridePreviewText(draftModel, draftSpec, cur, sz.sizeName)
                        : (clearedModel || clearedSpec
                          ? formatOverridePreviewText(draftModel, draftSpec, cur, sz.sizeName)
                          : formatLabelSizeText(effModel, effSpec, sz.sizeName));
                      return (
                        <tr key={sz.sizeId} className={hasRowOverride ? 'lbl-row-overridden' : undefined}>
                          <td style={{ fontWeight: 600 }}>{sz.sizeName}</td>
                          <td>
                            {editing ? (
                              <input
                                type="text"
                                className="lbl-inline-text-input"
                                disabled={!canManageTemplates || busy}
                                placeholder={cur?.offlineModel && !cur.overrideModel ? `默认：${cur.offlineModel}` : '留空跟随默认'}
                                value={draftModel}
                                aria-label={`${sz.sizeName} 本款国标号型`}
                                onChange={e =>
                                  setDraft(prev => ({
                                    ...prev,
                                    [sz.sizeId]: {
                                      offlineModel: e.target.value,
                                      offlineSpec: prev[sz.sizeId]?.offlineSpec ?? '',
                                    },
                                  }))
                                }
                              />
                            ) : (
                              <span className="lbl-mono">
                                {effModel || <span className="lbl-meta-text">{clearedModel ? '沿用默认' : '—'}</span>}
                              </span>
                            )}
                          </td>
                          <td>
                            {editing ? (
                              <input
                                type="text"
                                className="lbl-inline-text-input lbl-inline-text-input--narrow"
                                disabled={!canManageTemplates || busy}
                                placeholder={cur?.offlineSpec && !cur.overrideSpec ? `默认：${cur.offlineSpec}` : '留空跟随默认'}
                                value={draftSpec}
                                aria-label={`${sz.sizeName} 本款线下规格`}
                                onChange={e =>
                                  setDraft(prev => ({
                                    ...prev,
                                    [sz.sizeId]: {
                                      offlineModel: prev[sz.sizeId]?.offlineModel ?? '',
                                      offlineSpec: e.target.value,
                                    },
                                  }))
                                }
                              />
                            ) : (
                              <span className="lbl-mono">
                                {effSpec || <span className="lbl-meta-text">{clearedSpec ? '沿用默认' : sz.sizeName}</span>}
                              </span>
                            )}
                          </td>
                          <td>
                            <div className="lbl-preview-cell">
                              <span className="lbl-mono" style={{ color: hasRowOverride ? 'var(--nj-color-text)' : 'var(--nj-color-text-secondary)' }}>
                                {previewText}
                              </span>
                              {hasRowOverride ? (
                                <span className="lbl-source-pill is-override">特例</span>
                              ) : (
                                <span className="lbl-source-pill">默认</span>
                              )}
                            </div>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </section>
          ) : null}
        </div>
      </UiDrawer>

      <UiModal
        visible={Boolean(discardAction)}
        title="有未保存的特例号型修改"
        width={420}
        onCancel={() => setDiscardAction(null)}
        footer={
          <>
            <UiButton onClick={() => setDiscardAction(null)}>继续编辑</UiButton>
            <UiButton
              type="primary"
              status="warning"
              onClick={() => {
                const run = discardAction;
                setDiscardAction(null);
                run?.();
              }}
            >
              放弃修改
            </UiButton>
          </>
        }
      >
        <p style={{ margin: 0, lineHeight: 1.6 }}>
          刚才调整的号型方案还没保存，直接离开会丢失这些修改，确认放弃吗？
        </p>
      </UiModal>
    </>
  );
}

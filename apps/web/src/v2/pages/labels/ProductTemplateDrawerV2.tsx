import { useEffect, useMemo, useRef, useState } from 'react';
import {
  type LabelApiClient,
  type LabelProductWorkspace,
  type LabelSizeDefaultGroup,
} from '../../../labels/api.ts';
import {
  STANDARD_SIZE_PRESETS,
  type StandardSizePresetId,
} from '../../../labels/size-reference.ts';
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
  buildEffectiveSizeDraft,
  buildOverrideSaveItems,
  detectEffectiveSizeScheme,
  formatEffectiveSizePreview,
  isSizeDraftDirty,
  resolveFitGroupDefaultDraft,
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
  const [defaultGroups, setDefaultGroups] = useState<readonly LabelSizeDefaultGroup[] | null>(null);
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
      const [nextWs, defaultsRes] = await Promise.all([
        api.readProductWorkspace(pid, 'PRICE_TAG'),
        api.readDefaultSizeMappings(),
      ]);
      if (seqRef.current !== seq) return;
      loadedProductRef.current = nextWs.productId;
      setWs(nextWs);
      setDefaultGroups(defaultsRes.groups);
      const desiredFit = opts.preserveDraft && sameProduct ? fitIdRef.current : opts.keepFitId;
      const nextFit = desiredFit && nextWs.fits.some(f => f.fitId === desiredFit)
        ? desiredFit
        : (nextWs.fits[0]?.fitId ?? '');
      const keptSameFit = Boolean(opts.preserveDraft && sameProduct && nextFit === fitIdRef.current);
      const nextBase = buildEffectiveSizeDraft(nextWs, nextFit);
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
    () => Boolean(editing && baseWs && fitId && isSizeDraftDirty(sizeIds, baselineDraft, draft)),
    [editing, baseWs, fitId, sizeIds, baselineDraft, draft],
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
    const nextBase = buildEffectiveSizeDraft(baseWs, nextFitId);
    setBaselineDraft(nextBase);
    setDraft(nextBase);
    setEditing(false);
  };

  const handleRequestFitSwitch = (nextFitId: string) => {
    if (nextFitId === fitId) return;
    guardUnsaved(() => applyFitSwitch(nextFitId));
  };

  const currentFitName = baseWs?.fits.find(f => f.fitId === fitId)?.fitName ?? '';
  const groupDefaultDraft = useMemo(
    () => (baseWs && fitId ? resolveFitGroupDefaultDraft(baseWs, defaultGroups, fitId) : {}),
    [baseWs, defaultGroups, fitId],
  );

  const activeScheme = useMemo<ProductSizeSchemeValue>(
    () => (baseWs ? detectEffectiveSizeScheme(baseWs.sizes, currentFitName, draft, groupDefaultDraft) : 'GROUP_DEFAULT'),
    [baseWs, currentFitName, draft, groupDefaultDraft],
  );
  const hasFitOverride = useMemo(
    () => Boolean(baseWs?.fitSizeMappings.find(f => f.fitId === fitId)?.items.some(i => i.isOverridden)),
    [baseWs, fitId],
  );
  const canSave = Boolean(baseWs && fitId && defaultGroups && (isDirty || (activeScheme === 'GROUP_DEFAULT' && hasFitOverride)));

  const activeSchemeLabel = useMemo(() => {
    if (activeScheme === 'GROUP_DEFAULT') {
      return baseWs ? `尺码组默认（${baseWs.sizeGroupName}）` : '尺码组默认';
    }
    if (activeScheme === 'CUSTOM') return '自定义特例';
    return STANDARD_SIZE_PRESETS.find(p => p.id === activeScheme)?.label ?? '自定义特例';
  }, [activeScheme, baseWs]);

  const handleSchemeChange = (val: string) => {
    if (!baseWs || !fitId || !val || val === 'CUSTOM') return;
    if (val === 'GROUP_DEFAULT') {
      setDraft({ ...groupDefaultDraft });
      onNotify(`已自动填入「${baseWs.sizeGroupName}」默认号型，点击「保存」生效`, 'info');
      return;
    }
    const res = applyStandardPresetToDraft(val as StandardSizePresetId, currentFitName, baseWs.sizes, { ...groupDefaultDraft });
    if (res.filled === 0) {
      onNotify(`当前尺码组暂无可匹配「${res.presetLabel}」的尺码`, 'warning');
      return;
    }
    setDraft(res.next);
    onNotify(`已自动填入「${res.presetLabel}」（匹配 ${res.filled} 码），微调后点击「保存」生效`, 'success');
  };

  const handleCancelEdit = () => {
    guardUnsaved(() => {
      setDraft(baselineDraft);
      setEditing(false);
    });
  };

  const handleSave = async () => {
    if (!baseWs || !fitId || !canSave) return;
    const pid = baseWs.productId;
    setSaving(true);
    try {
      const { allMatchDefault, items } = buildOverrideSaveItems(baseWs.sizes, draft, groupDefaultDraft);
      if (allMatchDefault) {
        await api.resetProductSizeOverrides(pid, fitId);
        onNotify('已恢复当前版型的尺码组默认号型', 'success');
      } else {
        await api.saveProductSizeOverrides({ productId: pid, fitId, items });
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
            {editing ? <UiStatusTag tone="warning" label={isDirty ? '编辑中 · 未保存' : '编辑中'} /> : null}
          </div>
        }
        footer={
          <div className="lbl-drawer-footer">
            <span className="lbl-section-note">
              {editing
                ? '切换号型方案会自动填实值；清空单项即不打印该字段，两项全空则按线上尺码打印'
                : '常规款沿用尺码组默认即可，特殊款点击右侧「编辑特例」调整'}
            </span>
            <div style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}>
              {editing ? (
                <>
                  <UiButton disabled={saving} onClick={handleCancelEdit}>取消</UiButton>
                  <UiButton
                    type="primary"
                    loading={saving}
                    disabled={busy || !canSave}
                    title={!canSave ? '当前无未保存修改' : undefined}
                    onClick={() => void handleSave()}
                  >
                    {saving ? '保存中…' : '保存'}
                  </UiButton>
                </>
              ) : (
                <>
                  <UiButton disabled={saving} onClick={onClose}>关闭</UiButton>
                  {canManageTemplates && baseWs && fitId && defaultGroups ? (
                    <UiButton type="primary" disabled={busy} onClick={() => setEditing(true)}>
                      编辑特例
                    </UiButton>
                  ) : null}
                </>
              )}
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
                  {editing && fitId ? (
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
                  ) : fitId ? (
                    <UiStatusTag
                      tone={activeScheme === 'GROUP_DEFAULT' ? 'neutral' : 'warning'}
                      label={`当前方案：${activeSchemeLabel}`}
                    />
                  ) : null}
                </div>
              </div>

              <div className="lbl-tpl-table-wrap">
                <table className="lbl-drawer-table">
                  <thead>
                    <tr>
                      <th style={{ width: 108 }}>线上尺码</th>
                      <th style={{ width: 204 }}>国标号型</th>
                      <th style={{ width: 152 }}>线下规格</th>
                      <th>实际打印显示</th>
                    </tr>
                  </thead>
                  <tbody>
                    {baseWs.sizes.map(sz => {
                      const dm = draft[sz.sizeId]?.offlineModel ?? '';
                      const ds = draft[sz.sizeId]?.offlineSpec ?? '';
                      const gm = (groupDefaultDraft[sz.sizeId]?.offlineModel ?? '').trim();
                      const gs = (groupDefaultDraft[sz.sizeId]?.offlineSpec ?? '').trim();
                      const isRowOverridden = dm.trim() !== gm || ds.trim() !== gs;
                      const previewText = formatEffectiveSizePreview(dm, ds, sz.sizeName);
                      return (
                        <tr key={sz.sizeId} className={isRowOverridden ? 'lbl-row-overridden' : undefined}>
                          <td style={{ fontWeight: 600 }}>{sz.sizeName}</td>
                          <td>
                            {editing ? (
                              <input
                                type="text"
                                className="lbl-inline-text-input"
                                disabled={!canManageTemplates || busy}
                                placeholder={gm ? '已清空（不打印）' : '留空不打印'}
                                value={dm}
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
                                {dm.trim() || <span className="lbl-meta-text">—</span>}
                              </span>
                            )}
                          </td>
                          <td>
                            {editing ? (
                              <input
                                type="text"
                                className="lbl-inline-text-input lbl-inline-text-input--narrow"
                                disabled={!canManageTemplates || busy}
                                placeholder={gs ? '已清空（不打印）' : '留空不打印'}
                                value={ds}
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
                                {ds.trim() || <span className="lbl-meta-text">—</span>}
                              </span>
                            )}
                          </td>
                          <td>
                            <div className="lbl-preview-cell">
                              <span className="lbl-mono" style={{ color: isRowOverridden ? 'var(--nj-color-text)' : 'var(--nj-color-text-secondary)' }}>
                                {previewText}
                              </span>
                              {isRowOverridden ? (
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
              status="danger"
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

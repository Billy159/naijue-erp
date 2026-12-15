import { useEffect, useMemo, useRef, useState } from 'react';
import type { LocalPrintBridgeStatus } from '../../../components/local-print-bridge.ts';
import {
  formatLabelSizeText,
  type LabelApiClient,
  type LabelKind,
  type LabelProductWorkspace,
} from '../../../app/runtime/labels/api.ts';
import {
  STANDARD_SIZE_PRESETS,
  type StandardSizePresetId,
} from '../../../app/runtime/labels/size-reference.ts';
import {
  UiActionMenu,
  UiAlertBar,
  UiButton,
  UiDrawer,
  UiModal,
  UiSelect,
  UiStatusTag,
  type UiActionMenuItem,
  type UiSelectChoice,
} from '../../ui/index.ts';
import {
  applyStandardPresetToDraft,
  CARE_WIDTH_OPTIONS,
  formatFitColumnHeading,
  formatOverridePreviewText,
  isSizeDraftDirty,
  type LabelBarTenderEditSession,
  type LabelSizeDraftEntry,
} from './labels-core.ts';
import type { TemplatePreviewTarget } from './TemplatePreviewModalV2.tsx';

export interface ProductTemplateDrawerV2Props {
  readonly visible: boolean;
  readonly productId: string | null;
  readonly api: LabelApiClient;
  readonly bridge: LocalPrintBridgeStatus;
  readonly canManageTemplates: boolean;
  readonly editSession: LabelBarTenderEditSession | null;
  readonly syncingEdit: boolean;
  readonly onSyncEdited: () => void;
  readonly onDismissEditSession: () => void;
  readonly onOpenInBarTender: (productId: string, kind: LabelKind, template: NonNullable<LabelProductWorkspace['template']>) => void;
  readonly onPreviewTemplate: (target: TemplatePreviewTarget) => void;
  readonly onDataChanged: (productId: string, kind?: LabelKind) => void;
  readonly onNotify: (message: string, tone?: 'info' | 'success' | 'warning' | 'danger') => void;
  readonly onDirtyChange?: (dirty: boolean) => void;
  readonly onClose: () => void;
  readonly reloadTick: number;
}

const UNSET_CARE_WIDTH = '__UNSET__';

function buildBaselineDraft(ws: LabelProductWorkspace | null, fitId: string): Record<string, LabelSizeDraftEntry> {
  const out: Record<string, LabelSizeDraftEntry> = {};
  for (const item of ws?.fitSizeMappings.find(f => f.fitId === fitId)?.items ?? []) {
    out[item.sizeId] = { offlineModel: item.overrideModel, offlineSpec: item.overrideSpec };
  }
  return out;
}

export function ProductTemplateDrawerV2({
  visible,
  productId,
  api,
  bridge,
  canManageTemplates,
  editSession,
  syncingEdit,
  onSyncEdited,
  onDismissEditSession,
  onOpenInBarTender,
  onPreviewTemplate,
  onDataChanged,
  onNotify,
  onDirtyChange,
  onClose,
  reloadTick,
}: ProductTemplateDrawerV2Props) {
  const [priceWs, setPriceWs] = useState<LabelProductWorkspace | null>(null);
  const [careWs, setCareWs] = useState<LabelProductWorkspace | null>(null);
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [careWidth, setCareWidth] = useState('');
  const [fitId, setFitId] = useState('');
  const [baselineDraft, setBaselineDraft] = useState<Record<string, LabelSizeDraftEntry>>({});
  const [draft, setDraft] = useState<Record<string, LabelSizeDraftEntry>>({});
  const [editingOverrides, setEditingOverrides] = useState(false);
  const [saving, setSaving] = useState(false);
  const [uploadingKind, setUploadingKind] = useState<LabelKind | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<{ productId: string; productCode: string; kind: LabelKind } | null>(null);
  const [resetConfirmOpen, setResetConfirmOpen] = useState(false);
  const [discardAction, setDiscardAction] = useState<(() => void) | null>(null);

  const priceFileRef = useRef<HTMLInputElement | null>(null);
  const careFileRef = useRef<HTMLInputElement | null>(null);
  const seqRef = useRef(0);
  const loadedProductRef = useRef<string | null>(null);
  const fitIdRef = useRef(fitId);
  fitIdRef.current = fitId;

  const baseWs = useMemo(() => {
    const raw = priceWs ?? careWs;
    return raw && raw.productId === productId ? raw : null;
  }, [priceWs, careWs, productId]);

  const bridgeReady = bridge.connected && (bridge.version ?? 0) >= 9 && bridge.bartenderReady === true;

  const loadDetail = async (
    pid: string,
    opts: { keepFitId?: string; preserveDraft?: boolean; syncCareWidth?: boolean } = {},
  ) => {
    const seq = ++seqRef.current;
    setLoading(true);
    setLoadError(null);
    const sameProduct = loadedProductRef.current === pid;
    if (!sameProduct) {
      loadedProductRef.current = null;
      setPriceWs(null);
      setCareWs(null);
      setFitId('');
      setBaselineDraft({});
      setDraft({});
    }
    try {
      const [pWs, cWs] = await Promise.all([
        api.readProductWorkspace(pid, 'PRICE_TAG'),
        api.readProductWorkspace(pid, 'CARE_LABEL'),
      ]);
      if (seqRef.current !== seq) return;
      loadedProductRef.current = pWs.productId;
      setPriceWs(pWs);
      setCareWs(cWs);
      if (!sameProduct || opts.syncCareWidth) {
        setCareWidth(cWs.template?.careWidth ?? '');
      }
      const desiredFit = opts.preserveDraft && sameProduct ? fitIdRef.current : opts.keepFitId;
      const nextFit = desiredFit && pWs.fits.some(f => f.fitId === desiredFit)
        ? desiredFit
        : (pWs.fits[0]?.fitId ?? '');
      const keptSameFit = Boolean(opts.preserveDraft && sameProduct && nextFit === fitIdRef.current);
      const nextBase = buildBaselineDraft(pWs, nextFit);
      setBaselineDraft(nextBase);
      if (!keptSameFit) {
        setFitId(nextFit);
        setDraft(nextBase);
        setEditingOverrides(Object.values(nextBase).some(v => v.offlineModel.trim() !== '' || v.offlineSpec.trim() !== ''));
      }
    } catch (err) {
      if (seqRef.current === seq) {
        setLoadError(err instanceof Error ? err.message : '加载模板与号型配置失败');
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
      setEditingOverrides(Object.values(baselineDraft).some(v => v.offlineModel.trim() !== '' || v.offlineSpec.trim() !== ''));
      setCareWidth(careWs?.productId === productId ? (careWs.template?.careWidth ?? '') : '');
      setDiscardAction(null);
      setDeleteTarget(null);
      setResetConfirmOpen(false);
      return;
    }
    if (!productId) return;
    void loadDetail(productId, { preserveDraft: false, syncCareWidth: true });
  }, [visible, productId]);

  useEffect(() => {
    if (!visible || !productId || reloadTick === 0) return;
    void loadDetail(productId, { preserveDraft: true, syncCareWidth: false });
  }, [reloadTick]);

  const sizeIds = useMemo(() => (baseWs?.sizes ?? []).map(s => s.sizeId), [baseWs]);
  const draftDirty = useMemo(
    () => Boolean(baseWs && fitId && isSizeDraftDirty(sizeIds, baselineDraft, draft)),
    [baseWs, fitId, sizeIds, baselineDraft, draft],
  );
  const careTpl = careWs?.productId === productId ? (careWs.template ?? null) : null;
  const priceTpl = priceWs?.productId === productId ? (priceWs.template ?? null) : null;
  const widthDirty = Boolean(careTpl && careWidth.trim() && (careTpl.careWidth || '') !== careWidth.trim());
  const isDirty = draftDirty || widthDirty;

  useEffect(() => {
    onDirtyChange?.(visible && isDirty);
    return () => onDirtyChange?.(false);
  }, [visible, isDirty, onDirtyChange]);

  const guardUnsaved = (action: () => void) => {
    if (saving || uploadingKind !== null) return;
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
    setEditingOverrides(Object.values(nextBase).some(v => v.offlineModel.trim() !== '' || v.offlineSpec.trim() !== ''));
  };

  const handleRequestFitSwitch = (nextFitId: string) => {
    if (nextFitId === fitId) return;
    if (draftDirty) {
      setDiscardAction(() => () => applyFitSwitch(nextFitId));
      return;
    }
    applyFitSwitch(nextFitId);
  };

  const handleUploadTemplate = async (kind: LabelKind, file: File) => {
    if (!baseWs) return;
    const pid = baseWs.productId;
    setUploadingKind(kind);
    try {
      const meta = await api.uploadTemplate({
        productId: pid,
        labelKind: kind,
        fileName: file.name,
        careWidth: kind === 'CARE_LABEL' ? (careWidth || null) : null,
        bytes: await file.arrayBuffer(),
      });
      onNotify(
        `已上传「${meta.fileName}」(v${meta.version})${meta.detectedFields.warning ? ` · 提示：${meta.detectedFields.warning}` : ''}`,
        'success',
      );
      onDataChanged(pid, kind);
      await loadDetail(pid, { keepFitId: fitId, preserveDraft: true, syncCareWidth: kind === 'CARE_LABEL' });
    } catch (err) {
      onNotify(err instanceof Error ? err.message : '上传模板失败', 'danger');
    } finally {
      setUploadingKind(null);
    }
  };

  const handleUpdateCareWidth = async () => {
    if (!careWs || !careTpl || !canManageTemplates || !careWidth.trim()) return;
    const pid = careWs.productId;
    setUploadingKind('CARE_LABEL');
    try {
      const dl = await api.downloadTemplateBytes(pid, 'CARE_LABEL');
      await api.uploadTemplate({
        productId: pid,
        labelKind: 'CARE_LABEL',
        fileName: careTpl.fileName,
        careWidth: careWidth.trim(),
        expectedTemplateId: careTpl.id,
        expectedSha256: dl.sha256 ?? careTpl.sha256,
        expectedVersion: careTpl.version,
        bytes: dl.bytes,
      });
      onNotify(`洗水唛宽度已更新为 ${careWidth.trim()}`, 'success');
      onDataChanged(pid, 'CARE_LABEL');
      await loadDetail(pid, { keepFitId: fitId, preserveDraft: true, syncCareWidth: true });
    } catch (err) {
      onNotify(err instanceof Error ? err.message : '更新宽度失败', 'danger');
    } finally {
      setUploadingKind(null);
    }
  };

  const handleConfirmDelete = async () => {
    if (!deleteTarget) return;
    const { productId: pid, kind } = deleteTarget;
    setDeleteTarget(null);
    setUploadingKind(kind);
    try {
      await api.deleteTemplate(pid, kind);
      onNotify('已删除模板', 'success');
      if (kind === 'CARE_LABEL') setCareWidth('');
      onDataChanged(pid, kind);
      await loadDetail(pid, { keepFitId: fitId, preserveDraft: true, syncCareWidth: kind === 'CARE_LABEL' });
    } catch (err) {
      onNotify(err instanceof Error ? err.message : '删除模板失败', 'danger');
    } finally {
      setUploadingKind(null);
    }
  };

  const handleApplyPreset = (presetId: StandardSizePresetId) => {
    if (!baseWs || !fitId) return;
    const fitName = baseWs.fits.find(f => f.fitId === fitId)?.fitName ?? '';
    const res = applyStandardPresetToDraft(presetId, fitName, baseWs.sizes, draft);
    if (res.filled > 0) setEditingOverrides(true);
    setDraft(res.next);
    onNotify(
      res.filled > 0
        ? `已按「${res.presetLabel}」填入 ${res.filled} 个尺码，微调后点「保存号型」生效`
        : `当前尺码组暂无可匹配「${res.presetLabel}」的尺码`,
      res.filled > 0 ? 'success' : 'warning',
    );
  };

  const handleSaveOverrides = async () => {
    if (!baseWs || !fitId) return;
    const pid = baseWs.productId;
    setSaving(true);
    try {
      await api.saveProductSizeOverrides({
        productId: pid,
        fitId,
        items: baseWs.sizes.map(sz => ({
          sizeId: sz.sizeId,
          offlineModel: draft[sz.sizeId]?.offlineModel ?? '',
          offlineSpec: draft[sz.sizeId]?.offlineSpec ?? '',
        })),
      });
      onNotify('已保存本款号型配置', 'success');
      onDataChanged(pid);
      await loadDetail(pid, { keepFitId: fitId, preserveDraft: false, syncCareWidth: false });
    } catch (err) {
      onNotify(err instanceof Error ? err.message : '保存本款号型失败', 'danger');
    } finally {
      setSaving(false);
    }
  };

  const handleConfirmResetOverrides = async () => {
    if (!baseWs || !fitId) return;
    const pid = baseWs.productId;
    setResetConfirmOpen(false);
    setSaving(true);
    try {
      await api.resetProductSizeOverrides(pid, fitId);
      onNotify('已恢复当前版型的尺码组默认号型', 'success');
      setEditingOverrides(false);
      onDataChanged(pid);
      await loadDetail(pid, { keepFitId: fitId, preserveDraft: false, syncCareWidth: false });
    } catch (err) {
      onNotify(err instanceof Error ? err.message : '恢复默认失败', 'danger');
    } finally {
      setSaving(false);
    }
  };

  const careWidthChoices = useMemo<UiSelectChoice[]>(() => {
    const list: UiSelectChoice[] = [];
    if (!careTpl || !careTpl.careWidth) list.push({ value: UNSET_CARE_WIDTH, label: '未标注' });
    const extras = new Set<string>();
    if (careWidth && !(CARE_WIDTH_OPTIONS as readonly string[]).includes(careWidth)) extras.add(careWidth);
    if (careTpl?.careWidth && !(CARE_WIDTH_OPTIONS as readonly string[]).includes(careTpl.careWidth)) extras.add(careTpl.careWidth);
    for (const w of extras) list.push({ value: w, label: w });
    for (const w of CARE_WIDTH_OPTIONS) list.push({ value: w, label: w });
    return list;
  }, [careTpl, careWidth]);

  const fitChoices = useMemo<UiSelectChoice[]>(
    () => (baseWs?.fits ?? []).map(f => ({ value: f.fitId, label: f.fitName })),
    [baseWs],
  );

  const presetMenuItems = useMemo<UiActionMenuItem[]>(
    () => STANDARD_SIZE_PRESETS.map(p => ({ key: p.id, label: p.label })),
    [],
  );

  const currentFitMappingItems = useMemo(
    () => baseWs?.fitSizeMappings.find(f => f.fitId === fitId)?.items ?? [],
    [baseWs, fitId],
  );
  const savedOverrideCount = useMemo(
    () => currentFitMappingItems.filter(i => i.overrideModel.trim() !== '' || i.overrideSpec.trim() !== '').length,
    [currentFitMappingItems],
  );
  const hasSavedOverrides = savedOverrideCount > 0;
  const showOverrideInputs = canManageTemplates && (editingOverrides || hasSavedOverrides);

  const currentFitName = baseWs?.fits.find(f => f.fitId === fitId)?.fitName ?? '';
  const busy = saving || loading || uploadingKind !== null;

  return (
    <>
      <UiDrawer
        visible={visible}
        width="min(940px, 88vw)"
        className="lbl-drawer"
        closeLabel="关闭模板与号型抽屉"
        maskClosable={!saving && uploadingKind === null}
        escToExit={!saving && uploadingKind === null}
        onClose={() => guardUnsaved(onClose)}
        title={
          <div style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}>
            <span>{baseWs ? `${baseWs.productCode} · ${baseWs.productName}` : '本款模板与号型'}</span>
            {baseWs ? <UiStatusTag tone="neutral" label={baseWs.sizeGroupName} /> : null}
            {isDirty ? <span className="lbl-dirty-note">· 有未保存修改</span> : null}
          </div>
        }
        footer={
          <div className="lbl-drawer-footer">
            <span className="lbl-section-note">
              {widthDirty
                ? '洗水唛宽度已修改，请先点击表格中的「更新」按钮使其生效'
                : showOverrideInputs
                  ? '模板上传与删除即时生效；下方特例号型修改后点击「保存号型」生效'
                  : '模板上传与删除即时生效；当前版型直接沿用尺码组默认号型，无需额外填写'}
            </span>
            <div style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}>
              <UiButton disabled={saving || uploadingKind !== null} onClick={() => guardUnsaved(onClose)}>关闭</UiButton>
              {showOverrideInputs && baseWs && fitId ? (
                <UiButton
                  type="primary"
                  loading={saving}
                  disabled={busy || !draftDirty}
                  title={!draftDirty ? '暂无需要保存的号型修改' : undefined}
                  onClick={() => void handleSaveOverrides()}
                >
                  {saving ? '保存中…' : '保存号型'}
                </UiButton>
              ) : null}
            </div>
          </div>
        }
      >
        <div className="lbl-drawer-stack">
          {editSession?.changed && canManageTemplates ? (
            <UiAlertBar
              tone="success"
              label="BarTender 已保存"
              actions={
                <>
                  <UiButton type="text" disabled={syncingEdit} onClick={onDismissEditSession}>暂不同步</UiButton>
                  <UiButton type="primary" loading={syncingEdit} onClick={onSyncEdited}>
                    {syncingEdit ? '同步中…' : '一键同步回 ERP'}
                  </UiButton>
                </>
              }
            >
              检测到你在 BarTender 中保存了「{editSession.fileName}」的修改，可直接同步回 ERP 模板库。
            </UiAlertBar>
          ) : null}

          {loadError ? (
            <UiAlertBar
              tone="danger"
              label="读取失败"
              actions={productId ? <UiButton type="text" onClick={() => void loadDetail(productId, { preserveDraft: false, syncCareWidth: true })}>重试</UiButton> : null}
            >
              {loadError}
            </UiAlertBar>
          ) : null}

          {loading && !baseWs ? (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }} role="status" aria-busy="true">
              <span className="nj-skeleton" style={{ width: '40%', height: 16 }} />
              <span className="nj-skeleton" style={{ width: '100%', height: 84 }} />
              <span className="nj-skeleton" style={{ width: '100%', height: 220 }} />
            </div>
          ) : null}

          {baseWs ? (
            <>
              <input
                ref={priceFileRef}
                type="file"
                accept=".btw"
                hidden
                onChange={e => {
                  const f = e.target.files?.[0];
                  e.target.value = '';
                  if (f) void handleUploadTemplate('PRICE_TAG', f);
                }}
              />
              <input
                ref={careFileRef}
                type="file"
                accept=".btw"
                hidden
                onChange={e => {
                  const f = e.target.files?.[0];
                  e.target.value = '';
                  if (f) void handleUploadTemplate('CARE_LABEL', f);
                }}
              />

              <section className="lbl-section">
                <div className="lbl-section-head">
                  <div className="lbl-section-title-group">
                    <h3 className="lbl-section-title">模板配置</h3>
                    <span className="lbl-section-note">价格牌与洗水唛 .btw 模板在此统一上传、替换或通过 BarTender 调整</span>
                  </div>
                </div>
                <div className="lbl-tpl-table-wrap">
                  <table className="lbl-drawer-table lbl-drawer-table--tpl">
                    <thead>
                      <tr>
                        <th style={{ width: 108 }}>模板类型</th>
                        <th>模板文件与更新</th>
                        <th style={{ width: 120 }}>标签宽度</th>
                        <th style={{ width: 248 }}>操作</th>
                      </tr>
                    </thead>
                    <tbody>
                      {([
                        ['PRICE_TAG', '价格牌', priceTpl, priceWs],
                        ['CARE_LABEL', '洗水唛', careTpl, careWs],
                      ] as const).map(([kind, label, tpl, srcWs]) => {
                        const isCare = kind === 'CARE_LABEL';
                        return (
                          <tr key={kind}>
                            <td>
                              <div className="lbl-tpl-kind-cell">
                                <strong>{label}</strong>
                                <UiStatusTag tone={tpl ? 'success' : 'neutral'} label={tpl ? '已上传' : '未上传'} />
                              </div>
                            </td>
                            <td>
                              <div className="lbl-tpl-file-cell">
                                <span className={tpl ? 'lbl-mono lbl-tpl-filename' : 'lbl-meta-text'}>
                                  {tpl ? `${tpl.fileName} (v${tpl.version})` : '暂未上传 .btw 模板文件'}
                                </span>
                                {tpl ? (
                                  <span className="lbl-tpl-updated-cell">
                                    更新于 {tpl.updatedAt.slice(0, 16).replace('T', ' ')}
                                    {tpl.updatedByName ? ` · ${tpl.updatedByName}` : ''}
                                  </span>
                                ) : null}
                                {tpl?.detectedFields.warning ? (
                                  <span className="lbl-tpl-warn-text">检查提示：{tpl.detectedFields.warning}</span>
                                ) : null}
                              </div>
                            </td>
                            <td>
                              {isCare ? (
                                <div className="lbl-care-width-cell">
                                  <UiSelect
                                    value={careWidth || UNSET_CARE_WIDTH}
                                    choices={careWidthChoices}
                                    showSearch={false}
                                    placeholder="选择带宽"
                                    ariaLabel="洗水唛宽度"
                                    className="lbl-care-width-select"
                                    disabled={!canManageTemplates || busy}
                                    onChange={val => setCareWidth(val === UNSET_CARE_WIDTH ? '' : val)}
                                  />
                                  {widthDirty && canManageTemplates ? (
                                    <UiButton
                                      type="primary"
                                      disabled={busy}
                                      onClick={() => void handleUpdateCareWidth()}
                                    >
                                      更新
                                    </UiButton>
                                  ) : null}
                                </div>
                              ) : (
                                <span className="lbl-meta-text">—</span>
                              )}
                            </td>
                            <td>
                              <div className="lbl-tpl-actions">
                                {tpl && srcWs ? (
                                  <UiButton
                                    type="secondary"
                                    disabled={loading || saving}
                                    onClick={() => onPreviewTemplate({ ws: srcWs, template: tpl })}
                                  >
                                    查看模板
                                  </UiButton>
                                ) : null}
                                {tpl ? (
                                  <UiButton
                                    type="secondary"
                                    disabled={loading || saving}
                                    onClick={() => onOpenInBarTender(baseWs.productId, kind, tpl)}
                                  >
                                    {bridgeReady ? 'BarTender 打开' : '下载 .btw'}
                                  </UiButton>
                                ) : null}
                                {canManageTemplates ? (
                                  <UiButton
                                    type={tpl ? 'secondary' : 'primary'}
                                    loading={uploadingKind === kind}
                                    disabled={busy}
                                    onClick={() => (isCare ? careFileRef : priceFileRef).current?.click()}
                                  >
                                    {uploadingKind === kind ? '上传中…' : tpl ? '替换' : '上传 .btw'}
                                  </UiButton>
                                ) : null}
                                {tpl && canManageTemplates ? (
                                  <UiButton
                                    type="text"
                                    status="danger"
                                    disabled={busy}
                                    onClick={() => setDeleteTarget({ productId: baseWs.productId, productCode: baseWs.productCode, kind })}
                                  >
                                    删除
                                  </UiButton>
                                ) : null}
                              </div>
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              </section>

              <section className="lbl-section">
                <div className="lbl-section-head">
                  <div className="lbl-section-title-group">
                    <h3 className="lbl-section-title">本款线下号型</h3>
                    <UiStatusTag
                      tone={hasSavedOverrides ? 'warning' : 'neutral'}
                      label={hasSavedOverrides ? `已设 ${savedOverrideCount} 码特例` : `沿用「${baseWs.sizeGroupName}」默认`}
                    />
                  </div>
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
                          popupMinWidth={128}
                          disabled={busy}
                          onChange={handleRequestFitSwitch}
                        />
                      </span>
                    ) : null}
                    {canManageTemplates && fitId ? (
                      <UiActionMenu
                        label="套用标准预设"
                        items={presetMenuItems}
                        disabled={busy}
                        position="br"
                        onSelect={key => handleApplyPreset(key as StandardSizePresetId)}
                      />
                    ) : null}
                    {canManageTemplates && fitId && !showOverrideInputs ? (
                      <UiButton disabled={busy} onClick={() => setEditingOverrides(true)}>
                        自定义本款特例
                      </UiButton>
                    ) : null}
                    {canManageTemplates && fitId && showOverrideInputs && !hasSavedOverrides ? (
                      <UiButton
                        disabled={busy}
                        onClick={() => {
                          const exit = () => {
                            setDraft(baselineDraft);
                            setEditingOverrides(false);
                          };
                          if (draftDirty) {
                            setDiscardAction(() => exit);
                          } else {
                            exit();
                          }
                        }}
                      >
                        退出特例编辑
                      </UiButton>
                    ) : null}
                    {canManageTemplates && fitId && hasSavedOverrides ? (
                      <UiButton disabled={busy} onClick={() => setResetConfirmOpen(true)}>
                        恢复当前版型默认
                      </UiButton>
                    ) : null}
                  </div>
                </div>

                <div className="lbl-tpl-table-wrap">
                  {!showOverrideInputs ? (
                    <table className="lbl-drawer-table lbl-drawer-table--readonly">
                      <thead>
                        <tr>
                          <th style={{ width: 120 }}>线上尺码</th>
                          <th style={{ width: 220 }}>国标号型</th>
                          <th style={{ width: 140 }}>线下规格</th>
                          <th>实际打印显示</th>
                          <th style={{ width: 112 }}>号型来源</th>
                        </tr>
                      </thead>
                      <tbody>
                        {baseWs.sizes.map(sz => {
                          const cur = currentFitMappingItems.find(i => i.sizeId === sz.sizeId);
                          const display = formatLabelSizeText(cur?.offlineModel ?? '', cur?.offlineSpec ?? '', sz.sizeName);
                          return (
                            <tr key={sz.sizeId}>
                              <td style={{ fontWeight: 600 }}>{sz.sizeName}</td>
                              <td className="lbl-mono">{cur?.offlineModel || <span className="lbl-meta-text">—</span>}</td>
                              <td className="lbl-mono">{cur?.offlineSpec || <span className="lbl-meta-text">{sz.sizeName}</span>}</td>
                              <td className="lbl-mono" style={{ color: 'var(--nj-color-text)' }}>{display}</td>
                              <td>
                                <span className="lbl-source-pill">尺码组默认</span>
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  ) : (
                    <table className="lbl-drawer-table">
                      <thead>
                        <tr>
                          <th style={{ width: 96 }}>线上尺码</th>
                          <th style={{ width: 156 }}>{formatFitColumnHeading(currentFitName)}</th>
                          <th style={{ width: 196 }}>本款国标号型</th>
                          <th style={{ width: 146 }}>本款线下规格</th>
                          <th>实际打印显示</th>
                        </tr>
                      </thead>
                      <tbody>
                        {baseWs.sizes.map(sz => {
                          const cur = currentFitMappingItems.find(i => i.sizeId === sz.sizeId);
                          const draftModel = draft[sz.sizeId]?.offlineModel ?? '';
                          const draftSpec = draft[sz.sizeId]?.offlineSpec ?? '';
                          const hasRowOverride = Boolean(draftModel.trim() || draftSpec.trim());
                          const currentEffective = cur
                            ? formatLabelSizeText(cur.offlineModel, cur.offlineSpec, sz.sizeName)
                            : '跟随默认';
                          const previewText = formatOverridePreviewText(draftModel, draftSpec, cur, sz.sizeName);
                          return (
                            <tr key={sz.sizeId} className={hasRowOverride ? 'lbl-row-overridden' : undefined}>
                              <td style={{ fontWeight: 600 }}>{sz.sizeName}</td>
                              <td className="lbl-meta-text lbl-mono">{currentEffective}</td>
                              <td>
                                <input
                                  type="text"
                                  className="lbl-inline-text-input"
                                  disabled={!canManageTemplates || busy}
                                  placeholder="留空跟随默认"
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
                              </td>
                              <td>
                                <input
                                  type="text"
                                  className="lbl-inline-text-input lbl-inline-text-input--narrow"
                                  disabled={!canManageTemplates || busy}
                                  placeholder="留空跟随默认"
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
                              </td>
                              <td>
                                <div className="lbl-preview-cell">
                                  <span className="lbl-mono" style={{ color: hasRowOverride ? 'var(--nj-color-text)' : 'var(--nj-color-text-secondary)' }}>
                                    {previewText}
                                  </span>
                                  <span className={`lbl-source-pill${hasRowOverride ? ' is-override' : ''}`}>
                                    {hasRowOverride ? '特例' : '默认'}
                                  </span>
                                </div>
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  )}
                </div>
              </section>
            </>
          ) : null}
        </div>
      </UiDrawer>

      <UiModal
        visible={Boolean(deleteTarget)}
        title="确认删除模板"
        width={420}
        onCancel={() => setDeleteTarget(null)}
        footer={
          <>
            <UiButton onClick={() => setDeleteTarget(null)}>取消</UiButton>
            <UiButton type="primary" status="danger" onClick={() => void handleConfirmDelete()}>
              确认删除
            </UiButton>
          </>
        }
      >
        {deleteTarget ? (
          <p style={{ margin: 0, lineHeight: 1.6 }}>
            确认删除 <strong>{deleteTarget.productCode}</strong> 的
            {deleteTarget.kind === 'PRICE_TAG' ? '价格牌' : '洗水唛'}模板吗？删除后需重新上传 .btw 模板才能打印该类标签。
          </p>
        ) : null}
      </UiModal>

      <UiModal
        visible={resetConfirmOpen}
        title="恢复当前版型默认号型"
        width={420}
        onCancel={() => setResetConfirmOpen(false)}
        footer={
          <>
            <UiButton onClick={() => setResetConfirmOpen(false)}>取消</UiButton>
            <UiButton type="primary" status="warning" onClick={() => void handleConfirmResetOverrides()}>
              确认恢复默认
            </UiButton>
          </>
        }
      >
        <p style={{ margin: 0, lineHeight: 1.6 }}>
          将清空本款「{currentFitName || '当前'}」版型的特例覆盖，改回跟随尺码组默认号型，确认继续吗？
        </p>
      </UiModal>

      <UiModal
        visible={Boolean(discardAction)}
        title="有未保存的配置修改"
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
          刚才修改的号型或宽度还没保存，直接离开会丢失这些修改，确认放弃吗？
        </p>
      </UiModal>
    </>
  );
}

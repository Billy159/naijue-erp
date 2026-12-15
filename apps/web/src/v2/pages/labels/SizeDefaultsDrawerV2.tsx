import { useEffect, useMemo, useRef, useState } from 'react';
import {
  formatLabelSizeText,
  type GarmentScope,
  type LabelApiClient,
  type LabelSizeDefaultGroup,
} from '../../../app/runtime/labels/api.ts';
import {
  UiAlertBar,
  UiButton,
  UiDrawer,
  UiModal,
  UiSelect,
  type UiSelectChoice,
} from '../../ui/index.ts';
import {
  applyExcelReferenceToDefaultDraft,
  countConfiguredDefaultSizes,
  getDefaultModelPlaceholder,
  isSizeDraftDirty,
  type LabelSizeDraftEntry,
} from './labels-core.ts';

export interface SizeDefaultsDrawerV2Props {
  readonly visible: boolean;
  readonly api: LabelApiClient;
  readonly canManageTemplates: boolean;
  readonly onSaved: () => void;
  readonly onNotify: (message: string, tone?: 'info' | 'success' | 'warning' | 'danger') => void;
  readonly onDirtyChange?: (dirty: boolean) => void;
  readonly onClose: () => void;
}

const DEFAULT_FIT_SENTINEL = '__ALL_FITS__';

const SCOPE_CHOICES: readonly UiSelectChoice[] = [
  { value: 'ALL', label: '通用上下装' },
  { value: 'TOP', label: '仅上装' },
  { value: 'BOTTOM', label: '仅裤装' },
];

function buildGroupDraft(
  group: LabelSizeDefaultGroup | null,
  fitId: string,
  scope: GarmentScope,
): Record<string, LabelSizeDraftEntry> {
  if (!group) return {};
  const fitFilter = fitId || null;
  const out: Record<string, LabelSizeDraftEntry> = {};
  for (const sz of group.sizes) {
    const exact = group.mappings.find(m => m.sizeId === sz.sizeId && m.fitId === fitFilter && m.garmentScope === scope);
    out[sz.sizeId] = { offlineModel: exact?.offlineModel ?? '', offlineSpec: exact?.offlineSpec ?? '' };
  }
  return out;
}

export function SizeDefaultsDrawerV2({
  visible,
  api,
  canManageTemplates,
  onSaved,
  onNotify,
  onDirtyChange,
  onClose,
}: SizeDefaultsDrawerV2Props) {
  const [groups, setGroups] = useState<readonly LabelSizeDefaultGroup[]>([]);
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [activeGroupId, setActiveGroupId] = useState('');
  const [activeFitId, setActiveFitId] = useState('');
  const [activeScope, setActiveScope] = useState<GarmentScope>('ALL');
  const [baseline, setBaseline] = useState<Record<string, LabelSizeDraftEntry>>({});
  const [draft, setDraft] = useState<Record<string, LabelSizeDraftEntry>>({});
  const [saving, setSaving] = useState(false);
  const [discardAction, setDiscardAction] = useState<(() => void) | null>(null);
  const seqRef = useRef(0);

  const loadDefaults = async () => {
    const seq = ++seqRef.current;
    setLoading(true);
    setLoadError(null);
    try {
      const res = await api.readDefaultSizeMappings();
      if (seqRef.current !== seq) return;
      setGroups(res.groups);
      if (res.groups.length > 0) {
        setActiveGroupId(prev => (prev && res.groups.some(g => g.sizeGroupId === prev) ? prev : res.groups[0]!.sizeGroupId));
      }
    } catch (err) {
      if (seqRef.current === seq) {
        setLoadError(err instanceof Error ? err.message : '加载尺码组默认号型失败');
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
      setDraft(baseline);
      setDiscardAction(null);
      return;
    }
    void loadDefaults();
  }, [visible]);

  const activeGroup = useMemo(
    () => groups.find(g => g.sizeGroupId === activeGroupId) ?? null,
    [groups, activeGroupId],
  );

  useEffect(() => {
    const next = buildGroupDraft(activeGroup, activeFitId, activeScope);
    setBaseline(next);
    setDraft(next);
  }, [activeGroup, activeFitId, activeScope]);

  const sizeIds = useMemo(() => (activeGroup?.sizes ?? []).map(s => s.sizeId), [activeGroup]);
  const isDirty = useMemo(
    () => Boolean(activeGroup && isSizeDraftDirty(sizeIds, baseline, draft)),
    [activeGroup, sizeIds, baseline, draft],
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

  const handleFillReference = () => {
    if (!activeGroup) return;
    const res = applyExcelReferenceToDefaultDraft(activeGroup, activeFitId, activeScope, draft);
    if (res.blocked) {
      onNotify(res.message, 'warning');
      return;
    }
    setDraft(res.next);
    onNotify(res.message, res.filled > 0 ? 'success' : 'info');
  };

  const handleSave = async () => {
    if (!activeGroup) return;
    setSaving(true);
    try {
      await api.saveDefaultSizeMappings({
        sizeGroupId: activeGroup.sizeGroupId,
        fitId: activeFitId || null,
        garmentScope: activeScope,
        items: activeGroup.sizes.map(sz => ({
          sizeId: sz.sizeId,
          offlineModel: draft[sz.sizeId]?.offlineModel ?? '',
          offlineSpec: draft[sz.sizeId]?.offlineSpec ?? '',
        })),
      });
      onNotify('已保存尺码组默认号型', 'success');
      onSaved();
      await loadDefaults();
    } catch (err) {
      onNotify(err instanceof Error ? err.message : '保存号型对照失败', 'danger');
    } finally {
      setSaving(false);
    }
  };

  const fitChoices = useMemo<UiSelectChoice[]>(
    () => [
      { value: DEFAULT_FIT_SENTINEL, label: '通用版型（默认）' },
      ...(activeGroup?.fits ?? []).map(f => ({ value: f.fitId, label: `版型：${f.fitName}` })),
    ],
    [activeGroup],
  );

  return (
    <>
      <UiDrawer
        visible={visible}
        width="min(880px, 86vw)"
        className="lbl-drawer lbl-drawer--defaults"
        closeLabel="关闭尺码组默认号型抽屉"
        maskClosable={!saving}
        escToExit={!saving}
        onClose={() => guardUnsaved(onClose)}
        title={
          <div style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}>
            <span>尺码组默认号型</span>
            {isDirty ? <span className="lbl-dirty-note">· 有未保存修改</span> : null}
          </div>
        }
        footer={
          <div className="lbl-drawer-footer">
            <span className="lbl-section-note">生效优先级：单款版型特例 &gt; 尺码组+版型+上下装 &gt; 尺码组+版型 &gt; 尺码组通用</span>
            <div style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}>
              <UiButton disabled={saving} onClick={() => guardUnsaved(onClose)}>关闭</UiButton>
              {canManageTemplates && activeGroup ? (
                <UiButton
                  type="primary"
                  loading={saving}
                  disabled={loading || !isDirty}
                  title={!isDirty ? '当前尺码组暂无未保存修改' : undefined}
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
              actions={<UiButton type="text" onClick={() => void loadDefaults()}>重试</UiButton>}
            >
              {loadError}
            </UiAlertBar>
          ) : null}

          <div className="lbl-defaults-layout">
            <div className="lbl-defaults-sidebar">
              <div className="lbl-group-list" role="listbox" aria-label="尺码组列表">
                {loading && groups.length === 0 ? (
                  <div style={{ padding: 12, display: 'flex', flexDirection: 'column', gap: 10 }}>
                    {Array.from({ length: 6 }, (_, i) => (
                      <span key={i} className="nj-skeleton" style={{ width: `${70 + (i % 3) * 10}%`, height: 14 }} />
                    ))}
                  </div>
                ) : groups.map(g => {
                  const configured = countConfiguredDefaultSizes(g);
                  return (
                    <button
                      key={g.sizeGroupId}
                      type="button"
                      role="option"
                      aria-selected={g.sizeGroupId === activeGroupId}
                      className={`lbl-group-item${g.sizeGroupId === activeGroupId ? ' is-active' : ''}`}
                      disabled={saving}
                      onClick={() => {
                        if (g.sizeGroupId === activeGroupId) return;
                        guardUnsaved(() => {
                          setActiveGroupId(g.sizeGroupId);
                          setActiveFitId('');
                          setActiveScope('ALL');
                        });
                      }}
                    >
                      <span className="lbl-group-name">{g.sizeGroupName}</span>
                      <span className={`lbl-group-count${configured > 0 ? ' is-configured' : ''}`}>
                        {configured > 0 ? `已配 ${configured}/${g.sizes.length}` : `${g.sizes.length} 码`}
                      </span>
                    </button>
                  );
                })}
              </div>
              <div className="lbl-defaults-guide">
                <strong>号型维护说明</strong>
                <p>常规款直接沿用这里的尺码组默认号型，无需逐款填写；仅少数版型或号型特殊的款式才需在「模板与号型」中设特例。</p>
                <p>女装因上装胸围与裤装腰围不同，请先切换「仅上装」或「仅裤装」后再填入杰威亚标准对照。</p>
              </div>
            </div>

            <div>
              {activeGroup ? (
                <>
                  <div className="lbl-defaults-toolbar">
                    <strong style={{ fontSize: 14, color: 'var(--nj-color-text)' }}>{activeGroup.sizeGroupName}</strong>
                    <div className="lbl-defaults-filters">
                      <span className="lbl-inline-field">
                        <span>版型</span>
                        <UiSelect
                          value={activeFitId || DEFAULT_FIT_SENTINEL}
                          choices={fitChoices}
                          showSearch={false}
                          ariaLabel="版型作用域"
                          className="lbl-fit-select"
                          popupMinWidth={160}
                          disabled={saving || loading}
                          onChange={val => {
                            const nextFit = val === DEFAULT_FIT_SENTINEL ? '' : val;
                            if (nextFit === activeFitId) return;
                            guardUnsaved(() => setActiveFitId(nextFit));
                          }}
                        />
                      </span>
                      <span className="lbl-inline-field">
                        <span>上下装</span>
                        <UiSelect
                          value={activeScope}
                          choices={SCOPE_CHOICES}
                          showSearch={false}
                          ariaLabel="上下装作用域"
                          className="lbl-scope-select"
                          popupMinWidth={136}
                          disabled={saving || loading}
                          onChange={val => {
                            const next = (val || 'ALL') as GarmentScope;
                            if (next === activeScope) return;
                            guardUnsaved(() => setActiveScope(next));
                          }}
                        />
                      </span>
                      {canManageTemplates ? (
                        <UiButton
                          disabled={saving || loading}
                          title="按杰威亚标准对照自动填入空白尺码"
                          onClick={handleFillReference}
                        >
                          填入国标参考
                        </UiButton>
                      ) : null}
                    </div>
                  </div>

                  <div className="lbl-tpl-table-wrap">
                    <table className="lbl-drawer-table">
                      <thead>
                        <tr>
                          <th style={{ width: 96 }}>线上尺码</th>
                          <th style={{ width: 196 }}>线下国标号型（可留空）</th>
                          <th style={{ width: 150 }}>线下规格（可留空）</th>
                          <th>打印显示预览</th>
                        </tr>
                      </thead>
                      <tbody>
                        {activeGroup.sizes.map(sz => {
                          const m = draft[sz.sizeId]?.offlineModel ?? '';
                          const sp = draft[sz.sizeId]?.offlineSpec ?? '';
                          return (
                            <tr key={sz.sizeId}>
                              <td style={{ fontWeight: 600 }}>{sz.sizeName}</td>
                              <td>
                                <input
                                  type="text"
                                  className="lbl-inline-text-input"
                                  disabled={!canManageTemplates || saving || loading}
                                  placeholder={getDefaultModelPlaceholder(activeGroup.sizeGroupName, activeScope, sz.sizeName)}
                                  value={m}
                                  aria-label={`${sz.sizeName} 线下国标号型`}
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
                                  disabled={!canManageTemplates || saving || loading}
                                  placeholder="留空沿用线上尺码"
                                  value={sp}
                                  aria-label={`${sz.sizeName} 线下规格`}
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
                              <td className="lbl-mono" style={{ color: 'var(--nj-color-text-secondary)' }}>
                                {formatLabelSizeText(m, sp, sz.sizeName)}
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                </>
              ) : (
                <div className="lbl-meta-text" style={{ padding: '24px 0', textAlign: 'center' }}>
                  {loading ? '正在加载尺码组…' : '请选择左侧尺码组'}
                </div>
              )}
            </div>
          </div>
        </div>
      </UiDrawer>

      <UiModal
        visible={Boolean(discardAction)}
        title="有未保存的默认号型修改"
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
          当前尺码组的号型修改还没保存，切换或关闭会丢失修改，确认放弃吗？
        </p>
      </UiModal>
    </>
  );
}

import { hasAnyStaffRole, type RoleSubject } from '../../../../../../packages/domain/src/roles.ts';
import {
  formatLabelSizeText,
  type GarmentScope,
  type LabelKind,
  type LabelProductWorkspace,
  type LabelSizeDefaultGroup,
} from '../../../labels/api.ts';
import {
  lookupExcelStandardSize,
  lookupStandardPresetSize,
  STANDARD_SIZE_PRESETS,
  type StandardSizePresetId,
} from '../../../labels/size-reference.ts';

export const CARE_WIDTH_OPTIONS = ['7.0cm', '6.5cm', '6.0cm', '5.5cm', '3.5cm', '3.0cm'] as const;
export const MAX_PRINT_BATCH_SKUS = 2000;
export const MAX_LABEL_QTY = 1_000_000;
const RECENT_PRODUCTS_LIMIT = 6;

export interface LabelPrintingRouteState {
  readonly productId: string | null;
  readonly labelKind: LabelKind | null;
}

export interface LabelSizeDraftEntry {
  readonly offlineModel: string;
  readonly offlineSpec: string;
}

export type LabelSizeDraftMap = Readonly<Record<string, LabelSizeDraftEntry>>;

export interface RecentLabelProduct {
  readonly productId: string;
  readonly productCode: string;
  readonly productName: string;
  readonly lastKind: LabelKind;
  readonly updatedAt: number;
}

export interface LabelBarTenderEditSession {
  readonly editId: string;
  readonly productId: string;
  readonly labelKind: LabelKind;
  readonly fileName: string;
  readonly careWidth?: string | null;
  readonly initialTemplateId: string;
  readonly initialSha256: string;
  readonly initialVersion: number;
  readonly lastSyncedSha256: string;
  readonly syncError?: string | null;
  readonly changed: boolean;
  readonly bytesBase64?: string;
}

export interface LabelMatrixSummary {
  readonly activeSkuSet: ReadonlySet<string>;
  readonly missingBarcodeCount: number;
  readonly skippedWithQtyCount: number;
  readonly hasInvalidQty: boolean;
  readonly totalSelectedQty: number;
  readonly selectedSkuCount: number;
  readonly exceedsBatchLimit: boolean;
  readonly printableItems: readonly { readonly skuId: string; readonly quantity: number }[];
}

export function canManageLabelTemplates(subject: RoleSubject | null | undefined): boolean {
  return Boolean(subject && hasAnyStaffRole(subject, 'ADMIN', 'WAREHOUSE'));
}

export function parseLabelPrintingRouteHash(rawHash: string): LabelPrintingRouteState {
  const clean = rawHash.replace(/^#/, '');
  const qIndex = clean.indexOf('?');
  if (qIndex < 0) return { productId: null, labelKind: null };
  try {
    const params = new URLSearchParams(clean.slice(qIndex + 1));
    const rawId = params.get('productId')?.trim() ?? '';
    const rawKind = params.get('kind')?.trim().toUpperCase() ?? '';
    const labelKind: LabelKind | null = rawKind === 'PRICE_TAG' || rawKind === 'CARE_LABEL' ? rawKind : null;
    return { productId: rawId || null, labelKind };
  } catch {
    return { productId: null, labelKind: null };
  }
}

export function formatLabelPrintingRouteHash(state: LabelPrintingRouteState): string {
  const params = new URLSearchParams();
  if (state.productId) params.set('productId', state.productId);
  if (state.labelKind && state.labelKind !== 'PRICE_TAG') params.set('kind', state.labelKind);
  const qs = params.toString();
  return qs ? `#label-printing?${qs}` : '#label-printing';
}

export function isValidQtyText(raw: string): boolean {
  const t = raw.trim();
  return t === '' || (/^[0-9]+$/.test(t) && Number(t) <= MAX_LABEL_QTY);
}

export function computeMatrixSummary(
  workspace: LabelProductWorkspace | null,
  labelKind: LabelKind,
  qtyMap: Readonly<Record<string, string>>,
): LabelMatrixSummary {
  const activeSkuSet = new Set<string>();
  let missingBarcodeCount = 0;
  let skippedWithQtyCount = 0;

  for (const row of workspace?.rows ?? []) {
    const cellsBySize = new Map<string, (typeof row.cells)[number][]>();
    for (const c of row.cells) {
      const list = cellsBySize.get(c.sizeId);
      if (list) list.push(c);
      else cellsBySize.set(c.sizeId, [c]);
    }
    for (const sz of workspace?.sizes ?? []) {
      const list = cellsBySize.get(sz.sizeId);
      if (!list) continue;
      for (const c of list) {
        if (labelKind === 'PRICE_TAG' && !c.mainBarcode) {
          missingBarcodeCount++;
          const raw = (qtyMap[c.skuId] ?? '').trim();
          if (/^[0-9]+$/.test(raw) && Number(raw) > 0) skippedWithQtyCount++;
          continue;
        }
        activeSkuSet.add(c.skuId);
      }
    }
  }

  let hasInvalidQty = false;
  let totalSelectedQty = 0;
  let selectedSkuCount = 0;
  const printableItems: { skuId: string; quantity: number }[] = [];

  for (const skuId of activeSkuSet) {
    const raw = qtyMap[skuId] ?? '';
    if (!isValidQtyText(raw)) {
      hasInvalidQty = true;
      continue;
    }
    const t = raw.trim();
    const n = /^[0-9]+$/.test(t) ? Number(t) : 0;
    if (Number.isSafeInteger(n) && n > 0 && n <= MAX_LABEL_QTY) {
      totalSelectedQty += n;
      selectedSkuCount++;
      printableItems.push({ skuId, quantity: n });
    }
  }

  return {
    activeSkuSet,
    missingBarcodeCount,
    skippedWithQtyCount,
    hasInvalidQty,
    totalSelectedQty,
    selectedSkuCount,
    exceedsBatchLimit: selectedSkuCount > MAX_PRINT_BATCH_SKUS,
    printableItems,
  };
}

export function bumpAllActiveQtyByTwo(
  activeSkuSet: ReadonlySet<string>,
  qtyMap: Readonly<Record<string, string>>,
): { readonly ok: true; readonly next: Record<string, string> } | { readonly ok: false; readonly message: string } {
  if (activeSkuSet.size > MAX_PRINT_BATCH_SKUS) {
    return {
      ok: false,
      message: `该商品可打印规格（${activeSkuSet.size} 个）超过单次打印上限 ${MAX_PRINT_BATCH_SKUS} 个，请分批填写`,
    };
  }
  const next: Record<string, string> = { ...qtyMap };
  for (const skuId of activeSkuSet) {
    const cur = (qtyMap[skuId] ?? '').trim();
    const curNum = /^[0-9]+$/.test(cur) ? Number(cur) : 0;
    next[skuId] = String(Math.min(MAX_LABEL_QTY, curNum + 2));
  }
  return { ok: true, next };
}

export function pickSampleForTemplate(ws: LabelProductWorkspace, kind: LabelKind) {
  for (const row of ws.rows) {
    const cellsBySize = new Map<string, (typeof row.cells)[number][]>();
    for (const c of row.cells) {
      const list = cellsBySize.get(c.sizeId);
      if (list) list.push(c);
      else cellsBySize.set(c.sizeId, [c]);
    }
    for (const sz of ws.sizes) {
      for (const c of cellsBySize.get(sz.sizeId) ?? []) {
        if (kind === 'PRICE_TAG' && !c.mainBarcode) continue;
        return {
          colorName: row.colorName,
          fitName: row.fitName,
          sizeName: sz.sizeName,
          offlineModel: c.offlineModel,
          offlineSpec: c.offlineSpec,
          mainBarcode: c.mainBarcode,
        };
      }
    }
  }
  const firstRow = ws.rows[0];
  const firstSize = ws.sizes[0];
  const firstCell = firstRow && firstSize
    ? (firstRow.cells.find(c => c.sizeId === firstSize.sizeId) ?? firstRow.cells[0])
    : firstRow?.cells[0];
  return {
    colorName: firstRow?.colorName ?? '标准色',
    fitName: firstRow?.fitName ?? '标准',
    sizeName: firstSize?.sizeName ?? '',
    offlineModel: firstCell?.offlineModel ?? '',
    offlineSpec: firstCell?.offlineSpec ?? '',
    mainBarcode: firstCell?.mainBarcode ?? null,
  };
}

export function applyStandardPresetToDraft(
  presetId: StandardSizePresetId,
  fitName: string,
  sizes: readonly { readonly sizeId: string; readonly sizeName: string }[],
  currentDraft: LabelSizeDraftMap,
): { readonly next: Record<string, LabelSizeDraftEntry>; readonly filled: number; readonly presetLabel: string } {
  const presetLabel = STANDARD_SIZE_PRESETS.find(x => x.id === presetId)?.label ?? presetId;
  const next: Record<string, LabelSizeDraftEntry> = { ...currentDraft };
  let filled = 0;
  for (const sz of sizes) {
    const hit = lookupStandardPresetSize(presetId, fitName, sz.sizeName);
    if (hit) {
      next[sz.sizeId] = { offlineModel: hit.offlineModel, offlineSpec: hit.offlineSpec };
      filled++;
    }
  }
  return { next, filled, presetLabel };
}

export function applyExcelReferenceToDefaultDraft(
  group: LabelSizeDefaultGroup,
  activeFitId: string,
  activeScope: GarmentScope,
  currentDraft: LabelSizeDraftMap,
):
  | { readonly blocked: true; readonly message: string }
  | { readonly blocked: false; readonly next: Record<string, LabelSizeDraftEntry>; readonly filled: number; readonly message: string } {
  if (group.sizeGroupName.includes('女') && activeScope === 'ALL') {
    return {
      blocked: true,
      message: '女装上装胸围与下装腰围不同，请先切换为「仅上装」或「仅裤装」后再填入国标参考',
    };
  }
  const fitName = group.fits.find(f => f.fitId === activeFitId)?.fitName ?? '';
  const next: Record<string, LabelSizeDraftEntry> = { ...currentDraft };
  let filled = 0;
  for (const sz of group.sizes) {
    const cur = next[sz.sizeId];
    if (cur && (cur.offlineModel.trim() || cur.offlineSpec.trim())) continue;
    const ref = lookupExcelStandardSize(group.sizeGroupName, fitName, activeScope, sz.sizeName);
    if (ref) {
      next[sz.sizeId] = { offlineModel: ref.offlineModel, offlineSpec: ref.offlineSpec };
      filled++;
    }
  }
  return {
    blocked: false,
    next,
    filled,
    message: filled > 0
      ? `已按杰威亚标准对照填入 ${filled} 个空白尺码，点击「保存」生效`
      : '当前尺码均已填写或暂无可自动匹配的国标参考',
  };
}

export function isSizeDraftDirty(
  sizeIds: readonly string[],
  baseline: LabelSizeDraftMap,
  draft: LabelSizeDraftMap,
): boolean {
  for (const id of sizeIds) {
    const b = baseline[id];
    const d = draft[id];
    if ((b?.offlineModel ?? '') !== (d?.offlineModel ?? '')) return true;
    if ((b?.offlineSpec ?? '') !== (d?.offlineSpec ?? '')) return true;
  }
  return false;
}

export function isExplicitLabelClearToken(raw: string): boolean {
  const t = raw.trim();
  return t === '-' || t === '—' || t === '–' || t === '无';
}

export function formatOverridePreviewText(
  draftModel: string,
  draftSpec: string,
  cur: { readonly offlineModel: string; readonly offlineSpec: string; readonly overrideModel: string; readonly overrideSpec: string } | undefined,
  sizeName: string,
): string {
  const tm = draftModel.trim();
  const ts = draftSpec.trim();
  const explicitNoModel = isExplicitLabelClearToken(tm) || (!tm && (ts === '均码' || ts.includes('无尺码')));
  const explicitNoSpec = isExplicitLabelClearToken(ts);
  const clearedModel = !tm && !explicitNoModel && Boolean(cur?.overrideModel);
  const clearedSpec = !ts && !explicitNoSpec && Boolean(cur?.overrideSpec);
  const effModel = explicitNoModel ? '' : (tm || (clearedModel ? '' : (cur?.offlineModel || '')));
  const effSpec = explicitNoSpec ? '' : (ts || (clearedSpec ? '' : (cur?.offlineSpec || '')));
  if (clearedModel || clearedSpec) {
    return `${effModel || '（沿用默认号型）'}${effSpec ? `(${effSpec})` : clearedSpec ? '（沿用默认规格）' : ''}`;
  }
  if (explicitNoModel || explicitNoSpec) {
    return effModel && effSpec ? `${effModel}(${effSpec})` : (effModel || effSpec || '（不打印号型规格）');
  }
  return formatLabelSizeText(effModel, effSpec, sizeName);
}

function recentProductsKey(accountId: string): string {
  return `jieeriya:v2:label-recent-products:${accountId}`;
}

export function readRecentLabelProducts(accountId: string): readonly RecentLabelProduct[] {
  if (typeof localStorage === 'undefined') return [];
  try {
    const raw = localStorage.getItem(recentProductsKey(accountId));
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter((x): x is RecentLabelProduct => Boolean(
        x
        && typeof x === 'object'
        && typeof (x as RecentLabelProduct).productId === 'string'
        && typeof (x as RecentLabelProduct).productCode === 'string'
        && typeof (x as RecentLabelProduct).productName === 'string'
        && ((x as RecentLabelProduct).lastKind === 'PRICE_TAG' || (x as RecentLabelProduct).lastKind === 'CARE_LABEL'),
      ))
      .slice(0, RECENT_PRODUCTS_LIMIT);
  } catch {
    return [];
  }
}

export function saveRecentLabelProduct(
  accountId: string,
  item: Omit<RecentLabelProduct, 'updatedAt'>,
): readonly RecentLabelProduct[] {
  const prev = readRecentLabelProducts(accountId);
  const next: RecentLabelProduct[] = [
    { ...item, updatedAt: Date.now() },
    ...prev.filter(x => x.productId !== item.productId),
  ].slice(0, RECENT_PRODUCTS_LIMIT);
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem(recentProductsKey(accountId), JSON.stringify(next));
    }
  } catch { /* ignore */ }
  return next;
}

/** Smoothly inherit legacy CandidateSelect search keywords on first V2 visit. */
export function seedLabelSearchHistoryFromLegacy(accountId: string): void {
  if (typeof localStorage === 'undefined' || !accountId) return;
  const v2Key = `v2:label-printing:${accountId}:keywords`;
  const legacyKey = `inventory-search:${accountId}`;
  try {
    if (localStorage.getItem(v2Key)) return;
    const raw = localStorage.getItem(legacyKey);
    if (!raw) return;
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return;
    const cleaned = parsed.filter((x): x is string => typeof x === 'string' && x.trim().length > 0).slice(0, 15);
    if (cleaned.length > 0) localStorage.setItem(v2Key, JSON.stringify(cleaned));
  } catch { /* ignore */ }
}

/** Keep print preview rows in exact caller order (matrix displayOrder or document line order). */
export function sortLabelPrintBatchItems<
  T extends { readonly skuId: string; readonly productCode: string; readonly colorName: string; readonly fitName: string; readonly sizeName: string },
>(
  items: readonly T[],
  requestedItems?: readonly { readonly skuId: string }[],
): readonly T[] {
  if (items.length <= 1) return items;
  const orderMap = new Map<string, number>();
  if (requestedItems) {
    requestedItems.forEach((it, idx) => {
      if (!orderMap.has(it.skuId)) orderMap.set(it.skuId, idx);
    });
  }
  return [...items].sort((a, b) => {
    const oa = orderMap.get(a.skuId);
    const ob = orderMap.get(b.skuId);
    if (oa !== undefined && ob !== undefined && oa !== ob) return oa - ob;
    if (oa !== undefined && ob === undefined) return -1;
    if (oa === undefined && ob !== undefined) return 1;
    return (
      a.productCode.localeCompare(b.productCode, 'zh-CN')
      || a.colorName.localeCompare(b.colorName, 'zh-CN')
      || a.fitName.localeCompare(b.fitName, 'zh-CN')
      || a.sizeName.localeCompare(b.sizeName, 'zh-CN', { numeric: true })
    );
  });
}

export function getDefaultModelPlaceholder(groupName: string, scope: GarmentScope, sizeName: string): string {
  const s = sizeName.trim();
  if (!s || s.includes('无尺码') || s === '均码') return '可留空';
  if (groupName.includes('女')) return scope === 'BOTTOM' ? '如 160/68A' : '如 160/84A';
  if (groupName.includes('裤') || scope === 'BOTTOM') return '如 175/84A';
  if (groupName.includes('童')) return '如 120/60';
  if (groupName.includes('鞋') || groupName.includes('配饰')) return '可留空';
  return '如 175/92A';
}

/** Avoid awkward duplicated wording like "A版版型当前生效" when fitName already ends with 版/型. */
export function formatFitColumnHeading(fitName: string): string {
  const clean = fitName.trim();
  if (!clean) return '当前生效';
  return /[版型]$/.test(clean) ? `${clean}当前生效` : `${clean}版型当前生效`;
}

/** Count how many unique sizes in a size group have at least one default model or spec configured. */
export function countConfiguredDefaultSizes(group: LabelSizeDefaultGroup): number {
  const sizeIds = new Set(group.sizes.map(s => s.sizeId));
  const configured = new Set<string>();
  for (const m of group.mappings) {
    if (!sizeIds.has(m.sizeId)) continue;
    if (m.offlineModel.trim() || m.offlineSpec.trim()) configured.add(m.sizeId);
  }
  return configured.size;
}

export type ProductSizeSchemeValue = 'GROUP_DEFAULT' | StandardSizePresetId | 'CUSTOM';

/**
 * Detect which scheme the current product-fit draft represents:
 * - 'GROUP_DEFAULT' when no size has any override text
 * - A StandardSizePresetId when every size in `sizes` matches that preset's output
 * - 'CUSTOM' when manual/partial overrides are present
 */
export function detectActiveSizeScheme(
  sizes: readonly { readonly sizeId: string; readonly sizeName: string }[],
  fitName: string,
  draft: LabelSizeDraftMap,
): ProductSizeSchemeValue {
  const hasAny = sizes.some(sz => {
    const entry = draft[sz.sizeId];
    return Boolean(entry && (entry.offlineModel.trim() !== '' || entry.offlineSpec.trim() !== ''));
  });
  if (!hasAny) return 'GROUP_DEFAULT';

  for (const preset of STANDARD_SIZE_PRESETS) {
    let matchedCount = 0;
    let allEqual = true;
    for (const sz of sizes) {
      const hit = lookupStandardPresetSize(preset.id, fitName, sz.sizeName);
      const dm = (draft[sz.sizeId]?.offlineModel ?? '').trim();
      const ds = (draft[sz.sizeId]?.offlineSpec ?? '').trim();
      if (hit) {
        matchedCount++;
        if (dm !== hit.offlineModel.trim() || ds !== hit.offlineSpec.trim()) {
          allEqual = false;
          break;
        }
      } else if (dm !== '' || ds !== '') {
        allEqual = false;
        break;
      }
    }
    if (matchedCount > 0 && allEqual) return preset.id;
  }

  return 'CUSTOM';
}

const isModelLessSpecText = (spec: string): boolean => spec === '均码' || spec.includes('无尺码');

/** Resolve underlying size-group default (fit+scope > fit+ALL > group+scope > group+ALL > fallback) per size. */
export function resolveFitGroupDefaultDraft(
  ws: LabelProductWorkspace,
  defaultGroups: readonly LabelSizeDefaultGroup[] | null,
  fitId: string,
): Record<string, LabelSizeDraftEntry> {
  const group = defaultGroups?.find(g => g.sizeGroupId === ws.sizeGroupId) ?? null;
  const mappings = group?.mappings ?? [];
  const fitItems = ws.fitSizeMappings.find(f => f.fitId === fitId)?.items ?? [];
  const out: Record<string, LabelSizeDraftEntry> = {};
  for (const sz of ws.sizes) {
    if (group) {
      const hit =
        mappings.find(m => m.fitId === fitId && m.garmentScope === ws.garmentScope && m.sizeId === sz.sizeId)
        ?? mappings.find(m => m.fitId === fitId && m.garmentScope === 'ALL' && m.sizeId === sz.sizeId)
        ?? mappings.find(m => m.fitId === null && m.garmentScope === ws.garmentScope && m.sizeId === sz.sizeId)
        ?? mappings.find(m => m.fitId === null && m.garmentScope === 'ALL' && m.sizeId === sz.sizeId);
      out[sz.sizeId] = hit ? { offlineModel: hit.offlineModel, offlineSpec: hit.offlineSpec } : { offlineModel: '', offlineSpec: sz.sizeName };
    } else {
      const cur = fitItems.find(i => i.sizeId === sz.sizeId);
      out[sz.sizeId] = cur && !cur.isOverridden ? { offlineModel: cur.offlineModel, offlineSpec: cur.offlineSpec } : { offlineModel: '', offlineSpec: sz.sizeName };
    }
  }
  return out;
}

/** Build a WYSIWYG draft containing the actual effective values currently printed for each size. */
export function buildEffectiveSizeDraft(ws: LabelProductWorkspace | null, fitId: string): Record<string, LabelSizeDraftEntry> {
  const out: Record<string, LabelSizeDraftEntry> = {};
  if (!ws) return out;
  const items = ws.fitSizeMappings.find(f => f.fitId === fitId)?.items ?? [];
  for (const sz of ws.sizes) {
    const cur = items.find(i => i.sizeId === sz.sizeId);
    out[sz.sizeId] = { offlineModel: cur?.offlineModel ?? '', offlineSpec: cur?.offlineSpec ?? '' };
  }
  return out;
}

/** Detect which scheme a WYSIWYG effective draft matches compared against the group default and 9 standard presets. */
export function detectEffectiveSizeScheme(
  sizes: readonly { readonly sizeId: string; readonly sizeName: string }[],
  fitName: string,
  draft: LabelSizeDraftMap,
  groupDefault: LabelSizeDraftMap,
): ProductSizeSchemeValue {
  const eq = (id: string, m: string, s: string) =>
    (draft[id]?.offlineModel ?? '').trim() === m.trim() && (draft[id]?.offlineSpec ?? '').trim() === s.trim();
  if (sizes.every(sz => eq(sz.sizeId, groupDefault[sz.sizeId]?.offlineModel ?? '', groupDefault[sz.sizeId]?.offlineSpec ?? ''))) {
    return 'GROUP_DEFAULT';
  }
  for (const preset of STANDARD_SIZE_PRESETS) {
    let matchedCount = 0;
    let allEqual = true;
    for (const sz of sizes) {
      const hit = lookupStandardPresetSize(preset.id, fitName, sz.sizeName);
      if (hit) {
        matchedCount++;
        if (!eq(sz.sizeId, hit.offlineModel, hit.offlineSpec)) { allEqual = false; break; }
      } else if (!eq(sz.sizeId, groupDefault[sz.sizeId]?.offlineModel ?? '', groupDefault[sz.sizeId]?.offlineSpec ?? '')) {
        allEqual = false;
        break;
      }
    }
    if (matchedCount > 0 && allEqual) return preset.id;
  }
  return 'CUSTOM';
}

/** Convert a WYSIWYG effective draft into backend override items (auto-detecting group-default reset & '-' clears). */
export function buildOverrideSaveItems(
  sizes: readonly { readonly sizeId: string; readonly sizeName: string }[],
  draft: LabelSizeDraftMap,
  groupDefault: LabelSizeDraftMap,
): { readonly allMatchDefault: boolean; readonly items: readonly { readonly sizeId: string; readonly offlineModel: string; readonly offlineSpec: string }[] } {
  let allMatchDefault = true;
  const items = sizes.map(sz => {
    const dm = (draft[sz.sizeId]?.offlineModel ?? '').trim();
    const ds = (draft[sz.sizeId]?.offlineSpec ?? '').trim();
    const gm = (groupDefault[sz.sizeId]?.offlineModel ?? '').trim();
    const gs = (groupDefault[sz.sizeId]?.offlineSpec ?? '').trim();
    if (dm === gm && ds === gs) return { sizeId: sz.sizeId, offlineModel: '', offlineSpec: '' };
    allMatchDefault = false;
    const outSpec = ds === gs ? '' : (ds === '' && gs !== '' ? '-' : ds);
    const outModel = dm === gm ? (gm !== '' && isModelLessSpecText(ds) ? dm : '') : (dm === '' && gm !== '' ? '-' : dm);
    return { sizeId: sz.sizeId, offlineModel: outModel, offlineSpec: outSpec };
  });
  return { allMatchDefault, items };
}

/** Format WYSIWYG preview text matching formatLabelSizeText (both-blank falls back to online sizeName). */
export function formatEffectiveSizePreview(model: string, spec: string, fallbackSizeName: string): string {
  const m = model.trim();
  const s = spec.trim();
  return m && s && m !== s ? `${m}(${s})` : (m || s || fallbackSizeName);
}

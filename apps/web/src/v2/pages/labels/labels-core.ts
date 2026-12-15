import { hasAnyStaffRole, type RoleSubject } from '../../../../../../packages/domain/src/roles.ts';
import {
  formatLabelSizeText,
  type GarmentScope,
  type LabelKind,
  type LabelProductWorkspace,
  type LabelSizeDefaultGroup,
} from '../../../app/runtime/labels/api.ts';
import {
  lookupExcelStandardSize,
  lookupStandardPresetSize,
  STANDARD_SIZE_PRESETS,
  type StandardSizePresetId,
} from '../../../app/runtime/labels/size-reference.ts';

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
  readonly initialTemplateId: string;
  readonly initialSha256: string;
  readonly initialVersion: number;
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
  const visibleSizeIds = new Set((workspace?.sizes ?? []).map(sz => sz.sizeId));
  let missingBarcodeCount = 0;
  let skippedWithQtyCount = 0;

  for (const row of workspace?.rows ?? []) {
    for (const c of row.cells) {
      if (!visibleSizeIds.has(c.sizeId)) continue;
      if (labelKind === 'PRICE_TAG' && !c.mainBarcode) {
        missingBarcodeCount++;
        const raw = (qtyMap[c.skuId] ?? '').trim();
        if (/^[0-9]+$/.test(raw) && Number(raw) > 0) skippedWithQtyCount++;
        continue;
      }
      activeSkuSet.add(c.skuId);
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
  const sizeById = new Map(ws.sizes.map(s => [s.sizeId, s.sizeName]));
  for (const row of ws.rows) {
    for (const c of row.cells) {
      if (kind === 'PRICE_TAG' && !c.mainBarcode) continue;
      return {
        colorName: row.colorName,
        fitName: row.fitName,
        sizeName: sizeById.get(c.sizeId) ?? '',
        offlineModel: c.offlineModel,
        offlineSpec: c.offlineSpec,
        mainBarcode: c.mainBarcode,
      };
    }
  }
  const firstRow = ws.rows[0];
  const firstCell = firstRow?.cells[0];
  return {
    colorName: firstRow?.colorName ?? '标准色',
    fitName: firstRow?.fitName ?? '标准',
    sizeName: firstCell ? (sizeById.get(firstCell.sizeId) ?? '') : (ws.sizes[0]?.sizeName ?? ''),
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

export function formatOverridePreviewText(
  draftModel: string,
  draftSpec: string,
  cur: { readonly offlineModel: string; readonly offlineSpec: string; readonly overrideModel: string; readonly overrideSpec: string } | undefined,
  sizeName: string,
): string {
  const clearedModel = !draftModel.trim() && Boolean(cur?.overrideModel);
  const clearedSpec = !draftSpec.trim() && Boolean(cur?.overrideSpec);
  const effModel = draftModel.trim() || (clearedModel ? '' : (cur?.offlineModel || ''));
  const effSpec = draftSpec.trim() || (clearedSpec ? '' : (cur?.offlineSpec || ''));
  if (clearedModel || clearedSpec) {
    return `${effModel || '（沿用默认号型）'}${effSpec ? `(${effSpec})` : clearedSpec ? '（沿用默认规格）' : ''}`;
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

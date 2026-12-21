import type { ReplenishmentLineDto, ReplenishmentListFilter, ReplenishmentProductStockColorDto, ReplenishmentProductStockDto, ReplenishmentStoreOption } from '../../../../../../packages/application/src/replenishment-contracts.ts';
import { effectiveOperationalRole, type RoleSubject, type StaffRole } from '../../../../../../packages/domain/src/roles.ts';
import { buildReplenishmentMatrixGroups } from '../../../replenishment/print-a4.ts';
import type { UiSizeMatrixCellMeta, UiSizeMatrixRow, UiSizeMatrixSection, WarehouseOptions } from '../../ui/index.ts';
import { findMainWarehouseId, inferWarehouseCity, inferWarehouseInitials, inferWarehouseProvince } from '../../ui/warehouse-region.ts';

export function formatStockSummaryAttributes(stock: ReplenishmentProductStockDto): Record<string, string> {
  const attrs: Record<string, string> = {
    多立方总仓: stock.totalStock === null ? '—' : `${stock.totalStock} 件`,
    ...(stock.totalOtherStock !== undefined && stock.totalOtherStock !== null ? { '其他门店（含特卖）': `${stock.totalOtherStock} 件` } : {}),
  };
  for (const col of stock.colors.slice(0, 6)) {
    const fitPart = col.fitName && col.fitName !== '均码' && col.fitName !== '标准' ? `/${col.fitName}` : '';
    const key = `${col.colorName}${fitPart}`;
    const colSum = col.sizes.every(s => s.stock !== null)
      ? col.sizes.reduce((a, s) => a + BigInt(s.stock!), 0n).toString()
      : null;
    const nonZero = col.sizes.filter(s => s.stock !== null && BigInt(s.stock) > 0n);
    const detail = nonZero.length
      ? nonZero.slice(0, 5).map(s => `${s.sizeName}:${s.stock}`).join(' ') + (nonZero.length > 5 ? ' …' : '')
      : colSum === '0' ? '全码余0' : '—';
    attrs[key] = colSum !== null ? `余 ${colSum}（${detail}）` : detail;
  }
  return attrs;
}

export interface ReplenishRoleCapabilities { readonly operationalRole: StaffRole | null; readonly canAccess: boolean; readonly isSalesperson: boolean; readonly canManage: boolean; readonly missingSalesHall: boolean }
export function resolveReplenishCapabilities(principal: RoleSubject & { readonly hallId?: string | null }): ReplenishRoleCapabilities {
  const opRole = effectiveOperationalRole(principal);
  if (opRole === 'ADMIN' || opRole === 'WAREHOUSE') return { operationalRole: opRole, canAccess: true, isSalesperson: false, canManage: true, missingSalesHall: false };
  if (opRole === 'SALESPERSON') return { operationalRole: opRole, canAccess: true, isSalesperson: true, canManage: false, missingSalesHall: !principal.hallId };
  return { operationalRole: opRole, canAccess: false, isSalesperson: false, canManage: false, missingSalesHall: false };
}

import { buildOrderedStoreChoices } from './store-order.ts';
export { buildOrderedStoreChoices };

export function buildStoreWarehouseOptions(stores: readonly ReplenishmentStoreOption[], currentHallId: string | null): WarehouseOptions {
  const mapped = stores.map(s => ({ id: s.hallId, name: s.hallName }));
  const mainWarehouseId = findMainWarehouseId(mapped);
  return {
    employeeWarehouseId: currentHallId ?? '',
    ...(mainWarehouseId ? { mainWarehouseId } : {}),
    warehouses: stores.map(s => {
      const province = inferWarehouseProvince(s.hallName);
      const city = inferWarehouseCity(s.hallName);
      return {
        id: s.hallId,
        name: s.hallName,
        ...(province ? { province } : {}),
        city,
        initials: inferWarehouseInitials(s.hallName, city),
      };
    }),
  };
}

export function inferCourierLabel(no: string): string {
  const u = no.trim().toUpperCase();
  if (/^SF\d{10,}/.test(u)) return '顺丰速运';
  if (/^(?:ZT|75|76|78|79|73|54|37)\d{10,}/.test(u)) return '中通快递';
  if (/^(?:YT|YTO)\d{10,}/.test(u)) return '圆通速递';
  if (/^(?:YD|43|46|31)\d{11,}/.test(u)) return '韵达快递';
  if (/^(?:JD|JDV|JDVA)\d{10,}/.test(u)) return '京东物流';
  if (/^(?:77|66)\d{11,}/.test(u)) return '申通快递';
  if (/^(?:JT|JTS)\d{10,}/.test(u)) return '极兔速递';
  if (/^(?:1[012]|9[6789])\d{11,}/.test(u)) return 'EMS/邮政';
  if (/^DPK\d{10,}/.test(u)) return '德邦快递';
  return '快递包裹';
}

export function formatBufferCountdown(printReadyAt: string, nowMs: number) {
  const readyMs = Date.parse(printReadyAt);
  const remainingMs = Number.isFinite(readyMs) ? Math.max(0, readyMs - nowMs) : 0;
  if (remainingMs <= 0) return { active: false, remainingMs: 0, shortText: '', longText: '' };
  const totalSec = Math.ceil(remainingMs / 1000), mins = Math.floor(totalSec / 60), secs = totalSec % 60;
  return { active: true, remainingMs, shortText: mins > 0 ? `${mins}:${String(secs).padStart(2, '0')}` : `${secs}秒`, longText: mins > 0 ? (secs > 0 ? `${mins} 分 ${secs} 秒` : `${mins} 分钟`) : `${secs} 秒` };
}

export interface ReplenishEditorSize { readonly skuId: string; readonly sizeName: string; readonly stock: string | null; readonly otherStock?: string | null; readonly otherStoreCount?: number }
export interface ReplenishEditorRow { readonly productId: string; readonly productCode: string; readonly productName: string; readonly colorName: string; readonly fitName: string | null; readonly sizes: readonly ReplenishEditorSize[] }
export const DEFAULT_EMPTY_SIZES = ['160/XS', '165/S', '170/M', '175/L', '180/XL', '185/2XL', '190/3XL', '195/4XL', '200/5XL', '205/6XL'] as const;
const TOP_ORDER = [...DEFAULT_EMPTY_SIZES, 'XS', 'S', 'M', 'L', 'XL', '2XL', '3XL', '4XL', '5XL', '6XL', '无尺码'];
const sizeRank = (name: string) => { const idx = TOP_ORDER.indexOf(name); if (idx >= 0) return idx; const n = Number(name); return Number.isFinite(n) ? 100 + n : 1000; };
const sizeBucketKey = (sizes: readonly { readonly sizeName: string }[]): 'tops' | 'numeric' | 'other' => (sizes.length > 0 && sizes.every(s => /^\d{2}$/.test(s.sizeName)) ? 'numeric' : sizes.some(s => TOP_ORDER.includes(s.sizeName)) ? 'tops' : 'other');
export const editorRowIdentity = (r: ReplenishEditorRow) => `${r.productId}|${r.colorName}|${r.fitName ?? ''}|${r.sizes[0]?.skuId ?? ''}`;

export function groupEditorRows(rows: readonly ReplenishEditorRow[]) {
  const labels = { tops: '常规尺码', numeric: '数字尺码', other: '其他尺码' } as const;
  const buckets = new Map<'tops' | 'numeric' | 'other', { sizes: Set<string>; items: { row: ReplenishEditorRow; index: number }[] }>();
  rows.forEach((row, index) => {
    const key = sizeBucketKey(row.sizes);
    if (!buckets.has(key)) buckets.set(key, { sizes: new Set(), items: [] });
    const b = buckets.get(key)!; for (const s of row.sizes) b.sizes.add(s.sizeName); b.items.push({ row, index });
  });
  return (['tops', 'numeric', 'other'] as const).filter(k => buckets.has(k)).map(k => { const b = buckets.get(k)!; return { key: k, label: labels[k], sizeNames: [...b.sizes].sort((a, z) => sizeRank(a) - sizeRank(z) || a.localeCompare(z, 'zh-CN')), items: b.items }; });
}

export function mergeColorRow(baseRows: readonly ReplenishEditorRow[], baseQty: Readonly<Record<string, number>>, pr: ReplenishmentProductStockDto, col: ReplenishmentProductStockColorDto, addQty: Readonly<Record<string, number>>) {
  const nextRows = [...baseRows], nextQty: Record<string, number> = { ...baseQty };
  for (const [skuId, q] of Object.entries(addQty)) if (q > 0 && (nextQty[skuId] ?? 0) + q > 9999) return { rows: nextRows, qtyBySku: nextQty, overflow: true, staleSpec: false };
  const idx = nextRows.findIndex(r => r.productId === pr.productId && r.colorName === col.colorName && r.fitName === col.fitName);
  const fresh = col.sizes.map(s => ({ skuId: s.skuId, sizeName: s.sizeName, stock: s.stock, otherStock: s.otherStock ?? '0', otherStoreCount: s.otherStoreCount ?? 0 })), freshBySku = new Map(fresh.map(s => [s.skuId, s.sizeName]));
  for (const r of baseRows) for (const s of r.sizes) { const nsz = freshBySku.get(s.skuId); if (nsz !== undefined && (baseQty[s.skuId] ?? 0) > 0 && (r.productId !== pr.productId || r.colorName !== col.colorName || r.fitName !== col.fitName || s.sizeName !== nsz)) return { rows: nextRows, qtyBySku: nextQty, overflow: false, staleSpec: true }; }
  let targetIdx = idx;
  if (idx >= 0) {
    const merged: ReplenishEditorSize[] = [...fresh]; for (const ps of nextRows[idx]!.sizes) if (!merged.some(s => s.skuId === ps.skuId)) merged.push(ps);
    nextRows[idx] = { productId: pr.productId, productCode: pr.productCode, productName: pr.productName, colorName: col.colorName, fitName: col.fitName, sizes: merged };
  } else { targetIdx = nextRows.length; nextRows.push({ productId: pr.productId, productCode: pr.productCode, productName: pr.productName, colorName: col.colorName, fitName: col.fitName, sizes: fresh }); }
  const owned = new Set(nextRows[targetIdx]!.sizes.map(s => s.skuId));
  const deduped = nextRows.map((r, i) => (i === targetIdx ? r : { ...r, sizes: r.sizes.filter(s => !owned.has(s.skuId)) })).filter(r => r.sizes.length > 0);
  for (const [skuId, q] of Object.entries(addQty)) if (q > 0) nextQty[skuId] = (nextQty[skuId] ?? 0) + q;
  return { rows: deduped, qtyBySku: nextQty, overflow: false, staleSpec: false };
}

export function countOverStockSizes(rows: readonly ReplenishEditorRow[], qtyBySku: Readonly<Record<string, number>>): number {
  let c = 0; for (const r of rows) for (const s of r.sizes) { const q = qtyBySku[s.skuId] ?? 0; if (q > 0 && s.stock !== null && BigInt(q) > BigInt(s.stock)) c++; } return c;
}

export function summarizeEditorStockStatus(rows: readonly ReplenishEditorRow[], qtyBySku: Readonly<Record<string, number>>) {
  let transferCount = 0, overCount = 0;
  const transferTips: string[] = [];
  for (const r of rows) {
    for (const s of r.sizes) {
      const q = qtyBySku[s.skuId] ?? 0;
      if (q <= 0 || s.stock === null) continue;
      const wh = BigInt(s.stock), whAvail = wh > 0n ? wh : 0n, other = BigInt(s.otherStock ?? '0'), qBig = BigInt(q);
      if (qBig > whAvail + other) {
        overCount++;
      } else if (qBig > whAvail) {
        transferCount++;
        const storeCnt = s.otherStoreCount ?? 0;
        transferTips.push(`${r.productCode} ${s.sizeName}（外厅 ${other.toString()} 件${storeCnt > 0 ? `·${storeCnt} 家店` : ''}）`);
      }
    }
  }
  return { transferCount, overCount, transferTips };
}

export function buildEditorMatrixSections(rows: readonly ReplenishEditorRow[], qtyBySku: Readonly<Record<string, number>>) {
  const grouped = groupEditorRows(rows), rowByKey = new Map<string, { readonly row: ReplenishEditorRow; readonly index: number }>(), primarySkuByRowAndSize = new Map<string, Map<string, string>>(), skuIdsByRowAndSize = new Map<string, Map<string, readonly string[]>>();
  const sections: UiSizeMatrixSection[] = grouped.map(sec => ({
    sizeGroupId: sec.key, sizeGroupName: sec.label, sizes: sec.sizeNames.map(name => ({ id: name, name })),
    rows: sec.items.map(({ row, index }) => {
      const key = editorRowIdentity(row), skuMap = new Map<string, string>(), skuListMap = new Map<string, readonly string[]>(), quantities: Record<string, string> = {}, sizeMeta: Record<string, UiSizeMatrixCellMeta> = {}, availableSizeIds: string[] = [];
      rowByKey.set(key, { row, index });
      for (const szName of sec.sizeNames) {
        const matched = row.sizes.filter(s => s.sizeName === szName); if (!matched.length) continue;
        availableSizeIds.push(szName); skuMap.set(szName, matched[0]!.skuId); skuListMap.set(szName, matched.map(s => s.skuId));
        const sumQty = matched.reduce((a, s) => a + (qtyBySku[s.skuId] ?? 0), 0);
        quantities[szName] = sumQty > 0 ? String(sumQty) : '';
        const totStock = matched.every(s => s.stock !== null) ? matched.reduce((a, s) => a + BigInt(s.stock!), 0n) : null;
        const whAvail = totStock !== null && totStock > 0n ? totStock : 0n;
        const otherStock = matched.reduce((a, s) => a + BigInt(s.otherStock ?? '0'), 0n);
        const qBig = BigInt(sumQty);
        const transfer = sumQty > 0 && totStock !== null && qBig > whAvail && qBig <= whAvail + otherStock;
        const danger = sumQty > 0 && totStock !== null && qBig > whAvail + otherStock;
        const onlyOther = totStock !== null && totStock <= 0n && otherStock > 0n;
        sizeMeta[szName] = {
          hint: totStock === null ? '余—' : totStock > 0n ? `余${totStock}` : otherStock > 0n ? `外厅${otherStock}` : '余0',
          hintTone: danger ? 'danger' : (transfer || onlyOther) ? 'transfer' : 'default',
          ...(transfer ? { cellTone: 'transfer' as const } : danger ? { cellTone: 'danger' as const } : {}),
          warning: danger,
        };
      }
      primarySkuByRowAndSize.set(key, skuMap); skuIdsByRowAndSize.set(key, skuListMap);
      return { key, productId: row.productId, productCode: row.productCode, productName: row.productName, color: row.colorName, fit: row.fitName || '默认', quantities, sizeMeta, availableSizeIds };
    }),
  }));
  return { sections, rowByKey, primarySkuByRowAndSize, skuIdsByRowAndSize };
}

export interface ReplenishDetailTransferRef {
  readonly key: string;
  readonly productCode: string;
  readonly productName: string;
  readonly colorLabel: string;
  readonly sizeName: string;
  readonly quantity: number;
  readonly sourceStock: string;
  readonly otherStock: string;
  readonly otherStoreCount: number;
  readonly insufficient: boolean;
  readonly otherStores: readonly { readonly warehouseName: string; readonly shortName: string; readonly quantity: string }[];
}

export function collectDetailTransferRefs(lines: readonly ReplenishmentLineDto[]): readonly ReplenishDetailTransferRef[] {
  const out: ReplenishDetailTransferRef[] = [];
  for (const l of lines) {
    if (l.sourceStock === undefined || l.sourceStock === null) continue;
    const wh = BigInt(l.sourceStock), whAvail = wh > 0n ? wh : 0n, q = BigInt(l.quantity);
    if (q <= whAvail) continue;
    const other = BigInt(l.otherStock ?? '0');
    const fitPart = l.fitName && l.fitName !== '标准' && l.fitName !== '均码' ? `/${l.fitName}` : '';
    out.push({
      key: l.id,
      productCode: l.productCode,
      productName: l.productName,
      colorLabel: `${l.colorName}${fitPart}`,
      sizeName: l.sizeName,
      quantity: l.quantity,
      sourceStock: wh.toString(),
      otherStock: other.toString(),
      otherStoreCount: l.otherStoreCount ?? 0,
      insufficient: q > whAvail + other,
      otherStores: (l.otherStores ?? []).map(st => ({
        warehouseName: st.warehouseName,
        shortName: st.warehouseName.replace(/仓库$/, ''),
        quantity: st.quantity,
      })),
    });
  }
  return out;
}

export function buildDetailMatrixSections(lines: readonly ReplenishmentLineDto[], showTransferHints = false): readonly UiSizeMatrixSection[] {
  const groupSizesByProd = new Map<string, readonly string[]>();
  const linesByRowSize = new Map<string, ReplenishmentLineDto[]>();
  for (const l of lines) {
    if (l.sizeGroupSizes?.length && !groupSizesByProd.has(l.productId)) {
      groupSizesByProd.set(l.productId, l.sizeGroupSizes);
    }
    const rk = `${l.productId}|${l.colorName}|${l.fitName ?? ''}|${l.sizeName}`;
    const arr = linesByRowSize.get(rk) ?? (linesByRowSize.set(rk, []), linesByRowSize.get(rk)!);
    arr.push(l);
  }
  return buildReplenishmentMatrixGroups(lines).map(g => {
    const orderedSizes: string[] = [];
    const seen = new Set<string>();
    const addSize = (sz: string) => { if (sz && !seen.has(sz)) { seen.add(sz); orderedSizes.push(sz); } };
    for (const r of g.rows) {
      for (const sz of groupSizesByProd.get(r.productId) ?? []) addSize(sz);
    }
    for (const sz of g.sizes) addSize(sz);
    const fullSizes = orderedSizes.length ? orderedSizes : [...g.sizes];
    return {
      sizeGroupId: g.groupKey, sizeGroupName: g.label, sizes: fullSizes.map(sz => ({ id: sz, name: sz })),
      rows: g.rows.map((r): UiSizeMatrixRow => {
        const quantities: Record<string, string> = {}, quantityDisplay: Record<string, string> = {}, sizeMeta: Record<string, UiSizeMatrixCellMeta> = {};
        for (const sz of fullSizes) {
          const q = r.qtyBySize[sz] ?? 0;
          quantities[sz] = q > 0 ? String(q) : '';
          if (r.qtyDisplayBySize[sz]) quantityDisplay[sz] = r.qtyDisplayBySize[sz]!;
          if (showTransferHints && q > 0) {
            const matched = linesByRowSize.get(`${r.productId}|${r.colorName}|${r.fitName ?? ''}|${sz}`) ?? [];
            const knownWh = matched.length > 0 && matched.every(m => m.sourceStock !== undefined && m.sourceStock !== null);
            if (knownWh) {
              const whSum = matched.reduce((a, m) => a + BigInt(m.sourceStock!), 0n);
              const whAvail = whSum > 0n ? whSum : 0n;
              if (BigInt(q) > whAvail) {
                const otherSum = matched.reduce((a, m) => a + BigInt(m.otherStock ?? '0'), 0n);
                const isDanger = BigInt(q) > whAvail + otherSum;
                sizeMeta[sz] = {
                  hint: otherSum > 0n ? `总${whSum}·外${otherSum}` : `总${whSum}·缺货`,
                  cellTone: isDanger ? 'danger' : 'transfer',
                  hintTone: isDanger ? 'danger' : 'transfer',
                };
              }
            }
          }
        }
        return { key: `${g.groupKey}|${r.productId}|${r.colorName}|${r.fitName ?? ''}`, productId: r.productId, productCode: r.productCode, productName: r.productName, color: r.colorName, fit: r.fitName || '—', quantities, quantityDisplay, ...(Object.keys(sizeMeta).length ? { sizeMeta } : {}) };
      }),
    };
  });
}

export interface RetryWithdrawItem { readonly id: string; readonly number: string }
const erpRetryPrefix = (aid: string) => `naijue.replenish.erp.retry.${aid}.`;
export function readErpRetryWithdraws(aid: string): RetryWithdrawItem[] {
  const out: RetryWithdrawItem[] = [], pre = erpRetryPrefix(aid);
  try { for (let i = 0; i < window.localStorage.length; i++) { const k = window.localStorage.key(i); if (!k || !k.startsWith(pre)) continue; const raw = JSON.parse(window.localStorage.getItem(k) ?? 'null'); if (raw && typeof raw.id === 'string' && typeof raw.number === 'string') out.push({ id: raw.id, number: raw.number }); } } catch {}
  return out;
}
export const addErpRetryWithdraw = (aid: string, item: RetryWithdrawItem) => { try { window.localStorage.setItem(`${erpRetryPrefix(aid)}${item.id}`, JSON.stringify(item)); } catch {} return readErpRetryWithdraws(aid); };
export const removeErpRetryWithdraw = (aid: string, id: string) => { try { window.localStorage.removeItem(`${erpRetryPrefix(aid)}${id}`); } catch {} return readErpRetryWithdraws(aid); };

export interface PendingErpCreate { readonly key: string; readonly hallId: string; readonly authorName: string; readonly note: string; readonly rows: ReplenishEditorRow[]; readonly qtyBySku: Record<string, number> }
const erpPendingCreatePrefix = (aid: string) => `naijue.replenish.erp.pendingCreate.${aid}.`;
export function loadErpPendingCreate(aid: string): PendingErpCreate | null {
  try {
    const pre = erpPendingCreatePrefix(aid);
    for (let i = 0; i < window.localStorage.length; i++) {
      const k = window.localStorage.key(i); if (!k || !k.startsWith(pre)) continue;
      const p = JSON.parse(window.localStorage.getItem(k) ?? 'null') as Partial<PendingErpCreate> | null;
      if (p && typeof p.key === 'string' && p.key && typeof p.hallId === 'string' && typeof p.authorName === 'string' && typeof p.note === 'string' && Array.isArray(p.rows) && p.qtyBySku && typeof p.qtyBySku === 'object') return { key: p.key, hallId: p.hallId, authorName: p.authorName, note: p.note, rows: p.rows as ReplenishEditorRow[], qtyBySku: p.qtyBySku as Record<string, number> };
    }
  } catch {}
  return null;
}
export const saveErpPendingCreate = (aid: string, v: PendingErpCreate) => { try { window.localStorage.setItem(`${erpPendingCreatePrefix(aid)}${v.key}`, JSON.stringify(v)); } catch {} };
export const removeErpPendingCreate = (aid: string, key: string) => { try { window.localStorage.removeItem(`${erpPendingCreatePrefix(aid)}${key}`); } catch {} };

export {
  loadMobilePendingCreate,
  mobilePendingTokenScope,
  removeMobilePendingCreate,
  saveMobilePendingCreate,
  shouldClearMobilePendingSubmit,
  type MobileCartItem,
  type PendingMobileCreate,
} from './store-order.ts';

export interface ReplenishListViewMemory {
  readonly draft: ReplenishmentListFilter;
  readonly applied: ReplenishmentListFilter;
  readonly productLabel?: string;
  readonly page: number;
  readonly pageSize: 20 | 50 | 100 | 200;
  readonly more: boolean;
}
const listViewMemoryByAccount = new Map<string, ReplenishListViewMemory>();
export const emptyReplenishFilter = (): ReplenishmentListFilter => ({ startDate: null, endDate: null, status: 'ALL', hallId: null, productId: null, keyword: '' });
export function loadReplenishListViewMemory(accountId: string): ReplenishListViewMemory {
  const saved = listViewMemoryByAccount.get(accountId);
  if (saved) return { draft: { ...saved.draft }, applied: { ...saved.applied }, ...(saved.productLabel ? { productLabel: saved.productLabel } : {}), page: saved.page, pageSize: saved.pageSize, more: saved.more };
  const empty = emptyReplenishFilter();
  return { draft: { ...empty }, applied: { ...empty }, page: 1, pageSize: 20, more: false };
}
export function saveReplenishListViewMemory(accountId: string, state: ReplenishListViewMemory): void {
  listViewMemoryByAccount.set(accountId, { draft: { ...state.draft }, applied: { ...state.applied }, ...(state.productLabel ? { productLabel: state.productLabel } : {}), page: state.page, pageSize: state.pageSize, more: state.more });
}

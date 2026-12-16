import type { DispatchReplenishmentHintDto } from '../../../../../../packages/application/src/dispatch-reference-contracts.ts';
import type { ReplenishmentLineDto, ReplenishmentListFilter, ReplenishmentProductStockColorDto, ReplenishmentProductStockDto, ReplenishmentStoreOption } from '../../../../../../packages/application/src/replenishment-contracts.ts';
import { effectiveOperationalRole, type RoleSubject, type StaffRole } from '../../../../../../packages/domain/src/roles.ts';
import type { AuthenticationPrincipal } from '../../../authentication/contracts.ts';
import { createCurrentFormHttpReader } from '../../../current-form/http-reader.ts';
import type { ReadScope } from '../../../loading/read-scope.ts';
import { buildReplenishmentMatrixGroups } from '../../../replenishment/print-a4.ts';
import { ReplenishmentHttpError } from '../../../replenishment/http-client.ts';
import { createStaffSettingsHttpReader } from '../../../staff-settings/http-client.ts';
import { HttpQueryError, type HttpQueryOptions } from '../../../transport/http-query.ts';
import type { UiSelectChoice, UiSizeMatrixCellMeta, UiSizeMatrixRow, UiSizeMatrixSection, WarehouseOptions } from '../../ui/index.ts';
import { findMainWarehouseId, inferWarehouseCity, inferWarehouseInitials, inferWarehouseProvince } from '../../ui/warehouse-region.ts';

export interface ReplenishStaffOption {
  readonly id: string;
  readonly name: string;
  readonly hallId: string | null;
  readonly hallName: string | null;
}

export function todayBusinessDate(): string {
  const now = new Date();
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
}

export async function readReplenishStaffOptions(
  http: HttpQueryOptions,
  scope: ReadScope,
  principal: AuthenticationPrincipal,
  signal: AbortSignal,
): Promise<readonly ReplenishStaffOption[]> {
  if (signal.aborted) throw new HttpQueryError('aborted', 'QUERY_ABORTED');
  const op = effectiveOperationalRole(principal);
  if (!scope.active || !(op === 'ADMIN' || op === 'WAREHOUSE' || op === 'SALESPERSON')) {
    throw new HttpQueryError('forbidden', 'FORBIDDEN');
  }
  const collected: ReplenishStaffOption[] = [];
  const staffReader = createStaffSettingsHttpReader(http);
  const currentReader = createCurrentFormHttpReader(http);
  for (let page = 1; page <= 20; page++) {
    if (op === 'ADMIN') {
      const res = await staffReader.readList({
        parameters: { search: '', page, pageSize: 20, employmentStatus: '在职', role: '', hallId: null, loginStatus: '' },
        signal,
        identity: scope.identity,
        routeInstanceId: scope.routeInstanceId,
        entityId: null,
      });
      if (signal.aborted) return [];
      for (const item of res.items) {
        collected.push({ id: item.id, name: item.name, hallId: item.hall?.id ?? null, hallName: item.hall?.name ?? null });
      }
      if (page * 20 >= res.total || res.items.length === 0) break;
    } else {
      const res = await currentReader.readSalesReferences({ kind: 'salesperson', hallId: null, search: '', page, pageSize: 20 }, signal);
      if (signal.aborted) return [];
      const total = Number(res.exactTotal);
      for (const item of res.items) {
        collected.push({ id: item.id, name: item.name, hallId: item.hallId ?? null, hallName: item.hallName ?? null });
      }
      if (!Number.isSafeInteger(total) || page * 20 >= total || res.items.length === 0) break;
    }
  }
  return collected;
}

export function formatStockSummaryAttributes(stock: ReplenishmentProductStockDto): Record<string, string> {
  const attrs: Record<string, string> = {
    多立方总仓: stock.totalStock === null ? '—' : `${stock.totalStock} 件`,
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

export function buildOrderedStoreChoices(stores: readonly ReplenishmentStoreOption[], currentHallId: string | null): UiSelectChoice[] {
  const list = stores.map(store => {
    const province = inferWarehouseProvince(store.hallName), city = inferWarehouseCity(store.hallName), isZj = province === '浙江' || (!province && city === '杭州');
    return { store, isMine: Boolean(currentHallId && store.hallId === currentHallId), provinceRank: isZj ? 0 : province ? 1 : 2, province: isZj ? '浙江' : province, isHz: city === '杭州', isMain: store.hallName.includes('多立方'), city, initials: inferWarehouseInitials(store.hallName, city) };
  });
  list.sort((a, b) => Number(b.isMine) - Number(a.isMine) || a.provinceRank - b.provinceRank || a.province.localeCompare(b.province, 'zh-CN') || Number(b.isHz) - Number(a.isHz) || Number(b.isMain) - Number(a.isMain) || a.city.localeCompare(b.city, 'zh-CN') || a.store.hallName.localeCompare(b.store.hallName, 'zh-CN'));
  return list.map(i => ({ value: i.store.hallId, label: i.store.hallName, ...(i.city ? { meta: i.city } : {}), ...(i.isMine ? { badge: '我的营业厅' } : {}), search: `${i.store.hallName} ${i.province} ${i.city} ${i.initials}${i.isMine ? ' 我的营业厅 本厅' : ''}` }));
}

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
  if (/^(?:ZT|75|78|73|54|37)\d{10,}/.test(u)) return '中通快递';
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

export interface ClassifiedDispatchHint { readonly kind: 'press' | 'out' | 'normal'; readonly badge: string; readonly text: string }
export function classifyDispatchHint(h: DispatchReplenishmentHintDto): ClassifiedDispatchHint {
  const isPress = h.storeStock !== null && h.storeStock >= 10 && h.storeSold === 0 && (h.daysSinceShip === null || h.daysSinceShip >= 30);
  const isOut = h.storeStock === 0 && !h.storeHasPosSku && h.storeSold > 0;
  const priceText = h.storeAvgPrice !== null ? ` · 均价 ¥${h.storeAvgPriceText ?? (Number.isInteger(h.storeAvgPrice) ? h.storeAvgPrice : h.storeAvgPrice.toFixed(1))}` : '';
  const stockText = h.storeStock === null ? '现存未知' : `现存 ${h.storeStockText ?? h.storeStock} 件`;
  if (isPress) return { kind: 'press', badge: '压货预警', text: `本店现压 ${h.storeStockText ?? h.storeStock} 件${h.daysSinceShip !== null ? `（${h.daysSinceShip}天前铺货）` : ''} · 近90天卖 0 件` };
  if (isOut) return { kind: 'out', badge: '热销断货', text: `近90天卖 ${h.storeSoldText ?? h.storeSold} 件${priceText} · 本店现存 0 件` };
  return { kind: 'normal', badge: '近90天', text: `卖 ${h.storeSoldText ?? h.storeSold} 件${priceText} · ${stockText}` };
}

export interface ReplenishEditorSize { readonly skuId: string; readonly sizeName: string; readonly stock: string | null }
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
  const fresh = col.sizes.map(s => ({ skuId: s.skuId, sizeName: s.sizeName, stock: s.stock })), freshBySku = new Map(fresh.map(s => [s.skuId, s.sizeName]));
  for (const r of baseRows) for (const s of r.sizes) { const nsz = freshBySku.get(s.skuId); if (nsz !== undefined && (baseQty[s.skuId] ?? 0) > 0 && (r.productId !== pr.productId || r.colorName !== col.colorName || r.fitName !== col.fitName || s.sizeName !== nsz)) return { rows: nextRows, qtyBySku: nextQty, overflow: false, staleSpec: true }; }
  let targetIdx = idx;
  if (idx >= 0) {
    const merged = [...fresh]; for (const ps of nextRows[idx]!.sizes) if (!merged.some(s => s.skuId === ps.skuId)) merged.push(ps);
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
        sizeMeta[szName] = { hint: `余${totStock === null ? '—' : totStock.toString()}`, warning: totStock !== null && sumQty > 0 && BigInt(sumQty) > totStock };
      }
      primarySkuByRowAndSize.set(key, skuMap); skuIdsByRowAndSize.set(key, skuListMap);
      return { key, productId: row.productId, productCode: row.productCode, productName: row.productName, color: row.colorName, fit: row.fitName || '默认', quantities, sizeMeta, availableSizeIds };
    }),
  }));
  return { sections, rowByKey, primarySkuByRowAndSize, skuIdsByRowAndSize };
}

export function buildDetailMatrixSections(lines: readonly ReplenishmentLineDto[]): readonly UiSizeMatrixSection[] {
  const groupSizesByProd = new Map<string, readonly string[]>();
  for (const l of lines) {
    if (l.sizeGroupSizes?.length && !groupSizesByProd.has(l.productId)) {
      groupSizesByProd.set(l.productId, l.sizeGroupSizes);
    }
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
        const quantities: Record<string, string> = {}, quantityDisplay: Record<string, string> = {};
        for (const sz of fullSizes) { const q = r.qtyBySize[sz] ?? 0; quantities[sz] = q > 0 ? String(q) : ''; if (r.qtyDisplayBySize[sz]) quantityDisplay[sz] = r.qtyDisplayBySize[sz]!; }
        return { key: `${g.groupKey}|${r.productId}|${r.colorName}|${r.fitName ?? ''}`, productId: r.productId, productCode: r.productCode, productName: r.productName, color: r.colorName, fit: r.fitName || '—', quantities, quantityDisplay };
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

export interface PendingErpCreate { readonly key: string; readonly hallId: string; readonly businessDate?: string; readonly authorName: string; readonly note: string; readonly rows: ReplenishEditorRow[]; readonly qtyBySku: Record<string, number> }
const erpPendingCreatePrefix = (aid: string) => `naijue.replenish.erp.pendingCreate.${aid}.`;
export function loadErpPendingCreate(aid: string): PendingErpCreate | null {
  try {
    const pre = erpPendingCreatePrefix(aid);
    for (let i = 0; i < window.localStorage.length; i++) {
      const k = window.localStorage.key(i); if (!k || !k.startsWith(pre)) continue;
      const p = JSON.parse(window.localStorage.getItem(k) ?? 'null') as Partial<PendingErpCreate> | null;
      if (p && typeof p.key === 'string' && p.key && typeof p.hallId === 'string' && typeof p.authorName === 'string' && typeof p.note === 'string' && Array.isArray(p.rows) && p.qtyBySku && typeof p.qtyBySku === 'object') return { key: p.key, hallId: p.hallId, ...(typeof p.businessDate === 'string' && p.businessDate ? { businessDate: p.businessDate } : {}), authorName: p.authorName, note: p.note, rows: p.rows as ReplenishEditorRow[], qtyBySku: p.qtyBySku as Record<string, number> };
    }
  } catch {}
  return null;
}
export const saveErpPendingCreate = (aid: string, v: PendingErpCreate) => { try { window.localStorage.setItem(`${erpPendingCreatePrefix(aid)}${v.key}`, JSON.stringify(v)); } catch {} };
export const removeErpPendingCreate = (aid: string, key: string) => { try { window.localStorage.removeItem(`${erpPendingCreatePrefix(aid)}${key}`); } catch {} };

export interface MobileCartItem { readonly skuId: string; readonly productCode: string; readonly productName: string; readonly colorName: string; readonly sizeName: string; readonly quantity: number; readonly stockRef: string | null }
export interface PendingMobileCreate { key: string; hallId: string; authorName: string; note: string; cart: Record<string, MobileCartItem> }
const LS_MOBILE_PENDING_CREATE_PREFIX = 'naijue.replenish.public.pendingCreate.';

export function mobilePendingTokenScope(token: string | undefined): string {
  const raw = (token ?? '').trim();
  if (!raw) return 'default';
  let h1 = 0x811c9dc5;
  let h2 = 0x9e3779b9;
  for (let i = 0; i < raw.length; i++) {
    const ch = raw.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 0x01000193) >>> 0;
    h2 = Math.imul(h2 ^ (ch + i), 0x85ebca6b) >>> 0;
  }
  return `${h1.toString(36)}-${h2.toString(36)}`;
}

const mobilePendingCreatePrefixFor = (tokenScope: string) => `${LS_MOBILE_PENDING_CREATE_PREFIX}${tokenScope}.`;

export function loadMobilePendingCreate(tokenScope: string): PendingMobileCreate | null {
  const prefix = mobilePendingCreatePrefixFor(tokenScope);
  try {
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      if (!k || !k.startsWith(prefix)) continue;
      const p = JSON.parse(localStorage.getItem(k) ?? 'null') as Partial<PendingMobileCreate> | null;
      if (p && typeof p.key === 'string' && p.key && typeof p.hallId === 'string' && typeof p.authorName === 'string' && typeof p.note === 'string' && p.cart && typeof p.cart === 'object') {
        return { key: p.key, hallId: p.hallId, authorName: p.authorName, note: p.note, cart: p.cart as Record<string, MobileCartItem> };
      }
    }
  } catch {}
  return null;
}

export function saveMobilePendingCreate(tokenScope: string, v: PendingMobileCreate): void {
  try { localStorage.setItem(`${mobilePendingCreatePrefixFor(tokenScope)}${v.key}`, JSON.stringify(v)); } catch {}
}

export function removeMobilePendingCreate(tokenScope: string, key: string): void {
  try { localStorage.removeItem(`${mobilePendingCreatePrefixFor(tokenScope)}${key}`); } catch {}
}

export function shouldClearMobilePendingSubmit(err: unknown): boolean {
  if (!(err instanceof ReplenishmentHttpError)) return false;
  if (err.status === 401) return true;
  if (err.status === 409 && (err.code === 'ORDER_DELETED' || err.code === 'ORDER_WITHDRAWN' || err.code === 'REQUEST_KEY_CONFLICT')) {
    return true;
  }
  return err.status >= 400 && err.status < 500 && err.status !== 408 && err.status !== 429;
}

export interface PendingTransferDraftReq { readonly ownerAccountId: string; readonly sig: string; readonly key: string; readonly lines: readonly { readonly skuId: string; readonly quantity: number }[] }
export const transferReqStorageKey = (aid: string, oid: string) => `naijue.replenish.transfer.req.${aid}.${oid}`;
export const canonicalLineSig = (lines: readonly { readonly skuId: string; readonly quantity: number | string }[]) => [...lines].map(l => `${l.skuId.trim().toLowerCase()}:${Number(l.quantity)}`).sort().join(',');
export function loadTransferReqKey(aid: string, oid: string): PendingTransferDraftReq | null {
  try {
    const p = JSON.parse(window.localStorage.getItem(transferReqStorageKey(aid, oid)) ?? 'null') as Partial<PendingTransferDraftReq> | null;
    const ok = p && Array.isArray(p.lines) && p.lines.every(l => l && typeof l.skuId === 'string' && typeof l.quantity === 'number' && l.quantity > 0);
    return ok && p.ownerAccountId === aid && typeof p.sig === 'string' && typeof p.key === 'string' && p.key ? { ownerAccountId: p.ownerAccountId, sig: p.sig, key: p.key, lines: p.lines as { skuId: string; quantity: number }[] } : null;
  } catch { return null; }
}
export const saveTransferReqKey = (aid: string, oid: string, val: PendingTransferDraftReq | null) => { try { const k = transferReqStorageKey(aid, oid); if (val) window.localStorage.setItem(k, JSON.stringify(val)); else window.localStorage.removeItem(k); } catch {} };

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

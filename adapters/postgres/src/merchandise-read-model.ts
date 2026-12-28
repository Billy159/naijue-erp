import { DispatchReferenceError } from "../../../packages/application/src/dispatch-reference-contracts.ts";
import {
  categoryGroups, type AnalysisListFilter, type AnalysisMeta, type AnalysisProduct, type AnalysisQuery, type AnalysisSpec,
  type CategoryGroup, type Hall, type Option, type ProductBase,
} from "../../../packages/application/src/merchandise-analysis-contracts.ts";
import {
  amount, analysisContext, assessCapacity, indexAnalysisList, computeCategoryBenchmarks, decorateItemWithBenchmark,
  moneyCents, resolveCategoryGroup, resolveHallCity, safeSales, sumStock,
} from "../../../packages/application/src/merchandise-analysis-engine.ts";
import {
  colorFitKey, emptyHallFacts, projectProduct, type HallFacts, type ProductFacts,
} from "../../../packages/application/src/merchandise-analysis-projection.ts";
import type { PgQuery } from "./pg-transactions.ts";

type Source = { readonly warehouseId: string | null; readonly warehouseName: string; readonly hallId: string | null };
type Row = Record<string, unknown>;
const MAX_SAFE = BigInt(Number.MAX_SAFE_INTEGER);

function toSafeInt(v: bigint | null): number | null {
  return v !== null && v >= -MAX_SAFE && v <= MAX_SAFE ? Number(v) : null;
}
function parseBigInt(v: unknown): bigint {
  if (v == null) return 0n;
  if (typeof v === "bigint") return v;
  if (typeof v === "number" && Number.isSafeInteger(v)) return BigInt(v);
  const s = String(v);
  if (/^-?\d+(?:\.0+)?$/.test(s)) return BigInt(s.split(".")[0]!);
  throw new DispatchReferenceError("INVALID_SALES_VALUE", "销售数据无法精确读取", 422);
}
function addDaysIso(iso: string, delta: number): string {
  return new Date(Date.parse(iso) + delta * 86_400_000).toISOString().slice(0, 10);
}
function resolveSeasons(raw: readonly string[], options: readonly Option[]): Set<string> {
  const out = new Set<string>();
  for (const value of raw) {
    const opt = options.find(s => s.id === value.toLowerCase() || s.name === value);
    if (!opt) throw new DispatchReferenceError("INVALID_SEASON", "季节不在系统字典内");
    out.add(opt.id);
  }
  return out;
}

interface WhNode { readonly id: string; readonly admitted: boolean }
interface HallTopology {
  readonly hall: Hall; readonly regWhs: readonly WhNode[]; readonly outWhs: readonly WhNode[];
  readonly regAllAdmitted: boolean;
}
interface Topology {
  readonly src: Source; readonly srcWh: WhNode | null; readonly activeWhIds: readonly string[];
  readonly halls: readonly Hall[]; readonly hallTopos: readonly HallTopology[];
  readonly defaultZeroRegHalls: readonly string[]; readonly nonZeroAdmittedRegHalls: readonly HallTopology[];
  readonly outletHalls: readonly HallTopology[]; readonly seasons: readonly Option[];
  readonly catMeta: ReadonlyMap<string, { readonly name: string; readonly group: CategoryGroup }>;
  readonly sizeColsByGroup: ReadonlyMap<string, readonly { readonly sizeId: string; readonly sizeName: string; readonly displayOrder: number }[]>;
}
interface CachedSku {
  readonly spec: AnalysisSpec; readonly colorName: string; readonly fitName: string; readonly enabled: boolean;
  readonly admitted: boolean; readonly inStockScope: boolean; readonly hasOutletScope: boolean;
  readonly whQty: number | null; readonly regOverrides: ReadonlyMap<string, number | null>;
  readonly outStock: ReadonlyMap<string, number | null>; readonly negHalls: ReadonlySet<string>;
}
interface DailySale {
  readonly d: string; readonly hallId: string; readonly skuId: string; readonly sold: bigint | null;
  readonly rng: bigint | null; readonly outSold: bigint; readonly retSold: bigint; readonly retCents: bigint;
  readonly revCents: bigint; readonly bfCents: bigint | null; readonly fbQty: bigint; readonly nf: boolean;
}
interface CachedProduct {
  readonly base: ProductBase; readonly codeLower: string; readonly nameLower: string;
  readonly seasonSet: ReadonlySet<string>; readonly costCents: bigint | null;
  readonly fallbackCostCents: bigint | null; readonly skus: readonly CachedSku[];
  readonly shelfConfirmedHalls: ReadonlySet<string>; readonly shelfUncertainHalls: ReadonlySet<string>;
  readonly arrivals: ReadonlyMap<string, { readonly first: string | null; readonly last: string | null; readonly everSold: boolean }>;
  readonly dailySales: readonly DailySale[];
}
interface WindowCacheEntry {
  readonly listEntryByProduct: Map<string, ReturnType<typeof projectProduct>["listEntry"]>;
}
function productIndex(products: Map<string, CachedProduct>) {
  const groups = new Map<string, CachedProduct[]>();
  function add(key: string, cp: CachedProduct) {
    const group = groups.get(key);
    if (group) group.push(cp); else groups.set(key, [cp]);
  }
  for (const cp of products.values()) {
    add(cp.base.catGroup, cp);
    if (cp.base.catGroup === "other") continue;
    add("all", cp);
    for (const sid of cp.seasonSet) add("season:" + sid, cp);
  }
  return groups;
}
interface ModelSnapshot {
  readonly index: ReturnType<typeof productIndex>; readonly lists: Map<string, ReturnType<typeof indexAnalysisList>>;
  readonly srcKey: string;
  snap: string;
  xminFloor: bigint;
  xmaxCeil: bigint;
  xipSet: ReadonlySet<string>;
  readonly topology: Topology; readonly products: Map<string, CachedProduct>; readonly touchXids: Map<string, string>;
  readonly windowCache: Map<string, WindowCacheEntry>;
}

function parseXip(snap: string): Set<string> {
  const part = snap.split(":")[2] ?? "";
  return new Set(part ? part.split(",").filter(Boolean) : []);
}
function hallFacts(p: ProductFacts, id: string): HallFacts {
  let h = p.halls.get(id);
  if (!h) { h = emptyHallFacts(); p.halls.set(id, h); }
  return h;
}

function buildProductFacts(
  cp: CachedProduct, topo: Topology, startDate: string, endDate: string, lyStart: string, lyEnd: string, today: string,
  labels?: { colors: Map<string, string>; fits: Map<string, string> },
): ProductFacts {
  const facts: ProductFacts = {
    base: cp.base, costCents: cp.costCents, fallbackCostCents: cp.fallbackCostCents,
    wh: new Map(), halls: new Map(), specs: new Map(), soldByColorFit: new Map(),
  };
  const d59 = addDaysIso(endDate, -59), d29 = addDaysIso(endDate, -29), d30 = addDaysIso(endDate, -30);
  const d13 = addDaysIso(endDate, -13), d27 = addDaysIso(endDate, -27), d14 = addDaysIso(endDate, -14);
  const liveD59 = addDaysIso(today, -59);
  const activeHalls = new Set(topo.halls.map(h => h.hallId));
  type SkuHallAgg = { hasSold: boolean; sold: bigint; outSold: bigint; retSold: bigint; retCents: bigint; revCents: bigint; bf: bigint; nf: boolean; fbQty: bigint };
  const salesBySku = new Map<string, Map<string, SkuHallAgg>>();
  const trendsByHall = new Map<string, {
    s60: bigint; liveS60: bigint; s30: bigint; p30: bigint; rev30: bigint; prevRev30: bigint;
    s14: bigint; p14: bigint; hasLy: boolean; ly: bigint; lyRev: bigint;
  }>();

  for (const ds of cp.dailySales) {
    if (!activeHalls.has(ds.hallId)) continue;
    if (ds.d >= startDate && ds.d <= endDate) {
      let byHall = salesBySku.get(ds.skuId);
      if (!byHall) { byHall = new Map(); salesBySku.set(ds.skuId, byHall); }
      let agg = byHall.get(ds.hallId);
      if (!agg) { agg = { hasSold: false, sold: 0n, outSold: 0n, retSold: 0n, retCents: 0n, revCents: 0n, bf: 0n, nf: false, fbQty: 0n }; byHall.set(ds.hallId, agg); }
      if (ds.sold !== null) { agg.hasSold = true; agg.sold += ds.sold; }
      agg.outSold += ds.outSold; agg.retSold += ds.retSold; agg.retCents += ds.retCents; agg.revCents += ds.revCents;
      if (ds.bfCents !== null) agg.bf += ds.bfCents;
      if (ds.nf) agg.nf = true;
      agg.fbQty += ds.fbQty;
    }
    const in60 = ds.d >= d59 && ds.d <= endDate;
    const inLive60 = ds.d >= liveD59 && ds.d <= today;
    const inLy = ds.d >= lyStart && ds.d <= lyEnd;
    if ((ds.rng !== null || ds.revCents !== 0n) && (in60 || inLive60 || inLy)) {
      let tr = trendsByHall.get(ds.hallId);
      if (!tr) {
        tr = { s60: 0n, liveS60: 0n, s30: 0n, p30: 0n, rev30: 0n, prevRev30: 0n, s14: 0n, p14: 0n, hasLy: false, ly: 0n, lyRev: 0n };
        trendsByHall.set(ds.hallId, tr);
      }
      if (in60) {
        if (ds.rng !== null) {
          tr.s60 += ds.rng;
          if (ds.d >= d29) tr.s30 += ds.rng;
          else if (ds.d <= d30) tr.p30 += ds.rng;
          if (ds.d >= d13) tr.s14 += ds.rng;
          else if (ds.d >= d27 && ds.d <= d14) tr.p14 += ds.rng;
        }
        if (ds.d >= d29) tr.rev30 += ds.revCents;
        else if (ds.d <= d30) tr.prevRev30 += ds.revCents;
      }
      if (inLive60 && ds.rng !== null) tr.liveS60 += ds.rng;
      if (inLy) {
        if (ds.rng !== null) { tr.hasLy = true; tr.ly += ds.rng; }
        tr.lyRev += ds.revCents;
      }
    }
  }

  const outletValues = new Map<HallFacts, (number | null)[]>();
  for (const k of cp.skus) {
    const skuSales = salesBySku.get(k.spec.skuId);
    if (!k.enabled && !k.inStockScope && !k.hasOutletScope && !skuSales) continue;
    if (k.enabled || k.inStockScope) {
      facts.specs.set(k.spec.skuId, k.spec);
      labels?.colors.set(k.spec.colorId, k.colorName);
      labels?.fits.set(k.spec.fitId, k.fitName);
    }
    if (k.whQty !== null) facts.wh.set(k.spec.skuId, k.whQty);
    if (k.admitted) {
      for (const hid of topo.defaultZeroRegHalls) {
        const ov = k.regOverrides.get(hid);
        if (ov === undefined) hallFacts(facts, hid).stock.set(k.spec.skuId, 0);
        else if (ov !== null) hallFacts(facts, hid).stock.set(k.spec.skuId, ov);
      }
      for (const ht of topo.nonZeroAdmittedRegHalls) {
        const ov = k.regOverrides.get(ht.hall.hallId);
        if (ov !== undefined && ov !== null) hallFacts(facts, ht.hall.hallId).stock.set(k.spec.skuId, ov);
      }
    } else {
      for (const [hid, val] of k.regOverrides) {
        if (val !== null) hallFacts(facts, hid).stock.set(k.spec.skuId, val);
      }
    }
    for (const ht of topo.outletHalls) {
      const hf = hallFacts(facts, ht.hall.hallId);
      let list = outletValues.get(hf);
      if (!list) { list = []; outletValues.set(hf, list); }
      list.push(k.outStock.get(ht.hall.hallId) ?? null);
    }
    for (const hid of k.negHalls) {
      const hf = hallFacts(facts, hid);
      hf.hasWarehouseNeg = true;
      (hf.negSkus ??= new Set()).add(k.spec.skuId);
    }
    if (skuSales) {
      for (const [hid, sale] of skuSales) {
        const hf = hallFacts(facts, hid);
        if (sale.hasSold) {
          hf.sold.set(k.spec.skuId, sale.sold);
          const cfk = colorFitKey(k.spec);
          facts.soldByColorFit.set(cfk, (facts.soldByColorFit.get(cfk) ?? 0n) + sale.sold);
        }
        hf.outletSold += sale.outSold; hf.retailSold += sale.retSold; hf.retailCents += sale.retCents; hf.revenueCents += sale.revCents;
        if (sale.nf && cp.fallbackCostCents == null) hf.marginCents = null;
        else if (hf.marginCents !== null) hf.marginCents += sale.bf - sale.fbQty * (cp.fallbackCostCents ?? 0n);
      }
    }
  }
  for (const [hf, list] of outletValues) hf.outletStock = sumStock(list);
  for (const [hid, tr] of trendsByHall) {
    const hf = hallFacts(facts, hid);
    hf.sold60d = safeSales(tr.s60); hf.liveSold60d = safeSales(tr.liveS60);
    hf.sold30d = tr.s30; hf.prevSold30d = tr.p30;
    hf.rev30dCents = tr.rev30; hf.prevRev30dCents = tr.prevRev30;
    hf.sold14d = tr.s14; hf.prev14d = tr.p14;
    hf.lySold = tr.hasLy ? tr.ly : null;
    hf.lyRevCents = tr.hasLy ? tr.lyRev : null;
  }
  for (const [hid, arr] of cp.arrivals) {
    if (!activeHalls.has(hid)) continue;
    const hf = hallFacts(facts, hid);
    hf.first = arr.first; hf.last = arr.last; hf.everSold = arr.everSold;
  }
  return facts;
}

async function loadTopology(q: PgQuery, src: Source): Promise<Topology> {
  const hallsRes = await q(`SELECT id, name FROM naijue_erp.hall WHERE enabled AND id IS DISTINCT FROM $1::uuid ORDER BY name, id`, [src.hallId]);
  const seasonsRes = await q(`SELECT id, name FROM naijue_erp.season ORDER BY array_position(ARRAY['春','夏','秋','冬'], name), display_order, id`);
  const catsRes = await q(`SELECT pc.id, pc.name AS category_name, parent.name AS parent_name FROM naijue_erp.product_category pc LEFT JOIN naijue_erp.product_category parent ON parent.id = pc.parent_id`);
  const sizesRes = await q(`SELECT m.size_group_id, m.size_id, sz.name, m.display_order FROM naijue_erp.size_group_member m JOIN naijue_erp.size sz ON sz.id = m.size_id ORDER BY m.size_group_id, m.display_order, m.size_id`);
  const halls: Hall[] = hallsRes.rows.map(r => ({ hallId: String(r.id), hallName: String(r.name), city: resolveHallCity(String(r.name)) }));
  const hallIds = halls.map(h => h.hallId);
  const whRes = await q(`SELECT w.id, w.hall_id, w.name LIKE '%特卖%' AS outlet, COALESCE(wza.admitted, false) AS admitted
    FROM naijue_erp.warehouse w JOIN naijue_erp.hall wh ON wh.id = w.hall_id AND wh.enabled
    LEFT JOIN naijue_erp.warehouse_zero_admission wza ON wza.warehouse_id = w.id
    WHERE w.enabled AND (w.id = $1::uuid OR w.hall_id = ANY($2::uuid[]))`, [src.warehouseId, hallIds]);
  let srcWh: WhNode | null = null;
  const regByHall = new Map<string, WhNode[]>(), outByHall = new Map<string, WhNode[]>(), activeWhIds: string[] = [];
  for (const r of whRes.rows) {
    const wid = String(r.id), node: WhNode = { id: wid, admitted: r.admitted === true };
    activeWhIds.push(wid);
    if (src.warehouseId && wid === src.warehouseId) { srcWh = node; continue; }
    const hid = String(r.hall_id), map = r.outlet ? outByHall : regByHall;
    let arr = map.get(hid); if (!arr) { arr = []; map.set(hid, arr); }
    arr.push(node);
  }
  const hallTopos: HallTopology[] = halls.map(hall => {
    const regWhs = regByHall.get(hall.hallId) ?? [], outWhs = outByHall.get(hall.hallId) ?? [];
    return { hall, regWhs, outWhs, regAllAdmitted: regWhs.length > 0 && regWhs.every(w => w.admitted) };
  });
  const catMeta = new Map<string, { name: string; group: CategoryGroup }>();
  for (const r of catsRes.rows) {
    const name = String(r.category_name);
    catMeta.set(String(r.id), { name, group: resolveCategoryGroup(name, String(r.parent_name ?? "")) });
  }
  const sizeColsByGroup = new Map<string, { sizeId: string; sizeName: string; displayOrder: number }[]>();
  for (const r of sizesRes.rows) {
    const gid = String(r.size_group_id);
    let arr = sizeColsByGroup.get(gid); if (!arr) { arr = []; sizeColsByGroup.set(gid, arr); }
    arr.push({ sizeId: String(r.size_id), sizeName: String(r.name), displayOrder: Number(r.display_order) });
  }
  return {
    src, srcWh, activeWhIds, halls, hallTopos,
    defaultZeroRegHalls: hallTopos.filter(h => h.regAllAdmitted).map(h => h.hall.hallId),
    nonZeroAdmittedRegHalls: hallTopos.filter(h => h.regWhs.length > 0 && !h.regAllAdmitted),
    outletHalls: hallTopos.filter(h => h.outWhs.length > 0),
    seasons: seasonsRes.rows.map(r => ({ id: String(r.id), name: String(r.name) })),
    catMeta, sizeColsByGroup,
  };
}

async function loadProductsSlice(q: PgQuery, topo: Topology, filterIds: readonly string[] | null): Promise<Map<string, CachedProduct>> {
  if (filterIds && filterIds.length === 0) return new Map();
  const scoped = filterIds !== null;
  const prodRes = await q(`/* analysis:v2-products */
    SELECT p.id, p.product_code, p.name, p.year, sup.name AS supplier_name, p.enabled, p.category_id, p.size_group_id, p.season_ids, p.retail_price,
           COALESCE(NULLIF(pcs.avg_purchase_cost, 0), NULLIF(pcs.latest_purchase_cost, 0), NULLIF(pcs.reference_cost, 0), NULLIF(p.purchase_price, 0)) AS fallback_cost,
           COALESCE(NULLIF(p.purchase_price, 0), NULLIF(pcs.avg_purchase_cost, 0), NULLIF(pcs.latest_purchase_cost, 0), NULLIF(pcs.reference_cost, 0)) AS cost
    FROM naijue_erp.product p LEFT JOIN naijue_erp.product_cost_state pcs ON pcs.product_id = p.id LEFT JOIN naijue_erp.supplier sup ON sup.id = p.supplier_id
    WHERE p.deleted_at IS NULL ${scoped ? "AND p.id = ANY($1::uuid[])" : ""}`, scoped ? [filterIds] : []);
  if (prodRes.rows.length === 0) return new Map();

  const skuRes = await q(`/* analysis:v2-skus */
    SELECT k.id AS sku_id, k.product_id, k.color_id, k.fit_id, k.size_id, k.enabled,
           c.name AS color_name, c.enabled AS color_enabled, f.name AS fit_name, f.enabled AS fit_enabled,
           COALESCE(sza.admitted, false) AS admitted
    FROM naijue_erp.sku k
    JOIN naijue_erp.product p ON p.id = k.product_id AND p.deleted_at IS NULL
    JOIN naijue_erp.color c ON c.id = k.color_id
    JOIN naijue_erp.fit f ON f.id = k.fit_id
    LEFT JOIN naijue_erp.sku_zero_admission sza ON sza.sku_id = k.id
    ${scoped ? "WHERE k.product_id = ANY($1::uuid[])" : ""}
    ORDER BY k.product_id, c.name, k.color_id, f.name, k.fit_id, k.size_id`, scoped ? [filterIds] : []);

  const balRes = topo.activeWhIds.length ? await q(`/* analysis:v2-balances */
    SELECT ib.warehouse_id, ib.sku_id, ib.quantity::text AS qty
    FROM naijue_erp.inventory_balance ib
    ${scoped ? "JOIN naijue_erp.sku k ON k.id = ib.sku_id AND k.product_id = ANY($2::uuid[])" : ""}
    WHERE ib.warehouse_id = ANY($1::uuid[])`, scoped ? [topo.activeWhIds, filterIds] : [topo.activeWhIds]) : { rows: [] };

  const arrRes = await q(`/* analysis:v2-arrivals */
    SELECT product_id, hall_id, first_date::text AS first_date, last_date::text AS last_date, ever_sold
    FROM naijue_erp.product_hall_arrival_summary
    ${scoped ? "WHERE product_id = ANY($1::uuid[])" : ""}`, scoped ? [filterIds] : []);

  const salesRes = await q(`/* analysis:v2-daily-sales */
    SELECT to_char(business_date, 'YYYY-MM-DD') AS d, hall_id, sku_id, product_id,
           sold::text AS sold, regular_non_gift_sold::text AS rng, outlet_sold::text AS out_s,
           retail_sold::text AS ret_s, retail_cents::text AS ret_c, revenue_cents::text AS rev_c,
           before_fallback_cents::text AS bf_c, fallback_qty::text AS fb_q, needs_fallback AS nf
    FROM naijue_erp.hall_sku_daily_sales_summary
    ${scoped ? "WHERE product_id = ANY($1::uuid[])" : ""}`, scoped ? [filterIds] : []);

  const balBySku = new Map<string, Map<string, bigint>>();
  for (const r of balRes.rows) {
    const sid = String(r.sku_id);
    let m = balBySku.get(sid); if (!m) { m = new Map(); balBySku.set(sid, m); }
    m.set(String(r.warehouse_id), BigInt(String(r.qty)));
  }
  const skusByProd = new Map<string, Row[]>();
  for (const r of skuRes.rows) {
    const pid = String(r.product_id);
    let arr = skusByProd.get(pid); if (!arr) { arr = []; skusByProd.set(pid, arr); }
    arr.push(r);
  }
  const arrByProd = new Map<string, Map<string, { first: string | null; last: string | null; everSold: boolean }>>();
  for (const r of arrRes.rows) {
    const pid = String(r.product_id);
    let m = arrByProd.get(pid); if (!m) { m = new Map(); arrByProd.set(pid, m); }
    m.set(String(r.hall_id), { first: r.first_date == null ? null : String(r.first_date), last: r.last_date == null ? null : String(r.last_date), everSold: Boolean(r.ever_sold) });
  }
  const salesByProd = new Map<string, DailySale[]>();
  for (const r of salesRes.rows) {
    const pid = String(r.product_id);
    let arr = salesByProd.get(pid); if (!arr) { arr = []; salesByProd.set(pid, arr); }
    arr.push({
      d: String(r.d), hallId: String(r.hall_id), skuId: String(r.sku_id),
      sold: r.sold == null ? null : parseBigInt(r.sold),
      rng: r.rng == null ? null : parseBigInt(r.rng),
      outSold: parseBigInt(r.out_s), retSold: parseBigInt(r.ret_s), retCents: parseBigInt(r.ret_c), revCents: parseBigInt(r.rev_c),
      bfCents: r.bf_c == null ? null : parseBigInt(r.bf_c), fbQty: parseBigInt(r.fb_q), nf: Boolean(r.nf),
    });
  }

  const sizeIdSets = new Map<string, Set<string>>();
  for (const [gid, cols] of topo.sizeColsByGroup) sizeIdSets.set(gid, new Set(cols.map(c => c.sizeId)));

  const out = new Map<string, CachedProduct>();
  for (const r of prodRes.rows) {
    const pid = String(r.id), prodEnabled = Boolean(r.enabled), sizeGroupId = String(r.size_group_id);
    const validSizes = sizeIdSets.get(sizeGroupId) ?? new Set<string>();
    const rawSkus = skusByProd.get(pid) ?? [];
    const enabledFits = new Set<string>();
    const skus: CachedSku[] = [];
    const hallConfirmed = new Set<string>(), hallHasUnknown = new Set<string>();

    for (const sr of rawSkus) {
      const skuId = String(sr.sku_id), enabled = Boolean(sr.enabled), admitted = Boolean(sr.admitted);
      const fitId = String(sr.fit_id), colorId = String(sr.color_id), sizeId = String(sr.size_id);
      if (enabled) enabledFits.add(fitId);
      const transferable = prodEnabled && enabled && Boolean(sr.color_enabled) && Boolean(sr.fit_enabled) && validSizes.has(sizeId);
      const bals = balBySku.get(skuId);
      let inStockScope = false, hasOutletScope = false, whQty: number | null = null;

      if (topo.srcWh) {
        const ib = bals?.get(topo.srcWh.id);
        const raw = ib !== undefined ? ib : (topo.srcWh.admitted && admitted ? 0n : null);
        if (raw === null || raw !== 0n || (ib !== undefined && ib < 0n)) inStockScope = true;
        whQty = toSafeInt(raw);
      }

      const regOverrides = new Map<string, number | null>(), outStock = new Map<string, number | null>(), negHalls = new Set<string>();
      for (const ht of topo.hallTopos) {
        const hid = ht.hall.hallId, hasReg = ht.regWhs.length > 0, hasOut = ht.outWhs.length > 0;
        if (!hasReg && !hasOut) continue;
        let regRaw: bigint | null = null, hasNeg = false;
        if (hasReg) {
          let sum = 0n, complete = true;
          for (const w of ht.regWhs) {
            const ib = bals?.get(w.id);
            if (ib !== undefined) { sum += ib; if (ib < 0n) hasNeg = true; }
            else if (!(w.admitted && admitted)) complete = false;
          }
          regRaw = complete ? sum : null;
          if (complete && sum > 0n) hallConfirmed.add(hid);
          if (!complete) hallHasUnknown.add(hid);
        }
        if (hasNeg) negHalls.add(hid);
        if (regRaw === null || regRaw !== 0n || hasNeg) inStockScope = true;
        if (regRaw !== null) {
          const safe = toSafeInt(regRaw);
          if (!admitted || !ht.regAllAdmitted) { if (safe !== null) regOverrides.set(hid, safe); }
          else if (safe !== 0) regOverrides.set(hid, safe);
        }
        if (hasOut) {
          let sum = 0n, complete = true;
          for (const w of ht.outWhs) {
            const ib = bals?.get(w.id);
            if (ib !== undefined) sum += ib;
            else if (!(w.admitted && admitted)) complete = false;
          }
          const outRaw = complete ? sum : null;
          if (outRaw === null || outRaw !== 0n) hasOutletScope = true;
          outStock.set(hid, toSafeInt(outRaw));
        }
      }
      skus.push({
        spec: { transferable, skuId, colorId, fitId, sizeId },
        colorName: String(sr.color_name), fitName: String(sr.fit_name),
        enabled, admitted, inStockScope, hasOutletScope, whQty, regOverrides, outStock, negHalls,
      });
    }

    const shelfUncertainHalls = new Set<string>();
    for (const hid of hallHasUnknown) if (!hallConfirmed.has(hid)) shelfUncertainHalls.add(hid);

    const cat = topo.catMeta.get(String(r.category_id)) ?? { name: "", group: "other" as CategoryGroup };
    const seasonSet = new Set((r.season_ids as string[] | null) ?? []);
    const costCents = moneyCents(r.cost);
    const productCode = String(r.product_code), productName = String(r.name);
    out.set(pid, {
      base: {
        productId: pid, productCode, productName, categoryName: cat.name, catGroup: cat.group, year: r.year == null ? null : Number(r.year), supplierName: r.supplier_name ? String(r.supplier_name) : null,
        sizeGroupId, isDualFit: enabledFits.size >= 2, seasons: topo.seasons.filter(s => seasonSet.has(s.id)),
        cost: amount(costCents), retailPrice: amount(moneyCents(r.retail_price)),
      },
      codeLower: productCode.toLowerCase(), nameLower: productName.toLowerCase(), seasonSet,
      costCents, fallbackCostCents: moneyCents(r.fallback_cost), skus,
      shelfConfirmedHalls: hallConfirmed, shelfUncertainHalls,
      arrivals: arrByProd.get(pid) ?? new Map(), dailySales: salesByProd.get(pid) ?? [],
    });
  }
  return out;
}

export class MerchandiseIncrementalReadModel {
  private state: ModelSnapshot | null = null;

  private async sync(q: PgQuery, src: Source): Promise<ModelSnapshot | null> {
    const probeRes = await q(`/* analysis:mvcc-probe */
      SELECT pg_current_snapshot()::text AS snap,
             pg_snapshot_xmin(pg_current_snapshot())::text AS xmin_floor,
             pg_snapshot_xmax(pg_current_snapshot())::text AS xmax_ceil,
             CASE WHEN to_regprocedure('naijue_erp.has_explicit_inventory_keys()') IS NOT NULL
                  THEN naijue_erp.has_explicit_inventory_keys() ELSE true END AS explicit_keys,
             (to_regclass('naijue_erp.merchandise_state_touch') IS NOT NULL AND CASE WHEN to_regprocedure('naijue_erp.baseline_zero_scope_batch_id()') IS NOT NULL THEN naijue_erp.standard_business_ready() AND naijue_erp.baseline_zero_scope_batch_id() IS NOT NULL ELSE false END) AS has_v2`);
    const pr = probeRes.rows[0];
    if (probeRes.rows.length !== 1 || pr?.has_v2 !== true || pr?.explicit_keys !== false) return null;

    const snap = String(pr.snap), xminFloor = BigInt(String(pr.xmin_floor)), xmaxCeil = BigInt(String(pr.xmax_ceil));
    const srcKey = `${src.warehouseId ?? ""}|${src.warehouseName}|${src.hallId ?? ""}`;
    const cur = this.state;
    if (cur && cur.srcKey === srcKey && cur.snap === snap) return cur;

    const curXip = parseXip(snap);
    let monotonic = Boolean(cur && cur.srcKey === srcKey && xmaxCeil >= cur.xmaxCeil && xminFloor >= cur.xminFloor);
    if (monotonic && cur && curXip.size > 0) {
      for (const x of curXip) {
        if (BigInt(x) < cur.xmaxCeil && !cur.xipSet.has(x)) { monotonic = false; break; }
      }
    }

    if (monotonic && cur) {
      const deltaRes = await q(`/* analysis:mvcc-delta */
        SELECT scope_key, xid::text AS xid, pg_visible_in_snapshot(xid, pg_current_snapshot()) AS vis
        FROM naijue_erp.merchandise_state_touch
        WHERE xid >= $1::xid8 AND NOT pg_catalog.starts_with(scope_key, 'EXPLICIT_KEY:')`, [cur.xminFloor.toString()]);
      const changed: { key: string; xid: string }[] = [];
      for (const r of deltaRes.rows) {
        if (!r.vis) continue;
        const key = String(r.scope_key), xid = String(r.xid);
        if (cur.touchXids.get(key) !== xid) changed.push({ key, xid });
      }
      if (changed.length === 0) {
        cur.snap = snap; cur.xminFloor = xminFloor; cur.xmaxCeil = xmaxCeil; cur.xipSet = curXip;
        return cur;
      }
      if (!changed.some(c => c.key === "META") && changed.length <= 200) {
        const pids = changed.map(c => c.key);
        const updated = await loadProductsSlice(q, cur.topology, pids);
        const nextProducts = new Map(cur.products);
        const nextTouches = new Map(cur.touchXids);
        for (const c of changed) nextTouches.set(c.key, c.xid);
        for (const pid of pids) {
          const np = updated.get(pid);
          if (np) nextProducts.set(pid, np);
          else nextProducts.delete(pid);
        }
        const nextWindowCache = new Map<string, WindowCacheEntry>();
        for (const [wKey, entry] of cur.windowCache) {
          const nextMap = new Map(entry.listEntryByProduct);
          for (const pid of pids) nextMap.delete(pid);
          nextWindowCache.set(wKey, { listEntryByProduct: nextMap });
        }
        const nextState: ModelSnapshot = {
          srcKey, snap, xminFloor, xmaxCeil, xipSet: curXip,
          topology: cur.topology, products: nextProducts, index: productIndex(nextProducts), lists: new Map(), touchXids: nextTouches, windowCache: nextWindowCache,
        };
        this.state = nextState;
        return nextState;
      }
    }

    const topology = await loadTopology(q, src);
    const products = await loadProductsSlice(q, topology, null);
    const touchRes = await q(`SELECT scope_key, xid::text AS xid FROM naijue_erp.merchandise_state_touch WHERE NOT pg_catalog.starts_with(scope_key, 'EXPLICIT_KEY:')`);
    const touchXids = new Map<string, string>();
    for (const r of touchRes.rows) touchXids.set(String(r.scope_key), String(r.xid));
    const fresh: ModelSnapshot = { srcKey, snap, xminFloor, xmaxCeil, xipSet: curXip, topology, products, index: productIndex(products), lists: new Map(), touchXids, windowCache: new Map() };
    if (!this.state || xmaxCeil >= this.state.xmaxCeil) this.state = fresh;
    return fresh;
  }

  private getWindowMap(state: ModelSnapshot, q: AnalysisQuery): Map<string, ReturnType<typeof projectProduct>["listEntry"]> {
    const wKey = `${q.startDate}|${q.endDate}|${q.today}|${q.lyStart}|${q.lyEnd}|${q.hallId ?? ""}|${q.canViewProfit ? 1 : 0}`;
    const hit = state.windowCache.get(wKey);
    if (hit) return hit.listEntryByProduct;
    const map = new Map<string, ReturnType<typeof projectProduct>["listEntry"]>();
    if (state.windowCache.size >= 16) {
      const oldest = state.windowCache.keys().next().value;
      if (oldest !== undefined) state.windowCache.delete(oldest);
    }
    state.windowCache.set(wKey, { listEntryByProduct: map });
    return map;
  }

  async tryReadList(q: PgQuery, src: Source, filter: AnalysisListFilter) {
    const state = await this.sync(q, src);
    if (!state) return null;
    const meta: AnalysisMeta = {
      sourceWarehouseId: src.warehouseId, sourceWarehouseName: src.warehouseName,
      canViewProfit: filter.canViewProfit, categoryGroups, halls: state.topology.halls, seasons: state.topology.seasons,
    };
    analysisContext(filter, meta.halls);
    const kw = filter.keyword ?? "", kwLower = kw.toLowerCase();
    const seasonSet = kw ? new Set<string>() : resolveSeasons(filter.seasonIds ?? [], meta.seasons);
    const entriesMap = this.getWindowMap(state, filter);
    const allowReturn = state.topology.src.warehouseId !== null;
    const items: ReturnType<typeof projectProduct>["listEntry"][] = [];
    const key = JSON.stringify([filter.startDate, filter.endDate, filter.lyStart, filter.lyEnd, filter.today,
      filter.period, filter.periodDays, filter.hallId, filter.canViewProfit, [...seasonSet].sort()]);
    const cached = !kw && state.lists.get(key);
    if (cached) return cached(filter, meta.halls);
    const candidates = kw ? state.products.values() : seasonSet.size
      ? new Set([...seasonSet].flatMap(sid => state.index.get("season:" + sid) ?? []))
      : state.index.get("all") ?? [];
    for (const cp of candidates) {
      const pid = cp.base.productId;
      if (kw && !cp.codeLower.includes(kwLower) && !cp.nameLower.includes(kwLower)) continue;
      let entry = entriesMap.get(pid);
      if (!entry) {
        const facts = buildProductFacts(cp, state.topology, filter.startDate, filter.endDate, filter.lyStart, filter.lyEnd, filter.today);
        entry = projectProduct(facts, state.topology.halls, filter, state.topology.src.warehouseName, false, allowReturn).listEntry;
        entriesMap.set(pid, entry);
      }
      items.push(entry);
    }
    const select = indexAnalysisList(items, filter);
    if (!kw) {
      if (state.lists.size >= 4) state.lists.delete(state.lists.keys().next().value!);
      state.lists.set(key, select);
    }
    return select(filter, meta.halls);
  }

  async tryReadProduct(q: PgQuery, src: Source, productId: string, query: AnalysisQuery): Promise<{ found: true; value: AnalysisProduct | null } | null> {
    const state = await this.sync(q, src);
    if (!state) return null;
    const meta: AnalysisMeta = {
      sourceWarehouseId: src.warehouseId, sourceWarehouseName: src.warehouseName,
      canViewProfit: query.canViewProfit, categoryGroups, halls: state.topology.halls, seasons: state.topology.seasons,
    };
    const context = analysisContext(query, meta.halls);
    const cp = state.products.get(productId);
    if (!cp) return { found: true, value: null };
    const colors = new Map<string, string>(), fits = new Map<string, string>();
    const facts = buildProductFacts(cp, state.topology, query.startDate, query.endDate, query.lyStart, query.lyEnd, query.today, { colors, fits });
    const { item: rawItem, routes, matrix, stocked, unstocked } = projectProduct(facts, meta.halls, query, src.warehouseName, true, src.warehouseId !== null);
    const entriesMap = this.getWindowMap(state, query);
    const peerEntries: ReturnType<typeof projectProduct>["listEntry"][] = [];
    const allowReturn = state.topology.src.warehouseId !== null;
    const peers = state.index.get(cp.base.catGroup) ?? [];
    for (const peer of peers) {
      const pid = peer.base.productId;
      let entry = entriesMap.get(pid);
      if (!entry) {
        const pf = buildProductFacts(peer, state.topology, query.startDate, query.endDate, query.lyStart, query.lyEnd, query.today);
        entry = projectProduct(pf, state.topology.halls, query, state.topology.src.warehouseName, false, allowReturn).listEntry;
        entriesMap.set(pid, entry);
      }
      peerEntries.push(entry);
    }
    const bench = computeCategoryBenchmarks(peerEntries, cp.base.catGroup === "other", query.canViewProfit, Boolean(query.hallId)).get(cp.base.catGroup) ?? null;
    const { item } = decorateItemWithBenchmark(rawItem, query.periodDays, bench, query.canViewProfit, query.today);

    const unstockedSet = new Set(unstocked.map(h => h.hallId));
    const capacity = new Map<string, ReturnType<typeof assessCapacity>>();
    if (unstockedSet.size > 0) {
      const stylesByHall = new Map<string, number>(), uncByHall = new Map<string, number>(), soldByHall = new Map<string, bigint>();
      const todayMin = addDaysIso(query.today, -29);
      for (const peer of peers) {
        for (const hid of unstockedSet) {
          if (peer.shelfConfirmedHalls.has(hid)) stylesByHall.set(hid, (stylesByHall.get(hid) ?? 0) + 1);
          else if (peer.shelfUncertainHalls.has(hid)) uncByHall.set(hid, (uncByHall.get(hid) ?? 0) + 1);
        }
        for (const ds of peer.dailySales) {
          if (ds.rng !== null && unstockedSet.has(ds.hallId) && ds.d >= todayMin && ds.d <= query.today) {
            soldByHall.set(ds.hallId, (soldByHall.get(ds.hallId) ?? 0n) + ds.rng);
          }
        }
      }
      for (const hid of unstockedSet) {
        capacity.set(hid, assessCapacity(stylesByHall.get(hid) ?? 0, safeSales(soldByHall.get(hid) ?? 0n), uncByHall.get(hid) ?? 0));
      }
    }
    const toOpts = (m: Map<string, string>) => [...m].map(([id, name]) => ({ id, name }));
    return {
      found: true,
      value: {
        ...context, ...item, sourceWarehouseId: src.warehouseId, sourceWarehouseName: src.warehouseName,
        colors: toOpts(colors), fits: toOpts(fits),
        sizeColumns: [...(state.topology.sizeColsByGroup.get(cp.base.sizeGroupId) ?? [])],
        matrix, routes, halls: stocked,
        unstockedHalls: unstocked.map(h => ({ ...h, ...(capacity.get(h.hallId) ?? assessCapacity(0, 0)) })),
      },
    };
  }
}

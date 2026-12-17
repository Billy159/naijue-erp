import type { ReplenishmentLineDto, ReplenishmentOrderDetailDto } from '../../../../packages/application/src/replenishment-contracts.ts';
export interface ReplenishmentMatrixRow { readonly productId: string; readonly productCode: string; readonly productName: string; readonly colorName: string; readonly fitName: string | null; readonly colorLabel: string; readonly qtyBySize: Readonly<Record<string, number>>; readonly qtyDisplayBySize: Readonly<Record<string, string>>; readonly skusBySize: Readonly<Record<string, readonly string[]>>; readonly totalQuantity: number }
export interface ReplenishmentMatrixGroup { readonly groupKey: 'tops' | 'numeric' | 'other'; readonly label: string; readonly sizes: readonly string[]; readonly rows: readonly ReplenishmentMatrixRow[] }
const ALPHA: Readonly<Record<string, number>> = { XXS: 1, XS: 2, S: 3, M: 4, L: 5, XL: 6, '2XL': 7, XXL: 7, '3XL': 8, XXXL: 8, '4XL': 9, '5XL': 10, '6XL': 11 };
const classify = (s: string): 'tops' | 'numeric' | 'other' => /^\d{3}\//.test(s.trim()) || /^(?:XXS|XS|S|M|L|XL|XXL|XXXL|[2-6]XL)$/i.test(s.trim()) ? 'tops' : /^\d{2}$/.test(s.trim()) && parseInt(s, 10) >= 24 && parseInt(s, 10) <= 48 ? 'numeric' : 'other';
const cmpSize = (a: string, b: string) => a === '无尺码' ? 1 : b === '无尺码' ? -1 : (() => { const na = /^(\d+)/.exec(a.trim()), nb = /^(\d+)/.exec(b.trim()); if (na && nb) { const d = parseInt(na[1]!, 10) - parseInt(nb[1]!, 10); if (d !== 0) return d; } const ra = ALPHA[a.trim().toUpperCase()] ?? 99, rb = ALPHA[b.trim().toUpperCase()] ?? 99; return ra !== rb ? ra - rb : a.localeCompare(b, 'zh-CN'); })();
export function buildReplenishmentMatrixGroups(lines: readonly ReplenishmentLineDto[]): readonly ReplenishmentMatrixGroup[] {
  const labels = { tops: '常规尺码', numeric: '数字尺码', other: '其他尺码' } as const;
  const buckets = new Map<'tops' | 'numeric' | 'other', { sizes: Set<string>; rows: Map<string, { productId: string; productCode: string; productName: string; colorName: string; fitName: string | null; colorLabel: string; qtyBySize: Record<string, number>; qtyDisplayBySize: Record<string, string>; qtyBySku: Record<string, number>; skusBySize: Record<string, string[]>; totalQuantity: number }> }>();
  for (const l of lines) {
    const gk = classify(l.sizeName); if (!buckets.has(gk)) buckets.set(gk, { sizes: new Set(), rows: new Map() });
    const b = buckets.get(gk)!; b.sizes.add(l.sizeName);
    const sf = l.fitName ? l.fitName.split('（')[0]!.trim() : '', colorLabel = sf && sf !== '均码' && sf !== '标准' ? `${l.colorName}/${sf}` : l.colorName, rk = JSON.stringify([l.productId, l.colorName, l.fitName ?? '']);
    if (!b.rows.has(rk)) b.rows.set(rk, { productId: l.productId, productCode: l.productCode, productName: l.productName, colorName: l.colorName, fitName: l.fitName, colorLabel, qtyBySize: Object.create(null) as Record<string, number>, qtyDisplayBySize: Object.create(null) as Record<string, string>, qtyBySku: Object.create(null) as Record<string, number>, skusBySize: Object.create(null) as Record<string, string[]>, totalQuantity: 0 });
    const row = b.rows.get(rk)!;
    row.qtyBySize[l.sizeName] = (row.qtyBySize[l.sizeName] ?? 0) + l.quantity;
    row.qtyBySku[l.skuId] = (row.qtyBySku[l.skuId] ?? 0) + l.quantity;
    const sl = row.skusBySize[l.sizeName] ?? (row.skusBySize[l.sizeName] = []);
    if (!sl.includes(l.skuId)) sl.push(l.skuId);
    row.qtyDisplayBySize[l.sizeName] = sl.length > 1 ? sl.map(id => String(row.qtyBySku[id] ?? 0)).join('+') : String(row.qtyBySize[l.sizeName]);
    row.totalQuantity += l.quantity;
  }
  return (['tops', 'numeric', 'other'] as const).flatMap(gk => { const b = buckets.get(gk); return b && b.rows.size ? [{ groupKey: gk, label: labels[gk], sizes: [...b.sizes].sort(cmpSize), rows: [...b.rows.values()] }] : []; });
}
const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
export const formatBeijingTime = (iso: string | null) => { if (!iso) return '—'; const d = new Date(new Date(iso).getTime() + 8 * 3600_000).toISOString(); return `${d.slice(0, 10)} ${d.slice(11, 16)}`; };

type Order = ReplenishmentOrderDetailDto;

function printTables(lines: readonly ReplenishmentLineDto[]): string {
  if (!lines.length) return '';
  const productSizes = new Map<string, string[]>();
  for (const line of lines) {
    if (!line.sizeGroupSizes?.length) continue;
    const prev = productSizes.get(line.productId) ?? [];
    for (const size of line.sizeGroupSizes) if (size && !prev.includes(size)) prev.push(size);
    productSizes.set(line.productId, prev);
  }
  type RowAcc = { productId: string; productCode: string; productName: string; colorName: string; fitName: string | null; qtyBySize: Record<string, number>; qtyDisplayBySize: Record<string, string>; qtyBySku: Record<string, number>; skusBySize: Record<string, string[]> };
  const buckets = new Map<string, { declared: string[] | null; extraSizes: Set<string>; rows: Map<string, RowAcc> }>();
  for (const l of lines) {
    const declared = productSizes.get(l.productId) ?? null;
    const bKey = declared ? `declared:${JSON.stringify(declared)}` : `fallback:${classify(l.sizeName)}`;
    let b = buckets.get(bKey);
    if (!b) { b = { declared, extraSizes: new Set(), rows: new Map() }; buckets.set(bKey, b); }
    if (!declared || !declared.includes(l.sizeName)) b.extraSizes.add(l.sizeName);
    const rk = JSON.stringify([l.productId, l.colorName, l.fitName ?? '']);
    let row = b.rows.get(rk);
    if (!row) {
      row = { productId: l.productId, productCode: l.productCode, productName: l.productName, colorName: l.colorName, fitName: l.fitName, qtyBySize: Object.create(null) as Record<string, number>, qtyDisplayBySize: Object.create(null) as Record<string, string>, qtyBySku: Object.create(null) as Record<string, number>, skusBySize: Object.create(null) as Record<string, string[]> };
      b.rows.set(rk, row);
    }
    row.qtyBySize[l.sizeName] = (row.qtyBySize[l.sizeName] ?? 0) + l.quantity;
    row.qtyBySku[l.skuId] = (row.qtyBySku[l.skuId] ?? 0) + l.quantity;
    const sl = row.skusBySize[l.sizeName] ?? (row.skusBySize[l.sizeName] = []);
    if (!sl.includes(l.skuId)) sl.push(l.skuId);
    row.qtyDisplayBySize[l.sizeName] = sl.length > 1 ? sl.map(id => String(row.qtyBySku[id] ?? 0)).join('+') : String(row.qtyBySize[l.sizeName]);
  }
  const html: string[] = [];
  for (const b of buckets.values()) {
    const sizes = b.declared ? [...b.declared, ...[...b.extraSizes].sort(cmpSize)] : [...b.extraSizes].sort(cmpSize);
    const rows = [...b.rows.values()];
    const bands = Math.ceil(sizes.length / 12);
    const width = Math.ceil(sizes.length / bands);
    for (let i = 0; i < sizes.length; i += width) {
      const band = sizes.slice(i, i + width);
      const header = band.map(size => `<th scope="col">${esc(size)}</th>`).join('');
      const body = rows.map(row => {
        const fit = row.fitName && row.fitName !== '标准' && row.fitName !== '均码' ? `/${row.fitName}` : '';
        const cells = band.map(size => `<td>${esc(row.qtyDisplayBySize[size] ?? '')}</td>`).join('');
        const subtotal = band.reduce((n, size) => n + (row.qtyBySize[size] ?? 0), 0);
        return `<tr><th scope="row">${esc(row.productCode)}</th><td>${esc(row.productName)}</td><td>${esc(row.colorName + fit)}</td>${cells}<td>${subtotal || ''}</td></tr>`;
      }).join('');
      html.push(`<table><thead><tr><th scope="col" class="code">款号</th><th scope="col" class="name">品名</th><th scope="col" class="color">颜色/版型</th>${header}<th scope="col" class="total">${bands > 1 ? '小计' : '数量'}</th></tr></thead><tbody>${body}</tbody></table>`);
    }
  }
  return html.join('');
}

function hallSection(orders: readonly Order[]): string {
  const title = esc(orders[0]!.storeName);
  const meta = orders.map(order => {
    const note = order.note ? `<div class="note">门店备注 / 辅料需求　${esc(order.note)}</div>` : '';
    const author = order.authorName?.trim() || '未填写';
    return `<div class="entry">创建时间　${esc(formatBeijingTime(order.createdAt))}　营业员　${esc(author)}${note}</div>`;
  }).join('');
  const bySku = new Map<string, ReplenishmentLineDto>();
  let storeTotal = 0;
  for (const order of orders) {
    for (const line of order.lines) {
      storeTotal += line.quantity;
      const prev = bySku.get(line.skuId);
      bySku.set(line.skuId, prev ? { ...prev, quantity: prev.quantity + line.quantity,
        sizeGroupSizes: [...new Set([...(prev.sizeGroupSizes ?? []), ...(line.sizeGroupSizes ?? [])])] } : line);
    }
  }
  const footer = storeTotal > 0 ? `<div class="subtotal">门店小计　${storeTotal} 件</div>` : '';
  return `<section><h2>${title}</h2>${meta}${printTables([...bySku.values()])}${footer}</section>`;
}

export function buildReplenishmentA4PrintHtml(input: Order | readonly Order[], separatePages = false): string {
  const halls = new Map<string, Order[]>();
  for (const order of 'id' in input ? [input] : input) {
    const orders = halls.get(order.hallId) ?? [];
    orders.push(order);
    halls.set(order.hallId, orders);
  }
  return `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><title>配货单</title><style>
    @page{size:A4 portrait;margin:10mm}
    body{margin:0;color:black;background:white;font:10pt/1.45 "PingFang SC","Microsoft YaHei",sans-serif;overflow-wrap:anywhere;font-variant-numeric:tabular-nums}
    section+section{margin-top:6mm;padding-top:4mm;border-top:1px dashed black}
    h2{font-size:18pt;margin:0 0 1mm;break-after:avoid}
    .entry,tr{break-inside:avoid}.note{white-space:pre-wrap;font-weight:bold}.subtotal{margin-top:1.5mm;text-align:right;font-weight:bold;font-size:9.5pt}
    table{border-collapse:collapse;width:100%;table-layout:fixed;margin-top:2mm;font-size:9pt}
    thead{display:table-header-group;break-after:avoid}th,td{border:1px solid black;text-align:center;padding:1mm .4mm}
    .code,.name{width:14%}.color{width:10%}.total{width:6%}thead th{font-size:8pt}td:nth-child(n+4){font-weight:bold}
    @media screen{body{max-width:190mm;min-width:170mm;margin:auto;padding:4mm}thead{position:sticky;top:0;background:white}}
    ${separatePages ? '@media print{section+section{break-before:page;margin:0;padding:0;border:0}}' : ''}
  </style></head><body>${[...halls.values()].map(hallSection).join('')}</body></html>`;
}

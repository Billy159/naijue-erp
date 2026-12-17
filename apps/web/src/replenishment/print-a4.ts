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

export interface ReplenishmentA4TablePayload {
  readonly columns: readonly string[];
  readonly widthsRatio: readonly number[];
  readonly rows: readonly (readonly string[])[];
}

export interface ReplenishmentA4SectionPayload {
  readonly storeName: string;
  readonly entries: readonly { readonly summary: string; readonly note: string }[];
  readonly tables: readonly ReplenishmentA4TablePayload[];
  readonly subtotal: string;
}

export function formatReplenishSizeHeader(size: string): string {
  const s = size.trim();
  const slash = s.indexOf('/');
  if (slash > 0 && slash < s.length - 1) return `${s.slice(0, slash + 1)}\n${s.slice(slash + 1)}`;
  return s;
}

function tableWidthsRatio(sizeCount: number): readonly number[] {
  const code = 0.13, name = 0.12, color = 0.10, total = 0.06;
  const rem = 1 - code - name - color - total;
  const each = sizeCount > 0 ? rem / sizeCount : 0;
  return [code, name, color, ...Array.from({ length: sizeCount }, () => each), total];
}

function buildSectionTables(lines: readonly ReplenishmentLineDto[]): readonly ReplenishmentA4TablePayload[] {
  if (!lines.length) return [];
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
  const out: ReplenishmentA4TablePayload[] = [];
  for (const b of buckets.values()) {
    const sizes = b.declared ? [...b.declared, ...[...b.extraSizes].sort(cmpSize)] : [...b.extraSizes].sort(cmpSize);
    const rows = [...b.rows.values()];
    const bands = Math.ceil(sizes.length / 12);
    const width = Math.ceil(sizes.length / bands);
    for (let i = 0; i < sizes.length; i += width) {
      const band = sizes.slice(i, i + width);
      const columns = ['款号', '品名', '颜色/版型', ...band.map(formatReplenishSizeHeader), bands > 1 ? '小计' : '数量'];
      const tableRows = rows.map(row => {
        const fit = row.fitName && row.fitName !== '标准' && row.fitName !== '均码' ? `/${row.fitName}` : '';
        const subtotal = band.reduce((n, size) => n + (row.qtyBySize[size] ?? 0), 0);
        return [row.productCode, row.productName, row.colorName + fit, ...band.map(size => row.qtyDisplayBySize[size] ?? ''), subtotal ? String(subtotal) : ''];
      });
      out.push({ columns, widthsRatio: tableWidthsRatio(band.length), rows: tableRows });
    }
  }
  return out;
}

export function buildReplenishmentA4Sections(input: Order | readonly Order[]): readonly ReplenishmentA4SectionPayload[] {
  const halls = new Map<string, Order[]>();
  for (const order of 'id' in input ? [input] : input) {
    const orders = halls.get(order.hallId) ?? [];
    orders.push(order);
    halls.set(order.hallId, orders);
  }
  return [...halls.values()].map(orders => {
    const entries = orders.map(order => {
      const author = order.authorName?.trim() || '未填写';
      return {
        summary: `${order.number}　${author}　${formatBeijingTime(order.createdAt)}`,
        note: order.note ? `门店备注 / 辅料需求：${order.note}` : '',
      };
    });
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
    return {
      storeName: orders[0]!.storeName,
      entries,
      tables: buildSectionTables([...bySku.values()]),
      subtotal: storeTotal > 0 ? `门店小计　${storeTotal} 件` : '',
    };
  });
}

function renderTableHtml(table: ReplenishmentA4TablePayload): string {
  const cols = table.widthsRatio.map(r => `<col style="width:${(r * 100).toFixed(3)}%">`).join('');
  const header = table.columns.map((col, idx) => {
    const isSize = idx >= 3 && idx < table.columns.length - 1;
    const cls = isSize ? (col.includes('\n') ? ' class="sz sz-2"' : ' class="sz sz-1"') : '';
    return `<th scope="col"${cls}>${esc(col)}</th>`;
  }).join('');
  const body = table.rows.map(cells => `<tr><th scope="row">${esc(cells[0] ?? '')}</th>${cells.slice(1).map(v => `<td>${esc(v)}</td>`).join('')}</tr>`).join('');
  return `<table><colgroup>${cols}</colgroup><thead><tr>${header}</tr></thead><tbody>${body}</tbody></table>`;
}

export function buildReplenishmentA4PrintHtml(input: Order | readonly Order[], separatePages = false): string {
  const sections = buildReplenishmentA4Sections(input);
  const bodyHtml = sections.map(sec => {
    const meta = sec.entries.map(e => `<div class="entry"><div>${esc(e.summary)}</div>${e.note ? `<div class="note">${esc(e.note)}</div>` : ''}</div>`).join('');
    const tables = sec.tables.map(renderTableHtml).join('');
    const footer = sec.subtotal ? `<div class="subtotal">${esc(sec.subtotal)}</div>` : '';
    return `<section><h2>${esc(sec.storeName)}</h2>${meta}${tables}${footer}</section>`;
  }).join('');
  return `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><title>配货单</title><style>
    @page{size:A4 portrait;margin:10mm}
    *{box-sizing:border-box}
    body{margin:0;color:black;background:white;font:9.5pt/1.45 "PingFang SC","Microsoft YaHei",sans-serif;font-variant-numeric:tabular-nums}
    section{break-inside:avoid;page-break-inside:avoid}
    section+section{margin-top:6mm;padding-top:4mm;border-top:1px dashed black}
    h2{font-size:16pt;line-height:1.25;margin:0 0 1.2mm;break-after:avoid}
    .entry,tr{break-inside:avoid}.entry{font-size:9pt;line-height:1.45}.note{white-space:pre-wrap;font-weight:bold;margin-top:.5mm}.subtotal{margin-top:1.5mm;text-align:right;font-weight:bold;font-size:9.5pt}
    table{border-collapse:collapse;width:100%;table-layout:fixed;margin-top:2mm;font-size:8.5pt}
    thead{display:table-header-group;break-after:avoid}
    th,td{border:1px solid black;text-align:center;vertical-align:middle;padding:1.2mm .4mm;overflow-wrap:break-word;word-break:break-word}
    thead th{font-size:8pt;line-height:1.2;word-break:keep-all}
    thead th.sz{font-size:7.5pt;padding:1mm .2mm;white-space:pre-line;overflow-wrap:normal;word-break:keep-all}
    thead th.sz-1{white-space:nowrap}
    tbody td:nth-child(n+4){font-weight:bold}
    @media screen{html{background:#f2f3f5;padding:12px 0}body{width:210mm;min-height:297mm;margin:0 auto;padding:10mm;background:white;box-shadow:0 1px 4px rgba(0,0,0,.12)}}
    ${separatePages ? '@media print{section+section{break-before:page;page-break-before:always;margin:0;padding:0;border:0}}' : ''}
  </style></head><body>${bodyHtml}</body></html>`;
}

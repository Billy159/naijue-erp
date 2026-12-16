import { existsSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';
import { formatExactMoney, type WecomPosterData, type WecomPosterStoreRow } from '../../../packages/application/src/sales-performance-ports.ts';

const xml = (s: string) => s.replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' }[c]!));
const short = (s: string, n: number) => Array.from(s).length > n ? Array.from(s).slice(0, n - 1).join('') + '…' : s;
const yuan = (v: string, trimZero = false) => { const f = formatExactMoney(v), s = f.startsWith('-') ? `-¥${f.slice(1)}` : `¥${f}`; return trimZero ? s.replace(/\.00$/, '') : s; };
const estW = (s: string, fs: number) => Array.from(s).reduce((w, ch) => w + (ch.charCodeAt(0) > 255 ? fs : fs * 0.56), 0);
const txt = (x: number, y: number, fs: number, t: string, ex = '') => `<text x="${x}" y="${y}" font-size="${fs}" ${ex}>${xml(t)}</text>`;
let fontReady = false, brand: Promise<Buffer> | undefined;
function ensureFont(): void {
  if (fontReady) return;
  const here = dirname(fileURLToPath(import.meta.url));
  const font = [resolve(here, 'assets/fonts/NotoSansSC-Medium.otf'), resolve(here, '../assets/fonts/NotoSansSC-Medium.otf'), resolve('apps/api/assets/fonts/NotoSansSC-Medium.otf')].find(existsSync);
  if (!font) throw new Error('Wecom card Chinese font is missing');
  const config = `/tmp/naijue-wecom-fontconfig-${process.pid}.conf`;
  writeFileSync(config, `<?xml version="1.0"?><!DOCTYPE fontconfig SYSTEM "fonts.dtd"><fontconfig><dir>${xml(dirname(font))}</dir><cachedir>/tmp/naijue-wecom-fc-cache-${process.pid}</cachedir></fontconfig>`, { mode: 0o600 });
  process.env.FONTCONFIG_FILE = config; fontReady = true;
}
function storeChips(s: WecomPosterStoreRow, x0: number, y: number): string {
  const items: [string, string, string][] = [];
  if (s.mtdRank !== null) items.push(s.mtdIsNew ? [`本月第${s.mtdRank} · 新进榜`, '#E8F3FF', '#165DFF'] : s.mtdRankDelta && s.mtdRankDelta > 0 ? [`本月第${s.mtdRank} · 升${s.mtdRankDelta}位`, '#E8FFEA', '#009A29'] : s.mtdRankDelta && s.mtdRankDelta < 0 ? [`本月第${s.mtdRank} · 降${-s.mtdRankDelta}位`, '#FFF1F0', '#CB2634'] : [`本月第${s.mtdRank} · 持平`, '#F2F3F5', '#4E5969']);
  for (const [p, v] of [['比上月同期', s.momPct], ['比去年同月', s.yoyPct]] as const) items.push(v ? [`${p} ${v}`, v.startsWith('-') ? '#FFF1F0' : '#E8FFEA', v.startsWith('-') ? '#CB2634' : '#009A29'] : [`${p} 暂无`, '#F7F8FA', '#86909C']);
  let x = x0, out = '';
  for (const [label, bg, fg] of items) { const w = Math.ceil(estW(label, 18)) + 20; out += `<rect x="${x}" y="${y}" width="${w}" height="32" rx="7" fill="${bg}"/>${txt(x + w / 2, y + 22, 18, label, `text-anchor="middle" font-weight="bold" fill="${fg}"`)}`; x += w + 8; }
  return out;
}
export async function renderWecomMobilePosterPng(d: WecomPosterData): Promise<Buffer> {
  ensureFont();
  const W = 750, parts: string[] = [], modeShort = { DAY: '日报', WEEK: '周报', MONTH: '月报' }[d.mode], modePrefix = { DAY: '今日', WEEK: '本周', MONTH: '本月' }[d.mode], hasReturn = !/^-?0\.00$/.test(d.returnAmount), zeroCount = Math.max(0, d.retailTotalCount - d.retailActiveCount);
  let y = 20; const heroH = d.mtdCompact ? 416 : 362;
  const badgeW = Math.min(250, Math.max(150, Math.ceil(estW(d.dateBadge, 20)) + 28)), bigMoney = yuan(d.netSalesAmount), bigFs = Math.min(66, Math.max(36, Math.floor(490 / Math.max(bigMoney.length, 7))));
  parts.push(`<rect x="22" y="${y}" width="706" height="${heroH}" rx="20" fill="#FFFFFF" stroke="#E2E7F0" stroke-width="1.5"/><path d="M42 ${y} H708 A20 20 0 0 1 728 ${y + 20} V${y + 10} H22 V${y + 20} A20 20 0 0 1 42 ${y} Z" fill="#165DFF"/><rect x="46" y="${y + 28}" width="30" height="30" rx="7" fill="#165DFF"/>${txt(61, y + 50, 19, '杰', 'text-anchor="middle" font-weight="bold" fill="#FFFFFF"')}${txt(86, y + 51, 22, `杰威亚服饰 · 业绩${modeShort}`, 'font-weight="bold" fill="#1D2129"')}<rect x="${704 - badgeW}" y="${y + 26}" width="${badgeW}" height="34" rx="17" fill="#F2F3F5"/>${txt(704 - badgeW / 2, y + 49, 20, d.dateBadge, 'text-anchor="middle" font-weight="bold" fill="#4E5969"')}${txt(46, y + 96, 21, '全公司净销售额', 'fill="#6B7280"')}${txt(46, y + 168, bigFs, bigMoney, 'font-weight="bold" fill="#111827"')}`);
  if (d.periodDeltaPct) { const down = d.periodDeltaPct.startsWith('-'), dTxt = `${down ? '▼' : '▲'} ${d.periodDeltaLabel} ${d.periodDeltaPct}`, dw = Math.min(240, Math.ceil(estW(dTxt, 20)) + 26); parts.push(`<rect x="${704 - dw}" y="${y + 124}" width="${dw}" height="40" rx="10" fill="${down ? '#FFF1F0' : '#E8FFEA'}" stroke="${down ? '#FFCCC7' : '#B7EB8F'}" stroke-width="1"/>${txt(704 - dw / 2, y + 151, 20, dTxt, `text-anchor="middle" font-weight="bold" fill="${down ? '#CF1322' : '#009A29'}"`)}`); }
  const hqLine = d.hqSummary ? `门店 ${yuan(d.retailNetSalesAmount, true)} + 总仓 ${yuan(d.hqSummary.netSalesAmount, true)} · ` : '', socksLine = BigInt(d.socksNetQty) !== 0n ? ` + 袜子 ${d.socksNetQty} 双` : '', my = y + 258, salesStr = yuan(d.salesAmount, true), retStr = yuan(d.returnAmount, true), mFs = Math.min(32, Math.max(24, Math.floor(295 / Math.max(salesStr.length, retStr.length, 7))));
  parts.push(`${txt(46, y + 206, 20, `${hqLine}主装 ${d.mainNetQty} 件${d.mainUnitAvgPrice ? `（均价 ¥${d.mainUnitAvgPrice}）` : ''}${socksLine}`, 'fill="#4E5969"')}<line x1="46" y1="${y + 226}" x2="704" y2="${y + 226}" stroke="#F0F2F5" stroke-width="1.5"/>${txt(46, my, 19, `${modePrefix}销售`, 'fill="#86909C"')}${txt(46, my + 42, mFs, salesStr, 'font-weight="bold" fill="#1D2129"')}${txt(46, my + 72, 18, `售 ${d.salesQty} 件`, 'fill="#86909C"')}<line x1="262" y1="${y + 240}" x2="262" y2="${y + 340}" stroke="#F0F2F5" stroke-width="1.5"/>${txt(284, my, 19, `${modePrefix}退货`, 'fill="#86909C"')}${txt(284, my + 42, mFs, retStr, `font-weight="bold" fill="${hasReturn ? '#E53935' : '#86909C'}"`)}${txt(284, my + 72, 18, hasReturn ? `退 ${d.returnQty} 件${d.returnRatePct ? ` · ${d.returnRatePct}` : ''}` : '零退货', `fill="${hasReturn ? '#E53935' : '#86909C'}"`)}<line x1="496" y1="${y + 240}" x2="496" y2="${y + 340}" stroke="#F0F2F5" stroke-width="1.5"/>${txt(518, my, 19, '门店开单', 'fill="#86909C"')}${txt(518, my + 42, 32, `${d.retailActiveCount} / ${d.retailTotalCount}`, 'font-weight="bold" fill="#165DFF"')}${txt(518, my + 72, 18, `${zeroCount} 厅挂零`, 'fill="#86909C"')}`);
  if (d.mtdCompact) { const sy = y + 360, mtdText = d.mtdCompact.startsWith('-') ? `-¥${d.mtdCompact.slice(1)}` : `¥${d.mtdCompact}`, mtdCmp = [d.mtdMomPct ? `比上月同期 ${d.mtdMomPct}` : '', d.mtdYoyPct ? `比去年同月 ${d.mtdYoyPct}` : ''].filter(Boolean).join(' · '); parts.push(`<path d="M22 ${sy} H728 V${y + heroH - 20} A20 20 0 0 1 708 ${y + heroH} H42 A20 20 0 0 1 22 ${y + heroH - 20} Z" fill="#F7F8FA"/><line x1="22" y1="${sy}" x2="728" y2="${sy}" stroke="#EDF0F5" stroke-width="1.5"/>${txt(46, sy + 36, 20, `本月累计 ${mtdText}`, 'font-weight="bold" fill="#111827"')}${mtdCmp ? txt(704, sy + 36, 20, mtdCmp, 'text-anchor="end" font-weight="bold" fill="#4E5969"') : ''}`); }
  y += heroH + 20;
  if (d.zeroStreakAlerts.length || d.highReturnAlerts.length) {
    const lines: [string, string, string, string][] = [];
    if (d.zeroStreakAlerts.length) lines.push(['连挂≥3天', '#FFE7BA', '#AD4E00', d.zeroStreakAlerts.slice(0, 3).map(a => `${a.hallName}(${a.zeroDays}天)`).join('、') + (d.zeroStreakAlerts.length > 3 ? ` 等${d.zeroStreakAlerts.length}厅` : '')]);
    if (d.highReturnAlerts.length) lines.push(['大额退货', '#FFCCC7', '#CF1322', d.highReturnAlerts.slice(0, 2).map(a => `${a.hallName}${a.isHq ? '(总仓)' : ''} 退${yuan(a.returnAmount, true)}(${a.returnQty}件)`).join('、')]);
    const boxH = 68 + lines.length * 46;
    parts.push(`<rect x="22" y="${y}" width="706" height="${boxH}" rx="16" fill="#FFFBF4" stroke="#FFD591" stroke-width="1.5"/><rect x="22" y="${y}" width="7" height="${boxH}" rx="3" fill="#FA8C16"/>${txt(46, y + 40, 24, '重点预警', 'font-weight="bold" fill="#AD4E00"')}${txt(704, y + 39, 19, '连挂 & 退货', 'text-anchor="end" fill="#D46B08"')}` + lines.map(([tag, bg, fg, c], idx) => `<rect x="46" y="${y + 62 + idx * 46}" width="102" height="30" rx="7" fill="${bg}"/>${txt(97, y + 83 + idx * 46, 18, tag, `text-anchor="middle" font-weight="bold" fill="${fg}"`)}${txt(160, y + 84 + idx * 46, 21, short(c, 27), 'fill="#1D2129"')}`).join(''));
    y += boxH + 22;
  }
  parts.push(`${txt(26, y + 26, 26, `有业绩门店排行（全部 ${d.stores.length} 厅）`, 'font-weight="bold" fill="#1D2129"')}${txt(724, y + 25, 19, '不含总仓与已闭店', 'text-anchor="end" fill="#86909C"')}<rect x="22" y="${y + 42}" width="706" height="44" rx="10" fill="#E8F3FF"/>${txt(38, y + 71, 19, '口径：下方为本月截至当日对比上月同期、去年同月及在营门店排名变化', 'fill="#165DFF"')}`);
  y += 100;
  if (d.stores.length === 0) { parts.push(`<rect x="22" y="${y}" width="706" height="100" rx="14" fill="#FFFFFF" stroke="#E5E8EF"/>${txt(375, y + 58, 23, '本期暂无零售门店开单记录', 'text-anchor="middle" fill="#86909C"')}`); y += 116; }
  else for (let i = 0; i < d.stores.length; i++) {
    const s = d.stores[i]!, cy = y, barW = Math.round(666 * s.sharePct / 100), mVal = yuan(s.netSalesAmount, true), qTxt = `${s.netQty}件`, qW = Math.ceil(estW(qTxt, 20));
    const retPill = !/^-?0\.00$/.test(s.returnAmount) ? (() => { const rb = `退${yuan(s.returnAmount, true)}`, rx = 86 + Math.ceil(estW(short(s.hallName, 11), 25)) + 12, rw = Math.ceil(estW(rb, 17)) + 16; return rx + rw < 510 ? `<rect x="${rx}" y="${cy + 19}" width="${rw}" height="28" rx="6" fill="#FFF1F0" stroke="#FFA39E"/>${txt(rx + rw / 2, cy + 39, 17, rb, 'text-anchor="middle" font-weight="bold" fill="#CF1322"')}` : ''; })() : '';
    parts.push(`<rect x="22" y="${cy}" width="706" height="148" rx="14" fill="#FFFFFF" stroke="#E5E8EF"/><rect x="42" y="${cy + 16}" width="34" height="34" rx="9" fill="${i < 3 ? '#E8F3FF' : '#F2F3F5'}"/>${txt(59, cy + 40, 20, String(i + 1), `text-anchor="middle" font-weight="bold" fill="${i < 3 ? '#165DFF' : '#4E5969'}"`)}${txt(86, cy + 41, 25, short(s.hallName, 11), 'font-weight="bold" fill="#1D2129"')}${retPill}${txt(708, cy + 41, 20, qTxt, 'text-anchor="end" fill="#86909C"')}${txt(708 - qW - 10, cy + 42, 28, mVal, `text-anchor="end" font-weight="bold" fill="${s.netSalesAmount.startsWith('-') ? '#CB2634' : '#111827'}"`)}<rect x="42" y="${cy + 64}" width="666" height="14" rx="7" fill="#F0F2F5"/>${barW > 0 ? `<rect x="42" y="${cy + 64}" width="${Math.max(16, barW)}" height="14" rx="7" fill="${s.highReturn ? '#F53F3F' : '#165DFF'}"/>` : ''}${storeChips(s, 42, cy + 96)}`);
    y += 159;
  }
  if (d.zeroHalls.length > 0) {
    y += 12; parts.push(`${txt(26, y + 26, 26, `${modePrefix}零业绩门店（全部 ${d.zeroHalls.length} 厅）`, 'font-weight="bold" fill="#1D2129"')}${txt(724, y + 25, 19, '红框为连挂 ≥3 天', 'text-anchor="end" fill="#86909C"')}`); y += 42;
    for (let i = 0; i < d.zeroHalls.length; i += 2) {
      for (let col = 0; col < 2; col++) { const z = d.zeroHalls[i + col]; if (!z) continue; const zx = col === 0 ? 22 : 381, danger = z.zeroDays !== null && z.zeroDays >= 3, dTxt = z.zeroDays === null ? `${modePrefix}挂零` : danger ? `连挂 ${z.zeroDays} 天` : `挂零 ${z.zeroDays} 天`; parts.push(`<rect x="${zx}" y="${y}" width="347" height="58" rx="12" fill="${danger ? '#FFF2F0' : '#FFFFFF'}" stroke="${danger ? '#FFCCC7' : '#E5E8EF'}" stroke-width="1.5"/>${txt(zx + 16, y + 36, 21, short(z.hallName, 9), `font-weight="${danger ? 'bold' : 'normal'}" fill="${danger ? '#CF1322' : '#1D2129'}"`)}${txt(zx + 331, y + 36, 18, dTxt, `text-anchor="end" font-weight="bold" fill="${danger ? '#CF1322' : '#86909C'}"`)}`); }
      y += 69;
    }
  }
  if (d.hqSummary) { y += 10; const hqTxt = `${d.hqSummary.hallName} 净${yuan(d.hqSummary.netSalesAmount, true)}（售${yuan(d.hqSummary.salesAmount, true)} 退${yuan(d.hqSummary.returnAmount, true)} · ${d.hqSummary.netQty}件）`; parts.push(`<rect x="22" y="${y}" width="706" height="56" rx="12" fill="#FFFFFF" stroke="#C9CDD4" stroke-dasharray="6,4" stroke-width="1.5"/><rect x="38" y="${y + 13}" width="168" height="30" rx="6" fill="#F2F3F5"/>${txt(122, y + 34, 16, '总仓 · 不参与门店排行', 'text-anchor="middle" font-weight="bold" fill="#4E5969"')}${txt(218, y + 35, 18, short(hqTxt, 42), 'fill="#1D2129"')}`); y += 72; }
  const H = y + 54; parts.push(txt(375, H - 22, 19, `${d.cutoffLabel} · 杰威亚服饰 ERP`, 'text-anchor="middle" fill="#86909C"'));
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" font-family="Noto Sans SC"><rect width="${W}" height="${H}" fill="#F2F4F8"/>${parts.join('')}</svg>`;
  const svgBuf = Buffer.from(svg), MAX_BYTES = 1_900_000;
  let out = await sharp(svgBuf, { density: 144 }).png({ compressionLevel: 9, palette: true, quality: 92 }).toBuffer();
  if (out.byteLength <= MAX_BYTES) return out;
  for (const [density, quality] of [[120, 86], [108, 76], [96, 66], [80, 56]] as const) { out = await sharp(svgBuf, { density }).jpeg({ quality, mozjpeg: true }).toBuffer(); if (out.byteLength <= MAX_BYTES) return out; }
  throw new Error(`Wecom poster image exceeded 2MB limit (${out.byteLength} bytes)`);
}
export function renderWecomBrandIconPng(): Promise<Buffer> { ensureFont(); return brand ??= sharp(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="128" height="128"><rect width="128" height="128" rx="24" fill="#165DFF"/><text x="64" y="91" text-anchor="middle" font-family="Noto Sans SC" font-weight="bold" font-size="80" fill="white">杰</text></svg>')).png({ compressionLevel: 9 }).toBuffer().catch(err => { brand = undefined; throw err; }); }
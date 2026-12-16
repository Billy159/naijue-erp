import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto';
import { deflateRawSync, inflateRawSync } from 'node:zlib';
import { existsSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';
import { formatExactMoney, type WecomCardBannerData } from '../../../packages/application/src/sales-performance-ports.ts';

const keyFor = (url: string) => createHash('sha256').update('naijue-wecom-card-image-v1:' + url).digest();
const xml = (s: string) => s.replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' }[c]!));
const short = (s: string, n: number) => Array.from(s).length > n ? Array.from(s).slice(0, n - 1).join('') + '…' : s;
const formatYuan = (formatted: string) => formatted.startsWith('-') ? `-¥${formatted.slice(1)}` : `¥${formatted}`;
let fontReady = false, brand: Promise<Buffer> | undefined;
const cache = new Map<string, Buffer>();
function ensureFont(): void {
  if (fontReady) return;
  const here = dirname(fileURLToPath(import.meta.url));
  const font = [resolve(here, 'assets/fonts/NotoSansSC-Medium.otf'), resolve(here, '../assets/fonts/NotoSansSC-Medium.otf'), resolve('apps/api/assets/fonts/NotoSansSC-Medium.otf')].find(existsSync);
  if (!font) throw new Error('Wecom card Chinese font is missing');
  const config = `/tmp/naijue-wecom-fontconfig-${process.pid}.conf`;
  writeFileSync(config, `<?xml version="1.0"?><!DOCTYPE fontconfig SYSTEM "fonts.dtd"><fontconfig><dir>${xml(dirname(font))}</dir><cachedir>/tmp/naijue-wecom-fc-cache-${process.pid}</cachedir></fontconfig>`, { mode: 0o600 });
  process.env.FONTCONFIG_FILE = config; fontReady = true;
}
function validBanner(value: unknown): value is WecomCardBannerData {
  if (!value || typeof value !== 'object') return false;
  const d = value as WecomCardBannerData, text = (v: unknown, max = 100): v is string => typeof v === 'string' && v.length <= max && !/[\u0000-\u001f]/.test(v);
  const money = (v: unknown) => text(v, 48) && /^-?\d{1,36}\.\d{2}$/.test(v), pct = (v: unknown) => v === null || (text(v, 48) && /^[+-]?\d{1,36}\.\d%$/.test(v)), count = (v: unknown) => Number.isSafeInteger(v) && Number(v) >= 0;
  return ['DAY', 'WEEK', 'MONTH'].includes(d.mode) && text(d.displayLabel) && money(d.netSalesAmount) && money(d.returnAmount) && pct(d.returnRatePct) && pct(d.deltaPct) && count(d.activeHallCount) && count(d.totalHallCount) && d.activeHallCount <= d.totalHallCount && (d.mtdCompact === null || text(d.mtdCompact, 64)) && Array.isArray(d.bars) && d.bars.length <= 6 && d.bars.every(b => b && text(b.name, 80) && text(b.netMinor, 40) && /^-?\d+$/.test(b.netMinor) && text(b.netFormatted, 64) && /^-?[\d,]+\.\d{2}$/.test(b.netFormatted) && Number.isFinite(b.sharePct) && b.sharePct >= 0 && b.sharePct <= 100 && typeof b.highReturn === 'boolean');
}
export function encryptCardBannerToken(data: WecomCardBannerData, webhookUrl: string): string {
  if (!webhookUrl || !validBanner(data)) throw new Error('Invalid card banner');
  const compact = [1, data.mode, data.displayLabel, data.netSalesAmount, data.returnAmount, data.returnRatePct, data.activeHallCount, data.totalHallCount, data.mtdCompact, data.deltaPct, data.bars.map(b => [b.name, b.netMinor, b.netFormatted, b.sharePct, b.highReturn])];
  const iv = randomBytes(12), cipher = createCipheriv('aes-256-gcm', keyFor(webhookUrl), iv), encrypted = Buffer.concat([cipher.update(deflateRawSync(Buffer.from(JSON.stringify(compact), 'utf8'))), cipher.final()]);
  const token = Buffer.concat([iv, cipher.getAuthTag(), encrypted]).toString('base64url');
  if (token.length > 2048) throw new Error('Card banner token too large');
  return token;
}
export function decryptCardBannerToken(token: string, webhookUrl: string): WecomCardBannerData | null {
  try {
    if (!webhookUrl || token.length < 40 || token.length > 2048 || !/^[A-Za-z0-9_-]+$/.test(token)) return null;
    const raw = Buffer.from(token, 'base64url'); if (raw.toString('base64url') !== token) return null;
    const cipher = createDecipheriv('aes-256-gcm', keyFor(webhookUrl), raw.subarray(0, 12)); cipher.setAuthTag(raw.subarray(12, 28));
    const a: unknown = JSON.parse(inflateRawSync(Buffer.concat([cipher.update(raw.subarray(28)), cipher.final()]), { maxOutputLength: 16 * 1024 }).toString('utf8'));
    if (!Array.isArray(a) || a.length !== 11 || a[0] !== 1 || !Array.isArray(a[10])) return null;
    const d: unknown = { mode: a[1], displayLabel: a[2], netSalesAmount: a[3], returnAmount: a[4], returnRatePct: a[5], activeHallCount: a[6], totalHallCount: a[7], mtdCompact: a[8], deltaPct: a[9], bars: a[10].map((b: unknown) => { if (!Array.isArray(b) || b.length !== 5) throw new Error('Invalid bar'); return { name: b[0], netMinor: b[1], netFormatted: b[2], sharePct: b[3], highReturn: b[4] }; }) };
    return validBanner(d) ? d : null;
  } catch { return null; }
}
export async function renderWecomCardBannerPng(data: WecomCardBannerData): Promise<Buffer> {
  if (!validBanner(data)) throw new Error('Invalid card banner');
  const key = JSON.stringify(data), hit = cache.get(key); if (hit) { cache.delete(key); cache.set(key, hit); return hit; }
  ensureFont();
  const money = formatYuan(formatExactMoney(data.netSalesAmount)), fontSize = Math.min(64, Math.max(26, Math.floor(660 / Math.max(money.length, 6))));
  const returned = !/^-?0\.00$/.test(data.returnAmount), pill = returned ? `退 ${formatYuan(formatExactMoney(data.returnAmount))}${data.returnRatePct ? ` · ${data.returnRatePct}` : ''}` : '本期零退货';
  const mtdDisplay = data.mtdCompact ? (data.mtdCompact.startsWith('-') ? `-¥${data.mtdCompact.slice(1)}` : `¥${data.mtdCompact}`) : null;
  const meta = `${data.activeHallCount} / ${data.totalHallCount} 厅开单${mtdDisplay ? ` · 月累 ${mtdDisplay}` : data.deltaPct ? ` · 较上期 ${data.deltaPct}` : ''}`;
  const text = (x: number, y: number, size: number, content: string, extra = '') => `<text x="${x}" y="${y}" font-size="${size}" ${extra}>${xml(content)}</text>`;
  const pillFont = Math.min(22, Math.max(16, Math.floor(420 / Math.max(pill.length, 8)))), pillWidth = Math.min(390, Math.max(196, Math.ceil(pill.length * pillFont * 0.72) + 46)), pillX = 1000 - pillWidth;
  const rows = data.bars.map((b, i) => { const y = 356 + i * 64, barW = Math.round(450 * b.sharePct) / 100, valStr = formatYuan(b.netFormatted), valSize = Math.min(24, Math.max(17, Math.floor(220 / Math.max(valStr.length, 5)))); return text(40, y, 24, `${i + 1}. ${short(b.name, 9)}`, 'fill="#1D2129"') + `<rect x="330" y="${y - 18}" width="450" height="20" rx="10" fill="#F2F3F5"/>` + (barW > 0 ? `<rect x="330" y="${y - 18}" width="${Math.max(14, barW)}" height="20" rx="10" fill="${b.highReturn ? '#F53F3F' : '#165DFF'}"/>` : '') + text(1000, y, valSize, valStr, `text-anchor="end" font-weight="bold" fill="${b.netFormatted.startsWith('-') ? '#CB2634' : '#1D2129'}"`); }).join('');
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="1040" height="748"><defs><linearGradient id="blue" x1="0%" y1="0%" x2="100%" y2="100%"><stop offset="0%" stop-color="#165DFF"/><stop offset="100%" stop-color="#0E42D2"/></linearGradient></defs><rect width="1040" height="748" fill="#FFFFFF"/><rect width="1040" height="236" fill="url(#blue)"/><g font-family="Noto Sans SC" fill="#FFFFFF">${text(40, 62, 24, '全公司净销售额', 'fill-opacity="0.88"')}${text(40, 146, fontSize, money, 'font-weight="bold"')}${text(40, 198, 21, data.displayLabel, 'fill-opacity="0.82"')}<rect x="${pillX}" y="42" width="${pillWidth}" height="52" rx="26" fill="${returned ? '#FF4D4F' : '#00B42A'}" fill-opacity="0.28" stroke="${returned ? '#FFA39E' : '#B7EB8F'}" stroke-opacity="0.6" stroke-width="1.5"/>${text(pillX + pillWidth / 2, 76, pillFont, pill, 'text-anchor="middle" font-weight="bold"')}${text(1000, 154, Math.min(23, Math.max(17, Math.floor(540 / Math.max(meta.length, 10)))), meta, 'text-anchor="end" fill-opacity="0.94"')}</g><g font-family="Noto Sans SC">${text(40, 290, 21, data.bars.some(b => b.highReturn) ? '前 6 名净销售额占比（红条含大额退货）' : '前 6 名净销售额占比', 'fill="#86909C"')}${text(1000, 290, 21, '净销售额', 'text-anchor="end" fill="#86909C"')}<line x1="40" y1="310" x2="1000" y2="310" stroke="#F2F3F5" stroke-width="2"/>${rows || text(520, 510, 28, '本期暂无已审核销售记录', 'text-anchor="middle" fill="#86909C"')}</g></svg>`;
  const png = await sharp(Buffer.from(svg)).png({ compressionLevel: 9 }).toBuffer();
  cache.set(key, png); while (cache.size > 32) cache.delete(cache.keys().next().value!); return png;
}
export function renderWecomBrandIconPng(): Promise<Buffer> {
  ensureFont();
  return brand ??= sharp(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="128" height="128"><rect width="128" height="128" rx="24" fill="#165DFF"/><text x="64" y="91" text-anchor="middle" font-family="Noto Sans SC" font-weight="bold" font-size="80" fill="white">杰</text></svg>')).png({ compressionLevel: 9 }).toBuffer().catch(err => { brand = undefined; throw err; });
}
import type { GarmentScope } from './api.ts';

export interface SizeReferenceEntry {
  readonly offlineModel: string;
  readonly offlineSpec: string;
}

const MEN_TOP_HEIGHTS = [
  ['160', 'XS', '44', 80], ['165', 'S', '46', 84], ['170', 'M', '48', 88], ['175', 'L', '50', 92], ['180', 'XL', '52', 96],
  ['185', '2XL', '54', 100], ['190', '3XL', '56', 104], ['195', '4XL', '58', 108], ['200', '5XL', '60', 112], ['205', '6XL', '62', 116],
] as const;
const MEN_BOTTOM_BY_HEIGHT_A: Readonly<Record<string, readonly [string, string]>> = {
  '160': ['160/70A', '42'], '165': ['165/74A', '44'], '170': ['170/78A', '46'], '175': ['175/82A', '48'], '180': ['180/86A', '50'],
  '185': ['185/92A', '52'], '190': ['190/98A', '54'], '195': ['195/102A', '56'], '200': ['200/106A', '58'], '205': ['205/110A', '60'],
};
const MEN_BOTTOM_BY_HEIGHT_B: Readonly<Record<string, readonly [string, string]>> = {
  '160': ['160/72B', '42'], '165': ['165/76B', '44'], '170': ['170/80B', '46'], '175': ['175/84B', '48'], '180': ['180/88B', '50'],
  '185': ['185/92B', '52'], '190': ['190/96B', '54'], '195': ['195/100B', '56'], '200': ['200/104B', '58'], '205': ['205/108B', '60'],
};
const MEN_BOTTOM_BY_HEIGHT_C: Readonly<Record<string, readonly [string, string]>> = {
  '160': ['160/74C', '42'], '165': ['165/78C', '44'], '170': ['170/82C', '46'], '175': ['175/86C', '48'], '180': ['180/90C', '50'],
  '185': ['185/94C', '52'], '190': ['190/98C', '54'], '195': ['195/102C', '56'], '200': ['200/106C', '58'], '205': ['205/110C', '60'],
};
const MEN_PANTS_NUMERIC: Readonly<Record<string, string>> = {
  '29': '165/72A', '30': '170/76A', '31': '175/80A', '32': '175/84A', '33': '175/86A', '34': '175/90B',
  '35': '180/94B', '36': '180/98B', '38': '185/104C', '40': '190/110C', '42': '185/106B',
};
const WOMEN_SIZES = [
  ['150', 'XS', 76, 60], ['155', 'S', 80, 64], ['160', 'M', 84, 68], ['165', 'L', 88, 72], ['170', 'XL', 92, 76],
  ['175', '2XL', 96, 80], ['180', '3XL', 100, 84], ['185', '4XL', 104, 88], ['190', '5XL', 108, 92], ['195', '6XL', 112, 96],
] as const;

type FitGrade = 'A' | 'B' | 'C' | 'D';

function detectFitGrade(fitName: string): FitGrade {
  const f = fitName.trim().toUpperCase();
  if (!f) return 'A';
  if (/(^|[^A-Z])D(版|型)?($|[^A-Z])/.test(f)) return 'D';
  if (/(^|[^A-Z])C(版|型)?($|[^A-Z])/.test(f)) return 'C';
  if (/(^|[^A-Z])B(版|型)?($|[^A-Z])/.test(f) || f.includes('大版') || f.includes('肥') || f.includes('宽')) return 'B';
  return 'A';
}

function normalizeSizeToken(sizeName: string): { readonly height: string | null; readonly alpha: string | null; readonly num: string | null; readonly chest: string | null } | null {
  const raw = sizeName.trim().toUpperCase();
  if (!raw || raw.includes('无尺码') || raw === '均码') return null;
  const parts = raw.split('/').map(s => s.trim());
  if (parts.length === 0 || parts.some(p => !p)) return null;
  let height: string | null = null, alpha: string | null = null, num: string | null = null, chest: string | null = null;
  for (const part of parts) {
    if (/^(150|155|160|165|170|175|180|185|190|195|200|205)$/.test(part)) { if (height !== null) return null; height = part; }
    else if (/^(XS|S|M|L|XL|2XL|3XL|4XL|5XL|6XL)$/.test(part)) { if (alpha !== null) return null; alpha = part; }
    else if (/^\d{2}$/.test(part)) { if (num !== null) return null; num = part; }
    else if (/^(100|105|110|115|120|125|130|135|140|145)$/.test(part)) { if (chest !== null) return null; chest = part; }
    else return null;
  }
  return { height, alpha, num, chest };
}

export function lookupExcelStandardSize(sizeGroupName: string, fitName: string, garmentScope: GarmentScope, sizeName: string): SizeReferenceEntry | null {
  const grp = sizeGroupName.trim();
  const garmentToken = '(?:西服裤|西装裤|针织裤|牛仔裤|休闲裤|运动裤|长裤|短裤|裤子|裤装|裤|下装|半身裙|连衣裙|裙装|裙子|裙|上衣|上装|西服|西装|衬衫|外套|夹克|大衣|毛衣|针织衫|T恤|卫衣|马甲)';
  const allowedGroupRe = new RegExp(`^(?:男装|女装|男士|女士|男|女)(?:${garmentToken}(?:[/、·\\-\\s]+${garmentToken})*)?(?:尺码组|尺码|码组|码|组)?$`);
  if (!allowedGroupRe.test(grp)) return null;
  const hasMen = grp.startsWith('男');
  const hasWomen = grp.startsWith('女');
  const normalizedGrp = grp.replace(/西服裤|西装裤|针织裤/g, '裤');
  const hasBottom = /(裤|下装|裙)/.test(normalizedGrp);
  const hasTop = /(上衣|上装|西服|西装|衬衫|外套|夹克|大衣|毛衣|针织衫|T恤|卫衣|马甲)/.test(normalizedGrp);
  if (!grp.startsWith('男装') && !grp.startsWith('女装') && !hasTop && !hasBottom) return null;
  if (hasBottom && !hasTop && garmentScope === 'TOP') return null;
  if (hasTop && !hasBottom && garmentScope === 'BOTTOM') return null;
  if (hasTop === hasBottom && garmentScope === 'ALL') return null;
  const isWomenGroup = hasWomen;
  const isMenPantsGroup = hasMen && hasBottom && !hasTop;

  const grade = detectFitGrade(fitName);
  const tok = normalizeSizeToken(sizeName);
  if (!tok || tok.chest) return null;

  // 1. 女装（上装胸围与下装腰围不同，仅支持 A/B/C 版且需明确选择上装或下装）
  if (isWomenGroup) {
    if (garmentScope === 'ALL' || grade === 'D' || tok.num) return null;
    const row = WOMEN_SIZES.find(([h, a]) => (!tok.height || h === tok.height) && (!tok.alpha || a === tok.alpha));
    if (!row) return null;
    const [h, a, topBase, bottomBase] = row;
    const step = grade === 'C' ? 4 : grade === 'B' ? 2 : 0;
    const base = garmentScope === 'BOTTOM' ? bottomBase : topBase;
    return { offlineModel: `${h}/${base + step}${grade}`, offlineSpec: a };
  }

  // 2. 男装裤子（29–40 / 42 数字码）与按身高档下装（旧西裤 801–830）
  if (isMenPantsGroup || garmentScope === 'BOTTOM') {
    if (tok.num && !tok.height && !tok.alpha && MEN_PANTS_NUMERIC[tok.num]) {
      return { offlineModel: MEN_PANTS_NUMERIC[tok.num]!, offlineSpec: tok.num };
    }
    if (tok.height && !tok.num) {
      if (grade === 'D') return null;
      const topRow = MEN_TOP_HEIGHTS.find(([h, a]) => h === tok.height && (!tok.alpha || a === tok.alpha));
      if (!topRow) return null;
      const table = grade === 'C' ? MEN_BOTTOM_BY_HEIGHT_C : grade === 'B' ? MEN_BOTTOM_BY_HEIGHT_B : MEN_BOTTOM_BY_HEIGHT_A;
      const hit = table[tok.height];
      if (hit) return { offlineModel: hit[0], offlineSpec: hit[1] };
    }
    return null;
  }

  // 3. 男装上衣（160/XS–205/6XL 或 44–62，按 A/B/C/D 版型胸围 +4cm 递增；多段尺码需一致）
  const row = MEN_TOP_HEIGHTS.find(([h, a, eu]) =>
    (!tok.height || h === tok.height) && (!tok.alpha || a === tok.alpha) && (!tok.num || eu === tok.num),
  );
  if (row) {
    const [h, , eu, chestA] = row;
    const offset = grade === 'D' ? 12 : grade === 'C' ? 8 : grade === 'B' ? 4 : 0;
    return { offlineModel: `${h}/${chestA + offset}${grade}`, offlineSpec: eu };
  }

  return null;
}

export type StandardSizePresetId = 'MEN_TOP_STD' | 'MEN_TOP_ALPHA' | 'MEN_KNIT_CHEST' | 'MEN_SUIT_42' | 'MEN_PANTS_EURO' | 'MEN_PANTS_INCH' | 'MEN_SHIRT' | 'WOMEN_TOP' | 'WOMEN_PANTS';
export const STANDARD_SIZE_PRESETS: readonly { readonly id: StandardSizePresetId; readonly label: string }[] = [
  { id: 'MEN_TOP_STD', label: '男上装/西服标准 (44~62)' }, { id: 'MEN_TOP_ALPHA', label: '男上装 · 字母码 (XS~6XL)' },
  { id: 'MEN_KNIT_CHEST', label: '男毛衫 · 胸围号 (100~145)' }, { id: 'MEN_SUIT_42', label: '男西服老组 (42~60)' },
  { id: 'MEN_PANTS_EURO', label: '男西裤 · 欧码 (42~60)' }, { id: 'MEN_PANTS_INCH', label: '男西裤 · 英寸码 (29~40)' },
  { id: 'MEN_SHIRT', label: '男衬衫 · 领围 (37~46)' }, { id: 'WOMEN_TOP', label: '女上装 (150/XS~195/6XL)' }, { id: 'WOMEN_PANTS', label: '女裤装 (150/XS~195/6XL)' },
];
const MEN_SHIRT_BASE = 37;
export function lookupStandardPresetSize(presetId: StandardSizePresetId, fitName: string, sizeName: string): SizeReferenceEntry | null {
  const grade = detectFitGrade(fitName), tok = normalizeSizeToken(sizeName);
  if (!tok) return null;
  if (tok.chest && presetId !== 'MEN_KNIT_CHEST') return null;
  if (presetId === 'WOMEN_TOP' || presetId === 'WOMEN_PANTS') {
    if (grade === 'D' || tok.num) return null;
    const row = WOMEN_SIZES.find(([h, a]) => (!tok.height || h === tok.height) && (!tok.alpha || a === tok.alpha));
    if (!row) return null;
    const [h, a, topBase, bottomBase] = row, step = grade === 'C' ? 4 : grade === 'B' ? 2 : 0;
    return { offlineModel: `${h}/${(presetId === 'WOMEN_PANTS' ? bottomBase : topBase) + step}${grade}`, offlineSpec: a };
  }
  if (presetId === 'MEN_PANTS_INCH') {
    const fn = fitName.trim().toUpperCase();
    if (fn && !/^(A|A版|A型|标准|标准版|通用|常规|无版型)$/.test(fn)) return null;
    return tok.num && tok.num !== '42' && !tok.height && !tok.alpha && MEN_PANTS_NUMERIC[tok.num]
      ? { offlineModel: MEN_PANTS_NUMERIC[tok.num]!, offlineSpec: tok.num }
      : null;
  }
  if (presetId === 'MEN_PANTS_EURO') {
    if (grade === 'D') return null;
    const idx = MEN_TOP_HEIGHTS.findIndex(([h, a, eu]) => (!tok.height || h === tok.height) && (!tok.alpha || a === tok.alpha) && (!tok.num || String(Number(eu) - 2) === tok.num));
    if (idx < 0) return null;
    const table = grade === 'C' ? MEN_BOTTOM_BY_HEIGHT_C : grade === 'B' ? MEN_BOTTOM_BY_HEIGHT_B : MEN_BOTTOM_BY_HEIGHT_A;
    const hit = table[MEN_TOP_HEIGHTS[idx]![0]];
    return hit ? { offlineModel: hit[0], offlineSpec: hit[1] } : null;
  }
  if (presetId === 'MEN_SHIRT') {
    const idx = tok.num && !tok.height && !tok.alpha ? Number(tok.num) - MEN_SHIRT_BASE
      : !tok.num ? MEN_TOP_HEIGHTS.findIndex(([h, a]) => (!tok.height || h === tok.height) && (!tok.alpha || a === tok.alpha)) : -1;
    if (idx < 0 || idx >= MEN_TOP_HEIGHTS.length) return null;
    const [h, , , chestA] = MEN_TOP_HEIGHTS[idx]!, offset = grade === 'D' ? 12 : grade === 'C' ? 8 : grade === 'B' ? 4 : 0;
    return { offlineModel: `${h}/${chestA + offset}${grade}`, offlineSpec: String(MEN_SHIRT_BASE + idx) };
  }
  const idx = MEN_TOP_HEIGHTS.findIndex(([h, a, eu], i) => (!tok.height || h === tok.height) && (!tok.alpha || a === tok.alpha) && (!tok.num || (presetId === 'MEN_SUIT_42' ? String(Number(eu) - 2) : eu) === tok.num) && (!tok.chest || String(100 + i * 5) === tok.chest));
  if (idx < 0) return null;
  const [h, a, eu, chestA] = MEN_TOP_HEIGHTS[idx]!, offset = grade === 'D' ? 12 : grade === 'C' ? 8 : grade === 'B' ? 4 : 0;
  const offlineSpec = presetId === 'MEN_TOP_ALPHA' ? a : presetId === 'MEN_KNIT_CHEST' ? String(100 + idx * 5) : presetId === 'MEN_SUIT_42' ? String(Number(eu) - 2) : eu;
  return { offlineModel: `${h}/${chestA + offset}${grade}`, offlineSpec };
}

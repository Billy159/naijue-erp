export const MAX_SIGNED_BIGINT = 9223372036854775807n;
/** Symmetric reversible lower bound matching backend ledger (-MAX_SIGNED_BIGINT so unapprove negation never overflows). */
export const MIN_REVERSIBLE_BIGINT = -MAX_SIGNED_BIGINT;

export function formatPlainTableAmount(raw: string | number | bigint | null | undefined, opts?: { readonly minor?: boolean; readonly plusPos?: boolean; readonly empty?: string }): string {
  if (raw == null) return opts?.empty ?? '—';
  let trimmed: string;
  if (opts?.minor) {
    const v = typeof raw === 'bigint' ? raw : BigInt(String(raw).trim()), abs = v < 0n ? -v : v;
    trimmed = `${v < 0n ? '-' : ''}${abs / 100n}.${String(abs % 100n).padStart(2, '0')}`;
  } else {
    trimmed = String(raw).trim();
    if (!trimmed) return opts?.empty ?? '—';
  }
  const m = /^(-)?(\d+)(?:\.(\d+))?$/.exec(trimmed.replace(/,/g, ''));
  if (!m) return trimmed;
  const intStr = BigInt(m[2]!).toString(), frac = (m[3] ?? '').slice(0, 2).padEnd(2, '0'), isZero = intStr === '0' && frac === '00';
  return `${isZero ? '' : m[1] ? '-' : opts?.plusPos ? '+' : ''}${intStr.replace(/\B(?=(\d{3})+(?!\d))/g, ',')}.${frac}`;
}

export function isTransientNegativeInput(raw: string, allowNegative: boolean): boolean {
  return allowNegative && raw.trim() === '-';
}

export function isValidMatrixQty(raw: string, allowEmpty: boolean, allowNegative = false): boolean {
  const s = raw.trim();
  if (s === '') return allowEmpty;
  const pattern = allowNegative ? /^-?[1-9]\d{0,18}$/ : /^[1-9]\d{0,18}$/;
  if (!pattern.test(s)) return false;
  const n = BigInt(s);
  return allowNegative
    ? n >= MIN_REVERSIBLE_BIGINT && n <= MAX_SIGNED_BIGINT && n !== 0n
    : n > 0n && n <= MAX_SIGNED_BIGINT;
}

export function sumMatrixRow(
  quantities: Readonly<Record<string, string>>,
  allowNegative = false,
): bigint | null {
  let total = 0n;
  for (const raw of Object.values(quantities)) {
    const s = raw.trim();
    if (!s) continue;
    if (!isValidMatrixQty(s, false, allowNegative)) return null;
    const next = total + BigInt(s);
    if (next > MAX_SIGNED_BIGINT || next < MIN_REVERSIBLE_BIGINT) return null;
    total = next;
  }
  return total;
}

export function parseExtraColumnPx(width?: number | string): number {
  if (typeof width === 'number' && Number.isFinite(width) && width > 0) return Math.round(width);
  if (typeof width === 'string') {
    const m = /^(\d+(?:\.\d+)?)px$/i.exec(width.trim());
    if (m) return Math.round(Number(m[1]));
  }
  return 88;
}

/**
 * Computes minimum table width so `table-layout: fixed` never crushes size columns below 58px
 * when wide size groups are combined with extra columns on 1280-1366px screens.
 */
export function computeMatrixMinWidth(
  sizeColCount: number,
  extraColumns?: readonly { readonly width?: number | string }[],
): number {
  const FIXED_LEFT_PX = 204 + 96 + 82;
  const FIXED_RIGHT_PX = 56 + 108;
  const MIN_SIZE_COL_PX = 58;
  const extraPx = extraColumns?.reduce((sum, col) => sum + parseExtraColumnPx(col.width), 0) ?? 0;
  return Math.max(720, FIXED_LEFT_PX + FIXED_RIGHT_PX + Math.max(0, sizeColCount) * MIN_SIZE_COL_PX + extraPx);
}

export function formatMatrixSubtotal(
  quantities: Readonly<Record<string, string>>,
  allowNegative = false,
): { readonly text: string; readonly negative: boolean; readonly invalid: boolean } {
  const subtotal = sumMatrixRow(quantities, allowNegative);
  if (subtotal === null) return { text: '—', negative: false, invalid: true };
  if (allowNegative) {
    const hasAnyInput = Object.values(quantities).some(raw => raw.trim() !== '');
    if (!hasAnyInput) return { text: '', negative: false, invalid: false };
    return { text: subtotal.toString(), negative: subtotal < 0n, invalid: false };
  }
  return { text: subtotal > 0n ? subtotal.toString() : '', negative: false, invalid: false };
}

export function partitionExtraColumns<T extends { readonly placement?: 'before-subtotal' | 'after-subtotal' }>(
  columns: readonly T[] | undefined,
): { readonly beforeSubtotal: readonly T[]; readonly afterSubtotal: readonly T[] } {
  if (!columns?.length) return { beforeSubtotal: [], afterSubtotal: [] };
  const beforeSubtotal: T[] = [];
  const afterSubtotal: T[] = [];
  for (const col of columns) {
    if (col.placement === 'before-subtotal') beforeSubtotal.push(col);
    else afterSubtotal.push(col);
  }
  return { beforeSubtotal, afterSubtotal };
}

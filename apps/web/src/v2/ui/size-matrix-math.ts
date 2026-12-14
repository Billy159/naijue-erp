export const MAX_SIGNED_BIGINT = 9223372036854775807n;
export const MIN_SIGNED_BIGINT = -9223372036854775808n;

export function isValidMatrixQty(raw: string, allowEmpty: boolean, allowNegative = false): boolean {
  const s = raw.trim();
  if (s === '') return allowEmpty;
  const pattern = allowNegative ? /^-?[1-9]\d{0,18}$/ : /^[1-9]\d{0,18}$/;
  if (!pattern.test(s)) return false;
  const n = BigInt(s);
  return allowNegative
    ? n >= MIN_SIGNED_BIGINT && n <= MAX_SIGNED_BIGINT && n !== 0n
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
    if (next > MAX_SIGNED_BIGINT || next < MIN_SIGNED_BIGINT) return null;
    total = next;
  }
  return total;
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

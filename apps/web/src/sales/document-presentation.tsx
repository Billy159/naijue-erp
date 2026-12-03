import type { ReactNode } from 'react';
import { discountUnitPrice } from '../../../../packages/domain/src/sales-money.ts';
import { minorAmount } from '../../../../packages/domain/src/values.ts';
import { salesInputMoney } from './commands/form-model.ts';

export interface SalesDocumentPresentationSlots {
  readonly header?: ReactNode;
  readonly facts?: ReactNode;
  readonly note?: ReactNode;
  readonly status?: ReactNode;
  readonly beforeLines?: ReactNode;
  readonly lines?: ReactNode;
  readonly summary?: ReactNode;
  readonly afterSummary?: ReactNode;
}

export function SalesDocumentPresentation({ header, facts, note, status, beforeLines, lines, summary, afterSummary }: SalesDocumentPresentationSlots) {
  return <>{header}{facts}{note}{status}{beforeLines}{lines}{summary}{afterSummary}</>;
}

export const SALES_DOCUMENT_COLUMNS = ['款号／商品名称', '颜色', '版型', '尺码', '数量', '参考零售价', '折扣', '成交单价', '金额', '操作'] as const;
export function salesDocumentType(value: string): 'SALE' | 'RETURN' | 'EXCHANGE' {
  if (value !== 'SALE' && value !== 'RETURN' && value !== 'EXCHANGE') throw new TypeError('Invalid sales business type.');
  return value;
}
export function SalesDocumentColumns() {
  return <colgroup>{[270, 100, 122, 84, 80, 95, 90, 108, 99, 142].map((width, index) => <col key={index} style={{ width }} />)}</colgroup>;
}
export function SalesDocumentColumnHead({ incoming = false }: { readonly incoming?: boolean }) {
  return <thead><tr>{SALES_DOCUMENT_COLUMNS.map(label => <th key={label} scope="col" className={label === '操作' ? 'ui-action-cell' : undefined}>{label === '成交单价' && incoming ? '退货单价' : label}</th>)}</tr></thead>;
}
export function salesExactQuantity(rows: readonly { readonly quantity: string }[], absolute = false): string | null {
  try {
    return rows.reduce((sum, row) => { if (!/^-?[1-9]\d{0,18}$/.test(row.quantity)) throw Error(); const q = BigInt(row.quantity); return sum + (absolute && q < 0n ? -q : q); }, 0n).toString();
  } catch { return null; }
}
export function salesDisplayedDiscount(referenceMinor: string | null, priceMinor: string | null): string {
  try {
    if (referenceMinor === null || priceMinor === null || !/^\d+$/.test(referenceMinor) || !/^\d+$/.test(priceMinor)) return '';
    const reference = BigInt(referenceMinor); if (reference === 0n) return '';
    const tenths = (BigInt(priceMinor) * 100n + reference / 2n) / reference;
    return `${tenths / 10n}.${tenths % 10n}`;
  } catch { return ''; }
}
export function salesSignedYuanMinor(raw: string): string | null {
  if (!/^-?\d{1,100}(?:\.\d{1,2})?$/.test(raw.trim())) return null;
  const negative = raw.trim().startsWith('-'), [whole, fraction = ''] = raw.trim().replace(/^-/, '').split('.');
  const minor = BigInt(whole!) * 100n + BigInt(fraction.padEnd(2, '0'));
  return (negative ? -minor : minor).toString();
}
export function salesRawLinePrice(referenceMinor: string | null, raw: { readonly isGift: boolean | null; readonly pricingRule: 'UNIT_PRICE' | 'DISCOUNT' | null; readonly discount: string; readonly dealPrice: string }): string | null {
  if (raw.isGift === null || raw.pricingRule === null) return null;
  if (raw.isGift) return '0';
  try {
    if (raw.pricingRule === 'UNIT_PRICE') { const value = salesSignedYuanMinor(raw.dealPrice); return value !== null && BigInt(value) >= 0n ? value : null; }
    if (referenceMinor === null || !/^\d{1,2}(?:\.\d)?$/.test(raw.discount.trim())) return null;
    const [whole, fraction = '0'] = raw.discount.trim().split('.');
    return discountUnitPrice(minorAmount(referenceMinor), Number(whole) * 10 + Number(fraction)).toString();
  } catch { return null; }
}
export function salesPaymentBalance(netDueMinor: string | null, settledMinor: string | null, lineCount?: number): string {
  if (netDueMinor === null || settledMinor === null) return '收退款待填写';
  try {
    const due = BigInt(netDueMinor), paid = BigInt(settledMinor);
    if (lineCount === 0 && due === 0n && paid === 0n) return '';
    if (due === 0n && paid !== 0n) return `${paid < 0n ? '已退' : '已收'} ¥${salesInputMoney((paid < 0n ? -paid : paid).toString())} · ${paid < 0n ? '多退' : '超收'} ¥${salesInputMoney((paid < 0n ? -paid : paid).toString())}`;
    const difference = due - paid, magnitude = difference < 0n ? -difference : difference;
    const refunded = due < 0n, suffix = difference === 0n ? '已结清' : refunded ? difference < 0n ? '待退' : '多退' : difference > 0n ? '待收' : '超收';
    return `${refunded ? '已退' : '已收'} ¥${salesInputMoney((refunded ? -paid : paid).toString())} · ${suffix}${difference === 0n ? '' : ` ¥${salesInputMoney(magnitude.toString())}`}`;
  } catch { return '收退款待填写'; }
}
export function salesPaymentKind(netDueMinor: string | null, settledMinor: string | null, lineCount: number): string {
  if (netDueMinor === null || settledMinor === null) return '';
  try {
    const due = BigInt(netDueMinor), paid = BigInt(settledMinor);
    if (lineCount === 0 && due === 0n && paid === 0n) return '';
    if (due === 0n && paid !== 0n) return 'is-over';
    const gap = due < 0n ? -due + paid : due - paid;
    return gap === 0n ? 'is-settled' : gap > 0n ? 'is-under' : 'is-over';
  } catch { return ''; }
}
interface SummaryLine {
  readonly quantity: string; readonly isGift: boolean | null;
  readonly styleKey: string | null;
  readonly category?: { readonly id: string; readonly label: string | null };
}
export function SalesDocumentSummary({ businessType, lines, grossMinor, discountMinor, netDueMinor, snapshotCodes = false, returnOnly = false, blankUnknownMoney = false, extra }: {
  readonly businessType: 'SALE' | 'RETURN' | 'EXCHANGE'; readonly lines: readonly SummaryLine[];
  readonly grossMinor: string | null; readonly discountMinor: string | null; readonly netDueMinor: string | null;
  readonly snapshotCodes?: boolean; readonly returnOnly?: boolean; readonly blankUnknownMoney?: boolean; readonly extra?: ReactNode;
}) {
  const money = (value: string | null) => value === null && blankUnknownMoney ? '' : ` ¥${value === null ? '待填写' : salesInputMoney(value)}`;
  const units = (rows: readonly SummaryLine[]) => { const value = salesExactQuantity(rows); return value === null ? '待校验' : `${value}件`; };
  const giftKnown = lines.every(line => line.isGift !== null);
  if (businessType !== 'SALE') {
    const incoming = lines.filter(row => row.isGift === false && row.quantity.startsWith('-')), outgoing = lines.filter(row => row.isGift === false && !row.quantity.startsWith('-'));
    return <footer className="tc-foot tc-gold-footer sale-summary"><div className="sale-summary-primary" data-sales-quantity-summary><strong>退回 {giftKnown ? salesExactQuantity(incoming, true) ?? '待校验' : '未记录'}</strong>{!returnOnly && <strong>换出 {giftKnown ? salesExactQuantity(outgoing, true) ?? '待校验' : '未记录'}</strong>}<strong>{netDueMinor === '0' ? '差额' : netDueMinor?.startsWith('-') ? '应退' : '应收'}{money(netDueMinor?.replace(/^-/, '') ?? null)}</strong>{extra}</div></footer>;
  }
  const gifts = lines.filter(row => row.isGift), categories = new Map<string, { label: string; rows: SummaryLine[] }>();
  for (const line of lines) {
    // A current terminal-category label is explicitly optional. Never create a
    // hierarchy/name from an ID, or bind historical rows to today's category.
    if (line.isGift !== false) continue;
    const key = line.category?.id ?? 'unknown', label = line.category?.label ?? '未知分类', current = categories.get(key) ?? { label, rows: [] };
    if (current.label !== label) current.label = '未知分类';
    current.rows.push(line); categories.set(key, current);
  }
  return <footer className="tc-foot tc-gold-footer sale-summary"><div className="sale-summary-detail"><strong data-sales-quantity-summary>{lines.some(row => row.styleKey === null) ? '未记录' : new Set(lines.map(row => row.styleKey)).size}{snapshotCodes ? '款号' : '款'} {units(lines)}</strong>{!giftKnown && <span>赠品数量未记录</span>}{giftKnown && gifts.length > 0 && <span>其中赠品{units(gifts)}</span>}{giftKnown && [...categories].map(([id, category]) => <span className="tc-product-tag" key={id}>{category.label}{salesExactQuantity(category.rows) ?? '待校验'}</span>)}{extra}</div><div className="sale-summary-primary"><strong>销售金额{money(grossMinor)}</strong><strong>优惠{money(discountMinor)}</strong><strong>应结{money(netDueMinor)}</strong></div></footer>;
}

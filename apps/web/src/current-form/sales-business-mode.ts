export type SalesBusinessMode = 'SALE' | 'RETURN_EXCHANGE';
export function salesBusinessMode(type: 'SALE' | 'RETURN' | 'EXCHANGE'): SalesBusinessMode { return type === 'SALE' ? 'SALE' : 'RETURN_EXCHANGE'; }
export function salesBusinessType(mode: SalesBusinessMode): 'SALE' | 'RETURN' {
  if (mode === 'SALE') return 'SALE';
  return 'RETURN';
}

export function isLegacyExchangeSale(document: { readonly header: { readonly businessType: 'SALE' | 'RETURN' | 'EXCHANGE' }; readonly lines: readonly { readonly quantity: string }[] }): boolean {
  return document.header.businessType === 'EXCHANGE'
    || document.header.businessType === 'RETURN' && document.lines.some(row => /^[1-9]\d*$/.test(row.quantity));
}

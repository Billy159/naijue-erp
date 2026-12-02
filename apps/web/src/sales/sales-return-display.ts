import type { SalesDetailDto } from './contracts.ts';

export function isCurrentPureReturn(data: SalesDetailDto): boolean {
  const { header, lines } = data.document;
  return data.stockBasis === 'RUNTIME_LEDGER' && header.businessType === 'RETURN'
    && lines.length > 0 && lines.every(row => /^-[1-9]\d*$/.test(row.quantity));
}
export function isCurrentPureReturnListRow(row: {readonly currentPureReturn?: true | undefined; readonly dataset: string; readonly businessType: string}): boolean {
  return row.currentPureReturn === true && row.dataset === 'LIVE' && row.businessType === 'RETURN';
}

import { DomainError } from './errors.ts';

export class SalesSettlementMismatchError extends DomainError {
  readonly netDue: bigint;
  readonly settled: bigint;
  readonly difference: bigint;
  constructor(netDue: bigint, settled: bigint) {
    super('SETTLEMENT_MISMATCH', 'Approval requires exact settlement');
    if (typeof netDue !== 'bigint' || typeof settled !== 'bigint') throw new TypeError('Settlement facts must be exact minor amounts');
    this.netDue = netDue; this.settled = settled; this.difference = netDue - settled;
    Object.freeze(this);
  }
}

export class SalesCreditLimitExceededError extends DomainError {
  readonly existingBalance: bigint;
  readonly thisUnpaid: bigint;
  readonly projectedDebt: bigint;
  readonly creditLimit: bigint;
  constructor(existingBalance: bigint, thisUnpaid: bigint, creditLimit: bigint) {
    super('CREDIT_LIMIT_EXCEEDED', 'Approval would exceed customer sales credit limit');
    if (typeof existingBalance !== 'bigint' || typeof thisUnpaid !== 'bigint' || typeof creditLimit !== 'bigint') {
      throw new TypeError('Credit limit facts must be exact minor amounts');
    }
    this.existingBalance = existingBalance;
    this.thisUnpaid = thisUnpaid;
    this.projectedDebt = existingBalance + thisUnpaid;
    this.creditLimit = creditLimit;
    Object.freeze(this);
  }
}

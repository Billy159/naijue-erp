import { DomainError } from "./errors.ts";

export interface NegativeStockShortage {
  readonly warehouseId: string;
  readonly skuId: string;
  readonly currentQuantity: string;
  readonly deltaQuantity: string;
  readonly afterQuantity: string;
}

export class NegativeStockError extends DomainError {
  readonly allowNegativeStock: boolean;
  readonly shortages: readonly NegativeStockShortage[];
  constructor(
    code: "INSUFFICIENT_STOCK" | "NEGATIVE_STOCK_CONFIRMATION_REQUIRED",
    message: string,
    allowNegativeStock: boolean,
    shortages: readonly NegativeStockShortage[],
  ) {
    super(code, message);
    this.allowNegativeStock = allowNegativeStock;
    this.shortages = Object.freeze(shortages.map(s => Object.freeze({ ...s })));
  }
}

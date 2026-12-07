import { requireDomain } from "./errors.ts";
import { addQuantity, checkedQuantity, negateQuantity, quantity } from "./values.ts";
import type { EntityId, Quantity } from "./values.ts";

export type StocktakeStatus = "DRAFT" | "APPROVED" | "VOID";

export interface StocktakeLineComputation {
  readonly lineNo: number;
  readonly skuId: EntityId<"sku">;
  readonly bookQuantity: Quantity;
  readonly countedQuantity: Quantity;
  readonly varianceQuantity: Quantity;
  readonly notes: string;
}

export interface ComputedStocktakeSummary {
  readonly lines: readonly StocktakeLineComputation[];
  readonly totalBookQuantity: Quantity;
  readonly totalCountedQuantity: Quantity;
  readonly totalVarianceQuantity: Quantity;
  readonly nonzeroVarianceCount: number;
}

export function computeStocktakeLines(
  rawLines: readonly {
    readonly skuId: EntityId<"sku">;
    readonly bookQuantity: string;
    readonly countedQuantity: string;
    readonly notes?: string;
  }[],
): ComputedStocktakeSummary {
  requireDomain(rawLines.length > 0 && rawLines.length <= 5000, "EMPTY_DOCUMENT", "A stocktake document requires 1 to 5000 SKU lines");
  const seenSku = new Set<string>();
  let totalBook = 0n;
  let totalCounted = 0n;
  let totalVariance = 0n;
  let nonzeroVarianceCount = 0;
  const lines: StocktakeLineComputation[] = [];

  for (let i = 0; i < rawLines.length; i++) {
    const raw = rawLines[i]!;
    requireDomain(!seenSku.has(raw.skuId), "DUPLICATE_SKU", "Each SKU may appear at most once in a stocktake document");
    seenSku.add(raw.skuId);
    const book = quantity(raw.bookQuantity);
    const counted = quantity(raw.countedQuantity);
    requireDomain(counted >= 0n, "INVALID_QUANTITY", "Counted quantity cannot be negative");
    const variance = addQuantity(counted, negateQuantity(book));
    totalBook += book;
    totalCounted += counted;
    totalVariance += variance;
    if (variance !== 0n) nonzeroVarianceCount++;
    lines.push({
      lineNo: i + 1,
      skuId: raw.skuId,
      bookQuantity: book,
      countedQuantity: counted,
      varianceQuantity: variance,
      notes: (raw.notes ?? "").trim().slice(0, 500),
    });
  }

  return Object.freeze({
    lines: Object.freeze(lines),
    totalBookQuantity: checkedQuantity(totalBook),
    totalCountedQuantity: checkedQuantity(totalCounted),
    totalVarianceQuantity: checkedQuantity(totalVariance),
    nonzeroVarianceCount,
  });
}

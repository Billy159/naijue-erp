import { DomainError } from "../../domain/src/errors.ts";
import type { ActorContext } from "./ports.ts";

export interface CatalogBootstrapQueryInput { readonly ifNoneMatchStamp?: string | null }
export interface CatalogBootstrapProductRecord {
  readonly id: string; readonly code: string; readonly name: string; readonly systemCode: string;
  readonly categoryIdx: number; readonly seasonIdx: number; readonly supplierIdx: number; readonly retailPrice: string;
  readonly year?: string; readonly thickness?: string; readonly collarPantsType?: string;
  readonly colorIdxs: readonly number[]; readonly fitIdxs: readonly number[];
  readonly disabled?: true; readonly hasImages?: true;
}
export interface CatalogBootstrapWarehouseRecord {
  readonly id: string; readonly name: string; readonly hallId: string; readonly hallName: string; readonly hallEnabled: boolean;
}
export type CatalogBootstrapResponse =
  | { readonly unchanged: true; readonly stamp: string }
  | {
      readonly unchanged: false; readonly stamp: string; readonly canSeeSupplyChain: boolean;
      readonly categories: readonly string[]; readonly seasons: readonly string[]; readonly suppliers: readonly string[];
      readonly colors: readonly string[]; readonly fits: readonly string[];
      readonly products: readonly CatalogBootstrapProductRecord[]; readonly warehouses: readonly CatalogBootstrapWarehouseRecord[];
      readonly transferWarehouseIds?: readonly string[];
    };
export interface CatalogBootstrapReader {
  readBootstrap(actor: ActorContext, input: CatalogBootstrapQueryInput, signal: AbortSignal): Promise<CatalogBootstrapResponse>;
}

export function parseCatalogBootstrapQuery(raw: unknown): CatalogBootstrapQueryInput {
  if (raw === undefined || raw === null) return { ifNoneMatchStamp: null };
  if (typeof raw !== "object" || Array.isArray(raw) || Object.getPrototypeOf(raw) !== Object.prototype) {
    throw new DomainError("INVALID_CATALOG_BOOTSTRAP_QUERY", "Catalog bootstrap query must be a JSON object");
  }
  const obj = raw as Record<string, unknown>;
  for (const key of Object.keys(obj)) {
    if (key !== "ifNoneMatchStamp") {
      throw new DomainError("INVALID_CATALOG_BOOTSTRAP_QUERY", "Unexpected catalog bootstrap query field");
    }
  }
  const stamp = obj.ifNoneMatchStamp;
  if (stamp === undefined || stamp === null || stamp === "") return { ifNoneMatchStamp: null };
  if (typeof stamp !== "string" || stamp.length > 256) {
    throw new DomainError("INVALID_CATALOG_BOOTSTRAP_QUERY", "Invalid catalog bootstrap stamp");
  }
  return { ifNoneMatchStamp: stamp };
}

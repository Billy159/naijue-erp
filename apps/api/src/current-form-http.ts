import type { FastifyPluginAsync } from "fastify";
import type { ActorContext } from "../../../packages/application/src/ports.ts";
import { CURRENT_FORM_SAVED_EDIT_SKU_WIRE_FIELDS, type CurrentFormPage, type CurrentFormSku, type CurrentFormReader, type CurrentFormSavedEditSkuBatch, type CurrentFormSavedEditSkuBatchWireV2, type CurrentFormSavedEditSkuTupleV2, type CurrentFormSavedEditProductTupleV2 } from "../../../packages/application/src/current-form-ports.ts";
import { checkedCurrentFormActor, activeCurrentFormRead, parseCurrentSalesReferenceQuery,
  parseCurrentTransferWarehouseQuery, parseCurrentFormProductQuery, parseCurrentFormProductSkuQuery,
  parseCurrentFormSkuBatchQuery, parseCurrentFormBarcodeQuery, parseCurrentFormWarehouseStockQuery } from "../../../packages/application/src/current-form-validation.ts";
import { DomainError } from "../../../packages/domain/src/errors.ts";
import { exactJson, hasUnexpectedQuery, installAuthenticatedPlugin, isJsonContentType, replyUnsupportedMediaType, type HttpAuthenticationInput } from "./http-plugin-helpers.ts";

export function currentCustomerRecommendationWire(value: unknown, kind: unknown, version: unknown): unknown {
  if (!value || typeof value !== "object" || Array.isArray(value)) return value;
  if (kind === "hall") {
    if (version === "hall-v1") return value;
    const { items, ...legacy } = value as Record<string, unknown>;
    return { ...legacy, items: Array.isArray(items) ? items.map(item => { if (!item || typeof item !== "object" || Array.isArray(item)) return item; const { cashierMode: _cm, allowNegativeStock: _an, ...legacyItem } = item; return legacyItem; }) : items };
  }
  if (kind === "warehouse") {
    if (version === "warehouse-v1") return value;
    const { recommendationAvailability: _availability, items, ...legacy } = value as Record<string, unknown>;
    return { ...legacy, items: Array.isArray(items) ? items.map(item => { if (!item || typeof item !== "object" || Array.isArray(item)) return item; const { isRecommended: _recommended, allowNegativeStock: _an, ...legacyItem } = item; return legacyItem; }) : items };
  }
  if (kind === "customer") {
    if (version === "customer-v3") return value;
    if (version === "customer-v2") {
      const { items, ...rest } = value as Record<string, unknown>;
      return { ...rest, items: Array.isArray(items) ? items.map(item => { if (!item || typeof item !== "object" || Array.isArray(item)) return item; const { isHallDefaultCustomer: _hd, ...v2Item } = item; return v2Item; }) : items };
    }
    if (version === "customer-v1") {
      const { items, ...rest } = value as Record<string, unknown>;
      return { ...rest, items: Array.isArray(items) ? items.map(item => { if (!item || typeof item !== "object" || Array.isArray(item)) return item; const { priceTier: _pt, creditLimit: _cl, balance: _b, balanceScoped: _bs, isHallDefaultCustomer: _hd, ...v1Item } = item; return v1Item; }) : items };
    }
    const { recommendationAvailability: _availability, items, ...legacy } = value as Record<string, unknown>;
    return { ...legacy, items: Array.isArray(items) ? items.map(item => { if (!item || typeof item !== "object" || Array.isArray(item)) return item; const { isRecommended: _recommended, priceTier: _pt, creditLimit: _cl, balance: _b, balanceScoped: _bs, isHallDefaultCustomer: _hd, ...legacyItem } = item; return legacyItem; }) : items };
  }
  return value;
}
export function currentProductPricingWire(value: unknown, version: unknown): unknown {
  if (version === "product-pricing-v2" || !value || typeof value !== "object" || Array.isArray(value)) return value;
  const { items, ...rest } = value as Record<string, unknown>;
  if (!Array.isArray(items)) return value;
  return {
    ...rest,
    items: items.map(item => {
      if (!item || typeof item !== "object" || Array.isArray(item)) return item;
      const { minimumPrice: _mp, wholesalePrices: _wp, lastDealPrice: _lp, lastDealDate: _ld, ...legacyItem } = item as Record<string, unknown>;
      return legacyItem;
    }),
  };
}

type CurrentFormAuthenticationInput = HttpAuthenticationInput;
export interface CurrentFormHttpOptions {
  readonly routeScope?: "BARCODE_ONLY";
  readonly authenticate: (input: CurrentFormAuthenticationInput) => Promise<ActorContext | null>;
  readonly reader: CurrentFormReader;
}
function encodeCurrentFormSavedEditSkuBatchWireV2(value: CurrentFormSavedEditSkuBatch): CurrentFormSavedEditSkuBatchWireV2 {
  const keys = (input: unknown, expected: readonly string[]): void => {
    if (!input || typeof input !== "object" || Array.isArray(input)
      || Object.keys(input).length !== expected.length || expected.some(key => !Object.hasOwn(input, key)))
      throw new TypeError("Invalid saved-edit domain response");
  };
  keys(value, ["version", "skus", "products"]);
  if (value.version !== 1 || !Array.isArray(value.skus) || !Array.isArray(value.products)) throw new TypeError("Invalid saved-edit domain revision");
  const skus = value.skus.map((row): CurrentFormSavedEditSkuTupleV2 => {
    keys(row, CURRENT_FORM_SAVED_EDIT_SKU_WIRE_FIELDS);
    return Object.freeze(CURRENT_FORM_SAVED_EDIT_SKU_WIRE_FIELDS.map(key => row[key])) as unknown as CurrentFormSavedEditSkuTupleV2;
  });
  const products = value.products.map((row): CurrentFormSavedEditProductTupleV2 => {
    if (row.state === "ELIGIBLE") { keys(row, ["productId", "state", "sizeGroupId"]); return Object.freeze([row.productId, row.state, row.sizeGroupId] as const); }
    keys(row, ["productId", "state"]);
    if (row.state !== "UNAVAILABLE") throw new TypeError("Invalid saved-edit product state");
    return Object.freeze([row.productId, row.state] as const);
  });
  return Object.freeze({ version: 2, skus: Object.freeze(skus), products: Object.freeze(products) });
}
const statuses: Readonly<Record<string, number>> = {
  INVALID_CURRENT_FORM_QUERY: 400, FORBIDDEN: 403, SKU_UNAVAILABLE: 409, CURRENT_FORM_READ_ABORTED: 408, CURRENT_FORM_READ_UNAVAILABLE: 503,
};
export function createCurrentFormHttpPlugin(options: CurrentFormHttpOptions): FastifyPluginAsync {
  if (typeof options?.authenticate !== "function") throw new TypeError("Current form HTTP requires explicit trusted authentication");
  if ("routeScope" in options && (!Object.hasOwn(options, "routeScope") || options.routeScope !== "BARCODE_ONLY"))
    throw new TypeError("Explicit barcode-only route selector required");
  const barcodeOnly = options.routeScope === "BARCODE_ONLY", authenticate = options.authenticate, reader = options.reader;
  if (!reader || [reader.readSalesReferences, reader.readTransferWarehouses, reader.readProducts, reader.readProductSkus, reader.readSkuBatch].some(method => typeof method !== "function"))
    throw new TypeError("Current form HTTP requires an explicit trusted reader");
  const sales = reader.readSalesReferences.bind(reader), warehouses = reader.readTransferWarehouses.bind(reader),
    products = reader.readProducts.bind(reader), skus = reader.readProductSkus.bind(reader), batch = reader.readSkuBatch.bind(reader),
    barcode = reader.readBarcode?.bind(reader), savedEditBatch = reader.readSavedEditSkuBatch?.bind(reader),
    warehouseStock = reader.readWarehouseStock?.bind(reader);
  const routes: readonly (readonly [string, (actor: ActorContext, body: unknown, signal: AbortSignal) => Promise<unknown>])[] = [
    ["/current-form/sales-references/query", (a, b, s) => sales(a, parseCurrentSalesReferenceQuery(b), s)],
    ["/current-form/transfer-warehouses/query", (a, b, s) => warehouses(a, parseCurrentTransferWarehouseQuery(b), s)],
    ["/current-form/products/query", (a, b, s) => products(a, parseCurrentFormProductQuery(b), s)],
    ["/current-form/product-skus/query", (a, b, s) => skus(a, parseCurrentFormProductSkuQuery(b), s)],
    ["/current-form/sku-batch/query", (a, b, s) => batch(a, parseCurrentFormSkuBatchQuery(b), s)],
    ["/current-form/saved-edit-sku-batch-v2/query", async (a, b, s) => {
      const query = parseCurrentFormSkuBatchQuery(b);
      if (!savedEditBatch) throw new DomainError("CURRENT_FORM_READ_UNAVAILABLE", "Explicit saved-edit metadata reader unavailable");
      return encodeCurrentFormSavedEditSkuBatchWireV2(await savedEditBatch(a, query, s));
    }],
    ["/current-form/barcode/query", (a, b, s) => {
      const query = parseCurrentFormBarcodeQuery(b);
      if (barcodeOnly && (query.includeProductSkus || query.context.kind === "SALES_DRAFT" || query.context.kind === "TRANSFER_DRAFT"))
        throw new DomainError("INVALID_CURRENT_FORM_QUERY", "This host requires complete warehouse scope");
      if (!barcode) throw new DomainError("CURRENT_FORM_READ_UNAVAILABLE", "Explicit current barcode reader unavailable");
      return barcode(a, query, s);
    }],
    ["/current-form/warehouse-stock/query", (a, b, s) => {
      const query = parseCurrentFormWarehouseStockQuery(b);
      if (!warehouseStock) throw new DomainError("CURRENT_FORM_READ_UNAVAILABLE", "Explicit warehouse stock reader unavailable");
      return warehouseStock(a, query, s);
    }],
  ];
  return async function currentFormHttp(app) {
    const { getContext } = installAuthenticatedPlugin(app, {
      authenticate, mapActor: checkedCurrentFormActor, abortSignal: true, statuses,
      authFailureMessage: "Trusted current form authentication failed",
      missingContextMessage: "Missing trusted current form context",
      domainErrorMessage: (_code, status) => status === 403 ? "Access denied" : "Current form read rejected",
      internalErrorMessage: "The current form read could not be completed",
    });
    for (const [url, read] of routes) {
      if (barcodeOnly && url !== "/current-form/barcode/query") continue;
      app.post(url, { bodyLimit: 65_536 }, async (request, reply) => {
        if (hasUnexpectedQuery(request.query)) throw new DomainError("INVALID_CURRENT_FORM_QUERY", "Unexpected query parameters");
        if (!isJsonContentType(request)) return replyUnsupportedMediaType(reply);
        const { actor, controller } = getContext(request);
        activeCurrentFormRead(controller.signal);
        if (url === "/current-form/product-skus/query" && request.headers["x-naijue-current-form-sku-fit"] === "canonical-v1") {
          const page: CurrentFormPage<CurrentFormSku> = await skus(actor, parseCurrentFormProductSkuQuery(request.body), controller.signal, true);
          activeCurrentFormRead(controller.signal);
          const marked = page.items.filter(row => row.standardFit === true).map(row => row.id);
          const supplied = page.items.every(row => typeof row.standardFit === "boolean" && /^[0-9a-f-]{36}$/.test(row.id));
          if (supplied) reply.header("x-naijue-standard-fit-skus", marked.join(",") || "-");
          const items = page.items.map(({ standardFit: _standardFit, ...row }) => row);
          return reply.type("application/json").send(exactJson({ ...page, items }));
        }
        const self = url === "/current-form/sales-references/query" && request.headers["x-naijue-current-form-salesperson"] === "self-v1";
        const result = self
          ? await sales(actor, parseCurrentSalesReferenceQuery(request.body), controller.signal, "AUTHENTICATED_SELF")
          : await read(actor, request.body, controller.signal);
        activeCurrentFormRead(controller.signal);
        if (url === "/current-form/barcode/query" && result && typeof result === "object" && "product" in result
          && request.headers["x-naijue-product-pricing"] !== "product-pricing-v2") {
          const { items } = currentProductPricingWire({ items: [result.product] }, undefined) as { items: unknown[] };
          return reply.type("application/json").send(exactJson({ ...result, product: items[0] }));
        }
        return reply.type("application/json").send(exactJson(
          url === "/current-form/sales-references/query" ? currentCustomerRecommendationWire(result, (request.body as { kind?: unknown })?.kind, request.headers["x-naijue-current-form-recommendation"])
          : url === "/current-form/products/query" ? currentProductPricingWire(result, request.headers["x-naijue-product-pricing"])
          : result));
      });
    }
  };
}

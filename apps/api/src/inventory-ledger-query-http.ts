import type { FastifyPluginAsync } from "fastify";
import type { ActorContext } from "../../../packages/application/src/ports.ts";
import type { InventoryLedgerQueryDependencies } from "../../../packages/application/src/inventory-ledger-query-contracts.ts";
import { createInventoryLedgerQueryService } from "../../../packages/application/src/inventory-ledger-query-service.ts";
import { checkedInventoryActor } from "../../../packages/application/src/inventory-query-service.ts";
import { invalidInventoryLedgerQuery, parseInventoryLedgerQuery } from "../../../packages/application/src/inventory-ledger-query-validation.ts";
import { DomainError } from "../../../packages/domain/src/errors.ts";
import type { InventoryAuthenticationInput } from "./inventory-http.ts";
import { hasUnexpectedQuery, installAuthenticatedPlugin, isJsonContentType, replyUnsupportedMediaType } from "./http-plugin-helpers.ts";

export interface InventoryLedgerQueryHttpOptions {
  readonly authenticate: (input: InventoryAuthenticationInput) => Promise<ActorContext | null>;
  readonly dependencies: InventoryLedgerQueryDependencies;
}
const statuses: Readonly<Record<string, number>> = {
  INVALID_INVENTORY_LEDGER_QUERY: 400, FORBIDDEN: 403, SKU_NOT_FOUND: 404, INVENTORY_NOT_READY: 503,
  INVENTORY_READ_ABORTED: 408, INVENTORY_LEDGER_CONTRACT_UPGRADE_REQUIRED: 409,
};
export function createInventoryLedgerQueryHttpPlugin(options: InventoryLedgerQueryHttpOptions): FastifyPluginAsync {
  if (typeof options?.authenticate !== "function") throw new TypeError("Inventory ledger HTTP requires explicit trusted authentication");
  const authenticate = options.authenticate, service = createInventoryLedgerQueryService(options.dependencies);
  return async function inventoryLedgerQueryHttp(app) {
    const { getContext } = installAuthenticatedPlugin(app, {
      authenticate, mapActor: checkedInventoryActor, abortSignal: true, statuses,
      authFailureMessage: "Trusted inventory ledger authentication failed",
      missingContextMessage: "Missing trusted inventory ledger request context",
      domainErrorMessage: (_code, status) => status === 403 ? "Access denied" : status === 409 ? "Reload the application to read this ledger page" : "Inventory ledger read rejected",
      internalErrorMessage: "The inventory ledger read could not be completed",
    });
    app.post("/inventory/ledger/query", { bodyLimit: 65_536 }, async (request, reply) => {
      if (hasUnexpectedQuery(request.query)) invalidInventoryLedgerQuery();
      if (!isJsonContentType(request)) return replyUnsupportedMediaType(reply);
      const { actor, controller } = getContext(request);
      const header = "x-naijue-ledger-transition", contract = request.headers[header];
      let occurrences = 0;
      for (let i = 0; i < request.raw.rawHeaders.length; i += 2) if (request.raw.rawHeaders[i]?.toLowerCase() === header) occurrences++;
      if (occurrences > 1 || (contract !== undefined && contract !== "recorded-v1")) invalidInventoryLedgerQuery();
      const parameters = parseInventoryLedgerQuery(request.body), numbered = parameters.page !== undefined;
      if (contract !== undefined && !numbered) invalidInventoryLedgerQuery();
      if (numbered) {
        const prior = reply.getHeader("Vary"), value = Array.isArray(prior) ? prior.join(", ") : prior === undefined ? "" : String(prior);
        if (!value.split(",").some(item => item.trim() === "*" || item.trim().toLowerCase() === header))
          reply.header("Vary", value ? `${value}, X-Naijue-Ledger-Transition` : "X-Naijue-Ledger-Transition");
      }
      const snapshot = await service.readLedger(actor, parameters, controller.signal);
      if (contract === undefined && numbered && snapshot.data.entries.some(entry => entry.display?.balanceTransition.state === "KNOWN"))
        throw new DomainError("INVENTORY_LEDGER_CONTRACT_UPGRADE_REQUIRED", "An explicit recorded-transition contract is required");
      if (contract === "recorded-v1") reply.header("X-Naijue-Ledger-Transition", "recorded-v1");
      return reply.header("X-Inventory-Read-Reference", snapshot.readReference).header("X-Inventory-Readiness", snapshot.readiness).send(snapshot.data);
    });
  };
}

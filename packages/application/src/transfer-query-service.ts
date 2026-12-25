import { requireDomain } from "../../domain/src/errors.ts";
import { effectiveOperationalRole } from "../../domain/src/roles.ts";
import { parseOrdinaryTransferTotalsQuery } from "./ordinary-document-query.ts";
import type { TransferActor } from "./transfer-ports.ts";
import type { TransferQueryAuthorization, TransferQueryDependencies, TransferReadIntent, TransferScopedRead } from "./transfer-query-ports.ts";
import { activeTransferRead, checkedTransferReadScope, parseTransferDetailQuery, parseTransferHistoryQuery, parseTransferListQuery, parseTransferWarehouseQuery } from "./transfer-query-validation.ts";
import { checkedRoleActor } from "./validation-primitives.ts";

function checkedActor(actor: TransferActor): TransferActor {
  return checkedRoleActor(actor, "Invalid trusted transfer actor");
}
export function createSourceConfirmedTransferQueryAuthorization(): TransferQueryAuthorization {
  return { async authorize(actor, _intent, signal) {
    const trusted = checkedActor(actor); activeTransferRead(signal);
    const opRole = effectiveOperationalRole(trusted);
    requireDomain(opRole === "ADMIN" || opRole === "WAREHOUSE" || opRole === "SALESPERSON", "FORBIDDEN", "Finance role is not permitted to access transfers");
    if (opRole !== "SALESPERSON") return { kind: "all" };
    requireDomain(trusted.hallId !== null, "FORBIDDEN", "Salesperson requires an authoritative current hall");
    return { kind: "restricted", clauses: [{ fromHallId: trusted.hallId }, { toHallId: trusted.hallId },
      { createdHallId: trusted.hallId, createdRole: "SALESPERSON" }] };
  } };
}
export function createTransferQueryService(dependencies: TransferQueryDependencies) {
  if (typeof dependencies?.authorization?.authorize !== "function" || typeof dependencies?.reader?.readList !== "function"
    || typeof dependencies?.reader?.readDetail !== "function" || typeof dependencies?.reader?.readWarehouses !== "function") throw new TypeError("Transfer queries require explicit trusted authorization and snapshot reader providers");
  const authorize = dependencies.authorization.authorize.bind(dependencies.authorization); const reader = dependencies.reader;
  const history = reader.readHistory?.bind(reader);
  async function read<P, R>(actor: TransferActor, parameters: P, intent: TransferReadIntent, signal: AbortSignal, work: (read: TransferScopedRead<P>) => Promise<R>): Promise<R> {
    const trustedActor = checkedActor(actor); activeTransferRead(signal);
    const scope = checkedTransferReadScope(await authorize(trustedActor, Object.freeze(intent), signal)); activeTransferRead(signal);
    const result = await work(Object.freeze({ actor: trustedActor, scope, parameters, signal })); activeTransferRead(signal); return result;
  }
  return Object.freeze({
    readTotals(actor: TransferActor, input: unknown, signal: AbortSignal) {
      const parameters = parseOrdinaryTransferTotalsQuery(input);
      const list = parseTransferListQuery({ filter: parameters.filter, page: 1, pageSize: 20 });
      return read(actor, parameters, { kind: "list", parameters: list }, signal, scoped => {
        requireDomain(typeof reader.readTotals === "function", "ORDINARY_DOCUMENTS_NOT_READY", "Ordinary totals reader required");
        return reader.readTotals(scoped);
      });
    },
    readList(actor: TransferActor, input: unknown, signal: AbortSignal, firstScreenBundle?: true) {
      const parameters = parseTransferListQuery(input);
      return read(actor, parameters, { kind: "list", parameters }, signal, scoped => firstScreenBundle ? reader.readList(scoped, true) : reader.readList(scoped));
    },
    readWarehouses(actor: TransferActor, input: unknown, signal: AbortSignal) {
      const parameters = parseTransferWarehouseQuery(input); return read(actor, parameters, { kind: "warehouses", parameters }, signal, reader.readWarehouses.bind(reader));
    },
    readHistory(actor: TransferActor, input: unknown, signal: AbortSignal) {
      const parameters = parseTransferHistoryQuery(input);
      return read(actor, parameters, { kind: "history", parameters }, signal, scoped => {
        requireDomain(history !== undefined, "TRANSFER_HISTORY_UNAVAILABLE", "Explicit operation history reader required");
        return history(scoped);
      });
    },
    readDetail(actor: TransferActor, input: unknown, signal: AbortSignal, currentListCategories?: true) {
      const parameters = parseTransferDetailQuery(input); return read(actor, parameters, { kind: "detail", parameters }, signal, scoped => currentListCategories ? reader.readDetail(scoped, true) : reader.readDetail(scoped));
    }
  });
}

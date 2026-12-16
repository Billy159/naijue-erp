import type { ActorContext } from "../../../packages/application/src/ports.ts";
import type {
  FinanceActorIdentity, FinanceCategoryListQuery, FinanceCategoryRecord, FinanceDocumentDetail, FinanceDocumentListPage,
  FinanceDocumentListQuery, FinanceQueryReader, FinanceReferencesResult, FundAccountLedgerQuery, FundAccountLedgerReport,
  FundAccountSalesDayItem, FundAccountSalesDayQuery, FundAccountSummaryQuery, FundAccountSummaryReport,
  PartyReconciliationQuery, PartyReconciliationReport, PartyStatementQuery, PartyStatementReport, ProfitReport, ProfitReportQuery,
} from "../../../packages/application/src/finance-ports.ts";
import type { MvccDomainCache } from "./mvcc-domain-cache.ts";
import { runRepeatableReadSnapshot, type PgPool, type PgQuery } from "./pg-transactions.ts";
import { assertFinanceActor } from "./finance-store.ts";
import { assertFinanceReadActive, isoDate, toMinor } from "./finance-query-shared.ts";
import { getFinanceDocumentDetail, listFinanceCategories, listFinanceDocuments, readFinanceReferences } from "./finance-document-query-reader.ts";
import { queryFinancePartyReconciliation, queryFinancePartyStatement } from "./finance-party-report-reader.ts";
import { queryFinanceFundAccountLedger, queryFinanceFundAccountSalesDay, queryFinanceFundAccountSummary } from "./finance-fund-report-reader.ts";
import { queryFinanceProfitReport } from "./finance-profit-report-reader.ts";

export { isoDate, toMinor };

export class PostgresFinanceQueryReader implements FinanceQueryReader {
  private readonly pool: PgPool;
  private readonly mvccCache: MvccDomainCache | undefined;

  constructor(pool: PgPool, mvccCache?: MvccDomainCache) {
    this.pool = pool;
    this.mvccCache = mvccCache;
  }

  private cached<T>(query: PgQuery, bucket: string, key: string, fn: (hasPerfSummary: boolean) => Promise<T>): Promise<T> {
    return this.mvccCache
      ? this.mvccCache.getOrCompute(query, ["CATALOG", "FINANCE", "SALES", "PURCHASES"], bucket, key, p => fn(Boolean(p?.hasPerfSummary)))
      : fn(false);
  }

  private snapshot<T>(actor: ActorContext, signal: AbortSignal, work: (query: PgQuery, identity: FinanceActorIdentity) => Promise<T>): Promise<T> {
    return runRepeatableReadSnapshot(
      this.pool,
      { assertActive: () => assertFinanceReadActive(signal), label: "Finance read", checkAfterQuery: true },
      async query => work(query, await assertFinanceActor(query, actor, false)),
    );
  }

  readReferences(actor: ActorContext, signal: AbortSignal): Promise<FinanceReferencesResult> {
    return this.snapshot(actor, signal, query => this.cached(query, "fin:refs", "all", () => readFinanceReferences(query)));
  }

  listDocuments(actor: ActorContext, q: FinanceDocumentListQuery, signal: AbortSignal): Promise<FinanceDocumentListPage> {
    return this.snapshot(actor, signal, query => this.cached(query, "fin:docs", JSON.stringify(q), () => listFinanceDocuments(query, q)));
  }

  getDocumentDetail(actor: ActorContext, id: string, signal: AbortSignal): Promise<FinanceDocumentDetail> {
    return this.snapshot(actor, signal, query => getFinanceDocumentDetail(query, id));
  }

  listCategories(actor: ActorContext, q: FinanceCategoryListQuery, signal: AbortSignal): Promise<readonly FinanceCategoryRecord[]> {
    return this.snapshot(actor, signal, query => this.cached(query, "fin:cats", JSON.stringify(q), () => listFinanceCategories(query, q)));
  }

  queryPartyReconciliation(actor: ActorContext, q: PartyReconciliationQuery, signal: AbortSignal): Promise<PartyReconciliationReport> {
    return this.snapshot(actor, signal, query => this.cached(query, "fin:party-rec", JSON.stringify(q), () => queryFinancePartyReconciliation(query, q)));
  }

  queryPartyStatement(actor: ActorContext, q: PartyStatementQuery, signal: AbortSignal): Promise<PartyStatementReport> {
    return this.snapshot(actor, signal, (query, identity) =>
      this.cached(query, "fin:party-stmt", JSON.stringify([Boolean(identity.canViewPurchase), q]), () => queryFinancePartyStatement(query, identity, q)),
    );
  }

  queryFundAccountSummary(actor: ActorContext, q: FundAccountSummaryQuery, signal: AbortSignal): Promise<FundAccountSummaryReport> {
    return this.snapshot(actor, signal, query => this.cached(query, "fin:fund-sum", JSON.stringify(q), () => queryFinanceFundAccountSummary(query, q)));
  }

  queryFundAccountLedger(actor: ActorContext, q: FundAccountLedgerQuery, signal: AbortSignal): Promise<FundAccountLedgerReport> {
    return this.snapshot(actor, signal, (query, identity) =>
      this.cached(query, "fin:fund-led", JSON.stringify([Boolean(identity.canViewPurchase), q]), () => queryFinanceFundAccountLedger(query, identity, q)),
    );
  }

  queryFundAccountSalesDay(actor: ActorContext, q: FundAccountSalesDayQuery, signal: AbortSignal): Promise<readonly FundAccountSalesDayItem[]> {
    return this.snapshot(actor, signal, query => this.cached(query, "fin:sales-day", JSON.stringify(q), () => queryFinanceFundAccountSalesDay(query, q)));
  }

  queryProfitReport(actor: ActorContext, q: ProfitReportQuery, signal: AbortSignal): Promise<ProfitReport> {
    return this.snapshot(actor, signal, query =>
      this.cached(query, "fin:profit", JSON.stringify(q), usePerfSummary => queryFinanceProfitReport(query, q, usePerfSummary)),
    );
  }
}

import type { ActorContext } from "./ports.ts";
import type {
  FinanceAdjustDirection,
  FinanceCategoryKind,
  FinanceDocKind,
  FinanceDocStatus,
  FinanceOriginKind,
  FinancePartyKind,
  FinanceScopeKind,
  FinanceStatGroup,
  FundAccountGroup,
} from "../../domain/src/finance.ts";

export type FinanceRole = "ADMIN" | "FINANCE";

export interface FinanceActorIdentity {
  readonly accountId: string;
  readonly staffId: string;
  readonly staffName: string;
  readonly role: FinanceRole;
  readonly canViewPurchase?: boolean;
}

export interface FinanceDocumentLineInput {
  readonly categoryId: string;
  readonly amount: string;
  readonly purpose: string | null;
}

export interface FinanceDocumentSettlementInput {
  readonly paymentAccountId: string;
  readonly paymentMethodId: string | null;
  readonly amount: string;
}

export interface FinanceDocumentDraftValues {
  readonly docKind: FinanceDocKind;
  readonly businessDate: string;
  readonly partyKind: FinancePartyKind | null;
  readonly partyId: string | null;
  readonly adjustDirection: FinanceAdjustDirection | null;
  readonly scopeKind: FinanceScopeKind | null;
  readonly hallId: string | null;
  readonly fromAccountId: string | null;
  readonly toAccountId: string | null;
  readonly totalAmount: string;
  readonly discountAmount: string;
  readonly excludeFromProfit?: boolean;
  readonly includeInProfit?: boolean;
  readonly note: string | null;
  readonly lines: readonly FinanceDocumentLineInput[];
  readonly settlements: readonly FinanceDocumentSettlementInput[];
}

export type FinanceDocumentCommand =
  | {
    readonly action: "SAVE_DRAFT" | "SAVE_AND_APPROVE";
    readonly requestKey: string;
    readonly id: string | null;
    readonly expectedVersion: number | null;
    readonly values: FinanceDocumentDraftValues;
  }
  | {
    readonly action: "APPROVE" | "VOID";
    readonly requestKey: string;
    readonly id: string;
    readonly expectedVersion: number;
  };

export interface FinanceDocumentCommandResult {
  readonly operationId: string;
  readonly documentId: string;
  readonly number: string;
  readonly status: FinanceDocStatus;
  readonly version: number;
}

export type FinanceCategoryCommand =
  | {
    readonly action: "CREATE";
    readonly requestKey: string;
    readonly kind: FinanceCategoryKind;
    readonly code: string;
    readonly name: string;
    readonly parentId: string | null;
    readonly statGroup: FinanceStatGroup;
    readonly includeInProfit: boolean;
    readonly description: string | null;
    readonly enabled: boolean;
  }
  | {
    readonly action: "EDIT";
    readonly requestKey: string;
    readonly id: string;
    readonly expectedVersion: number;
    readonly name: string;
    readonly statGroup: FinanceStatGroup;
    readonly includeInProfit: boolean;
    readonly description: string | null;
    readonly enabled: boolean;
  }
  | {
    readonly action: "DISABLE" | "RESTORE";
    readonly requestKey: string;
    readonly id: string;
    readonly expectedVersion: number;
  };

export interface FinanceCategoryCommandResult {
  readonly operationId: string;
  readonly categoryId: string;
  readonly version: number;
}

export interface FinanceCategoryRecord {
  readonly id: string;
  readonly kind: FinanceCategoryKind;
  readonly code: string;
  readonly name: string;
  readonly parentId: string | null;
  readonly parentName: string | null;
  readonly statGroup: FinanceStatGroup;
  readonly includeInProfit: boolean;
  readonly description: string | null;
  readonly isLeaf: boolean;
  readonly enabled: boolean;
  readonly version: number;
}

export interface FinanceReferencesResult {
  readonly halls: readonly { readonly id: string; readonly name: string; readonly enabled: boolean }[];
  readonly paymentMethods?: readonly { readonly id: string; readonly name: string; readonly enabled: boolean }[];
  readonly accounts: readonly {
    readonly id: string;
    readonly name: string;
    readonly enabled: boolean;
    readonly paymentMethodId: string;
    readonly paymentMethodName: string;
    readonly group: FundAccountGroup;
    readonly currentBalance: string;
  }[];
  readonly categories: readonly FinanceCategoryRecord[];
  readonly recentExpenseCategoryIds: readonly string[];
  readonly parties: readonly {
    readonly kind: FinancePartyKind;
    readonly id: string;
    readonly code: string;
    readonly name: string;
    readonly enabled: boolean;
    readonly netReceivable: string;
    readonly isRetail?: boolean;
    readonly txCount?: number;
  }[];
}

export interface FinanceDocumentListQuery {
  readonly docKind: FinanceDocKind | "ALL";
  readonly docKinds: readonly FinanceDocKind[] | null;
  readonly status: FinanceDocStatus | "ALL";
  readonly dateFrom: string | null;
  readonly dateTo: string | null;
  readonly partyKind: FinancePartyKind | null;
  readonly partyId: string | null;
  readonly paymentMethodId?: string | null;
  readonly accountId: string | null;
  readonly scopeKind: FinanceScopeKind | null;
  readonly hallId: string | null;
  readonly adjustSign?: "ALL" | "PAYABLE" | "RECEIVABLE";
  readonly search: string;
  readonly page: number;
  readonly pageSize: 0 | 20 | 50 | 100;
}

export interface FinanceDocumentListItem {
  readonly id: string;
  readonly number: string;
  readonly docKind: FinanceDocKind;
  readonly businessDate: string;
  readonly status: FinanceDocStatus;
  readonly originKind: FinanceOriginKind;
  readonly sourceNumber: string | null;
  readonly partyKind: FinancePartyKind | null;
  readonly partyId: string | null;
  readonly partyName: string | null;
  readonly adjustDirection: FinanceAdjustDirection | null;
  readonly scopeKind: FinanceScopeKind | null;
  readonly hallId: string | null;
  readonly hallName: string | null;
  readonly fromAccountName: string | null;
  readonly toAccountName: string | null;
  readonly accountSummary: string;
  readonly categorySummary: string;
  readonly totalAmount: string;
  readonly settledAmount: string;
  readonly discountAmount: string;
  readonly note: string | null;
  readonly creatorName: string | null;
  readonly version: number;
}

export interface FinanceDocumentListPage {
  readonly items: readonly FinanceDocumentListItem[];
  readonly total: number;
  readonly page: number;
  readonly pageSize: 0 | 20 | 50 | 100;
  readonly snapshotDigest?: string;
  readonly tabCounts: {
    readonly expense: number;
    readonly receipt: number;
    readonly transfer: number;
    readonly debtAdjust: number;
  };
  readonly summary: {
    readonly activeCount: number;
    readonly draftCount: number;
    readonly totalAmount: string;
    readonly settledAmount: string;
    readonly primaryAmount: string;
    readonly secondaryAmount: string;
    readonly totalDiscount: string;
  };
}

export interface FinanceDocumentDetail {
  readonly id: string;
  readonly number: string;
  readonly docKind: FinanceDocKind;
  readonly businessDate: string;
  readonly status: FinanceDocStatus;
  readonly originKind: FinanceOriginKind;
  readonly sourceNumber: string | null;
  readonly partyKind: FinancePartyKind | null;
  readonly partyId: string | null;
  readonly partyName: string | null;
  readonly partyCurrentNetReceivable: string | null;
  readonly adjustDirection: FinanceAdjustDirection | null;
  readonly scopeKind: FinanceScopeKind | null;
  readonly hallId: string | null;
  readonly hallName: string | null;
  readonly fromAccountId: string | null;
  readonly fromAccountName: string | null;
  readonly toAccountId: string | null;
  readonly toAccountName: string | null;
  readonly totalAmount: string;
  readonly discountAmount: string;
  readonly excludeFromProfit: boolean;
  readonly includeInProfit?: boolean;
  readonly note: string | null;
  readonly creatorName: string | null;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly version: number;
  readonly lines: readonly {
    readonly id: string;
    readonly lineNo: number;
    readonly categoryId: string;
    readonly categoryCode: string;
    readonly categoryName: string;
    readonly statGroup: FinanceStatGroup;
    readonly amount: string;
    readonly purpose: string | null;
  }[];
  readonly settlements: readonly {
    readonly id: string;
    readonly lineNo: number;
    readonly paymentAccountId: string;
    readonly paymentAccountName: string;
    readonly paymentMethodId: string | null;
    readonly paymentMethodName: string | null;
    readonly amount: string;
  }[];
}

export interface FinanceCategoryListQuery {
  readonly kind: FinanceCategoryKind | "ALL";
  readonly enabled: "ALL" | "ENABLED" | "DISABLED";
  readonly search: string;
}

export interface PartyReconciliationQuery {
  readonly partyKind: FinancePartyKind | "ALL";
  readonly search: string;
  readonly dateFrom: string | null;
  readonly dateTo: string | null;
  readonly onlyNonZero: boolean;
}

export interface PartyReconciliationRow {
  readonly partyKind: FinancePartyKind;
  readonly partyId: string;
  readonly code: string;
  readonly name: string;
  readonly openingNetReceivable: string;
  readonly periodNetDelta: string;
  readonly closingNetReceivable: string;
  readonly lastBusinessDate: string | null;
}

export interface PartyReconciliationReport {
  readonly rows: readonly PartyReconciliationRow[];
  readonly summary: {
    readonly totalSupplierPayable: string;
    readonly totalSupplierReceivable?: string;
    readonly totalCustomerReceivable: string;
    readonly totalCustomerPayable?: string;
    readonly totalPartyCount?: number;
    readonly activePartyCount: number;
    readonly debtAdjustCount: number;
  };
}

export interface PartyStatementQuery {
  readonly partyKind: FinancePartyKind;
  readonly partyId: string;
  readonly dateFrom: string | null;
  readonly dateTo: string | null;
  readonly hideCashSettled?: boolean;
  readonly page?: number;
  readonly pageSize?: 0 | 50 | 100 | 200;
}

export interface PartyStatementEntry {
  readonly businessDate: string;
  readonly sourceKind: "OPENING" | "PURCHASE" | "SALES" | "PAYMENT" | "RECEIPT" | "PARTY_ADJUST" | "EXPENSE";
  readonly documentId: string | null;
  readonly hasDetailPage?: boolean;
  readonly number: string;
  readonly quantity?: string | null;
  readonly summary: string;
  readonly scopeLabel?: string;
  readonly note?: string | null;
  readonly amount: string;
  readonly settledAmount?: string;
  readonly dueDelta?: string;
  readonly paidDelta?: string;
  readonly discountAmount: string;
  readonly netDelta: string;
  readonly runningNetReceivable: string;
}

export interface PartyStatementReport {
  readonly partyKind: FinancePartyKind;
  readonly partyId: string;
  readonly partyCode: string;
  readonly partyName: string;
  readonly openingNetReceivable: string;
  readonly periodIncreaseDebt: string;
  readonly periodSettled: string;
  readonly periodDueTotal?: string;
  readonly periodPaidTotal?: string;
  readonly periodDiscountTotal?: string;
  readonly periodQuantityTotal?: string | null;
  readonly periodNetDelta: string;
  readonly closingNetReceivable: string;
  readonly totalEntries?: number;
  readonly page?: number;
  readonly pageSize?: number;
  readonly entries: readonly PartyStatementEntry[];
}

export interface FundAccountSummaryQuery {
  readonly group: FundAccountGroup | "ALL";
  readonly search: string;
  readonly dateFrom: string | null;
  readonly dateTo: string | null;
  readonly onlyNonZero: boolean;
}

export interface FundAccountSummaryRow {
  readonly accountId: string;
  readonly accountName: string;
  readonly paymentMethodName: string;
  readonly group: FundAccountGroup;
  readonly enabled: boolean;
  readonly openingBalance: string;
  readonly periodInflow: string;
  readonly periodOutflow: string;
  readonly closingBalance: string;
}

export interface FundAccountSummaryReport {
  readonly rows: readonly FundAccountSummaryRow[];
  readonly summary: {
    readonly totalBalance: string;
    readonly bankPublicBalance: string;
    readonly wechatAlipayCashBalance: string;
    readonly mallCounterBalance: string;
    readonly periodInflow: string;
    readonly periodOutflow: string;
    readonly totalAccountCount: number;
  };
}

export interface FundAccountLedgerQuery {
  readonly accountId: string;
  readonly dateFrom: string | null;
  readonly dateTo: string | null;
  readonly collapseDailySales: boolean;
  readonly page?: number;
  readonly pageSize?: 0 | 50 | 100 | 200;
}

export interface FundAccountLedgerEntry {
  readonly businessDate: string;
  readonly sourceKind: "OPENING" | "SALES" | "SALES_DAILY" | "PURCHASE" | "PAYMENT" | "RECEIPT" | "EXPENSE" | "OTHER_INCOME" | "ACCOUNT_TRANSFER";
  readonly documentId: string | null;
  readonly number: string;
  readonly counterpartyOrSummary: string;
  readonly scopeLabel?: string;
  readonly note?: string | null;
  readonly delta: string;
  readonly inflow?: string;
  readonly outflow?: string;
  readonly runningBalance: string;
  readonly salesCount?: number;
}

export interface FundAccountLedgerReport {
  readonly accountId: string;
  readonly accountName: string;
  readonly group: FundAccountGroup;
  readonly openingBalance: string;
  readonly periodInflow: string;
  readonly periodOutflow: string;
  readonly closingBalance: string;
  readonly totalEntries?: number;
  readonly totalPages?: number;
  readonly page?: number;
  readonly pageSize?: number;
  readonly entries: readonly FundAccountLedgerEntry[];
}

export interface FundAccountSalesDayQuery {
  readonly accountId: string;
  readonly businessDate: string;
}

export interface FundAccountSalesDayItem {
  readonly salesId: string;
  readonly number: string;
  readonly businessTime: string;
  readonly hallName?: string | null;
  readonly customerName: string;
  readonly note?: string | null;
  readonly delta: string;
  readonly inflow?: string;
  readonly outflow?: string;
  readonly splitSummary: string | null;
}

export interface ProfitReportQuery {
  readonly dateFrom: string | null;
  readonly dateTo: string | null;
  readonly search: string;
  readonly drillUnitKey: string | null;
}

export interface ProfitReportRow {
  readonly unitKey: string;
  readonly scopeKind: FinanceScopeKind;
  readonly hallId: string | null;
  readonly unitName: string;
  readonly enabled: boolean;
  readonly netSales: string;
  readonly salesCount: number;
  readonly refCost: string;
  readonly grossProfit: string;
  readonly grossMarginPct: string | null;
  readonly operatingExpense: string;
  readonly expenseLines: number;
  readonly totalExpenseLines: number;
  readonly netContribution: string;
  readonly netMarginPct: string | null;
  readonly missingCostLines: number;
}

export interface ProfitReportDrillItem {
  readonly documentId: string;
  readonly number: string;
  readonly docKind: "EXPENSE" | "OTHER_INCOME" | "PAYMENT" | "RECEIPT" | "PARTY_ADJUST";
  readonly businessDate: string;
  readonly categoryCode: string;
  readonly categoryName: string;
  readonly statGroup: FinanceStatGroup;
  readonly amount: string;
  readonly purpose: string | null;
}

export interface ProfitMissingCostItem {
  readonly salesId: string;
  readonly number: string;
  readonly businessDate: string;
  readonly productId: string | null;
  readonly productCode: string;
  readonly productName: string;
  readonly colorName: string;
  readonly sizeName: string;
  readonly quantity: string;
  readonly dealPrice: string;
}

export interface ProfitReport {
  readonly rows: readonly ProfitReportRow[];
  readonly otherIncomeTotal: string;
  readonly settlementAdjustmentTotal: string;
  readonly settlementAdjustmentCount?: number;
  readonly summary: {
    readonly netSales: string;
    readonly refCost: string;
    readonly grossProfit: string;
    readonly grossMarginPct: string | null;
    readonly operatingExpense: string;
    readonly otherIncomeTotal: string;
    readonly settlementAdjustmentTotal: string;
    readonly settlementAdjustmentCount?: number;
    readonly netProfit: string;
    readonly netMarginPct: string | null;
    readonly totalSalesLines: number;
    readonly pricedSalesLines: number;
  };
  readonly drilldown: {
    readonly unitKey: string;
    readonly unitName: string;
    readonly totalAmount: string;
    readonly groupSummary: {
      readonly staffPayroll: string;
      readonly rentUtility: string;
      readonly otherExpense: string;
    };
    readonly items: readonly ProfitReportDrillItem[];
    readonly truncated: boolean;
  } | null;
  readonly missingCostDrilldown?: {
    readonly unitKey: string;
    readonly unitName: string;
    readonly totalCount: number;
    readonly items: readonly ProfitMissingCostItem[];
    readonly truncated: boolean;
  } | null;
}

export interface FinanceStore {
  executeDocumentCommand(actor: ActorContext, command: FinanceDocumentCommand, now: string): Promise<FinanceDocumentCommandResult>;
  executeCategoryCommand(actor: ActorContext, command: FinanceCategoryCommand, now: string): Promise<FinanceCategoryCommandResult>;
}

export interface FinanceQueryReader {
  readReferences(actor: ActorContext, signal: AbortSignal): Promise<FinanceReferencesResult>;
  listDocuments(actor: ActorContext, query: FinanceDocumentListQuery, signal: AbortSignal): Promise<FinanceDocumentListPage>;
  getDocumentDetail(actor: ActorContext, id: string, signal: AbortSignal): Promise<FinanceDocumentDetail>;
  listCategories(actor: ActorContext, query: FinanceCategoryListQuery, signal: AbortSignal): Promise<readonly FinanceCategoryRecord[]>;
  queryPartyReconciliation(actor: ActorContext, query: PartyReconciliationQuery, signal: AbortSignal): Promise<PartyReconciliationReport>;
  queryPartyStatement(actor: ActorContext, query: PartyStatementQuery, signal: AbortSignal): Promise<PartyStatementReport>;
  queryFundAccountSummary(actor: ActorContext, query: FundAccountSummaryQuery, signal: AbortSignal): Promise<FundAccountSummaryReport>;
  queryFundAccountLedger(actor: ActorContext, query: FundAccountLedgerQuery, signal: AbortSignal): Promise<FundAccountLedgerReport>;
  queryFundAccountSalesDay(actor: ActorContext, query: FundAccountSalesDayQuery, signal: AbortSignal): Promise<readonly FundAccountSalesDayItem[]>;
  queryProfitReport(actor: ActorContext, query: ProfitReportQuery, signal: AbortSignal): Promise<ProfitReport>;
}

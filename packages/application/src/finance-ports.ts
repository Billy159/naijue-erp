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
  OtherPartyCategory,
} from "../../domain/src/finance.ts";

export type FinanceRole = "ADMIN" | "FINANCE";

export interface FinanceActorIdentity {
  readonly accountId: string;
  readonly staffId: string;
  readonly staffName: string;
  readonly role: FinanceRole;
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
    readonly action: "APPROVE" | "UNAPPROVE" | "VOID";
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

export type OtherPartyCommand =
  | {
    readonly action: "CREATE";
    readonly requestKey: string;
    readonly code: string | null;
    readonly name: string;
    readonly category: OtherPartyCategory;
    readonly enabled: boolean;
  }
  | {
    readonly action: "EDIT";
    readonly requestKey: string;
    readonly id: string;
    readonly expectedVersion: number;
    readonly name: string;
    readonly category: OtherPartyCategory;
    readonly enabled: boolean;
  }
  | {
    readonly action: "DISABLE" | "RESTORE";
    readonly requestKey: string;
    readonly id: string;
    readonly expectedVersion: number;
  };

export interface OtherPartyCommandResult {
  readonly operationId: string;
  readonly partyId: string;
  readonly code: string;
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
    readonly enabled: boolean;
  }
  | {
    readonly action: "EDIT";
    readonly requestKey: string;
    readonly id: string;
    readonly expectedVersion: number;
    readonly name: string;
    readonly statGroup: FinanceStatGroup;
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

export interface FinanceReferencesResult {
  readonly halls: readonly { readonly id: string; readonly name: string; readonly enabled: boolean }[];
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
    readonly category: string | null;
    readonly enabled: boolean;
    readonly netReceivable: string;
  }[];
}

export interface FinanceCategoryRecord {
  readonly id: string;
  readonly kind: FinanceCategoryKind;
  readonly code: string;
  readonly name: string;
  readonly parentId: string | null;
  readonly parentName: string | null;
  readonly statGroup: FinanceStatGroup;
  readonly isLeaf: boolean;
  readonly enabled: boolean;
  readonly version: number;
}

export interface OtherPartyRecord {
  readonly id: string;
  readonly code: string;
  readonly name: string;
  readonly category: OtherPartyCategory;
  readonly enabled: boolean;
  readonly version: number;
}

export interface FinanceDocumentListQuery {
  readonly docKind: FinanceDocKind | "ALL";
  readonly status: FinanceDocStatus | "ALL";
  readonly originKind: FinanceOriginKind | "ALL";
  readonly dateFrom: string | null;
  readonly dateTo: string | null;
  readonly partyKind: FinancePartyKind | null;
  readonly partyId: string | null;
  readonly accountId: string | null;
  readonly scopeKind: FinanceScopeKind | null;
  readonly hallId: string | null;
  readonly search: string;
  readonly page: number;
  readonly pageSize: 20 | 50 | 100;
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
  readonly accountSummary: string;
  readonly categorySummary: string;
  readonly totalAmount: string;
  readonly discountAmount: string;
  readonly note: string | null;
  readonly creatorName: string | null;
  readonly approverName: string | null;
  readonly approvedAt: string | null;
  readonly version: number;
}

export interface FinanceDocumentListPage {
  readonly items: readonly FinanceDocumentListItem[];
  readonly total: number;
  readonly page: number;
  readonly pageSize: 20 | 50 | 100;
  readonly summary: {
    readonly approvedCount: number;
    readonly draftCount: number;
    readonly totalAmount: string;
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
  readonly companionPartyDelta?: string | null;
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
  readonly note: string | null;
  readonly creatorName: string | null;
  readonly approverName: string | null;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly approvedAt: string | null;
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

export interface OtherPartyListQuery {
  readonly search: string;
  readonly category: OtherPartyCategory | "ALL";
  readonly enabled: "ALL" | "ENABLED" | "DISABLED";
  readonly page: number;
  readonly pageSize: 20 | 50 | 100;
}

export interface OtherPartyListPage {
  readonly items: readonly OtherPartyRecord[];
  readonly total: number;
  readonly page: number;
  readonly pageSize: 20 | 50 | 100;
}

export interface FinanceCategoryListQuery {
  readonly kind: FinanceCategoryKind | "ALL";
  readonly statGroup: FinanceStatGroup | "ALL";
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
  readonly category: string | null;
  readonly openingNetReceivable: string;
  readonly periodIncreaseReceivable: string;
  readonly periodIncreasePayable: string;
  readonly closingNetReceivable: string;
  readonly lastBusinessDate: string | null;
}

export interface PartyReconciliationReport {
  readonly rows: readonly PartyReconciliationRow[];
  readonly summary: {
    readonly totalSupplierPayable: string;
    readonly totalReceivable: string;
    readonly totalOtherNet: string;
    readonly activePartyCount: number;
  };
}

export interface PartyStatementQuery {
  readonly partyKind: FinancePartyKind;
  readonly partyId: string;
  readonly dateFrom: string | null;
  readonly dateTo: string | null;
}

export interface PartyStatementEntry {
  readonly businessDate: string;
  readonly sourceKind: "OPENING" | "PURCHASE" | "SALES" | "PAYMENT" | "RECEIPT" | "PARTY_ADJUST";
  readonly documentId: string | null;
  readonly number: string;
  readonly originKind: FinanceOriginKind | "ERP";
  readonly summary: string;
  readonly amount: string;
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
  readonly closingNetReceivable: string;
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
  };
}

export interface FundAccountLedgerQuery {
  readonly accountId: string;
  readonly dateFrom: string | null;
  readonly dateTo: string | null;
}

export interface FundAccountLedgerEntry {
  readonly businessDate: string;
  readonly sourceKind: "OPENING" | "SALES" | "PURCHASE" | "PAYMENT" | "RECEIPT" | "EXPENSE" | "OTHER_INCOME" | "ACCOUNT_TRANSFER";
  readonly documentId: string | null;
  readonly number: string;
  readonly originKind: FinanceOriginKind | "ERP";
  readonly counterpartyOrSummary: string;
  readonly inflow: string;
  readonly outflow: string;
  readonly runningBalance: string;
}

export interface FundAccountLedgerReport {
  readonly accountId: string;
  readonly accountName: string;
  readonly group: FundAccountGroup;
  readonly openingBalance: string;
  readonly closingBalance: string;
  readonly entries: readonly FundAccountLedgerEntry[];
}

export interface ExpenseStatsQuery {
  readonly dateFrom: string | null;
  readonly dateTo: string | null;
  readonly scopeKind: FinanceScopeKind | "ALL";
  readonly hallId: string | null;
  readonly drillStatGroup: FinanceStatGroup | null;
}

export interface ExpenseStatsRow {
  readonly scopeKind: FinanceScopeKind;
  readonly hallId: string | null;
  readonly unitName: string;
  readonly staffPayroll: string;
  readonly mallRentComm: string;
  readonly mallUtilityMisc: string;
  readonly logisticsWarehouse: string;
  readonly travelOfficeTax: string;
  readonly totalExpense: string;
  readonly otherIncome: string;
}

export interface ExpenseStatsDrillItem {
  readonly documentId: string;
  readonly number: string;
  readonly docKind: "EXPENSE" | "OTHER_INCOME";
  readonly businessDate: string;
  readonly originKind: FinanceOriginKind;
  readonly unitName: string;
  readonly categoryCode: string;
  readonly categoryName: string;
  readonly statGroup: FinanceStatGroup;
  readonly amount: string;
  readonly purpose: string | null;
  readonly accountSummary: string;
}

export interface ExpenseStatsReport {
  readonly rows: readonly ExpenseStatsRow[];
  readonly summary: {
    readonly totalExpense: string;
    readonly staffPayroll: string;
    readonly mallRentComm: string;
    readonly mallUtilityMisc: string;
    readonly logisticsWarehouse: string;
    readonly travelOfficeTax: string;
    readonly totalOtherIncome: string;
  };
  readonly drilldown: readonly ExpenseStatsDrillItem[];
  readonly drilldownTotal: number;
  readonly drilldownTruncated: boolean;
}

export interface FinanceStore {
  executeDocumentCommand(actor: ActorContext, command: FinanceDocumentCommand, now: string): Promise<FinanceDocumentCommandResult>;
  executeOtherPartyCommand(actor: ActorContext, command: OtherPartyCommand, now: string): Promise<OtherPartyCommandResult>;
  executeCategoryCommand(actor: ActorContext, command: FinanceCategoryCommand, now: string): Promise<FinanceCategoryCommandResult>;
}

export interface FinanceQueryReader {
  readReferences(actor: ActorContext, signal: AbortSignal): Promise<FinanceReferencesResult>;
  listDocuments(actor: ActorContext, query: FinanceDocumentListQuery, signal: AbortSignal): Promise<FinanceDocumentListPage>;
  getDocumentDetail(actor: ActorContext, id: string, signal: AbortSignal): Promise<FinanceDocumentDetail>;
  listOtherParties(actor: ActorContext, query: OtherPartyListQuery, signal: AbortSignal): Promise<OtherPartyListPage>;
  listCategories(actor: ActorContext, query: FinanceCategoryListQuery, signal: AbortSignal): Promise<readonly FinanceCategoryRecord[]>;
  queryPartyReconciliation(actor: ActorContext, query: PartyReconciliationQuery, signal: AbortSignal): Promise<PartyReconciliationReport>;
  queryPartyStatement(actor: ActorContext, query: PartyStatementQuery, signal: AbortSignal): Promise<PartyStatementReport>;
  queryFundAccountSummary(actor: ActorContext, query: FundAccountSummaryQuery, signal: AbortSignal): Promise<FundAccountSummaryReport>;
  queryFundAccountLedger(actor: ActorContext, query: FundAccountLedgerQuery, signal: AbortSignal): Promise<FundAccountLedgerReport>;
  queryExpenseStats(actor: ActorContext, query: ExpenseStatsQuery, signal: AbortSignal): Promise<ExpenseStatsReport>;
}

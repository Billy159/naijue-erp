import { DomainError, requireDomain } from "../../domain/src/errors.ts";
import { businessDate, entityId } from "../../domain/src/values.ts";
import {
  FINANCE_ADJUST_DIRECTIONS,
  FINANCE_CATEGORY_KINDS,
  FINANCE_DOC_KINDS,
  FINANCE_DOC_STATUSES,
  FINANCE_ORIGIN_KINDS,
  FINANCE_PARTY_KINDS,
  FINANCE_SCOPE_KINDS,
  FINANCE_STAT_GROUPS,
  FUND_ACCOUNT_GROUPS,
  OTHER_PARTY_CATEGORIES,
  formatMinorMoney,
  parseNonNegativeMoney,
  parsePositiveMoney,
  sumMinor,
  type FinanceAdjustDirection,
  type FinanceCategoryKind,
  type FinanceDocKind,
  type FinanceDocStatus,
  type FinanceOriginKind,
  type FinancePartyKind,
  type FinanceScopeKind,
  type FinanceStatGroup,
  type FundAccountGroup,
  type OtherPartyCategory,
} from "../../domain/src/finance.ts";
import type { ActorContext } from "./ports.ts";
import type {
  ExpenseStatsQuery,
  FinanceCategoryCommand,
  FinanceCategoryListQuery,
  FinanceDocumentCommand,
  FinanceDocumentDraftValues,
  FinanceDocumentLineInput,
  FinanceDocumentListQuery,
  FinanceDocumentSettlementInput,
  FinanceQueryReader,
  FinanceStore,
  FundAccountLedgerQuery,
  FundAccountSummaryQuery,
  OtherPartyCommand,
  OtherPartyListQuery,
  PartyReconciliationQuery,
  PartyStatementQuery,
} from "./finance-ports.ts";

function bad(message: string): never {
  throw new DomainError("INVALID_FINANCE_INPUT", message);
}

function asObj(value: unknown, label = "请求参数"): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) bad(`${label}格式不正确`);
  return value as Record<string, unknown>;
}

function reqUuid(value: unknown, label: string): string {
  if (typeof value !== "string") bad(`${label}必须是有效标识`);
  try { return entityId("operation", value); } catch { bad(`${label}标识格式无效`); }
}

function optUuid(value: unknown, label: string): string | null {
  if (value === null || value === undefined || value === "") return null;
  return reqUuid(value, label);
}

function reqKey(value: unknown): string {
  if (typeof value !== "string" || value.trim().length === 0 || value.length > 200 || /[\x00-\x1f\x7f]/.test(value)) {
    bad("缺少有效的请求幂等键");
  }
  return value;
}

function reqText(value: unknown, label: string, maxLen = 200): string {
  if (typeof value !== "string" || value.trim().length === 0 || value.length > maxLen || value.includes("\0")) {
    bad(`${label}不能为空且长度不能超过 ${maxLen} 字`);
  }
  return value.trim();
}

function optText(value: unknown, maxLen = 1000): string | null {
  if (value === null || value === undefined) return null;
  if (typeof value !== "string" || value.length > maxLen || value.includes("\0")) bad("文本备注过长或含非法字符");
  const trimmed = value.trim();
  return trimmed.length === 0 ? null : trimmed;
}

function optDate(value: unknown, label: string): string | null {
  if (value === null || value === undefined || value === "") return null;
  if (typeof value !== "string") bad(`${label}日期格式无效`);
  try { return businessDate(value); } catch { bad(`${label}日期格式应为 YYYY-MM-DD`); }
}

function reqDate(value: unknown, label = "业务日期"): string {
  const parsed = optDate(value, label);
  if (!parsed) bad(`请填写${label}`);
  return parsed;
}

function checkEnum<T extends string>(value: unknown, allowed: readonly T[], label: string): T {
  if (typeof value !== "string" || !allowed.includes(value as T)) bad(`${label}选项无效`);
  return value as T;
}

function optEnum<T extends string>(value: unknown, allowed: readonly T[], label: string): T | null {
  if (value === null || value === undefined || value === "") return null;
  return checkEnum(value, allowed, label);
}

function reqVersion(value: unknown): number {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 1) bad("版本号无效");
  return value;
}

function parsePage(r: Record<string, unknown>): { page: number; pageSize: 20 | 50 | 100 } {
  const page = r.page === undefined ? 1 : r.page;
  const pageSize = r.pageSize === undefined ? 20 : r.pageSize;
  if (typeof page !== "number" || !Number.isSafeInteger(page) || page < 1) bad("页码无效");
  if (pageSize !== 20 && pageSize !== 50 && pageSize !== 100) bad("每页条数仅支持 20 / 50 / 100");
  return { page, pageSize };
}

export function parseFinanceDocumentValues(
  input: unknown,
  options?: { readonly allowHistoricalPartialSettlement?: boolean },
): FinanceDocumentDraftValues {
  const r = asObj(input, "单据内容");
  const docKind = checkEnum<FinanceDocKind>(r.docKind, FINANCE_DOC_KINDS, "单据类型");
  const businessDateVal = reqDate(r.businessDate);
  const partyKind = optEnum<FinancePartyKind>(r.partyKind, FINANCE_PARTY_KINDS, "往来方类型");
  const partyId = optUuid(r.partyId, "往来单位");
  const adjustDirection = optEnum<FinanceAdjustDirection>(r.adjustDirection, FINANCE_ADJUST_DIRECTIONS, "挂账方向");
  const scopeKind = optEnum<FinanceScopeKind>(r.scopeKind, FINANCE_SCOPE_KINDS, "费用归属");
  const hallId = optUuid(r.hallId, "归属营业厅");
  const fromAccountId = optUuid(r.fromAccountId, "转出账户");
  const toAccountId = optUuid(r.toAccountId, "转入账户");
  const totalMinor = parsePositiveMoney(r.totalAmount, "单据金额");
  const discountMinor = r.discountAmount === undefined || r.discountAmount === "" || r.discountAmount === null
    ? 0n
    : parseNonNegativeMoney(r.discountAmount, "抹零/折让金额");
  const note = optText(r.note, 2000);

  const rawLines = Array.isArray(r.lines) ? r.lines : [];
  const rawSettlements = Array.isArray(r.settlements) ? r.settlements : [];
  requireDomain(rawLines.length <= 200 && rawSettlements.length <= 50, "INVALID_FINANCE_INPUT", "明细行数超出上限");

  const lines: FinanceDocumentLineInput[] = rawLines.map((item, idx) => {
    const row = asObj(item, `第 ${idx + 1} 行项目`);
    return {
      categoryId: reqUuid(row.categoryId, `第 ${idx + 1} 行项目类别`),
      amount: formatMinorMoney(parsePositiveMoney(row.amount, `第 ${idx + 1} 行金额`)),
      purpose: optText(row.purpose, 500),
    };
  });

  const settlements: FinanceDocumentSettlementInput[] = rawSettlements.map((item, idx) => {
    const row = asObj(item, `第 ${idx + 1} 行结算账户`);
    return {
      paymentAccountId: reqUuid(row.paymentAccountId, `第 ${idx + 1} 行结算账户`),
      paymentMethodId: optUuid(row.paymentMethodId, `第 ${idx + 1} 行结算方式`),
      amount: formatMinorMoney(parsePositiveMoney(row.amount, `第 ${idx + 1} 行结算金额`)),
    };
  });

  const lineSum = sumMinor(lines.map(l => parsePositiveMoney(l.amount)));
  const settleSum = sumMinor(settlements.map(s => parsePositiveMoney(s.amount)));

  if (docKind === "PAYMENT" || docKind === "RECEIPT") {
    requireDomain(partyKind !== null && partyId !== null, "INVALID_FINANCE_INPUT", "请选择往来单位");
    requireDomain(adjustDirection === null && fromAccountId === null && toAccountId === null, "INVALID_FINANCE_INPUT", "单据字段与类型不匹配");
    requireDomain(lines.length === 0, "INVALID_FINANCE_INPUT", "收付款单不需要费用项目明细");
    requireDomain(settlements.length >= 1, "INVALID_FINANCE_INPUT", "请至少选择一个结算资金账户");
    requireDomain(settleSum === totalMinor, "INVALID_FINANCE_INPUT", "多账户结算金额合计必须等于单据总金额");
  } else if (docKind === "PARTY_ADJUST") {
    requireDomain(partyKind !== null && partyId !== null && adjustDirection !== null, "INVALID_FINANCE_INPUT", "请选择往来单位和挂账方向");
    requireDomain(lines.length === 0 && settlements.length === 0 && discountMinor === 0n, "INVALID_FINANCE_INPUT", "往来挂账单不涉及资金账户或折让");
    requireDomain(fromAccountId === null && toAccountId === null, "INVALID_FINANCE_INPUT", "往来挂账单不涉及转账账户");
  } else if (docKind === "EXPENSE") {
    requireDomain(partyKind === null && partyId === null && adjustDirection === null && fromAccountId === null && toAccountId === null, "INVALID_FINANCE_INPUT", "费用支出单不需要往来单位或转账账户");
    requireDomain(scopeKind !== null, "INVALID_FINANCE_INPUT", "请选择费用归属（指定营业厅或公司总部）");
    requireDomain(scopeKind === "HALL" ? hallId !== null : hallId === null, "INVALID_FINANCE_INPUT", scopeKind === "HALL" ? "请选择归属营业厅" : "公司总部公共费用不能再指定营业厅");
    requireDomain(discountMinor === 0n, "INVALID_FINANCE_INPUT", "费用支出单不设置折让金额");
    requireDomain(lines.length >= 1, "INVALID_FINANCE_INPUT", "请至少添加一行费用项目");
    requireDomain(lineSum === totalMinor, "INVALID_FINANCE_INPUT", "费用明细合计必须等于单据总金额");
    if (options?.allowHistoricalPartialSettlement) {
      requireDomain(settleSum <= totalMinor, "INVALID_FINANCE_INPUT", "历史费用单实付账户合计不能超过单据总金额");
    } else {
      requireDomain(settlements.length >= 1, "INVALID_FINANCE_INPUT", "请选择付款资金账户");
      requireDomain(settleSum === totalMinor, "INVALID_FINANCE_INPUT", "费用明细合计、付款账户合计必须等于单据总金额");
    }
  } else if (docKind === "OTHER_INCOME") {
    requireDomain(partyKind === null && partyId === null && adjustDirection === null && fromAccountId === null && toAccountId === null, "INVALID_FINANCE_INPUT", "其他收入单不需要往来单位或转账账户");
    requireDomain(scopeKind === null && hallId === null, "INVALID_FINANCE_INPUT", "其他收入单统一归口公司总部，不指定营业厅");
    requireDomain(discountMinor === 0n, "INVALID_FINANCE_INPUT", "其他收入单不设置折让金额");
    requireDomain(lines.length >= 1, "INVALID_FINANCE_INPUT", "请至少添加一行收入项目");
    requireDomain(lineSum === totalMinor, "INVALID_FINANCE_INPUT", "收入明细合计必须等于单据总金额");
    if (options?.allowHistoricalPartialSettlement) {
      requireDomain(settleSum <= totalMinor, "INVALID_FINANCE_INPUT", "历史收入单实收账户合计不能超过单据总金额");
    } else {
      requireDomain(settlements.length >= 1, "INVALID_FINANCE_INPUT", "请选择收款资金账户");
      requireDomain(settleSum === totalMinor, "INVALID_FINANCE_INPUT", "收入明细合计、收款账户合计必须等于单据总金额");
    }
  } else if (docKind === "ACCOUNT_TRANSFER") {
    requireDomain(partyKind === null && partyId === null && adjustDirection === null, "INVALID_FINANCE_INPUT", "账户转账单不涉及往来单位");
    requireDomain(fromAccountId !== null && toAccountId !== null, "INVALID_FINANCE_INPUT", "请选择转出账户和转入账户");
    requireDomain(fromAccountId !== toAccountId, "INVALID_FINANCE_INPUT", "转出账户和转入账户不能相同");
    requireDomain(lines.length === 0 && settlements.length === 0 && discountMinor === 0n, "INVALID_FINANCE_INPUT", "账户转账单为等额互转，无明细或折让");
  }

  return {
    docKind,
    businessDate: businessDateVal,
    partyKind,
    partyId,
    adjustDirection,
    scopeKind: docKind === "EXPENSE" ? scopeKind : (scopeKind ?? null),
    hallId: docKind === "EXPENSE" ? (scopeKind === "HALL" ? hallId : null) : hallId,
    fromAccountId,
    toAccountId,
    totalAmount: formatMinorMoney(totalMinor),
    discountAmount: formatMinorMoney(discountMinor),
    note,
    lines,
    settlements,
  };
}

export function parseFinanceDocumentCommand(input: unknown): FinanceDocumentCommand {
  const r = asObj(input);
  const action = checkEnum(r.action, ["SAVE_DRAFT", "SAVE_AND_APPROVE", "APPROVE", "UNAPPROVE", "VOID"] as const, "操作类型");
  const requestKey = reqKey(r.requestKey);
  if (action === "SAVE_DRAFT" || action === "SAVE_AND_APPROVE") {
    const id = optUuid(r.id, "单据ID");
    const expectedVersion = id === null ? null : reqVersion(r.expectedVersion);
    return {
      action,
      requestKey,
      id,
      expectedVersion,
      values: parseFinanceDocumentValues(r.values, { allowHistoricalPartialSettlement: id !== null }),
    };
  }
  return { action, requestKey, id: reqUuid(r.id, "单据ID"), expectedVersion: reqVersion(r.expectedVersion) };
}

export function parseOtherPartyCommand(input: unknown): OtherPartyCommand {
  const r = asObj(input);
  const action = checkEnum(r.action, ["CREATE", "EDIT", "DISABLE", "RESTORE"] as const, "操作类型");
  const requestKey = reqKey(r.requestKey);
  if (action === "CREATE") {
    return {
      action,
      requestKey,
      code: optText(r.code, 64),
      name: reqText(r.name, "往来单位名称", 200),
      category: checkEnum<OtherPartyCategory>(r.category ?? "个人及内部", OTHER_PARTY_CATEGORIES, "往来分类"),
      enabled: r.enabled === undefined ? true : Boolean(r.enabled),
    };
  }
  if (action === "EDIT") {
    return {
      action,
      requestKey,
      id: reqUuid(r.id, "其他往来ID"),
      expectedVersion: reqVersion(r.expectedVersion),
      name: reqText(r.name, "往来单位名称", 200),
      category: checkEnum<OtherPartyCategory>(r.category, OTHER_PARTY_CATEGORIES, "往来分类"),
      enabled: Boolean(r.enabled),
    };
  }
  return { action, requestKey, id: reqUuid(r.id, "其他往来ID"), expectedVersion: reqVersion(r.expectedVersion) };
}

export function parseFinanceCategoryCommand(input: unknown): FinanceCategoryCommand {
  const r = asObj(input);
  const action = checkEnum(r.action, ["CREATE", "EDIT", "DISABLE", "RESTORE"] as const, "操作类型");
  const requestKey = reqKey(r.requestKey);
  if (action === "CREATE") {
    const kind = checkEnum<FinanceCategoryKind>(r.kind, FINANCE_CATEGORY_KINDS, "项目性质");
    const statGroup = kind === "INCOME"
      ? "INCOME_OTHER"
      : checkEnum<FinanceStatGroup>(r.statGroup, FINANCE_STAT_GROUPS.filter(g => g !== "INCOME_OTHER"), "统计归类");
    return {
      action,
      requestKey,
      kind,
      code: reqText(r.code, "项目编码", 64),
      name: reqText(r.name, "项目名称", 200),
      parentId: optUuid(r.parentId, "上级分类"),
      statGroup,
      enabled: r.enabled === undefined ? true : Boolean(r.enabled),
    };
  }
  if (action === "EDIT") {
    return {
      action,
      requestKey,
      id: reqUuid(r.id, "项目ID"),
      expectedVersion: reqVersion(r.expectedVersion),
      name: reqText(r.name, "项目名称", 200),
      statGroup: checkEnum<FinanceStatGroup>(r.statGroup, FINANCE_STAT_GROUPS, "统计归类"),
      enabled: Boolean(r.enabled),
    };
  }
  return { action, requestKey, id: reqUuid(r.id, "项目ID"), expectedVersion: reqVersion(r.expectedVersion) };
}

export function parseFinanceDocumentListQuery(input: unknown): FinanceDocumentListQuery {
  const r = asObj(input ?? {});
  const { page, pageSize } = parsePage(r);
  const dateFrom = optDate(r.dateFrom, "开始");
  const dateTo = optDate(r.dateTo, "结束");
  if (dateFrom && dateTo && dateFrom > dateTo) bad("开始日期不能晚于结束日期");
  return {
    docKind: r.docKind === undefined || r.docKind === "ALL" ? "ALL" : checkEnum<FinanceDocKind>(r.docKind, FINANCE_DOC_KINDS, "单据类型"),
    status: r.status === undefined || r.status === "ALL" ? "ALL" : checkEnum<FinanceDocStatus>(r.status, FINANCE_DOC_STATUSES, "状态"),
    originKind: r.originKind === undefined || r.originKind === "ALL" ? "ALL" : checkEnum<FinanceOriginKind>(r.originKind, FINANCE_ORIGIN_KINDS, "单据来源"),
    dateFrom,
    dateTo,
    partyKind: optEnum<FinancePartyKind>(r.partyKind, FINANCE_PARTY_KINDS, "往来类型"),
    partyId: optUuid(r.partyId, "往来单位"),
    accountId: optUuid(r.accountId, "资金账户"),
    scopeKind: optEnum<FinanceScopeKind>(r.scopeKind, FINANCE_SCOPE_KINDS, "费用归属"),
    hallId: optUuid(r.hallId, "营业厅"),
    search: typeof r.search === "string" ? r.search.trim().slice(0, 200) : "",
    page,
    pageSize,
  };
}

export function parseOtherPartyListQuery(input: unknown): OtherPartyListQuery {
  const r = asObj(input ?? {});
  const { page, pageSize } = parsePage(r);
  return {
    search: typeof r.search === "string" ? r.search.trim().slice(0, 200) : "",
    category: r.category === undefined || r.category === "ALL" ? "ALL" : checkEnum<OtherPartyCategory>(r.category, OTHER_PARTY_CATEGORIES, "往来分类"),
    enabled: r.enabled === undefined ? "ENABLED" : checkEnum(r.enabled, ["ALL", "ENABLED", "DISABLED"] as const, "启用状态"),
    page,
    pageSize,
  };
}

export function parseFinanceCategoryListQuery(input: unknown): FinanceCategoryListQuery {
  const r = asObj(input ?? {});
  return {
    kind: r.kind === undefined || r.kind === "ALL" ? "ALL" : checkEnum<FinanceCategoryKind>(r.kind, FINANCE_CATEGORY_KINDS, "项目性质"),
    statGroup: r.statGroup === undefined || r.statGroup === "ALL" ? "ALL" : checkEnum<FinanceStatGroup>(r.statGroup, FINANCE_STAT_GROUPS, "统计归类"),
    enabled: r.enabled === undefined ? "ALL" : checkEnum(r.enabled, ["ALL", "ENABLED", "DISABLED"] as const, "启用状态"),
    search: typeof r.search === "string" ? r.search.trim().slice(0, 200) : "",
  };
}

export function parsePartyReconciliationQuery(input: unknown): PartyReconciliationQuery {
  const r = asObj(input ?? {});
  const dateFrom = optDate(r.dateFrom, "开始");
  const dateTo = optDate(r.dateTo, "结束");
  if (dateFrom && dateTo && dateFrom > dateTo) bad("开始日期不能晚于结束日期");
  return {
    partyKind: r.partyKind === undefined || r.partyKind === "ALL" ? "ALL" : checkEnum<FinancePartyKind>(r.partyKind, FINANCE_PARTY_KINDS, "往来类型"),
    search: typeof r.search === "string" ? r.search.trim().slice(0, 200) : "",
    dateFrom,
    dateTo,
    onlyNonZero: r.onlyNonZero === undefined ? true : Boolean(r.onlyNonZero),
  };
}

export function parsePartyStatementQuery(input: unknown): PartyStatementQuery {
  const r = asObj(input);
  const dateFrom = optDate(r.dateFrom, "开始");
  const dateTo = optDate(r.dateTo, "结束");
  if (dateFrom && dateTo && dateFrom > dateTo) bad("开始日期不能晚于结束日期");
  return {
    partyKind: checkEnum<FinancePartyKind>(r.partyKind, FINANCE_PARTY_KINDS, "往来类型"),
    partyId: reqUuid(r.partyId, "往来单位"),
    dateFrom,
    dateTo,
  };
}

export function parseFundAccountSummaryQuery(input: unknown): FundAccountSummaryQuery {
  const r = asObj(input ?? {});
  const dateFrom = optDate(r.dateFrom, "开始");
  const dateTo = optDate(r.dateTo, "结束");
  if (dateFrom && dateTo && dateFrom > dateTo) bad("开始日期不能晚于结束日期");
  return {
    group: r.group === undefined || r.group === "ALL" ? "ALL" : checkEnum<FundAccountGroup>(r.group, FUND_ACCOUNT_GROUPS, "账户分组"),
    search: typeof r.search === "string" ? r.search.trim().slice(0, 200) : "",
    dateFrom,
    dateTo,
    onlyNonZero: r.onlyNonZero === undefined ? false : Boolean(r.onlyNonZero),
  };
}

export function parseFundAccountLedgerQuery(input: unknown): FundAccountLedgerQuery {
  const r = asObj(input);
  const dateFrom = optDate(r.dateFrom, "开始");
  const dateTo = optDate(r.dateTo, "结束");
  if (dateFrom && dateTo && dateFrom > dateTo) bad("开始日期不能晚于结束日期");
  return { accountId: reqUuid(r.accountId, "资金账户"), dateFrom, dateTo };
}

export function parseExpenseStatsQuery(input: unknown): ExpenseStatsQuery {
  const r = asObj(input ?? {});
  const dateFrom = optDate(r.dateFrom, "开始");
  const dateTo = optDate(r.dateTo, "结束");
  if (dateFrom && dateTo && dateFrom > dateTo) bad("开始日期不能晚于结束日期");
  return {
    dateFrom,
    dateTo,
    scopeKind: r.scopeKind === undefined || r.scopeKind === "ALL" ? "ALL" : checkEnum<FinanceScopeKind>(r.scopeKind, FINANCE_SCOPE_KINDS, "费用归属"),
    hallId: optUuid(r.hallId, "营业厅"),
    drillStatGroup: optEnum<FinanceStatGroup>(r.drillStatGroup, FINANCE_STAT_GROUPS, "费用分类"),
  };
}

export interface FinanceServiceDependencies {
  readonly store: FinanceStore;
  readonly reader: FinanceQueryReader;
  readonly now: () => string;
}

export function createFinanceService(deps: FinanceServiceDependencies) {
  return Object.freeze({
    readReferences: (actor: ActorContext, signal: AbortSignal) => deps.reader.readReferences(actor, signal),
    listDocuments: (actor: ActorContext, input: unknown, signal: AbortSignal) =>
      deps.reader.listDocuments(actor, parseFinanceDocumentListQuery(input), signal),
    getDocumentDetail: (actor: ActorContext, input: unknown, signal: AbortSignal) => {
      const r = asObj(input);
      return deps.reader.getDocumentDetail(actor, reqUuid(r.id, "单据ID"), signal);
    },
    executeDocumentCommand: (actor: ActorContext, input: unknown) =>
      deps.store.executeDocumentCommand(actor, parseFinanceDocumentCommand(input), deps.now()),
    listOtherParties: (actor: ActorContext, input: unknown, signal: AbortSignal) =>
      deps.reader.listOtherParties(actor, parseOtherPartyListQuery(input), signal),
    executeOtherPartyCommand: (actor: ActorContext, input: unknown) =>
      deps.store.executeOtherPartyCommand(actor, parseOtherPartyCommand(input), deps.now()),
    listCategories: (actor: ActorContext, input: unknown, signal: AbortSignal) =>
      deps.reader.listCategories(actor, parseFinanceCategoryListQuery(input), signal),
    executeCategoryCommand: (actor: ActorContext, input: unknown) =>
      deps.store.executeCategoryCommand(actor, parseFinanceCategoryCommand(input), deps.now()),
    queryPartyReconciliation: (actor: ActorContext, input: unknown, signal: AbortSignal) =>
      deps.reader.queryPartyReconciliation(actor, parsePartyReconciliationQuery(input), signal),
    queryPartyStatement: (actor: ActorContext, input: unknown, signal: AbortSignal) =>
      deps.reader.queryPartyStatement(actor, parsePartyStatementQuery(input), signal),
    queryFundAccountSummary: (actor: ActorContext, input: unknown, signal: AbortSignal) =>
      deps.reader.queryFundAccountSummary(actor, parseFundAccountSummaryQuery(input), signal),
    queryFundAccountLedger: (actor: ActorContext, input: unknown, signal: AbortSignal) =>
      deps.reader.queryFundAccountLedger(actor, parseFundAccountLedgerQuery(input), signal),
    queryExpenseStats: (actor: ActorContext, input: unknown, signal: AbortSignal) =>
      deps.reader.queryExpenseStats(actor, parseExpenseStatsQuery(input), signal),
  });
}

export type FinanceService = ReturnType<typeof createFinanceService>;

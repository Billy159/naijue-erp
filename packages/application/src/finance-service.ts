import { DomainError, requireDomain } from "../../domain/src/errors.ts";
import { businessDate, entityId } from "../../domain/src/values.ts";
import {
  FINANCE_ADJUST_DIRECTIONS,
  FINANCE_CATEGORY_KINDS,
  FINANCE_DOC_KINDS,
  FINANCE_DOC_STATUSES,
  FINANCE_PARTY_KINDS,
  FINANCE_SCOPE_KINDS,
  FINANCE_STAT_GROUPS,
  FUND_ACCOUNT_GROUPS,
  formatMinorMoney,
  parseNonNegativeMoney,
  parseNonZeroMoney,
  parsePositiveMoney,
  sumMinor,
  type FinanceAdjustDirection,
  type FinanceCategoryKind,
  type FinanceDocKind,
  type FinanceDocStatus,
  type FinancePartyKind,
  type FinanceScopeKind,
  type FinanceStatGroup,
  type FundAccountGroup,
} from "../../domain/src/finance.ts";
import type { ActorContext } from "./ports.ts";
import type {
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
  FundAccountSalesDayQuery,
  FundAccountSummaryQuery,
  PartyReconciliationQuery,
  PartyStatementQuery,
  ProfitReportQuery,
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

function parsePage(r: Record<string, unknown>): { page: number; pageSize: 0 | 20 | 50 | 100 } {
  const page = r.page === undefined ? 1 : r.page;
  const pageSize = r.pageSize === undefined ? 20 : r.pageSize;
  if (typeof page !== "number" || !Number.isSafeInteger(page) || page < 1) bad("页码无效");
  if (pageSize !== 0 && pageSize !== 20 && pageSize !== 50 && pageSize !== 100) bad("每页条数仅支持 20 / 50 / 100 或全部");
  return { page, pageSize };
}

function parseLedgerPage(r: Record<string, unknown>): { page: number; pageSize: 0 | 50 | 100 | 200 } {
  const page = r.page === undefined ? 1 : r.page;
  const pageSize = r.pageSize === undefined ? 200 : r.pageSize;
  if (typeof page !== "number" || !Number.isSafeInteger(page) || page < 1) bad("页码无效");
  if (pageSize !== 0 && pageSize !== 50 && pageSize !== 100 && pageSize !== 200) bad("每页条数仅支持 50 / 100 / 200 或全部");
  return { page, pageSize };
}

export function parseFinanceDocumentValues(input: unknown): FinanceDocumentDraftValues {
  const r = asObj(input, "单据内容");
  const docKind = checkEnum<FinanceDocKind>(r.docKind, FINANCE_DOC_KINDS, "单据类型");
  const businessDateVal = reqDate(r.businessDate);
  const partyKind = optEnum<FinancePartyKind>(r.partyKind, FINANCE_PARTY_KINDS, "往来方类型");
  const partyId = optUuid(r.partyId, "往来单位");
  const adjustDirection = optEnum<FinanceAdjustDirection>(r.adjustDirection, FINANCE_ADJUST_DIRECTIONS, "欠款方向");
  const scopeKind = optEnum<FinanceScopeKind>(r.scopeKind, FINANCE_SCOPE_KINDS, "费用归属");
  const hallId = optUuid(r.hallId, "归属营业厅");
  const fromAccountId = optUuid(r.fromAccountId, "转出账户");
  const toAccountId = optUuid(r.toAccountId, "转入账户");

  const totalMinor = (docKind === "ACCOUNT_TRANSFER" || docKind === "PARTY_ADJUST")
    ? parsePositiveMoney(r.totalAmount, "单据金额")
    : parseNonZeroMoney(r.totalAmount, "单据金额");
  const discountMinor = r.discountAmount === undefined || r.discountAmount === "" || r.discountAmount === null
    ? 0n
    : parseNonNegativeMoney(r.discountAmount, "抹零金额");
  const excludeFromProfit = Boolean(r.excludeFromProfit);
  if (r.includeInProfit !== undefined && typeof r.includeInProfit !== "boolean") bad("计入利润标记格式无效");
  const includeInProfit = r.includeInProfit === true;
  const note = optText(r.note, 2000);

  const rawLines = Array.isArray(r.lines) ? r.lines : [];
  const rawSettlements = Array.isArray(r.settlements) ? r.settlements : [];
  requireDomain(rawLines.length <= 200 && rawSettlements.length <= 50, "INVALID_FINANCE_INPUT", "明细行数超出上限");

  const lines: FinanceDocumentLineInput[] = rawLines.map((item, idx) => {
    const row = asObj(item, `第 ${idx + 1} 行项目`);
    return {
      categoryId: reqUuid(row.categoryId, `第 ${idx + 1} 行项目类别`),
      amount: formatMinorMoney(parseNonZeroMoney(row.amount, `第 ${idx + 1} 行金额`)),
      purpose: optText(row.purpose, 500),
    };
  });

  const settlements: FinanceDocumentSettlementInput[] = rawSettlements.map((item, idx) => {
    const row = asObj(item, `第 ${idx + 1} 行结算账户`);
    return {
      paymentAccountId: reqUuid(row.paymentAccountId, `第 ${idx + 1} 行结算账户`),
      paymentMethodId: optUuid(row.paymentMethodId, `第 ${idx + 1} 行结算方式`),
      amount: formatMinorMoney(parseNonZeroMoney(row.amount, `第 ${idx + 1} 行结算金额`)),
    };
  });

  const lineSum = sumMinor(lines.map(l => parseNonZeroMoney(l.amount)));
  const settleMinors = settlements.map(s => parseNonZeroMoney(s.amount));
  const settleSum = sumMinor(settleMinors);
  if (settleMinors.length > 0) {
    requireDomain(
      settleMinors.every(m => (totalMinor > 0n ? m > 0n : m < 0n)),
      "INVALID_FINANCE_INPUT",
      "结算账户金额方向必须与单据总金额一致，禁止正负混填",
    );
  }

  if (docKind === "PAYMENT" || docKind === "RECEIPT") {
    requireDomain(partyKind !== null && partyId !== null, "INVALID_FINANCE_INPUT", "请选择往来单位");
    requireDomain(adjustDirection === null && scopeKind === null && hallId === null && fromAccountId === null && toAccountId === null, "INVALID_FINANCE_INPUT", "单据字段与类型不匹配");
    requireDomain(lines.length === 0, "INVALID_FINANCE_INPUT", "往来收付款不需要项目明细");
    requireDomain(settlements.length >= 1, "INVALID_FINANCE_INPUT", "请至少选择一个资金账户");
    requireDomain(settleSum === totalMinor, "INVALID_FINANCE_INPUT", "账户金额合计必须等于单据总金额");
    if (totalMinor < 0n) {
      requireDomain(discountMinor === 0n, "INVALID_FINANCE_INPUT", "红字退款不能填写抹零");
    }
  } else if (docKind === "PARTY_ADJUST") {
    requireDomain(partyKind !== null && partyId !== null && adjustDirection !== null, "INVALID_FINANCE_INPUT", "请选择往来单位和欠款方向");
    requireDomain(lines.length === 0 && settlements.length === 0 && discountMinor === 0n, "INVALID_FINANCE_INPUT", "登记欠账不涉及资金账户或抹零");
    requireDomain(scopeKind === null && hallId === null && fromAccountId === null && toAccountId === null, "INVALID_FINANCE_INPUT", "登记欠账字段不匹配");
  } else if (docKind === "EXPENSE") {
    requireDomain((partyKind === null) === (partyId === null), "INVALID_FINANCE_INPUT", "往来单位信息不完整");
    requireDomain(adjustDirection === null && fromAccountId === null && toAccountId === null, "INVALID_FINANCE_INPUT", "日常费用不需要转账账户或欠款方向");
    requireDomain(scopeKind !== null, "INVALID_FINANCE_INPUT", "请选择费用归属（营业厅或总部公共）");
    requireDomain(scopeKind === "HALL" ? hallId !== null : hallId === null, "INVALID_FINANCE_INPUT", scopeKind === "HALL" ? "请选择归属营业厅" : "总部公共费用不能再指定营业厅");
    requireDomain(discountMinor === 0n, "INVALID_FINANCE_INPUT", "日常费用不设置抹零金额");
    requireDomain(lines.length >= 1, "INVALID_FINANCE_INPUT", "请至少添加一行费用明细");
    requireDomain(lineSum === totalMinor, "INVALID_FINANCE_INPUT", "费用明细合计必须等于单据总金额");
    if (settlements.length === 0) {
      requireDomain(partyKind !== null && partyId !== null, "INVALID_FINANCE_INPUT", "未选择付款账户时，请填写挂账往来单位");
    } else if (partyKind !== null && partyId !== null) {
      const withinBounds = totalMinor > 0n
        ? (settleSum >= 0n && settleSum <= totalMinor)
        : (settleSum <= 0n && settleSum >= totalMinor);
      requireDomain(withinBounds, "INVALID_FINANCE_INPUT", "挂账费用单的实付金额不能超过费用明细合计或与费用方向相反");
    } else {
      requireDomain(settleSum === totalMinor, "INVALID_FINANCE_INPUT", "付款账户合计必须等于费用明细合计");
    }
  } else if (docKind === "OTHER_INCOME") {
    requireDomain(partyKind === null && partyId === null && adjustDirection === null && scopeKind === null && hallId === null && fromAccountId === null && toAccountId === null, "INVALID_FINANCE_INPUT", "其他收入不需要往来单位、门店或转账账户");
    requireDomain(discountMinor === 0n, "INVALID_FINANCE_INPUT", "其他收入不设置抹零金额");
    requireDomain(lines.length >= 1, "INVALID_FINANCE_INPUT", "请至少添加一行收入项目");
    requireDomain(lineSum === totalMinor, "INVALID_FINANCE_INPUT", "收入明细合计必须等于单据总金额");
    requireDomain(settlements.length >= 1, "INVALID_FINANCE_INPUT", "请选择收款账户");
    requireDomain(settleSum === totalMinor, "INVALID_FINANCE_INPUT", "收款账户合计必须等于收入明细合计");
  } else if (docKind === "ACCOUNT_TRANSFER") {
    requireDomain(partyKind === null && partyId === null && adjustDirection === null && scopeKind === null && hallId === null, "INVALID_FINANCE_INPUT", "账户转账不涉及往来单位或门店");
    requireDomain(fromAccountId !== null && toAccountId !== null, "INVALID_FINANCE_INPUT", "请选择转出账户和转入账户");
    requireDomain(fromAccountId !== toAccountId, "INVALID_FINANCE_INPUT", "转出账户和转入账户不能相同");
    requireDomain(lines.length === 0 && settlements.length === 0 && discountMinor === 0n, "INVALID_FINANCE_INPUT", "账户转账为等额互转，无明细或抹零");
  }

  return {
    docKind,
    businessDate: businessDateVal,
    partyKind,
    partyId,
    adjustDirection,
    scopeKind: docKind === "EXPENSE" ? scopeKind : null,
    hallId: docKind === "EXPENSE" && scopeKind === "HALL" ? hallId : null,
    fromAccountId,
    toAccountId,
    totalAmount: formatMinorMoney(totalMinor),
    discountAmount: formatMinorMoney(discountMinor),
    excludeFromProfit: docKind === "OTHER_INCOME" ? excludeFromProfit : false,
    ...(docKind === "PARTY_ADJUST" && includeInProfit ? { includeInProfit: true } : {}),
    note,
    lines,
    settlements,
  };
}

export function parseFinanceDocumentCommand(input: unknown): FinanceDocumentCommand {
  const r = asObj(input);
  const action = checkEnum(r.action, ["SAVE_DRAFT", "SAVE_AND_APPROVE", "APPROVE", "VOID"] as const, "操作类型");
  const requestKey = reqKey(r.requestKey);
  if (action === "SAVE_DRAFT" || action === "SAVE_AND_APPROVE") {
    const id = optUuid(r.id, "单据ID");
    const expectedVersion = id === null ? null : reqVersion(r.expectedVersion);
    const values = parseFinanceDocumentValues(r.values);
    if (action === "SAVE_DRAFT") {
      requireDomain(
        values.docKind !== "ACCOUNT_TRANSFER" && values.docKind !== "PARTY_ADJUST",
        "INVALID_FINANCE_INPUT",
        "账户转账和登记欠账不支持暂存草稿，请直接保存",
      );
    }
    return { action, requestKey, id, expectedVersion, values };
  }
  return { action, requestKey, id: reqUuid(r.id, "单据ID"), expectedVersion: reqVersion(r.expectedVersion) };
}

export function parseFinanceCategoryCommand(input: unknown): FinanceCategoryCommand {
  const r = asObj(input);
  const action = checkEnum(r.action, ["CREATE", "EDIT", "DISABLE", "RESTORE"] as const, "操作类型");
  const requestKey = reqKey(r.requestKey);
  if (action === "CREATE") {
    const kind = checkEnum<FinanceCategoryKind>(r.kind, FINANCE_CATEGORY_KINDS, "项目性质");
    const statGroup = kind === "INCOME"
      ? "INCOME_OTHER"
      : checkEnum<FinanceStatGroup>(r.statGroup, FINANCE_STAT_GROUPS.filter(g => g !== "INCOME_OTHER"), "利润表大类");
    return {
      action,
      requestKey,
      kind,
      code: reqText(r.code, "项目编码", 64),
      name: reqText(r.name, "项目名称", 200),
      parentId: optUuid(r.parentId, "上级分类"),
      statGroup,
      includeInProfit: r.includeInProfit === undefined ? true : Boolean(r.includeInProfit),
      description: optText(r.description, 300),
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
      statGroup: checkEnum<FinanceStatGroup>(r.statGroup, FINANCE_STAT_GROUPS, "利润表大类"),
      includeInProfit: r.includeInProfit === undefined ? true : Boolean(r.includeInProfit),
      description: optText(r.description, 300),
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
  let docKinds: readonly FinanceDocKind[] | null = null;
  if (Array.isArray(r.docKinds) && r.docKinds.length > 0) {
    docKinds = r.docKinds.map(k => checkEnum<FinanceDocKind>(k, FINANCE_DOC_KINDS, "单据类型"));
  }
  return {
    docKind: r.docKind === undefined || r.docKind === "ALL" ? "ALL" : checkEnum<FinanceDocKind>(r.docKind, FINANCE_DOC_KINDS, "单据类型"),
    docKinds,
    status: r.status === undefined || r.status === "ALL" ? "ALL" : checkEnum<FinanceDocStatus>(r.status, FINANCE_DOC_STATUSES, "状态"),
    dateFrom,
    dateTo,
    partyKind: optEnum<FinancePartyKind>(r.partyKind, FINANCE_PARTY_KINDS, "往来类型"),
    partyId: optUuid(r.partyId, "往来单位"),
    paymentMethodId: optUuid(r.paymentMethodId, "支付方式"),
    accountId: optUuid(r.accountId, "资金账户"),
    scopeKind: optEnum<FinanceScopeKind>(r.scopeKind, FINANCE_SCOPE_KINDS, "费用归属"),
    hallId: optUuid(r.hallId, "营业厅"),
    adjustSign: r.adjustSign === undefined || r.adjustSign === "ALL" ? "ALL" : checkEnum(r.adjustSign, ["PAYABLE", "RECEIVABLE"] as const, "欠款方向"),
    search: typeof r.search === "string" ? r.search.trim().slice(0, 200) : "",
    page,
    pageSize,
  };
}

export function parseFinanceCategoryListQuery(input: unknown): FinanceCategoryListQuery {
  const r = asObj(input ?? {});
  return {
    kind: r.kind === undefined || r.kind === "ALL" ? "ALL" : checkEnum<FinanceCategoryKind>(r.kind, FINANCE_CATEGORY_KINDS, "项目性质"),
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
  const { page, pageSize } = parseLedgerPage(r);
  return {
    partyKind: checkEnum<FinancePartyKind>(r.partyKind, FINANCE_PARTY_KINDS, "往来类型"),
    partyId: reqUuid(r.partyId, "往来单位"),
    dateFrom,
    dateTo,
    hideCashSettled: Boolean(r.hideCashSettled),
    page,
    pageSize,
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
    onlyNonZero: r.onlyNonZero === undefined ? true : Boolean(r.onlyNonZero),
  };
}

export function parseFundAccountLedgerQuery(input: unknown): FundAccountLedgerQuery {
  const r = asObj(input);
  const dateFrom = optDate(r.dateFrom, "开始");
  const dateTo = optDate(r.dateTo, "结束");
  if (dateFrom && dateTo && dateFrom > dateTo) bad("开始日期不能晚于结束日期");
  const { page, pageSize } = parseLedgerPage(r);
  return {
    accountId: reqUuid(r.accountId, "资金账户"),
    dateFrom,
    dateTo,
    collapseDailySales: r.collapseDailySales === undefined ? true : Boolean(r.collapseDailySales),
    page,
    pageSize,
  };
}

export function parseFundAccountSalesDayQuery(input: unknown): FundAccountSalesDayQuery {
  const r = asObj(input);
  return {
    accountId: reqUuid(r.accountId, "资金账户"),
    businessDate: reqDate(r.businessDate, "业务日期"),
  };
}

export function parseProfitReportQuery(input: unknown): ProfitReportQuery {
  const r = asObj(input ?? {});
  const dateFrom = optDate(r.dateFrom, "开始");
  const dateTo = optDate(r.dateTo, "结束");
  if (dateFrom && dateTo && dateFrom > dateTo) bad("开始日期不能晚于结束日期");
  let drillUnitKey: string | null = null;
  if (typeof r.drillUnitKey === "string" && r.drillUnitKey.trim().length > 0) {
    const rawKey = r.drillUnitKey.trim();
    if (rawKey === "WAREHOUSE" || rawKey === "HQ" || rawKey === "OTHER_INCOME" || rawKey === "SETTLEMENT_ADJUST" || rawKey === "MISSING_COST:HQ") {
      drillUnitKey = rawKey;
    } else if (rawKey.startsWith("HALL:")) {
      drillUnitKey = `HALL:${reqUuid(rawKey.slice(5), "营业厅")}`;
    } else if (rawKey.startsWith("MISSING_COST:HALL:")) {
      drillUnitKey = `MISSING_COST:HALL:${reqUuid(rawKey.slice(18), "营业厅")}`;
    } else {
      bad("穿透单元标识无效");
    }
  }
  return {
    dateFrom,
    dateTo,
    search: typeof r.search === "string" ? r.search.trim().slice(0, 200) : "",
    drillUnitKey,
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
    queryFundAccountSalesDay: (actor: ActorContext, input: unknown, signal: AbortSignal) =>
      deps.reader.queryFundAccountSalesDay(actor, parseFundAccountSalesDayQuery(input), signal),
    queryProfitReport: (actor: ActorContext, input: unknown, signal: AbortSignal) =>
      deps.reader.queryProfitReport(actor, parseProfitReportQuery(input), signal),
  });
}

export type FinanceService = ReturnType<typeof createFinanceService>;

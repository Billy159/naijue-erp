import type { HttpQueryOptions } from '../transport/http-query.ts';
import type {
  ExpenseStatsQuery,
  ExpenseStatsReport,
  FinanceCategoryCommand,
  FinanceCategoryCommandResult,
  FinanceCategoryListQuery,
  FinanceCategoryRecord,
  FinanceDocumentCommand,
  FinanceDocumentCommandResult,
  FinanceDocumentDetail,
  FinanceDocumentListPage,
  FinanceDocumentListQuery,
  FinanceReferencesResult,
  FundAccountLedgerQuery,
  FundAccountLedgerReport,
  FundAccountSummaryQuery,
  FundAccountSummaryReport,
  OtherPartyCommand,
  OtherPartyCommandResult,
  OtherPartyListPage,
  OtherPartyListQuery,
  PartyReconciliationQuery,
  PartyReconciliationReport,
  PartyStatementQuery,
  PartyStatementReport,
} from '../../../../packages/application/src/finance-ports.ts';
import type {
  FinanceAdjustDirection,
  FinanceDocKind,
  FinanceDocStatus,
  FinancePartyKind,
  FinanceStatGroup,
  FundAccountGroup,
} from '../../../../packages/domain/src/finance.ts';

export class FinanceHttpError extends Error {
  readonly kind: 'unauthenticated' | 'forbidden' | 'conflict' | 'invalid' | 'not-found' | 'network' | 'aborted' | 'server';
  readonly code: string;
  readonly status: number | null;
  constructor(kind: FinanceHttpError['kind'], code: string, message: string, status: number | null = null) {
    super(message);
    this.name = kind === 'aborted' ? 'AbortError' : 'FinanceHttpError';
    this.kind = kind;
    this.code = code;
    this.status = status;
  }
}

export const DOC_KIND_LABELS: Readonly<Record<FinanceDocKind, string>> = Object.freeze({
  PAYMENT: '付款单',
  RECEIPT: '收款单',
  PARTY_ADJUST: '往来挂账单',
  EXPENSE: '费用支出单',
  OTHER_INCOME: '其他收入单',
  ACCOUNT_TRANSFER: '账户转账单',
});

export const DOC_STATUS_LABELS: Readonly<Record<FinanceDocStatus, string>> = Object.freeze({
  DRAFT: '草稿',
  APPROVED: '已审核',
  VOID: '已作废',
});

export const PARTY_KIND_LABELS: Readonly<Record<FinancePartyKind, string>> = Object.freeze({
  SUPPLIER: '供应商',
  OTHER_PARTY: '其他往来',
  CUSTOMER: '客户',
});

export const ADJUST_DIRECTION_META: Readonly<Record<FinanceAdjustDirection, { readonly label: string; readonly hint: string; readonly example: string }>> = Object.freeze({
  PAYABLE_UP: { label: '应付增加', hint: '公司多欠对方钱', example: '例如：补录欠货款、年终返利/代垫欠款' },
  RECEIVABLE_UP: { label: '应收增加', hint: '对方多欠公司钱', example: '例如：员工借备用金、商场押金挂账' },
  PAYABLE_DOWN: { label: '应付减少', hint: '少欠对方钱（免除/折抵）', example: '例如：供应商质量扣款、免除尾款' },
  RECEIVABLE_DOWN: { label: '应收减少', hint: '对方少欠公司钱（核销/免除）', example: '例如：坏账核销、商场免赔扣减' },
});

export const STAT_GROUP_LABELS: Readonly<Record<FinanceStatGroup, string>> = Object.freeze({
  STAFF_PAYROLL: '工资提成社保',
  MALL_RENT_COMM: '商场房租扣点',
  MALL_UTILITY_MISC: '物业水电与商场杂费',
  LOGISTICS_WAREHOUSE: '物流运费与仓储包装',
  TRAVEL_OFFICE_TAX: '差旅办公税费及其他',
  INCOME_OTHER: '其他收入',
});

export const ACCOUNT_GROUP_LABELS: Readonly<Record<FundAccountGroup, string>> = Object.freeze({
  BANK_PUBLIC: '对公与银行卡',
  WECHAT_ALIPAY_CASH: '微信支付宝与备用金',
  MALL_COUNTER: '商场收银台 (9xxxx)',
});

export function formatMoney(value: string | number | null | undefined): string {
  const num = Number(value ?? 0);
  if (!Number.isFinite(num)) return '0.00';
  return num.toLocaleString('zh-CN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

export function formatSignedBalance(value: string): { readonly label: string; readonly amount: string; readonly tone: 'payable' | 'receivable' | 'zero' } {
  const num = Number(value);
  if (!Number.isFinite(num) || Math.abs(num) < 0.005) return { label: '已结清', amount: '0.00', tone: 'zero' };
  if (num < 0) return { label: '应付（我方欠对方）', amount: formatMoney(Math.abs(num)), tone: 'payable' };
  return { label: '应收（对方欠我方）', amount: formatMoney(num), tone: 'receivable' };
}

export function todayIso(): string {
  const d = new Date();
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

export async function downloadFinanceWorkbook(
  createWorkbook: (rows: readonly (readonly string[])[], title: string, signal?: AbortSignal) => Promise<Uint8Array<ArrayBuffer>>,
  rows: readonly (readonly string[])[],
  sheetTitle: string,
  fileName: string,
): Promise<void> {
  const bytes = await createWorkbook(rows, sheetTitle);
  const blob = new Blob([bytes], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
  const url = URL.createObjectURL(blob);
  try {
    const a = document.createElement('a');
    a.href = url;
    a.download = fileName;
    document.body.append(a);
    a.click();
    a.remove();
  } finally {
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
}

export function createFinanceHttpClient(http: HttpQueryOptions) {
  const base = http.origin.replace(/\/$/, '') + http.basePath.replace(/\/$/, '');

  async function post<T>(path: string, body: unknown, signal?: AbortSignal): Promise<T> {
    let response: Response;
    try {
      response = await http.fetch(`${base}${path}`, {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'content-type': 'application/json', accept: 'application/json' },
        body: JSON.stringify(body ?? {}),
        ...(signal ? { signal } : {}),
      });
    } catch (err) {
      if ((err as { name?: string })?.name === 'AbortError' || signal?.aborted) {
        throw new FinanceHttpError('aborted', 'ABORTED', '请求已取消');
      }
      throw new FinanceHttpError('network', 'NETWORK_ERROR', '网络连接中断，请检查网络后重试');
    }

    let payload: unknown = null;
    let jsonParseFailed = false;
    try {
      payload = await response.json();
    } catch {
      payload = null;
      jsonParseFailed = true;
    }

    if (!response.ok) {
      const errObj = (payload as { error?: { code?: string; message?: string } } | null)?.error;
      const code = typeof errObj?.code === 'string' ? errObj.code : `HTTP_${response.status}`;
      const message = typeof errObj?.message === 'string' && errObj.message.trim()
        ? errObj.message
        : response.status === 401 ? '登录已失效，请重新登录'
        : response.status === 403 ? '当前账号无权访问此财务功能'
        : response.status === 409 ? '数据状态已发生变化，请刷新后再试'
        : '操作失败，请稍后重试';
      const kind = response.status === 401 ? 'unauthenticated'
        : response.status === 403 ? 'forbidden'
        : response.status === 404 ? 'not-found'
        : response.status === 409 ? 'conflict'
        : response.status === 400 || response.status === 422 ? 'invalid'
        : 'server';
      throw new FinanceHttpError(kind, code, message, response.status);
    }

    if (jsonParseFailed || payload === null) {
      throw new FinanceHttpError('network', 'MALFORMED_RESPONSE', '服务端响应中断或不完整，请重试确认操作结果', response.status);
    }
    return payload as T;
  }

  return Object.freeze({
    readReferences: (signal?: AbortSignal) => post<FinanceReferencesResult>('/finance/references/query', {}, signal),
    listDocuments: (query: Partial<FinanceDocumentListQuery>, signal?: AbortSignal) =>
      post<FinanceDocumentListPage>('/finance/documents/query', query, signal),
    getDocumentDetail: (id: string, signal?: AbortSignal) =>
      post<FinanceDocumentDetail>('/finance/documents/detail/query', { id }, signal),
    executeDocumentCommand: (command: FinanceDocumentCommand, signal?: AbortSignal) =>
      post<FinanceDocumentCommandResult>('/finance/documents/commands', command, signal),
    listOtherParties: (query: Partial<OtherPartyListQuery>, signal?: AbortSignal) =>
      post<OtherPartyListPage>('/finance/other-parties/query', query, signal),
    executeOtherPartyCommand: (command: OtherPartyCommand, signal?: AbortSignal) =>
      post<OtherPartyCommandResult>('/finance/other-parties/commands', command, signal),
    listCategories: (query: Partial<FinanceCategoryListQuery>, signal?: AbortSignal) =>
      post<readonly FinanceCategoryRecord[]>('/finance/categories/query', query, signal),
    executeCategoryCommand: (command: FinanceCategoryCommand, signal?: AbortSignal) =>
      post<FinanceCategoryCommandResult>('/finance/categories/commands', command, signal),
    queryPartyReconciliation: (query: Partial<PartyReconciliationQuery>, signal?: AbortSignal) =>
      post<PartyReconciliationReport>('/finance/reports/party-reconciliation/query', query, signal),
    queryPartyStatement: (query: PartyStatementQuery, signal?: AbortSignal) =>
      post<PartyStatementReport>('/finance/reports/party-statement/query', query, signal),
    queryFundAccountSummary: (query: Partial<FundAccountSummaryQuery>, signal?: AbortSignal) =>
      post<FundAccountSummaryReport>('/finance/reports/fund-accounts/query', query, signal),
    queryFundAccountLedger: (query: FundAccountLedgerQuery, signal?: AbortSignal) =>
      post<FundAccountLedgerReport>('/finance/reports/fund-ledger/query', query, signal),
    queryExpenseStats: (query: Partial<ExpenseStatsQuery>, signal?: AbortSignal) =>
      post<ExpenseStatsReport>('/finance/reports/expense-stats/query', query, signal),
  });
}

export type FinanceHttpClient = ReturnType<typeof createFinanceHttpClient>;

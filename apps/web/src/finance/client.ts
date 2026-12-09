import type { HttpQueryOptions } from '../transport/http-query.ts';
import type {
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
  FundAccountSalesDayItem,
  FundAccountSalesDayQuery,
  FundAccountSummaryQuery,
  FundAccountSummaryReport,
  PartyReconciliationQuery,
  PartyReconciliationReport,
  PartyStatementQuery,
  PartyStatementReport,
  ProfitReport,
  ProfitReportQuery,
} from '../../../../packages/application/src/finance-ports.ts';
import type {
  FinanceAdjustDirection,
  FinanceDocKind,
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

export function isDefiniteFinanceWriteFailure(err: unknown): boolean {
  if (!(err instanceof FinanceHttpError)) return false;
  if (err.code === 'IDEMPOTENCY_CONFLICT') return false;
  return ['invalid', 'conflict', 'not-found', 'unauthenticated', 'forbidden'].includes(err.kind);
}

export const DOC_KIND_LABELS: Readonly<Record<FinanceDocKind, string>> = Object.freeze({
  EXPENSE: '费用单',
  PAYMENT: '付款单',
  RECEIPT: '收款单',
  OTHER_INCOME: '收入单',
  ACCOUNT_TRANSFER: '账户转账',
  PARTY_ADJUST: '登记欠账',
});

export const PARTY_KIND_LABELS: Readonly<Record<FinancePartyKind, string>> = Object.freeze({
  SUPPLIER: '供应商',
  CUSTOMER: '客户',
});

export const ADJUST_DIRECTION_LABELS: Readonly<Record<FinanceAdjustDirection, string>> = Object.freeze({
  RECEIVABLE_UP: '应收增加（对方多欠我）',
  RECEIVABLE_DOWN: '应收减少（坏账/免除）',
  PAYABLE_UP: '应付增加（我多欠对方）',
  PAYABLE_DOWN: '应付减少（质量扣款/免除）',
});

export const STAT_GROUP_LABELS: Readonly<Record<FinanceStatGroup, string>> = Object.freeze({
  STAFF_PAYROLL: '人工工资社保',
  MALL_RENT_COMM: '房租扣点水电',
  MALL_UTILITY_MISC: '房租扣点水电',
  LOGISTICS_WAREHOUSE: '其他经营费用',
  TRAVEL_OFFICE_TAX: '其他经营费用',
  INCOME_OTHER: '其他收入',
});

export const STAT_GROUP_OPTIONS: readonly { readonly value: FinanceStatGroup; readonly label: string }[] = Object.freeze([
  { value: 'STAFF_PAYROLL', label: '人工工资社保' },
  { value: 'MALL_RENT_COMM', label: '商场房租与扣点' },
  { value: 'MALL_UTILITY_MISC', label: '物业水电能源费' },
  { value: 'LOGISTICS_WAREHOUSE', label: '物流快递与仓储' },
  { value: 'TRAVEL_OFFICE_TAX', label: '差旅办公及其他费用' },
]);

export const ACCOUNT_GROUP_LABELS: Readonly<Record<FundAccountGroup, string>> = Object.freeze({
  BANK_PUBLIC: '银行账户',
  WECHAT_ALIPAY_CASH: '微信/现金',
  MALL_COUNTER: '商场收银台',
});

export const ACCOUNT_GROUP_SHORT_LABELS: Readonly<Record<FundAccountGroup, string>> = Object.freeze({
  BANK_PUBLIC: '对公银行',
  WECHAT_ALIPAY_CASH: '微信/现金',
  MALL_COUNTER: '商场收银台',
});

export function formatMoney(value: string | number | null | undefined): string {
  if (typeof value === 'string') {
    const m = /^\s*(-)?(\d+)(?:\.(\d+))?\s*$/.exec(value);
    if (m) {
      const fracRaw = m[3] ?? '';
      if (fracRaw.length <= 2) {
        const frac2 = fracRaw.padEnd(2, '0');
        const neg = Boolean(m[1]) && (BigInt(m[2]!) !== 0n || BigInt(frac2) !== 0n);
        const intPart = BigInt(m[2]!).toString().replace(/\B(?=(\d{3})+(?!\d))/g, ',');
        return `${neg ? '-' : ''}${intPart}.${frac2}`;
      }
    }
  }
  const num = Number(value ?? 0);
  if (!Number.isFinite(num)) return '0.00';
  return num.toLocaleString('zh-CN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

export function formatSignedBalance(value: string): { readonly text: string; readonly shortText: string; readonly tone: 'payable' | 'receivable' | 'zero' } {
  const m = /^\s*(-)?(\d+)(?:\.(\d{1,2}))?\s*$/.exec(value);
  if (m) {
    const minor = BigInt(m[2]!) * 100n + BigInt((m[3] ?? '').padEnd(2, '0'));
    if (minor === 0n) return { text: '已结清', shortText: '已结清', tone: 'zero' };
    const abs = formatMoney(`${m[2]!}.${(m[3] ?? '').padEnd(2, '0')}`);
    if (m[1]) return { text: `我欠对方 ¥${abs}`, shortText: `我欠 ${abs}`, tone: 'payable' };
    return { text: `对方欠我 ¥${abs}`, shortText: `对方欠 ${abs}`, tone: 'receivable' };
  }
  const num = Number(value);
  if (!Number.isFinite(num) || Math.abs(num) < 0.005) return { text: '已结清', shortText: '已结清', tone: 'zero' };
  const abs = formatMoney(Math.abs(num));
  if (num < 0) return { text: `我欠对方 ¥${abs}`, shortText: `我欠 ${abs}`, tone: 'payable' };
  return { text: `对方欠我 ¥${abs}`, shortText: `对方欠 ${abs}`, tone: 'receivable' };
}

export function formatSignedYuan(value: string, opts?: { readonly zeroText?: string; readonly showPlus?: boolean }): string {
  const m = /^\s*(-)?(\d+)(?:\.(\d{1,2}))?\s*$/.exec(value);
  if (m) {
    const minor = BigInt(m[2]!) * 100n + BigInt((m[3] ?? '').padEnd(2, '0'));
    if (minor === 0n) return opts?.zeroText ?? '¥0.00';
    const abs = formatMoney(`${m[2]!}.${(m[3] ?? '').padEnd(2, '0')}`);
    if (m[1]) return `-¥${abs}`;
    return opts?.showPlus ? `+¥${abs}` : `¥${abs}`;
  }
  const num = Number(value);
  if (!Number.isFinite(num) || Math.abs(num) < 0.005) return opts?.zeroText ?? '¥0.00';
  const abs = formatMoney(Math.abs(num));
  if (num < 0) return `-¥${abs}`;
  return opts?.showPlus ? `+¥${abs}` : `¥${abs}`;
}

export function todayIso(): string {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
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
    queryFundAccountSalesDay: (query: FundAccountSalesDayQuery, signal?: AbortSignal) =>
      post<readonly FundAccountSalesDayItem[]>('/finance/reports/fund-ledger/sales-day/query', query, signal),
    queryProfitReport: (query: Partial<ProfitReportQuery>, signal?: AbortSignal) =>
      post<ProfitReport>('/finance/reports/profit/query', query, signal),
  });
}

export type FinanceHttpClient = ReturnType<typeof createFinanceHttpClient>;

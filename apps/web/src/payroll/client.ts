import { httpErrorMessage, readTransport } from '../transport/http-error-message.ts';
import type { PayrollQuery, PayrollSheetInput } from '../../../../packages/application/src/payroll-ports.ts';

export interface PayrollHttpClient { post<T>(path: string, body?: PayrollQuery | PayrollSheetInput, signal?: AbortSignal): Promise<T>; download(path: string, body?: PayrollQuery): Promise<void>; }
export function createPayrollHttpClient(fetcher: (input: string, init: RequestInit) => Promise<Response> = fetch, base = ''): PayrollHttpClient {
  async function post<T>(path: string, body: PayrollQuery | PayrollSheetInput = {}, signal?: AbortSignal): Promise<T> {
    const response = await readTransport(() => fetcher(`${base}/payroll/${path}`, { method: 'POST', credentials: 'same-origin', cache: 'no-store', headers: { Accept: 'application/json', 'Content-Type': 'application/json' }, body: JSON.stringify(body), signal: signal ?? null }));
    if (!response.ok) throw new Error(httpErrorMessage(response.status, await response.json().catch(() => null)));
    return await readTransport<T>(() => response.json());
  }
  async function download(path: string, body: PayrollQuery = {}): Promise<void> {
    const response = await readTransport(() => fetcher(`${base}/payroll/export/${path}`, { method: 'POST', credentials: 'same-origin', cache: 'no-store', headers: { Accept: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', 'Content-Type': 'application/json' }, body: JSON.stringify(body) }));
    if (!response.ok) throw new Error(`工资表导出失败 (${response.status})`);
    const blob = await readTransport(() => response.blob()); const url = URL.createObjectURL(blob); const a = document.createElement('a');
    a.href = url; a.download = decodeURIComponent(/filename\*=UTF-8''([^;]+)/i.exec(response.headers.get('content-disposition') ?? '')?.[1] ?? `工资表_${Date.now()}.xlsx`); a.click(); URL.revokeObjectURL(url);
  }
  return { post, download };
}
export const PAYROLL_ENDPOINTS = Object.freeze({ bootstrap: 'bootstrap', mallQuery: 'mall-sheet/query', mallHistory: 'mall-sheet/history', mallSave: 'mall-sheet/save', warehouseHistory: 'warehouse-sheet/history', warehouseQuery: 'warehouse-sheet/query', warehouseSave: 'warehouse-sheet/save', hallSales: 'hall-sales/query', settingsSave: 'store-settings/save', questionSave: 'questions/save', questionResolve: 'questions/resolve', summary: 'monthly-summary/query', paymentOverride: 'payment-override/save', paymentPaidToggle: 'payment-paid/toggle', globalConfig: 'global-config/save', financePreview: 'finance-export/preview', financeOverride: 'finance-override/save', employees: 'employees/query', employeeSave: 'employees/save', employeeHistory: 'employees/history' });

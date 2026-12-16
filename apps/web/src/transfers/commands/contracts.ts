import type { NegativeStockDiagnostic } from '../../sales/commands/contracts.ts';
import { validatedNegativeStockDiagnostic } from '../../sales/commands/contracts.ts';
import type { TransferAction, TransferDraft, TransferResult } from '../../../../../packages/application/src/transfer-ports.ts';
import type { NativeTransferSaveProposal } from '../../../../../packages/application/src/native-transfer-preparation.ts';
import type { TransferDetailDto, TransferReader, TransferWire } from '../contracts.ts';
import type { ReadScope } from '../../loading/read-scope.ts';

export type TransferDraftDto = TransferWire<TransferDraft>;
export type TransferCommandDto = { readonly action: 'SAVE'; readonly requestKey: string; readonly expectedVersion: number | null; readonly draft: TransferDraftDto }
  | { readonly action: 'SAVE'; readonly requestKey: string; readonly expectedVersion: number | null; readonly proposal: NativeTransferSaveProposal }
  | { readonly action: 'APPROVE'; readonly requestKey: string; readonly expectedVersion: number; readonly transferId: string; readonly confirmNegativeStock?: true }
  | { readonly action: 'UNAPPROVE' | 'VOID'; readonly requestKey: string; readonly expectedVersion: number; readonly transferId: string };
export type TransferCommandResultDto = TransferWire<TransferResult>;
export interface TransferCommandReceiptDto { readonly requestKey: string; readonly action: TransferAction; readonly status: 'COMMITTED'; readonly completedAt: string; readonly result: TransferCommandResultDto }
export interface TransferCommandClient {
  execute(command: TransferCommandDto, signal: AbortSignal): Promise<TransferCommandResultDto>;
  receipt(command: TransferCommandDto, signal: AbortSignal): Promise<TransferCommandReceiptDto>;
}
export type TransferCommandErrorKind = 'invalid-request' | 'unauthenticated' | 'forbidden' | 'not-found' | 'conflict' | 'network' | 'timeout' | 'aborted' | 'malformed-response' | 'server';
export type TransferCommandOutcome = 'not-sent' | 'rejected' | 'uncertain' | 'read';
export class TransferCommandError extends Error {
  readonly kind: TransferCommandErrorKind; readonly code: string; readonly outcome: TransferCommandOutcome; readonly status: number | null; readonly negativeStock: NegativeStockDiagnostic | null;
  constructor(kind: TransferCommandErrorKind, code: string, outcome: TransferCommandOutcome, status: number | null = null, negativeStock: unknown = null) {
    super(({ 'invalid-request': '调拨单填写内容有误，请检查后重试。', unauthenticated: '登录已失效。', forbidden: '无权执行当前操作。', 'not-found': '未找到该单据或对应的保存记录。', conflict: '单据版本或状态已改变。', network: '连接中断。', timeout: '请求超时。', aborted: '已停止等待请求。', 'malformed-response': '服务器返回无效。', server: '服务器暂未完成请求。' } as const)[kind]);
    this.name = kind === 'aborted' ? 'AbortError' : 'TransferCommandError'; this.kind = kind; this.code = code; this.outcome = outcome; this.status = status;
    this.negativeStock = (code === 'INSUFFICIENT_STOCK' || code === 'NEGATIVE_STOCK_CONFIRMATION_REQUIRED') ? validatedNegativeStockDiagnostic(negativeStock) : null;
  }
}
export interface TransferFormPreparationProvider { prepareCreate(signal: AbortSignal): Promise<TransferDraftDto> }
export interface TransferCommandCapability { readonly workspace: import('./controller.ts').TransferCommandWorkspace; readonly preparation?: TransferFormPreparationProvider;
  readonly manualCreate?: { readonly open: () => Promise<import('../../current-form/transfer-create.ts').TransferNewDocumentSession>; readonly canLeave: () => boolean };
}
export interface TransferCommandWorkspaceOptions {
  readonly documentListProfile?: 'source-confirmed-ordinary-documents-v1';
  readonly responsibleStaff?: import('../../application/contracts.ts').DocumentResponsibleStaffCapability;
  readonly scope: ReadScope; readonly client: TransferCommandClient; readonly reader: Pick<TransferReader, 'readDetail'>;
  readonly newRequestKey: () => string; readonly onAccessFailure: (error: TransferCommandError) => void;
  readonly existingPreparation?: import('../../current-form/existing-document-preparation.ts').TransferExistingPreparation;
  readonly existingReader?: ReturnType<typeof import('../../current-form/http-reader.ts').createCurrentFormHttpReader>;
}
export interface TransferFormInput { readonly businessDate: string; readonly note: string; readonly quantities: Readonly<Record<string, string>> }
export interface TransferCommandWriteState {
  readonly phase: 'idle' | 'submitting' | 'checking' | 'replaying' | 'uncertain' | 'rejected' | 'committed';
  readonly command: TransferCommandDto | null; readonly result: TransferCommandResultDto | null; readonly receipt: TransferCommandReceiptDto | null;
  readonly recovery: 'unqueried' | 'absent' | 'failed' | 'found'; readonly error: TransferCommandError | null;
}
export interface TransferCommandEditor {
  readonly mode: 'CREATE' | 'EXISTING'; readonly transferId: string; readonly phase: 'ready' | 'loading' | 'error';
  readonly detail: TransferDetailDto | null; readonly draft: TransferDraftDto | null; readonly input: TransferFormInput | null; readonly inputError: boolean;
  readonly current: TransferDetailDto | null; readonly readError: TransferCommandError | null;
}
export interface TransferCommandSnapshot { readonly editor: TransferCommandEditor | null; readonly write: TransferCommandWriteState; readonly stale: boolean; readonly disposed: boolean; readonly notice: string | null }

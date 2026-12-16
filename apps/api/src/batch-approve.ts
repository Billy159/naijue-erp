import { DomainError, requireDomain } from "../../../packages/domain/src/errors.ts";
import { parseRequestKey } from "./input.ts";

export const BATCH_APPROVE_MAX_ITEMS = 50;
const BATCH_REQUEST_KEY_MAX_LEN = 150;

export interface BatchApproveTarget {
  readonly id: string;
  readonly expectedVersion: number;
}

export interface BatchApproveRequest {
  readonly requestKey: string;
  readonly items: readonly BatchApproveTarget[];
}

export interface BatchApproveItemResult {
  readonly id: string;
  readonly status: "APPROVED" | "FAILED";
  readonly version?: number;
  readonly operationId?: string;
  readonly code?: string;
  readonly message?: string;
}

export interface BatchApproveResponse {
  readonly totalCount: number;
  readonly succeededCount: number;
  readonly failedCount: number;
  readonly results: readonly BatchApproveItemResult[];
}

export function parseBatchApproveRequest(body: unknown): BatchApproveRequest {
  requireDomain(
    body !== null && typeof body === "object" && !Array.isArray(body) && Object.getPrototypeOf(body) === Object.prototype,
    "INVALID_HTTP_INPUT",
    "批量审核请求体必须是 JSON 对象",
  );
  const record = body as Record<string, unknown>;
  const keys = Object.keys(record);
  requireDomain(
    keys.length === 2 && Object.hasOwn(record, "requestKey") && Object.hasOwn(record, "items"),
    "INVALID_HTTP_INPUT",
    "批量审核请求参数不合法",
  );
  const requestKey = parseRequestKey(record.requestKey);
  requireDomain(requestKey.length <= BATCH_REQUEST_KEY_MAX_LEN, "INVALID_HTTP_INPUT", "批量审核提交编号过长");
  requireDomain(Array.isArray(record.items), "INVALID_HTTP_INPUT", "缺少待审核单据列表");
  const rawItems = record.items as unknown[];
  requireDomain(rawItems.length >= 1, "INVALID_HTTP_INPUT", "请至少选择一张单据");
  requireDomain(rawItems.length <= BATCH_APPROVE_MAX_ITEMS, "INVALID_HTTP_INPUT", `单次最多批量审核 ${BATCH_APPROVE_MAX_ITEMS} 张单据`);

  const seen = new Set<string>();
  const items: BatchApproveTarget[] = [];
  for (const raw of rawItems) {
    requireDomain(
      raw !== null && typeof raw === "object" && !Array.isArray(raw) && Object.getPrototypeOf(raw) === Object.prototype,
      "INVALID_HTTP_INPUT",
      "批量审核单据项格式不正确",
    );
    const item = raw as Record<string, unknown>;
    const itemKeys = Object.keys(item);
    requireDomain(
      itemKeys.length === 2 && Object.hasOwn(item, "id") && Object.hasOwn(item, "expectedVersion"),
      "INVALID_HTTP_INPUT",
      "批量审核单据项缺少必要字段",
    );
    requireDomain(typeof item.id === "string" && item.id.trim().length > 0 && item.id.length <= 128, "INVALID_ID", "单据编号无效");
    requireDomain(
      typeof item.expectedVersion === "number" && Number.isSafeInteger(item.expectedVersion) && item.expectedVersion >= 1,
      "INVALID_VERSION",
      "单据版本号无效",
    );
    requireDomain(!seen.has(item.id), "INVALID_HTTP_INPUT", "批量审核列表中包含重复单据");
    seen.add(item.id);
    items.push({ id: item.id, expectedVersion: item.expectedVersion });
  }
  return { requestKey, items };
}

export function formatBatchApproveError(docLabel: string, error: DomainError): string {
  switch (error.code) {
    case "VERSION_CONFLICT":
      return `该${docLabel}刚被其他人修改，请打开核对最新内容后再审核。`;
    case "INVALID_STATE":
      return `该${docLabel}当前不是未审核状态，无法重复审核。`;
    case "FORBIDDEN":
    case "DESTINATION_SCOPE_FORBIDDEN":
      return `当前账号无权审核该${docLabel}。`;
    case "DOCUMENT_NOT_FOUND":
      return `未找到该${docLabel}，可能已被删除或移除。`;
    case "BELOW_MINIMUM_PRICE":
      return "有商品成交单价（含抹零折算）低于最低售价，营业员无法审核，请联系仓库人员、财务人员或管理员审核。";
    case "SALESPERSON_GIFT_OR_ZERO_PRICE_APPROVE_FORBIDDEN":
      return "单据包含赠品或 0 元商品，营业员无法审核，请联系仓库人员、财务人员或管理员审核。";
    case "INSUFFICIENT_STOCK":
      return "有商品当前库存不足，且出库营业厅不允许负库存审核，请打开单据查看各款库存后再处理。";
    case "NEGATIVE_STOCK_CONFIRMATION_REQUIRED":
      return "审核后将产生负库存，请打开单据核对当前库存并二次确认后再审核。";
    case "CREDIT_LIMIT_EXCEEDED":
      return "客户当前欠款加上本单挂账超出信用额度，无法审核。";
    case "SETTLEMENT_MISMATCH":
      return "本单结算金额与应收金额不一致，请打开单据核对后再审核。";
    case "ZERO_PRICE_NOT_CONFIRMED":
      return "包含未确认的 0 元商品明细，请打开单据确认后再审核。";
    case "WAREHOUSE_UNAVAILABLE":
      return "单据关联的仓库已停用或不可用，请打开单据核对。";
    case "SUPPLIER_UNAVAILABLE":
      return "单据关联的供应商已停用或不可用，请打开单据核对。";
    case "SKU_UNAVAILABLE":
    case "PRODUCT_DELETED":
    case "PRODUCT_NOT_FOUND":
      return "单据包含已停用或不存在的商品规格，请打开单据核对。";
    case "INVENTORY_NOT_READY":
    case "HISTORICAL_POSTING_NOT_IMPLEMENTED":
    case "MISSING_POSTING_PROVENANCE":
    case "BASELINE_COVERAGE_UNKNOWN":
      return `该${docLabel}当前不满足过账条件，请打开单据查看详情。`;
    case "IDEMPOTENCY_CONFLICT":
      return "提交编号冲突，本次未执行，请刷新列表后重试。";
    default:
      if (typeof error.message === "string" && error.message.trim().length > 0 && /[\u4e00-\u9fff]/.test(error.message)) {
        return error.message;
      }
      return `该${docLabel}审核未通过，请打开单据核对后再试。`;
  }
}

export function trackClientDisconnect(replyRaw: { readonly writableEnded: boolean; readonly destroyed: boolean; readonly closed?: boolean; once(event: "close", listener: () => void): unknown; off(event: "close", listener: () => void): unknown }) {
  let disconnected = (replyRaw.destroyed || replyRaw.closed === true) && !replyRaw.writableEnded;
  const onClose = () => { if (!replyRaw.writableEnded) disconnected = true; };
  if (!disconnected) replyRaw.once("close", onClose);
  return {
    isDisconnected: () => disconnected || ((replyRaw.destroyed || replyRaw.closed === true) && !replyRaw.writableEnded),
    cleanup: () => { replyRaw.off("close", onClose); },
  };
}

// Default to 1 to guarantee deterministic first-item-wins priority when batch items compete
// for the same scarce SKU stock or customer credit limit; callers with independent items may opt into concurrency > 1.
export const BATCH_APPROVE_DEFAULT_CONCURRENCY = 1;

export async function executeBatchApprove(input: {
  readonly requestKey: string;
  readonly items: readonly BatchApproveTarget[];
  readonly docLabel: string;
  readonly concurrency?: number;
  readonly shouldStop?: () => boolean;
  readonly approveOne: (
    item: BatchApproveTarget,
    itemRequestKey: string,
  ) => Promise<{ readonly version: number; readonly operationId: string } | null>;
}): Promise<BatchApproveResponse> {
  const slotResults = new Array<BatchApproveItemResult | undefined>(input.items.length);
  const concurrency = Math.max(1, Math.min(input.items.length, Math.trunc(input.concurrency ?? BATCH_APPROVE_DEFAULT_CONCURRENCY)));
  let nextIndex = 0;
  let stopped = false;

  const runWorker = async () => {
    while (!stopped) {
      if (input.shouldStop?.()) {
        stopped = true;
        break;
      }
      const idx = nextIndex++;
      if (idx >= input.items.length) break;
      const item = input.items[idx]!;
      const itemRequestKey = `${input.requestKey}:${item.id}`;
      try {
        const approved = await input.approveOne(item, itemRequestKey);
        if (approved === null) {
          stopped = true;
          break;
        }
        slotResults[idx] = {
          id: item.id,
          status: "APPROVED",
          version: approved.version,
          operationId: approved.operationId,
        };
      } catch (error) {
        if (error instanceof DomainError && error.code === "BATCH_CLIENT_DISCONNECTED") {
          stopped = true;
          break;
        }
        if (error instanceof DomainError) {
          slotResults[idx] = {
            id: item.id,
            status: "FAILED",
            code: error.code,
            message: formatBatchApproveError(input.docLabel, error),
          };
        } else {
          slotResults[idx] = {
            id: item.id,
            status: "FAILED",
            code: "INTERNAL_ERROR",
            message: "审核处理失败，请稍后重试。",
          };
        }
      }
    }
  };

  await Promise.all(Array.from({ length: concurrency }, () => runWorker()));

  // Preserve sequential semantics for stock/credit-dependent batches (e.g. a return listed before a sale of the same SKU):
  // if concurrency > 1 and a later item failed due to insufficient stock or credit limit while an earlier item succeeded,
  // retry those failed items once in original order using the exact same itemRequestKey.
  if (concurrency > 1 && !stopped) {
    let earlierSucceeded = false;
    for (let i = 0; i < input.items.length; i += 1) {
      const res = slotResults[i];
      if (!res) continue;
      if (res.status === "APPROVED") {
        earlierSucceeded = true;
        continue;
      }
      if (!earlierSucceeded || (res.code !== "INSUFFICIENT_STOCK" && res.code !== "CREDIT_LIMIT_EXCEEDED")) {
        continue;
      }
      if (input.shouldStop?.()) break;
      const item = input.items[i]!;
      const itemRequestKey = `${input.requestKey}:${item.id}`;
      try {
        const approved = await input.approveOne(item, itemRequestKey);
        if (approved === null) break;
        slotResults[i] = {
          id: item.id,
          status: "APPROVED",
          version: approved.version,
          operationId: approved.operationId,
        };
      } catch (error) {
        if (error instanceof DomainError && error.code === "BATCH_CLIENT_DISCONNECTED") break;
        if (error instanceof DomainError) {
          slotResults[i] = {
            id: item.id,
            status: "FAILED",
            code: error.code,
            message: formatBatchApproveError(input.docLabel, error),
          };
        } else {
          slotResults[i] = {
            id: item.id,
            status: "FAILED",
            code: "INTERNAL_ERROR",
            message: "审核处理失败，请稍后重试。",
          };
        }
      }
    }
  }

  const results: BatchApproveItemResult[] = [];
  let succeededCount = 0;
  let failedCount = 0;
  for (const res of slotResults) {
    if (!res) continue;
    results.push(res);
    if (res.status === "APPROVED") succeededCount += 1;
    else failedCount += 1;
  }

  return {
    totalCount: input.items.length,
    succeededCount,
    failedCount,
    results,
  };
}

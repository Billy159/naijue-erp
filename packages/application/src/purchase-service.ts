import { DomainError, requireDomain } from "../../domain/src/errors.ts";
import { hasAnyStaffRole, tryNormalizeStaffRoles } from "../../domain/src/roles.ts";
import { planDocumentInventoryTransition } from "../../domain/src/document-inventory-effects.ts";
import type { DocumentInventoryPriorEvidence } from "../../domain/src/document-inventory-effects.ts";
import type { DocumentStatus, PurchaseBusinessType, PurchaseLineRow } from "../../domain/src/documents.ts";
import type { InventoryLedgerRow } from "../../domain/src/inventory.ts";
import { businessDate, decimalToMinor, entityId, minorAmount, multiplyMoney, nextVersion, quantity, version } from "../../domain/src/values.ts";
import type { BusinessDate, EntityId, MinorAmount } from "../../domain/src/values.ts";
import { parseDocumentSkuSelection } from "./document-specification.ts";
import { DOCUMENT_PREPARE_MAX_LINES, DOCUMENT_PREPARE_MAX_NOTE_LENGTH } from "./document-payload-budget.ts";
import { advanceTimestampAfter, applyInventoryEntry, assertApprovalNegativeStockPolicy, assertPostingCoverage, resolvePostLockTimestamp } from "./inventory-posting.ts";
import type {
  PurchaseActor, PurchaseAuditValues, PurchaseCommand, PurchaseCurrentIdentity, PurchaseDependencies,
  PurchaseDetailQuery, PurchaseDocument, PurchaseHistoryQuery, PurchaseListQuery, PurchaseProductDefaultsQuery,
  PurchaseQueryFilter, PurchaseReceiptView, PurchaseResponsibleStaffQuery, PurchaseResult, PurchaseSaveProposal,
  PurchaseTotalsQuery, TrustedPurchaseQueryReader,
} from "./purchase-ports.ts";
import { PURCHASE_QUERY_MAX_PAGE_SIZE } from "./purchase-ports.ts";
import { requestHash } from "./request-hash.ts";
import { parseTransferWarehouseQuery } from "./transfer-query-validation.ts";
import { canonicalValuesEqual } from "./validation-primitives.ts";

const MAX_ABS_MINOR = 9_999_999_999_999_999_99n;
const MAX_REVERSIBLE_QUANTITY = 9_223_372_036_854_775_807n;
const MIN_INT64_QUANTITY = -9_223_372_036_854_775_808n;
const MONEY_POLICY = { scale: 2, maxAbsMinor: MAX_ABS_MINOR } as const;

async function orderSafeLedgerIntents<T extends { readonly warehouseId: EntityId<"warehouse">; readonly skuId: EntityId<"sku">; readonly quantityDelta: bigint; readonly source: { readonly kind: string; readonly purchaseLineId?: EntityId<"purchaseLine"> } }>(
  tx: { getBalance(warehouseId: EntityId<"warehouse">, skuId: EntityId<"sku">): Promise<{ readonly quantity: bigint } | undefined> },
  intents: readonly T[],
  lineNoById: ReadonlyMap<string, number>,
  reverseLineOrder: boolean,
): Promise<readonly T[]> {
  const byKey = new Map<string, T[]>();
  const keyOrder: string[] = [];
  for (const intent of intents) {
    const k = `${intent.warehouseId}:${intent.skuId}`;
    let bucket = byKey.get(k);
    if (!bucket) { bucket = []; byKey.set(k, bucket); keyOrder.push(k); }
    bucket.push(intent);
  }
  const ordered: T[] = [];
  for (const k of keyOrder) {
    const bucket = byKey.get(k)!;
    bucket.sort((a, b) => {
      const la = (a.source.purchaseLineId ? lineNoById.get(a.source.purchaseLineId) : undefined) ?? 0;
      const lb = (b.source.purchaseLineId ? lineNoById.get(b.source.purchaseLineId) : undefined) ?? 0;
      return reverseLineOrder ? lb - la : la - lb;
    });
    if (bucket.length < 2) { ordered.push(...bucket); continue; }
    const start = (await tx.getBalance(bucket[0]!.warehouseId, bucket[0]!.skuId))?.quantity ?? 0n;
    const net = bucket.reduce((acc, row) => acc + row.quantityDelta, 0n);
    const finalBal = start + net;
    if (finalBal < MIN_INT64_QUANTITY || finalBal > MAX_REVERSIBLE_QUANTITY) { ordered.push(...bucket); continue; }
    const remaining = [...bucket];
    let running = start;
    while (remaining.length > 0) {
      const idx = remaining.findIndex(item => {
        const nextBal = running + item.quantityDelta;
        return nextBal >= MIN_INT64_QUANTITY && nextBal <= MAX_REVERSIBLE_QUANTITY;
      });
      if (idx < 0) { ordered.push(...remaining); break; }
      const [picked] = remaining.splice(idx, 1);
      running += picked!.quantityDelta;
      ordered.push(picked!);
    }
  }
  return ordered;
}

export function assertPurchaseRole(actor: PurchaseActor): void {
  requireDomain(hasAnyStaffRole(actor, "ADMIN", "WAREHOUSE"), "FORBIDDEN", "进货单仅限管理员与仓库人员访问");
}

function assertLivePurchaseIdentity(actor: PurchaseActor, identity: PurchaseCurrentIdentity | undefined): PurchaseCurrentIdentity {
  requireDomain(identity !== undefined && identity.accountId === actor.accountId && identity.loginEnabled
    && identity.employmentStatus === "在职"
    && (identity.roles === undefined || tryNormalizeStaffRoles(identity.roles) !== null)
    && hasAnyStaffRole(identity, "ADMIN", "WAREHOUSE")
    && (identity.role === actor.role || hasAnyStaffRole(identity, actor.role))
    && (identity.hallId === null || identity.hallEnabled === true),
  "FORBIDDEN", "当前账号无权操作进货单");
  return identity;
}

function plainObject(value: unknown, code: string, message: string): Record<string, unknown> {
  requireDomain(value !== null && typeof value === "object" && !Array.isArray(value) && Object.getPrototypeOf(value) === Object.prototype, code, message);
  return value as Record<string, unknown>;
}

export function parsePurchaseSaveProposal(input: unknown): PurchaseSaveProposal {
  const row = plainObject(input, "INVALID_HTTP_INPUT", "进货单提交格式不正确");
  const allowed = new Set(["purchaseId", "businessDate", "businessType", "supplierId", "warehouseId", "responsibleStaffId", "note", "lines"]);
  for (const key of Object.keys(row)) requireDomain(allowed.has(key), "INVALID_HTTP_INPUT", "进货单包含不支持的字段");
  const purchaseId = row.purchaseId === null || row.purchaseId === undefined ? null : entityId("purchase", String(row.purchaseId));
  requireDomain(typeof row.businessDate === "string", "INVALID_BUSINESS_DATE", "请选择单据日期");
  const date = businessDate(row.businessDate);
  requireDomain(row.businessType === "PURCHASE" || row.businessType === "RETURN", "INVALID_BUSINESS_TYPE", "业务类型无效");
  const businessType = row.businessType as PurchaseBusinessType;
  requireDomain(typeof row.supplierId === "string", "INVALID_HTTP_INPUT", "请选择供应商");
  const supplierId = entityId("supplier", row.supplierId);
  requireDomain(typeof row.warehouseId === "string", "INVALID_HTTP_INPUT", "请选择仓库");
  const warehouseId = entityId("warehouse", row.warehouseId);
  const note = row.note === null || row.note === undefined ? null : (requireDomain(typeof row.note === "string" && row.note.length <= DOCUMENT_PREPARE_MAX_NOTE_LENGTH, "INVALID_HTTP_INPUT", "备注长度超出限制"), row.note.trim() || null);
  let responsibleStaffId: EntityId<"staff"> | null | undefined;
  if (Object.hasOwn(row, "responsibleStaffId")) {
    requireDomain(row.responsibleStaffId === null || typeof row.responsibleStaffId === "string", "INVALID_HTTP_INPUT", "负责人无效");
    responsibleStaffId = row.responsibleStaffId === null ? null : entityId("staff", row.responsibleStaffId);
  }
  requireDomain(Array.isArray(row.lines) && row.lines.length > 0 && row.lines.length <= DOCUMENT_PREPARE_MAX_LINES, "EMPTY_DOCUMENT", "请至少录入一条商品明细");
  const lines = row.lines.map(item => {
    const line = plainObject(item, "INVALID_LINE", "商品明细格式不正确");
    const selectionInput = Object.hasOwn(line, "spec") ? { spec: line.spec } : { skuId: line.skuId };
    const parsedSelection = parseDocumentSkuSelection(selectionInput);
    requireDomain(typeof line.quantity === "string" && typeof line.unitPrice === "string", "INVALID_LINE", "数量与进货单价格式不正确");
    const qty = quantity(line.quantity);
    requireDomain(qty !== 0n && qty >= -MAX_REVERSIBLE_QUANTITY && qty <= MAX_REVERSIBLE_QUANTITY, "INVALID_PURCHASE_QUANTITY", "商品数量不能为 0 且须在有效范围内");
    if (businessType === "RETURN") requireDomain(qty < 0n, "INVALID_PURCHASE_QUANTITY", "采购退货明细数量必须为负数");
    const unitPrice = decimalToMinor(line.unitPrice, MONEY_POLICY);
    requireDomain(unitPrice >= 0n, "INVALID_MONEY", "进货单价不能为负数");
    const lineId = Object.hasOwn(line, "lineId") && line.lineId !== undefined ? entityId("purchaseLine", String(line.lineId)) : undefined;
    return { ...(lineId ? { lineId } : {}), ...parsedSelection, quantity: qty.toString(), unitPrice: line.unitPrice };
  });
  if (businessType === "PURCHASE") {
    requireDomain(
      lines.some(line => quantity(line.quantity) > 0n),
      "INVALID_PURCHASE_QUANTITY",
      "采购进货单至少需包含一条正数入库明细，纯退货请使用采购退货单",
    );
  }
  return { purchaseId, businessDate: date, businessType, supplierId, warehouseId, ...(responsibleStaffId !== undefined ? { responsibleStaffId } : {}), note, lines };
}

function auditValues(document: PurchaseDocument, changedLineIds: ReadonlySet<string>): PurchaseAuditValues {
  const { number, businessType, businessDate, supplierId, warehouseId, status, version, totalAmount, note, responsibleStaffId, createdByStaffId, approvedByStaffId } = document.header;
  return {
    header: { number, businessType, businessDate, supplierId, warehouseId, status, version, totalAmount, note, responsibleStaffId,
      ...(createdByStaffId === undefined ? {} : { createdByStaffId }), ...(approvedByStaffId === undefined ? {} : { approvedByStaffId }) },
    lines: document.lines.filter(line => changedLineIds.has(line.id)).map(({ purchaseId: _owner, ...line }) => line),
  };
}

export function createPurchaseService(dependencies: PurchaseDependencies): {
  execute(command: PurchaseCommand, options?: { readonly shouldAbort?: () => boolean }): Promise<PurchaseResult>;
  receipt(actor: PurchaseActor, requestKey: string): Promise<PurchaseReceiptView>;
} {
  const { unitOfWork, now, newId } = dependencies;
  return {
    async execute(input, options) {
      const submitted = structuredClone(input);
      assertPurchaseRole(submitted.actor);
      requireDomain(submitted.requestKey.length > 0, "INVALID_REQUEST_KEY", "缺少操作请求键");
      const parsedProposal = submitted.action === "SAVE" ? parsePurchaseSaveProposal(submitted.proposal) : null;
      if (submitted.action === "SAVE") {
        requireDomain(parsedProposal!.purchaseId !== null || submitted.expectedVersion === null, "INVALID_VERSION", "编辑已有单据必须提供单据编号");
      }
      const fingerprint = requestHash({ ...submitted, actor: { accountId: submitted.actor.accountId } });
      return unitOfWork.transaction(async tx => {
        const existingReceipt = await tx.getReceipt(submitted.actor.accountId, submitted.requestKey);
        if (existingReceipt) {
          requireDomain(existingReceipt.requestHash === fingerprint, "IDEMPOTENCY_CONFLICT", "相同请求键对应的提交内容不一致");
          const current = await tx.getPurchase(existingReceipt.targetPurchaseId);
          requireDomain(current, "DOCUMENT_NOT_FOUND", "进货单不存在");
          assertLivePurchaseIdentity(submitted.actor, await tx.getCurrentPurchaseIdentity(submitted.actor.accountId));
          return existingReceipt.result;
        }
        const purchaseId = submitted.action === "SAVE" ? (parsedProposal!.purchaseId ?? newId("purchase")) : submitted.purchaseId;
        const stored = await tx.getPurchase(purchaseId);
        const previous = stored?.document;
        const identity = assertLivePurchaseIdentity(submitted.actor, await tx.getCurrentPurchaseIdentity(submitted.actor.accountId));
        requireDomain(previous || submitted.action === "SAVE", "DOCUMENT_NOT_FOUND", "进货单不存在");
        requireDomain(submitted.expectedVersion === (previous?.header.version ?? null), "VERSION_CONFLICT", "单据已被他人修改，请刷新后重试");
        const isPostingAction = submitted.action === "APPROVE" || submitted.action === "UNAPPROVE";
        let timestamp = isPostingAction ? (previous?.header.updatedAt ?? "1970-01-01T00:00:00.000Z") : now();
        if (!isPostingAction) {
          requireDomain(!Number.isNaN(Date.parse(timestamp)) && /(?:Z|[+-]\d{2}:\d{2})$/.test(timestamp), "INVALID_ACTION_TIME", "系统时间无效");
          timestamp = advanceTimestampAfter(timestamp, [previous?.header.updatedAt]);
        }
        const operationId = newId("operation");
        const ledgerEntryIds: EntityId<"ledger">[] = [];
        let next: PurchaseDocument;

        if (submitted.action === "SAVE") {
          const proposal = parsedProposal!;
          requireDomain(!previous || previous.header.status === "DRAFT", "INVALID_STATE", "只有未审核草稿允许修改");
          const supplierId = entityId("supplier", proposal.supplierId);
          const warehouseId = entityId("warehouse", proposal.warehouseId);
          const supplier = await tx.getSupplierFact(supplierId);
          const preserveSupplier = previous !== undefined && previous.header.supplierId === supplierId;
          requireDomain(supplier !== undefined && (supplier.enabled || preserveSupplier), "SUPPLIER_UNAVAILABLE", "所选供应商不可用");
          const warehouse = await tx.getWarehouseFact(warehouseId);
          const preserveWarehouse = previous !== undefined && previous.header.warehouseId === warehouseId;
          requireDomain(warehouse !== undefined && ((warehouse.enabled && warehouse.hallEnabled) || preserveWarehouse), "WAREHOUSE_UNAVAILABLE", "所选仓库不可用");

          const selections = proposal.lines.map(l => l.spec ? { spec: l.spec } : { skuId: l.skuId! });
          const resolvedSkuIds = await tx.resolveDocumentSkus({
            scope: { kind: "PURCHASE", documentId: purchaseId, operationId, actor: submitted.actor, completedAt: timestamp },
            selections, newId: kind => newId(kind),
          });
          const priorCurrentById = new Map((previous?.lines ?? []).filter(l => l.isCurrent).map(l => [l.id, l]));
          const priorCurrentSkuIds = new Set((previous?.lines ?? []).filter(l => l.isCurrent).map(l => l.skuId));
          const uniqueResolvedSkuIds = [...new Set(resolvedSkuIds)];
          await tx.prefetchSkuFacts?.(uniqueResolvedSkuIds);
          for (const skuId of uniqueResolvedSkuIds) {
            const fact = await tx.getSkuFact(skuId);
            requireDomain(fact !== undefined && (fact.enabled || priorCurrentSkuIds.has(skuId)), "SKU_UNAVAILABLE", "包含已停用或不存在的商品规格");
          }
          const snapshots = await tx.getCurrentPurchaseSnapshots(uniqueResolvedSkuIds);
          const number = previous
            ? previous.header.number
            : tx.reserveRuntimeDocumentNumber
              ? await tx.reserveRuntimeDocumentNumber({ kind: "PURCHASE", documentId: purchaseId, actorAccountId: submitted.actor.accountId, businessDate: businessDate(proposal.businessDate) })
              : `PS-${proposal.businessDate.slice(0, 7)}-${purchaseId.slice(0, 8)}`;
          if (!previous && tx.assertRuntimeDocumentNumber) {
            await tx.assertRuntimeDocumentNumber({ kind: "PURCHASE", documentId: purchaseId, actorAccountId: submitted.actor.accountId, number, businessDate: businessDate(proposal.businessDate) });
          }

          let totalMinor = 0n;
          const usedLineIds = new Set<string>();
          const currentLines: PurchaseLineRow[] = proposal.lines.map((line, index) => {
            const skuId = resolvedSkuIds[index]!;
            const qty = quantity(line.quantity);
            const unitPrice = decimalToMinor(line.unitPrice, MONEY_POLICY);
            const lineAmount = multiplyMoney(unitPrice, qty);
            requireDomain(lineAmount >= -MAX_ABS_MINOR && lineAmount <= MAX_ABS_MINOR, "MONEY_OVERFLOW", "明细金额超出范围");
            totalMinor += lineAmount;
            const existingLineId = line.lineId ? entityId("purchaseLine", line.lineId) : undefined;
            const candidateId = existingLineId && priorCurrentById.has(existingLineId) && !usedLineIds.has(existingLineId)
              ? existingLineId : newId("purchaseLine");
            usedLineIds.add(candidateId);
            const snapshot = snapshots.get(skuId);
            requireDomain(snapshot !== undefined, "SKU_UNAVAILABLE", "商品规格快照缺失");
            return { id: candidateId, purchaseId, lineNo: index + 1, skuId, quantity: qty, unitPrice, lineAmount, snapshot, isCurrent: true };
          });
          requireDomain(totalMinor >= -MAX_ABS_MINOR && totalMinor <= MAX_ABS_MINOR, "MONEY_OVERFLOW", "单据总金额超出范围");
          const totalAmount = minorAmount(totalMinor.toString());
          const retiredLines = (previous?.lines ?? []).filter(l => !usedLineIds.has(l.id)).map(l => ({ ...l, isCurrent: false }));
          const responsibleStaffId = proposal.responsibleStaffId !== undefined
            ? (proposal.responsibleStaffId === null ? null : entityId("staff", proposal.responsibleStaffId))
            : (previous ? previous.header.responsibleStaffId : identity.staffId);
          requireDomain(!(previous && previous.header.responsibleStaffId !== null && responsibleStaffId === null), "INVALID_RESPONSIBLE_STAFF", "已指定负责人的单据不能清空负责人");
          if (responsibleStaffId !== null) {
            const responsible = await tx.getResponsibleStaffFact(responsibleStaffId);
            requireDomain(responsible !== undefined, "RESPONSIBLE_STAFF_UNAVAILABLE", "所选负责人不存在");
            requireDomain(hasAnyStaffRole(responsible, "ADMIN", "WAREHOUSE"), "INVALID_RESPONSIBLE_STAFF", "进货单负责人只能是管理员或仓库人员");
            const preserveResponsible = previous !== undefined && previous.header.responsibleStaffId === responsibleStaffId;
            requireDomain(responsible.employmentStatus === "在职" || preserveResponsible, "INVALID_RESPONSIBLE_STAFF", "所选负责人已离职，请重新选择在职管理员或仓库人员");
          }
          next = {
            header: {
              id: purchaseId, number, businessType: proposal.businessType, businessDate: businessDate(proposal.businessDate),
              supplierId, warehouseId, status: "DRAFT", version: previous ? nextVersion(previous.header.version) : version(1),
              totalAmount, responsibleStaffId, note: proposal.note,
              createdByAccountId: previous ? previous.header.createdByAccountId : submitted.actor.accountId,
              createdByStaffId: previous ? previous.header.createdByStaffId ?? null : identity.staffId,
              approvedByStaffId: null,
              createdHallId: previous ? previous.header.createdHallId : submitted.actor.hallId,
              createdAt: previous ? previous.header.createdAt : timestamp,
              updatedAt: timestamp, approvedByAccountId: null, approvedAt: null,
            },
            lines: [...retiredLines, ...currentLines],
          };
        } else {
          requireDomain(previous, "DOCUMENT_NOT_FOUND", "进货单不存在");
          if (submitted.action === "APPROVE") {
            requireDomain(previous.header.status === "DRAFT", "INVALID_STATE", "只有未审核草稿可以审核");
            const currentApproveLines = previous.lines.filter(l => l.isCurrent);
            requireDomain(currentApproveLines.length > 0, "EMPTY_DOCUMENT", "空明细进货单不能审核");
            requireDomain((await tx.getSupplierFact(previous.header.supplierId)) !== undefined, "SUPPLIER_UNAVAILABLE", "所选供应商不可用");
            const approveWarehouse = await tx.getWarehouseFact(previous.header.warehouseId);
            requireDomain(approveWarehouse !== undefined && approveWarehouse.enabled && approveWarehouse.hallEnabled, "WAREHOUSE_UNAVAILABLE", "所选仓库或所属营业厅已停用，无法审核");
            const approveSkuIds = [...new Set(currentApproveLines.map(l => l.skuId))];
            await tx.prefetchSkuFacts?.(approveSkuIds);
            for (const skuId of approveSkuIds) {
              const fact = await tx.getSkuFact(skuId);
              requireDomain(fact !== undefined && fact.inSizeGroup !== false, "SKU_UNAVAILABLE", "包含已删除或已移出当前尺码组的商品规格，请移除后再审核");
            }
          } else if (submitted.action === "UNAPPROVE") {
            requireDomain(previous.header.status === "APPROVED", "INVALID_STATE", "只有已审核进货单可以弃审");
          } else {
            requireDomain(previous.header.status === "DRAFT", "INVALID_STATE", "只有未审核草稿可以删除");
          }
          next = {
            ...previous,
            header: {
              ...previous.header,
              status: submitted.action === "APPROVE" ? "APPROVED" : submitted.action === "VOID" ? "VOID" : "DRAFT",
              version: nextVersion(previous.header.version),
              updatedAt: timestamp,
              approvedByAccountId: submitted.action === "APPROVE" ? submitted.actor.accountId : null,
              approvedByStaffId: submitted.action === "APPROVE" ? identity.staffId : null,
              approvedAt: submitted.action === "APPROVE" ? timestamp : null,
            },
          };
        }

        let priorEvidence: DocumentInventoryPriorEvidence | undefined;
        if (previous && (submitted.action === "APPROVE" || submitted.action === "UNAPPROVE")) {
          const entries = await tx.listPurchaseLedger(purchaseId);
          if (entries.length > 0 || submitted.action === "APPROVE") priorEvidence = { kind: "RUNTIME_LEDGER", entries };
          else {
            const anchor = await tx.getDocumentInventoryAnchor?.("PURCHASE", purchaseId);
            requireDomain(anchor, "MISSING_POSTING_PROVENANCE", "缺少原始库存过账记录，无法弃审");
            priorEvidence = { kind: "BASELINE_ANCHOR", anchor, entries };
          }
        }
        const posting = planDocumentInventoryTransition({
          action: submitted.action, operationId,
          before: previous ? { kind: "PURCHASE", ...previous } : null,
          after: { kind: "PURCHASE", ...next },
          ...(priorEvidence === undefined ? {} : { priorEvidence }),
        });
        if (posting.ledgerIntents.length > 0) {
          await tx.lockBalances(posting.touchedKeys);
          const rawTime = now();
          requireDomain(!Number.isNaN(Date.parse(rawTime)) && /(?:Z|[+-]\d{2}:\d{2})$/.test(rawTime), "INVALID_ACTION_TIME", "系统时间无效");
          timestamp = await resolvePostLockTimestamp(tx, posting.touchedKeys, rawTime, [previous?.header.updatedAt]);
          next = {
            ...next,
            header: {
              ...next.header,
              updatedAt: timestamp,
              approvedAt: submitted.action === "APPROVE" ? timestamp : null,
            },
          };
          const lineNoById = new Map<string, number>((previous?.lines ?? next.lines).map(l => [l.id, l.lineNo]));
          for (const l of next.lines) lineNoById.set(l.id, l.lineNo);
          const orderedIntents = await orderSafeLedgerIntents(tx, posting.ledgerIntents, lineNoById, submitted.action === "UNAPPROVE");
          const ledgerIds = orderedIntents.map(() => newId("ledger")).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
          const effects: readonly InventoryLedgerRow[] = orderedIntents.map(({ intentKey: _intentKey, ...intent }, idx) => ({ ...intent, id: ledgerIds[idx]!, postedAt: timestamp }));
          await assertPostingCoverage(tx, effects);
          if (submitted.action === "APPROVE") {
            await assertApprovalNegativeStockPolicy(tx, effects, submitted.confirmNegativeStock === true);
          }
          requireDomain(!options?.shouldAbort?.(), "BATCH_CLIENT_DISCONNECTED", "客户端已断开，停止继续过账");
          for (const effect of effects) { await applyInventoryEntry(tx, effect); ledgerEntryIds.push(effect.id); }
        } else if (isPostingAction) {
          const rawTime = now();
          requireDomain(!Number.isNaN(Date.parse(rawTime)) && /(?:Z|[+-]\d{2}:\d{2})$/.test(rawTime), "INVALID_ACTION_TIME", "系统时间无效");
          timestamp = advanceTimestampAfter(rawTime, [previous?.header.updatedAt]);
          next = {
            ...next,
            header: {
              ...next.header,
              updatedAt: timestamp,
              approvedAt: submitted.action === "APPROVE" ? timestamp : null,
            },
          };
          requireDomain(!options?.shouldAbort?.(), "BATCH_CLIENT_DISCONNECTED", "客户端已断开，停止继续过账");
        }
        await tx.putRuntimePurchase(next);
        const oldLines = new Map(previous?.lines.map(l => [l.id, l]) ?? []);
        const changedLineIds = new Set(next.lines.filter(l => {
          const old = oldLines.get(l.id);
          return old === undefined || !canonicalValuesEqual(old, l);
        }).map(l => l.id));
        await tx.appendAudit({
          id: newId("audit"), operationId, actorAccountId: submitted.actor.accountId, purchaseId,
          action: submitted.action, occurredAt: timestamp,
          before: previous ? auditValues(previous, changedLineIds) : null,
          after: auditValues(next, changedLineIds),
        });
        const result: PurchaseResult = { operationId, purchaseId, version: next.header.version, status: next.header.status, ledgerEntryIds };
        await tx.insertReceipt({
          id: operationId, actorAccountId: submitted.actor.accountId, requestKey: submitted.requestKey,
          requestHash: fingerprint, action: submitted.action, targetPurchaseId: purchaseId,
          status: "COMMITTED", result, completedAt: timestamp,
        });
        return result;
      });
    },
    async receipt(actor, requestKey) {
      assertPurchaseRole(actor);
      return unitOfWork.transaction(async tx => {
        const found = await tx.getReceipt(actor.accountId, requestKey);
        requireDomain(found, "RECEIPT_NOT_FOUND", "操作记录不存在");
        const stored = await tx.getPurchase(found.targetPurchaseId);
        requireDomain(stored, "DOCUMENT_NOT_FOUND", "进货单不存在");
        assertLivePurchaseIdentity(actor, await tx.getCurrentPurchaseIdentity(actor.accountId));
        return { requestKey: found.requestKey, action: found.action, status: found.status, completedAt: found.completedAt, result: found.result };
      });
    },
  };
}

export function invalidPurchaseQuery(): never { throw new DomainError("INVALID_PURCHASE_QUERY", "进货单查询参数无效"); }
export function activePurchaseRead(signal: AbortSignal): void {
  if (signal.aborted) throw new DomainError("PURCHASE_READ_ABORTED", "进货单查询已取消");
}

function parseFilter(value: unknown): PurchaseQueryFilter {
  const row = plainObject(value, "INVALID_PURCHASE_QUERY", "查询筛选格式不正确");
  const optDate = (v: unknown): BusinessDate | null => v === null || v === undefined || v === "" ? null : businessDate(String(v));
  const startDate = optDate(row.startDate), endDate = optDate(row.endDate);
  requireDomain(startDate === null || endDate === null || startDate <= endDate, "INVALID_PURCHASE_QUERY", "开始日期不能晚于结束日期");
  const parseList = <T>(v: unknown, map: (item: unknown) => T, max = 50): readonly T[] => {
    if (v === undefined || v === null) return [];
    requireDomain(Array.isArray(v) && v.length <= max, "INVALID_PURCHASE_QUERY", "筛选列表超限");
    return [...new Set(v.map(map))];
  };
  const businessTypes = parseList(row.businessTypes, item => {
    requireDomain(item === "PURCHASE" || item === "RETURN", "INVALID_PURCHASE_QUERY", "业务类型无效");
    return item as PurchaseBusinessType;
  }, 5);
  const statuses = parseList(row.statuses, item => {
    requireDomain(item === "DRAFT" || item === "APPROVED" || item === "VOID", "INVALID_PURCHASE_QUERY", "单据状态无效");
    return item as DocumentStatus;
  }, 5);
  const supplierIds = parseList(row.supplierIds, item => entityId("supplier", String(item)), 100);
  const warehouseIds = parseList(row.warehouseIds, item => entityId("warehouse", String(item)), 100);
  const productIds = parseList(row.productIds, item => entityId("product", String(item)), 100);
  const responsibleStaffId = row.responsibleStaffId === null || row.responsibleStaffId === undefined || row.responsibleStaffId === ""
    ? null : entityId("staff", String(row.responsibleStaffId));
  const keyword = row.keyword === null || row.keyword === undefined ? null
    : (requireDomain(typeof row.keyword === "string" && row.keyword.length <= 120 && !row.keyword.includes("\u0000"), "INVALID_PURCHASE_QUERY", "关键词无效"), row.keyword.trim() || null);
  return { startDate, endDate, businessTypes, statuses, supplierIds, warehouseIds, productIds, responsibleStaffId, keyword };
}

export function parsePurchaseListQuery(input: unknown): PurchaseListQuery {
  const row = plainObject(input, "INVALID_PURCHASE_QUERY", "查询参数无效");
  const page = Number(row.page ?? 1), pageSize = Number(row.pageSize ?? 20);
  requireDomain(Number.isSafeInteger(page) && page >= 1 && page <= 100_000 && Number.isSafeInteger(pageSize) && pageSize >= 1 && pageSize <= PURCHASE_QUERY_MAX_PAGE_SIZE,
    "INVALID_PURCHASE_QUERY", "分页参数无效");
  return { filter: parseFilter(row.filter ?? {}), page, pageSize };
}
export function parsePurchaseTotalsQuery(input: unknown): PurchaseTotalsQuery {
  const row = plainObject(input, "INVALID_PURCHASE_QUERY", "汇总参数无效");
  return { filter: parseFilter(row.filter ?? {}) };
}
export function parsePurchaseDetailQuery(input: unknown): PurchaseDetailQuery {
  const row = plainObject(input, "INVALID_PURCHASE_QUERY", "详情参数无效");
  return { purchaseId: entityId("purchase", String(row.purchaseId)) };
}
export function parsePurchaseHistoryQuery(input: unknown): PurchaseHistoryQuery {
  const row = plainObject(input, "INVALID_PURCHASE_QUERY", "操作记录参数无效");
  const page = Number(row.page ?? 1), pageSize = Number(row.pageSize ?? 20);
  requireDomain(Number.isSafeInteger(page) && page >= 1 && Number.isSafeInteger(pageSize) && pageSize >= 1 && pageSize <= PURCHASE_QUERY_MAX_PAGE_SIZE,
    "INVALID_PURCHASE_QUERY", "操作记录分页无效");
  return { purchaseId: entityId("purchase", String(row.purchaseId)), page, pageSize };
}
export function parsePurchaseProductDefaultsQuery(input: unknown): PurchaseProductDefaultsQuery {
  const row = plainObject(input, "INVALID_PURCHASE_QUERY", "商品默认进货参数无效");
  requireDomain(Array.isArray(row.productIds) && row.productIds.length > 0 && row.productIds.length <= 200, "INVALID_PURCHASE_QUERY", "商品数量超限");
  return { productIds: [...new Set(row.productIds.map(id => entityId("product", String(id))))] };
}
export function parsePurchaseResponsibleStaffQuery(input: unknown): PurchaseResponsibleStaffQuery {
  const row = plainObject(input, "INVALID_PURCHASE_QUERY", "负责人查询参数无效");
  const search = row.search === undefined || row.search === null ? ""
    : (requireDomain(typeof row.search === "string" && row.search.length <= 120 && !row.search.includes("\u0000"), "INVALID_PURCHASE_QUERY", "负责人搜索词无效"), row.search.trim());
  const page = Number(row.page ?? 1), pageSize = Number(row.pageSize ?? 20);
  requireDomain(Number.isSafeInteger(page) && page >= 1 && page <= 100_000 && Number.isSafeInteger(pageSize) && pageSize >= 1 && pageSize <= PURCHASE_QUERY_MAX_PAGE_SIZE,
    "INVALID_PURCHASE_QUERY", "负责人分页参数无效");
  return { search, page, pageSize };
}

export function createPurchaseQueryService(reader: TrustedPurchaseQueryReader) {
  return {
    async readList(actor: PurchaseActor, input: unknown, signal: AbortSignal) {
      assertPurchaseRole(actor); activePurchaseRead(signal);
      return reader.readList({ actor, parameters: parsePurchaseListQuery(input), signal });
    },
    async readTotals(actor: PurchaseActor, input: unknown, signal: AbortSignal) {
      assertPurchaseRole(actor); activePurchaseRead(signal);
      return reader.readTotals({ actor, parameters: parsePurchaseTotalsQuery(input), signal });
    },
    async readDetail(actor: PurchaseActor, input: unknown, signal: AbortSignal) {
      assertPurchaseRole(actor); activePurchaseRead(signal);
      const detail = await reader.readDetail({ actor, parameters: parsePurchaseDetailQuery(input), signal });
      requireDomain(detail !== undefined, "DOCUMENT_NOT_FOUND", "进货单不存在");
      return detail;
    },
    async readHistory(actor: PurchaseActor, input: unknown, signal: AbortSignal) {
      assertPurchaseRole(actor); activePurchaseRead(signal);
      return reader.readHistory({ actor, parameters: parsePurchaseHistoryQuery(input), signal });
    },
    async readWarehouses(actor: PurchaseActor, input: unknown, signal: AbortSignal) {
      assertPurchaseRole(actor); activePurchaseRead(signal);
      return reader.readWarehouses({ actor, parameters: parseTransferWarehouseQuery(input), signal });
    },
    async readProductDefaults(actor: PurchaseActor, input: unknown, signal: AbortSignal) {
      assertPurchaseRole(actor); activePurchaseRead(signal);
      return reader.readProductDefaults({ actor, parameters: parsePurchaseProductDefaultsQuery(input), signal });
    },
    async readResponsibleStaff(actor: PurchaseActor, input: unknown, signal: AbortSignal) {
      assertPurchaseRole(actor); activePurchaseRead(signal);
      return reader.readResponsibleStaff({ actor, parameters: parsePurchaseResponsibleStaffQuery(input), signal });
    },
  };
}

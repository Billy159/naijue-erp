import assert from 'node:assert/strict';
import test from 'node:test';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync, existsSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createPasswordWorkGate, PasswordWorkRejected } from '../packages/authentication/src/password-work-gate.ts';
import { createLoginAdmission } from '../apps/api/src/login-admission.ts';
import { createSourceConfirmedTransferAuthorization, createSourceConfirmedTransferReferences } from '../packages/application/src/transfer-policy.ts';
import { ordinaryTransferReferences } from '../packages/application/src/native-transfer-preparation.ts';
import { createTransferService } from '../packages/application/src/transfer-service.ts';
import { createSalesService } from '../packages/application/src/sales-service.ts';
import { createNativeTransactionSalesBusinessRules } from '../packages/application/src/sales-native-facts.ts';
import { parseNativeSalesSaveProposal } from '../packages/application/src/native-sales-preparation.ts';
import { PostgresProductDetailsQueryReader } from '../adapters/postgres/src/product-details-query-reader.ts';
import { PostgresInventoryLedgerQueryReader } from '../adapters/postgres/src/inventory-ledger-query-reader.ts';
import { PostgresTransferUnitOfWork } from '../adapters/postgres/src/transfer-unit-of-work.ts';
import { createInventoryLedgerQueryService } from '../packages/application/src/inventory-ledger-query-service.ts';
import { PrivateProductMediaStage } from '../adapters/media/src/product-media-stage.ts';
import { SharpProductImageCodec } from '../adapters/media/src/sharp-product-image-codec.ts';
import { buildLocalPrintHelperScript } from '../apps/web/src/components/local-print-bridge.ts';
import { paginateSlipDocument, DEFAULT_SLIP_PRINT_CONFIG, type SlipPrintDocument } from '../apps/web/src/components/slip-print.ts';
import { yintaiProductRows, yintaiInventoryWorkbookRows } from '../apps/web/src/inventory/yintai-workbook.ts';
import { checkedLedgerPage } from '../apps/web/src/inventory/ledger-http-reader.ts';
import type { InventoryProduct } from '../apps/web/src/inventory/contracts.ts';
import { SalesProposalSession } from '../apps/web/src/current-form/sales-proposal.ts';
import { ReadScope } from '../apps/web/src/loading/read-scope.ts';
import { businessDate, entityId, minorAmount, quantity, version } from '../packages/domain/src/values.ts';
import { DomainError } from '../packages/domain/src/errors.ts';
import { actor as transferSp, warehouseActor as transferAdmin, draft as transferDraft, fixture as transferFixture, ids as tids, sid as tsid } from './support/synthetic-transfer.ts';
import { actor as salesActor, fixture as salesFixture, ids as sids, sid as ssid, syntheticDraft as salesDraft, syntheticSalesIdentity } from './support/synthetic-fixtures.ts';
import { planPublishedDocumentInventoryAnchor, canonicalDocumentInventorySnapshot } from '../packages/domain/src/document-inventory-effects.ts';
import sharp from 'sharp';

test('Item 1 & 2a: transfer blocks salesperson B->C creation and hijacking HQ/colleague drafts', async () => {
  const f = transferFixture();
  const hallB = tsid('hall', 701), hallC = tsid('hall', 702);
  const whB = tsid('warehouse', 711), whC = tsid('warehouse', 712);
  f.store.seedWarehouse({ id: whB, hallId: hallB, enabled: true, hallEnabled: true, hasNonzeroInventory: false });
  f.store.seedWarehouse({ id: whC, hallId: hallC, enabled: true, hallEnabled: true, hasNonzeroInventory: false });
  f.store.seedBalance({ warehouseId: whB, skuId: tids.sku, quantity: quantity('0'), version: version(1), lastOperationId: null, updatedAt: '2026-10-20T00:00:00Z' });
  const bcDraft = { ...transferDraft(), header: { ...transferDraft().header, fromWarehouseId: whB, toWarehouseId: whC } };
  await assert.rejects(
    f.service.execute({ action: 'SAVE', actor: transferSp, requestKey: 'sp-bc', expectedVersion: null, draft: bcDraft }),
    { code: 'FORBIDDEN' },
  );
  // HQ admin creates an outbound draft from Hall A -> Hall B: Hall A salesperson cannot SAVE, VOID, or APPROVE it
  const outboundHqDraft = { ...transferDraft(), header: { ...transferDraft().header, toWarehouseId: whB } };
  await f.service.execute({ action: 'SAVE', actor: transferAdmin, requestKey: 'hq-create', expectedVersion: null, draft: outboundHqDraft });
  await assert.rejects(
    f.service.execute({ action: 'SAVE', actor: transferSp, requestKey: 'sp-hijack-save', expectedVersion: version(1), draft: outboundHqDraft }),
    { code: 'FORBIDDEN' },
  );
  await assert.rejects(
    f.service.execute({ action: 'VOID', actor: transferSp, requestKey: 'sp-hijack-void', expectedVersion: version(1), transferId: tids.transfer }),
    { code: 'FORBIDDEN' },
  );
  await assert.rejects(
    f.service.execute({ action: 'APPROVE', actor: transferSp, requestKey: 'sp-hijack-outbound-approve', expectedVersion: version(1), transferId: tids.transfer }),
    { code: 'FORBIDDEN' },
  );
  assert.equal(f.document().header.version, 1);
  assert.equal(f.document().header.status, 'DRAFT');
  // Receiving salesperson in Hall B CAN approve incoming HQ draft to Hall B, but CANNOT edit/void/unapprove it
  const hallBSp = { ...transferSp, accountId: tsid('account', 720), hallId: hallB };
  f.store.seedIdentity({ accountId: hallBSp.accountId, staffId: tsid('staff', 721), loginEnabled: true, role: 'SALESPERSON', employmentStatus: '在职', hallId: hallB, hallEnabled: true });
  await assert.rejects(
    f.service.execute({ action: 'VOID', actor: hallBSp, requestKey: 'sp-b-void-hq', expectedVersion: version(1), transferId: tids.transfer }),
    { code: 'FORBIDDEN' },
  );
  const recvApproved = await f.service.execute({ action: 'APPROVE', actor: hallBSp, requestKey: 'sp-b-approve-incoming', expectedVersion: version(1), transferId: tids.transfer });
  assert.equal(recvApproved.status, 'APPROVED');
  await assert.rejects(
    f.service.execute({ action: 'UNAPPROVE', actor: hallBSp, requestKey: 'sp-b-unapprove', expectedVersion: version(2), transferId: tids.transfer }),
    { code: 'FORBIDDEN' },
  );
});

test('Item 3: product prices mask confidential prices for SALESPERSON and cross-hall ledger masks source/operator', async () => {
  const productId = ssid('product', 801);
  const priceRow = {
    id: productId, version: 1,
    purchase_price: '120.00', retail_price: '599.00',
    wholesale5_price: '280.00', wholesale6_price: '260.00', wholesale7_price: '240.00',
    wholesale8_price: '220.00', wholesale9_price: '320.00', wholesale10_price: '200.00',
    minimum_price: '180.00',
  };
  const pool = {
    async connect() {
      return {
        async query(sql: string) {
          if (/^BEGIN|^COMMIT|^ROLLBACK/.test(sql)) return { rows: [], rowCount: 0 };
          return { rows: [priceRow], rowCount: 1 };
        },
        release() {},
      };
    },
  };
  const reader = new PostgresProductDetailsQueryReader(pool);
  const masked = await reader.readPrices({
    actor: { accountId: salesActor.accountId, hallId: sids.hall },
    intent: { kind: 'prices', parameters: { productId } },
    grant: { kind: 'prices', productId, hideConfidentialPrices: true },
    parameters: { productId },
    signal: new AbortController().signal,
  });
  assert.equal(masked?.prices.retail_price, '599.00');
  assert.equal(masked?.prices.purchase_price, null);
  assert.equal(masked?.prices.minimum_price, null);
  assert.equal(masked?.prices.wholesale7_price, null);

  const unmasked = await reader.readPrices({
    actor: { accountId: salesActor.accountId, hallId: null },
    intent: { kind: 'prices', parameters: { productId } },
    grant: { kind: 'prices', productId },
    parameters: { productId },
    signal: new AbortController().signal,
  });
  assert.equal(unmasked?.prices.purchase_price, '120.00');
  assert.equal(unmasked?.prices.minimum_price, '180.00');

  // Cross-hall ledger masking + source filter short-circuit for SALESPERSON (hideSupplier: true)
  const otherHall = ssid('hall', 802), otherWh = ssid('warehouse', 803), skuId = ssid('sku', 804), batchId = ssid('operation', 805);
  const ledgerRow = {
    id: ssid('ledger', 806), operation_id: ssid('operation', 807), event_kind: 'APPROVE',
    warehouse_id: otherWh, sku_id: skuId, quantity_delta: '-2', quantity_before: '10', quantity_after: '8',
    source_sales_line_id: ssid('salesLine', 808), source_sales_id: ssid('sales', 809),
    source_transfer_line_id: null, source_transfer_id: null, source_import_batch_id: null,
    endpoint: 'SALES_WAREHOUSE', source_history_revision_id: null, source_history_sales_line_id: null,
    source_history_transfer_line_id: null, history_revision_id: null, history_document_kind: null,
    history_revision_operation_id: null, history_revision_version: null, history_revision_sales_id: null,
    history_revision_transfer_id: null, history_sales_id: null, history_sales_batch_id: null,
    history_transfer_id: null, history_transfer_batch_id: null,
    source_document_version: 2, reverses_entry_id: null, baseline_anchor_operation_id: null,
    business_date: '2026-11-30', posted_at: '2026-12-07T01:00:00.000000Z',
    display_date: '2026-11-30', display_business_type: 'SALE',
    display_source_number: 'SA-20261130-SECRET', display_operator_account_id: ssid('account', 810), display_operator_name: '其他厅店长',
  };
  const ledgerSqlCalls: string[] = [];
  const ledgerPool = {
    async connect() {
      return {
        async query(sql: string, values?: unknown[]) {
          ledgerSqlCalls.push(sql);
          if (/^BEGIN|^COMMIT|^ROLLBACK/.test(sql)) return { rows: [], rowCount: 0 };
          if (sql.includes('inventory-ledger:warehouse')) return { rows: [{ id: otherWh, hall_id: otherHall, name: 'B厅仓' }], rowCount: 1 };
          if (sql.includes('inventory-ledger:sku')) return { rows: [{ id: skuId, sku_code: 'SKU-1', product_id: productId, product_code: 'P1', product_name: '夹克', color_id: ssid('color', 1), color_name: '黑', fit_id: ssid('fit', 1), fit_code: 'A', fit_name: '修身', size_group_id: ssid('sizeGroup', 1), size_group_name: '标准', size_id: ssid('size', 1), size_code: 'S', size_name: 'S', size_member: true }], rowCount: 1 };
          if (sql.includes('inventory-ledger:publication')) return { rows: [{ id: batchId, completed: true, final_approval: true, warehouse_published: true, sku_published: true, checkpoint: { sequence: 1, cursor: 1, counts: { WAREHOUSE: 0, SKU: 0, INVENTORY_LEDGER: 0, IMPORT_BATCH: 1 }, expected: { WAREHOUSE: 0, SKU: 0, INVENTORY_LEDGER: 0, IMPORT_BATCH: 1 } } }], rowCount: 1 };
          if (sql.includes('integrity_guards_present')) return { rows: [{ integrity_guards_present: true }], rowCount: 1 };
          const effectiveSource = sql.includes('CASE WHEN pl.id IS NOT NULL THEN ph.number ELSE NULL END AS display_source_number')
            ? ((ledgerRow as { source_purchase_line_id?: unknown }).source_purchase_line_id != null ? String(ledgerRow.display_source_number ?? '') : '')
            : String(ledgerRow.display_source_number ?? '');
          const needle = typeof values?.[6] === 'string' ? values[6] : '';
          const matched = needle === '' || effectiveSource.toLowerCase().includes(needle.toLowerCase());
          if (sql.includes('inventory-ledger:filtered-count')) return { rows: [{ total: matched ? '1' : '0' }], rowCount: 1 };
          if (sql.includes('inventory-ledger:numbered-entries')) return { rows: matched ? [ledgerRow] : [], rowCount: matched ? 1 : 0 };
          if (sql.includes('inventory-ledger:entries')) return { rows: [ledgerRow], rowCount: 1 };
          return { rows: [], rowCount: 0 };
        },
        release() {},
      };
    },
  };
  const ledgerReader = new PostgresInventoryLedgerQueryReader(ledgerPool);
  const scope = { hallIds: [otherHall], warehouses: [{ id: otherWh, hallId: otherHall, label: 'B厅仓' }], hideSupplier: true as const };
  const ledgerService = createInventoryLedgerQueryService({
    authorization: { async authorize() { return scope; } },
    reader: ledgerReader,
  });
  const crossHallPage = await ledgerService.readLedger(
    { accountId: salesActor.accountId, hallId: sids.hall },
    { warehouseId: otherWh, skuId, pageSize: 20, after: null, page: 1, filter: { dateFrom: null, dateTo: null, businessType: null, source: '' } },
    new AbortController().signal,
  );
  assert.equal(crossHallPage.data.entries.length, 1);
  assert.equal(crossHallPage.data.entries[0]!.display?.sourceNumber, null);
  assert.equal(crossHallPage.data.entries[0]!.display?.operator.accountId, null);
  assert.equal(crossHallPage.data.entries[0]!.display?.operator.name, null);
  assert.deepEqual(crossHallPage.data.entries[0]!.source, { kind: 'SALES', salesId: null, salesLineId: null, endpoint: 'SALES_WAREHOUSE' });
  // Web client validator accepts redacted cross-hall numbered page
  checkedLedgerPage(JSON.parse(JSON.stringify(crossHallPage.data)), { warehouseId: otherWh, skuId, pageSize: 20, after: null, page: 1, filter: { dateFrom: null, dateTo: null, businessType: null, source: '' } });
  // Cursor pagination also redacts cross-hall source document & line IDs
  const cursorPage = await ledgerService.readLedger(
    { accountId: salesActor.accountId, hallId: sids.hall },
    { warehouseId: otherWh, skuId, pageSize: 20, after: null },
    new AbortController().signal,
  );
  assert.equal(cursorPage.data.entries.length, 1);
  assert.deepEqual(cursorPage.data.entries[0]!.source, { kind: 'SALES', salesId: null, salesLineId: null, endpoint: 'SALES_WAREHOUSE' });
  checkedLedgerPage(JSON.parse(JSON.stringify(cursorPage.data)), { warehouseId: otherWh, skuId, pageSize: 20, after: null });
  // Source brute-force search on cross-hall warehouse returns 0 entries through service -> reader (SQL only exposes ph.number)
  ledgerSqlCalls.length = 0;
  const bruteForce = await ledgerService.readLedger(
    { accountId: salesActor.accountId, hallId: sids.hall },
    { warehouseId: otherWh, skuId, pageSize: 20, after: null, page: 1, filter: { dateFrom: null, dateTo: null, businessType: null, source: 'SECRET' } },
    new AbortController().signal,
  );
  assert.equal(bruteForce.data.filteredTotal, '0');
  assert.equal(bruteForce.data.entries.length, 0);
  assert.ok(ledgerSqlCalls.some(sql => sql.includes('CASE WHEN pl.id IS NOT NULL THEN ph.number ELSE NULL END AS display_source_number')));

  // Same-hall warehouse containing a historical sale owned by another hall must ALSO mask source/display per-row
  const ownWh = sids.warehouse;
  const crossHallHistRow = { ...ledgerRow, warehouse_id: ownWh, source_sales_hall_id: otherHall };
  const ownWhPool = {
    async connect() {
      return {
        async query(sql: string) {
          if (/^BEGIN|^COMMIT|^ROLLBACK/.test(sql)) return { rows: [], rowCount: 0 };
          if (sql.includes('inventory-ledger:warehouse')) return { rows: [{ id: ownWh, hall_id: sids.hall, name: 'A厅仓' }], rowCount: 1 };
          if (sql.includes('inventory-ledger:sku')) return { rows: [{ id: skuId, sku_code: 'SKU-1', product_id: productId, product_code: 'P1', product_name: '夹克', color_id: ssid('color', 1), color_name: '黑', fit_id: ssid('fit', 1), fit_code: 'A', fit_name: '修身', size_group_id: ssid('sizeGroup', 1), size_group_name: '标准', size_id: ssid('size', 1), size_code: 'S', size_name: 'S', size_member: true }], rowCount: 1 };
          if (sql.includes('inventory-ledger:publication')) return { rows: [{ id: batchId, completed: true, final_approval: true, warehouse_published: true, sku_published: true, checkpoint: { sequence: 1, cursor: 1, counts: { WAREHOUSE: 0, SKU: 0, INVENTORY_LEDGER: 0, IMPORT_BATCH: 1 }, expected: { WAREHOUSE: 0, SKU: 0, INVENTORY_LEDGER: 0, IMPORT_BATCH: 1 } } }], rowCount: 1 };
          if (sql.includes('integrity_guards_present')) return { rows: [{ integrity_guards_present: true }], rowCount: 1 };
          if (sql.includes('inventory-ledger:filtered-count')) return { rows: [{ total: '1' }], rowCount: 1 };
          if (sql.includes('inventory-ledger:numbered-entries')) return { rows: [crossHallHistRow], rowCount: 1 };
          if (sql.includes('inventory-ledger:entries')) return { rows: [crossHallHistRow], rowCount: 1 };
          return { rows: [], rowCount: 0 };
        },
        release() {},
      };
    },
  };
  const ownWhService = createInventoryLedgerQueryService({
    authorization: { async authorize() { return { hallIds: [sids.hall], warehouses: [{ id: ownWh, hallId: sids.hall, label: 'A厅仓' }], hideSupplier: true as const }; } },
    reader: new PostgresInventoryLedgerQueryReader(ownWhPool),
  });
  const ownWhPage = await ownWhService.readLedger(
    { accountId: salesActor.accountId, hallId: sids.hall },
    { warehouseId: ownWh, skuId, pageSize: 20, after: null, page: 1, filter: { dateFrom: null, dateTo: null, businessType: null, source: '' } },
    new AbortController().signal,
  );
  assert.deepEqual(ownWhPage.data.entries[0]!.source, { kind: 'SALES', salesId: null, salesLineId: null, endpoint: 'SALES_WAREHOUSE' });
  assert.equal(ownWhPage.data.entries[0]!.display?.sourceNumber, null);
  assert.equal(ownWhPage.data.entries[0]!.display?.operator.name, null);

  // Same-hall warehouse PURCHASE ledger entry for SALESPERSON masks purchaseId/purchaseLineId/operator while preserving plain-text number
  const purchaseRow = {
    ...ledgerRow,
    warehouse_id: ownWh,
    quantity_delta: '5', quantity_before: '10', quantity_after: '15',
    source_sales_line_id: null, source_sales_id: null, source_sales_hall_id: null,
    source_purchase_line_id: ssid('purchaseLine', 820), source_purchase_id: ssid('purchase', 821),
    endpoint: 'PURCHASE_WAREHOUSE',
    display_business_type: 'PURCHASE_IN',
    display_source_number: 'V2-JH-000000000001',
    display_operator_account_id: ssid('account', 822),
    display_operator_name: '仓库主管',
  };
  const ownPurchasePool = {
    async connect() {
      return {
        async query(sql: string) {
          if (/^BEGIN|^COMMIT|^ROLLBACK/.test(sql)) return { rows: [], rowCount: 0 };
          if (sql.includes('inventory-ledger:warehouse')) return { rows: [{ id: ownWh, hall_id: sids.hall, name: 'A厅仓' }], rowCount: 1 };
          if (sql.includes('inventory-ledger:sku')) return { rows: [{ id: skuId, sku_code: 'SKU-1', product_id: productId, product_code: 'P1', product_name: '夹克', color_id: ssid('color', 1), color_name: '黑', fit_id: ssid('fit', 1), fit_code: 'A', fit_name: '修身', size_group_id: ssid('sizeGroup', 1), size_group_name: '标准', size_id: ssid('size', 1), size_code: 'S', size_name: 'S', size_member: true }], rowCount: 1 };
          if (sql.includes('inventory-ledger:publication')) return { rows: [{ id: batchId, completed: true, final_approval: true, warehouse_published: true, sku_published: true, checkpoint: { sequence: 1, cursor: 1, counts: { WAREHOUSE: 0, SKU: 0, INVENTORY_LEDGER: 0, IMPORT_BATCH: 1 }, expected: { WAREHOUSE: 0, SKU: 0, INVENTORY_LEDGER: 0, IMPORT_BATCH: 1 } } }], rowCount: 1 };
          if (sql.includes('integrity_guards_present')) return { rows: [{ integrity_guards_present: true }], rowCount: 1 };
          if (sql.includes('inventory-ledger:filtered-count')) return { rows: [{ total: '1' }], rowCount: 1 };
          if (sql.includes('inventory-ledger:numbered-entries')) return { rows: [purchaseRow], rowCount: 1 };
          if (sql.includes('inventory-ledger:entries')) return { rows: [purchaseRow], rowCount: 1 };
          return { rows: [], rowCount: 0 };
        },
        release() {},
      };
    },
  };
  const ownPurchaseService = createInventoryLedgerQueryService({
    authorization: { async authorize() { return { hallIds: [sids.hall], warehouses: [{ id: ownWh, hallId: sids.hall, label: 'A厅仓' }], hideSupplier: true as const }; } },
    reader: new PostgresInventoryLedgerQueryReader(ownPurchasePool),
  });
  const ownPurchasePage = await ownPurchaseService.readLedger(
    { accountId: salesActor.accountId, hallId: sids.hall },
    { warehouseId: ownWh, skuId, pageSize: 20, after: null, page: 1, filter: { dateFrom: null, dateTo: null, businessType: null, source: '' } },
    new AbortController().signal,
  );
  assert.deepEqual(ownPurchasePage.data.entries[0]!.source, { kind: 'PURCHASE', purchaseId: null, purchaseLineId: null, endpoint: 'PURCHASE_WAREHOUSE' });
  assert.equal(ownPurchasePage.data.entries[0]!.display?.sourceNumber, 'V2-JH-000000000001');
  assert.equal(ownPurchasePage.data.entries[0]!.display?.operator.accountId, null);
  assert.equal(ownPurchasePage.data.entries[0]!.display?.operator.name, null);
  checkedLedgerPage(JSON.parse(JSON.stringify(ownPurchasePage.data)), { warehouseId: ownWh, skuId, pageSize: 20, after: null, page: 1, filter: { dateFrom: null, dateTo: null, businessType: null, source: '' } });

  // Cross-hall warehouse (e.g. HQ warehouse) PURCHASE ledger entry for SALESPERSON ALSO keeps plain-text number while masking identity/operator
  const crossPurchaseRow = { ...purchaseRow, warehouse_id: otherWh };
  const crossPurchasePool = {
    async connect() {
      return {
        async query(sql: string, values?: unknown[]) {
          if (/^BEGIN|^COMMIT|^ROLLBACK/.test(sql)) return { rows: [], rowCount: 0 };
          if (sql.includes('inventory-ledger:warehouse')) return { rows: [{ id: otherWh, hall_id: otherHall, name: 'B厅仓' }], rowCount: 1 };
          if (sql.includes('inventory-ledger:sku')) return { rows: [{ id: skuId, sku_code: 'SKU-1', product_id: productId, product_code: 'P1', product_name: '夹克', color_id: ssid('color', 1), color_name: '黑', fit_id: ssid('fit', 1), fit_code: 'A', fit_name: '修身', size_group_id: ssid('sizeGroup', 1), size_group_name: '标准', size_id: ssid('size', 1), size_code: 'S', size_name: 'S', size_member: true }], rowCount: 1 };
          if (sql.includes('inventory-ledger:publication')) return { rows: [{ id: batchId, completed: true, final_approval: true, warehouse_published: true, sku_published: true, checkpoint: { sequence: 1, cursor: 1, counts: { WAREHOUSE: 0, SKU: 0, INVENTORY_LEDGER: 0, IMPORT_BATCH: 1 }, expected: { WAREHOUSE: 0, SKU: 0, INVENTORY_LEDGER: 0, IMPORT_BATCH: 1 } } }], rowCount: 1 };
          if (sql.includes('integrity_guards_present')) return { rows: [{ integrity_guards_present: true }], rowCount: 1 };
          const effectiveSource = sql.includes('CASE WHEN pl.id IS NOT NULL THEN ph.number ELSE NULL END AS display_source_number')
            ? (crossPurchaseRow.source_purchase_line_id != null ? String(crossPurchaseRow.display_source_number ?? '') : '')
            : String(crossPurchaseRow.display_source_number ?? '');
          const needle = typeof values?.[6] === 'string' ? values[6] : '';
          const matched = needle === '' || effectiveSource.toLowerCase().includes(needle.toLowerCase());
          if (sql.includes('inventory-ledger:filtered-count')) return { rows: [{ total: matched ? '1' : '0' }], rowCount: 1 };
          if (sql.includes('inventory-ledger:numbered-entries')) return { rows: matched ? [crossPurchaseRow] : [], rowCount: matched ? 1 : 0 };
          if (sql.includes('inventory-ledger:entries')) return { rows: [crossPurchaseRow], rowCount: 1 };
          return { rows: [], rowCount: 0 };
        },
        release() {},
      };
    },
  };
  const crossPurchaseService = createInventoryLedgerQueryService({
    authorization: { async authorize() { return { hallIds: [otherHall], warehouses: [{ id: otherWh, hallId: otherHall, label: 'B厅仓' }], hideSupplier: true as const }; } },
    reader: new PostgresInventoryLedgerQueryReader(crossPurchasePool),
  });
  const crossPurchasePage = await crossPurchaseService.readLedger(
    { accountId: salesActor.accountId, hallId: sids.hall },
    { warehouseId: otherWh, skuId, pageSize: 20, after: null, page: 1, filter: { dateFrom: null, dateTo: null, businessType: null, source: '' } },
    new AbortController().signal,
  );
  assert.deepEqual(crossPurchasePage.data.entries[0]!.source, { kind: 'PURCHASE', purchaseId: null, purchaseLineId: null, endpoint: 'PURCHASE_WAREHOUSE' });
  assert.equal(crossPurchasePage.data.entries[0]!.display?.sourceNumber, 'V2-JH-000000000001');
  assert.equal(crossPurchasePage.data.entries[0]!.display?.operator.accountId, null);
  assert.equal(crossPurchasePage.data.entries[0]!.display?.operator.name, null);
  checkedLedgerPage(JSON.parse(JSON.stringify(crossPurchasePage.data)), { warehouseId: otherWh, skuId, pageSize: 20, after: null, page: 1, filter: { dateFrom: null, dateTo: null, businessType: null, source: '' } });
  const crossPurchaseFiltered = await crossPurchaseService.readLedger(
    { accountId: salesActor.accountId, hallId: sids.hall },
    { warehouseId: otherWh, skuId, pageSize: 20, after: null, page: 1, filter: { dateFrom: null, dateTo: null, businessType: null, source: 'V2-JH-000000000001' } },
    new AbortController().signal,
  );
  assert.equal(crossPurchaseFiltered.data.filteredTotal, '1');
  assert.equal(crossPurchaseFiltered.data.entries.length, 1);
  assert.equal(crossPurchaseFiltered.data.entries[0]!.display?.sourceNumber, 'V2-JH-000000000001');
  assert.equal(crossPurchaseFiltered.data.entries[0]!.source.kind === 'PURCHASE' ? crossPurchaseFiltered.data.entries[0]!.source.purchaseId : 'bad', null);
  assert.equal(crossPurchaseFiltered.data.entries[0]!.display?.operator.name, null);
  const crossPurchaseMiss = await crossPurchaseService.readLedger(
    { accountId: salesActor.accountId, hallId: sids.hall },
    { warehouseId: otherWh, skuId, pageSize: 20, after: null, page: 1, filter: { dateFrom: null, dateTo: null, businessType: null, source: 'SA-20261130-SECRET' } },
    new AbortController().signal,
  );
  assert.equal(crossPurchaseMiss.data.filteredTotal, '0');
  assert.equal(crossPurchaseMiss.data.entries.length, 0);
});

test('Item 5b: unapproved ordinary sale can re-approve when unchanged salesperson resigned or customer/SKU disabled', async () => {
  const f = salesFixture({ rules: createNativeTransactionSalesBusinessRules() });
  const admin = { accountId: ssid('account', 1), hallId: null };
  f.store.seedIdentity(syntheticSalesIdentity({ accountId: admin.accountId, role: 'ADMIN', hallId: null, hallEnabled: null }));
  const baseDraft = salesDraft();
  const staffId = ssid('staff', 16), methodId = baseDraft.settlements[0]!.paymentMethodId!, productId = ssid('product', 12);
  const facts: any = {
    salesId: sids.sales,
    hall: { id: sids.hall, enabled: true },
    warehouse: { id: sids.warehouse, hallId: sids.hall, enabled: true },
    customer: { id: sids.customer, enabled: true },
    salesperson: { id: staffId, employmentStatus: '在职' },
    paymentAccounts: [{ id: sids.payment, enabled: true, methodId, methodEnabled: true }],
    skus: [{ id: sids.sku, productId, enabled: true, snapshot: { productCode: 'SYNTHETIC_PRODUCT', productName: 'SYNTHETIC ONLY', colorName: 'SYNTHETIC_COLOR', fitName: 'SYNTHETIC_FIT', sizeName: 'SYNTHETIC_SIZE_A' } }],
    products: [{ id: productId, enabled: true, referencePrice: minorAmount('125'), minimumPrice: minorAmount('100') }],
    barcodes: [{ raw: 'SYN-BARCODE', skuId: sids.sku, enabled: true }],
    retainedLines: [],
  };
  const service = createSalesService({
    unitOfWork: {
      transaction: work => f.store.transaction(tx => work({
        ...tx,
        async getCurrentSalesReferenceFacts() { return facts; },
      })),
    },
    rules: createNativeTransactionSalesBusinessRules(),
    authorization: { async assertAllowed() {} },
    now: () => '2026-11-20T10:00:00Z',
    newId: (kind) => ssid(kind, Math.floor(Math.random() * 1_000_000) + 50_000),
  });
  const draftWithSp = { ...baseDraft, header: { ...baseDraft.header, salespersonId: staffId } };
  await service.execute({ action: 'SAVE', actor: admin, requestKey: 's1', expectedVersion: null, draft: draftWithSp });
  await service.execute({ action: 'APPROVE', actor: admin, requestKey: 'a1', expectedVersion: version(1), salesId: sids.sales });
  await service.execute({ action: 'UNAPPROVE', actor: admin, requestKey: 'u1', expectedVersion: version(2), salesId: sids.sales });
  // Resign salesperson, disable customer, disable payment account, disable SKU & product
  facts.salesperson = { id: staffId, employmentStatus: '离职' };
  facts.customer = { id: sids.customer, enabled: false };
  facts.paymentAccounts = [{ id: sids.payment, enabled: false, methodId, methodEnabled: false }];
  facts.skus = [{ ...facts.skus[0], enabled: false }];
  facts.products = [{ ...facts.products[0], enabled: false }];
  const reapproved = await service.execute({ action: 'APPROVE', actor: admin, requestKey: 'a2', expectedVersion: version(3), salesId: sids.sales });
  assert.equal(reapproved.status, 'APPROVED');
  assert.equal(reapproved.version, 4);

  // Ordinary runtime draft edited >2000 times (history cap exceeded) still approves with valid current facts
  const cappedFixture = salesFixture({ rules: createNativeTransactionSalesBusinessRules() });
  cappedFixture.store.seedIdentity(syntheticSalesIdentity({ accountId: admin.accountId, role: 'ADMIN', hallId: null, hallEnabled: null }));
  const validFacts: any = {
    salesId: sids.sales,
    hall: { id: sids.hall, enabled: true },
    warehouse: { id: sids.warehouse, hallId: sids.hall, enabled: true },
    customer: { id: sids.customer, enabled: true },
    salesperson: { id: staffId, employmentStatus: '在职' },
    paymentAccounts: [{ id: sids.payment, enabled: true, methodId, methodEnabled: true }],
    skus: [{ id: sids.sku, productId, enabled: true, snapshot: { productCode: 'SYNTHETIC_PRODUCT', productName: 'SYNTHETIC ONLY', colorName: 'SYNTHETIC_COLOR', fitName: 'SYNTHETIC_FIT', sizeName: 'SYNTHETIC_SIZE_A' } }],
    products: [{ id: productId, enabled: true, referencePrice: minorAmount('125'), minimumPrice: minorAmount('100') }],
    barcodes: [{ raw: 'SYN-BARCODE', skuId: sids.sku, enabled: true }],
    retainedLines: [],
  };
  const cappedService = createSalesService({
    unitOfWork: {
      transaction: work => cappedFixture.store.transaction(tx => work({
        ...tx,
        async getCurrentSalesReferenceFacts() { return validFacts; },
        async getRetainedSalesApprovalHistory() {
          throw new DomainError('UNKNOWN_PRICING_FACTS', 'Retained approval history exceeds the finite verification bound');
        },
      })),
    },
    rules: createNativeTransactionSalesBusinessRules(),
    authorization: { async assertAllowed() {} },
    now: () => '2026-11-20T10:00:00Z',
    newId: (kind) => ssid(kind, Math.floor(Math.random() * 1_000_000) + 150_000),
  });
  await cappedService.execute({ action: 'SAVE', actor: admin, requestKey: 'cap-s1', expectedVersion: null, draft: draftWithSp });
  await cappedService.execute({ action: 'SAVE', actor: admin, requestKey: 'cap-s2', expectedVersion: version(1), draft: draftWithSp });
  const approvedOverCap = await cappedService.execute({ action: 'APPROVE', actor: admin, requestKey: 'cap-a1', expectedVersion: version(2), salesId: sids.sales });
  assert.equal(approvedOverCap.status, 'APPROVED');
  assert.equal(approvedOverCap.version, 3);
});

test('Item 8: PasswordWorkGate bounded queue handles bursts & aborts, and LoginAdmission allows configured concurrent account logins', async () => {
  const gate = createPasswordWorkGate({ maxConcurrent: 1, maxAnonymous: 1, retryAfterSeconds: 1, maxQueue: 2, queueTimeoutMillis: 500 });
  let releaseFirst!: () => void;
  const firstStarted = new Promise<void>(r => {
    void gate.run('login', () => new Promise<string>(res => { r(); releaseFirst = () => res('first'); }));
  });
  await firstStarted;
  // Second request queues and completes once first finishes
  const second = gate.run('login', async () => 'second');
  // Third request cancels while queued
  const ac = new AbortController();
  const third = gate.run('login', async () => 'third', ac.signal);
  // Fourth overflows maxQueue=2 immediately
  await assert.rejects(gate.run('login', async () => 'fourth'), (err: unknown) => err instanceof PasswordWorkRejected && err.code === 'PASSWORD_WORK_BUSY');
  ac.abort();
  await assert.rejects(third, (err: unknown) => err instanceof PasswordWorkRejected && err.code === 'AUTHENTICATION_CANCELLED');
  releaseFirst();
  assert.equal(await second, 'second');

  // LoginAdmission with maxInFlightPerAccount: 2
  const admission = createLoginAdmission({
    global: { burst: 10, tokens: 10, intervalMillis: 1000 },
    source: { burst: 10, tokens: 10, intervalMillis: 1000 },
    sourceAccount: { burst: 10, tokens: 10, intervalMillis: 1000 },
    entryTtlMillis: 10000, maxEntries: 100, maxRetryAfterSeconds: 10,
    maxInFlightPerAccount: 2, now: () => 1000,
  });
  const l1 = admission.acquire('10.0.0.1', 'cashier');
  const l2 = admission.acquire('10.0.0.1', 'cashier');
  assert.throws(() => admission.acquire('10.0.0.1', 'cashier'), { code: 'LOGIN_ADMISSION_BUSY' });
  l1.release();
  const l3 = admission.acquire('10.0.0.1', 'cashier');
  l2.release();
  l3.release();
});

test('Item 9a & 9b: transfer blocks inbound to disabled hall and blocks draining zero/negative/excess SKU from disabled warehouse', async () => {
  const refs = createSourceConfirmedTransferReferences();
  const disabledHallWh = tsid('warehouse', 910);
  const disabledFromWh = tsid('warehouse', 911);
  const activeWh = tsid('warehouse', 912);
  const skuA = tsid('sku', 921), skuZero = tsid('sku', 922);
  const tx: any = {
    async getWarehouseFact(id: string) {
      if (id === disabledHallWh) return { id, hallId: tsid('hall', 901), enabled: true, hallEnabled: false, hasNonzeroInventory: false };
      if (id === disabledFromWh) return { id, hallId: tsid('hall', 902), enabled: false, hallEnabled: true, hasNonzeroInventory: true };
      return { id, hallId: tsid('hall', 903), enabled: true, hallEnabled: true, hasNonzeroInventory: true };
    },
    async getSkuFact(id: string) { return { id, enabled: true }; },
    async getWarehouseSkuQuantities() { return new Map([[skuA, 5n], [skuZero, 0n]]); },
  };
  const makeDraft = (fromWarehouseId: any, toWarehouseId: any, skuId: any, qty: string) => ({
    ...transferDraft(),
    header: { ...transferDraft().header, fromWarehouseId, toWarehouseId },
    lines: [{ ...transferDraft().lines[0]!, skuId, quantity: quantity(qty) }],
  });
  // 9a: inbound to disabled hall blocked
  await assert.rejects(refs.assertValid(tx, transferAdmin, 'SAVE', undefined, makeDraft(activeWh, disabledHallWh, skuA, '1')), { code: 'WAREHOUSE_UNAVAILABLE' });
  // 9b: disabled warehouse draining zero-stock SKU or exceeding 5n blocked
  await assert.rejects(refs.assertValid(tx, transferAdmin, 'SAVE', undefined, makeDraft(disabledFromWh, activeWh, skuZero, '1')), { code: 'WAREHOUSE_UNAVAILABLE' });
  await assert.rejects(refs.assertValid(tx, transferAdmin, 'SAVE', undefined, makeDraft(disabledFromWh, activeWh, skuA, '6')), { code: 'WAREHOUSE_UNAVAILABLE' });
  // Valid drain <= 5n succeeds
  await refs.assertValid(tx, transferAdmin, 'SAVE', undefined, makeDraft(disabledFromWh, activeWh, skuA, '5'));

  // 9b deadlock fix: PostgresTransferUnitOfWork.getWarehouseSkuQuantities must NOT use FOR SHARE
  const capturedSql: string[] = [];
  const pgUow = new PostgresTransferUnitOfWork({
    async connect() {
      return {
        async query(sql: string) {
          capturedSql.push(sql);
          if (/inventory_balance/.test(sql)) return { rows: [{ sku_id: skuA, quantity: '5' }], rowCount: 1 };
          return { rows: [], rowCount: 0 };
        },
        release() {},
      };
    },
  });
  await pgUow.transaction(async pgTx => {
    await pgTx.getTransfer(tids.transfer);
    const qtyMap = await pgTx.getWarehouseSkuQuantities!(disabledFromWh, [skuA]);
    assert.equal(qtyMap.get(skuA), 5n);
  });
  const balanceLookupSql = capturedSql.find(sql => sql.includes('FROM naijue_erp.inventory_balance'));
  assert.ok(balanceLookupSql);
  assert.doesNotMatch(balanceLookupSql, /FOR SHARE|FOR UPDATE/i);

  // 9b post-lock race fix through production ordinaryTransferReferences: two drafts draining the same disabled warehouse (balance=5) cannot over-drain
  const f = transferFixture({ references: ordinaryTransferReferences });
  const origTx = f.store.transaction.bind(f.store);
  f.store.transaction = work => origTx(tx => work({
    ...tx,
    async getCurrentTransferSnapshots(skuIds) {
      return new Map(skuIds.map(id => [id, transferDraft().lines[0]!.snapshot]));
    },
  }));
  f.store.seedWarehouse({ id: tids.fromWarehouse, hallId: tids.hall, enabled: false, hallEnabled: true, hasNonzeroInventory: true });
  f.store.seedBalance({ warehouseId: tids.fromWarehouse, skuId: tids.sku, quantity: quantity('5'), version: version(1), lastOperationId: null, updatedAt: '2026-10-20T00:00:00Z' });
  const draft1 = transferDraft(['5']);
  const t2Id = tsid('transfer', 950);
  const draft2 = {
    header: { ...draft1.header, id: t2Id, number: 'TR-RACE-2' },
    lines: [{ ...draft1.lines[0]!, id: tsid('transferLine', 951), transferId: t2Id, quantity: quantity('1') }],
  };
  await f.service.execute({ action: 'SAVE', actor: transferAdmin, requestKey: 'race-s1', expectedVersion: null, draft: draft1 });
  await f.service.execute({ action: 'SAVE', actor: transferAdmin, requestKey: 'race-s2', expectedVersion: null, draft: draft2 });
  await f.service.execute({ action: 'APPROVE', actor: transferAdmin, requestKey: 'race-a1', expectedVersion: version(1), transferId: tids.transfer });
  assert.equal(f.balance(tids.fromWarehouse), 0n);
  await assert.rejects(
    f.service.execute({ action: 'APPROVE', actor: transferAdmin, requestKey: 'race-a2', expectedVersion: version(1), transferId: t2Id }),
    { code: 'WAREHOUSE_UNAVAILABLE' },
  );
  assert.equal(f.balance(tids.fromWarehouse), 0n);
});

test('Item 10: local print bridge v8 enforces strict Origin allowlist, embeds custom HTTPS publicOrigin, and Perl script compiles cleanly', () => {
  const customOrigin = 'https://erp.custom-domain.example:8443';
  const winBat = buildLocalPrintHelperScript('windows', customOrigin).content;
  const winPs1 = Buffer.from(winBat.split('\r\n::NAIJUE_B64_START::\r\n')[1]!.replace(/\r?\n/g, ''), 'base64').toString('utf8');
  assert.match(winPs1, /Test-AllowedOrigin/);
  assert.match(winPs1, /https:\/\/1n5635n614\.goho\.co/);
  assert.match(winPs1, /https:\/\/100\.91\.40\.86:18443/);
  assert.match(winPs1, /https:\/\/erp\.custom-domain\.example:8443/);
  assert.match(winPs1, /allowed-origins\.txt/);
  assert.doesNotMatch(winPs1, /Access-Control-Allow-Origin:\s*\*/);
  // Untrusted http:// non-loopback origin is ignored
  const winHttpPs1 = Buffer.from(buildLocalPrintHelperScript('windows', 'http://evil.example').content.split('\r\n::NAIJUE_B64_START::\r\n')[1]!.replace(/\r?\n/g, ''), 'base64').toString('utf8');
  assert.doesNotMatch(winHttpPs1, /evil\.example/);

  const macSh = buildLocalPrintHelperScript('macos', customOrigin).content;
  const perlB64 = /printf '%s' '([^']+)' \| \/usr\/bin\/base64 -d > "\$DIR\/server\.pl"/.exec(macSh)?.[1];
  assert.ok(perlB64);
  const plSource = Buffer.from(perlB64, 'base64').toString('utf8');
  assert.match(plSource, /sub allowed_origin/);
  assert.match(plSource, /https:\/\/erp\.custom-domain\.example:8443/);
  assert.match(plSource, /allowed-origins\.txt/);
  assert.doesNotMatch(plSource, /Access-Control-Allow-Origin:\s*\*/);
  // Real perl syntax check
  const dir = mkdtempSync(path.join(tmpdir(), 'naijue-perl-check-'));
  try {
    const file = path.join(dir, 'server.pl');
    writeFileSync(file, plSource, 'utf8');
    execFileSync('/usr/bin/perl', ['-c', file], { stdio: 'pipe' });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('Item 11a & 11b: SalesProposalSession auto-syncs saved single-payment draft & balances split payment', () => {
  const scope = new ReadScope({ accountId: salesActor.accountId, sessionRevision: '1', permissionRevision: '1', role: 'ADMIN' }, 'route-1', null, () => {});
  const session = new SalesProposalSession(scope, {
    async readSalesReferences() { return { items: [], exactTotal: 0n, page: 1, pageSize: 20 as const }; },
    async readProducts() { return { items: [], exactTotal: 0n, page: 1, pageSize: 20 as const }; },
    async readProductSkus() { return { items: [], exactTotal: 0n, page: 1, pageSize: 20 as const }; },
    async readSizeGroups() { return { items: [], total: 0, page: 1, pageSize: 20 as const }; },
  });
  const spStaffId = ssid('staff', 16), pmId = ssid('paymentMethod', 15), prodId = ssid('product', 12);
  const hall = { id: sids.hall, name: '一厅', code: null, hallId: null, hallName: null, paymentMethodId: null, paymentMethodName: null };
  const customer = { id: sids.customer, name: '散客', code: 'C1', hallId: null, hallName: null, paymentMethodId: null, paymentMethodName: null };
  const warehouse = { id: sids.warehouse, name: '一厅仓', code: null, hallId: sids.hall, hallName: '一厅', paymentMethodId: null, paymentMethodName: null };
  const salesperson = { id: spStaffId, name: '小张', code: null, hallId: sids.hall, hallName: '一厅', paymentMethodId: null, paymentMethodName: null };
  const method = { id: pmId, name: '微信', code: null, hallId: null, hallName: null, paymentMethodId: null, paymentMethodName: null };
  const account = { id: sids.payment, name: '微信1号', code: null, hallId: null, hallName: null, paymentMethodId: pmId, paymentMethodName: '微信' };
  const sku = { id: sids.sku, productId: prodId, productCode: 'P1', productName: '外套', skuCode: 'SKU1', colorId: ssid('color', 1), colorName: '黑', fitId: ssid('fit', 1), fitName: 'A', sizeGroupId: ssid('sizeGroup', 1), sizeId: ssid('size', 1), sizeName: 'M', barcodeAvailability: 'UNAVAILABLE' as const };
  const product = { id: prodId, code: 'P1', name: '外套', retailPrice: '500.00', minimumPriceAvailability: 'UNAVAILABLE' as const };
  assert.equal(session.initializeFromSaved({
    businessType: 'SALE', businessDate: businessDate('2026-12-07'), note: '', orderDiscount: '0.00',
    hall, customer, warehouse, salesperson,
    lines: [{ key: 'l1', product, sku, quantity: '2', dealPrice: '500.00', pricingRule: 'UNIT_PRICE', discount: '', isGift: false, zeroConfirmed: false }],
    settlements: [{ key: 's1', method, account, direction: 'RECEIVE', amount: '1000.00' }],
  }), true);
  // 11a: changing orderDiscount on saved single-payment draft auto-syncs settlement from 1000.00 -> 900.00
  session.setHeader({ orderDiscount: '100.00' });
  assert.equal(session.getSnapshot().draft.settlements[0]!.amount, '900.00');
  // 11b: adding a 2nd settlement keeps row 1 auto-balancing when row 2 is entered
  assert.equal(session.addSettlement(), true);
  const s2 = session.getSnapshot().draft.settlements[1]!;
  assert.equal(s2.amount, '');
  session.updateSettlement(s2.key, { amount: '200.00' });
  assert.equal(session.getSnapshot().draft.settlements[0]!.amount, '700.00');
  assert.equal(session.getSnapshot().draft.settlements[1]!.amount, '200.00');
  // Split-payment overentry (> 900.00) must NOT flip row 1 from RECEIVE into a REFUND
  session.updateSettlement(s2.key, { amount: '1000.00' });
  assert.equal(session.getSnapshot().draft.settlements[0]!.direction, 'RECEIVE');
  assert.equal(session.getSnapshot().draft.settlements[0]!.amount, '700.00');
  assert.equal(session.getSnapshot().draft.settlements[1]!.amount, '1000.00');
  // Adding a 3rd settlement while overshot must NOT pre-fill a REFUND
  assert.equal(session.addSettlement(), true);
  const s3 = session.getSnapshot().draft.settlements[2]!;
  assert.equal(s3.direction, 'RECEIVE');
  assert.equal(s3.amount, '');
  session.removeSettlement(s3.key);
  session.updateSettlement(s2.key, { amount: '200.00' });
  session.updateSettlement(session.getSnapshot().draft.settlements[0]!.key, { amount: '700.00' });
  // 7b: selectResponsibleStaff and clearResponsibleStaff serialize into saveProposal
  const respId = ssid('staff', 701);
  assert.equal(session.selectResponsibleStaff({ id: respId, name: '负责人A' }), true);
  session.removeSettlement(s2.key);
  session.updateSettlement(session.getSnapshot().draft.settlements[0]!.key, { amount: '900.00' });
  const prop1 = session.saveProposal(sids.sales);
  assert.ok(prop1, `saveProposal failed: ${JSON.stringify(session.getSnapshot().errors)} / ${session.getSnapshot().notice}`);
  assert.equal(prop1.responsibleStaffId, respId);
  assert.equal(session.clearResponsibleStaff(), true);
  const prop2 = session.saveProposal(sids.sales);
  assert.ok(prop2, `saveProposal failed: ${JSON.stringify(session.getSnapshot().errors)}`);
  assert.equal(prop2.responsibleStaffId, null);
  scope.dispose();

  // Unknown-method historical saved settlement must stay manual so line/discount edits do not corrupt it
  const histScope = new ReadScope({ accountId: salesActor.accountId, sessionRevision: '1', permissionRevision: '1', role: 'ADMIN' }, 'route-2', null, () => {});
  const histSession = new SalesProposalSession(histScope, {
    async readSalesReferences() { return { items: [], exactTotal: 0n, page: 1, pageSize: 20 as const }; },
    async readProducts() { return { items: [], exactTotal: 0n, page: 1, pageSize: 20 as const }; },
    async readProductSkus() { return { items: [], exactTotal: 0n, page: 1, pageSize: 20 as const }; },
    async readSizeGroups() { return { items: [], total: 0, page: 1, pageSize: 20 as const }; },
  });
  assert.equal(histSession.initializeFromSaved({
    businessType: 'SALE', businessDate: businessDate('2026-12-07'), note: '', orderDiscount: '0.00',
    hall, customer, warehouse, salesperson,
    lines: [{ key: 'l1', product, sku, quantity: '2', dealPrice: '500.00', pricingRule: 'UNIT_PRICE', discount: '', isGift: false, zeroConfirmed: false }],
    settlements: [{ key: 's-hist', method: null, account, direction: 'RECEIVE', amount: '1000.00' }],
  }), true);
  histSession.setHeader({ orderDiscount: '100.00' });
  assert.equal(histSession.getSnapshot().draft.settlements[0]!.amount, '1000.00');
  histScope.dispose();
});

test('Item 12b-ii & 12b-iii: Yintai aggregates empty-barcode multi-fit rows and 12-row sales slip + 2 settlements fit on 1 page', async () => {
  const product = {
    code: 'MF1', name: '牛仔裤', categoryLabel: '裤装',
    sizes: [{ id: 's', label: '170' }],
    colorFits: [
      { color: { label: '蓝色' }, rows: [{ warehouse: { id: 'w1', label: '总仓' }, cells: { s: { state: 'known', quantity: '3', skuId: 'sku-a' } }, total: { knownQuantity: '3', unknownCells: 0, completeness: 'complete' } }] },
      { color: { label: '蓝色' }, rows: [{ warehouse: { id: 'w1', label: '总仓' }, cells: { s: { state: 'known', quantity: '4', skuId: 'sku-b' } }, total: { knownQuantity: '4', unknownCells: 0, completeness: 'complete' } }] },
    ],
  } as unknown as InventoryProduct;
  const merged = [...yintaiProductRows(product, { systemCode: 'SYS', retailPrice: '399.00', barcodes: new Map() })];
  assert.equal(merged.length, 1);
  assert.equal(merged[0]![8], '7');

  // Empty-barcode rows with distinct color IDs sharing the same display name must NOT merge or cancel out
  const distinctColorSameName = {
    code: 'MF-DUP-COL', name: '同名异色款', categoryLabel: '裤装',
    sizes: [{ id: 'sz-170', label: '170' }],
    colorFits: [
      { color: { id: 'col-1', label: '黑色' }, rows: [{ warehouse: { id: 'w1', label: '总仓' }, cells: { 'sz-170': { state: 'known', quantity: '5', skuId: 'sku-c1' } }, total: { knownQuantity: '5', unknownCells: 0, completeness: 'complete' } }] },
      { color: { id: 'col-2', label: '黑色' }, rows: [{ warehouse: { id: 'w1', label: '总仓' }, cells: { 'sz-170': { state: 'known', quantity: '-5', skuId: 'sku-c2' } }, total: { knownQuantity: '-5', unknownCells: 0, completeness: 'complete' } }] },
    ],
  } as unknown as InventoryProduct;
  const distinctColorRows = [...yintaiProductRows(distinctColorSameName, { systemCode: 'SYS', retailPrice: '199.00', barcodes: new Map() })];
  assert.equal(distinctColorRows.length, 2);
  assert.deepEqual(distinctColorRows.map(r => r[8]), ['5', '-5']);

  // Offsetting +5 / -5 across different fits must NOT skip fallback barcode lookup when inline metadata is absent
  const prodId = ssid('product', 990);
  const skuFitA = ssid('sku', 991), skuFitB = ssid('sku', 992);
  const offsettingProduct = {
    id: prodId, code: 'MF-OFF', name: '正负相抵款', categoryLabel: '裤装',
    sizes: [{ id: 's', label: '170' }],
    colorFits: [
      { color: { label: '黑色' }, rows: [{ warehouse: { id: 'w1', label: '总仓' }, cells: { s: { state: 'known', quantity: '5', skuId: skuFitA } }, total: { knownQuantity: '5', unknownCells: 0, completeness: 'complete' } }] },
      { color: { label: '黑色' }, rows: [{ warehouse: { id: 'w1', label: '总仓' }, cells: { s: { state: 'known', quantity: '-5', skuId: skuFitB } }, total: { knownQuantity: '-5', unknownCells: 0, completeness: 'complete' } }] },
    ],
  } as unknown as InventoryProduct;
  const fallbackRows: (readonly string[])[] = [];
  for await (const row of yintaiInventoryWorkbookRows(
    { readOutput: async () => ({ products: [offsettingProduct] } as never) },
    { parameters: {} as never, signal: new AbortController().signal, identity: { accountId: salesActor.accountId, sessionRevision: '1', permissionRevision: '1' }, routeInstanceId: 'r', entityId: null },
    {
      base: { read: async () => ({ productId: prodId, code: 'MF-OFF', name: '正负相抵款', systemCode: 'SYS-OFF', retailPrice: '299.00' } as never) },
      barcodes: { read: async () => ({ kind: 'SKU_PAGE', productId: prodId, page: 1, version: 1, totalSkus: 2, items: [
        { skuId: skuFitA, main: { enabled: true, kind: 'MAIN', barcode: 'BC-FIT-A' } },
        { skuId: skuFitB, main: { enabled: true, kind: 'MAIN', barcode: 'BC-FIT-B' } },
      ] } as never) },
    },
  )) fallbackRows.push(row);
  assert.equal(fallbackRows.length, 3);
  assert.deepEqual(fallbackRows.slice(1).map(r => [r[0], r[8]]), [['BC-FIT-A', '5'], ['BC-FIT-B', '-5']]);

  const slip: SlipPrintDocument = {
    kind: 'sales', number: 'SA-12-ROWS', status: 'APPROVED',
    businessDate: '2026-12-07', responsibleName: '管理员', note: '',
    slotCount: 11, totalQuantity: '12',
    rows: Array.from({ length: 12 }, (_, i) => ({
      groupKey: 'g1', groupLabel: '常规', sizes: ['S', 'M', 'L', 'XL', '2XL', '3XL', '4XL', '', '', '', ''],
      productCode: `P${i + 1}`, productName: `款${i + 1}`, colorLabel: '黑',
      quantities: ['1', '', '', '', '', '', '', '', '', '', ''], rowQuantity: '1', unitPrice: '100.00', rowAmount: '100.00', rowAmountMinor: 10000n,
    })),
    sales: {
      warehouseName: '一厅仓', customerName: '散客',
      grossAmountText: '1200.00', orderDiscountText: '0.00', netDueText: '1200.00',
      nonGiftQtySummary: '销售 12 件',
      settlements: [
        { methodName: '微信', accountName: '一厅微信', amountText: '700.00' },
        { methodName: '支付宝', accountName: '一厅支付宝', amountText: '500.00' },
      ],
    },
  };
  const pages = paginateSlipDocument(slip, DEFAULT_SLIP_PRINT_CONFIG);
  assert.equal(pages.length, 1);
  assert.equal(pages[0]!.settlements.length, 2);
});

test('Item 12b-i: PrivateProductMediaStage.pruneExpiredStages deletes expired orphans while preserving committed product_image files', async () => {
  const root = realpathSync(mkdtempSync(path.join(tmpdir(), 'naijue-media-gc-')));
  const pubRoot = realpathSync(mkdtempSync(path.join(tmpdir(), 'naijue-media-pub-')));
  try {
    let clock = new Date('2026-12-01T00:00:00.000Z');
    const retained = new Set<string>();
    const stage = new PrivateProductMediaStage({
      root, rootKey: 'test-media', publicRoots: [pubRoot],
      codec: new SharpProductImageCodec(),
      now: () => clock,
      async authorize() {},
      async isRetainedUpload(uploadId) { return retained.has(uploadId); },
    });
    const png1 = await sharp({ create: { width: 16, height: 16, channels: 3, background: { r: 10, g: 20, b: 30 } } }).png().toBuffer();
    const png2 = await sharp({ create: { width: 16, height: 16, channels: 3, background: { r: 200, g: 50, b: 10 } } }).png().toBuffer();
    const actor = { accountId: salesActor.accountId, hallId: null };
    const kept = await stage.stage({ actor, productId: null, commandKey: 'cmd-1', uploadKey: 'k1', declaredMime: 'image/png', bytes: png1, signal: new AbortController().signal });
    const orphan = await stage.stage({ actor, productId: null, commandKey: 'cmd-2', uploadKey: 'k2', declaredMime: 'image/png', bytes: png2, signal: new AbortController().signal });
    retained.add(kept.uploadId);
    // Advance past 24h expiry + 1h grace window
    clock = new Date('2026-12-03T02:00:00.000Z');
    const pruned = await stage.pruneExpiredStages(8);
    assert.equal(pruned, 1);
    assert.equal(await stage.pruneExpiredStages(8), 0, 'already-reclaimed stages must not be re-counted');
    assert.equal(existsSync(path.join(root, 'stages', kept.uploadId, 'original.bin')), true, 'committed product_image original must never be deleted');
    assert.equal(existsSync(path.join(root, 'stages', kept.uploadId, 'thumbnail.webp')), true, 'committed product_image thumbnail must never be deleted');
    assert.equal(existsSync(path.join(root, 'stages', orphan.uploadId, 'original.bin')), false, 'expired unreferenced orphan original must be pruned');
    assert.equal(existsSync(path.join(root, 'stages', orphan.uploadId, 'thumbnail.webp')), false, 'expired unreferenced orphan thumbnail must be pruned');
    assert.equal(existsSync(path.join(root, 'stages', orphan.uploadId, 'manifest.json')), true, 'manifest tombstone must remain for key idempotency');
    // Exact retry on pruned expired upload key returns UPLOAD_EXPIRED; different bytes returns IDEMPOTENCY_CONFLICT
    await assert.rejects(
      stage.stage({ actor, productId: null, commandKey: 'cmd-2', uploadKey: 'k2', declaredMime: 'image/png', bytes: png2, signal: new AbortController().signal }),
      { code: 'UPLOAD_EXPIRED' },
    );
    await assert.rejects(
      stage.stage({ actor, productId: null, commandKey: 'cmd-2', uploadKey: 'k2', declaredMime: 'image/png', bytes: png1, signal: new AbortController().signal }),
      { code: 'IDEMPOTENCY_CONFLICT' },
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
    rmSync(pubRoot, { recursive: true, force: true });
  }
});

/**
 * Mechanical guard for Postgres `validate_maintenance_root_commit()`.
 *
 * On INSERT (`CREATE`), `validate_maintenance_root_commit()` checks EVERY column of
 * `to_jsonb(NEW)` (minus `password_hash` and `login_password`) against
 * `audit_change.after_values`. Any missing column — even a nullable or defaulted one
 * like `staff.departure_date` or `hall.cashier_mode` — causes COMMIT to fail with
 * SQLSTATE 23514 (`Audit must contain every actual changed native root value`) -> HTTP 500.
 *
 * This guard parses the live schema columns of all 10 maintenance root tables from
 * `adapters/postgres/migrations/*.sql` and executes every service's CREATE path to
 * ensure JSON-serialized `afterValues` matches the exact root column set.
 */
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { createStaffMaintenanceService } from "../packages/application/src/staff-maintenance-service.ts";
import { createOrganizationMaintenanceService } from "../packages/application/src/organization-maintenance-service.ts";
import { createPaymentMaintenanceService } from "../packages/application/src/payment-maintenance-service.ts";
import { createCatalogueMaintenanceService } from "../packages/application/src/catalogue-maintenance-service.ts";
import { createProductMaintenanceService } from "../packages/application/src/product-maintenance-service.ts";
import { accountMaintenanceFacts } from "../packages/application/src/account-maintenance-service.ts";
import { CATALOGUE_PRICE_KEYS } from "../packages/application/src/catalogue-price-input.ts";
import type { MaintenanceCompletion } from "../packages/application/src/maintenance-commit-ports.ts";
import { createNodeCredentialRequestTag } from "../packages/authentication/src/passwords.ts";
import { createSourceAuthenticationPolicy } from "../packages/authentication/src/source-policy.ts";
import { actor, sid } from "./support/synthetic-fixtures.ts";

const ROOT_TABLES = [
  "color",
  "fit",
  "hall",
  "payment_account",
  "payment_method",
  "product",
  "product_category",
  "staff",
  "user_account",
  "warehouse",
] as const;

type RootTable = typeof ROOT_TABLES[number];

const TRIGGER_STRIPPED_DB_COLUMNS: Readonly<Partial<Record<RootTable, readonly string[]>>> = {
  user_account: ["password_hash", "login_password", "must_change_password"],
};

const TRIGGER_STRIPPED_CHILD_KEYS: Readonly<Partial<Record<RootTable, readonly string[]>>> = {
  product: ["skus", "barcodes", "images"],
  payment_account: ["payment_halls"],
  staff: ["accounts", "account_credentials"],
  user_account: ["account_credentials"],
};

function parseRootTableColumnsFromMigrations(): Record<RootTable, string[]> {
  const migrationsDir = path.join(process.cwd(), "adapters/postgres/migrations");
  const files = fs.readdirSync(migrationsDir).filter(f => f.endsWith(".sql")).sort();
  const columns = Object.fromEntries(ROOT_TABLES.map(t => [t, new Set<string>()])) as Record<RootTable, Set<string>>;
  const tableSet = new Set<string>(ROOT_TABLES);

  for (const file of files) {
    const sql = fs.readFileSync(path.join(migrationsDir, file), "utf8");
    const clean = sql.replace(/--[^\n]*/g, "");

    const createRegex = /CREATE\s+TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?naijue_erp\.([a-z_]+)\s*\(([\s\S]*?)\n\);/g;
    for (const match of clean.matchAll(createRegex)) {
      const table = match[1]!;
      if (!tableSet.has(table)) continue;
      const body = match[2]!;
      for (const rawLine of body.split("\n")) {
        const line = rawLine.trim();
        if (!line || /^(?:CONSTRAINT|PRIMARY\s+KEY|FOREIGN\s+KEY|UNIQUE|CHECK)\b/i.test(line)) continue;
        const colMatch = /^"?([a-z_][a-z0-9_]*)"?\s+[a-z]/i.exec(line);
        if (colMatch) columns[table as RootTable].add(colMatch[1]!);
      }
    }

    const alterRegex = /ALTER\s+TABLE\s+(?:ONLY\s+)?naijue_erp\.([a-z_]+)\b([\s\S]*?);/gi;
    for (const match of clean.matchAll(alterRegex)) {
      const table = match[1]!;
      if (!tableSet.has(table)) continue;
      const body = match[2]!;
      const addColRegex = /ADD\s+COLUMN\s+(?:IF\s+NOT\s+EXISTS\s+)?"?([a-z_][a-z0-9_]*)"?\s+/gi;
      for (const colMatch of body.matchAll(addColRegex)) {
        columns[table as RootTable].add(colMatch[1]!);
      }
    }
  }

  return Object.fromEntries(
    ROOT_TABLES.map(table => {
      const excluded = new Set(TRIGGER_STRIPPED_DB_COLUMNS[table] ?? []);
      const list = [...columns[table]].filter(col => !excluded.has(col)).sort();
      assert.ok(list.length > 0, `Failed to parse columns for naijue_erp.${table}`);
      return [table, list];
    })
  ) as Record<RootTable, string[]>;
}

function assertAuditMatchesDbColumns(table: RootTable, dbCols: readonly string[], afterValues: Record<string, unknown>) {
  // Round-trip through JSON serialization exactly like Postgres auditJson() so `undefined` values
  // cannot pass Object.keys() while disappearing from the persisted JSONB payload.
  const persisted = JSON.parse(JSON.stringify(afterValues)) as Record<string, unknown>;
  const childKeys = new Set(TRIGGER_STRIPPED_CHILD_KEYS[table] ?? []);
  const auditKeys = Object.keys(persisted).filter(k => !childKeys.has(k)).sort();
  const missing = dbCols.filter(col => !auditKeys.includes(col));
  const extra = auditKeys.filter(col => !dbCols.includes(col));
  assert.deepEqual(
    { missing, extra },
    { missing: [], extra: [] },
    `Maintenance CREATE audit afterValues for naijue_erp.${table} does not match DB schema columns.\n` +
      `Missing from persisted JSONB afterValues (causes Postgres validate_maintenance_root_commit() COMMIT 500): ${JSON.stringify(missing)}\n` +
      `Extra invented keys in persisted JSONB afterValues (rejected by validate_maintenance_root_commit()): ${JSON.stringify(extra)}\n` +
      `Fix: include every non-secret table column in the service's facts() helper (with default/null on CREATE), ` +
      `or exclude secret columns in validate_maintenance_root_commit().`
  );
}

test("guard: assertion rejects undefined root fields that vanish during JSON serialization", () => {
  const dbCols = parseRootTableColumnsFromMigrations();
  const broken = {
    id: sid("staff", 1),
    name: "吕金爱",
    hall_id: sid("hall", 1),
    role: "SALESPERSON",
    roles: ["SALESPERSON"],
    contact: "18757922659",
    employment_status: "在职",
    departure_date: undefined,
    version: 1,
  };
  assert.throws(() => assertAuditMatchesDbColumns("staff", dbCols.staff, broken), /departure_date/);
});

test("guard: every maintenance root CREATE afterValues contains the exact DB columns required by validate_maintenance_root_commit()", async () => {
  const dbCols = parseRootTableColumnsFromMigrations();
  const now = () => "2026-12-15T09:00:00Z";
  let seq = 100;
  const newId = (kind: Parameters<typeof sid>[0]) => sid(kind, seq++);
  const encodedHash = `naijue:scrypt:1:32768:8:1:${"1".repeat(32)}:${"2".repeat(128)}`;

  // 1. STAFF (CREATE without account + CREATE with linked account, checking both staff & user_account columns)
  {
    const audits: MaintenanceCompletion[] = [];
    const staffService = createStaffMaintenanceService({
      now,
      newId,
      credentials: {
        passwords: { async hash() { return encodedHash; }, async verify() { return false; } },
        credentialRequestTag: createNodeCredentialRequestTag(new Uint8Array(32).fill(6)),
        assertNewPassword: createSourceAuthenticationPolicy(3600).assertNewPassword,
      },
      unitOfWork: {
        async transaction(work) {
          return work({
            evidence: {
              async assertAllowed() {},
              async getReceipt() { return undefined; },
              async prepare(c) { audits.push(structuredClone(c)); },
              async complete(c) { return { operationId: c.operationId, kind: c.kind, targetId: c.targetId, version: c.newVersion }; },
            },
            async load() { return undefined; },
            async validateChange() {},
            async putStaff() {},
            async putAccount() {},
          });
        },
      },
    });
    await staffService.execute(actor, {
      action: "CREATE",
      requestKey: "guard-staff-create-no-account",
      values: { name: "吕金爱", role: "SALESPERSON", hallId: sid("hall", 1), contact: "18757922659" },
      account: null,
    });
    assertAuditMatchesDbColumns("staff", dbCols.staff, audits[0]!.afterValues);
    assert.equal(audits[0]!.afterValues.departure_date, null);

    await staffService.execute(actor, {
      action: "CREATE",
      requestKey: "guard-staff-create-with-account",
      values: { name: "吕金爱", role: "SALESPERSON", hallId: sid("hall", 1), contact: "18757922659" },
      account: { id: null, expectedVersion: null, loginName: "18757922659", loginEnabled: true, password: "synthetic-password-1234" },
    });
    assertAuditMatchesDbColumns("staff", dbCols.staff, audits[1]!.afterValues);
    assert.equal(audits[1]!.afterValues.departure_date, null);
    const createdAccounts = audits[1]!.afterValues.accounts as Record<string, unknown>[];
    assert.equal(createdAccounts.length, 1);
    assertAuditMatchesDbColumns("user_account", dbCols.user_account, createdAccounts[0]!);
  }

  // 2. HALL & WAREHOUSE (CREATE with minimal/default payload — omitting optional cashierMode / allowNegativeStock)
  for (const [kind, table, values] of [
    ["HALL", "hall", { name: "测试厅", enabled: true, defaultCustomerId: null, defaultSalesWarehouseId: null }],
    ["WAREHOUSE", "warehouse", { name: "测试仓", enabled: true, hallId: sid("hall", 1) }],
  ] as const) {
    const audits: MaintenanceCompletion[] = [];
    const orgService = createOrganizationMaintenanceService({
      now,
      newId,
      unitOfWork: {
        async transaction(work) {
          return work({
            async lockTopology() {},
            evidence: {
              async assertAllowed() {},
              async getReceipt() { return undefined; },
              async prepare(c) { audits.push(structuredClone(c)); },
              async complete(c) { return { operationId: c.operationId, kind: c.kind, targetId: c.targetId, version: c.newVersion }; },
            },
            async load() { return undefined; },
            async validateChange() {},
            async put() {},
          });
        },
      },
    });
    await orgService.execute(actor, kind, { action: "CREATE", requestKey: `guard-${table}-create`, values });
    assertAuditMatchesDbColumns(table, dbCols[table], audits[0]!.afterValues);
  }

  // 3. PAYMENT_METHOD & PAYMENT_ACCOUNT
  for (const [kind, table, values] of [
    ["PAYMENT_METHOD", "payment_method", { name: "微信", enabled: true }],
    ["PAYMENT_ACCOUNT", "payment_account", { name: "默认收款码", enabled: true, paymentMethodId: sid("paymentMethod", 1), hallIds: [] }],
  ] as const) {
    const audits: MaintenanceCompletion[] = [];
    const payService = createPaymentMaintenanceService({
      now,
      newId,
      unitOfWork: {
        async transaction(work) {
          return work({
            evidence: {
              async assertAllowed() {},
              async getReceipt() { return undefined; },
              async prepare(c) { audits.push(structuredClone(c)); },
              async complete(c) { return { operationId: c.operationId, kind: c.kind, targetId: c.targetId, version: c.newVersion }; },
            },
            async load() { return undefined; },
            async validateChange() {},
            async put() {},
          });
        },
      },
    });
    await payService.execute(actor, kind, { action: "CREATE", requestKey: `guard-${table}-create`, values });
    assertAuditMatchesDbColumns(table, dbCols[table], audits[0]!.afterValues);
  }

  // 4. CATEGORY, COLOR, FIT
  for (const [kind, table, values] of [
    ["CATEGORY", "product_category", { name: "上衣", parentId: null, displayOrder: 0 }],
    ["COLOR", "color", { code: "001", name: "黑色", enabled: true }],
    ["FIT", "fit", { code: "5", name: "修身", enabled: true }],
  ] as const) {
    const audits: MaintenanceCompletion[] = [];
    const catService = createCatalogueMaintenanceService({
      now,
      newId,
      unitOfWork: {
        async transaction(work) {
          return work({
            async lockDirectory() {},
            evidence: {
              async assertAllowed() {},
              async getReceipt() { return undefined; },
              async prepare(c) { audits.push(structuredClone(c)); },
              async complete(c) { audits.push(structuredClone(c)); return { operationId: c.operationId, kind: c.kind, targetId: c.targetId, version: c.newVersion }; },
            },
            async load() { return undefined; },
            async validateChange() {},
            async assertUnreferenced() {},
            async put() {},
          });
        },
      },
    });
    await catService.execute(actor, kind, { action: "CREATE", requestKey: `guard-${table}-create`, values });
    assertAuditMatchesDbColumns(table, dbCols[table], audits[0]!.afterValues);
  }

  // 5. PRODUCT
  {
    let capturedAfter: Record<string, unknown> | undefined;
    const productService = createProductMaintenanceService({
      now,
      newId,
      unitOfWork: {
        seasonContract: "product-season-array-v1",
        async transaction(work) {
          return work({
            evidence: {
              async assertAllowed() {},
              async getReceipt() { return undefined; },
              async prepare(c) { capturedAfter = structuredClone(c.afterValues); },
              async complete(c) { return { operationId: c.operationId, kind: c.kind, targetId: c.targetId, version: c.newVersion }; },
            },
            async assertPendingCapacity() {},
            async readDefaultHistoricalFit() { return null; },
            async readExistingBarcodeValues() { return []; },
            async readSkuSelectionSizes() { return [sid("size", 1)]; },
            async load() { return undefined; },
            async readReferences() { throw new Error("unused"); },
            async readCandidates(q) { return { ...q, total: 0, items: [] }; },
            async validateReferences() {},
            async assertCanDelete() {},
            async putProduct() {},
            async putSku() {},
            async putBarcode() {},
          });
        },
      },
    });
    const colorId = sid("color", 1), fitId = sid("fit", 1), sizeId = sid("size", 1);
    await productService.executeV2(actor, {
      action: "CREATE",
      requestKey: "guard-product-create",
      values: {
        productCode: "GUARD_001",
        name: "守卫测试款",
        categoryId: sid("category", 1),
        supplierId: sid("supplier", 1),
        seasonIds: [sid("season", 1)],
        sizeGroupId: sid("sizeGroup", 1),
        year: 2026,
        systemItemCode: "0000123",
        thickness: null,
        collarPantsType: null,
        defaultBarcodeSchemeId: sid("barcodeScheme", 1),
        enabled: true,
        prices: Object.fromEntries(CATALOGUE_PRICE_KEYS.map(k => [k, k === "retail_price" ? "100.00" : null])),
      },
      skus: [{ id: null, expectedVersion: null, skuCode: "GUARD-SKU-1", colorId, fitId, sizeId, enabled: true }],
      barcodes: [{ id: null, barcode: "000012345", colorId, fitId, sizeId, kind: "MAIN", schemeId: sid("barcodeScheme", 1), enabled: true }],
    });
    assert.ok(capturedAfter, "Expected PRODUCT CREATE audit");
    assertAuditMatchesDbColumns("product", dbCols.product, capturedAfter);
  }

  // 6. USER_ACCOUNT facts helper sanity check
  {
    const accountAfter = accountMaintenanceFacts({
      id: sid("account", 1),
      staffId: sid("staff", 1),
      loginName: "18757922659",
      loginEnabled: true,
      authVersion: 1,
      version: 1,
      createdAt: "2026-12-15T09:00:00.000000Z",
      updatedAt: "2026-12-15T09:00:00.000000Z",
    });
    assertAuditMatchesDbColumns("user_account", dbCols.user_account, accountAfter);
  }
});

test("guard: STAFF EDIT, LEAVE, and REINSTATE preserve departure_date without copying unchanged field into sparse audit", async () => {
  const staffId = sid("staff", 200);
  const audits: MaintenanceCompletion[] = [];
  let stored = {
    staff: {
      id: staffId,
      name: "老员工",
      role: "SALESPERSON",
      roles: ["SALESPERSON"],
      hallId: sid("hall", 1),
      contact: null as string | null,
      employmentStatus: "在职",
      departureDate: "2025-12-01",
      version: 1,
    },
    account: null,
  };
  const service = createStaffMaintenanceService({
    now: () => "2026-12-15T09:00:00Z",
    newId: kind => sid(kind, 500 + audits.length),
    credentials: null,
    unitOfWork: {
      async transaction(work) {
        return work({
          evidence: {
            async assertAllowed() {},
            async getReceipt() { return undefined; },
            async prepare(c) { audits.push(structuredClone(c)); },
            async complete(c) { return { operationId: c.operationId, kind: c.kind, targetId: c.targetId, version: c.newVersion }; },
          },
          async load() { return structuredClone(stored); },
          async validateChange() {},
          async putStaff(_prev, next) { stored = { ...stored, staff: structuredClone(next) as typeof stored.staff }; },
          async putAccount() {},
        });
      },
    },
  });

  await service.execute(actor, {
    action: "EDIT",
    requestKey: "guard-staff-edit",
    id: staffId,
    expectedVersion: 1,
    values: { name: "老员工改名", role: "SALESPERSON", hallId: sid("hall", 1), contact: "13800000000" },
    account: null,
  });
  await service.execute(actor, { action: "LEAVE", requestKey: "guard-staff-leave", id: staffId, expectedVersion: 2 });
  await service.execute(actor, { action: "REINSTATE", requestKey: "guard-staff-reinstate", id: staffId, expectedVersion: 3 });

  assert.equal(audits.length, 3);
  for (const audit of audits) {
    assert.equal(Object.hasOwn(audit.beforeValues!, "departure_date"), false);
    assert.equal(Object.hasOwn(audit.afterValues, "departure_date"), false);
  }
  assert.equal(stored.staff.departureDate, "2025-12-01");
});

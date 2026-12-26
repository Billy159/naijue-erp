import test from "node:test";
import assert from "node:assert/strict";
import {
  effectiveOperationalRole,
  hasAnyStaffRole,
  hasStaffRole,
  isSalespersonOnly,
  normalizeStaffRoles,
  primaryStaffRole,
  requiresHallForRoles,
} from "../packages/domain/src/roles.ts";
import { parseStaffMaintenanceCommand } from "../packages/application/src/staff-maintenance-service.ts";
import { createAuthenticationService } from "../packages/authentication/src/service.ts";
import { createSourceAuthenticationPolicy } from "../packages/authentication/src/source-policy.ts";
import { ReadContext } from "../apps/web/src/loading/read-scope.ts";
import { StaffSettingsController } from "../apps/web/src/staff-settings/controller.ts";

test("multi-role domain helpers enforce canonical ordering and union permissions", () => {
  const combined = normalizeStaffRoles(["FINANCE", "WAREHOUSE", "FINANCE"]);
  assert.deepEqual(combined, ["WAREHOUSE", "FINANCE"]);
  assert.equal(primaryStaffRole(combined), "WAREHOUSE");

  const whFin = { role: "WAREHOUSE", roles: combined };
  assert.equal(hasStaffRole(whFin, "WAREHOUSE"), true);
  assert.equal(hasStaffRole(whFin, "FINANCE"), true);
  assert.equal(hasStaffRole(whFin, "ADMIN"), false);
  assert.equal(hasAnyStaffRole(whFin, "ADMIN", "FINANCE"), true);
  assert.equal(hasAnyStaffRole(whFin, "ADMIN", "WAREHOUSE"), true);
  assert.equal(effectiveOperationalRole(whFin), "WAREHOUSE");
  assert.equal(requiresHallForRoles(combined), false);

  const finSales = normalizeStaffRoles(["SALESPERSON", "FINANCE"]);
  assert.deepEqual(finSales, ["FINANCE", "SALESPERSON"]);
  assert.equal(primaryStaffRole(finSales), "FINANCE");
  assert.equal(effectiveOperationalRole({ role: "FINANCE", roles: finSales }), "SALESPERSON");
  assert.equal(requiresHallForRoles(finSales), true);
  assert.equal(isSalespersonOnly({ role: "FINANCE", roles: finSales }), false);
  assert.equal(isSalespersonOnly({ role: "SALESPERSON", roles: ["SALESPERSON"] }), true);
  assert.equal(isSalespersonOnly({ role: "SALESPERSON" }), true);
  assert.equal(isSalespersonOnly(null), false);
});

test("parseStaffMaintenanceCommand accepts multi-role arrays and enforces hall requirement when SALESPERSON is included", () => {
  const edit = parseStaffMaintenanceCommand({
    action: "EDIT",
    requestKey: "rk-1",
    id: "00000000-0000-0000-0000-000000000010",
    expectedVersion: 2,
    values: { name: "王桂莲", roles: ["FINANCE", "WAREHOUSE"], hallId: null, contact: "15858189905" },
    account: null,
  });
  assert.equal(edit.action, "EDIT");
  assert.equal(edit.values.role, "WAREHOUSE");
  assert.deepEqual(edit.values.roles, ["WAREHOUSE", "FINANCE"]);

  assert.throws(() => parseStaffMaintenanceCommand({
    action: "CREATE",
    requestKey: "rk-2",
    values: { name: "兼岗营业员", roles: ["FINANCE", "SALESPERSON"], hallId: null, contact: null },
    account: null,
  }));

  const validFinSales = parseStaffMaintenanceCommand({
    action: "CREATE",
    requestKey: "rk-3",
    values: { name: "兼岗营业员", roles: ["FINANCE", "SALESPERSON"], hallId: "00000000-0000-0000-0000-000000000099", contact: null },
    account: null,
  });
  assert.equal(validFinSales.action, "CREATE");
  assert.deepEqual(validFinSales.values.roles, ["FINANCE", "SALESPERSON"]);
});

test("authentication service resolves multi-role principal and requires hall if SALESPERSON is in roles", async () => {
  const accountId = "00000000-0000-0000-0000-000000000001";
  const staffId = "00000000-0000-0000-0000-000000000002";
  const makeService = (roles: readonly string[], hallId: string | null) => createAuthenticationService({
    now: () => "2026-12-08T00:00:00.000Z",
    policy: createSourceAuthenticationPolicy(3600),
    passwords: { async verify() { return true; }, async hash() { return "h"; } },
    store: {
      async readLoginSnapshot() {
        return { accountId: accountId as never, loginName: "15858189905", passwordHash: "h", authVersion: 1 };
      },
      async readSessionSnapshot() { return undefined; },
      async readPasswordChangeSnapshot() { return undefined; },
      async transaction(work) {
        return work({
          async findAccountByLogin() { return undefined; },
          async getAccount() {
            return {
              accountId: accountId as never,
              staffId: staffId as never,
              loginName: "15858189905",
              staffName: "王桂莲",
              passwordHash: "h",
              loginEnabled: true,
              authVersion: 1,
              role: roles[0]!,
              roles,
              employmentStatus: "在职",
              hallId: hallId as never,
              hallEnabled: hallId ? true : null,
            };
          },
          async getSession() { return undefined; },
          async lockSession() { return undefined; },
          async insertSession() { },
          async revokeSession() { },
          async changePassword() { return false; },
        });
      },
    },
  });

  const ok = await makeService(["FINANCE", "WAREHOUSE"], null).login("15858189905", "secret123");
  assert.equal(ok.principal.role, "WAREHOUSE");
  assert.deepEqual(ok.principal.roles, ["WAREHOUSE", "FINANCE"]);

  await assert.rejects(() => makeService(["FINANCE", "SALESPERSON"], null).login("15858189905", "secret123"));
});

test("StaffSettingsController supports toggling multiple roles and enforces hall for SALESPERSON", () => {
  const ctx = new ReadContext();
  ctx.replaceIdentity({ accountId: "00000000-0000-0000-0000-000000000001", sessionRevision: "1", permissionRevision: "1", role: "ADMIN" });
  const scope = ctx.createScope("staff-test");
  const roleOptions = [
    { value: "ADMIN", label: "管理员", requiresHall: false },
    { value: "WAREHOUSE", label: "仓库人员", requiresHall: false },
    { value: "FINANCE", label: "财务人员", requiresHall: false },
    { value: "SALESPERSON", label: "营业员", requiresHall: true },
  ];
  const controller = new StaffSettingsController(scope, {
    id: "00000000-0000-0000-0000-000000000010",
    name: "王桂莲",
    role: "WAREHOUSE",
    roles: ["WAREHOUSE"],
    hall: null,
    contact: "15858189905",
    employmentStatus: "在职",
    version: 2,
    account: { id: "00000000-0000-0000-0000-000000000020", staffId: "00000000-0000-0000-0000-000000000010", loginName: "15858189905", loginEnabled: true, version: 1 },
  }, roleOptions);

  assert.equal(controller.getSnapshot().dirty, false);
  controller.update({ roles: ["WAREHOUSE", "FINANCE"] });
  assert.equal(controller.getSnapshot().dirty, true);
  assert.deepEqual(controller.getSnapshot().draft?.roles, ["WAREHOUSE", "FINANCE"]);
  assert.deepEqual(controller.validate(), {});

  controller.update({ roles: ["FINANCE", "SALESPERSON"] });
  assert.ok(controller.validate().hall);

  controller.update({ roles: [] });
  assert.ok(controller.validate().role);
  ctx.clear();
});

test("single-role staff maintenance replay preserves pre-multi-role requestHash", async () => {
  const { createStaffMaintenanceService } = await import("../packages/application/src/staff-maintenance-service.ts");
  const { requestHash } = await import("../packages/application/src/request-hash.ts");
  const actorAccountId = "00000000-0000-0000-0000-000000000001";
  const staffId = "00000000-0000-0000-0000-000000000010";
  const legacyCommand = {
    action: "EDIT" as const,
    requestKey: "legacy-replay-1",
    id: staffId,
    expectedVersion: 1,
    values: { name: "老员工", role: "WAREHOUSE" as const, hallId: null, contact: null },
    account: null,
  };
  const legacyHash = requestHash({ actorAccountId, kind: "STAFF", command: legacyCommand });
  const expectedResult = { operationId: "00000000-0000-0000-0000-000000000099", kind: "STAFF" as const, targetId: staffId, version: 2 };
  const service = createStaffMaintenanceService({
    credentials: null,
    now: () => "2026-12-08T00:00:00Z",
    newId: () => "00000000-0000-0000-0000-000000000088",
    unitOfWork: {
      async transaction(work) {
        return work({
          evidence: {
            async assertAllowed() {},
            async getReceipt() { return { requestHash: legacyHash, action: "EDIT", result: expectedResult, completedAt: "2026-12-08T00:00:00Z" }; },
            async prepare() { throw new Error("should replay"); },
            async complete() { throw new Error("should replay"); },
          },
          async load() { throw new Error("should replay"); },
          async validateChange() {},
          async putStaff() {},
          async putAccount() {},
        });
      },
    },
  });
  const replayed = await service.execute({ accountId: actorAccountId as never, hallId: null }, legacyCommand);
  assert.deepEqual(replayed, expectedResult);
});

test("ReadContext authentication lifecycle preserves multi-role array on ReadScope.identity for FINANCE+SALESPERSON", async () => {
  const { ReadContext } = await import("../apps/web/src/loading/read-scope.ts");
  const { readContextAuthenticationLifecycle } = await import("../apps/web/src/authentication/model.ts");
  const { entityId } = await import("../packages/domain/src/values.ts");
  const ctx = new ReadContext();
  const lifecycle = readContextAuthenticationLifecycle(ctx);
  lifecycle({
    reason: "login",
    sessionRevision: "1",
    principal: {
      accountId: entityId("account", "00000000-0000-0000-0000-000000000001"),
      staffId: entityId("staff", "00000000-0000-0000-0000-000000000002"),
      loginName: "fin-sales",
      role: "FINANCE",
      roles: ["FINANCE", "SALESPERSON"],
      hallId: entityId("hall", "00000000-0000-0000-0000-000000000003"),
      authVersion: 1,
    },
  });
  const scope = ctx.createScope("test-route");
  assert.equal(scope.identity.role, "FINANCE");
  assert.deepEqual(scope.identity.roles, ["FINANCE", "SALESPERSON"]);
  assert.equal(effectiveOperationalRole({ role: scope.identity.role!, roles: scope.identity.roles }), "SALESPERSON");
  assert.equal(hasAnyStaffRole({ role: scope.identity.role!, roles: scope.identity.roles }, "ADMIN", "WAREHOUSE"), false);
  scope.dispose();
});

test("multi-role session authenticators, party authorization, and purchase responsible staff preserve full role union", async () => {
  const { createPartySessionAuthenticator } = await import("../apps/api/src/party-authentication.ts");
  const { createTransferSessionAuthenticator } = await import("../apps/api/src/transfer-authentication.ts");
  const { createSourcePartyAuthorization } = await import("../packages/application/src/party-maintenance-service.ts");
  const { createSourcePartyReadAuthorization } = await import("../packages/application/src/party-read-service.ts");
  const { createPurchaseService } = await import("../packages/application/src/purchase-service.ts");
  const { entityId } = await import("../packages/domain/src/values.ts");

  const token = Buffer.alloc(32, 9).toString("base64url");
  const origin = "https://erp.example.test";
  const accountId = entityId("account", "00000000-0000-4000-8000-000000000001");
  const staffId = entityId("staff", "00000000-0000-4000-8000-000000000002");
  const hallId = entityId("hall", "00000000-0000-4000-8000-000000000003");
  const authOpts = {
    trustedOrigin: origin,
    service: {
      async resolve() {
        return {
          accountId,
          staffId,
          loginName: "multi.role",
          role: "SALESPERSON",
          roles: ["FINANCE", "SALESPERSON"],
          hallId,
          authVersion: 1,
        };
      },
      async login() { throw new Error("unused"); },
      async logout() {},
      async changeOwnPassword() {},
    },
  };
  const reqInput = {
    method: "POST",
    url: "/customers/commands",
    ip: "127.0.0.1",
    headers: { origin, cookie: `__Host-naijue_session=${token}` },
  };
  const partyActor = await createPartySessionAuthenticator(authOpts)(reqInput);
  assert.ok(partyActor);
  assert.deepEqual(partyActor.roles, ["FINANCE", "SALESPERSON"]);
  await createSourcePartyAuthorization().assertAllowed(partyActor, "CUSTOMER", "CREATE", {} as never);
  const readGrant = await createSourcePartyReadAuthorization().authorize(
    partyActor,
    { kind: "SUPPLIER", operation: "LIST", query: { search: "", enabled: "ALL", page: 1, pageSize: 20 } },
    new AbortController().signal,
  );
  assert.equal(readGrant.kind, "SUPPLIER");

  const transferActor = await createTransferSessionAuthenticator(authOpts)(reqInput);
  assert.ok(transferActor);
  assert.equal(transferActor.role, "SALESPERSON");
  assert.deepEqual(transferActor.roles, ["FINANCE", "SALESPERSON"]);

  // Purchase responsible staff with primary FINANCE + secondary WAREHOUSE role is accepted in SAVE
  const supplierId = entityId("supplier", "00000000-0000-4000-8000-000000000011");
  const warehouseId = entityId("warehouse", "00000000-0000-4000-8000-000000000012");
  const skuId = entityId("sku", "00000000-0000-4000-8000-000000000013");
  const multiRespStaffId = entityId("staff", "00000000-0000-4000-8000-000000000014");
  let seq = 20;
  const purchaseSvc = createPurchaseService({
    now: () => "2026-12-25T00:00:00.000Z",
    newId: kind => entityId(kind, `00000000-0000-4000-8000-${String(seq++).padStart(12, "0")}`),
    unitOfWork: {
      async transaction(work) {
        return work({
          async resolveDocumentSkus() { return [skuId]; },
          async getCurrentPurchaseIdentity() {
            return { accountId, staffId, loginEnabled: true, role: "FINANCE", roles: ["WAREHOUSE", "FINANCE"], employmentStatus: "在职", hallId: null, hallEnabled: null };
          },
          async getCurrentPurchaseSnapshots() {
            return new Map([[skuId, { productCode: "P01", productName: "外套", colorName: "黑", fitName: "标准", sizeName: "L", barcode: null }]]);
          },
          async getPurchase() { return undefined; },
          async putRuntimePurchase() {},
          async getReceipt() { return undefined; },
          async insertReceipt() {},
          async getWarehouseFact(id) { return { id, enabled: true, hallEnabled: true }; },
          async getSupplierFact(id) { return { id, enabled: true }; },
          async getResponsibleStaffFact(id) {
            return { id, role: "FINANCE", roles: ["WAREHOUSE", "FINANCE"], employmentStatus: "在职" };
          },
          async getSkuFact(id) { return { id, enabled: true }; },
          async lockBalances() {},
          async getBalance() { return undefined; },
          async putBalance() {},
          async listPurchaseLedger() { return []; },
          async appendLedger() {},
          async appendAudit() {},
          async reserveRuntimeDocumentNumber() { return "PS-2026-12-0001"; },
        });
      },
    },
  });
  const saved = await purchaseSvc.execute({
    actor: { accountId, hallId: null, role: "FINANCE", roles: ["WAREHOUSE", "FINANCE"] },
    requestKey: "pur-multi-role-1",
    action: "SAVE",
    expectedVersion: null,
    proposal: {
      purchaseId: null,
      businessDate: "2026-12-25",
      businessType: "PURCHASE",
      supplierId,
      warehouseId,
      responsibleStaffId: multiRespStaffId,
      note: null,
      lines: [{ skuId, quantity: "2", unitPrice: "100.00" }],
    },
  });
  assert.equal(saved.status, "DRAFT");
});

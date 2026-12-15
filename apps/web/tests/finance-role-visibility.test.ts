import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { FinanceHttpError, isDefiniteFinanceWriteFailure } from "../src/finance/client.ts";
import { canAccessRouteForRole } from "../src/v2/app/route-registry-core.ts";
import { getSalesRoleCapabilities, ownsSalesDraft } from "../src/v2/pages/sales/sales-v2-core.ts";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");

test("finance web shell: navigation exposes 4 finance routes + finance-categories setting and route-registry enforces 4-role isolation", () => {
  const navSrc = fs.readFileSync(path.join(ROOT, "apps/web/src/v2/app/navigation-config.tsx"), "utf8");
  for (const route of [
    "finance/bookkeeping",
    "finance/profit",
    "finance/reconciliation",
    "finance/accounts",
    "settings/finance-categories",
  ]) {
    assert.ok(navSrc.includes(`key: '${route}'`), `Missing nav item for ${route} in navigation-config.tsx`);
  }
  assert.ok(!navSrc.includes("key: 'finance/payments'"), "Legacy 9-route finance nav must be removed");

  assert.equal(canAccessRouteForRole("finance/bookkeeping", "FINANCE"), true, "FINANCE must access finance/* routes");
  assert.equal(canAccessRouteForRole("finance/bookkeeping", "WAREHOUSE"), false, "WAREHOUSE must block finance/* routes");
  assert.equal(canAccessRouteForRole("finance/bookkeeping", "SALESPERSON"), false, "SALESPERSON must block finance/* routes");

  const financeCaps = getSalesRoleCapabilities({ role: "FINANCE", roles: ["FINANCE"] });
  assert.equal(financeCaps.canCreate, false, "FINANCE must be read-only on V2 sales list");
  assert.equal(financeCaps.canApprove, false, "FINANCE must not approve sales");
  assert.equal(financeCaps.canUnapprove, false, "FINANCE must not unapprove sales");
  assert.equal(
    ownsSalesDraft(
      { hallId: "00000000-0000-4000-8000-000000000002" as never, createdByAccountId: "00000000-0000-4000-8000-000000000001" as never },
      { role: "FINANCE", roles: ["FINANCE"], accountId: "00000000-0000-4000-8000-000000000001" as never, hallId: null },
    ),
    false,
    "FINANCE must not edit sales drafts",
  );
});

test("V2 finance guards: role-gated purchase/cost links, definite write failure classification, and 抹零-only copy", () => {
  const bookkeepingPage = fs.readFileSync(path.join(ROOT, "apps/web/src/v2/pages/finance/FinanceBookkeepingPageV2.tsx"), "utf8");
  const bookkeepingDrawer = fs.readFileSync(path.join(ROOT, "apps/web/src/v2/pages/finance/FinanceBookkeepingDrawerV2.tsx"), "utf8");
  const profitPage = fs.readFileSync(path.join(ROOT, "apps/web/src/v2/pages/finance/FinanceProfitPageV2.tsx"), "utf8");
  const reconPage = fs.readFileSync(path.join(ROOT, "apps/web/src/v2/pages/finance/FinanceReconciliationPageV2.tsx"), "utf8");
  const debtDrawer = fs.readFileSync(path.join(ROOT, "apps/web/src/v2/pages/finance/FinanceDebtDrawerV2.tsx"), "utf8");
  const serviceSrc = fs.readFileSync(path.join(ROOT, "packages/application/src/finance-service.ts"), "utf8");

  assert.ok(bookkeepingPage.includes("isDefiniteFinanceWriteFailure"), "FinanceBookkeepingPageV2 must classify definite write failures");
  assert.ok(reconPage.includes("isDefiniteFinanceWriteFailure"), "FinanceReconciliationPageV2 must classify definite write failures");
  assert.ok(reconPage.includes("隐藏已结清") && !reconPage.includes("总部公摊"), "Reconciliation report must use 隐藏已结清 and 总部公共");
  assert.ok(profitPage.includes("canViewPurchase"), "Profit report must gate purchase/cost drill-down links by canViewPurchase");

  for (const [label, src] of [
    ["FinanceBookkeepingDrawerV2.tsx", bookkeepingDrawer],
    ["FinanceReconciliationPageV2.tsx", reconPage],
    ["FinanceDebtDrawerV2.tsx", debtDrawer],
    ["finance-service.ts", serviceSrc],
  ] as const) {
    assert.ok(!src.includes("折让"), `${label} must use 抹零 only (never 折让)`);
  }
});

test("isDefiniteFinanceWriteFailure: 4xx client rejections settle immediately, while 500/502/503/504/network/IDEMPOTENCY_CONFLICT keep idempotency key for safe retry", () => {
  assert.equal(isDefiniteFinanceWriteFailure(new FinanceHttpError("invalid", "INVALID_FINANCE_INPUT", "bad input", 400)), true);
  assert.equal(isDefiniteFinanceWriteFailure(new FinanceHttpError("conflict", "VERSION_CONFLICT", "stale", 409)), true);
  assert.equal(isDefiniteFinanceWriteFailure(new FinanceHttpError("forbidden", "FORBIDDEN", "denied", 403)), true);
  assert.equal(isDefiniteFinanceWriteFailure(new FinanceHttpError("server", "INTERNAL_ERROR", "财务请求处理失败，请稍后重试", 500)), false);
  assert.equal(isDefiniteFinanceWriteFailure(new FinanceHttpError("conflict", "IDEMPOTENCY_CONFLICT", "conflict", 409)), false);
  assert.equal(isDefiniteFinanceWriteFailure(new FinanceHttpError("network", "NETWORK_ERROR", "offline", null)), false);
  assert.equal(isDefiniteFinanceWriteFailure(new FinanceHttpError("server", "HTTP_502", "bad gateway", 502)), false);
  assert.equal(isDefiniteFinanceWriteFailure(new FinanceHttpError("server", "HTTP_503", "unavailable", 503)), false);
  assert.equal(isDefiniteFinanceWriteFailure(new FinanceHttpError("server", "HTTP_504", "timeout", 504)), false);
  assert.equal(isDefiniteFinanceWriteFailure(new Error("unknown")), false);
});

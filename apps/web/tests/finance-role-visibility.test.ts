import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");

test("finance web shell: runtime.html exposes 4 finance routes + finance-categories setting and runtime-host enforces 4-role isolation", () => {
  const html = fs.readFileSync(path.join(ROOT, "apps/web/src/app/runtime.html"), "utf8");
  for (const route of [
    "finance/bookkeeping",
    "finance/profit",
    "finance/reconciliation",
    "finance/accounts",
    "settings/finance-categories",
  ]) {
    assert.ok(html.includes(`data-route="${route}"`), `Missing nav link for ${route} in runtime.html`);
  }
  assert.ok(!html.includes('data-route="finance/payments"'), "Legacy 9-route finance nav must be removed");

  const host = fs.readFileSync(path.join(ROOT, "apps/web/src/app/runtime/common/runtime-host.tsx"), "utf8");
  assert.ok(host.includes("role === 'FINANCE'"), "runtime-host.tsx must explicitly scope FINANCE role routes");
  assert.ok(host.includes("!target.startsWith('finance/')"), "SALESPERSON and WAREHOUSE must block finance/* routes");

  const salesList = fs.readFileSync(path.join(ROOT, "apps/web/src/app/runtime/documents/sales-list-page.tsx"), "utf8");
  const salesDetail = fs.readFileSync(path.join(ROOT, "apps/web/src/app/runtime/documents/sales-detail-page.tsx"), "utf8");
  assert.ok(salesList.includes("FINANCE"), "sales-list-page.tsx must enforce FINANCE read-only");
  assert.ok(salesDetail.includes("FINANCE"), "sales-detail-page.tsx must enforce FINANCE read-only");
});

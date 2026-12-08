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

test("finance UI guards: retry lock hygiene, role-gated purchase links, confirmed pagination, and 抹零-only copy", () => {
  const featureSrc = fs.readFileSync(path.join(ROOT, "apps/web/src/app/runtime/finance/feature.tsx"), "utf8");
  const docSrc = fs.readFileSync(path.join(ROOT, "apps/web/src/app/runtime/finance/finance-document-page.tsx"), "utf8");
  const reportSrc = fs.readFileSync(path.join(ROOT, "apps/web/src/app/runtime/finance/finance-reports-page.tsx"), "utf8");
  const serviceSrc = fs.readFileSync(path.join(ROOT, "packages/application/src/finance-service.ts"), "utf8");

  assert.ok(featureSrc.includes("canViewPurchase: hasAnyStaffRole(principal, 'ADMIN', 'WAREHOUSE')"), "feature.tsx must derive canViewPurchase from multi-role ADMIN/WAREHOUSE capability");
  assert.ok(reportSrc.includes("canViewPurchase && canOpen && entry.sourceKind === 'PURCHASE'"), "PURCHASE drill-down link must be gated by canViewPurchase");

  const transferIdx = docSrc.indexOf("fin-transfer-strip");
  const filtersIdx = docSrc.indexOf("fin-filters", transferIdx);
  assert.ok(transferIdx > 0 && filtersIdx > transferIdx, "transfer strip section must exist");
  const transferBlock = docSrc.slice(transferIdx, filtersIdx);
  assert.ok(!transferBlock.includes("<fieldset"), "Transfer retry button must not be wrapped inside a disabled fieldset");
  assert.ok(transferBlock.includes("{uncertainTransfer ? '重试保存' : '保存'}"), "Transfer primary button must support retry on uncertainTransfer");

  const editorStart = docSrc.indexOf("const editorLocked = saving || uncertainAction !== null;");
  const editorEnd = docSrc.indexOf("</fieldset>", editorStart);
  assert.ok(editorStart > 0 && editorEnd > editorStart, "Editor must define editorLocked and fieldset");
  const editorBody = docSrc.slice(editorStart, editorEnd);
  for (const tag of ["<FinanceDateInput", "<FinanceSingleSelect", "<FinanceAccountPair"]) {
    const matches = editorBody.match(new RegExp(`${tag}[\\s\\S]*?\\/>`, "g")) ?? [];
    assert.ok(matches.length > 0, `Expected ${tag} inside editor`);
    for (const m of matches) {
      assert.ok(m.includes("disabled={editorLocked"), `Editor picker must pass disabled={editorLocked}: ${m}`);
    }
  }

  assert.ok(reportSrc.includes("const displayedPage = statement?.page ?? 1"), "Statement pagination must derive from confirmed statement response");
  assert.ok(reportSrc.includes("const displayedPage = ledger?.page ?? 1"), "Account ledger pagination must derive from confirmed ledger response");
  assert.ok(reportSrc.includes("busy={stmtLoading}"), "Statement Pagination must pass busy={stmtLoading}");
  assert.ok(reportSrc.includes("busy={ledgerLoading}"), "Account ledger Pagination must pass busy={ledgerLoading}");
  assert.ok(reportSrc.includes("selectedPartyRef.current"), "Statement reload after debt mutation must read latest selectedPartyRef to prevent cross-party overwrite");
  assert.ok(reportSrc.includes("stmtReqSeqRef.current === stmtSeqAtCommit"), "Debt save/delete refresh must not overwrite newer user statement queries");
  assert.ok(reportSrc.includes("formatExactMoney(discMinor)") && reportSrc.includes("formatExactMoney(discTotal)"), "Statement 抹零 badges and totals must preserve sign in exact minor units");
  assert.ok(reportSrc.includes("selectedAccountIdRef.current === accId"), "Account ledger reload must guard against stale account switch");

  for (const [label, src] of [["finance-document-page.tsx", docSrc], ["finance-reports-page.tsx", reportSrc], ["finance-service.ts", serviceSrc]] as const) {
    assert.ok(!src.includes("折让"), `${label} must use 抹零 only (never 折让)`);
  }
});

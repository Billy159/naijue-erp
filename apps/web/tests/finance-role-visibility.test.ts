import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { FinanceHttpError, isDefiniteFinanceWriteFailure } from "../src/finance/client.ts";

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

test("finance UI guards: unified controls, retry lock hygiene, role-gated purchase/cost links, confirmed pagination, and 抹零-only copy", () => {
  const featureSrc = fs.readFileSync(path.join(ROOT, "apps/web/src/app/runtime/finance/feature.tsx"), "utf8");
  const docSrc = fs.readFileSync(path.join(ROOT, "apps/web/src/app/runtime/finance/finance-document-page.tsx"), "utf8");
  const reportSrc = fs.readFileSync(path.join(ROOT, "apps/web/src/app/runtime/finance/finance-reports-page.tsx"), "utf8");
  const pickerSrc = fs.readFileSync(path.join(ROOT, "apps/web/src/app/runtime/finance/finance-pickers.tsx"), "utf8");
  const cssSrc = fs.readFileSync(path.join(ROOT, "apps/web/src/app/runtime/finance/finance.css"), "utf8");
  const serviceSrc = fs.readFileSync(path.join(ROOT, "packages/application/src/finance-service.ts"), "utf8");

  assert.ok(featureSrc.includes("canViewPurchase: hasAnyStaffRole(principal, 'ADMIN', 'WAREHOUSE')"), "feature.tsx must derive canViewPurchase from multi-role ADMIN/WAREHOUSE capability");
  assert.ok(reportSrc.includes("canViewPurchase && canOpen && entry.sourceKind === 'PURCHASE'"), "PURCHASE drill-down link must be gated by canViewPurchase");
  assert.ok(reportSrc.includes("{canViewPurchase && (") && reportSrc.includes("products/edit/${encodeURIComponent(item.productId!)}"), "Missing-cost product edit link must route to products/edit/<id> gated by canViewPurchase");
  assert.ok(docSrc.includes("+ 添加账户拆分") && docSrc.includes("本次共冲抵欠款") && docSrc.includes("fin-box"), "Bookkeeping drawers must use Option B settlement/dual boxes with inline + 添加账户拆分");
  assert.ok(!docSrc.includes("暂不付款（挂账）") && !docSrc.includes("不计入经营利润（如贷款本金") && docSrc.includes("excludeFromProfit: editor.docKind === 'OTHER_INCOME' ? editor.excludeFromProfit : false"), "Per-document unpaid-credit and exclude-from-profit checkboxes are intentionally retired (profit inclusion is governed solely by finance_category.include_in_profit; legacy excludeFromProfit preserved on edit)");
  assert.ok(docSrc.includes("kind === 'OTHER_INCOME' ? [{ key: nextKey(), categoryId: '', amount: '', purpose: '' }]"), "New OTHER_INCOME drawer must not pre-select 00 期初建账");
  assert.ok(docSrc.includes("showLinePurpose") && docSrc.includes("用途说明"), "Multi-line expense/income drawers must expose per-line purpose input");
  assert.ok(docSrc.includes("const effectiveUnpaid = editor.unpaidCredit && editor.settlements.every(s => !s.paymentAccountId && !s.amount.trim());") && docSrc.includes("settleMinor = effectiveUnpaid ? 0n : sumMinorDrafts(editor.settlements);"), "Legacy unpaid expense must compute live settleMinor and submit settlements consistently once user fills account/amount");
  assert.ok(docSrc.includes("isPartialCredit: !backToUnpaid && (prev.isPartialCredit || remMinor !== lm)") && docSrc.includes("splitMode: !(remMinor !== null && remMinor === lm)") && docSrc.includes("showSplitAccounts = editor.settlements.length > 1 || (isLineDoc && editor.splitMode && !editor.isPartialCredit && !effectiveUnpaid)"), "Deleting a split account must never drop existing partial-credit protection and must keep splitMode whenever remaining row does not already match line total");
  assert.ok(docSrc.includes("prev.settlements.length === 1 && isLineDoc && !prev.splitMode && !prev.isPartialCredit && !prev.unpaidCredit && !prev.settlements[0]!.amount.trim()"), "addAccountSplit must never auto-fill full line total on splitMode, partial-credit, or legacy unpaid expense");
  assert.ok(docSrc.includes("!editor.id && !isViewMode && selectedParty !== null && editor.settlements.length <= 1") && docSrc.includes("const deduct = discM !== null && discM > 0n && discM < absMinor ? discM : 0n;"), "Quick-fill full debt must only run for new single-account vouchers and deduct valid discount so payment + discount equals exact debt");
  assert.ok(docSrc.includes("if (!editor || editor.mode === 'VIEW' || saving) return;") && docSrc.includes("mode: 'VIEW'") && docSrc.includes("function copyEditorAsNew(") && docSrc.includes("const isLegacyCreditCopy = source.docKind === 'EXPENSE' && (source.unpaidCredit || source.isPartialCredit);") && docSrc.includes("clearedDisabledRef: true") && docSrc.includes("!s.clearedDisabledRef && editor.settlements.length > 1") && docSrc.includes("!l.clearedDisabledRef && editor.lines.length > 1") && docSrc.includes("复制为新单") && docSrc.includes("<th>备注</th>"), "Bookkeeping list must include 备注 column, open existing vouchers in read-only VIEW mode, guard submitEditor in VIEW mode, block unresolved copied disabled/missing/legacy-credit refs, and support 复制为新单");
  assert.ok(reportSrc.includes("if (debtBusy || debtViewOnly) return;") && reportSrc.includes("setDebtViewOnly(true); setDebtDrawerOpen(true);") && reportSrc.includes('<th style={{ width: 176 }}>归属</th><th>备注</th>') && reportSrc.includes('<th style={{ width: 210 }}>归属 / 对方</th><th>备注</th><th className="fin-num" style={{ width: 108 }}>收入 (+)</th><th className="fin-num" style={{ width: 108 }}>支出 (-)</th><th className="fin-num fin-th-primary" style={{ width: 110 }}>本笔增减</th>'), "Reconciliation & Fund Ledger must separate 归属/备注 columns, show 本笔增减 on fund ledger, and open debt drawer in read-only view mode first");
  assert.ok(docSrc.includes("++openReqSeqRef.current; originalDetailRef.current = null; setDrawerErr(null); setEditor(makeBlankEditor") && docSrc.includes("const reqSeq = ++openReqSeqRef.current;\n    void (async () => {"), "Both openCreateDrawer and initialDocId load must guard openReqSeqRef and writeLockRef");
  assert.ok(docSrc.includes("const toLineDoc = nextKind === 'EXPENSE' || nextKind === 'OTHER_INCOME';"), "switchFamilyKind must resync single settlement amount and clear partyKey when switching to EXPENSE/OTHER_INCOME");
  assert.ok(docSrc.includes("!prev.splitMode && !prev.unpaidCredit && !prev.isPartialCredit && prev.settlements.length === 1"), "Expense line edit/delete must never auto-fill blank paid amount on splitMode or partial-credit vouchers");
  assert.ok(docSrc.includes('ariaLabel="部分挂账实付金额"') && docSrc.includes("!editor.splitMode && !editor.isPartialCredit && !editor.unpaidCredit && !s.amount.trim()") && docSrc.includes("(editor.isPartialCredit || (editor.unpaidCredit && !effectiveUnpaid))"), "SplitMode, partial-credit, and legacy-unpaid single-account expenses must expose explicit amount entry and never auto-fill blank amount to full total");
  assert.ok(docSrc.includes("editor.originalScopeKind === 'WAREHOUSE' ? 'WAREHOUSE' : 'HQ'"), "Editing historical WAREHOUSE expense without changing to HALL must preserve WAREHOUSE scope");
  assert.ok(docSrc.includes("s.paymentMethodId ?? accObj?.paymentMethodId ?? null"), "Editing historical settlement must preserve original paymentMethodId when account is unchanged");
  assert.ok(pickerSrc.includes("if (e.key === 'Escape' && !e.defaultPrevented") && pickerSrc.includes("e.preventDefault(); e.stopPropagation(); close();"), "Picker Escape must not propagate and close parent drawer");
  assert.ok(reportSrc.includes("report?.missingCostDrilldown?.unitKey === drillUnitKey.slice('MISSING_COST:'.length)") && reportSrc.includes("report?.drilldown?.unitKey === drillUnitKey"), "Profit drilldown drawers must match response unitKey against active drillUnitKey");
  assert.ok(!reportSrc.includes("docKind: 'PARTY_ADJUST', status: 'ALL'") && reportSrc.includes("if (res.total > res.items.length)") && reportSrc.includes("classifyDebtDisplay(d.adjustDirection)") && reportSrc.includes("ADJUST_DIRECTION_LABELS.RECEIVABLE_UP") && reportSrc.includes("copyDebtAsNew") && reportSrc.includes("Boolean(refs?.parties.some(p => `${p.kind}:${p.id}` === debtPartyKey && p.enabled))") && reportSrc.includes("if (!debtEditing && !matchedParty.enabled)") && !reportSrc.includes("我欠对方") && !reportSrc.includes("对方欠我") && !reportSrc.includes("负向变动") && !reportSrc.includes("bal-pill"), "Debt list/export must filter APPROVED only, notify on >10000 truncation, preserve exact stored adjustDirection with unified 应付/应收 copy without 我欠对方/负向变动/bal-pill, and require loaded enabled party on copy/create");
  assert.ok(!pickerSrc.includes("FinanceAccountPair"), "Legacy split FinanceAccountPair must remain removed");
  assert.ok(cssSrc.includes("position: sticky;") && cssSrc.includes("top: 0;"), "Finance workbench table headers must remain sticky");

  const editorStart = docSrc.indexOf("const editorLocked = saving || uncertainAction !== null;");
  const editorEnd = docSrc.indexOf("</fieldset>", editorStart);
  assert.ok(editorStart > 0 && editorEnd > editorStart, "Drawer editor must define editorLocked and fieldset");
  const editorBody = docSrc.slice(editorStart, editorEnd);
  for (const tag of ["<FinanceDateInput", "<FinanceSearchSelect", "<FinanceAmountInput"]) {
    const matches = editorBody.match(new RegExp(`${tag}[\\s\\S]*?\\/>`, "g")) ?? [];
    assert.ok(matches.length > 0, `Expected ${tag} inside drawer editor`);
    for (const m of matches) {
      assert.ok(m.includes("disabled={editorLocked"), `Drawer picker must pass disabled={editorLocked}: ${m}`);
    }
  }
  assert.ok(docSrc.includes("uncertainAction === 'SAVE_AND_APPROVE' ? '重试保存' : '保存'"), "Drawer primary button must support retry on uncertainAction");
  assert.ok(docSrc.includes("+ 支出") && docSrc.includes("+ 收入") && docSrc.includes("+ 转账"), "Bookkeeping header must keep all 3 create buttons permanently visible");
  assert.ok(docSrc.includes("if (switchedTab) {") && docSrc.includes("setTab(targetTab); setSubFilter('ALL'); setScopeFilter(''); setApplied(prev => ({ ...prev, scopeFilter: '' })); setPage(1); setPageData(null);") && docSrc.includes("if (!switchedTab && !subMismatch && !scopeMismatch) await latestLoadListRef.current();"), "Cross-tab or mismatched-filter save must reset page and clear conflicting filters before reloading");
  assert.ok(docSrc.includes("if (tab !== 'expenses' || subFilter === 'SECONDARY' || !applied.scopeFilter) return { scopeKind: null, hallId: null };") && docSrc.includes("tab === 'expenses' && subFilter !== 'SECONDARY'"), "PAYMENT sub-filter must ignore and clear expense scopeFilter so payments are never hidden");

  assert.ok(reportSrc.includes("const displayedPage = statement?.page ?? 1"), "Statement pagination must derive from confirmed statement response");
  assert.ok(reportSrc.includes("const displayedPage = ledger?.page ?? 1"), "Account ledger pagination must derive from confirmed ledger response");
  assert.ok(reportSrc.includes("busy={stmtLoading}"), "Statement Pagination must pass busy={stmtLoading}");
  assert.ok(reportSrc.includes("busy={ledgerLoading}"), "Account ledger Pagination must pass busy={ledgerLoading}");
  assert.ok(reportSrc.includes("selectedPartyRef.current"), "Statement reload after debt mutation must read latest selectedPartyRef to prevent cross-party overwrite");
  assert.ok(reportSrc.includes("stmtReqSeqRef.current === stmtSeqAtCommit"), "Debt save/delete refresh must not overwrite newer user statement queries");
  assert.ok(reportSrc.includes("formatExactMoney(discMinor)") && reportSrc.includes("formatExactMoney(discTotal)"), "Statement 抹零 badges and totals must preserve sign in exact minor units");
  assert.ok(reportSrc.includes("本笔增减") && reportSrc.includes("const changeMinor = isSup ? -toMinorBig(entry.netDelta) : toMinorBig(entry.netDelta)"), "Statement must display exact 本笔增减 column");
  assert.ok(reportSrc.includes("selectedAccountIdRef.current === accId"), "Account ledger reload must guard against stale account switch");
  assert.ok(reportSrc.includes("void latestLoadRef.current(); if (rcTab === 'debts') void latestLoadDebtListRef.current(); if (selectedPartyRef.current) void latestLoadStatementRef.current("), "Abandoning uncertain debt write must refresh summary, debt list, and active statement to prevent duplicate entry");
  assert.ok(reportSrc.includes("reqSeq !== debtOpenReqSeqRef.current || debtWriteLockRef.current") && reportSrc.includes("const target = confirmVoidDebt;") && reportSrc.includes('value={debtPartyKey} onChange={handleDebtPartyChange}') && reportSrc.includes("if (!debtPartyKey && !debtEditing && !debtCopiedFrom && nextKind) setDebtDirection(") && reportSrc.includes("debtAllDirections || isCrossSideDebtDir(debtPartyObj.kind, debtDirection)"), "Debt edit/void must snapshot void target with seq guard, only auto-init direction on first blank selection, and retain all 4 direction options across cross-side edit/copy sessions");
  assert.ok(reportSrc.includes("隐藏已结清") && !reportSrc.includes("未录支出") && !reportSrc.includes("总部公摊"), "Reports must use 隐藏已结清, drop 未录支出, and rename 总部公摊 -> 总部公共");
  assert.ok(reportSrc.includes('className="fin-kpi-strip cols-5"') && reportSrc.includes('className="fin-kpi-strip"') && cssSrc.includes('.fin-kpi-strip { flex: none;'), "Profit report (5 cards) and Fund Accounts (4 cards) must keep top KPI summary strips above scrollable tables");

  for (const [label, src] of [["finance-document-page.tsx", docSrc], ["finance-reports-page.tsx", reportSrc], ["finance-pickers.tsx", pickerSrc], ["finance-service.ts", serviceSrc]] as const) {
    assert.ok(!src.includes("折让"), `${label} must use 抹零 only (never 折让)`);
  }

  assert.ok(docSrc.includes("setEditor(null); void loadRefs(); void loadList();"), "Abandoning uncertain document write must refresh refs (party/account balances) alongside document list");
  assert.ok(docSrc.includes('data-finance-uncertain="true"'), "finance-document-page must mark uncertain banners for navigation guidance");
  assert.ok(docSrc.includes("isDefiniteFinanceWriteFailure(err)"), "finance-document-page must classify definite write failures");
  assert.ok(reportSrc.includes("isDefiniteFinanceWriteFailure(err)"), "finance-reports-page must classify definite write failures");
  const hostSrc = fs.readFileSync(path.join(ROOT, "apps/web/src/app/runtime/common/runtime-host.tsx"), "utf8");
  assert.ok(hostSrc.includes('data-finance-uncertain="true"'), "runtime-host must guide user to uncertain finance banner when navigation is blocked");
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

import test from "node:test";
import assert from "node:assert/strict";
import { computePaymentSplits, computeFinanceExportRows, computeSeniorityHints, parseSeniorityRule, resolveSettlementDateRange } from "../packages/domain/src/payroll.ts";
import { buildFinancePayrollXlsx, buildOriginalStructureXlsx } from "../apps/api/src/payroll-xlsx.ts";
import { PostgresPayrollStore } from "../adapters/postgres/src/payroll-store.ts";
import type { ActorContext } from "../packages/application/src/ports.ts";
test("payroll aggregates across stores and caps public payment without negative remainder",()=>{const out=computePaymentSplits([{employeeId:"e",payableMinor:100000},{employeeId:"e",payableMinor:500000}],[{id:"e",name:"A",defaultPayAccount:"PUBLIC_6385"}]);assert.equal(out[0]?.payableMinor,600000);assert.equal(out[0]?.public6385Minor,446200);assert.equal(out[0]?.private4203Minor,153800);});
test("manual split and retired public-card employee finance inclusion",()=>{const s=computePaymentSplits([{employeeId:"e",payableMinor:500000}],[{id:"e",name:"Retired",defaultPayAccount:"PUBLIC_6385",isRetired:true} ],{},[{employeeId:"e",public6385Minor:400000}]);assert.equal(s[0]?.private4203Minor,100000);const r=computeFinanceExportRows(s,[{id:"e",name:"Retired",isRetired:true,defaultPensionMinor:999}]);assert.equal(r.length,1);assert.equal(r[0]?.pensionMinor,0);});
test("custom cross-month settlement",()=>{assert.deepEqual(resolveSettlementDateRange("2024-03","CUSTOM_DAY_RANGE",26,25),{startDate:"2024-02-26",endDate:"2024-03-25"});});
test("payroll xlsx output is a zip archive",async ()=>{for(const b of [await buildFinancePayrollXlsx("2024-01",{}),await buildOriginalStructureXlsx({sheets:[{name:"工资",rows:[]}]})])assert.equal(b.readUInt32LE(0),0x04034b50);});
test("seniority rule parsing and 12-month bump detection", () => {
  assert.deepEqual(parseSeniorityRule("工龄补贴（60元/月，5年封顶）"), { stepYuan: 60, capYuan: 300 });
  assert.deepEqual(parseSeniorityRule("工龄（满1年50元/月、200元封顶）"), { stepYuan: 50, capYuan: 200 });
  const months = ["2025-11","2025-12","2026-01","2026-02","2026-03","2026-04","2026-05","2026-06","2026-07","2026-08","2026-09","2026-10"];
  const hist = [
    { periodMonth: "2025-10", employeeName: "褚春燕", amount: 120 },
    ...months.map(m => ({ periodMonth: m, employeeName: "褚春燕", amount: 180 })),
    ...months.map(m => ({ periodMonth: m, employeeName: "封顶员", amount: 300 })),
  ];
  const hints = computeSeniorityHints("工龄补贴（60元/月，5年封顶）", "2026-11", ["褚春燕", "封顶员"], hist);
  assert.equal(hints[0]?.monthsAtCurrent, 12);
  assert.equal(hints[0]?.suggestedAmount, 240);
  assert.equal(hints[1]?.suggestedAmount, null);
});

test("monthly transfers sum signed entries once per employee before rounding and capping", () => {
  const rows = [446221, 121, -79].map((net_pay_minor,i)=>({
    employee_id:'a', employee_name_snapshot:'甲', store_name_snapshot:i===2?'乙店':'甲店', net_pay_minor
  }));
  const staff = [{ id:'a', name:'甲', default_pay_account:'PUBLIC_6385' as const, bank_account_no:'123456', bank_name:'测试银行', note:'卡 123 456' }];
  const out = computePaymentSplits([...rows,{...rows[0]!,employee_id:'b'}],staff,{},[{employeeId:'a',bankRemark:' '}]);
  assert.equal(out.length,2);
  const first = out[0]!;
  assert.equal(first.storeNamesSummary,'甲店 / 乙店');
  assert.equal(first.payableMinor,446300);
  assert.equal(first.public6385Minor,446200);
  assert.equal(first.private4203Minor,100);
  assert.equal(first.bankRemark,'卡 123 456 测试银行');
  assert.equal(out[1]?.payableMinor,446200);
  assert.equal(computePaymentSplits(rows,[{...staff[0]!,note:'本人'}])[0]?.bankRemark,'本人 123456 测试银行');
  assert.equal(computePaymentSplits(rows,staff,{},[{employeeId:'a',bankRemark:'手工'}])[0]?.bankRemark,'手工');
});

test('whole yuan splits respect fractional caps and do not leave cents on overflow',()=>{
  const staff=[{id:'e',defaultPayAccount:'PUBLIC_6385' as const,overflowPayAccount:'PRIVATE_8547' as const}];
  const rows=[{employeeId:'e',payableMinor:50063}];
  const capped=computePaymentSplits(rows,staff,{publicCapMinor:40099})[0]!;
  assert.deepEqual([capped.payableMinor,capped.public6385Minor,capped.private8547Minor],[50100,40000,10100]);
  const manual=computePaymentSplits(rows,staff,{},[{employeeId:'e',public6385Minor:40063}])[0]!;
  assert.deepEqual([manual.public6385Minor,manual.private8547Minor],[40100,10000]);
});

test("marking a payroll sheet verified auto-resolves open questions for that sheet/month", async () => {
  const actor = { accountId: "00000000-0000-0000-0000-000000000001", actorId: "admin", hallId: null, role: "ADMIN", roles: ["ADMIN"] } as unknown as ActorContext;
  const runCase = async (run: (store: PostgresPayrollStore) => Promise<unknown>) => {
    const calls: Array<{ sql: string; params: readonly unknown[] }> = [];
    const client = {
      async query(sql: string, params: readonly unknown[] = []) {
        calls.push({ sql, params });
        if (sql.includes("FROM naijue_erp.user_account")) {
          return { rows: [{ account_id: actor.accountId, login_enabled: true, employment_status: "在职", role: "ADMIN", roles: ["ADMIN"] }] };
        }
        if (sql.includes("FROM naijue_erp.payroll_employee WHERE id=")) {
          return { rows: [{ id: "00000000-0000-0000-0000-000000000022", name: "测试仓管", kind: "WAREHOUSE_FULLTIME" }] };
        }
        if (sql.includes("FROM naijue_erp.payroll_sheet WHERE entity_type=")) {
          return { rows: [{ id: "00000000-0000-0000-0000-000000000011", version: 2, verified_months: [] }] };
        }
        if (sql.includes("FROM naijue_erp.payroll_store_profile WHERE id =")) {
          return { rows: [{ name: "金华之心AMJ" }] };
        }
        return { rows: [] };
      },
      release() {},
    };
    const store = new PostgresPayrollStore({ async connect() { return client; } } as never);
    await run(store);
    return calls.filter(c => c.sql.includes("UPDATE naijue_erp.payroll_cell_question") && c.sql.includes("status='RESOLVED'"));
  };

  const mallVerified = await runCase(s => s.saveMallSheet(actor, "00000000-0000-0000-0000-000000000010", "2026-11", {
    version: 2, workbookJson: {}, entries: [], isVerified: true, verifiedMonth: "2026-11",
  }));
  assert.equal(mallVerified.length, 1);
  assert.deepEqual(mallVerified[0]?.params, ["00000000-0000-0000-0000-000000000011", actor.accountId, null]);

  const mallUnverified = await runCase(s => s.saveMallSheet(actor, "00000000-0000-0000-0000-000000000010", "2026-11", {
    version: 2, workbookJson: {}, entries: [], isVerified: false, verifiedMonth: "2026-11",
  }));
  assert.equal(mallUnverified.length, 0);

  const whAnnualVerified = await runCase(s => s.saveWarehouseSheet(actor, "00000000-0000-0000-0000-000000000022", {
    mode: "annual", year: "2026", version: 2, workbookJson: {}, entries: [], isVerified: true, verifiedMonth: "2026-11",
  }));
  assert.equal(whAnnualVerified.length, 1);
  assert.match(whAnnualVerified[0]!.sql, /\$3::text IS NULL OR period_month IS NULL OR period_month=\$3/);
  assert.deepEqual(whAnnualVerified[0]?.params, ["00000000-0000-0000-0000-000000000011", actor.accountId, "2026-11"]);
});

test("personal public caps override the global cap including zero and fall back on null", () => {
  const split = (payableMinor: number, customPublicCapMinor: number | null) => computePaymentSplits(
    [{ employeeId: "e", payableMinor }], [{ id: "e", defaultPayAccount: "PUBLIC_5733", customPublicCapMinor }],
    { publicCapMinor: 446200 },
  )[0]!;
  for (const [amount, cap, expected] of [[800000,800000,800000],[900000,800000,800000],[900000,null,446200],[900000,0,0]] as const) {
    const row = split(amount, cap);
    assert.deepEqual([row.public5733Minor, row.private4203Minor], [expected, amount - expected]);
  }
  const row = computePaymentSplits([{ employeeId: "e", payableMinor: 900000 }],
    [{ id: "e", default_pay_account: "PUBLIC_6385", custom_public_cap_minor: 800099 }])[0]!;
  assert.equal(row.public6385Minor, 800000);
});

test("paid flags are normalized independently of manual overrides", () => {
  const row = computePaymentSplits([{ employeeId: "e", payableMinor: 500000 }],
    [{ id: "e", defaultPayAccount: "PUBLIC_6385" }], {},
    [{ employeeId: "e", paidAccounts: ["PRIVATE_4203", "bad", "PRIVATE_4203"] }])[0]!;
  assert.deepEqual(row.paidAccounts, ["PRIVATE_4203"]);
  assert.equal(row.isManualOverride, false);
  assert.deepEqual([row.public6385Minor, row.private4203Minor], [446200, 53800]);
});

test("paid toggles merge and remove accounts without updating manual split fields", async () => {
  const actor = { accountId: "00000000-0000-0000-0000-000000000001" } as ActorContext;
  const employeeId = "00000000-0000-0000-0000-000000000002";
  let paid: unknown[] = ["PUBLIC_5733", "invalid", 1];
  const client = {
    async query(sql: string, params: readonly unknown[] = []) {
      if (sql.includes("FROM naijue_erp.user_account")) return { rows: [
        { account_id: actor.accountId, login_enabled: true, employment_status: "在职", role: "ADMIN", roles: ["ADMIN"] },
      ] };
      if (sql.includes("FROM naijue_erp.payroll_employee")) return { rows: [{ name: "测试" }] };
      if (sql.includes("SELECT paid_accounts")) return { rows: [{ paid_accounts: paid }] };
      if (sql.includes("INSERT INTO naijue_erp.payroll_payment_split")) {
        const update = sql.split(/DO UPDATE SET/i)[1]!;
        assert.match(update, /paid_accounts = EXCLUDED.paid_accounts/);
        assert.doesNotMatch(update, /is_manual_override|_minor|bank_remark/i);
        paid = JSON.parse(String(params[4]));
      }
      return { rows: [] };
    },
    release() {},
  };
  const store = new PostgresPayrollStore({ async connect() { return client; } } as never);
  const toggle = (input: Record<string, unknown>) => store.togglePaymentPaid(actor, "2026-11", { employeeId, ...input });
  const added = await toggle({ accounts: ["PRIVATE_4861", "PRIVATE_4861", "PRIVATE_6877", "bad"], paid: true });
  assert.deepEqual(paid, ["PUBLIC_5733", "PRIVATE_4861", "PRIVATE_6877"]);
  assert.deepEqual(added, { ok: true, employeeId, paidAccounts: paid });
  await toggle({ account: "PRIVATE_4861", paid: false });
  assert.deepEqual(paid, ["PUBLIC_5733", "PRIVATE_6877"]);
  await assert.rejects(toggle({ accounts: ["bad"] }), { code: "INVALID_INPUT" });
  await assert.rejects(toggle({ employeeId: "bad", account: "PRIVATE_4861" }), { code: "INVALID_INPUT" });
});

function mallSyncFixture() {
  const actor = { accountId: "00000000-0000-0000-0000-000000000001" } as ActorContext;
  const sqls: string[] = [];
  const inserted: unknown[][] = [];
  let synced = false;
  const client = {
    async query(raw: string, params: readonly unknown[] = []) {
      const sql = raw.replace(/\s+/g, " ").trim();
      sqls.push(sql);
      if (sql.includes("payroll:identity")) {
        return { rows: [{ account_id: actor.accountId, login_enabled: true, employment_status: "在职", role: "ADMIN", roles: ["ADMIN"] }] };
      }
      if (sql.includes("FROM naijue_erp.payroll_sheet WHERE entity_type=")) {
        return { rows: [{ id: "sheet", version: 1, verified_months: [] }] };
      }
      if (sql.startsWith("WITH canonical_active")) synced = true;
      if (sql.startsWith("SELECT id,name FROM naijue_erp.payroll_employee")) {
        assert.deepEqual(params, [true]);
        const rows = [{ id: "existing", name: "甲" }];
        if (synced) rows.push({ id: "new", name: "乙" });
        return { rows };
      }
      if (sql.startsWith("INSERT INTO naijue_erp.payroll_entry")) inserted.push(params.slice(4, 6));
      return { rows: [] };
    },
    release() {},
  };
  const store = new PostgresPayrollStore({ async connect() { return client; } } as never);
  return { actor, store, sqls, inserted };
}

test("listEmployees immediately syncs mall salespeople while preserving finance settings and linked entries", async () => {
  const { actor, store, sqls } = mallSyncFixture();
  await store.listEmployees(actor, {});
  await store.listEmployees(actor, {});
  const lists = sqls.flatMap((sql, i) => sql.startsWith("SELECT e.*, p.name") ? [i] : []);
  assert.equal(lists.length, 2);
  for (const i of lists) {
    const [halls, active, left, link] = sqls.slice(i - 4, i) as [string, string, string, string];
    assert.match(halls, /^INSERT INTO naijue_erp.payroll_store_profile/);
    assert.match(active, /SELECT DISTINCT ON \(btrim\(s.name\)\)/);
    assert.match(active, /s.employment_status = '在职' AND btrim\(s.name\) <> '' AND btrim\(s.name\) <> '姓名'/);
    assert.ok(active.includes("ORDER BY btrim(s.name), CASE WHEN psp.status = 'OPEN' THEN 0 ELSE 1 END, s.version DESC, s.id DESC"));
    assert.ok(active.includes("'MALL', 'ACTIVE', 'PRIVATE_4203', 'PRIVATE_4203'"));
    const update = active.split("ON CONFLICT (name, kind) DO UPDATE SET ")[1]!;
    assert.match(update, /phone = CASE WHEN btrim\(COALESCE\(pe.phone, ''\)\) = '' AND EXCLUDED.phone <> '' THEN EXCLUDED.phone ELSE pe.phone END/);
    assert.match(update, /WHERE .* IS DISTINCT FROM /);
    assert.doesNotMatch(update + left, /default_|overflow_pay_account|custom_public_cap_minor|bank_account_no|bank_name|id_card|is_retired|note/);
    assert.match(left, /^UPDATE naijue_erp.payroll_employee pe SET employment_status = 'LEFT', updated_at = now\(\) WHERE pe.kind = 'MALL' AND pe.employment_status = 'ACTIVE' AND EXISTS/);
    const [history, current] = left.split("AND NOT EXISTS");
    assert.ok(history && current);
    assert.ok(current.includes("s.employment_status = '在职'"));
    for (const clause of [history, current]) {
      assert.ok(clause.includes("(s.id = pe.staff_id OR btrim(s.name) = btrim(pe.name))"));
    }
    for (const clause of [active, history, current]) {
      assert.ok(clause.includes("JOIN naijue_erp.payroll_store_profile psp ON psp.hall_id = s.hall_id"));
      assert.ok(clause.includes("(s.role = 'SALESPERSON' OR 'SALESPERSON' = ANY(s.roles))"));
    }
    assert.match(link, /^UPDATE naijue_erp.payroll_entry en SET employee_id = pe.id/);
    assert.ok(link.includes("WHERE en.employee_id IS NULL AND en.store_id IS NOT NULL AND pe.kind = 'MALL' AND btrim(pe.name) = btrim(en.employee_name_snapshot)"));
  }
});

test("saveMallSheet refreshes missing names once before inserting entries and skips sync for known or blank names", async () => {
  for (const missing of [true, false]) {
    const { actor, store, sqls, inserted } = mallSyncFixture();
    const entries = [{ employeeNameSnapshot: " 甲 " }, { employeeNameSnapshot: " " }];
    if (missing) entries.push({ employeeNameSnapshot: " 乙 " }, { employeeNameSnapshot: "丙" });
    await store.saveMallSheet(actor, "00000000-0000-0000-0000-000000000010", "2026-11", { version: 1, workbookJson: {}, entries });
    const steps = sqls.flatMap(sql => {
      if (sql.startsWith("SELECT id,name FROM naijue_erp.payroll_employee")) return ["read"];
      if (sql.startsWith("INSERT INTO naijue_erp.payroll_store_profile")) return ["halls"];
      if (sql.startsWith("WITH canonical_active")) return ["staff"];
      if (sql.startsWith("INSERT INTO naijue_erp.payroll_entry")) return ["write"];
      return [];
    });
    assert.deepEqual(steps, missing ? ["read", "halls", "staff", "read", "write", "write", "write"] : ["read", "write"]);
    assert.deepEqual(inserted, missing ? [["existing", "甲"], ["new", "乙"], [null, "丙"]] : [["existing", "甲"]]);
  }
});

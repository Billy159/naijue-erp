import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import {
  beijingClock,
  buildWecomMarkdownMessage,
  findDueScheduledPeriods,
  maskWecomWebhookUrl,
  resolvePerformancePeriod,
  validatePushDayMode,
  validatePushTime,
  validateWecomWebhookUrl,
  type SalesPerformanceReport,
} from "../packages/application/src/sales-performance-ports.ts";

test("resolvePerformancePeriod resolves DAY, WEEK (Mon-Sun), and MONTH accurately", () => {
  const day = resolvePerformancePeriod("DAY", "2026-12-08");
  assert.equal(day.dateFrom, "2026-12-08");
  assert.equal(day.dateTo, "2026-12-08");
  assert.equal(day.periodKey, "2026-12-08");

  // 2026-12-08 is Tuesday -> Monday 2026-12-07 to Sunday 2026-12-13
  const weekTue = resolvePerformancePeriod("WEEK", "2026-12-08");
  assert.equal(weekTue.dateFrom, "2026-12-07");
  assert.equal(weekTue.dateTo, "2026-12-13");
  assert.equal(weekTue.periodKey, "2026-12-07..2026-12-13");

  // Sunday 2026-12-13 belongs to the same Mon-Sun week
  const weekSun = resolvePerformancePeriod("WEEK", "2026-12-13");
  assert.equal(weekSun.dateFrom, "2026-12-07");
  assert.equal(weekSun.dateTo, "2026-12-13");

  // Leap year Feb 2024
  const monthLeap = resolvePerformancePeriod("MONTH", "2024-02");
  assert.equal(monthLeap.dateFrom, "2024-02-01");
  assert.equal(monthLeap.dateTo, "2024-02-29");
  assert.equal(monthLeap.periodKey, "2024-02");
});

test("beijingClock identifies Sunday and last day of month in UTC+8", () => {
  // 2026-12-31 22:05 Beijing = 2026-12-31T14:05:00Z
  const clock = beijingClock(new Date("2026-12-31T14:05:00.000Z"));
  assert.equal(clock.dateIso, "2026-12-31");
  assert.equal(clock.hhmm, "22:05");
  assert.equal(clock.isLastDayOfMonth, true);
  assert.equal(clock.minutesSinceMidnight, 22 * 60 + 5);

  // 2026-12-13 22:00 Beijing is Sunday
  const sunClock = beijingClock(new Date("2026-12-13T14:00:00.000Z"));
  assert.equal(sunClock.dayOfWeek, 0);
  assert.equal(sunClock.isLastDayOfMonth, false);
});

test("PREVIOUS_DAY preserves the daily, Monday, and first-of-month schedule", () => {
  // T+1 noon daily schedule: 2026-12-17 12:05 Beijing -> reports yesterday 2026-12-16
  const thuNoon = new Date("2026-12-17T04:05:00.000Z"); // 2026-12-17 12:05 Beijing (Thursday)
  const dailyOnly = findDueScheduledPeriods(thuNoon, "12:00", {
    pushDayMode: "PREVIOUS_DAY",
    dailyEnabled: true,
    weeklyEnabled: true,
    monthlyEnabled: true,
  }, 120);
  assert.equal(dailyOnly.length, 1);
  assert.equal(dailyOnly[0]?.mode, "DAY");
  assert.equal(dailyOnly[0]?.periodKey, "2026-12-16");

  // Monday 12:00 Beijing -> yesterday (Sunday) daily + last Mon..Sun weekly
  const monNoon = new Date("2026-12-14T04:00:00.000Z"); // 2026-12-14 12:00 Beijing (Monday)
  const monDue = findDueScheduledPeriods(monNoon, "12:00", {
    pushDayMode: "PREVIOUS_DAY",
    dailyEnabled: true,
    weeklyEnabled: true,
    monthlyEnabled: true,
  }, 120);
  assert.equal(monDue.length, 2);
  assert.equal(monDue[0]?.mode, "DAY");
  assert.equal(monDue[0]?.periodKey, "2026-12-13");
  assert.equal(monDue[1]?.mode, "WEEK");
  assert.equal(monDue[1]?.dateFrom, "2026-12-07");
  assert.equal(monDue[1]?.dateTo, "2026-12-13");

  // 1st of month 12:00 Beijing (cross-year 2027-01-01) -> Dec 31 daily + full Dec monthly
  const jan1Noon = new Date("2027-01-01T04:05:00.000Z"); // 2027-01-01 12:05 Beijing (Friday)
  const jan1Due = findDueScheduledPeriods(jan1Noon, "12:00", {
    pushDayMode: "PREVIOUS_DAY",
    dailyEnabled: true,
    weeklyEnabled: true,
    monthlyEnabled: true,
  }, 120);
  assert.equal(jan1Due.length, 2);
  assert.equal(jan1Due[0]?.mode, "DAY");
  assert.equal(jan1Due[0]?.periodKey, "2026-12-31");
  assert.equal(jan1Due[1]?.mode, "MONTH");
  assert.equal(jan1Due[1]?.periodKey, "2026-12");

  // Leap year March 1st 12:00 -> Feb 29 daily + full 2024-02 monthly
  const mar1Leap = new Date("2024-03-01T04:00:00.000Z");
  const leapDue = findDueScheduledPeriods(mar1Leap, "12:00", {
    pushDayMode: "PREVIOUS_DAY",
    dailyEnabled: true,
    weeklyEnabled: false,
    monthlyEnabled: true,
  }, 120);
  assert.equal(leapDue[0]?.periodKey, "2024-02-29");
  assert.equal(leapDue[1]?.periodKey, "2024-02");

  // Cross-midnight catch-up: pushTime=23:30 on 2027-01-01, restart at 2027-01-02 00:10 Beijing (40 min late) -> still reports T-1 (2026-12-31 & 2026-12)
  const crossMidnightNow = new Date("2027-01-01T16:10:00.000Z"); // 2027-01-02 00:10 Beijing
  const due = findDueScheduledPeriods(crossMidnightNow, "23:30", {
    pushDayMode: "PREVIOUS_DAY",
    dailyEnabled: true,
    weeklyEnabled: false,
    monthlyEnabled: true,
  }, 120);
  assert.equal(due.length, 2);
  assert.equal(due[0]?.mode, "DAY");
  assert.equal(due[0]?.periodKey, "2026-12-31");
  assert.equal(due[1]?.mode, "MONTH");
  assert.equal(due[1]?.periodKey, "2026-12");
});

test("SAME_DAY sends today's daily report, with weekly on Sunday and monthly at month end", () => {
  const flags = { dailyEnabled: true, weeklyEnabled: true, monthlyEnabled: true, pushDayMode: "SAME_DAY" } as const;
  const dueOn = (date: string) => findDueScheduledPeriods(new Date(`${date}T22:00:00+08:00`), "22:00", flags);
  assert.deepEqual(dueOn("2026-12-14").map(p => p.periodKey), ["2026-12-14"]);
  assert.deepEqual(dueOn("2026-12-13").map(p => p.periodKey), ["2026-12-13", "2026-12-07..2026-12-13"]);

  for (const [month, lastDay] of [["2026-02", "28"], ["2024-02", "29"], ["2026-04", "30"], ["2026-12", "31"]]) {
    const date = `${month}-${lastDay}`;
    assert.equal(dueOn(`${month}-${Number(lastDay) - 1}`).some(p => p.mode === "MONTH"), false);
    const periods = dueOn(date);
    assert.equal(periods[0]?.periodKey, date);
    const monthly = periods.find(p => p.mode === "MONTH");
    assert.equal(monthly?.dateFrom, `${month}-01`);
    assert.equal(monthly?.dateTo, date);
  }

  const now = new Date("2026-12-14T22:00:00+08:00");
  assert.deepEqual(findDueScheduledPeriods(now, "22:00", { ...flags, pushDayMode: undefined }), dueOn("2026-12-14"));
  assert.deepEqual(findDueScheduledPeriods(now, "22:00", { ...flags, dailyEnabled: false }), []);
});

test("SAME_DAY catch-up uses the scheduled Beijing date through minute 120", () => {
  const flags = { dailyEnabled: true, weeklyEnabled: true, monthlyEnabled: true, pushDayMode: "SAME_DAY" } as const;
  const dueAt = (time: string) => findDueScheduledPeriods(new Date(time), "23:30", flags).map(p => p.periodKey);
  assert.deepEqual(dueAt("2026-05-31T23:29:59+08:00"), []);
  assert.deepEqual(dueAt("2026-06-01T01:30:00+08:00"), ["2026-05-31", "2026-05-25..2026-05-31", "2026-05"]);
  assert.deepEqual(dueAt("2026-06-01T01:30:01+08:00"), []);
});

test("validatePushDayMode defaults empty values and rejects unknown modes", () => {
  for (const value of [undefined, null, "", "SAME_DAY"]) assert.equal(validatePushDayMode(value), "SAME_DAY");
  assert.equal(validatePushDayMode("PREVIOUS_DAY"), "PREVIOUS_DAY");
  for (const value of ["previous_day", " ", 1, false, {}]) {
    assert.throws(() => validatePushDayMode(value), {
      code: "INVALID_PERFORMANCE_INPUT",
      message: "推送数据口径必须为当天数据或昨天数据",
    });
  }
});

test("WeCom webhook validation rejects non-WeCom URLs and masks key", () => {
  const valid = validateWecomWebhookUrl("https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=abc12345-6789-abcd");
  assert.equal(valid, "https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=abc12345-6789-abcd");
  assert.equal(maskWecomWebhookUrl(valid), "https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=****abcd");

  assert.throws(() => validateWecomWebhookUrl("https://evil.example.com/webhook?key=1234567890"));
  assert.throws(() => validateWecomWebhookUrl("http://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=1234567890"));
  assert.throws(() => validatePushTime("25:00"));
  assert.equal(validatePushTime("22:00"), "22:00");
});

test("buildWecomMarkdownMessage includes all 6 metrics, deep link, and stays under 4096 bytes", () => {
  const report: SalesPerformanceReport = {
    period: resolvePerformancePeriod("DAY", "2026-12-08"),
    rows: [
      {
        hallKey: "h1",
        hallId: "h1",
        hallName: "一楼女装厅",
        enabled: true,
        salesAmount: "1000.00",
        salesQty: "5",
        returnQty: "1",
        returnAmount: "200.00",
        netSalesAmount: "800.00",
        netQty: "4",
      },
      {
        hallKey: "h2",
        hallId: "h2",
        hallName: "二楼特卖厅",
        enabled: true,
        salesAmount: "0.00",
        salesQty: "0",
        returnQty: "0",
        returnAmount: "0.00",
        netSalesAmount: "0.00",
        netQty: "0",
      },
    ],
    summary: {
      salesAmount: "1000.00",
      salesQty: "5",
      returnQty: "1",
      returnAmount: "200.00",
      netSalesAmount: "800.00",
      netQty: "4",
      hallCount: 2,
      zeroHallCount: 1,
    },
  };

  const md = buildWecomMarkdownMessage(report, {
    appOrigin: "https://1n5635n614.goho.co",
    cutoffNote: "定时推送 · 截至 22:00",
  });
  assert.match(md, /【每日业绩报告】2026-12-08/);
  assert.match(md, /一楼女装厅/);
  assert.match(md, /二楼特卖厅/);
  assert.match(md, /#sales-performance\?mode=day&date=2026-12-08/);
  assert.ok(Buffer.byteLength(md, "utf8") <= 4096);
});

test("PostgresSalesPerformanceStore honors multi-role staff (FINANCE+SALESPERSON can view, pure SALESPERSON blocked, ADMIN+FINANCE can save)", async () => {
  const { PostgresSalesPerformanceStore } = await import("../adapters/postgres/src/sales-performance-store.ts");
  const { entityId } = await import("../packages/domain/src/values.ts");
  const accountId = entityId("account", "11111111-1111-4111-8111-111111111111");
  const makePool = (row: { role: string; roles: string[] }, ready = true) => ({
    connect: async () => ({
      query: async (sql: string) => {
        if (sql.includes("sales_performance:identity")) {
          return { rows: [{ account_id: accountId, login_enabled: true, role: row.role, roles: row.roles, employment_status: "在职", hall_id: null, hall_enabled: null }] };
        }
        if (sql.includes("sales_performance:ready")) {
          return { rows: [{ ready, snapshot_at: new Date("2026-12-08T14:00:00.000Z") }] };
        }
        return { rows: [] };
      },
      release: () => {},
    }),
  });
  const finSalesStore = new PostgresSalesPerformanceStore(makePool({ role: "FINANCE", roles: ["FINANCE", "SALESPERSON"] }) as never);
  const report = await finSalesStore.queryReport({ accountId, hallId: null }, { mode: "DAY", date: "2026-12-08" });
  assert.equal(report.period.periodKey, "2026-12-08");

  const notReadyStore = new PostgresSalesPerformanceStore(makePool({ role: "ADMIN", roles: ["ADMIN"] }, false) as never);
  await assert.rejects(() => notReadyStore.queryReport({ accountId, hallId: null }, { mode: "DAY", date: "2026-12-08" }), { code: "PERFORMANCE_UNAVAILABLE" });

  const pureSalesStore = new PostgresSalesPerformanceStore(makePool({ role: "SALESPERSON", roles: ["SALESPERSON"] }) as never);
  await assert.rejects(() => pureSalesStore.queryReport({ accountId, hallId: null }, { mode: "DAY", date: "2026-12-08" }), { code: "FORBIDDEN" });

  await assert.rejects(() => finSalesStore.saveWecomSettings({ accountId, hallId: null }, { dailyEnabled: false, weeklyEnabled: false, monthlyEnabled: false, pushTime: "22:00" }), { code: "FORBIDDEN" });
  await assert.rejects(() => finSalesStore.queryWecomPreview({ accountId, hallId: null }, { mode: "DAY", date: "2026-12-08" }), { code: "FORBIDDEN" });

  assert.equal(finSalesStore.queryReport !== undefined, true);
  assert.equal(Boolean(report.poster), true);
  assert.equal(report.cutoffNote, "截至 22:00");

  // Ongoing week/month preview & queryReport must clamp zero-streak cutoff to snapshot Beijing date (using DB snapshotAt)
  // and must never issue concurrent queries on a single BoundedPgPool snapshot client (PG_QUERY_IN_PROGRESS guard).
  const streakParams: unknown[][] = [];
  const adminStore = new PostgresSalesPerformanceStore({
    connect: async () => {
      let inFlight = false;
      return {
        query: async (sql: string, params?: unknown[]) => {
          if (inFlight) throw new Error("PG_QUERY_IN_PROGRESS: snapshot client forbids concurrent queries; use sequential await");
          inFlight = true;
          try {
            await Promise.resolve();
            if (sql.includes("sales_performance:identity")) return { rows: [{ account_id: accountId, login_enabled: true, role: "ADMIN", roles: ["ADMIN"], employment_status: "在职", hall_id: null, hall_enabled: null }] };
            if (sql.includes("sales_performance:ready")) return { rows: [{ ready: true, snapshot_at: new Date("2026-12-15T14:00:00.000Z") }] };
            if (sql.includes("sales_performance:wecom_streak")) streakParams.push(params ?? []);
            return { rows: [] };
          } finally {
            inFlight = false;
          }
        },
        release: () => {},
      };
    },
  } as never, { now: () => new Date("2026-12-10T01:00:00.000Z") });
  await adminStore.queryWecomPreview({ accountId, hallId: null }, { mode: "MONTH", date: "2026-12" });
  const adminReport = await adminStore.queryReport({ accountId, hallId: null }, { mode: "MONTH", date: "2026-12" });
  assert.deepEqual(streakParams[0], ["2026-12-15"]);
  assert.deepEqual(streakParams[1], ["2026-12-15"]);
  assert.equal(adminReport.cutoffNote, "截至 22:00");
  assert.equal(adminReport.poster?.mode, "MONTH");

  // When posterRenderer is configured (production), pushManual sends ONLY 1 image message (no template_card)
  const sentPayloads: unknown[] = [];
  const imageOnlyStore = new PostgresSalesPerformanceStore({
    connect: async () => ({
      query: async (sql: string) => {
        if (sql.includes("sales_performance:identity")) return { rows: [{ account_id: accountId, login_enabled: true, role: "ADMIN", roles: ["ADMIN"], employment_status: "在职", hall_id: null, hall_enabled: null }] };
        if (sql.includes("sales_performance:ready") || sql.includes("standard_business_ready")) return { rows: [{ ready: true, snapshot_at: new Date("2026-12-17T04:00:00.000Z") }] };
        if (sql.includes("sales_performance_wecom_config")) return { rows: [{ webhook_url: "https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=test12345678", daily_enabled: true, weekly_enabled: true, monthly_enabled: true, push_time: "12:00", updated_at: new Date().toISOString() }] };
        if (sql.includes("sales_performance_wecom_log")) return { rows: [{ has_sending: false }], rowCount: 1 };
        return { rows: [] };
      },
      release: () => {},
    }),
  } as never, {
    now: () => new Date("2026-12-17T04:00:00.000Z"),
    posterRenderer: async () => Buffer.from("fake-png-bytes"),
    sender: async (_url, payload) => { sentPayloads.push(payload); return { ok: true, errorMessage: null }; },
  });
  const pushRes = await imageOnlyStore.pushManual({ accountId, hallId: null }, { mode: "DAY", date: "2026-12-16" });
  assert.equal(pushRes.status, "SENT");
  assert.equal(sentPayloads.length, 1);
  assert.ok(Array.isArray(sentPayloads[0]) && sentPayloads[0].length === 1);
  assert.equal((sentPayloads[0] as Array<{ msgtype: string }>)[0]?.msgtype, "image");
});

test("WeCom settings persist the day mode and scheduling rejects a stale mode", async () => {
  const { PostgresSalesPerformanceStore } = await import("../adapters/postgres/src/sales-performance-store.ts");
  const { entityId } = await import("../packages/domain/src/values.ts");
  const accountId = entityId("account", "11111111-1111-4111-8111-111111111111");
  const actor = { accountId, hallId: null };
  const webhookUrl = "https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=test12345678";
  const settings = { dailyEnabled: true, weeklyEnabled: false, monthlyEnabled: false, pushTime: "22:00" };
  const now = new Date("2026-12-17T14:00:00Z");
  let config: Record<string, unknown> | undefined;
  let claims = 0;
  let sends = 0;
  const store = new PostgresSalesPerformanceStore({
    connect: async () => {
      let inWriteTransaction = false;
      return {
        query: async (sql: string, params: unknown[] = []) => {
          if (sql.startsWith("BEGIN ISOLATION LEVEL READ COMMITTED")) inWriteTransaction = true;
          if (sql.includes("sales_performance:identity")) return { rows: [{ account_id: accountId, login_enabled: true, role: "ADMIN", employment_status: "在职", hall_id: null }] };
          if (sql.includes("standard_business_ready")) return { rows: [{ ready: true, snapshot_at: now }] };
          if (sql.startsWith("SELECT webhook_url")) {
            assert.match(sql, /push_day_mode/);
            if (sql.endsWith("FOR UPDATE")) assert.equal(inWriteTransaction, true);
            return { rows: config ? [config] : [] };
          }
          if (sql.includes("push_day_mode = EXCLUDED.push_day_mode")) {
            assert.equal(inWriteTransaction, true);
            const [webhook_url, daily_enabled, weekly_enabled, monthly_enabled, push_time, push_day_mode, savedBy] = params;
            assert.equal(savedBy, accountId);
            config = { webhook_url, daily_enabled, weekly_enabled, monthly_enabled, push_time, push_day_mode, updated_at: now };
          }
          if (sql.startsWith("INSERT INTO naijue_erp.sales_performance_wecom_log")) {
            assert.equal(inWriteTransaction, true);
            claims += 1;
            return { rows: [{ id: params[0] }] };
          }
          if (sql.startsWith("UPDATE naijue_erp.sales_performance_wecom_log")) return { rows: [], rowCount: 1 };
          return { rows: [] };
        },
        release: () => {},
      };
    },
  } as never, {
    now: () => now,
    posterRenderer: async () => Buffer.from("fake-png-bytes"),
    sender: async () => { sends += 1; return { ok: true, errorMessage: null }; },
  });

  assert.equal((await store.getWecomSettings(actor)).pushDayMode, "SAME_DAY");
  config = { push_day_mode: "unexpected", updated_at: now };
  assert.equal((await store.getRawConfigForScheduler()).pushDayMode, "SAME_DAY");
  assert.equal((await store.saveWecomSettings(actor, { ...settings, webhookUrl, pushDayMode: "PREVIOUS_DAY" })).pushDayMode, "PREVIOUS_DAY");
  assert.equal((await store.saveWecomSettings(actor, settings)).pushDayMode, "PREVIOUS_DAY");
  await assert.rejects(() => store.saveWecomSettings(actor, { ...settings, pushDayMode: "invalid" }), { code: "INVALID_PERFORMANCE_INPUT" });
  const schedulerConfig = await store.getRawConfigForScheduler();
  assert.equal(schedulerConfig.pushDayMode, "PREVIOUS_DAY");
  const [stalePeriod] = findDueScheduledPeriods(now, schedulerConfig.pushTime, { ...schedulerConfig, pushDayMode: schedulerConfig.pushDayMode });
  assert.ok(stalePeriod);

  assert.equal((await store.saveWecomSettings(actor, { ...settings, pushDayMode: null })).pushDayMode, "SAME_DAY");
  assert.equal(await store.runScheduledPushIfDue(stalePeriod, webhookUrl, schedulerConfig.pushTime, schedulerConfig.pushDayMode), false);
  assert.equal(claims, 0);
  assert.equal(sends, 0);

  const period = resolvePerformancePeriod("DAY", "2026-12-17");
  assert.equal(await store.runScheduledPushIfDue(period, webhookUrl, "22:00", "SAME_DAY"), true);
  assert.equal(claims, 1);
  assert.equal(sends, 1);
});

test("sales performance never filters to approved documents alone", () => {
  const source = readFileSync(new URL("../adapters/postgres/src/sales-performance-store.ts", import.meta.url), "utf8");
  assert.doesNotMatch(source, /\bstatus\s*=\s*'APPROVED'/i);
});

for (const usePerfSummary of [false, true]) {
  test(`sales performance includes drafts with correct hall bindings (summary=${usePerfSummary})`, async () => {
    const { PostgresSalesPerformanceStore } = await import("../adapters/postgres/src/sales-performance-store.ts");
    const { MvccDomainCache } = await import("../adapters/postgres/src/mvcc-domain-cache.ts");
    const { entityId } = await import("../packages/domain/src/values.ts");
    const accountId = entityId("account", "11111111-1111-4111-8111-111111111111");
    const actor = { accountId, hallId: null };
    const date = "2026-12-08";
    const calls: { sql: string; params: unknown[] }[] = [];
    const pool = {
      connect: async () => ({
        query: async (sql: string, params: unknown[] = []) => {
          if (sql.includes("sales_performance:identity")) return { rows: [{ account_id: accountId, login_enabled: true, role: "ADMIN", roles: ["ADMIN"], employment_status: "在职", hall_id: null }] };
          if (sql.includes("sales_performance:ready")) return { rows: [{ ready: true, snapshot_at: new Date("2026-12-08T14:00:00Z") }] };
          if (sql.includes("perf-v3:regclass")) return { rows: [{ has_touch: true, has_perf: usePerfSummary }] };
          if (sql.includes("perf-v3:mvcc-stamp")) return { rows: [{ ready: true, snap: "1:2:", stamp: "sales" }] };
          if (sql.includes("sales_performance:wecom_summary_check")) return { rows: [{ ready: usePerfSummary }] };
          if (/naijue_erp\.(sales_header|hall_daily_performance_summary)/.test(sql)) calls.push({ sql, params });
          return { rows: [] };
        },
        release: () => {},
      }),
    };
    const makeStore = () => new PostgresSalesPerformanceStore(pool as never, { mvccCache: new MvccDomainCache() });
    function checkScope(sql: string, canUseSummary: boolean) {
      assert.doesNotMatch(sql, /'VOID'/);
      if (usePerfSummary && canUseSummary) {
        assert.match(sql, /hall_daily_performance_summary[\s\S]*UNION ALL/);
        assert.match(sql, /status = 'DRAFT'/);
        assert.doesNotMatch(sql, /'APPROVED'/);
      } else {
        assert.doesNotMatch(sql, /hall_daily_performance_summary/);
        assert.match(sql, /status IN \('APPROVED', 'DRAFT'\)/);
      }
    }
    for (const method of ["queryReport", "queryWecomPreview"] as const) {
      calls.length = 0;
      await makeStore()[method](actor, { date });
      assert.equal(calls.length, 7);
      assert.equal(calls.filter(c => c.sql.includes("wecom_net_map")).length, 4);
      assert.equal(calls.filter(c => c.sql.includes("wecom_split")).length, 1);
      assert.equal(calls.filter(c => c.sql.includes("wecom_streak")).length, 1);
      for (const { sql, params } of calls) {
        checkScope(sql, !sql.includes("wecom_split"));
        assert.equal(params.length, sql.includes("wecom_streak") ? 1 : 2);
      }
    }
    for (const hallKey of ["UNASSIGNED", "22222222-2222-4222-8222-222222222222"]) {
      calls.length = 0;
      await makeStore().queryHallDetail(actor, { date, hallKey });
      assert.equal(calls.length, 4);
      for (const { sql, params } of calls) {
        const totals = sql.includes("per_doc");
        checkScope(sql, totals);
        const unassigned = hallKey === "UNASSIGNED";
        assert.match(sql, unassigned ? /h\.hall_id IS NULL/ : /h\.hall_id = \$3(?:::text)?::uuid/);
        if (usePerfSummary && totals) assert.match(sql, /hall_key = \$3/);
        const expected = unassigned && !(usePerfSummary && totals) ? [date, date] : [date, date, hallKey];
        assert.deepEqual(params, expected);
        assert.equal(Math.max(...Array.from(sql.matchAll(/\$(\d+)/g), m => Number(m[1]))), expected.length);
      }
    }
  });
}

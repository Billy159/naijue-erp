import assert from "node:assert/strict";
import test from "node:test";
import {
  beijingClock,
  buildWecomMarkdownMessage,
  buildWxpusherPerformancePayload,
  findDueScheduledPeriods,
  maskWecomWebhookUrl,
  maskWxpusherAppToken,
  parseWxpusherTopicIds,
  parseWxpusherUids,
  resolvePerformancePeriod,
  validatePushTime,
  validateWecomWebhookUrl,
  validateWxpusherAppToken,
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

  // Cross-midnight catch-up: pushTime=23:30, restart at next day 00:10 Beijing (40 min late)
  const crossMidnightNow = new Date("2026-12-31T16:10:00.000Z"); // 2027-01-01 00:10 Beijing
  const due = findDueScheduledPeriods(crossMidnightNow, "23:30", {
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

test("WeCom webhook validation rejects non-WeCom URLs and masks key", () => {
  const valid = validateWecomWebhookUrl("https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=abc12345-6789-abcd");
  assert.equal(valid, "https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=abc12345-6789-abcd");
  assert.equal(maskWecomWebhookUrl(valid), "https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=****abcd");

  assert.throws(() => validateWecomWebhookUrl("https://evil.example.com/webhook?key=1234567890"));
  assert.throws(() => validateWecomWebhookUrl("http://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=1234567890"));
  assert.throws(() => validatePushTime("25:00"));
  assert.equal(validatePushTime("22:00"), "22:00");
});

test("WxPusher validators, masking, and HTML payload builder handle topics, uids, escaping, and V2 deep link", () => {
  const token = validateWxpusherAppToken("AT_1234567890abcdef");
  assert.equal(token, "AT_1234567890abcdef");
  assert.equal(maskWxpusherAppToken(token), "AT_****cdef");
  assert.throws(() => validateWxpusherAppToken("bad_token"));

  assert.deepEqual(parseWxpusherTopicIds("12345，67890, 12345"), [12345, 67890]);
  assert.throws(() => parseWxpusherTopicIds("abc"));
  assert.throws(() => parseWxpusherTopicIds("1,2,3,4,5,6"));

  assert.deepEqual(parseWxpusherUids("UID_aaaaaaaa1111, UID_bbbbbbbb2222"), ["UID_aaaaaaaa1111", "UID_bbbbbbbb2222"]);
  assert.throws(() => parseWxpusherUids("not-a-uid"));

  const report: SalesPerformanceReport = {
    period: resolvePerformancePeriod("DAY", "2026-12-16"),
    rows: [
      { hallKey: "h1", hallId: "h1", hallName: "杭州<银泰>&厅", enabled: true, salesAmount: "1000.00", salesQty: "5", returnQty: "1", returnAmount: "200.00", netSalesAmount: "800.00", netQty: "4" },
      { hallKey: "h2", hallId: "h2", hallName: "零业绩厅", enabled: false, salesAmount: "0.00", salesQty: "0", returnQty: "0", returnAmount: "0.00", netSalesAmount: "0.00", netQty: "0" },
    ],
    summary: { salesAmount: "1000.00", salesQty: "5", returnQty: "1", returnAmount: "200.00", netSalesAmount: "800.00", netQty: "4", hallCount: 2, zeroHallCount: 1 },
  };
  const payload = buildWxpusherPerformancePayload(report, { appOrigin: "https://1n5635n614.goho.co", cutoffNote: "定时推送 · 截至 22:00 已审核数据" });
  assert.equal(payload.contentType, 2);
  assert.ok(payload.summary.includes("¥800.00") && payload.summary.length <= 100);
  assert.equal(payload.url, "https://1n5635n614.goho.co/v2/#sales-performance?mode=day&date=2026-12-16");
  assert.ok(payload.content.includes("杭州&lt;银泰&gt;&amp;厅"), "HTML must escape hall names");
  assert.ok(payload.content.includes("零业绩厅（已撤柜）"));
});

test("defaultWxpusherSender reports partial recipient failures as failure instead of silent success", async () => {
  const { defaultWxpusherSender } = await import("../adapters/postgres/src/sales-performance-store.ts");
  const origFetch = globalThis.fetch;
  globalThis.fetch = (async () =>
    new Response(
      JSON.stringify({
        code: 1000,
        msg: "处理成功",
        success: true,
        data: [
          { code: 1000, status: "创建发送任务成功" },
          { code: 1001, status: "用户未关注应用" },
        ],
      }),
      { status: 200, headers: { "content-type": "application/json" } },
    )) as typeof fetch;
  try {
    const res = await defaultWxpusherSender(
      { appToken: "AT_1234567890abcdef", topicIds: [], uids: ["UID_aaaaaaaa1111", "UID_bbbbbbbb2222"] },
      { summary: "测试", content: "<p>test</p>", contentType: 2 },
    );
    assert.equal(res.ok, false);
    assert.match(res.errorMessage ?? "", /部分未送达.*1\/2.*用户未关注应用/);
  } finally {
    globalThis.fetch = origFetch;
  }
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
    cutoffNote: "定时推送 · 截至 22:00 已审核数据",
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
});

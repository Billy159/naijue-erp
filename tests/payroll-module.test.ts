import test from "node:test";
import assert from "node:assert/strict";
import { computePaymentSplits, computeFinanceExportRows, computeSeniorityHints, computeYoyAnomaly, parseSeniorityRule, resolveSettlementDateRange } from "../packages/domain/src/payroll.ts";
import { buildFinancePayrollXlsx, buildOriginalStructureXlsx } from "../apps/api/src/payroll-xlsx.ts";
test("payroll aggregates across stores and caps public payment without negative remainder",()=>{const out=computePaymentSplits([{employeeId:"e",payableMinor:100000},{employeeId:"e",payableMinor:500000}],[{id:"e",name:"A",defaultPayAccount:"PUBLIC_6385"}]);assert.equal(out[0]?.payableMinor,600000);assert.equal(out[0]?.public6385Minor,446200);assert.equal(out[0]?.private4203Minor,153800);});
test("manual split and retired public-card employee finance inclusion",()=>{const s=computePaymentSplits([{employeeId:"e",payableMinor:500000}],[{id:"e",name:"Retired",defaultPayAccount:"PUBLIC_6385",isRetired:true} ],{},[{employeeId:"e",public6385Minor:400000}]);assert.equal(s[0]?.private4203Minor,100000);const r=computeFinanceExportRows(s,[{id:"e",name:"Retired",isRetired:true,defaultPensionMinor:999}]);assert.equal(r.length,1);assert.equal(r[0]?.pensionMinor,0);});
test("yoy threshold and custom cross-month settlement",()=>{assert.equal(computeYoyAnomaly(150000,100000).anomalous,true);assert.equal(computeYoyAnomaly(149999,100000).anomalous,false);assert.deepEqual(resolveSettlementDateRange("2024-03","CUSTOM_DAY_RANGE",26,25),{startDate:"2024-02-26",endDate:"2024-03-25"});});
test("payroll xlsx output is a zip archive",()=>{for(const b of [buildFinancePayrollXlsx("2024-01",{}),buildOriginalStructureXlsx({sheets:[{name:"工资",rows:[]}]})])assert.equal(b.readUInt32LE(0),0x04034b50);});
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

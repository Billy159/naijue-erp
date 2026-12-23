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

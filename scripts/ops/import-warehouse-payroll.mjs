#!/usr/bin/env node
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { parseArgs } from 'node:util';
import { parseXlsx, excelSerialToYm, parseMonthFromTitle } from './payroll-xlsx.mjs';
import { WAREHOUSE_ACTIVE, WAREHOUSE_FIXED_NAMES as fixed, warehouseBook, fixedBook } from '../../packages/domain/src/warehouse-payroll.ts';

const { values: args } = parseArgs({ options: { file: { type:'string' }, 'dry-run': { type:'boolean' } } });
assert(args.file, '需要 --file 仓库工资.xlsx');
const sheets = parseXlsx(args.file), cutoff = '2026-10', plans = [], summary = new Map(), details = new Map(), clocks = new Map();
const requested = ['潘小红','沈玉华','赵燕','陆建娟','李秀珍','陈小兰'];
const person = n => n === '花花' ? '汪文花' : n;
const people = sheets.filter(s => !s.name.includes('计时') && (WAREHOUSE_ACTIVE.includes(person(s.name)) || requested.includes(s.name) || (s.state === 'hidden' && s.name !== '打印模板')));
const names = [...fixed,...people.map(s => person(s.name))];
const group = (map,key) => { if (!map.has(key)) map.set(key,[]); return map.get(key); };
const cells = row => Array.from({length:Math.max(...row.keys(),22)},(_,i) => row.get(i+1)?.val?.trim() ?? '');
const minor = v => { assert(v !== '' && Number.isFinite(+v),'无效工资金额'); return Math.round(Number(v)*100); };
const sum = a => a.reduce((n,v) => n+v,0);
const ym = (y,m) => y+'-'+String(m).padStart(2,'0');
// 汇总只有月号。以最后的 2026-10 小计为锚，从后向前跨年；同月重复整段只计一次。
let year = 2026, last = 10, check, repeated = 0;
const source = [...sheets.find(s => s.name === '汇总').rows].reverse();
for (const [i,row] of source) {
  const a = cells(row), [n,m,v] = a.slice(a[0] === '公司' ? 1 : 0);
  if (a[1] === '小计' && check === undefined) check = minor(a[3]);
  if (!names.includes(person(n)) || !(+m>=1 && +m<=12)) continue;
  if (+m > last) year--;
  last = +m;
  const period = ym(year,last), key = period+person(n), values = group(summary,key);
  if (values.some(x => x.amount === minor(v))) { repeated++; continue; }
  values.push({amount:minor(v),ref:i});
}
const months = [...new Set([...summary.keys()].map(k=>k.slice(0,7)))].sort();
const paid = (month,name) => summary.has(month+name) ? sum(summary.get(month+name).map(r=>r.amount)) : undefined;
for (const month of months) {
  const entries = fixed.flatMap((name,i) => paid(month,name) === undefined ? [] : [{name,month,net:paid(month,name),row:i+3}]);
  const book = fixedBook(new Map(entries.map(e=>[e.name,e.net/100])));
  plans.push({type:'WAREHOUSE_FIXED',period:month,book,entries});
}
const correctedDates = [], differences = [];
for (const sheet of people) {
  const name = person(sheet.name), monthly = new Map();
  let section;
  for (const [i,row] of sheet.rows) {
    const a = cells(row);
    if (a[0].includes('编制')) section = a[13].match(/20\d\d/)?.[0];
    if (person(a[0]) !== name) continue;
    let month = excelSerialToYm(a[1]) ?? excelSerialToYm(a[2]);
    if (!month && !Number(a[20])) continue;
    assert(month, sheet.name+'!B'+i);
    // 2022 年分区中，十一月紧接的十二月被复制成 2023-12，保留原始日期供核对。
    if (section === '2022' && month === '2023-12' && monthly.has('2022-11')) { month='2022-12'; correctedDates.push(sheet.name+'!B'+i); }
    if (month > cutoff || month < '2022-01') continue;
    const rows = group(monthly,month);
    if (!rows.some(r=>r.a[1]===a[1] && r.a[2]===a[2] && r.a[20]===a[20])) rows.push({i,a});
  }
  for (const m of months) if (paid(m,name)!==undefined) group(monthly,m);
  assert(monthly.size, '没有工资记录 '+name);
  for (const [month,rows] of [...monthly].sort()) {
    const original = sum(rows.map(r=>minor(r.a[20]))), net = paid(month,name) ?? original;
    if (net !== original) differences.push({month,name,original,net});
    const days = rows.filter(r=>r.a[3]!=='').map(r=>Number(r.a[3]));
    group(details,name+month.slice(0,4)).push({name,month,net,days:days.length?sum(days):null,rows});
  }
}
for (const entries of details.values()) {
  const {name,month} = entries[0], period = month.slice(0,4);
  const header = ['月份','出勤天数','月休','基本工资','无休补贴','假日/直播','伙食补贴','话费补贴','社保补贴','其他','福利小计','工时','时薪','加班金额','应付工资','应扣社保','应扣其他','应补其他','个人页金额','备注','源行','实付工资'];
  const grid = [['考勤','','','薪资及福利','','','','','','','','计时','','','应付工资','其他款项','','','原表','','','入账'],header];
  for (const e of entries) {
    e.row = grid.length+1;
    const values = Array.from({length:18},(_,j)=>e.rows.map(r=>r.a[j+3]).filter(v=>v!=='').map(Number));
    assert(values.flat().every(Number.isFinite), '工资列出现非数值 '+name+e.month);
    grid.push([e.month,...values.map((v,j)=>!v.length?'':j===11?v.at(-1):sum(v)),e.rows.map(r=>r.a[21]).join(' '),e.rows.map(r=>r.i).join(','),e.net/100]);
  }
  if (period === cutoff.slice(0,4) && WAREHOUSE_ACTIVE.includes(name)) {
    for (let m=Number(cutoff.slice(5))+1;m<=12;m++) {
      const r=grid.length+1;
      grid.push([ym(period,m),'','','','','','','','','',`=SUM(D${r}:J${r})`,'','',`=L${r}*M${r}`,`=K${r}+N${r}`,'','','','','','',
        `=IF(COUNT(D${r}:J${r},L${r}:M${r},P${r}:R${r}),ROUND(SUM(O${r}:R${r}),2),"")`]);
    }
  }
  grid.push(['合计',...Array(20).fill(''),`=SUM(V3:V${grid.length})`]);
  const book = warehouseBook(name+' 仓库年度工资',grid);
  book.sourceRows = entries.flatMap(e=>e.rows);
  plans.push({type:'WAREHOUSE_PERSON',period,name,book,entries});
}
for (const sheet of sheets.filter(s=>s.name.endsWith('计时'))) {
  const name = person(sheet.name.slice(0,-2));
  assert(names.includes(name),'未匹配计时人员 '+name);
  let grid;
  for (const [,row] of sheet.rows) {
    const a = cells(row), month = parseMonthFromTitle(a[0].replace(/年\s*元/,'年1'));
    if (month) grid = group(clocks,month+name);
    if (!grid) continue;
    // 保留同月多段以及备注、夜班和小计列。Excel 时间以日为单位。
    grid.push(a.map((v,j) => {
      if (!j) return v.replace(/^合计上班时间/,'每日合计工时');
      if (j<2 || v==='' || !Number.isFinite(+v) || a[0]==='上班时间') return v;
      if (/^(上班|下班)$/.test(a[1])) { const m=Math.round(+v*1440); return m ? Math.floor(m/60)+':'+String(m%60).padStart(2,'0') : ''; }
      return /小计|合计/.test(a[0]+a[1]) ? Math.round(+v*2400)/100 : v;
    }));
  }
}
for (const [key,grid] of clocks) plans.push({type:'WAREHOUSE_TIMESHEET',period:key.slice(0,7),name:key.slice(7),book:warehouseBook('仓库计时出勤表',grid),entries:[]});
const entries = plans.flatMap(p=>p.entries), october = entries.filter(e=>e.month===cutoff);
for (const {book,type,entries:items} of plans) {
  const grid = book.sheets.payroll.cellData, isFixed = type==='WAREHOUSE_FIXED';
  const col = Object.keys(grid[1]).find(j=>grid[1][j].v===(isFixed?'月薪':'实付工资'));
  for (const e of items) {
    const row = grid[e.row-1];
    assert.equal(row[0].v,isFixed?e.name:e.month);
    assert.equal(minor(row[col].v),e.net,'明细与工作表金额不符');
  }
}
assert.equal(new Set(entries.map(e=>e.name+e.month)).size,entries.length,'重复发薪');
assert.equal(october.length,12); assert.equal(sum(october.map(e=>e.net)),check,'10 月汇总不一致');
const counts = key => Object.fromEntries([...new Set(plans.map(p=>p[key]))].map(k=>[k,plans.filter(p=>p[key]===k).length]));
console.log(JSON.stringify({dryRun:!!args['dry-run'],sheets:counts('type'),fixedRange:[months[0],months.at(-1)],entries:entries.length,
  timesheets:Object.fromEntries(names.map(n=>[n,plans.filter(p=>p.name===n&&p.type==='WAREHOUSE_TIMESHEET').length]).filter(([,c])=>c)),
  missing:requested.filter(n=>!names.includes(n)),repeated,correctedDates,summaryDifferences:differences.length,
  october:{fixedMinor:sum(october.filter(e=>fixed.includes(e.name)).map(e=>e.net)),individualMinor:sum(october.filter(e=>!fixed.includes(e.name)).map(e=>e.net)),totalMinor:check}},null,2));

if (!args['dry-run']) {
  assert(process.env.DATABASE_URL,'需要 DATABASE_URL 或 --dry-run');
  const {default:pg} = await import('pg'), db = new pg.Client({connectionString:process.env.DATABASE_URL}), ids = new Map();
  const query = async (sql,params=[]) => (await db.query(sql,params)).rows;
  await db.connect();
  try {
    await query('BEGIN');
    await query('SET LOCAL search_path = naijue_erp, pg_catalog');
    await query('LOCK TABLE payroll_sheet, payroll_entry, payroll_employee IN SHARE ROW EXCLUSIVE MODE');
    for (const name of names) {
      const kind = ['朱爱芬','汪文花'].includes(name) || [...clocks.keys()].some(k=>k.slice(7)===name) ? 'WAREHOUSE_HOURLY':'WAREHOUSE_FULLTIME';
      const existing = await query("SELECT id FROM payroll_employee WHERE kind <> 'MALL' AND name=$1",[name]);
      assert(existing.length<=1,'同名仓库员工需核对 '+name);
      const id = existing[0]?.id ?? randomUUID();
      await query(`INSERT INTO payroll_employee(id,name,kind,employment_status) VALUES($1,$2,$3,$4)
        ON CONFLICT(id) DO UPDATE SET kind=excluded.kind,employment_status=excluded.employment_status`,
        [id,name,kind,fixed.includes(name)||WAREHOUSE_ACTIVE.includes(name)?'ACTIVE':'LEFT']);
      ids.set(name,id);
    }
    for (const {type,period,name,book,entries:items} of plans) {
      const emp = ids.get(name) ?? null;
      const [old] = await query(`SELECT id,is_legacy_imported,version,workbook_json=$4::jsonb AS same FROM payroll_sheet
        WHERE entity_type=$1 AND period_month=$2 AND employee_id IS NOT DISTINCT FROM $3::uuid`,[type,period,emp,book]);
      if (old?.same) continue;
      assert(!old || (old.is_legacy_imported && old.version===1),'已编辑，拒绝覆盖 '+period+book.name);
      const id = old?.id ?? randomUUID();
      await query(`INSERT INTO payroll_sheet(id,entity_type,period_month,employee_id,title,workbook_json,is_legacy_imported)
        VALUES($1,$2,$3,$4,$5,$6,true) ON CONFLICT(id) DO UPDATE SET workbook_json=excluded.workbook_json`,[id,type,period,emp,period+' '+book.name,book]);
      if (old && type!=='WAREHOUSE_TIMESHEET') await query('DELETE FROM payroll_entry WHERE sheet_id=$1',[id]);
      for (const e of items) await query(`INSERT INTO payroll_entry(id,sheet_id,employee_id,employee_name_snapshot,store_name_snapshot,period_month,net_pay_minor,work_days,row_order,row_ref)
        VALUES($1,$2,$3,$4,'仓库',$5,$6,$7,$8,$9)`,[randomUUID(),id,ids.get(e.name),e.name,e.month,e.net,e.days??null,e.row-3,'R'+e.row]);
    }
    const scope = [[...ids.values()],cutoff];
    // 仅退役已迁移的旧导入快照。人工改动、疑问、超出导入范围的记录一律回滚。
    const legacy = await query(`SELECT s.id, s.is_legacy_imported AND s.version=1 AND NOT EXISTS
      (SELECT FROM payroll_cell_question WHERE sheet_id=s.id) AND NOT EXISTS
      (SELECT FROM payroll_entry WHERE sheet_id=s.id AND period_month NOT BETWEEN '2022-01' AND $2) AS safe
      FROM payroll_sheet s WHERE employee_id=ANY($1::uuid[]) AND entity_type='WAREHOUSE_PERSON' AND period_month='ALL'`,scope);
    assert(legacy.every(r=>r.safe),'旧表包含未迁移内容，请先核对');
    await query('DELETE FROM payroll_sheet WHERE id=ANY($1::uuid[])',[legacy.map(r=>r.id)]);
    const actual = await query(`SELECT employee_id,period_month,net_pay_minor FROM payroll_entry WHERE employee_id=ANY($1::uuid[])
      AND store_id IS NULL AND period_month BETWEEN '2022-01' AND $2`,scope);
    assert.equal(actual.length,entries.length,'发薪行数不符');
    const index = new Map(actual.map(r=>[r.employee_id+r.period_month,Number(r.net_pay_minor)]));
    assert(entries.every(e=>index.get(ids.get(e.name)+e.month)===e.net),'逐人逐月回读不符');
    await query('COMMIT');
    console.log('已提交，逐人逐月核对通过',actual.length);
  } catch (e) { await db.query('ROLLBACK'); throw e; } finally { await db.end(); }
}

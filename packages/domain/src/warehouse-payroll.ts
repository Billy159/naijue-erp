export const WAREHOUSE_FIXED_NAMES = ['陈春祥','陈秀华','陈泽浩','郝柏翠','陈松桃','何美英','叶雪洁','朱黎明'];
export const WAREHOUSE_ACTIVE = ['陈建华','王桂莲','朱爱芬','汪文花'];
type Value = string | number;
export function warehouseBook(name: string, rows: Value[][]) {
  const cellData = Object.fromEntries(rows.map((row, i) => [i, Object.fromEntries(row.map((v, j) =>
    [j, typeof v === 'string' && v.startsWith('=') ? { f: v } : { v }]))]));
  const columnCount = Math.max(...rows.map(row => row.length));
  const mergeData = warehouseHeaderMerges(rows[0]!, /计时出勤表|考勤表|WAREHOUSE_TIMESHEET/.test(name), columnCount);
  return { name, sheetOrder: ['payroll'], sheets: { payroll: { id: 'payroll', name, rowCount: rows.length, columnCount, mergeData, cellData } } };
}
export function warehouseHeaderMerges(header: Value[], timesheet: boolean, width = 12) {
  const mergeData = [];
  if (timesheet) mergeData.push({ startRow: 0, endRow: 0, startColumn: 0, endColumn: width - 1 });
  else for (let i = 0; i < header.length; i++) {
    if (!String(header[i]).trim()) continue;
    const startColumn = i;
    while (header[i + 1] === '') i++;
    if (i > startColumn) mergeData.push({ startRow: 0, endRow: 0, startColumn, endColumn: i });
  }
  return mergeData;
}
export const adjustmentTotal = '=IF(COUNT(C3:C10)=0,"",SUM(C3:C10))';
export function fixedBook(amounts: Map<string, number>) {
  return warehouseBook('仓库固定薪资', [['姓名','月薪','补扣','实付工资'],['','','',''],
    ...WAREHOUSE_FIXED_NAMES.map((name,i) => [name, amounts.get(name) ?? '', '', amounts.has(name) ? `=SUM(B${i+3}:C${i+3})` : '']),
    ['合计','=SUM(B3:B10)',adjustmentTotal,'=SUM(D3:D10)']]);
}
export function timesheetBook(month: string) {
  const rows: Value[][] = [['1~11日 / 12~22日 / 23~31日 · 时间用十进制小时（8:30 填 8.5）'],['日期','上午进','上午出','下午进','下午出','工时']];
  const days = new Date(Date.UTC(Number(month.slice(0,4)), Number(month.slice(5)), 0)).getUTCDate();
  for (let day = 1; day <= days; day++) {
    const r = rows.length + 1;
    rows.push([`${day}日`,'','','','',`=ROUND(C${r}-B${r}+E${r}-D${r},2)`]);
    if (day % 11 === 0 || day === days) rows.push([`${day - (day-1)%11}~${day}日`,'','','','',`=SUM(F${r-(day-1)%11}:F${r})`]);
  }
  return warehouseBook(month + ' 计时出勤表', [...rows,['合计','','','','',`=SUM(F14,F26,F${rows.length})`]]);
}

export type WarehouseRates = { base?: number; noRest?: number; mealPerDay?: number; phone?: number; social?: number; hourly?: number };
// 历史行按完整正式工资列序传入，实付保留已核算金额。仅空白月份生成公式。
export function annualBook(year: string, hourly: boolean, history: Value[][] = [], through = 12, name = '仓库年度工资', rates?: WarehouseRates) {
  const overtime = !hourly && history.some(row => row.slice(11,14).some(v => Number(v)!==0));
  const rate = (label: string, n?: number, unit = '') => n ? `${label} ${n}${unit}` : label;
  const header = hourly ? ['','出勤天数','月休','工时',rate('时薪',rates?.hourly,'元/时'),'计时金额','应补/扣','']
    : ['','出勤天数','月休',rate('基本工资',rates?.base,'元'),rate('无休补贴',rates?.noRest,'元/月'),'假日/直播',rate('伙食补贴',rates?.mealPerDay,'元/天'),rate('话费补贴',rates?.phone,'元/月'),rate('社保补贴',rates?.social,'元/月'),'其他','福利小计',...(overtime?['工时',rate('时薪',rates?.hourly,'元/时'),'加班金额']:[]),'','应扣社保','应扣其他','应补其他','',''];
  const groups = hourly ? ['月份','考勤','','计时','','','调整','实付工资']
    : ['月份','考勤','','薪资及福利','','','','','','','',...(overtime?['加班','','']:[]),'应付工资','其他款项','','','实付工资','备注'];
  const grid: Value[][] = [groups,header];
  for (const row of history) {
    const adjustments = row.slice(15,18).filter(v=>v!=='');
    grid.push(hourly ? [...row.slice(0,3),...row.slice(11,14),adjustments.length ? adjustments.reduce<number>((n,v)=>n+Number(v),0) : '',row[18] ?? '']
      : overtime ? row : [...row.slice(0,11),...row.slice(14)]);
  }
  for (let m=Number(String(history.at(-1)?.[0] ?? '0000-00').slice(5))+1;m<=through;m++) {
    const r=grid.length+1, month=year+'-'+String(m).padStart(2,'0'), dim=new Date(Date.UTC(+year,m,0)).getUTCDate();
    const blank = (range:string,expr:string) => `=IF(COUNT(${range})=0,"",${expr})`;
    const amount = (a:string,b:string) => `=IF(COUNT(${a}${r}:${b}${r})=2,ROUND(${a}${r}*${b}${r},2),"")`;
    const net = (range:string) => blank(range,`ROUNDUP(SUM(${range}),0)`);
    const pr = (n?: number) => n ? `=IF(B${r}="","",IF(B${r}>=${dim}-C${r},${n},ROUND(${n}/(${dim}-C${r})*B${r},2)))` : '';
    const meal = rates?.mealPerDay ? `=IF(B${r}="","",ROUND(${rates.mealPerDay}*B${r},2))` : '';
    grid.push(hourly ? [month,'','','',rates?.hourly ?? '',amount('D','E'),'',net(`F${r}:G${r}`)]
      : [month,'','',pr(rates?.base),pr(rates?.noRest),'',meal,pr(rates?.phone),pr(rates?.social),'',blank(`D${r}:J${r}`,`SUM(D${r}:J${r})`),
        ...(overtime?['',rates?.hourly ?? '',amount('L','M')]:[]),
        blank(overtime?`K${r},N${r}`:`K${r}`,overtime?`SUM(K${r},N${r})`:`K${r}`),'','','',net(overtime?`O${r}:R${r}`:`L${r}:O${r}`),'']);
  }
  const total = header.map((_,i) => (hourly ? [3,5,6,7].includes(i) : i===header.length-2) ? String.fromCharCode(65+i) : '');
  grid.push(total.map((c,i)=>!i?'合计':c?`=SUM(${c}3:${c}${grid.length})`:''));
  return warehouseBook(name,grid);
}

export const TIMESHEET_OCR_PROMPT = '识别考勤表，只输出制表符分隔的文本，每日一行，日期只写日数，时间用24小时制 H:mm，未出勤留空保留制表符，备注照录。表头：日期\t上午上班\t上午下班\t下午上班\t下午下班\t备注';
export function parseTimesheetPaste(text: string, month: string, employeeName: string) {
  const warnings: Array<{ day: number; reason: string }> = [], days = new Map<number, Value[]>();
  const last = new Date(Date.UTC(+month.slice(0,4), +month.slice(5), 0)).getUTCDate();
  const rows: Value[][] = [[`多立方员工${month.replace('-', '年')}月份临时工计时出勤记录 ${employeeName}`]];
  let input: unknown[][] = [];
  if (text.trimStart().startsWith('[')) {
    try { input = JSON.parse(text).map((r: Record<string, unknown>) => ['day','amIn','amOut','pmIn','pmOut','note'].map(k => r?.[k])); }
    catch { /* JSON 尚未粘贴完整 */ }
  } else input = text.split(/\r?\n/).map(s => s.includes('\t') ? s.split('\t') : s.trimStart().startsWith('|')
    ? s.trim().slice(1).replace(/\|$/, '').split('|') : s.split(/,(?=(?:[^"]*"[^"]*")*[^"]*$)/));
  const round = (n: number) => Math.round(n * 100) / 100;
  for (const row of input) {
    const [date = '', a = '', b = '', c = '', d = '', note = ''] = row.map(v => String(v ?? '').trim().replace(/^"(.*)"$/, '$1'));
    const day = Number(date.replace(/日$/, ''));
    if (!Number.isInteger(day) || day < 1 || day > last || row.length < 2) continue;
    const reasons: string[] = days.has(day) ? ['日期重复，采用最后一行'] : [];
    function shift(label: string, start: string, end: string): [string,string,number] {
      const times = [start,end].map(s => {
        const m = /^(\d{1,2})[:.：]([0-5]\d)$/.exec(s);
        if (!m || +m[1]! > 23) return { value: s, minutes: NaN };
        const h = +m[1]! + (label === '下午' && +m[1]! > 0 && +m[1]! < 12 ? 12 : 0);
        return { value: h + ':' + m[2], minutes: h * 60 + Number(m[2]) };
      });
      const diff = times[1]!.minutes - times[0]!.minutes;
      if (start || end) {
        if (!start || !end) reasons.push(label + '缺少打卡');
        if (times.some(t => t.value && isNaN(t.minutes))) reasons.push(label + '时间无效');
        if (diff <= 0) reasons.push(label + '工时非正');
      }
      return [times[0]!.value, times[1]!.value, diff > 0 ? round(diff / 60) : 0];
    }
    const am = shift('上午',a,b), pm = shift('下午',c,d), hours = round(am[2]+pm[2]);
    if (hours > 12) reasons.push('超过12小时');
    if (note) reasons.push(note);
    if (reasons.length) warnings.push({ day, reason: reasons.join('，') });
    days.set(day, [day,...am,...pm,hours,note].map(v => String(v).startsWith('=') ? "'" + v : v));
  }
  let totalHours = 0;
  const cols = Array.from({length: 11}, (_,j) => String.fromCharCode(67 + j));
  for (let b = 0; b < 3; b++) {
    const first = 1 + b * 11, base = 2 + b * 9;
    const block = Array.from({length: 11}, (_,j) => first + j <= last ? (days.get(first + j) ?? [first + j]) : null);
    totalHours += round(block.reduce((n,r) => n + Number(r?.[7] ?? 0), 0));
    const cell = (r: Value[] | null, i: number, col: string): Value => {
      if (!r) return '';
      if (i === 3) return `=IF(${col}${base+1}>0,IF(${col}${base+2}>${col}${base+1},ROUND((${col}${base+2}-${col}${base+1})*24,2),0),0)`;
      if (i === 6) return `=IF(${col}${base+4}>0,IF(${col}${base+5}>${col}${base+4},ROUND((${col}${base+5}-${col}${base+4})*24,2),0),0)`;
      if (i === 7) return `=ROUND(${col}${base+3}+${col}${base+6},2)`;
      return r[i] ?? '';
    };
    [['上班时间',''],['上午','上班'],['','下班'],['','小计'],['下午','上班'],['','下班'],['','小计'],['每日合计工时',''],['备注','']]
      .forEach((labels,i) => rows.push([...labels,...block.map((r,j) => cell(r,i,cols[j]!)),
        i===0 ? '小计' : [3,6,7].includes(i) ? `=ROUND(SUM(C${base+i}:M${base+i}),2)` : '',
        b===2 && i===0 ? '累计上班时间' : b===2 && i===7 ? '=ROUND(SUM(N9,N18,N27),2)' : '']));
  }
  return { daysCount: days.size, totalHours: round(totalHours), warnings, workbook: warehouseBook(month + ' 计时出勤表',rows) };
}

export const WAREHOUSE_FIXED_NAMES = ['陈春祥','陈秀华','陈泽浩','郝柏翠','陈松桃','何美英','叶雪洁','朱黎明'];
export const WAREHOUSE_ACTIVE = ['陈建华','王桂莲','朱爱芬','汪文花'];
type Value = string | number;
export function warehouseBook(name: string, rows: Value[][]) {
  const cellData = Object.fromEntries(rows.map((row, i) => [i, Object.fromEntries(row.map((v, j) =>
    [j, typeof v === 'string' && v.startsWith('=') ? { f: v } : { v }]))]));
  const mergeData = warehouseHeaderMerges(rows[0]!, /计时出勤表|考勤表|WAREHOUSE_TIMESHEET/.test(name));
  return { name, sheetOrder: ['payroll'], sheets: { payroll: { id: 'payroll', name, rowCount: rows.length, columnCount: Math.max(rows[1]!.length, (mergeData[0]?.endColumn ?? -1) + 1), mergeData, cellData } } };
}
export function warehouseHeaderMerges(header: Value[], timesheet: boolean) {
  const mergeData = [];
  if (timesheet) mergeData.push({ startRow: 0, endRow: 0, startColumn: 0, endColumn: 11 });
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
  return warehouseBook('仓库固定薪资', [['人员','固定薪资','调整','实付工资'],['姓名','月薪','补扣','实付工资'],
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

// 历史行按完整正式工资列序传入，实付保留已核算金额。仅空白月份生成公式。
export function annualBook(year: string, hourly: boolean, history: Value[][] = [], through = 12, name = '仓库年度工资') {
  const overtime = !hourly && history.some(row => row.slice(11,14).some(v => Number(v)!==0));
  const header = hourly ? ['月份','出勤天数','月休','工时','时薪','计时金额','应补/扣','实付工资','备注']
    : ['月份','出勤天数','月休','基本工资','无休补贴','假日/直播','伙食补贴','话费补贴','社保补贴','其他','福利小计',...(overtime?['工时','时薪','加班金额']:[]),'应付工资','应扣社保','应扣其他','应补其他','实付工资','备注'];
  const groups = hourly ? ['考勤','','','计时','','','调整','实付工资','备注']
    : ['考勤','','','薪资及福利','','','','','','','',...(overtime?['加班','','']:[]),'应付工资','其他款项','','','实付工资','备注'];
  const grid: Value[][] = [groups,header];
  for (const row of history) {
    const adjustments = row.slice(15,18).filter(v=>v!=='');
    grid.push(hourly ? [...row.slice(0,3),...row.slice(11,14),adjustments.length ? adjustments.reduce<number>((n,v)=>n+Number(v),0) : '',...row.slice(18)]
      : overtime ? row : [...row.slice(0,11),...row.slice(14)]);
  }
  for (let m=Number(String(history.at(-1)?.[0] ?? '0000-00').slice(5))+1;m<=through;m++) {
    const r=grid.length+1, month=year+'-'+String(m).padStart(2,'0');
    const blank = (range:string,expr:string) => `=IF(COUNT(${range})=0,"",${expr})`;
    const amount = (a:string,b:string) => `=IF(COUNT(${a}${r}:${b}${r})=2,ROUND(${a}${r}*${b}${r},2),"")`;
    const net = (range:string) => blank(range,`ROUNDUP(SUM(${range}),0)`);
    grid.push(hourly ? [month,'','','','',amount('D','E'),'',net(`F${r}:G${r}`),'']
      : [month,...Array(9).fill(''),blank(`D${r}:J${r}`,`SUM(D${r}:J${r})`),...(overtime?['','',amount('L','M')]:[]),
        blank(overtime?`K${r},N${r}`:`K${r}`,overtime?`SUM(K${r},N${r})`:`K${r}`),'','','',net(overtime?`O${r}:R${r}`:`L${r}:O${r}`),'']);
  }
  const total = header.map((_,i) => (hourly ? [3,5,6,7].includes(i) : i===header.length-2) ? String.fromCharCode(65+i) : '');
  grid.push(total.map((c,i)=>!i?'合计':c?`=SUM(${c}3:${c}${grid.length})`:''));
  return warehouseBook(name,grid);
}

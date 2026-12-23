export const WAREHOUSE_FIXED_NAMES = ['陈春祥','陈秀华','陈泽浩','郝柏翠','陈松桃','何美英','叶雪洁','朱黎明'];
export const WAREHOUSE_ACTIVE = ['陈建华','王桂莲','朱爱芬','汪文花'];
type Value = string | number;
export function warehouseBook(name: string, rows: Value[][]) {
  const cellData = Object.fromEntries(rows.map((row, i) => [i, Object.fromEntries(row.map((v, j) =>
    [j, typeof v === 'string' && v.startsWith('=') ? { f: v } : { v }]))]));
  return { name, sheetOrder: ['payroll'], sheets: { payroll: { id: 'payroll', name, rowCount: rows.length, columnCount: rows[1]!.length, cellData } } };
}
export function fixedBook(amounts: Map<string, number>) {
  return warehouseBook('仓库固定薪资', [['人员','固定薪资','调整','实付工资'],['姓名','月薪','补扣','实付工资'],
    ...WAREHOUSE_FIXED_NAMES.map((name,i) => [name, amounts.get(name) ?? '', '', amounts.has(name) ? `=SUM(B${i+3}:C${i+3})` : '']),
    ['合计','=SUM(B3:B10)','=SUM(C3:C10)','=SUM(D3:D10)']]);
}
export function timesheetBook(month: string) {
  const rows: Value[][] = [['1~11日 / 12~22日 / 23~31日','时间用十进制小时（8:30 填 8.5）'],['日期','上午进','上午出','下午进','下午出','工时']];
  const days = new Date(Date.UTC(Number(month.slice(0,4)), Number(month.slice(5)), 0)).getUTCDate();
  for (let day = 1; day <= days; day++) {
    const r = rows.length + 1;
    rows.push([`${day}日`,'','','','',`=ROUND(C${r}-B${r}+E${r}-D${r},2)`]);
    if (day % 11 === 0 || day === days) rows.push([`${day - (day-1)%11}~${day}日`,'','','','',`=SUM(F${r-(day-1)%11}:F${r})`]);
  }
  return warehouseBook(month + ' 计时出勤表', [...rows,['合计','','','','',`=SUM(F14,F26,F${rows.length})`]]);
}

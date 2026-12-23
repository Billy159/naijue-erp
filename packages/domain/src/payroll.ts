export type PayrollAccount =
  | "PUBLIC_6385"
  | "PUBLIC_5733"
  | "PRIVATE_4203"
  | "PRIVATE_4861"
  | "PRIVATE_8547"
  | "PRIVATE_6877"
  | "OTHER_PRIVATE";

export interface PayrollEmployee {
  readonly id?: string;
  readonly employeeId?: string;
  readonly name?: string;
  readonly defaultPayAccount?: PayrollAccount;
  readonly default_pay_account?: PayrollAccount;
  readonly overflowPayAccount?: PayrollAccount;
  readonly overflow_pay_account?: PayrollAccount;
  readonly bankAccountNo?: string;
  readonly bank_account_no?: string;
  readonly idCard?: string;
  readonly id_card?: string;
  readonly phone?: string;
  readonly note?: string;
  readonly isRetired?: boolean;
  readonly is_retired?: boolean;
  readonly retired?: boolean;
  readonly defaultCommMinor?: number;
  readonly default_comm_minor?: number;
  readonly defaultPensionMinor?: number;
  readonly default_pension_minor?: number;
  readonly defaultMedicalMinor?: number;
  readonly default_medical_minor?: number;
  readonly defaultUnemploymentMinor?: number;
  readonly default_unemployment_minor?: number;
  readonly defaultExtraSocialMinor?: number;
  readonly default_extra_social_minor?: number;
  readonly defaultTaxMinor?: number;
  readonly default_tax_minor?: number;
  readonly [key: string]: unknown;
}

export interface PayrollEntry {
  readonly id?: string;
  readonly employeeId?: string;
  readonly employee_id?: string;
  readonly employeeName?: string;
  readonly employee_name_snapshot?: string;
  readonly storeName?: string;
  readonly store_name_snapshot?: string;
  readonly payableMinor?: number;
  readonly netPayMinor?: number;
  readonly net_pay_minor?: number;
  readonly [key: string]: unknown;
}

export interface PaymentOverride {
  readonly employeeId: string;
  readonly public6385Minor?: number;
  readonly public5733Minor?: number;
  readonly publicMinor?: number;
  readonly bankRemark?: string;
}

export interface PaymentSplit {
  readonly employeeId: string;
  readonly employeeName: string;
  readonly storeNamesSummary: string;
  readonly payableMinor: number;
  readonly public6385Minor: number;
  readonly public5733Minor: number;
  readonly private4203Minor: number;
  readonly private4861Minor: number;
  readonly private8547Minor: number;
  readonly private6877Minor: number;
  readonly otherPrivateMinor: number;
  readonly payAccountLabel: string;
  readonly bankRemark: string;
  readonly isManualOverride: boolean;
}

export interface FinanceExportRow {
  readonly employeeId: string;
  readonly employeeName: string;
  readonly companyEntity: "NAIJUE" | "DILAN";
  readonly netMinor: number;
  readonly pensionMinor: number;
  readonly medicalMinor: number;
  readonly unemploymentMinor: number;
  readonly extraSocialMinor: number;
  readonly taxMinor: number;
  readonly commMinor: number;
  readonly deductionMinor: number;
  readonly grossMinor: number;
  readonly baseMinor: number;
  readonly idCard: string;
  readonly phone: string;
  readonly note: string;
}

const idOf = (v: PayrollEmployee): string => String(v.id ?? v.employeeId ?? "");
const num = (v: unknown): number => {
  const n = typeof v === "string" ? Number(v) : v;
  return typeof n === "number" && Number.isFinite(n) ? Math.max(0, Math.trunc(n)) : 0;
};

const ACCOUNT_LABELS: Readonly<Record<PayrollAccount, string>> = {
  PUBLIC_6385: "对公6385",
  PUBLIC_5733: "对公5733",
  PRIVATE_4203: "工行4203",
  PRIVATE_4861: "工行4861",
  PRIVATE_8547: "工行8547",
  PRIVATE_6877: "农行6877",
  OTHER_PRIVATE: "其余对私",
};

export function computePaymentSplits(
  entries: readonly PayrollEntry[],
  employees: readonly PayrollEmployee[],
  config: { readonly publicCapMinor?: number } = {},
  overrides: readonly PaymentOverride[] = [],
): PaymentSplit[] {
  const grouped = new Map<string, { amount: number; name: string; stores: Set<string> }>();
  for (const e of entries) {
    const name = String(e.employeeName ?? e.employee_name_snapshot ?? "").trim();
    const id = String(e.employeeId ?? e.employee_id ?? "").trim() || name;
    if (!id) continue;
    const cur = grouped.get(id) ?? { amount: 0, name, stores: new Set<string>() };
    const amount = Number(e.payableMinor ?? e.netPayMinor ?? e.net_pay_minor);
    if (Number.isFinite(amount)) cur.amount += Math.trunc(amount);
    const sn = String(e.storeName ?? e.store_name_snapshot ?? "").trim();
    if (sn) cur.stores.add(sn);
    grouped.set(id, cur);
  }
  const emap = new Map(employees.map(e => [idOf(e), e]));
  const omap = new Map(overrides.map(o => [o.employeeId, o]));
  const cap = Math.floor(num(config.publicCapMinor ?? 446200) / 100) * 100;
  const wholeYuan = (value: unknown) => Math.round(num(value) / 100) * 100;

  return [...grouped.entries()].map(([employeeId, g]) => {
    g.amount = Math.round(g.amount / 100) * 100;
    const emp = emap.get(employeeId);
    const note = String(emp?.note ?? "").trim(), card = String(emp?.bankAccountNo ?? emp?.bank_account_no ?? "").trim();
    const bank = String(emp?.bankName ?? emp?.bank_name ?? "").trim();
    const hasCard = note.replace(/[\s-]/g, "").includes(card.replace(/[\s-]/g, ""));
    const details = [note, !hasCard && card, !note.includes(bank) && bank].filter(Boolean).join(" ");
    const acct = (emp?.defaultPayAccount ?? emp?.default_pay_account ?? "PRIVATE_4203") as PayrollAccount;
    const overAcct = (emp?.overflowPayAccount ?? emp?.overflow_pay_account ?? "PRIVATE_4203") as PayrollAccount;
    const ov = omap.get(employeeId);
    let p6385 = 0, p5733 = 0, p4203 = 0, p4861 = 0, p8547 = 0, p6877 = 0, other = 0;
    const addPrivate = (target: PayrollAccount, amt: number) => {
      if (amt <= 0) return;
      if (target === "PRIVATE_4861") p4861 += amt;
      else if (target === "PRIVATE_8547") p8547 += amt;
      else if (target === "PRIVATE_6877") p6877 += amt;
      else if (target === "OTHER_PRIVATE") other += amt;
      else p4203 += amt;
    };

    if (ov && (ov.public6385Minor !== undefined || ov.public5733Minor !== undefined || ov.publicMinor !== undefined)) {
      p6385 = Math.min(Math.max(0, g.amount), wholeYuan(ov.public6385Minor ?? (acct === "PUBLIC_6385" ? ov.publicMinor : 0)));
      p5733 = Math.min(Math.max(0, g.amount - p6385), wholeYuan(ov.public5733Minor ?? (acct === "PUBLIC_5733" ? ov.publicMinor : 0)));
      addPrivate(acct === "PUBLIC_6385" || acct === "PUBLIC_5733" ? overAcct : acct, Math.max(0, g.amount - p6385 - p5733));
    } else if (acct === "PUBLIC_6385") {
      p6385 = Math.min(Math.max(0, g.amount), cap);
      addPrivate(overAcct, g.amount - p6385);
    } else if (acct === "PUBLIC_5733") {
      p5733 = Math.min(Math.max(0, g.amount), cap);
      addPrivate(overAcct, g.amount - p5733);
    } else {
      addPrivate(acct, g.amount);
    }

    const parts: string[] = [];
    if (p6385 > 0) parts.push("对公6385");
    if (p5733 > 0) parts.push("对公5733");
    if (p4203 > 0) parts.push("工行4203");
    if (p4861 > 0) parts.push("工行4861");
    if (p8547 > 0) parts.push("工行8547");
    if (p6877 > 0) parts.push("农行6877");
    if (other > 0) parts.push("其余对私");

    return {
      employeeId,
      employeeName: String(emp?.name ?? g.name),
      storeNamesSummary: [...g.stores].join(" / "),
      payableMinor: g.amount,
      public6385Minor: p6385,
      public5733Minor: p5733,
      private4203Minor: p4203,
      private4861Minor: p4861,
      private8547Minor: p8547,
      private6877Minor: p6877,
      otherPrivateMinor: other,
      payAccountLabel: parts.join(" / ") || ACCOUNT_LABELS[acct],
      bankRemark: ov?.bankRemark?.trim() || details,
      isManualOverride: Boolean(ov),
    };
  });
}

export function computeFinanceExportRows(
  splits: readonly PaymentSplit[],
  employees: readonly PayrollEmployee[],
  overrides: readonly (PaymentOverride & Record<string, unknown>)[] = [],
): FinanceExportRow[] {
  const emap = new Map(employees.map(e => [idOf(e), e]));
  const omap = new Map(overrides.map(o => [o.employeeId, o]));

  return splits.flatMap(s => {
    const publicMinor = s.public6385Minor + s.public5733Minor;
    if (publicMinor <= 0) return [];
    const emp = emap.get(s.employeeId) ?? {};
    const ov = omap.get(s.employeeId);
    const pick = (ovKey: string, camelKey: string, snakeKey: string): number =>
      num(ov?.[ovKey] ?? (emp as Record<string, unknown>)[camelKey] ?? (emp as Record<string, unknown>)[snakeKey]);
    const retired = Boolean(emp.isRetired ?? emp.is_retired ?? emp.retired);
    const pension = retired ? 0 : pick("pensionMinor", "defaultPensionMinor", "default_pension_minor");
    const medical = retired ? 0 : pick("medicalMinor", "defaultMedicalMinor", "default_medical_minor");
    const unemployment = retired ? 0 : pick("unemploymentMinor", "defaultUnemploymentMinor", "default_unemployment_minor");
    const extra = retired ? 0 : pick("extraSocialMinor", "defaultExtraSocialMinor", "default_extra_social_minor");
    const tax = pick("taxMinor", "defaultTaxMinor", "default_tax_minor");
    const comm = pick("commMinor", "defaultCommMinor", "default_comm_minor");
    const deduction = pension + medical + unemployment + extra + tax;
    const net = publicMinor;
    const note = String(ov?.note ?? (retired ? "退休人员" : emp.note ?? ""));
    return [
      {
        employeeId: s.employeeId,
        employeeName: s.employeeName,
        companyEntity: s.public6385Minor > 0 ? ("NAIJUE" as const) : ("DILAN" as const),
        netMinor: net,
        pensionMinor: pension,
        medicalMinor: medical,
        unemploymentMinor: unemployment,
        extraSocialMinor: extra,
        taxMinor: tax,
        commMinor: comm,
        deductionMinor: deduction,
        grossMinor: net + deduction,
        baseMinor: net + deduction - comm,
        idCard: String(emp.idCard ?? emp.id_card ?? ""),
        phone: String(emp.phone ?? ""),
        note,
      },
    ];
  });
}

export function computeYoyAnomaly(
  currentNetMinor: number,
  lastYearNetMinor: number | null,
  thresholdPct = 25,
  thresholdMinor = 50000,
): { readonly anomalous: boolean; readonly percent: number | null; readonly diffMinor: number } {
  if (lastYearNetMinor === null || lastYearNetMinor === 0) {
    return { anomalous: false, percent: null, diffMinor: currentNetMinor - (lastYearNetMinor ?? 0) };
  }
  const diffMinor = currentNetMinor - lastYearNetMinor;
  const percent = (diffMinor / Math.abs(lastYearNetMinor)) * 100;
  return {
    anomalous: Math.abs(percent) >= thresholdPct && Math.abs(diffMinor) >= thresholdMinor,
    percent,
    diffMinor,
  };
}

export function resolveSettlementDateRange(
  periodMonth: string,
  cycleType: "NATURAL_MONTH" | "CUSTOM_DAY_RANGE",
  startDay = 1,
  endDay = 31,
): { readonly startDate: string; readonly endDate: string } {
  const [y, m] = periodMonth.split("-").map(Number);
  if (!y || !m || m < 1 || m > 12) throw new TypeError("Invalid payroll period");
  const pad = (n: number): string => String(n).padStart(2, "0");
  const last = new Date(Date.UTC(y, m, 0)).getUTCDate();
  if (cycleType === "NATURAL_MONTH") {
    return { startDate: `${y}-${pad(m)}-01`, endDate: `${y}-${pad(m)}-${pad(last)}` };
  }
  const prior = m === 1 ? `${y - 1}-12` : `${y}-${pad(m - 1)}`;
  const priorLast = new Date(Date.UTC(y, m - 1, 0)).getUTCDate();
  const start = Math.min(Math.max(1, startDay), priorLast);
  const end = Math.min(Math.max(1, endDay), last);
  return { startDate: `${prior}-${pad(start)}`, endDate: `${y}-${pad(m)}-${pad(end)}` };
}

export interface SenioritySegment { readonly amount: number; readonly from: string; readonly to: string; readonly months: number; }
export interface SeniorityHint {
  readonly employeeName: string; readonly currentAmount: number; readonly monthsAtCurrent: number; readonly currentSince: string;
  readonly stepYuan: number; readonly capYuan: number; readonly suggestedAmount: number | null; readonly segments: readonly SenioritySegment[];
}

export function parseSeniorityRule(headerText: string): { readonly stepYuan: number; readonly capYuan: number } {
  const stepYuan = Number(headerText.match(/(\d+)\s*元\s*\/\s*(?:月|年)/)?.[1] ?? 60);
  const capYuanMatch = headerText.match(/(\d+)\s*元\s*封顶/);
  const capYearMatch = headerText.match(/(\d+)\s*年\s*封顶/);
  return { stepYuan, capYuan: capYuanMatch ? Number(capYuanMatch[1]) : capYearMatch ? Number(capYearMatch[1]) * stepYuan : stepYuan * 5 };
}

export function computeSeniorityHints(
  headerText: string, currentMonth: string, employeeNames: readonly string[],
  historyRows: ReadonlyArray<{ readonly periodMonth: string; readonly employeeName: string; readonly amount: number }>,
): SeniorityHint[] {
  const { stepYuan, capYuan } = parseSeniorityRule(headerText);
  const byEmp = new Map<string, Map<string, number>>();
  for (const row of historyRows) {
    if (!row.employeeName || row.periodMonth >= currentMonth) continue;
    let m = byEmp.get(row.employeeName);
    if (!m) { m = new Map(); byEmp.set(row.employeeName, m); }
    const prev = m.get(row.periodMonth);
    if (prev === undefined || row.amount > prev) m.set(row.periodMonth, row.amount);
  }
  const hints: SeniorityHint[] = [];
  for (const name of employeeNames) {
    const m = byEmp.get(name);
    if (!m || m.size === 0) continue;
    const segs: SenioritySegment[] = [];
    for (const [pm, amt] of [...m.entries()].sort((a, b) => a[0].localeCompare(b[0]))) {
      const last = segs[segs.length - 1];
      if (last && last.amount === amt) segs[segs.length - 1] = { amount: amt, from: last.from, to: pm, months: last.months + 1 };
      else segs.push({ amount: amt, from: pm, to: pm, months: 1 });
    }
    const latest = segs[segs.length - 1]!;
    hints.push({
      employeeName: name, currentAmount: latest.amount, monthsAtCurrent: latest.months, currentSince: latest.from, stepYuan, capYuan,
      suggestedAmount: latest.months >= 12 && latest.amount < capYuan ? Math.min(capYuan, latest.amount + stepYuan) : null,
      segments: segs.slice(-4).reverse(),
    });
  }
  return hints;
}

import { randomUUID } from "node:crypto";
import { DomainError } from "../../../packages/domain/src/errors.ts";
import { hasAnyStaffRole } from "../../../packages/domain/src/roles.ts";
import {
  computeFinanceExportRows, computePaymentSplits, normalizePaidAccounts, computeSeniorityHints, resolveSettlementDateRange,
} from "../../../packages/domain/src/payroll.ts";
import type { ActorContext } from "../../../packages/application/src/ports.ts";
import type { PayrollQuery, WarehouseHistory, WarehouseOptions, PayrollSheetInput, PayrollStorePort } from "../../../packages/application/src/payroll-ports.ts";
import { loadActiveAccountIdentitySnapshot } from "./account-identity.ts";
import { runReadCommittedTransaction, type PgPool, type PgQuery } from "./pg-transactions.ts";

import { annualBook, WAREHOUSE_FIXED_NAMES, WAREHOUSE_ACTIVE, fixedBook, timesheetBook } from "../../../packages/domain/src/warehouse-payroll.ts";
const PERIOD_RE = /^20\d{2}-(0[1-9]|1[0-2])$/;

function warehouseTarget(id: string, { mode, periodMonth, year }: WarehouseOptions) {
  if (periodMonth !== undefined && typeof periodMonth !== "string") throw new DomainError("INVALID_INPUT","仓库工资期间无效");
  const fixed = id === "__WAREHOUSE_FIXED__", annual = (mode ?? (fixed ? "fixed" : "annual")) === "annual";
  const period = annual ? year || periodMonth?.slice(0,4) || String(new Date().getFullYear()) : periodMonth;
  if (!id || typeof period !== "string" || (mode !== undefined && (!["fixed","annual","timesheet"].includes(mode) || fixed !== (mode === "fixed"))) ||
      !period || !(annual ? /^20[0-9]{2}$/ : PERIOD_RE).test(period)) throw new DomainError("INVALID_INPUT", "仓库工资表类型或期间无效");
  return { type: fixed ? "WAREHOUSE_FIXED" : annual ? "WAREHOUSE_PERSON" : "WAREHOUSE_TIMESHEET", period, employee: fixed ? null : id, annual };
}
async function warehouseEmployee(q: PgQuery, id: string, type: string) {
  const emp = (await q("SELECT * FROM naijue_erp.payroll_employee WHERE id=$1::uuid AND kind <> 'MALL'", [id])).rows[0];
  if (!emp || WAREHOUSE_FIXED_NAMES.includes(String(emp.name)) || (type === "WAREHOUSE_TIMESHEET" && emp.kind !== "WAREHOUSE_HOURLY"))
    throw new DomainError("PAYROLL_NOT_FOUND", "未找到对应仓库人员");
  return emp;
}
function toMinorFromYuan(v: unknown): number {
  const n = Number(v ?? 0);
  return Number.isFinite(n) ? Math.round(n * 100) : 0;
}

function toIntMinor(v: unknown): number {
  const n = Number(v ?? 0);
  return Number.isFinite(n) ? Math.trunc(n) : 0;
}

export class PostgresPayrollStore implements PayrollStorePort {
  readonly #pool: PgPool;

  constructor(pool: PgPool) {
    this.#pool = pool;
  }

  #run<T>(actor: ActorContext, work: (q: PgQuery, accountId: string) => Promise<T>): Promise<T> {
    return runReadCommittedTransaction(this.#pool, async q => {
      const id = await loadActiveAccountIdentitySnapshot(q, actor.accountId, {
        tag: "payroll:identity",
        requireStaffId: false,
        forbiddenMessage: "仅管理员或财务可访问工资管理",
      });
      if (!hasAnyStaffRole({ role: id.primaryRole, roles: id.roles }, "ADMIN", "FINANCE")) {
        throw new DomainError("FORBIDDEN", "仅管理员或财务可访问工资管理");
      }
      return work(q, id.accountId);
    });
  }

  #lastHallSyncAt = 0;
  async #syncHalls(q: PgQuery): Promise<void> {
    await q(`INSERT INTO naijue_erp.payroll_store_profile AS p (id, hall_id, store_code, name, status, sort_order)
      SELECT gen_random_uuid(), h.id, 'HALL_' || left(replace(h.id::text, '-', ''), 12), h.name,
             CASE WHEN h.enabled THEN 'OPEN' ELSE 'CLOSED' END, 100
      FROM naijue_erp.hall h
      LEFT JOIN naijue_erp.warehouse w ON w.id = h.default_sales_warehouse_id
      WHERE NOT COALESCE(w.name LIKE '%总仓%' OR h.name LIKE '%总仓%' OR h.name LIKE '%多立方%' OR h.name LIKE '%丁桥%', false)
        AND NOT EXISTS (SELECT FROM naijue_erp.payroll_store_profile old WHERE old.hall_id=h.id
          AND old.name=h.name AND old.status=CASE WHEN h.enabled THEN 'OPEN' ELSE 'CLOSED' END)
      ON CONFLICT (hall_id) DO UPDATE SET name = EXCLUDED.name, status = EXCLUDED.status, updated_at = now()
      WHERE (p.name,p.status) IS DISTINCT FROM (EXCLUDED.name,EXCLUDED.status)`);
  }

  async #syncMallStaff(q: PgQuery): Promise<void> {
    const source = "FROM naijue_erp.staff s JOIN naijue_erp.payroll_store_profile psp ON psp.hall_id = s.hall_id";
    const salesperson = "(s.role = 'SALESPERSON' OR 'SALESPERSON' = ANY(s.roles))";
    const matching = `SELECT 1 ${source} WHERE ${salesperson} AND (s.id = pe.staff_id OR btrim(s.name) = btrim(pe.name))`;
    const phone = "CASE WHEN btrim(COALESCE(pe.phone, '')) = '' AND EXCLUDED.phone <> '' THEN EXCLUDED.phone ELSE pe.phone END";
    await q(`WITH canonical_active AS (
      SELECT DISTINCT ON (btrim(s.name)) s.id AS staff_id, btrim(s.name) AS name, psp.id AS store_id, COALESCE(NULLIF(btrim(s.contact), ''), '') AS phone
      ${source} WHERE s.employment_status = '在职' AND btrim(s.name) <> '' AND btrim(s.name) <> '姓名' AND ${salesperson}
      ORDER BY btrim(s.name), CASE WHEN psp.status = 'OPEN' THEN 0 ELSE 1 END, s.version DESC, s.id DESC)
      INSERT INTO naijue_erp.payroll_employee AS pe (id, staff_id, name, current_store_id, kind, employment_status, default_pay_account, overflow_pay_account, phone)
      SELECT gen_random_uuid(), c.staff_id, c.name, c.store_id, 'MALL', 'ACTIVE', 'PRIVATE_4203', 'PRIVATE_4203', c.phone FROM canonical_active c
      ON CONFLICT (name, kind) DO UPDATE SET staff_id = EXCLUDED.staff_id, current_store_id = EXCLUDED.current_store_id,
        employment_status = 'ACTIVE', phone = ${phone}, updated_at = now()
      WHERE (pe.staff_id, pe.current_store_id, pe.employment_status, pe.phone)
        IS DISTINCT FROM (EXCLUDED.staff_id, EXCLUDED.current_store_id, EXCLUDED.employment_status, ${phone})`);
    await q(`UPDATE naijue_erp.payroll_employee pe SET employment_status = 'LEFT', updated_at = now()
      WHERE pe.kind = 'MALL' AND pe.employment_status = 'ACTIVE'
        AND EXISTS (${matching}) AND NOT EXISTS (${matching} AND s.employment_status = '在职')`);
    await q(`UPDATE naijue_erp.payroll_entry en SET employee_id = pe.id, updated_at = now() FROM naijue_erp.payroll_employee pe
      WHERE en.employee_id IS NULL AND en.store_id IS NOT NULL AND pe.kind = 'MALL' AND btrim(pe.name) = btrim(en.employee_name_snapshot)`);
  }

  async #getConfig(q: PgQuery): Promise<{ publicCapMinor: number }> {
    const row = (await q(`SELECT public_cap_minor FROM naijue_erp.payroll_config WHERE id = 1`)).rows[0];
    return {
      publicCapMinor: toIntMinor(row?.public_cap_minor ?? 446200),
    };
  }

  async getBootstrap(actor: ActorContext, periodMonth: string, autoLatest = false) {
    const sync = Date.now() - this.#lastHallSyncAt >= 60_000;
    const result = await this.#run(actor, async q => {
      const row = (await q(`SELECT COALESCE(
        (SELECT period_month FROM naijue_erp.payroll_entry WHERE net_pay_minor > 0 ORDER BY period_month DESC LIMIT 1),
        (SELECT MAX(period_month) FROM naijue_erp.payroll_entry)) AS latest_month,
        $2::boolean AND NOT EXISTS (SELECT FROM naijue_erp.payroll_entry WHERE period_month=$1 AND net_pay_minor <> 0) AS fallback`,
        [periodMonth, autoLatest])).rows[0];
      const latestPeriodMonth = String(row?.latest_month ?? periodMonth);
      if (row?.fallback) periodMonth = latestPeriodMonth;
      if (sync) { await this.#syncHalls(q); await this.#syncMallStaff(q); }
      const config = await this.#getConfig(q);
      const stores = (await q(`SELECT p.id, p.hall_id, p.store_code, p.name, p.status, p.cycle_type, p.cycle_start_day, p.cycle_end_day, p.days_mode, p.sort_order,
                  COALESCE(pe.paid_minor, 0)::bigint AS paid_minor,
                  COALESCE(pq.open_questions, 0)::int AS open_questions,
                  COALESCE(ps.verified_months ? $1, false) AS is_verified
           FROM naijue_erp.payroll_store_profile p
           LEFT JOIN naijue_erp.payroll_sheet ps
             ON ps.entity_type = 'MALL_STORE' AND ps.store_id = p.id AND ps.period_month = $1
           LEFT JOIN (
             SELECT store_id, SUM(net_pay_minor) AS paid_minor
             FROM naijue_erp.payroll_entry
             WHERE period_month = $1 AND store_id IS NOT NULL
             GROUP BY store_id
           ) pe ON pe.store_id = p.id
           LEFT JOIN (
             SELECT s.store_id, COUNT(q.id) AS open_questions
             FROM naijue_erp.payroll_sheet s
             JOIN naijue_erp.payroll_cell_question q ON q.sheet_id = s.id AND q.status = 'OPEN'
             WHERE s.entity_type = 'MALL_STORE' AND s.period_month = $1
             GROUP BY s.store_id
           ) pq ON pq.store_id = p.id
           ORDER BY CASE WHEN p.status = 'OPEN' THEN 0 ELSE 1 END, p.sort_order, p.name`, [periodMonth])).rows;

      const warehouse = (await q(`SELECT e.id,e.name,e.kind,e.employment_status,e.default_pay_account,e.name=ANY($2::text[]) AS is_fixed_group,
          COALESCE(pe.paid_minor,0) AS paid_minor, COALESCE(pq.open_questions,0) AS open_questions,
          COALESCE(ps.verified_months ? $1,false) AS is_verified
         FROM naijue_erp.payroll_employee e
         LEFT JOIN (SELECT DISTINCT ON (employee_id) employee_id,id,verified_months FROM naijue_erp.payroll_sheet
           WHERE entity_type='WAREHOUSE_PERSON' AND period_month IN (left($1,4),'ALL') ORDER BY employee_id,period_month) ps ON ps.employee_id=e.id
         LEFT JOIN (SELECT employee_id,SUM(net_pay_minor) AS paid_minor FROM naijue_erp.payroll_entry
           WHERE store_id IS NULL AND period_month=$1 GROUP BY employee_id) pe ON pe.employee_id=e.id
         LEFT JOIN (SELECT sheet_id,count(*)::int AS open_questions FROM naijue_erp.payroll_cell_question
           WHERE status='OPEN' GROUP BY sheet_id) pq ON pq.sheet_id=ps.id
         WHERE e.kind <> 'MALL' ORDER BY array_position($3::text[],e.name),e.sort_order,e.name`, [periodMonth,WAREHOUSE_FIXED_NAMES,WAREHOUSE_ACTIVE])).rows;
      const fixed = (await q(`SELECT verified_months ? $1 AS verified,
        (SELECT count(*)::int FROM naijue_erp.payroll_cell_question WHERE sheet_id=s.id AND status='OPEN') AS questions
        FROM naijue_erp.payroll_sheet s WHERE entity_type='WAREHOUSE_FIXED' AND period_month=$1`, [periodMonth])).rows[0];
      const warehouseFixed = { id: "__WAREHOUSE_FIXED__", name: "仓库固定薪资", count: WAREHOUSE_FIXED_NAMES.length,
        paid_minor: warehouse.reduce((n,e) => n + (e.is_fixed_group ? Number(e.paid_minor) : 0),0), is_verified: !!fixed?.verified, open_questions: fixed?.questions ?? 0 };
      return { periodMonth, latestPeriodMonth, config, stores, warehouse, warehouseFixed };
    });
    if (sync) this.#lastHallSyncAt = Date.now();
    return result;
  }

  getMallSheet(actor: ActorContext, storeId: string, periodMonth: string) {
    if (!PERIOD_RE.test(periodMonth)) {
      throw new DomainError("INVALID_INPUT", "月份格式应为 YYYY-MM");
    }
    return this.#run(actor, async q => {
      const store = (await q(`SELECT id,hall_id,store_code,name,status,cycle_type,cycle_start_day,cycle_end_day,days_mode,sort_order FROM naijue_erp.payroll_store_profile WHERE id = $1::uuid`, [storeId])).rows[0];
      if (!store) throw new DomainError("PAYROLL_NOT_FOUND", "未找到对应门店");

      let sheet = (await q(`SELECT id, entity_type, store_id, period_month, title, workbook_json, column_meta_json, version, verified_months
           FROM naijue_erp.payroll_sheet
           WHERE entity_type = 'MALL_STORE' AND store_id = $1::uuid AND period_month = $2`, [storeId, periodMonth])).rows[0] ?? null;

      if (!sheet) {
        const latest = (await q(`SELECT COALESCE(NULLIF(p.default_template_json,'{}'::jsonb),s.workbook_json) AS workbook_json, s.column_meta_json
          FROM naijue_erp.payroll_store_profile p LEFT JOIN LATERAL (
            SELECT workbook_json,column_meta_json FROM naijue_erp.payroll_sheet WHERE entity_type='MALL_STORE'
            AND store_id=p.id ORDER BY period_month DESC LIMIT 1) s ON true WHERE p.id=$1::uuid`, [storeId])).rows[0];
        const rawTpl = latest?.workbook_json ?? {};
        // 新月份沿用模板时保留表头、员工姓名、底薪、社保与公式，清空上月销售/提成/加班/报销等浮动数值，避免旧月金额冒充本月
        const tpl = structuredClone(rawTpl) as Record<string, any>;
        const sheetsObj = tpl?.sheets;
        if (sheetsObj && typeof sheetsObj === "object") {
          const first = Object.values(sheetsObj)[0] as { cellData?: Record<string, Record<string, { v?: unknown; f?: string }>> } | undefined;
          const cd = first?.cellData;
          if (cd) {
            const h0 = cd["0"] ?? {};
            const h1 = cd["1"] ?? {};
            const VARIABLE_COL_RE = /(销售|提成|超额|假日|高温|加班|报销|运费|裤|奖励|罚款|违纪|补扣|其他费用|其他款|年休)/;
            const FIXED_COL_RE = /(意外险|做账|全勤|无休|餐补|交通|通讯|话费|工龄|店长|岗位|会员奖励)/;
            const NET_COL_RE = /(实发|实付)/;
            const clearCols = new Set<string>();
            const netCols = new Set<string>();
            let maxColIdx = 0;
            for (const cKey of new Set([...Object.keys(h0), ...Object.keys(h1)])) {
              const ci = Number(cKey);
              if (Number.isFinite(ci) && ci > maxColIdx) maxColIdx = ci;
              const lbl = `${String(h0[cKey]?.v ?? "")} ${String(h1[cKey]?.v ?? "")}`;
              if (VARIABLE_COL_RE.test(lbl) && !FIXED_COL_RE.test(lbl)) clearCols.add(cKey);
              if (NET_COL_RE.test(lbl)) netCols.add(cKey);
            }
            const colLetter = (ci: number) => {
              let n = ci + 1;
              let s = "";
              while (n > 0) {
                const rem = (n - 1) % 26;
                s = String.fromCharCode(65 + rem) + s;
                n = Math.floor((n - 1) / 26);
              }
              return s;
            };
            for (const rKey of Object.keys(cd)) {
              const rn = Number(rKey);
              if (rn < 2) continue;
              const row = cd[rKey];
              if (!row) continue;
              const isTotal = String(row["0"]?.v ?? "").trim().startsWith("合计");
              if (isTotal && rn > 2) {
                for (let ci = 2; ci <= maxColIdx; ci++) {
                  const ck = String(ci);
                  const colL = colLetter(ci);
                  const prev = row[ck] as ({ v?: unknown; f?: string; s?: unknown } | undefined);
                  row[ck] = { f: `=SUM(${colL}3:${colL}${rn})`, v: "", ...(prev?.s ? { s: prev.s } : {}) } as { v?: unknown; f?: string };
                }
                continue;
              }
              for (const cKey of Object.keys(row)) {
                const cell = row[cKey];
                if (!cell) continue;
                if (cell.f && netCols.has(cKey) && !/^=\s*ROUND(?:UP|DOWN)?\s*\(/i.test(cell.f)) {
                  cell.f = `=ROUNDUP(${cell.f.replace(/^=\s*/, "")},0)`;
                  cell.v = "";
                  continue;
                }
                if (clearCols.has(cKey)) {
                  if (cell.f) cell.v = "";
                  else delete row[cKey];
                } else if (cell.f) {
                  // 清空所有公式格的旧月缓存值，让前端立刻按清空后的新月数字重算
                  cell.v = "";
                }
              }
            }
          }
        }
        sheet = {
          id: null,
          entity_type: "MALL_STORE",
          store_id: storeId,
          period_month: periodMonth,
          title: `${store.name} ${periodMonth}`,
          workbook_json: tpl,
          column_meta_json: latest?.column_meta_json ?? [],
          version: 0,
        };
      }

      const curEntries = sheet.id
        ? (await q(`SELECT employee_id, employee_name_snapshot, actual_sales_minor, net_pay_minor FROM naijue_erp.payroll_entry WHERE sheet_id = $1::uuid ORDER BY row_order`, [sheet.id])).rows
        : [];

      const { startDate, endDate } = resolveSettlementDateRange(
        periodMonth,
        (store.cycle_type === "CUSTOM_DAY_RANGE" ? "CUSTOM_DAY_RANGE" : "NATURAL_MONTH"),
        Number(store.cycle_start_day ?? 1),
        Number(store.cycle_end_day ?? 31),
      );
      let erpSalesMinor = 0;
      if (store.hall_id) {
        const sRow = (await q(`SELECT COALESCE(SUM(net_due), 0)::text AS net_total
             FROM naijue_erp.sales_header
             WHERE status = 'APPROVED' AND hall_id = $1::uuid AND business_date BETWEEN $2::date AND $3::date`, [store.hall_id, startDate, endDate])).rows[0];
        erpSalesMinor = toMinorFromYuan(sRow?.net_total ?? 0);
      }
      const tableSalesMinor = curEntries.reduce((acc, r) => acc + toIntMinor(r.actual_sales_minor), 0);
      const questions = sheet.id
        ? (await q(`SELECT id, sheet_id, period_month, cell_ref, row_label, col_label, question_note, status, resolution_note, created_at, resolved_at
               FROM naijue_erp.payroll_cell_question
               WHERE sheet_id = $1::uuid
               ORDER BY CASE WHEN status = 'OPEN' THEN 0 ELSE 1 END, created_at DESC`, [sheet.id])).rows
        : [];

      const verifiedMonths = Array.isArray(sheet.verified_months) ? sheet.verified_months.map(String) : [];
      let seniorityHints: ReturnType<typeof computeSeniorityHints> = [];
      type Cd = Record<string, Record<string, { v?: unknown }>>;
      const firstCd = (wb: unknown): Cd | undefined => { const s = (wb as { sheets?: Record<string, { cellData?: Cd }> } | null)?.sheets; return s ? Object.values(s)[0]?.cellData : undefined; };
      const findSenCol = (cd: Cd) => {
        const r0 = cd["0"] ?? {}, r1 = cd["1"] ?? {};
        for (const ck of new Set([...Object.keys(r1), ...Object.keys(r0)])) {
          const lbl = `${String(r0[ck]?.v ?? "")} ${String(r1[ck]?.v ?? "")}`.trim();
          if (lbl.includes("工龄")) return { colKey: ck, headerText: lbl };
        }
        return null;
      };
      const curCd = firstCd(sheet.workbook_json);
      const curSen = curCd ? findSenCol(curCd) : null;
      if (curCd && curSen) {
        const empNames = Object.keys(curCd).filter(rk => Number(rk) >= 2).map(rk => String(curCd[rk]?.["0"]?.v ?? "").trim()).filter(nm => nm && !/^(合计|总计|小计)/.test(nm));
        if (empNames.length > 0) {
          const histSheets = (await q(`SELECT period_month, workbook_json FROM naijue_erp.payroll_sheet WHERE entity_type = 'MALL_STORE' AND store_id = $1::uuid AND period_month < $2 ORDER BY period_month ASC`, [storeId, periodMonth])).rows;
          const histRows: Array<{ periodMonth: string; employeeName: string; amount: number }> = [];
          for (const hs of histSheets) {
            const hCd = firstCd(hs.workbook_json);
            if (!hCd) continue;
            const hSen = findSenCol(hCd);
            for (const rk of Object.keys(hCd)) {
              if (Number(rk) < 2) continue;
              const nm = String(hCd[rk]?.["0"]?.v ?? "").trim();
              if (!nm || /^(合计|总计|小计)/.test(nm)) continue;
              const num = Number((hSen ? hCd[rk]?.[hSen.colKey]?.v : 0) ?? 0);
              histRows.push({ periodMonth: String(hs.period_month), employeeName: nm, amount: Number.isFinite(num) ? num : 0 });
            }
          }
          seniorityHints = computeSeniorityHints(curSen.headerText, periodMonth, empNames, histRows);
        }
      }
      return {
        store,
        sheet,
        isVerified: verifiedMonths.includes(periodMonth),
        isNewStore: !sheet.id && (!sheet.workbook_json || Object.keys(sheet.workbook_json as object).length === 0),
        seniorityHints,
        salesCheck: { startDate, endDate, erpSalesMinor, tableSalesMinor, diffMinor: tableSalesMinor - erpSalesMinor },
        questions,
      };
    });
  }

  saveMallSheet(actor: ActorContext, storeId: string, periodMonth: string, input: PayrollSheetInput) {
    return this.#saveSheet(actor, "MALL_STORE", storeId, null, periodMonth, input);
  }

  getMallHistory(actor: ActorContext, storeId: string, beforeMonth: string, limit = 6) {
    if (!PERIOD_RE.test(beforeMonth)) throw new DomainError("INVALID_INPUT", "月份格式应为 YYYY-MM");
    const safeLimit = Math.min(Math.max(1, Math.trunc(Number(limit) || 6)), 12);
    return this.#run(actor, async q => {
      const rows = (await q(`SELECT s.period_month, s.title, s.workbook_json,
                  COUNT(e.id)::int AS staff_count,
                  COALESCE(SUM(e.actual_sales_minor), 0)::bigint AS sales_minor,
                  COALESCE(SUM(e.net_pay_minor), 0)::bigint AS net_minor
           FROM naijue_erp.payroll_sheet s
           LEFT JOIN naijue_erp.payroll_entry e ON e.sheet_id = s.id
           WHERE s.entity_type = 'MALL_STORE' AND s.store_id = $1::uuid AND s.period_month <= $2
           GROUP BY s.id
           ORDER BY s.period_month DESC
           LIMIT $3`, [storeId, beforeMonth, safeLimit + 1])).rows;
      const hasMore = rows.length > safeLimit;
      const items = rows.slice(0, safeLimit).map(r => ({
        periodMonth: String(r.period_month),
        title: String(r.title ?? ""),
        workbookJson: r.workbook_json,
        staffCount: Number(r.staff_count ?? 0),
        salesMinor: toIntMinor(r.sales_minor),
        netMinor: toIntMinor(r.net_minor),
      }));
      return { items, hasMore };
    });
  }

  getWarehouseSheet(actor: ActorContext, employeeId: string, options: WarehouseOptions = {}) {
    return this.#run(actor, async q => {
      const { type, period, employee: id, annual } = warehouseTarget(employeeId, options);
      const employee = id ? await warehouseEmployee(q,id,type) : { name: "仓库固定薪资" };
      const years = annual ? (await q(`SELECT period_month FROM naijue_erp.payroll_sheet WHERE entity_type='WAREHOUSE_PERSON'
        AND employee_id=$1 AND period_month <> 'ALL'
        UNION SELECT left(en.period_month,4) FROM naijue_erp.payroll_entry en JOIN naijue_erp.payroll_sheet s ON s.id=en.sheet_id
        WHERE s.employee_id=$1 AND s.period_month='ALL'`,[id])).rows.map(r => String(r.period_month)) : [];
      const availableYears = [...new Set([period,...years])].sort().reverse();
      let sheet = (await q(`SELECT * FROM naijue_erp.payroll_sheet WHERE entity_type=$1 AND employee_id IS NOT DISTINCT FROM $2::uuid
        AND (period_month=$3 OR ($4 AND period_month='ALL')) ORDER BY period_month LIMIT 1`,[type,id,period,annual])).rows[0];
      if (!sheet) {
        let book: unknown = annual ? annualBook(period,("kind" in employee && employee.kind === "WAREHOUSE_HOURLY")) : timesheetBook(period);
        if (!id) {
          const prior = (await q(`SELECT workbook_json FROM naijue_erp.payroll_sheet WHERE entity_type='WAREHOUSE_FIXED'
            AND period_month<$1 ORDER BY period_month DESC LIMIT 1`,[period])).rows[0];
          book = prior?.workbook_json ?? fixedBook(new Map((await q(`SELECT e.name,COALESCE((SELECT net_pay_minor FROM naijue_erp.payroll_entry
            WHERE employee_id=e.id AND store_id IS NULL AND period_month<=$1 ORDER BY period_month DESC LIMIT 1),e.base_salary_minor) AS salary
            FROM naijue_erp.payroll_employee e WHERE kind<>'MALL' AND name=ANY($2::text[])`,[period,WAREHOUSE_FIXED_NAMES])).rows.map(e => [String(e.name),Number(e.salary)/100])));
        }
        sheet = { id:null, entity_type:type, employee_id:id, period_month:period, title:employee.name, workbook_json:book, column_meta_json:[], version:0, verified_months:[] };
      }
      const questions = sheet.id ? (await q("SELECT * FROM naijue_erp.payroll_cell_question WHERE sheet_id=$1 ORDER BY created_at DESC",[sheet.id])).rows : [];
      return { employee, sheet, availableYears, verifiedMonths: sheet.verified_months, questions };
    });
  }
  getWarehouseHistory(actor: ActorContext, input: WarehouseHistory) {
    return this.#run(actor, async q => {
      const { type, period, employee, annual } = warehouseTarget(input.employeeId,{mode:input.mode,periodMonth:input.beforePeriod});
      if (!input.mode || !input.beforePeriod) throw new DomainError("INVALID_INPUT","请选择历史期间");
      if (employee) await warehouseEmployee(q,employee,type);
      const limit = Math.min(6, Math.max(1, Math.trunc(Number(input.limit)) || 6));
      const rows = (await q(`SELECT s.period_month AS "periodMonth",s.title,s.workbook_json AS "workbookJson",
          COUNT(DISTINCT en.employee_id)::int AS "staffCount", COALESCE(SUM(en.net_pay_minor),0)::bigint AS "netMinor"
        FROM naijue_erp.payroll_sheet s LEFT JOIN naijue_erp.payroll_entry en ON en.sheet_id=s.id
        WHERE s.entity_type=$1 AND s.employee_id IS NOT DISTINCT FROM $2::uuid AND s.period_month ${annual ? "<" : "<="} $3
        AND s.period_month <> 'ALL' GROUP BY s.id ORDER BY s.period_month DESC LIMIT $4`,[type,employee,period,limit+1])).rows;
      return { items: rows.slice(0,limit).map(r => ({...r,netMinor:Number(r.netMinor)})), hasMore: rows.length>limit };
    });
  }
  saveWarehouseSheet(actor: ActorContext, employeeId: string, input: PayrollSheetInput) {
    const { type, employee, period } = warehouseTarget(employeeId,input);
    return this.#saveSheet(actor,type,null,employee,period,input);
  }
  #saveSheet(
    actor: ActorContext,
    entityType: string,
    storeId: string | null,
    employeeId: string | null,
    periodMonth: string,
    input: PayrollSheetInput,
  ) {
    return this.#run(actor, async (q, accountId) => {
      const workbookJson = (input.workbookJson ?? input.workbook ?? {}) as Record<string, unknown>;
      const columnMeta = Array.isArray(input.columnMeta) ? input.columnMeta : [];
      const emp = employeeId ? await warehouseEmployee(q,employeeId,entityType) : null;
      const existing = (await q(`SELECT id,version,verified_months FROM naijue_erp.payroll_sheet WHERE entity_type=$1
        AND store_id IS NOT DISTINCT FROM $2::uuid AND employee_id IS NOT DISTINCT FROM $3::uuid AND period_month=$4 FOR UPDATE`,
        [entityType,storeId,employeeId,periodMonth])).rows[0];
      const legacy = !existing && entityType === "WAREHOUSE_PERSON" ? (await q(`SELECT id,verified_months FROM naijue_erp.payroll_sheet
        WHERE employee_id=$1 AND period_month='ALL' FOR UPDATE`,[employeeId])).rows[0] : null;
      const previous = existing?.verified_months ?? legacy?.verified_months;
      const prevVerified: string[] = Array.isArray(previous) ? previous.map(String).filter(m => !legacy || m.startsWith(periodMonth)) : [];
      const verifiedSet = new Set(prevVerified);
      const targetYm = typeof input.verifiedMonth === "string" && PERIOD_RE.test(input.verifiedMonth)
        ? input.verifiedMonth
        : (PERIOD_RE.test(periodMonth) ? periodMonth : null);
      if (targetYm && !targetYm.startsWith(periodMonth)) throw new DomainError("INVALID_INPUT","核对月份与工资表不符");
      if (typeof input.isVerified === "boolean" && targetYm) {
        if (input.isVerified) verifiedSet.add(targetYm);
        else verifiedSet.delete(targetYm);
      }
      const nextVerifiedMonths = [...verifiedSet].sort();

      let sheetId: string;
      let nextVersion: number;
      if (existing) {
        if (input.version !== undefined && Number(existing.version) !== Number(input.version)) {
          throw new DomainError("VERSION_CONFLICT", "工资表已被其他人更新，请刷新后重试");
        }
        sheetId = String(existing.id);
        nextVersion = Number(existing.version) + 1;
        await q(`UPDATE naijue_erp.payroll_sheet
           SET workbook_json = $2::jsonb, column_meta_json = $3::jsonb, version = $4, verified_months = $5::jsonb, updated_by_account_id = $6::uuid, updated_at = now()
           WHERE id = $1::uuid`, [sheetId, JSON.stringify(workbookJson), JSON.stringify(columnMeta), nextVersion, JSON.stringify(nextVerifiedMonths), accountId]);
      } else {
        sheetId = randomUUID();
        nextVersion = 1;
        let title = `仓库固定薪资 ${periodMonth}`;
        if (entityType === "MALL_STORE" && storeId) {
          const st = (await q(`SELECT name FROM naijue_erp.payroll_store_profile WHERE id = $1::uuid`, [storeId])).rows[0];
          title = `${st?.name ?? "门店"} ${periodMonth}`;
        } else if (emp) title = `${emp.name} ${periodMonth} ${entityType === "WAREHOUSE_TIMESHEET" ? "计时出勤表" : "工资表"}`;
        await q(`INSERT INTO naijue_erp.payroll_sheet (id, entity_type, store_id, employee_id, period_month, title, workbook_json, column_meta_json, version, verified_months, updated_by_account_id)
           VALUES ($1::uuid, $2, $3::uuid, $4::uuid, $5, $6, $7::jsonb, $8::jsonb, 1, $9::jsonb, $10::uuid)`, [sheetId, entityType, storeId, employeeId, periodMonth, title, JSON.stringify(workbookJson), JSON.stringify(columnMeta), JSON.stringify(nextVerifiedMonths), accountId]);
      }

      if (entityType === "MALL_STORE" && storeId && input.saveAsTemplate) {
        await q(`UPDATE naijue_erp.payroll_store_profile SET default_template_json = $2::jsonb, updated_by_account_id = $3::uuid, updated_at = now() WHERE id = $1::uuid`, [storeId, JSON.stringify(workbookJson), accountId]);
      }

      if (entityType === "WAREHOUSE_TIMESHEET") return { sheetId, version:nextVersion, savedEntries:0 };
      if (!storeId && !Array.isArray(input.entries)) throw new DomainError("INVALID_INPUT","缺少工资明细");
      const annual = entityType === "WAREHOUSE_PERSON";
      if (legacy) await q("UPDATE naijue_erp.payroll_cell_question SET sheet_id=$1 WHERE sheet_id=$2 AND left(period_month,4)=$3",[sheetId,legacy.id,periodMonth]);
      if (input.isVerified === true && targetYm) await q(`UPDATE naijue_erp.payroll_cell_question SET status='RESOLVED', resolution_note=CASE WHEN COALESCE(resolution_note,'')='' THEN '核对完成自动解决' ELSE resolution_note END, resolved_by_account_id=$2::uuid, resolved_at=now() WHERE sheet_id=$1::uuid AND status='OPEN' AND ($3::text IS NULL OR period_month IS NULL OR period_month=$3)`, [sheetId, accountId, annual ? targetYm : null]);
      if (!storeId) await q(`DELETE FROM naijue_erp.payroll_entry en USING naijue_erp.payroll_sheet s
        WHERE en.sheet_id=s.id AND s.entity_type='WAREHOUSE_PERSON' AND s.period_month='ALL'
        AND (($1::uuid IS NOT NULL AND s.employee_id=$1 AND left(en.period_month,4)=$2)
          OR ($1 IS NULL AND en.period_month=$2 AND s.employee_id IN (SELECT id FROM naijue_erp.payroll_employee WHERE kind<>'MALL' AND name=ANY($3::text[]))))`,[employeeId,periodMonth,WAREHOUSE_FIXED_NAMES]);
      const entries = Array.isArray(input.entries) ? input.entries : [];
      await q(`DELETE FROM naijue_erp.payroll_entry WHERE sheet_id = $1::uuid`, [sheetId]);

      let storeNameSnap = "";
      if (storeId) {
        const st = (await q(`SELECT name FROM naijue_erp.payroll_store_profile WHERE id = $1::uuid`, [storeId])).rows[0];
        storeNameSnap = String(st?.name ?? "");
      }
      const readEmployees = async () => (await q(`SELECT id,name FROM naijue_erp.payroll_employee WHERE (kind='MALL')=$1`, [!!storeId])).rows;
      const empRows = annual ? [] : await readEmployees();
      const byName = (rows: typeof empRows) => new Map(rows.map(e => [String(e.name).trim(), String(e.id)]));
      const entryName = (e: typeof entries[number]) => String(e.employeeNameSnapshot ?? e.employeeName ?? "").trim();
      let empByName = byName(empRows);
      if (storeId && entries.map(entryName).some(name => name && !empByName.has(name))) {
        await this.#syncHalls(q);
        await this.#syncMallStaff(q);
        empByName = byName(await readEmployees());
      }
      const seen = new Set<string>();
      let savedEntries = 0;
      for (let i = 0; i < entries.length; i++) {
        const e = entries[i]!;
        const entryPeriod = entityType === "WAREHOUSE_PERSON" ? String(e.periodMonth ?? "").trim() : periodMonth;
        if (!PERIOD_RE.test(entryPeriod) || (annual && !entryPeriod.startsWith(periodMonth))) throw new DomainError("INVALID_INPUT","工资月份与所选年份不符");
        const empName = entityType === "WAREHOUSE_PERSON" ? String(emp?.name) : entryName(e);
        if (!empName) continue;
        const resolvedEmpId = entityType === "WAREHOUSE_PERSON" ? employeeId : (empByName.get(empName) ?? null);
        if (!storeId && !Number.isSafeInteger(e.netPayMinor)) throw new DomainError("INVALID_INPUT","实付金额无效");
        const key = annual ? entryPeriod : empName;
        if (!storeId && (seen.has(key) || !resolvedEmpId || (!annual && (!WAREHOUSE_FIXED_NAMES.includes(empName) || empRows.filter(x => x.name === empName).length !== 1))))
          throw new DomainError("INVALID_INPUT","仓库人员或月份重复、无效");
        seen.add(key); savedEntries++;
        const workDays = e.workDays !== undefined && e.workDays !== null && Number.isFinite(Number(e.workDays)) ? Number(e.workDays) : null;
        await q(`INSERT INTO naijue_erp.payroll_entry
           (id, sheet_id, period_month, store_id, employee_id, employee_name_snapshot, store_name_snapshot, work_days, actual_sales_minor, net_pay_minor, row_order, row_ref)
           VALUES ($1::uuid, $2::uuid, $3, $4::uuid, $5::uuid, $6, $7, $8, $9, $10, $11, $12)`,
          [randomUUID(), sheetId, entryPeriod, storeId, resolvedEmpId, empName, storeNameSnap || "仓库", workDays, toIntMinor(e.actualSalesMinor), toIntMinor(e.netPayMinor), i, String(e.rowRef ?? `R${i + 3}`)]);
      }

      if (!storeId && !annual && !savedEntries) throw new DomainError("INVALID_INPUT","固定薪资表缺少有效人员");
      return { sheetId, version: nextVersion, savedEntries };
    });
  }

  getHallSalesDetail(actor: ActorContext, storeId: string, periodMonth: string) {
    return this.#run(actor, async q => {
      const store = (await q(`SELECT id, hall_id, name, cycle_type, cycle_start_day, cycle_end_day FROM naijue_erp.payroll_store_profile WHERE id = $1::uuid`, [storeId])).rows[0];
      if (!store) throw new DomainError("PAYROLL_NOT_FOUND", "未找到门店");
      const { startDate, endDate } = resolveSettlementDateRange(
        periodMonth,
        (store.cycle_type === "CUSTOM_DAY_RANGE" ? "CUSTOM_DAY_RANGE" : "NATURAL_MONTH"),
        Number(store.cycle_start_day ?? 1),
        Number(store.cycle_end_day ?? 31),
      );
      if (!store.hall_id) return { storeName: store.name, startDate, endDate, totalNetMinor: 0, byDay: [], byStaff: [] };

      const byDay = (await q(`SELECT to_char(business_date, 'YYYY-MM-DD') AS business_date,
                  COUNT(*)::int AS doc_count,
                  COALESCE(SUM(net_due), 0)::text AS net_amount
           FROM naijue_erp.sales_header
           WHERE status = 'APPROVED' AND hall_id = $1::uuid AND business_date BETWEEN $2::date AND $3::date
           GROUP BY business_date
           ORDER BY business_date DESC`, [store.hall_id, startDate, endDate])).rows.map(r => ({ businessDate: String(r.business_date), docCount: Number(r.doc_count), netMinor: toMinorFromYuan(r.net_amount) }));

      const byStaff = (await q(`SELECT COALESCE(st.name, '未指定开单人') AS staff_name,
                  COUNT(*)::int AS doc_count,
                  COALESCE(SUM(h.net_due), 0)::text AS net_amount
           FROM naijue_erp.sales_header h
           LEFT JOIN naijue_erp.staff st ON st.id = COALESCE(h.salesperson_id, h.responsible_staff_id, h.created_by_staff_id)
           WHERE h.status = 'APPROVED' AND h.hall_id = $1::uuid AND h.business_date BETWEEN $2::date AND $3::date
           GROUP BY COALESCE(st.name, '未指定开单人')
           ORDER BY SUM(h.net_due) DESC`, [store.hall_id, startDate, endDate])).rows.map(r => ({ staffName: String(r.staff_name), docCount: Number(r.doc_count), netMinor: toMinorFromYuan(r.net_amount) }));

      const totalNetMinor = byDay.reduce((a, b) => a + b.netMinor, 0);
      return { storeName: store.name, startDate, endDate, totalNetMinor, byDay, byStaff };
    });
  }

  updateStoreSettings(actor: ActorContext, storeId: string, input: PayrollQuery) {
    return this.#run(actor, async (q, accountId) => {
      if (typeof input.copyTemplateFromStoreId === "string" && input.copyTemplateFromStoreId) {
        const src = (await q(`SELECT default_template_json FROM naijue_erp.payroll_store_profile WHERE id = $1::uuid`, [input.copyTemplateFromStoreId])).rows[0];
        if (src?.default_template_json) {
          await q(`UPDATE naijue_erp.payroll_store_profile SET default_template_json = $2::jsonb, updated_by_account_id = $3::uuid, updated_at = now() WHERE id = $1::uuid`, [storeId, JSON.stringify(src.default_template_json), accountId]);
        }
      }
      await q(`UPDATE naijue_erp.payroll_store_profile
         SET cycle_type = COALESCE($2, cycle_type),
             cycle_start_day = COALESCE($3::smallint, cycle_start_day),
             cycle_end_day = COALESCE($4::smallint, cycle_end_day),
             days_mode = COALESCE($5, days_mode),
             updated_by_account_id = $6::uuid,
             updated_at = now()
         WHERE id = $1::uuid`, [storeId, input.cycleType ?? null, input.cycleStartDay ?? null, input.cycleEndDay ?? null, input.daysMode ?? null, accountId]);
      return { ok: true };
    });
  }

  upsertQuestion(actor: ActorContext, input: PayrollQuery) {
    return this.#run(actor, async (q, accountId) => {
      if (typeof input.id === "string" && input.id) {
        await q(`UPDATE naijue_erp.payroll_cell_question SET question_note = $2 WHERE id = $1::uuid`, [input.id, String(input.questionNote ?? "")]);
        return { id: input.id };
      }
      const id = randomUUID();
      await q(`INSERT INTO naijue_erp.payroll_cell_question (id, sheet_id, period_month, cell_ref, row_label, col_label, question_note, status, created_by_account_id)
         VALUES ($1::uuid, $2::uuid, $3, $4, $5, $6, $7, 'OPEN', $8::uuid)`,
          [id, input.sheetId, input.periodMonth ?? null, String(input.cellRef ?? "A1"), String(input.rowLabel ?? ""), String(input.colLabel ?? ""), String(input.questionNote ?? ""), accountId]);
      return { id };
    });
  }

  resolveQuestion(actor: ActorContext, questionId: string, resolutionNote: string) {
    return this.#run(actor, async (q, accountId) => {
      await q(`UPDATE naijue_erp.payroll_cell_question
         SET status = 'RESOLVED', resolution_note = $2, resolved_by_account_id = $3::uuid, resolved_at = now()
         WHERE id = $1::uuid`, [questionId, String(resolutionNote ?? ""), accountId]);
      return { ok: true };
    });
  }

  async #computeMonthSplits(q: PgQuery, periodMonth: string) {
    const config = await this.#getConfig(q);
    const entries = (await q(`SELECT en.employee_name_snapshot, en.store_name_snapshot, en.net_pay_minor,
           COALESCE(en.employee_id, mall.id) AS employee_id FROM naijue_erp.payroll_entry en
         LEFT JOIN naijue_erp.payroll_employee mall ON en.employee_id IS NULL AND en.store_id IS NOT NULL
           AND mall.kind='MALL' AND mall.name=btrim(en.employee_name_snapshot)
         WHERE en.period_month = $1
           AND net_pay_minor <> 0
           AND employee_name_snapshot !~ '^(底薪|养老社保|社保|销售奖励|福利费|加班工资|其他工资|垫付费用|其他奖励|活动/裤边|合计|小计|备注|说明|招聘)'
         ORDER BY store_name_snapshot, row_order`, [periodMonth])).rows;
    const employees = (await q(`SELECT * FROM naijue_erp.payroll_employee`)).rows;
    const rawOverrides = (await q(`SELECT employee_id, public_6385_minor, public_5733_minor, bank_remark, is_manual_override, paid_accounts
               FROM naijue_erp.payroll_payment_split WHERE period_month = $1 AND is_legacy_summary = false`, [periodMonth])).rows;
    const overrides = rawOverrides.map(o => ({
      employeeId: String(o.employee_id),
      paidAccounts: normalizePaidAccounts(o.paid_accounts),
      ...(o.is_manual_override === true ? {
        public6385Minor: toIntMinor(o.public_6385_minor),
        public5733Minor: toIntMinor(o.public_5733_minor),
        bankRemark: String(o.bank_remark ?? ""),
      } : {}),
    }));
    const splits = computePaymentSplits(entries as never, employees as never, config, overrides);
    return { config, entries, employees, splits };
  }

  getMonthlySummary(actor: ActorContext, periodMonth: string) {
    return this.#run(actor, async q => {
      const { config, splits } = await this.#computeMonthSplits(q, periodMonth);
      const totals = { payableMinor: 0, public6385Minor: 0, public5733Minor: 0, private4203Minor: 0, private4861Minor: 0, private8547Minor: 0, private6877Minor: 0, otherPrivateMinor: 0 };
      for (const key of Object.keys(totals) as (keyof typeof totals)[]) totals[key] = splits.reduce((sum, row) => sum + row[key], 0);
      const mallProg = (await q(`SELECT COUNT(*)::int AS total_open,
                  COUNT(*) FILTER (WHERE COALESCE(ps.verified_months ? $1, false))::int AS verified_open
           FROM naijue_erp.payroll_store_profile p
           LEFT JOIN naijue_erp.payroll_sheet ps
             ON ps.entity_type = 'MALL_STORE' AND ps.store_id = p.id AND ps.period_month = $1
           WHERE p.status = 'OPEN'`, [periodMonth])).rows[0];
      const whProg = (await q(`SELECT count(*)::int AS total_active,count(*) FILTER (WHERE verified)::int AS verified_active FROM (
        SELECT (SELECT verified_months ? $1 FROM naijue_erp.payroll_sheet WHERE entity_type='WAREHOUSE_PERSON' AND employee_id=e.id
          AND period_month IN (left($1,4),'ALL') ORDER BY period_month LIMIT 1) AS verified
        FROM naijue_erp.payroll_employee e WHERE kind<>'MALL' AND employment_status='ACTIVE' AND NOT(name=ANY($2::text[]))
        UNION ALL SELECT EXISTS(SELECT FROM naijue_erp.payroll_sheet WHERE entity_type='WAREHOUSE_FIXED' AND period_month=$1 AND verified_months ? $1)
      ) active`,[periodMonth,WAREHOUSE_FIXED_NAMES])).rows[0];
      return {
        periodMonth, config, splits, totals, printRows: splits,
        progress: {
          verifiedMallCount: Number(mallProg?.verified_open ?? 0),
          totalOpenMallCount: Number(mallProg?.total_open ?? 0),
          verifiedWhCount: Number(whProg?.verified_active ?? 0),
          totalActiveWhCount: Number(whProg?.total_active ?? 0),
        },
      };
    });
  }

  togglePaymentPaid(actor: ActorContext, periodMonth: string, input: PayrollQuery) {
    return this.#run(actor, async (q, accountId) => {
      const empId = typeof input.employeeId === "string" ? input.employeeId : "";
      if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(empId) || !PERIOD_RE.test(periodMonth))
        throw new DomainError("INVALID_INPUT", "员工或工资月份无效");
      const accounts = normalizePaidAccounts(input.accounts ?? [input.account]);
      if (!accounts.length) throw new DomainError("INVALID_INPUT", "请选择有效付款账户");
      // Serialize even the first two toggles when no split row exists yet.
      const emp = (await q("SELECT name FROM naijue_erp.payroll_employee WHERE id = $1::uuid FOR NO KEY UPDATE", [empId])).rows[0];
      if (!emp) throw new DomainError("PAYROLL_NOT_FOUND", "未找到员工");
      const current = (await q(`SELECT paid_accounts FROM naijue_erp.payroll_payment_split
        WHERE period_month = $1 AND employee_id = $2::uuid AND is_legacy_summary = false`, [periodMonth, empId])).rows[0];
      const paid = new Set(normalizePaidAccounts(current?.paid_accounts));
      for (const account of accounts) {
        if (Boolean(input.paid)) paid.add(account);
        else paid.delete(account);
      }
      const nextPaidAccounts = [...paid];
      await q(`INSERT INTO naijue_erp.payroll_payment_split
        (id, period_month, employee_id, employee_name_snapshot, paid_accounts, is_manual_override, is_legacy_summary, updated_by_account_id)
        VALUES ($1::uuid, $2, $3::uuid, $4, $5::jsonb, false, false, $6::uuid)
        ON CONFLICT (period_month, employee_id) WHERE is_legacy_summary = false AND employee_id IS NOT NULL
        DO UPDATE SET paid_accounts = EXCLUDED.paid_accounts, updated_by_account_id = EXCLUDED.updated_by_account_id, updated_at = now()`,
        [randomUUID(), periodMonth, empId, emp.name, JSON.stringify(nextPaidAccounts), accountId]);
      return { ok: true, employeeId: empId, paidAccounts: nextPaidAccounts };
    });
  }

  savePaymentOverride(actor: ActorContext, periodMonth: string, input: PayrollQuery) {
    return this.#run(actor, async (q, accountId) => {
      const empId = String(input.employeeId ?? "");
      if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(empId)) {
        throw new DomainError("INVALID_INPUT", "该员工尚未在员工管理建档，请先建档后再单独调整对公金额");
      }
      const emp = (await q(`SELECT name FROM naijue_erp.payroll_employee WHERE id = $1::uuid`, [empId])).rows[0];
      const remark = input.bankRemark === undefined ? null : String(input.bankRemark ?? "");
      await q(`INSERT INTO naijue_erp.payroll_payment_split
         (id, period_month, employee_id, employee_name_snapshot, public_6385_minor, public_5733_minor, bank_remark, is_manual_override, is_legacy_summary, updated_by_account_id)
         VALUES ($1::uuid, $2, $3::uuid, $4, $5, $6, COALESCE($7::text,''), true, false, $8::uuid)
         ON CONFLICT (period_month, employee_id) WHERE is_legacy_summary = false AND employee_id IS NOT NULL
         DO UPDATE SET public_6385_minor = EXCLUDED.public_6385_minor, public_5733_minor = EXCLUDED.public_5733_minor, bank_remark = COALESCE($7::text, payroll_payment_split.bank_remark), is_manual_override = true, updated_by_account_id = EXCLUDED.updated_by_account_id, updated_at = now()`, [randomUUID(), periodMonth, empId, String(emp?.name ?? input.employeeName ?? ""), toIntMinor(input.public6385Minor), toIntMinor(input.public5733Minor), remark, accountId]);
      return { ok: true };
    });
  }

  updateGlobalConfig(actor: ActorContext, input: PayrollQuery) {
    return this.#run(actor, async (q, accountId) => {
      await q(`UPDATE naijue_erp.payroll_config
         SET public_cap_minor = COALESCE($1::bigint, public_cap_minor),
             updated_by_account_id = $2::uuid,
             updated_at = now()
         WHERE id = 1`, [input.publicCapMinor ?? null, accountId]);
      return this.#getConfig(q);
    });
  }

  getFinanceExportPreview(actor: ActorContext, periodMonth: string) {
    return this.#run(actor, async q => {
      await q("SET LOCAL work_mem = '64MB'");
      const { employees, splits } = await this.#computeMonthSplits(q, periodMonth);
      const rawOv = (await q(`SELECT * FROM naijue_erp.payroll_finance_override WHERE period_month = $1`, [periodMonth])).rows;
      const overrides = rawOv.map(r => ({
        employeeId: String(r.employee_id),
        commMinor: toIntMinor(r.comm_minor),
        pensionMinor: toIntMinor(r.pension_minor),
        medicalMinor: toIntMinor(r.medical_minor),
        unemploymentMinor: toIntMinor(r.unemployment_minor),
        extraSocialMinor: toIntMinor(r.extra_social_minor),
        taxMinor: toIntMinor(r.tax_minor),
        note: String(r.note ?? ""),
      }));
      const rows = computeFinanceExportRows(splits, employees as never, overrides);
      return {
        periodMonth,
        dilan: rows.filter(r => r.companyEntity === "DILAN"),
        naijue: rows.filter(r => r.companyEntity === "NAIJUE"),
      };
    });
  }

  saveFinanceOverride(actor: ActorContext, periodMonth: string, input: PayrollQuery) {
    return this.#run(actor, async (q, accountId) => {
      const empId = String(input.employeeId ?? "");
      await q(`INSERT INTO naijue_erp.payroll_finance_override
         (id, period_month, employee_id, company_entity, comm_minor, pension_minor, medical_minor, unemployment_minor, extra_social_minor, tax_minor, note, updated_by_account_id)
         VALUES ($1::uuid, $2, $3::uuid, $4, $5, $6, $7, $8, $9, $10, $11, $12::uuid)
         ON CONFLICT (period_month, employee_id)
         DO UPDATE SET comm_minor = EXCLUDED.comm_minor, pension_minor = EXCLUDED.pension_minor, medical_minor = EXCLUDED.medical_minor,
                       unemployment_minor = EXCLUDED.unemployment_minor, extra_social_minor = EXCLUDED.extra_social_minor,
                       tax_minor = EXCLUDED.tax_minor, note = EXCLUDED.note, updated_by_account_id = EXCLUDED.updated_by_account_id, updated_at = now()`,
          [randomUUID(), periodMonth, empId, input.companyEntity === "DILAN" ? "DILAN" : "NAIJUE", toIntMinor(input.commMinor), toIntMinor(input.pensionMinor), toIntMinor(input.medicalMinor), toIntMinor(input.unemploymentMinor), toIntMinor(input.extraSocialMinor), toIntMinor(input.taxMinor), String(input.note ?? ""), accountId]);
      if (input.applyToEmployeeDefault) {
        await q(`UPDATE naijue_erp.payroll_employee
           SET default_comm_minor = $2, default_pension_minor = $3, default_medical_minor = $4,
               default_unemployment_minor = $5, default_extra_social_minor = $6, default_tax_minor = $7,
               updated_by_account_id = $8::uuid, updated_at = now()
           WHERE id = $1::uuid`, [empId, toIntMinor(input.commMinor), toIntMinor(input.pensionMinor), toIntMinor(input.medicalMinor), toIntMinor(input.unemploymentMinor), toIntMinor(input.extraSocialMinor), toIntMinor(input.taxMinor), accountId]);
      }
      return { ok: true };
    });
  }

  listEmployees(actor: ActorContext, filter: PayrollQuery) {
    return this.#run(actor, async q => {
      await this.#syncHalls(q);
      await this.#syncMallStaff(q);
      const storeId = typeof filter.storeId === "string" && filter.storeId && filter.storeId !== "__WAREHOUSE__" ? filter.storeId : null;
      const warehouseOnly = filter.storeId === "__WAREHOUSE__";
      const status = filter.status === "ACTIVE" || filter.status === "LEFT" ? filter.status : null;
      const kw = typeof filter.keyword === "string" && filter.keyword.trim() ? `%${filter.keyword.trim()}%` : null;
      return (await q(`SELECT e.*, p.name AS store_name,
                  (e.staff_id IS NOT NULL) AS staff_linked,
                  EXISTS(SELECT 1 FROM naijue_erp.user_account ua WHERE ua.staff_id = e.staff_id) AS has_login_account
           FROM naijue_erp.payroll_employee e
           LEFT JOIN naijue_erp.payroll_store_profile p ON p.id = e.current_store_id
           WHERE trim(e.name) <> '姓名'
             AND ($1::uuid IS NULL OR e.current_store_id = $1::uuid)
             AND ($2::boolean = false OR e.kind IN ('WAREHOUSE_FULLTIME', 'WAREHOUSE_HOURLY'))
             AND ($3::text IS NULL OR e.employment_status = $3)
             AND ($4::text IS NULL OR e.name ILIKE $4 OR COALESCE(p.name, '') ILIKE $4 OR COALESCE(e.bank_account_no, '') ILIKE $4)
           ORDER BY e.employment_status, e.sort_order, e.name`, [storeId, warehouseOnly, status, kw])).rows;
    });
  }

  upsertEmployee(actor: ActorContext, input: PayrollQuery) {
    return this.#run(actor, async (q, accountId) => {
      const id = typeof input.id === "string" && input.id ? input.id : randomUUID();
      await q(`INSERT INTO naijue_erp.payroll_employee
         (id, name, current_store_id, kind, employment_status, default_pay_account, overflow_pay_account, bank_account_no, bank_name, id_card, phone, is_retired, default_comm_minor, default_pension_minor, default_medical_minor, default_unemployment_minor, default_extra_social_minor, default_tax_minor, note, updated_by_account_id, custom_public_cap_minor)
         VALUES ($1::uuid, $2, $3::uuid, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19, $20::uuid, $21)
         ON CONFLICT (id) DO UPDATE SET
           name = EXCLUDED.name, current_store_id = EXCLUDED.current_store_id, kind = EXCLUDED.kind,
           employment_status = EXCLUDED.employment_status, default_pay_account = EXCLUDED.default_pay_account,
           overflow_pay_account = EXCLUDED.overflow_pay_account, custom_public_cap_minor = EXCLUDED.custom_public_cap_minor,
           bank_account_no = EXCLUDED.bank_account_no, bank_name = EXCLUDED.bank_name, id_card = EXCLUDED.id_card,
           phone = EXCLUDED.phone, is_retired = EXCLUDED.is_retired, default_comm_minor = EXCLUDED.default_comm_minor,
           default_pension_minor = EXCLUDED.default_pension_minor, default_medical_minor = EXCLUDED.default_medical_minor,
           default_unemployment_minor = EXCLUDED.default_unemployment_minor, default_extra_social_minor = EXCLUDED.default_extra_social_minor,
           default_tax_minor = EXCLUDED.default_tax_minor, note = EXCLUDED.note, updated_by_account_id = EXCLUDED.updated_by_account_id, updated_at = now()`,
          [id, String(input.name ?? "").trim(), input.currentStoreId || null, String(input.kind ?? "MALL"), String(input.employmentStatus ?? "ACTIVE"), String(input.defaultPayAccount ?? "PRIVATE_4203"), String(input.overflowPayAccount ?? "PRIVATE_4203"), String(input.bankAccountNo ?? ""), String(input.bankName ?? ""), String(input.idCard ?? ""), String(input.phone ?? ""), Boolean(input.isRetired), toIntMinor(input.defaultCommMinor ?? 30000), toIntMinor(input.defaultPensionMinor), toIntMinor(input.defaultMedicalMinor), toIntMinor(input.defaultUnemploymentMinor), toIntMinor(input.defaultExtraSocialMinor), toIntMinor(input.defaultTaxMinor), String(input.note ?? ""), accountId,
           input.customPublicCapMinor === null || input.customPublicCapMinor === undefined || input.customPublicCapMinor === "" ? null : toIntMinor(input.customPublicCapMinor)]);
      return { id };
    });
  }

  getEmployeeHistory(actor: ActorContext, employeeId: string) {
    return this.#run(actor, async q => {
      const entries = (await q(`SELECT id, period_month, store_name_snapshot, work_days, actual_sales_minor, net_pay_minor
           FROM naijue_erp.payroll_entry
           WHERE employee_id = $1::uuid
           ORDER BY period_month DESC, row_order ASC`, [employeeId])).rows;
      const totalNetMinor = entries.reduce((acc, r) => acc + toIntMinor(r.net_pay_minor), 0);
      return { employeeId, totalNetMinor, entries };
    });
  }

  getFullExportData(actor: ActorContext, periodMonth?: string) {
    return this.#run(actor, async q => {
      await q("SET LOCAL work_mem = '64MB'");
      const rows = (await q(`SELECT s.id, s.title, s.period_month, COALESCE(p.name, e.name, '工资表') AS sheet_label,
                  COALESCE(jsonb_agg(jsonb_build_object(
                    '月份', en.period_month,
                    '姓名', en.employee_name_snapshot,
                    '上班天数', en.work_days,
                    '实际销售', round(en.actual_sales_minor / 100.0, 2),
                    '实发工资', round(en.net_pay_minor / 100.0, 2)
                  ) ORDER BY en.row_order) FILTER (WHERE en.id IS NOT NULL), '[]'::jsonb) AS entries
           FROM naijue_erp.payroll_sheet s
           LEFT JOIN naijue_erp.payroll_store_profile p ON p.id = s.store_id
           LEFT JOIN naijue_erp.payroll_employee e ON e.id = s.employee_id
           LEFT JOIN naijue_erp.payroll_entry en ON en.sheet_id = s.id
           WHERE s.entity_type <> 'WAREHOUSE_TIMESHEET' AND ($1::text IS NULL OR s.period_month = $1 OR (s.period_month IN ('ALL',left($1,4)) AND en.period_month=$1))
           GROUP BY s.id, p.name, e.name
           ORDER BY sheet_label, s.period_month DESC`, [periodMonth || null])).rows;
      return rows;
    });
  }
}

import type { FastifyPluginAsync } from "fastify";
import type { ActorContext } from "../../../packages/application/src/ports.ts";
import type { PayrollStorePort } from "../../../packages/application/src/payroll-ports.ts";
import { checkedActor } from "../../../packages/application/src/validation-primitives.ts";
import {
  installAuthenticatedPlugin,
  hasUnexpectedQuery,
  isJsonContentType,
  replyUnsupportedMediaType,
  type HttpAuthenticationInput,
} from "./http-plugin-helpers.ts";
import { buildFinancePayrollXlsx, buildOriginalStructureXlsx } from "./payroll-xlsx.ts";

export function createPayrollHttpPlugin(options: {
  readonly authenticate: (i: HttpAuthenticationInput) => Promise<ActorContext | null>;
  readonly store: PayrollStorePort;
}): FastifyPluginAsync {
  return async app => {
    const { getContext } = installAuthenticatedPlugin(app, {
      authenticate: options.authenticate,
      mapActor: a => checkedActor(a, "Invalid payroll actor"),
      abortSignal: true,
      statuses: {
        FORBIDDEN: 403,
        INVALID_INPUT: 400,
        CONFLICT: 409,
        VERSION_CONFLICT: 409,
        PAYROLL_NOT_FOUND: 404,
      },
      authFailureMessage: "Payroll authentication failed",
      missingContextMessage: "Missing payroll context",
      domainErrorMessage: (_c, _s, e) => e.message,
      internalErrorMessage: "工资请求处理失败",
    });

    const post = (path: string, fn: (a: ActorContext, b: any) => Promise<unknown>, bodyLimit?: number) =>
      app.post(path, bodyLimit ? { bodyLimit } : {}, async (req, reply) => {
        if (hasUnexpectedQuery(req.query)) return reply.code(400).send({ error: { code: "INVALID_HTTP_INPUT" } });
        if (!isJsonContentType(req)) return replyUnsupportedMediaType(reply);
        return fn(getContext(req).actor, (req.body ?? {}) as any);
      });

    const SHEET_BODY_LIMIT = 5 * 1024 * 1024;
    post("/payroll/bootstrap", (a, b) => options.store.getBootstrap(a, b.periodMonth, b.autoLatest === true));
    post("/payroll/mall-sheet/query", (a, b) => options.store.getMallSheet(a, b.storeId, b.periodMonth));
    post("/payroll/mall-sheet/history", (a, b) => options.store.getMallHistory(a, b.storeId, b.beforeMonth, b.limit));
    post("/payroll/mall-sheet/save", (a, b) => options.store.saveMallSheet(a, b.storeId, b.periodMonth, b), SHEET_BODY_LIMIT);
    post("/payroll/warehouse-sheet/query", (a, b) => options.store.getWarehouseSheet(a, b.employeeId, b));
    post("/payroll/warehouse-sheet/history", (a, b) => options.store.getWarehouseHistory(a, b));
    post("/payroll/warehouse-sheet/save", (a, b) => options.store.saveWarehouseSheet(a, b.employeeId, b), SHEET_BODY_LIMIT);
    post("/payroll/hall-sales/query", (a, b) => options.store.getHallSalesDetail(a, b.storeId, b.periodMonth));
    post("/payroll/store-settings/save", (a, b) => options.store.updateStoreSettings(a, b.storeId, b));
    post("/payroll/questions/save", (a, b) => options.store.upsertQuestion(a, b));
    post("/payroll/questions/resolve", (a, b) => options.store.resolveQuestion(a, b.questionId, b.resolutionNote));
    post("/payroll/monthly-summary/query", (a, b) => options.store.getMonthlySummary(a, b.periodMonth));
    post("/payroll/payment-override/save", (a, b) => options.store.savePaymentOverride(a, b.periodMonth, b));
    post("/payroll/global-config/save", (a, b) => options.store.updateGlobalConfig(a, b));
    post("/payroll/finance-export/preview", (a, b) => options.store.getFinanceExportPreview(a, b.periodMonth));
    post("/payroll/finance-override/save", (a, b) => options.store.saveFinanceOverride(a, b.periodMonth, b));
    post("/payroll/employees/query", (a, b) => options.store.listEmployees(a, b));
    post("/payroll/employees/save", (a, b) => options.store.upsertEmployee(a, b));
    post("/payroll/employees/history", (a, b) => options.store.getEmployeeHistory(a, b.employeeId));

    app.post("/payroll/export/full", async (req, reply) => {
      if (hasUnexpectedQuery(req.query)) return reply.code(400).send({ error: { code: "INVALID_HTTP_INPUT" } });
      if (!isJsonContentType(req)) return replyUnsupportedMediaType(reply);
      const b = (req.body ?? {}) as any;
      const data = (await options.store.getFullExportData(getContext(req).actor, b.periodMonth)) as any;
      const seenNames = new Set<string>();
      const sheets = Array.isArray(data)
        ? data.map((s: any, idx: number) => {
            const raw = String(s.sheet_label || s.title || s.period_month || `工资表${idx + 1}`).replace(/[\\/*?:[\]]/g, "");
            let candidate = `${raw}_${String(s.period_month || "")}`.replace(/_$/, "").slice(0, 28) || `Sheet${idx + 1}`;
            let seq = 2;
            while (seenNames.has(candidate)) {
              candidate = `${candidate.slice(0, 25)}_${seq++}`;
            }
            seenNames.add(candidate);
            return { name: candidate, rows: Array.isArray(s.entries) ? s.entries : [] };
          })
        : [];
      const buf = buildOriginalStructureXlsx({ sheets });
      const fname = encodeURIComponent(`工资全量备份_${b.periodMonth || "全部"}.xlsx`);
      return reply
        .header("content-type", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet")
        .header("content-disposition", `attachment; filename*=UTF-8''${fname}`)
        .send(buf);
    });

    app.post("/payroll/export/finance", async (req, reply) => {
      if (hasUnexpectedQuery(req.query)) return reply.code(400).send({ error: { code: "INVALID_HTTP_INPUT" } });
      if (!isJsonContentType(req)) return replyUnsupportedMediaType(reply);
      const b = (req.body ?? {}) as any;
      const preview = (await options.store.getFinanceExportPreview(getContext(req).actor, b.periodMonth)) as any;
      const buf = buildFinancePayrollXlsx(String(b.periodMonth || ""), preview);
      const fname = encodeURIComponent(`${b.periodMonth || "当月"}财务工资表.xlsx`);
      return reply
        .header("content-type", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet")
        .header("content-disposition", `attachment; filename*=UTF-8''${fname}`)
        .send(buf);
    });
  };
}

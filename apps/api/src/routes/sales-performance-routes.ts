import type { FastifyInstance } from "fastify";
import type { PgPool } from "../../../../adapters/postgres/src/pg-transactions.ts";
import { PostgresSalesPerformanceStore } from "../../../../adapters/postgres/src/sales-performance-store.ts";
import {
  findDueScheduledPeriods,
} from "../../../../packages/application/src/sales-performance-ports.ts";
import type { RegisteredAuthRoutes } from "./auth-routes.ts";
import { createSalesPerformanceHttpPlugin } from "../sales-performance-http.ts";

export interface SalesPerformanceRoutesOptions {
  readonly pool: PgPool;
  readonly auth: RegisteredAuthRoutes;
  readonly appOrigin: string;
  readonly enableScheduler?: boolean | undefined;
}

const CATCHUP_WINDOW_MINUTES = 120;

export function registerSalesPerformanceRoutes(app: FastifyInstance, input: SalesPerformanceRoutesOptions): void {
  const store = new PostgresSalesPerformanceStore(input.pool, {
    appOrigin: input.appOrigin,
  });

  app.register(createSalesPerformanceHttpPlugin({
    authenticate: input.auth.authenticate,
    store,
  }));

  const schedulerEnabled = input.enableScheduler ?? (process.env.WECOM_REPORT_SCHEDULER_ENABLED === "true");
  if (!schedulerEnabled) return;

  let running = false;
  const tick = async () => {
    if (running) return;
    running = true;
    try {
      const cfg = await store.getRawConfigForScheduler();
      if (!cfg.webhookUrl) return;
      if (!cfg.dailyEnabled && !cfg.weeklyEnabled && !cfg.monthlyEnabled) return;

      const now = new Date();
      const duePeriods = findDueScheduledPeriods(now, cfg.pushTime, {
        dailyEnabled: cfg.dailyEnabled,
        weeklyEnabled: cfg.weeklyEnabled,
        monthlyEnabled: cfg.monthlyEnabled,
      }, CATCHUP_WINDOW_MINUTES);
      for (const period of duePeriods) {
        await store.runScheduledPushIfDue(period, cfg.webhookUrl, cfg.pushTime);
      }
    } catch {
      // Scheduler errors are isolated and will retry on the next 60s tick.
    } finally {
      running = false;
    }
  };

  const timer = setInterval(() => { void tick(); }, 60_000);
  timer.unref();
  app.addHook("onClose", async () => {
    clearInterval(timer);
  });
}

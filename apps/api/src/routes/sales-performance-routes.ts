import { renderWecomMobilePosterPng } from '../wecom-card-renderer.ts';
import type { FastifyInstance } from "fastify";
import type { PgPool } from "../../../../adapters/postgres/src/pg-transactions.ts";
import { PostgresSalesPerformanceStore } from "../../../../adapters/postgres/src/sales-performance-store.ts";
import { findDueScheduledPeriods } from "../../../../packages/application/src/sales-performance-ports.ts";
import type { RegisteredAuthRoutes } from "./auth-routes.ts";
import { createSalesPerformanceHttpPlugin } from "../sales-performance-http.ts";

export interface SalesPerformanceRoutesOptions {
  readonly pool: PgPool; readonly auth: RegisteredAuthRoutes; readonly appOrigin: string; readonly enableScheduler?: boolean | undefined;
  readonly mvccCache?: import("../../../../adapters/postgres/src/mvcc-domain-cache.ts").MvccDomainCache | undefined;
}
const CATCHUP_WINDOW_MINUTES = 120;

function isDefaultSchedulerOrigin(appOrigin: string): boolean {
  try {
    const host = new URL(appOrigin).hostname;
    if (!host || host === "localhost" || /^\d{1,3}(?:\.\d{1,3}){3}$/.test(host) || host.includes(":")) return false;
    return true;
  } catch {
    return false;
  }
}

export function registerSalesPerformanceRoutes(app: FastifyInstance, input: SalesPerformanceRoutesOptions): void {
  const store = new PostgresSalesPerformanceStore(input.pool, { posterRenderer: renderWecomMobilePosterPng, appOrigin: input.appOrigin, mvccCache: input.mvccCache });
  app.register(createSalesPerformanceHttpPlugin({ authenticate: input.auth.authenticate, store }));
  const envFlag = process.env.WECOM_REPORT_SCHEDULER_ENABLED;
  const schedulerEnabled = input.enableScheduler ?? (envFlag === "true" ? true : envFlag === "false" ? false : isDefaultSchedulerOrigin(input.appOrigin));
  if (!schedulerEnabled) return;
  let running = false;
  const tick = async () => {
    if (running) return;
    running = true;
    try {
      const cfg = await store.getRawConfigForScheduler();
      if (!cfg.webhookUrl || (!cfg.dailyEnabled && !cfg.weeklyEnabled && !cfg.monthlyEnabled)) return;
      const duePeriods = findDueScheduledPeriods(new Date(), cfg.pushTime, { dailyEnabled: cfg.dailyEnabled, weeklyEnabled: cfg.weeklyEnabled, monthlyEnabled: cfg.monthlyEnabled, pushDayMode: cfg.pushDayMode }, CATCHUP_WINDOW_MINUTES);
      for (const period of duePeriods) await store.runScheduledPushIfDue(period, cfg.webhookUrl, cfg.pushTime, cfg.pushDayMode);
    } catch { /* Scheduler errors are isolated and will retry on the next 60s tick. */ } finally { running = false; }
  };
  const timer = setInterval(() => { void tick(); }, 60_000);
  timer.unref();
  app.addHook("onReady", async () => { void tick(); });
  app.addHook("onClose", async () => { clearInterval(timer); });
}

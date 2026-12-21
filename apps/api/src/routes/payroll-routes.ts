import type { FastifyInstance } from "fastify";
import type { PgPool } from "../../../../adapters/postgres/src/pg-transactions.ts";
import { PostgresPayrollStore } from "../../../../adapters/postgres/src/payroll-store.ts";
import type { RegisteredAuthRoutes } from "./auth-routes.ts";
import { createPayrollHttpPlugin } from "../payroll-http.ts";
export function registerPayrollRoutes(app: FastifyInstance,input:{readonly pool:PgPool;readonly auth:RegisteredAuthRoutes}):void{app.register(createPayrollHttpPlugin({authenticate:input.auth.authenticate,store:new PostgresPayrollStore(input.pool)}));}

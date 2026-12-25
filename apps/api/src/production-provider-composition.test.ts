import { entityId } from "../../../packages/domain/src/values.ts";
import test from "node:test";
import assert from "node:assert/strict";
import {
  PRODUCTION_PUBLIC_ORIGIN,
  parseProductionHostConfiguration,
  parseProductionRuntimeConfiguration,
  parseProductionServerConfiguration,
  productionApplicationOptions,
  toProductionHostConfiguration,
} from "./production-provider-composition.ts";
import { createSourceConfirmedApplicationReadAuthorization } from "./create-app.ts";

function validBaseConfig() {
  return {
    schemaVersion: 1 as const,
    profile: "source-confirmed-native-v1" as const,
    documentCommands: "NATIVE_RUNTIME" as const,
    publicOrigin: PRODUCTION_PUBLIC_ORIGIN,
    http: { host: "127.0.0.1" as const, port: 3001, acceptedHosts: ["1n5635n614.goho.co"] },
    assets: { root: "/srv/naijue-erp/releases/r1/web", entry: "index.html" },
    build: { sourceCommit: "a".repeat(40), buildId: "rel-20261202-test" },
    authentication: {
      sessionTtlSeconds: 43200,
      policy: "source-confirmed-v1" as const,
      passwordWork: { maxConcurrent: 4, maxAnonymous: 2, retryAfterSeconds: 2 },
      loginAdmission: {
        global: { burst: 20, tokens: 20, intervalMillis: 1000 },
        source: { burst: 10, tokens: 10, intervalMillis: 1000 },
        sourceAccount: { burst: 5, tokens: 5, intervalMillis: 1000 },
        entryTtlMillis: 60000,
        maxEntries: 1000,
        maxRetryAfterSeconds: 5,
      },
    },
    postgres: {
      target: {
        host: "127.0.0.1",
        port: 5432,
        database: "erp_fresh35_20261110_r3",
        user: "erp35_runtime_20261110_r3",
        password: "not-a-real-password",
        ssl: false as const,
      },
      max: 10,
      maxPendingAcquisitions: 20,
      connectionTimeoutMillis: 2000,
      acquisitionTimeoutMillis: 2000,
      queryTimeoutMillis: 10000,
      statementTimeoutMillis: 9000,
      lockTimeoutMillis: 5000,
      idleInTransactionTimeoutMillis: 10000,
      idlePoolTimeoutMillis: 30000,
      disposeGraceMillis: 500,
      disposeTimeoutMillis: 5000,
    },
  };
}

test("exact35 configuration preserves host pool budgets, maintenance switches, and rejects unknown fields", () => {
  const exact35 = {
    ...validBaseConfig(),
    inventoryOutputSpool: { directory: "/private/inventory-exports", maxBytes: 536870912, maxConcurrent: 1, maxDurationMs: 120000 },
    profile: "source-confirmed-native-exact35-v1" as const,
    productMedia: { root: "/srv/naijue-erp/media", rootKey: "prod-media" },
    organizationMaintenance: true as const,
    catalogueMaintenance: true as const,
    paymentMaintenance: true as const,
    partyMaintenance: true as const,
    productMaintenance: true as const,
    staffMaintenance: true as const,
    staffCredentialRequestKeyFile: "/srv/naijue-erp/env/prod/staff.key",
  };
  assert.equal(Object.keys(exact35).length, 18);
  for (const profile of ["source-confirmed-native-exact35-v1", "production-v1"]) {
    const input = { ...exact35, profile };
    assert.deepEqual(parseProductionServerConfiguration(input), input);
    assert.deepEqual(parseProductionHostConfiguration(input).inventoryOutputSpool, input.inventoryOutputSpool);
  }
  const parsed = parseProductionServerConfiguration(exact35);
  assert.equal(parsed.profile, "source-confirmed-native-exact35-v1");
  assert.equal(parseProductionServerConfiguration({ ...exact35, profile: "production-v1" }).profile, "production-v1");
  assert.equal(parsed.productMedia.rootKey, "prod-media");
  assert.equal(parsed.staffMaintenance, true);

  const hostCfg = toProductionHostConfiguration(exact35);
  assert.equal(hostCfg.profile, "source-confirmed-native-v1");
  assert.equal(hostCfg.publicOrigin, PRODUCTION_PUBLIC_ORIGIN);
  assert.deepEqual(parseProductionHostConfiguration(exact35), hostCfg);
  assert.deepEqual(parseProductionHostConfiguration(validBaseConfig()), parseProductionRuntimeConfiguration(validBaseConfig()));

  assert.throws(() => parseProductionServerConfiguration({ ...exact35, unknownExtra: true }), TypeError);
  assert.throws(() => parseProductionServerConfiguration({ ...exact35, profile: "source-confirmed-native-v1" }), TypeError);
  assert.throws(() => parseProductionRuntimeConfiguration({ ...validBaseConfig(), publicOrigin: "http://insecure.example" }), TypeError);
  assert.throws(() => parseProductionRuntimeConfiguration({ ...validBaseConfig(), http: { ...validBaseConfig().http, port: 80 } }), TypeError);
});

test("productionApplicationOptions isolates caller mutations and attaches explicit capacity", () => {
  const cfg = validBaseConfig();
  const capacity = { async acquire() { return { assertValid() {}, release() {} }; }, close() {} };
  const opts = productionApplicationOptions(cfg, capacity);
  cfg.postgres.target.database = "mutated";
  assert.equal(opts.postgres.target.database, "erp_fresh35_20261110_r3");
  assert.equal(opts.capacityAdmission, capacity);
  assert.ok(opts.documentCommands?.sales);
  assert.ok(opts.documentCommands?.transfers);
});

test("source-confirmed read authorization enforces role boundaries for settings, parties, and products", async () => {
  const accountId = entityId("account", "00000000-0000-4000-8000-000000000201");
  const staffId = "00000000-0000-4000-8000-000000000202";
  const hallId = entityId("hall", "00000000-0000-4000-8000-000000000203");
  let role: "ADMIN" | "SALESPERSON" = "SALESPERSON";
  const pool = {
    async connect() {
      return {
        async query() {
          return {
            rows: [{
              account_id: accountId,
              staff_id: staffId,
              login_enabled: true,
              role,
              employment_status: "在职",
              hall_id: role === "SALESPERSON" ? hallId : null,
              native_hall_id: role === "SALESPERSON" ? hallId : null,
              hall_enabled: role === "SALESPERSON" ? true : null,
            }],
            rowCount: 1,
          };
        },
        release() {},
      };
    },
  };
  const authz = createSourceConfirmedApplicationReadAuthorization(pool as never);
  const signal = new AbortController().signal;

  const spActor = { accountId, hallId, role: "SALESPERSON" as const };
  await assert.rejects(
    authz.settings.authorize(spActor, { kind: "stores", operation: "list", parameters: {} } as never, signal),
    { code: "FORBIDDEN" },
  );
  const pmGrant = await authz.productManagement.authorize(spActor, { kind: "list", parameters: {} } as never, signal);
  assert.equal(pmGrant.hideSupplier, true);
  assert.equal(pmGrant.hideYear, true);

  role = "ADMIN";
  const adminActor = { accountId, hallId: null, role: "ADMIN" as const };
  const adminSettings = await authz.settings.authorize(adminActor, { kind: "stores", operation: "list", parameters: {} } as never, signal);
  assert.equal(adminSettings.scope.kind, "ALL");
});

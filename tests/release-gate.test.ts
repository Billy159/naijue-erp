import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { pathToFileURL } from "node:url";

const REPO_ROOT = process.cwd();
const CTL_SCRIPT = path.join(REPO_ROOT, "scripts/ops/naijue-ctl.sh");

interface Fixture {
  tmpDir: string;
  repoDir: string;
  remoteStateDir: string;
  remoteReleasesDir: string;
  sshLogFile: string;
  sshMock: string;
  scpMock: string;
  mainCommit: string;
  featureCommit: string;
  cleanup: () => void;
}

function git(cwd: string, args: string[]): string {
  return execFileSync("git", args, {
    cwd,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: "Test",
      GIT_AUTHOR_EMAIL: "test@example.com",
      GIT_COMMITTER_NAME: "Test",
      GIT_COMMITTER_EMAIL: "test@example.com",
    },
  }).trim();
}

function createFixture(): Fixture {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "naijue-release-gate-"));
  const originDir = path.join(tmpDir, "origin.git");
  const repoDir = path.join(tmpDir, "repo");
  const remoteStateDir = path.join(tmpDir, "remote-env-test");
  const remoteReleasesDir = path.join(tmpDir, "remote-releases");
  const sshLogFile = path.join(tmpDir, "ssh.log");
  const sshMock = path.join(tmpDir, "mock-ssh.sh");
  const scpMock = path.join(tmpDir, "mock-scp.sh");

  fs.mkdirSync(originDir, { recursive: true });
  fs.mkdirSync(repoDir, { recursive: true });
  fs.mkdirSync(remoteStateDir, { recursive: true });
  fs.mkdirSync(remoteReleasesDir, { recursive: true });
  fs.writeFileSync(sshLogFile, "");

  git(originDir, ["init", "--bare", "--initial-branch=main"]);
  git(repoDir, ["init", "--initial-branch=main"]);
  git(repoDir, ["remote", "add", "origin", originDir]);

  const migrationsDir = path.join(repoDir, "adapters/postgres/migrations");
  fs.mkdirSync(migrationsDir, { recursive: true });
  fs.writeFileSync(path.join(migrationsDir, "0001_main.sql"), "SELECT 1;\n");
  fs.writeFileSync(path.join(migrationsDir, "0003_finance_schema.sql"), "BEGIN;\nSELECT 3;\nCOMMIT;\n");
  fs.writeFileSync(
    path.join(migrationsDir, "0009_sales_credit_and_customer_pricing.sql"),
    "BEGIN;\nSELECT 9;\nCOMMIT;\n",
  );
  fs.writeFileSync(
    path.join(migrationsDir, "0010_sales_ar_balance_and_history_index.sql"),
    "BEGIN;\nSELECT 10;\nCOMMIT;\n",
  );
  fs.writeFileSync(
    path.join(migrationsDir, "0011_salesperson_cross_hall_retail.sql"),
    "BEGIN ISOLATION LEVEL READ COMMITTED;\nSELECT 11;\nCOMMIT;\n",
  );
  fs.writeFileSync(
    path.join(migrationsDir, "0012_staff_multi_roles.sql"),
    "BEGIN ISOLATION LEVEL READ COMMITTED;\nSELECT 12;\nCOMMIT;\n",
  );
  fs.writeFileSync(
    path.join(migrationsDir, "0013_sales_performance_wecom.sql"),
    "BEGIN ISOLATION LEVEL READ COMMITTED;\nSELECT 13;\nCOMMIT;\n",
  );
  fs.writeFileSync(
    path.join(migrationsDir, "0014_purchase_cutoff_unapprove.sql"),
    "BEGIN ISOLATION LEVEL READ COMMITTED;\nSELECT 14;\nCOMMIT;\n",
  );
  fs.writeFileSync(
    path.join(migrationsDir, "0015_audit_security_and_accounting_fixes.sql"),
    "BEGIN ISOLATION LEVEL READ COMMITTED;\nSELECT 15;\nCOMMIT;\n",
  );
  fs.writeFileSync(
    path.join(migrationsDir, "0016_perf_100x_summaries_rls_and_indexes.sql"),
    "BEGIN ISOLATION LEVEL READ COMMITTED;\nSELECT 16;\nCOMMIT;\n",
  );
  fs.writeFileSync(
    path.join(migrationsDir, "0017_sales_credit_limit_soft_warning.sql"),
    "BEGIN ISOLATION LEVEL READ COMMITTED;\nSELECT 17;\nCOMMIT;\n",
  );
  fs.writeFileSync(
    path.join(migrationsDir, "0018_payment_account_method_update.sql"),
    "BEGIN ISOLATION LEVEL READ COMMITTED;\nSELECT 18;\nCOMMIT;\n",
  );
  fs.writeFileSync(
    path.join(migrationsDir, "0019_user_account_login_password.sql"),
    "BEGIN ISOLATION LEVEL READ COMMITTED;\nSELECT 19;\nCOMMIT;\n",
  );
  fs.writeFileSync(
    path.join(migrationsDir, "0020_finance_cost_snapshot_and_bad_debt.sql"),
    "BEGIN ISOLATION LEVEL READ COMMITTED;\nSELECT 20;\nCOMMIT;\n",
  );
  fs.writeFileSync(
    path.join(migrationsDir, "0021_product_color_photos.sql"),
    "BEGIN ISOLATION LEVEL READ COMMITTED;\nSELECT 21;\nCOMMIT;\n",
  );
  fs.writeFileSync(
    path.join(migrationsDir, "0022_perf_100x_zero_admitted_and_daily_summaries.sql"),
    "BEGIN ISOLATION LEVEL READ COMMITTED;\nSELECT 22;\nCOMMIT;\n",
  );
  fs.writeFileSync(
    path.join(migrationsDir, "0023_hall_cashier_mode_and_negative_stock.sql"),
    "BEGIN ISOLATION LEVEL READ COMMITTED;\nSELECT 23;\nCOMMIT;\n",
  );
  fs.writeFileSync(
    path.join(migrationsDir, "0024_salesperson_no_approve.sql"),
    "BEGIN ISOLATION LEVEL READ COMMITTED;\nSELECT 24;\nCOMMIT;\n",
  );
  fs.writeFileSync(
    path.join(migrationsDir, "0025_salesperson_approve_incoming_transfer.sql"),
    "BEGIN ISOLATION LEVEL READ COMMITTED;\nSELECT 25;\nCOMMIT;\n",
  );
  fs.writeFileSync(
    path.join(migrationsDir, "0026_fix_label_import_updater.sql"),
    "BEGIN ISOLATION LEVEL READ COMMITTED;\nSELECT 26;\nCOMMIT;\n",
  );
  fs.writeFileSync(
    path.join(migrationsDir, "0027_perf_10000x_summaries_and_indexes.sql"),
    "BEGIN ISOLATION LEVEL READ COMMITTED;\nSELECT 27;\nCOMMIT;\n",
  );
  fs.writeFileSync(
    path.join(migrationsDir, "0028_perf_line_sku_indexes_and_fast_triggers.sql"),
    "BEGIN ISOLATION LEVEL READ COMMITTED;\nSELECT 28;\nCOMMIT;\n",
  );
  fs.writeFileSync(
    path.join(migrationsDir, "0029_empirical_boundary_fixes.sql"),
    "BEGIN ISOLATION LEVEL READ COMMITTED;\nSELECT 29;\nCOMMIT;\n",
  );
  fs.writeFileSync(
    path.join(migrationsDir, "0030_finance_sales_approve.sql"),
    "BEGIN ISOLATION LEVEL READ COMMITTED;\nSELECT 30;\nCOMMIT;\n",
  );
  fs.writeFileSync(
    path.join(migrationsDir, "0031_salesperson_approve_sales.sql"),
    "BEGIN ISOLATION LEVEL READ COMMITTED;\nSELECT 31;\nCOMMIT;\n",
  );
  fs.writeFileSync(
    path.join(migrationsDir, "0032_reconcile_document_maintained_totals.sql"),
    "BEGIN ISOLATION LEVEL READ COMMITTED;\nSELECT 32;\nCOMMIT;\n",
  );
  fs.writeFileSync(
    path.join(migrationsDir, "0033_sales_maintained_totals_include_gifts.sql"),
    "BEGIN ISOLATION LEVEL READ COMMITTED;\nSELECT 33;\nCOMMIT;\n",
  );
  fs.writeFileSync(
    path.join(migrationsDir, "0034_audit_remediation.sql"),
    "BEGIN ISOLATION LEVEL READ COMMITTED;\nSELECT 34;\nCOMMIT;\n",
  );
  fs.writeFileSync(
    path.join(migrationsDir, "0035_backfill_sibling_main_barcodes.sql"),
    "BEGIN ISOLATION LEVEL READ COMMITTED;\nSELECT 35;\nCOMMIT;\n",
  );
  fs.writeFileSync(
    path.join(migrationsDir, "0036_perf_100x_first_principles.sql"),
    "BEGIN ISOLATION LEVEL READ COMMITTED;\nSELECT 36;\nCOMMIT;\n",
  );
  fs.writeFileSync(
    path.join(migrationsDir, "0037_salesperson_allow_gift_approve.sql"),
    "BEGIN ISOLATION LEVEL READ COMMITTED;\nSELECT 37;\nCOMMIT;\n",
  );
  fs.writeFileSync(path.join(migrationsDir, "0038_user_account_must_change_password.sql"), "BEGIN ISOLATION LEVEL READ COMMITTED;\nSELECT 38;\nCOMMIT;\n");
  fs.writeFileSync(path.join(migrationsDir, "0039_payroll_system.sql"), "BEGIN ISOLATION LEVEL READ COMMITTED;\nSELECT 39;\nCOMMIT;\n");
  fs.writeFileSync(path.join(migrationsDir, "0040_salesperson_incoming_transfer_ignore_negative_stock.sql"), "BEGIN ISOLATION LEVEL READ COMMITTED;\nSELECT 40;\nCOMMIT;\n");
  fs.writeFileSync(path.join(migrationsDir, "0041_wecom_push_day_mode.sql"), "BEGIN ISOLATION LEVEL READ COMMITTED;\nSELECT 41;\nCOMMIT;\n");
  fs.writeFileSync(path.join(migrationsDir, "0042_payroll_accounts_and_staff_link.sql"), "BEGIN ISOLATION LEVEL READ COMMITTED;\nSELECT 42;\nCOMMIT;\n");
  fs.writeFileSync(path.join(migrationsDir, "0043_perf_100x_set_ops_and_read_models.sql"), "BEGIN ISOLATION LEVEL READ COMMITTED;\nSELECT 43;\nCOMMIT;\n");
  fs.writeFileSync(path.join(migrationsDir, "0044_perf_v2_catalog_domain_and_indexes.sql"), "BEGIN ISOLATION LEVEL READ COMMITTED;\nSELECT 44;\nCOMMIT;\n");
  fs.writeFileSync(path.join(migrationsDir, "0045_payroll_custom_cap_and_paid.sql"), "BEGIN ISOLATION LEVEL READ COMMITTED;\nSELECT 45;\nCOMMIT;\n");
  fs.writeFileSync(path.join(migrationsDir, "0046_payment_account_bank_details_and_note.sql"), "BEGIN ISOLATION LEVEL READ COMMITTED;\nSELECT 46;\nCOMMIT;\n");
  fs.writeFileSync(path.join(migrationsDir, "0047_product_chatgpt_images.sql"), "BEGIN ISOLATION LEVEL READ COMMITTED;\nSELECT 47;\nCOMMIT;\n");
  fs.writeFileSync(path.join(migrationsDir, "0048_buying_scout.sql"), "BEGIN ISOLATION LEVEL READ COMMITTED;\nSELECT 48;\nCOMMIT;\n");
  fs.writeFileSync(path.join(migrationsDir, "0049_product_chatgpt_image_slots.sql"), "BEGIN ISOLATION LEVEL READ COMMITTED;\nSELECT 49;\nCOMMIT;\n");
  git(repoDir, ["add", "."]);
  git(repoDir, ["commit", "-m", "chore: initial main"]);
  git(repoDir, ["push", "-u", "origin", "main"]);
  const mainCommit = git(repoDir, ["rev-parse", "HEAD"]);

  // Feature branch commit NOT merged into origin/main
  git(repoDir, ["checkout", "-b", "feat/unmerged"]);
  fs.writeFileSync(path.join(migrationsDir, "0002_feature.sql"), "SELECT 2;\n");
  git(repoDir, ["add", "."]);
  git(repoDir, ["commit", "-m", "feat: unmerged migration"]);
  const featureCommit = git(repoDir, ["rev-parse", "HEAD"]);

  fs.writeFileSync(
    sshMock,
    `#!/usr/bin/env bash
set -euo pipefail
cmd="\${!#}"
if [[ "$cmd" == "cat /srv/naijue-erp/env/test/state.json" ]]; then
  cat "${remoteStateDir}/state.json"
  exit 0
fi
if [[ "$cmd" =~ ^cat\\ /srv/naijue-erp/releases/([A-Za-z0-9_-]+)/release\\.json$ ]]; then
  build_id="\${BASH_REMATCH[1]}"
  cat "${remoteReleasesDir}/\${build_id}/release.json"
  exit 0
fi
stdin_payload=""
if [[ ! -t 0 ]]; then
  stdin_payload="$(cat)"
fi
printf 'CMD=%s\\nSTDIN=%s\\n---\\n' "$cmd" "$stdin_payload" >> "${sshLogFile}"
`,
    { mode: 0o755 },
  );

  fs.writeFileSync(
    scpMock,
    `#!/usr/bin/env bash
set -euo pipefail
printf 'SCP=%s\\n---\\n' "$*" >> "${sshLogFile}"
`,
    { mode: 0o755 },
  );

  return {
    tmpDir,
    repoDir,
    remoteStateDir,
    remoteReleasesDir,
    sshLogFile,
    sshMock,
    scpMock,
    mainCommit,
    featureCommit,
    cleanup: () => fs.rmSync(tmpDir, { recursive: true, force: true }),
  };
}

function writeRemoteRelease(fixture: Fixture, buildId: string, manifest: Record<string, unknown>): void {
  const dir = path.join(fixture.remoteReleasesDir, buildId);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, "release.json"), JSON.stringify(manifest, null, 2));
}

function writeTestState(fixture: Fixture, activeBuildId: string): void {
  fs.writeFileSync(path.join(fixture.remoteStateDir, "state.json"), JSON.stringify({ activeBuildId }));
}

function runCtl(fixture: Fixture, args: string[]) {
  return spawnSync("bash", [CTL_SCRIPT, ...args], {
    cwd: fixture.repoDir,
    encoding: "utf8",
    env: {
      ...process.env,
      NAIJUE_ROOT: fixture.repoDir,
      NAIJUE_SSH_BIN: fixture.sshMock,
      NAIJUE_SCP_BIN: fixture.scpMock,
      NAIJUE_SSH_HOST: "mock@127.0.0.1",
      NAIJUE_SSH_KEY: "/dev/null",
    },
  });
}

test("release gate: promote blocks unmerged release before touching prod DB or switching", () => {
  const fx = createFixture();
  try {
    writeRemoteRelease(fx, "rel-feat-1", { buildId: "rel-feat-1", sourceCommit: fx.featureCommit, dirty: false });
    writeTestState(fx, "rel-feat-1");

    const res = runCtl(fx, ["promote"]);
    assert.notEqual(res.status, 0);
    assert.match(res.stderr, /NOT merged into origin\/main/);
    assert.equal(fs.readFileSync(fx.sshLogFile, "utf8"), "", "prod DB and remote promote must not be invoked when blocked");
  } finally {
    fx.cleanup();
  }
});

test("release gate: promote blocks dirty and legacy unattested releases even if sourceCommit is on origin/main", () => {
  const fx = createFixture();
  try {
    writeRemoteRelease(fx, "rel-dirty-1", { buildId: "rel-dirty-1", sourceCommit: fx.mainCommit, dirty: true });
    writeTestState(fx, "rel-dirty-1");

    const dirtyRes = runCtl(fx, ["promote", "rel-dirty-1"]);
    assert.notEqual(dirtyRes.status, 0);
    assert.match(dirtyRes.stderr, /missing clean-tree attestation/);
    assert.equal(fs.readFileSync(fx.sshLogFile, "utf8"), "");

    writeRemoteRelease(fx, "rel-legacy-1", { buildId: "rel-legacy-1", sourceCommit: fx.mainCommit });
    writeTestState(fx, "rel-legacy-1");

    const legacyRes = runCtl(fx, ["promote", "rel-legacy-1"]);
    assert.notEqual(legacyRes.status, 0);
    assert.match(legacyRes.stderr, /missing clean-tree attestation/);
    assert.equal(fs.readFileSync(fx.sshLogFile, "utf8"), "");
  } finally {
    fx.cleanup();
  }
});

test("release gate: promote allows clean release merged into origin/main and forwards explicit buildId", () => {
  const fx = createFixture();
  try {
    writeRemoteRelease(fx, "rel-main-1", { buildId: "rel-main-1", sourceCommit: fx.mainCommit, dirty: false });
    writeTestState(fx, "rel-main-1");

    const res = runCtl(fx, ["promote"]);
    assert.equal(res.status, 0, res.stderr);
    const log = fs.readFileSync(fx.sshLogFile, "utf8");
    assert.match(log, /naijue-prod-db/);
    assert.match(log, /CMD=sudo -n \/usr\/local\/bin\/naijue-ctl promote rel-main-1/);
  } finally {
    fx.cleanup();
  }
});

test("release gate: switch prod enforces origin/main while switch test allows feature branches", () => {
  const fx = createFixture();
  try {
    writeRemoteRelease(fx, "rel-feat-2", { buildId: "rel-feat-2", sourceCommit: fx.featureCommit, dirty: false });
    writeRemoteRelease(fx, "rel-main-2", { buildId: "rel-main-2", sourceCommit: fx.mainCommit, dirty: false });

    const blockedProd = runCtl(fx, ["switch", "prod", "rel-feat-2"]);
    assert.notEqual(blockedProd.status, 0);
    assert.match(blockedProd.stderr, /NOT merged into origin\/main/);
    assert.equal(fs.readFileSync(fx.sshLogFile, "utf8"), "");

    const allowedTest = runCtl(fx, ["switch", "test", "rel-feat-2"]);
    assert.equal(allowedTest.status, 0, allowedTest.stderr);
    assert.match(fs.readFileSync(fx.sshLogFile, "utf8"), /CMD=sudo -n \/usr\/local\/bin\/naijue-ctl switch test rel-feat-2/);

    const allowedProd = runCtl(fx, ["switch", "prod", "rel-main-2"]);
    assert.equal(allowedProd.status, 0, allowedProd.stderr);
    assert.match(fs.readFileSync(fx.sshLogFile, "utf8"), /CMD=sudo -n \/usr\/local\/bin\/naijue-ctl switch prod rel-main-2/);
  } finally {
    fx.cleanup();
  }
});

test("migration gate: test allows local migration changes while prod requires exact origin/main match", () => {
  const fx = createFixture();
  try {
    // 1. Modify a managed migration on the feature branch (not yet merged into origin/main)
    const migrationPath = path.join(fx.repoDir, "adapters/postgres/migrations/0011_salesperson_cross_hall_retail.sql");
    fs.writeFileSync(migrationPath, "BEGIN ISOLATION LEVEL READ COMMITTED;\nSELECT 1101;\nCOMMIT;\n");

    // 2. Test DB allows verifying the unmerged feature branch migration
    const testRun = runCtl(fx, ["migrate", "test"]);
    assert.equal(testRun.status, 0, testRun.stderr);
    let log = fs.readFileSync(fx.sshLogFile, "utf8");
    assert.match(log, /naijue-test-db/);
    assert.match(log, /sha256sum/);
    assert.match(log, /-v ON_ERROR_STOP=1 -f -/);
    assert.match(log, /STDIN=BEGIN ISOLATION LEVEL READ COMMITTED;\nSELECT 1101;/);

    // 3. Prod DB blocks migration that differs from origin/main before touching DB
    fs.writeFileSync(fx.sshLogFile, "");
    const prodBlockedDrift = runCtl(fx, ["migrate", "prod"]);
    assert.notEqual(prodBlockedDrift.status, 0);
    assert.match(prodBlockedDrift.stderr, /differs from origin\/main/);
    assert.equal(fs.readFileSync(fx.sshLogFile, "utf8"), "", "prod DB must not be touched when migration differs from origin/main");

    // 4. Reject arbitrary ad-hoc SQL file arguments to prevent replaying superseded migrations
    const blockedArbitrary = runCtl(fx, ["migrate", "prod", "adapters/postgres/migrations/0001_main.sql"]);
    assert.notEqual(blockedArbitrary.status, 0);
    assert.match(blockedArbitrary.stderr, /Usage: naijue-ctl\.sh migrate <test\|prod>/);
    assert.equal(fs.readFileSync(fx.sshLogFile, "utf8"), "");

    // 5. Restore exact origin/main content -> Prod DB allows migration
    fs.writeFileSync(migrationPath, "BEGIN ISOLATION LEVEL READ COMMITTED;\nSELECT 11;\nCOMMIT;\n");
    const prodAllowed = runCtl(fx, ["migrate", "prod"]);
    assert.equal(prodAllowed.status, 0, prodAllowed.stderr);
    log = fs.readFileSync(fx.sshLogFile, "utf8");
    assert.match(log, /naijue-prod-db/);
    assert.match(log, /sha256sum/);
    assert.match(log, /-v ON_ERROR_STOP=1 -f -/);
    assert.match(log, /STDIN=BEGIN ISOLATION LEVEL READ COMMITTED;\nSELECT 11;/);
  } finally {
    fx.cleanup();
  }
});

test("release & migration gates: work in single-branch clones lacking origin/main ref", () => {
  const fx = createFixture();
  try {
    git(fx.repoDir, ["push", "origin", "feat/unmerged"]);
    const singleBranchDir = path.join(fx.tmpDir, "single-branch");
    git(fx.tmpDir, ["clone", "--single-branch", "--branch", "feat/unmerged", path.join(fx.tmpDir, "origin.git"), singleBranchDir]);

    const sbFixture: Fixture = { ...fx, repoDir: singleBranchDir };

    writeRemoteRelease(sbFixture, "rel-sb-main", { buildId: "rel-sb-main", sourceCommit: fx.mainCommit, dirty: false });
    writeTestState(sbFixture, "rel-sb-main");

    const promoteRes = runCtl(sbFixture, ["promote"]);
    assert.equal(promoteRes.status, 0, promoteRes.stderr);

    const migrateRes = runCtl(sbFixture, ["migrate", "prod"]);
    assert.equal(migrateRes.status, 0, migrateRes.stderr);

    // Local drift in single-branch clone is still blocked for prod
    fs.writeFileSync(
      path.join(singleBranchDir, "adapters/postgres/migrations/0011_salesperson_cross_hall_retail.sql"),
      "BEGIN;\nSELECT 999;\nCOMMIT;\n",
    );
    const blockedMigrateRes = runCtl(sbFixture, ["migrate", "prod"]);
    assert.notEqual(blockedMigrateRes.status, 0);
    assert.match(blockedMigrateRes.stderr, /differs from origin\/main/);
  } finally {
    fx.cleanup();
  }
});

test("release gate: deploy-test remains allowed on unmerged feature branches", () => {
  const fx = createFixture();
  try {
    const outDir = path.join(fx.repoDir, "dist/releases");
    fs.mkdirSync(outDir, { recursive: true });
    fs.writeFileSync(path.join(outDir, "rel-feat-test.tar.gz"), "stub");
    fs.writeFileSync(path.join(outDir, "rel-feat-test.sha256"), "deadbeef  rel-feat-test.tar.gz\n");

    const res = runCtl(fx, ["deploy-test", "rel-feat-test"]);
    assert.equal(res.status, 0, res.stderr);
    const log = fs.readFileSync(fx.sshLogFile, "utf8");
    assert.match(log, /SCP=.*rel-feat-test\.tar\.gz/);
    assert.match(log, /CMD=sudo -n \/usr\/local\/bin\/naijue-ctl switch test rel-feat-test/);
  } finally {
    fx.cleanup();
  }
});

test("release gate: pruneOldReleases retains newest N build groups, protects active buildId, and never touches unrelated files/dirs", async () => {
  const { pruneOldReleases } = (await import(
    pathToFileURL(path.join(REPO_ROOT, "scripts/release/build-release.mjs")).href
  )) as {
    pruneOldReleases: (outDir: string, keepBuildIds?: number, protectedBuildId?: string) => Promise<string[]>;
  };
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "naijue-prune-rel-"));
  try {
    // Unrelated user files and non-release directories in a shared --out-dir must never be touched
    const unrelatedDir = path.join(tmp, "unrelated-folder");
    const unrelatedFile = path.join(tmp, "notes.txt");
    fs.mkdirSync(unrelatedDir, { recursive: true });
    fs.writeFileSync(path.join(unrelatedDir, "keep.txt"), "safe");
    fs.writeFileSync(unrelatedFile, "safe-note");
    fs.utimesSync(unrelatedDir, 1600000000, 1600000000);
    fs.utimesSync(unrelatedFile, 1600000000, 1600000000);

    for (let i = 0; i < 5; i++) {
      const bid = `rel-2026122${i}`;
      const dir = path.join(tmp, bid);
      const tar = path.join(tmp, `${bid}.tar.gz`);
      const sha = path.join(tmp, `${bid}.sha256`);
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(path.join(dir, "release.json"), "{}\n");
      fs.writeFileSync(tar, `tar-${i}`);
      fs.writeFileSync(sha, `00  ${bid}.tar.gz\n`);
      const ts = 1700000000 + i * 1000;
      fs.utimesSync(dir, ts, ts);
      fs.utimesSync(tar, ts, ts);
      fs.utimesSync(sha, ts, ts);
    }
    const pruned = await pruneOldReleases(tmp, 3, "rel-20261220");
    assert.deepEqual(pruned, ["rel-20261221"]);
    assert.ok(fs.existsSync(path.join(unrelatedDir, "keep.txt")), "unrelated directory must never be deleted");
    assert.ok(fs.existsSync(unrelatedFile), "unrelated file must never be deleted");
    assert.ok(fs.existsSync(path.join(tmp, "rel-20261220.tar.gz")), "protected buildId must survive");
    assert.ok(!fs.existsSync(path.join(tmp, "rel-20261221.tar.gz")), "unprotected old buildId must be pruned");
    for (const kept of ["rel-20261222", "rel-20261223", "rel-20261224"]) {
      assert.ok(fs.existsSync(path.join(tmp, kept)), `${kept} stage dir kept`);
      assert.ok(fs.existsSync(path.join(tmp, `${kept}.tar.gz`)), `${kept} tarball kept`);
      assert.ok(fs.existsSync(path.join(tmp, `${kept}.sha256`)), `${kept} sha256 kept`);
    }
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

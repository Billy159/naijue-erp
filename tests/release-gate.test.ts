import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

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
    path.join(migrationsDir, "0011_salesperson_cross_hall_retail.sql"),
    "BEGIN ISOLATION LEVEL READ COMMITTED;\nSELECT 11;\nCOMMIT;\n",
  );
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

test("migration gate: test allows feature branch migration while prod requires file merged and identical to origin/main", () => {
  const fx = createFixture();
  try {
    // 1. Test DB allows unmerged feature migration in a single transaction
    const testRun = runCtl(fx, ["migrate", "test", "adapters/postgres/migrations/0002_feature.sql"]);
    assert.equal(testRun.status, 0, testRun.stderr);
    let log = fs.readFileSync(fx.sshLogFile, "utf8");
    assert.match(log, /naijue-test-db/);
    assert.match(log, /sha256sum/);
    assert.match(log, /--single-transaction -v ON_ERROR_STOP=1 -f -/);
    assert.match(log, /STDIN=SELECT 2;/);

    // 2. Prod DB blocks unmerged feature migration
    fs.writeFileSync(fx.sshLogFile, "");
    const prodBlockedUnmerged = runCtl(fx, ["migrate", "prod", "adapters/postgres/migrations/0002_feature.sql"]);
    assert.notEqual(prodBlockedUnmerged.status, 0);
    assert.match(prodBlockedUnmerged.stderr, /NOT merged into origin\/main/);
    assert.equal(fs.readFileSync(fx.sshLogFile, "utf8"), "", "prod DB must not be touched when migration is unmerged");

    // 3. Prod DB blocks migration modified locally relative to origin/main
    fs.writeFileSync(path.join(fx.repoDir, "adapters/postgres/migrations/0001_main.sql"), "SELECT 999;\n");
    const prodBlockedDrift = runCtl(fx, ["migrate", "prod", "adapters/postgres/migrations/0001_main.sql"]);
    assert.notEqual(prodBlockedDrift.status, 0);
    assert.match(prodBlockedDrift.stderr, /differs from origin\/main/);
    assert.equal(fs.readFileSync(fx.sshLogFile, "utf8"), "");

    // 4. Prod DB blocks files outside adapters/postgres/migrations/
    fs.writeFileSync(path.join(fx.repoDir, "rogue.sql"), "SELECT 1;\n");
    const prodBlockedPath = runCtl(fx, ["migrate", "prod", "rogue.sql"]);
    assert.notEqual(prodBlockedPath.status, 0);
    assert.match(prodBlockedPath.stderr, /must be directly inside adapters\/postgres\/migrations\//);
    assert.equal(fs.readFileSync(fx.sshLogFile, "utf8"), "");

    // 5. Reject multi-file batch invocation to preserve strict single-transaction atomicity
    fs.writeFileSync(path.join(fx.repoDir, "adapters/postgres/migrations/0001_main.sql"), "SELECT 1;\n");
    const prodBlockedBatch = runCtl(fx, [
      "migrate",
      "prod",
      "adapters/postgres/migrations/0001_main.sql",
      "adapters/postgres/migrations/0002_feature.sql",
    ]);
    assert.notEqual(prodBlockedBatch.status, 0);
    assert.match(prodBlockedBatch.stderr, /at most one migration file per invocation/);
    assert.equal(fs.readFileSync(fx.sshLogFile, "utf8"), "", "no SQL may run when multiple files are passed");

    // 6. Exact origin/main content -> Prod DB allows migration in a single transaction
    const prodAllowed = runCtl(fx, ["migrate", "prod", "adapters/postgres/migrations/0001_main.sql"]);
    assert.equal(prodAllowed.status, 0, prodAllowed.stderr);
    log = fs.readFileSync(fx.sshLogFile, "utf8");
    assert.match(log, /naijue-prod-db/);
    assert.match(log, /sha256sum/);
    assert.match(log, /--single-transaction -v ON_ERROR_STOP=1 -f -/);
    assert.match(log, /STDIN=SELECT 1;/);

    // 7. Migration with explicit BEGIN ... COMMIT preserves its own transaction block without --single-transaction
    fs.writeFileSync(fx.sshLogFile, "");
    fs.writeFileSync(
      path.join(fx.repoDir, "adapters/postgres/migrations/0005_explicit_tx.sql"),
      "BEGIN ISOLATION LEVEL READ COMMITTED;\nSELECT 5;\nCOMMIT;\n",
    );
    const explicitTxRun = runCtl(fx, ["migrate", "test", "adapters/postgres/migrations/0005_explicit_tx.sql"]);
    assert.equal(explicitTxRun.status, 0, explicitTxRun.stderr);
    log = fs.readFileSync(fx.sshLogFile, "utf8");
    assert.doesNotMatch(log, /--single-transaction/);
    assert.match(log, /-v ON_ERROR_STOP=1 -f -/);

    // 8. Migration with unmatched COMMIT is rejected before touching any DB
    fs.writeFileSync(fx.sshLogFile, "");
    fs.writeFileSync(
      path.join(fx.repoDir, "adapters/postgres/migrations/0006_unmatched_tx.sql"),
      "SELECT 1; COMMIT;\n",
    );
    const unmatchedTxRun = runCtl(fx, ["migrate", "test", "adapters/postgres/migrations/0006_unmatched_tx.sql"]);
    assert.notEqual(unmatchedTxRun.status, 0);
    assert.match(unmatchedTxRun.stderr, /unmatched top-level COMMIT/);
    assert.equal(fs.readFileSync(fx.sshLogFile, "utf8"), "");
  } finally {
    fx.cleanup();
  }
});

test("migration gate: accepts every existing repository migration file in adapters/postgres/migrations/", () => {
  const fx = createFixture();
  try {
    const realMigrationsDir = path.join(REPO_ROOT, "adapters/postgres/migrations");
    const files = fs.readdirSync(realMigrationsDir).filter(f => f.endsWith(".sql")).sort();
    assert.ok(files.length > 0);
    for (const file of files) {
      fs.copyFileSync(path.join(realMigrationsDir, file), path.join(fx.repoDir, "adapters/postgres/migrations", file));
      const res = runCtl(fx, ["migrate", "test", `adapters/postgres/migrations/${file}`]);
      assert.equal(res.status, 0, `Expected ${file} to be accepted, got stderr: ${res.stderr}`);
    }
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

    const migrateRes = runCtl(sbFixture, ["migrate", "prod", "adapters/postgres/migrations/0001_main.sql"]);
    assert.equal(migrateRes.status, 0, migrateRes.stderr);

    const blockedMigrateRes = runCtl(sbFixture, ["migrate", "prod", "adapters/postgres/migrations/0002_feature.sql"]);
    assert.notEqual(blockedMigrateRes.status, 0);
    assert.match(blockedMigrateRes.stderr, /NOT merged into origin\/main/);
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

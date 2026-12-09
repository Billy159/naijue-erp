import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { ensureWorktreeNodeModules, worktreeTscCacheDir } from "../scripts/worktree-deps.ts";

test("worktreeTscCacheDir isolates incremental TypeScript caches per worktree root", () => {
  const dirA = worktreeTscCacheDir("/tmp/naijue-wt-a");
  const dirB = worktreeTscCacheDir("/tmp/naijue-wt-b");
  assert.notEqual(dirA, dirB);
  assert.ok(dirA.includes(path.join("node_modules", ".cache", "tsc")));
  assert.equal(dirA, worktreeTscCacheDir("/tmp/naijue-wt-a"));
});

test("ensureWorktreeNodeModules symlinks shared node_modules only when package-lock.json matches", () => {
  const sandbox = fs.mkdtempSync(path.join(os.tmpdir(), "naijue-wt-deps-"));
  try {
    const mainRoot = path.join(sandbox, "main");
    const wtMatch = path.join(sandbox, "wt-match");
    const wtDiverged = path.join(sandbox, "wt-diverged");
    fs.mkdirSync(path.join(mainRoot, "node_modules", "pkg"), { recursive: true });
    fs.mkdirSync(wtMatch, { recursive: true });
    fs.mkdirSync(wtDiverged, { recursive: true });

    fs.writeFileSync(path.join(mainRoot, "package-lock.json"), '{"name":"naijue-erp","lockfileVersion":3}\n');
    fs.writeFileSync(path.join(wtMatch, "package-lock.json"), '{"name":"naijue-erp","lockfileVersion":3}\n');
    fs.writeFileSync(path.join(wtDiverged, "package-lock.json"), '{"name":"naijue-erp","lockfileVersion":3,"changed":true}\n');

    const linked = ensureWorktreeNodeModules(wtMatch, { mainRoot });
    assert.equal(linked.status, "linked");
    assert.equal(fs.lstatSync(path.join(wtMatch, "node_modules")).isSymbolicLink(), true);
    assert.equal(ensureWorktreeNodeModules(wtMatch, { mainRoot }).status, "present");

    assert.throws(
      () => ensureWorktreeNodeModules(wtDiverged, { mainRoot }),
      /package-lock\.json differs from main worktree/,
    );
    assert.equal(fs.existsSync(path.join(wtDiverged, "node_modules")), false);
  } finally {
    fs.rmSync(sandbox, { recursive: true, force: true });
  }
});

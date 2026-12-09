import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, lstatSync, readFileSync, realpathSync, symlinkSync } from "node:fs";
import path from "node:path";

export function worktreeTscCacheDir(rootDir: string): string {
  const normalized = path.resolve(rootDir);
  const key = createHash("sha256").update(normalized).digest("hex").slice(0, 12);
  return path.join(normalized, "node_modules/.cache/tsc", key);
}

function sha256File(filePath: string): string {
  return createHash("sha256").update(readFileSync(filePath)).digest("hex");
}

function hasPathEntry(targetPath: string): boolean {
  try {
    lstatSync(targetPath);
    return true;
  } catch {
    return false;
  }
}

export function resolveGitCommonWorktreeRoot(
  rootDir: string,
  runGit: (args: readonly string[]) => string = args =>
    execFileSync("git", args, { cwd: rootDir, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim(),
): string | null {
  try {
    const commonDir = runGit(["rev-parse", "--path-format=absolute", "--git-common-dir"]);
    if (!commonDir) return null;
    const resolvedCommon = path.resolve(rootDir, commonDir);
    if (path.basename(resolvedCommon) !== ".git") return null;
    return path.dirname(resolvedCommon);
  } catch {
    return null;
  }
}

export interface EnsureWorktreeNodeModulesOptions {
  readonly mainRoot?: string | null;
}

export type WorktreeNodeModulesStatus =
  | { readonly status: "present"; readonly nodeModulesPath: string }
  | { readonly status: "missing"; readonly nodeModulesPath: string }
  | { readonly status: "linked"; readonly nodeModulesPath: string; readonly targetPath: string };

export function ensureWorktreeNodeModules(
  rootDir: string,
  options: EnsureWorktreeNodeModulesOptions = {},
): WorktreeNodeModulesStatus {
  const resolvedRoot = path.resolve(rootDir);
  const localModules = path.join(resolvedRoot, "node_modules");
  const mainRoot = options.mainRoot !== undefined
    ? (options.mainRoot ? path.resolve(options.mainRoot) : null)
    : resolveGitCommonWorktreeRoot(resolvedRoot);
  const sharedModules = mainRoot && mainRoot !== resolvedRoot ? path.join(mainRoot, "node_modules") : null;
  const localLock = path.join(resolvedRoot, "package-lock.json");
  const mainLock = mainRoot ? path.join(mainRoot, "package-lock.json") : null;

  if (existsSync(localModules)) {
    if (sharedModules && existsSync(sharedModules) && lstatSync(localModules).isSymbolicLink() && realpathSync(localModules) === realpathSync(sharedModules)) {
      if (!existsSync(localLock) || !mainLock || !existsSync(mainLock) || sha256File(localLock) !== sha256File(mainLock)) {
        throw new Error(
          `Worktree package-lock.json differs from main worktree (${mainRoot}); remove ${localModules} and run 'npm ci' inside ${resolvedRoot}.`,
        );
      }
    }
    return { status: "present", nodeModulesPath: localModules };
  }
  if (hasPathEntry(localModules)) {
    if (existsSync(localModules)) {
      return { status: "present", nodeModulesPath: localModules };
    }
    throw new Error(`Broken node_modules symlink at ${localModules}; remove it or run 'npm ci'.`);
  }

  if (!mainRoot || mainRoot === resolvedRoot || !sharedModules || !mainLock) {
    return { status: "missing", nodeModulesPath: localModules };
  }

  if (!existsSync(sharedModules) || !existsSync(localLock) || !existsSync(mainLock)) {
    return { status: "missing", nodeModulesPath: localModules };
  }

  if (sha256File(localLock) !== sha256File(mainLock)) {
    throw new Error(
      `Worktree package-lock.json differs from main worktree (${mainRoot}); run 'npm ci' inside ${resolvedRoot} instead of sharing node_modules.`,
    );
  }

  try {
    symlinkSync(sharedModules, localModules, "dir");
    return { status: "linked", nodeModulesPath: localModules, targetPath: sharedModules };
  } catch (err) {
    if ((err as NodeJS.ErrnoException)?.code === "EEXIST" && existsSync(localModules)) {
      if (realpathSync(localModules) === realpathSync(sharedModules)) {
        return { status: "present", nodeModulesPath: localModules };
      }
    }
    throw err;
  }
}

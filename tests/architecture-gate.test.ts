import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import ts from "typescript";

const REPO_ROOT = process.cwd();
const SOURCE_ROOTS = ["apps", "packages", "adapters"] as const;
const CODE_AND_SQL_EXT = /\.(ts|tsx|js|jsx|mjs|cjs|css|html|sql)$/;
const IGNORED_DIRS = new Set(["node_modules", "dist", ".git", "tests"]);

function isTestFile(name: string): boolean {
  return /\.(test|spec)\.[^.]+$/.test(name);
}

function collectFiles(rootDir: string, predicate: (relPath: string, name: string) => boolean, out: string[] = []): string[] {
  if (!fs.existsSync(rootDir)) return out;
  for (const entry of fs.readdirSync(rootDir, { withFileTypes: true })) {
    if (IGNORED_DIRS.has(entry.name)) continue;
    const full = path.join(rootDir, entry.name);
    const rel = path.relative(REPO_ROOT, full).replace(/\\/g, "/");
    if (rel === "tools/tplus-1900-sync" || rel.startsWith("tools/tplus-1900-sync/")) continue;
    if (entry.isDirectory()) collectFiles(full, predicate, out);
    else if (predicate(rel, entry.name)) out.push(full);
  }
  return out;
}

function collectBusinessTsFiles(): string[] {
  const files: string[] = [];
  for (const root of SOURCE_ROOTS) {
    collectFiles(path.join(REPO_ROOT, root), (_rel, name) => /\.(ts|tsx)$/.test(name) && !/\.d\.ts$/.test(name) && !isTestFile(name), files);
  }
  return files.sort();
}

test("architecture gate: no hardcoded 64-hex SHA-256 locks in business TypeScript", () => {
  const violations: string[] = [];
  const shaPattern = /\b[0-9a-f]{64}\b/i;
  for (const file of collectBusinessTsFiles()) {
    const lines = fs.readFileSync(file, "utf8").split("\n");
    for (let i = 0; i < lines.length; i++) {
      if (shaPattern.test(lines[i]!)) {
        violations.push(`${path.relative(REPO_ROOT, file)}:${i + 1}`);
      }
    }
  }
  assert.deepEqual(violations, [], `Found hardcoded 64-hex SHA-256 fingerprint lock(s):\n${violations.join("\n")}`);
});

test("architecture gate: no getOwnPropertyDescriptor or Reflect.ownKeys defense boilerplate in business TypeScript", () => {
  const violations: string[] = [];
  const pattern = /\bgetOwnPropertyDescriptor\b|\bReflect\.ownKeys\b/;
  for (const file of collectBusinessTsFiles()) {
    const lines = fs.readFileSync(file, "utf8").split("\n");
    for (let i = 0; i < lines.length; i++) {
      if (pattern.test(lines[i]!)) {
        violations.push(`${path.relative(REPO_ROOT, file)}:${i + 1}: ${lines[i]!.trim()}`);
      }
    }
  }
  assert.deepEqual(violations, [], `Found forbidden defensive reflection usage:\n${violations.join("\n")}`);
});

test("architecture gate: no circular runtime dependencies among business TypeScript modules", () => {
  const files = collectBusinessTsFiles();
  const fileSet = new Set(files);
  const graph = new Map<string, string[]>();

  for (const file of files) {
    const source = fs.readFileSync(file, "utf8");
    const sf = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, false, file.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
    const deps = new Set<string>();
    for (const stmt of sf.statements) {
      if (ts.isImportDeclaration(stmt) && ts.isStringLiteral(stmt.moduleSpecifier)) {
        if (stmt.importClause?.isTypeOnly) continue;
        const nb = stmt.importClause?.namedBindings;
        if (nb && ts.isNamedImports(nb) && !stmt.importClause?.name && nb.elements.length > 0 && nb.elements.every(el => el.isTypeOnly)) continue;
        const resolved = path.resolve(path.dirname(file), stmt.moduleSpecifier.text);
        if (fileSet.has(resolved)) deps.add(resolved);
      } else if (ts.isExportDeclaration(stmt) && stmt.moduleSpecifier && ts.isStringLiteral(stmt.moduleSpecifier)) {
        if (stmt.isTypeOnly) continue;
        if (stmt.exportClause && ts.isNamedExports(stmt.exportClause) && stmt.exportClause.elements.length > 0 && stmt.exportClause.elements.every(el => el.isTypeOnly)) continue;
        const resolved = path.resolve(path.dirname(file), stmt.moduleSpecifier.text);
        if (fileSet.has(resolved)) deps.add(resolved);
      }
    }
    graph.set(file, [...deps]);
  }

  const state = new Map<string, 0 | 1 | 2>();
  const stack: string[] = [];
  const cycles: string[] = [];

  function visit(node: string): void {
    state.set(node, 1);
    stack.push(node);
    for (const next of graph.get(node) ?? []) {
      const nextState = state.get(next) ?? 0;
      if (nextState === 1) {
        const start = stack.indexOf(next);
        const cycle = [...stack.slice(start), next].map(p => path.relative(REPO_ROOT, p).replace(/\\/g, "/")).join(" -> ");
        cycles.push(cycle);
      } else if (nextState === 0) {
        visit(next);
      }
    }
    stack.pop();
    state.set(node, 2);
  }

  for (const file of files) {
    if ((state.get(file) ?? 0) === 0) visit(file);
  }
  assert.deepEqual(cycles, [], `Found circular runtime module dependency cycle(s):\n${cycles.join("\n")}`);
});

test("architecture gate: non-test code and SQL total line count stays <= 65,000", () => {
  const files = collectFiles(REPO_ROOT, (_rel, name) => CODE_AND_SQL_EXT.test(name) && !isTestFile(name));
  let totalLines = 0;
  for (const file of files) {
    const content = fs.readFileSync(file, "utf8");
    totalLines += (content.match(/\n/g) ?? []).length;
  }
  assert.ok(totalLines <= 65_000, `Non-test code+SQL line count ${totalLines} exceeds 65,000 limit across ${files.length} files.`);
});

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import ts from "typescript";
import { parseProductionServerConfiguration } from "../apps/api/src/production-provider-composition.ts";
import { DIAGNOSTIC_READ_ROUTES, DIAGNOSTIC_ROUTES } from "../apps/api/src/request-diagnostics.ts";
import { inventoryOutputLimits } from "../apps/web/src/inventory/output-budget.ts";
import { canAccessRoute, canAccessRouteForRole } from "../apps/web/src/v2/app/route-registry-core.ts";
import { canOpenLedgerSource } from "../apps/web/src/v2/pages/inventory/preferences.ts";
import { getSalesRoleCapabilities } from "../apps/web/src/v2/pages/sales/sales-v2-core.ts";
import { canUnapproveTransfer } from "../apps/web/src/v2/pages/transfer/permissions.ts";
import { businessDate, entityId } from "../packages/domain/src/values.ts";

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

test("architecture gate: Beijing clock arithmetic belongs to domain values", () => {
  const offset = /\b(?:8\s*\*\s*(?:3_?600(?:_?000|\s*\*\s*1_?000)?|60\s*\*\s*60(?:\s*\*\s*1_?000)?)|28_?800_?000)\b/;
  const canonical = path.join(REPO_ROOT, "packages/domain/src/values.ts");
  const violations = collectBusinessTsFiles().filter(file => file !== canonical && offset.test(fs.readFileSync(file, "utf8")));
  assert.deepEqual(violations, [], "Use beijingDateIso, beijingTimeHhmm, beijingDateTimeMinute, beijingClock or BEIJING_OFFSET_MS");
});

test("architecture gate: Postgres transaction control stays in approved runners and runtime files", () => {
  const root = path.join(REPO_ROOT, "adapters/postgres/src");
  const approved = new Set([
    "pg-transactions.ts", "db-runtime-session.ts", "auth-store.ts",
    "inventory-query-reader.ts", "product-management-query-reader.ts",
  ]);
  const violations = collectFiles(root, (_, name) => name.endsWith(".ts") && !isTestFile(name))
    .filter(file => !approved.has(path.relative(root, file)) && /\bBEGIN\s+ISOLATION\s+LEVEL\b/i.test(fs.readFileSync(file, "utf8")));
  assert.deepEqual(violations, [], "Use the transaction runners in pg-transactions.ts");
});

test("architecture gate: web uses canonical capabilities and immutable snapshots", () => {
  const root = path.join(REPO_ROOT, "apps/web/src");
  assert.ok(!fs.existsSync(path.join(root, "application")), "Use documents/responsible-capability.ts instead of the retired shim");
  const core = path.join(root, "settings/maintenance-editor-core.ts");
  const violations: string[] = [];
  for (const file of collectBusinessTsFiles()) {
    if (!file.startsWith(root + path.sep) || file === core) continue;
    const text = fs.readFileSync(file, "utf8");
    if (!/\bstructuredClone\s*\(/.test(text)) continue;
    const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest);
    function visit(node: ts.Node): void {
      if ((ts.isFunctionDeclaration(node) || ts.isFunctionExpression(node) || ts.isArrowFunction(node)) && node.body) {
        const body = node.body.getText(source);
        if (/\bstructuredClone\s*\(/.test(body) && (node.name?.text === "immutable"
          || (/Object\.freeze\s*\(/.test(body) && /Object\.(values|entries|keys)\s*\(/.test(body)))) {
          violations.push(path.relative(REPO_ROOT, file));
          return;
        }
      }
      ts.forEachChild(node, visit);
    }
    visit(source);
  }
  assert.deepEqual(violations, [], "Reuse immutableClone from settings/maintenance-editor-core.ts");
});

test("architecture gate: no web source file exceeds 1,550 lines", () => {
  const files = collectFiles(REPO_ROOT, (_rel, name) => CODE_AND_SQL_EXT.test(name) && !isTestFile(name));
  const oversizedWebFiles: string[] = [];
  for (const file of files) {
    const content = fs.readFileSync(file, "utf8");
    const lines = (content.match(/\n/g) ?? []).length;
    const rel = path.relative(REPO_ROOT, file).replace(/\\/g, "/");
    if (rel.startsWith("apps/web/src/") && lines > 1_550) {
      oversizedWebFiles.push(`${rel} (${lines} lines)`);
    }
  }
  assert.deepEqual(
    oversizedWebFiles,
    [],
    `Frontend modules under apps/web/src/ must stay <= 1,550 lines (split large components/sessions into cohesive submodules):\n${oversizedWebFiles.join("\n")}`,
  );
});

test("architecture gate: tests/ contains only TypeScript files", () => {
  const nonTs: string[] = [];
  const walk = (dir: string): void => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (!entry.name.endsWith(".ts")) nonTs.push(path.relative(REPO_ROOT, full).replace(/\\/g, "/"));
    }
  };
  walk(path.join(REPO_ROOT, "tests"));
  assert.deepEqual(nonTs, [], `Found non-TypeScript orphan file(s) in tests/:\n${nonTs.join("\n")}`);
});

test("architecture gate: production-target.example.json matches production server configuration contract", () => {
  const raw = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, "config/release/production-target.example.json"), "utf8"));
  const parsed = parseProductionServerConfiguration(raw);
  assert.equal(parsed.profile, "production-v1");
});

test("architecture gate: baseline schema grants runtime maintenance write, sequence, and helper privileges", () => {
  const schemaPath = "adapters/postgres/migrations/0001_baseline_schema.sql";
  const sql = fs.readFileSync(path.join(REPO_ROOT, schemaPath), "utf8");
  const role = "erp_unified27_runtime_2393dbc6db9581c2";
  const missing: string[] = [];

  const grantLines = sql
    .split("\n")
    .map(line => line.trim())
    .filter(line => line.startsWith("GRANT ") && line.endsWith(` TO ${role};`));

  const tableGrants = (table: string): string[] =>
    grantLines.filter(line => new RegExp(`\\bON\\s+TABLE\\s+naijue_erp\\.${table}\\s+TO\\s+${role};$`).test(line));

  const maintenanceTables: readonly { table: string; needDelete?: boolean }[] = [
    { table: "staff" },
    { table: "hall" },
    { table: "warehouse" },
    { table: "customer" },
    { table: "supplier" },
    { table: "payment_method" },
    { table: "payment_account" },
    { table: "payment_account_hall", needDelete: true },
    { table: "product_category" },
    { table: "color" },
    { table: "fit" },
    { table: "product_image", needDelete: true },
  ];

  for (const { table, needDelete } of maintenanceTables) {
    const lines = tableGrants(table);
    const hasInsert = lines.some(line => /\bINSERT\b/.test(line));
    const hasNonIdUpdate = lines.some(line => /\bUPDATE\s*\((?!id\s*\))[^)]+\)/.test(line) || /\bUPDATE\b(?!\s*\()/.test(line));
    if (!hasInsert) missing.push(`Missing INSERT grant on naijue_erp.${table} for ${role} in ${schemaPath}`);
    if (!hasNonIdUpdate) missing.push(`Missing non-id UPDATE grant on naijue_erp.${table} for ${role} in ${schemaPath}`);
    if (needDelete && !lines.some(line => /\bDELETE\b/.test(line))) {
      missing.push(`Missing DELETE grant on naijue_erp.${table} for ${role} in ${schemaPath}`);
    }
  }

  for (const seq of ["customer_code_sequence", "supplier_code_sequence"]) {
    const lines = grantLines.filter(line => new RegExp(`\\bON\\s+SEQUENCE\\s+naijue_erp\\.${seq}\\s+TO\\s+${role};$`).test(line));
    for (const priv of ["SELECT", "USAGE", "UPDATE"]) {
      if (!lines.some(line => new RegExp(`\\b${priv}\\b`).test(line))) {
        missing.push(`Missing ${priv} grant on SEQUENCE naijue_erp.${seq} for ${role} in ${schemaPath}`);
      }
    }
  }

  for (const fn of ["is_exact_historical_customer_only", "maintenance_check_category_order"]) {
    const lines = grantLines.filter(line => new RegExp(`\\bON\\s+FUNCTION\\s+naijue_erp\\.${fn}\\([^)]*\\)\\s+TO\\s+${role};$`).test(line));
    if (!lines.some(line => /\b(EXECUTE|ALL)\b/.test(line))) {
      missing.push(`Missing EXECUTE grant on FUNCTION naijue_erp.${fn}(...) for ${role} in ${schemaPath}`);
    }
  }

  assert.deepEqual(
    missing,
    [],
    `Runtime maintenance DB privileges incomplete in ${schemaPath}. Add the missing GRANT statements to ${role}:\n${missing.join("\n")}`,
  );
});

function extractAllModuleSpecifiers(file: string): string[] {
  const source = fs.readFileSync(file, "utf8");
  const sf = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, false, file.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
  const specifiers: string[] = [];
  const visit = (node: ts.Node): void => {
    if ((ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) && node.moduleSpecifier && ts.isStringLiteral(node.moduleSpecifier)) {
      specifiers.push(node.moduleSpecifier.text);
    } else if (ts.isImportTypeNode(node) && ts.isLiteralTypeNode(node.argument) && ts.isStringLiteral(node.argument.literal)) {
      specifiers.push(node.argument.literal.text);
    } else if (ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword && node.arguments.length === 1 && ts.isStringLiteral(node.arguments[0]!)) {
      specifiers.push(node.arguments[0]!.text);
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return specifiers;
}

test("architecture gate: strict layered import matrix (runtime and type imports)", () => {
  const violations: string[] = [];
  for (const file of collectBusinessTsFiles()) {
    const rel = path.relative(REPO_ROOT, file).replace(/\\/g, "/");
    for (const rawSpec of extractAllModuleSpecifiers(file)) {
      const clean = rawSpec.split("?")[0]!;
      const resolved = clean.startsWith(".") ? path.relative(REPO_ROOT, path.resolve(path.dirname(file), clean)).replace(/\\/g, "/") : clean;
      if (rel.startsWith("packages/domain/src/")) {
        if (!resolved.startsWith("packages/domain/src/")) {
          violations.push(`${rel} -> ${resolved} (packages/domain must remain pure with zero external or cross-layer imports)`);
        }
      } else if (rel.startsWith("packages/authentication/src/")) {
        if (!resolved.startsWith("packages/authentication/src/") && !resolved.startsWith("packages/domain/src/") && resolved !== "node:crypto" && resolved !== "node:buffer") {
          violations.push(`${rel} -> ${resolved} (packages/authentication may only import domain, itself, and node:crypto/node:buffer)`);
        }
      } else if (rel.startsWith("packages/application/src/")) {
        if (!resolved.startsWith("packages/application/src/") && !resolved.startsWith("packages/domain/src/") && !resolved.startsWith("packages/authentication/src/") && resolved !== "node:crypto" && resolved !== "node:buffer") {
          violations.push(`${rel} -> ${resolved} (packages/application may only import domain, authentication, itself, and node:crypto/node:buffer)`);
        }
      } else if (rel.startsWith("adapters/postgres/src/")) {
        if (resolved.startsWith("adapters/media/") || resolved.startsWith("apps/")) {
          violations.push(`${rel} -> ${resolved} (adapters/postgres cannot import adapters/media or apps/*)`);
        }
      } else if (rel.startsWith("adapters/media/src/")) {
        if (resolved.startsWith("adapters/postgres/") || resolved.startsWith("apps/")) {
          violations.push(`${rel} -> ${resolved} (adapters/media cannot import adapters/postgres or apps/*)`);
        }
      } else if (rel.startsWith("apps/web/src/")) {
        if (resolved.startsWith("apps/api/") || resolved.startsWith("adapters/") || resolved.startsWith("node:") || ["fastify", "pg", "sharp"].includes(resolved)) {
          violations.push(`${rel} -> ${resolved} (apps/web cannot import backend API, adapters, server packages, or node:* builtins)`);
        }
        if (rel.startsWith("apps/web/src/v2/") && resolved.startsWith("apps/web/src/app/")) {
          violations.push(`${rel} -> ${resolved} (apps/web/src/v2 must remain decoupled from legacy apps/web/src/app; place shared modules under apps/web/src/<domain>/)`);
        }
        // This standalone production entry mounts just its page, never the authenticated workbench.
        const mobilePageEntry = rel === "apps/web/src/buying-scout-mobile/bootstrap.ts"
          && resolved === "apps/web/src/v2/pages/buying-scout/index.ts";
        if (!mobilePageEntry && !rel.startsWith("apps/web/src/app/") && !rel.startsWith("apps/web/src/v2/") && (resolved.startsWith("apps/web/src/app/") || resolved.startsWith("apps/web/src/v2/"))) {
          violations.push(`${rel} -> ${resolved} (shared apps/web/src/<domain> modules cannot depend upward on app/ or v2/ UI shells)`);
        }
      } else if (/^apps\/api\/src\/[^/]+-http\.ts$/.test(rel)) {
        if (resolved.startsWith("adapters/")) {
          violations.push(`${rel} -> ${resolved} (HTTP plugins in apps/api/src/*-http.ts must depend on packages/application ports, never adapters/*)`);
        }
        if (/^apps\/api\/src\/[^/]+-http\.ts$/.test(resolved) && resolved !== rel) {
          violations.push(`${rel} -> ${resolved} (HTTP plugins in apps/api/src/*-http.ts must not laterally import other *-http.ts plugins; share transport primitives via http-plugin-helpers.ts)`);
        }
      }
    }
  }
  assert.deepEqual(violations, [], `Found layered architecture import violation(s):\n${violations.join("\n")}`);
});

test("architecture gate: zero raw naijue_erp SQL in non-test apps/api source files", () => {
  const violations: string[] = [];
  const apiFiles = collectFiles(
    path.join(REPO_ROOT, "apps/api/src"),
    (_rel, name) => /\.(ts|tsx)$/.test(name) && !isTestFile(name),
  );
  for (const file of apiFiles) {
    const lines = fs.readFileSync(file, "utf8").split("\n");
    for (let i = 0; i < lines.length; i++) {
      if (lines[i]!.includes("naijue_erp.")) {
        violations.push(`${path.relative(REPO_ROOT, file)}:${i + 1}: move SQL into adapters/postgres/src/`);
      }
    }
  }
  assert.deepEqual(violations, [], `Found raw SQL in apps/api/src:\n${violations.join("\n")}`);
});

test("architecture gate: frontend single-tree hygiene (no orphan tsconfigs or unreachable non-test files)", () => {
  const webSrcRoot = path.join(REPO_ROOT, "apps/web/src");
  const nestedTsconfigs = collectFiles(webSrcRoot, (_rel, name) => name === "tsconfig.json")
    .map(file => path.relative(REPO_ROOT, file).replace(/\\/g, "/"));
  assert.deepEqual(nestedTsconfigs, [], `Found orphan nested tsconfig.json under apps/web/src:\n${nestedTsconfigs.join("\n")}`);

  const webFiles = collectFiles(
    webSrcRoot,
    (rel, name) => /\.(ts|tsx|css)$/.test(name) && !name.endsWith(".d.ts") && !isTestFile(name) && !/(?:^|\/)fixtures(?:\.test-support)?\.ts$/.test(rel),
  );
  const visited = new Set<string>();
  const queue: string[] = [
    path.join(webSrcRoot, "v2/bootstrap.tsx"),
    path.join(webSrcRoot, "v2/help-sales-bootstrap.tsx"),
    path.join(webSrcRoot, "mobile-photo/bootstrap.ts"),
    path.join(webSrcRoot, "buying-scout-mobile/bootstrap.ts"),
    path.join(webSrcRoot, "v2/mobile-replenish/bootstrap.ts"),
    path.join(webSrcRoot, "production-host/configuration.ts"),
  ];
  const resolveLocal = (fromFile: string, spec: string): string | null => {
    const clean = spec.split("?")[0]!;
    if (!clean.startsWith(".")) return null;
    const base = path.resolve(path.dirname(fromFile), clean);
    if (fs.existsSync(base) && fs.statSync(base).isFile()) return base;
    for (const ext of [".ts", ".tsx", ".css"]) {
      if (fs.existsSync(base + ext)) return base + ext;
    }
    return null;
  };
  while (queue.length > 0) {
    const current = queue.pop()!;
    if (visited.has(current) || !fs.existsSync(current)) continue;
    visited.add(current);
    if (current.endsWith(".css")) {
      const css = fs.readFileSync(current, "utf8");
      for (const match of css.matchAll(/@import\s+(?:url\()?["']([^"']+)["']\)?/g)) {
        const target = resolveLocal(current, match[1]!);
        if (target) queue.push(target);
      }
    } else {
      for (const spec of extractAllModuleSpecifiers(current)) {
        const target = resolveLocal(current, spec);
        if (target) queue.push(target);
      }
    }
  }
  const unreachable = webFiles
    .filter(file => !visited.has(file))
    .map(file => path.relative(REPO_ROOT, file).replace(/\\/g, "/"))
    .sort();
  assert.deepEqual(
    unreachable,
    [],
    `Found unreachable non-test frontend file(s) not referenced by production entrypoints:\n${unreachable.join("\n")}`,
  );
});

test("architecture gate: test suite hygiene (TypeScript only, all *.test.ts executed by package.json)", () => {
  const walkAll = (dir: string, out: string[] = []): string[] => {
    if (!fs.existsSync(dir)) return out;
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (entry.name === "node_modules" || entry.name === "dist" || entry.name === ".git") continue;
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walkAll(full, out);
      else out.push(full);
    }
    return out;
  };
  const allRepoFiles = walkAll(REPO_ROOT);
  const nonTsTests = allRepoFiles
    .filter(file => /\.(test|spec)\.(mjs|js|cjs)$/.test(path.basename(file)))
    .map(file => path.relative(REPO_ROOT, file).replace(/\\/g, "/"))
    .sort();
  assert.deepEqual(nonTsTests, [], `Found non-TypeScript test file(s); migrate to .test.ts:\n${nonTsTests.join("\n")}`);

  const pkg = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, "package.json"), "utf8")) as { scripts: Record<string, string> };
  const testGlobs = [...(pkg.scripts.test ?? "").split(/\s+/), ...(pkg.scripts["test:web:dom"] ?? "").split(/\s+/)]
    .filter(token => token.endsWith(".test.ts"));
  const matchers = testGlobs.map(glob => new RegExp("^" + glob.replace(/[.+^${}()|[\]\\]/g, "\\$&").replace(/\*/g, "[^/]+") + "$"));
  const uncovered = allRepoFiles
    .filter(file => file.endsWith(".test.ts"))
    .map(file => path.relative(REPO_ROOT, file).replace(/\\/g, "/"))
    .filter(rel => !matchers.some(rx => rx.test(rel)))
    .sort();
  assert.deepEqual(uncovered, [], `Found *.test.ts file(s) not covered by package.json test scripts:\n${uncovered.join("\n")}`);
});

test("architecture gate: request-diagnostics route registry stays synced with HTTP plugins", () => {
  for (const retired of ["/auth/change-password", "/product-maintenance/commands", "/accounts/commands", "/sales/settlement-statistics/query", "/products/commands", "/sales/prepare-create", "/sales/prepare-existing", "/transfers/prepare-create", "/transfers/prepare-existing"]) {
    assert.equal(DIAGNOSTIC_ROUTES.has(retired), false, `Retired route ${retired} must not remain in DIAGNOSTIC_ROUTES`);
  }
  assert.equal(DIAGNOSTIC_ROUTES.has("/auth/password"), true, "/auth/password must be registered in DIAGNOSTIC_ROUTES");
  assert.equal(DIAGNOSTIC_ROUTES.has("/healthz"), true, "/healthz must be registered in DIAGNOSTIC_ROUTES");
  assert.equal(DIAGNOSTIC_ROUTES.has("/readyz"), true, "/readyz must be registered in DIAGNOSTIC_ROUTES");
  assert.equal(DIAGNOSTIC_READ_ROUTES.has("/products/media/:productId/:imageId/:revision/:variant"), true);

  const apiDir = path.join(REPO_ROOT, "apps/api/src");
  const httpFiles = fs.readdirSync(apiDir)
    .filter(name => (name.endsWith("-http.ts") || name === "authentication.ts") && !isTestFile(name))
    .map(name => path.join(apiDir, name));

  const missing: string[] = [];
  const routePattern = /^\/[a-z][a-z0-9-]*\/[a-z0-9/_:-]*(?:\/query|\/commands|\/by-id|\/uploads|\/prepare-[a-z]+|\/receipts\/:requestKey)$/;
  for (const file of httpFiles) {
    const source = fs.readFileSync(file, "utf8");
    const sf = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, false, ts.ScriptKind.TS);
    const visit = (node: ts.Node): void => {
      if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression)
        && ["get", "post", "put", "patch", "delete"].includes(node.expression.name.text) && node.arguments.length >= 1) {
        const arg0 = node.arguments[0]!;
        if (ts.isStringLiteral(arg0) && arg0.text.startsWith("/") && !DIAGNOSTIC_ROUTES.has(arg0.text)) {
          missing.push(`${path.basename(file)}: ${arg0.text}`);
        }
      } else if (ts.isStringLiteral(node) && routePattern.test(node.text) && !DIAGNOSTIC_ROUTES.has(node.text)) {
        missing.push(`${path.basename(file)}: ${node.text}`);
      }
      ts.forEachChild(node, visit);
    };
    visit(sf);
  }
  assert.deepEqual(missing, [], `API route(s) missing from apps/api/src/request-diagnostics.ts:\n${missing.join("\n")}`);
});

test("architecture gate: canonical UI role, hall, and supplier terminology in apps/web/src", () => {
  const violations: string[] = [];
  const forbiddenTerms = /(?:业务员|销售员|导购|店员|仓管|库管|展厅|供货商|厂商)/;
  const webTsFiles = collectFiles(
    path.join(REPO_ROOT, "apps/web/src"),
    (_rel, name) => /\.(ts|tsx)$/.test(name) && !isTestFile(name),
  );
  for (const file of webTsFiles) {
    const lines = fs.readFileSync(file, "utf8").split("\n");
    for (let i = 0; i < lines.length; i++) {
      const match = forbiddenTerms.exec(lines[i]!);
      if (match) {
        violations.push(`${path.relative(REPO_ROOT, file)}:${i + 1}: found "${match[0]}" — use canonical system terms (营业员, 仓库人员, 管理员, 营业厅, 供应商)`);
      }
    }
  }
  assert.deepEqual(violations, [], `Found non-canonical UI terminology:\n${violations.join("\n")}`);
});

test("architecture gate: no internal technical jargon in apps/web/src UI copy", () => {
  const violations: string[] = [];
  const forbiddenJargon = /(?:请输入有效原条码|未找到这个原条码|尚未取得流水|合计未取得|兴业银行收款码|九价完整性凭据|原生新单准备|原生草稿编辑合同|实际规格坐标|基线感知写入|原始双端库存流水|64KiB|请求预算|导出预算|1024\s*字节|256\s*字节|未发送保存请求|尚未发送保存命令|历史方案仅在可核实|当前商品详情未提供具体未生成原因)/;
  const webTsFiles = collectFiles(
    path.join(REPO_ROOT, "apps/web/src"),
    (_rel, name) => /\.(ts|tsx)$/.test(name) && !isTestFile(name),
  );
  for (const file of webTsFiles) {
    const lines = fs.readFileSync(file, "utf8").split("\n");
    for (let i = 0; i < lines.length; i++) {
      const match = forbiddenJargon.exec(lines[i]!);
      if (match) {
        violations.push(`${path.relative(REPO_ROOT, file)}:${i + 1}: found "${match[0]}" — rewrite in plain user-facing Chinese`);
      }
    }
  }
  assert.deepEqual(violations, [], `Found internal technical jargon in UI copy:\n${violations.join("\n")}`);
});

test("architecture gate: package.json typecheck covers every non-build tsconfig.json", () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, "package.json"), "utf8")) as { scripts: Record<string, string> };
  const typecheckCmd = pkg.scripts.typecheck ?? "";
  const tsconfigs = collectFiles(REPO_ROOT, (_rel, name) => name === "tsconfig.json")
    .map(file => path.relative(REPO_ROOT, file).replace(/\\/g, "/"))
    .sort();
  const missing = tsconfigs.filter(rel => !typecheckCmd.includes(rel));
  assert.deepEqual(missing, [], `package.json scripts.typecheck must cover all tsconfig.json files (missing: ${missing.join(", ")})`);
});

test("architecture gate: list/ledger filter forms never auto-query on Enter submit and require explicit 查询 button", () => {
  const violations: string[] = [];
  const runtimeFiles = collectFiles(
    path.join(REPO_ROOT, "apps/web/src/v2"),
    (_rel, name) => /\.(ts|tsx)$/.test(name) && !isTestFile(name),
  );
  const filterFormPattern = /(?:filter|iw-query)/i;
  for (const file of runtimeFiles) {
    const source = fs.readFileSync(file, "utf8");
    const sf = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true, file.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
    const rel = path.relative(REPO_ROOT, file).replace(/\\/g, "/");
    const attrText = (attrs: ts.JsxAttributes, name: string): string | null => {
      for (const prop of attrs.properties) {
        if (ts.isJsxAttribute(prop) && prop.name.getText(sf) === name && prop.initializer) {
          return prop.initializer.getText(sf);
        }
      }
      return null;
    };
    const visit = (node: ts.Node, inFilterForm: boolean): void => {
      let nextInFilterForm = inFilterForm;
      if (ts.isJsxElement(node) && node.openingElement.tagName.getText(sf) === "form") {
        const idText = attrText(node.openingElement.attributes, "id") ?? "";
        const classText = attrText(node.openingElement.attributes, "className") ?? "";
        if (filterFormPattern.test(idText) || filterFormPattern.test(classText)) {
          nextInFilterForm = true;
          const onSubmit = attrText(node.openingElement.attributes, "onSubmit") ?? "";
          if (/\b(?:run|read|query|apply|search)\s*\(/.test(onSubmit)) {
            const line = sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1;
            violations.push(`${rel}:${line}: filter <form> onSubmit must only preventDefault() so Enter does not auto-requery`);
          }
        }
      }
      if (nextInFilterForm && ts.isJsxElement(node) && node.openingElement.tagName.getText(sf) === "button") {
        const bodyText = node.children.map(c => c.getText(sf)).join("").trim();
        if (bodyText.includes("查询")) {
          const typeAttr = attrText(node.openingElement.attributes, "type") ?? "";
          const onClickAttr = attrText(node.openingElement.attributes, "onClick") ?? "";
          if (!/["']button["']/.test(typeAttr) || !onClickAttr) {
            const line = sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1;
            violations.push(`${rel}:${line}: 查询 <button> inside filter <form> must declare type="button" and explicit onClick`);
          }
        }
      }
      if (nextInFilterForm && (ts.isJsxSelfClosingElement(node) || ts.isJsxOpeningElement(node))) {
        const tag = node.tagName.getText(sf);
        if (tag === "Input" || tag === "input") {
          const onPressEnter = attrText(node.attributes, "onPressEnter");
          if (onPressEnter) {
            const line = sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1;
            violations.push(`${rel}:${line}: filter input must not bind onPressEnter auto-query`);
          }
        }
      }
      ts.forEachChild(node, child => visit(child, nextInFilterForm));
    };
    visit(sf, false);
  }
  assert.deepEqual(violations, [], `Found filter auto-query violations:\n${violations.join("\n")}`);
});

test("architecture gate: destructive ConfirmDialog and SettingsDialog actions require danger tone and consequence copy", () => {
  const violations: string[] = [];
  const runtimeFiles = collectFiles(
    path.join(REPO_ROOT, "apps/web/src/v2"),
    (_rel, name) => /\.(ts|tsx)$/.test(name) && !isTestFile(name),
  );
  const destructivePattern = /(?:作废|删|放弃|离职|停用|VOID|delete|discard)/;
  for (const file of runtimeFiles) {
    const source = fs.readFileSync(file, "utf8");
    const sf = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true, file.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
    const rel = path.relative(REPO_ROOT, file).replace(/\\/g, "/");
    const attrText = (attrs: ts.JsxAttributes, name: string): string | null => {
      for (const prop of attrs.properties) {
        if (ts.isJsxAttribute(prop) && prop.name.getText(sf) === name && prop.initializer) {
          return prop.initializer.getText(sf);
        }
      }
      return null;
    };
    const visit = (node: ts.Node): void => {
      if (ts.isJsxElement(node)) {
        const tag = node.openingElement.tagName.getText(sf);
        if (tag === "ConfirmDialog") {
          const title = attrText(node.openingElement.attributes, "title") ?? "";
          const confirmLabel = attrText(node.openingElement.attributes, "confirmLabel") ?? "";
          if (destructivePattern.test(title) || destructivePattern.test(confirmLabel)) {
            const tone = attrText(node.openingElement.attributes, "tone") ?? "";
            const line = sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1;
            if (!tone.includes("danger")) {
              violations.push(`${rel}:${line}: destructive ConfirmDialog must set tone="danger" (or danger branch)`);
            }
            const hasChildren = node.children.some(child => child.getText(sf).trim().length > 0);
            if (!hasChildren) {
              violations.push(`${rel}:${line}: destructive ConfirmDialog must explain consequences in children`);
            }
          }
        } else if (tag === "SettingsDialog") {
          const title = attrText(node.openingElement.attributes, "title") ?? "";
          const okText = attrText(node.openingElement.attributes, "okText") ?? "";
          if (/(?:DISABLE|LEAVE|停用|离职|关闭登录权限)/.test(title) || /(?:DISABLE|LEAVE|确认停用|确认离职|确认关闭)/.test(okText)) {
            const okButtonProps = attrText(node.openingElement.attributes, "okButtonProps") ?? "";
            if (!okButtonProps.includes("danger")) {
              const line = sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1;
              violations.push(`${rel}:${line}: destructive SettingsDialog (DISABLE/LEAVE) must set danger status in okButtonProps`);
            }
          }
        }
      }
      ts.forEachChild(node, visit);
    };
    visit(sf);
  }
  const v2Files = collectFiles(
    path.join(REPO_ROOT, "apps/web/src/v2"),
    (_rel, name) => /\.(ts|tsx)$/.test(name) && !isTestFile(name),
  );
  for (const file of v2Files) {
    const source = fs.readFileSync(file, "utf8");
    const sf = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true, file.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
    const rel = path.relative(REPO_ROOT, file).replace(/\\/g, "/");
    const attrText = (attrs: ts.JsxAttributes, name: string): string | null => {
      for (const prop of attrs.properties) {
        if (ts.isJsxAttribute(prop) && prop.name.getText(sf) === name && prop.initializer) {
          return prop.initializer.getText(sf);
        }
      }
      return null;
    };
    const visitV2 = (node: ts.Node): void => {
      if (ts.isJsxElement(node) && node.openingElement.tagName.getText(sf) === "UiModal") {
        const footer = attrText(node.openingElement.attributes, "footer") ?? "";
        if (/确认作废|确认删除|放弃修改|确认停用|确认离职/.test(footer)) {
          const line = sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1;
          if (!footer.includes("danger")) {
            violations.push(`${rel}:${line}: destructive UiModal footer must set status="danger" on the confirm button`);
          }
          const hasChildren = node.children.some(child => child.getText(sf).trim().length > 0);
          if (!hasChildren) {
            violations.push(`${rel}:${line}: destructive UiModal must explain consequences in children`);
          }
        }
      }
      ts.forEachChild(node, visitV2);
    };
    visitV2(sf);
  }
  assert.deepEqual(violations, [], `Found destructive confirmation UX violations:\n${violations.join("\n")}`);
});

test("architecture gate: zero retired API route literals in non-test apps/api and apps/web source", () => {
  const retired = ["/sales/settlement-statistics/query", "/products/commands", "/sales/prepare-create", "/sales/prepare-existing", "/transfers/prepare-create", "/transfers/prepare-existing"];
  const violations: string[] = [];
  for (const root of ["apps/api/src", "apps/web/src"]) {
    const files = collectFiles(path.join(REPO_ROOT, root), (_rel, name) => /\.(ts|tsx)$/.test(name) && !isTestFile(name));
    for (const file of files) {
      const source = fs.readFileSync(file, "utf8");
      const sf = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, false, file.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
      const rel = path.relative(REPO_ROOT, file).replace(/\\/g, "/");
      const visit = (node: ts.Node): void => {
        if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) {
          if (retired.includes(node.text)) {
            const line = sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1;
            violations.push(`${rel}:${line}: retired route "${node.text}" must not be referenced`);
          }
        }
        ts.forEachChild(node, visit);
      };
      visit(sf);
    }
  }
  assert.deepEqual(violations, [], `Found retired API endpoint reference(s):\n${violations.join("\n")}`);
});

test("architecture gate: inventory output limits, zero not-applicable literals, and canonical print titles", () => {
  assert.equal(inventoryOutputLimits.rows, 50_000, "inventoryOutputLimits.rows must stay at 50,000");

  const webTsFiles = collectFiles(
    path.join(REPO_ROOT, "apps/web/src"),
    (_rel, name) => /\.(ts|tsx)$/.test(name) && !isTestFile(name),
  );
  const notApplicableHits: string[] = [];
  for (const file of webTsFiles) {
    const lines = fs.readFileSync(file, "utf8").split("\n");
    for (let i = 0; i < lines.length; i++) {
      if (lines[i]!.includes("not-applicable")) {
        notApplicableHits.push(`${path.relative(REPO_ROOT, file)}:${i + 1}`);
      }
    }
  }
  assert.deepEqual(notApplicableHits, [], `Found retired not-applicable UI logic:\n${notApplicableHits.join("\n")}`);

  const contractsSrc = fs.readFileSync(path.join(REPO_ROOT, "apps/web/src/components/document-output-contracts.ts"), "utf8");
  assert.ok(contractsSrc.includes("title: '杰威亚服饰 · 销货单'"), "salesDocumentOutput title must be '杰威亚服饰 · 销货单'");
  assert.ok(contractsSrc.includes("title: '杰威亚服饰 · 调拨单'"), "transferDocumentOutput title must be '杰威亚服饰 · 调拨单'");
  assert.ok(contractsSrc.includes("title: '杰威亚服饰 · 进货单'"), "purchaseDocumentOutput title must be '杰威亚服饰 · 进货单'");
});

test("architecture gate: SALESPERSON approval is strictly guarded (no UNAPPROVE/batch, special-case & negative-stock hard blocks)", () => {
  const salesAuth = fs.readFileSync(path.join(REPO_ROOT, "packages/application/src/sales-authorization.ts"), "utf8");
  assert.ok(salesAuth.includes('action !== "UNAPPROVE"'), "sales-authorization.ts must block SALESPERSON UNAPPROVE");
  assert.ok(salesAuth.includes("document.header.hallId === identity.hallId || document.header.createdByAccountId === actor.accountId"), "sales-authorization.ts must scope SALESPERSON APPROVE to current hall or own creator");
  const editorSession = fs.readFileSync(path.join(REPO_ROOT, "apps/web/src/sales/commands/editor-session.ts"), "utf8");
  assert.ok(
    editorSession.includes("header.hallId === null || action === 'UNAPPROVE'")
      && !editorSession.includes("header.hallId === null || action === 'APPROVE' || action === 'UNAPPROVE'"),
    "editor-session.ts must allow SALESPERSON APPROVE (scoped to hall/creator) and still block UNAPPROVE",
  );
  const salesFacts = fs.readFileSync(path.join(REPO_ROOT, "packages/application/src/sales-native-facts.ts"), "utf8");
  assert.ok(salesFacts.includes("enforceMinimumPriceOnApprove") && salesFacts.includes("forbidGiftAndZeroPriceOnApprove"), "sales-native-facts.ts must enforce salesperson special-case approval guards");
  const salesService = fs.readFileSync(path.join(REPO_ROOT, "packages/application/src/sales-service.ts"), "utf8");
  assert.ok(salesService.includes("disallowNegativeStock"), "sales-service.ts must hard-block salesperson negative stock approval");
  const transferService = fs.readFileSync(path.join(REPO_ROOT, "packages/application/src/transfer-service.ts"), "utf8");
  assert.ok(transferService.includes("skipNegativeStockForIncomingHallSalesperson"), "transfer-service.ts must exempt incoming-hall salesperson approval from negative-stock blocking");
  const transferPolicy = fs.readFileSync(path.join(REPO_ROOT, "packages/application/src/transfer-policy.ts"), "utf8");
  assert.ok(transferPolicy.includes('action !== "UNAPPROVE"'), "transfer-policy.ts must block SALESPERSON UNAPPROVE");
  const salespersonSalesCaps = getSalesRoleCapabilities({ role: "SALESPERSON", roles: ["SALESPERSON"] });
  assert.equal(salespersonSalesCaps.canApprove, true, "V2 sales allows SALESPERSON single-document approve");
  assert.equal(salespersonSalesCaps.canBatchApprove, false, "V2 sales must forbid SALESPERSON batch approve");
  assert.equal(salespersonSalesCaps.canUnapprove, false, "V2 sales must forbid SALESPERSON unapprove");
  assert.equal(salespersonSalesCaps.blockBelowMinimumApprove, true, "V2 sales must enforce below-minimum block for SALESPERSON");
  assert.equal(salespersonSalesCaps.restrictSpecialApprove, true, "V2 sales must enforce special-case approval restrictions for SALESPERSON");
  assert.equal(
    canUnapproveTransfer({ accountId: "00000000-0000-4000-8000-000000000001", role: "SALESPERSON", roles: ["SALESPERSON"], hallId: "00000000-0000-4000-8000-000000000002" }),
    false,
    "V2 transfer must forbid SALESPERSON unapprove",
  );
});

test("architecture gate: postgres migration prefixes stay uniquely numbered beyond frozen historical duplicates", () => {
  const migrationsDir = path.join(REPO_ROOT, "adapters/postgres/migrations");
  const files = fs.readdirSync(migrationsDir).sort();
  const frozenLegacyDuplicates: Readonly<Record<string, readonly string[]>> = {
    "0009": ["0009_replenishment_orders.sql", "0009_sales_credit_and_customer_pricing.sql"],
    "0010": ["0010_label_printing.sql", "0010_monthly_document_numbers.sql", "0010_sales_ar_balance_and_history_index.sql"],
  };
  const byPrefix = new Map<string, string[]>();
  const invalidNames: string[] = [];

  for (const name of files) {
    const match = /^(\d{4})_[a-z0-9_]+\.sql$/.exec(name);
    if (!match) {
      invalidNames.push(name);
      continue;
    }
    const prefix = match[1]!;
    const bucket = byPrefix.get(prefix) ?? [];
    bucket.push(name);
    byPrefix.set(prefix, bucket);
  }
  assert.deepEqual(invalidNames, [], `Migration filenames must match NNNN_snake_case.sql: ${invalidNames.join(", ")}`);

  const duplicateViolations: string[] = [];
  for (const [prefix, bucket] of byPrefix.entries()) {
    if (bucket.length <= 1) continue;
    const allowed = frozenLegacyDuplicates[prefix];
    if (!allowed || bucket.length !== allowed.length || bucket.some((file, idx) => file !== allowed[idx])) {
      duplicateViolations.push(
        `Prefix ${prefix} has multiple migrations (${bucket.join(", ")}); assign each new migration a unique strictly increasing NNNN_ prefix.`,
      );
    }
  }
  assert.deepEqual(duplicateViolations, [], duplicateViolations.join("\n"));
});

test("architecture gate: zero jszip imports in non-test web source and production bundler", () => {
  const violations: string[] = [];
  const webFiles = collectFiles(
    path.join(REPO_ROOT, "apps/web/src"),
    (_rel, name) => /\.(ts|tsx|js|jsx|mjs)$/.test(name) && !isTestFile(name),
  );
  webFiles.push(path.join(REPO_ROOT, "apps/web/build-production-host.mjs"));
  for (const file of webFiles) {
    const lines = fs.readFileSync(file, "utf8").split("\n");
    for (let i = 0; i < lines.length; i++) {
      if (/\bjszip\b/i.test(lines[i]!)) {
        violations.push(`${path.relative(REPO_ROOT, file)}:${i + 1}: ${lines[i]!.trim()}`);
      }
    }
  }
  assert.deepEqual(violations, [], `Production web source must use native CompressionStream ZIP builder instead of jszip:\n${violations.join("\n")}`);
});

test("architecture gate: zero retired materialized inventory view probes or dead hall batch CTEs in postgres adapters", () => {
  const violations: string[] = [];
  const pgFiles = collectFiles(
    path.join(REPO_ROOT, "adapters/postgres/src"),
    (_rel, name) => /\.ts$/.test(name) && !isTestFile(name),
  );
  const retired = /\b(?:inventory_maintained_state_v1|inventory_maintained_key_v1|HISTORICAL_SALES_HALL_BATCH_CTES)\b/;
  for (const file of pgFiles) {
    const lines = fs.readFileSync(file, "utf8").split("\n");
    for (let i = 0; i < lines.length; i++) {
      const m = retired.exec(lines[i]!);
      if (m) {
        violations.push(`${path.relative(REPO_ROOT, file)}:${i + 1}: retired symbol "${m[0]}"`);
      }
    }
  }
  assert.deepEqual(violations, [], `Found retired dead SQL symbol(s) in adapters/postgres/src:\n${violations.join("\n")}`);
});

test("architecture gate: npm run check and CI workflow cover dependencies, all tsconfigs, build smoke, tests, and postgres schema", () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, "package.json"), "utf8")) as { scripts: Record<string, string> };
  const checkCmd = pkg.scripts.check ?? "";
  assert.ok(checkCmd.includes("scripts/run-check-parallel.mjs"), "package.json scripts.check must run scripts/run-check-parallel.mjs");
  for (const cfg of ["tsconfig.json", "apps/web/tsconfig.json"]) {
    assert.ok(checkCmd.includes(cfg), `package.json scripts.check must typecheck ${cfg}`);
  }

  const runnerSrc = fs.readFileSync(path.join(REPO_ROOT, "scripts/run-check-parallel.mjs"), "utf8");
  for (const requiredStep of ["scripts/verify-dependencies.mjs", "scripts/smoke-build.mjs", "'npm', ['test']"]) {
    assert.ok(runnerSrc.includes(requiredStep), `scripts/run-check-parallel.mjs must execute ${requiredStep}`);
  }

  const rootTsconfig = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, "tsconfig.json"), "utf8")) as { exclude?: string[] };
  assert.ok(
    (rootTsconfig.exclude ?? []).includes("apps/web/**"),
    "root tsconfig.json must exclude apps/web/** so frontend files are not double-typechecked against apps/web/tsconfig.json",
  );

  const ciYml = fs.readFileSync(path.join(REPO_ROOT, ".github/workflows/ci.yml"), "utf8");
  assert.match(ciYml, /\bnpm run check\b/, "ci.yml must run npm run check");
  assert.match(ciYml, /\bnpm run verify:postgres\b/, "ci.yml must run npm run verify:postgres");
});

test("architecture gate: every post-0010 postgres migration is registered in naijue-ctl.sh DEFAULT_IDEMPOTENT_MIGRATIONS", () => {
  const ctlSrc = fs.readFileSync(path.join(REPO_ROOT, "scripts/ops/naijue-ctl.sh"), "utf8");
  const blockMatch = /DEFAULT_IDEMPOTENT_MIGRATIONS=\(\s*([\s\S]*?)\s*\)/.exec(ctlSrc);
  assert.ok(blockMatch, "scripts/ops/naijue-ctl.sh must declare DEFAULT_IDEMPOTENT_MIGRATIONS=(...)");

  const registered: string[] = [];
  for (const m of blockMatch[1]!.matchAll(/"([^"]+)"/g)) {
    registered.push(m[1]!);
  }
  assert.ok(registered.length > 0, "DEFAULT_IDEMPOTENT_MIGRATIONS cannot be empty");

  for (const rel of registered) {
    assert.ok(fs.existsSync(path.join(REPO_ROOT, rel)), `Registered migration does not exist on disk: ${rel}`);
  }

  const registeredSet = new Set(registered);
  const pre0011Managed = new Set([
    "0003_finance_schema.sql",
    "0009_sales_credit_and_customer_pricing.sql",
    "0010_sales_ar_balance_and_history_index.sql",
  ]);
  const migrationsDir = path.join(REPO_ROOT, "adapters/postgres/migrations");
  const missing: string[] = [];
  for (const file of fs.readdirSync(migrationsDir).filter(f => f.endsWith(".sql")).sort()) {
    const prefixNum = Number(file.slice(0, 4));
    if (prefixNum >= 11 || pre0011Managed.has(file)) {
      const rel = `adapters/postgres/migrations/${file}`;
      if (!registeredSet.has(rel)) {
        missing.push(rel);
      }
    }
  }
  assert.deepEqual(
    missing,
    [],
    `Idempotent migrations missing from scripts/ops/naijue-ctl.sh DEFAULT_IDEMPOTENT_MIGRATIONS (required for prod origin/main gate):\n${missing.join("\n")}`,
  );
});

test("architecture gate: cross-layer module RBAC matrix (finance ADMIN|FINANCE, purchase/stocktake ADMIN|WAREHOUSE, ledger supplier/cost masking)", () => {
  const financeRoutes = [
    "finance",
    "finance/bookkeeping",
    "finance/profit",
    "finance/reconciliation",
    "finance/accounts",
    "settings/finance-categories",
    "finance-bookkeeping",
    "finance-reconciliation",
  ];
  for (const route of financeRoutes) {
    assert.equal(canAccessRouteForRole(route, "ADMIN"), true, `ADMIN must access ${route}`);
    assert.equal(canAccessRouteForRole(route, "FINANCE"), true, `FINANCE must access ${route}`);
    assert.equal(canAccessRouteForRole(route, "WAREHOUSE"), false, `WAREHOUSE must be blocked from ${route}`);
    assert.equal(canAccessRouteForRole(route, "SALESPERSON"), false, `SALESPERSON must be blocked from ${route}`);
    assert.equal(canAccessRoute(route, { role: "WAREHOUSE", roles: ["WAREHOUSE", "FINANCE"] }), true, `Multi-role WAREHOUSE+FINANCE must access ${route}`);
  }

  const purchaseRoutes = ["purchase", "purchase/new", "purchase/view/po-1", "purchases"];
  for (const route of purchaseRoutes) {
    assert.equal(canAccessRouteForRole(route, "ADMIN"), true, `ADMIN must access ${route}`);
    assert.equal(canAccessRouteForRole(route, "WAREHOUSE"), true, `WAREHOUSE must access ${route}`);
    assert.equal(canAccessRouteForRole(route, "FINANCE"), false, `FINANCE must be blocked from ${route}`);
    assert.equal(canAccessRouteForRole(route, "SALESPERSON"), false, `SALESPERSON must be blocked from ${route}`);
    assert.equal(canAccessRoute(route, { role: "WAREHOUSE", roles: ["WAREHOUSE", "FINANCE"] }), true, `Multi-role WAREHOUSE+FINANCE must access ${route}`);
  }

  for (const role of ["ADMIN", "WAREHOUSE", "FINANCE", "SALESPERSON"] as const) {
    assert.equal(canAccessRouteForRole("stocktake", role), false, `Unlaunched stocktake UI route must stay hidden for ${role}`);
    assert.equal(canAccessRouteForRole("stocktake/new", role), false, `Unlaunched stocktake/new UI route must stay hidden for ${role}`);
  }

  const financeStoreSrc = fs.readFileSync(path.join(REPO_ROOT, "adapters/postgres/src/finance-store.ts"), "utf8");
  assert.match(financeStoreSrc, /hasAnyStaffRole\(subject,\s*"ADMIN",\s*"FINANCE"\)/, "finance-store.ts must restrict finance access to ADMIN and FINANCE");
  const financeReaderSrc = fs.readFileSync(path.join(REPO_ROOT, "adapters/postgres/src/finance-query-reader.ts"), "utf8");
  assert.match(financeReaderSrc, /\bassertFinanceActor\b/, "finance-query-reader.ts must enforce assertFinanceActor on every snapshot read");

  const purchaseReaderSrc = fs.readFileSync(path.join(REPO_ROOT, "adapters/postgres/src/purchase-query-reader.ts"), "utf8");
  assert.match(
    purchaseReaderSrc,
    /hasAnyStaffRole\(identity,\s*"ADMIN",\s*"WAREHOUSE"\)/,
    "purchase-query-reader.ts must restrict purchase reads via canonical multi-role hasAnyStaffRole(identity, ADMIN, WAREHOUSE)",
  );
  const stocktakeHttpSrc = fs.readFileSync(path.join(REPO_ROOT, "apps/api/src/stocktake-http.ts"), "utf8");
  assert.match(
    stocktakeHttpSrc,
    /!hasAnyStaffRole\(actor,\s*"ADMIN",\s*"WAREHOUSE"\)/,
    "stocktake-http.ts must enforce canonical multi-role hasAnyStaffRole(actor, ADMIN, WAREHOUSE)",
  );

  for (const rel of [
    "apps/api/src/label-printing-http.ts",
    "apps/api/src/product-color-photo-http.ts",
    "apps/api/src/purchase-http.ts",
    "apps/api/src/transfer-http.ts",
    "apps/api/src/replenishment-http.ts",
    "packages/application/src/purchase-service.ts",
    "packages/application/src/party-maintenance-service.ts",
    "packages/application/src/party-read-service.ts",
  ]) {
    const src = fs.readFileSync(path.join(REPO_ROOT, rel), "utf8");
    assert.match(src, /\bhasAnyStaffRole\b/, `${rel} must use canonical multi-role hasAnyStaffRole checks`);
    assert.doesNotMatch(src, /\b(?:actor|current|responsible|a)\.role\s*(?:===|!==)\s*["']/, `${rel} must not regress to single-role .role === / !== permission checks`);
  }

  const readAuthSrc = fs.readFileSync(path.join(REPO_ROOT, "adapters/postgres/src/source-confirmed-read-authorization.ts"), "utf8");
  assert.match(
    readAuthSrc,
    /const canSeeSupplyChain = hasAnyStaffRole\(identity,\s*"ADMIN",\s*"WAREHOUSE"\);\s*if \(canSeeSupplyChain\) return scope;\s*return Object\.freeze\(\{\s*\.\.\.scope,\s*hideSupplier:\s*true as const/,
    "source-confirmed-read-authorization.ts must set hideSupplier: true for non-ADMIN/non-WAREHOUSE roles (SALESPERSON & FINANCE)",
  );
  const ledgerReaderSrc = fs.readFileSync(path.join(REPO_ROOT, "adapters/postgres/src/inventory-ledger-query-reader.ts"), "utf8");
  assert.match(ledgerReaderSrc, /const maskPurchaseIdentity = hideSupplyChain && entry\.source\.kind === "PURCHASE";/, "inventory-ledger-query-reader.ts must mask purchase IDs/operator when hideSupplyChain is true");
  assert.doesNotMatch(ledgerReaderSrc, /\bunit_price\b|\bsupplier_id\b|\btotal_amount\b/, "inventory-ledger-query-reader.ts must never project purchase supplier or purchase price columns");

  const baseLedgerEntry = {
    id: entityId("ledger", "00000000-0000-4000-8000-000000000001"),
    operationId: entityId("operation", "00000000-0000-4000-8000-000000000002"),
    eventKind: "APPROVE" as const,
    quantityDelta: "2",
    sourceDocumentVersion: 1,
    reversesEntryId: null,
    businessDate: businessDate("2026-12-10"),
    postedAt: "2026-12-10T00:00:00.000Z",
    display: {
      date: "2026-12-10",
      businessType: "PURCHASE_IN" as const,
      sourceNumber: "PS-2026-12-0001",
      operator: { accountId: null, name: null, labelBasis: "CURRENT_REFERENCE" as const },
      balanceTransition: { state: "UNKNOWN" as const, before: null, after: null, reason: "NO_RECORDED_BALANCE_TRANSITION" as const },
      navigation: "NOT_CHECKED" as const,
    },
  };
  const purchaseEntry = {
    ...baseLedgerEntry,
    source: {
      kind: "PURCHASE" as const,
      purchaseId: entityId("purchase", "00000000-0000-4000-8000-000000000010"),
      purchaseLineId: entityId("purchaseLine", "00000000-0000-4000-8000-000000000011"),
      endpoint: "PURCHASE_WAREHOUSE" as const,
    },
  };
  const stocktakeEntry = {
    ...baseLedgerEntry,
    source: {
      kind: "STOCKTAKE" as const,
      stocktakeId: entityId("stocktake", "00000000-0000-4000-8000-000000000030"),
      stocktakeLineId: entityId("stocktakeLine", "00000000-0000-4000-8000-000000000031"),
      endpoint: "STOCKTAKE_WAREHOUSE" as const,
    },
  };
  assert.equal(canOpenLedgerSource(purchaseEntry, { role: "ADMIN" }), true);
  assert.equal(canOpenLedgerSource(purchaseEntry, { role: "WAREHOUSE" }), true);
  assert.equal(canOpenLedgerSource(purchaseEntry, { role: "FINANCE", roles: ["FINANCE", "WAREHOUSE"] }), true);
  assert.equal(canOpenLedgerSource(purchaseEntry, { role: "FINANCE" }), false);
  assert.equal(canOpenLedgerSource(purchaseEntry, { role: "SALESPERSON" }), false);
  assert.equal(canOpenLedgerSource(stocktakeEntry, { role: "ADMIN" }), false);
});

test("architecture gate: CUTOFF_HISTORY sales with empty sales_settlement are unconditionally counted as wholesale credit AR", () => {
  const financeReaderSrc = [
    "adapters/postgres/src/finance-query-reader.ts",
    "adapters/postgres/src/finance-query-shared.ts",
  ].map(rel => fs.readFileSync(path.join(REPO_ROOT, rel), "utf8")).join("\n");
  const salesArBlock = /SELECT 'CUSTOMER'::text,\s*h\.customer_id[\s\S]{0,1200}?FROM naijue_erp\.sales_header h[\s\S]{0,300}?UNION ALL/.exec(financeReaderSrc);
  assert.ok(salesArBlock, "finance-query-reader.ts partyMovementsCte must include CUSTOMER sales_header AR block");
  assert.doesNotMatch(salesArBlock[0]!, /stock_basis/, "partyMovementsCte CUSTOMER AR block must not filter out CUTOFF_HISTORY sales by stock_basis");
  assert.match(
    salesArBlock[0]!,
    /h\.net_due\s*-\s*COALESCE\(\(SELECT SUM\(CASE WHEN ss\.direction = 'REFUND' THEN -ss\.amount ELSE ss\.amount END\) FROM naijue_erp\.sales_settlement ss WHERE ss\.sales_id = h\.id\),\s*0\)/,
    "partyMovementsCte must compute full unpaid net_due when sales_settlement is empty",
  );

  for (const rel of [
    "adapters/postgres/migrations/0022_perf_100x_zero_admitted_and_daily_summaries.sql",
    "adapters/postgres/src/merchandise-analysis-reader.ts",
  ]) {
    const src = fs.readFileSync(path.join(REPO_ROOT, rel), "utf8");
    assert.match(
      src,
      /NOT\s*\(\s*sh\.stock_basis\s*=\s*'CUTOFF_HISTORY'\s*AND\s*NOT\s*EXISTS\s*\(\s*SELECT\s+1\s+FROM\s+naijue_erp\.sales_settlement\b/,
      `${rel} must exclude zero-settlement CUTOFF_HISTORY wholesale credit sales from retail classification`,
    );
  }
});

test("architecture gate: request-diagnostics readRoutes stay sorted and duplicate-free", () => {
  const src = fs.readFileSync(path.join(REPO_ROOT, "apps/api/src/request-diagnostics.ts"), "utf8");
  const match = /const readRoutes\s*=\s*new Set\(\[([\s\S]*?)\]\);/.exec(src);
  assert.ok(match, "apps/api/src/request-diagnostics.ts must declare const readRoutes = new Set([...])");
  const items = [...match[1]!.matchAll(/'([^']+)'/g)].map(m => m[1]!);
  const sorted = [...new Set(items)].sort();
  assert.deepEqual(items, sorted, "Keep readRoutes in apps/api/src/request-diagnostics.ts alphabetically sorted with no duplicates");
});

test("architecture gate: new V2 frontend unit tests live under apps/web/tests rather than root tests/", () => {
  const frozenRootV2Importers = new Set([
    "tests/adversarial-audit-regressions.test.ts",
    "tests/architecture-gate.test.ts",
    "tests/document-product-search-and-hide-stocktake.test.ts",
  ]);
  const violations: string[] = [];
  const walk = (dir: string): void => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (entry.name.endsWith(".ts")) {
        const rel = path.relative(REPO_ROOT, full).replace(/\\/g, "/");
        if (frozenRootV2Importers.has(rel)) continue;
        const specs = extractAllModuleSpecifiers(full);
        if (specs.some(s => s.includes("apps/web/src/v2/"))) {
          violations.push(`${rel}: place V2 frontend unit tests under apps/web/tests/*.test.ts`);
        }
      }
    }
  };
  walk(path.join(REPO_ROOT, "tests"));
  assert.deepEqual(violations, [], violations.join("\n"));
});

test("architecture gate: agent-facing unstructured markdown stays within empirically validated context budget", () => {
  for (const forbiddenDir of [".cursor", ".agents", ".claude", ".codex", "docs"]) {
    assert.equal(
      fs.existsSync(path.join(REPO_ROOT, forbiddenDir)),
      false,
      `Forbidden unstructured rules/docs directory "${forbiddenDir}/" found — encode enforceable rules as tests/types in tests/architecture-gate.test.ts instead of prose`,
    );
  }
  const mdFiles: string[] = [];
  const walkMd = (dir: string): void => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (entry.name === "node_modules" || entry.name === "dist" || entry.name === ".git" || entry.name === "handoff") continue;
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walkMd(full);
      else if (/\.(md|mdc)$/i.test(entry.name)) mdFiles.push(path.relative(REPO_ROOT, full).replace(/\\/g, "/"));
    }
  };
  walkMd(REPO_ROOT);
  assert.deepEqual(
    mdFiles.sort(),
    ["AGENTS.md", "README.md"],
    `Unexpected markdown/rule file(s) in repository (${mdFiles.join(", ")}); convert rules into executable checks instead of adding prose files`,
  );
  const agentsBytes = fs.statSync(path.join(REPO_ROOT, "AGENTS.md")).size;
  const readmeBytes = fs.statSync(path.join(REPO_ROOT, "README.md")).size;
  assert.ok(agentsBytes <= 600, `AGENTS.md is ${agentsBytes} bytes (budget <= 600 bytes); move enforceable rules into tests/types`);
  assert.ok(readmeBytes <= 600, `README.md is ${readmeBytes} bytes (budget <= 600 bytes); keep README minimal`);
});

test("architecture gate: zero browser-native confirm/alert/prompt dialogs, unified unsaved-leave button labels, and zero retired technical UI jargon", () => {
  const webFiles = collectFiles(
    path.join(REPO_ROOT, "apps/web/src"),
    (_rel, name) => /\.(ts|tsx)$/.test(name) && !/\.d\.ts$/.test(name) && !isTestFile(name),
  );
  const nativeDialogViolations: string[] = [];
  const retiredLeaveButtonViolations: string[] = [];
  const nativeDialogPattern = /\bwindow\.(?:confirm|alert|prompt)\s*\(/;
  const retiredLeavePattern = />\s*(?:留下来|留在本页|返回编辑|继续填写|放弃更改|放弃编辑)\s*<|不保存并离开|不提交并离开|放弃并离开|放弃并切换|放弃并关闭|放弃修改并离开|(?:cancelLabel|confirmLabel)="(?:留下来|留在本页|返回编辑|继续填写|放弃更改|放弃编辑|放弃并返回)"/;

  for (const file of webFiles) {
    const rel = path.relative(REPO_ROOT, file).replace(/\\/g, "/");
    const lines = fs.readFileSync(file, "utf8").split("\n");
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i]!;
      if (nativeDialogPattern.test(line)) {
        nativeDialogViolations.push(`${rel}:${i + 1}: replace browser-native dialog with UiModal or ConfirmDialog`);
      }
      if (retiredLeavePattern.test(line)) {
        retiredLeaveButtonViolations.push(`${rel}:${i + 1}: unify unsaved-leave modal buttons to 「继续编辑」 / 「放弃修改」`);
      }
    }
  }
  assert.deepEqual(nativeDialogViolations, [], `Found browser-native blocking dialog(s):\n${nativeDialogViolations.join("\n")}`);
  assert.deepEqual(retiredLeaveButtonViolations, [], `Found non-unified unsaved-leave button label(s):\n${retiredLeaveButtonViolations.join("\n")}`);

  const retiredJargonPattern = /缓冲中|缓冲期|静默缓冲|缓冲规则|不缓冲|缓冲截止|出纸回执|小助手回执|未完成的打印回执|原操作回执|原操作已确认|尚需重新读取|重新读取单据|尚未读回|查回原请求|查回结果|按原请求重试|正在帮你核对回执|可查回执或重试|本次提案|伪造原行|不以完整存货编码替代|技术上限|未通过校验|请求键|幂等键/;
  const copyTargets = [
    ...webFiles,
    path.join(REPO_ROOT, "adapters/postgres/src/replenishment-store.ts"),
    path.join(REPO_ROOT, "apps/api/src/batch-approve.ts"),
    path.join(REPO_ROOT, "apps/api/src/dispatch-reference-http.ts"),
    path.join(REPO_ROOT, "apps/api/src/label-printing-http.ts"),
    path.join(REPO_ROOT, "apps/api/src/stocktake-http.ts"),
  ];
  const jargonViolations: string[] = [];
  for (const file of copyTargets) {
    const source = fs.readFileSync(file, "utf8");
    const sf = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true, file.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
    const rel = path.relative(REPO_ROOT, file).replace(/\\/g, "/");
    const checkText = (text: string, pos: number) => {
      const hit = retiredJargonPattern.exec(text);
      if (hit) {
        const line = sf.getLineAndCharacterOfPosition(pos).line + 1;
        jargonViolations.push(`${rel}:${line}: replace technical jargon "${hit[0]}" with plain user-facing Chinese`);
      }
    };
    const visit = (node: ts.Node): void => {
      if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node) || ts.isJsxText(node)) {
        checkText(node.text, node.getStart(sf));
      } else if (ts.isTemplateHead(node) || ts.isTemplateMiddle(node) || ts.isTemplateTail(node)) {
        checkText(node.text, node.getStart(sf));
      }
      ts.forEachChild(node, visit);
    };
    visit(sf);
  }
  assert.deepEqual(jargonViolations, [], `Found retired technical jargon in user-facing copy:\n${jargonViolations.join("\n")}`);
});

test("architecture gate: exact Arco V2 CSS closure, no to_jsonb deleted_at anti-pattern, and migration 0028 SKU indexes", () => {

  // 2. V2 stylesheet uses exact Arco component CSS closure instead of monolithic dist/css/arco.css
  const v2StyleCss = fs.readFileSync(path.join(REPO_ROOT, "apps/web/src/v2/ui/style.css"), "utf8");
  assert.doesNotMatch(v2StyleCss, /dist\/css\/arco\.css/, "v2/ui/style.css must import ./arco-v2.css instead of monolithic dist/css/arco.css");
  const arcoV2Css = fs.readFileSync(path.join(REPO_ROOT, "apps/web/src/v2/ui/arco-v2.css"), "utf8");
  const importedArcoCss = new Set(Array.from(arcoV2Css.matchAll(/@import\s+['"]([^'"]+)['"]/g), m => m[1]!));

  const usedComps = new Set<string>();
  for (const dir of ["apps/web/src/v2", "apps/web/src/components"]) {
    const tsFiles = collectFiles(path.join(REPO_ROOT, dir), (_r, n) => /\.(ts|tsx)$/.test(n) && !isTestFile(n));
    for (const f of tsFiles) {
      const src = fs.readFileSync(f, "utf8");
      for (const m of src.matchAll(/import\s+(?:type\s+)?\{([^}]+)\}\s+from\s+['"]@arco-design\/web-react['"]/g)) {
        for (const part of m[1]!.split(",")) {
          const clean = part.replace(/\btype\b/g, "").trim().split(/\s+as\s+/)[0]!.trim();
          if (clean && /^[A-Z]/.test(clean) && !clean.endsWith("Props") && clean !== "ConfigProvider") usedComps.add(clean);
        }
      }
      for (const m of src.matchAll(/from\s+['"]@arco-design\/web-react\/es\/([A-Z][A-Za-z0-9_]*)/g)) {
        if (m[1] !== "ConfigProvider") usedComps.add(m[1]!);
      }
    }
  }
  const arcoEsRoot = path.join(REPO_ROOT, "node_modules/@arco-design/web-react/es");
  const requiredArcoCss = new Set<string>();
  const visitedJs = new Set<string>();
  const traceCssJs = (jsFile: string): void => {
    const abs = path.resolve(jsFile);
    if (visitedJs.has(abs) || !fs.existsSync(abs)) return;
    visitedJs.add(abs);
    const content = fs.readFileSync(abs, "utf8");
    for (const m of content.matchAll(/import\s+['"]([^'"]+)['"]/g)) {
      const target = path.resolve(path.dirname(abs), m[1]!);
      if (target.endsWith(".css")) {
        requiredArcoCss.add("@arco-design/web-react/es/" + path.relative(arcoEsRoot, target).replace(/\\/g, "/"));
      } else if (fs.existsSync(target) && fs.statSync(target).isFile()) {
        traceCssJs(target);
      } else if (fs.existsSync(target + ".js")) {
        traceCssJs(target + ".js");
      } else if (fs.existsSync(path.join(target, "css.js"))) {
        traceCssJs(path.join(target, "css.js"));
      }
    }
  };
  for (const comp of usedComps) traceCssJs(path.join(arcoEsRoot, comp, "style/css.js"));
  const missingArcoCss = [...requiredArcoCss].filter(c => !importedArcoCss.has(c)).sort();
  assert.deepEqual(missingArcoCss, [], `apps/web/src/v2/ui/arco-v2.css is missing required Arco component stylesheet(s):\n${missingArcoCss.join("\n")}`);

  // 3. Zero to_jsonb(...)->>'deleted_at' planner cardinality anti-pattern in Postgres adapters
  const pgFiles = collectFiles(path.join(REPO_ROOT, "adapters/postgres/src"), (_r, n) => /\.ts$/.test(n) && !isTestFile(n));
  const jsonbDeletedHits: string[] = [];
  for (const f of pgFiles) {
    const src = fs.readFileSync(f, "utf8");
    if (/to_jsonb\([^)]+\)->>'deleted_at'/.test(src)) jsonbDeletedHits.push(path.relative(REPO_ROOT, f));
  }
  assert.deepEqual(jsonbDeletedHits, [], `Use native col.deleted_at IS NULL instead of to_jsonb(...)->>'deleted_at' in:\n${jsonbDeletedHits.join("\n")}`);

  // 4. Migration 0028 defines SKU-leading partial covering indexes & batch arrival recompute
  const m0028 = fs.readFileSync(path.join(REPO_ROOT, "adapters/postgres/migrations/0028_perf_line_sku_indexes_and_fast_triggers.sql"), "utf8");
  for (const token of [
    "idx_transfer_line_current_sku_transfer",
    "idx_sales_line_current_sku_sales",
    "idx_purchase_line_current_sku_purchase",
    "idx_purchase_header_approved_purchase_date",
    "recompute_product_hall_arrival_batch",
  ]) {
    assert.ok(m0028.includes(token), `Migration 0028 must include ${token}`);
  }
});

test("architecture gate: postgres account-staff identity loading stays centralized in account-identity.ts", () => {
  const allowedIdentityQueryFiles = new Set([
    "adapters/postgres/src/account-identity.ts",
    "adapters/postgres/src/auth-store.ts",
    "adapters/postgres/src/organization-maintenance-store.ts",
    "adapters/postgres/src/staff-maintenance-store.ts",
    "adapters/postgres/src/settings-audit-reader.ts",
  ]);
  const pgFiles = collectFiles(
    path.join(REPO_ROOT, "adapters/postgres/src"),
    (_rel, name) => /\.ts$/.test(name) && !isTestFile(name),
  );
  const violations: string[] = [];
  const adHocIdentityJoin = /FROM\s+naijue_erp\.user_account\s+\w+\s+JOIN\s+naijue_erp\.staff\b/i;
  for (const file of pgFiles) {
    const rel = path.relative(REPO_ROOT, file).replace(/\\/g, "/");
    if (allowedIdentityQueryFiles.has(rel)) continue;
    const source = fs.readFileSync(file, "utf8");
    if (adHocIdentityJoin.test(source)) {
      violations.push(`${rel}: use loadActiveAccountIdentitySnapshot or loadLockedAccountIdentityRecord from adapters/postgres/src/account-identity.ts instead of hand-writing user_account JOIN staff SQL`);
    }
  }
  assert.deepEqual(violations, [], `Found decentralized Postgres account-staff identity query:\n${violations.join("\n")}`);
});

test("architecture gate: Postgres microsecond UTC timestamp SQL projection and READ COMMITTED runner stay centralized", async () => {
  const pgDir = path.join(REPO_ROOT, "adapters/postgres/src");
  const pgFiles = collectFiles(pgDir, (_rel, name) => name.endsWith(".ts") && !isTestFile(name));
  const timestampViolations: string[] = [];
  const txViolations: string[] = [];
  for (const file of pgFiles) {
    const rel = path.relative(REPO_ROOT, file).replace(/\\/g, "/");
    const source = fs.readFileSync(file, "utf8");
    if (rel !== "adapters/postgres/src/codec.ts" && source.includes('YYYY-MM-DD"T"HH24:MI:SS.US"Z"')) {
      timestampViolations.push(`${rel}: inline microsecond UTC timestamp SQL projection must use sqlUtcTimestamp() from codec.ts`);
    }
    if (/\b(?:async\s+function|function|const)\s+runTx\b/.test(source)) {
      txViolations.push(`${rel}: local runTx helper must use runReadCommittedTransaction() from pg-transactions.ts`);
    }
  }
  assert.deepEqual(timestampViolations, [], `Postgres timestamp projection drift:\n${timestampViolations.join("\n")}`);
  assert.deepEqual(txViolations, [], `Postgres READ COMMITTED runner drift:\n${txViolations.join("\n")}`);

  const { sqlUtcTimestamp, enumFromSql } = await import("../adapters/postgres/src/codec.ts");
  const { runReadCommittedTransaction } = await import("../adapters/postgres/src/pg-transactions.ts");
  assert.equal(sqlUtcTimestamp("h.updated_at"), `to_char(h.updated_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`);
  assert.equal(sqlUtcTimestamp("pg_postmaster_start_time()"), `to_char(pg_postmaster_start_time() AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`);
  assert.throws(() => sqlUtcTimestamp("updated_at) --"), /SQL timestamp projection requires a static column identifier/);
  assert.equal(enumFromSql("APPROVED", ["DRAFT", "APPROVED"] as const), "APPROVED");

  const sqlLog: string[] = [];
  let releasedWith: unknown = "not-called";
  const commitFailPool = {
    async connect() {
      return {
        async query(sql: string) {
          sqlLog.push(sql);
          if (sql === "COMMIT") throw new Error("network lost during commit");
          return { rows: [], rowCount: 0 };
        },
        release(err?: Error | boolean) { releasedWith = err; },
      };
    },
  };
  await assert.rejects(() => runReadCommittedTransaction(commitFailPool, async q => { await q("SELECT 1"); }), /network lost during commit/);
  assert.deepEqual(sqlLog, ["BEGIN ISOLATION LEVEL READ COMMITTED", "SELECT 1", "COMMIT"]);
  assert.ok(releasedWith instanceof Error);
});

test("architecture gate: V2 document modals, local print bridge shell, and scan feedback stay canonicalized", () => {
  const violations: string[] = [];
  const docPageDirs = [
    "apps/web/src/v2/pages/transfer",
    "apps/web/src/v2/pages/sales",
    "apps/web/src/v2/pages/purchase",
  ];
  for (const dirRel of docPageDirs) {
    const files = collectFiles(path.join(REPO_ROOT, dirRel), (_rel, name) => /\.(ts|tsx)$/.test(name) && !isTestFile(name));
    for (const file of files) {
      const rel = path.relative(REPO_ROOT, file).replace(/\\/g, "/");
      const base = path.basename(file);
      if (/(?:HistoryModal|BatchDialogs|LabelModal)/.test(base)) {
        violations.push(`${rel}: use canonical UiDocumentHistoryModal, UiBatchApproveModals, or DocumentLabelModalHostV2 instead of per-page duplicate modal files`);
      }
      const source = fs.readFileSync(file, "utf8");
      if (/\b(?:probeLocalPrintBridge|sendToLocalPrintBridge)\b/.test(source)) {
        violations.push(`${rel}: delegate local print bridge probing/dispatch to UiSlipPrintModalShell or LabelPrintModalV2`);
      }
    }
  }
  const v2Files = collectFiles(path.join(REPO_ROOT, "apps/web/src/v2"), (_rel, name) => /\.(ts|tsx)$/.test(name) && !isTestFile(name));
  for (const file of v2Files) {
    const rel = path.relative(REPO_ROOT, file).replace(/\\/g, "/");
    if (rel === "apps/web/src/v2/ui/scan-feedback.tsx") continue;
    const source = fs.readFileSync(file, "utf8");
    if (/\bfunction\s+playErrorBeep\b/.test(source)) {
      violations.push(`${rel}: import playScanErrorBeep from v2/ui/scan-feedback.tsx instead of defining local playErrorBeep`);
    }
  }
  assert.deepEqual(violations, [], `Found V2 document UI duplication regressions:\n${violations.join("\n")}`);
});

test("architecture gate: retired password codecs and database compatibility probes stay removed", () => {
  for (const file of collectFiles(REPO_ROOT, (_, name) => CODE_AND_SQL_EXT.test(name) && !isTestFile(name))) {
    const source = fs.readFileSync(file, "utf8");
    assert.doesNotMatch(source, /legacy-passwords|naijue:pbkdf2-sha256/i, file);
    if (!file.startsWith(path.join(REPO_ROOT, "adapters/postgres/src") + path.sep)) continue;
    assert.doesNotMatch(source, /\b(?:import_source_row|import_history_closure_manifest|import_history_document_manifest|import_record_accounting_claim|import_sku_alias)\b/i, file);
    assert.doesNotMatch(source, /to_jsonb\s*\([^)]*\)\s*\?\s*'(?:created|approved)_by_staff_id'/i, file);
    assert.doesNotMatch(source, /"?naijue_erp"?\s*\.\s*"?schema_migration\b/i, file);
  }
});

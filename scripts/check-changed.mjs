#!/usr/bin/env node
import { execFileSync, spawn } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ensureWorktreeNodeModules, worktreeTscCacheDir } from './worktree-deps.ts';

const root = fileURLToPath(new URL('../', import.meta.url));
process.chdir(root);
const git = (...args) => execFileSync('git', args, { encoding: 'utf8', maxBuffer: 32 << 20 });
const files = (...args) => git(...args).split('\0').filter(Boolean);
const changed = new Set([
  ...files('diff', '--name-only', '--no-renames', '-z', 'HEAD', '--'),
  ...files('ls-files', '--others', '--exclude-standard', '-z'),
]);
if (!changed.size) {
  console.log('No changed files.');
  process.exit(0);
}

ensureWorktreeNodeModules(root);
const cache = worktreeTscCacheDir(root);
mkdirSync(cache, { recursive: true });
process.env.NODE_COMPILE_CACHE ??= path.join(cache, 'node');
const graphPath = path.join(cache, 'imports-v1.json');
let previous = {};
try { previous = JSON.parse(readFileSync(graphPath, 'utf8')); } catch { /* cold cache */ }
const records = Object.create(null);
const reverse = new Map();
const sources = files('ls-files', '--cached', '--others', '--exclude-standard', '-z')
  .filter(file => /\.(?:[cm]?[jt]sx?|css)$/.test(file) && existsSync(file));
const known = new Set([...sources, ...changed]);
let ts;
for (const file of sources) {
  const { mtimeMs, size, ctimeMs } = statSync(file);
  const stamp = [mtimeMs, size, ctimeMs].join(':');
  let record = previous[file];
  if (record?.stamp !== stamp) {
    ts ??= (await import('typescript')).default;
    const text = readFileSync(file, 'utf8');
    const deps = ts.preProcessFile(text, true, true).importedFiles.map(ref => ref.fileName);
    // Many source-contract tests inspect files using readFileSync/new URL.
    if (file.endsWith('.test.ts') || file.endsWith('.css')) {
      for (const [, name] of text.matchAll(/['"`]((?:\.{1,2}\/|(?:apps|packages|scripts|adapters)\/)[^'"`\n]+?\.(?:[cm]?[jt]sx?|css))['"`]/g)) deps.push(name);
    }
    record = { stamp, deps };
  }
  records[file] = record;
  for (const spec of record.deps) {
    const name = spec.startsWith('.') ? path.join(path.dirname(file), spec) : spec;
    for (const target of new Set([name, name.replace(/\.js$/, '.ts'), name + '.ts', name + '.tsx', name + '/index.ts'])) {
      if (!known.has(target)) continue;
      if (!reverse.has(target)) reverse.set(target, new Set());
      reverse.get(target).add(file);
    }
  }
}
const temporary = graphPath + '.' + process.pid;
writeFileSync(temporary, JSON.stringify(records));
renameSync(temporary, graphPath);
const affected = new Set(changed);
for (const file of affected) for (const consumer of reverse.get(file) ?? []) affected.add(consumer);

const all = [...changed].some(f => /^(?:package-lock\.json|(?:apps\/web\/)?tsconfig.*\.json)$/.test(f))
  || (changed.has('package.json') && ['dependencies', 'devDependencies', 'type'].some(key =>
    JSON.stringify(JSON.parse(git('show', 'HEAD:package.json'))[key]) !== JSON.stringify(JSON.parse(readFileSync('package.json', 'utf8'))[key])));
const architecture = 'tests/architecture-gate.test.ts';
const tests = sources.filter(file => file.endsWith('.test.ts') && (all || affected.has(file)));
if ([...changed].some(f => /^(apps|packages|adapters)\//.test(f)) && !tests.includes(architecture)) {
  tests.push(architecture);
}
if (process.argv.includes('--list')) { console.log(tests.join('\n')); process.exit(0); }
const projects = [];
if (all || [...affected].some(f => /^(apps\/api|tests|packages|adapters)\/.*\.tsx?$/.test(f))) projects.push('tsconfig.json');
if (all || [...affected].some(f => /^apps\/web\/.*\.tsx?$/.test(f))) projects.push('apps/web/tsconfig.json');
console.log(`Changed ${changed.size}, affected ${affected.size}, tests ${tests.length}, projects ${projects.join(', ')}`);
function run(...args) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, args, { stdio: 'inherit' });
    child.once('error', reject);
    child.once('close', code => { if (code !== 0) process.exitCode = 1; resolve(); });
  });
}
// For small edits the single architecture file dominates the critical path.
// Fall back to the full file unless all top-level names can be enumerated.
function runAffectedTests() {
  if (!tests.length) return [];
  if (!tests.includes(architecture) || tests.length > 8) return [run('scripts/run-tests-sharded.mjs', ...tests)];
  const source = readFileSync(architecture, 'utf8');
  const names = [...source.matchAll(/^test\("([^"\\]+)"/gm)].map(m => RegExp.escape(m[1]));
  if (names.length !== (source.match(/^\s*test\s*[.(]/gm) ?? []).length || names.length < 2) {
    return [run('scripts/run-tests-sharded.mjs', ...tests)];
  }
  const other = tests.filter(f => f !== architecture);
  return [
    ...[0, 1].map(side => {
      const pattern = names.filter((_, i) => i % 2 === side).join('|');
      return run('--test', '--test-isolation=none', '--test-name-pattern=^(?:' + pattern + ')$', architecture);
    }),
    other.length === 1 ? run('--test', '--test-isolation=none', ...other)
      : other.length && run('scripts/run-tests-sharded.mjs', ...other),
  ];
}

await Promise.all([
  projects.length && run('scripts/run-check-parallel.mjs', '--typecheck-only', ...projects),
  ...runAffectedTests(),
  ...[...changed].filter(f => f.endsWith('.mjs') && existsSync(f)).map(f => run('--check', f)),
]);

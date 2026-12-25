import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
// Standalone lock checks can ship just this script and an already installed tree.
if (existsSync(new URL('./worktree-deps.ts', import.meta.url)) || !existsSync(path.join(ROOT, 'node_modules'))) {
  const { ensureWorktreeNodeModules } = await import('./worktree-deps.ts');
  ensureWorktreeNodeModules(ROOT);
}

const manifest = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
const lock = JSON.parse(readFileSync(new URL('../package-lock.json', import.meta.url), 'utf8'));
// A previously installed tree can hide incomplete optional-package lock entries.
// Reject those placeholders before they break a clean npm ci on another machine.
for (const [pkgPath, entry] of Object.entries(lock.packages)) {
  if (pkgPath === '' || entry.link === true) continue;
  assert.equal(typeof entry.version, 'string', `${pkgPath}: locked version is missing`);
  assert.match(entry.version, /^\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?$/, `${pkgPath}: locked version is invalid`);
}
for (const section of ['dependencies', 'devDependencies']) {
  assert.deepEqual(lock.packages[''][section], manifest[section], `${section} lock/manifest differ`);
  for (const [name, expected] of Object.entries(manifest[section])) {
    assert.match(expected, /^\d+\.\d+\.\d+$/);
    // Read the exact local installed manifest even when the package keeps it private via exports.
    const installed = JSON.parse(readFileSync(new URL(`../node_modules/${name}/package.json`, import.meta.url), 'utf8')).version;
    assert.equal(installed, expected, `${name}: installed version differs`);
    assert.equal(lock.packages[`node_modules/${name}`].version, expected, `${name}: locked version differs`);
    console.log(`${name}: installed and locked ${expected}`);
  }
}
console.log(`Dependency verification passed; ${Object.keys(lock.packages).length - 1} locked package entries, no installation performed.`);

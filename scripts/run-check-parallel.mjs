#!/usr/bin/env node
import { spawn } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const TSC = path.join(ROOT, 'node_modules/.bin/tsc');
const CACHE_DIR = path.join(ROOT, 'node_modules/.cache/tsc');

const rawArgs = process.argv.slice(2);
const typecheckOnly = rawArgs.includes('--typecheck-only');
const tsconfigs = rawArgs.filter(arg => arg !== '--typecheck-only');
const projects = tsconfigs.length > 0
  ? tsconfigs
  : ['tsconfig.json', 'apps/web/tsconfig.json', 'apps/web/src/app/tsconfig.json'];

function slugFor(relPath) {
  return relPath.replace(/[^A-Za-z0-9]+/g, '_').replace(/^_+|_+$/g, '');
}

function run(label, cmd, args, { inheritStdio = false } = {}) {
  return new Promise((resolve, reject) => {
    const started = Date.now();
    const child = spawn(cmd, args, {
      cwd: ROOT,
      stdio: inheritStdio ? 'inherit' : ['ignore', 'pipe', 'pipe'],
    });
    let out = '';
    let err = '';
    if (!inheritStdio) {
      child.stdout.on('data', d => { out += d; });
      child.stderr.on('data', d => { err += d; });
    }
    child.on('error', reject);
    child.on('close', code => {
      const sec = ((Date.now() - started) / 1000).toFixed(2);
      if (code !== 0) {
        if (out) process.stdout.write(`[${label}]\n${out}`);
        if (err) process.stderr.write(`[${label}]\n${err}`);
        reject(new Error(`${label} failed with exit code ${code} (${sec}s)`));
      } else {
        process.stdout.write(`PASS ${label} (${sec}s)\n`);
        resolve();
      }
    });
  });
}

function tscNoEmitJob(tsconfigRel) {
  mkdirSync(CACHE_DIR, { recursive: true });
  const buildInfo = path.join(CACHE_DIR, `${slugFor(tsconfigRel)}.tsbuildinfo`);
  return run(`tsc:${tsconfigRel}`, TSC, [
    '--noEmit',
    '--incremental',
    '--tsBuildInfoFile',
    buildInfo,
    '-p',
    tsconfigRel,
  ]);
}

function tscBuildJob() {
  // Store build tsbuildinfo inside dist/ so deleting dist/ always forces a clean full emit.
  const distDir = path.join(ROOT, 'dist');
  mkdirSync(distDir, { recursive: true });
  return run('build', TSC, [
    '-p',
    'tsconfig.build.json',
    '--incremental',
    '--tsBuildInfoFile',
    path.join(distDir, '.build.tsbuildinfo'),
  ]);
}

if (typecheckOnly) {
  await Promise.all(projects.map(tscNoEmitJob));
} else {
  // Stage 0: fast lock/dependency integrity check
  await run('check:dependencies', process.execPath, ['scripts/verify-dependencies.mjs']);
  // Stage 1: run typechecks and dist build concurrently (bounded CPU load, no test contention)
  await Promise.all([
    ...projects.map(tscNoEmitJob),
    (async () => {
      await tscBuildJob();
      await run('smoke:build', process.execPath, ['scripts/smoke-build.mjs']);
    })(),
  ]);
  // Stage 2: give node --test full CPU cores without competing with tsc processes
  await run('test', 'npm', ['test'], { inheritStdio: true });
}

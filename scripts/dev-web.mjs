#!/usr/bin/env node
import http from 'node:http';
import https from 'node:https';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { buildProductionHost } from '../apps/web/build-production-host.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PORT = Number(process.env.DEV_WEB_PORT ?? 4173);
const API_ORIGIN = new URL(process.env.DEV_API_ORIGIN ?? 'https://100.91.40.86:18443');
const DIST_ROOT = path.join(ROOT, 'dist');
const CERT_KEY = path.join(DIST_ROOT, '.dev-web.key');
const CERT_CRT = path.join(DIST_ROOT, '.dev-web.crt');
const MAX_RETAINED_BUILDS = 5;
const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.woff2': 'font/woff2',
};

fs.mkdirSync(DIST_ROOT, { recursive: true });

function ensureSelfSignedCert() {
  if (!fs.existsSync(CERT_KEY) || !fs.existsSync(CERT_CRT)) {
    execFileSync('openssl', [
      'req', '-x509', '-newkey', 'rsa:2048', '-nodes',
      '-keyout', CERT_KEY, '-out', CERT_CRT,
      '-days', '30', '-subj', '/CN=127.0.0.1',
      '-addext', 'subjectAltName=IP:127.0.0.1,DNS:localhost',
    ], { stdio: 'pipe' });
  }
  return { key: fs.readFileSync(CERT_KEY), cert: fs.readFileSync(CERT_CRT) };
}

/** @type {Map<string, string>} */
const buildDirs = new Map();
let activeBuildKey = '';
let buildSeq = 0;
let rebuilding = false;
let pendingRebuild = false;

async function rebuild() {
  if (rebuilding) {
    pendingRebuild = true;
    return;
  }
  rebuilding = true;
  try {
    const seq = ++buildSeq;
    const buildKey = `dev-${seq}`;
    const nextDir = path.join(DIST_ROOT, `dev-web-${Date.now()}-${seq}`);
    const cfg = JSON.parse(fs.readFileSync(path.join(ROOT, 'config/public-host.json'), 'utf8'));
    cfg.assets = { basePath: `/assets/${buildKey}/` };
    const head = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: ROOT, encoding: 'utf8' }).trim();
    const t0 = Date.now();
    await buildProductionHost({ configuration: cfg, outdir: nextDir, sourceCheckpoint: head });
    buildDirs.set(buildKey, nextDir);
    activeBuildKey = buildKey;
    while (buildDirs.size > MAX_RETAINED_BUILDS) {
      const oldestKey = buildDirs.keys().next().value;
      if (!oldestKey || oldestKey === activeBuildKey) break;
      const oldestDir = buildDirs.get(oldestKey);
      buildDirs.delete(oldestKey);
      if (oldestDir) void fsp.rm(oldestDir, { recursive: true, force: true }).catch(() => {});
    }
    console.log(`[dev-web] built ${buildKey} in ${Date.now() - t0}ms`);
  } finally {
    rebuilding = false;
    if (pendingRebuild) {
      pendingRebuild = false;
      void rebuild().catch(err => console.error('[dev-web] rebuild error:', err.message));
    }
  }
}

// Clean stale dev-web build dirs from prior runs
for (const entry of fs.readdirSync(DIST_ROOT)) {
  if (entry.startsWith('dev-web')) {
    fs.rmSync(path.join(DIST_ROOT, entry), { recursive: true, force: true });
  }
}

await rebuild();
let timer;
fs.watch(path.join(ROOT, 'apps/web/src'), { recursive: true }, () => {
  clearTimeout(timer);
  timer = setTimeout(() => { void rebuild().catch(err => console.error('[dev-web] rebuild error:', err.message)); }, 200);
});

const tls = ensureSelfSignedCert();
const server = https.createServer(tls, async (req, res) => {
  const url = req.url ?? '/';
  const clean = url.split('?')[0] ?? '/';
  if (clean === '/api' || clean.startsWith('/api/')) {
    const client = API_ORIGIN.protocol === 'https:' ? https : http;
    const proxy = client.request({
      hostname: API_ORIGIN.hostname,
      port: API_ORIGIN.port || (API_ORIGIN.protocol === 'https:' ? 443 : 80),
      path: url,
      method: req.method,
      headers: { ...req.headers, host: API_ORIGIN.host, origin: API_ORIGIN.origin },
      rejectUnauthorized: false,
    }, pRes => {
      res.writeHead(pRes.statusCode ?? 502, pRes.headers);
      pRes.pipe(res);
    });
    proxy.on('error', err => {
      if (!res.headersSent) res.writeHead(502);
      res.end(err.message);
    });
    req.on('error', () => proxy.destroy());
    req.pipe(proxy);
    return;
  }
  let serveRoot = buildDirs.get(activeBuildKey) ?? '';
  let rel = 'index.html';
  const assetMatch = /^\/assets\/(dev-\d+)\/(.+)$/.exec(clean);
  if (assetMatch) {
    serveRoot = buildDirs.get(assetMatch[1]) ?? '';
    rel = assetMatch[2];
  } else if (clean !== '/') {
    rel = clean.slice(1);
  }
  const full = serveRoot ? path.resolve(serveRoot, rel) : '';
  if (!serveRoot || (!full.startsWith(serveRoot + path.sep) && full !== serveRoot)) {
    res.writeHead(404);
    res.end('Not found');
    return;
  }
  try {
    const data = await fsp.readFile(full);
    res.writeHead(200, {
      'content-type': MIME[path.extname(full)] ?? 'application/octet-stream',
      'cache-control': 'no-store',
    });
    res.end(data);
  } catch {
    if (!res.headersSent) res.writeHead(404);
    res.end('Not found');
  }
});
server.listen(PORT, '127.0.0.1', () => console.log(`[dev-web] https://127.0.0.1:${PORT} -> API ${API_ORIGIN.origin}`));

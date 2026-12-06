#!/usr/bin/env node
import http from 'node:http';
import https from 'node:https';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { buildProductionHost } from '../apps/web/build-production-host.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PORT = Number(process.env.DEV_WEB_PORT ?? 4173);
const API_ORIGIN = new URL(process.env.DEV_API_ORIGIN ?? 'https://100.91.40.86:18443');
const OUTDIR = path.join(ROOT, 'dist/dev-web');
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.woff2': 'font/woff2' };

async function rebuild() {
  fs.rmSync(OUTDIR, { recursive: true, force: true });
  const cfg = JSON.parse(fs.readFileSync(path.join(ROOT, 'config/public-host.json'), 'utf8'));
  cfg.assets = { basePath: '/assets/dev/' };
  const head = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: ROOT, encoding: 'utf8' }).trim();
  const t0 = Date.now();
  await buildProductionHost({ configuration: cfg, outdir: OUTDIR, sourceCheckpoint: head });
  console.log(`[dev-web] built in ${Date.now() - t0}ms`);
}

await rebuild();
let timer;
fs.watch(path.join(ROOT, 'apps/web/src'), { recursive: true }, () => {
  clearTimeout(timer);
  timer = setTimeout(() => { void rebuild().catch(err => console.error('[dev-web] rebuild error:', err.message)); }, 200);
});

const server = http.createServer((req, res) => {
  const url = req.url ?? '/';
  if (url.startsWith('/api/')) {
    const client = API_ORIGIN.protocol === 'https:' ? https : http;
    const proxy = client.request({ hostname: API_ORIGIN.hostname, port: API_ORIGIN.port || (API_ORIGIN.protocol === 'https:' ? 443 : 80), path: url, method: req.method, headers: { ...req.headers, host: API_ORIGIN.host, origin: API_ORIGIN.origin }, rejectUnauthorized: false }, pRes => {
      res.writeHead(pRes.statusCode ?? 502, pRes.headers);
      pRes.pipe(res);
    });
    proxy.on('error', err => { res.writeHead(502); res.end(err.message); });
    req.pipe(proxy);
    return;
  }
  const clean = url.split('?')[0] ?? '/';
  const rel = clean === '/' ? 'index.html' : clean.startsWith('/assets/dev/') ? clean.slice('/assets/dev/'.length) : clean.slice(1);
  const full = path.join(OUTDIR, rel);
  if (!full.startsWith(OUTDIR) || !fs.existsSync(full) || fs.statSync(full).isDirectory()) { res.writeHead(404); res.end('Not found'); return; }
  res.writeHead(200, { 'content-type': MIME[path.extname(full)] ?? 'application/octet-stream', 'cache-control': 'no-store' });
  fs.createReadStream(full).pipe(res);
});
server.listen(PORT, '127.0.0.1', () => console.log(`[dev-web] http://127.0.0.1:${PORT} -> API ${API_ORIGIN.origin}`));

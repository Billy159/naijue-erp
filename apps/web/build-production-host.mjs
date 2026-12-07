import { mkdir, readFile, readdir, writeFile, stat } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { build } from 'esbuild';
import { finalStyleOrder, finalStyleSources, replicaCommonStyles } from './src/app/style-manifest.ts';
import { parseProductionHostAssets, parseExact35ProductionHostConfiguration, BUILD_VALIDATION_ORIGIN, serializeHostConfiguration, releaseAssetReference } from './src/production-host/configuration.ts';

const here = path.dirname(fileURLToPath(import.meta.url)), root = path.resolve(here, '../..'), frontend = path.join(here, 'src/app');
const sha256 = b => createHash('sha256').update(b).digest('hex');
const rel = f => path.relative(root, f).split(path.sep).join('/');
const json = v => JSON.stringify(v).replaceAll('<', '\\u003c').replaceAll('>', '\\u003e').replaceAll('&', '\\u0026');
const attr = v => v.replaceAll('&', '&amp;').replaceAll('"', '&quot;');

export async function buildProductionHost({ configuration, outdir, sourceCheckpoint }) {
  const checked = parseExact35ProductionHostConfiguration(configuration, BUILD_VALIDATION_ORIGIN);
  if (!path.isAbsolute(outdir ?? '') || !/^[a-f0-9]{40}$/.test(sourceCheckpoint ?? '')) throw new TypeError('Exact source and absolute fresh output are required.');
  await mkdir(outdir, { recursive: false });
  const observed = new Map(), nsSources = new Map();
  const runtimeCss = new Set([
    ...['basic-settings-v2.css', 'runtime/settings/settings-runtime.css', 'runtime/common/account-password.css'].map(n => path.join(frontend, n)),
    ...['standard-overlay.css', 'document-output.css'].map(n => path.join(root, 'apps/web/src/components', n)),
    path.join(root, 'apps/web/src/sales/historical-hall-note.css'),
  ]);
  const input = async f => {
    const bytes = await readFile(f), rec = { bytes: bytes.length, sha256: sha256(bytes) }, prev = observed.get(f);
    if (prev && prev.sha256 !== rec.sha256) throw new Error('Production input changed during build.');
    observed.set(f, rec); return bytes;
  };
  for (const f of [fileURLToPath(import.meta.url), path.join(frontend, 'style-manifest.ts'), path.join(frontend, 'runtime.html'), ...['package.json', 'package-lock.json', 'tsconfig.json', 'apps/web/tsconfig.json'].map(p => path.join(root, p))]) await input(f);
  const result = await build({
    absWorkingDir: root, outdir, bundle: true, splitting: true, format: 'esm', platform: 'browser', target: 'es2022', jsx: 'automatic', minify: true, metafile: true, sourcemap: false,
    chunkNames: 'chunks/[name]-[hash]', assetNames: 'assets/[name]-[hash]', define: { 'process.env.NODE_ENV': '"production"' }, logLevel: 'warning',
    entryPoints: { application: 'apps/web/src/app/production-bootstrap.ts', 'source-styles/arco': 'apps/web/src/app/styles/arco-shell.css', ...Object.fromEntries(finalStyleOrder.map(n => ['source-styles/' + n.slice(0, -4), 'apps/web/src/app/' + finalStyleSources[n]])) },
    alias: Object.fromEntries(['react', 'react-dom', '@arco-design/web-react', 'jszip'].map(n => [n, path.join(root, 'node_modules', n)])),
    loader: { '.svg': 'file', '.png': 'file', '.jpg': 'file', '.woff2': 'file' },
    plugins: [{ name: 'production-web-inputs', setup(b) {
      b.onResolve({ filter: /\?(?:inline|inventory-drawer-retry)$/ }, async a => {
        const inline = a.path.endsWith('?inline'), res = await b.resolve(a.path.slice(0, a.path.lastIndexOf('?')), { resolveDir: a.resolveDir, kind: a.kind });
        if (res.errors.length) return { errors: res.errors };
        const ns = inline ? 'replica-inline-style' : 'replica-drawer-retry'; nsSources.set(ns + ':' + res.path, rel(res.path)); return { path: res.path, namespace: ns };
      });
      b.onResolve({ filter: /\.css$/ }, a => {
        if (a.kind !== 'import-statement' || !a.importer.endsWith('.tsx')) return;
        const f = path.resolve(a.resolveDir, a.path); if (!runtimeCss.has(f)) return;
        nsSources.set('replica-runtime-css:' + f, rel(f)); return { path: f, namespace: 'replica-runtime-css' };
      });
      b.onLoad({ filter: /.*/, namespace: 'replica-runtime-css' }, async a => { const css = (await input(a.path)).toString(); return { contents: `const key=${json(rel(a.path))};if(!document.querySelector('style[data-replica-component="'+key+'"]')){const style=document.createElement('style');style.dataset.replicaComponent=key;style.textContent=${json(css)};document.head.append(style);}`, loader: 'js' }; });
      b.onLoad({ filter: /.*/, namespace: 'replica-inline-style' }, async a => {
        await input(a.path);
        const inlineCss = await build({ absWorkingDir: root, entryPoints: [a.path], bundle: true, minify: true, write: false, metafile: true, alias: { '@arco-design/web-react': path.join(root, 'node_modules/@arco-design/web-react') }, loader: { '.svg': 'dataurl', '.png': 'dataurl', '.jpg': 'dataurl', '.woff2': 'dataurl' } });
        for (const dep of Object.keys(inlineCss.metafile.inputs)) await input(path.resolve(root, dep));
        return { contents: inlineCss.outputFiles[0].text, loader: 'text' };
      });
      b.onLoad({ filter: /.*/, namespace: 'replica-drawer-retry' }, async a => ({ contents: await input(a.path), loader: 'tsx', resolveDir: path.dirname(a.path) }));
      b.onLoad({ filter: /.*/, namespace: 'file' }, async a => { await input(a.path); return undefined; });
    } }],
  });
  await writeFile(path.join(outdir, 'metafile-raw.json'), JSON.stringify(result.metafile, null, 2) + '\n');
  const phys = n => nsSources.get(n) ?? n, graph = { inputs: {}, outputs: {} };
  for (const [n, v] of Object.entries(result.metafile.inputs)) graph.inputs[phys(n)] = { ...v, ...(n.startsWith('replica-runtime-css:') ? { bytes: observed.get(path.resolve(root, phys(n))).bytes } : {}), imports: v.imports?.map(r => ({ ...r, path: phys(r.path) })) };
  for (const [n, v] of Object.entries(result.metafile.outputs)) {
    const inputs = {}; for (const [k, r] of Object.entries(v.inputs)) inputs[phys(k)] = { bytesInOutput: (inputs[phys(k)]?.bytesInOutput ?? 0) + r.bytesInOutput };
    graph.outputs[n] = { ...v, inputs, ...(v.entryPoint ? { entryPoint: phys(v.entryPoint) } : {}) };
  }
  await writeFile(path.join(outdir, 'metafile.json'), JSON.stringify(graph, null, 2) + '\n');
  await mkdir(path.join(outdir, 'source-styles/assets/fonts'), { recursive: true });
  await writeFile(path.join(outdir, 'source-styles/assets/fonts/LICENSE.txt'), await input(path.join(frontend, 'assets/fonts/LICENSE.txt')));
  const assets = parseProductionHostAssets({
    entry: 'application.js', productDrawerStyles: 'source-styles/product-current.css',
    styles: { application: 'source-styles/styles.css', inventory: 'source-styles/inventory-workbench.css', sales: 'source-styles/sales-current.css', 'sales-detail': 'source-styles/sales-current.css', parties: 'source-styles/basic-settings.css', transfers: 'source-styles/transfer-current.css', 'transfer-detail': 'source-styles/transfer-current.css', 'transfer-product': 'source-styles/product-current.css', products: 'source-styles/product-current.css', 'product-categories': 'source-styles/product-current.css', 'product-settings': 'source-styles/product-current.css', 'barcode-schemes': 'source-styles/product-current.css', 'store-settings': 'source-styles/basic-settings.css', 'staff-settings': 'source-styles/basic-settings.css', 'payment-settings': 'source-styles/basic-settings.css', 'product-full-page': 'source-styles/product-current.css' },
  });
  const shellStyles = finalStyleOrder.map(n => `<!--frozen-style:${n}-->` + (replicaCommonStyles.includes(n) ? `<link rel="stylesheet" data-frozen-style="${n}" href="${attr(releaseAssetReference(checked, 'source-styles/' + n))}">` : '')).join('');
  const html = (await input(path.join(frontend, 'runtime.html'))).toString()
    .replace('<script type="module" src="/runtime-bootstrap.ts"></script>', `<script id="naijue-erp-production-configuration" type="application/json">${json({ configuration: serializeHostConfiguration(checked), assets })}</script><script type="module" src="${attr(releaseAssetReference(checked, assets.entry))}"></script>`)
    .replace('</head>', `<link rel="stylesheet" href="${attr(releaseAssetReference(checked, 'source-styles/arco.css'))}">${shellStyles}<style id="replica-startup-style">html[data-replica-starting] .app{visibility:hidden}#replica-startup{position:fixed;inset:0;display:flex;align-items:center;justify-content:center;gap:12px;background:#fff;color:#4e5969;font:14px system-ui,sans-serif}#replica-startup a{color:#1677ff}</style></head>`)
    .replace('<html lang="zh-CN"', '<html data-replica-starting="" lang="zh-CN"')
    .replace('<body>', '<body><div id="replica-startup" role="status"><span>系统正在加载；若页面未能显示，请重新加载。</span><a id="replica-startup-retry" href="./">重新加载</a></div>');
  await writeFile(path.join(outdir, 'index.html'), html);
  const sourceInputs = [];
  for (const [f, rec] of [...observed].sort(([a], [b]) => a.localeCompare(b))) {
    const n = rel(f);
    if (n.startsWith('../') || /(^|\/)(?:unified-browser-harness|new-document-browser-harness|development-host|fixtures?|tests?|synthetic[^/]*)(\/|$)|(?:\.test\.|\.spec\.|test-support|fixture|synthetic)/i.test(n)) throw new Error('Non-production input: ' + n);
    if (sha256(await readFile(f)) !== rec.sha256) throw new Error('Production input changed: ' + n);
    sourceInputs.push({ path: n, ...rec });
  }
  const files = [], walk = async d => {
    for (const n of (await readdir(d)).sort()) {
      const f = path.join(d, n);
      if ((await stat(f)).isDirectory()) await walk(f);
      else { const b = await readFile(f); files.push({ path: path.relative(outdir, f).split(path.sep).join('/'), bytes: b.length, sha256: sha256(b) }); }
    }
  };
  await walk(outdir);
  const manifest = { format: 'naijue-production-web-v1', sourceCheckpoint, builtAt: new Date().toISOString(), configuration: serializeHostConfiguration(checked), entry: 'index.html', assets, inputs: sourceInputs, outputs: files };
  await writeFile(path.join(outdir, 'production-build.json'), JSON.stringify(manifest, null, 2) + '\n');
  return Object.freeze({ outdir, html: 'index.html', manifest: 'production-build.json', inputs: sourceInputs, outputs: [...files, { path: 'production-build.json' }], assets });
}
if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  const args = process.argv.slice(2);
  if (args.length !== 6 || args[0] !== '--config' || args[2] !== '--outdir' || args[4] !== '--source-checkpoint') throw new TypeError('Use --config ABS_PUBLIC_JSON --outdir ABS_FRESH_OUTPUT --source-checkpoint FULL_SHA');
  const result = await buildProductionHost({ configuration: JSON.parse(await readFile(args[1], 'utf8')), outdir: args[3], sourceCheckpoint: args[5] });
  process.stdout.write(`Built production frontend: ${result.outputs.length} outputs, ${result.inputs.length} inputs.\n`);
}

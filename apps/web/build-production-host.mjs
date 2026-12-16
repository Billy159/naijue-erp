import { existsSync } from 'node:fs';
import { mkdir, readFile, readdir, writeFile, stat } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { build } from 'esbuild';
import {
  parseProductionHostConfiguration,
  BUILD_VALIDATION_ORIGIN,
  serializeHostConfiguration,
  releaseAssetReference,
} from './src/production-host/configuration.ts';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '../..');
const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');
const relative = filename => path.relative(root, filename).split(path.sep).join('/');
const json = value => JSON.stringify(value).replaceAll('<', '\\u003c').replaceAll('>', '\\u003e').replaceAll('&', '\\u0026');
const attribute = value => value.replaceAll('&', '&amp;').replaceAll('"', '&quot;');

const BRAND_FAVICON =
  "data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 32 32'%3E%3Crect width='32' height='32' rx='7' fill='%23165dff'/%3E%3Ctext x='16' y='22.5' text-anchor='middle' font-family='PingFang SC,Microsoft YaHei,sans-serif' font-size='18' font-weight='700' fill='%23fff'%3E%E6%9D%B0%3C/text%3E%3C/svg%3E";

const STARTUP_STYLE =
  '<style id="nj-startup-style">@keyframes nj-boot-spin{to{transform:rotate(360deg)}}@keyframes nj-boot-bar{0%{transform:translateX(-110%) scaleX(.45)}50%{transform:translateX(45%) scaleX(.75)}100%{transform:translateX(260%) scaleX(.45)}}#nj-startup-shell{position:fixed;top:0;right:0;bottom:0;left:0;z-index:10000;display:grid;place-items:center;padding:24px;background:radial-gradient(circle at 50% 32%,#ffffff 0%,#f4f7fc 58%,#eef2f8 100%);font:13px/1.5 Arial,"PingFang SC","Microsoft YaHei",sans-serif;color:#232a36}.nj-startup-card{width:min(340px,92vw);padding:36px 32px 30px;background:#fff;border:1px solid #e5e8ee;border-radius:12px;box-shadow:0 12px 36px rgba(22,34,52,.08);display:flex;flex-direction:column;align-items:center;text-align:center}.nj-startup-logo{width:52px;height:52px;border-radius:12px;background:#1978ff;color:#fff;display:grid;place-items:center;font-size:28px;font-weight:700;line-height:1;box-shadow:0 6px 16px rgba(25,120,255,.24);margin-bottom:14px}.nj-startup-name{font-size:18px;font-weight:700;color:#232a36;line-height:1.3;margin-bottom:4px}.nj-startup-sub{font-size:12px;color:#626d7d;margin-bottom:24px}.nj-startup-progress{width:100%;height:4px;border-radius:999px;background:#edf1f7;overflow:hidden;margin-bottom:14px}.nj-startup-progress-fill{width:46%;height:100%;border-radius:999px;background:linear-gradient(90deg,#5ea2ff,#1978ff);animation:nj-boot-bar 1.4s cubic-bezier(.4,0,.2,1) infinite}.nj-startup-status{display:inline-flex;align-items:center;gap:7px;font-size:13px;color:#4f596b}.nj-startup-spinner{box-sizing:border-box;width:12px;height:12px;border-radius:50%;border:2px solid rgba(25,120,255,.22);border-top-color:#1978ff;animation:nj-boot-spin .75s linear infinite}</style>';

const STARTUP_MARKUP =
  '<div id="nj-startup-shell" role="status"><div class="nj-startup-card"><div class="nj-startup-logo" aria-hidden="true">杰</div><div class="nj-startup-name">杰威亚服饰</div><div class="nj-startup-sub">业务管理系统</div><div class="nj-startup-progress" aria-hidden="true"><div class="nj-startup-progress-fill"></div></div><div class="nj-startup-status"><span class="nj-startup-spinner" aria-hidden="true"></span><span>正在加载系统…</span></div></div></div>';

const REPLENISH_MOBILE_INSTANT_SHELL =
  '<div class="nj-theme mrp-shell">'
  + '<div class="mrp-header"><div class="mrp-title">杰威亚补货表</div>'
  + '<div class="mrp-tabs">'
  + '<button type="button" class="mrp-tab is-active" onclick="window.__njInitTab=\'form\'"><span class="mrp-tab-title">填补货单</span></button>'
  + '<button type="button" class="mrp-tab" onclick="window.__njInitTab=\'list\'"><span class="mrp-tab-title"><span>本店进度</span></span></button>'
  + '</div></div>'
  + '<div class="mrp-body">'
  + '<div class="mrp-card"><div class="mrp-grid-2">'
  + '<div class="mrp-field"><label class="mrp-field-label" for="mrp-store-select">门店 <em class="mrp-req">*</em></label>'
  + '<div class="mrp-native-select-wrap"><select id="mrp-store-select" aria-label="选择所属门店" class="mrp-native-select is-placeholder" disabled><option value="">加载门店中…</option></select></div></div>'
  + '<div class="mrp-field"><label class="mrp-field-label" for="mrp-staff-select">营业员（选填）</label>'
  + '<div class="mrp-native-select-wrap"><select id="mrp-staff-select" aria-label="营业员（选填）" class="mrp-native-select is-placeholder" disabled><option value="">不选（选填）</option></select></div></div>'
  + '</div></div>'
  + '<div class="mrp-card"><div class="mrp-search-row">'
  + '<div class="mrp-search-wrap"><div class="mrp-input-wrap"><input id="mrp-search-input" type="text" autocomplete="off" aria-label="搜索货号" class="mrp-input" placeholder="输入货号查多立方库存"></div></div>'
  + '<button type="button" class="mrp-btn mrp-btn--secondary" disabled>扫吊牌</button>'
  + '</div></div>'
  + '<div class="mrp-card mrp-card--flush"><div class="mrp-cart-head"><strong>已添加补货</strong><span class="mrp-cart-summary">0 款 · 0 件</span></div><div class="mrp-cart-empty">暂未添加商品</div></div>'
  + '<div class="mrp-card"><div class="mrp-field"><span class="mrp-field-label">备注</span><textarea class="mrp-textarea" rows="2" placeholder="输入备注或辅料需求（可选）" disabled></textarea></div></div>'
  + '</div>'
  + '<div class="mrp-footer"><span class="mrp-footer-total">共 0 款 · 合计 0 件</span><button type="button" class="mrp-btn mrp-btn--primary" disabled>提交补货单</button></div>'
  + '</div>';

/** Production frontend builder emitting the code-split V2 workbench and single-file standalone mobile/guide pages. */
export async function buildProductionHost({ configuration, outdir, sourceCheckpoint }) {
  const checked = parseProductionHostConfiguration(configuration, BUILD_VALIDATION_ORIGIN);
  if (!path.isAbsolute(outdir ?? '') || !/^[a-f0-9]{40}$/.test(sourceCheckpoint ?? '')) {
    throw new TypeError('Exact source and absolute fresh output are required.');
  }
  await mkdir(outdir, { recursive: false });
  const observed = new Map();

  const input = async filename => {
    const bytes = await readFile(filename);
    const previous = observed.get(filename);
    const record = { bytes: bytes.length, sha256: sha256(bytes) };
    if (previous && previous.sha256 !== record.sha256) throw new Error('Production input changed during build.');
    observed.set(filename, record);
    return bytes;
  };
  for (const filename of [
    fileURLToPath(import.meta.url),
    path.join(root, 'package.json'),
    path.join(root, 'package-lock.json'),
    path.join(root, 'tsconfig.json'),
    path.join(root, 'apps/web/tsconfig.json'),
  ]) {
    await input(filename);
  }

  const sharedEsbuildOptions = {
    absWorkingDir: root,
    outdir,
    bundle: true,
    preserveSymlinks: true,
    format: 'esm',
    platform: 'browser',
    target: ['chrome86', 'edge86', 'firefox86', 'safari14'],
    jsx: 'automatic',
    minify: true,
    metafile: true,
    sourcemap: false,
    chunkNames: 'chunks/chunk-[hash]',
    assetNames: 'assets/[name]-[hash]',
    define: { 'process.env.NODE_ENV': '"production"' },
    logLevel: 'warning',
    alias: Object.fromEntries(['react', 'react-dom', '@arco-design/web-react'].map(name => [name, path.join(root, 'node_modules', name)])),
    loader: { '.svg': 'file', '.png': 'file', '.jpg': 'file', '.webp': 'file', '.woff2': 'file' },
    plugins: [{
      name: 'production-web-inputs',
      setup(builder) {
        builder.onResolve({ filter: /^\.\// }, args => {
          if (!args.importer.endsWith('@arco-design/web-react/es/index.js')) return;
          return { path: path.join(args.resolveDir, args.path, 'index.js'), sideEffects: false };
        });
        builder.onResolve({ filter: /react-19-adapter(?:\.js)?$/ }, args => {
          if (!args.importer.includes('@arco-design/web-react')) return;
          return { path: path.join(root, 'node_modules/@arco-design/web-react/es/_util/react-19-adapter.js'), sideEffects: false };
        });
        builder.onLoad({ filter: /apps[\\/]web[\\/]src[\\/].*\.(?:ts|tsx)$/ }, async args => {
          const buf = await input(args.path);
          const text = buf.toString();
          if (!text.includes('@arco-design/web-react')) {
            return { contents: buf, loader: args.path.endsWith('.tsx') ? 'tsx' : 'ts', resolveDir: path.dirname(args.path) };
          }
          const rewritten = text.replace(
            /import\s+\{([^}]+)\}\s+from\s+(['"])@arco-design\/web-react\2\s*;?/g,
            (full, specList) => {
              const lines = [];
              for (const raw of specList.split(',')) {
                const s = raw.trim();
                if (!s || s.startsWith('type ')) continue;
                const m = /^([A-Z][A-Za-z0-9_]*)(?:\s+as\s+([A-Za-z0-9_$]+))?$/.exec(s);
                if (!m) return full;
                const comp = m[1], local = m[2] ?? comp;
                if (!existsSync(path.join(root, 'node_modules/@arco-design/web-react/es', comp, 'index.js'))) return full;
                lines.push(`import ${local} from '@arco-design/web-react/es/${comp}/index.js';`);
              }
              return lines.join(' ');
            },
          );
          return { contents: rewritten, loader: args.path.endsWith('.tsx') ? 'tsx' : 'ts', resolveDir: path.dirname(args.path) };
        });
        builder.onLoad({ filter: /.*/, namespace: 'file' }, async args => {
          await input(args.path);
          return undefined;
        });
      },
    }],
  };

  // Pass 1: Code-split V2 desktop workbench
  const v2Result = await build({
    ...sharedEsbuildOptions,
    entryPoints: {
      v2: 'apps/web/src/v2/bootstrap.tsx',
    },
    splitting: true,
  });

  // Pass 2: Single-file standalone bundles for public guide and mobile photo uploader (eliminates HTTP/1.1 multi-chunk waterfall)
  const standaloneResult = await build({
    ...sharedEsbuildOptions,
    entryPoints: {
      'help-sales': 'apps/web/src/v2/help-sales-bootstrap.tsx',
      'mobile-photo': 'apps/web/src/mobile-photo/bootstrap.ts',
    },
    splitting: false,
  });

  // Pass 3: Zero-framework standalone mobile replenishment page (single JS file + CSS inlined directly into replenish-mobile.html)
  const replenishMobileResult = await build({
    ...sharedEsbuildOptions,
    entryPoints: {
      'replenish-mobile': 'apps/web/src/v2/mobile-replenish/bootstrap.ts',
    },
    splitting: false,
    write: false,
  });

  let replenishMobileCss = '';
  let replenishMobileJsWritten = false;
  for (const outFile of replenishMobileResult.outputFiles) {
    const relOut = path.relative(outdir, outFile.path).split(path.sep).join('/');
    if (relOut === 'replenish-mobile.css') {
      replenishMobileCss = outFile.text;
    } else {
      await mkdir(path.dirname(outFile.path), { recursive: true });
      await writeFile(outFile.path, outFile.contents);
      if (relOut === 'replenish-mobile.js') replenishMobileJsWritten = true;
    }
  }
  if (!replenishMobileJsWritten || !replenishMobileCss) {
    throw new Error('Expected replenish-mobile build to emit both JS and inline CSS.');
  }

  const mergedMetafile = {
    inputs: {
      ...v2Result.metafile.inputs,
      ...standaloneResult.metafile.inputs,
      ...replenishMobileResult.metafile.inputs,
    },
    outputs: {
      ...v2Result.metafile.outputs,
      ...standaloneResult.metafile.outputs,
      ...Object.fromEntries(
        Object.entries(replenishMobileResult.metafile.outputs).filter(([k]) => !k.endsWith('replenish-mobile.css')),
      ),
    },
  };
  await writeFile(path.join(outdir, 'metafile.json'), JSON.stringify(mergedMetafile, null, 2) + '\n');

  const serializedConfig = json({ configuration: serializeHostConfiguration(checked) });
  const v2CssHref = attribute(releaseAssetReference(checked, 'v2.css'));
  const v2JsHref = attribute(releaseAssetReference(checked, 'v2.js'));
  const v2Prefetch = `<script>if(!location.pathname.startsWith("/m/"))window.__njSessionPrefetch=fetch(location.origin+${json(`${checked.http.basePath}/auth/session`)},{method:"GET",mode:"same-origin",credentials:"same-origin",cache:"no-store",redirect:"error",headers:{Accept:"application/json"}}).then(r=>({ok:true,r}),e=>({ok:false,e}));</script>`;
  const appHtml =
    `<!doctype html><html lang="zh-CN"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1">`
    + `<title>杰威亚服饰 ERP</title><link rel="icon" href="${BRAND_FAVICON}"><link rel="stylesheet" href="${v2CssHref}">${STARTUP_STYLE}</head>`
    + `<body>${STARTUP_MARKUP}<div id="root"></div>`
    + `<script id="naijue-erp-v2-configuration" type="application/json">${serializedConfig}</script>`
    + `<script id="naijue-erp-production-configuration" type="application/json">${serializedConfig}</script>`
    + `${v2Prefetch}`
    + `<script type="module" src="${v2JsHref}"></script></body></html>`;

  await writeFile(path.join(outdir, 'index.html'), appHtml);
  await writeFile(path.join(outdir, 'v2.html'), appHtml);

  const replenishMobilePrefetch =
    `<script>(function(){if(!location.pathname.startsWith("/m/replenish/"))return;`
    + `var raw=location.pathname.slice(13).split("/")[0]||"",tok="";try{tok=decodeURIComponent(raw)}catch(e){}`
    + `if(!tok)return;var pre=${json(`${checked.http.basePath}/replenishment/public/`)}+encodeURIComponent(tok);`
    + `var opt={method:"GET",mode:"same-origin",cache:"no-store",headers:{Accept:"application/json"}};`
    + `var bag=window.__njReplenishPrefetch={token:tok,stores:fetch(pre+"/stores",opt).then(function(r){return{ok:true,r:r}},function(e){return{ok:false,e:e}})};`
    + `var hid="";try{hid=localStorage.getItem("naijue.replenish.public.hallId")||""}catch(e){}`
    + `if(!hid){try{var m=document.cookie.match(/(?:^|;\\s*)nj_replenish_pub_hall=([^;]+)/);if(m)hid=decodeURIComponent(m[1])}catch(e){}}`
    + `if(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(hid)){`
    + `bag.ordersHallId=hid;bag.orders=fetch(pre+"/orders?hallId="+encodeURIComponent(hid),opt).then(function(r){return{ok:true,r:r}},function(e){return{ok:false,e:e}});`
    + `}})();</script>`;
  const safeInlineCss = replenishMobileCss.replaceAll('</style', '<\\/style');
  const replenishMobileHtml =
    `<!doctype html><html lang="zh-CN"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">`
    + `<title>杰威亚补货表</title><link rel="icon" href="${BRAND_FAVICON}"><style>${safeInlineCss}</style>${replenishMobilePrefetch}</head>`
    + `<body><div id="root">${REPLENISH_MOBILE_INSTANT_SHELL}</div>`
    + `<script type="module" src="${attribute(releaseAssetReference(checked, 'replenish-mobile.js'))}"></script></body></html>`;
  await writeFile(path.join(outdir, 'replenish-mobile.html'), replenishMobileHtml);

  const mobilePhotoHtml =
    `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1,maximum-scale=1,user-scalable=no">`
    + `<title>杰威亚服饰 · 商品拍照上传</title><link rel="icon" href="${BRAND_FAVICON}"><style>body{margin:0;background:#f5f6f8;font-family:-apple-system,BlinkMacSystemFont,"PingFang SC",sans-serif}</style></head>`
    + `<body><div id="naijue-public-product-photo"></div><script type="module" src="${attribute(releaseAssetReference(checked, 'mobile-photo.js'))}"></script></body></html>`;
  await writeFile(path.join(outdir, 'mobile-photo.html'), mobilePhotoHtml);

  const helpSalesHtml = `<!doctype html><html lang="zh-CN"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover"><title>杰威亚服饰 ERP · 门店营业员操作手册</title><link rel="icon" href="${BRAND_FAVICON}"><link rel="stylesheet" href="${attribute(releaseAssetReference(checked, 'help-sales.css'))}"></head><body><div id="root"></div><script type="module" src="${attribute(releaseAssetReference(checked, 'help-sales.js'))}"></script></body></html>`;
  await writeFile(path.join(outdir, 'help-sales.html'), helpSalesHtml);

  const sourceInputs = [];
  for (const [filename, record] of [...observed].sort(([a], [b]) => a.localeCompare(b))) {
    const name = relative(filename);
    if (name.startsWith('../') || /(^|\/)(?:unified-browser-harness|new-document-browser-harness|development-host|fixtures?|tests?|synthetic[^/]*)(\/|$)|(?:\.test\.|\.spec\.|test-support|fixture|synthetic)/i.test(name)) {
      throw new Error('Non-production input: ' + name);
    }
    if (sha256(await readFile(filename)) !== record.sha256) throw new Error('Production input changed: ' + name);
    sourceInputs.push({ path: name, ...record });
  }
  const files = [];
  const walk = async directory => {
    for (const name of (await readdir(directory)).sort()) {
      const filename = path.join(directory, name);
      if ((await stat(filename)).isDirectory()) await walk(filename);
      else {
        const bytes = await readFile(filename);
        files.push({ path: path.relative(outdir, filename).split(path.sep).join('/'), bytes: bytes.length, sha256: sha256(bytes) });
      }
    }
  };
  await walk(outdir);
  const unexpectedCss = files
    .map(file => file.path)
    .filter(p => p.endsWith('.css') && p !== 'v2.css' && p !== 'help-sales.css' && !p.startsWith('source-styles/'));
  if (unexpectedCss.length > 0) {
    throw new Error('Unexpected unlinked CSS output bundle(s): ' + unexpectedCss.join(', '));
  }
  const manifest = {
    format: 'naijue-production-web-v2',
    sourceCheckpoint,
    builtAt: new Date().toISOString(),
    configuration: serializeHostConfiguration(checked),
    entry: 'index.html',
    inputs: sourceInputs,
    outputs: files,
  };
  await writeFile(path.join(outdir, 'production-build.json'), JSON.stringify(manifest, null, 2) + '\n');
  return Object.freeze({ outdir, html: 'index.html', manifest: 'production-build.json', inputs: sourceInputs, outputs: [...files, { path: 'production-build.json' }] });
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  const index = process.argv.indexOf('--outdir');
  const outdir = index >= 0 ? process.argv[index + 1] : undefined;
  const checkpoint = process.argv.indexOf('--checkpoint');
  const sourceCheckpoint = checkpoint >= 0 ? process.argv[checkpoint + 1] : '0'.repeat(40);
  const configPath = process.argv.indexOf('--config');
  const configuration = JSON.parse(await readFile(configPath >= 0 ? process.argv[configPath + 1] : path.join(root, 'config/public-host.json'), 'utf8'));
  await buildProductionHost({ configuration, outdir: path.resolve(outdir ?? path.join(root, 'dist/production-web')), sourceCheckpoint });
}

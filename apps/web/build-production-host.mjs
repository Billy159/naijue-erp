import { existsSync } from 'node:fs';
import { mkdir, readFile, readdir, writeFile, stat } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { build, transform } from 'esbuild';
import {
  parseProductionHostConfiguration,
  BUILD_VALIDATION_ORIGIN,
  serializeHostConfiguration,
  releaseAssetReference,
} from './src/production-host/configuration.ts';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '../..');
const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');
const hash8Upper = bytes => sha256(bytes).slice(0, 8).toUpperCase();
const relative = filename => path.relative(root, filename).split(path.sep).join('/');
const json = value => JSON.stringify(value).replaceAll('<', '\\u003c').replaceAll('>', '\\u003e').replaceAll('&', '\\u0026');
const attribute = value => value.replaceAll('&', '&amp;').replaceAll('"', '&quot;');

const BRAND_FAVICON =
  "data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 32 32'%3E%3Crect width='32' height='32' rx='7' fill='%23165dff'/%3E%3Ctext x='16' y='22.5' text-anchor='middle' font-family='PingFang SC,Microsoft YaHei,sans-serif' font-size='18' font-weight='700' fill='%23fff'%3E%E6%9D%B0%3C/text%3E%3C/svg%3E";

const INSTANT_SHELL_STYLE =
  '<style id="nj-instant-style">'
  + '@keyframes nj-is-shimmer{0%{background-position:200% 0}100%{background-position:-200% 0}}'
  + '#nj-instant-shell{position:fixed;inset:0;z-index:9999;display:flex;background:#fff;font:13px/1.5 -apple-system,BlinkMacSystemFont,"PingFang SC","Microsoft YaHei",sans-serif;color:#1d2129}'
  + '.nj-is-side{width:200px;flex:none;background:#f7f8fa;border-right:1px solid #e5e6eb;display:flex;flex-direction:column;padding:14px 12px;box-sizing:border-box;gap:14px}'
  + '.nj-is-brand{display:flex;align-items:center;gap:10px;padding:2px 4px}'
  + '.nj-is-mark{width:28px;height:28px;border-radius:6px;background:#165dff;color:#fff;display:grid;place-items:center;font-size:15px;font-weight:700;line-height:1}'
  + '.nj-is-title{font-size:15px;font-weight:700;color:#1d2129;letter-spacing:-.2px}'
  + '.nj-is-nav{display:flex;flex-direction:column;gap:8px;padding:4px}'
  + '.nj-is-main{flex:1;min-width:0;display:flex;flex-direction:column;background:#fff}'
  + '.nj-is-head{height:60px;padding:0 20px;border-bottom:1px solid #e5e6eb;display:flex;align-items:center;justify-content:space-between}'
  + '.nj-is-filters{padding:14px 20px;display:flex;gap:10px;flex-wrap:wrap}'
  + '.nj-is-table{flex:1;margin:0 20px 16px;border:1px solid #e5e6eb;border-radius:6px;overflow:hidden}'
  + '.nj-is-th{height:36px;background:#f7f8fa;border-bottom:1px solid #e5e6eb;display:grid;grid-template-columns:1.4fr repeat(5,1fr);align-items:center;gap:12px;padding:0 14px}'
  + '.nj-is-tr{height:38px;border-bottom:1px solid #f2f3f5;display:grid;grid-template-columns:1.4fr repeat(5,1fr);align-items:center;gap:12px;padding:0 14px}'
  + '.nj-is-bar{display:block;border-radius:4px;background:linear-gradient(90deg,#f2f3f5 25%,#e8ebf0 50%,#f2f3f5 75%);background-size:200% 100%;animation:nj-is-shimmer 1.4s ease-in-out infinite}'
  + '@media (max-width:768px){.nj-is-side{display:none}}'
  + '</style>';

const INSTANT_SHELL_MARKUP =
  '<div id="nj-instant-shell" role="status" aria-label="杰威亚服饰业务管理系统" aria-busy="true">'
  + '<aside class="nj-is-side"><div class="nj-is-brand"><span class="nj-is-mark" aria-hidden="true">杰</span><span class="nj-is-title">杰威亚服饰</span></div>'
  + '<div class="nj-is-nav"><span class="nj-is-bar" style="width:78%;height:26px"></span><span class="nj-is-bar" style="width:66%;height:26px"></span><span class="nj-is-bar" style="width:72%;height:26px"></span><span class="nj-is-bar" style="width:60%;height:26px"></span><span class="nj-is-bar" style="width:74%;height:26px"></span></div></aside>'
  + '<main class="nj-is-main"><header class="nj-is-head"><span class="nj-is-bar" style="width:92px;height:22px"></span><span class="nj-is-bar" style="width:104px;height:32px"></span></header>'
  + '<div class="nj-is-filters"><span class="nj-is-bar" style="width:210px;height:32px"></span><span class="nj-is-bar" style="width:164px;height:32px"></span><span class="nj-is-bar" style="width:164px;height:32px"></span><span class="nj-is-bar" style="width:152px;height:32px"></span></div>'
  + '<div class="nj-is-table"><div class="nj-is-th"><span class="nj-is-bar" style="width:88px;height:13px"></span><span class="nj-is-bar" style="width:64px;height:13px"></span><span class="nj-is-bar" style="width:72px;height:13px"></span><span class="nj-is-bar" style="width:72px;height:13px"></span><span class="nj-is-bar" style="width:56px;height:13px"></span><span class="nj-is-bar" style="width:68px;height:13px"></span></div>'
  + '<div class="nj-is-tr"><span class="nj-is-bar" style="width:118px;height:14px"></span><span class="nj-is-bar" style="width:74%;height:14px"></span><span class="nj-is-bar" style="width:68%;height:14px"></span><span class="nj-is-bar" style="width:62%;height:14px"></span><span class="nj-is-bar" style="width:48%;height:14px"></span><span class="nj-is-bar" style="width:58%;height:14px"></span></div>'
  + '<div class="nj-is-tr"><span class="nj-is-bar" style="width:112px;height:14px"></span><span class="nj-is-bar" style="width:66%;height:14px"></span><span class="nj-is-bar" style="width:72%;height:14px"></span><span class="nj-is-bar" style="width:58%;height:14px"></span><span class="nj-is-bar" style="width:52%;height:14px"></span><span class="nj-is-bar" style="width:62%;height:14px"></span></div>'
  + '<div class="nj-is-tr"><span class="nj-is-bar" style="width:120px;height:14px"></span><span class="nj-is-bar" style="width:70%;height:14px"></span><span class="nj-is-bar" style="width:64%;height:14px"></span><span class="nj-is-bar" style="width:68%;height:14px"></span><span class="nj-is-bar" style="width:46%;height:14px"></span><span class="nj-is-bar" style="width:54%;height:14px"></span></div>'
  + '<div class="nj-is-tr"><span class="nj-is-bar" style="width:114px;height:14px"></span><span class="nj-is-bar" style="width:62%;height:14px"></span><span class="nj-is-bar" style="width:74%;height:14px"></span><span class="nj-is-bar" style="width:54%;height:14px"></span><span class="nj-is-bar" style="width:50%;height:14px"></span><span class="nj-is-bar" style="width:60%;height:14px"></span></div>'
  + '</div></main></div>';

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

const LAZY_PAGE_CSS_RE =
  /apps[\\/]web[\\/]src[\\/](?:v2[\\/]pages[\\/](?:dispatch[\\/]dispatch|finance[\\/]finance-v2|inventory[\\/]inventory|labels[\\/]labels|products[\\/]products|purchase[\\/]purchase|replenish[\\/]replenish|sales[\\/]sales|sales-performance[\\/]sales-performance|settings[\\/]settings|transfer[\\/]transfer)|sales[\\/]historical-hall-note)\.css$/;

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

  const makePlugin = ({ inlinePageCss = false } = {}) => ({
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
      if (inlinePageCss) {
        builder.onLoad({ filter: LAZY_PAGE_CSS_RE }, async args => {
          const buf = await input(args.path);
          const min = await transform(buf.toString('utf8'), {
            loader: 'css',
            minify: true,
            target: ['chrome86', 'edge86', 'firefox86', 'safari14'],
          });
          const styleId = 'nj-pcss-' + sha256(args.path).slice(0, 8);
          const js = `if(typeof document!=="undefined"&&!document.getElementById(${JSON.stringify(styleId)})){const s=document.createElement("style");s.id=${JSON.stringify(styleId)};s.textContent=${JSON.stringify(min.code)};document.head.appendChild(s);}`;
          return { contents: js, loader: 'js', resolveDir: path.dirname(args.path) };
        });
      }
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
  });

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
  };

  // Pass 1: Code-split V2 desktop workbench (with per-route on-demand CSS injection)
  const v2Result = await build({
    ...sharedEsbuildOptions,
    plugins: [makePlugin({ inlinePageCss: true })],
    entryPoints: {
      v2: 'apps/web/src/v2/bootstrap.tsx',
    },
    splitting: true,
  });

  // Pass 2: Single-file standalone bundles for public guide and mobile photo uploader (eliminates HTTP/1.1 multi-chunk waterfall)
  const standaloneResult = await build({
    ...sharedEsbuildOptions,
    plugins: [makePlugin()],
    entryPoints: {
      'help-sales': 'apps/web/src/v2/help-sales-bootstrap.tsx',
      'mobile-photo': 'apps/web/src/mobile-photo/bootstrap.ts',
    },
    splitting: false,
  });

  // Pass 3: Zero-framework standalone mobile replenishment page (single JS file + CSS inlined directly into replenish-mobile.html)
  const replenishMobileResult = await build({
    ...sharedEsbuildOptions,
    plugins: [makePlugin()],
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

  const v2CssBytes = await readFile(path.join(outdir, 'v2.css'));
  const v2JsBytes = await readFile(path.join(outdir, 'v2.js'));
  const portable = checked.http.originMode === 'same-origin';
  const v2CssHref = attribute(portable ? `/assets/immutable/v2-${hash8Upper(v2CssBytes)}.css` : releaseAssetReference(checked, 'v2.css'));
  const v2JsHref = attribute(portable ? `/assets/immutable/v2-${hash8Upper(v2JsBytes)}.js` : releaseAssetReference(checked, 'v2.js'));

  const serializedConfig = json({ configuration: serializeHostConfiguration(checked) });
  const apiBaseJson = json(checked.http.basePath);
  const transferDefaultBody = JSON.stringify({ page: 1, pageSize: 20, filter: { startDate: null, endDate: null, statuses: [], fromWarehouseIds: [], toWarehouseIds: [], number: null } });
  const salesDefaultBody = JSON.stringify({ page: 1, pageSize: 20, filter: { startDate: null, endDate: null, statuses: [], businessTypes: [], hallIds: [], salespersonIds: [], customerIds: [], warehouseIds: [], number: null } });
  const v2Prefetch =
    `<script>(function(){if(location.pathname.startsWith("/m/"))return;`
    + `var b=location.origin+${apiBaseJson},w=function(p){return p.then(function(r){return{ok:true,r:r}},function(e){return{ok:false,e:e}})};`
    + `window.__njSessionPrefetch=w(fetch(b+"/auth/session",{method:"GET",mode:"same-origin",credentials:"same-origin",cache:"no-store",redirect:"error",headers:{Accept:"application/json"}}));`
    + `var st=null;try{st=sessionStorage.getItem("nj.erp.catalog.activeStamp")||null}catch(e){}`
    + `window.__njCatalogPrefetch={stamp:st,promise:w(fetch(b+"/catalog-bootstrap/query",{method:"POST",mode:"same-origin",credentials:"same-origin",cache:"no-store",redirect:"error",headers:{Accept:"application/json","Content-Type":"application/json"},body:st?JSON.stringify({ifNoneMatchStamp:st}):"{}"}))};`
    + `var h=(location.hash||"").replace(/^#\\/*/,"").split("?")[0];`
    + `var ru=h==="transfer"||h==="transfers"?"/transfers/query":h==="sales"?"/sales/query":"";`
    + `if(ru){var rb=ru==="/transfers/query"?${json(transferDefaultBody)}:${json(salesDefaultBody)};`
    + `window.__njRoutePrefetch={url:ru,body:rb,promise:w(fetch(b+ru,{method:"POST",mode:"same-origin",credentials:"same-origin",cache:"no-store",redirect:"error",headers:{Accept:"application/json","Content-Type":"application/json","x-naijue-document-list":"ordinary-v1","x-naijue-document-summary":"category-v2","x-naijue-sales-return-display":"pure-return-v1","x-naijue-sales-list-categories":"current-v1","x-naijue-document-approval-flags":"flags-v1","x-naijue-document-first-screen":"bundle-v1"},body:rb}))};}`
    + `})();</script>`;

  const appHtml =
    `<!doctype html><html lang="zh-CN"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1">`
    + `<title>杰威亚服饰 ERP</title><link rel="icon" href="${BRAND_FAVICON}">${v2Prefetch}${INSTANT_SHELL_STYLE}<link rel="stylesheet" href="${v2CssHref}"><link rel="modulepreload" href="${v2JsHref}"></head>`
    + `<body>${INSTANT_SHELL_MARKUP}<div id="root"></div>`
    + `<script id="naijue-erp-v2-configuration" type="application/json">${serializedConfig}</script>`
    + `<script id="naijue-erp-production-configuration" type="application/json">${serializedConfig}</script>`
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

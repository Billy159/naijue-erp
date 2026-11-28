import { createHash } from 'node:crypto';
import { lstat, open, readdir, realpath } from 'node:fs/promises';
import { constants, readFileSync } from 'node:fs';
import path from 'node:path';
import {pathToFileURL} from 'node:url';
import { builtinModules } from 'node:module';
import releaseContract from '../../config/release-contract.json' with { type: 'json' };

export { releaseContract };

export const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');
const releaseContractBytes = readFileSync(new URL('../../config/release-contract.json', import.meta.url));
export const releaseContractSource = Object.freeze({ path: 'config/release-contract.json',
  bytes: releaseContractBytes.length, sha256: sha256(releaseContractBytes) });

// Exact native module identity boundary; no arbitrary external or copied JS.
export const native35Contract = releaseContract.native35;
export const native35DefaultSourceProfile = 'FRESH35_COMBINED_CURRENT_SOURCE_V1';
export const native35Admin154SourceProfile = 'FRESH35_A53_ADMIN154_SOURCE_V1';
export const native35CompactZeroSourceProfile = 'FRESH35_COMPACT_ZERO_SOURCE_V2';
export function native35SourceProfile(value=native35DefaultSourceProfile) {
  requireRelease(value===native35DefaultSourceProfile || value===native35Admin154SourceProfile || value===native35CompactZeroSourceProfile, 'NATIVE35_UNKNOWN_SOURCE_PROFILE');
  return value;
}
export function native35SourceName(name) {
  relativeName(name);
  if(native35Contract.fixturePins.some(p=>p.path===name))return name;
  requireRelease(!/(?:^|\/)(?:node_modules|tests?|fixtures?|secrets?|credentials?)(?:\/|$)/i.test(name)
    && !/(?:product-media|\.env)/i.test(name)
    && /^(?:packages\/|adapters\/postgres\/|scripts\/release\/unified-install\/|tools\/unified-import\/|package(?:-lock)?\.json$)/.test(name)
    && /\.(?:ts|mjs|json|sql|psql|py)$/.test(name), 'NATIVE35_PROHIBITED_SOURCE:'+name);
  return name;
}
export async function native35Closure(sourceRoot,referenceDirectory,profile) {
  profile=native35SourceProfile(profile);
  requireRelease(typeof referenceDirectory==='string' && path.isAbsolute(referenceDirectory), 'NATIVE35_EXPLICIT_REFERENCE_INPUTS_REQUIRED');
  await canonicalAbsolute(referenceDirectory,'directory');
  const module=await import(pathToFileURL(path.join(sourceRoot,'scripts/release/unified-install/fresh35-combined-source-v1.mjs')).href);
  const references=await module.resolveFresh35ReferenceInputPaths(referenceDirectory);
  const descriptor=module.describeFresh35CombinedSource(await (profile===native35CompactZeroSourceProfile?module.loadFresh35CompactZeroSource:profile===native35Admin154SourceProfile?module.loadFresh35Admin154Source:module.loadFresh35CombinedSource)(sourceRoot,references));
  requireRelease(descriptor.format===profile && descriptor.capturedSourcePins.length===180
    && Array.isArray(descriptor.currentSourcePins) && native35Contract.boundaries.every(boundary=>descriptor.currentSourcePins.some(p=>p.path===boundary.entry)), 'NATIVE35_COMPLETE_SOURCE_SET_REQUIRED');
  if(profile===native35Admin154SourceProfile)requireRelease(descriptor.currentSourcePins.length===220
    && descriptor.currentSourcePins.some(p=>p.path==='adapters/postgres/patches/0036_admin_provision_only_successor.sql'
      && p.sha256==='6d051a5f4a8dce3183a8c01074e43dadf73942d60ca8a6c99287950dc9c62c9b'), 'NATIVE35_EXACT_ADMIN154_PATCH_REQUIRED');
  const ordinary161=descriptor.currentSourcePins.some(p=>p.path==='scripts/release/unified-install/batched-import-v1/COMMAND-SUCCESSOR-PINS.json'&&p.sha256==='849288162c8e21036b2b50e1a8ceaf4d5bc5edad2340a679dae488e9e10749f7');
  const settlement24=descriptor.currentSourcePins.some(p=>p.path==='scripts/release/unified-install/batched-import-v1/SETTLEMENT24-CURRENT-WIRE-PINS.json'&&p.sha256==='faaa57ae44e67f9d70f43913db121aadc1ed98d64e9a6049f65244a2bf543c19');
  const hall165=descriptor.currentSourcePins.some(p=>p.path==='scripts/release/unified-install/batched-import-v1/HALL-FINALIZE-165-PINS.json'&&p.sha256==='e763c1db8a056aa617924fa40c10bb7a243569f6ced4754a4eefe40631626d1a');
  const directHistory166=descriptor.currentSourcePins.some(p=>p.path==='scripts/release/unified-install/batched-import-v1/DIRECT-HISTORY-166-PINS.json'&&p.sha256==='b47848535d8e33a87ea8324339edce77705198919da0ec3375dc37a85ff4507e');
  if(profile===native35CompactZeroSourceProfile)requireRelease((!settlement24||ordinary161)
    &&(!directHistory166||(settlement24&&hall165))
    &&(descriptor.currentSourcePins.length===(directHistory166?305:settlement24?289:ordinary161?284:223))
    && descriptor.currentSourcePins.some(p=>p.path==='adapters/postgres/patches/0036_admin_provision_only_successor.sql'&&p.sha256==='6d051a5f4a8dce3183a8c01074e43dadf73942d60ca8a6c99287950dc9c62c9b')
    && descriptor.currentSourcePins.some(p=>p.path==='adapters/postgres/patches/0038_inventory_baseline_scope_successor.sql'&&p.sha256==='b61b31b6116b3f0891dc4cd1f9182aa438d22ad987e29ac2ec73c04f72f5d0ba')
    && !descriptor.currentSourcePins.some(p=>p.path==='adapters/postgres/patches/0037_compact_zero_scope_successor.sql')
    && descriptor.routineChanges.length===9&&descriptor.routineChanges.some(r=>r.signature.includes('.standard_whole_package_command_v2(')&&r.before==='071119364504d6a818ea3454514ec139763784f8a914fa5cbc4284fccaaa520b'
      &&r.after==='4b31ea7398b4aae5fa6c91a9af2276258493cdccc9f72bfabe4aa12313b62c09'), 'NATIVE35_EXACT_BASELINE_SCOPE_PATCH_REQUIRED');
  for(const pin of descriptor.currentSourcePins){native35SourceName(pin.path);requireRelease(/^[a-f0-9]{64}$/.test(pin.sha256),'NATIVE35_SOURCE_PIN_REQUIRED');
    const fixture=native35Contract.fixturePins.find(p=>p.path===pin.path);if(fixture)requireRelease(fixture.sha256===pin.sha256,'NATIVE35_REGISTERED_FIXTURE_BYTES_REQUIRED');}
  return {...(profile!==native35DefaultSourceProfile?{sourceProfile:profile}:{}),sourceSetSha256:descriptor.sourceSetSha256,pins:descriptor.currentSourcePins,referenceIndexSha256:sha256(await boundedFile(referenceDirectory,'INDEX.json'))};
}

export class ReleaseError extends Error {
  constructor(code) { super(code); this.name = 'ReleaseError'; this.code = code; }
}
export function requireRelease(condition, code) { if (!condition) throw new ReleaseError(code); }
const hashPattern = /^[a-f0-9]{64}$/;
const excludedSegment = /(?:^|[-_.])(?:synthetic[^/]*|fixtures?[^/]*|tests?|test-only|secrets?|private|credentials?|passwords?|tokens?|backups?|originals?|product-media|media|provenance)(?:$|[-_.])/i;
const excludedGraph = /(?:unified-browser-harness|new-document-browser-harness|management-browser-harness|visual-acceptance-host|development-host|local-https-application-host|fixturegraph)/i;
const copiedFontLicenseSource = releaseContract.fontLicense.source;
const copiedFontLicenseMember = releaseContract.fontLicense.member;
const sourceExtensions = new Set(['.ts', '.tsx', '.js', '.jsx', '.mjs', '.cjs', '.css', '.json', '.sql', '.svg', '.woff', '.woff2']);
const registeredProductionStyles = new Set([
  'apps/web/src/demo-controls/idle-selection-tokens.css',
  'apps/web/src/demo-presentation/tokens.css',
  'apps/web/demo-replica/frontend/ui-tokens.css',
  'apps/web/demo-replica/frontend/runtime/common/account-password.css',
]);
const productionMediaAdapterSources = new Set([
  'adapters/media/src/controlled-product-media.ts',
  'adapters/media/src/product-media-stage.ts',
  'adapters/media/src/sharp-product-image-codec.ts',
  'adapters/media/src/product-image-signature.ts',
]);
// Exact already-approved immutable runtime SQL paths; all content/provenance checks remain below.
const reviewedMigrationSources = new Set([
  'adapters/postgres/migrations/0022_product_media_retained_delete.sql',
  'adapters/postgres/migrations/0023_inventory_key_admission.sql',
]);
const reviewedMigrationMembers = new Set([
  'migrations/0022_product_media_retained_delete.sql',
  'migrations/0023_inventory_key_admission.sql',
]);
// Approved successors to migration 0026 travel as separate patches; packaging never executes them.
export const runtimeSqlPatches = new Map(releaseContract.runtimeSqlPatches.map(row => [row.source, row.member]));
const roleExtensions = {
  frontend: new Set(['.html', '.js', '.mjs', '.css', '.json', '.svg', '.woff', '.woff2']),
  backend: new Set(['.js', '.mjs', '.cjs', '.json']),
  migration: new Set(['.sql']),
  native35: new Set(['.ts','.mjs','.json','.sql','.psql','.py']),
  metadata: new Set(['.json']),
  evidence: new Set(['.json']),
};
const productEditorMediaRuntimeSource = 'apps/web/src/products/product-editor-media.tsx';
const reviewedRuntimeSource = (value, role) => role !== 'frontend' ? null
  : /^web\/chunks\/product-editor-media-[A-Z0-9]{8}\.js$/.test(value) ? productEditorMediaRuntimeSource
    : /^web\/chunks\/original-workbook-[A-Z0-9]{8}\.js$/.test(value) ? 'apps/web/demo-replica/frontend/runtime/common/original-workbook.ts' : null;
const reviewedRuntimeMember = (value, role) => reviewedRuntimeSource(value, role) !== null;
export function relativeName(value, allowDot = false) {
  requireRelease(typeof value === 'string' && value.length <= 1024 && (allowDot && value === '.'
    || value.length > 0 && !value.startsWith('/') && !/[\\\x00-\x20\x7f:]/.test(value)
      && value.split('/').every(part => part.length > 0 && part !== '.' && part !== '..' && !part.startsWith('.'))), 'UNSAFE_RELATIVE_PATH');
  return value;
}
function allowedSource(value) {
  relativeName(value);
  if (reviewedMigrationSources.has(value) || runtimeSqlPatches.has(value)) return;
  const segments = value.split('/');
  // Media/secret *data* directories are forbidden; runtime source named controlled-media.ts is legitimate code.
  requireRelease(!excludedGraph.test(value) && !segments.some((part, index) => excludedSegment.test(part)
    && !(index === 1 && part === 'media' && productionMediaAdapterSources.has(value))
    && !(index === segments.length - 1 && (registeredProductionStyles.has(value)
      || /\.(?:tsx?|[cm]?js)$/.test(part) && !/synthetic|fixture|(?:^|[.-])test(?:[.-]|$)/i.test(part))))
    && ( /\.(?:tsx?|[cm]?js)$/.test(value) || !/(?:^|[\/._-])(?:keys?|pem|pgpass|env)(?:$|[\/._-])/i.test(value))
    && !/\.(?:test|spec)\.[^.]+$/i.test(value) && (sourceExtensions.has(path.posix.extname(value))||value===copiedFontLicenseSource||value==='apps/web/demo-replica/frontend/runtime.html'), 'NON_PRODUCTION_SOURCE');
}
export function allowedMember(value, role) {
  relativeName(value);
  if(role==='native35'){requireRelease(value.startsWith(native35Contract.root+'/'),'NATIVE35_EXACT_MEMBER_ROOT_REQUIRED');native35SourceName(value.slice(native35Contract.root.length+1));return;}
  if (role === 'migration' && (reviewedMigrationMembers.has(value) || [...runtimeSqlPatches.values()].includes(value))) return;
  const runtimeMedia = reviewedRuntimeMember(value, role), segments = value.split('/');
  requireRelease(Object.hasOwn(roleExtensions, role) && (roleExtensions[role].has(path.posix.extname(value))||role==='frontend'&&value===copiedFontLicenseMember)
    && !segments.some((part, index) => (excludedSegment.test(part)
      && !(runtimeMedia && index === segments.length - 1) && value!=='web/source-styles/ui-tokens.css') || part === 'node_modules')
    && !/(?:^|[\/._-])(?:keys?|pem|pgpass|env)(?:$|[\/._-])/i.test(value)
    && !excludedGraph.test(value) && !/\.(?:test|spec)\.[^.]+$/i.test(value), 'NON_RELEASE_MEMBER');
  requireRelease(role === 'frontend' ? value.startsWith('web/')
    : role === 'backend' ? value.startsWith('backend/')
      : role === 'migration' ? /^migrations\/[0-9]{4}_[A-Za-z0-9_-]+\.sql$/.test(value)
        : role === 'metadata' ? ['package.json', 'package-lock.json'].includes(value)
          : /^(?:(?:frontend|backend)-)?metafile(?:-raw)?\.json$|^production-build\.json$/.test(path.posix.basename(value)), 'MEMBER_ROLE_PATH_MISMATCH');
}
export async function canonicalAbsolute(value, type) {
  requireRelease(typeof value === 'string' && path.isAbsolute(value) && path.normalize(value) === value, 'EXPLICIT_CANONICAL_ABSOLUTE_PATH_REQUIRED');
  // Check every existing ancestor rather than letting realpath silently traverse a link.
  const parts = value.split(path.sep).filter(Boolean); let current = path.parse(value).root;
  for (const part of parts) {
    current = path.join(current, part);
    const info = await lstat(current);
    requireRelease(!info.isSymbolicLink(), 'SYMLINK_FORBIDDEN');
  }
  const info = await lstat(value);
  requireRelease(type === 'directory' ? info.isDirectory() : info.isFile(), 'REGULAR_PATH_REQUIRED');
  requireRelease(await realpath(value) === value, 'CANONICAL_PATH_REQUIRED');
  return value;
}
export async function boundedFile(root, name, limit = 64 * 1024 * 1024) {
  relativeName(name);
  const filename = path.join(root, name);
  await canonicalAbsolute(filename, 'file');
  const info = await lstat(filename);
  requireRelease(info.nlink === 1 && info.size <= limit, 'FILE_LINK_OR_SIZE_LIMIT');
  const handle = await open(filename, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    const opened = await handle.stat();
    requireRelease(opened.dev === info.dev && opened.ino === info.ino, 'INPUT_CHANGED_WHILE_READING');
    const bytes = await handle.readFile(), after = await lstat(filename);
    requireRelease(bytes.length === info.size && info.dev === after.dev && info.ino === after.ino
      && info.size === after.size && info.mtimeMs === after.mtimeMs && !after.isSymbolicLink(), 'INPUT_CHANGED_WHILE_READING');
    return bytes;
  } finally { await handle.close(); }
}
export async function readJson(filename) {
  await canonicalAbsolute(filename, 'file');
  const bytes = await boundedFile(path.dirname(filename), path.basename(filename), 32 * 1024 * 1024);
  let value;
  try { value = JSON.parse(bytes); } catch { throw new ReleaseError('INVALID_MANIFEST_JSON'); }
  requireRelease(value && typeof value === 'object' && !Array.isArray(value), 'INVALID_MANIFEST_OBJECT');
  return { value, bytes, sha256: sha256(bytes) };
}
export function checkedRecord(record) {
  requireRelease(record && typeof record === 'object' && !Array.isArray(record)
    && Number.isSafeInteger(record.bytes) && record.bytes >= 0 && hashPattern.test(record.sha256), 'INVALID_FILE_RECORD');
  relativeName(record.path);
  return record;
}
export function matches(bytes, record) {
  requireRelease(bytes.length === record.bytes && sha256(bytes) === record.sha256, 'FILE_HASH_MISMATCH');
}
export async function walkFiles(root) {
  const files = [];
  async function walk(directory, prefix) {
    for (const name of (await readdir(directory)).sort()) {
      const relative = prefix + name;
      relativeName(relative);
      const info = await lstat(path.join(directory, name));
      requireRelease(!info.isSymbolicLink(), 'SYMLINK_FORBIDDEN');
      if (info.isDirectory()) await walk(path.join(directory, name), relative + '/');
      else { requireRelease(info.isFile() && info.nlink === 1, 'REGULAR_UNLINKED_MEMBER_REQUIRED'); files.push(relative); }
      requireRelease(files.length <= 10000, 'MEMBER_COUNT_LIMIT');
    }
  }
  await walk(root, ''); return files;
}
export function sameSet(left, right) {
  if (left.length !== right.length) return false;
  const sortedRight = [...right].sort();
  return [...left].sort().every((value, index) => value === sortedRight[index]);
}
function checkIdentity(source, build) {
  requireRelease(source.format === 'naijue-release-source-v1' && build.format === 'naijue-release-build-v1', 'MANIFEST_FORMAT_REQUIRED');
  requireRelease(/^[A-Za-z0-9][A-Za-z0-9_-]{0,79}$/.test(source.buildId ?? '') && /^[a-f0-9]{40}$/.test(source.sourceCommit ?? ''), 'EXACT_BUILD_IDENTITY_REQUIRED');
  requireRelease(source.buildId === build.buildId && source.sourceCommit === build.sourceCommit, 'SOURCE_BUILD_IDENTITY_MISMATCH');
}
function indexRecords(records) {
  requireRelease(Array.isArray(records) && records.length > 0 && records.length <= 10000, 'FINITE_FILE_MANIFEST_REQUIRED');
  const result = new Map();
  for (const row of records) { checkedRecord(row); requireRelease(!result.has(row.path), 'DUPLICATE_FILE_RECORD'); result.set(row.path, row); }
  return result;
}
function graphPath(root, workingDirectory, name) {
  requireRelease(typeof name === 'string' && name.length > 0 && name.length <= 4096
    && !/[\\\x00-\x1f\x7f]/.test(name) && !name.startsWith('<'), 'INVALID_BUILD_GRAPH_PATH');
  const absolute = path.resolve(root, workingDirectory, name);
  const relative = path.relative(root, absolute).split(path.sep).join('/');
  relativeName(relative); return relative;
}
function scanPublicBytes(bytes, name) {
  const text = bytes.toString('utf8');
  requireRelease(!/-----BEGIN (?:[A-Z ]+ )?PRIVATE KEY-----|\bAKIA[A-Z0-9]{16}\b|postgres(?:ql)?:\/\/[^\s/@:]+:[^\s/@]+@/i.test(text), 'SECRET_MATERIAL_FORBIDDEN');
  if (name.endsWith('.json')) {
    let value; try { value = JSON.parse(text); } catch { throw new ReleaseError('INVALID_PACKAGED_JSON'); }
    const inspect = object => {
      if (!object || typeof object !== 'object') return;
      for (const [key, item] of Object.entries(object)) {
        requireRelease(!/^(?:password|secret|token|api[-_]?key|access[-_]?token|refresh[-_]?token|private[-_]?key)$/i.test(key)
          || item === null || item === '', 'SECRET_MATERIAL_FORBIDDEN');
        inspect(item);
      }
    };
    inspect(value);
  }
}
function dependencyName(specifier) { return specifier.startsWith('@') ? specifier.split('/').slice(0, 2).join('/') : specifier.split('/')[0]; }
const nodeBuiltins = new Set(builtinModules.flatMap(name => [name, `node:${name}`]));
function sameDependencyVersions(left, right) {
  if (!left || !right || typeof left !== 'object' || typeof right !== 'object' || Array.isArray(left) || Array.isArray(right)) return false;
  const keys = Object.keys(left);
  return keys.length === Object.keys(right).length && keys.every(key => Object.hasOwn(right, key)
    && typeof left[key] === 'string' && left[key] === right[key]);
}

/** Parse the generated entry's explicit HTML subset; never silently skip alternate resource-attribute syntax. */
function htmlResources(html) {
  const allowed = { html: ['lang','data-ui-theme','data-replica-starting'], head: [], meta: ['charset', 'name', 'content'], title: [], link: ['rel', 'href','data-frozen-style'], style:['id'],
    body: [], div: ['id','class','aria-label','role','aria-live'], aside:['class'], span:['id','class','aria-hidden'], nav:['aria-label'],
    a:['id','class','href','data-route'], details:['class','open'], summary:['class'], header:['class'], main:['id'], dialog:['id','aria-labelledby'], br:[],
    noscript: [], script: ['id', 'type', 'src'] };
  const resources = []; let cursor = 0, configurations = 0, startupStyles = 0;
  while ((cursor = html.indexOf('<', cursor)) !== -1) {
    if (html.startsWith('<!--', cursor)) {
      const end = html.indexOf('-->', cursor + 4); requireRelease(end !== -1, 'UNSUPPORTED_HTML_SYNTAX'); cursor = end + 3; continue;
    }
    const rest = html.slice(cursor), doctype = rest.match(/^<!doctype\s+html\s*>/i), closing = rest.match(/^<\/[a-z][a-z0-9-]*\s*>/i);
    if (doctype || closing) { cursor += (doctype ?? closing)[0].length; continue; }
    const start = rest.match(/^<([a-z][a-z0-9-]*)/i); requireRelease(start, 'UNSUPPORTED_HTML_SYNTAX');
    const tag = start[1].toLowerCase(); requireRelease(Object.hasOwn(allowed, tag), 'UNSUPPORTED_HTML_ELEMENT');
    cursor += start[0].length; const attributes = new Map(); let selfClosing = false;
    while (true) {
      const whitespace = html.slice(cursor).match(/^\s*/)[0]; cursor += whitespace.length;
      if (html.startsWith('/>', cursor)) { selfClosing = true; cursor += 2; break; }
      if (html[cursor] === '>') { cursor++; break; }
      requireRelease(whitespace.length > 0, 'UNSUPPORTED_HTML_ATTRIBUTE_SYNTAX');
      const nameMatch = html.slice(cursor).match(/^[a-z_:][a-z0-9_:.-]*/i); requireRelease(nameMatch, 'UNSUPPORTED_HTML_ATTRIBUTE_SYNTAX');
      const name = nameMatch[0].toLowerCase(); cursor += nameMatch[0].length;
      requireRelease(allowed[tag].includes(name) && !attributes.has(name), 'UNSUPPORTED_OR_DUPLICATE_HTML_ATTRIBUTE');
      const afterName=cursor;cursor += html.slice(cursor).match(/^\s*/)[0].length;
      if(tag==='details'&&name==='open'&&html[cursor]!=='='){attributes.set(name,'');cursor=afterName;continue;}
      requireRelease(html[cursor] === '=', 'UNSUPPORTED_HTML_ATTRIBUTE_SYNTAX'); cursor++;
      cursor += html.slice(cursor).match(/^\s*/)[0].length;
      const quote = html[cursor]; let value;
      if (quote === '"' || quote === "'") {
        const end = html.indexOf(quote, ++cursor); requireRelease(end !== -1, 'UNSUPPORTED_HTML_ATTRIBUTE_SYNTAX'); value = html.slice(cursor, end); cursor = end + 1;
      } else {
        const unquoted = html.slice(cursor).match(/^[^\s"'`=<>]+/); requireRelease(unquoted, 'UNSUPPORTED_HTML_ATTRIBUTE_SYNTAX');
        value = unquoted[0]; cursor += value.length;
      }
      requireRelease(!/[<>\x00-\x1f\x7f]/.test(value), 'UNSUPPORTED_HTML_ATTRIBUTE_SYNTAX'); attributes.set(name, value);
      if (name === 'src' || name === 'href') {
        if(tag==='a'&&name==='href')requireRelease(/^#[A-Za-z0-9_/-]+$/.test(value)||(attributes.get('id')==='replica-startup-retry'&&value==='./'),'UNSUPPORTED_HTML_NAVIGATION');
        else {requireRelease(value.length > 0 && !value.includes('&'), 'UNSUPPORTED_HTML_RESOURCE_ENCODING'); resources.push(value);}
      }
    }
    if(tag==='style'){
      startupStyles++;requireRelease(startupStyles===1,'DUPLICATE_HTML_STARTUP_STYLE');
      const end=html.indexOf('</style>',cursor);
      const expected='html[data-replica-starting] .app{visibility:hidden}#replica-startup{position:fixed;inset:0;display:flex;align-items:center;justify-content:center;gap:12px;background:#fff;color:#4e5969;font:14px system-ui,sans-serif}#replica-startup a{color:#1677ff}';
      requireRelease(!selfClosing&&attributes.size===1&&attributes.get('id')==='replica-startup-style'&&end!==-1&&html.slice(cursor,end)===expected,'UNSUPPORTED_HTML_STARTUP_STYLE');
      cursor=end+8;
    }
    if (tag === 'script') {
      requireRelease(!selfClosing, 'UNSUPPORTED_HTML_SCRIPT');
      const end = html.slice(cursor).match(/<\/script\s*>/i); requireRelease(end, 'UNSUPPORTED_HTML_SCRIPT');
      if (attributes.has('src')) requireRelease((!attributes.has('type') || attributes.get('type') === 'module')
        && html.slice(cursor, cursor + end.index).trim() === '', 'UNSUPPORTED_HTML_SCRIPT');
      else { configurations++; requireRelease(configurations === 1 && attributes.get('id') === 'naijue-erp-production-configuration'
        && attributes.get('type') === 'application/json', 'UNSUPPORTED_HTML_SCRIPT'); }
      cursor += end.index + end[0].length;
    }
  }
  requireRelease(configurations === 1, 'PRODUCTION_CONFIGURATION_REQUIRED'); return resources;
}

// One exact frozen icon in the existing document/shared CSS consumers, never a general data-URL allowance.
const inlineDocumentCssSources = new Set(['apps/web/src/sales/detail.css', 'apps/web/src/current-form/transfer-proposal.css', 'apps/web/demo-replica/frontend/golden-consistency.css', 'apps/web/demo-replica/frontend/styles/shared/surface-controls.css']);
function exactEmbeddedCssSvg(kind, owner, item, bytes) {
  return kind === 'frontend' && item?.external === true && item.kind === 'url-token'
    && path.posix.extname(owner) === '.css' && typeof item.path === 'string'
    && Buffer.byteLength(item.path, 'utf8') === 212
    && sha256(Buffer.from(item.path, 'utf8')) === '315e1978e00fb98a377a06cea68c4b841f7ac9b9d34e802e69f85f7a7dda6d6c'
    && Buffer.isBuffer(bytes) && (bytes.includes(item.path)
      || (owner === 'apps/web/demo-replica/frontend/styles/shared/surface-controls.css'
        && bytes.includes(item.path.replace(/[ ']/g, character => '\\' + character))));
}

/** Verify actual on-disk graph inputs and outputs. No production:true flag is accepted as provenance. */
async function verifyGraph(kind, component, context) {
  const { sourceRoot, buildRoot, sources, sourceBytes, files, fileBytes, packageJson, lock, native35 } = context;
  requireRelease(component && typeof component === 'object' && !Array.isArray(component), 'EXPLICIT_COMPONENT_GRAPH_REQUIRED');
  relativeName(component.workingDirectory, true); allowedSource(component.entrySource);
  requireRelease(component.entrySource === releaseContract.entrypoints[kind].source, 'PRODUCTION_ENTRY_SOURCE_REQUIRED');
  requireRelease(component.entryOutput === releaseContract.entrypoints[kind].member, 'PRODUCTION_ENTRY_OUTPUT_REQUIRED');
  requireRelease(sources.has(component.entrySource), 'ENTRY_SOURCE_NOT_FROZEN');
  relativeName(component.metafile); relativeName(component.entryOutput);
  requireRelease(files.get(component.metafile)?.role === 'evidence' && files.get(component.entryOutput)?.role === kind, 'GRAPH_ARTIFACT_ROLES_REQUIRED');
  let graph;
  try { graph = JSON.parse(fileBytes.get(component.metafile)); } catch { throw new ReleaseError('INVALID_BUILD_METAFILE'); }
  requireRelease(graph && typeof graph.inputs === 'object' && !Array.isArray(graph.inputs)
    && typeof graph.outputs === 'object' && !Array.isArray(graph.outputs)
    && Object.keys(graph.inputs).length > 0 && Object.keys(graph.outputs).length > 0, 'ACTUAL_METAFILE_REQUIRED');
  const inputs = new Set();let nativeInputCount=0,nativeOutputCount=0;
  for (const [key, details] of Object.entries(graph.inputs)) {
    const relative = graphPath(sourceRoot, component.workingDirectory, key); allowedSource(relative);
    const record = sources.get(relative);
    requireRelease(record && details && details.bytes === record.bytes && !inputs.has(relative), 'GRAPH_INPUT_NOT_FROZEN');
    if (relative.startsWith('node_modules/')) {
      const name = dependencyName(relative.slice('node_modules/'.length));
      requireRelease(lock.packages?.[`node_modules/${name}`], 'DEPENDENCY_INPUT_NOT_LOCKED');
    }
    inputs.add(relative);
    requireRelease(Array.isArray(details.imports), 'GRAPH_INPUT_IMPORTS_REQUIRED');
    for (const item of details.imports) {
      requireRelease(item && typeof item.path === 'string' && !excludedGraph.test(item.path), 'NON_PRODUCTION_GRAPH_IMPORT');
      if (!item.external) {
        const imported = graphPath(sourceRoot, component.workingDirectory, item.path);
        allowedSource(imported);
        requireRelease(Object.hasOwn(graph.inputs, item.path) || Object.keys(graph.inputs).some(candidate => graphPath(sourceRoot, component.workingDirectory, candidate) === imported), 'UNRESOLVED_GRAPH_INPUT');
      } else {
        if(kind==='backend' && native35 && native35Contract.boundaries.some(row=>row.external===item.path))nativeInputCount++;
        requireRelease((kind==='frontend' && relative==='node_modules/jszip/dist/jszip.min.js' && item.external===true && item.kind==='import-statement' && item.path==='<runtime>')
        || (inlineDocumentCssSources.has(relative)
        && exactEmbeddedCssSvg(kind, relative, item, sourceBytes.get(relative)))
        || (kind==='backend' && native35 && item.kind==='import-statement'
          && native35Contract.boundaries.some(row=>row.external===item.path && row.importers.includes(relative)))
        || (kind === 'backend' && (nodeBuiltins.has(item.path)
        || Object.hasOwn(packageJson.dependencies ?? {}, dependencyName(item.path)))), 'UNDECLARED_EXTERNAL_DEPENDENCY');
      }
    }
  }
  if(kind==='backend' && native35)requireRelease(nativeInputCount>0,'NATIVE35_BOUNDARY_INPUT_REQUIRED');
  requireRelease(inputs.has(component.entrySource), 'ENTRY_MISSING_FROM_ACTUAL_GRAPH');
  const explicitInputs = indexRecords(component.inputs);
  requireRelease(sameSet([...explicitInputs.keys()], [...inputs]), 'ACTUAL_INPUT_SET_MISMATCH');
  for (const [name, record] of explicitInputs) {
    const original = sources.get(name);
    requireRelease(record.bytes === original.bytes && record.sha256 === original.sha256, 'COMPONENT_SOURCE_HASH_MISMATCH');
  }
  const outputs = new Map(); let entrySeen = false;
  const workingAbsolute = path.resolve(sourceRoot, component.workingDirectory);
  for (const [name, details] of Object.entries(graph.outputs)) {
    const absolute = path.resolve(workingAbsolute, name);
    const relative = path.relative(buildRoot, absolute).split(path.sep).join('/'); relativeName(relative);
    requireRelease(files.get(relative)?.role === kind && !outputs.has(relative) && details && details.bytes === files.get(relative).bytes
      && details.inputs && typeof details.inputs === 'object' && !Array.isArray(details.inputs), 'GRAPH_OUTPUT_NOT_PACKAGED');
    for (const input of Object.keys(details.inputs)) requireRelease(inputs.has(graphPath(sourceRoot, component.workingDirectory, input)), 'UNKNOWN_OUTPUT_INPUT');
    if (reviewedRuntimeMember(relative, kind)) {
      requireRelease(details.entryPoint !== undefined
        && graphPath(sourceRoot, component.workingDirectory, details.entryPoint) === reviewedRuntimeSource(relative, kind)
        && sources.has(reviewedRuntimeSource(relative, kind)),
      'RUNTIME_MEDIA_CHUNK_SOURCE_REQUIRED');
    }
    if (details.entryPoint !== undefined) {
      const entry = graphPath(sourceRoot, component.workingDirectory, details.entryPoint);
      requireRelease(inputs.has(entry), 'UNFROZEN_OUTPUT_ENTRY');
      if (relative === component.entryOutput) { requireRelease(entry === component.entrySource, 'ENTRY_OUTPUT_SOURCE_MISMATCH'); entrySeen = true; }
    }
    requireRelease(Array.isArray(details.imports), 'GRAPH_OUTPUT_IMPORTS_REQUIRED'); outputs.set(relative, details);
  }
  requireRelease(entrySeen, 'PRODUCTION_ENTRY_OUTPUT_REQUIRED');
  for (const [name, details] of outputs) {
    for (const item of details.imports) {
      requireRelease(item && typeof item.path === 'string', 'INVALID_OUTPUT_IMPORT');
      if(item.external && kind==='backend' && native35 && native35Contract.boundaries.some(row=>row.external===item.path))nativeOutputCount++;
      if (item.external) requireRelease((kind === 'frontend'
        && Object.entries(details.inputs).some(([input, contribution]) => Number.isSafeInteger(contribution?.bytesInOutput)
          && contribution.bytesInOutput > 0 && inlineDocumentCssSources.has(graphPath(sourceRoot, component.workingDirectory, input)))
        && exactEmbeddedCssSvg(kind, name, item, fileBytes.get(name)))
        || (kind==='backend' && native35 && name===component.entryOutput && item.kind==='import-statement' && native35Contract.boundaries.some(row=>row.external===item.path))
        || (kind === 'backend' && (nodeBuiltins.has(item.path)
        || Object.hasOwn(packageJson.dependencies ?? {}, dependencyName(item.path)))), 'UNDECLARED_EXTERNAL_DEPENDENCY');
      else {
        const candidates = [path.resolve(workingAbsolute, item.path), path.resolve(buildRoot, path.dirname(name), item.path)]
          .map(value => path.relative(buildRoot, value).split(path.sep).join('/'));
        requireRelease(candidates.some(candidate => outputs.has(candidate)), 'OUTPUT_IMPORT_OUTSIDE_RELEASE');
      }
    }
    if (details.cssBundle) {
      const css = path.relative(buildRoot, path.resolve(workingAbsolute, details.cssBundle)).split(path.sep).join('/');
      requireRelease(outputs.has(css), 'CSS_OUTPUT_OUTSIDE_RELEASE');
    }
  }
  if(kind==='backend' && native35)requireRelease(nativeOutputCount>0,'NATIVE35_BOUNDARY_OUTPUT_REQUIRED');
  // esbuild may put a lazy entry's implementation into a shared static chunk.
  // Require the exact frozen source in this entry's static output closure;
  // an unrelated output or a future dynamic import cannot satisfy the guard.
  for (const [name] of outputs) {
    if (!reviewedRuntimeMember(name, kind)) continue;
    const pending = [name], visited = new Set(); let sourcePresent = false;
    while (pending.length && !sourcePresent) {
      const current = pending.pop();
      if (visited.has(current)) continue;
      visited.add(current);
      const details = outputs.get(current);
      sourcePresent = Object.entries(details.inputs).some(([input, contribution]) => Number.isSafeInteger(contribution?.bytesInOutput)
        && contribution.bytesInOutput > 0
        && graphPath(sourceRoot, component.workingDirectory, input) === reviewedRuntimeSource(name, kind));
      for (const item of details.imports) {
        if (item.external || item.kind !== 'import-statement') continue;
        const target = [path.resolve(workingAbsolute, item.path), path.resolve(buildRoot, path.dirname(current), item.path)]
          .map(value => path.relative(buildRoot, value).split(path.sep).join('/')).find(candidate => outputs.has(candidate));
        if (target !== undefined) pending.push(target);
      }
    }
    requireRelease(sourcePresent, 'RUNTIME_MEDIA_CHUNK_SOURCE_REQUIRED');
  }
  for (const [name, record] of files) {
    if (record.role !== kind || outputs.has(name)) continue;
    // JS/CSS must be emitted by the actual graph. Only explicit exact copies and generated data/HTML may supplement it.
    requireRelease(!/\.(?:[cm]?js|css)$/.test(name), 'EXECUTABLE_OUTPUT_MISSING_FROM_GRAPH');
    if (record.sourcePath) {
      requireRelease(sources.has(record.sourcePath), 'COPY_SOURCE_NOT_FROZEN');
      matches(fileBytes.get(name), sources.get(record.sourcePath));
    } else {
      requireRelease(Array.isArray(record.producerInputs) && record.producerInputs.length > 0
        && record.producerInputs.every(input => sources.has(input) && /\.(?:mjs|js|ts)$/.test(input)), 'GENERATED_OUTPUT_PRODUCER_REQUIRED');
    }
  }
  return { entrySource: component.entrySource, entryOutput: component.entryOutput, metafileSha256: files.get(component.metafile).sha256,
    inputs: [...explicitInputs.values()].sort((a, b) => a.path.localeCompare(b.path)), outputs: [...outputs.keys()].sort() };
}

export function publicOriginMode(configuration, buildId, fixedOriginError = 'INVALID_FIXED_RELEASE_ORIGIN') {
  if (configuration?.http?.originMode === 'same-origin') {
    requireRelease(Object.keys(configuration.http).length === 2 && !Object.hasOwn(configuration.http, 'origin')
      && configuration.http.basePath === '/api' && configuration.assets?.basePath === '/assets/' + buildId + '/',
    'INVALID_SAME_ORIGIN_RELEASE_CONFIGURATION');
    return 'same-origin';
  }
  requireRelease(configuration?.http?.origin === 'https://1n5635n614.goho.co'
    && !Object.hasOwn(configuration.http, 'originMode')
    && ['/api', '/__naijue_candidate/replica-private-01/api'].includes(configuration.http.basePath), fixedOriginError);
  return 'fixed';
}

export async function validateRelease({ sourceManifest, buildManifest, buildRoot }) {
  const sourceRead = await readJson(sourceManifest), buildRead = await readJson(buildManifest);
  const source = sourceRead.value, build = buildRead.value; checkIdentity(source, build);
  const sourceRoot = await canonicalAbsolute(source.sourceRoot, 'directory');
  await canonicalAbsolute(buildRoot, 'directory');
  const sources = indexRecords(source.files), files = indexRecords(build.files);
  requireRelease(sources.has('package.json') && sources.has('package-lock.json'), 'LOCKED_PACKAGE_SOURCES_REQUIRED');
  let native35;
  if(build.native35){native35=await native35Closure(sourceRoot,build.native35.referenceDirectory,build.native35.closure?.sourceProfile);
    requireRelease(JSON.stringify(native35)===JSON.stringify(build.native35.closure),'NATIVE35_SOURCE_SET_CHANGED');}
  const nativePins=new Map((native35?.pins??[]).map(p=>[p.path,p]));
  let total = 0; const sourceBytes = new Map();
  for (const [name, record] of sources) {
    if(nativePins.has(name))native35SourceName(name);else allowedSource(name); const bytes = await boundedFile(sourceRoot, name); matches(bytes, record); sourceBytes.set(name, bytes);
    total += bytes.length; requireRelease(total <= 512 * 1024 * 1024, 'SOURCE_SIZE_LIMIT');
  }
  requireRelease(sources.has(releaseContractSource.path), 'RELEASE_CONTRACT_SOURCE_REQUIRED');
  matches(sourceBytes.get(releaseContractSource.path), releaseContractSource);
  let packageJson, lock;
  try { packageJson = JSON.parse(sourceBytes.get('package.json')); lock = JSON.parse(sourceBytes.get('package-lock.json')); }
  catch { throw new ReleaseError('INVALID_RUNTIME_LOCK'); }
  requireRelease(packageJson.private === true && packageJson.type === 'module' && lock.lockfileVersion >= 3
    && lock.packages?.[''] && sameDependencyVersions(lock.packages[''].dependencies ?? {}, packageJson.dependencies ?? {}), 'PACKAGE_LOCK_IDENTITY_MISMATCH');
  const fileBytes = new Map(), members = new Set(); total = 0;
  for (const [name, record] of files) {
    allowedMember(name, record.role);
    if (record.role === 'evidence') requireRelease(record.member === null, 'EVIDENCE_MUST_NOT_SHIP');
    else {
      allowedMember(record.member, record.role);
      // Preserve emitted relative-import and CSS paths; a manifest cannot rename a graph member after the build.
      requireRelease(record.member === name, 'MEMBER_RELOCATION_FORBIDDEN');
      requireRelease(!members.has(record.member) && record.member !== 'release-manifest.json', 'DUPLICATE_PACKAGE_MEMBER'); members.add(record.member);
    }
    if (record.sourcePath) { if(record.role==='native35')native35SourceName(record.sourcePath);else allowedSource(record.sourcePath); requireRelease(sources.has(record.sourcePath), 'MEMBER_SOURCE_NOT_FROZEN'); }
    const bytes = await boundedFile(buildRoot, name); matches(bytes, record);
    if(record.role==='native35'){const pin=nativePins.get(record.sourcePath);requireRelease(pin && record.member===native35Contract.root+'/'+record.sourcePath
      && pin.sha256===record.sha256 && sources.get(record.sourcePath)?.sha256===pin.sha256
      && record.native35Kind===(/\.(?:py|psql|sql|json)$/.test(record.sourcePath)?'proof-read':'module'),'NATIVE35_EXACT_MEMBER_PROVENANCE_REQUIRED');matches(bytes,sources.get(record.sourcePath));}
    else if (record.role !== 'evidence') scanPublicBytes(bytes, record.member);
    fileBytes.set(name, bytes); total += bytes.length; requireRelease(total <= 256 * 1024 * 1024, 'BUILD_SIZE_LIMIT');
    if (record.role === 'metadata' || record.role === 'migration') {
      requireRelease(record.sourcePath && (record.role !== 'metadata' || record.sourcePath === record.member), 'DIRECT_SOURCE_PROVENANCE_REQUIRED');
      if (record.role === 'migration') requireRelease(runtimeSqlPatches.get(record.sourcePath) === record.member
        || /^adapters\/postgres\/migrations\/[0-9]{4}_[A-Za-z0-9_-]+\.sql$/.test(record.sourcePath)
          && record.member === 'migrations/' + path.posix.basename(record.sourcePath), 'MIGRATION_SOURCE_IDENTITY_MISMATCH');
      matches(bytes, sources.get(record.sourcePath));
    }
  }
  requireRelease(sameSet([...nativePins.keys()],[...files.values()].filter(r=>r.role==='native35').map(r=>r.sourcePath)),'NATIVE35_MEMBER_SET_INCOMPLETE');
  requireRelease(sameSet(await walkFiles(buildRoot), [...files.keys()]), 'UNLISTED_BUILD_MEMBERS');
  requireRelease(members.has('package.json') && members.has('package-lock.json'), 'RUNTIME_PACKAGE_AND_LOCK_REQUIRED');
  const sourceMigrations = [...sources.keys()].filter(name => (name.startsWith('adapters/postgres/migrations/') || runtimeSqlPatches.has(name)));
  requireRelease(sourceMigrations.length > 0 && sameSet(sourceMigrations, [...files.values()].filter(row => row.role === 'migration').map(row => row.sourcePath)), 'MIGRATION_SET_INCOMPLETE');
  const diskMigrations = (await walkFiles(path.join(sourceRoot, 'adapters/postgres/migrations'))).map(name => 'adapters/postgres/migrations/' + name);
  const diskPatches = [];
  for (const name of runtimeSqlPatches.keys()) {
    try { await lstat(path.join(sourceRoot, name)); diskPatches.push(name); }
    catch (error) { if (error.code !== 'ENOENT') throw error; }
  }
  requireRelease(sameSet(sourceMigrations, [...diskMigrations, ...diskPatches]), 'SOURCE_MIGRATION_DIRECTORY_INCOMPLETE');
  // Raw native imports remain within the exact pin set or original locked packages.
  for(const [name] of nativePins){
    if(!/\.(?:ts|mjs)$/.test(name))continue;
    const text=sourceBytes.get(name).toString('utf8');
    for(const match of text.matchAll(/(?:\b(?:import|export)\s+(?:[^;\n]*?\s+from\s*)?|\bimport\s*\()\s*['"]([^'"]+)['"]/g)){
      const target=match[1];
      if(target.startsWith('.')){const resolved=path.posix.normalize(path.posix.join(path.posix.dirname(name),target));
        requireRelease(nativePins.has(resolved),'NATIVE35_IMPORT_OUTSIDE_CLOSURE');}
      else requireRelease(nodeBuiltins.has(target)||Object.hasOwn(packageJson.dependencies??{},dependencyName(target)),'NATIVE35_UNDECLARED_DEPENDENCY');
    }
  }
  const context = { sourceRoot, buildRoot, sources, sourceBytes, files, fileBytes, packageJson, lock, native35 };
  const frontend = await verifyGraph('frontend', build.components?.frontend, context);
  const backend = await verifyGraph('backend', build.components?.backend, context);
  const htmlRecord = [...files.values()].find(row => row.member === 'web/index.html' && row.role === 'frontend');
  requireRelease(htmlRecord, 'PRODUCTION_HTML_REQUIRED');
  const html = fileBytes.get(htmlRecord.path).toString('utf8');
  requireRelease(html.includes('id="naijue-erp-production-configuration"') && !excludedGraph.test(html)
    && !/synthetic|fixturegraph|TEST ONLY/i.test(html), 'PRODUCTION_HTML_IDENTITY_REQUIRED');
  const backendMember = files.get(build.components.backend.entryOutput).member;
  const frontendMember = files.get(build.components.frontend.entryOutput).member;
  const configurationMatch = html.match(/<script\s+id="naijue-erp-production-configuration"\s+type="application\/json">([^]*?)<\/script>/);
  let configuration;
  try { configuration = JSON.parse(configurationMatch?.[1]).configuration; } catch { throw new ReleaseError('PRODUCTION_CONFIGURATION_REQUIRED'); }
  requireRelease(configuration?.kind === 'naijue-erp-production-host'
    && configuration.session?.verifyOnMount === true
    && /^\/assets\/(?:[A-Za-z0-9_-]+\/)*$/.test(configuration.assets?.basePath ?? ''), 'PRODUCTION_CONFIGURATION_REQUIRED');
  const originMode = publicOriginMode(configuration, source.buildId);
  const assetsOrigin = originMode === 'same-origin' ? configuration.assets.basePath : new URL(configuration.assets.basePath, configuration.http.origin).href;
  let frontendScriptSeen = false;
  for (const resource of htmlResources(html)) {
    requireRelease(resource.startsWith(assetsOrigin), 'HTML_RESOURCE_OUTSIDE_RELEASE');
    const member = 'web/' + resource.slice(assetsOrigin.length);
    relativeName(member); requireRelease(members.has(member), 'HTML_RESOURCE_OUTSIDE_RELEASE');
    if (member === frontendMember) frontendScriptSeen = true;
  }
  requireRelease(frontendScriptSeen, 'PRODUCTION_SCRIPT_NOT_REFERENCED');
  return { sourceRoot, files, fileBytes, manifest: { format: 'naijue-release-v1', buildId: source.buildId, sourceCommit: source.sourceCommit,
    sourceManifestSha256: sourceRead.sha256, buildManifestSha256: buildRead.sha256,
    ...(originMode === 'same-origin' ? { originMode, assetBasePath: assetsOrigin } : { publicOrigin: configuration.http.origin }), apiPrefix: '/api',
    ...(native35?{native35}:{}),
    entrypoints: { frontend: 'web/index.html', frontendModule: frontendMember, backend: backendMember }, graphs: { frontend, backend },
    members: [...files.values()].filter(row => row.role !== 'evidence').map(row => ({ path: row.member, bytes: row.bytes, sha256: row.sha256, role: row.role,
      ...(row.sourcePath ? { sourcePath: row.sourcePath } : {}),...(row.role==='native35'?{native35Kind:row.native35Kind}:{}) })).sort((a, b) => a.path.localeCompare(b.path)) } };
}

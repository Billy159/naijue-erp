/** Shared test-only model of the actual ordinary-host source body.
 * Synthetic I/O and private module branding do not authorize production. */
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile, writeFile, mkdir, mkdtemp, rm, rename } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
export const ordinaryHostUrl = new URL('../../tools/unified-import/fresh35-host-session.mjs', import.meta.url).href;
const original = await readFile(new URL(ordinaryHostUrl), 'utf8');
// Public SQL38 receipt copied byte-for-byte from T45 revisions/
// 20261115-r3-batched-real-first-live-01/public-records; no live authority is issued.
const sql38RecordBytes = await readFile(new URL('./fresh35-public-sql38-record.json', import.meta.url));
const sql38Record = JSON.parse(sql38RecordBytes);
const role = 'erp_unified27_runtime_2393dbc6db9581c2';
const postBackupKey = 't45-first-r3-native-service-start-20261114-20';
const postBackupContainer = 't45-fresh35-first-production-20261110-r3-service-20';
const installed38Pins = {
    sourceSetSha256: 'e43584e931791601974440955dfe3464cd0f3d9220141acfe5a9172212841d15',
    catalogSpecSha256: '5ab03ca9c07eae189d326e2816a753fdfc35f4e84e8d5398763983dafa107027'
};
const running38Catalog = {
    format: 'FRESH35_COMPACT_ZERO_CATALOG_SPEC_V2', sourceSetSha256: '1'.repeat(64), catalogSpecSha256: '2'.repeat(64),
    modelSha256: '44b64832ab36289180f17757ea726d8de747da5ef24ef5365d642831e350b998', patchSqlSha256: 'b61b31b6116b3f0891dc4cd1f9182aa438d22ad987e29ac2ec73c04f72f5d0ba'
};
const firstR3 = { database: 'erp_fresh35_20261110_r3', host: '127.0.0.1', port: 56791,
    workspaceDirectory: '/var/lib/naijue-erp/fresh35-production/fresh35-first-production-20261110-r3',
    admin: 'erp35_admin_20261110_r3', owner: 'erp35_owner_20261110_r3',
    controller: 'erp35_controller_20261110_r3', runtime: 'erp35_runtime_20261110_r3' };
const hash = b => createHash('sha256').update(b).digest('hex');
const encodeProof = value => JSON.stringify(value, (_key, member) => member && Object.getPrototypeOf(member) === Object.prototype
    ? Object.fromEntries(Object.keys(member).sort().map(key => [key, member[key]])) : member) + '\n';
export async function model({ synthetic = false, recordParentPrivate = false, formal = false, initial = false, normal = false, initialRoleUntil, proposal = {}, admin154 = false, compactZero = false, pollFixtureWatches = false } = {}) {
    assert(!pollFixtureWatches || synthetic, 'Stat polling is confined to the isolated synthetic test profile');
    const root = await mkdtemp(join(tmpdir(), 'ordinary35-model-'));
    // The running app, installed authority and service proof occupy separate directories on the host.
    const appRoot = join(root, 'app'), serviceDirectory = join(root, 'run');
    const reference = synthetic ? join(appRoot, 'reference-inputs') : join(root, 'references');
    await mkdir(serviceDirectory);
    // macOS coalesces directory events from fixture publication. Let those arrive
    // before admitting the model, so the next native event belongs to the operation under test.
    const finishFixtureWrites = () => process.platform === 'darwin' && !pollFixtureWatches ? new Promise(done => setTimeout(done, 100)) : Promise.resolve();
    const paths = { baselineDirectory: join(reference, 'baseline'), modelPath: join(reference, 'model.json'), functionsPath: join(reference, 'functions.json') };
    const networkWorkspace = join(root, 'network-workspace'), networkPath = join(networkWorkspace, 'bootstrap-network-observation.json');
    if (synthetic) {
        await mkdir(networkWorkspace, { mode: 0o711 });
        await writeFile(networkPath, 'SYNTHETIC MODEL NETWORK OBSERVATION', { mode: 0o444 });
    }
    const recordDirectory = join(root, 'authority');
    await mkdir(recordDirectory, { mode: recordParentPrivate ? 0o711 : 0o755 });
    const recordPath = join(recordDirectory, 'record.json'), hostPath = 'tools/unified-import/fresh35-host-session.mjs', recordModulePath = 'scripts/release/unified-install/fresh35-combined-record-v1.mjs';
    for (const path of [join(appRoot, hostPath), join(appRoot, recordModulePath), paths.modelPath, paths.functionsPath, join(reference, 'INDEX.json'), join(paths.baselineDirectory, 'source.json')]) {
        await mkdir(join(path, '..'), { recursive: true });
        await writeFile(path, 'SYNTHETIC MODEL ONLY');
    }
    const t = { purpose: 'PRODUCTION_NEW_EMPTY_EXACT35', proposal: { database: 'synthetic_model', runtime: 'model_login' }, physical: { systemIdentifier: '123', databaseOid: '42', serverVersionNum: '170011' }, ordinary: { connectHost: 'postgres', connectPort: 5432, serverAddress: '172.20.0.4', serverPort: 5432, runtimeLoginValidUntil: null, referenceDirectory: reference } };
    const now = Date.now(), expiry = now + 300000, serviceFile = join(serviceDirectory, 'service.json'), oldRoot = join(root, 'installed');
    const pgDate = n => new Date(n).toISOString().replace('T', ' ').replace('Z', '+00');
    if (formal) {
        t.proposal = { ...firstR3, ...proposal };
        t.physical.postmasterStart = pgDate(now - 300000);
        if (compactZero)
            Object.assign(t.physical, { systemIdentifier: sql38Record.physical.systemIdentifier, databaseOid: sql38Record.physical.databaseOid });
        t.ordinary = { connectHost: t.proposal.host, connectPort: t.proposal.port, serverAddress: t.proposal.host, serverPort: t.proposal.port,
            runtimeLoginValidUntil: new Date(now - 2000).toISOString(), referenceDirectory: reference };
        await mkdir(oldRoot);
        await writeFile(join(oldRoot, 'source.mjs'), 'SYNTHETIC HISTORICAL SOURCE');
        await mkdir(join(oldRoot, recordModulePath, '..'), { recursive: true });
        await writeFile(join(oldRoot, recordModulePath), 'SYNTHETIC HISTORICAL RECORD MODULE');
    }
    if (synthetic) {
        delete t.purpose;
        t.format = 'FRESH35_COMBINED_TARGET_BINDING_V1';
        t.startsAt = now - 1000;
        t.expiresAt = expiry;
        t.proposal = { database: 'synthetic_fresh35_20261105_r9', runtime: 'fresh35_runtime_20261105_r9', host: '127.0.0.1', port: 57639, workspaceDirectory: networkWorkspace };
        t.physical.postmasterStart = '2026-11-05 03:00:00+00';
        t.ordinary = { connectHost: '127.0.0.1', connectPort: 57639, serverAddress: '127.0.0.1', serverPort: 57639, runtimeLoginValidUntil: null, referenceDirectory: reference };
    }
    if (initial)
        t.ordinary.runtimeLoginValidUntil = initialRoleUntil === undefined ? new Date(now + 120000).toISOString() :
            initialRoleUntil === 'infinity' ? null : initialRoleUntil;
    if (normal)
        t.ordinary.runtimeLoginValidUntil = null;
    const record = { binding: { sourceSetSha256: 'b'.repeat(64), ...(formal ? { targetSha256: hash(JSON.stringify(t)) } : {}) }, synthetic_only: true,
        authorizationSha256: 'a'.repeat(64),
        ...(synthetic ? { format: 'FRESH35_COMBINED_INSTALLATION_RECORD_V1', target: t } : formal ? { format: 'FRESH35_COMBINED_INSTALLATION_RECORD_V2', target: t } : {}) };
    const recordBytes = JSON.stringify(record) + '\n';
    await writeFile(recordPath, recordBytes);
    const pins = { installationRecordSha256: hash(recordBytes), ...record.binding };
    const successorFile = join(recordDirectory, 'successor.json'), compactFile = join(recordDirectory, 'compact-successor.json');
    if (admin154 || compactZero)
        await writeFile(successorFile, 'SYNTHETIC SUCCESSOR ONLY');
    const parentPins = compactZero ? { "sha256": "96d35d3b4c7b356b334849373611068d07bb12b3fcf6c6f47dacce3d570a3e3e", "sourceSetSha256": "d69cae66caf44473cd6c578943852e0f8eb4af38064135d2c0fcebc368aa3afe", "catalogSpecSha256": "811c3cf6df32c6cfabc77071812f7e3abd43a0ea64b9f7b4d982b8ccae791d67" } : { sha256: 'd'.repeat(64), sourceSetSha256: 'e'.repeat(64), catalogSpecSha256: 'f'.repeat(64) };
    const parentSuccessor = { sourceSetSha256: parentPins.sourceSetSha256, catalogSpecSha256: parentPins.catalogSpecSha256,
        modelSha256: compactZero ? sql38Record.predecessor.modelSha256 : '4'.repeat(64), catalogSha256: compactZero ? sql38Record.predecessor.catalogSha256 : '5'.repeat(64) };
    const installed38 = compactZero ? structuredClone(sql38Record) : {
        format: 'FRESH35_COMPACT_ZERO_SUCCESSOR_RECORD_V2', appliedAt: new Date(now - 100000).toISOString(), authorizationSha256: '6'.repeat(64),
        predecessor: { recordSha256: parentPins.sha256, ...parentSuccessor },
        successor: { ...installed38Pins, modelSha256: running38Catalog.modelSha256, patchSqlSha256: running38Catalog.patchSqlSha256, catalogSha256: '7'.repeat(64) },
        physical: { ...t.physical, database: t.proposal.database, postmasterStart: pgDate(now - 110000) },
        transactionReceipt: { actor: t.proposal.owner, backendPid: 12, database: t.proposal.database, nonce: '8'.repeat(48), transactionId: '125' }
    };
    async function putCompactRecord() { const bytes = JSON.stringify(installed38) === JSON.stringify(sql38Record) ? sql38RecordBytes : JSON.stringify(installed38); await writeFile(compactFile, bytes); await finishFixtureWrites(); return hash(bytes); }
    if (compactZero)
        await putCompactRecord();
    const proof = { format: 'FRESH35_CURRENT_PRODUCTION_SERVICE_V1', requestKey: 't45-first-20261110-r3-recovery-restart-20261110-01',
        oldStopRequestKey: 't45-first-20261110-r3-recovery-stop-20261110-01', authorizationSha256: 'a'.repeat(64),
        previousStopReceiptSha256: 'c'.repeat(64), previousStopTerminalSha256: 'd'.repeat(64), checkedAt: now - 300,
        ...pins, dataDirectory: t.proposal.workspaceDirectory + '/data', dataDirectoryIdentity: { device: 8, inode: 22, uid: 61035, gid: 61035, mode: 448 },
        physical: { ...t.physical, postmasterStart: pgDate(now - 500) }, runtimeRole: t.proposal.runtime, runtimeLoginValidUntil: new Date(now + 120000).toISOString(),
        sharedPostgresNamespace: { format: 'OWNED_POSTGRES_SHARED_NAMESPACE_V1', ...pins, creationOperationId: 'first-operation',
            serviceLeaseExpiresAt: now + 180000, container: { id: 'e'.repeat(64), name: 't45-fresh35-first-production-20261110-r3-recovery', imageId: 'sha256:' + 'f'.repeat(64),
                startedAt: new Date(now - 2000).toISOString(), hostPid: 100, startTicks: '200', networkNamespace: { device: 4, inode: 5 },
                frontEndpoint: { id: '1'.repeat(64), aliases: ['naijue-rewrite-fresh35-first-20261110-r3-app'] } } },
        postmaster: { pid: 20, starttime: '301', exe: '/usr/bin/postgres' }, guardian: { pid: 21, starttime: '300', exe: '/usr/bin/python3' } };
    if (initial) {
        proof.format = 'FRESH35_INITIAL_PRODUCTION_SERVICE_V1';
        proof.requestKey = 't45-first-r3-native-facts-installed-20261110-01';
        proof.serviceReceiptSha256 = '9'.repeat(64);
        delete proof.oldStopRequestKey;
        delete proof.previousStopReceiptSha256;
        delete proof.previousStopTerminalSha256;
        proof.physical.postmasterStart = t.physical.postmasterStart;
        proof.runtimeLoginValidUntil = initialRoleUntil === undefined ? t.ordinary.runtimeLoginValidUntil : initialRoleUntil;
        proof.sharedPostgresNamespace.container.name = 't45-fresh35-first-production-20261110-r3';
        proof.sharedPostgresNamespace.container.startedAt = new Date(now - 400000).toISOString();
    }
    if (normal) {
        proof.format = 'FRESH35_CURRENT_PRODUCTION_SERVICE_V2';
        proof.requestKey = 't45-first-r3-native-service-start-20261110-01';
        proof.authorizationSha256 = '8'.repeat(64);
        proof.serviceReceiptSha256 = '9'.repeat(64);
        delete proof.oldStopRequestKey;
        delete proof.previousStopReceiptSha256;
        delete proof.previousStopTerminalSha256;
        proof.runtimeLoginValidUntil = null;
        proof.dataDirectoryIdentity.device = 66304;
        proof.dataDirectoryIdentity.inode = 13502421;
        proof.sharedPostgresNamespace.creationOperationId = proof.requestKey;
        proof.sharedPostgresNamespace.container.name = 't45-fresh35-first-production-20261110-r3-service-01';
    }
    const catalogStub = 'data:text/javascript;base64,' + Buffer.from("export function fresh35CombinedOrdinaryCatalogSql(){return {guardSql:'MODEL_GUARDS',observationSql:'MODEL_OBSERVATION'}};export function validateFresh35CombinedOrdinaryCatalogObservation(raw){if(raw!=='SYNTHETIC_ONLY')throw Error('MODEL_CATALOG_REJECTED')};export async function buildFresh35BatchedCatalogV1(_source,_target,c){return c};export async function buildFresh35BatchedCommandSuccessorCatalogV1(_source,_target,c){return c};export async function buildFresh35HallFinalize165CatalogV1(){return {stage:'165'}};export async function buildFresh35DirectHistory166CatalogV1(){return {stage:'166'}};export const fresh35CombinedSyntheticOrdinaryCatalogSql=fresh35CombinedOrdinaryCatalogSql;export const validateFresh35CombinedSyntheticOrdinaryCatalogObservation=validateFresh35CombinedOrdinaryCatalogObservation").toString('base64');
    const prefix = `import {lstat as nativeLstat,open as nativeOpen,readFile} from 'node:fs/promises';import {watch as nativeWatch,lstatSync,writeFileSync,renameSync,unlinkSync,constants} from 'node:fs';import {EventEmitter} from 'node:events';import {resolve,dirname} from 'node:path';import {createHash} from 'node:crypto';
 import {decodeUtf8,parseStrictJson} from ${JSON.stringify(new URL('../../packages/application/src/unified-import-contract.ts', import.meta.url).href)};
 import {validateFresh35CompactZeroRecord} from ${JSON.stringify(new URL('../../scripts/release/unified-install/fresh35-admin154-record-v1.mjs', import.meta.url).href)};
 ${original.slice(original.indexOf('const r3ImportService18='), original.indexOf('const need='))}
 const moduleRoot=${JSON.stringify(appRoot)},FRESH35_COMBINED_RECORD_PATH=${JSON.stringify(recordPath)},loadedHostSha256='a'.repeat(64),FRESH35_COMBINED_RECORD_MODULE_SHA256='c'.repeat(64),t=${JSON.stringify(t)},record=${JSON.stringify(record)};
 const serviceFile=${JSON.stringify(serviceFile)},oldRoot=${JSON.stringify(oldRoot)};
 const fileStat=(path,s)=>path===serviceFile?Object.create(s,{uid:{value:0n}}):s;
 const lstat=async(path,options)=>fileStat(path,await nativeLstat(path,options));
 async function open(path,flags){const f=await nativeOpen(path,flags);return {stat:async options=>fileStat(path,await f.stat(options)),readFile:()=>f.readFile(),close:()=>f.close()}}
 async function stat(path){need(path==='/proc/self/ns/net','MODEL_OS_PATH');return netns}
 let netns={dev:4n,ino:5n},historicalModel='same-model';export function replaceNamespace(){netns={dev:4n,ino:6n}}
 export function changeHistoricalModel(){historicalModel='different'}
 const exactImportKeys=(o,keys)=>o&&Object.getPrototypeOf(o)===Object.prototype&&Object.keys(o).length===keys.length&&keys.every(k=>Object.hasOwn(o,k));
 const hash=x=>createHash('sha256').update(x).digest('hex'),need=(ok,code)=>{if(!ok)throw Error('FRESH35_HOST_'+code)},ack=(r,tag)=>need(r?.command===tag,'ACK_INVALID');
 let clock=${now};const Date=class extends globalThis.Date{static now(){return clock}};export function expire(){clock=${expiry + 1}};export function setTime(value){clock=value};function bindFresh35CombinedTarget(){return {}};
 const snapshots=new WeakMap(),watchers=new Set(),watchedPaths=[];let swap;
 export function setSwap(value){swap=value}export function activeWatchers(){return watchers.size}export function firstWatcher(){return watchers.values().next().value}export function modelWatchedPaths(){return [...watchedPaths]}
 // Capacity SQL tests may use real fixture stat polling on a host without working directory fs.watch.
 // The native OS watcher remains the default for lifecycle tests. No production guard is replaced.
 function watchFixtureStat(path,callback){
  const snapshot=()=>identity(lstatSync(path,{bigint:true})),initial=snapshot(),watcher=new EventEmitter();
  let closed=false;
  const timer=setInterval(()=>{
   let current;
   try{current=snapshot()}catch(error){
    if(error?.code==='ENOENT')callback('rename');else watcher.emit('error',error);
    return;
   }
   if(current!==initial)callback('change');
  },20);
  watcher.unref=()=>{timer.unref();return watcher};
  watcher.close=()=>{if(closed)return;closed=true;clearInterval(timer);watcher.emit('close')};
  return watcher;
 }
 // Finite Linux permission projection only: actualroot0711/ordinary61035 lacks directory read.
 function watch(path,callback){watchedPaths.push(path);if(${recordParentPrivate}&&path===dirname(FRESH35_COMBINED_RECORD_PATH))throw Object.assign(Error('MODEL_PRIVATE_RECORD_PARENT_READ_DENIED'),{code:'EACCES'});const w=${pollFixtureWatches}?watchFixtureStat(path,callback):nativeWatch(path,callback);watchers.add(w);const close=w.close.bind(w);w.close=()=>{watchers.delete(w);return close()};return w}
 const identity=s=>[s.dev,s.ino,s.uid,s.mode,s.nlink,s.size,s.mtimeNs,s.ctimeNs].map(String).join(':');
 const importFileIdentity=identity;
 function changeRecord(stage){if(swap!==stage)return;if(stage.endsWith('delete'))unlinkSync(FRESH35_COMBINED_RECORD_PATH);else if(stage.endsWith('replace')){writeFileSync(FRESH35_COMBINED_RECORD_PATH+'.new','CHANGED GENERATION');renameSync(FRESH35_COMBINED_RECORD_PATH+'.new',FRESH35_COMBINED_RECORD_PATH)}else writeFileSync(FRESH35_COMBINED_RECORD_PATH,'CHANGED SAME INODE')}
 export function modelRelease(){changeRecord('release-replace');if(swap==='release-error')throw Error('MODEL_RELEASE_ERROR')}
 async function assertTrustedRootPath(){}async function assertTrustedRootTree(){}async function loadFresh35CombinedRecordEnvelope(){const before=await lstat(FRESH35_COMBINED_RECORD_PATH,{bigint:true}),bytes=await readFile(FRESH35_COMBINED_RECORD_PATH);snapshots.set(record,{identity:identity(before),sha256:hash(bytes)});return record}
 function describeFresh35ProtectedRecordSnapshot(e){return snapshots.get(e)}
 async function assertFresh35ProtectedRecordSnapshotCurrent(e,bytes=false){const s=snapshots.get(e);need(s&&identity(await lstat(FRESH35_COMBINED_RECORD_PATH,{bigint:true}))===s.identity,'PROTECTED_RECORD_GENERATION_CHANGED');if(bytes)need(hash(await readFile(FRESH35_COMBINED_RECORD_PATH))===s.sha256,'PROTECTED_RECORD_BYTES_CHANGED')}
 async function reconstructFresh35InstalledProductionTargetV2(){return {}}function describeFresh35CombinedTarget(){return t}
 async function resolveFresh35ReferenceInputPaths(){return ${JSON.stringify(paths)}}async function loadFresh35CombinedSource(){modelLoads.base++;return {}}function describeFresh35CombinedSource(){return {currentSourcePins:[{path:${JSON.stringify(hostPath)},sha256:loadedHostSha256},{path:${JSON.stringify(recordModulePath)},sha256:FRESH35_COMBINED_RECORD_MODULE_SHA256}]}}
 async function buildFresh35CombinedCatalog(){return {}}async function buildFresh35Settlement24CurrentWireCatalogV1(){return {stage:'161'}}
 function describeFresh35CombinedCatalog(c){return c?.stage?{format:c.stage==='166'?'FRESH35_DIRECT_HISTORY_166_CATALOG_SPEC_V1':'SYNTHETIC_STAGE_'+c.stage,routineCount:Number(c.stage),modelSha256:c.stage==='161'?'ada8f33433c6a4188173e98ea155f840fbd23d4643921b54d89ed777a7b027a9':c.stage==='165'?'b9b67be2a68dcd35d445b7fe45838fdaade66cf877d3fdc5940eee880508c3d8':'9'.repeat(64),sourceSetSha256:'1'.repeat(64),catalogSpecSha256:'2'.repeat(64)}:c?.compactZero?${JSON.stringify(running38Catalog)}:c?.admin154?{format:'FRESH35_A53_ADMIN154_CATALOG_SPEC_V1',predecessorModelSha256:'same-model',modelSha256:'new-model',sourceSetSha256:'e'.repeat(64),catalogSpecSha256:'f'.repeat(64)}:{modelSha256:'same-model'}}
 const modelLoads={base:0,successor:0};export function sourceLoads(){return {...modelLoads}}
 async function loadFresh35Admin154Source(){modelLoads.successor++;return {}}async function buildFresh35Admin154Catalog(){return {admin154:true}}
 async function loadFresh35CompactZeroSource(){modelLoads.successor++;return {}}
 async function buildFresh35CompactZeroCatalog(){return {compactZero:true}}
 function fresh35CompactZeroParentCatalog(c){need(c.compactZero,'MODEL_COMPACT_CATALOG_REQUIRED');return {admin154:true}}
 const ADMIN154_RECORD_PATH=${JSON.stringify(successorFile)},successors=new WeakMap();let successorMissing=false,successorExpected;export function omitSuccessor(){successorMissing=true}export function expectedSuccessor(){return successorExpected}
 const COMPACT_ZERO_RECORD_PATH=${JSON.stringify(compactFile)};
 async function modelSuccessor(path,value,sha256){const token={};successors.set(token,{path,value,sha256,identity:identity(await lstat(path,{bigint:true}))});return token}
 async function loadFresh35Admin154Record(expected,sha){need(!successorMissing&&sha===${JSON.stringify(parentPins.sha256)},'MODEL_SUCCESSOR_REQUIRED');successorExpected=expected;return modelSuccessor(ADMIN154_RECORD_PATH,{successor:${JSON.stringify(parentSuccessor)}},sha)}
 async function loadFresh35CompactZeroRecord(expected,sha){const bytes=await readFile(COMPACT_ZERO_RECORD_PATH);need(hash(bytes)===sha,'MODEL_COMPACT_RECORD_SHA_DIFFERS');return modelSuccessor(COMPACT_ZERO_RECORD_PATH,validateFresh35CompactZeroRecord(JSON.parse(bytes),expected),sha)}
 function describeFresh35Admin154Record(token){return successors.get(token)}
 async function assertFresh35Admin154RecordCurrent(token){const r=successors.get(token);need(r.identity===identity(await lstat(r.path,{bigint:true})),'MODEL_SUCCESSOR_CHANGED')}

 async function compileFresh35CombinedProgram(){return {}}function validateFresh35CombinedRecord(){if(${formal})throw Error('MODEL_CURRENT_PROGRAM_CANNOT_VALIDATE_OLD_RECORD');for(const stage of ['validate-replace','validate-overwrite','validate-delete'])changeRecord(stage);return record}async function assertFresh35CombinedSourcesCurrent(){changeRecord('after-watch-replace')}async function assertFresh35CombinedCatalogCurrent(){}
 async function modelInstalledModule(name){return{
  'fresh35-combined-source-v1.mjs':{resolveFresh35ReferenceInputPaths,async loadFresh35CombinedSource(root){need(root===oldRoot,'MODEL_HISTORICAL_ROOT');return {}},describeFresh35CombinedSource:()=>({sourceSetSha256:record.binding.sourceSetSha256,currentSourcePins:[{path:'source.mjs'},{path:'scripts/release/unified-install/fresh35-combined-record-v1.mjs',sha256:'d'.repeat(64)}]}),assertFresh35CombinedSourcesCurrent},
  'fresh35-combined-target-v1.mjs':{reconstructFresh35InstalledProductionTargetV2},
  'fresh35-combined-catalog-v1.mjs':{buildFresh35CombinedCatalog,describeFresh35CombinedCatalog:()=>({modelSha256:historicalModel}),assertFresh35CombinedCatalogCurrent},
  'fresh35-combined-lifecycle-v1.mjs':{compileFresh35CombinedProgram},
  'fresh35-combined-record-v1.mjs':{loadFresh35CombinedRecordEnvelope,describeFresh35ProtectedRecordSnapshot,validateFresh35CombinedRecord:()=>record,assertFresh35ProtectedRecordSnapshotCurrent,FRESH35_COMBINED_RECORD_MODULE_SHA256:'d'.repeat(64)}
 }[name]}
 `;
    // Keep the current catalog builders in the real host body. Only their
    // catalog I/O is synthetic, like the ordinary observation above.
    const tail = original.slice(original.indexOf('const ordinaryAdmissions='))
        .replace('function ordinaryPgMicroseconds(', 'export function ordinaryPgMicroseconds(')
        .replaceAll("'../../scripts/release/unified-install/fresh35-combined-catalog-v1.mjs'", JSON.stringify(catalogStub))
        .replace("const ordinaryInstalledSourceRoot='/opt/naijue-erp/fresh35-combined-v1';", 'const ordinaryInstalledSourceRoot=oldRoot;')
        .replace("const currentProductionServicePath='/run/naijue-rewrite/current-production-service.json';", 'const currentProductionServicePath=serviceFile;')
        .replace(/const installedModule=.*?;/, 'const installedModule=modelInstalledModule;');
    const probe = '\nexport async function checkCurrentService(input,maintenance){const envelope=await loadFresh35CombinedRecordEnvelope();return loadOrdinaryCurrentService(input,t,envelope,describeFresh35ProtectedRecordSnapshot(envelope),maintenance)}';
    const moduleURL = 'data:text/javascript;base64,' + Buffer.from(prefix + original.slice(original.indexOf('function admin154ExpectedRecord('), original.indexOf('export async function describeFresh35ProductionImportBinding(')) + tail + probe).toString('base64');
    const api = await import(moduleURL);
    const row = { systemIdentifier: '123', databaseOid: '42', database: 'synthetic_model', currentUser: 'model_login', sessionUser: 'model_login', serverAddress: '172.20.0.4', serverPort: 5432, postmasterStart: 'NEW_ACTUAL_START_NOT_INSTALL_TIME', backendPid: 42, serverVersionNum: '170011', rowSecurity: 'on', replicationRole: 'origin', recovery: false, ordinaryAttributes: true, lifetimeMatches: true, memberships: [[role, false, false, true]] };
    if (synthetic)
        Object.assign(row, { database: t.proposal.database, currentUser: t.proposal.runtime, sessionUser: t.proposal.runtime, serverAddress: t.proposal.host, serverPort: t.proposal.port, postmasterStart: t.physical.postmasterStart, observedLoginValidUntil: new Date(expiry - 1000).toISOString() });
    if (formal)
        Object.assign(row, { systemIdentifier: t.physical.systemIdentifier, databaseOid: t.physical.databaseOid, database: t.proposal.database, currentUser: t.proposal.runtime, sessionUser: t.proposal.runtime,
            serverAddress: t.proposal.host, serverPort: t.proposal.port, postmasterStart: proof.physical.postmasterStart });
    const calls = [], clients = [], identityParams = [];
    let failure, actualLifetime = proof.runtimeLoginValidUntil;
    function client() { let status = 'I', switched = false, released = false; const c = { getTransactionStatus: () => status, release(error) { released = error === true; api.modelRelease(); }, get released() { return released; }, async query(sql, values) { calls.push(sql); if (sql.includes('pg_control_system')) {
            assert.equal(switched, false, 'direct LOGIN permission must precede SET ROLE');
            if (failure === 'identity')
                throw Error('MODEL_IDENTITY_ERROR');
            identityParams.push(values[0]);
            return { command: 'SELECT', rows: [{ ...structuredClone(row), ...(formal ? { lifetimeMatches: values[0] === actualLifetime } : {}) }] };
        } if (sql.startsWith('BEGIN')) {
            status = 'T';
            return { command: 'BEGIN' };
        } if (sql === 'ROLLBACK') {
            status = 'I';
            switched = false;
            return { command: 'ROLLBACK' };
        } if (sql.startsWith('SET LOCAL ROLE')) {
            switched = true;
            return { command: 'SET' };
        } if (sql === 'MODEL_GUARDS') {
            if (failure === 'catalog')
                throw Error('MODEL_CATALOG_ERROR');
            return [{ command: 'DO' }, { command: 'DO' }];
        } if (sql === 'MODEL_OBSERVATION')
            return { command: 'SELECT', rows: [{ catalog_json: 'SYNTHETIC_ONLY' }] }; throw Error('UNEXPECTED_MODEL_QUERY'); } }; clients.push(c); return c; }
    const pool = { async connect() { return client(); } }, connection = synthetic || formal ? { host: t.proposal.host, port: t.proposal.port, database: t.proposal.database, user: t.proposal.runtime } : { host: 'postgres', port: 5432, database: 'synthetic_model', user: 'model_login' };
    async function putProof(bytes = encodeProof(proof)) {
        // The controller publishes the completed proof by rename before the service starts watching it.
        const pending = serviceFile + '.pending';
        await writeFile(pending, bytes);
        await rename(pending, serviceFile);
        await finishFixtureWrites();
        return { sha256: hash(bytes), capacityExpiresAt: now + 90000 };
    }
    await finishFixtureWrites();
    return { api, moduleURL, root, recordPath, networkPath, networkWorkspace, hostPath: join(appRoot, hostPath), pool, connection, row, calls, clients, client, identityParams,
        successorFile, proof, putProof, parentPins, installed38, putCompactRecord, setActualLifetime: v => { actualLifetime = v; }, now, t, serviceFile,
        fail: x => failure = x, dispose: () => rm(root, { recursive: true, force: true }) };
}
export { role, postBackupKey, postBackupContainer, running38Catalog, firstR3, encodeProof };

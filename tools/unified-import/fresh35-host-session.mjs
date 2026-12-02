import {readSyntheticPrefix155Record,validateSyntheticPrefix155Record} from '../../scripts/release/unified-install/synthetic-prefix155-record.mjs';
import {buildFresh35SyntheticPrefix155Catalog} from '../../scripts/release/unified-install/fresh35-combined-catalog-v1.mjs';
/** Fixed Fresh35 host. A record, a parsed catalog, or a supplied client alone
 * cannot mint execution authority. Only the owned physical session can do so. */
import {readFile,open,lstat,stat} from 'node:fs/promises';
import {constants} from 'node:fs';
import {createHash} from 'node:crypto';
import {canonicalRequestValue} from '../../packages/application/src/canonical-request-value.ts';
import {requestHash} from '../../packages/application/src/request-hash.ts';
import {validateStandardImportRequest} from '../../packages/application/src/unified-import-execution.ts';
import {isNodeScryptPasswordHash} from '../../packages/authentication/src/passwords.ts';
import {assertPublicValuesExcludePrivateInputs} from './execution-client.ts';
import {buildAdminProvisionRequest,buildProvisionedAdminStreamProgram} from './first-admin-setup.mjs';
import {executeWholePackage} from './whole-package-client.ts';
import {createWholePackageSqlKernel} from './whole-package-sql-kernel.ts';
import {streamTypedHash,typedHashArray} from './stream-typed-hash.mjs';
import {watch} from 'node:fs';
import {assertTrustedRootPath,assertTrustedRootTree} from '../../scripts/release/unified-install/trusted-install-path.mjs';
import {resolve,dirname} from 'node:path';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {describeFresh35CatalogSpec} from '../../scripts/release/unified-install/fresh35-catalog-contract.mjs';
import {loadFresh35CombinedRecordEnvelope,validateFresh35CombinedRecord,describeFresh35ProtectedRecordSnapshot,assertFresh35ProtectedRecordSnapshotCurrent,FRESH35_COMBINED_RECORD_PATH,FRESH35_COMBINED_RECORD_MODULE_SHA256} from '../../scripts/release/unified-install/fresh35-combined-record-v1.mjs';
import {resolveFresh35ReferenceInputPaths,loadFresh35CombinedSource,loadFresh35Admin154Source,loadFresh35CompactZeroSource,describeFresh35CombinedSource,assertFresh35CombinedSourcesCurrent,combinedSha256 as hash} from '../../scripts/release/unified-install/fresh35-combined-source-v1.mjs';
import {bindFresh35CombinedTarget,describeFresh35CombinedTarget,reconstructFresh35InstalledProductionTargetV2} from '../../scripts/release/unified-install/fresh35-combined-target-v1.mjs';
import {buildFresh35CombinedCatalog,buildFresh35Admin154Catalog,buildFresh35CompactZeroCatalog,fresh35CompactZeroParentCatalog,describeFresh35CombinedCatalog,fresh35Admin154ControllerCatalogSql,assertFresh35CombinedCatalogCurrent,buildFresh35BatchedCatalogV1,buildFresh35BatchedCommandSuccessorCatalogV1,buildFresh35Settlement24CurrentWireCatalogV1} from '../../scripts/release/unified-install/fresh35-combined-catalog-v1.mjs';
import {ADMIN154_RECORD_PATH,COMPACT_ZERO_RECORD_PATH,loadFresh35CompactZeroRecord,loadFresh35CompactZeroAuthorization,loadFresh35Admin154Record,describeFresh35Admin154Record,assertFresh35Admin154RecordCurrent,loadFresh35Admin154Authorization,assertFresh35Admin154AuthorizationCurrent} from '../../scripts/release/unified-install/fresh35-admin154-record-v1.mjs';
import {compileFresh35CombinedProgram} from '../../scripts/release/unified-install/fresh35-combined-lifecycle-v1.mjs';
import {decodeUtf8,parseStrictJson,HISTORICAL_SALES_HALL_SOURCE_SCHEMA_DECLARATIONS_SHA256,isHistoricalSalesHallSourceProfile} from '../../packages/application/src/unified-import-contract.ts';
import {sameActiveWholeHostSession} from './whole-host-session.mjs';
import {buildFresh35SyntheticSql39Catalog} from '../../scripts/release/unified-install/fresh35-combined-catalog-v1.mjs';
import {readSyntheticSql39Record,validateSyntheticSql39Record} from '../../scripts/release/unified-install/synthetic-sql39-record.mjs';
import {FINAL_R3_SOURCE,assertFinalR3InputBinding,buildFinalR3PreparationBinding,buildFinalR3ExecutionBinding,describeCliBatchedContents,assertFinalR3Initializer,verifyFinalR3PersistedProgram,checkFinalR3PreparationQuery} from './batched-stream-cli-state.mjs';
import {loadFresh35BatchedPreparationAuthorization} from '../../scripts/release/unified-install/fresh35-admin154-record-v1.mjs';
const finalPreparedPrograms=new WeakMap();
const loadedHostSha256=hash(await readFile(new URL(import.meta.url)));
const moduleRoot=resolve(fileURLToPath(new URL('../../',import.meta.url)));
const contexts=new WeakMap(),verifications=new WeakMap();
const r3ImportService18=Object.freeze({
 catalogSha256:'7e10755bbc434732a08dd69899a8f668701c504cfc1e26f117c8abc472614c88',
 requestKey:'t45-first-r3-native-service-start-20261114-20',
 containerName:'t45-fresh35-first-production-20261110-r3-service-20',
 previousPostmasterStart:'2026-11-13 18:33:02.751343+00',
 parentRecordSha256:'96d35d3b4c7b356b334849373611068d07bb12b3fcf6c6f47dacce3d570a3e3e',
 recordSha256:'d18f80cec591b3740f7aeceb14f1148bdea4ce867feba4e5ff3465dbdb8d231e',
 sourceSetSha256:'e43584e931791601974440955dfe3464cd0f3d9220141acfe5a9172212841d15',
 catalogSpecSha256:'5ab03ca9c07eae189d326e2816a753fdfc35f4e84e8d5398763983dafa107027'
});
const need=(ok,code)=>{if(!ok)throw Error('FRESH35_HOST_'+code)};
const ack=(r,tag)=>need(Object.getOwnPropertyDescriptor(r??{},'command')?.value===tag,'CATALOG_ACK_INVALID');
export function describeFresh35HostReadiness(spec){
 const source=describeFresh35CatalogSpec(spec);
 return Object.freeze({profile:source.profile,sourceSpecSha256:source.sourceSpecSha256,hostWired:true,fixedInstallationRecordImplemented:true,installationReady:false,targetAdmitted:false,blockers:Object.freeze(['EXACT_PROTECTED_COMBINED_RECORD','CURRENT_SOURCE_AND_RUNTIME_CATALOG','ISOLATED_POSTGRESQL_ACCEPTANCE_NOT_RUN'])});
}
/** No caller-provided record or target descriptor enters this constructor. */
export async function loadFresh35HostContext(sourceRoot,referenceDirectory){
 need(typeof sourceRoot==='string'&&resolve(sourceRoot)===moduleRoot,'RUNNING_SOURCE_ROOT_REQUIRED');
 const envelope=await loadFresh35CombinedRecordEnvelope();
 const paths=await resolveFresh35ReferenceInputPaths(referenceDirectory);
 // A production installation record is not a real-import authorization.
 need(envelope.format!=='FRESH35_COMBINED_INSTALLATION_RECORD_V2','PRODUCTION_IMPORT_SEPARATE_AUTHORIZATION_REQUIRED');
 const {proposal,physical,startsAt,expiresAt}=envelope.target??{};
 const target=bindFresh35CombinedTarget({proposal,physical,startsAt,expiresAt});
 const source=await loadFresh35CombinedSource(sourceRoot,{baselineDirectory:paths.baselineDirectory});
 const pins=describeFresh35CombinedSource(source).currentSourcePins;
 for(const [path,sha256] of [['tools/unified-import/fresh35-host-session.mjs',loadedHostSha256],['scripts/release/unified-install/fresh35-combined-record-v1.mjs',FRESH35_COMBINED_RECORD_MODULE_SHA256]])need(pins.some(p=>p.path===path&&p.sha256===sha256),'LOADED_IMPLEMENTATION_SOURCE_DIFFERS');
 const catalog=await buildFresh35CombinedCatalog(source,target,paths);
 const program=await compileFresh35CombinedProgram({source,target,catalog});
 const record=validateFresh35CombinedRecord(envelope,program);
 const token=Object.freeze({profile:'FRESH35_FIXED_HOST_CONTEXT_V1'});
 contexts.set(token,Object.freeze({source,target,catalog,program,record,recordSha256:hash(JSON.stringify(record))}));
 await assertFresh35HostCurrent(token);return token;
}
// Fixed synthetic record path is derived from the native workspace. No caller
// supplied successor JSON or client can create this context.
export async function loadFresh35SyntheticPrefix155Context(sourceRoot,workspace){
 need(typeof sourceRoot==='string'&&resolve(sourceRoot)===moduleRoot,'RUNNING_SOURCE_ROOT_REQUIRED');
 need(process.platform==='linux'&&process.getuid?.()===61035&&process.geteuid?.()===61035,'SYNTHETIC_ORDINARY_UID_REQUIRED');
 const snapshot=await readSyntheticPrefix155Record(workspace);
 const {proposal,physical,startsAt,expiresAt}=snapshot.value.target??{};
 const target=bindFresh35CombinedTarget({proposal,physical,startsAt,expiresAt});
 need(proposal.workspaceDirectory===workspace,'SYNTHETIC_WORKSPACE_DIFFERS');
 const paths=await resolveFresh35ReferenceInputPaths(resolve(sourceRoot,'reference-inputs'));
 const base=await loadFresh35CombinedSource(sourceRoot,paths);
 const baseCatalog=await buildFresh35CombinedCatalog(base,target,paths);
 const program=await compileFresh35CombinedProgram({source:base,target,catalog:baseCatalog});
 const source=await loadFresh35CompactZeroSource(sourceRoot,paths);
 const catalog=await buildFresh35SyntheticPrefix155Catalog(source,target,paths);
 const record=validateSyntheticPrefix155Record(snapshot.value,target,program,catalog);
 const pins=describeFresh35CombinedSource(source).currentSourcePins;
 need(pins.some(p=>p.path==='tools/unified-import/fresh35-host-session.mjs'&&p.sha256===loadedHostSha256),'LOADED_IMPLEMENTATION_SOURCE_DIFFERS');
 const token=Object.freeze({profile:'FRESH35_FIXED_SYNTHETIC_PREFIX155_HOST_CONTEXT_V1'});
 contexts.set(token,Object.freeze({source,target,catalog,program,record:record.successor,syntheticPrefix155:Object.freeze({
  workspace,identity:snapshot.identity,sha256:snapshot.sha256,baseProgramSha256:record.base.programSha256,
 })}));
 await assertFresh35HostCurrent(token);return token;
}
export async function loadFresh35SyntheticSql39Context(sourceRoot,workspace){
 need(typeof sourceRoot==='string'&&resolve(sourceRoot)===moduleRoot,'RUNNING_SOURCE_ROOT_REQUIRED');
 need(process.platform==='linux'&&process.getuid?.()===61035&&process.geteuid?.()===61035,'SYNTHETIC_ORDINARY_UID_REQUIRED');
 const snapshot=await readSyntheticSql39Record(workspace);
 const {proposal,physical,startsAt,expiresAt}=snapshot.value.target??{};
 const target=bindFresh35CombinedTarget({proposal,physical,startsAt,expiresAt});
 need(proposal.workspaceDirectory===workspace,'SYNTHETIC_WORKSPACE_DIFFERS');
 const paths=await resolveFresh35ReferenceInputPaths(resolve(sourceRoot,'reference-inputs'));
 const base=await loadFresh35CombinedSource(sourceRoot,paths);
 const baseCatalog=await buildFresh35CombinedCatalog(base,target,paths);
 const program=await compileFresh35CombinedProgram({source:base,target,catalog:baseCatalog});
 const source=await loadFresh35CompactZeroSource(sourceRoot,paths);
 const catalog=await buildFresh35SyntheticSql39Catalog(source,target,paths);
 const record=validateSyntheticSql39Record(snapshot.value,target,program,catalog);
 const pins=describeFresh35CombinedSource(source).currentSourcePins;
 need(pins.some(p=>p.path==='tools/unified-import/fresh35-host-session.mjs'&&p.sha256===loadedHostSha256),'LOADED_IMPLEMENTATION_SOURCE_DIFFERS');
 const token=Object.freeze({profile:'FRESH35_FIXED_SYNTHETIC_SQL39_HOST_CONTEXT_V1'});
 contexts.set(token,Object.freeze({source,target,catalog,program,record:record.successor,syntheticSql39:Object.freeze({
  workspace,identity:snapshot.identity,sha256:snapshot.sha256,baseProgramSha256:record.base.programSha256,
 })}));
 await assertFresh35HostCurrent(token);return token;
}
export function fresh35HostContext(token){need(contexts.has(token),'GENUINE_FIXED_CONTEXT_REQUIRED');return contexts.get(token)}
export async function assertFresh35HostCurrent(token){
 const c=fresh35HostContext(token),t=describeFresh35CombinedTarget(c.target);
 if(c.syntheticPrefix155){
  const current=await readSyntheticPrefix155Record(c.syntheticPrefix155.workspace);
  need(current.identity===c.syntheticPrefix155.identity&&current.sha256===c.syntheticPrefix155.sha256,'PREFIX155_SUCCESSOR_CHANGED');
  need(Date.now()>=t.startsAt&&Date.now()<t.expiresAt,'WINDOW_EXPIRED');
  await assertFresh35CombinedCatalogCurrent(c.catalog);return c;
 }
 if(c.syntheticSql39){
  const current=await readSyntheticSql39Record(c.syntheticSql39.workspace);
  need(current.identity===c.syntheticSql39.identity&&current.sha256===c.syntheticSql39.sha256,'SYNTHETIC_SUCCESSOR_CHANGED');
  need(Date.now()>=t.startsAt&&Date.now()<t.expiresAt,'WINDOW_EXPIRED');
  await assertFresh35CombinedCatalogCurrent(c.catalog);return c;
 }
 if(c.admin154){
  if(c.retainedAuthority)await assertFresh35Admin154AuthorizationCurrent(c.retainedAuthority);
  await assertFresh35ProtectedRecordSnapshotCurrent(c.envelope);await c.history.assertCurrent();
  await assertFresh35CombinedSourcesCurrent(c.source);await assertFresh35CombinedCatalogCurrent(c.catalog);
  await assertFresh35Admin154RecordCurrent(c.successor);if(c.compactZero)await assertFresh35Admin154RecordCurrent(c.compactParent);
  need(importFileIdentity(await lstat(currentProductionServicePath,{bigint:true}))===c.currentService.identity&&Date.now()>=c.currentService.checkedAt&&Date.now()<c.currentService.expiresAt,'ADMIN154_CURRENT_SERVICE_CHANGED_OR_EXPIRED');
  return c;
 }
 if(c.productionImport)await assertFresh35ProtectedRecordSnapshotCurrent(c.envelope);
 need(Date.now()>=t.startsAt&&Date.now()<t.expiresAt,'WINDOW_EXPIRED');
 await assertFresh35CombinedSourcesCurrent(c.source);await assertFresh35CombinedCatalogCurrent(c.catalog);
 const current=validateFresh35CombinedRecord(await loadFresh35CombinedRecordEnvelope(),c.program);
 need(hash(JSON.stringify(current))===c.recordSha256,'FIXED_RECORD_CHANGED');
 return c;
}
/** The generic/model wire helper never registers a trusted gate, even if given
 * a real-looking catalog and a callback. It therefore cannot reach this issuer. */
async function inspectFresh35Installed(client,context){
 need(sameActiveWholeHostSession(client,client),'PHYSICAL_SESSION_REQUIRED');
 const c=await assertFresh35HostCurrent(context);
 const module=await import('../../scripts/release/unified-install/fresh35-combined-catalog-v1.mjs');
 need(typeof module.fresh35CombinedRuntimeCatalogSql==='function'&&typeof module.validateFresh35CombinedRuntimeCatalogObservation==='function','RUNTIME_CATALOG_NOT_WIRED');
 const sql=c.admin154?fresh35Admin154ControllerCatalogSql(c.catalog,c.source,c.target,c.currentService.postmasterStart,c.currentService.expiresAt):module.fresh35CombinedRuntimeCatalogSql(c.catalog,c.source,c.target);
 const guards=await client.query(sql.guardSql);
 need(Array.isArray(guards)&&guards.length===2,'CATALOG_GUARD_ACK_INVALID');
 for(const result of guards)ack(result,'DO');
 const result=await client.query(sql.observationSql);ack(result,'SELECT');
 need(result.rows?.length===1&&typeof result.rows[0].catalog_json==='string','CATALOG_PACKET_INVALID');
 const actual=module.validateFresh35CombinedRuntimeCatalogObservation(result.rows[0].catalog_json,c.catalog,c.source,c.target);
 await assertFresh35HostCurrent(context);
 const t=describeFresh35CombinedTarget(c.target);
 return {c,t,actual};
}
export async function verifyFresh35InstalledV1(client,context,sourceProfile=HISTORICAL_SALES_HALL_SOURCE_SCHEMA_DECLARATIONS_SHA256){
 need(isHistoricalSalesHallSourceProfile(sourceProfile),'SOURCE_PROFILE_REQUIRED');
 const {c,t,actual}=await inspectFresh35Installed(client,context);
 const verified=Object.freeze({profile:'FRESH35_COMBINED_INSTALLED_INSTANCE_MATCH',system_identifier:t.physical.systemIdentifier,database_oid:t.physical.databaseOid,database_name:t.proposal.database,catalog_sha256:c.admin154?describeFresh35Admin154Record(c.successor).value.successor.catalogSha256:c.record.catalogSha256,source_profile_sha256:sourceProfile,live_catalog_sha256:actual.catalogSha256,expires_at:c.admin154?c.currentService.expiresAt:t.expiresAt,starts_at:c.admin154?c.currentService.checkedAt:t.startsAt});
 verifications.set(verified,client);return verified;
}
export async function verifyFresh35Admin154SetupInstalled(client,context){
 const {c,t,actual}=await inspectFresh35Installed(client,context);need(c.admin154,'ADMIN154_EXACT_SETUP_REQUIRED');
 return Object.freeze({profile:'FRESH35_A53_ADMIN154_SETUP_INSTALLED_MATCH',system_identifier:t.physical.systemIdentifier,database_oid:t.physical.databaseOid,database_name:t.proposal.database,
  catalog_sha256:describeFresh35Admin154Record(c.successor).value.successor.catalogSha256,live_catalog_sha256:actual.catalogSha256,expires_at:c.currentService.expiresAt});
}
export function consumeFresh35VerificationV1(verified,client){
 need(verified&&verifications.get(verified)===client&&sameActiveWholeHostSession(client,client),'VERIFIED_INSTANCE_REQUIRED');
 verifications.delete(verified);
 need(Date.now()>=verified.starts_at&&Date.now()<verified.expires_at,'WINDOW_EXPIRED');
 return verified;
}
export async function openReviewedFresh35Host(config,sourceRoot,target,work,options={}){
 const {openReviewedFresh35PhysicalHost}=await import('./whole-host-session.mjs');
 return openReviewedFresh35PhysicalHost(config,sourceRoot,target,work,options);
}


// Independent REAL-batch authority. Installation, source registration and an
// ordinary-runtime capability never authorize this fixed production entry.
export const FRESH35_PRODUCTION_IMPORT_AUTHORIZATION_PATH=(process.platform==='darwin'?'/private/etc':'/etc')+'/naijue-erp/fresh35-production-import-v1.json';
const productionImportAuthorities=new WeakMap(),productionImportBindings=new WeakMap(),admin154PreparedPlans=new WeakMap();
const retainedPreparedPrograms=new WeakSet();
const retainedServiceAuthorities=new WeakMap();
// Immutable original09 business evidence, never the old generation's authority.
const originalR3PreparedBusiness=Object.freeze({"baselineBatchId":"8714db21-5469-c311-6df3-8a7875b28e1e","catalogSha256":"7e10755bbc434732a08dd69899a8f668701c504cfc1e26f117c8abc472614c88","cutoffAt":"2026-11-11T10:00:00+08:00","documentBatchId":"18551f4e-b7ac-2368-b3af-06b8af077e56","format":"FRESH35_COMPACT_ZERO_REAL_IMPORT_BINDING_V2","initializerOperationId":"646e1a0d-a37b-a2f3-2242-87bdfa3cf87f","initializerRequestKey":"646e1a0d-a37b-a2f3-2242-87bdfa3cf87f","initializerSha256":"c6daca9c353957b3d74e48d5bdbf379992d02cd6362a06106c1ba93b1abae580","installProgramSha256":"e715d1c4d8bde9e542cdfc0f544ff6efc6986b57bd183eb8b7745f44cb742a1d","installationRecordSha256":"4ed44478765d20c1ccde4f5a2c29441456a0ee7cd6ed1c16ccd2ee3d3b65c39e","manifestSha256":"f4b86de73073da86fe8e49af5a871aaf1d3e856856a0912d835ea0180f1b0deb","planSha256":"8a99c0acb2170dabb1001da3f3daf0b4b6cbce2c99baabc708a6d6694f418fbd","sourceNamespace":"naijue:tplus:20261102","sourceSetSha256":"6c49bd9218e7cb313e7ac7d7cce83a166651e7418dd1c82322dc42589daefa16","stepCount":44682,"stepsSha256":"c6c51b2efc76ed0634243bd7e5342ee17903548194989fde8510aba3cb70e2ee","successorCatalogSpecSha256":"5ab03ca9c07eae189d326e2816a753fdfc35f4e84e8d5398763983dafa107027","successorRecordSha256":"d18f80cec591b3740f7aeceb14f1148bdea4ce867feba4e5ff3465dbdb8d231e","successorSourceSetSha256":"e43584e931791601974440955dfe3464cd0f3d9220141acfe5a9172212841d15","targetSha256":"fe0b2fe570382453f27def1c9d92eac8fc2fb5b37fc51f096a1a8c912bc28168"});
export function assertFresh35RetainedOriginalBusinessBinding(binding){
 need(binding&&Object.entries(originalR3PreparedBusiness).every(([k,v])=>binding[k]===v),'RETAINED_ORIGINAL_BUSINESS_DIFFERS');
}
export function assertFresh35RetainedOriginalInitializer(initialize,encodedScrypt){
 need(initialize?.operation_id===originalR3PreparedBusiness.initializerOperationId
  &&initialize.request_key===originalR3PreparedBusiness.initializerRequestKey
  &&initialize.batch_id===originalR3PreparedBusiness.baselineBatchId
  &&initialize.payload?.document_batch_id===originalR3PreparedBusiness.documentBatchId
  &&initialize.plan_sha256===originalR3PreparedBusiness.planSha256
  &&initialize.package_manifest_sha256===originalR3PreparedBusiness.manifestSha256
  &&initialize.namespace===originalR3PreparedBusiness.sourceNamespace&&initialize.cutoff_at===originalR3PreparedBusiness.cutoffAt
  &&requestHash({initialize,encodedScrypt})===originalR3PreparedBusiness.initializerSha256,'RETAINED_ORIGINAL_INITIALIZER_DIFFERS');
}

/** Bind only the retained original09 route to the existing protected C file.
 * The caller's digest alone is not authority. No new format or token issuer. */
export async function preloadFresh35RetainedCompactZeroService(input){
 need(exactImportKeys(input,['sha256','capacityExpiresAt'])&&typeof input.sha256==='string'&&/^[a-f0-9]{64}$/.test(input.sha256)
  &&Number.isSafeInteger(input.capacityExpiresAt)&&input.capacityExpiresAt>Date.now(),'RETAINED_CURRENT_SERVICE_INPUT_REQUIRED');
 const proof=await readOrdinaryCurrentService(input.sha256);
 need(proof.value.format==='FRESH35_CURRENT_PRODUCTION_SERVICE_V2'&&proof.value.physical,'RETAINED_CURRENT_SERVICE_PROOF_REQUIRED');
 ordinaryPgMicroseconds(proof.value.physical.postmasterStart);
 const binding=Object.freeze({...originalR3PreparedBusiness,currentServiceSha256:input.sha256,postmasterStart:proof.value.physical.postmasterStart});
 const authority=await loadFresh35CompactZeroAuthorization(binding,input.capacityExpiresAt);
 const current=await assertFresh35Admin154AuthorizationCurrent(authority);
 retainedServiceAuthorities.set(authority,Object.freeze({binding,proofIdentity:proof.identity,expiresAt:current.expiresAt}));
 return authority;
}
const importFileIdentity=s=>[s.dev,s.ino,s.uid,s.mode,s.nlink,s.size,s.mtimeNs,s.ctimeNs].map(String).join(':');
const exactImportKeys=(x,keys)=>x&&Object.getPrototypeOf(x)===Object.prototype&&Reflect.ownKeys(x).length===keys.length&&keys.every(k=>{const d=Object.getOwnPropertyDescriptor(x,k);return d?.enumerable&&Object.hasOwn(d,'value')});
export async function loadFresh35ProductionImportContext(sourceRoot,referenceDirectory){
 need(typeof sourceRoot==='string'&&resolve(sourceRoot)===moduleRoot,'RUNNING_SOURCE_ROOT_REQUIRED');
 const envelope=await loadFresh35CombinedRecordEnvelope();
 need(envelope.format==='FRESH35_COMBINED_INSTALLATION_RECORD_V2','PRODUCTION_V2_RECORD_REQUIRED');
 const target=await reconstructFresh35InstalledProductionTargetV2(envelope),t=describeFresh35CombinedTarget(target);
 need(referenceDirectory===t.ordinary.referenceDirectory,'PRODUCTION_REFERENCE_DIRECTORY_DIFFERS');
 // The first REAL import retains the original installation birth and window.
 // Historical production reconstruction alone cannot open a new write window.
 need(Date.now()>=t.startsAt&&Date.now()<t.expiresAt,'WINDOW_EXPIRED');
 await assertTrustedRootPath(process.execPath);await assertTrustedRootPath(moduleRoot);await assertTrustedRootTree(referenceDirectory);
 const paths=await resolveFresh35ReferenceInputPaths(referenceDirectory),source=await loadFresh35CombinedSource(sourceRoot,{baselineDirectory:paths.baselineDirectory});
 const pins=describeFresh35CombinedSource(source).currentSourcePins;
 for(const pin of pins)await assertTrustedRootPath(resolve(sourceRoot,pin.path));
 for(const [path,digest]of [['tools/unified-import/fresh35-host-session.mjs',loadedHostSha256],['scripts/release/unified-install/fresh35-combined-record-v1.mjs',FRESH35_COMBINED_RECORD_MODULE_SHA256]])need(pins.some(p=>p.path===path&&p.sha256===digest),'LOADED_IMPLEMENTATION_SOURCE_DIFFERS');
 const catalog=await buildFresh35CombinedCatalog(source,target,paths),program=await compileFresh35CombinedProgram({source,target,catalog});
 const record=validateFresh35CombinedRecord(envelope,program),snapshot=describeFresh35ProtectedRecordSnapshot(envelope);
 await assertFresh35ProtectedRecordSnapshotCurrent(envelope,true);
 const token=Object.freeze({profile:'FRESH35_PRODUCTION_IMPORT_CONTEXT_V1'});
 contexts.set(token,Object.freeze({productionImport:true,envelope,source,target,catalog,program,record,recordSha256:hash(JSON.stringify(record)),recordFileSha256:snapshot.sha256}));
 await assertFresh35HostCurrent(token);return token;
}
/** Exact a53 successor, independently recorded after the original installation.
 * No old-window revival or caller-supplied installation record is accepted. */
export async function loadFresh35Admin154Context(sourceRoot,referenceDirectory,currentServiceInput,successorSha256,purpose='FIRST_REAL_BUSINESS_IMPORT'){
 need(['ADMIN_PROVISION_ONLY','FIRST_REAL_BUSINESS_IMPORT'].includes(purpose),'ADMIN154_CONTEXT_PURPOSE_REQUIRED');
 need(typeof sourceRoot==='string'&&resolve(sourceRoot)===moduleRoot,'RUNNING_SOURCE_ROOT_REQUIRED');
 const envelope=await loadFresh35CombinedRecordEnvelope(),snapshot=describeFresh35ProtectedRecordSnapshot(envelope);
 const target=await reconstructFresh35InstalledProductionTargetV2(envelope),t=describeFresh35CombinedTarget(target);
 need(referenceDirectory===t.ordinary.referenceDirectory&&currentServiceInput,'ADMIN154_REFERENCE_AND_SERVICE_REQUIRED');
 const currentService=await loadOrdinaryCurrentService(currentServiceInput,t,envelope,snapshot,purpose==='ADMIN_PROVISION_ONLY');
 await assertTrustedRootPath(process.execPath);await assertTrustedRootPath(moduleRoot);await assertTrustedRootTree(referenceDirectory);
 const paths=await resolveFresh35ReferenceInputPaths(referenceDirectory),source=await loadFresh35Admin154Source(sourceRoot,{baselineDirectory:paths.baselineDirectory});
 for(const pin of describeFresh35CombinedSource(source).currentSourcePins)await assertTrustedRootPath(resolve(sourceRoot,pin.path));
 need(describeFresh35CombinedSource(source).currentSourcePins.some(p=>p.path==='tools/unified-import/fresh35-host-session.mjs'&&p.sha256===loadedHostSha256),'LOADED_IMPLEMENTATION_SOURCE_DIFFERS');
 const catalog=await buildFresh35Admin154Catalog(source,target,paths),history=await loadOrdinaryInstalledHistory(snapshot,referenceDirectory,catalog),record=history.record;
 const expected=admin154ExpectedRecord(snapshot,record,t,catalog,currentService);
 const successor=purpose==='ADMIN_PROVISION_ONLY'
  ? await loadFresh35Service12SetupParent(expected,successorSha256)
  : await loadFresh35Admin154Record(expected,successorSha256);
 const token=Object.freeze({profile:'FRESH35_A53_ADMIN154_CONTEXT_V1'});
 contexts.set(token,Object.freeze({admin154:true,productionImport:true,envelope,source,target,catalog,history,record,successor,currentService,currentServiceInputSha256:currentServiceInput.sha256,recordFileSha256:snapshot.sha256}));
 await assertFresh35HostCurrent(token);return token;
}
async function loadFresh35Service12SetupParent(expected,successorSha256){
 // The protected SQL36 record predates this maintenance process. The current
 // source and catalog still supply its required patch/model and all live checks.
 need(successorSha256==='96d35d3b4c7b356b334849373611068d07bb12b3fcf6c6f47dacce3d570a3e3e','ADMIN154_MAINTENANCE_PARENT_SHA_DIFFERS');
 const historical={...expected,successor:{...expected.successor,
  sourceSetSha256:'d69cae66caf44473cd6c578943852e0f8eb4af38064135d2c0fcebc368aa3afe',
  catalogSpecSha256:'811c3cf6df32c6cfabc77071812f7e3abd43a0ea64b9f7b4d982b8ccae791d67'}};
 const parent=await loadFresh35Admin154Record(historical,successorSha256);
 const historyEpoch=describeFresh35Admin154Record(parent).value.physical.postmasterStart;
 need(ordinaryPgMicroseconds(historyEpoch)===ordinaryPgMicroseconds('2026-11-13 03:37:40.014546+00'),
  'ADMIN154_MAINTENANCE_PARENT_EPOCH_DIFFERS');
 return parent;
}
function admin154ExpectedRecord(snapshot,record,t,catalog,currentService){
 const d=describeFresh35CombinedCatalog(catalog);
 return {predecessor:{recordSha256:snapshot.sha256,sourceSetSha256:record.binding.sourceSetSha256,programSha256:record.programSha256,catalogSha256:record.catalogSha256,targetSha256:record.binding.targetSha256},
  successor:{patchSqlSha256:d.patchSqlSha256,sourceSetSha256:d.sourceSetSha256,catalogSpecSha256:d.catalogSpecSha256,modelSha256:d.modelSha256},
  physical:{systemIdentifier:t.physical.systemIdentifier,databaseOid:t.physical.databaseOid,database:t.proposal.database,serverVersionNum:t.physical.serverVersionNum,postmasterStart:currentService.postmasterStart},owner:t.proposal.owner};
}
async function formalCompactZeroLineage(snapshot,record,t,catalog,currentService,parentPins,successorSha256){
 need(exactImportKeys(parentPins,['sha256','sourceSetSha256','catalogSpecSha256'])&&Object.values(parentPins).every(v=>typeof v==='string'&&/^[a-f0-9]{64}$/.test(v)),'COMPACT_ZERO_PARENT_PINS_REQUIRED');
 const parentCatalog=fresh35CompactZeroParentCatalog(catalog),expectedParent=admin154ExpectedRecord(snapshot,record,t,parentCatalog,currentService);
 // Historical source bytes stay bound to the explicitly pinned old receipt;
 // only its unchanged native model is reconstructed from this successor source.
 expectedParent.successor.sourceSetSha256=parentPins.sourceSetSha256;expectedParent.successor.catalogSpecSha256=parentPins.catalogSpecSha256;
 const parent=await loadFresh35Admin154Record(expectedParent,parentPins.sha256),p=describeFresh35Admin154Record(parent),d=describeFresh35CombinedCatalog(catalog);
 // Post-backup ordinary and formal generation consume the service12 SQL38
 // receipt. Its patch and model must still match the running catalog.
 const installed38=currentService.postBackupOrdinary
  ? {sourceSetSha256:'e43584e931791601974440955dfe3464cd0f3d9220141acfe5a9172212841d15',
     catalogSpecSha256:'5ab03ca9c07eae189d326e2816a753fdfc35f4e84e8d5398763983dafa107027'}
  : {sourceSetSha256:d.sourceSetSha256,catalogSpecSha256:d.catalogSpecSha256};
 const successor=await loadFresh35CompactZeroRecord({
  predecessor:{recordSha256:p.sha256,sourceSetSha256:p.value.successor.sourceSetSha256,catalogSpecSha256:p.value.successor.catalogSpecSha256,
   modelSha256:p.value.successor.modelSha256,catalogSha256:p.value.successor.catalogSha256},
  successor:{...installed38,patchSqlSha256:d.patchSqlSha256,modelSha256:d.modelSha256},
  physical:expectedParent.physical,owner:t.proposal.owner
 },successorSha256);
 if(currentService.postBackupOrdinary)need(
  ordinaryPgMicroseconds(describeFresh35Admin154Record(successor).value.physical.postmasterStart)<ordinaryPgMicroseconds(currentService.postmasterStart),
  'POST_BACKUP_ORDINARY_EPOCH_REQUIRED');
 return {parent,successor};
}
async function compactZeroLineage(snapshot,record,t,catalog,currentService,parentPins,successorSha256){
 if(currentService.postBackupOrdinary)return formalCompactZeroLineage(snapshot,record,t,catalog,currentService,parentPins,successorSha256);
 need(exactImportKeys(parentPins,['sha256','sourceSetSha256','catalogSpecSha256'])&&Object.values(parentPins).every(v=>typeof v==='string'&&/^[a-f0-9]{64}$/.test(v)),'COMPACT_ZERO_PARENT_PINS_REQUIRED');
 const parentCatalog=fresh35CompactZeroParentCatalog(catalog),expectedParent=admin154ExpectedRecord(snapshot,record,t,parentCatalog,currentService);
 // Historical source bytes stay bound to the explicitly pinned old receipt;
 // only its unchanged native model is reconstructed from this successor source.
 expectedParent.successor.sourceSetSha256=parentPins.sourceSetSha256;expectedParent.successor.catalogSpecSha256=parentPins.catalogSpecSha256;
 const parent=await loadFresh35Admin154Record(expectedParent,parentPins.sha256),p=describeFresh35Admin154Record(parent),d=describeFresh35CombinedCatalog(catalog);
 const installed=currentService.importService18?r3ImportService18:d;
 const successor=await loadFresh35CompactZeroRecord({predecessor:{recordSha256:p.sha256,sourceSetSha256:p.value.successor.sourceSetSha256,catalogSpecSha256:p.value.successor.catalogSpecSha256,modelSha256:p.value.successor.modelSha256,catalogSha256:p.value.successor.catalogSha256},successor:{patchSqlSha256:d.patchSqlSha256,sourceSetSha256:installed.sourceSetSha256,catalogSpecSha256:installed.catalogSpecSha256,modelSha256:d.modelSha256},physical:expectedParent.physical,owner:t.proposal.owner},successorSha256);
 return {parent,successor};
}
/** Explicit post154 context. Neither an old record nor the old host can select it. */
export async function loadFresh35CompactZeroContext(sourceRoot,referenceDirectory,currentServiceInput,parentPins,successorSha256,retainedAuthority=null){
 need(typeof sourceRoot==='string'&&resolve(sourceRoot)===moduleRoot,'RUNNING_SOURCE_ROOT_REQUIRED');const envelope=await loadFresh35CombinedRecordEnvelope(),snapshot=describeFresh35ProtectedRecordSnapshot(envelope),target=await reconstructFresh35InstalledProductionTargetV2(envelope),t=describeFresh35CombinedTarget(target);
 need(referenceDirectory===t.ordinary.referenceDirectory&&currentServiceInput,'COMPACT_ZERO_REFERENCE_AND_SERVICE_REQUIRED');
 requireService18ImportLineage(parentPins,successorSha256);
 const currentService=await loadOrdinaryCurrentService(currentServiceInput,t,envelope,snapshot,false,true,retainedAuthority);
 await assertTrustedRootPath(process.execPath);await assertTrustedRootPath(moduleRoot);await assertTrustedRootTree(referenceDirectory);const paths=await resolveFresh35ReferenceInputPaths(referenceDirectory),source=await loadFresh35CompactZeroSource(sourceRoot,{baselineDirectory:paths.baselineDirectory});
 const pins=describeFresh35CombinedSource(source).currentSourcePins;for(const pin of pins)await assertTrustedRootPath(resolve(sourceRoot,pin.path));need(pins.some(p=>p.path==='tools/unified-import/fresh35-host-session.mjs'&&p.sha256===loadedHostSha256),'LOADED_IMPLEMENTATION_SOURCE_DIFFERS');
 const catalog=await buildFresh35CompactZeroCatalog(source,target,paths),history=await loadOrdinaryInstalledHistory(snapshot,referenceDirectory,fresh35CompactZeroParentCatalog(catalog)),record=history.record,{parent,successor}=await compactZeroLineage(snapshot,record,t,catalog,currentService,parentPins,successorSha256),token=Object.freeze({profile:'FRESH35_COMPACT_ZERO_CONTEXT_V2'});
 contexts.set(token,Object.freeze({admin154:true,compactZero:true,compactParent:parent,productionImport:true,envelope,source,target,catalog,history,record,successor,currentService,retainedAuthority,currentServiceInputSha256:currentServiceInput.sha256,recordFileSha256:snapshot.sha256}));await assertFresh35HostCurrent(token);return token;
}
export async function describeFresh35ProductionImportBinding(context,prepared){
 const c=fresh35HostContext(context);need(c.productionImport===true,'PRODUCTION_IMPORT_CONTEXT_REQUIRED');
 need(prepared?.packageKind==='REAL'&&isNodeScryptPasswordHash(prepared.encodedScrypt)&&prepared.steps&&typeof prepared.steps[Symbol.asyncIterator]==='function','REAL_PREPARED_PROGRAM_REQUIRED');
 const init=prepared.initialize,id=prepared.identity;validateStandardImportRequest(init);
 if(c.admin154){
  const preparedTarget=admin154PreparedPlans.get(prepared),t=describeFresh35CombinedTarget(c.target);
  const expected={protocol:'STANDARD_IMPORT_SQL_V1',system_identifier:t.physical.systemIdentifier,database_oid:t.physical.databaseOid,database_name:t.proposal.database,catalog_sha256:describeFresh35Admin154Record(c.successor).value.successor.catalogSha256};
  need(preparedTarget&&requestHash(preparedTarget)===requestHash(expected)&&prepared.purpose==='FIRST_REAL_BUSINESS_IMPORT'&&init.payload.mode==='PROVISIONED_ADMIN_EMPTY_BUSINESS','ADMIN154_FIRST_REAL_MODE_REQUIRED');
 }
 need(init.payload.document_batch_id===id?.documentBatchId&&init.batch_id===id?.batchId&&init.package_manifest_sha256===id?.packageSha256&&init.plan_sha256===id?.planSha256&&init.namespace===id?.namespace&&init.cutoff_at===id?.cutoffAt,'REAL_PROGRAM_IDENTITY_DIFFERS');
 const retained=retainedPreparedPrograms.has(prepared);
 let count=0,baselinePublishId,documentPublishId;
 const checked={async *[Symbol.asyncIterator](){
  for await(const incoming of prepared.steps){
   const step=structuredClone(incoming);
   validateStandardImportRequest(step?.request);
   const r=step.request;
   need(exactImportKeys(step,['method','request'])&&['masterChunk','baselineKeys','documentChunk','publish'].includes(step.method)
    &&r.package_manifest_sha256===id.packageSha256&&r.plan_sha256===id.planSha256&&r.namespace===id.namespace
    &&r.cutoff_at===id.cutoffAt&&[id.batchId,id.documentBatchId].includes(r.batch_id),'REAL_STEP_BINDING_DIFFERS');
   if(retained){
    need(!documentPublishId,'RETAINED_ORIGINAL_PUBLISH_REQUIRED');
    if(step.method==='publish'){
     const phase=baselinePublishId?'DOCUMENTS':'BASELINE';
     const batch=baselinePublishId?id.documentBatchId:id.batchId;
     need(r.payload.phase===phase&&r.batch_id===batch&&r.payload.baseline_batch_id===id.batchId
      &&r.request_key===r.operation_id&&r.operation_id!==init.operation_id&&r.operation_id!==baselinePublishId,
      'RETAINED_ORIGINAL_PUBLISH_REQUIRED');
     if(phase==='BASELINE')baselinePublishId=r.operation_id;
     else documentPublishId=r.operation_id;
    }else{
     need(baselinePublishId?step.method==='documentChunk'&&r.batch_id===id.documentBatchId
      :step.method!=='documentChunk'&&r.batch_id===id.batchId,'RETAINED_ORIGINAL_PUBLISH_REQUIRED');
    }
   }
   count++;
   need(Number.isSafeInteger(count),'REAL_STEP_COUNT_INVALID');
   yield step;
  }
 }};
 const stepsSha256=await streamTypedHash(typedHashArray(checked));need(count>0,'REAL_STEPS_REQUIRED');
 if(retained)need(baselinePublishId&&documentPublishId,'RETAINED_ORIGINAL_PUBLISH_REQUIRED');
 await assertFresh35HostCurrent(context);
 const binding=Object.freeze({format:c.compactZero?'FRESH35_COMPACT_ZERO_REAL_IMPORT_BINDING_V2':c.admin154?'FRESH35_A53_ADMIN154_REAL_IMPORT_BINDING_V1':'FRESH35_PRODUCTION_REAL_IMPORT_BINDING_V1',installationRecordSha256:c.recordFileSha256,installProgramSha256:c.record.programSha256,sourceSetSha256:c.record.binding.sourceSetSha256,targetSha256:c.record.binding.targetSha256,catalogSha256:c.admin154?describeFresh35Admin154Record(c.successor).value.successor.catalogSha256:c.record.catalogSha256,manifestSha256:id.packageSha256,planSha256:id.planSha256,initializerSha256:requestHash({initialize:init,encodedScrypt:prepared.encodedScrypt}),stepsSha256,stepCount:count,sourceNamespace:id.namespace,cutoffAt:id.cutoffAt,baselineBatchId:id.batchId,documentBatchId:id.documentBatchId,initializerOperationId:init.operation_id,initializerRequestKey:init.request_key,...(c.admin154?admin154ExecutionEvidence(c):{}),...(c.batchedImport?c.batchedEvidence:{}),...(c.finalSource?{finalSourceInputSha256:requestHash(c.finalSource.inputBinding),...(await describeCliBatchedContents(prepared.batchedPlan,prepared)),...(c.finalSource.mode!=='PREPARE'?{preparedBindingSha256:requestHash(c.finalSource.preparedBinding)}:{})}:{} )});
 if(retained)assertFresh35RetainedOriginalBusinessBinding(binding);
 productionImportBindings.set(binding,{context,prepared});return binding;
}
function admin154ExecutionEvidence(c){
 const successor=describeFresh35Admin154Record(c.successor);
 const installed=c.currentService.importService18?successor.value.successor:describeFresh35CombinedCatalog(c.catalog);
 return {successorRecordSha256:successor.sha256,successorSourceSetSha256:installed.sourceSetSha256,successorCatalogSpecSha256:installed.catalogSpecSha256,currentServiceSha256:c.currentServiceInputSha256,postmasterStart:c.currentService.postmasterStart};
}
export async function describeFresh35Admin154SetupBinding(context,prepared){
 const c=await assertFresh35HostCurrent(context);need(c.admin154&&exactImportKeys(prepared,['purpose','request','encodedScrypt'])&&prepared.purpose==='ADMIN_PROVISION_ONLY'&&isNodeScryptPasswordHash(prepared.encodedScrypt),'ADMIN154_EXACT_SETUP_REQUIRED');
 const r=prepared.request,canonical=buildAdminProvisionRequest({admin:r?.admin,operationId:r?.operation_id,installationRecordSha256:r?.installation_record_sha256,setupReference:r?.setup_reference});
 need(requestHash(canonical)===requestHash(r)&&r.installation_record_sha256===c.recordFileSha256,'ADMIN154_SETUP_IDENTITY_DIFFERS');
 assertPublicValuesExcludePrivateInputs(r,[prepared.encodedScrypt]);
 const binding=Object.freeze({format:'FRESH35_A53_ADMIN154_SETUP_BINDING_V1',installationRecordSha256:c.recordFileSha256,targetSha256:c.record.binding.targetSha256,
  catalogSha256:describeFresh35Admin154Record(c.successor).value.successor.catalogSha256,...admin154ExecutionEvidence(c),
  initializerSha256:requestHash({initialize:r,encodedScrypt:prepared.encodedScrypt}),initializerOperationId:r.operation_id,initializerRequestKey:r.request_key});
 productionImportBindings.set(binding,{context,prepared});return binding;
}
export async function loadFresh35ProductionImportAuthorization(context,binding){
 const c=fresh35HostContext(context);need(c.productionImport===true&&productionImportBindings.get(binding)?.context===context,'GENUINE_PRODUCTION_IMPORT_BINDING_REQUIRED');await assertFresh35HostCurrent(context);
 if(c.admin154){
  const purpose=binding.format==='FRESH35_A53_ADMIN154_SETUP_BINDING_V1'?'ADMIN_PROVISION_ONLY':binding.format==='FRESH35_A53_ADMIN154_REAL_IMPORT_BINDING_V1'?'FIRST_REAL_BUSINESS_IMPORT':null;
  let authority;
  if(c.retainedAuthority){
   const retained=retainedServiceAuthorities.get(c.retainedAuthority);
   need(c.compactZero&&retained&&requestHash(binding)===requestHash(retained.binding),'RETAINED_AUTHORIZATION_BINDING_DIFFERS');
   authority=c.retainedAuthority;
  }else authority=await (c.compactZero?loadFresh35CompactZeroAuthorization(binding,c.currentService.expiresAt):loadFresh35Admin154Authorization(binding,purpose,c.currentService.expiresAt));
  const a=await assertFresh35Admin154AuthorizationCurrent(authority);
  need(!c.retainedAuthority||a.expiresAt<=c.currentService.expiresAt,'RETAINED_AUTHORIZATION_WINDOW_DIFFERS');
  const token=Object.freeze({profile:'FRESH35_A53_ADMIN154_EXECUTION_AUTHORIZATION_V1'});
  productionImportAuthorities.set(token,{context,bindingOriginal:binding,binding:Object.freeze(structuredClone(binding)),...a,admin154Authority:authority});return token;
 }
 let file;try{await assertTrustedRootPath(FRESH35_PRODUCTION_IMPORT_AUTHORIZATION_PATH);
 file=await open(FRESH35_PRODUCTION_IMPORT_AUTHORIZATION_PATH,constants.O_RDONLY|constants.O_NOFOLLOW)}catch{throw Error('FRESH35_HOST_PRODUCTION_BATCH_AUTHORIZATION_REQUIRED')}
 try{
  const before=await file.stat({bigint:true});need(before.isFile()&&before.uid===0n&&before.nlink===1n&&(before.mode&0o022n)===0n&&before.size>0n&&before.size<=65536n,'PRODUCTION_BATCH_PROTECTED_AUTHORIZATION_REQUIRED');
  const bytes=await file.readFile(),after=await file.stat({bigint:true}),pathStat=await lstat(FRESH35_PRODUCTION_IMPORT_AUTHORIZATION_PATH,{bigint:true});
  need(BigInt(bytes.length)===before.size&&importFileIdentity(before)===importFileIdentity(after)&&importFileIdentity(before)===importFileIdentity(pathStat),'PRODUCTION_BATCH_AUTHORIZATION_CHANGED');
  const value=parseStrictJson(bytes.toString('utf8')),t=describeFresh35CombinedTarget(c.target);
  need(exactImportKeys(value,['format','decision','binding','startsAt','expiresAt','independentSafetyReviewSha256','authorizationReference'])&&value.format==='FRESH35_PRODUCTION_REAL_IMPORT_AUTHORIZATION_V1'&&value.decision==='AUTHORIZE_EXACT_REAL_BATCH_IMPORT_AND_READBACK','PRODUCTION_BATCH_AUTHORIZATION_FORMAT_REQUIRED');
  need(exactImportKeys(value.binding,Object.keys(binding))&&requestHash(value.binding)===requestHash(binding),'PRODUCTION_BATCH_AUTHORIZATION_BINDING_DIFFERS');
  need(Number.isSafeInteger(value.startsAt)&&Number.isSafeInteger(value.expiresAt)&&value.startsAt>=t.startsAt&&value.expiresAt<=t.expiresAt&&value.startsAt<value.expiresAt&&Date.now()>=value.startsAt&&Date.now()<value.expiresAt,'PRODUCTION_BATCH_AUTHORIZATION_WINDOW_EXPIRED');
  need(typeof value.independentSafetyReviewSha256==='string'&&/^[a-f0-9]{64}$/.test(value.independentSafetyReviewSha256)&&typeof value.authorizationReference==='string'&&value.authorizationReference.trim().length>0&&value.authorizationReference.length<=512,'PRODUCTION_BATCH_AUTHORIZATION_REFERENCE_REQUIRED');
  const token=Object.freeze({profile:'FRESH35_PRODUCTION_REAL_IMPORT_AUTHORIZATION_V1'});
  productionImportAuthorities.set(token,{context,bindingOriginal:binding,binding:Object.freeze(structuredClone(binding)),startsAt:value.startsAt,expiresAt:value.expiresAt,identity:importFileIdentity(before),sha256:hash(bytes)});return token;
 }finally{await file.close()}
}
async function currentProductionImportAuthority(context,authorization){
 const a=productionImportAuthorities.get(authorization),c=fresh35HostContext(context);
 need(c.productionImport===true&&a?.context===context,'GENUINE_PRODUCTION_BATCH_AUTHORIZATION_REQUIRED');
 if(c.admin154){
  need(a.admin154Authority,'ADMIN154_EXACT_AUTHORIZATION_REQUIRED');await assertFresh35Admin154AuthorizationCurrent(a.admin154Authority);
  await assertFresh35ProtectedRecordSnapshotCurrent(c.envelope);await assertFresh35Admin154RecordCurrent(c.successor);if(c.compactZero)await assertFresh35Admin154RecordCurrent(c.compactParent);
  need(importFileIdentity(await lstat(currentProductionServicePath,{bigint:true}))===c.currentService.identity&&Date.now()<c.currentService.expiresAt,'ADMIN154_CURRENT_SERVICE_CHANGED_OR_EXPIRED');return a;
 }
 need(Date.now()>=a.startsAt&&Date.now()<a.expiresAt,'PRODUCTION_BATCH_AUTHORIZATION_WINDOW_EXPIRED');
 await assertFresh35ProtectedRecordSnapshotCurrent(c.envelope);
 need(importFileIdentity(await lstat(FRESH35_PRODUCTION_IMPORT_AUTHORIZATION_PATH,{bigint:true}))===a.identity,'PRODUCTION_BATCH_AUTHORIZATION_CHANGED');
 need(Date.now()>=a.startsAt&&Date.now()<a.expiresAt,'PRODUCTION_BATCH_AUTHORIZATION_WINDOW_EXPIRED');return a;
}
/** Request checks are added to the original controlled client, not a second
 * writer or SQL interface. Cleanup stays available when the authority expires. */
export function fresh35ProductionImportQueryGuard(context,authorization,prepared){
 const c=fresh35HostContext(context),a=productionImportAuthorities.get(authorization);
 need(c.productionImport===true&&a?.context===context&&productionImportBindings.get(a.bindingOriginal)?.prepared===prepared,'GENUINE_PRODUCTION_BATCH_AUTHORIZATION_REQUIRED');
 if(c.admin154)need(a.binding.format===(c.compactZero?'FRESH35_COMPACT_ZERO_REAL_IMPORT_BINDING_V2':'FRESH35_A53_ADMIN154_REAL_IMPORT_BINDING_V1'),'ADMIN154_FIRST_REAL_MODE_REQUIRED');
 let iterator,streamHash,ordinal=0,initialized=false,finished=false;
 const close=async()=>{try{if(iterator?.return)await iterator.return()}finally{iterator=undefined}};
 const check=async(sql,values)=>{
  if(sql==='ROLLBACK'){await close();return;}
  await currentProductionImportAuthority(context,authorization);
  if(sql.startsWith('BEGIN')){await close();ordinal=0;initialized=false;finished=false;return;}
  if(/^SELECT naijue_erp\.standard_whole_package_(inspect|prepare|verify)_v2\(/.test(sql)){
   need(requestHash({initialize:parseStrictJson(values?.[0]),encodedScrypt:values?.[1]})===a.binding.initializerSha256,'PRODUCTION_INITIALIZER_BINDING_DIFFERS');
   if(sql.includes('_prepare_v2(')){need(!initialized,'PRODUCTION_ORIGINAL_STEP_REQUIRED');initialized=true;streamHash=createHash('sha256').update('[')}return;
  }
  if(sql==='SELECT naijue_erp.standard_whole_package_step_v2($1::uuid,$2::integer,$3::text,$4::jsonb)::text AS result_json'){
   need(initialized&&values?.[0]===a.binding.initializerOperationId&&values?.[1]===ordinal+1,'PRODUCTION_ORIGINAL_STEP_REQUIRED');
   iterator??=prepared.steps[Symbol.asyncIterator]();const next=await iterator.next();
   const step=next.value,phase=step?.method==='masterChunk'?'MASTER':step?.method==='baselineKeys'?'KEYS':step?.method==='documentChunk'?'DOCUMENTS':step?.method==='publish'?'PUBLISH':null;
   need(!next.done&&phase===values[2]&&requestHash(parseStrictJson(values[3]))===requestHash(step.request),'PRODUCTION_ORIGINAL_STEP_REQUIRED');if(ordinal)streamHash.update(',');streamHash.update(canonicalRequestValue(step));ordinal++;return;
  }
  if(sql==='SELECT naijue_erp.standard_whole_package_finish_v2($1::uuid)::text AS result_json'){
   need(initialized&&values?.[0]===a.binding.initializerOperationId&&ordinal===a.binding.stepCount&&iterator&&(await iterator.next()).done,'PRODUCTION_COMPLETE_ORIGINAL_STEPS_REQUIRED');need(streamHash.update(']').digest('hex')===a.binding.stepsSha256,'PRODUCTION_ORIGINAL_STEP_REQUIRED');finished=true;await close();return;
  }
  if(sql==='COMMIT'||sql==='SET CONSTRAINTS ALL IMMEDIATE'){need(!initialized||finished,'PRODUCTION_COMPLETE_ORIGINAL_STEPS_REQUIRED');if(sql==='COMMIT')await close();return;}
  need(sql==='SET LOCAL ROLE erp_unified27_initializer_2393dbc6db9581c2'||sql==='SET LOCAL ROLE erp_unified27_importer_2393dbc6db9581c2','PRODUCTION_SQL_NOT_ALLOWED');
 };
 return Object.freeze({check,close,expiresAt:a.expiresAt,authorizationSha256:a.sha256});
}
export function fresh35Admin154SetupQueryGuard(context,authorization,prepared){
 const c=fresh35HostContext(context),a=productionImportAuthorities.get(authorization);
 need(c.admin154&&a?.context===context&&a.binding.format==='FRESH35_A53_ADMIN154_SETUP_BINDING_V1'&&productionImportBindings.get(a.bindingOriginal)?.prepared===prepared,'ADMIN154_EXACT_SETUP_REQUIRED');
 let begun=false,submitted=false,constraints=false;
 return Object.freeze({expiresAt:a.expiresAt,authorizationSha256:a.sha256,async close(){},async check(sql,values){
  if(sql==='ROLLBACK')return;
  await currentProductionImportAuthority(context,authorization);
  if(sql==='BEGIN ISOLATION LEVEL READ COMMITTED'){need(!begun,'ADMIN154_SETUP_ORDER_INVALID');begun=true;return;}
  need(begun,'ADMIN154_SETUP_ORDER_INVALID');
  if(sql==='SET LOCAL ROLE erp_unified27_initializer_2393dbc6db9581c2'){need(!submitted,'ADMIN154_SETUP_ORDER_INVALID');return;}
  if(sql==='SELECT naijue_erp.standard_admin_provision_only_v1($1::jsonb,$2::text)::text AS result_json'){
   need(!submitted&&requestHash({initialize:parseStrictJson(values?.[0]),encodedScrypt:values?.[1]})===a.binding.initializerSha256,'ADMIN154_SETUP_REQUEST_DIFFERS');submitted=true;return;
  }
  if(sql==='SET CONSTRAINTS ALL IMMEDIATE'){need(submitted,'ADMIN154_SETUP_ORDER_INVALID');constraints=true;return;}
  if(sql==='COMMIT'){need(submitted&&constraints,'ADMIN154_SETUP_ORDER_INVALID');begun=false;return;}
  throw Error('FRESH35_HOST_ADMIN154_SETUP_SQL_NOT_ALLOWED');
 }});
}
export async function openReviewedFresh35Admin154Host(config,sourceRoot,target,prepare,work,options){
 const {openReviewedFresh35Admin154PhysicalHost}=await import('./whole-host-session.mjs');
 return openReviewedFresh35Admin154PhysicalHost(config,sourceRoot,target,prepare,work,options);
}
export async function openReviewedFresh35CompactZeroHost(config,sourceRoot,target,prepare,work,options){
 const {openReviewedFresh35CompactZeroPhysicalHost}=await import('./whole-host-session.mjs');return openReviewedFresh35CompactZeroPhysicalHost(config,sourceRoot,target,prepare,work,options);
}
export async function openReviewedFresh35RetainedCompactZeroHost(config,sourceRoot,target,prepare,work,options){
 const {openReviewedFresh35RetainedCompactZeroPhysicalHost}=await import('./whole-host-session.mjs');
 return openReviewedFresh35RetainedCompactZeroPhysicalHost(config,sourceRoot,target,prepare,work,options);
}

/** Same independent stream cursors used by the existing REAL host: hashing,
 * execution and the SQL query guard never consume each other's iterator. */
export async function prepareFresh35Admin154Import(plan,indexPath,summary,admin,origin,encodedScrypt,options={}){
 need(isNodeScryptPasswordHash(encodedScrypt),'PRIVATE_CREDENTIAL_FORMAT_INVALID');
 const build=()=>buildProvisionedAdminStreamProgram(plan,indexPath,summary,admin,origin,options),program=await build();
 const prepared={...program,purpose:'FIRST_REAL_BUSINESS_IMPORT',packageKind:'REAL',encodedScrypt,
  steps:{async *[Symbol.asyncIterator](){const original=await build();need(requestHash(original.initialize)===requestHash(program.initialize),'ADMIN154_PROGRAM_CHANGED');yield* original.steps;}}};
 admin154PreparedPlans.set(prepared,structuredClone(plan.common.target));return prepared;
}
/** The same live-prepared program, additionally pinned to original09 before
 * describing/loading any mutation authority. The live host still owns admission. */
export async function prepareFresh35Admin154RetainedImport(plan,indexPath,summary,admin,origin,encodedScrypt){
 const prepared=await prepareFresh35Admin154Import(plan,indexPath,summary,admin,origin,encodedScrypt,{coalesce:false});
 assertFresh35RetainedOriginalInitializer(prepared.initialize,encodedScrypt);
 retainedPreparedPrograms.add(prepared);return prepared;
}
export async function runFresh35Admin154Setup(config,sourceRoot,target,request,encodedScrypt,options){
 const prepared={purpose:'ADMIN_PROVISION_ONLY',request:structuredClone(request),encodedScrypt};
 let operationResult;
 try{return await openReviewedFresh35Admin154Host(config,sourceRoot,target,async()=>prepared,
  async client=>operationResult=await executeAdmin154Setup(client,prepared),{...options,purpose:'ADMIN_PROVISION_ONLY'});}
 catch(error){if(operationResult)return {result:operationResult,cleanup:'UNKNOWN'};throw error;}
}
async function executeAdmin154Setup(client,prepared){
 let began=false,commitAttempted=false;
 const ack=(r,command)=>need(r?.command===command,'ADMIN154_SETUP_ACK_INVALID');
 try{
  ack(await client.query('BEGIN ISOLATION LEVEL READ COMMITTED'),'BEGIN');began=true;
  ack(await client.query('SET LOCAL ROLE erp_unified27_initializer_2393dbc6db9581c2'),'SET');
  const raw=await client.query('SELECT naijue_erp.standard_admin_provision_only_v1($1::jsonb,$2::text)::text AS result_json',[JSON.stringify(prepared.request),prepared.encodedScrypt]);ack(raw,'SELECT');
  need(raw.rows?.length===1&&typeof raw.rows[0].result_json==='string','ADMIN154_SETUP_REPLY_INVALID');
  const result=parseStrictJson(raw.rows[0].result_json),r=result.receipt;
  need(exactImportKeys(result,['state','receipt','request_sha256'])&&['PENDING_TRANSACTION','ALREADY_COMMITTED'].includes(result.state)
   &&typeof result.request_sha256==='string'&&/^[0-9a-f]{64}$/.test(result.request_sha256)
   &&exactImportKeys(r,['operationId','kind','targetId','version'])&&r.kind==='STAFF'&&r.operationId===prepared.request.operation_id&&r.targetId===prepared.request.admin.staff_id&&r.version===1,'ADMIN154_SETUP_REPLY_INVALID');
  ack(await client.query('SET CONSTRAINTS ALL IMMEDIATE'),'SET');commitAttempted=true;ack(await client.query('COMMIT'),'COMMIT');
  return {...result,state:result.state==='PENDING_TRANSACTION'?'COMMITTED':'ALREADY_COMMITTED'};
 }catch{
  if(began&&!commitAttempted)try{ack(await client.query('ROLLBACK'),'ROLLBACK');return {state:'ROLLED_BACK',code:'ADMIN154_SETUP_FAILED'};}catch{/* exact outcome remains unknown */}
  await client.discard();return {state:'UNKNOWN',code:'TRANSACTION_OUTCOME_UNKNOWN'};
 }
}
export async function runFresh35Admin154Import(config,sourceRoot,target,prepare,options){
 let prepared;
 return openReviewedFresh35Admin154Host(config,sourceRoot,target,async admission=>prepared=await prepare(admission),
  client=>executeWholePackage(client,prepared.identity,prepared.initialize,prepared.steps,createWholePackageSqlKernel(prepared.encodedScrypt,{explicitZeroApproval:options?.explicitZeroApproval})),
  {...options,purpose:'FIRST_REAL_BUSINESS_IMPORT'});
}
export async function openReviewedFresh35ProductionHost(config,sourceRoot,target,prepare,work,options={}){
 const {openReviewedFresh35ProductionPhysicalHost}=await import('./whole-host-session.mjs');
 return openReviewedFresh35ProductionPhysicalHost(config,sourceRoot,target,prepare,work,options);
}

const ordinaryAdmissions=new WeakMap(),ordinaryPendingPools=new WeakSet(),ordinaryUsedPools=new WeakSet();
const ordinaryInstalledSourceRoot='/opt/naijue-erp/fresh35-combined-v1';
const currentProductionServicePath='/run/naijue-rewrite/current-production-service.json';
const firstR3Workspace='/var/lib/naijue-erp/fresh35-production/fresh35-first-production-20261110-r3';
const ordinaryRole='erp_unified27_runtime_2393dbc6db9581c2';

async function loadOrdinaryInstalledHistory(snapshot,referenceDirectory,currentCatalog){
 const root=ordinaryInstalledSourceRoot;
 need(root!==moduleRoot,'ORDINARY_INDEPENDENT_INSTALLED_SOURCE_REQUIRED');
 await assertTrustedRootTree(root);
 const installedModule=name=>import(pathToFileURL(resolve(root,'scripts/release/unified-install/'+name)).href);
 const [sources,targets,catalogs,programs,records]=await Promise.all([
  'source','target','catalog','lifecycle','record'
 ].map(name=>installedModule('fresh35-combined-'+name+'-v1.mjs')));
 const envelope=await records.loadFresh35CombinedRecordEnvelope();
 need(records.describeFresh35ProtectedRecordSnapshot(envelope).sha256===snapshot.sha256,
  'ORDINARY_INSTALLED_RECORD_GENERATION_DIFFERS');
 const paths=await sources.resolveFresh35ReferenceInputPaths(referenceDirectory);
 const source=await sources.loadFresh35CombinedSource(root,paths);
 const target=await targets.reconstructFresh35InstalledProductionTargetV2(envelope);
 const catalog=await catalogs.buildFresh35CombinedCatalog(source,target,paths);
 const program=await programs.compileFresh35CombinedProgram({source,target,catalog});
 const record=records.validateFresh35CombinedRecord(envelope,program);
 const installed=sources.describeFresh35CombinedSource(source);
 need(installed.currentSourcePins.some(pin=>pin.path==='scripts/release/unified-install/fresh35-combined-record-v1.mjs'
  &&pin.sha256===records.FRESH35_COMBINED_RECORD_MODULE_SHA256),'ORDINARY_INSTALLED_RECORD_SOURCE_DIFFERS');
 const current=describeFresh35CombinedCatalog(currentCatalog);
 const predecessorModel=current.format==='FRESH35_A53_ADMIN154_CATALOG_SPEC_V1'?current.predecessorModelSha256:current.modelSha256;
 need(installed.sourceSetSha256===record.binding.sourceSetSha256
  &&catalogs.describeFresh35CombinedCatalog(catalog).modelSha256===predecessorModel,
  'ORDINARY_INSTALLED_MODEL_DIFFERS');
 return {
  record,watched:installed.currentSourcePins.map(pin=>resolve(root,pin.path)),
  async assertCurrent(){
   await sources.assertFresh35CombinedSourcesCurrent(source);
   await catalogs.assertFresh35CombinedCatalogCurrent(catalog);
   await records.assertFresh35ProtectedRecordSnapshotCurrent(envelope,true);
  },
 };
}

async function readOrdinaryCurrentService(expectedSha256){
 need(typeof expectedSha256==='string'&&/^[a-f0-9]{64}$/.test(expectedSha256),'ORDINARY_CURRENT_SERVICE_SHA_REQUIRED');
 await assertTrustedRootPath(currentProductionServicePath);
 const file=await open(currentProductionServicePath,constants.O_RDONLY|constants.O_NOFOLLOW);
 try{
  const before=await file.stat({bigint:true});
  need(before.isFile()&&before.uid===0n&&before.nlink===1n&&(before.mode&0o022n)===0n
   &&before.size>0n&&before.size<=65536n,'ORDINARY_CURRENT_SERVICE_PROTECTED_FILE_REQUIRED');
  const identity=importFileIdentity(before),bytes=await file.readFile();
  need(BigInt(bytes.length)===before.size&&importFileIdentity(await file.stat({bigint:true}))===identity
   &&importFileIdentity(await lstat(currentProductionServicePath,{bigint:true}))===identity,
   'ORDINARY_CURRENT_SERVICE_CHANGED');
  need(hash(bytes)===expectedSha256,'ORDINARY_CURRENT_SERVICE_SHA_DIFFERS');
  const text=decodeUtf8(bytes),value=parseStrictJson(text);
  const encoded=JSON.stringify(value,(_key,member)=>member&&Object.getPrototypeOf(member)===Object.prototype
   ? Object.fromEntries(Object.keys(member).sort().map(key=>[key,member[key]])) : member)+'\n';
  need(encoded===text,'ORDINARY_CURRENT_SERVICE_ENCODING_DIFFERS');
  return {identity,value};
 }finally{await file.close()}
}

function ordinaryUtcMillis(value,pattern){
 need(typeof value==='string'&&pattern.test(value),'ORDINARY_CURRENT_SERVICE_UTC_REQUIRED');
 const iso=value.replace(' ','T').replace(/\+00$/,'Z'),at=Date.parse(iso);
 need(Number.isSafeInteger(at)&&new Date(at).toISOString().slice(0,19)===iso.slice(0,19),
  'ORDINARY_CURRENT_SERVICE_UTC_REQUIRED');
 return at;
}
function ordinaryPgMicroseconds(value){
 const at=ordinaryUtcMillis(value,/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}(?:\.\d{1,6})?\+00$/);
 const fraction=value.match(/\.(\d{1,6})\+00$/)?.[1]??'';
 return BigInt(Math.floor(at/1000))*1000000n+BigInt(fraction.padEnd(6,'0'));
}
async function loadOrdinaryCurrentService(input,target,record,snapshot,maintenance=false,importService18=false,retainedAuthority=null,formalGeneration){
 if(formalGeneration!==undefined)return loadFormalOrdinaryCurrentService(input,target,record,snapshot,maintenance,importService18,formalGeneration);
 const positive=value=>Number.isSafeInteger(value)&&value>0;
 const decimal=value=>typeof value==='string'&&/^[1-9][0-9]*$/.test(value);
 const digest=value=>typeof value==='string'&&/^[a-f0-9]{64}$/.test(value);
 const jobKey=value=>typeof value==='string'&&/^[A-Za-z0-9][A-Za-z0-9_-]{0,95}$/.test(value);
 const absolute=value=>typeof value==='string'&&value.startsWith('/')&&value!=='/'
  &&resolve(value)===value&&!/[\x00-\x1f\x7f]/.test(value);
 const {proposal,ordinary,physical:installed}=target;
 need(exactImportKeys(input,['sha256','capacityExpiresAt'])&&positive(input.capacityExpiresAt)
  &&target.purpose==='PRODUCTION_NEW_EMPTY_EXACT35'&&proposal.database==='erp_fresh35_20261110_r3'
  &&proposal.workspaceDirectory===firstR3Workspace&&proposal.host==='127.0.0.1'&&proposal.port===56791
  &&proposal.admin==='erp35_admin_20261110_r3'&&proposal.owner==='erp35_owner_20261110_r3'
  &&proposal.controller==='erp35_controller_20261110_r3'&&proposal.runtime==='erp35_runtime_20261110_r3'
  &&ordinary.connectHost===proposal.host&&ordinary.serverAddress===proposal.host
  &&ordinary.connectPort===proposal.port&&ordinary.serverPort===proposal.port,
  'ORDINARY_CURRENT_SERVICE_FIRST_R3_REQUIRED');
 const {sha256,capacityExpiresAt}=input;
 const {identity,value:proof}=await readOrdinaryCurrentService(sha256);
 const retained=retainedAuthority?retainedServiceAuthorities.get(retainedAuthority):null;
 if(retainedAuthority){
  need(importService18&&retained&&retained.binding.currentServiceSha256===sha256&&retained.proofIdentity===identity,'RETAINED_CURRENT_SERVICE_BINDING_DIFFERS');
  await assertFresh35Admin154AuthorizationCurrent(retainedAuthority);
 }

 // First installation binds the original epoch; current service V2 has a new epoch.
 const initial=proof.format==='FRESH35_INITIAL_PRODUCTION_SERVICE_V1';
 const normal=proof.format==='FRESH35_CURRENT_PRODUCTION_SERVICE_V2';
 const service=initial||normal;
 need(exactImportKeys(proof,['format','requestKey','authorizationSha256','checkedAt',
  'installationRecordSha256','targetSha256','sourceSetSha256',
  ...(service?['serviceReceiptSha256']:['oldStopRequestKey','previousStopReceiptSha256','previousStopTerminalSha256']),
  'dataDirectory','dataDirectoryIdentity','physical','sharedPostgresNamespace','postmaster','guardian',
  'runtimeRole','runtimeLoginValidUntil'])&&(service||proof.format==='FRESH35_CURRENT_PRODUCTION_SERVICE_V1'),
  'ORDINARY_CURRENT_SERVICE_FORMAT_REQUIRED');
 // Naming is only a pair check after exact protected C digest/epoch binding.
 const generation=retained&&typeof proof.requestKey==='string'?/^t45-first-r3-native-service-start-[0-9]{8}-([0-9]{2})$/.exec(proof.requestKey):null;
 const normalContainerName=importService18
  ? retained
   ? (generation&&generation[1]!=='00'?'t45-fresh35-first-production-20261110-r3-service-'+generation[1]:null)
   : (proof.requestKey===r3ImportService18.requestKey?r3ImportService18.containerName:null)
  : maintenance
  ? (proof.requestKey==='t45-first-r3-native-service-start-20261113-12'?'t45-fresh35-first-production-20261110-r3-service-12':null)
  : proof.requestKey==='t45-first-r3-native-service-start-20261110-01'
  ? 't45-fresh35-first-production-20261110-r3-service-01'
  : proof.requestKey==='t45-first-r3-native-service-start-20261110-02'
  ? 't45-fresh35-first-production-20261110-r3-service-02'
  : proof.requestKey==='t45-first-r3-native-service-start-20261111-03'
  ? 't45-fresh35-first-production-20261110-r3-service-03'
  : proof.requestKey==='t45-first-r3-native-service-start-20261111-04'
  ? 't45-fresh35-first-production-20261110-r3-service-04'
  : proof.requestKey==='t45-first-r3-native-service-start-20261111-05'
  ? 't45-fresh35-first-production-20261110-r3-service-05':null;
 const provenanceMatches=normal
  ? normalContainerName!==null
    &&digest(proof.serviceReceiptSha256)&&proof.authorizationSha256!==record.authorizationSha256
    &&ordinary.runtimeLoginValidUntil===null&&proof.runtimeLoginValidUntil===null
  : initial
  ? typeof proof.requestKey==='string'&&/^t45-first-r3-native-facts-installed-[0-9]{8}-[0-9]{2}$/.test(proof.requestKey)
    &&digest(proof.serviceReceiptSha256)&&proof.authorizationSha256===record.authorizationSha256
    &&(ordinary.runtimeLoginValidUntil===null||proof.runtimeLoginValidUntil===ordinary.runtimeLoginValidUntil)
  : typeof proof.requestKey==='string'&&/^t45-first-20261110-r3-recovery-restart-[0-9]{8}-[0-9]{2}$/.test(proof.requestKey)
  &&typeof proof.oldStopRequestKey==='string'&&/^t45-first-20261110-r3-recovery-stop-[0-9]{8}-[0-9]{2}$/.test(proof.oldStopRequestKey)
    &&[proof.previousStopReceiptSha256,proof.previousStopTerminalSha256].every(digest);
 need((!(maintenance||importService18)||normal)&&provenanceMatches&&[proof.authorizationSha256,
   proof.installationRecordSha256,proof.targetSha256,proof.sourceSetSha256].every(digest)
  &&proof.installationRecordSha256===snapshot.sha256&&proof.targetSha256===record.binding.targetSha256
  &&proof.sourceSetSha256===record.binding.sourceSetSha256&&proof.runtimeRole===proposal.runtime,
  'ORDINARY_CURRENT_SERVICE_PROVENANCE_DIFFERS');
 const {dataDirectoryIdentity:directory,physical,sharedPostgresNamespace:shared,postmaster,guardian}=proof;
 need(proof.dataDirectory===resolve(proposal.workspaceDirectory,'data')
  &&exactImportKeys(directory,['device','inode','uid','gid','mode'])&&positive(directory.device)&&positive(directory.inode)
  &&(!normal||directory.device===66304&&directory.inode===13502421)
  &&directory.uid===61035&&directory.gid===61035&&directory.mode===0o700,
  'ORDINARY_CURRENT_SERVICE_PGDATA_DIFFERS');
 const processProof=entry=>exactImportKeys(entry,['pid','starttime','exe'])
  &&positive(entry.pid)&&decimal(entry.starttime)&&absolute(entry.exe);
 need(processProof(postmaster)&&processProof(guardian)&&postmaster.pid!==guardian.pid,
  'ORDINARY_CURRENT_SERVICE_PROCESS_REQUIRED');
 need(exactImportKeys(shared,['format','container','creationOperationId','sourceSetSha256','targetSha256',
  'installationRecordSha256','serviceLeaseExpiresAt'])&&shared.format==='OWNED_POSTGRES_SHARED_NAMESPACE_V1'
  &&jobKey(shared.creationOperationId)&&['installationRecordSha256','targetSha256','sourceSetSha256'].every(k=>shared[k]===proof[k]),
  'ORDINARY_CURRENT_SERVICE_NAMESPACE_DIFFERS');
 if(normal)need(shared.creationOperationId===proof.requestKey,'ORDINARY_CURRENT_SERVICE_NAMESPACE_DIFFERS');
 const container=shared.container;
 need(exactImportKeys(container,['id','name','imageId','startedAt','hostPid','startTicks','networkNamespace','frontEndpoint'])
  &&digest(container.id)&&container.name===(normal?normalContainerName:
   initial?'t45-fresh35-first-production-20261110-r3':'t45-fresh35-first-production-20261110-r3-recovery')
  &&typeof container.imageId==='string'&&/^sha256:[a-f0-9]{64}$/.test(container.imageId)
  &&positive(container.hostPid)&&container.hostPid>1&&decimal(container.startTicks)
  &&exactImportKeys(container.networkNamespace,['device','inode'])&&Object.values(container.networkNamespace).every(positive),
  'ORDINARY_CURRENT_SERVICE_CARRIER_REQUIRED');
 const endpoint=container.frontEndpoint;
 need(exactImportKeys(endpoint,['id','aliases'])&&digest(endpoint.id)&&Array.isArray(endpoint.aliases)
  &&endpoint.aliases.includes('naijue-rewrite-fresh35-first-20261110-r3-app')
  &&endpoint.aliases.every(alias=>typeof alias==='string'&&alias.length>0)
  &&new Set(endpoint.aliases).size===endpoint.aliases.length,'ORDINARY_CURRENT_SERVICE_ENDPOINT_REQUIRED');
 const namespace=await stat('/proc/self/ns/net',{bigint:true});
 need(namespace.dev===BigInt(container.networkNamespace.device)&&namespace.ino===BigInt(container.networkNamespace.inode),
  'ORDINARY_CURRENT_SERVICE_NAMESPACE_DIFFERS');
 need(exactImportKeys(physical,['systemIdentifier','databaseOid','serverVersionNum','postmasterStart'])
  &&decimal(physical.systemIdentifier)&&decimal(physical.databaseOid)&&physical.serverVersionNum==='170011'
  &&['systemIdentifier','databaseOid','serverVersionNum'].every(k=>physical[k]===installed[k])
  &&(!retained||physical.postmasterStart===retained.binding.postmasterStart),
  'ORDINARY_CURRENT_SERVICE_PHYSICAL_DIFFERS');
 const pgStamp=/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}(?:\.\d{1,6})?\+00$/;
 const birth=ordinaryUtcMillis(physical.postmasterStart,pgStamp);
 const prior=ordinaryUtcMillis(installed.postmasterStart,pgStamp);
 const carrierBirth=ordinaryUtcMillis(container.startedAt,/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?Z$/);
 const unboundedLogin=service&&(proof.runtimeLoginValidUntil===null||proof.runtimeLoginValidUntil==='infinity');
 const loginUntil=unboundedLogin?Number.POSITIVE_INFINITY:
  ordinaryUtcMillis(proof.runtimeLoginValidUntil,/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,6})?Z$/);
 if(retained)need(retained.expiresAt<=Math.min(shared.serviceLeaseExpiresAt,loginUntil,capacityExpiresAt),'RETAINED_AUTHORIZATION_WINDOW_DIFFERS');
 const expiresAt=Math.min(shared.serviceLeaseExpiresAt,loginUntil,capacityExpiresAt,retained?.expiresAt??Infinity),now=Date.now();
 need(positive(proof.checkedAt)&&positive(shared.serviceLeaseExpiresAt)
  &&(initial?physical.postmasterStart===installed.postmasterStart:
   normal?ordinaryPgMicroseconds(physical.postmasterStart)>ordinaryPgMicroseconds(installed.postmasterStart):prior<birth)
  &&(!maintenance||ordinaryPgMicroseconds(physical.postmasterStart)>ordinaryPgMicroseconds('2026-11-13 03:37:40.014546+00'))
  &&(!importService18||ordinaryPgMicroseconds(physical.postmasterStart)>ordinaryPgMicroseconds(r3ImportService18.previousPostmasterStart))
  &&carrierBirth<=birth&&birth<=proof.checkedAt&&proof.checkedAt<=now&&now<expiresAt,
  'ORDINARY_CURRENT_SERVICE_WINDOW_REQUIRED');
 return {identity,checkedAt:proof.checkedAt,expiresAt,postmasterStart:physical.postmasterStart,importService18,
  runtimeLoginValidUntil:proof.runtimeLoginValidUntil};
}
async function loadFormalOrdinaryCurrentService(input,target,record,snapshot,maintenance=false,compactOrdinary=false,generation){
 const positive=value=>Number.isSafeInteger(value)&&value>0;
 const decimal=value=>typeof value==='string'&&/^[1-9][0-9]*$/.test(value);
 const digest=value=>typeof value==='string'&&/^[a-f0-9]{64}$/.test(value);
 const jobKey=value=>typeof value==='string'&&/^[A-Za-z0-9][A-Za-z0-9_-]{0,95}$/.test(value);
 const absolute=value=>typeof value==='string'&&value.startsWith('/')&&value!=='/'
  &&resolve(value)===value&&!/[\x00-\x1f\x7f]/.test(value);
 const {proposal,ordinary,physical:installed}=target;
 need(exactImportKeys(input,['sha256','capacityExpiresAt'])&&positive(input.capacityExpiresAt)
  &&target.purpose==='PRODUCTION_NEW_EMPTY_EXACT35'&&proposal.database==='erp_fresh35_20261110_r3'
  &&proposal.workspaceDirectory===firstR3Workspace&&proposal.host==='127.0.0.1'&&proposal.port===56791
  &&proposal.admin==='erp35_admin_20261110_r3'&&proposal.owner==='erp35_owner_20261110_r3'
  &&proposal.controller==='erp35_controller_20261110_r3'&&proposal.runtime==='erp35_runtime_20261110_r3'
  &&ordinary.connectHost===proposal.host&&ordinary.serverAddress===proposal.host
  &&ordinary.connectPort===proposal.port&&ordinary.serverPort===proposal.port,
  'ORDINARY_CURRENT_SERVICE_FIRST_R3_REQUIRED');
 const {sha256,capacityExpiresAt}=input;
 const {identity,value:proof}=await readOrdinaryCurrentService(sha256);
 // First installation binds the original epoch; current service V2 has a new epoch.
 const initial=proof.format==='FRESH35_INITIAL_PRODUCTION_SERVICE_V1';
 const normal=proof.format==='FRESH35_CURRENT_PRODUCTION_SERVICE_V2';
 const formal=generation!==undefined;
 const service=initial||normal;
 if(formal)need(compactOrdinary&&!maintenance&&proof.format==='FRESH35_PRODUCTION_GENERATION_V1'
  &&exactImportKeys(proof,['format','requestKey','authorizationSha256','checkedAt','serviceReceiptSha256',
   'previousCleanStopReceiptSha256','installationRecordSha256','targetSha256','sourceSetSha256',
   'admin154RecordSha256','record38Sha256','backupReceiptSha256','restorationReceiptSha256',
   'dataDirectory','dataDirectoryIdentity','physical','sharedPostgresNamespace','postmaster','guardian',
   'owner','runtimeRole','runtimeLoginValidUntil'])
  &&[proof.previousCleanStopReceiptSha256,proof.backupReceiptSha256,proof.restorationReceiptSha256].every(digest)
  &&proof.admin154RecordSha256===generation.admin154RecordSha256&&proof.record38Sha256===generation.record38Sha256
  &&exactImportKeys(proof.owner,['linuxBootId','pid','startTicks'])&&positive(proof.owner.pid)&&decimal(proof.owner.startTicks)
  &&typeof proof.owner.linuxBootId==='string'&&/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(proof.owner.linuxBootId),
  'PRODUCTION_GENERATION_FORMAT_REQUIRED');
 else need(exactImportKeys(proof,['format','requestKey','authorizationSha256','checkedAt',
  'installationRecordSha256','targetSha256','sourceSetSha256',
  ...(service?['serviceReceiptSha256']:['oldStopRequestKey','previousStopReceiptSha256','previousStopTerminalSha256']),
  'dataDirectory','dataDirectoryIdentity','physical','sharedPostgresNamespace','postmaster','guardian',
  'runtimeRole','runtimeLoginValidUntil'])&&(service||proof.format==='FRESH35_CURRENT_PRODUCTION_SERVICE_V1'),
  'ORDINARY_CURRENT_SERVICE_FORMAT_REQUIRED');
 const postBackupOrdinary=formal||(normal&&compactOrdinary&&!maintenance&&proof.requestKey==='t45-first-r3-native-service-start-20261112-09');
 const normalContainerName=maintenance
  ? (proof.requestKey==='t45-first-r3-native-service-start-20261111-08'?'t45-fresh35-first-production-20261110-r3-service-08':null)
  : postBackupOrdinary
  ? 't45-fresh35-first-production-20261110-r3-service-09'
  : proof.requestKey==='t45-first-r3-native-service-start-20261110-01'
  ? 't45-fresh35-first-production-20261110-r3-service-01'
  : proof.requestKey==='t45-first-r3-native-service-start-20261110-02'
  ? 't45-fresh35-first-production-20261110-r3-service-02'
  : proof.requestKey==='t45-first-r3-native-service-start-20261111-03'
  ? 't45-fresh35-first-production-20261110-r3-service-03'
  : proof.requestKey==='t45-first-r3-native-service-start-20261111-04'
  ? 't45-fresh35-first-production-20261110-r3-service-04'
  : proof.requestKey==='t45-first-r3-native-service-start-20261111-05'
  ? 't45-fresh35-first-production-20261110-r3-service-05':null;
 const provenanceMatches=formal||normal
  ? (formal?jobKey(proof.requestKey):normalContainerName!==null)
    &&digest(proof.serviceReceiptSha256)&&proof.authorizationSha256!==record.authorizationSha256
    &&ordinary.runtimeLoginValidUntil===null&&proof.runtimeLoginValidUntil===null
  : initial
  ? typeof proof.requestKey==='string'&&/^t45-first-r3-native-facts-installed-[0-9]{8}-[0-9]{2}$/.test(proof.requestKey)
    &&digest(proof.serviceReceiptSha256)&&proof.authorizationSha256===record.authorizationSha256
    &&(ordinary.runtimeLoginValidUntil===null||proof.runtimeLoginValidUntil===ordinary.runtimeLoginValidUntil)
  : typeof proof.requestKey==='string'&&/^t45-first-20261110-r3-recovery-restart-[0-9]{8}-[0-9]{2}$/.test(proof.requestKey)
  &&typeof proof.oldStopRequestKey==='string'&&/^t45-first-20261110-r3-recovery-stop-[0-9]{8}-[0-9]{2}$/.test(proof.oldStopRequestKey)
    &&[proof.previousStopReceiptSha256,proof.previousStopTerminalSha256].every(digest);
 need((!maintenance||normal)&&provenanceMatches&&[proof.authorizationSha256,
   proof.installationRecordSha256,proof.targetSha256,proof.sourceSetSha256].every(digest)
  &&proof.installationRecordSha256===snapshot.sha256&&proof.targetSha256===record.binding.targetSha256
  &&proof.sourceSetSha256===record.binding.sourceSetSha256&&proof.runtimeRole===proposal.runtime,
  'ORDINARY_CURRENT_SERVICE_PROVENANCE_DIFFERS');
 const {dataDirectoryIdentity:directory,physical,sharedPostgresNamespace:shared,postmaster,guardian}=proof;
 need(proof.dataDirectory===resolve(proposal.workspaceDirectory,'data')
  &&exactImportKeys(directory,['device','inode','uid','gid','mode'])&&positive(directory.device)&&positive(directory.inode)
  &&(!(normal||formal)||directory.device===66304&&directory.inode===13502421)
  &&directory.uid===61035&&directory.gid===61035&&directory.mode===0o700,
  'ORDINARY_CURRENT_SERVICE_PGDATA_DIFFERS');
 const processProof=entry=>exactImportKeys(entry,['pid','starttime','exe'])
  &&positive(entry.pid)&&decimal(entry.starttime)&&absolute(entry.exe);
 need(processProof(postmaster)&&processProof(guardian)&&postmaster.pid!==guardian.pid,
  'ORDINARY_CURRENT_SERVICE_PROCESS_REQUIRED');
 if(formal)need(exactImportKeys(shared,['creationOperationId','container'])&&shared.creationOperationId===proof.requestKey,
  'PRODUCTION_GENERATION_NAMESPACE_DIFFERS');
 else need(exactImportKeys(shared,['format','container','creationOperationId','sourceSetSha256','targetSha256',
  'installationRecordSha256','serviceLeaseExpiresAt'])&&shared.format==='OWNED_POSTGRES_SHARED_NAMESPACE_V1'
  &&jobKey(shared.creationOperationId)&&['installationRecordSha256','targetSha256','sourceSetSha256'].every(k=>shared[k]===proof[k]),
  'ORDINARY_CURRENT_SERVICE_NAMESPACE_DIFFERS');
 if(normal)need(shared.creationOperationId===proof.requestKey,'ORDINARY_CURRENT_SERVICE_NAMESPACE_DIFFERS');
 const container=shared.container;
 need(exactImportKeys(container,['id','name','imageId','startedAt','hostPid','startTicks','networkNamespace','frontEndpoint'])
  &&digest(container.id)&&(formal?jobKey(container.name):container.name===(normal?normalContainerName:
   initial?'t45-fresh35-first-production-20261110-r3':'t45-fresh35-first-production-20261110-r3-recovery'))
  &&typeof container.imageId==='string'&&/^sha256:[a-f0-9]{64}$/.test(container.imageId)
  &&positive(container.hostPid)&&container.hostPid>1&&decimal(container.startTicks)
  &&exactImportKeys(container.networkNamespace,['device','inode'])&&Object.values(container.networkNamespace).every(positive),
  'ORDINARY_CURRENT_SERVICE_CARRIER_REQUIRED');
 const endpoint=container.frontEndpoint;
 need(exactImportKeys(endpoint,['id','aliases'])&&digest(endpoint.id)&&Array.isArray(endpoint.aliases)
  &&endpoint.aliases.includes('naijue-rewrite-fresh35-first-20261110-r3-app')
  &&endpoint.aliases.every(alias=>typeof alias==='string'&&alias.length>0)
  &&new Set(endpoint.aliases).size===endpoint.aliases.length,'ORDINARY_CURRENT_SERVICE_ENDPOINT_REQUIRED');
 const namespace=await stat('/proc/self/ns/net',{bigint:true});
 need(namespace.dev===BigInt(container.networkNamespace.device)&&namespace.ino===BigInt(container.networkNamespace.inode),
  'ORDINARY_CURRENT_SERVICE_NAMESPACE_DIFFERS');
 need(exactImportKeys(physical,['systemIdentifier','databaseOid','serverVersionNum','postmasterStart'])
  &&decimal(physical.systemIdentifier)&&decimal(physical.databaseOid)&&physical.serverVersionNum==='170011'
  &&['systemIdentifier','databaseOid','serverVersionNum'].every(k=>physical[k]===installed[k]),
  'ORDINARY_CURRENT_SERVICE_PHYSICAL_DIFFERS');
 const pgStamp=/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}(?:\.\d{1,6})?\+00$/;
 const birth=ordinaryUtcMillis(physical.postmasterStart,pgStamp);
 const prior=ordinaryUtcMillis(installed.postmasterStart,pgStamp);
 const carrierBirth=ordinaryUtcMillis(container.startedAt,/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?Z$/);
 const unboundedLogin=(service||formal)&&(proof.runtimeLoginValidUntil===null||proof.runtimeLoginValidUntil==='infinity');
 const loginUntil=unboundedLogin?Number.POSITIVE_INFINITY:
  ordinaryUtcMillis(proof.runtimeLoginValidUntil,/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,6})?Z$/);
 const expiresAt=formal?undefined:Math.min(shared.serviceLeaseExpiresAt,loginUntil,capacityExpiresAt),now=Date.now();
 need(positive(proof.checkedAt)&&(formal||positive(shared.serviceLeaseExpiresAt))
  &&(initial?physical.postmasterStart===installed.postmasterStart:
   (normal||formal)?ordinaryPgMicroseconds(physical.postmasterStart)>ordinaryPgMicroseconds(installed.postmasterStart):prior<birth)
  &&carrierBirth<=birth&&birth<=proof.checkedAt&&proof.checkedAt<=now&&(formal||now<expiresAt),
  'ORDINARY_CURRENT_SERVICE_WINDOW_REQUIRED');
 if(formal)await generation.bind(
  {owner:proof.owner,postgres:{containerId:container.id,startedAt:container.startedAt,postmasterStart:physical.postmasterStart},checkedAt:proof.checkedAt},
  async()=>need(importFileIdentity(await lstat(currentProductionServicePath,{bigint:true}))===identity,'ORDINARY_CURRENT_SERVICE_CHANGED'));

 return {identity,checkedAt:proof.checkedAt,expiresAt,postmasterStart:physical.postmasterStart,postBackupOrdinary,
  runtimeLoginValidUntil:proof.runtimeLoginValidUntil};
}
const ordinaryIdentitySql=`/* fresh35-ordinary:physical-before-role */ SELECT
 (SELECT system_identifier::text FROM pg_catalog.pg_control_system()) AS "systemIdentifier",
 (SELECT oid::text FROM pg_catalog.pg_database WHERE datname=current_database()) AS "databaseOid",
 current_database() AS database,current_user AS "currentUser",session_user AS "sessionUser",
 host(inet_server_addr()) AS "serverAddress",inet_server_port() AS "serverPort",
 pg_postmaster_start_time()::text AS "postmasterStart",pg_backend_pid() AS "backendPid",
 current_setting('server_version_num') AS "serverVersionNum",
 current_setting('row_security') AS "rowSecurity",current_setting('session_replication_role') AS "replicationRole",
 pg_is_in_recovery() AS recovery,
 (NOT r.rolsuper AND NOT r.rolinherit AND NOT r.rolcreatedb AND NOT r.rolcreaterole AND NOT r.rolreplication AND NOT r.rolbypassrls AND r.rolcanlogin AND r.rolconnlimit=2) AS "ordinaryAttributes",
 (CASE WHEN $1::text IS NULL THEN (r.rolvaliduntil IS NULL OR r.rolvaliduntil='infinity'::timestamptz) ELSE r.rolvaliduntil=$1::timestamptz END AND (r.rolvaliduntil IS NULL OR r.rolvaliduntil>clock_timestamp())) AS "lifetimeMatches",
 (SELECT coalesce(jsonb_agg(jsonb_build_array(parent.rolname,m.admin_option,m.inherit_option,m.set_option) ORDER BY parent.rolname),'[]'::jsonb)
 FROM pg_catalog.pg_auth_members m JOIN pg_catalog.pg_roles parent ON parent.oid=m.roleid WHERE m.member=r.oid) AS memberships
 FROM pg_catalog.pg_roles r WHERE r.rolname=session_user`;
const syntheticIdentitySql=ordinaryIdentitySql.replace("(CASE WHEN $1::text IS NULL THEN (r.rolvaliduntil IS NULL OR r.rolvaliduntil='infinity'::timestamptz) ELSE r.rolvaliduntil=$1::timestamptz END AND (r.rolvaliduntil IS NULL OR r.rolvaliduntil>clock_timestamp())) AS \"lifetimeMatches\",", "(r.rolvaliduntil>clock_timestamp() AND r.rolvaliduntil<=to_timestamp($1::double precision/1000)) AS \"lifetimeMatches\",r.rolvaliduntil::text AS \"observedLoginValidUntil\",");
const ordinaryStatus=client=>client?.getTransactionStatus?.();
function syntheticWindow(state){
 if(!state.synthetic)return;
 const deadline=Math.min(state.t.expiresAt,state.t.ordinary.runtimeLoginValidUntil===null?state.t.expiresAt:Date.parse(state.t.ordinary.runtimeLoginValidUntil));
 try{need(Date.now()>=state.t.startsAt&&Date.now()<deadline,'SYNTHETIC_ORDINARY_WINDOW_EXPIRED')}catch(error){revokeOrdinary(state);throw error}
 return deadline;
}
function ordinaryWindow(state){
 if(!state.currentService)return syntheticWindow(state);
 const {checkedAt,expiresAt}=state.currentService,now=Date.now();
 if(expiresAt===undefined)return;
 try{need(now>=checkedAt&&now<expiresAt,'ORDINARY_CURRENT_SERVICE_EXPIRED')}
 catch(error){revokeOrdinary(state);throw error}
 return expiresAt;
}
async function assertOrdinaryCurrentService(state){
 if(state.currentService){
  need(importFileIdentity(await lstat(currentProductionServicePath,{bigint:true}))===state.currentService.identity,
   'ORDINARY_CURRENT_SERVICE_CHANGED');
  ordinaryWindow(state);
 }
}
const identityQuery=state=>state.synthetic?syntheticIdentitySql:ordinaryIdentitySql;
const identityParameter=state=>state.synthetic?state.t.expiresAt:
 (state.currentService?state.currentService.runtimeLoginValidUntil:state.t.ordinary.runtimeLoginValidUntil);
function ordinaryState(cap,pool){const state=ordinaryAdmissions.get(cap);need(state&&state.active&&state.pool===pool,'ORDINARY_ACTIVE_SAME_POOL_REQUIRED');ordinaryWindow(state);return state;}
function revokeOrdinary(state){state.active=false;for(const w of state.watchers)w.close();state.watchers.length=0;}
function matchOrdinaryIdentity(row,t,currentStart){
 need(row&&row.systemIdentifier===t.physical.systemIdentifier&&row.databaseOid===t.physical.databaseOid&&row.database===t.proposal.database&&row.currentUser===t.proposal.runtime&&row.sessionUser===t.proposal.runtime&&row.serverAddress===t.ordinary.serverAddress&&row.serverPort===t.ordinary.serverPort&&row.serverVersionNum===t.physical.serverVersionNum&&row.rowSecurity==='on'&&row.replicationRole==='origin'&&row.recovery===false&&row.ordinaryAttributes===true&&row.lifetimeMatches===true&&JSON.stringify(row.memberships)===JSON.stringify([[ordinaryRole,false,false,true]])&&typeof row.postmasterStart==='string'&&row.postmasterStart.length>0&&Number.isSafeInteger(row.backendPid)&&row.backendPid>0&&(!currentStart||row.postmasterStart===currentStart)&&(!t.syntheticOnly||(row.postmasterStart===t.physical.postmasterStart&&typeof row.observedLoginValidUntil==='string'&&Number.isFinite(Date.parse(row.observedLoginValidUntil))&&Date.parse(row.observedLoginValidUntil)<=t.expiresAt&&Date.parse(row.observedLoginValidUntil)>Date.now()&&(!t.ordinary.runtimeLoginValidUntil||row.observedLoginValidUntil===t.ordinary.runtimeLoginValidUntil))),'ORDINARY_PHYSICAL_OR_LOGIN_DIFFERS');return row;
}
/** One startup verification on the original owned pool. No caller record,
 * reference path, catalog observation or capability may replace the fixed record. */
export async function admitFresh35OrdinaryPoolV2(pool,connection,currentServiceInput){
 if(currentServiceInput&&Object.hasOwn(currentServiceInput,'admin154SuccessorSha256')){
  need(exactImportKeys(currentServiceInput,['sha256','capacityExpiresAt','admin154SuccessorSha256'])&&typeof currentServiceInput.admin154SuccessorSha256==='string'&&/^[a-f0-9]{64}$/.test(currentServiceInput.admin154SuccessorSha256),'ADMIN154_EXPLICIT_RECORD_SHA_REQUIRED');
  const {sha256,capacityExpiresAt,admin154SuccessorSha256}=currentServiceInput;
  return admitOrdinaryPool(pool,connection,false,{sha256,capacityExpiresAt},admin154SuccessorSha256);
 }
 return admitOrdinaryPool(pool,connection,false,currentServiceInput);
}
/** Original isolated V1 installation only; never a production purpose or an
 * import authorization. Uses the same private pool-bound lease implementation. */
export async function admitFresh35SyntheticOrdinaryPoolV1(pool,connection){return admitOrdinaryPool(pool,connection,true)}
function requireService18ImportLineage(parentPins,successorSha256){
 need(exactImportKeys(parentPins,['sha256','sourceSetSha256','catalogSpecSha256'])
  &&parentPins.sha256===r3ImportService18.parentRecordSha256
  &&parentPins.sourceSetSha256==='d69cae66caf44473cd6c578943852e0f8eb4af38064135d2c0fcebc368aa3afe'
  &&parentPins.catalogSpecSha256==='811c3cf6df32c6cfabc77071812f7e3abd43a0ea64b9f7b4d982b8ccae791d67'
  &&successorSha256===r3ImportService18.recordSha256,'COMPACT_ZERO_IMPORT_LINEAGE_REQUIRED');
}
export async function admitFresh35CompactZeroOrdinaryPoolV2(pool,connection,currentServiceInput,parentPins,successorSha256,generation){
 need(currentServiceInput&&exactImportKeys(currentServiceInput,['sha256','capacityExpiresAt']),'COMPACT_ZERO_CURRENT_SERVICE_REQUIRED');
 if(generation===undefined)requireService18ImportLineage(parentPins,successorSha256);
 else need(exactImportKeys(parentPins,['sha256','sourceSetSha256','catalogSpecSha256'])
  &&[...Object.values(parentPins),successorSha256].every(value=>typeof value==='string'&&/^[a-f0-9]{64}$/.test(value))
  &&generation.admin154RecordSha256===parentPins.sha256&&generation.record38Sha256===successorSha256,'PRODUCTION_GENERATION_LINEAGE_DIFFERS');
 return admitOrdinaryPool(pool,connection,false,currentServiceInput,parentPins.sha256,{parentPins,successorSha256,generation});
}
async function admitOrdinaryPool(pool,connection,synthetic,currentServiceInput,admin154SuccessorSha256,compactZeroInput){
 need(pool&&typeof pool.connect==='function'&&!ordinaryPendingPools.has(pool)&&!ordinaryUsedPools.has(pool),'ORDINARY_EXCLUSIVE_STARTUP_REQUIRED');
 need(connection&&Object.getPrototypeOf(connection)===Object.prototype&&Object.keys(connection).sort().join(',')==='database,host,port,user','ORDINARY_CONNECTION_KEYS_REQUIRED');
 const fixed=Object.freeze({...connection});ordinaryPendingPools.add(pool);ordinaryUsedPools.add(pool);
 let client,began=false,state;
 try{
  const envelope=await loadFresh35CombinedRecordEnvelope();
  let target,t;
  if(synthetic){
   need(envelope.format==='FRESH35_COMBINED_INSTALLATION_RECORD_V1'&&envelope.target?.format==='FRESH35_COMBINED_TARGET_BINDING_V1'&&!envelope.target.purpose,'SYNTHETIC_V1_RECORD_REQUIRED');
   const {proposal,physical,startsAt,expiresAt}=envelope.target;
   target=bindFresh35CombinedTarget({proposal,physical,startsAt,expiresAt});const bound=describeFresh35CombinedTarget(target);
   need(bound.format==='FRESH35_COMBINED_TARGET_BINDING_V1'&&!bound.purpose&&/^synthetic_fresh35_[0-9]{8}_r[1-9][0-9]{0,3}$/.test(bound.proposal.database)&&bound.proposal.host==='127.0.0.1','SYNTHETIC_V1_TARGET_REQUIRED');
   t={...bound,syntheticOnly:true,ordinary:{connectHost:bound.proposal.host,connectPort:bound.proposal.port,serverAddress:bound.proposal.host,serverPort:bound.proposal.port,runtimeLoginValidUntil:null,referenceDirectory:resolve(moduleRoot,'reference-inputs')}};
  }else{target=await reconstructFresh35InstalledProductionTargetV2(envelope);t=describeFresh35CombinedTarget(target);}
  need(fixed.database===t.proposal.database&&fixed.user===t.proposal.runtime&&fixed.host===t.ordinary.connectHost&&fixed.port===t.ordinary.connectPort,'ORDINARY_CONNECTION_DIFFERS');
  const snapshot=describeFresh35ProtectedRecordSnapshot(envelope),recordSha256=snapshot.sha256;
  const currentService=currentServiceInput===undefined?undefined:
   await loadOrdinaryCurrentService(currentServiceInput,t,envelope,snapshot,false,compactZeroInput!==undefined,null,compactZeroInput?.generation);
  await assertTrustedRootPath(process.execPath);await assertTrustedRootPath(moduleRoot);await assertTrustedRootTree(t.ordinary.referenceDirectory);
  const admin154=admin154SuccessorSha256!==undefined;
  need(!admin154||(!synthetic&&currentService),'ADMIN154_CURRENT_PRODUCTION_SERVICE_REQUIRED');
  const paths=await resolveFresh35ReferenceInputPaths(t.ordinary.referenceDirectory),source=await (compactZeroInput?loadFresh35CompactZeroSource:admin154?loadFresh35Admin154Source:loadFresh35CombinedSource)(moduleRoot,{baselineDirectory:paths.baselineDirectory});
  const pins=describeFresh35CombinedSource(source).currentSourcePins;
  for(const pin of pins)await assertTrustedRootPath(resolve(moduleRoot,pin.path));
  for(const [path,digest]of [['tools/unified-import/fresh35-host-session.mjs',loadedHostSha256],['scripts/release/unified-install/fresh35-combined-record-v1.mjs',FRESH35_COMBINED_RECORD_MODULE_SHA256]])need(pins.some(p=>p.path===path&&p.sha256===digest),'LOADED_IMPLEMENTATION_SOURCE_DIFFERS');
  const baseCatalog=await (compactZeroInput?buildFresh35CompactZeroCatalog:admin154?buildFresh35Admin154Catalog:buildFresh35CombinedCatalog)(source,target,paths);
  const catalog=compactZeroInput?.generation
   ?await buildFresh35OrdinaryDirectHistory166Catalog(source,target,baseCatalog):baseCatalog;
  const history=currentService&&await loadOrdinaryInstalledHistory(snapshot,t.ordinary.referenceDirectory,compactZeroInput?fresh35CompactZeroParentCatalog(baseCatalog):baseCatalog);
  const record=history?.record??validateFresh35CombinedRecord(envelope,await compileFresh35CombinedProgram({source,target,catalog}));
  const compact=compactZeroInput?await compactZeroLineage(snapshot,record,t,baseCatalog,currentService,compactZeroInput.parentPins,compactZeroInput.successorSha256):undefined;
  const successor=compact?.successor??(admin154?await loadFresh35Admin154Record(admin154ExpectedRecord(snapshot,record,t,catalog,currentService),admin154SuccessorSha256):undefined);
  state={pool,active:true,watchers:[],envelope,t,source,target,catalog,record,synthetic,currentService,successor,compactParent:compact?.parent};
  // Invalidations only: no source hashing/catalog scans on business requests.
  // Watch the finite existing source/reference pin set, not the workspace tree.
  const watched=new Set([FRESH35_COMBINED_RECORD_PATH,...pins.map(p=>resolve(moduleRoot,p.path)),...(history?.watched??[]),
   paths.modelPath,paths.functionsPath,paths.baselineDirectory,resolve(t.ordinary.referenceDirectory,'INDEX.json')].filter(x=>typeof x==='string'));
  // The synthetic record's root0711 authority parent is not listable. Keep
  // the readable record inode watch and exact generation checks below.
  for(const path of [...watched])if(!synthetic||path!==FRESH35_COMBINED_RECORD_PATH)watched.add(dirname(path));
  watched.add(moduleRoot);
  if(currentService){watched.add(ordinaryInstalledSourceRoot);watched.add(currentProductionServicePath);}
  if(successor){watched.add(ADMIN154_RECORD_PATH);watched.add(dirname(ADMIN154_RECORD_PATH));}if(compact){watched.add(COMPACT_ZERO_RECORD_PATH);watched.add(dirname(COMPACT_ZERO_RECORD_PATH));}
  // The isolated workspace is root0711: watch the readable fixed inode only,
  // never its non-listable parent. Existing change/rename/error revokes the lease.
  if(synthetic)watched.add(resolve(t.proposal.workspaceDirectory,'bootstrap-network-observation.json'));
  for(const path of watched){const watcher=watch(path,()=>revokeOrdinary(state));watcher.on('error',()=>revokeOrdinary(state));watcher.unref();state.watchers.push(watcher);}
  await history?.assertCurrent();
  await assertFresh35CombinedSourcesCurrent(source);await assertFresh35CombinedCatalogCurrent(catalog);
  await assertFresh35ProtectedRecordSnapshotCurrent(envelope,true);need(state.active,'ORDINARY_STARTUP_SOURCE_CHANGED');
  if(successor)await assertFresh35Admin154RecordCurrent(successor,true);if(compact)await assertFresh35Admin154RecordCurrent(compact.parent,true);
  await assertOrdinaryCurrentService(state);
  ordinaryWindow(state);client=await pool.connect();need(ordinaryStatus(client)==='I','ORDINARY_IDLE_LEASE_REQUIRED');
  const first=await client.query(identityQuery(state),[identityParameter(state)]);need(first.rows?.length===1,'ORDINARY_ONE_PHYSICAL_ROW_REQUIRED');
  const physical=matchOrdinaryIdentity(first.rows[0],t,currentService?.postmasterStart);if(synthetic)t.ordinary.runtimeLoginValidUntil=physical.observedLoginValidUntil;
  ack(await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY'),'BEGIN');began=true;
  const again=await client.query(identityQuery(state),[identityParameter(state)]);need(again.rows?.length===1,'ORDINARY_ONE_PHYSICAL_ROW_REQUIRED');matchOrdinaryIdentity(again.rows[0],t,physical.postmasterStart);need(again.rows[0].backendPid===physical.backendPid,'ORDINARY_BACKEND_CHANGED');
  ack(await client.query('SET LOCAL ROLE '+ordinaryRole),'SET');
  const module=await import('../../scripts/release/unified-install/fresh35-combined-catalog-v1.mjs'),sql=synthetic?module.fresh35CombinedSyntheticOrdinaryCatalogSql(catalog,source,target,physical):module.fresh35CombinedOrdinaryCatalogSql(catalog,source,target,physical);
  const guards=await client.query(sql.guardSql);need(Array.isArray(guards)&&guards.length===2,'ORDINARY_CATALOG_GUARD_ACK_INVALID');for(const result of guards)ack(result,'DO');
  const observed=await client.query(sql.observationSql);need(observed.rows?.length===1,'ORDINARY_CATALOG_PACKET_REQUIRED');(synthetic?module.validateFresh35CombinedSyntheticOrdinaryCatalogObservation:module.validateFresh35CombinedOrdinaryCatalogObservation)(observed.rows[0].catalog_json,catalog,source,target);
  ack(await client.query('ROLLBACK'),'ROLLBACK');began=false;
  need(ordinaryStatus(client)==='I'&&state.active,'ORDINARY_STARTUP_INVALIDATED');
  const effectiveExpiry=ordinaryWindow(state);
 const admittedSuccessor=successor&&describeFresh35Admin154Record(successor);
 const installedSuccessor=admittedSuccessor&&(compactZeroInput?.generation?describeFresh35CombinedCatalog(catalog):currentService?.importService18?admittedSuccessor.value.successor:describeFresh35CombinedCatalog(catalog));
 state.description=Object.freeze({...(compactZeroInput?.generation?{ordinaryCatalog:describeFresh35CombinedCatalog(catalog)}:{}),...(synthetic?{purpose:'SYNTHETIC_ISOLATED_ORDINARY_V1'}:{}),
   ...(effectiveExpiry!==undefined?{expiresAt:effectiveExpiry}:{}),...(successor?{[compact?'compactZeroSuccessor':'admin154Successor']:{recordSha256:admittedSuccessor.sha256,sourceSetSha256:installedSuccessor.sourceSetSha256,catalogSpecSha256:installedSuccessor.catalogSpecSha256}}:{}),systemIdentifier:t.physical.systemIdentifier,databaseOid:t.physical.databaseOid,database:t.proposal.database,user:t.proposal.runtime,connectHost:t.ordinary.connectHost,connectPort:t.ordinary.connectPort,serverAddress:t.ordinary.serverAddress,serverPort:t.ordinary.serverPort,postmasterStart:physical.postmasterStart,recordSha256,sourceSetSha256:record.binding.sourceSetSha256});
  const cap=Object.freeze({profile:'FRESH35_ORDINARY_POOL_ADMISSION_V2'});ordinaryAdmissions.set(cap,state);return cap;
 }catch(error){if(state)revokeOrdinary(state);throw error}finally{
  try{
   if(client){try{if(began)await client.query('ROLLBACK')}finally{client.release(true)}}
   if(state?.description){
    ordinaryWindow(state);await assertFresh35ProtectedRecordSnapshotCurrent(state.envelope);await assertOrdinaryCurrentService(state);if(state.successor)await assertFresh35Admin154RecordCurrent(state.successor);if(state.compactParent)await assertFresh35Admin154RecordCurrent(state.compactParent);
    ordinaryWindow(state);need(state.active,'ORDINARY_STARTUP_INVALIDATED');
   }
  }catch(error){if(state)revokeOrdinary(state);throw error}finally{ordinaryPendingPools.delete(pool)}
 }
}
export function describeFresh35OrdinaryAdmissionV2(cap){const state=ordinaryAdmissions.get(cap);need(state?.active,'ORDINARY_ACTIVE_ADMISSION_REQUIRED');ordinaryWindow(state);return state.description;}
export async function assertFresh35OrdinaryAdmissionCurrentV2(cap,pool){
 const state=ordinaryState(cap,pool);
 try{
  await assertFresh35ProtectedRecordSnapshotCurrent(state.envelope);await assertOrdinaryCurrentService(state);
  if(state.successor)await assertFresh35Admin154RecordCurrent(state.successor);if(state.compactParent)await assertFresh35Admin154RecordCurrent(state.compactParent);
  ordinaryWindow(state);need(state.active,'ORDINARY_RECORD_CHANGED');
 }catch(error){revokeOrdinary(state);throw error}
}
export async function assertFresh35OrdinaryLeaseV2(cap,pool,client,assertOperational){
 const state=ordinaryState(cap,pool);await assertFresh35OrdinaryAdmissionCurrentV2(cap,pool);
 // Owner closure gates the query without revoking the immutable installation.
 if(assertOperational)await assertOperational();
 try{need(state.active&&ordinaryStatus(client)==='I','ORDINARY_IDLE_LEASE_REQUIRED');const observed=await client.query(identityQuery(state),[identityParameter(state)]);need(observed.rows?.length===1,'ORDINARY_ONE_PHYSICAL_ROW_REQUIRED');matchOrdinaryIdentity(observed.rows[0],state.t,state.description.postmasterStart);await assertFresh35OrdinaryAdmissionCurrentV2(cap,pool);need(ordinaryStatus(client)==='I'&&state.active,'ORDINARY_LEASE_INVALIDATED');}catch(error){revokeOrdinary(state);throw error}
}
export function closeFresh35OrdinaryAdmissionV2(cap,pool){const state=ordinaryAdmissions.get(cap);need(state&&state.pool===pool,'ORDINARY_SAME_POOL_REQUIRED');revokeOrdinary(state);}


// Batched source extension. Uses the existing genuine production authority.
const productionBatchedPlans = new WeakMap();
export async function fresh35ProductionBatchedImportQueryGuard(context,authorization,prepared,plan){
 const c=fresh35HostContext(context),a=productionImportAuthorities.get(authorization);
 need(c.productionImport===true&&a?.context===context&&productionImportBindings.get(a.bindingOriginal)?.prepared===prepared,
  'GENUINE_PRODUCTION_BATCH_AUTHORIZATION_REQUIRED');
 await currentProductionImportAuthority(context,authorization);
 let bound=productionBatchedPlans.get(plan);
 if(bound&&(bound.context!==context||bound.authorization!==authorization||bound.prepared!==prepared))bound=undefined;
 if(!bound){
  need(plan&&typeof plan.batches==='function'&&typeof plan.steps==='function'
   &&requestHash(plan.metadata.identity)===requestHash(prepared.identity)
   &&plan.metadata.rootOperationId===a.binding.initializerOperationId,'BATCH_PLAN_INPUT_BINDING_DIFFERS');
  const identity=Object.freeze({...structuredClone(plan.metadata.identity),rootOperationId:plan.metadata.rootOperationId});
  const groups=new Map(),allHash=createHash('sha256').update('[');
  let count=0,nextOrdinal=0;
  for(const incoming of plan.batches()){
   const group=structuredClone(incoming),{descriptorSha256,...descriptor}=group;
   need(requestHash({identity,descriptor})===descriptorSha256&&!groups.has(group.subBatchId)
    &&group.first===nextOrdinal,'BATCH_PLAN_DESCRIPTOR_DIFFERS');
   const groupHash=createHash('sha256').update('[');let groupCount=0;
   for await(const step of plan.steps(group)){
    if(groupCount)groupHash.update(',');groupHash.update(canonicalRequestValue(step));groupCount++;
    if(group.phase==='CORE'){
     need(group.first===0&&group.last===0&&step.method==='initialize'
      &&requestHash({initialize:step.request,encodedScrypt:prepared.encodedScrypt})===a.binding.initializerSha256,
      'PRODUCTION_INITIALIZER_BINDING_DIFFERS');
    }else{
     if(count)allHash.update(',');allHash.update(canonicalRequestValue(step));count++;
    }
   }
   need(groupCount===group.last-group.first+1,'BATCH_PLAN_RANGE_INCOMPLETE');
   nextOrdinal=group.last+1;
   groups.set(group.subBatchId,{descriptor:group,stepHash:groupHash.update(']').digest('hex')});
  }
  need(count===a.binding.stepCount&&allHash.update(']').digest('hex')===a.binding.stepsSha256
   &&groups.size===plan.metadata.batchCount&&nextOrdinal===plan.metadata.stepCount,
   'PRODUCTION_COMPLETE_ORIGINAL_STEPS_REQUIRED');
  await currentProductionImportAuthority(context,authorization);
  bound={context,authorization,prepared,identity,groups};productionBatchedPlans.set(plan,bound);
 }
 need(bound.context===context&&bound.authorization===authorization&&bound.prepared===prepared,
  'BATCH_PLAN_AUTHORITY_DIFFERS');
 const identity=bound.identity;
 let began=false,inspected=false,submitted=false,completed=false,verifying=false,ordinal=0;
 let groupHash,expected,group;
 const inspectSql='SELECT naijue_erp.standard_batched_import_inspect_v1($1::jsonb,$2::jsonb)::text AS result_json';
 const stepSql='SELECT naijue_erp.standard_batched_import_step_v1($1::jsonb,$2::jsonb,$3::integer,$4::text,$5::jsonb,$6::text)::text AS result_json';
 const completeSql='SELECT naijue_erp.standard_batched_import_complete_v1($1::jsonb,$2::jsonb)::text AS result_json';
 const verifySql='SELECT naijue_erp.standard_whole_package_verify_v2($1::jsonb,$2::text)::text AS result_json';
 const sameGroup=values=>requestHash(parseStrictJson(values?.[0]))===requestHash(identity)
  &&requestHash(parseStrictJson(values?.[1]))===requestHash(group);
 const close=async()=>{began=false;verifying=false;groupHash=undefined;group=undefined;expected=undefined};
 const check=async(sql,values)=>{
  if(sql==='ROLLBACK'){await close();return;}
  await currentProductionImportAuthority(context,authorization);
  if(sql==='BEGIN ISOLATION LEVEL READ COMMITTED'){
   need(!began,'BATCH_HOST_ORDER_INVALID');began=true;inspected=false;submitted=false;completed=false;verifying=false;
   group=undefined;expected=undefined;groupHash=undefined;return;
  }
  need(began,'BATCH_HOST_ORDER_INVALID');
  if(sql===verifySql){
   need(!inspected&&!submitted&&!completed&&!verifying
    &&requestHash({initialize:parseStrictJson(values?.[0]),encodedScrypt:values?.[1]})===a.binding.initializerSha256,
    'PRODUCTION_INITIALIZER_BINDING_DIFFERS');
   verifying=true;return;
  }
  need(!verifying,'BATCH_HOST_VERIFY_REQUIRES_ROLLBACK');
  if(sql===inspectSql){
   need(!inspected&&!submitted&&requestHash(parseStrictJson(values?.[0]))===requestHash(identity),'BATCH_HOST_INSPECT_DIFFERS');
   const incoming=parseStrictJson(values?.[1]);expected=bound.groups.get(incoming.subBatchId);
   need(expected&&requestHash(incoming)===requestHash(expected.descriptor),'BATCH_HOST_INSPECT_DIFFERS');
   group=expected.descriptor;ordinal=group.first;groupHash=createHash('sha256').update('[');inspected=true;return;
  }
  if(sql===stepSql){
   need(inspected&&!completed&&sameGroup(values)&&values[2]===ordinal&&ordinal<=group.last,
    'BATCH_HOST_ORIGINAL_STEP_REQUIRED');
   const request=parseStrictJson(values[4]),phase=values[3];
   const method=phase==='INITIALIZE'?'initialize':phase==='MASTER'?'masterChunk':phase==='KEYS'?'baselineKeys'
    :phase==='DOCUMENTS'?'documentChunk':phase==='PUBLISH'?'publish':null;
   need(method!==null,'BATCH_HOST_ORIGINAL_STEP_REQUIRED');
   if(group.phase==='CORE')need(phase==='INITIALIZE'
    &&requestHash({initialize:request,encodedScrypt:values[5]})===a.binding.initializerSha256,
    'PRODUCTION_INITIALIZER_BINDING_DIFFERS');
   else need(values[5]===null,'BATCH_HOST_PRIVATE_PARAMETER_INVALID');
   if(submitted)groupHash.update(',');groupHash.update(canonicalRequestValue({method,request}));
   submitted=true;ordinal++;return;
  }
  if(sql===completeSql){
   need(inspected&&submitted&&!completed&&sameGroup(values)&&ordinal===group.last+1
    &&groupHash.update(']').digest('hex')===expected.stepHash,'BATCH_HOST_COMPLETE_ORIGINAL_GROUP_REQUIRED');
   completed=true;return;
  }
  if(sql==='SET CONSTRAINTS ALL IMMEDIATE'||sql==='COMMIT'){
   need(inspected&&(!submitted||completed),'BATCH_HOST_COMPLETE_ORIGINAL_GROUP_REQUIRED');
   if(sql==='COMMIT')await close();return;
  }
  need(sql==='SET LOCAL ROLE erp_unified27_initializer_2393dbc6db9581c2'
   ||sql==='SET LOCAL ROLE erp_unified27_importer_2393dbc6db9581c2','PRODUCTION_SQL_NOT_ALLOWED');
 };
 return Object.freeze({check,close,expiresAt:a.expiresAt,authorizationSha256:a.sha256});
}


const batchedDbCandidatePinsSha256='dc08f911c509fc376f8b7e92ac94af788f9b31fb8871ca9af39b21c966597ab9';
async function readFresh35BatchedContextInputs(sourceRoot,referenceDirectory,currentServiceInput,parentPins,successorSha256){
 need(resolve(sourceRoot)===moduleRoot,'RUNNING_SOURCE_ROOT_REQUIRED');
 requireService18ImportLineage(parentPins,successorSha256);
 need(exactImportKeys(currentServiceInput,['sha256','capacityExpiresAt'])
  &&Number.isSafeInteger(currentServiceInput.capacityExpiresAt)&&currentServiceInput.capacityExpiresAt>Date.now(),
  'RETAINED_CURRENT_SERVICE_INPUT_REQUIRED');
 const envelope=await loadFresh35CombinedRecordEnvelope();
 const target=await reconstructFresh35InstalledProductionTargetV2(envelope),t=describeFresh35CombinedTarget(target);
 need(referenceDirectory===t.ordinary.referenceDirectory,'COMPACT_ZERO_REFERENCE_AND_SERVICE_REQUIRED');
 const proof=await readOrdinaryCurrentService(currentServiceInput.sha256);
 need(proof.value.format==='FRESH35_CURRENT_PRODUCTION_SERVICE_V2','RETAINED_CURRENT_SERVICE_PROOF_REQUIRED');
 ordinaryPgMicroseconds(proof.value.physical?.postmasterStart);
 await assertTrustedRootPath(process.execPath);await assertTrustedRootPath(moduleRoot);await assertTrustedRootTree(referenceDirectory);
 const paths=await resolveFresh35ReferenceInputPaths(referenceDirectory);
 const source=await loadFresh35CompactZeroSource(sourceRoot,{baselineDirectory:paths.baselineDirectory});
 const base=await buildFresh35CompactZeroCatalog(source,target,paths);
 const predecessor=await buildFresh35BatchedCatalogV1(source,target,base);
 const command=await buildFresh35BatchedCommandSuccessorCatalogV1(source,target,predecessor);
 const catalog=await buildFresh35Settlement24CurrentWireCatalogV1(source,target,command),d=describeFresh35CombinedCatalog(catalog);
 const evidence=Object.freeze({transactionMode:'BATCHED_V1',batchedDbCandidatePinsSha256,
  batchedSourceSetSha256:d.sourceSetSha256,batchedCatalogSpecSha256:d.catalogSpecSha256,batchedModelSha256:d.modelSha256});
 return {t,proof,evidence};
}
function finalR3PublicTarget(t){
 return {protocol:'STANDARD_IMPORT_SQL_V1',system_identifier:t.physical.systemIdentifier,
  database_oid:t.physical.databaseOid,database_name:t.proposal.database,catalog_sha256:r3ImportService18.catalogSha256};
}
/** Protected current C/source/catalog metadata only; no connection, admission,
 * preparation or authority is created. The loader uses this same generation. */
export async function describeFresh35FinalPreparationBinding(sourceRoot,referenceDirectory,currentServiceInput,parentPins,successorSha256,inputBinding,preparationScope){
 const {t,proof,evidence}=await readFresh35BatchedContextInputs(sourceRoot,referenceDirectory,currentServiceInput,parentPins,successorSha256);
 return buildFinalR3PreparationBinding(finalR3PublicTarget(t),inputBinding,currentServiceInput.sha256,proof.value.physical.postmasterStart,evidence,preparationScope);
}
/** Regenerate only the current execution envelope from the unchanged original
 * prepared binding. C/epoch renewal never rewrites the persisted requests. */
export async function describeFresh35FinalExecutionBinding(sourceRoot,referenceDirectory,currentServiceInput,parentPins,successorSha256,inputBinding,preparedBinding){
 const {t,proof,evidence}=await readFresh35BatchedContextInputs(sourceRoot,referenceDirectory,currentServiceInput,parentPins,successorSha256);
 return buildFinalR3ExecutionBinding(finalR3PublicTarget(t),inputBinding,preparedBinding,currentServiceInput.sha256,proof.value.physical.postmasterStart,evidence);
}
export async function loadFresh35BatchedImportContext(sourceRoot,referenceDirectory,currentServiceInput,parentPins,successorSha256,finalSource=null){
 const {t,proof,evidence}=await readFresh35BatchedContextInputs(sourceRoot,referenceDirectory,currentServiceInput,parentPins,successorSha256);
 // The original target fingerprint remains the immutable program input.
 // Current native model/source proofs are explicit additional binding fields.
 let binding,authority,finalPreparationDeadline;
 if(finalSource){
  need(['PREPARE','FIRST_WRITE','RESUME'].includes(finalSource.mode),'FINAL_SOURCE_MODE_REQUIRED');
  need(exactImportKeys(finalSource,finalSource.mode==='PREPARE'
   ?['mode','inputBinding','preparationAuthorizationSha256','preparationScope','operationStartedAt']:['mode','inputBinding','preparedBinding']),'FINAL_SOURCE_OPTIONS_REQUIRED');
  assertFinalR3InputBinding(finalSource.inputBinding);
  const publicTarget=finalR3PublicTarget(t);
  need(finalSource.inputBinding.targetSha256===requestHash(publicTarget),'FINAL_SOURCE_TARGET_DIFFERS');
  if(finalSource.mode==='PREPARE'){
   need(Number.isSafeInteger(finalSource.operationStartedAt)&&finalSource.operationStartedAt<=Date.now(),'FINAL_PREPARATION_START_REQUIRED');
   finalPreparationDeadline=finalSource.operationStartedAt+650000;
   binding=buildFinalR3PreparationBinding(publicTarget,finalSource.inputBinding,currentServiceInput.sha256,proof.value.physical.postmasterStart,evidence,finalSource.preparationScope);
   authority=await loadFresh35BatchedPreparationAuthorization(binding,currentServiceInput.capacityExpiresAt,finalSource.preparationAuthorizationSha256,finalPreparationDeadline);
  }else{
   binding=buildFinalR3ExecutionBinding(publicTarget,finalSource.inputBinding,finalSource.preparedBinding,
    currentServiceInput.sha256,proof.value.physical.postmasterStart,evidence);
   authority=await loadFresh35CompactZeroAuthorization(binding,currentServiceInput.capacityExpiresAt);
  }
 }else{
  binding=Object.freeze({...originalR3PreparedBusiness,currentServiceSha256:currentServiceInput.sha256,
   postmasterStart:proof.value.physical.postmasterStart,...evidence});
  authority=await loadFresh35CompactZeroAuthorization(binding,currentServiceInput.capacityExpiresAt);
 }
 const current=await assertFresh35Admin154AuthorizationCurrent(authority);
 retainedServiceAuthorities.set(authority,Object.freeze({binding,proofIdentity:proof.identity,expiresAt:current.expiresAt}));
 const predecessorContext=await loadFresh35CompactZeroContext(sourceRoot,referenceDirectory,currentServiceInput,parentPins,successorSha256,authority);
 const c=fresh35HostContext(predecessorContext);
 const currentPredecessor=await buildFresh35BatchedCatalogV1(c.source,c.target,c.catalog);
 const commandCatalog=await buildFresh35BatchedCommandSuccessorCatalogV1(c.source,c.target,currentPredecessor);
 const currentCatalog=await buildFresh35Settlement24CurrentWireCatalogV1(c.source,c.target,commandCatalog);
 const actual=describeFresh35CombinedCatalog(currentCatalog);
 need(actual.sourceSetSha256===evidence.batchedSourceSetSha256
  &&actual.catalogSpecSha256===evidence.batchedCatalogSpecSha256&&actual.modelSha256===evidence.batchedModelSha256,
  'BATCHED_CONTEXT_SOURCE_CHANGED');
 if(finalSource?.mode==='PREPARE'){
  need(Date.now()<finalPreparationDeadline&&finalPreparationDeadline<=c.currentService.expiresAt,'FINAL_PREPARATION_CURRENT_WINDOW_TOO_SHORT');
 }
 const token=Object.freeze({profile:'FRESH35_BATCHED_IMPORT_CONTEXT_V1'});
 contexts.set(token,Object.freeze({...c,batchedImport:true,batchedEvidence:evidence,catalog:currentCatalog,...(finalSource?{finalSource:structuredClone(finalSource),expectedPreparedBinding:binding,finalPreparationDeadline}: {})}));
 await assertFresh35HostCurrent(token);return token;
}

/** This issuer requires the actual admitted physical session. Reconstructed
 * old retained programs register after committed CORE proof; the final-source
 * factory additionally binds the reviewed persistent plan before first CORE. */
export async function bindFresh35BatchedPrepared(context,client,admission,prepared){
 const c=await assertFresh35HostCurrent(context);
 need(c.batchedImport&&sameActiveWholeHostSession(client,client),'BATCHED_PHYSICAL_SESSION_REQUIRED');
 const t=describeFresh35CombinedTarget(c.target),target={protocol:'STANDARD_IMPORT_SQL_V1',
  system_identifier:t.physical.systemIdentifier,database_oid:t.physical.databaseOid,database_name:t.proposal.database,
  catalog_sha256:describeFresh35Admin154Record(c.successor).value.successor.catalogSha256};
 const {assertWholeSalesAdmissionV1}=await import('../../scripts/release/unified-install/whole-sales-admission-v1.mjs');
 assertWholeSalesAdmissionV1(admission,target);
 need(prepared?.transactionMode==='BATCHED_V1'&&prepared.packageKind==='REAL'
  &&prepared.purpose==='FIRST_REAL_BUSINESS_IMPORT'&&prepared.batchedPlan,
  'BATCHED_RETAINED_PROGRAM_REQUIRED');
 if(c.finalSource)assertFinalR3Initializer(prepared,c.finalSource.inputBinding);
 else assertFresh35RetainedOriginalInitializer(prepared.initialize,prepared.encodedScrypt);
 const original=admin154PreparedPlans.has(prepared);
 if(c.finalSource)need(original,'FINAL_SOURCE_FACTORY_OBJECT_REQUIRED');
 let binding;
 if(original)binding=await describeFresh35ProductionImportBinding(context,prepared);
 else{
  const retained=retainedServiceAuthorities.get(c.retainedAuthority);
  need(retained&&retained.binding.transactionMode==='BATCHED_V1','BATCHED_RETAINED_AUTHORITY_REQUIRED');
  binding=Object.freeze(structuredClone(retained.binding));
  productionImportBindings.set(binding,{context,prepared});
 }
 if(c.finalSource&&c.finalSource.mode!=='PREPARE'){
  need(finalPreparedPrograms.get(prepared)===c.finalSource.mode
   &&requestHash(binding)===requestHash(c.expectedPreparedBinding),'FINAL_SOURCE_PREPARED_BINDING_DIFFERS');
 }
 const preparation=c.finalSource?.mode==='PREPARE';
 const authority=preparation?null:await loadFresh35ProductionImportAuthorization(context,binding);
 const guard=preparation?await fresh35FinalPreparationQueryGuard(context,prepared)
  :await fresh35ProductionBatchedImportQueryGuard(context,authority,prepared,prepared.batchedPlan);
 // The caller installs this genuine guard on the already-owned wire before
 // invoking inspectRoot. The wire permits this read only, with no user callback.
 const inspectRoot=async()=>{
  const core=prepared.batchedPlan.batches().next().value;
  need(core?.phase==='CORE'&&core.first===0&&core.last===0,'BATCHED_CORE_DESCRIPTOR_REQUIRED');
  const identity={...prepared.identity,rootOperationId:prepared.initialize.operation_id};
  let began=false;
  try{
   ack(await client.query(preparation?'BEGIN ISOLATION LEVEL READ COMMITTED READ ONLY':'BEGIN ISOLATION LEVEL READ COMMITTED'),'BEGIN');began=true;
   ack(await client.query('SET LOCAL ROLE erp_unified27_importer_2393dbc6db9581c2'),'SET');
   const reply=await client.query('SELECT naijue_erp.standard_batched_import_inspect_v1($1::jsonb,$2::jsonb)::text AS result_json',
    [JSON.stringify(identity),JSON.stringify(core)]);ack(reply,'SELECT');
   need(reply.rows?.length===1&&typeof reply.rows[0]?.result_json==='string'
    &&Buffer.byteLength(reply.rows[0].result_json)<=65536,'BATCHED_ROOT_REPLY_INVALID');
   const found=parseStrictJson(reply.rows[0].result_json);
   need(exactImportKeys(found,['state','subBatchId','descriptorSha256','summary'])
    &&found.subBatchId===core.subBatchId&&found.descriptorSha256===core.descriptorSha256
    &&(c.finalSource?found.state===(c.finalSource.mode==='RESUME'?'COMMITTED':'ABSENT')
     :original?['ABSENT','COMMITTED'].includes(found.state):found.state==='COMMITTED'),
    'BATCHED_RETAINED_ROOT_REQUIRED');
   ack(await client.query('ROLLBACK'),'ROLLBACK');began=false;
   if(!original){admin154PreparedPlans.set(prepared,structuredClone(target));retainedPreparedPrograms.add(prepared);}
   return found.state;
  }catch(error){
   if(began)try{ack(await client.query('ROLLBACK'),'ROLLBACK')}catch{}
   try{await client.discard()}catch{}
   throw error;
  }
 };
 return Object.freeze({binding,guard,inspectRoot});
}


/** Restore a factory-owned object from reviewed, persistent requests. The
 * source index/compiler is never called by this writer factory. Admission and
 * the exact execution authorization are independently checked by the host. */
export async function restoreFresh35FinalPreparedImport(state,encodedScrypt,target,admission,inputBinding,preparedBinding,mode){
 need(['FIRST_WRITE','RESUME'].includes(mode)&&isNodeScryptPasswordHash(encodedScrypt),'FINAL_SOURCE_FACTORY_INPUT_REQUIRED');
 const {assertWholeSalesAdmissionV1}=await import('../../scripts/release/unified-install/whole-sales-admission-v1.mjs');
 need(assertWholeSalesAdmissionV1(admission,target)===FINAL_R3_SOURCE.sourceProfileSha256,'FINAL_SOURCE_ADMISSION_PROFILE_DIFFERS');
 need(requestHash(target)===inputBinding.targetSha256,'FINAL_SOURCE_TARGET_DIFFERS');
 const prepared=await verifyFinalR3PersistedProgram(state,encodedScrypt,target,inputBinding,preparedBinding);
 admin154PreparedPlans.set(prepared,structuredClone(target));finalPreparedPrograms.set(prepared,mode);
 return prepared;
}

/** PREPARE never installs an execution guard. Only an exact read-only native
 * CORE inspection is possible after the source/program has been persisted. */
async function fresh35FinalPreparationQueryGuard(context,prepared){
 const c=await assertFresh35HostCurrent(context);
 need(c.finalSource?.mode==='PREPARE'&&admin154PreparedPlans.has(prepared),'FINAL_PREPARATION_FACTORY_REQUIRED');
 const current=await assertFresh35Admin154AuthorizationCurrent(c.retainedAuthority);
 const expiresAt=Math.min(c.currentService.expiresAt,current.expiresAt,c.finalPreparationDeadline);
 const core=prepared.batchedPlan.batches().next().value;
 const identity={...prepared.identity,rootOperationId:prepared.initialize.operation_id};
 let phase=0;
 return Object.freeze({expiresAt,authorizationSha256:current.sha256,async close(){phase=0},async check(sql,values){
  if(sql==='ROLLBACK'){phase=0;return;}
  await assertFresh35HostCurrent(context);await assertFresh35Admin154AuthorizationCurrent(c.retainedAuthority);
  need(Date.now()<expiresAt,'FINAL_PREPARATION_WINDOW_EXPIRED');
  phase=checkFinalR3PreparationQuery(phase,sql,values,identity,core);
 }});
}

/** This catalog feeds both ordinary startup SQL and its opaque pool admission. */
export async function buildFresh35Ordinary161Catalog(source,target,compactCatalog){
 const {buildFresh35BatchedCatalogV1,buildFresh35BatchedCommandSuccessorCatalogV1}=await import('../../scripts/release/unified-install/fresh35-combined-catalog-v1.mjs');
 const prior=await buildFresh35BatchedCatalogV1(source,target,compactCatalog);
 const command=await buildFresh35BatchedCommandSuccessorCatalogV1(source,target,prior);
 const current=await buildFresh35Settlement24CurrentWireCatalogV1(source,target,command);
 const d=describeFresh35CombinedCatalog(current);
 need(d.routineCount===161&&d.modelSha256==='ada8f33433c6a4188173e98ea155f840fbd23d4643921b54d89ed777a7b027a9','ORDINARY161_MODEL_REQUIRED');
 return current;
}
/** Metadata only: no pool, cap, generation.bind or live receipt is issued. */
export async function describeFresh35Ordinary161Source(sourceRoot,referenceDirectory){
 const target=await reconstructFresh35InstalledProductionTargetV2(await loadFresh35CombinedRecordEnvelope());
 need(resolve(sourceRoot)===moduleRoot,'RUNNING_SOURCE_ROOT_REQUIRED');
 const paths=await resolveFresh35ReferenceInputPaths(referenceDirectory);
 const source=await loadFresh35CompactZeroSource(sourceRoot,{baselineDirectory:paths.baselineDirectory});
 const base=await buildFresh35CompactZeroCatalog(source,target,paths);
 const catalog=await buildFresh35Ordinary161Catalog(source,target,base);
 return Object.freeze({source:describeFresh35CombinedSource(source),catalog:describeFresh35CombinedCatalog(catalog)});
}

/** Exact installed Hall165 ordinary admission; the historical lineage uses its own original catalogue. */
export async function buildFresh35OrdinaryHall165Catalog(source,target,compactCatalog){
 const prior=await buildFresh35Ordinary161Catalog(source,target,compactCatalog);
 const {buildFresh35HallFinalize165CatalogV1}=await import('../../scripts/release/unified-install/fresh35-combined-catalog-v1.mjs');
 const catalog=await buildFresh35HallFinalize165CatalogV1(source,target,prior);
 const descriptor=describeFresh35CombinedCatalog(catalog);
 need(descriptor.routineCount===165&&descriptor.modelSha256==='b9b67be2a68dcd35d445b7fe45838fdaade66cf877d3fdc5940eee880508c3d8','ORDINARY_HALL165_MODEL_REQUIRED');
 return catalog;
}
export async function buildFresh35OrdinaryDirectHistory166Catalog(source,target,compactCatalog){
 const hall165=await buildFresh35OrdinaryHall165Catalog(source,target,compactCatalog);
 const {buildFresh35DirectHistory166CatalogV1,buildFresh35DirectHistory166RuntimeProofCatalogV1}=await import('../../scripts/release/unified-install/fresh35-combined-catalog-v1.mjs');
 const direct166=await buildFresh35DirectHistory166CatalogV1(source,target,hall165);
 return buildFresh35DirectHistory166RuntimeProofCatalogV1(source,target,direct166);
}

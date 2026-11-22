/** Startup/lease lifecycle model using the actual host implementation body.
 * Fixed-record/source/catalog I/O are explicitly synthetic stubs in a private
 * data-URL module; these tests cannot issue a capability in the real module. */
import test from 'node:test';import assert from 'node:assert/strict';
import {readFile,writeFile,rm,rename,unlink} from 'node:fs/promises';import {once} from 'node:events';import {tmpdir} from 'node:os';import {join} from 'node:path';
import {validateFresh35CompactZeroRecord} from '../scripts/release/unified-install/fresh35-admin154-record-v1.mjs';
import * as real from '../tools/unified-import/fresh35-host-session.mjs';
import {model,role,postBackupKey,postBackupContainer,running38Catalog,firstR3,encodeProof} from './support/fresh35-ordinary-production-model.mjs';
test('ordinary startup uses one pool/lease and direct LOGIN identity before interface catalog; business checks do not repeat static scans',async()=>{
 const m=await model();let cap;
 try{cap=await m.api.admitFresh35OrdinaryPoolV2(m.pool,m.connection);assert.equal(m.clients.length,1);assert.equal(m.clients[0].released,true);assert.equal(m.calls.filter(s=>s==='MODEL_GUARDS').length,1);assert(!m.calls.includes('COMMIT'));
 const description=m.api.describeFresh35OrdinaryAdmissionV2(cap);assert.equal(description.postmasterStart,'NEW_ACTUAL_START_NOT_INSTALL_TIME');assert.equal(description.serverPort,5432);assert(Object.isFrozen(description));assert(!JSON.stringify(description).includes('password'));
 assert.throws(()=>real.describeFresh35OrdinaryAdmissionV2(cap),/ACTIVE_ADMISSION/,'a model module capability cannot authorize the real module');
 const c=m.client();await m.api.assertFresh35OrdinaryLeaseV2(cap,m.pool,c);const before=m.calls.length;await m.api.assertFresh35OrdinaryAdmissionCurrentV2(cap,m.pool);assert.equal(m.calls.length,before,'transaction check neither rescans catalog nor calls pg_control_system under SET ROLE');
 await assert.rejects(()=>m.api.assertFresh35OrdinaryLeaseV2(cap,{},c),/SAME_POOL/);await assert.rejects(()=>m.api.admitFresh35OrdinaryPoolV2(m.pool,m.connection),/EXCLUSIVE_STARTUP/);
 m.api.closeFresh35OrdinaryAdmissionV2(cap,m.pool);assert.throws(()=>m.api.describeFresh35OrdinaryAdmissionV2(cap),/ACTIVE_ADMISSION/);
 }finally{if(cap)m.api.closeFresh35OrdinaryAdmissionV2(cap,m.pool);await m.dispose();}
});

test('V2 maintenance 12 proof is exact and cannot admit ordinary or REAL startup',async()=>{
 const m=await model({formal:true,normal:true});
 const setPair=(suffix,date='20261111')=>{
  m.proof.requestKey='t45-first-r3-native-service-start-'+date+'-'+suffix;
  m.proof.sharedPostgresNamespace.creationOperationId=m.proof.requestKey;
  m.proof.sharedPostgresNamespace.container.name='t45-fresh35-first-production-20261110-r3-service-'+suffix;
 };
 try{
  setPair('08');await assert.rejects(m.api.checkCurrentService(await m.putProof(),true),/SERVICE_PROVENANCE_DIFFERS/);
  setPair('12','20261113');const maintenance=await m.putProof();
  assert.equal((await m.api.checkCurrentService(maintenance,true)).postmasterStart,m.proof.physical.postmasterStart);
  await assert.rejects(m.api.checkCurrentService(maintenance,false),/SERVICE_PROVENANCE_DIFFERS/);
  await assert.rejects(m.api.admitFresh35OrdinaryPoolV2(m.pool,m.connection,maintenance),/SERVICE_PROVENANCE_DIFFERS/);
  m.proof.sharedPostgresNamespace.container.name='t45-fresh35-first-production-20261110-r3-service-04';
  await assert.rejects(m.api.checkCurrentService(await m.putProof(),true),/SERVICE_CARRIER_REQUIRED/);
  setPair('04');await assert.rejects(m.api.checkCurrentService(await m.putProof(),true),/SERVICE_PROVENANCE_DIFFERS/);
  setPair('07');await assert.rejects(m.api.checkCurrentService(await m.putProof(),true),/SERVICE_PROVENANCE_DIFFERS/);
  setPair('05');const ordinary=await m.putProof();
  assert.equal((await m.api.checkCurrentService(ordinary,false)).postmasterStart,m.proof.physical.postmasterStart);
  await assert.rejects(m.api.checkCurrentService(ordinary,true),/SERVICE_PROVENANCE_DIFFERS/);
  assert.equal(m.clients.length,0);
 }finally{await m.dispose();}
});

test('V2 epoch comparison keeps six fractional digits and canonical calendar validation',async()=>{
 const m=await model();
 try{
  const micros=m.api.ordinaryPgMicroseconds;
  assert(micros('2026-11-10 14:12:37.123457+00')>micros('2026-11-10 14:12:37.123456+00'));
  assert(micros('2026-11-10 14:12:37.123455+00')<micros('2026-11-10 14:12:37.123456+00'));
  assert.equal(micros('2026-11-10 14:12:37.1+00'),micros('2026-11-10 14:12:37.100000+00'));
  assert.equal(micros('2026-11-10 14:12:37+00')+1n,micros('2026-11-10 14:12:37.000001+00'));
  for(const bad of ['2026-02-30 14:12:37+00','2026-11-10 14:12:37.1234567+00','2026-11-10T14:12:37Z'])
   assert.throws(()=>micros(bad),/UTC_REQUIRED/);
 }finally{await m.dispose()}
});

test('normal V2 service admits a new epoch and null role on the original pool and expires at the service or capacity bound',async()=>{
 for(const limitedBy of ['service','capacity']){
  const m=await model({formal:true,normal:true});let cap;
  try{
   const expiry=m.now+60000;
   if(limitedBy==='service')m.proof.sharedPostgresNamespace.serviceLeaseExpiresAt=expiry;
   const input=await m.putProof();if(limitedBy==='capacity')input.capacityExpiresAt=expiry;
   cap=await m.api.admitFresh35OrdinaryPoolV2(m.pool,m.connection,input);
   const described=m.api.describeFresh35OrdinaryAdmissionV2(cap);
   assert.equal(described.postmasterStart,m.proof.physical.postmasterStart);
   assert.equal(described.expiresAt,expiry);assert.equal(m.clients.length,1);
   assert.deepEqual(m.identityParams,[null,null]);
   assert(m.api.modelWatchedPaths().includes(join(m.root,'installed','source.mjs')));
   await m.api.assertFresh35OrdinaryLeaseV2(cap,m.pool,m.client());
   m.api.setTime(expiry);
   await assert.rejects(m.api.assertFresh35OrdinaryAdmissionCurrentV2(cap,m.pool),/EXPIRED/);
   assert.equal(m.api.activeWatchers(),0);
  }finally{if(cap)m.api.closeFresh35OrdinaryAdmissionV2(cap,m.pool);await m.dispose()}
 }
});

test('normal02 admits only its matched request and carrier with the original identity and capacity checks',async()=>{
 const m=await model({formal:true,normal:true});let cap;
 try{
  m.proof.requestKey='t45-first-r3-native-service-start-20261110-02';
  m.proof.sharedPostgresNamespace.creationOperationId=m.proof.requestKey;
  m.proof.sharedPostgresNamespace.container.name='t45-fresh35-first-production-20261110-r3-service-02';
  const input=await m.putProof();cap=await m.api.admitFresh35OrdinaryPoolV2(m.pool,m.connection,input);
  assert.equal(m.clients.length,1);assert.deepEqual(m.identityParams,[null,null]);
  assert.equal(m.api.describeFresh35OrdinaryAdmissionV2(cap).postmasterStart,m.proof.physical.postmasterStart);
  await m.api.assertFresh35OrdinaryLeaseV2(cap,m.pool,m.client());
  m.api.setTime(input.capacityExpiresAt);
  await assert.rejects(m.api.assertFresh35OrdinaryAdmissionCurrentV2(cap,m.pool),/EXPIRED/);
 }finally{if(cap)m.api.closeFresh35OrdinaryAdmissionV2(cap,m.pool);await m.dispose()}
});

test('normal02 rejects cross01/02 request, namespace and carrier pairs and refuses an unapproved03',async()=>{
 for(const [request,creation,carrier,code] of [
  ['02','01','02','NAMESPACE_DIFFERS'],['01','02','01','NAMESPACE_DIFFERS'],
  ['02','02','01','CARRIER_REQUIRED'],['01','01','02','CARRIER_REQUIRED'],
  ['03','03','03','PROVENANCE_DIFFERS'],
 ]){
  const m=await model({formal:true,normal:true});
  try{
   m.proof.requestKey='t45-first-r3-native-service-start-20261110-'+request;
   m.proof.sharedPostgresNamespace.creationOperationId='t45-first-r3-native-service-start-20261110-'+creation;
   m.proof.sharedPostgresNamespace.container.name='t45-fresh35-first-production-20261110-r3-service-'+carrier;
   await assert.rejects(m.api.admitFresh35OrdinaryPoolV2(m.pool,m.connection,await m.putProof()),new RegExp(code));
   assert.equal(m.clients.length,0);
  }finally{await m.dispose()}
 }
});

test('normal03 admits the exact November 11 request with its November 10 carrier identity',async()=>{
 const m=await model({formal:true,normal:true});let cap;
 try{
  m.proof.requestKey='t45-first-r3-native-service-start-20261111-03';
  m.proof.sharedPostgresNamespace.creationOperationId=m.proof.requestKey;
  m.proof.sharedPostgresNamespace.container.name='t45-fresh35-first-production-20261110-r3-service-03';
  const input=await m.putProof();cap=await m.api.admitFresh35OrdinaryPoolV2(m.pool,m.connection,input);
  assert.equal(m.clients.length,1);assert.deepEqual(m.identityParams,[null,null]);
  assert.equal(m.api.describeFresh35OrdinaryAdmissionV2(cap).postmasterStart,m.proof.physical.postmasterStart);
  await m.api.assertFresh35OrdinaryLeaseV2(cap,m.pool,m.client());
 }finally{if(cap)m.api.closeFresh35OrdinaryAdmissionV2(cap,m.pool);await m.dispose()}
});

test('normal03 rejects false dates, crossed 01/02/03 pairs and every unapproved06',async()=>{
 const old=n=>'t45-first-r3-native-service-start-20261110-'+n,newKey=n=>'t45-first-r3-native-service-start-20261111-'+n;
 for(const [request,creation,carrier,code] of [
  [old('03'),old('03'),'03','PROVENANCE_DIFFERS'],
  [newKey('03'),old('03'),'03','NAMESPACE_DIFFERS'],
  [newKey('03'),old('01'),'03','NAMESPACE_DIFFERS'],[newKey('03'),old('02'),'03','NAMESPACE_DIFFERS'],
  [newKey('03'),newKey('03'),'01','CARRIER_REQUIRED'],[newKey('03'),newKey('03'),'02','CARRIER_REQUIRED'],
  [old('01'),old('01'),'03','CARRIER_REQUIRED'],[old('02'),old('02'),'03','CARRIER_REQUIRED'],
  [newKey('06'),newKey('06'),'06','PROVENANCE_DIFFERS'],
 ]){
  const m=await model({formal:true,normal:true});
  try{
   m.proof.requestKey=request;m.proof.sharedPostgresNamespace.creationOperationId=creation;
   m.proof.sharedPostgresNamespace.container.name='t45-fresh35-first-production-20261110-r3-service-'+carrier;
   await assert.rejects(m.api.admitFresh35OrdinaryPoolV2(m.pool,m.connection,await m.putProof()),new RegExp(code));
   assert.equal(m.clients.length,0);
  }finally{await m.dispose()}
 }
});

test('normal04 admits only its exact November 11 request with the preserved November 10 carrier date',async()=>{
 const m=await model({formal:true,normal:true});let cap;
 try{
  m.proof.requestKey='t45-first-r3-native-service-start-20261111-04';m.proof.sharedPostgresNamespace.creationOperationId=m.proof.requestKey;
  m.proof.sharedPostgresNamespace.container.name='t45-fresh35-first-production-20261110-r3-service-04';
  cap=await m.api.admitFresh35OrdinaryPoolV2(m.pool,m.connection,await m.putProof());
  assert.equal(m.clients.length,1);assert.deepEqual(m.identityParams,[null,null]);
  await m.api.assertFresh35OrdinaryLeaseV2(cap,m.pool,m.client());
 }finally{if(cap)m.api.closeFresh35OrdinaryAdmissionV2(cap,m.pool);await m.dispose()}
});
test('normal04 rejects false dates, crossed service pairs and all unapproved06 before pool checkout',async()=>{
 const key=n=>'t45-first-r3-native-service-start-20261111-'+n,old=n=>'t45-first-r3-native-service-start-20261110-'+n;
 for(const [request,creation,carrier,code] of [
  [old('04'),old('04'),'04','PROVENANCE_DIFFERS'],[key('04'),key('03'),'04','NAMESPACE_DIFFERS'],
  [key('04'),old('01'),'04','NAMESPACE_DIFFERS'],[key('04'),old('02'),'04','NAMESPACE_DIFFERS'],
  [key('04'),key('04'),'03','CARRIER_REQUIRED'],[key('04'),key('04'),'01','CARRIER_REQUIRED'],[key('04'),key('04'),'02','CARRIER_REQUIRED'],
  [key('03'),key('03'),'04','CARRIER_REQUIRED'],[old('01'),old('01'),'04','CARRIER_REQUIRED'],[old('02'),old('02'),'04','CARRIER_REQUIRED'],
  [key('06'),key('06'),'06','PROVENANCE_DIFFERS'],
 ]){
  const m=await model({formal:true,normal:true});try{
   m.proof.requestKey=request;m.proof.sharedPostgresNamespace.creationOperationId=creation;m.proof.sharedPostgresNamespace.container.name='t45-fresh35-first-production-20261110-r3-service-'+carrier;
   await assert.rejects(m.api.admitFresh35OrdinaryPoolV2(m.pool,m.connection,await m.putProof()),new RegExp(code));assert.equal(m.clients.length,0);
  }finally{await m.dispose()}
 }
});

test('normal05 admits only its exact November 11 request with the preserved November 10 carrier date',async()=>{
 const m=await model({formal:true,normal:true});let cap;
 try{
  m.proof.requestKey='t45-first-r3-native-service-start-20261111-05';m.proof.sharedPostgresNamespace.creationOperationId=m.proof.requestKey;
  m.proof.sharedPostgresNamespace.container.name='t45-fresh35-first-production-20261110-r3-service-05';
  cap=await m.api.admitFresh35OrdinaryPoolV2(m.pool,m.connection,await m.putProof());
  assert.equal(m.clients.length,1);assert.deepEqual(m.identityParams,[null,null]);
  await m.api.assertFresh35OrdinaryLeaseV2(cap,m.pool,m.client());
 }finally{if(cap)m.api.closeFresh35OrdinaryAdmissionV2(cap,m.pool);await m.dispose()}
});
test('normal05 rejects false dates, crossed service pairs and all unapproved06 before pool checkout',async()=>{
 const key=n=>'t45-first-r3-native-service-start-20261111-'+n,old=n=>'t45-first-r3-native-service-start-20261110-'+n;
 for(const [request,creation,carrier,code] of [
  [old('05'),old('05'),'05','PROVENANCE_DIFFERS'],[key('05'),key('03'),'05','NAMESPACE_DIFFERS'],[key('05'),key('04'),'05','NAMESPACE_DIFFERS'],
  [key('05'),old('01'),'05','NAMESPACE_DIFFERS'],[key('05'),old('02'),'05','NAMESPACE_DIFFERS'],
  [key('05'),key('05'),'03','CARRIER_REQUIRED'],[key('05'),key('05'),'04','CARRIER_REQUIRED'],[key('05'),key('05'),'01','CARRIER_REQUIRED'],[key('05'),key('05'),'02','CARRIER_REQUIRED'],
  [key('03'),key('03'),'05','CARRIER_REQUIRED'],[key('04'),key('04'),'05','CARRIER_REQUIRED'],[old('01'),old('01'),'05','CARRIER_REQUIRED'],[old('02'),old('02'),'05','CARRIER_REQUIRED'],
  [key('06'),key('06'),'06','PROVENANCE_DIFFERS'],
 ]){
  const m=await model({formal:true,normal:true});try{
   m.proof.requestKey=request;m.proof.sharedPostgresNamespace.creationOperationId=creation;m.proof.sharedPostgresNamespace.container.name='t45-fresh35-first-production-20261110-r3-service-'+carrier;
   await assert.rejects(m.api.admitFresh35OrdinaryPoolV2(m.pool,m.connection,await m.putProof()),new RegExp(code));assert.equal(m.clients.length,0);
  }finally{await m.dispose()}
 }
});

test('normal V2 service rejects old identities, keys, authority and lease drift before pool checkout',async()=>{
 const cases=[
  m=>{m.proof.requestKey='t45-first-r3-native-service-start-20261110-02'},
  m=>{m.proof.requestKey='t45-first-r3-native-facts-installed-20261110-01'},
  m=>{m.proof.authorizationSha256='a'.repeat(64)},
  m=>{m.proof.sharedPostgresNamespace.creationOperationId='old-install'},
  m=>{m.proof.sharedPostgresNamespace.container.name='t45-fresh35-first-production-20261110-r3'},
  m=>{m.proof.sharedPostgresNamespace.container.name='t45-fresh35-first-production-20261110-r3-recovery'},
  m=>{m.proof.dataDirectoryIdentity.inode++},
  m=>{m.proof.dataDirectoryIdentity.device++},
  m=>{m.proof.physical.systemIdentifier='124'},
  m=>{m.proof.physical.databaseOid='43'},
  m=>{m.proof.physical.postmasterStart=m.t.physical.postmasterStart},
  m=>{m.proof.sourceSetSha256='0'.repeat(64)},
  m=>{m.proof.installationRecordSha256='0'.repeat(64)},
  m=>{m.proof.runtimeLoginValidUntil='infinity'},
  m=>{m.proof.runtimeLoginValidUntil=new Date(m.now+120000).toISOString()},
  m=>{m.proof.sharedPostgresNamespace.serviceLeaseExpiresAt='infinity'},
  m=>{m.proof.sharedPostgresNamespace.serviceLeaseExpiresAt=m.now},
  m=>{m.proof.oldStopRequestKey='t45-first-20261110-r3-recovery-stop-20261110-01'},
  m=>{delete m.proof.serviceReceiptSha256},
  m=>{m.api.changeHistoricalModel()},
 ];
 for(const mutate of cases){
  const m=await model({formal:true,normal:true});
  try{mutate(m);const input=await m.putProof();
   await assert.rejects(m.api.admitFresh35OrdinaryPoolV2(m.pool,m.connection,input));
   assert.equal(m.clients.length,0);
  }finally{await m.dispose()}
 }
});

test('normal V2 service compares epochs within the same millisecond and checks live drift on every lease',async()=>{
 const m=await model({formal:true,normal:true});let cap;
 try{
  m.proof.physical.postmasterStart=m.t.physical.postmasterStart.replace('+00','001+00');
  m.row.postmasterStart=m.proof.physical.postmasterStart;
  m.proof.sharedPostgresNamespace.container.startedAt=new Date(m.now-400000).toISOString();
  cap=await m.api.admitFresh35OrdinaryPoolV2(m.pool,m.connection,await m.putProof());
  m.row.postmasterStart=m.t.physical.postmasterStart;
  await assert.rejects(m.api.assertFresh35OrdinaryLeaseV2(cap,m.pool,m.client()),/PHYSICAL_OR_LOGIN_DIFFERS/);
  assert.equal(m.api.activeWatchers(),0);
 }finally{if(cap)m.api.closeFresh35OrdinaryAdmissionV2(cap,m.pool);await m.dispose()}
});

test('normal V2 service revokes changed login and proof and refuses an expired capacity input',async()=>{
 for(const changed of ['login','proof','capacity']){
  const m=await model({formal:true,normal:true});let cap;
  try{
   const input=await m.putProof();
   if(changed==='capacity'){
    input.capacityExpiresAt=m.now;
    await assert.rejects(m.api.admitFresh35OrdinaryPoolV2(m.pool,m.connection,input),/WINDOW_REQUIRED/);
    assert.equal(m.clients.length,0);
    continue;
   }
   cap=await m.api.admitFresh35OrdinaryPoolV2(m.pool,m.connection,input);
   if(changed==='login')m.setActualLifetime(new Date(m.now+60000).toISOString());
   else await writeFile(m.serviceFile+'.next',encodeProof(m.proof)).then(()=>rename(m.serviceFile+'.next',m.serviceFile));
   await assert.rejects(m.api.assertFresh35OrdinaryLeaseV2(cap,m.pool,m.client()),/PHYSICAL_OR_LOGIN_DIFFERS|CURRENT_SERVICE_CHANGED|ACTIVE_SAME_POOL_REQUIRED/);
   assert.equal(m.api.activeWatchers(),0);
  }finally{if(cap)m.api.closeFresh35OrdinaryAdmissionV2(cap,m.pool);await m.dispose()}
 }
});

test('first R3 service reuses historical source and one pool with the exact installed epoch',async()=>{
 const m=await model({formal:true,initial:true});let cap;
 try{
  const input=await m.putProof();
  cap=await m.api.admitFresh35OrdinaryPoolV2(m.pool,m.connection,input);
  assert.equal(m.api.describeFresh35OrdinaryAdmissionV2(cap).postmasterStart,m.t.physical.postmasterStart);
  assert.deepEqual(m.identityParams,[m.proof.runtimeLoginValidUntil,m.proof.runtimeLoginValidUntil]);
  assert.equal(m.clients.length,1);
  assert(m.api.modelWatchedPaths().includes(join(m.root,'installed','source.mjs')));
  await m.api.assertFresh35OrdinaryLeaseV2(cap,m.pool,m.client());
 }finally{if(cap)m.api.closeFresh35OrdinaryAdmissionV2(cap,m.pool);await m.dispose()}
});

test('initial unbounded role remains bounded by retained service and process capacity',async()=>{
 for(const initialRoleUntil of [null,'infinity']){
  const m=await model({formal:true,initial:true,initialRoleUntil});let cap;
  try{
   const input=await m.putProof();
   cap=await m.api.admitFresh35OrdinaryPoolV2(m.pool,m.connection,input);
   assert.deepEqual(m.identityParams,[initialRoleUntil,initialRoleUntil]);
   assert.equal(m.api.describeFresh35OrdinaryAdmissionV2(cap).expiresAt,input.capacityExpiresAt);
   m.api.setTime(input.capacityExpiresAt);
   await assert.rejects(m.api.assertFresh35OrdinaryAdmissionCurrentV2(cap,m.pool),/EXPIRED/);
  }finally{if(cap)m.api.closeFresh35OrdinaryAdmissionV2(cap,m.pool);await m.dispose()}
 }
});

test('initial service refuses epoch drift at microsecond precision and proof-kind crossover',async()=>{
 const cases=[
  m=>{m.proof.format='FRESH35_INITIAL_PRODUCTION_SERVICE_DRAFT'},
  m=>{m.proof.physical.postmasterStart=m.proof.physical.postmasterStart.replace('+00','001+00')},
  m=>{m.proof.physical.postmasterStart=new Date(m.now-500).toISOString().replace('T',' ').replace('Z','+00')},
  m=>{m.proof.format='FRESH35_CURRENT_PRODUCTION_SERVICE_V1'},
  m=>{m.proof.oldStopRequestKey='t45-first-20261110-r3-recovery-stop-20261110-01'},
  m=>{m.proof.requestKey='t45-first-20261110-r3-recovery-restart-20261110-01'},
  m=>{m.proof.sharedPostgresNamespace.container.name+='-recovery'},
  m=>{m.proof.physical.databaseOid='43'},
  m=>{m.proof.runtimeLoginValidUntil=new Date(m.now+120001).toISOString()},
  m=>{m.proof.authorizationSha256='0'.repeat(64)},
  m=>{m.proof.sourceSetSha256='0'.repeat(64)},
  m=>{delete m.proof.serviceReceiptSha256},
  m=>{m.api.changeHistoricalModel()},
 ];
 for(const mutate of cases){
  const m=await model({formal:true,initial:true});
  try{mutate(m);const input=await m.putProof();
   await assert.rejects(m.api.admitFresh35OrdinaryPoolV2(m.pool,m.connection,input));
   assert.equal(m.clients.length,0);
  }finally{await m.dispose()}
 }
});

test('initial service requires all sixteen closed fields before pool checkout',async()=>{
 const keys=['format','requestKey','authorizationSha256','checkedAt','installationRecordSha256',
  'targetSha256','sourceSetSha256','serviceReceiptSha256','dataDirectory','dataDirectoryIdentity',
  'physical','sharedPostgresNamespace','postmaster','guardian','runtimeRole','runtimeLoginValidUntil'];
 for(const key of keys){
  const m=await model({formal:true,initial:true,initialRoleUntil:null});
  try{
   assert.deepEqual(Object.keys(m.proof).sort(),[...keys].sort());
   delete m.proof[key];
   const input=await m.putProof();
   await assert.rejects(m.api.admitFresh35OrdinaryPoolV2(m.pool,m.connection,input),/FORMAT_REQUIRED/);
   assert.equal(m.clients.length,0);
  }finally{await m.dispose()}
 }
});

test('initial service expires at the earliest role, retained service or capacity deadline',async()=>{
 for(const limit of ['role','service','capacity']){
  const m=await model({formal:true,initial:true});let cap;
  try{
   const deadline=m.now+60000;
   if(limit==='role')m.proof.sharedPostgresNamespace.serviceLeaseExpiresAt=m.now+180000;
   if(limit==='service')m.proof.sharedPostgresNamespace.serviceLeaseExpiresAt=deadline;
   const input=await m.putProof();input.capacityExpiresAt=limit==='capacity'?deadline:m.now+180000;
   const expected=limit==='role'?m.now+120000:deadline;
   cap=await m.api.admitFresh35OrdinaryPoolV2(m.pool,m.connection,input);
   assert.equal(m.api.describeFresh35OrdinaryAdmissionV2(cap).expiresAt,expected);
   m.api.setTime(expected);
   await assert.rejects(m.api.assertFresh35OrdinaryAdmissionCurrentV2(cap,m.pool),/EXPIRED/);
   assert.equal(m.api.activeWatchers(),0);
  }finally{if(cap)m.api.closeFresh35OrdinaryAdmissionV2(cap,m.pool);await m.dispose()}
 }
});

test('first R3 current service binds historical installation, proven live epoch and the earliest expiry on one pool',async()=>{
 const m=await model({formal:true});let cap;
 try{
  const input=await m.putProof();
  cap=await m.api.admitFresh35OrdinaryPoolV2(m.pool,m.connection,input);
  const description=m.api.describeFresh35OrdinaryAdmissionV2(cap);
  assert.equal(description.postmasterStart,m.proof.physical.postmasterStart);
  assert.equal(description.sourceSetSha256,m.proof.sourceSetSha256);
  assert.equal(description.expiresAt,input.capacityExpiresAt);
  assert.equal(m.clients.length,1);assert.equal(m.clients[0].released,true);
  assert(m.api.modelWatchedPaths().includes(join(m.root,'installed','source.mjs')));
  assert.deepEqual(m.identityParams,[m.proof.runtimeLoginValidUntil,m.proof.runtimeLoginValidUntil]);
  assert(!m.calls.some(sql=>/GRANT|COMMIT/.test(sql)));
  await m.api.assertFresh35OrdinaryLeaseV2(cap,m.pool,m.client());
  m.api.setTime(input.capacityExpiresAt-1);
  await m.api.assertFresh35OrdinaryAdmissionCurrentV2(cap,m.pool);
  m.api.setTime(input.capacityExpiresAt);
  await assert.rejects(m.api.assertFresh35OrdinaryAdmissionCurrentV2(cap,m.pool),/ORDINARY_CURRENT_SERVICE_EXPIRED/);
  assert.equal(m.api.activeWatchers(),0);
 }finally{if(cap)m.api.closeFresh35OrdinaryAdmissionV2(cap,m.pool);await m.dispose()}
});

test('first R3 current service refuses R1 and mismatched target components before pool checkout',async()=>{
 const r1=Object.fromEntries(Object.entries(firstR3).map(([key,value])=>[key,typeof value==='string'
  ? value.replace('20261110','20261109').replace(/([_-])r3$/,'$1r1') : value]));
 const r2=Object.fromEntries(Object.entries(firstR3).map(([key,value])=>[key,typeof value==='string'?value.replace(/([_-])r3$/,'$1r2'):value]));
 const cases=[r1,r2,{database:r2.database},{runtime:r2.runtime},{workspaceDirectory:r2.workspaceDirectory},{database:r1.database},{workspaceDirectory:r1.workspaceDirectory},
  {admin:r1.admin},{owner:r1.owner},{controller:r1.controller},{runtime:r1.runtime},
  {host:'127.0.0.2'},{port:56792}];
 for(const proposal of cases){
  const m=await model({formal:true,proposal});
  try{
   const input=await m.putProof();
   await assert.rejects(m.api.admitFresh35OrdinaryPoolV2(m.pool,m.connection,input),/FIRST_R3_REQUIRED/);
   assert.equal(m.clients.length,0);
  }finally{await m.dispose()}
 }
});

test('first R3 current service rejects wrong protected bytes, closed fields, historical model and namespace before pool checkout',async()=>{
 const cases=[
  [m=>m.putProof().then(input=>({...input,sha256:'0'.repeat(64)})),/SHA_DIFFERS/],
  [m=>m.putProof(JSON.stringify(m.proof)+'\n'),/ENCODING_DIFFERS/],
  [m=>m.putProof(encodeProof(m.proof).replace(/^\{/,'{"checkedAt":1,')),/Duplicate JSON key/],
  [m=>{m.proof.extra=true;return m.putProof()},/FORMAT_REQUIRED/],
  [m=>{delete m.proof.previousStopTerminalSha256;return m.putProof()},/FORMAT_REQUIRED/],
  [m=>{m.proof.installationRecordSha256='0'.repeat(64);return m.putProof()},/PROVENANCE_DIFFERS/],
  [m=>{m.proof.requestKey=m.proof.requestKey.replace('r3-recovery','r1-recovery');return m.putProof()},/PROVENANCE_DIFFERS/],
  [m=>{m.proof.oldStopRequestKey=m.proof.oldStopRequestKey.replace('r3-recovery','r1-recovery');return m.putProof()},/PROVENANCE_DIFFERS/],
  [m=>{m.proof.runtimeRole='erp35_runtime_20261109_r1';return m.putProof()},/PROVENANCE_DIFFERS/],
  [m=>{m.proof.dataDirectory=m.proof.dataDirectory.replace('20261110-r3','20261109-r1');return m.putProof()},/PGDATA_DIFFERS/],
  [m=>{m.proof.dataDirectoryIdentity.extra=true;return m.putProof()},/PGDATA_DIFFERS/],
  [m=>{m.proof.sharedPostgresNamespace.container.name=m.proof.sharedPostgresNamespace.container.name.replace(/-recovery$/,'');return m.putProof()},/CARRIER_REQUIRED/],
  [m=>{m.proof.sharedPostgresNamespace.container.frontEndpoint.aliases=['model-app'];return m.putProof()},/ENDPOINT_REQUIRED/],
  [m=>{m.proof.physical.databaseOid='43';return m.putProof()},/PHYSICAL_DIFFERS/],
  [m=>{m.proof.physical.postmasterStart=m.t.physical.postmasterStart;return m.putProof()},/WINDOW_REQUIRED/],
  [m=>{m.proof.runtimeLoginValidUntil='infinity';return m.putProof()},/UTC_REQUIRED/],
  [m=>{m.api.replaceNamespace();return m.putProof()},/NAMESPACE_DIFFERS/],
  [m=>{m.api.changeHistoricalModel();return m.putProof()},/INSTALLED_MODEL_DIFFERS/],
 ];
 for(const [mutate,code] of cases){
  const m=await model({formal:true});
  try{
   const input=await mutate(m);
   await assert.rejects(m.api.admitFresh35OrdinaryPoolV2(m.pool,m.connection,input),code);
   assert.equal(m.clients.length,0);
  }finally{await m.dispose()}
 }
});

test('first R3 current service refuses live login or epoch drift and revokes a replaced proof',async()=>{
 for(const kind of ['login','epoch','file']){
  const m=await model({formal:true});let cap;
  try{
   const input=await m.putProof();
   cap=await m.api.admitFresh35OrdinaryPoolV2(m.pool,m.connection,input);
   if(kind==='login')m.setActualLifetime(m.t.ordinary.runtimeLoginValidUntil);
   if(kind==='epoch')m.row.postmasterStart=m.t.physical.postmasterStart;
   if(kind==='file')await writeFile(m.serviceFile+'.replacement',encodeProof(m.proof)).then(()=>rename(m.serviceFile+'.replacement',m.serviceFile));
   await assert.rejects(m.api.assertFresh35OrdinaryLeaseV2(cap,m.pool,m.client()),/PHYSICAL_OR_LOGIN_DIFFERS|CURRENT_SERVICE_CHANGED|ACTIVE_SAME_POOL_REQUIRED/);
   assert.equal(m.api.activeWatchers(),0);
  }finally{if(cap)m.api.closeFresh35OrdinaryAdmissionV2(cap,m.pool);await m.dispose()}
 }
});

test('new postmaster, wrong physical identity, ordinary role or endpoint invalidates the existing startup proof',async()=>{
 for(const delta of [{postmasterStart:'RESTARTED'},{systemIdentifier:'999'},{databaseOid:'99'},{serverPort:1111},{sessionUser:'owner'},{memberships:[[role,true,false,true]]},{lifetimeMatches:false},{ordinaryAttributes:false}]){
  const m=await model();let cap;try{cap=await m.api.admitFresh35OrdinaryPoolV2(m.pool,m.connection);Object.assign(m.row,delta);await assert.rejects(()=>m.api.assertFresh35OrdinaryLeaseV2(cap,m.pool,m.client()),/PHYSICAL_OR_LOGIN_DIFFERS/);assert.throws(()=>m.api.describeFresh35OrdinaryAdmissionV2(cap),/ACTIVE_ADMISSION/);}finally{if(cap)m.api.closeFresh35OrdinaryAdmissionV2(cap,m.pool);await m.dispose();}
 }
});
test('record/source changes revoke startup proof; failures roll back and release the original lease',async()=>{
 for(const kind of ['record','source','catalog']){
  const m=await model();let cap;try{
   if(kind==='catalog'){m.fail('catalog');await assert.rejects(()=>m.api.admitFresh35OrdinaryPoolV2(m.pool,m.connection),/MODEL_CATALOG_ERROR/);assert.equal(m.calls.at(-1),'ROLLBACK');assert.equal(m.clients[0].released,true);continue;}
   cap=await m.api.admitFresh35OrdinaryPoolV2(m.pool,m.connection);await writeFile(kind==='record'?m.recordPath:m.hostPath,'CHANGED MODEL SOURCE');
   if(kind==='source')await new Promise(resolve=>setTimeout(resolve,30));
   await assert.rejects(()=>m.api.assertFresh35OrdinaryAdmissionCurrentV2(cap,m.pool),/ORDINARY_|PROTECTED_RECORD_/);assert.throws(()=>m.api.describeFresh35OrdinaryAdmissionV2(cap),/ACTIVE_ADMISSION/);
  }finally{if(cap)m.api.closeFresh35OrdinaryAdmissionV2(cap,m.pool);await m.dispose();}
 }
});
test('unprotected JSON capability is rejected by real ordinary entrypoints without a database call',async()=>{
 const fake={profile:'FRESH35_ORDINARY_POOL_ADMISSION_V2'};assert.throws(()=>real.describeFresh35OrdinaryAdmissionV2(fake),/ACTIVE_ADMISSION/);await assert.rejects(()=>real.assertFresh35OrdinaryAdmissionCurrentV2(fake,{}),/SAME_POOL/);
 let connected=false;await assert.rejects(()=>real.admitFresh35OrdinaryPoolV2({async connect(){connected=true}}, {host:'postgres',port:5432,database:'unknown',user:'unknown'}),/PROTECTED_RECORD|ORDINARY_RUNTIME_REQUIRED/);assert.equal(connected,false);
});

test('F01: loader-verified bytes cannot acquire a later record baseline; startup replacements and cleanup races never return a capability',async()=>{
 for(const stage of ['validate-replace','validate-overwrite','validate-delete','after-watch-replace','release-replace','release-error']){
  const m=await model();try{m.api.setSwap(stage);await assert.rejects(()=>m.api.admitFresh35OrdinaryPoolV2(m.pool,m.connection),/PROTECTED_RECORD_|ENOENT|ORDINARY_|MODEL_RELEASE_ERROR/);assert.equal(m.api.activeWatchers(),0,stage+' releases every watcher');if(stage.startsWith('release-'))assert.equal(m.clients[0].released,true);else assert.equal(m.clients.length,0,stage+' rejected before connection acquisition');}finally{await m.dispose();}
 }
});


test('synthetic V1 admission uses same real-body pool capability with exact endpoint, finite lifetime and original window',async()=>{
 const m=await model({synthetic:true});let cap;
 try{cap=await m.api.admitFresh35SyntheticOrdinaryPoolV1(m.pool,m.connection);const d=m.api.describeFresh35OrdinaryAdmissionV2(cap);assert.equal(d.purpose,'SYNTHETIC_ISOLATED_ORDINARY_V1');assert.equal(d.database,m.connection.database);assert.equal(m.clients.length,1);assert(m.calls[0].includes('observedLoginValidUntil'));assert(!m.calls.some(s=>/GRANT|COMMIT/.test(s)));assert.equal(m.clients[0].released,true);
 await m.api.assertFresh35OrdinaryLeaseV2(cap,m.pool,m.client());await assert.rejects(()=>m.api.assertFresh35OrdinaryLeaseV2(cap,{},m.client()),/SAME_POOL/);
 assert.throws(()=>real.describeFresh35OrdinaryAdmissionV2(cap),/ACTIVE_ADMISSION/);m.api.expire();await assert.rejects(()=>m.api.assertFresh35OrdinaryAdmissionCurrentV2(cap,m.pool),/WINDOW_EXPIRED/);assert.equal(m.api.activeWatchers(),0);
 }finally{if(cap)m.api.closeFresh35OrdinaryAdmissionV2(cap,m.pool);await m.dispose()}
});
test('synthetic ordinary rejects non-V1 record, bad real identity/lifetime/membership, missing pg_control access and record races',async()=>{
 const prod=await model();try{await assert.rejects(()=>prod.api.admitFresh35SyntheticOrdinaryPoolV1(prod.pool,prod.connection),/SYNTHETIC_V1_RECORD_REQUIRED/);assert.equal(prod.clients.length,0)}finally{await prod.dispose()}
 for(const delta of [{postmasterStart:'RESTARTED'},{serverAddress:'172.20.0.4'},{serverPort:5432},{sessionUser:'owner'},{memberships:[[role,false,true,true]]},{lifetimeMatches:false},{observedLoginValidUntil:'infinity'},{observedLoginValidUntil:'2100-01-01T00:00:00Z'}]){
  const m=await model({synthetic:true});try{Object.assign(m.row,delta);await assert.rejects(()=>m.api.admitFresh35SyntheticOrdinaryPoolV1(m.pool,m.connection),/PHYSICAL_OR_LOGIN_DIFFERS/);assert.equal(m.api.activeWatchers(),0);assert(m.clients.every(c=>c.released))}finally{await m.dispose()}
 }
 for(const failure of ['identity','catalog']){const m=await model({synthetic:true});try{m.fail(failure);await assert.rejects(()=>m.api.admitFresh35SyntheticOrdinaryPoolV1(m.pool,m.connection),/MODEL_/);assert.equal(m.api.activeWatchers(),0);assert(m.clients.every(c=>c.released))}finally{await m.dispose()}}
 for(const stage of ['validate-replace','after-watch-replace','release-replace','release-error']){const m=await model({synthetic:true});try{m.api.setSwap(stage);await assert.rejects(()=>m.api.admitFresh35SyntheticOrdinaryPoolV1(m.pool,m.connection),/PROTECTED_RECORD_|ORDINARY_|MODEL_RELEASE_ERROR/);assert.equal(m.api.activeWatchers(),0)}finally{await m.dispose()}}
});


test('synthetic capability expires at observed LOGIN cutoff even during an already borrowed transaction',async()=>{
 for(const [check,offset] of ['current','describe','lease'].flatMap(check=>[0,1].map(offset=>[check,offset]))){
  const m=await model({synthetic:true});let cap;const lease=m.client();
  try{
   cap=await m.api.admitFresh35SyntheticOrdinaryPoolV1(m.pool,m.connection);
   await m.api.assertFresh35OrdinaryLeaseV2(cap,m.pool,lease);await lease.query('BEGIN ISOLATION LEVEL READ COMMITTED');
   const cutoff=Date.parse(m.row.observedLoginValidUntil),d=m.api.describeFresh35OrdinaryAdmissionV2(cap);
   m.api.setTime(cutoff-1);await m.api.assertFresh35OrdinaryAdmissionCurrentV2(cap,m.pool);
   m.api.setTime(cutoff+offset);assert.equal(lease.getTransactionStatus(),'T');
   if(check==='describe')assert.throws(()=>m.api.describeFresh35OrdinaryAdmissionV2(cap),/WINDOW_EXPIRED/);
   else if(check==='lease'){await lease.query('ROLLBACK');await assert.rejects(()=>m.api.assertFresh35OrdinaryLeaseV2(cap,m.pool,lease),/WINDOW_EXPIRED/);}
   else await assert.rejects(()=>m.api.assertFresh35OrdinaryAdmissionCurrentV2(cap,m.pool),/WINDOW_EXPIRED/);
   assert.equal(m.api.activeWatchers(),0);assert.throws(()=>m.api.describeFresh35OrdinaryAdmissionV2(cap),/ACTIVE_ADMISSION/);
   assert.equal(d.expiresAt,cutoff,'Public synthetic expiry is the effective earlier deadline');
  }finally{await lease.query('ROLLBACK');if(cap)m.api.closeFresh35OrdinaryAdmissionV2(cap,m.pool);lease.release(true);await m.dispose();}
 }
});

test('synthetic ordinary watches fixed readable network proof inode without watching its root0711 parent and revokes on replace (OS/watch model)',async()=>{
 const missing=await model({synthetic:true});try{await rm(missing.networkPath);await assert.rejects(()=>missing.api.admitFresh35SyntheticOrdinaryPoolV1(missing.pool,missing.connection),/ENOENT/);assert.equal(missing.clients.length,0);assert.equal(missing.api.activeWatchers(),0)}finally{await missing.dispose()}
 const m=await model({synthetic:true});let cap;
 try{
  cap=await m.api.admitFresh35SyntheticOrdinaryPoolV1(m.pool,m.connection);
  const watched=m.api.modelWatchedPaths();assert(watched.includes(m.networkPath));assert(!watched.includes(m.networkWorkspace),'root0711 parent is traversable but must not be opened as a directory watcher');
  await writeFile(m.networkPath+'.new','SYNTHETIC REPLACEMENT',{mode:0o444});await rename(m.networkPath+'.new',m.networkPath);await new Promise(r=>setTimeout(r,35));
  await assert.rejects(()=>m.api.assertFresh35OrdinaryAdmissionCurrentV2(cap,m.pool),/ACTIVE_SAME_POOL/);assert.equal(m.api.activeWatchers(),0);
 }finally{if(cap)m.api.closeFresh35OrdinaryAdmissionV2(cap,m.pool);await m.dispose()}
});

test('synthetic non-listable authority keeps readable record inode watching and revokes on overwrite rename unlink replacement and watcher error',async()=>{
 for(const change of ['overwrite','rename','unlink','replace','watch-error']){
  const m=await model({synthetic:true,recordParentPrivate:true});let cap;
  try{
   cap=await m.api.admitFresh35SyntheticOrdinaryPoolV1(m.pool,m.connection);
   const paths=m.api.modelWatchedPaths();assert.equal(paths[0],m.recordPath);assert(paths.includes(m.recordPath));assert(!paths.includes(join(m.root,'authority')));assert(paths.includes(m.networkPath));assert(!paths.includes(m.networkWorkspace),'bootstrap root0711 parent remains unwatched');assert(paths.includes(m.hostPath));
   const watcher=m.api.firstWatcher();assert(watcher);
   if(change==='watch-error')watcher.emit('error',Error('MODEL_REAL_WATCHER_ERROR'));
   else{
    const event=once(watcher,'change',{signal:AbortSignal.timeout(2000)});
    if(change==='overwrite')await writeFile(m.recordPath,'CHANGED SAME INODE');
    else if(change==='rename')await rename(m.recordPath,m.recordPath+'.moved');
    else if(change==='unlink')await unlink(m.recordPath);
    else{await writeFile(m.recordPath+'.replacement','CHANGED RECORD GENERATION');await rename(m.recordPath+'.replacement',m.recordPath);}
    await event;
   }
   assert.equal(m.api.activeWatchers(),0,change+' closes all watchers at invalidation');
   assert.throws(()=>m.api.describeFresh35OrdinaryAdmissionV2(cap),/ACTIVE_ADMISSION/);
   const count=m.calls.length,clients=m.clients.length;
   await assert.rejects(()=>m.api.assertFresh35OrdinaryAdmissionCurrentV2(cap,m.pool),/ACTIVE_SAME_POOL/);
   await assert.rejects(()=>m.api.assertFresh35OrdinaryLeaseV2(cap,m.pool,m.clients[0]),/ACTIVE_SAME_POOL/);
   await assert.rejects(()=>m.api.admitFresh35SyntheticOrdinaryPoolV1(m.pool,m.connection),/EXCLUSIVE_STARTUP/);
   assert.equal(m.calls.length,count);assert.equal(m.clients.length,clients,'revoked pool does not reacquire or silently admit');
  }finally{if(cap)m.api.closeFresh35OrdinaryAdmissionV2(cap,m.pool);await m.dispose();}
 }
});
test('synthetic non-listable authority retains exact startup record generation checks and closes failure resources',async()=>{
 for(const stage of ['validate-replace','validate-delete','after-watch-replace','release-replace','release-error']){
  const m=await model({synthetic:true,recordParentPrivate:true});
  try{m.api.setSwap(stage);await assert.rejects(()=>m.api.admitFresh35SyntheticOrdinaryPoolV1(m.pool,m.connection),/PROTECTED_RECORD_|ENOENT|ORDINARY_|MODEL_RELEASE_ERROR/);assert.equal(m.api.activeWatchers(),0);assert(m.clients.every(c=>c.released));await assert.rejects(()=>m.api.admitFresh35SyntheticOrdinaryPoolV1(m.pool,m.connection),/EXCLUSIVE_STARTUP/);}
  finally{await m.dispose();}
 }
});
test('production non-listable authority still fails its directory watch without widening the synthetic exception',async()=>{
 const m=await model({recordParentPrivate:true});
 try{await assert.rejects(()=>m.api.admitFresh35OrdinaryPoolV2(m.pool,m.connection),e=>e.code==='EACCES');assert(m.api.modelWatchedPaths().includes(join(m.root,'authority')));assert.equal(m.clients.length,0);assert.equal(m.api.activeWatchers(),0);}
 finally{await m.dispose();}
});

// The fixed record/catalog I/O above is an explicit OS model; the startup,
// historical-model selection, pool ownership and invalidation body is real.
test('admin154 ordinary startup selects its distinct catalog and retains the predecessor and current epoch on the same pool',async()=>{
 const m=await model({formal:true,normal:true,admin154:true});let cap;
 try{
  const input={...await m.putProof(),admin154SuccessorSha256:'d'.repeat(64)};
  cap=await m.api.admitFresh35OrdinaryPoolV2(m.pool,m.connection,input);
  assert.deepEqual(m.api.sourceLoads(),{base:0,successor:1});assert.equal(m.clients.length,1);
  const d=m.api.describeFresh35OrdinaryAdmissionV2(cap);assert.equal(d.recordSha256,m.proof.installationRecordSha256);assert.equal(d.sourceSetSha256,m.proof.sourceSetSha256);
  assert.equal(d.admin154Successor.recordSha256,input.admin154SuccessorSha256);assert.equal(d.postmasterStart,m.proof.physical.postmasterStart);
  assert.equal(m.api.expectedSuccessor().physical.postmasterStart,m.proof.physical.postmasterStart);assert.equal(m.api.expectedSuccessor().successor.modelSha256,'new-model');
  await m.api.assertFresh35OrdinaryLeaseV2(cap,m.pool,m.client());
  await writeFile(m.successorFile,'CHANGED SUCCESSOR');await assert.rejects(m.api.assertFresh35OrdinaryAdmissionCurrentV2(cap,m.pool),/SUCCESSOR_CHANGED|ACTIVE_SAME_POOL/);assert.equal(m.api.activeWatchers(),0);
 }finally{if(cap)m.api.closeFresh35OrdinaryAdmissionV2(cap,m.pool);await m.dispose()}
});
test('admin154 ordinary selection refuses missing successor and changed predecessor model without fallback or checkout',async()=>{
 for(const fault of ['missing','model']){
  const m=await model({formal:true,normal:true,admin154:true});try{
   if(fault==='missing')m.api.omitSuccessor();else m.api.changeHistoricalModel();
   await assert.rejects(m.api.admitFresh35OrdinaryPoolV2(m.pool,m.connection,{...await m.putProof(),admin154SuccessorSha256:'d'.repeat(64)}),/MODEL_SUCCESSOR_REQUIRED|INSTALLED_MODEL_DIFFERS/);
   assert.deepEqual(m.api.sourceLoads(),{base:0,successor:1});assert.equal(m.clients.length,0);assert.equal(m.api.activeWatchers(),0);
  }finally{await m.dispose()}
 }
});

async function currentImportOrdinary(){
 const m=await model({formal:true,normal:true,compactZero:true});
 m.proof.requestKey=postBackupKey;
 m.proof.sharedPostgresNamespace.creationOperationId=postBackupKey;
 m.proof.sharedPostgresNamespace.container.name=postBackupContainer;
 return m;
}

test('current import service20 admits the exact historical SQL38 record and separately verifies the running catalog',async()=>{
 const m=await currentImportOrdinary();let cap;
 try{
  const successorSha256=await m.putCompactRecord();
  assert.equal(successorSha256,'d18f80cec591b3740f7aeceb14f1148bdea4ce867feba4e5ff3465dbdb8d231e');
  m.proof.requestKey=m.proof.sharedPostgresNamespace.creationOperationId='t45-first-r3-native-service-start-20261112-09';
  m.proof.sharedPostgresNamespace.container.name='t45-fresh35-first-production-20261110-r3-service-09';
  await assert.rejects(m.api.admitFresh35CompactZeroOrdinaryPoolV2({...m.pool},m.connection,await m.putProof(),m.parentPins,successorSha256),/SERVICE_PROVENANCE_DIFFERS/);
  assert.equal(m.clients.length,0);
  m.proof.requestKey=m.proof.sharedPostgresNamespace.creationOperationId=postBackupKey;
  m.proof.sharedPostgresNamespace.container.name=postBackupContainer;
  const input=await m.putProof();
  await assert.rejects(m.api.checkCurrentService(input,false),/SERVICE_PROVENANCE_DIFFERS/);
  await assert.rejects(m.api.checkCurrentService(input,true),/SERVICE_PROVENANCE_DIFFERS/);
  cap=await m.api.admitFresh35CompactZeroOrdinaryPoolV2(m.pool,m.connection,input,m.parentPins,successorSha256);
  const description=m.api.describeFresh35OrdinaryAdmissionV2(cap);
  assert.deepEqual(description.compactZeroSuccessor,{
   recordSha256:successorSha256,sourceSetSha256:m.installed38.successor.sourceSetSha256,catalogSpecSha256:m.installed38.successor.catalogSpecSha256
  });
  assert.equal(description.postmasterStart,m.proof.physical.postmasterStart);
  assert.equal(m.clients.length,1);
  assert.deepEqual(m.identityParams,[null,null]);
  assert.equal(m.calls.filter(sql=>sql==='MODEL_OBSERVATION').length,1);
  assert.equal(m.calls.at(-1),'ROLLBACK');
  await m.api.assertFresh35OrdinaryLeaseV2(cap,m.pool,m.client());
 }finally{if(cap)m.api.closeFresh35OrdinaryAdmissionV2(cap,m.pool);await m.dispose()}
});

test('formal generation admits the exact later SQL38 lineage, independently of the capacity deadline',async()=>{
 const m=await currentImportOrdinary();let cap;
 try {
  const record38RecordSha256=await m.putCompactRecord();
  const {container}=m.proof.sharedPostgresNamespace;
  Object.assign(m.proof,{
   format:'FRESH35_PRODUCTION_GENERATION_V1', requestKey:'synthetic-formal-generation',
   previousCleanStopReceiptSha256:'a'.repeat(64),admin154RecordSha256:m.parentPins.sha256,
   record38Sha256:record38RecordSha256,backupReceiptSha256:'b'.repeat(64),restorationReceiptSha256:'c'.repeat(64),
   sharedPostgresNamespace:{container,creationOperationId:'synthetic-formal-generation'},
   owner:{linuxBootId:'11111111-2222-3333-4444-555555555555',pid:50,startTicks:'12'}
  });
  let observed;
  const admission={admin154RecordSha256:m.parentPins.sha256,record38Sha256:record38RecordSha256,async bind(value){observed=value}};
  const input=await m.putProof();
  await assert.rejects(m.api.admitFresh35CompactZeroOrdinaryPoolV2({...m.pool},m.connection,input,m.parentPins,record38RecordSha256),/SERVICE_FORMAT_REQUIRED/);
  await assert.rejects(m.api.admitFresh35CompactZeroOrdinaryPoolV2({...m.pool},m.connection,input,m.parentPins,record38RecordSha256,
    {...admission,record38Sha256:'0'.repeat(64)}),/PRODUCTION_GENERATION_LINEAGE_DIFFERS/);
  assert.equal(m.clients.length,0);
  cap=await m.api.admitFresh35CompactZeroOrdinaryPoolV2(m.pool,m.connection,input,m.parentPins,record38RecordSha256,admission);
  assert.deepEqual(observed,{owner:m.proof.owner,postgres:{containerId:container.id,startedAt:container.startedAt,
    postmasterStart:m.proof.physical.postmasterStart},checkedAt:m.proof.checkedAt});
  assert.equal(m.api.describeFresh35OrdinaryAdmissionV2(cap).expiresAt,undefined);
  assert.equal(m.api.describeFresh35OrdinaryAdmissionV2(cap).ordinaryCatalog.routineCount,166);
  const before=m.calls.length;
  await assert.rejects(m.api.assertFresh35OrdinaryLeaseV2(cap,m.pool,m.client(),
    async()=>{throw Error('Synthetic owner CLOSED');}),/owner CLOSED/);
  assert.equal(m.calls.length,before,'Owner CLOSED prevents physical identity SQL');
  m.api.setTime(input.capacityExpiresAt+1);
  await m.api.assertFresh35OrdinaryLeaseV2(cap,m.pool,m.client());
  m.proof.checkedAt--;await m.putProof();
  await assert.rejects(m.api.assertFresh35OrdinaryAdmissionCurrentV2(cap,m.pool),/CHANGED|ACTIVE_SAME_POOL/);
 }finally{if(cap)m.api.closeFresh35OrdinaryAdmissionV2(cap,m.pool);await m.dispose()}
});

test('current import service20 rejects changed historical source, catalog, model, patch, parent and physical binding',async()=>{
 for(const [change,reason] of [
  [m=>{m.installed38.successor.sourceSetSha256=running38Catalog.sourceSetSha256},/COMPACT_ZERO_SOURCE_OR_CATALOG_DIFFERS/],
  [m=>{m.installed38.successor.catalogSpecSha256=running38Catalog.catalogSpecSha256},/COMPACT_ZERO_SOURCE_OR_CATALOG_DIFFERS/],
  [m=>{m.installed38.successor.sourceSetSha256='ae9ac401ab79d478795cebaf2b85852e9f40d9c46fc790c6b638dc910221c3ac'},/COMPACT_ZERO_SOURCE_OR_CATALOG_DIFFERS/],
  [m=>{m.installed38.successor.catalogSpecSha256='e58da68eeb676f71e713c3f80e7b5b9662689a2be7397d7807addb38b5ebc800'},/COMPACT_ZERO_SOURCE_OR_CATALOG_DIFFERS/],
  [m=>{m.installed38.successor.sourceSetSha256='ceaa79f578eb7ba033daad64d9ae0e54af9a612c102b40dd6e810c3f5eb27c2c'},/COMPACT_ZERO_SOURCE_OR_CATALOG_DIFFERS/],
  [m=>{m.installed38.successor.catalogSpecSha256='5df8fb17a050e1e449e6dd6827ea0e28d08a0b8cf3b734e0f8b6ae52cfce607f'},/COMPACT_ZERO_SOURCE_OR_CATALOG_DIFFERS/],
  [m=>{m.installed38.successor.sourceSetSha256='e11609061181457b7cd012a32d0b44a5d764586ee2d5353e62ce82f297db16bd'},/COMPACT_ZERO_SOURCE_OR_CATALOG_DIFFERS/],
  [m=>{m.installed38.successor.catalogSpecSha256='fa5b53963510566921827476e21122efc2a8ac381769fcc5b22f8c3f4b4c58cf'},/COMPACT_ZERO_SOURCE_OR_CATALOG_DIFFERS/],
  [m=>{m.installed38.successor.modelSha256='0'.repeat(64)},/COMPACT_ZERO_SOURCE_OR_CATALOG_DIFFERS/],
  [m=>{m.installed38.successor.patchSqlSha256='0'.repeat(64)},/COMPACT_ZERO_SOURCE_OR_CATALOG_DIFFERS/],
  [m=>{m.installed38.predecessor.catalogSha256='0'.repeat(64)},/COMPACT_ZERO_PARENT_DIFFERS/],
  [m=>{m.installed38.physical.databaseOid='43'},/COMPACT_ZERO_PHYSICAL_EPOCH_DIFFERS/],
  [m=>{m.installed38.physical.postmasterStart=m.proof.physical.postmasterStart},/POST_BACKUP_ORDINARY_EPOCH_REQUIRED/],
  [m=>{m.proof.requestKey=m.proof.sharedPostgresNamespace.creationOperationId='t45-first-r3-native-service-start-20261111-05';
       m.proof.sharedPostgresNamespace.container.name='t45-fresh35-first-production-20261110-r3-service-05'},/SERVICE_PROVENANCE_DIFFERS/]
 ]){
  const m=await currentImportOrdinary();
  try{
   const originalRecord=structuredClone(m.installed38);
   change(m);
   const recordChanged=JSON.stringify(originalRecord)!==JSON.stringify(m.installed38);
   // Retain the native field-validation assertions as well as the current
   // entrypoint's earlier immutable-record refusal. Equal-epoch strictness
   // remains covered by the formal-generation case below.
   if(recordChanged&&!reason.test('POST_BACKUP_ORDINARY_EPOCH_REQUIRED'))assert.throws(()=>validateFresh35CompactZeroRecord(m.installed38,{
    predecessor:originalRecord.predecessor,successor:originalRecord.successor,
    physical:{...originalRecord.physical,postmasterStart:m.proof.physical.postmasterStart},owner:m.t.proposal.owner
   }),reason);
   await assert.rejects(m.api.admitFresh35CompactZeroOrdinaryPoolV2(m.pool,m.connection,await m.putProof(),m.parentPins,await m.putCompactRecord()),recordChanged?/COMPACT_ZERO_IMPORT_LINEAGE_REQUIRED/:reason);
   assert.equal(m.clients.length,0);
  }finally{await m.dispose()}
 }
});

test('formal generation retains the strict SQL38 receipt-before-current-epoch rejection',async()=>{
 const m=await currentImportOrdinary();
 try{
  m.installed38.physical.postmasterStart=m.proof.physical.postmasterStart;
  const record38Sha256=await m.putCompactRecord(),{container}=m.proof.sharedPostgresNamespace;
  Object.assign(m.proof,{
   format:'FRESH35_PRODUCTION_GENERATION_V1',requestKey:'synthetic-same-epoch-generation',
   previousCleanStopReceiptSha256:'a'.repeat(64),admin154RecordSha256:m.parentPins.sha256,record38Sha256,
   backupReceiptSha256:'b'.repeat(64),restorationReceiptSha256:'c'.repeat(64),
   sharedPostgresNamespace:{container,creationOperationId:'synthetic-same-epoch-generation'},
   owner:{linuxBootId:'11111111-2222-3333-4444-555555555555',pid:50,startTicks:'12'}
  });
  const generation={admin154RecordSha256:m.parentPins.sha256,record38Sha256,async bind(){}};
  await assert.rejects(m.api.admitFresh35CompactZeroOrdinaryPoolV2(m.pool,m.connection,await m.putProof(),m.parentPins,record38Sha256,generation),/POST_BACKUP_ORDINARY_EPOCH_REQUIRED/);
  assert.equal(m.clients.length,0);assert.equal(m.api.activeWatchers(),0);
 }finally{await m.dispose()}
});

test('current import service20 rejects crossed pairs, wrong namespace, expired capacity and other databases',async()=>{
 for(const [change,reason,clients] of [
  [m=>{m.proof.sharedPostgresNamespace.container.name='t45-fresh35-first-production-20261110-r3-service-05'},/SERVICE_CARRIER_REQUIRED/,0],
  [m=>{m.proof.requestKey=m.proof.sharedPostgresNamespace.creationOperationId='t45-first-r3-native-service-start-20261111-09'},/SERVICE_PROVENANCE_DIFFERS/,0],
  [m=>{m.proof.sharedPostgresNamespace.container.networkNamespace.inode=9},/SERVICE_NAMESPACE_DIFFERS/,0],
  [(m,input)=>{input.capacityExpiresAt=m.now},/SERVICE_WINDOW_REQUIRED/,0],
  [m=>{m.connection.database='other_db'},/ORDINARY_CONNECTION_DIFFERS/,0],
  [m=>{m.row.database='other_db'},/ORDINARY_PHYSICAL_OR_LOGIN_DIFFERS/,1],
  [m=>{m.row.postmasterStart=m.installed38.physical.postmasterStart},/ORDINARY_PHYSICAL_OR_LOGIN_DIFFERS/,1],
  [m=>{m.fail('catalog')},/MODEL_CATALOG_ERROR/,1]
 ]){
  const m=await currentImportOrdinary();
  try{
   const input=await m.putProof();
   change(m,input);
   input.sha256=(await m.putProof()).sha256;
   await assert.rejects(m.api.admitFresh35CompactZeroOrdinaryPoolV2(m.pool,m.connection,input,m.parentPins,await m.putCompactRecord()),reason);
   assert.equal(m.clients.length,clients);
   assert(m.clients.every(client=>client.released));
   assert.equal(m.api.activeWatchers(),0);
  }finally{await m.dispose()}
 }
});

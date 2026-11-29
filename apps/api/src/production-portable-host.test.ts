import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { createProductionRequestHandler } from './production-application-host.ts';
import { parseProductionRuntimeConfiguration, parseProductionRuntime35Configuration, productionRuntime35HostConfiguration, PRIVATE_STAGE_ORIGIN, PRODUCTION_PUBLIC_ORIGIN } from './production-provider-composition.ts';

function input(root: string) {
  return {
    schemaVersion: 1, profile: 'source-confirmed-native-v1', documentCommands: 'DISABLED',
    publicOrigin: PRIVATE_STAGE_ORIGIN, http: {host:'0.0.0.0',port:3000,acceptedHosts:['localhost:18443']},
    assets:{root,entry:'index.html'}, build:{sourceCommit:'a'.repeat(40),buildId:'stage-123'},
    postgres:{ target:{host:'never-connected.invalid',port:5432,database:'demo_8877_stage_longterm',
      user:'njstage_app',password:'TEST-ONLY',ssl:false}, max:1,maxPendingAcquisitions:1,
      connectionTimeoutMillis:1000,acquisitionTimeoutMillis:1000,queryTimeoutMillis:1100,statementTimeoutMillis:900,
      lockTimeoutMillis:800,idleInTransactionTimeoutMillis:1000,idlePoolTimeoutMillis:1000,disposeGraceMillis:0,disposeTimeoutMillis:1000 },
    authentication:{sessionTtlSeconds:900,policy:'source-confirmed-v1',passwordWork:{maxConcurrent:1,maxAnonymous:1,retryAfterSeconds:1},
      loginAdmission:{global:{burst:10,tokens:10,intervalMillis:1000},source:{burst:10,tokens:10,intervalMillis:1000},
      sourceAccount:{burst:10,tokens:10,intervalMillis:1000},entryTtlMillis:1000,maxEntries:100,maxRetryAfterSeconds:1}}
  };
}

test('private stage runtime is constrained to its own read-only host and database',()=>{
  const c=input('/not-used');
  assert.equal(parseProductionRuntimeConfiguration(c).publicOrigin, PRIVATE_STAGE_ORIGIN);
  assert.throws(()=>parseProductionRuntimeConfiguration({...c,http:{...c.http,acceptedHosts:[new URL(PRODUCTION_PUBLIC_ORIGIN).host]}}));
  assert.throws(()=>parseProductionRuntimeConfiguration({...c,postgres:{...c.postgres,target:{...c.postgres.target,database:'erp'}}}));
  assert.throws(()=>parseProductionRuntimeConfiguration({...c,documentCommands:'NATIVE_RUNTIME'}));
});

test('Exact35 private stage admits only its separate host, native database and login',()=>{
  const base=input('/not-used');
  const stage={
    ...base, profile:'source-confirmed-native-exact35-v1', documentCommands:'NATIVE_RUNTIME',
    postgres:{...base.postgres,target:{...base.postgres.target,host:'127.0.0.1'}},
    productMedia:{root:'/private/stage-media', rootKey:'stage'},
  };
  const config=parseProductionRuntime35Configuration(stage,true);
  const host=productionRuntime35HostConfiguration(config,true);
  assert.equal(host.publicOrigin,PRIVATE_STAGE_ORIGIN);
  assert.deepEqual(host.postgres.target,stage.postgres.target);
  assert.throws(()=>parseProductionRuntime35Configuration(stage));
  assert.throws(()=>parseProductionRuntimeConfiguration(host));
  assert.equal(parseProductionRuntimeConfiguration(host,true).publicOrigin,PRIVATE_STAGE_ORIGIN);
  for (const rejected of [
    {...stage,profile:'source-confirmed-native-exact35-production-v2'},
    {...stage,publicOrigin:PRODUCTION_PUBLIC_ORIGIN}, {...stage,staffMaintenance:true},
    {...stage,http:{...stage.http,acceptedHosts:['localhost:18443','naijue-server']}},
    ...[{database:'erp_prod'},{user:'erp35_runtime_20261110_r3'},{host:'172.17.0.2'},{ssl:{rejectUnauthorized:true}}]
      .map(target=>({...stage,postgres:{...stage.postgres,target:{...stage.postgres.target,...target}}})),
  ]) {
    assert.throws(()=>parseProductionRuntime35Configuration(rejected,true));
  }
});

test('stage homepage revalidates and API fingerprint matches the same build',async()=>{
  const root=await mkdtemp(path.join(await realpath(tmpdir()),'naijue-portable-'));
  try {
    await writeFile(path.join(root,'index.html'),'<!doctype html>');
    const api={trustedOrigin:PRIVATE_STAGE_ORIGIN,app:{server:{listening:false},routing(_req:IncomingMessage,res:ServerResponse){
      res.writeHead(200,{'cache-control':'no-store'});res.end('example');
    }},async close(){}};
    const stage=input(root);
    const configuration=parseProductionRuntimeConfiguration({
      ...stage,documentCommands:'NATIVE_RUNTIME',
      postgres:{...stage.postgres,target:{...stage.postgres.target,host:'127.0.0.1'}},
    },true);
    const handle=await createProductionRequestHandler({api:api as never,configuration,privateStage:true});
    function request(url:string, host='localhost:18443') {
      const headers:Record<string,unknown>={};let status=0;
      handle({url,method:'GET',headers:{host}} as IncomingMessage, {
        setHeader(key:string,value:string){headers[key]=value;},writeHead(code:number,values:Record<string,unknown>){status=code;Object.assign(headers,values);},end(){}
      } as unknown as ServerResponse);
      return {status,headers};
    }
    const home=request('/'), apiReply=request('/api/auth/session');
    for(const result of [home, apiReply]) {
      assert.equal(result.status,200);
      assert.equal(result.headers['cache-control'],'no-store');
      assert.equal(result.headers['x-naijue-build'],'stage-123');
    }
    assert.equal(request('/',new URL(PRODUCTION_PUBLIC_ORIGIN).host).status,400);
  } finally { await rm(root,{recursive:true,force:true}); }
});

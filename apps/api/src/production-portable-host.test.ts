import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { createProductionRequestHandler } from './production-application-host.ts';
import { parseProductionRuntimeConfiguration, PRIVATE_STAGE_ORIGIN, PRODUCTION_PUBLIC_ORIGIN } from './production-provider-composition.ts';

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

test('stage homepage revalidates and API fingerprint matches the same build',async()=>{
  const root=await mkdtemp(path.join(await realpath(tmpdir()),'naijue-portable-'));
  try {
    await writeFile(path.join(root,'index.html'),'<!doctype html>');
    const api={trustedOrigin:PRIVATE_STAGE_ORIGIN,app:{server:{listening:false},routing(_req:IncomingMessage,res:ServerResponse){
      res.writeHead(200,{'cache-control':'no-store'});res.end('example');
    }},async close(){}};
    const handle=await createProductionRequestHandler({api:api as never,configuration:parseProductionRuntimeConfiguration(input(root))});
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

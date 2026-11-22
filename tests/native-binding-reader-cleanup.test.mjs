/** Scripted reader subprocess and synthetic pinned files; no Python or import runs. */
import test from 'node:test';import assert from 'node:assert/strict';
import childProcess from 'node:child_process';import {syncBuiltinESMExports} from 'node:module';
import {EventEmitter} from 'node:events';import {PassThrough} from 'node:stream';
import {mkdtemp,writeFile,rm} from 'node:fs/promises';import {join} from 'node:path';import {tmpdir} from 'node:os';import {createHash} from 'node:crypto';
import {readTPlusHall26,readTPlusWarehouseHall26} from '../scripts/import-v3/prepare-native-bindings.mjs';
const hash=b=>createHash('sha256').update(b).digest('hex');
for(const kind of ['HALL','WAREHOUSE'])for(const mode of ['projection-failure','reader-failure','startup-failure','truncated-failure','coverage-failure','success','pin-changed'])test(`${kind} reader retains projection diagnostics and verifies ${mode}`,async t=>{
 const root=await mkdtemp(join(tmpdir(),'native-reader-cleanup-'));
 try{
  async function pin(name,value){const path=join(root,name),bytes=Buffer.from(value);await writeFile(path,bytes);return[path,hash(bytes)];}
  const[source,sourceSha]=await pin('synthetic-source.xlsx','SYNTHETIC bytes, never passed to Python');
  const[decision,decisionSha]=await pin('decision.json',JSON.stringify({approval:true,halls:[],warehouses:[]}));
  const[bridge,bridgeSha]=await pin('bridge.json',JSON.stringify({records:[]}));
  const[single,singleSha]=await pin('single.json',JSON.stringify({'本次创建厅及销货版型补充':{creatorHall:{warehouseHallMappings:[]}}}));
  let killed=0,spawned=0;
  t.mock.method(childProcess,'spawn',()=>{
   spawned++;const child=new EventEmitter();child.stdout=new PassThrough();child.kill=signal=>{assert.equal(signal,'SIGTERM');killed++;setImmediate(()=>child.emit('close',null,'SIGTERM'));return true;};
   setImmediate(async()=>{
    if(mode==='startup-failure'){
     child.emit('error',Object.assign(Error('synthetic Python missing'),{code:'ENOENT'}));child.stdout.end();return;
    }
    if(mode==='truncated-failure'||mode==='coverage-failure'){
     child.stdout.end();setImmediate(()=>child.emit('close',mode==='truncated-failure'?1:0));return;
    }
    const sheet=kind==='HALL'?'营业厅':'仓库';
    const cells=kind==='HALL'?{0:{raw:'编码'},1:{raw:'名称'},2:{raw:'停用'}}:{0:{raw:'仓库编码'},1:{raw:'仓库名称'},8:{raw:'停用'}};
    if(mode==='projection-failure')cells[0].raw='SYNTHETIC WRONG HEADER';
    child.stdout.end(JSON.stringify({event:'row',sheet,excelRow:1,cells})+'\n'+JSON.stringify({event:'eof',sheet,rows:1})+'\n');
    if(mode!=='projection-failure'){
     if(mode==='pin-changed')await writeFile(source,'SYNTHETIC changed bytes');
     setImmediate(()=>child.emit('close',mode==='reader-failure'?1:0));
    }
   });return child;
  });syncBuiltinESMExports();
  const run=()=>kind==='HALL'?readTPlusHall26({hallPath:source,hallSha256:sourceSha,decisionPath:decision,decisionSha256:decisionSha}):readTPlusWarehouseHall26({warehousePath:source,warehouseSha256:sourceSha,decisionPath:decision,decisionSha256:decisionSha,bridgePath:bridge,bridgeSha256:bridgeSha,singleHallPath:single,singleHallSha256:singleSha});
  if(mode==='success')assert.deepEqual(await run(),[]);
  else if(mode==='projection-failure')await assert.rejects(run(),error=>{assert.equal(error.code,`TPLUS_${kind}26_HEADER`);assert.equal(error.readerCleanup.exitCode,null);assert.equal(error.readerCleanup.terminationRequested,true);return true;});
  else {
   const code=mode==='pin-changed'?'NATIVE_BINDING_STAFF_SOURCE_PIN':`TPLUS_${kind}26_${mode==='coverage-failure'?'COVERAGE':'STREAM'}`;
   await assert.rejects(run(),{code});
  }
  assert.equal(spawned,1);assert.equal(killed,mode==='projection-failure'?1:0);
 }finally{t.mock.restoreAll();syncBuiltinESMExports();await rm(root,{recursive:true,force:true});}
});

// Real OS child lifecycle; the spawn adapter substitutes a connection-free Node
// event producer, not an XLSX parser or target importer.
const realSpawn=childProcess.spawn;
for(const kind of ['HALL','WAREHOUSE'])test(`${kind} original projection error survives actual child termination/reap`,async t=>{
 const root=await mkdtemp(join(tmpdir(),'native-reader-real-child-'));let child,closed=false,exitSignal;
 try{
  async function pin(name,value){const path=join(root,name),bytes=Buffer.from(value);await writeFile(path,bytes);return[path,hash(bytes)];}
  const[source,sourceSha]=await pin('synthetic.xlsx','SYNTHETIC ONLY');
  const[decision,decisionSha]=await pin('decision.json',JSON.stringify({approval:true,halls:[],warehouses:[]}));
  const[bridge,bridgeSha]=await pin('bridge.json',JSON.stringify({records:[]}));
  const[single,singleSha]=await pin('single.json',JSON.stringify({'本次创建厅及销货版型补充':{creatorHall:{warehouseHallMappings:[]}}}));
  const sheet=kind==='HALL'?'营业厅':'仓库';
  const event={event:'row',sheet,excelRow:1,cells:{0:{raw:'INVALID SYNTHETIC HEADER'}}};
  t.mock.method(childProcess,'spawn',(command,args,options)=>{
   assert.equal(command,'python3');assert.ok(args.includes(source));
   child=realSpawn(process.execPath,['-e',`setInterval(()=>{},1000);process.stdout.write(${JSON.stringify(JSON.stringify(event)+'\n')});`],options);
   child.once('close',(code,signal)=>{closed=true;exitSignal=signal;});
   return child;
  });syncBuiltinESMExports();
  const run=()=>kind==='HALL'?readTPlusHall26({hallPath:source,hallSha256:sourceSha,decisionPath:decision,decisionSha256:decisionSha}):readTPlusWarehouseHall26({warehousePath:source,warehouseSha256:sourceSha,decisionPath:decision,decisionSha256:decisionSha,bridgePath:bridge,bridgeSha256:bridgeSha,singleHallPath:single,singleHallSha256:singleSha});
  await assert.rejects(run(),error=>{
   assert.equal(closed,true,'caller rejection waits for real child close');
   assert.equal(exitSignal,'SIGTERM');
   assert.throws(()=>process.kill(child.pid,0),{code:'ESRCH'});
   assert.equal(error.code,`TPLUS_${kind}26_HEADER`);
   assert.deepEqual(error.readerCleanup,{terminationRequested:true,exitCode:null});return true;
  });
 }finally{
  t.mock.restoreAll();syncBuiltinESMExports();
  if(child&&!closed){child.kill('SIGTERM');await new Promise(resolve=>child.once('close',resolve));}
  await rm(root,{recursive:true,force:true});
 }
});

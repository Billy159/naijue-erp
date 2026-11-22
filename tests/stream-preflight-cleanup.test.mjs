/** Offline synthetic files only; no target connection or import. */
import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,writeFile,readdir,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,dirname} from 'node:path';
import {spawnSync} from 'node:child_process';
import {createSyntheticPackage} from '../tests/fixtures/unified-import/synthetic-package.ts';
import {sha256} from '../packages/application/src/unified-import-contract.ts';
import {requestHash} from '../packages/application/src/request-hash.ts';
for(const mode of ['later-input-failure','preflight-setup-failure','completed-preflight']) test(`occurrence scratch ownership is released after ${mode}`,async()=>{
 const root=await mkdtemp(join(tmpdir(),'preflight-cleanup-test-'));
 try{
  const pkg=join(root,'package'),scratch=join(root,'scratch'),report=join(root,'report');await mkdir(pkg);await mkdir(scratch);
  const p=createSyntheticPackage();for(const[name,bytes]of Object.entries(p.artifacts)){await mkdir(dirname(join(pkg,name)),{recursive:true});await writeFile(join(pkg,name),bytes);}
  const manifest=Buffer.from(JSON.stringify(p.manifest));await writeFile(join(pkg,'manifest.json'),manifest);
  const source_occurrences=[],mappings=[];
  for(const[table,rows]of Object.entries(p.records))for(const row of rows){
   source_occurrences.push({entity_type:table.toUpperCase(),source_key:row.source_key,source_parent_key:null,source_refs:row.source_refs,original_values:{synthetic_original_key:row.source_key}});
   mappings.push({entity_type:table.toUpperCase(),source_key:row.source_key,source_parent_key:null,target_record_sha256:requestHash(row),target:{table,source_key:row.source_key,archive_source_key:null}});
  }
  const evidence=Buffer.from(JSON.stringify({format_version:'SOURCE_OCCURRENCE_LEDGER_V1',source_namespace:p.manifest.source_namespace,manifest_value_sha256:requestHash(p.manifest),source_occurrences,mappings}));
  const evidencePath=join(root,'evidence.json');await writeFile(evidencePath,evidence);
  const args=['tools/unified-import/cli.mjs','stream-preflight','--package',pkg,'--report',report,'--manifest-sha256',sha256(manifest),'--allow-synthetic','--source-occurrence-evidence',evidencePath,'--source-occurrence-evidence-sha256',sha256(evidence)];
  if(mode==='later-input-failure')args.push('--explicit-zero-approval',join(root,'missing-approval.json'),'--explicit-zero-approval-sha256','f'.repeat(64));
  if(mode==='preflight-setup-failure')await mkdir(report);
  const result=spawnSync(process.execPath,args,{encoding:'utf8',env:{...process.env,TMPDIR:scratch},timeout:30000});
  assert.ifError(result.error);
  if(mode==='completed-preflight'){assert.equal(result.status,0,result.stdout+result.stderr);assert.equal(JSON.parse(result.stdout).checks_passed,true);}
  else {assert.equal(result.status,1);assert.equal(JSON.parse(result.stdout).code,'STREAM_PREFLIGHT_FAILED');}
  assert.deepEqual(await readdir(scratch),[],'private evidence SQLite directory must not survive CLI completion');
 }finally{await rm(root,{recursive:true,force:true});}
});

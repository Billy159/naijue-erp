// Restored production-path assertions; not a claim to original lost test source bytes.
import assert from 'node:assert/strict';import {readFile} from 'node:fs/promises';import path from 'node:path';
export async function checkProductionGraph(directory){
 const graph=JSON.parse(await readFile(path.join(directory,'metafile.json'),'utf8'));
 assert.ok(Object.values(graph.outputs).some(x=>x.entryPoint==='apps/web/demo-replica/frontend/production-bootstrap.ts'));
 assert.ok(!Object.keys(graph.inputs).some(x=>x.endsWith('/runtime-bootstrap.ts')||x.endsWith('/src/application/application.tsx')));
 const prefix='apps/web/demo-replica/frontend/runtime/';
 const closure=start=>{const seen=new Set();function visit(key){if(seen.has(key))return;seen.add(key);for(const item of graph.inputs[key]?.imports??[])if(item.kind!=='dynamic-import'&&!item.external)visit(item.path);}visit(prefix+start);return seen;};
 for(const [entry,forbidden]of [['documents/sales-list-page.tsx','documents/proposal-form.tsx'],['documents/sales-detail-page.tsx','documents/proposal-form.tsx'],['documents/transfers-list-page.tsx','documents/transfer-proposal-form.tsx'],['products/detail-entry.tsx','products/list.tsx']]){assert.ok(graph.inputs[prefix+entry],entry);assert.ok(!closure(entry).has(prefix+forbidden),entry+' must not eagerly load '+forbidden);}
 const inputs=Object.keys(graph.inputs);
 for(const name of ['history-page.tsx','transfers-history-page.tsx','history-revision.ts','history-reader.ts','history-edit-read.ts','history-transfer-model.ts']){
  assert.ok(!inputs.includes(prefix+'documents/'+name),'retired Exact35 module: '+name);
 }
 for(const kind of ['sales','transfers']){
  assert.ok(inputs.includes('apps/web/src/'+kind+'/history-http-reader.ts'),kind+' operation history');
 }
 // Auth and the account menu render independently of route preparation.
 const head=await readFile(path.join(directory,'index.html'),'utf8');
 const linkedStyles=[...head.matchAll(/<link [^>]*rel="stylesheet"[^>]*href="([^"]+)"/g)].map(match=>match[1].split('/').pop());
 assert.deepEqual(linkedStyles,['arco.css','ui-tokens.css','final-base.css','styles.css']);
 const shell=Object.entries(graph.outputs).find(([name])=>name.endsWith('/source-styles/arco.css'))?.[1];
 assert.ok(shell&&Object.keys(shell.inputs).some(key=>key.endsWith('/es/Modal/style/index.css')));
 assert.ok(!Object.keys(shell.inputs).some(key=>key.endsWith('/dist/css/arco.css')||key.endsWith('/es/Table/style/index.css')));
 return {status:'PASS',checks:17};
}

import assert from 'node:assert/strict';
import test from 'node:test';
import { createIndependentInventoryTotal, type IndependentTotalState } from './independent-total.ts';
import { ReadContext } from '../loading/read-scope.ts';
import type { InventoryParameters, StockTotal } from './contracts.ts';
import type { QueryRead } from '../loading/latest-query.ts';

test('inventory summary retries independently and never publishes obsolete filters or a closed scope', async () => {
  const scope = new ReadContext({accountId:'fixture',sessionRevision:'1',permissionRevision:'1'}).createScope('inventory',null);
  const events: IndependentTotalState[] = [], failures: unknown[] = [];
  const requests: { read:QueryRead<InventoryParameters>; resolve:(v:StockTotal)=>void; reject:(e:unknown)=>void }[] = [];
  const api=createIndependentInventoryTotal(scope,{async readCandidates(){throw Error('unused');},async readInventory(){throw Error('unused');},
    readTotal:read=>new Promise((resolve,reject)=>requests.push({read,resolve,reject}))}, x=>events.push(x), e=>failures.push(e));
  const parameters:InventoryParameters={page:1,pageSize:100,filter:{products:[],warehouses:[],categories:[],suppliers:[],fits:[],seasons:[]}};
  const a=api.start(parameters);
  api.reset();
  const filtered={...parameters,filter:{...parameters.filter,products:[{id:'other',label:'第二款'}]}};
  const b=api.start(filtered);
  assert.equal(requests[0]!.read.signal.aborted,true);
  requests[0]!.resolve({knownQuantity:'99',completeness:'complete',unknownCells:0});
  await a; assert.equal(events.at(-1)?.phase,'loading');
  requests[1]!.reject('timeout'); await b;
  assert.deepEqual(events.at(-1),{phase:'error'}); assert.deepEqual(failures,['timeout']);
  const retry=api.start(filtered);
  assert.equal(requests[2]!.read.parameters,filtered);
  const total={knownQuantity:'-4',completeness:'incomplete',unknownCells:2} as const;
  requests[2]!.resolve(total); await retry;
  assert.deepEqual(events.at(-1),{phase:'ready',total});
  const closing=api.start(parameters); scope.dispose(); requests[3]!.reject('late auth'); await closing;
  assert.deepEqual(failures,['timeout']);
});

#!/usr/bin/env node
// Only accepts a Unix socket from verify-local.sh; no TCP or production input.
import assert from 'node:assert/strict';
import {pathToFileURL} from 'node:url';
import {join} from 'node:path';
const host = process.argv[2];
const src = process.argv[3];
assert.match(host, /^\/private\/tmp\/naijue-budget\.[a-zA-Z0-9]+$/);
const {BoundedPostgresPool} = await import(pathToFileURL(join(src,'adapters/postgres/src/bounded-pool.ts')));
const cases = [[2000,2500],[5000,5500]];
const evidence=[];
for (const [statementTimeoutMillis,queryTimeoutMillis] of cases) {
  const opts={target:{host,port:56918,database:'postgres',user:'verify_budget',password:'socket-fixture',ssl:false},max:1,
    maxPendingAcquisitions:1,connectionTimeoutMillis:2000,acquisitionTimeoutMillis:2000,
    queryTimeoutMillis,statementTimeoutMillis,lockTimeoutMillis:1000,idleInTransactionTimeoutMillis:5000,
    idlePoolTimeoutMillis:5000,disposeGraceMillis:0,disposeTimeoutMillis:3000};
  const pool=new BoundedPostgresPool(opts);
  const c=await pool.connect();
  try {
    const {rows:[settings]}=await c.query("SELECT current_setting('statement_timeout') AS statement,current_setting('lock_timeout') AS lock,current_setting('idle_in_transaction_session_timeout') AS idle");
    assert.deepEqual(settings,{statement:statementTimeoutMillis/1000+'s',lock:'1s',idle:'5s'});
    const runs=[];
    for (const seconds of (statementTimeoutMillis===2000?[2.6]:[2.6,5.7])){
      const start=performance.now();let code='OK';
      try{await c.query('SELECT pg_sleep($1::double precision)',[seconds]);}
      catch(e){code=e.code;}
      assert.equal(code,seconds>statementTimeoutMillis/1000?'57014':'OK');
      runs.push({seconds,code,elapsedMs:Math.round(performance.now()-start)});
    }
    assert.equal((await c.query('SELECT 1 AS one')).rows[0].one,1);
    evidence.push({settings,clientMs:queryTimeoutMillis,runs,usableAfterTimeout:true});
  }finally{
    c.release();await pool.dispose();
  }
}
console.log(JSON.stringify(evidence,null,2));

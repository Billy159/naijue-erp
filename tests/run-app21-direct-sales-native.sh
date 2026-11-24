#!/usr/bin/env bash
set -euo pipefail
umask 077
: "${APP21_PG_BIN:?Directory with reviewed PostgreSQL 17.11 initdb and pg_ctl}"
: "${APP21_PG_DRIVER:?Absolute path of reviewed node-postgres entry}"
port=${APP21_PG_PORT:-56836}
[[ "$port" =~ ^5[4-8][0-9]{3}$ ]] && [[ "$("$APP21_PG_BIN/initdb" --version)" == 'initdb (PostgreSQL) 17.11'* ]]
work=$(mktemp -d)
cleanup(){ if [[ -s "$work/db/postmaster.pid" ]]; then "$APP21_PG_BIN/pg_ctl" -D "$work/db" -w -m fast stop; fi; rm -rf "$work"; }
trap cleanup EXIT
node -e 'process.stdout.write(require("node:crypto").randomBytes(32).toString("hex")+"\n")' > "$work/pass"
"$APP21_PG_BIN/initdb" -D "$work/db" --auth-local=reject --auth-host=scram-sha-256 --pwfile="$work/pass" --encoding=UTF8 --no-locale -U app21_sales_synth > "$work/init.log"
"$APP21_PG_BIN/pg_ctl" -D "$work/db" -l "$work/server.log" -o "-h 127.0.0.1 -p $port -c unix_socket_directories='' -c cluster_name=app21_sales_synth" -w start
export APP21_PG_PORT="$port" APP21_PG_USER=app21_sales_synth APP21_PG_PASS_FILE="$work/pass"
unset APP21_PGLITE
node --input-type=module - <<'JS'
import { readFileSync } from 'node:fs';
const pg=await import(process.env.APP21_PG_DRIVER); const {Client}=pg.default??pg;
const c=new Client({host:'127.0.0.1',port:Number(process.env.APP21_PG_PORT),user:'app21_sales_synth',password:readFileSync(process.env.APP21_PG_PASS_FILE,'utf8').trim(),database:'postgres',connectionTimeoutMillis:1500});
await c.connect();
try {
  const result=await c.query("SELECT current_setting('cluster_name') AS tag,current_setting('server_version') AS version");
  const {tag,version}=result.rows[0];
  if(tag!=='app21_sales_synth'||!/^17\.11\b/.test(version))throw Error('Not the intended synthetic instance');
  await c.query('CREATE DATABASE app21_synthetic_sales');
} finally { await c.end(); }
JS
node tests/app21-direct-sales-native.mjs

#!/bin/bash
set -euo pipefail
umask 077
cd "$(dirname "$0")"
src="$(cd "${SOURCE_ROOT:?Set SOURCE_ROOT to the verified source with dependencies}" && pwd)"
pg="${PG_BIN:-/Library/PostgreSQL/17/bin}"
node="${NODE_BIN:-node}"
w="$(mktemp -d /private/tmp/naijue-budget.XXXXXX)"
"$pg/initdb" -D "$w/data" -U verify_budget --auth=trust --locale=C --encoding=UTF8 > "$w/init.log"
"$pg/pg_ctl" -w start -D "$w/data" -l "$w/postgres.log" -o "-c listen_addresses='' -c unix_socket_directories=$w -c unix_socket_permissions=0700 -p 56918" >&2
trap '"$pg/pg_ctl" stop -w -m fast -D "$w/data" >&2' EXIT
"$node" verify-pg.mjs "$w" "$src"

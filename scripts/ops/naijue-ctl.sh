#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
NODE_BIN="/Users/billy/.local/opt/node-v24.21.0-darwin-arm64/bin"
export PATH="${NODE_BIN}:$PATH"

SSH_HOST="${NAIJUE_SSH_HOST:-naijue@100.91.40.86}"
SSH_KEY="${NAIJUE_SSH_KEY:-${ROOT}/config/private/release.key}"
PROD_URL="${NAIJUE_PROD_URL:-https://1n5635n614.goho.co}"
TEST_URL="${NAIJUE_TEST_URL:-https://100.91.40.86:18443}"
TEST_CA_CERT="${NAIJUE_TEST_CA_CERT:-${ROOT}/config/naijue-test-ca.crt}"
SSH_OPTS=(-o IdentityAgent=none -o IdentitiesOnly=yes -o StrictHostKeyChecking=accept-new -i "$SSH_KEY")

remote() {
  ssh "${SSH_OPTS[@]}" "$SSH_HOST" "sudo -n /usr/local/bin/naijue-ctl $*"
}

apply_db_migrations() {
  local env_name="$1"
  local db_container
  local db_port
  case "$env_name" in
    test)
      db_container="naijue-test-db"
      db_port="5433"
      ;;
    prod)
      db_container="naijue-prod-db"
      db_port="5432"
      ;;
    *)
      echo "Invalid target environment '${env_name}': expected 'test' or 'prod'." >&2
      exit 2
      ;;
  esac
  local migration_name
  for migration_name in 0003_finance_schema.sql 0011_salesperson_cross_hall_retail.sql; do
    local migration_file="$ROOT/adapters/postgres/migrations/${migration_name}"
    if [[ ! -f "$migration_file" ]]; then
      echo "Missing migration file: ${migration_file}" >&2
      exit 1
    fi
    echo "==> Applying idempotent schema migration (${migration_name}) on ${env_name} (${db_container}:${db_port})..."
    ssh "${SSH_OPTS[@]}" "$SSH_HOST" \
      "sudo -n docker exec -i -u 61035:61035 ${db_container} /opt/naijue-erp/fresh35-combined-v1/runtime/pg/usr/lib/postgresql/17/bin/psql -h /run/postgresql -p ${db_port} -U erp35_admin_20261110_r3 -d erp_fresh35_20261110_r3 -v ON_ERROR_STOP=1 >/dev/null" \
      < "$migration_file"
  done
}

upload_and_unpack() {
  local build_id="$1"
  local out_dir="$ROOT/dist/releases"
  local tarball="$out_dir/${build_id}.tar.gz"
  local shafile="$out_dir/${build_id}.sha256"
  if [[ ! -f "$tarball" || ! -f "$shafile" ]]; then
    echo "==> Building release ${build_id}..."
    (cd "$ROOT" && node scripts/release/build-release.mjs --build-id "$build_id")
  fi
  echo "==> Uploading ${build_id} to ${SSH_HOST}..."
  scp "${SSH_OPTS[@]}" "$tarball" "$shafile" "${SSH_HOST}:/tmp/"
  remote "unpack /tmp/${build_id}.tar.gz --sha256-file /tmp/${build_id}.sha256"
  ssh "${SSH_OPTS[@]}" "$SSH_HOST" "rm -f /tmp/${build_id}.tar.gz /tmp/${build_id}.sha256"
}

cmd="${1:-}"
shift || true

case "$cmd" in
  build)
    build_id="${1:?Usage: naijue-ctl.sh build <buildId>}"
    (cd "$ROOT" && node scripts/release/build-release.mjs --build-id "$build_id")
    ;;
  deploy-test)
    build_id="${1:?Usage: naijue-ctl.sh deploy-test <buildId>}"
    upload_and_unpack "$build_id"
    apply_db_migrations test
    remote "switch test ${build_id}"
    ;;
  promote)
    apply_db_migrations prod
    if [[ $# -ge 1 ]]; then
      remote "promote $1"
    else
      remote "promote"
    fi
    ;;
  migrate)
    env_name="${1:?Usage: naijue-ctl.sh migrate <test|prod>}"
    apply_db_migrations "$env_name"
    ;;
  switch)
    env_name="${1:?Usage: naijue-ctl.sh switch <test|prod> <buildId>}"
    build_id="${2:?Usage: naijue-ctl.sh switch <test|prod> <buildId>}"
    apply_db_migrations "$env_name"
    remote "switch ${env_name} ${build_id}"
    ;;
  rollback)
    env_name="${1:?Usage: naijue-ctl.sh rollback <test|prod>}"
    remote "rollback ${env_name}"
    ;;
  sync-test)
    remote "sync-test-from-prod"
    apply_db_migrations test
    ;;
  status)
    remote "status"
    ;;
  *)
    cat <<EOF
Usage: $(basename "$0") <command> [args]
  build <buildId>                Build release tarball + single sha256
  deploy-test <buildId>          Build (if needed), upload, unpack, migrate Test DB, and switch Test
  promote [buildId]              Migrate Prod DB and promote verified Test release to Formal Prod
  migrate <test|prod>            Apply idempotent schema migrations (0003) to target DB
  switch <test|prod> <buildId>   Switch target env to an already unpacked release
  rollback <test|prod>           Rollback target env to its previous release
  sync-test                      Online clone Formal DB + media -> Test (0 Prod downtime)
  status                         Show live status of Formal Prod and Test

Environments:
  Formal Prod: ${PROD_URL}
  Test:        ${TEST_URL} (CA: ${TEST_CA_CERT})
EOF
    exit 1
    ;;
esac

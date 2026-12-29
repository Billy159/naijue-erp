#!/usr/bin/env bash
set -euo pipefail

ROOT="${NAIJUE_ROOT:-$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)}"
NODE_BIN="/Users/billy/.local/opt/node-v24.21.0-darwin-arm64/bin"
export PATH="${NODE_BIN}:$PATH"

SSH_BIN="${NAIJUE_SSH_BIN:-ssh}"
SCP_BIN="${NAIJUE_SCP_BIN:-scp}"
SSH_HOST="${NAIJUE_SSH_HOST:-naijue@100.91.40.86}"
SSH_KEY="${NAIJUE_SSH_KEY:-${ROOT}/config/private/release.key}"
PROD_URL="${NAIJUE_PROD_URL:-https://1n5635n614.goho.co}"
TEST_URL="${NAIJUE_TEST_URL:-https://100.91.40.86:18443}"
TEST_CA_CERT="${NAIJUE_TEST_CA_CERT:-${ROOT}/config/naijue-test-ca.crt}"
SSH_OPTS=(-o IdentityAgent=none -o IdentitiesOnly=yes -o StrictHostKeyChecking=accept-new -i "$SSH_KEY")
PG_BIN="/opt/naijue-erp/fresh35-combined-v1/runtime/pg/usr/lib/postgresql/17/bin"
PG_LD="/opt/naijue-erp/fresh35-combined-v1/runtime/pg/usr/lib/x86_64-linux-gnu:/opt/naijue-erp/fresh35-combined-v1/runtime/pg/lib/x86_64-linux-gnu"
DEFAULT_IDEMPOTENT_MIGRATIONS=(
  "adapters/postgres/migrations/0003_finance_schema.sql"
  "adapters/postgres/migrations/0009_sales_credit_and_customer_pricing.sql"
  "adapters/postgres/migrations/0010_sales_ar_balance_and_history_index.sql"
  "adapters/postgres/migrations/0011_salesperson_cross_hall_retail.sql"
  "adapters/postgres/migrations/0012_staff_multi_roles.sql"
  "adapters/postgres/migrations/0013_sales_performance_wecom.sql"
  "adapters/postgres/migrations/0014_purchase_cutoff_unapprove.sql"
  "adapters/postgres/migrations/0015_audit_security_and_accounting_fixes.sql"
  "adapters/postgres/migrations/0016_perf_100x_summaries_rls_and_indexes.sql"
  "adapters/postgres/migrations/0017_sales_credit_limit_soft_warning.sql"
  "adapters/postgres/migrations/0018_payment_account_method_update.sql"
  "adapters/postgres/migrations/0019_user_account_login_password.sql"
  "adapters/postgres/migrations/0020_finance_cost_snapshot_and_bad_debt.sql"
  "adapters/postgres/migrations/0021_product_color_photos.sql"
  "adapters/postgres/migrations/0022_perf_100x_zero_admitted_and_daily_summaries.sql"
  "adapters/postgres/migrations/0023_hall_cashier_mode_and_negative_stock.sql"
  "adapters/postgres/migrations/0024_salesperson_no_approve.sql"
  "adapters/postgres/migrations/0025_salesperson_approve_incoming_transfer.sql"
  "adapters/postgres/migrations/0026_fix_label_import_updater.sql"
  "adapters/postgres/migrations/0027_perf_10000x_summaries_and_indexes.sql"
  "adapters/postgres/migrations/0028_perf_line_sku_indexes_and_fast_triggers.sql"
  "adapters/postgres/migrations/0029_empirical_boundary_fixes.sql"
  "adapters/postgres/migrations/0030_finance_sales_approve.sql"
  "adapters/postgres/migrations/0031_salesperson_approve_sales.sql"
  "adapters/postgres/migrations/0032_reconcile_document_maintained_totals.sql"
  "adapters/postgres/migrations/0033_sales_maintained_totals_include_gifts.sql"
  "adapters/postgres/migrations/0034_audit_remediation.sql"
  "adapters/postgres/migrations/0035_backfill_sibling_main_barcodes.sql"
  "adapters/postgres/migrations/0036_perf_100x_first_principles.sql"
  "adapters/postgres/migrations/0037_salesperson_allow_gift_approve.sql"
  "adapters/postgres/migrations/0038_user_account_must_change_password.sql"
  "adapters/postgres/migrations/0039_payroll_system.sql"
  "adapters/postgres/migrations/0040_salesperson_incoming_transfer_ignore_negative_stock.sql"
  "adapters/postgres/migrations/0041_wecom_push_day_mode.sql"
  "adapters/postgres/migrations/0042_payroll_accounts_and_staff_link.sql"
  "adapters/postgres/migrations/0043_perf_100x_set_ops_and_read_models.sql"
  "adapters/postgres/migrations/0044_perf_v2_catalog_domain_and_indexes.sql"
  "adapters/postgres/migrations/0045_payroll_custom_cap_and_paid.sql"
  "adapters/postgres/migrations/0046_payment_account_bank_details_and_note.sql"
  "adapters/postgres/migrations/0047_product_chatgpt_images.sql"
  "adapters/postgres/migrations/0048_buying_scout.sql"
  "adapters/postgres/migrations/0049_product_chatgpt_image_slots.sql"
)

remote() {
  "$SSH_BIN" "${SSH_OPTS[@]}" "$SSH_HOST" "sudo -n /usr/local/bin/naijue-ctl $*"
}

validate_build_id() {
  local build_id="$1"
  if [[ ! "$build_id" =~ ^[A-Za-z0-9][A-Za-z0-9_-]{0,79}$ ]]; then
    echo "ERROR: Invalid buildId '${build_id}'." >&2
    exit 1
  fi
}

fetch_origin_main_sha() {
  local tmp_ref="refs/naijue-gate/main-$$-${RANDOM}-$(date +%s)"
  if ! git -C "$ROOT" fetch --no-tags --quiet origin "+refs/heads/main:${tmp_ref}"; then
    git -C "$ROOT" update-ref -d "$tmp_ref" 2>/dev/null || true
    echo "ERROR: Failed to fetch origin/main. Refusing prod operation without up-to-date origin/main." >&2
    exit 1
  fi
  local sha
  sha="$(git -C "$ROOT" rev-parse --verify "${tmp_ref}^{commit}" 2>/dev/null || true)"
  git -C "$ROOT" update-ref -d "$tmp_ref" 2>/dev/null || true
  if [[ ! "$sha" =~ ^[0-9a-f]{40}$ ]]; then
    echo "ERROR: Failed to resolve fetched origin/main commit." >&2
    exit 1
  fi
  printf '%s' "$sha"
}

resolve_test_active_build() {
  local state_json
  if ! state_json="$("$SSH_BIN" "${SSH_OPTS[@]}" "$SSH_HOST" "cat /srv/naijue-erp/env/test/state.json")"; then
    echo "ERROR: Failed to read remote test state from ${SSH_HOST}." >&2
    exit 1
  fi
  node -e '
const state = JSON.parse(process.argv[1]);
const active = typeof state?.activeBuildId === "string" ? state.activeBuildId.trim() : "";
if (!active) {
  console.error("ERROR: No active release on test to promote.");
  process.exit(1);
}
process.stdout.write(active);
' "$state_json"
}

verify_prod_release_on_main() {
  local build_id="$1"
  local main_sha="$2"
  validate_build_id "$build_id"

  local manifest_json
  if ! manifest_json="$("$SSH_BIN" "${SSH_OPTS[@]}" "$SSH_HOST" "cat /srv/naijue-erp/releases/${build_id}/release.json")"; then
    echo "ERROR: Release '${build_id}' manifest not found on ${SSH_HOST}. Unpack and verify on test first." >&2
    exit 1
  fi

  local source_commit
  source_commit="$(node -e '
const [raw, expectedBuildId] = process.argv.slice(1);
const manifest = JSON.parse(raw);
if (manifest?.buildId !== expectedBuildId) {
  console.error(`ERROR: Remote release.json buildId mismatch: expected=${expectedBuildId} actual=${manifest?.buildId}`);
  process.exit(1);
}
if (manifest?.dirty !== false) {
  console.error(`ERROR: Release ${expectedBuildId} is missing clean-tree attestation (dirty=${String(manifest?.dirty)}). Rebuild from a clean origin/main working tree before promoting to prod.`);
  process.exit(1);
}
const sha = typeof manifest?.sourceCommit === "string" ? manifest.sourceCommit.trim() : "";
if (!/^[0-9a-f]{40}$/.test(sha)) {
  console.error(`ERROR: Release ${expectedBuildId} has invalid sourceCommit: ${sha}`);
  process.exit(1);
}
process.stdout.write(sha);
' "$manifest_json" "$build_id")"

  if ! git -C "$ROOT" merge-base --is-ancestor "$source_commit" "$main_sha" 2>/dev/null; then
    echo "ERROR: Release '${build_id}' (sourceCommit=${source_commit}) is NOT merged into origin/main (${main_sha})." >&2
    echo "Formal prod only allows releases built from commits merged into origin/main. Merge the PR first, then rebuild/deploy-test from main." >&2
    exit 1
  fi
  echo "==> Verified release ${build_id} (sourceCommit=${source_commit:0:12}) is merged into origin/main (${main_sha:0:12})."
}

resolve_migration_relpath() {
  local input_path="$1"
  node -e '
const fs = require("node:fs");
const path = require("node:path");
const [rootDir, rawInput] = process.argv.slice(1);
const migrationsRoot = path.resolve(rootDir, "adapters/postgres/migrations");
const abs = path.isAbsolute(rawInput) ? path.resolve(rawInput) : path.resolve(rootDir, rawInput);
const relFromMigrations = path.relative(migrationsRoot, abs);
if (!relFromMigrations || relFromMigrations.startsWith("..") || path.isAbsolute(relFromMigrations) || relFromMigrations.includes(path.sep)) {
  console.error(`ERROR: Migration file must be directly inside adapters/postgres/migrations/: ${rawInput}`);
  process.exit(1);
}
if (!/^[A-Za-z0-9._-]+\.sql$/.test(relFromMigrations)) {
  console.error(`ERROR: Invalid migration filename: ${relFromMigrations}`);
  process.exit(1);
}
if (!fs.existsSync(abs) || fs.lstatSync(abs).isSymbolicLink() || !fs.statSync(abs).isFile()) {
  console.error(`ERROR: Migration file not found or is a symlink: ${abs}`);
  process.exit(1);
}
process.stdout.write(`adapters/postgres/migrations/${relFromMigrations}`);
' "$ROOT" "$input_path"
}

verify_prod_migration_on_main() {
  local rel="$1"
  local main_sha="$2"
  if ! git -C "$ROOT" cat-file -e "${main_sha}:${rel}" 2>/dev/null; then
    echo "ERROR: Migration '${rel}' is NOT merged into origin/main (${main_sha})." >&2
    echo "Formal DB migrations follow main: verify on test first, then run on prod only after the PR is merged into main." >&2
    exit 1
  fi
  if ! cmp -s "${ROOT}/${rel}" <(git -C "$ROOT" show "${main_sha}:${rel}"); then
    echo "ERROR: Local migration '${rel}' differs from origin/main:${rel} (${main_sha})." >&2
    echo "Merge the final migration into origin/main before applying it to Formal prod DB." >&2
    exit 1
  fi
}

apply_one_migration() {
  local env_name="$1"
  local rel="$2"
  local main_sha="${3:-}"
  local db_container db_port
  if [[ "$env_name" == "prod" ]]; then
    db_container="naijue-prod-db"
    db_port="5432"
  else
    db_container="naijue-test-db"
    db_port="5433"
  fi

  local sql_tmp sql_sha
  sql_tmp="$(mktemp)"
  trap 'rm -f "${sql_tmp:-}"' RETURN
  if [[ "$env_name" == "prod" ]]; then
    git -C "$ROOT" show "${main_sha}:${rel}" > "$sql_tmp"
  else
    cp "${ROOT}/${rel}" "$sql_tmp"
  fi

  sql_sha="$(node -e '
const crypto = require("node:crypto");
const fs = require("node:fs");
process.stdout.write(crypto.createHash("sha256").update(fs.readFileSync(process.argv[1])).digest("hex"));
' "$sql_tmp")"

  echo "==> Applying ${rel} to ${env_name} DB (${db_container}:${db_port}, sha256=${sql_sha:0:12})..."
  "$SSH_BIN" "${SSH_OPTS[@]}" "$SSH_HOST" \
    "tmp_sql=\$(mktemp /tmp/naijue-migrate.XXXXXX.sql); trap 'rm -f \"\$tmp_sql\"' EXIT; cat > \"\$tmp_sql\"; actual=\$(sha256sum \"\$tmp_sql\" | awk '{print \$1}'); if [ \"\$actual\" != \"${sql_sha}\" ]; then echo \"ERROR: Migration transfer checksum mismatch: expected=${sql_sha} actual=\$actual\" >&2; exit 1; fi; sudo -n docker exec -i -u 61035:61035 -e LD_LIBRARY_PATH=${PG_LD} ${db_container} ${PG_BIN}/psql -h /run/postgresql -p ${db_port} -U erp35_admin_20261110_r3 -d erp_fresh35_20261110_r3 -v ON_ERROR_STOP=1 -f - < \"\$tmp_sql\"" \
    < "$sql_tmp"
}

apply_db_migrations() {
  local env_name="$1"
  local pinned_main_sha="${2:-}"
  if [[ "$env_name" != "test" && "$env_name" != "prod" ]]; then
    echo "Invalid target environment '${env_name}': expected 'test' or 'prod'." >&2
    exit 2
  fi
  local -a rel_paths=()
  local raw rel
  for raw in "${DEFAULT_IDEMPOTENT_MIGRATIONS[@]}"; do
    rel="$(resolve_migration_relpath "$raw")"
    rel_paths+=("$rel")
  done

  if [[ "$env_name" == "prod" ]]; then
    if [[ -z "$pinned_main_sha" ]]; then
      pinned_main_sha="$(fetch_origin_main_sha)"
    fi
    for rel in "${rel_paths[@]}"; do
      verify_prod_migration_on_main "$rel" "$pinned_main_sha"
    done
    echo "==> Verified ${#rel_paths[@]} default idempotent migration(s) match origin/main (${pinned_main_sha:0:12})."
  fi

  for rel in "${rel_paths[@]}"; do
    apply_one_migration "$env_name" "$rel" "$pinned_main_sha"
  done
}

upload_and_unpack() {
  local build_id="$1"
  validate_build_id "$build_id"
  local out_dir="$ROOT/dist/releases"
  local tarball="$out_dir/${build_id}.tar.gz"
  local shafile="$out_dir/${build_id}.sha256"
  if [[ ! -f "$tarball" || ! -f "$shafile" ]]; then
    echo "==> Building release ${build_id}..."
    (cd "$ROOT" && node scripts/release/build-release.mjs --build-id "$build_id")
  fi
  echo "==> Uploading ${build_id} to ${SSH_HOST}..."
  "$SCP_BIN" "${SSH_OPTS[@]}" "$tarball" "$shafile" "${SSH_HOST}:/tmp/"
  remote "unpack /tmp/${build_id}.tar.gz --sha256-file /tmp/${build_id}.sha256"
  "$SSH_BIN" "${SSH_OPTS[@]}" "$SSH_HOST" "rm -f /tmp/${build_id}.tar.gz /tmp/${build_id}.sha256"
}

cmd="${1:-}"
shift || true

case "$cmd" in
  build)
    build_id="${1:?Usage: naijue-ctl.sh build <buildId>}"
    validate_build_id "$build_id"
    (cd "$ROOT" && node scripts/release/build-release.mjs --build-id "$build_id")
    ;;
  deploy-test)
    build_id="${1:?Usage: naijue-ctl.sh deploy-test <buildId>}"
    upload_and_unpack "$build_id"
    apply_db_migrations test
    remote "switch test ${build_id}"
    ;;
  promote)
    if [[ $# -ge 1 ]]; then
      target_build="$1"
    else
      target_build="$(resolve_test_active_build)"
    fi
    main_sha="$(fetch_origin_main_sha)"
    verify_prod_release_on_main "$target_build" "$main_sha"
    apply_db_migrations prod "$main_sha"
    remote "promote ${target_build}"
    ;;
  migrate)
    if [[ $# -ne 1 ]]; then
      echo "Usage: naijue-ctl.sh migrate <test|prod>" >&2
      exit 1
    fi
    apply_db_migrations "$1"
    ;;
  switch)
    env_name="${1:?Usage: naijue-ctl.sh switch <test|prod> <buildId>}"
    build_id="${2:?Usage: naijue-ctl.sh switch <test|prod> <buildId>}"
    if [[ "$env_name" != "test" && "$env_name" != "prod" ]]; then
      echo "Usage: naijue-ctl.sh switch <test|prod> <buildId>" >&2
      exit 1
    fi
    validate_build_id "$build_id"
    if [[ "$env_name" == "prod" ]]; then
      main_sha="$(fetch_origin_main_sha)"
      verify_prod_release_on_main "$build_id" "$main_sha"
      apply_db_migrations prod "$main_sha"
    else
      apply_db_migrations test
    fi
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
  deploy-test <buildId>          Build (if needed), upload, unpack, migrate Test DB, and switch Test (feature branches allowed)
  promote [buildId]              Verify origin/main, migrate Prod DB, and promote verified Test release to Formal Prod
  migrate <test|prod>            Apply idempotent schema migrations (test allows feature branch; prod requires origin/main)
  switch <test|prod> <buildId>   Switch target env to an already unpacked release (prod requires origin/main)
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

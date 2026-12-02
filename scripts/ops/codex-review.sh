#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
NODE_BIN="/Users/billy/.local/opt/node-v24.21.0-darwin-arm64/bin"
export PATH="${NODE_BIN}:/opt/homebrew/bin:${PATH}"

BASE_REF="origin/main"
ROUND="1"
REPO="Billy159/naijue-erp"
DRY_RUN=0

usage() {
  cat <<'EOF'
Usage: codex-review.sh [--base <ref>] [--round <1|2|3>] [--repo <owner/name>] [--dry-run]
EOF
}

while [[ $# -gt 0 ]]; do
  case "$1" in
    --base)
      [[ $# -ge 2 ]] || { echo "Missing value for --base" >&2; exit 2; }
      BASE_REF="$2"
      shift 2
      ;;
    --round)
      [[ $# -ge 2 ]] || { echo "Missing value for --round" >&2; exit 2; }
      ROUND="$2"
      shift 2
      ;;
    --repo)
      [[ $# -ge 2 ]] || { echo "Missing value for --repo" >&2; exit 2; }
      REPO="$2"
      shift 2
      ;;
    --dry-run)
      DRY_RUN=1
      shift
      ;;
    -h|--help)
      usage
      exit 0
      ;;
    *)
      echo "Unknown argument: $1" >&2
      usage >&2
      exit 2
      ;;
  esac
done

if [[ ! "$ROUND" =~ ^[1-3]$ ]]; then
  echo "Invalid --round '$ROUND': must be 1, 2, or 3 (max 3 review rounds)." >&2
  exit 2
fi

if [[ -n "$(git -C "$ROOT" status --porcelain --untracked-files=no)" ]]; then
  echo "Working tree has uncommitted tracked changes. Commit before running codex-review.sh." >&2
  exit 1
fi

HEAD_SHA="$(git -C "$ROOT" rev-parse HEAD)"
MERGE_BASE="$(git -C "$ROOT" merge-base "$BASE_REF" HEAD)"

if [[ "$HEAD_SHA" == "$MERGE_BASE" ]]; then
  echo "No commits ahead of ${BASE_REF} to review (HEAD=${HEAD_SHA})." >&2
  exit 1
fi

post_status() {
  local state="$1"
  local desc="$2"
  if [[ "$DRY_RUN" -eq 1 ]]; then
    echo "[dry-run] GitHub status ${REPO}@${HEAD_SHA:0:7}: context=codex-review state=${state} description=${desc}"
    return 0
  fi
  gh api -X POST "repos/${REPO}/statuses/${HEAD_SHA}" \
    -f "state=${state}" \
    -f "context=codex-review" \
    -f "description=${desc}" >/dev/null
}

TMP_DIR="$(mktemp -d)"
trap 'rm -rf "$TMP_DIR"' EXIT

PROMPT_FILE="${TMP_DIR}/prompt.txt"
DIFF_FILE="${TMP_DIR}/changes.diff"
OUT_JSON="${TMP_DIR}/result.json"
STATE_FILE="${TMP_DIR}/state.txt"
DESC_FILE="${TMP_DIR}/desc.txt"

git -C "$ROOT" diff "${MERGE_BASE}...HEAD" > "$DIFF_FILE"
DIFF_BYTES="$(wc -c < "$DIFF_FILE" | tr -d ' ')"

{
  cat <<EOF
You are performing an automated read-only code review (round ${ROUND} of 3) for commit ${HEAD_SHA} against base ${MERGE_BASE} in repository ${REPO}.

Strict rules:
1. Read-only only: never modify files and never read config/private/.
2. Report ONLY concrete blocking defects that will cause runtime crashes, data loss or corruption, money/inventory calculation errors, security/permission/RLS bypasses, incompatible database migrations, or broken API/build/CI contracts.
3. NEVER report code style, naming preferences, subjective refactoring suggestions, documentation phrasing, or hypothetical edge cases that cannot occur under existing types/callers.
4. If there are zero blocking defects, return verdict="pass" and findings=[]. Otherwise return verdict="fail" with exact file, line (integer >= 1), title, and detail for each blocking defect.

Commits in scope:
EOF
  git -C "$ROOT" log --oneline "${MERGE_BASE}..HEAD"
  echo ""
  echo "Diff stat:"
  git -C "$ROOT" diff --stat "${MERGE_BASE}...HEAD"
  echo ""
  if [[ "$DIFF_BYTES" -le 80000 ]]; then
    echo "Full diff:"
    cat "$DIFF_FILE"
  else
    echo "Diff is ${DIFF_BYTES} bytes (> 80000). Inspect changed files using read-only git commands (e.g., git diff ${MERGE_BASE}...HEAD -- <file>)."
  fi
} > "$PROMPT_FILE"

post_status "pending" "Codex review running (round ${ROUND}/3)"

echo "==> Running Codex read-only review (${CODEX_REVIEW_MODEL:-gpt-6.2-sol}, round ${ROUND}/3) on ${HEAD_SHA:0:7}..."
if ! codex exec \
  -m "${CODEX_REVIEW_MODEL:-gpt-6.2-sol}" \
  -c 'model_reasoning_effort="medium"' \
  -s read-only \
  --ephemeral \
  --output-schema "${ROOT}/scripts/ops/codex-review.schema.json" \
  -o "$OUT_JSON" \
  -C "$ROOT" \
  - < "$PROMPT_FILE"; then
  post_status "error" "Codex review execution failed (round ${ROUND}/3)"
  exit 1
fi

mkdir -p "${ROOT}/dist/reviews"
cp "$OUT_JSON" "${ROOT}/dist/reviews/${HEAD_SHA}-round-${ROUND}.json"

if ! node -e '
const fs = require("node:fs");
const [outJsonPath, round, stateFile, descFile] = process.argv.slice(1);
const raw = fs.readFileSync(outJsonPath, "utf8");
const data = JSON.parse(raw);
if ((data.verdict !== "pass" && data.verdict !== "fail") || !Array.isArray(data.findings)) {
  throw new Error("Invalid Codex review JSON shape");
}
const passed = data.verdict === "pass" && data.findings.length === 0;
console.log(`\nCodex review verdict: ${passed ? "PASS" : "FAIL"} (round ${round}/3)`);
console.log(`Summary: ${data.summary}`);
if (data.findings.length > 0) {
  console.log("Blocking findings:");
  for (const f of data.findings) {
    console.log(`- [${f.file}:${f.line}] ${f.title} — ${f.detail}`);
  }
}
const state = passed ? "success" : "failure";
const rawDesc = passed
  ? `Codex review passed (round ${round}/3, 0 blocking issues)`
  : `Codex review found ${data.findings.length} blocking issue(s) (round ${round}/3)`;
const desc = rawDesc.replace(/\s+/g, " ").trim().slice(0, 120);
fs.writeFileSync(stateFile, state, "utf8");
fs.writeFileSync(descFile, desc, "utf8");
' "$OUT_JSON" "$ROUND" "$STATE_FILE" "$DESC_FILE"; then
  post_status "error" "Codex review returned invalid output (round ${ROUND}/3)"
  exit 1
fi

FINAL_STATE="$(cat "$STATE_FILE")"
FINAL_DESC="$(cat "$DESC_FILE")"
post_status "$FINAL_STATE" "$FINAL_DESC"

if [[ "$FINAL_STATE" == "success" ]]; then
  exit 0
fi
exit 1

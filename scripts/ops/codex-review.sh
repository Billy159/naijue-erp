#!/usr/bin/env bash
set -euo pipefail

ROOT="$(git rev-parse --show-toplevel)"
NODE_BIN="/Users/billy/.local/opt/node-v24.21.0-darwin-arm64/bin"
export PATH="${NODE_BIN}:/opt/homebrew/bin:${PATH}"

REPO="Billy159/naijue-erp"
ROUND="1"
DRY_RUN=0

usage() {
  cat <<'EOF'
Usage: codex-review.sh [--round <1|2|3>] [--dry-run]
EOF
}

while [[ $# -gt 0 ]]; do
  case "$1" in
    --round)
      [[ $# -ge 2 ]] || { echo "Missing value for --round" >&2; exit 2; }
      ROUND="$2"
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

TMP_DIR="$(mktemp -d)"
trap 'rm -rf "$TMP_DIR"' EXIT

HEAD_SHA="$(git -C "$ROOT" rev-parse HEAD)"

if [[ "$DRY_RUN" -eq 0 ]]; then
  HEAD_BRANCH="$(git -C "$ROOT" symbolic-ref --quiet --short HEAD || true)"
  if [[ -z "$HEAD_BRANCH" ]]; then
    echo "Detached HEAD is not supported. Checkout the PR branch before running codex-review.sh." >&2
    exit 1
  fi
  PR_JSON_FILE="${TMP_DIR}/pr.json"
  gh pr view "$HEAD_BRANCH" --repo "$REPO" --json number,state,baseRefName,headRefOid < /dev/null > "$PR_JSON_FILE"
  BASE_BRANCH="$(node -e '
const fs = require("node:fs");
const [prJsonPath, headSha] = process.argv.slice(1);
const pr = JSON.parse(fs.readFileSync(prJsonPath, "utf8"));
if (pr.state !== "OPEN") {
  throw new Error(`PR #${pr.number ?? "?"} is not OPEN (state=${pr.state}).`);
}
if (pr.headRefOid !== headSha) {
  throw new Error(`Local HEAD (${headSha}) does not match open PR #${pr.number} head (${pr.headRefOid}). Push first.`);
}
if (typeof pr.baseRefName !== "string" || !/^[A-Za-z0-9._\/-]+$/.test(pr.baseRefName) || pr.baseRefName.startsWith("-") || pr.baseRefName.includes("..")) {
  throw new Error(`Invalid PR baseRefName: ${pr.baseRefName}`);
}
process.stdout.write(pr.baseRefName);
' "$PR_JSON_FILE" "$HEAD_SHA")"
  git -C "$ROOT" fetch --quiet origin "$BASE_BRANCH" < /dev/null
  MERGE_BASE="$(git -C "$ROOT" merge-base "origin/${BASE_BRANCH}" "$HEAD_SHA")"
else
  BASE_BRANCH="main"
  git -C "$ROOT" fetch --quiet origin main < /dev/null
  MERGE_BASE="$(git -C "$ROOT" merge-base "origin/main" "$HEAD_SHA")"
fi

if [[ "$HEAD_SHA" == "$MERGE_BASE" ]]; then
  echo "No commits ahead of origin/${BASE_BRANCH} to review (HEAD=${HEAD_SHA})." >&2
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
    -f "description=${desc}" < /dev/null >/dev/null
}

SCHEMA_FILE="${TMP_DIR}/schema.json"
PROMPT_FILE="${TMP_DIR}/prompt.txt"
DIFF_FILE="${TMP_DIR}/changes.diff"
OUT_JSON="${TMP_DIR}/result.json"
STATE_FILE="${TMP_DIR}/state.txt"
DESC_FILE="${TMP_DIR}/desc.txt"

cat <<'EOF' > "$SCHEMA_FILE"
{
  "$schema": "https://json-schema.org/draft/2020-12/schema",
  "type": "object",
  "additionalProperties": false,
  "required": ["verdict", "summary", "findings"],
  "properties": {
    "verdict": {
      "type": "string",
      "enum": ["pass", "fail"]
    },
    "summary": {
      "type": "string"
    },
    "findings": {
      "type": "array",
      "items": {
        "type": "object",
        "additionalProperties": false,
        "required": ["file", "line", "title", "detail"],
        "properties": {
          "file": { "type": "string" },
          "line": { "type": "integer" },
          "title": { "type": "string" },
          "detail": { "type": "string" }
        }
      }
    }
  }
}
EOF

git -C "$ROOT" diff "${MERGE_BASE}...${HEAD_SHA}" > "$DIFF_FILE"
DIFF_BYTES="$(wc -c < "$DIFF_FILE" | tr -d ' ')"

{
  cat <<EOF
You are performing an automated read-only code review (round ${ROUND} of 3) for commit ${HEAD_SHA} against PR target base ${MERGE_BASE} (origin/${BASE_BRANCH}) in repository ${REPO}.

Strict rules:
1. Read-only only: never modify files and never read config/private/.
2. GitHub Actions CI runs separately as the required ci-check status check; focus strictly on the repository diff ${MERGE_BASE}...${HEAD_SHA} and do not poll live GitHub Actions workflow runs.
3. Report ONLY concrete blocking defects that will cause runtime crashes, data loss or corruption, money/inventory calculation errors, security/permission/RLS bypasses, incompatible database migrations, or broken API/build/CI contracts.
4. NEVER report code style, naming preferences, subjective refactoring suggestions, documentation phrasing, or hypothetical edge cases that cannot occur under existing types/callers.
5. If there are zero blocking defects, return verdict="pass" and findings=[]. Otherwise return verdict="fail" with exact file, line (integer >= 1), title, and detail for each blocking defect.

Commits in scope:
EOF
  git -C "$ROOT" log --oneline "${MERGE_BASE}..${HEAD_SHA}"
  echo ""
  echo "Diff stat:"
  git -C "$ROOT" diff --stat "${MERGE_BASE}...${HEAD_SHA}"
  echo ""
  if [[ "$DIFF_BYTES" -le 80000 ]]; then
    echo "Full diff:"
    cat "$DIFF_FILE"
  else
    echo "Diff is ${DIFF_BYTES} bytes (> 80000). Inspect changed files using read-only git commands (e.g., git diff ${MERGE_BASE}...${HEAD_SHA} -- <file>)."
  fi
} > "$PROMPT_FILE"

post_status "pending" "Codex review running (round ${ROUND}/3)"

echo "==> Running Codex read-only review (${CODEX_REVIEW_MODEL:-gpt-6.2-sol}, round ${ROUND}/3) on ${HEAD_SHA:0:7}..."
if ! codex exec \
  -m "${CODEX_REVIEW_MODEL:-gpt-6.2-sol}" \
  -c 'model_reasoning_effort="medium"' \
  -s read-only \
  --ephemeral \
  --output-schema "$SCHEMA_FILE" \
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

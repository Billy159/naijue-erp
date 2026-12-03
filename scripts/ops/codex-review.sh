#!/usr/bin/env bash
set -euo pipefail

ROOT="$(git rev-parse --show-toplevel)"
NODE_BIN="/Users/billy/.local/opt/node-v24.21.0-darwin-arm64/bin"
export PATH="${NODE_BIN}:/opt/homebrew/bin:${PATH}"

REPO="Billy159/naijue-erp"
ROUND="1"
DRY_RUN=0
EFFORT="${CODEX_REVIEW_EFFORT:-low}"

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

if [[ ! "$EFFORT" =~ ^(low|medium|high|xhigh)$ ]]; then
  echo "Invalid CODEX_REVIEW_EFFORT '$EFFORT': must be low, medium, high, or xhigh." >&2
  exit 2
fi

REMOTE_URL="$(git -C "$ROOT" remote get-url origin)"
if [[ ! "$REMOTE_URL" =~ ^(https://github\.com/|git@github\.com:)Billy159/naijue-erp(\.git)?$ ]]; then
  echo "Unexpected origin remote '$REMOTE_URL': expected ${REPO}." >&2
  exit 1
fi

if [[ -n "$(git -C "$ROOT" status --porcelain --untracked-files=no)" ]]; then
  echo "Working tree has uncommitted tracked changes. Commit before running codex-review.sh." >&2
  exit 1
fi

TMP_DIR="$(mktemp -d)"
trap 'rm -rf "$TMP_DIR"' EXIT
META_DIR="${TMP_DIR}/meta"
SANDBOX_CWD="${TMP_DIR}/empty"
mkdir -p "$META_DIR" "$SANDBOX_CWD"

HEAD_SHA="$(git -C "$ROOT" rev-parse HEAD)"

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

if [[ "$DRY_RUN" -eq 0 ]]; then
  HEAD_REF="$(git -C "$ROOT" symbolic-ref --quiet HEAD || true)"
  if [[ "$HEAD_REF" != refs/heads/* ]]; then
    echo "Detached HEAD is not supported. Checkout the PR branch before running codex-review.sh." >&2
    exit 1
  fi
  HEAD_BRANCH="${HEAD_REF#refs/heads/}"
  PR_JSON_FILE="${META_DIR}/pr.json"
  gh pr list --repo "$REPO" --state open --base main --head "$HEAD_BRANCH" --json number,state,baseRefName,headRefOid,isCrossRepository < /dev/null > "$PR_JSON_FILE"
  node -e '
const fs = require("node:fs");
const [prJsonPath, headSha, headBranch] = process.argv.slice(1);
const prs = JSON.parse(fs.readFileSync(prJsonPath, "utf8"));
if (!Array.isArray(prs) || prs.length === 0) {
  throw new Error(`No open PR targeting "main" found for branch "${headBranch}".`);
}
if (prs.length > 1) {
  throw new Error(`Multiple open PRs found for branch "${headBranch}".`);
}
const pr = prs[0];
if (pr.state !== "OPEN") {
  throw new Error(`PR #${pr.number ?? "?"} is not OPEN (state=${pr.state}).`);
}
if (pr.isCrossRepository !== false) {
  throw new Error(`PR #${pr.number} is from a cross-repository fork; refusing to certify.`);
}
if (pr.baseRefName !== "main") {
  throw new Error(`PR #${pr.number} targets "${pr.baseRefName}"; codex-review only certifies PRs targeting "main".`);
}
if (pr.headRefOid !== headSha) {
  throw new Error(`Local HEAD (${headSha}) does not match open PR #${pr.number} head (${pr.headRefOid}). Push first.`);
}
' "$PR_JSON_FILE" "$HEAD_SHA" "$HEAD_BRANCH"
fi

git -C "$ROOT" fetch --quiet origin main < /dev/null
BASE_OID="$(git -C "$ROOT" rev-parse origin/main)"

if ! git -C "$ROOT" merge-base --is-ancestor "$BASE_OID" "$HEAD_SHA"; then
  echo "Branch is behind origin/main (${BASE_OID:0:7}). Merge or rebase origin/main before running codex-review.sh." >&2
  exit 1
fi

if [[ "$HEAD_SHA" == "$BASE_OID" ]]; then
  echo "No commits ahead of origin/main to review (HEAD=${HEAD_SHA})." >&2
  exit 1
fi

NAME_STATUS_NUL="${META_DIR}/name-status.nul"
COMMIT_ADDED_NUL="${META_DIR}/commit-added.nul"
STAT_FILE="${META_DIR}/stat.txt"
DIFF_FILE="${META_DIR}/changes.diff"
SAFE_FILES_TXT="${META_DIR}/safe-files.txt"
SCHEMA_FILE="${META_DIR}/schema.json"
PROMPT_FILE="${META_DIR}/prompt.txt"
OUT_JSON="${META_DIR}/result.json"
STATE_FILE="${META_DIR}/state.txt"
DESC_FILE="${META_DIR}/desc.txt"

git -C "$ROOT" diff --name-status -z --no-renames "${BASE_OID}..${HEAD_SHA}" > "$NAME_STATUS_NUL"
git -C "$ROOT" log --no-merges --diff-filter=d --name-only --pretty=format: -z --no-renames "${BASE_OID}..${HEAD_SHA}" > "$COMMIT_ADDED_NUL"

set +e
node -e '
const fs = require("node:fs");
const { execFileSync } = require("node:child_process");
const [nameStatusPath, commitAddedPath, root, range, statFile, diffFile, safeFilesTxt] = process.argv.slice(1);
const raw = fs.readFileSync(nameStatusPath, "utf8");
const tokens = raw.split("\0");

function isSecretPath(p) {
  const lower = p.toLowerCase();
  const base = lower.split("/").pop() ?? "";
  if (lower === "config/private" || lower.startsWith("config/private/")) return true;
  if ((base === ".env" || base.startsWith(".env.")) && !base.endsWith(".example")) return true;
  if (/\.(key|pem|p12)$/i.test(base)) return true;
  return false;
}

const intermediateHit = fs.readFileSync(commitAddedPath, "utf8").split("\0").filter(Boolean).find(isSecretPath);
if (intermediateHit) {
  console.error(`Blocked: PR commit history introduces secret/private path: ${intermediateHit}`);
  process.exit(10);
}

const deletedSecrets = [];
const safeFiles = [];
for (let i = 0; i + 1 < tokens.length; i += 2) {
  const status = tokens[i];
  const filePath = tokens[i + 1];
  if (!status || !filePath) continue;
  if (isSecretPath(filePath)) {
    if (status === "D") {
      deletedSecrets.push(filePath);
    } else {
      console.error(`Blocked: PR commits secret/private path: ${filePath}`);
      process.exit(10);
    }
  } else {
    safeFiles.push(filePath);
  }
}

const excludeSpecs = deletedSecrets.map((p) => `:(exclude,literal)${p}`);
const baseArgs = ["-C", root, "diff", "--no-ext-diff", "--no-textconv"];
const statOut = execFileSync("git", [...baseArgs, "--stat", range, "--", ".", ...excludeSpecs], {
  encoding: "utf8",
  maxBuffer: 16 * 1024 * 1024,
});
const diffOut = execFileSync("git", [...baseArgs, range, "--", ".", ...excludeSpecs], {
  encoding: "utf8",
  maxBuffer: 64 * 1024 * 1024,
});

fs.writeFileSync(statFile, statOut, "utf8");
fs.writeFileSync(diffFile, diffOut, "utf8");
fs.writeFileSync(safeFilesTxt, safeFiles.join("\n") + (safeFiles.length ? "\n" : ""), "utf8");
' "$NAME_STATUS_NUL" "$COMMIT_ADDED_NUL" "$ROOT" "${BASE_OID}..${HEAD_SHA}" "$STAT_FILE" "$DIFF_FILE" "$SAFE_FILES_TXT"
GUARD_RC=$?
set -e

if [[ "$GUARD_RC" -eq 10 ]]; then
  post_status "failure" "Blocked: PR commits private or credential file"
  exit 1
elif [[ "$GUARD_RC" -ne 0 ]]; then
  post_status "error" "Codex review diff preparation failed"
  exit 1
fi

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

DIFF_BYTES="$(wc -c < "$DIFF_FILE" | tr -d ' ')"

{
  cat <<EOF
You are performing an automated second-opinion code review (round ${ROUND} of 3) for PR commit ${HEAD_SHA} against origin/main (${BASE_OID}) in single-owner internal ERP repository ${REPO} (local path: ${ROOT}).

Trust & scope model:
- Single-owner trusted workflow: both the PR author and the local operator running this script are the repository owner and their trusted local coding agent on the same workstation.
- NEVER report multi-tenant / hostile-PR-author bypasses of GitHub Actions \`pull_request\` workflow loading, \`package.json\` scripts, \`.gitattributes\`, or local workstation sandbox boundaries.
- NEVER report code style, naming preferences, documentation wording, or subjective refactoring suggestions.
- Markdown documentation files (*.md) are non-executable prose: NEVER return verdict="fail" for *.md files unless they leak real secrets or credentials.
- Report ONLY concrete functional bugs in \`${BASE_OID}..${HEAD_SHA}\` that will cause runtime crashes, shell/CLI execution errors, broken builds or broken GitHub Actions runs on clean runners, ERP money/quantity/inventory/SQL/UOW data bugs, application auth/RLS bugs, or accidental secret commits.
- If you need surrounding context beyond the diff below, read immutable git objects via \`git -C "${ROOT}" show "${HEAD_SHA}:<path>"\`.
- Return verdict="pass" with findings=[] when there are zero concrete functional bugs; otherwise return verdict="fail" with exact file, line (integer >= 1), title, and detail.

Commits in scope:
EOF
  git -C "$ROOT" log --oneline "${BASE_OID}..${HEAD_SHA}"
  echo ""
  echo "Diff stat (non-secret files):"
  cat "$STAT_FILE"
  echo ""
  if [[ "$DIFF_BYTES" -le 200000 ]]; then
    echo "Full diff:"
    cat "$DIFF_FILE"
  else
    echo "Diff is ${DIFF_BYTES} bytes (> 200000). Inspect ONLY the non-secret files listed below via \`git -C \"${ROOT}\" diff --no-ext-diff --no-textconv \"${BASE_OID}..${HEAD_SHA}\" -- <file>\`:"
    cat "$SAFE_FILES_TXT"
  fi
} > "$PROMPT_FILE"

post_status "pending" "Codex review running (round ${ROUND}/3)"

echo "==> Running Codex read-only review (${CODEX_REVIEW_MODEL:-gpt-6.2-sol}, effort=${EFFORT}, round ${ROUND}/3) on ${HEAD_SHA:0:7}..."
if ! codex exec \
  -m "${CODEX_REVIEW_MODEL:-gpt-6.2-sol}" \
  -c "model_reasoning_effort=\"${EFFORT}\"" \
  -s read-only \
  --ephemeral \
  --skip-git-repo-check \
  --ignore-rules \
  --output-schema "$SCHEMA_FILE" \
  -o "$OUT_JSON" \
  -C "$SANDBOX_CWD" \
  - < "$PROMPT_FILE"; then
  post_status "error" "Codex review execution failed (round ${ROUND}/3)"
  exit 1
fi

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

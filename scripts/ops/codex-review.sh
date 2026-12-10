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

STAT_FILE="${META_DIR}/stat.txt"
DIFF_FILE="${META_DIR}/changes.diff"
SCHEMA_FILE="${META_DIR}/schema.json"
PROMPT_FILE="${META_DIR}/prompt.txt"
OUT_JSON="${META_DIR}/result.json"
STATE_FILE="${META_DIR}/state.txt"
DESC_FILE="${META_DIR}/desc.txt"

git -C "$ROOT" diff --no-ext-diff --no-textconv --stat "${BASE_OID}..${HEAD_SHA}" > "$STAT_FILE"
git -C "$ROOT" diff --no-ext-diff --no-textconv "${BASE_OID}..${HEAD_SHA}" > "$DIFF_FILE"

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

GIT_DIR_PATH="$(git -C "$ROOT" rev-parse --absolute-git-dir)"
LIVE_LOG_FILE="${CODEX_REVIEW_LOG_FILE:-${GIT_DIR_PATH}/codex-review-live.log}"
HEARTBEAT_SEC="${CODEX_REVIEW_HEARTBEAT_SEC:-15}"
if [[ ! "$HEARTBEAT_SEC" =~ ^[0-9]+$ ]] || (( 10#$HEARTBEAT_SEC < 1 )); then
  echo "Invalid CODEX_REVIEW_HEARTBEAT_SEC '$HEARTBEAT_SEC': must be a positive integer." >&2
  exit 2
fi
HEARTBEAT_SEC="$((10#$HEARTBEAT_SEC))"

DIFF_BYTES="$(wc -c < "$DIFF_FILE" | tr -d ' ')"
DIFF_FILES_COUNT="$(git -C "$ROOT" diff --name-only "${BASE_OID}..${HEAD_SHA}" | wc -l | tr -d ' ')"

{
  cat <<EOF
You are performing an automated second-opinion code review (round ${ROUND} of 3) for PR commit ${HEAD_SHA} against origin/main (${BASE_OID}) in single-owner internal ERP repository ${REPO} (local path: ${ROOT}).

Trust & scope model:
- Single-owner trusted workflow: both the PR author and the local operator running this script are the repository owner and their trusted local coding agent on the same workstation.
- NEVER report multi-tenant / hostile-PR-author bypasses, hypothetical force-added secret/private file scenarios (.gitignore handles local secret exclusion), GitHub Actions \`pull_request\` workflow loading, \`package.json\` scripts, \`.gitattributes\`, or local workstation sandbox boundaries.
- NEVER report code style, naming preferences, documentation wording, or subjective refactoring suggestions.
- Markdown documentation files (*.md) are non-executable prose: NEVER return verdict="fail" for *.md files.
- NEVER report theoretical millisecond-level cross-tab or cross-request TOCTOU races on client-side read/export flows (e.g., assembling an Excel export from multiple read endpoints) that would require introducing a new backend transactional endpoint.
- Report ONLY concrete functional bugs in \`${BASE_OID}..${HEAD_SHA}\` that will cause runtime crashes, shell/CLI execution errors, broken builds or broken GitHub Actions runs on clean runners, ERP money/quantity/inventory/SQL/UOW data bugs, or application auth/RLS bugs.
- If you need surrounding context beyond the diff below, read immutable git objects via \`git -C "${ROOT}" show "${HEAD_SHA}:<path>"\`.
- Return verdict="pass" with findings=[] when there are zero concrete functional bugs; otherwise return verdict="fail" with exact file, line (integer >= 1), title, and detail.

Commits in scope:
EOF
  git -C "$ROOT" log --oneline "${BASE_OID}..${HEAD_SHA}"
  echo ""
  echo "Diff stat:"
  cat "$STAT_FILE"
  echo ""
  if [[ "$DIFF_BYTES" -le 200000 ]]; then
    echo "Full diff:"
    cat "$DIFF_FILE"
  else
    echo "Diff is ${DIFF_BYTES} bytes (> 200000). Inspect the changed files listed below via \`git -C \"${ROOT}\" diff --no-ext-diff --no-textconv \"${BASE_OID}..${HEAD_SHA}\" -- <file>\`:"
    git -C "$ROOT" diff --name-only "${BASE_OID}..${HEAD_SHA}"
  fi
} > "$PROMPT_FILE"

post_status "pending" "Codex review running (round ${ROUND}/3)"
trap '' PIPE

CODEX_MODEL="${CODEX_REVIEW_MODEL:-gpt-6.2-sol}"
{
  echo "==> Running Codex read-only review (${CODEX_MODEL}, effort=${EFFORT}, round ${ROUND}/3, ${DIFF_FILES_COUNT} file(s), ${DIFF_BYTES} bytes) on ${HEAD_SHA:0:7}..."
  echo "==> Live progress log: ${LIVE_LOG_FILE}"
} 2>/dev/null || true

if ! node -e '
const fs = require("node:fs");
const path = require("node:path");
const { spawn } = require("node:child_process");

const [
  model,
  effort,
  schemaFile,
  outJson,
  sandboxCwd,
  promptFile,
  liveLogFile,
  round,
  headSha,
  fileCount,
  diffBytesRaw,
  heartbeatSecRaw
] = process.argv.slice(1);

const startedAt = Date.now();
const diffKb = (Math.max(0, Number(diffBytesRaw) || 0) / 1024).toFixed(1);
const heartbeatMs = Math.max(1000, (Number(heartbeatSecRaw) || 15) * 1000);

function pad2(n) {
  return String(n).padStart(2, "0");
}

function formatElapsed() {
  const sec = Math.max(0, Math.floor((Date.now() - startedAt) / 1000));
  return `${pad2(Math.floor(sec / 60))}:${pad2(sec % 60)}`;
}

function formatClock() {
  const d = new Date();
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())} ${pad2(d.getHours())}:${pad2(d.getMinutes())}:${pad2(d.getSeconds())}`;
}

function appendLog(line) {
  try {
    fs.appendFileSync(liveLogFile, `[${formatClock()}] ${line}\n`, "utf8");
  } catch {}
}

try {
  fs.mkdirSync(path.dirname(liveLogFile), { recursive: true });
  fs.writeFileSync(
    liveLogFile,
    `[${formatClock()}] ==> Codex review started (${model}, effort=${effort}, round ${round}/3, commit ${headSha.slice(0, 7)}, ${fileCount} file(s), ${diffKb} KB)\n`,
    "utf8"
  );
} catch {}

let lastOutputAt = Date.now();
let phase = "启动中";
let cmdCount = 0;
let activeCmd = "";
let stdoutClosed = false;
let stderrClosed = false;
const announcedCmdIds = new Set();

process.stdout.on("error", err => {
  if (err && (err.code === "EPIPE" || err.code === "ERR_STREAM_DESTROYED")) {
    stdoutClosed = true;
  }
});

process.stderr.on("error", err => {
  if (err && (err.code === "EPIPE" || err.code === "ERR_STREAM_DESTROYED")) {
    stderrClosed = true;
  }
});

function safeWrite(stream, closedGetter, setClosed, text) {
  if (closedGetter() || stream.destroyed || !stream.writable) return;
  try {
    stream.write(text);
  } catch (err) {
    if (err && (err.code === "EPIPE" || err.code === "ERR_STREAM_DESTROYED")) {
      setClosed();
    }
  }
}

function emit(message) {
  const clean = String(message || "").replace(/\s+/g, " ").trim();
  if (!clean) return;
  const line = `[${formatElapsed()}] ${clean}`;
  safeWrite(process.stdout, () => stdoutClosed, () => { stdoutClosed = true; }, `${line}\n`);
  appendLog(line);
  lastOutputAt = Date.now();
}

function emitErr(message) {
  const clean = String(message || "").replace(/\r/g, "").trim();
  if (!clean) return;
  const line = `[${formatElapsed()}] [stderr] ${clean}`;
  safeWrite(process.stderr, () => stderrClosed, () => { stderrClosed = true; }, `${line}\n`);
  appendLog(line);
  lastOutputAt = Date.now();
}

function truncate(text, maxLen = 96) {
  const clean = String(text || "").replace(/\s+/g, " ").trim();
  if (clean.length <= maxLen) return clean;
  return `${clean.slice(0, maxLen - 1)}…`;
}

function summarizeCommand(rawCmd) {
  let cmd = String(rawCmd || "").trim();
  cmd = cmd.replace(/^(?:\/bin\/(?:ba|z)?sh|sh|bash|zsh)\s+-(?:l?c)\s+/, "");
  if ((cmd.startsWith("\"") && cmd.endsWith("\"")) || (cmd.startsWith("\x27") && cmd.endsWith("\x27"))) {
    cmd = cmd.slice(1, -1).trim();
  }
  const diffMatch = cmd.match(/\bgit\b[\s\S]*?\bdiff\b[\s\S]*?\s--\s+(.+)$/);
  if (diffMatch) {
    return `查看改动文件：${truncate(diffMatch[1].replace(/^["\x27]|["\x27]$/g, ""), 76)}`;
  }
  const showMatch = cmd.match(/\bgit\b[\s\S]*?\bshow\b[\s\S]*?[0-9a-f]{7,40}:([^\s"\x27\\]+)/i);
  if (showMatch) {
    return `读取上下文：${truncate(showMatch[1], 76)}`;
  }
  return `执行检查命令：${truncate(cmd, 76)}`;
}

function summarizeReasoning(item) {
  const raw = typeof item?.text === "string"
    ? item.text
    : (Array.isArray(item?.summary) ? item.summary.map(s => (typeof s === "string" ? s : (s?.text || ""))).join("\n") : "");
  const lines = raw.split(/\r?\n/).map(l => l.replace(/^\*\*|\*\*$/g, "").replace(/^#+\s*/, "").trim()).filter(Boolean);
  if (lines.length === 0) return "";
  return truncate(lines[0], 92);
}

function handleJsonLine(rawLine) {
  const trimmed = rawLine.trim();
  if (!trimmed) return;
  let ev;
  try {
    ev = JSON.parse(trimmed);
  } catch {
    emit(truncate(trimmed, 120));
    return;
  }
  if (!ev || typeof ev !== "object") return;
  const evType = typeof ev.type === "string" ? ev.type : "";

  if (evType === "thread.started") {
    phase = "深度分析中";
    emit("审查会话已建立，正在加载本次改动...");
    return;
  }
  if (evType === "turn.started" || evType === "task_started") {
    phase = "深度分析中";
    emit(`开始第 ${round}/3 轮代码审查（共 ${fileCount} 个文件，${diffKb} KB）`);
    return;
  }
  if (evType === "item.started") {
    const item = ev.item && typeof ev.item === "object" ? ev.item : {};
    const itemType = typeof item.type === "string" ? item.type : "";
    if (itemType === "reasoning") {
      phase = "深度分析中";
      return;
    }
    if (itemType === "command_execution") {
      const cmd = typeof item.command === "string" ? item.command : (typeof item.cmd === "string" ? item.cmd : "");
      if (cmd) {
        cmdCount += 1;
        phase = "检查代码文件";
        activeCmd = summarizeCommand(cmd);
        if (item.id) announcedCmdIds.add(String(item.id));
        emit(`步骤 ${cmdCount}：正在${activeCmd}`);
      }
      return;
    }
    if (itemType === "agent_message") {
      phase = "汇总审查结论";
      activeCmd = "";
      emit("正在整理最终审查结论...");
      return;
    }
    return;
  }
  if (evType === "item.completed") {
    const item = ev.item && typeof ev.item === "object" ? ev.item : ev;
    const itemType = typeof item.type === "string" ? item.type : "";
    if (itemType === "reasoning") {
      phase = "深度分析中";
      const summary = summarizeReasoning(item);
      if (summary) emit(`分析进展：${summary}`);
      return;
    }
    if (itemType === "command_execution") {
      const cmd = typeof item.command === "string" ? item.command : (typeof item.cmd === "string" ? item.cmd : "");
      const itemId = item.id ? String(item.id) : "";
      const label = cmd ? summarizeCommand(cmd) : (activeCmd || "执行检查命令");
      const exitCode = Number.isInteger(item.exit_code)
        ? item.exit_code
        : (Number.isInteger(item.exitCode) ? item.exitCode : (item.status === "failed" ? 1 : 0));
      const durationMs = Math.max(0, Number(item.duration_ms ?? item.durationMs ?? 0) || 0);
      if (!itemId || !announcedCmdIds.has(itemId)) {
        cmdCount += 1;
        emit(`步骤 ${cmdCount}：${label}${exitCode !== 0 ? `（退出码 ${exitCode}）` : ""}`);
      } else if (exitCode !== 0 || durationMs >= 1500) {
        const durSec = (durationMs / 1000).toFixed(1);
        emit(`步骤 ${cmdCount} 完成：${label}（${durSec}s${exitCode !== 0 ? `，退出码 ${exitCode}` : ""}）`);
      }
      activeCmd = "";
      phase = "深度分析中";
      return;
    }
    if (itemType === "agent_message") {
      activeCmd = "";
      const msgText = typeof item.text === "string" ? item.text.trim() : "";
      if (msgText.startsWith("{")) {
        phase = "汇总审查结论";
        emit("已收到结构化审查结果，正在校验...");
      } else {
        phase = "深度分析中";
        const firstLine = msgText.split(/\r?\n/).map(l => l.trim()).find(Boolean) || "";
        if (firstLine) emit(`审查说明：${truncate(firstLine, 92)}`);
      }
      return;
    }
    if (itemType === "error") {
      const msg = item.message || item.error?.message || (typeof item.error === "string" ? item.error : "");
      if (msg) emit(`提示：${truncate(msg, 120)}`);
      return;
    }
    return;
  }
  if (evType === "turn.completed") {
    const usage = ev.usage && typeof ev.usage === "object" ? ev.usage : null;
    const outTok = Number(usage?.output_tokens ?? usage?.outputTokens ?? 0) || 0;
    const usageNote = outTok > 0 ? `，输出 ${outTok} tokens` : "";
    emit(`Codex 审查执行完成（共执行 ${cmdCount} 次文件检查${usageNote}）`);
    return;
  }
  if (evType === "turn.failed" || evType === "error") {
    const msg = ev.error?.message || ev.message || (typeof ev.error === "string" ? ev.error : "未知错误");
    emitErr(`Codex 审查异常：${truncate(msg, 140)}`);
  }
}

const promptText = fs.readFileSync(promptFile, "utf8");
const child = spawn(
  "codex",
  [
    "exec",
    "-m", model,
    "-c", `model_reasoning_effort="${effort}"`,
    "-s", "read-only",
    "--ephemeral",
    "--skip-git-repo-check",
    "--ignore-rules",
    "--json",
    "--output-schema", schemaFile,
    "-o", outJson,
    "-C", sandboxCwd,
    "-"
  ],
  { stdio: ["pipe", "pipe", "pipe"] }
);

let stdoutBuf = "";
let stderrBuf = "";
let finished = false;

const heartbeatTimer = setInterval(() => {
  if (finished) return;
  if (Date.now() - lastOutputAt >= heartbeatMs) {
    const detail = activeCmd ? `，当前${activeCmd}` : "";
    emit(`仍在运行中（阶段：${phase}${detail}，已执行 ${cmdCount} 次检查）`);
  }
}, Math.min(5000, heartbeatMs));
heartbeatTimer.unref();

function cleanup() {
  finished = true;
  clearInterval(heartbeatTimer);
}

for (const sig of ["SIGINT", "SIGTERM"]) {
  process.once(sig, () => {
    cleanup();
    process.exitCode = sig === "SIGINT" ? 130 : 143;
    try { child.kill(sig); } catch {}
  });
}

child.stdin.on("error", () => {});
child.stdin.end(promptText);

child.stdout.setEncoding("utf8");
child.stdout.on("data", chunk => {
  stdoutBuf += chunk;
  let nl;
  while ((nl = stdoutBuf.indexOf("\n")) >= 0) {
    const line = stdoutBuf.slice(0, nl);
    stdoutBuf = stdoutBuf.slice(nl + 1);
    handleJsonLine(line);
  }
});

child.stderr.setEncoding("utf8");
child.stderr.on("data", chunk => {
  stderrBuf += chunk;
  let nl;
  while ((nl = stderrBuf.indexOf("\n")) >= 0) {
    const line = stderrBuf.slice(0, nl);
    stderrBuf = stderrBuf.slice(nl + 1);
    if (line.trim()) emitErr(truncate(line, 160));
  }
});

child.on("error", err => {
  if (finished) return;
  cleanup();
  emitErr(`无法启动 codex：${err?.message || err}`);
  process.exitCode = 1;
});

child.on("close", (code, signal) => {
  if (finished) return;
  cleanup();
  if (stdoutBuf.trim()) handleJsonLine(stdoutBuf);
  if (stderrBuf.trim()) emitErr(truncate(stderrBuf, 160));
  if (code === 0) {
    process.exitCode = 0;
    return;
  }
  emitErr(`codex 进程异常结束（exit=${code ?? "null"}, signal=${signal ?? "none"}）`);
  process.exitCode = typeof code === "number" && code > 0 ? code : 1;
});
' "$CODEX_MODEL" "$EFFORT" "$SCHEMA_FILE" "$OUT_JSON" "$SANDBOX_CWD" "$PROMPT_FILE" "$LIVE_LOG_FILE" "$ROUND" "$HEAD_SHA" "$DIFF_FILES_COUNT" "$DIFF_BYTES" "$HEARTBEAT_SEC"; then
  post_status "error" "Codex review execution failed (round ${ROUND}/3)"
  exit 1
fi

if ! node -e '
const fs = require("node:fs");
process.stdout.on("error", err => {
  if (err && (err.code === "EPIPE" || err.code === "ERR_STREAM_DESTROYED")) return;
  throw err;
});
const [outJsonPath, round, stateFile, descFile, liveLogFile] = process.argv.slice(1);
const raw = fs.readFileSync(outJsonPath, "utf8");
const data = JSON.parse(raw);
if ((data.verdict !== "pass" && data.verdict !== "fail") || !Array.isArray(data.findings)) {
  throw new Error("Invalid Codex review JSON shape");
}
const passed = data.verdict === "pass" && data.findings.length === 0;
const lines = [
  `\nCodex review verdict: ${passed ? "PASS" : "FAIL"} (round ${round}/3)`,
  `Summary: ${data.summary}`
];
if (data.findings.length > 0) {
  lines.push("Blocking findings:");
  for (const f of data.findings) {
    lines.push(`- [${f.file}:${f.line}] ${f.title} — ${f.detail}`);
  }
}
for (const l of lines) console.log(l);
try {
  fs.appendFileSync(liveLogFile, `${lines.join("\n")}\n`, "utf8");
} catch {}
const state = passed ? "success" : "failure";
const rawDesc = passed
  ? `Codex review passed (round ${round}/3, 0 blocking issues)`
  : `Codex review found ${data.findings.length} blocking issue(s) (round ${round}/3)`;
const desc = rawDesc.replace(/\s+/g, " ").trim().slice(0, 120);
fs.writeFileSync(stateFile, state, "utf8");
fs.writeFileSync(descFile, desc, "utf8");
' "$OUT_JSON" "$ROUND" "$STATE_FILE" "$DESC_FILE" "$LIVE_LOG_FILE"; then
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

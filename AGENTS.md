# 奈爵服饰 ERP 统一工程与发布说明

- **统一源码仓库**：`/Users/billy/Desktop/Workspace/project-007-业务管理系统/naijue-erp`（GitHub 远端 `https://github.com/Billy159/naijue-erp.git`，受保护主干 `main`）
- **已拍板决定记录**：`docs/decisions.md`（开工前必读，已拍板事项和定了不做的事直接照办，不重复追问）
- **正式站**：`https://1n5635n614.goho.co`（Oray 回源本机 `127.0.0.1:18080`，已于 2026-12-03 完成 11/30 19:00 结存零差对齐并开放日常读写开单接口）
- **测试站**：`https://100.91.40.86:18443`（Tailscale 内网直连，与正式库 1:1 同步：35 张表、166 个数据库函数、真实业务数据与账号、独立数据库密码，开放读写接口便于全流程测试；本地 CA 证书见 `config/naijue-test-ca.crt`）
- **服务器结构**：
  - 版本库：`/srv/naijue-erp/releases/<buildId>/`（整包单次 SHA-256 校验解压，前端 `/assets/<buildId>/` 长期强缓存，首页 `/` 与 `/api/*` 不缓存，旧版静态资源自动保留兜底）
  - 蓝绿服务：`naijue-{prod,test}-db.service`、`naijue-{prod,test}-app@{blue,green}.service`、`naijue-{prod,test}-gateway.service`
- **常用命令**（在仓库根目录执行）：
  - 打包并发布到测试站：`./scripts/ops/naijue-ctl.sh deploy-test <版本号>`
  - 测试验收通过后一键推正式站：`./scripts/ops/naijue-ctl.sh promote [版本号]`
  - 秒级回退上一版本：`./scripts/ops/naijue-ctl.sh rollback <test|prod>`
  - 在线从正式库同步最新数据与图片到测试站（正式站零停机）：`./scripts/ops/naijue-ctl.sh sync-test`
  - 查看双环境状态：`./scripts/ops/naijue-ctl.sh status`
- **全自动 PR 迭代标准流程**（主干 `main` 禁止直接推送，一律走 PR）：
  1. 从最新 `origin/main` 切独立分支开发：`git fetch origin main && git checkout --no-track -b <branch> origin/main`（若需用 `git worktree` 并行，工作树必须建在仓库目录外如 `../work/<branch>`，切勿建在仓库子目录内，以免触发 `tests/architecture-gate.test.ts` 的代码行数门禁）。
  2. 本地跑通检查（`npm run check && npm run typecheck:web && npm run test:web:dom && npm run test:web:demo-restoration`）后提交并执行 `git push -u origin <branch>`，开草稿 PR 并保存链接：`PR_URL="$(gh pr create --draft --base main --head <branch> --title "..." --body "...")"`。
  3. 运行 Codex 只读交叉审查：`./scripts/ops/codex-review.sh --round 1`（若报出真漏洞则修复重推并跑 `--round 2`、`--round 3`，最多 3 轮，通过后自动回写 `codex-review` 状态为 `success`）。
  4. 转正式、挂上自动合并并等待双绿合入：`gh pr ready "$PR_URL" && gh pr merge "$PR_URL" --auto --squash && gh pr checks "$PR_URL" --watch`，随后确认 `gh pr view "$PR_URL" --json state --jq .state` 返回 `MERGED`（不带 `--delete-branch`，仓库已开启 `delete_branch_on_merge=true`，由 GitHub 自动删除远端分支，避免独立 worktree 冲突）。
  5. 确认已 `MERGED` 后同步主干并清理本地分支：在主工作树执行 `git checkout main && git pull --ff-only origin main`（若在独立 `git worktree` 开发则先在主工作树 `git pull --ff-only origin main`，再 `git worktree remove <worktree-dir>`），然后执行 `git branch -D <branch>` 删除已 Squash 合并的本地分支；若改动涉及运行代码（`apps/`、`packages/`、`adapters/`、`config/public-host.json`），按 `deploy-test` → 核实 → `promote` → `status` 完成上线闭环；仅改文档或本地脚本时无需重启线上服务。

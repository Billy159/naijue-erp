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
  1. 从最新 `origin/main` 切独立分支开发（若需用 `git worktree` 并行，工作树必须建在仓库目录外如 `../work/<branch>`，切勿建在仓库子目录内，以免触发 `tests/architecture-gate.test.ts` 的代码行数门禁）。
  2. 本地跑通检查（`npm run check && npm run typecheck:web && npm run test:web:dom && npm run test:web:demo-restoration`）后提交推送，开草稿 PR：`gh pr create --draft --base main --title "..." --body "..."`。
  3. 运行受保护主干上的 Codex 只读交叉审查脚本：`git fetch origin main && bash <(git show origin/main:scripts/ops/codex-review.sh) --round 1`（日常一律从受保护的 `origin/main` 读取可信脚本与内嵌 Schema 执行，避免任何 PR 通过修改工作树脚本绕过门禁；主干已有门禁后，任何触碰 `.github/` 或 `scripts/ops/codex-review.sh` 的 PR 默认会被拦截，须经 Billy 批准后传 `--allow-gate-edit`；仅首次主干尚无该脚本的引导 PR 在人工核验后执行分支内脚本。若报出真漏洞则修复重推并跑 `--round 2`、`--round 3`，最多 3 轮，通过后自动回写 `codex-review` 状态为 `success`）。
  4. 转正式并挂上自动合并：`gh pr ready && gh pr merge --auto --squash --delete-branch`，等待 `ci-check` 与 `codex-review` 双绿后由 GitHub 自动 Squash 合并并删分支。
  5. 切回本地 `main` 执行 `git pull --ff-only origin main`；若改动涉及运行代码（`apps/`、`packages/`、`adapters/`、`config/public-host.json`），按 `deploy-test` → 核实 → `promote` → `status` 完成上线闭环；仅改文档或本地脚本时无需重启线上服务。

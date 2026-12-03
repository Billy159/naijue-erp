# Billy 已拍板决定记录

本文件只记录 Billy 亲口拍板过的项目决策与明确“不做”的边界，带日期与结论。所有 Agent 开工前先读本文件，已拍板事项直接照办，不再重复追问。

## 已拍板决定

- **2026-12-03｜代码仓库与主干保护**：统一源码仓库关联 `https://github.com/Billy159/naijue-erp.git`，主干 `main` 开启分支保护，禁止任何人和任何 Agent 直接向 `main` 推送代码，所有改动一律走独立分支与 PR。
- **2026-12-03｜全自动 PR 迭代与上线模式**：日常迭代走「拉独立分支 → 本地检查通过后推分支开草稿 PR → Codex 只读交叉审查（`gpt-6.2-sol`，只抓真会出错的漏洞，最多 3 轮，结果写回 `codex-review` 状态）+ GitHub Actions 全量自动检查（`ci-check`）→ 双绿后自动转正式 PR 并由 GitHub 自动 Squash 合并及删除分支」。合并同步回本地 `main` 后：
  - 若改动涉及运行代码（`apps/`、`packages/`、`adapters/`、`config/public-host.json`），自动执行 `./scripts/ops/naijue-ctl.sh deploy-test <版本号>` 核实通过后再 `promote` 上正式站并核验 `status`。
  - 若仅改动文档、`.github/` 或本地运维脚本，则不触发无谓的线上重启。
- **2026-12-03｜先问清单（其余一律全自动闭环）**：仅当涉及删数据、停服、额外花钱、对外发消息或公开评论、改产品方向、新建或轮换密钥、修改仓库公开/私有或访问权限时，才停下请示 Billy；清单之外由 Agent 全权做完、上线并核实后汇报结果。
- **2026-12-03｜单据弃审权限与历史冗余接口收口**：1）调拨单与销货单统一禁止营业员（`SALESPERSON`）弃审（`UNAPPROVE`），仅管理员与仓库人员可弃审；2）删除未启用且口径不含历史迁移单据的 `/sales/settlement-statistics/query` 接口；3）下线旧版单季节商品写接口 `/products/commands`，全栈统一仅保留 `/products/v2/commands`。

## 定了不做的事

- **2026-12-03｜不自建重型自动化中台**：不搭云端事件中台、独立本地 CI 虚拟机服务器或飞书审批卡片，直接复用 GitHub 免费 Actions + 本机 Codex + 现有 `scripts/ops/naijue-ctl.sh` 蓝绿发布脚本。
- **2026-12-03｜审查只抓真漏洞、不刷屏公开评论**：Codex 审查不挑代码风格、命名偏好或主观写法，也不往公开 PR 评论区发长篇评论，统一通过 GitHub Commit Status 回写 `codex-review` 门禁状态并在本地终端输出明细。
- **2026-12-03｜暂不改数据库连接池复用**：`runtime27-command-issuer.ts` 每次归还销毁连接（`raw.release(true)`）换取零会话状态残留，当前同机低并发场景下维持现状，不做过早池化改造。

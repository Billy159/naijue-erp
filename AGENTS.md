# 奈爵服饰 ERP 开发与发布边界

- **全量检查**：改动后运行 `npm run check`（覆盖依赖校验、全仓 3 份 TypeScript 配置检查、构建冒烟、架构门禁与前后端测试）；数据库基线校验见 `npm run verify:postgres`。
- **主干与发布**：`main` 受保护，一律切分支提 PR → 本地跑 `./scripts/ops/codex-review.sh`（最多 3 轮，结果写回 Commit Status，不发 PR 长评论）→ 与 CI 双绿后 Squash 合并；涉及运行代码（`apps/`、`packages/`、`adapters/`、`config/public-host.json`）通过 `./scripts/ops/naijue-ctl.sh` 完成 `deploy-test` 核实与 `promote`（环境地址与证书路径见脚本帮助，本机定时备份目录 `~/Backups/naijue-erp/`）。
- **正式站与正式库硬门禁**（由 `scripts/ops/naijue-ctl.sh` 与 `tests/release-gate.test.ts` 守卫）：
  - **正式站只允许发 `origin/main` 的包**：`naijue-ctl.sh promote` 与 `switch prod` 强制校验远端发布包 `release.json` 中的 `sourceCommit` 已合入 `origin/main` 且来自干净工作区（`dirty === false`），未合 PR 一律拦截（测试站 `deploy-test` / `switch test` 允许特性分支验证）。
  - **正式库迁移随 `main` 走**：数据库迁移统一走 `./scripts/ops/naijue-ctl.sh migrate <test|prod> [migration.sql]`；测试库可提前验证特性分支迁移，正式库迁移（含 `promote` / `switch prod` 自动执行的迁移）强制校验 SQL 文件已合入 `origin/main` 且内容完全一致，仅在 PR 合入 `main`、准备切正式站时执行，严禁绕过脚本直连正式库跑未合入迁移。
- **模块权限红线**：财务模块（「付款单」「收款单」「往来调账」「费用单」「其他收入单」「账户互转」及往来对账/资金/费用报表，含采购桥接应付总额与供应商应付账款）仅对 `ADMIN` 与 `FINANCE` 开放，`WAREHOUSE` 与 `SALESPERSON` 不可见；进货单与后续库存盘点单对 `ADMIN` 与 `WAREHOUSE` 开放完整权限（进货单含单价与金额），对 `SALESPERSON` 与 `FINANCE` 完全隐藏并拦截（库存流水仅向营业员展示纯文本单号，不透出供应商与进价）。
- **财务往来口径（已确认）**：按 Billy 确认的既有核算口径，T+ 迁移的历史销货单（`stock_basis = 'CUTOFF_HISTORY'`）无现结记录（`sales_settlement` 为空）即代表批发挂账赊销，财务往来对账与客户余额一律将其全额计入客户应收，后续由收款单冲减。
- **先问清单**：删数据、停服、额外花钱、对外发消息/公开评论、改产品方向、新建或轮换密钥、修改访问权限前先向 Billy 确认；其余按既定流程闭环完成。

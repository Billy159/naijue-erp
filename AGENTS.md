# 奈爵服饰 ERP

- **校验**：`npm run check`（涉及数据库迁移时加跑 `npm run verify:postgres`）。
- **发布**：`main` 受保护，切分支提 PR → 独立只读审查清零真缺陷且 `ci-check` 全绿后 Squash 合并 → 运行代码经 `./scripts/ops/naijue-ctl.sh` 先 `deploy-test` 核实再 `promote`。
- **先问 Billy**：删数据、停服、额外花钱、对外发消息/公开评论、改产品方向、新建或轮换密钥、修改访问权限。

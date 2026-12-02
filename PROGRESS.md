## 启动摘要（任务 0）
- **理解的目标**：将奈爵服饰 ERP 收敛为顶层唯一主仓 `naijue-erp`，清理退役死代码与全部 64 位 SHA-256 指纹锁、立 35 表单一基线 SQL、拆千行总装配器并加防回潮门禁，非测试代码+SQL 压至 `<= 65,000` 行，最终在测试站全验通过后蓝绿零停机上线正式站 `rel-20261202-clean-v1`。
- **执行顺序**：任务 0（5 组基线核对）→ 任务 1（立主仓/归档/改私钥路径/重写 README）→ 任务 2（按打包可达性删死代码/扶正 `apps/web/src/app`）→ 任务 3（导出 35 表 166 函数基线 SQL/拆 417 指纹锁/红绿反验）→ 任务 4（拆 `create-app.ts` 路由/去内部过度防御/合碎模块/加架构门禁与红绿反验）→ 任务 5（测试站全验 → 正式站 `promote` 与复核）。
- **最大风险**：① 改坏 `serve-main.mjs` 配置解析或前端样式加载顺序导致测试站启服/页面回退；② 导出基线 SQL 漏掉角色、触发器、RLS 或列级权限；③ 删测试时误伤现行 35 表有效业务测试。全程坚持增量提交、反向红绿验证，异常即 `rollback`。

## 执行进度
- [x] 任务 0（2026-12-02）：5 组实测基线全部核对通过（Node `v24.21.0`、本地 PG `17.11`、HEAD `0763b829`、`typecheck` 0 错、`test:web:dom` 14 组全绿，双站 `ready: true, dbReady: true`，双库精确 `35` 表、`166` 函数）。
- [x] 任务 1（2026-12-02）：建立顶层唯一主仓 `naijue-erp`（`main` 分支），保留 `tools/tplus-1900-sync/`，迁入私钥至 `config/private/release.key`（`0600`），归档历史目录至 `archive-20261202/`，重写 `README.md` 与 `AGENTS.md`。
- [x] 任务 2（2026-12-02）：按打包可达性清掉退役死代码、旧发布/导入脚本与 6 个旧浏览器测试壳，前端扶正迁入 `apps/web/src/app` 并直接写入 `<title>奈爵服饰 ERP</title>`；`find *demo-replica*` 为空、`typecheck` 0 错、`npm test` 2,984/2,984（`skipped=0`）、`test:web:dom` 与 `test:web:demo-restoration` 全绿、`build-release check-step2` 退出码 0。
- [ ] 任务 3：导出 35 表单一基线 SQL 并拆掉全部运行时 SHA-256 指纹锁。
- [ ] 任务 4：拆分 `create-app.ts` 路由、合并碎模块并建立架构防回潮门禁。
- [ ] 任务 5：部署测试站 `rel-20261202-clean-v1` 全验并蓝绿切换正式站。

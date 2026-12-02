# 奈爵服饰 ERP 统一工程与发布说明

- **统一源码仓库**：`/Users/billy/Desktop/Workspace/project-007-业务管理系统/naijue-erp`（分支 `main`）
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

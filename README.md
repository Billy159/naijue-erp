# 奈爵服饰 ERP v0.0.1

奈爵服饰生产级业务管理系统（TypeScript + Fastify + React 19 + Arco Design + PostgreSQL 17），覆盖库存状况与流水、商品与条码管理、销货单、调拨单、往来单位及基础设置。

## 运行环境与双站架构

- **Node.js**：`24.21.0`（本机路径 `/Users/billy/.local/opt/node-v24.21.0-darwin-arm64/bin`），npm `11.9.0`+
- **数据库**：PostgreSQL `17`（本机 `/Library/PostgreSQL/17/bin`），`naijue_erp` 模式精确包含 **35 张业务表**、**166 个数据库函数**及完整行级权限策略（RLS）
- **正式站**：`https://1n5635n614.goho.co`（蓝绿双槽零停机部署，已对齐 2026-11-30 19:00 结存并开放日常读写开单）
- **测试站**：`https://100.91.40.86:18443`（Tailscale 内网直连，与正式库 1:1 结构，开放完整读写验收；自签 CA 见 `config/naijue-test-ca.crt`）
- **运维私钥**：`config/private/release.key`（权限 `0600`，已在 `.gitignore` 中忽略，严禁提交入库）

## 本地开发、检查与启动

```bash
export PATH="/Users/billy/.local/opt/node-v24.21.0-darwin-arm64/bin:$PATH"

# 一键全检（依赖校验 + 类型检查 + 编译构建 + 冒烟 + 全部单元测试）
npm run check
npm run typecheck:web
npm run test:web:dom
npm run test:web:demo-restoration

# 打包发布制品（输出 dist/releases/<buildId>.tar.gz 与 .sha256）
node scripts/release/build-release.mjs --build-id <buildId>

# 全自动 PR 交叉审查（始终从受保护的 origin/main 读取可信脚本执行 Codex 只读审查，最多 3 轮）
git fetch origin main && bash <(git show origin/main:scripts/ops/codex-review.sh) --round 1

# 本地启动后端服务（需提供权限 0600 的私有运行时 JSON，字段参考 config/release/production-target.example.json）
node apps/api/src/serve-main.ts --config /abs/path/to/runtime.json
```

## 5 条发布与运维命令

在仓库根目录执行 `./scripts/ops/naijue-ctl.sh`（默认读取 `config/private/release.key`）：

1. `./scripts/ops/naijue-ctl.sh deploy-test <版本号>` — 打包、上传、单次 SHA-256 校验解压并切换测试站蓝绿槽
2. `./scripts/ops/naijue-ctl.sh promote [版本号]` — 将测试站已验证版本零停机蓝绿切入正式站
3. `./scripts/ops/naijue-ctl.sh rollback <test|prod>` — 秒级回退测试站或正式站至上一活跃版本
4. `./scripts/ops/naijue-ctl.sh sync-test` — 正式站零停机在线克隆正式库与商品图片至测试站（日常发版勿误触）
5. `./scripts/ops/naijue-ctl.sh status` — 查看正式站与测试站活跃槽位、版本号及 `ready`/`dbReady` 健康状态

服务器版本目录位于 `/srv/naijue-erp/releases/<buildId>/`，蓝绿服务为 `naijue-{prod,test}-app@{blue,green}.service` 与 `naijue-{prod,test}-gateway.service`。

## 目录地图

- `apps/api/src/`：Fastify HTTP 服务入口（`serve-main.ts`）、总装配器（`create-app.ts`）及 `routes/` 下按认证、商品、库存、销货、调拨、基础设置拆分的域路由模块
- `apps/web/`：前端应用（`src/app/`）、共享请求通道（`src/transport/`）、样式清单、生产静态资源构建脚本与 DOM 回归测试
- `packages/domain/`：精确金额/数量值对象、商品/SKU/条码/单据核心领域规则
- `packages/application/`：业务用例编排、入参校验、权限策略与端口定义
- `packages/authentication/`：scrypt/兼容口令编解码、会话策略与登录限流工作门
- `adapters/postgres/`：PostgreSQL 有界连接池、35 表读写仓储、单一基线建表 SQL（`migrations/0001_baseline_schema.sql`）与内置基础字典种子（`migrations/0002_builtin_dictionaries.sql`）
- `adapters/media/`：商品图片编解码（sharp）与私有受控媒体暂存/分发
- `config/`：公开主机配置模板、测试站 CA 证书与本地忽略的私有密钥目录 `config/private/`
- `.github/workflows/ci.yml`：GitHub Actions 全量自动检查流水线（`ci-check`，覆盖依赖校验、类型检查、构建、单测与前端 DOM 测试）
- `docs/decisions.md`：Billy 已拍板决定与“定了不做的事”清单
- `scripts/ops/codex-review.sh`：本机 Codex（`gpt-6.2-sol` 只读）交叉审查脚本，结果写回 GitHub `codex-review` 状态
- `scripts/ops/naijue-ctl.sh`：双环境蓝绿发布、回退与状态检查入口
- `scripts/release/build-release.mjs`：前后端一体化生产发布包构建脚本
- `tests/`：后端业务规则、金额、权限、协议与架构门禁测试

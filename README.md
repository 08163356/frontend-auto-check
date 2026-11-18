# frontend-auto-check

**需求自闭环自动化套件（可迁移版）**：把「需求文档 → 逐条验收点 → 用例 → 执行 → 带锚点的报告网址」这条链路，做成任何项目、任何 AI 都能用的通用能力。

> 这是从一套已落地的冒烟自闭环系统里**重新抽取**出来的独立公共项目：核心与业务彻底分离，不含任何内网地址、账号、token 或产品专有信息。
> 现有生产项目保持不动；本仓库可独立演进、被多个项目引用。

## 30 秒跑起来（不需要 WinServer、不需要浏览器、不需要装任何依赖）

```bash
git clone https://github.com/08163356/frontend-auto-check.git
cd frontend-auto-check
npm test          # 全套自测
npm run demo      # 完整需求自闭环，纯本地 in-process
```

`npm run demo` 会在本地跑完：拆验收点 → 推个人沙箱（含自定义原语）→ 查模块/作者 → 执行 → 逐条给出「满足 / 不满足 / 待确认」+ 报告网址 → 只保存跑通的用例 → 询问是否加入主线（不会自动加）。

## 两套运行方式，都必须能用

| 模式 | 命令 | 需要什么 |
|---|---|---|
| **本地** | `node bin/local.mjs demo` / `node mcp/server.mjs`（stdio MCP） | 只要 Node >= 20。无服务器、无浏览器、无 token |
| **独立部署** | `node bin/serve.mjs` + `FAC_MODE=remote node mcp/server.mjs --http` | 一台执行机 + 真实 adapter（Playwright 等） |

两者共用同一套 `core/` 和 MCP 工具；`npm test` 会分别验证两条路径生成的结论、验收判定和报告锚点一致。详见 `docs/04-本地模式与独立部署.md`。

## 把它用到你的项目

```bash
node bin/init.mjs --out ../my-app-check --name my-app --suite 回归测试 --adapter playwright
node bin/init.mjs --out ../standalone --copy-core     # 完全独立，不依赖本目录
```

你只需要写三样东西：

1. `project.yaml`（或 gitignored 的 `project.local.yaml`）——地址、端口、模块规则；
2. `adapters/<name>/adapter.mjs`——`primitives` / `assertions` / `knownEnums()`，见 `adapters/ADAPTER.md`；
3. `cases/**.yaml`——每条带 `module` / `author` / `covers`。

完整步骤见 `docs/03-迁移与接入手册.md`。

## 能力一览

| 能力 | 说明 |
|---|---|
| 需求接入 | `feature_intake` 拆 AC；信息不足返回 `missing` 让 AI 去问人，不许编 |
| 用例骨架 / 自检 | `case_scaffold` 自动写 module/author/covers；`case_selfcheck` 拦 TODO、未注册原语、假通过写法 |
| 个人沙箱 | `workspace_push` 推 YAML + 自定义原语；叠加在主线上跑，不碰主线；72h 清理 |
| 按模块跑 | `modules` 查有哪些模块、谁开发/改过、多少用例；`go(module)` 只跑指定模块 |
| 忙时提示 | 占用时不排队，返回谁在跑、跑什么、已多久、进度、预计还要几分钟、建议几点再来 |
| 验收 | `acceptance` 逐条「满足 / 不满足 / 待确认」+ 原因 + `report.html#case-<id>` 深链 |
| 跑通入库 | 只保存 passed 用例 + 原语 + fixtures + 验收点到 `contrib/`，可选自动推 git；失败如实标 pending |
| 确认后加入主线 | `contrib_promote` 两步：先返回问题问用户，明确同意后才加入；不复制进 `cases/` |
| 中文轮次名 | `<模块>-YYYYMMDD-HHMM`；写进被测系统的数据锚点另用纯 ASCII |
| 边界用例标准 | `modules.boundaryPolicy` 给 AI 的硬性要求：空值、特殊字符、超长、空态、上限、权限、最后一页、负例 |

## 目录

```
core/        通用核心（零业务硬编码、零第三方依赖）
mcp/         MCP 工具注册表 + stdio/HTTP 双传输
adapters/    adapter 契约 + 零依赖 demo 实现
bin/         local（本地一键）/ serve（独立部署）/ init（生成新项目）
cases/       demo 主线用例
schema/      原语 / 断言 / 用例 schema
config/      project.example.yaml（全部占位）
docs/        01 完整总结 · 02 分层设计 · 03 迁移手册 · 04 双模式
             05 配置参考 · 06 脱敏清单
tests/       core / local / remote / redact 四组自测
```

## 设计红线

- **core 不写死任何地址、端口、身份头、分支、仓库、产品文案**；全部走 `core/config.mjs` + adapter。
- **不把密钥写进仓库**：token 只从 `FAC_*` 环境变量或仓库外 `tokenFile` 读；`project.local.yaml` / `runtime/` / `*.token` 全部 gitignore。
- **断言失败永远报「不满足」，绝不改断言让它通过**；自动修正只限沙箱草稿、最多 3 轮。
- **别人的用例不自动混入主线**，必须用户明确确认。
- `tests/selftest-redact.mjs` 是推送前的硬门禁：命中内网地址/账号/token/本机路径即失败。

## 文档索引

| 想看什么 | 文件 |
|---|---|
| 来源项目做对了什么、踩了哪些坑 | `docs/01-项目完整总结.md` |
| 哪些抽成通用、哪些留给 adapter | `docs/02-通用化分层与设计.md` |
| 新项目怎么接 | `docs/03-迁移与接入手册.md` |
| 本地跑 vs 部署跑 | `docs/04-本地模式与独立部署.md` |
| 每个配置项 / FAC_* 变量 | `docs/05-配置参考.md` |
| 公共仓库脱敏约束 | `docs/06-脱敏清单.md` |
| adapter 怎么写 | `adapters/ADAPTER.md` |

## License

MIT

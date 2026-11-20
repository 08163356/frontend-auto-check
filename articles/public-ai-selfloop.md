# AI前端需求的自闭环MCP

> 对外发布版 · 全文脱敏 · 项目：[frontend-auto-check](https://github.com/08163356/frontend-auto-check)
>
> **一句话**：把一份前端需求文档交给 AI，AI 通过 MCP 自动拆验收点、生成用例、在隔离沙箱里执行，最后逐条返回「满足 / 不满足 / 待确认」和能直接定位到用例的报告网址；人只需要点开网址判断是否符合预期。

---

## 0 · 一页看懂（总）

**它到底是什么**：一套以 MCP（Model Context Protocol）为入口的自动化验收工具。任何支持 MCP 的 IDE / AI 客户端接上它，就能把「需求文档」变成「可点开的验收结论」，中间不要求人在本地 clone 用例仓库、不要求人工写测试点、不要求人工整理报告。

**三条最重要的能力**

1. **需求自闭环**：文档 → 验收点 AC-1…n → 用例 → 沙箱执行 → 逐条结论 + 锚点网址。
2. **结论可信**：不许猜文案、不许把失败断言改成通过、不许把别人的用例自动混进回归集。
3. **用例可沉淀**：只保存跑通的用例，记录模块与作者；是否加入主线回归，必须人明确确认。

```mermaid
flowchart LR
    DOC[需求文档 / Bug 描述] --> AI[IDE 里的 AI · 接入 MCP]
    AI -->|工具调用| AG[执行代理]
    AG --> WS[个人沙箱 · 叠加]
    AG --> RUN[用例执行器]
    WS -.叠加.-> RUN
    RUN --> ADP[adapter · 业务能力]
    RUN --> REP[报告与逐条验收]
    REP -->|锚点网址| HUMAN[人 · 判断是否符预期]
    RUN --> SAVE[跑通入库 contrib]
    SAVE -.确认后参与.-> RUN
```

| 指标 | 数值 |
| --- | --- |
| 完整链路 | 9 步 |
| MCP 工具 | 22 个（stdio / HTTP 双传输） |
| 通用核心模块 | 14 个，零第三方依赖 |
| 验收结论 | 3 态（满足 / 不满足 / 待确认） |
| 运行方式 | 2 套（本地零依赖 / 独立部署） |
| 自动修正上限 | 3 轮，断言不成立一律不修 |
| 本机自测 | 25 + 23 + 9 + 3 项全过 |

**两条链路，别混淆**

| 链路 | 输入 | AI 做什么 | 产出 |
| --- | --- | --- | --- |
| **主链路：需求自闭环** | 需求文档 | 拆验收点、生成用例、执行、判定 | 逐条验收结论 + 报告网址 |
| **相邻工作流：缺陷验证** | Bug 描述 + 表格化复现步骤 | 在 IDE 里修改业务代码，再用本项目跑验收 | 一份测试报告（详见 §2.3） |

第二条不是本 MCP 的「第二个已实现功能」：MCP 自身**不自动修改业务代码**，它的红线是只出报告、不改代码。文章 §2.3 会如实说明这条组合用法和它的边界。

---

## 1 · 为什么做：传统自测断在哪

| 断点 | 代价 |
| --- | --- |
| 需求 → 用例 | 人要自己写测试点；AI 自由发挥会臆造按钮文案、菜单层级、枚举值 |
| 用例 → 执行 | 要 clone 用例仓库、配环境、装浏览器，别人很难复用 |
| 执行 → 结论 | 结果散在日志和截图里，没有「哪条需求满足、哪条不满足」的逐条结论 |
| 用例 → 复用 | 跑完就丢，别人写同一功能时从零开始 |

最危险的是**假通过**：断言「某元素不存在」，但页面还没渲染完 —— 「还没渲染」被当成「不渲染」。所以这套系统每一步都配了闸门：信息不全就返回 `missing` 去问人；文案和选择器必须先 `probe` 真实页面；草稿必须过 `case_selfcheck`；结论里 `failed` 一律原样上报。

---

## 2 · 核心能力（分）

### 2.1 主场景：在 IDE 里接入 MCP

**这套能力的使用场景，就在开发者自己的 IDE 里**（Cursor、WorkBuddy 或其他支持 MCP 的客户端），把 MCP 接上即可。

```json
{
  "mcpServers": {
    "auto-check": {
      "command": "node",
      "args": ["<套件路径>/mcp/server.mjs"]
    }
  }
}
```

独立部署时换成 HTTP 传输：

```json
{
  "mcpServers": {
    "auto-check": {
      "url": "http://<your-runner-host>:9092/mcp",
      "headers": { "Authorization": "Bearer <token>" }
    }
  }
}
```

> **为什么不做成智能体 / 独立对话形态**：早期调研过把入口放到独立智能体或聊天窗口，但这些地方毕竟不是工作环境 —— 代码、分支、需求文档的上下文不容易读到，AI 拿不到完整上下文就容易臆造。最终选择让能力长在 IDE 里，配置一次 MCP 就能用，上下文天然完整。这也写进了「明确不做」。

### 2.2 需求自闭环：九步

```mermaid
flowchart TD
    S1[1 · feature_intake 拆 AC] --> S2[2 · case_scaffold 骨架]
    S2 --> S3[3 · probe 真实现场]
    S3 --> S4[4 · case_selfcheck 拦截]
    S4 --> S5[5 · workspace_push 沙箱]
    S5 --> S6[6 · go 执行]
    S6 --> S7[7 · progress 轮询]
    S7 --> S8[8 · acceptance 三态网址]
    S8 --> S9[9 · contrib 只存跑通的]
```

| 步 | 工具 | 产出 | 防呆 |
| --- | --- | --- | --- |
| 1 | `feature_intake` | `acceptance[]`、`missing[]` | 信息不全去问人，不许编 |
| 2 | `case_scaffold` | YAML 骨架 | 写操作默认 `automation: hold` |
| 3 | `probe` | 结构化现场 | 一次只允许一个探测 |
| 4 | `case_selfcheck` | `findings[]` | TODO、未注册原语、缺模块/覆盖 → 报错 |
| 5 | `workspace_push` | 沙箱目录 | 路径白名单、大小与数量上限 |
| 6 | `go` | `runId`、报告网址 | 占用时返回带 ETA 的 `busy` |
| 7 | `progress` | `finished / running` | 单次请求失败不算结束 |
| 8 | `acceptance` | 三态 + 原因 + 网址 | 断言不成立报「不满足」 |
| 9 | 自动入库 | 入库项 + 推送状态 | **只收 `passed`** |

三种验收状态分别对应：覆盖它的用例全过、有断言不成立、没有用例覆盖或受阻。每条都带一句话原因和能定位到用例的锚点网址。

### 2.3 相邻工作流：Bug 描述 + 表格步骤 → 改完自己出报告

这是一条**已经在真实案例里跑通的组合用法**，但要说清楚边界：

```mermaid
flowchart LR
    B[Bug 描述 + 表格化复现步骤] --> IDE[IDE 里的 AI 修改业务代码]
    IDE --> CASE[用本项目生成 / 补充验收用例]
    CASE --> RUN[跑一轮冒烟]
    RUN --> REPORT[测试报告 + 截图]
    REPORT --> H[人确认修复是否成立]
```

- 人把 Bug 的复现步骤写成表格（页面 / 操作 / 预期 / 实际），交给 IDE 里的 AI；
- AI 在业务代码里改，改完用本项目的 MCP 跑一轮验收，产出测试报告与截图；
- **MCP 本身不自动改业务代码**。它的红线是「只出报告，不改用例让它变过」，断言不成立一律报「不满足」交给人；自动修正只限 AI 自己在沙箱里生成的用例草稿，且最多 3 轮。

因此这不是「MCP 的第二个已实现功能」，而是**在 IDE 里由 AI 改代码、由本项目负责验证出报告**的组合工作流。真实案例：某前端页面的历史记录「查看变更」弹窗曾出现「标题在、正文却是错误提示」；按表格步骤修复后跑验收，第一轮仍判失败、第二轮才通过（2/2），报告与两张截图都留档。对外版本只展示脱敏后的报告示意，见 §5。

### 2.4 个人沙箱、模块与作者、用例沉淀

- **沙箱只叠加不复制**：目录按 `<user>/<session>` 隔离，只接受 `cases/**/*.yaml`、`primitives/*.mjs`、`fixtures/**`；用例按 id 覆盖主线或新增，主线文件始终只有一份；沙箱轮不写漂移基线，72 小时过期。
- **模块与作者**：每条用例写 `module` / `author` / `contributors` / `covers`；`modules` 可查有哪些模块、谁开发改过；`go(module)` 可只跑某个模块。轮次名改成 `<模块>-YYYYMMDD-HHMM`，中文用于报告目录，写进被测系统数据的标记另用纯 ASCII `anchorId`。
- **只存跑通的**：沙箱轮结束后只把 `passed` 用例连同用到的原语、fixtures、验收点、报告网址存进 `contrib/<人>/<会话>/`；推送凭据没配就如实标 `pending`。
- **两步确认**：`contrib_promote` 不带 `confirm` 只返回问题，把问题原样问用户；明确同意后才打标记，作为叠加层参与主线，**不复制进 `cases/`**。

### 2.5 让结论可信的纪律

| 纪律 | 做法 |
| --- | --- |
| 不许猜 | 产品文案归 adapter 的 `knownEnums()`，信息不足返回 `missing` |
| 不许假通过 | 断言「不存在」前必须等就绪；未注册原语 / TODO 直接报错 |
| 不许改断言 | `failed` 即产品问题，一律原样上报 |
| 不许自动混入 | 别人的用例加入主线必须人确认 |
| 不许污染业务数据 | 报告目录用中文轮次名，写进系统的锚点用纯 ASCII |
| 忙时不排队 | 返回谁在跑、已多久、进度、预计还要几分钟、建议几点再来 |

---

## 3 · 架构与通用化

```mermaid
flowchart TB
    M[入口层 · MCP 工具注册表] --> AG[控制层 · 执行代理]
    AG --> CORE[通用核心 · 零业务硬编码]
    CORE --> ADP[adapter · 唯一业务边界]
    CORE --> OUT[报告 + 逐条验收网址]
    CFG[config · 地址/规则/上限] --> CORE
```

新项目只写三样：一份 `project.yaml`、一个 `adapter.mjs`（`primitives` / `assertions` / `knownEnums()`）、自己的用例。通用核心不含任何地址、身份头、分支或产品文案；token 只从环境变量或仓库外文件读取。

```bash
node bin/init.mjs --out ../my-app-check --name my-app --suite 回归测试 --adapter playwright
node bin/init.mjs --out ../standalone --copy-core   # 完全独立，不依赖套件目录
```

---

## 4 · 两套运行方式

| 维度 | 本地零依赖 | 独立部署 |
| --- | --- | --- |
| 需要服务器 | **不需要** | 需要一台执行机 |
| 需要浏览器 | 不需要（纯内存 demo adapter） | 需要（真实 adapter） |
| 入口 | `node bin/local.mjs demo` / stdio MCP | `node bin/serve.mjs` + MCP HTTP |
| 报告 | 本地 `report.html` | 报告服务提供网址 |

两条路径共用同一套核心与工具注册表；自测同时验证两者生成的结论字段与报告锚点一致。

---

## 5 · 实证：脱敏后的报告示意

> 对外版本不放真实截图、内网地址和产品信息。下面是一份**结构完全相同、内容已脱敏**的报告示意。完整可运行示例与代码见 GitHub 仓库。

**结论**：冒烟通过（2/2，通过率 100%）

| 用例 | 层级 | 结果 | 耗时 |
| --- | --- | --- | --- |
| `l0-site-up` 站点可打开并落到列表页 | L0 / p0 | passed | 5.8s |
| `l1-detail-dialog` 展开行后查看变更，差异弹窗有正文 | L1 / p1 | passed | 22.0s |

`failed / blocked / agent_failed` 均为 0。上一轮弹窗「标题在、正文却是错误提示」被判失败，修复后本轮才通过 —— 这正是「结论可信、不为通过而改断言」的实证。

```text
[满足]   AC-1  all 1 covering case(s) passed
         <report-base>/<模块>-20261116-0936/report.html#case-l0-site-up
[不满足] AC-6  detail assertion did not hold: expect 100, actual 4
         <report-base>/<模块>-20261116-0936/report.html#case-l1-detail-dialog
[待确认] AC-4  no case covers this criterion
         <report-base>/<模块>-20261116-0936/report.html
```

**下载 / 展示地址（外部）**

- 仓库：<https://github.com/08163356/frontend-auto-check>
- 本文 Markdown：<https://github.com/08163356/frontend-auto-check/blob/master/articles/public-ai-selfloop.md>
- 本文 HTML：<https://github.com/08163356/frontend-auto-check/blob/master/articles/public-ai-selfloop.html>
- 直接打开 HTML：<https://raw.githubusercontent.com/08163356/frontend-auto-check/master/articles/public-ai-selfloop.html>

> 素材说明：目前有真实测试报告与两张收尾截图，但没有录屏 / 视频文件；因此用「报告 + 截图 + 结构示意」代替，并在文中注明。

---

## 6 · 验证数据

| 验证项 | 结果 |
| --- | --- |
| 核心纯函数自测 | 25 项全过 |
| 本地完整闭环 | 23 项全过 |
| 独立部署 HTTP 链路 | 9 项全过 |
| 真实入口（stdio MCP / serve / init） | 3 项全过 |
| 端到端自闭环（真实 MCP） | 38 项全过，满足 5 / 不满足 1 / 待确认 1 |
| 按模块实跑 | 功能模块、主线子模块各一轮通过 |
| 忙时估算实测 | 提示「还要约 9 分钟、19:23 后再来」，实际 19:23 结束 |
| 脱敏 | 两套独立扫描，0 命中 |

---

## 7 · 明确不做与边界用例标准

**明确不做**：AI 自动修改业务代码（MCP 红线，只出报告）；智能体 / 独立对话形态（不是工作环境，上下文不易读）；多人并行、排队、槽位、数据池；个人 token、审计、配额；桌面录制生成用例；单独的验收报告页面与回写需求系统。

**边界用例标准**（本次不补过往模块，后续写新用例按此执行）：正常路径之外覆盖空值 / 无结果空态、特殊字符与超长文本、上限与未选、翻到最后一页、权限与工作区差异、他人锁定 / 已有草稿等状态差异、写操作边界（先 `hold` 并写 `holdReason`）、需求明确「不该发生」的负例。每条都要写 `module` / `author` / `covers`。

---

## 8 · 30 秒上手与项目信息

```bash
git clone https://github.com/08163356/frontend-auto-check.git
cd frontend-auto-check
npm test       # 全套自测
npm run demo   # 完整需求自闭环，纯本地 in-process
```

| 项 | 值 |
| --- | --- |
| 项目 | `frontend-auto-check` |
| 许可 | MIT |
| 依赖 | 零第三方依赖，Node.js ≥ 20 |
| 文档 | `docs/01` 完整总结、`02` 分层设计、`03` 迁移手册、`04` 双模式、`05` 配置参考、`06` 脱敏清单 |

<details>
<summary>附录：22 个 MCP 工具（前缀可配）</summary>

`feature_intake` · `case_scaffold` · `case_selfcheck` · `case_traps` · `go` · `run` · `progress` · `get_report` · `list_runs` · `acceptance` · `workspace_push` · `workspace_list` · `workspace_drop` · `probe` · `probe_result` · `modules` · `contrib_list` · `contrib_get` · `contrib_push` · `contrib_promote` · `healthcheck` · `mode`

</details>

---

**结语**：这套系统真正想解决的不是「让自动化测试更快」，而是**让结论可信** —— 不许猜、不许改断言、不许把别人的用例悄悄混进回归集、不许把没跑通的东西说成通过。剩下的，交给一个网址，交给人来判断。

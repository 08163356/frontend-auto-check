# Adapter 契约（唯一的业务边界）

套件核心不认识任何被测系统。所有交互能力由一个或多个 adapter 提供。

## 最小实现

```js
export default {
  id: 'my-app',
  primitives: { 'open-page': async (ctx, args) => ({ ok: true }) },
  assertions: { 'result-ok': async (ctx, args, st) => ({ pass: true, evidence: '' }) },
}
```

## 字段

| 字段 | 必需 | 签名 | 说明 |
|---|---|---|---|
| `id` | 是 | string | 标识 |
| `primitives` | 是 | `{ [name]: (ctx, args) => Promise<{ok, ...}> }` | 步骤实现。`ok:false` → 用例判 `agent_failed` |
| `assertions` | 是 | `{ [type]: (ctx, args, state) => Promise<{pass, evidence, desc}> }` | 断言实现。`pass:false` → 用例判 `failed` |
| `knownEnums` | 否 | `() => object` | 真实文案/枚举，供 `case_scaffold` 展示，防 AI 臆造 |
| `open` | 否 | `(ctx) => Promise<void>` | 每轮开始，建浏览器/会话 |
| `close` | 否 | `(ctx) => Promise<void>` | 每轮结束，释放资源 |

## ctx

```js
{
  config,          // 完整配置（含 __root、__resultsDir 等）
  runId,           // 报告轮次名（可能含中文）
  anchorId,        // 纯 ASCII，写进被测系统的数据锚点用这个
  user, layer, caseId, outDir, screenshots,
  stepResults,     // { [stepId]: 原语返回值 }，断言从这里读
  matrix, target, identity,
}
```

## 参数解析（用例里 `with:` / 断言字段）

| 写法 | 解析为 |
|---|---|
| `$steps.<id>.<field>` | 上一步返回值里的字段 |
| `$runId` / `$anchorId` | 本轮标识 |
| `$config.<a>.<b>` | 配置值 |
| `$matrix.<key>` | matrix 展开值 |
| `$overlay/fixtures/<path>` | 沙箱 fixtures 绝对路径（多个叠加目录按序查找） |

## 沙箱自定义原语（叠加层）

放在 `workspaces/<user>/<session>/primitives/*.mjs`：

```js
export const meta = [{ id: 'my-prim', desc: '做什么', params: {}, mutation: false }]
export default function register(P, ctx, helpers) {
  P['my-prim'] = async (ctx, args) => ({ ok: true, message: '' })
}
```

- 与内置原语同名会覆盖（仅本轮生效，报告里记告警）。
- `mutation: true` 的原语只能用在 `writes: true` 且已放开的用例里；项目方在 adapter 里自行实施门禁。
- 加载失败不会让整轮崩掉，会记录到 `overlay.errors`。

## playright 版骨架

见 `../docs/03-迁移与接入手册.md` 第 3 节。要点：

- `ctx.config.target.baseUrl` 取地址，不写死。
- 身份头取 `ctx.config.identity.header`，值取 `ctx.user`。
- 原语返回结构化字段（不要只返回布尔），断言才有证据可写。
- 数字/布尔比较一律 `String()` 归一化，避免类型不一致导致假失败。
- 断言"某元素不存在"之前必须先等页面就绪，否则会假通过。

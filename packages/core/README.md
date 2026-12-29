# Silvermoon Core

`@silvermoon-ai/core` 是 TypeScript 进程内库。ESM 包根导出 `SilvermoonCore`、
`CoreError`、`abiVersion`（`0.1.0`）及协议类型。方法接收参数本身，异步返回 JSON
值或抛出 `CoreError`，没有 RPC 信封。完整的 30 个 Action、18 个 Query、
返回值、权限和错误码见[公开协议](../core-protocol/README.md)。不提供旧快照 API 或 L3 调度接口。

```ts
import { SilvermoonCore, type WorkbenchClient } from "@silvermoon-ai/core";

async function example(host: WorkbenchClient) {
  const core = new SilvermoonCore({ host, squad: "/squads/demo" });
  const { generation } = await core.query({ type: "squad.get" });
  const identity = {
    actor: { kind: "assistant" },
    expectedGeneration: generation,
  } as const;
  await core.apply({
    ...identity,
    action: { type: "task.create", taskId: "release" },
  }); // null
  return core.batch({
    ...identity,
    operations: [
      {
        kind: "apply",
        action: { type: "task.setTitle", taskId: "release", title: "发布" },
      },
      { kind: "query", query: { type: "task.get", taskId: "release" } },
    ],
  }); // [Task]
}
```

## 接入与信任边界

- 注入 IPAB Host 0.3.x
  `WorkbenchClient`，包内只声明需要的结构子集，不依赖或连接 Kernel。
  `squad`
  是内容树绝对路径，不是本地目录；实例只访问其下的相对路径，不解析 URI 或宿主文件系统链接。
  可在不同实例共享同一连接。
- 可信管理层负责初始化：在 Squad 下绑定 UTF-8 `squad.json`，
  如
  `{"generation":"11111111-1111-4111-8111-111111111111","rev":0,"name":"示例","description":""}`。
  Core 不将缺失或损坏的账本静默初始化。后续该文件还维护 `tasks`（ID 数组）、
  `tags` 和 `bulletins`；`tasks/<id>/task.json`
  保存内部任务记录，包括历史签收主体和版本。
  L1 返回存储字节，L2 投影才是公开模型，例如 `attestations` 按 `gateId` 索引。
  任务点查仅读目标和不变量需要的依赖；任务写入为验证依赖图和传播终态读取全部任务元数据，
  不下载交付物正文。缺失索引目标、重复 JSON 键或违反不变量的记录报
  `CORRUPT_STATE`。
- **两参数构造仅用于已认证的进程内调用**。Host 不提供业务主体认证；不得转发外部自报的
  `actor`、代理确认或提案。对接外部请求时，先验证原始 JSON（含重复键）、会话与授权，
  用认证结果构造请求，并可在构造时注入 `authorize(actor)` 与当前会话绑定，返回非
  `true` 即拒绝写入。
  不将任意 JS Proxy 当作安全边界。
- 可信准备层先冻结契约、检查包和提交，生成真实 CID 与受限路径。提交目录必须为
  `tasks/<taskId>/stages/<stageId>/sub-<本步版本>`，不带末尾斜杠。Core 在固定根对引用执行
  `content.inspect`，比较实际 CID，再用同一头提交。提案和签收复核契约，签收还复核交付物和相关检查包。
  冲突后不会重写路径或逻辑前置条件。
  可信层须保护冻结路径不被外部覆盖。Host 不提供 Worker 身份证明或任意本地目录冻结接口。

## 快照与提交

每次调用固定一个
`content.snapshot()`，批内按顺序读己之写并复制每份答案。纯读不带身份和世代，
不提交。每次写入消耗一个版本；整批只用一次
`content.commit({expectedHead, changes})`
发布最终文件绑定。批内步骤失败附零基
`index`，不返回中间答案；预上传的未绑定文件不构成发布。
仅 `content.headConflict` / `content.pathConflict`
从头重裁，最多三次尝试；世代变化报
`STALE`，持续冲突报 `CONFLICT`。提交响应丢失报
`COMMIT_UNKNOWN`，调用方须核对结果，不可盲重试。

`list` 保留 Host 顺序与
`next`，单页最多 100 条；同一批次的各页共用根，跨调用不会延续快照。
`read` 返回带填充的标准 Base64。批内可读取新元数据字节，文件 CID 由 `uploadFile`
返回。
Host 0.3.x 没有预览修改后目录 CID 的接口，`uploadCar` / `downloadCar`
不等于目录预演；批内对受影响目录的 `stat` 或需要其子目录新 CID 的 `list`
会报 `STORAGE_ERROR` 并取消整批，而非返回旧值或提前提交。

## 验证

仓库根运行 `pnpm --filter @silvermoon-ai/core check`，
再运行 `pnpm --filter @silvermoon-ai/core test-mutations` 与
`pnpm --filter @silvermoon-ai/core check-consumer`。`build` 后可单独运行
`test`、`typecheck` 或 `test-coverage`。`test/host.test.ts`
对公开入口执行协议向量与隔离 Host
测试；内部规则继续执行定向契约、深度 5 有界搜索、512 张五任务 DAG 和至少 6000 条状态化序列。
按 fast-check 的失败信息将 `CORE_REPLAY` 设成 `次数,种子,收缩路径` 后可重放。

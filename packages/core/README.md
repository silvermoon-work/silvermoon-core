# Silvermoon Core

`@silvermoon-ai/core` 是 TypeScript 进程内库。ESM 包根导出 `SilvermoonCore`、
`CoreError`、`abiVersion`（`0.2.0`）及协议类型。方法接收参数本身，异步返回 JSON
值或抛出
`CoreError`，没有 RPC 信封。完整的 25 个 Action、16 个 Query（3 个 L1、13 个 L2）、
返回值、权限和错误码见[公开协议](../core-protocol/README.md)。不提供旧快照 API 或 L3 调度接口。

```ts
import { SilvermoonCore, type RootClient } from "@silvermoon-ai/core";

async function example(root: RootClient) {
  const core = new SilvermoonCore({ root });
  const { generation } = await core.query({ type: "squad.get" });
  const identity = {
    actor: { kind: "assistant" },
    expectedGeneration: generation,
  } as const;
  await core.apply({
    ...identity,
    action: { type: "task.create", taskId: "release" },
  }); // { candidateCid }，仅推进该临时根
  return core.batch({
    ...identity,
    operations: [
      {
        kind: "apply",
        action: { type: "task.setTitle", taskId: "release", title: "发布" },
      },
      { kind: "query", query: { type: "task.get", taskId: "release" } },
    ],
  }); // { answers: [Task], candidateCid }
}
```

## 接入与信任边界

- 注入 IPAB Host 同构
  `RootClient`，包内只声明需要的结构子集，不依赖或连接 Kernel。
  一根对应一个 Squad；`squad.json` 直达 `/squad.json`，L1 的 `stat/list("")`
  读根，
  `read("")` 非法。实例不接受正式路径或旧 `{ host, squad }`
  参数，不解析 URI 或宿主文件系统链接。
  可信装配层只能向写入口传 `createTemporaryRoot({ cid: A })` 返回的
  `draft.client`；
  纯读可注入固定快照的同构只读门面。
- 可信管理层负责初始化：在 Squad 下绑定 UTF-8 `squad.json`，
  如
  `{"generation":"11111111-1111-4111-8111-111111111111","rev":0,"name":"示例","description":""}`。
  Core 不将缺失或损坏的账本静默初始化。后续该文件还维护 `tasks`（ID 数组）
  和 `bulletins`；`tasks/<id>/task.json`
  保存内部任务记录，包括历史签收主体和版本。
  L1 返回存储字节，L2 投影才是公开模型，例如 `attestations` 按 `gateId` 索引。
  任务点查仅读目标和不变量需要的依赖；局部写不读取无关任务，也不下载交付物正文。
  缺失索引目标、重复 JSON 键或违反不变量的记录报
  `CORRUPT_STATE`。
- Runtime 独立维护 `tags/`；Core 不维护标签索引，不提供标签动作、查询或过滤。
  提交只绑定 `squad.json`
  与变更的任务元数据，不覆盖标签和其他扩展文件。L1 仍可按通用规则读取它们。
- `Task.workspace` 必填，初值为空串。仅 Assistant 可通过
  `{ type: "task.setWorkspace", taskId, workspace }`
  写入不透明字符串。Core 原样保存，
  不作路径解析或文件系统访问；写入刷新执行版本，使在途提交失效。不兼容旧工作区对象或旧
  `squad.json` 的 `tags` 字段。
- **构造仅用于已认证的进程内调用**。Host 不提供业务主体认证；不得转发外部自报的
  `actor`、代理确认或提案。对接外部请求时，先验证原始 JSON（含重复键）、会话与授权，
  用认证结果构造请求，并可在构造时注入 `authorize(actor)` 与当前会话绑定，返回非
  `true` 即拒绝写入。
  不将任意 JS Proxy 当作安全边界。
- 可信准备层先将契约、检查包和交付物绑定到同一临时根的约定相对路径，再调用 Core。
  仅上传、只提供 CID 或只存在于正式根或另一临时根均不可见。提交目录必须为
  `tasks/<taskId>/stages/<stageId>/sub-<本步版本>`，不带末尾斜杠。Core 在固定根对引用执行
  `content.inspect`，比较实际 CID，再用同一头提交。提案和签收复核契约，签收还复核交付物和相关检查包。
  契约和检查包不能指向 `tasks` 或
  `tasks/<id>`：账本写入可改变这些目录的 CID，即使目录已存在于固定根也不例外。
  应绑定到独立子路径；该限制不影响 L1 读取或约定路径下的交付物。
  **Worker 不预测 `nextRev`**，只向可信调用层交付内容和任务锁。协议的 `propose`
  要求显式 `artifactPath`，因此调用层须按所见 `squad.rev + 本批此前写入数 + 1`
  准备目录，不能用 `task.rev`
  推算。若其他写入抢先推进小队版本，原路径可能不再匹配；
  Core 不会重写路径或逻辑前置条件。调用层须在确定未提交后重新读取并准备，
  未引用的预冻结目录由调用层清理。预冻结先于账本事务，不属于同一次原子提交。
  可信层须保护冻结路径不被外部覆盖。Host 不提供 Worker 身份证明或任意本地目录冻结接口。

## 快照与提交

安灯是任务级停线状态。Worker 与 Runner 只能拉灯；阶段调整、停用和重新激活均保留
`andon`，亮灯任务不会派生共识或 `completed`。删除原阶段后
`andon.stageId` 仍是历史定位，不绑定后来同 ID 的新阶段。只有 Assistant 可用
`task.resolveAndon` 匹配 `andon.atRev`
显式解除，作废仍在途的提交并按当前结构重新判定。
`task.close` 可以清灯，但任务进入不可逆的 `closed`，不复线。
`user` 不是公开主体；未类型检查的调用若提供格式正确的 `user` 身份，
且写入仅为拉灯或解灯，Core 返回 `FORBIDDEN`，不调用授权回调，也不访问 Host。

每次调用固定一个
`content.snapshot()`，批内按顺序读己之写并复制每份答案。纯读不带身份和世代，
不提交。每次写入消耗一个版本；整批只用一次
`content.commit({expectedHead, changes})`
在临时根内提交最终文件绑定。`apply` 返回 `{ candidateCid }`，含写 `batch`
返回 `{ answers, candidateCid }`；纯读批仍只返回答案数组。候选来自本次提交回执，
并校验 `previousHead`
等于固定快照；不从事后读取或批内预览推断。批内步骤失败附零基
`index`，不返回中间答案；预上传的未绑定文件不构成发布。
仅 `content.headConflict` / `content.pathConflict`
从头重裁，最多三次尝试；世代变化报
`STALE`，持续冲突报 `CONFLICT`。提交响应丢失报
`COMMIT_UNKNOWN`，调用方须核对结果，不可盲重试。

**临时提交不是正式发布，也不是 RPC 成功。**
Runtime 独占并保留临时根租约，直到候选不再需要保护。
只有 Runtime 可以在主客户端发起正式路径绑定，以最初读到的正式 CID `A`
作为 `expect: { kind: "equal", cid: A }`（不是预置后的临时 HEAD），并用
`expectedHead: null`
保留其他路径的并发更新。正式发布和回执确认前不能返回外部 RPC 成功。

写入先读取完整的任务 ID 清单。修改标题、优先级等局部动作只加载目标任务及其历史引用的前向闭包（含 Ledger
Gate 和关闭引用）；
添加 Ledger
Gate 时也加载新引用的闭包以检测环。新建未登记任务只检查同名路径是否存在孤儿文件，不下载旧任务元数据。
冻结内容仍按动作关联的路径核验，不遍历无关交付物；已冻结的引用缺失或内容被替换均返回
`CORRUPT_STATE`。

关闭任务仍全量加载。提交、通过门禁等可能推进阶段的动作，只有实际使任务完成才补齐其余任务：
没有反向依赖索引，必须发现所有等待该终态的任务并传播到不动点。`task.list`
仍全量读取。
局部写入只校验已加载范围中的历史；无关损坏在点读该任务或全量扫描时才暴露。
每次尝试内同一任务元数据只加载一次，并保留同批的暂存版本。删除阶段不会擦除本次已读取的原始提交 ID；
后续扩载仍会检查原快照中的重复 ID。清单仍随任务总数增长，前向闭包最坏也可能覆盖全队。

`list` 保留 Host 顺序与
`next`，单页最多 100 条；同一批次的各页共用根，跨调用不会延续快照。
`read` 返回带填充的标准 Base64。批内可读取新元数据字节，文件 CID 由 `uploadFile`
返回。
写后 `stat`、`list` 通过本地 UnixFS 目录合成读取变化，包括新建的父目录。
按照 IPAB Kernel ABI 1.0 §4.1 和 §4.3，按需从 `downloadCar`
的首条记录读取并核对目录块，
取出原链接及累计字节数 `Tsize`
后即停止消费流；分片目录还按 CID 读取 HAMT 子分片。
不遍历未变交付物，复用其链接，按 UTF-8 排序和 256 KiB 阈值重建变更路径上的目录，
每次写入只使涉及的祖先缓存失效。分页将变更的直接子项与 Host 页面合并。
预览不发布临时根；中间目录 CID 是内容标识，不承诺已在 Host 中持久化。

## 验证

仓库根运行 `pnpm --filter @silvermoon-ai/core check`，
再运行 `pnpm --filter @silvermoon-ai/core test-mutations` 与
`pnpm --filter @silvermoon-ai/core check-consumer`。`build` 后可单独运行
`test`、`typecheck` 或 `test-coverage`。`test/host.test.ts`
对公开入口执行协议向量与替身测试；内部规则继续执行定向契约、深度 5 有界搜索、512 张五任务 DAG 和至少 6000 条状态化序列。
真实 Host 测试使用 `test/fixtures/ipab-root.mjs`；复跑步骤见贡献指南。
按 fast-check 的失败信息将 `CORE_REPLAY` 设成 `次数,种子,收缩路径` 后可重放。

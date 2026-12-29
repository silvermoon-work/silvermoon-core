# 贡献指南

按 `.node-version` 和根 `package.json` 的 `packageManager`
选择开发工具，在仓库根运行
`pnpm install` 和 `pnpm check`。依赖变更需同时提交 `pnpm-lock.yaml`。

`pnpm check` 先运行
`pnpm check-core`（构建、类型检查、Lint、格式、测试、覆盖率和包检查），再检查根配置、全仓代码和格式，最后运行协议测试。单独运行
`pnpm lint` 前先执行 `pnpm --filter @silvermoon-work/silvermoon-core build`
生成类型声明。

修改协议生成器 `scripts/lib/core-protocol.mjs` 后运行：

```sh
node scripts/lib/core-protocol.mjs
pnpm test
```

检查并提交生成的 Schema 和对应测试向量。`pnpm test` 仅运行协议测试。
Core 的用例重放和单项命令见[包说明](packages/core/README.md)。

CI 在主线推送和拉取请求上运行根检查，并验证 Node.js 22 和 24 的兼容性。
默认 Node.js 环境还在根检查通过后执行：

```sh
pnpm --filter @silvermoon-work/silvermoon-core test-mutations
pnpm --filter @silvermoon-work/silvermoon-core check-consumer
```

# 贡献指南

按 `.node-version` 和根 `package.json` 的 `packageManager`
选择开发工具，在仓库根运行
`pnpm install` 和 `pnpm check`。依赖变更需同时提交 `pnpm-lock.yaml`。

`pnpm check` 先运行
`pnpm check-core`（构建、类型检查、Lint、格式、测试、覆盖率和包检查）和
`pnpm check-protocol`（协议构建和包检查），再检查根配置、全仓代码和格式，最后运行协议测试。
单独运行 `pnpm lint` 或 `pnpm typecheck` 前先执行 `pnpm -r build` 生成类型声明。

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
pnpm --filter @silvermoon-work/silvermoon-core-protocol check-consumer
```

两个包各自运行严格的 publint。`check-consumer` 打包并离线安装实际 tarball，
检查交付文件、许可证、映射、类型和运行时导出。`prepack` 会重建对应包。

## 发布前置条件

仓库尚无发布工作流。`publishConfig.access` 不会自动发布。
后续需逐包配置 npm Trusted Publisher，绑定组织、仓库、审核过的工作流和明确的
GitHub Environment，只有发布作业可用 `id-token: write`，不存储 npm 令牌。
发布须单独授权包名、版本和提交，核验标签映射、主线归属和该提交全部主线 CI
结果，确认版本未占用；禁止递归发布。手动触发仅允许演练。

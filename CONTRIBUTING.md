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

检查并提交生成的 Schema 和对应测试向量。`pnpm test`
运行协议测试和发布目标选择测试。
Core 的用例重放和单项命令见[包说明](packages/core/README.md)。

CI 在主线推送和拉取请求上运行根检查，并验证 Node.js 22 和 24 的兼容性。
默认 Node.js 环境还在根检查通过后执行：

```sh
pnpm --filter @silvermoon-ai/core test-mutations
pnpm --filter @silvermoon-ai/core check-consumer
pnpm --filter @silvermoon-ai/core-protocol check-consumer
```

两个包各自运行严格的 publint。`check-consumer` 打包并离线安装实际 tarball，
检查交付文件、许可证、映射、类型和运行时导出。`prepack` 会重建对应包。

## 隔离 IPAB Host 联调

在独立检出使用 IPAB `5a26c08292f75a08e2051fe952b43f6b83b1eda5`
的锁文件与工具链，
运行 `pnpm --filter "@ipab/host..." -r build`；在本仓库运行 `pnpm -r build`。
将 `packages/core/test/fixtures/ipab-root.mjs` 复制到该 IPAB 检出的
`apps/cli/test/`，在该应用的 `node_modules/@silvermoon-ai/core` 链接本仓库的
`packages/core`（Windows 可用目录 junction）。在 IPAB 的 `apps/cli` 运行：

```sh
pnpm exec tsc --ignoreConfig --strict --noUncheckedIndexedAccess --exactOptionalPropertyTypes --skipLibCheck --noEmit --allowJs --checkJs --types node --module nodenext --target es2022 test/ipab-root.mjs
node --test test/ipab-root.mjs
```

夹具自建专用 IPC、`stateDir` 和数据根，结束时释放租约并清理本轮 Host，
不连接默认 Host。测试中的正式 CAS 由外层夹具执行，不属于 Core。

## 发布前置条件

两个包各自用 `deliverable.yaml` 声明，根工作区保持私有。

| npm 包                         | 工作区目录               | 正式触发标签格式                         |
| ------------------------------ | ------------------------ | ---------------------------------------- |
| `@silvermoon-ai/core`          | `packages/core`          | `@silvermoon-ai/core@<version>`          |
| `@silvermoon-ai/core-protocol` | `packages/core-protocol` | `@silvermoon-ai/core-protocol@<version>` |

逐包在 npm 配置 Trusted Publisher：组织 `silvermoon-work`、仓库
`silvermoon-core`、工作流文件名 `publish-npm.yaml`、GitHub Environment `npm`。
维护者需先确认 npm
scope 权限、首次发布方式和私有仓库的来源证明支持，配置环境审批和标签保护。
仅发布作业使用
`id-token: write`；自动提供的 GitHub 令牌只读 CI 证据，不存储 npm 令牌。
前置条件不满足时停止，不使用占位包或令牌兜底。

[发布工作流](.github/workflows/publish-npm.yaml)
每次只选一个包。手动演练只允许在
`main` 上输入完整包名、清单中的精确版本和当前 40 位提交 SHA，始终为 dry-run。
正式发布必须事先单独授权包名、版本和提交，只接受指向该提交的新建完整版本标签。
稳定版 `x.y.z` 使用 `latest`；候选版 `x.y.z-rc.n` 使用 `rc`，同一目标版本从
`rc.0` 连续递增。

选中包构建并通过严格 publint 后，`prepublishOnly` 使用根依赖
`@silvermoon-work/devtool.publish-gate`
的默认模式，检查提交属于 main、实际标签与版本、
已有的同 SHA 主线 push
CI、注册表版本和运行时及 peer 依赖。默认质量检查、所有 Node.js
矩阵和 `CI verification (v2)` 均须成功，后者由 `Release verification (v1)`
的确认步骤显式验证。
证据缺失、状态未知、版本已存在或依赖未发布均阻断；不在发布流程重跑 CI，不递归发布。

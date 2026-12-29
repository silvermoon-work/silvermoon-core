# Silvermoon Core

本仓库维护两个面向 npm 公开分发的包，不包含 CLI 或 Runner。根工作区保持私有。
配置[发布工作流](CONTRIBUTING.md#发布前置条件)不代表版本已经发布。GitHub 仓库仍为私有。

- [@silvermoon-ai/core](packages/core/README.md)：通过注入的 IPAB Host
  RootClient 读取 Squad 快照、执行裁决并在临时根中原子提交，正式发布由 Runtime 负责。
- [@silvermoon-ai/core-protocol](packages/core-protocol/README.md)：进程内 JSON
  ABI、Schema 和一致性向量。

协议测试检查 Schema 和向量，Core 测试还将向量直接送入公开的进程内接口并检查最终状态。

## 跨仓使用

待各包正式发布后按需安装，二者互不依赖：

```sh
npm install @silvermoon-ai/core
npm install @silvermoon-ai/core-protocol
```

发布前可在对应包目录运行 `pnpm pack`，在消费项目中用 `npm install` 加本地
`.tgz` 路径安装。两个包均提供 ESM 和类型声明。源码及映射随包分发；
访问 GitHub 源码链接仍需仓库权限。

## 开发

使用 Node.js 26.15.1 和 pnpm 11.28.12：

```sh
pnpm install --frozen-lockfile
pnpm check
```

单项验证和生成步骤见[贡献指南](CONTRIBUTING.md)。

## 来源

两个包、协议生成器和测试来自
[silvermoon-work/silvermoon 的提交 92165c25d390999e0d72ab911ce0b2845c31fbc8](https://github.com/silvermoon-work/silvermoon/commit/92165c25d390999e0d72ab911ce0b2845c31fbc8)。
沿用原项目的 [MIT 许可证](LICENSE)。

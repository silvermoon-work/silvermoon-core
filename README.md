# Silvermoon Core

本仓库维护两个私有工作区包，不包含 CLI 或 Runner，也不向 npm 发布。

- [@silvermoon-work/silvermoon-core](packages/core/README.md)：基于 Squad 快照进行确定性裁决、查询和编解码。
- [@silvermoon-work/silvermoon-core-protocol](packages/core-protocol/README.md)：进程内 JSON
  ABI、Schema 和一致性向量。

协议测试检查 Schema 和向量，不代表 Core 已实现协议中的全部接口。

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

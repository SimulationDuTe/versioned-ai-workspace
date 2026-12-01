<div align="center">

# VAW — Versioned AI Workspace

**可嵌入、确定性、版本化的 AI 工作上下文库。**

[English](README.md) · [简体中文](README.zh-CN.md)

![Version](https://img.shields.io/badge/version-v1.1.0-blue)
![License](https://img.shields.io/badge/license-MIT-green)
![Node](https://img.shields.io/badge/node-%3E%3D24.0.0%20%3C25.0.0-brightgreen)
![Core Dependencies](https://img.shields.io/badge/%40vaw%2Fcore%20deps-0-success)
![Tests](https://img.shields.io/badge/tests-32%20files%20%2F%2094%20passing-brightgreen)

</div>

---

**VAW** 为 AI 应用提供 Git 级别的确定性工作上下文管理能力：不可变 **WorkCommit DAG**、原子 **Turn Checkpoint** 协议、受治理的 **知识版本管理**、**三路上下文压缩合并（Context Squash Merge，含自定义合成决议）**、传递性 **依赖失效传播**、**三区上下文编译器**、**版本安全 FTS5 检索**、不可变 **输入回执（InputReceipt）与溯源（Blame）**，以及 **外置敏感载荷物理擦除**。

### 为什么坚持 Library-First？（ADR-012）

VAW 刻意**不是**一个完整的 Agent 运行时，**不是**独立守护进程或服务端，也**不是** UI 或 MCP Server 产品：

- **零大模型 SDK 绑定**：不内置 OpenAI / Anthropic 等任何厂商 SDK。
- **零网络依赖**：100% 离线确定性执行，无任何强制 LLM 调用。
- **清晰的职责边界**：宿主应用掌控 Agent 循环、模型提供商、工具、界面与业务策略；VAW 专注版本化上下文状态机、持久化不变量与信任/安全边界。

---

## 整体架构

```mermaid
flowchart LR
  Host["宿主应用<br/>(Agent Loop / UI / Tools / LLM Provider)"]
  Ports["可选策略端口<br/>(Extractor / Matcher / Compressor / Policy / Provider)"]
  Core["@vaw/core v1.1.0<br/>(纯 TypeScript · 0 运行时依赖)<br/>WorkCommit DAG · 知识治理<br/>三路合并 · 三区编译器 · 回执与溯源"]
  SQLite["@vaw/sqlite v1.1.0<br/>(Node 24 内置 node:sqlite)<br/>WAL + FULL · BEGIN IMMEDIATE<br/>FTS5 · 数据库不可变触发器 · Secure Delete"]

  Host --> Core
  Host -.-> Ports
  Ports -.-> Core
  Core --> SQLite
```

### 包总览

| 包名 | 版本 | 运行时依赖 | 核心特性 |
| --- | --- | --- | --- |
| [`@vaw/core`](packages/core/) | `1.1.0` | **0**（无任何 `node:*` 或 SQLite 导入） | 49 个公开服务方法、15 个强类型 `VawError` 子类、RFC 8785 JCS 规范哈希、5 个可选策略端口、5 类提交后事件 |
| [`@vaw/sqlite`](packages/sqlite/) | `1.1.0` | `@vaw/core` + Node 24 内置 `node:sqlite` | 单文件 SQLite WAL 存储、`synchronous=FULL`、`foreign_keys=ON`、`secure_delete=ON`、数据库级 `IMMUTABLE` 触发器、版本安全 FTS5 索引 |

---

## 核心能力

- **不可变 WorkCommit DAG 与崩溃恢复**：基于 RFC 8785 JCS + SHA-256 的内容寻址提交、轻量分支引用、CAS `expectedHead` 乐观并发保护、带请求摘要校验的幂等键、持久化 `audit_events` 审计账本、原子 Turn Checkpoint（`beginTurn` / `completeTurn`）及确定性 `recoverWorkspace`。
- **知识治理与信任边界**：结构化 `decision` / `constraint` / `fact` 记录；严格分离 `sourceTrust` 与 `instructionAuthority`（外部不可信来源无法静默升级为 `governed_rule`）；支持新鲜度标记、`reverifyRecord` 重新核验与传递性 `dependsOn` 依赖失效传播（`needs_review`）。
- **三路上下文压缩合并（Context Squash Merge）**：`prepareMerge` → 冲突识别（`identity_conflict`、`slot_conflict`、`dependency_conflict`、`authority_conflict`）→ `resolveMergeConflict`（支持 `source` / `target` / `both` / 绑定摘要的 **`custom`** 自定义合成决议）→ `reviewMergeProposal` 审批 → `executeMerge` 生成双亲合并提交。
- **锚点压缩与保真守护**：`proposeCompression` → `applyCompression` / `rejectCompression`，在保留锚点之后尾部消息的同时校验摘要是否丢失关键约束或状态，防止静默遗忘。
- **三区上下文编译器**：在严格 Token 预算下确定性地编排 **Host Prefix（宿主前缀）**、稳定 **Workspace Prefix（工作区前缀）** 与 **Dynamic Context（动态上下文）**，保护 `critical` 关键约束不被静默挤出。
- **版本安全 FTS5 检索**：`searchAt(ref, query)` 仅返回指定提交/分支视角下可见的知识修订，杜绝未来提交或其他分支的信息泄漏。
- **不可变 `InputReceipt`、`blame` 与 `revertCommit`**：每次 `compileContext` 都会持久化精确输入哈希、来源映射（`sourceMap`）及排除记录；`blame` 支持跨合并历史追溯修订脉络；`revertCommit` 通过正向新提交恢复历史知识状态，不改写既有历史。
- **外置敏感载荷物理擦除（`v1.1.0`）**：通过不透明 `sensitive://` URI 外置存储敏感明文，不进入不可变提交、审计详情、幂等结果或 FTS5 索引；仅允许 `human` 主体执行单向 `eraseSensitivePayload`，配合 `PRAGMA secure_delete = ON`、数据库单向防篡改触发器与 `PRAGMA wal_checkpoint(TRUNCATE)` 实现落盘级物理擦除。
- **提交后 `subscribe` 事件与 5 个策略端口**：提供 5 类进程内非权威观测事件（`branch.head_updated`、`knowledge.revision_committed`、`merge.proposal_created`、`merge.completed`、`dependency.invalidation_changed`）以及 5 个宿主可扩展策略端口（`KnowledgeExtractor`、`SemanticMatcher`、`ContextCompressor`、`ContextSelectionPolicy`、`ProviderAdapter`）。

---

## 快速开始

### 环境要求

- **Node.js `>=24.0.0 <25.0.0`**（依赖内置 `node:sqlite` 模块）

### 从源码安装与构建

> 当前 `v1.1.0` 已满足发布就绪标准（暂未发布至 npm 公共仓库），可通过克隆仓库本地构建使用：

```bash
git clone https://github.com/SimulationDuTe/versioned-ai-workspace.git
cd versioned-ai-workspace
npm install
npm run build
```

*（发布至 npm 后可通过 `npm install @vaw/core @vaw/sqlite` 直接安装）*

### 最小运行示例

```ts
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { VersionedWorkspaceService, type PrincipalRef } from '@vaw/core';
import { SqliteWorkspaceStore } from '@vaw/sqlite';

const author: PrincipalRef = { id: 'user:demo', kind: 'human' };
const store = new SqliteWorkspaceStore({
  dbPath: join(mkdtempSync(join(tmpdir(), 'vaw-')), 'vaw.db'),
});

const vaw = new VersionedWorkspaceService({ store });
const { workspace, rootCommit } = vaw.initWorkspace({ name: 'quickstart', author });

// 1. 提交一条受治理的关键约束
const { commit: head } = vaw.applyExplicitRevision({
  workspaceId: workspace.id,
  branch: 'main',
  expectedHead: rootCommit.id,
  idempotencyKey: 'seed-c1',
  author,
  revisions: [
    {
      identity: { logicalId: 'C1', scopeKey: 'global' },
      kind: 'constraint',
      status: 'accepted',
      statement: 'Never delete audit events',
      sourceTrust: 'user_direct',
      instructionAuthority: 'governed_rule',
      critical: true,
      sourceRefs: [{ id: 'user:demo:C1' }],
    },
  ],
});

// 2. 编译确定性三区上下文，并生成不可变 InputReceipt
const compiled = vaw.compileContext({
  workspaceId: workspace.id,
  ref: 'main',
  task: 'Explain the active constraint',
  hostPrefix: { systemInstructions: 'Offline quickstart' },
  budget: { maxInputTokens: 2000 },
  idempotencyKey: 'compile-1',
  author,
});

console.log({
  head: head.id,
  workspacePrefix: compiled.context.workspacePrefix,
  inputHash: compiled.receipt.inputHash,
});

store.close();
```

运行完整的离线最小宿主 Agent 演练：

```bash
npm run example:minimal
```

---

## 离线确定性对比评测（Gate D）

为了客观衡量 VAW 的工程收益与开销，[`benchmarks/gate-d/`](benchmarks/gate-d/) 在真实磁盘 SQLite WAL 环境下、**0 网络请求 / 0 外部 LLM 调用**的条件下，对比了 3 种方案在 **6 类核心场景**（长对话预算截断与关键约束保留、跨分支冲突合并、传递性依赖失效、外部不可信来源注入、锚点摘要压缩、崩溃中断恢复）的表现：

- **A — 线性滑窗基线**：纯线性对话列表 + 预算截断，无结构化状态。
- **B — 分支 + 自由摘要基线**：内存分支 + 自由摘要拼接，无冲突检测、依赖传播与保真校验。
- **C — 嵌入 VAW**：通过薄宿主适配层（`271` 行非空代码）嵌入 `@vaw/core` + `@vaw/sqlite`。

| 指标 | A（线性基线） | B（摘要基线） | C（嵌入 VAW） |
| --- | ---: | ---: | ---: |
| 约束保留率 (`constraint_retention_rate`) | `0.50` (`3/6`) | `0.833` (`5/6`) | **`1.00` (`6/6`)** |
| 错误接受声明率 (`incorrect_accepted_claim_rate`) | `1.00` | `1.00` | **`0.00`** |
| 证据链接完整率 (`evidence_link_completeness`) | `0.00` | `0.00` | **`1.00`** |
| 崩溃恢复成功率 (`recovery_success_rate`) | `0.00` | `0.00` | **`1.00`** |
| 上下文编译延迟 p50 / p95 (`compileLatencyMs`) | `0.0015 / 0.0098 ms` | `0.0066 / 0.0338 ms` | **`6.79 / 8.58 ms`** *（含 Receipt + Audit 落盘提交）* |
| 可缓存前缀 Token 占比 *（离线代理指标）* | `22.6%` | `55.1%` | **`69.2%`** |
| 宿主适配层非空行数 (`adapterNonBlankLines`) | `0` | `0` | **`271`** |

> **说明**：Gate D 为**离线确定性对比评测**（`offline_deterministic_prefix_proxy`），并非线上大模型质量评测或云厂商 Prompt Cache 计费账单。完整评测方法与原始数据见 [docs/GATE_D_EVALUATION.md](docs/GATE_D_EVALUATION.md) 和 [benchmarks/gate-d/results/gate-d-results.json](benchmarks/gate-d/results/gate-d-results.json)。

---

## 目录结构

```text
.
├── packages/
│   ├── core/            # @vaw/core — 纯 TypeScript 领域引擎（0 运行时依赖）
│   └── sqlite/          # @vaw/sqlite — Node 24 node:sqlite WAL + FTS5 持久化适配器
├── examples/
│   └── minimal-agent/   # 完整离线宿主嵌入示例
├── benchmarks/
│   └── gate-d/          # 可复现的离线 A/B/C 对比评测套件
├── tests/               # 32 个测试文件 / 94 项真实磁盘 SQLite 测试（T01–T23 + v1.1.0）
├── docs/
│   ├── API.md           # 完整公开 API（49 方法、15 错误、5 事件、5 端口、SQLite 契约）
│   ├── EVALUATION.md    # Gate A 竞品与基线调研报告
│   └── GATE_D_EVALUATION.md
└── DESIGN.md            # 架构设计文档、系统不变量、T01–T23 验收矩阵、ADR-001..012
```

---

## 本地验证

```bash
npm run build             # 构建 @vaw/core 与 @vaw/sqlite
npm run typecheck         # 校验 packages、examples、benchmarks 类型
npm test                  # 运行全部 32 个测试文件 / 94 项真实磁盘 SQLite 测试
npm run example:minimal   # 运行离线最小宿主 Agent 示例
npm run benchmark:gate-d  # 重跑 Gate D 离线 A/B/C 对比基准
```

---

## 相关文档

- [DESIGN.md](DESIGN.md) — 架构设计、数据不变量、T01–T23 验收矩阵与 ADR-001–ADR-012。
- [docs/API.md](docs/API.md) — 49 个服务方法、15 个错误类、5 类事件、5 个策略端口与 SQLite 表结构参考。
- [docs/EVALUATION.md](docs/EVALUATION.md) — Gate A 竞品基线评估。
- [docs/GATE_D_EVALUATION.md](docs/GATE_D_EVALUATION.md) — Gate D 离线 A/B/C 对比评测报告。
- [examples/minimal-agent/](examples/minimal-agent/) — 离线嵌入 VAW 的最小宿主示例。

---

## 开源协议

[MIT](LICENSE)

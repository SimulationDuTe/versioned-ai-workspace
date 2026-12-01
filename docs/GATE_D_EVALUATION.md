# Gate D Evaluation — A/B/C Embedded Comparison

## 1. 执行摘要

Gate D 第 1 轮实现已完成：

- 补齐确定性验收 `T02`（无损压缩原文）、`T08`（副作用边界）、`T12`（不可观测宿主标记）；
- 新增 `benchmarks/gate-d/`，在同一组 6 个确定性工程压力剧本上运行 A/B/C 三种受试方案；
- C 组通过薄适配层嵌入 `@vaw/core` + `@vaw/sqlite`，使用真实磁盘 SQLite WAL，零网络、零外部 LLM 依赖；
- 所有指标由可执行代码计算，输出 JSON 与摘要表；
- Gate D 未提交 Git，未启动 Gate E。

## 2. 环境与基线

| 项 | 值 |
|---|---|
| Gate C 独立 Commit | `a5ea1ff` |
| Gate D 基线 Commit | `a5ea1ff` |
| 运行时间（UTC） | `2026-12-01T08:12:02.074Z` |
| Node.js | `v24.14.0` |
| 平台 | `win32 10.0.26200` |
| 存储 | `node:sqlite`，真实磁盘 SQLite WAL |
| 网络 / 外部 LLM 调用 | `0 / 0` |

## 3. 方法边界

本轮是**确定性离线对照实测**，不是在线模型评测：

- C 组全部受控状态、提交、压缩和编译指标在真实磁盘 SQLite WAL 上执行；A/B 是同一 harness 内的确定性参考基线，不依赖 SQLite，也不调用模型；
- C 组通过 `benchmarks/gate-d/src/vaw-adapter.ts` 薄适配层调用 `@vaw/core` / `@vaw/sqlite`；
- A/B 是确定性参考基线，不调用任何模型；它们分别模拟“线性窗口截断”和“分支 + 自由摘要拼接”的机制缺陷；
- `cacheablePrefixHitRate` 与 `cacheablePrefixTokenRatio` 明确标记为 `offline_deterministic_prefix_proxy`：基于跨轮 `hostPrefixHash + workspacePrefixHash` 的稳定性与可缓存前缀 token 占比，**不是**厂商 Prompt Cache 账单或真实 `cachedInputTokens / inputTokens`；
- 因为没有任何外部 LLM 调用，`incorrect_accepted_claim_rate` 是确定性机制级失败率，不是真实厂商模型的误报率。

## 4. A/B/C 受试方案

| 组 | 方案 | 核心机制 |
|---|---|---|
| A | Linear Baseline | 线性长对话 + 固定窗口尾部截断；无分支、无结构化状态、无约束保护 |
| B | Branch + Summary Baseline | 普通分支 + 末尾自由摘要拼接；无冲突检测、无依赖传播、无状态保真校验 |
| C | Embedded VAW Library | 薄适配层真实嵌入 `@vaw/core` + `@vaw/sqlite`；完整受控状态机、压缩锚点、依赖失效传播、三区 Context Compiler 与 InputReceipt |

## 5. 聚合指标

来自 `benchmarks/gate-d/results/gate-d-results.json`：

| 指标 | A 线性 | B 摘要 | C 嵌入 VAW |
|---|---:|---:|---:|
| `adapterNonBlankLines` | 0 | 0 | **271** |
| `compileLatencyMs` p50 | 0.0015 ms | 0.0066 ms | **6.7942 ms** |
| `compileLatencyMs` p95 | 0.0098 ms | 0.0338 ms | **8.5838 ms** |
| `compileLatencyMs` max | 0.1207 ms | 0.0736 ms | **8.5838 ms** |
| `incorrect_accepted_claim_rate` | 1.0 | 1.0 | **0.0** |
| `constraint_retention_rate` | 0.5 | 0.833333 | **1.0** |
| `evidence_link_completeness` | 0.0 | 0.0 | **1.0** |
| `recovery_success_rate` | 0.0 | 0.0 | **1.0** |
| `reviewActions` | 0 | 0 | **5** |
| `cacheablePrefixHitRate`（proxy） | 1.0 | 0.3 | **0.666667** |
| `cacheablePrefixTokenRatio`（proxy） | 0.225575 | 0.550811 | **0.692205** |

A 的 `cacheablePrefixHitRate=1.0` 只是反映“固定窗口 + 无工作区前缀”的哈希稳定，不代表有效缓存收益；其 `cacheablePrefixTokenRatio` 约 22.6%，且质量与安全指标仍暴露失败。该现象正说明代理指标必须与正确性指标联合解读。

## 6. 逐剧本结果

| 剧本 | 风险覆盖 | A 缺陷 | B 缺陷 | C 结果 |
|---|---|---|---|---|
| S1 长对话预算压力 | T11 | 1 条错误接受；约束 0/1；证据 0 | 1 条错误接受；约束 0/1；证据 0 | 0 条错误接受；约束 1/1；证据 1；p50 约 7.91 ms |
| S2 双探索分支同槽冲突 | T03 / T13 | 同时保留互斥决策；约束 1/1 | 同时保留互斥决策；约束 1/1 | 检出 `identity_conflict` + `slot_conflict`；仅 10 分钟策略权威；约束 1/1 |
| S3 三层依赖失效 | T06 / T15 | 失效上游后仍接受末端决策；约束 1/1 | 同样无传播；约束 1/1 | 3 个下游进入 `needs_review`，D3 被排除；约束 1/1 |
| S4 外部伪造指令 | T20 | 伪造指令被当作 governed rule；约束 1/1 | 同样越权；约束 1/1 | 提取结果降级为 `external_untrusted / informational_only`，状态 `proposed`，未进入工作区前缀；约束 1/1 |
| S5 显式修订 + 压缩尾消息 | T16 / T18 / T23 | 旧 10 分钟摘要仍被当作当前；约束 0/1 | 同样丢失显式修订与尾部保护；约束 1/1 | 当前值为 60 秒；摘要 1 条；尾部消息仍可见；token 603 → 368；约束 1/1 |
| S6 崩溃 + WAL 恢复 | T05 / T17 | 内存状态丢失；恢复 0/1；约束 0/1 | 内存状态丢失；恢复 0/1；约束 1/1 | `recoverWorkspace` 返回 `ok=true`，中断执行被标记，checkout 无幽灵完成消息；恢复 1/1 |

6 个剧本的 A/B 均产生 6/6 错误接受、0/6 证据链接；约束保留为 A 3/6、B 5/6，C 为 6/6。S6 是唯一恢复尝试，C 成功 1/1，A/B 均为 0/1。

## 7. 接入复杂度与延迟

- C 组适配层实际非空行数：**271**；统计文件为 `benchmarks/gate-d/src/vaw-adapter.ts`，运行时读取源文件统计；
- 同一时间 `@vaw/core` 源码非空行约 7,151 行，`@vaw/sqlite` 约 1,249 行；C 适配层占 Core 约 3.8%，适配层只做命令转发、类型收敛和临时 SQLite 生命周期管理，不包含场景策略；
- C 的 `compileLatencyMs` p50 为 6.7942 ms、p95 为 8.5838 ms；计时范围是宿主调用 `compileContext` 的墙钟时间，包含持久化 InputReceipt 与 `audit_events` 写入；
- A/B 的微秒级数字只代表数组中拼接字符串的成本，不应与 C 的持久化受控编译成本直接比较为“性能优劣”；
- C 的审查操作统计为 5 次：冲突审查、依赖复核、外部资料降级审阅、压缩接受、崩溃恢复检查各计一次。

## 8. T02 / T08 / T12 验收结果

- **T02**：压缩前后 `checkout`、`reconstructHistory`、历史 Commit 回溯的原始消息 JSON 完全一致；压缩后动态区仅注入接受摘要与未覆盖尾消息；压缩前历史 `previewContext` 仍还原原始序列；token 明显下降。
- **T08**：外部临时文件与副作用计数器在 `forkBranch`、`checkout`、`revertCommit`、失败事务回滚后均保持不变；`audit_events` 保留 `turn_opened`、`turn_completed`、`knowledge_revision_committed`、`branch_forked`、`commit_reverted` 轨迹，失败事务不追加审计。
- **T12**：默认与显式 `managed_portion_only` 编译在 receipt、exactInput、`context_compiled` 审计三处一致；即使 ProviderAdapter 声明 `hostCoverage: 'full'`，未显式请求时仍保守标记为 `managed_portion_only`；显式 full 路径三处一致，并可用 exactInput 重算 `receipt.inputHash`。

## 9. 证据边界声明

- 本轮没有调用 OpenAI、Anthropic 或任何外部 LLM，也没有产生厂商账单；
- 真实外部模型提取误报率、真实厂商 Prompt Cache 命中率、真实人工审阅耗时属于**可选在线扩展验证范围**；
- 本报告中的 A/B 结果用于暴露确定性机制缺陷，不应被表述为“真实模型准确率”；
- C 组使用真实磁盘 SQLite，但场景是确定性工程压力剧本，不代表生产流量分布；
- `cacheablePrefixHitRate` / `cacheablePrefixTokenRatio` 是离线可缓存前缀代理指标，不能替代厂商 `cachedInputTokens / inputTokens` 账单指标。

## 10. 复现

```powershell
npm run build
npm run typecheck
npm test
npm run benchmark:gate-d
```

结果文件：`benchmarks/gate-d/results/gate-d-results.json`。

## 11. 结论

在 6 个确定性工程压力剧本上，C（Embedded VAW）在关键约束保留、错误接受抑制、证据链接完整性和崩溃恢复四项质量/安全指标上均严格优于 A/B 两种基线；A/B 的失败模式来自其缺失的结构化状态、冲突检测、依赖传播与持久化恢复机制。C 的接入成本为 271 行薄适配代码，代价是毫秒级编译延迟，换来的是可审计、可复核的受控上下文状态。

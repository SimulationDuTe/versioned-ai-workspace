# Gate A — 竞品基线验证与自研/集成决策报告

> 执行日期：2026-11-26（2026-11-26 随 `DESIGN.md v0.3` 同步对齐 Library-first 战略）  
> 依据文档：[DESIGN.md](../DESIGN.md)（v0.3，含 ADR-012）  
> 验证方法：克隆全部 5 个目标竞品仓库进行**源码级审计**，并在相同基线场景（S1–S6）下对可执行项目（Lethe、MemFork、Bonsai）执行**本地实机端到端测试**。  
> **证据范围声明**：本报告中的一切行为观察（包括特定场景下的异键合并表现、预算阈值跳过行为、依赖传播行为等）均严格限定于第 2 节所记录的**精确仓库 Commit、测试输入与本地复现脚本前提**，属于已报告、待独立复核的复现结果，不构成对对应开源项目全部版本或全部使用模式的无限定通用缺陷断言。

---

## 1. Gate A 裁决摘要

### 核心结论：**「组合借鉴 / 局部集成优先，不从零重写通用 Memory Git，仅自研真正缺失的统一编排与人机审查层」**

实测与源码审计表明，5 个竞品天然分裂为三个互不连通的阵营，**没有任何一个现有项目完整覆盖 [DESIGN.md](../DESIGN.md) 定义的「对话分支 + 版本化知识状态 + 受控压缩 + 依赖失效传播 + 一体化审查工作流」闭环**：

1. **版本化记忆协议层已被高度覆盖**：`Lethe`（Go + SQLite，MIT）已经实现了工业级的 Memory Git 内核（Changeset DAG、受保护 Ref、HMAC 签名合并授权与防重放、CAS/幂等、决策/事实/信任降级冲突检测、`MemoryManifest` 上下文桥接）。从零重写同等复杂度的协议层 ROI 极低。
2. **对话树 + 上下文组装层已有清晰蓝本**：`Bonsai`（TypeScript，MIT）虽然 README 标称 “Phase 1 scaffold”，但实测其 `@bonsai/core`（0 运行时依赖、34/34 单测通过）已跑通完整的对话分支、祖先遍历、`ContextPacket` 组装、可编辑摘要 Merge 与 Wiki 蒸馏追溯；但**完全缺乏结构化知识模型、冲突检测、CAS/权限保护，且超预算时会静默整块丢弃全部 Wiki/Merge 内容**。
3. **跨工具共享 KV 分支已有高速实现**：`MemFork`（Rust，Apache-2.0）具备 O(1) 持久化红黑树 fork、同键三方合并冲突拦截、时间旅行和源文件哈希失效检测；但**无审批流与受保护主干治理，且跨分支异键决策冲突直接漏报**。
4. **其余两项无法作为通用核心复用**：
   - `dsh-session-fork`（TS，MIT）强耦合 50+ 个 `@deepseek-ai/dsh-*` 内部包，无法独立运行，且其路线图明确指出“分支级记忆”尚未实现；适合作为后续的 **宿主协作/适配目标**。
   - `ContextVC`（Rust，Apache-2.0）仅 4 次提交且 2026-07-05 后停更；本质是 `.context/` Markdown 文件 + Git 工作流，其“语义合并”经源码审计仅为 188 行英文正负关键词极性匹配，无会话/上下文编译器。

### 决策建议（已由 DESIGN.md v0.3 / ADR-012 正式冻结为 Library-first 路线）

- **已冻结路线（单进程 TS 可嵌入式基础库：`@vaw/core` + `@vaw/sqlite`）**：借鉴 `Bonsai` 的零依赖纯 TS 端口隔离架构与 `Lethe` 在 SQLite 中沉淀的冲突/Manifest 治理经验，将 VAW 定位为 **Embeddable Versioned AI Context Library**——直接嵌入宿主 AI 应用与 Agent，不依赖独立守护进程、不提供 MCP、不开发独立聊天工作台，专注提供统一 `WorkCommit`、身份/槽位/范围冲突检测、约束预算保护、完整依赖失效传播与结构化公开 API。
- **已排除备选方案（历史记录）**：原评估中提及的“Lethe 后端 Sidecar + VAW 上层独立 Workbench”方案因引入独立后台进程与自建聊天产品范围膨胀，已由 `ADR-012` 正式排除。

---

## 2. 实测环境与样本基线

- **本地工具链**：Windows 11/x64，`node v24.14.0`，`go go1.26.4 windows/amd64`，`python 3.13.1`，`git`；未安装 `cargo`/`rustc`（`MemFork` 使用官方 `v0.3.0` Windows 预编译二进制实机运行，`ContextVC` 无预编译资产故做全源码审计）。
- **可复现验证脚本**：
  - Lethe HTTP 端到端测试：[gate-a/scripts/test-lethe.mjs](../gate-a/scripts/test-lethe.mjs)
  - Bonsai `@bonsai/core` 场景测试：[gate-a/scripts/bonsai-gate-a.test.ts](../gate-a/scripts/bonsai-gate-a.test.ts)

| 项目 | 仓库 | 审计 Commit | 语言 | 许可证（本地实核） | 提交数 / 作者数 | 提交跨度 / 近30天活跃 | 实机运行状态 |
|---|---|---|---|---|---|---|---|
| **Lethe** | `openlethe/lethe` | `b9d7b5a` | Go (SQLite) | **MIT** | 186 / 5 | 2026-03-24 → 2026-08-31（0）* | ✅ 源码编译 `lethe.exe` + 单测通过 + HTTP E2E 实测 |
| **MemFork** | `memforkdb/memfork` | `dfc0fd0` | Rust (+Py) | **Apache-2.0** | 77 / 1 | 2026-09-21 → 2026-09-23（0） | ✅ `v0.3.0` Windows 二进制 CLI + Daemon 实测 |
| **Bonsai** | `Joaoha/Bonsai` | `9f32ae3` | TypeScript | **MIT** | 26 / 4 | 2026-07-10 → 2026-11-19（1） | ✅ `@bonsai/core` 34/34 原生单测 + 4/4 Gate A 测试通过 |
| **dsh-session-fork** | `Jason-skd/dsh-session-fork` | `b0d4ba5` | TypeScript | **MIT** | 149 / 5 | 2026-08-19 → 2026-11-08（7） | 🔍 源码审计（强依赖私有/宿主 `@deepseek-ai/dsh-*`，不可独立运行） |
| **ContextVC** | `HaochengLu/contextvc` | `c60e781` | Rust | **Apache-2.0** | 4 / 1 | 2026-07-05 → 2026-07-05（0） | 🔍 全量源码审计（5,198 LOC，无预编译二进制，停更） |

> \*注：`openlethe/lethe` GitHub `pushed_at` 为 2026-10-27（分支/标签更新），默认分支 `main` 最新提交日期为 2026-08-31；其伴生治理网关 `openlethe/charon` 为 Go / MIT / 0 stars，最后推送 2026-10-02。另注：Lethe 的 Memory Git/Conflict/Context 核心单测在 Windows 下全部通过，但部分 legacy/assembly 单测在 `t.TempDir()` 清理阶段因 SQLite 句柄未先于目录删除关闭而报 Windows 文件占用错误（非逻辑缺陷）。

---

## 3. 同标准基线场景（S1–S6）实测对照矩阵

测试统一模拟 [DESIGN.md §2.2 / §14.1](../DESIGN.md#L56-L69) 的核心架构选型任务：主干约定初始约束与 SQLite 方案 → 分支 A 探索 PostgreSQL → 分支 B 探索 DuckDB → 检验隔离性、冲突检测、主干保护、历史重建、压缩/预算保护与依赖失效传播。

| 场景 | 对应 VAW 需求 | Lethe（实测） | MemFork（实测） | Bonsai（实测） | dsh-session-fork（审计） | ContextVC（审计） |
|---|---|---|---|---|---|---|
| **S1 分支隔离** | UC1 / T01 | ✅ **通过**（A=2 条，main/B=0 条） | ✅ **通过**（O(1) fork，严格隔离） | ✅ **通过**（对话树隔离无泄漏） | ✅ 支持会话分支（无分支记忆） | ⚠️ 仅随 Git 分支切换 `.context/` 文件 |
| **S2a 同键/同域冲突检测** | UC2 / T03 | ✅ **通过**（检出 `contradictory_decision` 与 `incompatible_fact`，均 `blocking`） | ✅ **通过**（`merge --policy fail` 阻断：`1 conflicting key(s): arch:decision:db`） | ❌ **缺失**（双分支矛盾结论直接顺序写入主干，零报错） | ❌ **缺失**（纯对话摘要合并，无语义冲突检测） | ⚠️ **弱启发式**（仅比对相同 binding 或显式引用下的英文正负词极性） |
| **S2b 异键语义冲突检测** | §14.3 失败模式 | ⚠️ 仅当 `kind=decision` 且 `scope` 相同可检出；若 `scope` 或 `fact_key` 不同则漏报 | ❌ **实测漏报**（`db-choice-x` 与 `db-choice-y` 直接合并进 `main` 零告警；`flags` 亦返回空） | ❌ **缺失** | ❌ **缺失** | ❌ **缺失** |
| **S3 受保护主干 / 审阅 / CAS / 幂等** | INV-04 / T04 / T10 | ✅ **通过**（直写 `main` 403；CAS 过期 409；幂等载荷篡改 409；HMAC 签名合并 200；重放 409）* | ❌ **缺失**（任意调用方可直接 `merge` 快进 `main`，无 Proposal/Review/ACL） | ❌ **缺失**（仅有同步回调 `editSummary`，无受保护 Ref、无 CAS、无幂等） | ❌ **缺失**（AI 工具可直接调用 squash/rebase） | ⚠️ 本地 `ctx review accept` 队列 + Git PR，无细粒度 CAS/签名审批 |
| **S4 历史重建与输入审计 Manifest** | UC4 / T07 / T12 | ✅ **通过**（历史 head 重建=0 条；拒读未合入分支 head 400；生成 `manifest_id` 含入选/排除理由） | ⚠️ **部分**（支持 `at <seq>` 时间旅行与 `log/diff`，无模型输入 Manifest/Receipt） | ⚠️ **部分**（`ContextPacket` 含 `includedMessageIds/MergeIds/WikiPageIds`，未持久化成执行 Receipt） | ❌ **缺失**（仅在消息前加 `<branch-squash>` 文本信封） | ⚠️ 生成静态 `AGENTS.md`/`CLAUDE.md` 与 `render.lock`，无逐轮模型输入审计 |
| **S5 对话分支 + 结构化压缩提案 + 约束保护** | §7.1 / T02 / T11 | ❌ **缺失**（Legacy 会话线性不可分支；压缩非结构化提案；无关键约束预留告警） | ❌ **缺失**（纯 KV 记忆库，不管理对话与压缩） | ❌ **实测失败（T11）**（超 20%/30% 预算阈值时**静默整块丢弃全部 Wiki/Merge**，无告警） | ⚠️ 支持 DSH 原生 compaction squash，但无结构化知识抽取与约束保留检查 | ❌ **缺失**（不管理对话与上下文压缩） |
| **S6 依赖失效传播（`dependsOn` → `needs_review`）** | UC3 / T06 | ❌ **实测未传播**（支持 `add_relationship` 存边，但上游 `supersede_memory` 后下游仍保持 `active`） | ⚠️ 仅支持**磁盘源文件哈希失效**（实测 `facts` 标出 `stale_sources: ["spec.md"]`），不支持知识间依赖传播 | ❌ **缺失** | ❌ **缺失** | ⚠️ 仅支持代码文件 SHA 绑定失效（`ctx verify` 标 `stale`），不支持知识间依赖图传播 |

> \*注：Lethe 自身仅负责校验 `memory-git-merge/v2` 签名信封；Proposal 状态机与独立审批人策略实际位于独立 Go 服务 `openlethe/charon` 中。

---

## 4. 关键实机证据摘录

### 4.1 Lethe Live HTTP E2E 输出（[test-lethe.mjs](../gate-a/scripts/test-lethe.mjs)）

```json
{
  "S1_isolation": {
    "branchA_active_count": 2,
    "main_active_count": 0,
    "branchB_active_count": 0,
    "isolated": true
  },
  "S2_conflict_detect": {
    "status": 200,
    "count": 2,
    "types": ["contradictory_decision(blocking)", "incompatible_fact(blocking)"]
  },
  "S3_governance_cas_idem": {
    "direct_write_to_main_status": 403,
    "idem_mismatch_status": 409,
    "cas_stale_head_status": 409,
    "signed_merge_status": 200,
    "replay_merge_status": 409
  },
  "S4_history_and_manifest": {
    "old_root_active_count": 0,
    "unmerged_head_on_main_status": 400,
    "new_main_manifest_id": "01a21798-cddb-7eda-b1c8-18d0d728251c",
    "selected_count": 2
  },
  "S6_dependency_invalidation": {
    "downstream_present": true,
    "downstream_status": "active",
    "relationships_count": 1,
    "propagated_needs_review": false
  }
}
```

### 4.2 MemFork v0.3.0 CLI 实测关键输出

- **同键冲突拦截**：`merge research-b --target main --policy fail` → `merge has 1 conflicting key(s): arch:decision:db`（PASS）。
- **异键语义冲突漏报**：`put arch:decision:db-choice-x`（branch-x）与 `put arch:decision:db-choice-y`（branch-y）分别合并回 `main` → `merged: branch-y into main @ aff42aba5883 (1 key(s) changed)`，零冲突提示；且跨分支决策差异在 `flags --namespace arch --json` 下返回 `"flags": []`。
- **源文件失效检测**：修改 `spec.md` 后执行 `memfork facts arch --json` → `{"key":"arch:fact:spec","fact":"stale","stale_sources":["spec.md"]}`（PASS，但仅限磁盘文件，不覆盖上游知识记录失效）。

### 4.3 Bonsai `@bonsai/core` Vitest 实测输出（[bonsai-gate-a.test.ts](../gate-a/scripts/bonsai-gate-a.test.ts)）

4/4 场景验证断言全部复现：
- `S1`: 分支隔离通过；
- `S2 & S3`: `research-a`（Adopt PostgreSQL）与 `research-b`（Adopt DuckDB）先后无阻拦合并入 `main`，最终 `systemPreamble` 同时包含两条相互矛盾的决策；
- `S4 (T11)`: 在 `tokenBudget = 1000` 下，长度约 300 tokens 的 `Critical Constraints` Wiki 页超出 20% 阈值（[assemble.ts:72](../gate-a/repos/bonsai/packages/core/src/context/assemble.ts#L72)），被静默丢弃（`includedWikiPageIds: []`）；
- `S5`: `distill()` + `resolveTrace()` 成功将 Wiki 溯源至分支对话记录。

---

## 5. 架构、API、可嵌入性与维护风险评估

| 维度 | Lethe | MemFork | Bonsai | dsh-session-fork | ContextVC |
|---|---|---|---|---|---|
| **已有核心 API** | HTTP REST (`/api/memory/*`) + Go SQLite Store + OpenClaw TS ContextEngine 插件 | Rust crate (`memfork-core`) + 16 个 MCP 工具 + CLI + PyO3 (`memfork-py`) | TS 类 `Bonsai` (`createProject/createBranch/chat/assembleContext/merge/distill`) + 纯接口端口 | DSH Cordis 插件（`/branch`, `/squash`, `/rebased-into` + Agent 工具 + React 分支图组件） | CLI (`ctx init/check/review/merge/verify/precheck`) + 6 个 MCP 工具 |
| **TS 生态可嵌入性** | **中**（需作为 Go sidecar / HTTP 服务运行，不能直接进程内 import） | **中偏低**（Rust/Python 绑定完善，无原生 Node/TS SDK，需走 MCP/CLI/HTTP daemon） | **极高**（纯 TS、0 运行时依赖、ESLint + depcruise 严格防泄露；但尚未发布 npm，包标记 `private: true`） | **极低**（绑定 50+ `@deepseek-ai/dsh-*` 内部接口，仅限 DSH） | **低**（面向代码仓库 `.context/` 文件系统与 Git CLI） |
| **许可证兼容性** | MIT（极佳） | Apache-2.0（极佳，连内部依赖都严禁 MPL-2.0） | MIT（极佳） | MIT（极佳） | Apache-2.0（极佳） |
| **维护活跃度与风险** | 中（186 提交，架构严谨但 2026-09 后主干停滞；与 Charon 拆分成双服务运维偏重） | 中偏低（单人 3 天内集中提交 77 次，工程质量极高但 09-23 后暂无新提交） | 中（最近仍在更新至 2026-11-19，但范围明确克制在对话树+Wiki） | **高**（近期最活跃，11 月仍在合并 PR，紧跟 DSH 版本迭代） | **极低**（7 月初一次性 4 提交后停更，核心功能较浅） |

---

## 6. 差异化验证空间（对齐 Library-first 定位，不宣称原语首创）

经 Gate A 实测与文档复查确认，**Lethe 等项目已公开并实现了大量版本化记忆、独立审核、来源信任、冲突生命周期与上下文 Manifest 原语**，因此 VAW **不以“业界首个实现上述原语”作为立项主张**。

在 **Library-first** 战略下，VAW 真正需要通过 Gate B–D 验证的差异化空间在于——**作为无独立服务依赖、进程内直接嵌入的统一版本化工作上下文基础库，嵌入普通 AI 应用与真实 Agent 后，是否在接入复杂度、上下文一致性、压缩与合并工作流上优于孤立拼装外部服务与纯聊天分支工具**：

1. **一体化 `WorkCommit`（回合检查点 × 知识状态 × 压缩映射原子绑定）**：消除独立记忆服务与分支对话管理的割裂；
2. **固定双亲 `Context Squash Merge` + 并发受保护的 `CompressionProposal`**：在保留完整来源与防重复合并的同时，校验已登记的关键约束与知识状态不被静默丢弃或越权升级；
3. **身份/槽位/范围/时间分离（`logicalId + slotKey? + scopeKey + validFrom/validUntil`）+ 完整传递依赖失效传播**：兼顾跨分支冲突拦截、多环境共存与长链前提失效正确性；
4. **公开 API 优先（Command / Query / 可选进程内 Event）+ 可替换策略端口**：把模型、工具、Agent Loop、UI 与交互策略交还给宿主开发者，无需部署守护进程或 MCP Server；
5. **三区前缀编译（正确性优先于缓存命中）与诚实披露 `hostCoverage` 的 `InputReceipt`**。

---

## 7. Gate B0–E 实施衔接（已对齐 DESIGN.md v0.3 / ADR-012）

1. **严格按 Library-first 路线推进（不开发独立 Workbench、不提供 MCP）**：
   - **Gate B0（✅ 已完成，Commit `24adbcb`）**：已完成 `@vaw/core`（零运行时依赖）与 `@vaw/sqlite`（`node:sqlite` + `WAL + synchronous=FULL + BEGIN IMMEDIATE + foreign_keys=ON` + 数据库级不可变触发器）、RFC 8785 JCS 规范化哈希、WorkCommit DAG、Turn Checkpoint、CAS 与崩溃恢复（21/21 实测通过，含 **T01/T04/T05/T10/T17/T22**）；
   - **Gate B1（下一步）**：实现三类知识、`KnowledgeIdentity`、双时间可选字段、`sourceTrust / instructionAuthority` 禁越权规则、风险升级审核、双亲 Context Squash Merge 两步检测、完整传递依赖失效与带依据 `re-verify`、压缩并发锚点与状态保真校验（通过 **T03/T06/T13–T15/T18–T20/T23**）；
   - **Gate B2**：实现三区基础 Context Compiler、关键约束防静默丢弃、基于不可变修订 FTS5 的版本绑定检索（`searchAt`）、显式修订即时生效与可复查 `InputReceipt`（通过 **T07/T11/T16/T21**）；
   - **Gate C**：完善 Command / Query / 可选进程内 Event 公开 API 与可替换策略端口，提供最小可运行嵌入示例（`examples/minimal-agent/`）；
   - **Gate D**：在至少一个真实 Agent 中验证直接嵌入能力与对照指标；
   - **Gate E**：稳定 Library API、文档、测试与 npm 发布；特定宿主插件（如 `adapters/dsh/`）与 `tools/inspector/` 作为可选生态按需推进，不阻塞首个稳定版发布。
2. **明确排除**：独立聊天应用 / 重型 Research Workbench、MCP Server 与 MCP 接口、强制后台守护进程、多 Agent 调度与云同步。

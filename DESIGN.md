# DESIGN — Versioned AI Workspace

> 版本：v0.3（Library-first 产品战略冻结版，承接 v0.2.1 语义契约与 Gate B0 交付 `24adbcb`）  
> 日期：2026-11-26  
> 状态：产品形态冻结为 **Embeddable Versioned AI Context Library**；Gate B0 已通过验收，下一步准入 **Gate B1**  
> 主题：为 AI 应用与 Agent 提供可嵌入的版本化工作上下文基础库

## 0. 执行摘要

**正式产品定位（Library-first）**：Versioned AI Workspace（暂用工作名 VAW）最终确定为 **Embeddable Versioned AI Context Library（可嵌入式 AI 工作上下文版本控制库）**。

> **VAW 是一个可嵌入 AI 应用与 Agent 的版本化工作上下文基础库。它提供完整的状态管理机制及公开 API，将模型、工具、Agent Loop、UI 和交互策略的控制权交还给开发者。现有 Agent 适配插件与状态检查工具均属可选扩展，不提供 MCP，也不开发独立聊天产品。**

VAW 在软件形态上类比 **SDL、SQLite、libgit2**：
- 作为普通软件依赖被宿主直接引入进程内，无需启动独立后台服务或网络协议；
- 提供独立、可复用、稳定的程序接口（Command / Query / 可选进程内 Event）；
- 不规定宿主应用架构，不接管宿主主循环，不依赖任何特定 Agent Framework；
- 不把 VAW 本身设计为完整 Agent、独立聊天应用或重型 Research Workbench；
- **Library 与 SDK 的术语边界**：核心产品是 **Library**；“SDK”仅可作为 API 文档、开发者工具与未来语言绑定的统称，不改变核心产品是 Library 的事实，初期不因 SDK 概念另建多余包装包。

**核心可验证承诺**：

> **VAW 不保证 AI 永远不会产生错误知识；它保证受管理的知识状态不会在没有记录、没有明确版本依据、没有经过相应授权的情况下静默改变。**

**三条不可退让的工程边界**：

1. **版本化的对象是统一工作状态**，不只是聊天摘要或孤立的记忆集合；
2. **减少审核操作不等于允许错误知识静默成为主干事实**；
3. **为了提升性能可以采用物化视图、缓存和延迟计算，但不能降低分支隔离、依赖有效性和历史可重建的保证**。

**系统行为边界**：

1. 有清晰记录的、可重建的**外部工作状态**（非模型权重或隐藏推理）；
2. 明确哪些状态是正式接受的，哪些只是分支实验、模型提议或待验证观点；
3. 每个对外可见的已完成回合均对应一致的已提交工作状态；受保护分支的变更须经风险/权威审核；
4. 不删除原始证据地压缩活跃上下文，防止已登记的关键约束被静默丢弃或被压缩扭曲状态，并保留可审计的输入组装记录；
5. 在可控的宿主中，模型实际输入严格从钉住的状态版本组装；
6. 明确「记忆回滚」不能撤销已执行的工具副作用，「历史回放」不能保证模型输出逐字相同；编译器可证明未经授权的记录未被选入受管理上下文，但不承诺模型绝不受已注入资料中恶意文本的影响。

---

## 1. 竞品基线与 Gate A 实证边界

依据 2026-11-23 公开文档初筛与 2026-11-26 [Gate A 基线对照报告](docs/EVALUATION.md)（含指定 Commit 源码审计与本地脚本实测；相关复现结果均限定于报告记录的特定仓库版本、测试输入与脚本前提，属于已报告、待独立复核的观察，不构成无限定通用缺陷断言）：

| 竞品 | 审计 Commit / 许可证 | 有明确公开设计/实现的能力 | 边界对照与本项目 Library-first 定位 |
|---|---|---|---|
| [Lethe / Memory Git](https://github.com/openlethe/lethe) | `b9d7b5a` / MIT | Go + SQLite；语义变更集 DAG、受保护 Ref、独立审核与 HMAC 授权、来源信任、冲突生命周期、版本 Manifest 与上下文重建 | 记忆治理协议完备，**VAW 不宣称首创这些原语**；Lethe 形态为独立 Go HTTP 服务 + 伴生网关 `openlethe/charon`，无对话分支；Gate A 场景下未触发下游 `needs_review` 传播、无结构化压缩提案 |
| [MemFork](https://github.com/memforkdb/memfork) | `dfc0fd0` / Apache-2.0 | Rust；O(1) 持久化红黑树 fork、同键三方冲突阻断、时间旅行、守护进程与 MCP、源文件哈希新鲜度检查 | 偏向多客户端共享 KV 守护进程 + MCP；Gate A `v0.3.0` CLI 场景下无受保护主干审批流、异键互斥决策未告警；不管理对话流与上下文压缩 |
| [Bonsai](https://github.com/Joaoha/Bonsai) | `9f32ae3` / MIT | TypeScript（`@bonsai/core` 0 运行时依赖）；纯库形态的对话树、`ContextPacket`、可编辑摘要 Merge、Wiki Distill 与 `AuditTrace` | 零依赖可嵌入库模式与端口隔离值得借鉴，但无结构化知识/冲突检测/CAS；Gate A 场景下超过 20%/30% 预算比例时整块跳过 Wiki/Merge 注入 |
| [dsh-session-fork](https://github.com/Jason-skd/dsh-session-fork) | `b0d4ba5` / MIT | DeepSeek Harness 专用插件；会话分支、Squash、Rebase、分支图视图，维护活跃 | 强绑定 `@deepseek-ai/dsh-*`，不可独立运行；其路线图将“分支级记忆”列为后续目标。可作为未来**可选**外部宿主适配参考，不构成 VAW 核心发布门槛 |
| [ContextVC](https://github.com/HaochengLu/contextvc) | `c60e781` / Apache-2.0 | Rust；Git-native `.context/` 仓库规则、失败记忆、文件 SHA 校验、`ctx review` 与 CI 守门 | 面向代码仓库静态规则文件，不管理对话与上下文编译器 |
| [ai-memory-git](https://github.com/Nowfalk26/ai-memory-git) / [LangGraph](https://github.com/langchain-ai/docs/blob/main/src/oss/langgraph/persistence.mdx) / [Letta MemFS](https://docs.letta.com/configuration/memory) | 公开文档参考 | 压缩分层快照、Thread Checkpointer 时间旅行、Git-backed Markdown 记忆 | 不复制 Agent Loop，也不再造 Git-backed Markdown 文件夹 |

**创新边界声明**：Lethe 等项目已公开并实现了大量版本化记忆与 Manifest 原语，因此 VAW **绝不以“首个实现 Memory Git / 审核合并 / 上下文 Manifest”作为创新主张**。VAW 真正需要通过 Gate C/D 证明的是：**作为无服务依赖、进程内可嵌入的统一版本化工作上下文基础库，直接嵌入普通 AI 应用与真实 Agent 后，在接入复杂度、上下文一致性、压缩与合并工作流质量及审查认知成本上，是否显著优于孤立拼装各工具**。

---

## 2. 用户定位、宿主责任边界与典型用例

### 2.1 目标用户

- **直接用户（首要服务对象）**：构建 Agent、深度研究工具、架构设计助手、创作工具或内部 Copilot 的 **AI 应用与 Agent 开发者**——希望在不更换自有 Agent Loop、模型框架和 UI 的前提下，直接嵌入版本化上下文与可审查知识状态层。
- **间接受益的终端用户**：宿主应用服务的深度研究者、架构设计者、创作规划者等。

### 2.2 宿主与 VAW 的冻结责任边界

**核心设计原则：VAW 提供机制与安全边界，宿主决定策略和交互。**

| 责任主体 | 明确职责范围 |
|---|---|
| **VAW Library 负责** | 1. 统一版本化工作状态<br>2. WorkCommit、Branch、Checkout、Diff、Merge、Revert<br>3. 对话历史与知识版本的关联<br>4. 记忆、事实、决策、约束的版本治理<br>5. 知识来源、冲突检测和依赖失效传播<br>6. 上下文版本、压缩记录与上下文投影<br>7. 历史追溯、状态重建与一致性验证<br>8. 数据持久化抽象及默认 SQLite 实现<br>9. 对外暴露版本状态查询、变更提案、合并审查及相关事件接口 |
| **宿主开发者负责** | 1. Agent Loop、模型推理与工具执行<br>2. 用户界面及全部交互流程<br>3. 何时创建、切换、合并分支<br>4. 如何触发知识提取及上下文压缩<br>5. 使用何种 LLM、Embedding、RAG 或检索策略<br>6. 如何展示知识差异、历史、冲突和审批<br>7. 用户身份、宿主权限和应用生命周期<br>8. 如何在模型调用边界使用 VAW 编译的上下文 |

VAW 可提供必要的状态机、协议与数据验证，但绝不为上述宿主职责建立强制性的实现框架。

### 2.3 核心用例（全部通过公开 Library API 驱动）

- **UC1 探索假设**：宿主调用 API 从 `main@17` fork `research/option-B`，经历多轮试错、候选知识与压缩摘要；主干对此无感。
- **UC2 更新决策**：分支提出“用方案 B 替代 A”，宿主通过 Query API 读取原决策、适用范围（`scopeKey`）、有效时间（`validFrom/validUntil`）、证据及冲突并交由用户确认，通过 Command API 原子合并到主干。
- **UC3 失效传播**：修订上游前提后，沿已知依赖链完整传播，使直接与间接下游决策均进入 `needs_review`（底层全链传播；宿主界面可按需分层展示与懒展开）。
- **UC4 回溯解释**：宿主调用 `blame` Query API，定位某次输出引用的记忆、摘要、原始消息、外部资料及对应版本。
- **UC5 受控遗忘**：严格区分隐藏（`omit_from_context`）、归档（`archive`）、废弃（`deprecate/supersede`）与隐私删除（`erase_personal_data`）。
- **UC6 换模型/宿主**：在同一个工作状态版本上由不同模型或宿主适配层重建受控上下文。
- **UC7 显式即时修订**：宿主收到用户明确修订指令（如“刚才的决定作废，改用 SQLite”）后立即调用 Command API，在当轮回合检查点写入分支状态，下一轮上下文编译即时生效。

---

## 3. 非目标、排除形态与术语

### 3.1 不做（明确排除的产品形态与边界）

- **不开发独立聊天应用、完整 Agent 产品或重型 Research Workbench**（仅提供少量最小嵌入示例验证 Library 可用性）。
- **明确取消 MCP Server 与 MCP 接口的产品规划**：本项目不采用 MCP 作为主要或备用集成路线，不保留 MCP 交付里程碑。
- **核心功能不依赖独立后台服务进程或网络协议**，以进程内直接调用的软件库为第一形态。
- 不实现通用 Agent Loop、自主工具规划器、多 Agent 调度器、浏览器自动化或模型训练。
- 不把官方 Inspector 或任何现有 Agent 插件作为使用 VAW 或发布首个稳定版本的前置条件。
- 不把聊天摘要自动认定为事实；不以 LLM 分数替代审核或强制自动裁决冲突。
- 不保证任意封闭 Agent Harness 的隐藏输入可以被完整记录或强制约束；无法控制最终模型输入时不得虚假宣称完整上下文一致性保障。
- 不保证 Checkout 能撤销已发生的外部工具副作用（邮件、文件写入、API 扣费等）。
- 第一版不支持多人在线协作、分布式锁、跨设备实时同步、云端账号体系、跨工作区 `user_global` 同步或 `agent_private` 多主体复杂权限；不追求与原生 Git 完全一致的 Rebase / Cherry-pick 语义。

### 3.2 术语表

| 术语 | 定义 |
|---|---|
| Host（宿主） | 引入 VAW Library 的上层 AI 应用、Agent 或 Harness，掌握模型、工具、主循环与 UI 控制权 |
| Workspace | 项目级逻辑版本库，拥有主干、分支、会话与知识状态 |
| Branch | 指向某个 `WorkCommit` 的可变 Ref；实验分支写入隔离 |
| Session | 一段会话；与 Branch 概念分离。v1 中每个 Branch 在任一时刻限定**单一活跃对话头**，可关联历史归档 Session |
| MessageEvent | 用户/模型/工具原始消息的不可变记录，有父消息链接 |
| Execution | 一次具体模型或工具执行，钉住 `startCommitId`，状态含 `running / completed / interrupted / orphaned` |
| KnowledgeRecord | 带类型、`KnowledgeIdentity`（`logicalId + slotKey? + scopeKey`）、信任属性（`sourceTrust + instructionAuthority`）与可选时间边界的知识记录 |
| WorkCommit | 统一工作状态的不可变提交，分 `turn_checkpoint` 与 `knowledge_integration` 两类 |
| Context Squash Merge | VAW 固定的合并语义：**历史 DAG 生成双亲整合提交，主干活跃上下文采用经审核的压缩摘要与结构化知识变更** |
| CompressionAnchor | 压缩提案绑定的精确版本与消息区间锚点，用于并发 CAS 校验 |
| InputReceipt / Context Receipt | 一次上下文编译与模型输入的来源、哈希、版本、选取/排除理由与观测覆盖范围记录 |
| Strategy / Port | 宿主可按需注入的可替换策略接口（提取器、语义匹配器、压缩器、选择策略、Provider 适配与持久化存储） |
| VAW Inspector | 后续可选的只读/辅助状态检查工具，仅为 Library Query API 的消费者，非任何操作的必经入口 |

**特别区分**：`Library ≠ SDK`；`Branch ≠ Session ≠ Execution`；`WorkCommit ≠ MessageEvent`；`logicalId ≠ slotKey`；`sourceTrust ≠ instructionAuthority`；`source_unavailable ≠ fact_invalidated`；`Domain Event ≠ 进程内 Subscription`；`Revert ≠ Hard Delete`。

---

## 4. 系统总览：嵌入式库架构、权威状态与三轨一体

VAW 作为进程内嵌入库被宿主直接调用，严格区分**权威状态（Authoritative State）**与**可删除/可重建的加速索引（Materialized Cache）**，按三条概念轨道组织：

1. **History Ledger（原始事件轨，权威）**：`MessageEvent`、执行记录、压缩来源、外部证据快照、审核与重验动作；只追加，供重建与 Blame。
2. **Workspace State DAG（有效状态轨，权威）**：不可变知识修订对象、依赖边对象、`WorkCommit` 根指针与 Branch Ref。**加速索引**（活跃分支 Head 或热点历史提交的物化视图、基于不可变修订的 FTS5 索引）仅作为可重建缓存，不作为唯一真相源。
3. **Context Projection（实际使用轨）**：基于钉住的 `WorkCommit` 编译三区上下文（Host Prefix / Workspace Prefix / Dynamic Context），返回给宿主或其 Provider Adapter 序列化，并落盘 `InputReceipt`。

```mermaid
flowchart TB
  Host["Host App / Agent (Loop, UI, LLM, Tools)"] --> Cmd["VAW Command API"]
  Host --> Qry["VAW Query API"]
  Sub["VAW Optional Event Subscription"] -.in-process notify.-> Host
  Inspector["Optional VAW Inspector"] -.read-only consumer.-> Qry
  Strategies["Host-Supplied Strategies (Extractor / Matcher / Compressor / Selection / Provider)"] -.injected ports.-> Core

  subgraph Core["@vaw/core (Zero-Dep Embeddable Library)"]
    Cmd --> Engine["Deterministic State Engine (Turn / Knowledge / Merge / Recovery)"]
    Qry --> Engine
    Engine --> Projector["Context Compiler"]
    Engine -.emit.-> Sub
  end

  subgraph Store["Storage Port (Default: @vaw/sqlite)"]
    Ledger[("Authoritative Event Ledger")]
    State[("Authoritative WorkCommit DAG + Immutable Objects + Refs")]
    Cache[("Rebuildable Materialized Cache + Revision FTS5")]
    Receipt[("InputReceipt Store")]
  end

  Engine <--> Ledger
  Engine <--> State
  State -.rebuildable.-> Cache
  Projector --> Cache
  Projector --> Receipt
```

---

## 5. 统一状态模型与冻结契约（P0）

### 5.1 [P0-1] MessageEvent 与 WorkCommit 的原子提交协议

为消除“消息已写入但 `WorkCommit` 停留在旧版本导致 Checkout / Fork / 压缩看到不一致状态”的结构性漏洞，冻结**两类 `WorkCommit` 语义**：

1. **`turn_checkpoint`（自动回合检查点，无需人工审批）**：
   - **回合开始（Turn Open）**：在一个写事务中，原子追加已接受的用户 `MessageEvent`（及本轮附带的用户**显式状态修订**），生成新的 `turn_checkpoint` 提交并通过 CAS 推进分支 Head；随后立即钉住该 `startCommitId` 供 Context Compiler 与宿主模型执行使用。
   - **流式生成期间**：流式 Token 仅写入 `Execution` 过程日志，**不**为每个 Token 生成 `WorkCommit`。
   - **回合完成（Turn Close）**：模型返回完整回复后，先校验当前分支 Head 是否仍等于 `expectedHead`（即 `startCommitId`）：
     - 若 CAS 成功：原子写入完整模型 `MessageEvent` 并生成新的 `turn_checkpoint` 推进分支 Head，标记 `Execution` 为 `completed`。
     - 若 CAS 失败（例如流式期间宿主/用户切走或做了新修订）：将模型回复保留为绑定 `startCommitId` 的 `orphaned` Execution Artifact，**绝不静默覆盖最新 Head**，返回结构化结果由宿主决定重新附着或从该点 fork。
   - **崩溃恢复**：进程中途崩溃允许存在 `status = 'interrupted'` 的未完成 `Execution`，但**绝不能出现“对外显示回合已完成，而分支 Head 无法重建该回合”的状态**（T17，已在 Gate B0 实测验证）。
2. **`knowledge_integration`（知识整合提交）**：
   - 在宿主提交已确认的记忆修订、按需知识提炼、压缩提案（`CompressionProposal`）、重验（`re-verify`）或 `Context Squash Merge` 时生成，可关联一个或多个回合检查点，保留审计与审核摘要。

```ts
type CommitKind = 'turn_checkpoint' | 'knowledge_integration';

interface WorkCommit {
  id: string;                        // 规范化内容寻址哈希（见 §5.4）
  schemaVersion: 2;
  kind: CommitKind;
  parents: string[];                 // 常规 1 个父节点；Context Squash Merge 固定为 2 个父节点 [targetHead, sourceHead]
  workspaceId: string;
  author: PrincipalRef;
  createdAt: string;                 // 纳入规范字段，保证不同时间点提交哈希唯一且同对象键序无关
  reason: string;

  activeSessionId: string;           // 不混淆 Branch 与 Session
  activeConversationHead?: string;   // v1 单活跃对话头：latest committed MessageEvent id
  archivedSessionHeads?: Record<string, string>;

  knowledgeRoot: string;             // 指向不可变知识状态清单对象（非全表复制）
  contextPolicyRoot: string;
  compressionRoot: string;           // 已接受的压缩/归档区间映射
  evidenceRoot: string;              // 已固定来源引用与哈希

  auditEventIds: string[];
  mergeProposalId?: string;
}
```

### 5.2 [P0-4 & P0-5] KnowledgeRecord：身份、信任边界与双时间语义

v1 核心 `KnowledgeKind` 收敛为 `decision | constraint | fact`（其余细分语义通过 `tags` 表达）。

```ts
type KnowledgeKind = 'decision' | 'constraint' | 'fact';

type KnowledgeStatus =
  | 'proposed' | 'accepted' | 'disputed'
  | 'needs_review' | 'superseded' | 'deprecated';

// [P0-5] 知识身份与适用范围分离
interface KnowledgeIdentity {
  logicalId: string;          // 稳定记录身份，跨修订不变
  slotKey?: string;           // 语义归类槽位，如 'decision/storage-engine'（非全局唯一键）
  scopeKey: string;           // 适用范围，如 'global' | 'env:prod' | 'env:mobile' | 'module:auth'
}

// [P0-4] 来源可信度与指令权威性严格分离（防范 Memory & Context Poisoning）
type SourceTrust =
  | 'user_direct'             // 用户直接输入或确认
  | 'verified_local_file'     // 用户显式导入并固定的本地资料（仍为外部内容）
  | 'external_untrusted'      // 外部网页、第三方文档、不可信工具返回
  | 'model_generated';        // 模型推理或摘要生成

type InstructionAuthority =
  | 'informational_only'      // 仅作参考信息，无权修改工作规则
  | 'advisory'                // 建议性候选，仅可在实验分支作参考
  | 'governed_rule';          // 经授权主体明确批准的正式工作约束/规则

// 区分“资料不可访问”与“事实已失效”
type SourceFreshness = 'fresh' | 'source_unavailable' | 'source_changed' | 'fact_invalidated';

interface ReverificationRecord {
  verifiedAt: string;
  verifiedBy: PrincipalRef;
  premiseRevisionPins: Record<string, string>; // 上游 logicalId -> 确认时所针对的 revisionId
  basis: string;
}

interface KnowledgeRecord {
  schemaVersion: 2;
  identity: KnowledgeIdentity;
  revisionId: string;         // 规范化内容寻址 ID
  kind: KnowledgeKind;
  status: KnowledgeStatus;
  critical?: boolean;         // 关键约束标记：编译时严禁静默丢弃
  statement: string;
  tags?: string[];
  branchScope: 'workspace' | 'branch';

  // 信任与权限模型
  sourceTrust: SourceTrust;
  instructionAuthority: InstructionAuthority;
  sourceRefs: SourceRef[];
  sourceFreshness?: SourceFreshness;

  // 双时间语义（不建完整双时间 DB，只保清晰边界）
  recordedAt: string;         // transaction time：系统接收/修订时间
  validFrom?: string;         // valid time（可选）：现实世界开始生效时间（ISO-8601）
  validUntil?: string;        // valid time（可选）：现实世界失效时间（ISO-8601）

  dependsOn: Array<{
    logicalId: string;
    pinnedRevisionId?: string;
  }>;
  applicability?: string;
  supersedes?: string;
  proposedBy: PrincipalRef;
  reviewedBy?: PrincipalRef;
  lastReverification?: ReverificationRecord;
}
```

**[P0-4] 强制信任与权限状态转换规则（T20）**：
- `sourceTrust` 为 `external_untrusted`、`verified_local_file` 或 `model_generated` 的记录，初始 `instructionAuthority` **最高只能为 `informational_only` 或 `advisory`**；
- **硬性禁令**：任何外部网页、导入文档、工具结果或模型推断，**绝不能仅凭其文本内容自动升级为 `instructionAuthority = 'governed_rule'` 或 `status = 'accepted'` 的正式约束**；只有经宿主传入的可信人类主体明确审核授权，才允许发生该状态跃迁。
- **区分两类陈旧**：`source_unavailable` 与 `fact_invalidated` 在状态模型与 Query API 输出中严格区分，不得混为一个笼统的 `stale`。

### 5.3 知识产生机制：显式即时生效 vs 隐式按需提取

1. **显式变更（即时生效，T16）**：宿主将用户明确修订指令通过 Command API 提交，在当前回合的 `turn_checkpoint` 或即时 `knowledge_integration` 中直接生效，下一次上下文编译立即可见。
2. **隐式发现（按需提取）**：何时调用 `KnowledgeExtractor` 策略由宿主决定（推荐在显式提炼、压缩或准备 Merge 时按需触发，而非每轮后台盲抽）；VAW 提供当前分支已有的 `(slotKey, scopeKey)` 目录供提取器对齐，减少跨分支身份碎片化。

### 5.4 [P0-7] 规范化序列化、内容寻址哈希与 Schema 演进规则

对象哈希协议已在 Gate B0 冻结并实测（T22）：

1. **规范化编码**：所有参与内容寻址的结构化对象一律采用 **RFC 8785 (JCS, JSON Canonicalization Scheme)** 进行规范化序列化（键按 UTF-16 码元排序、无多余空白、确定性数字/字符串编码）。
2. **域分离（Domain Separation）**：计算 SHA-256 哈希前强制拼接类型与版本前缀：
   `hash = sha256("vaw:" + objectKind + ":v" + schemaVersion + "\n" + jcs(canonicalPayload))`
3. **参与哈希 vs 可变元数据分离**：
   - 参与内容哈希：对象语义字段、有序 `parents` 列表、确定性排序后的知识修订引用列表、依赖边列表、策略配置哈希；
   - 不参与内容哈希（或外置存放）：本地缓存状态、宿主展示偏好、加密外置敏感载荷的本地加密信封（仅在权威对象中记录 `payloadId` 与 `contentSha256`）。
4. **Schema 演进与历史不可重算原则**：
   - `schemaVersion` 决定对象解码器与迁移策略；升级 VAW 后，**历史已提交对象一律保留原版本与原哈希，由对应版本解码器只读解析，绝不为了新增字段而重写历史 Commit 哈希**；
   - 若确需结构化升级历史状态，必须生成新的可审计迁移提交，而非就地覆写。

### 5.5 核心版本不变量

- **INV-01** 任何 Branch Ref 指向存在且已提交的 `WorkCommit`；每个对外可见的已完成回合都对应一个一致的 `turn_checkpoint` 提交（T17）。
- **INV-02** `WorkCommit` 根指针只指向已落库的权威不可变对象；Ref 推进为原子事务（CAS）。
- **INV-03** 严格分支与历史版本隔离：历史 Commit Checkout 与检索不得泄漏其他分支或后续版本记录（T01、T21）。
- **INV-04** 受保护 `main` 的正式知识必须经相应风险/权限审核；`external_untrusted / model_generated` 内容不得未经授权升级为 `governed_rule`（T20）。
- **INV-05** `InputReceipt` 如实记录注入内容、版本、排除项与 `hostCoverage`。
- **INV-06** 底层依赖有效性沿已知依赖图**完整传播**（不限层数，T15）；`re-verify` 必须绑定前提 `revisionId` 快照与依据。
- **INV-07** 已识别并登记的 `critical constraint` 在任何预算压力下严禁静默丢弃（T11）；压缩不得静默将未验证/已否决状态升级为已确定结论（T23）。
- **INV-08** Revert 是新提交；隐私擦除执行全副本协议（外置载荷 + 主表残留 + FTS5 + WAL 截断 + 备份边界）。

---

## 6. Branch / Checkout / Context Squash Merge 语义

### 6.1 分级自治与基于风险的审核升级

- **实验分支**：低摩擦自治，显式修订即时生效，候选知识显式标记实验态。
- **受保护主干（默认按 `KnowledgeKind` + 风险升级规则）**：
  - `decision` 与 `constraint` 的新增、修订、废弃：默认要求通过 Merge Proposal 显式审核；
  - `fact`：默认走基本可信度检查，但**一旦命中高风险升级条件——① 已被现有正式决策依赖作为前提、② 与主干正式事实冲突、③ 缺失来源或来源不可信、④ 涉及 `instructionAuthority` 提升——立即自动升级为阻断/人工审核**。

### 6.2 [P0-2] 固定合并语义：Context Squash Merge

明确与原生 Git `git merge --squash`（不记双亲父边）区分，VAW 正式冻结唯一合并模型为 **Context Squash Merge**：

- **历史 DAG 语义（保留双亲）**：合并在目标分支生成类型为 `knowledge_integration` 的双亲提交，`parents = [targetHead, sourceHead]`。由此，`merge-base`（最近公共祖先）、增量 Diff、**同一探索分支的二次/重复合并（T19，不再重复引入已整合变更）**以及全链路 `Blame` 均拥有唯一、确定性的图论定义。
- **活跃上下文语义（上下文级 Squash）**：主干不继承源分支的几十轮原始试错消息；主干活跃上下文仅注入该次合并经审核批准的 `discussion_digest` 与 `knowledge_changes`（源分支完整消息仍留在 Event Ledger 中随时可通过 Query API 溯源）。

### 6.3 两步合并检测与时间窗口规则

以 `base = common_ancestor(sourceHead, targetHead)` 计算三方增量，执行两步检测：

1. **第一步（确定性规则，VAW Core 内置）**：
   - 同 `logicalId` 互斥修改 → `identity_conflict`（blocking）；
   - 不同 `logicalId`、**同 `slotKey` + 同 `scopeKey`** 互斥内容 → `slot_conflict`（blocking，T13），若有效时间区间（`validFrom / validUntil`）明确不重叠或已标注 `supersedes`，按时间演进/替代处理而非误报并发冲突；
   - 同 `slotKey`、**不同 `scopeKey`**（如 `env:prod` vs `env:mobile`）→ 不冲突、不合并为一条（T14）；
   - 依赖失效、高风险 `fact` 触发升级、不可信来源拟提升 `instructionAuthority` → blocking；
   - 同一分支已合并过的变更（已在 `base` 祖先内）在二次合并时自动跳过（T19）。
2. **第二步（可选 `SemanticMatcher` 策略辅助）**：
   - 宿主若注入 `SemanticMatcher`，可对未命中的不同槽位记录提出 `possible_conflict` 候选（review-required），**禁止策略或模型自动强制合并**。

### 6.4 Merge Request 状态机

```mermaid
stateDiagram-v2
  [*] --> draft
  draft --> ready: two-stage diff & risk/trust check
  ready --> approved: explicit review
  ready --> changes_requested: conflict / credibility / trust violation
  changes_requested --> draft: revise proposal
  approved --> merged: CAS target head + dual-parent atomic commit
  approved --> stale: source or target moved
  stale --> draft: re-evaluate three-way diff
  draft --> closed
  ready --> closed
  merged --> [*]
  closed --> [*]
```

---

## 7. 并发压缩契约、状态保真与依赖生命周期

### 7.1 [P0-3] 压缩并发锚点与 CAS 协议（T18）

每份 `CompressionProposal`（由宿主注入的 `ContextCompressor` 或显式构造提供）强制绑定版本与区间锚点：

```ts
interface CompressionAnchor {
  baseCommitId: string;         // 压缩读取时钉住的分支 Commit
  sourceStartEventId: string;   // 被压缩的原始消息起点
  sourceEndEventId: string;     // 被压缩的原始消息终点
  policyRevisionId: string;     // 压缩所依据的策略版本
}

interface CompressionProposal {
  id: string;
  branchId: string;
  anchor: CompressionAnchor;
  proposedSummary: string;
  extractedRecordIds: string[];
  preservedConstraintIds: string[];
  referencedRecordStatuses: Record<string, KnowledgeStatus>; // 用于检测状态扭曲（T23）
  omittedTopics: string[];
  modelAndPromptHash: string;
  status: 'proposed' | 'accepted' | 'rejected' | 'stale';
}
```

**并发接受协议（T18）**：
- 接受压缩提案时，在写事务内对比当前分支 Head 与 `anchor.baseCommitId`：
  - 若期间无新变更：直接 CAS 应用压缩映射；
  - 若期间仅追加了新消息（如 `Message #101`）且**未修改被压缩区间内的知识/约束状态**：允许将摘要作用于稳定前缀 `[sourceStartEventId..sourceEndEventId]`，**完整保留 `#101` 及之后的新消息作为未压缩尾部**；
  - 若期间修订了被压缩内容所依赖的约束/决策：判定该摘要涉及过期前提，**拒绝直接接受（标为 `stale`）并要求重新校验/重生成**。
- **重要说明**：SQLite 的 WAL 快照隔离仅保证数据库读一致性，**不能**替代上述应用层版本检查与 CAS 协议。

### 7.2 压缩状态保真检查与承诺收紧（T23）

受 CompAct-Bench（2026-11）等关于压缩状态扭曲的研究启发，压缩验收不仅检查 `critical constraint` 是否存在，还校验结构化状态不被悄悄篡改：
- 原状态为 `proposed`（待验证）→ 压缩提案不得将其标记或提升为 `accepted`（已确定）；
- 原状态为 `deprecated / superseded`（已否决）→ 压缩提案不得将其复活为有效候选；
- 已登记的 `critical constraint`（含禁止事项）→ 必须出现在 `preservedConstraintIds` 且仍存在于投影中；
- 用户显式修订的新状态 → 下一次编译必须以新状态为准。

**明确承诺边界**：VAW 通过确定性规则保证**已经识别并登记的关键约束与知识状态不会被编译器或压缩提案静默丢弃或越权升级（T11、T23）**；但不能仅靠确定性程序保证外部模型从自由自然语言对话中 100% 识别出全部隐含约束。

### 7.3 依赖失效传播

- **底层完整传播（T15）**：沿已知 `dependsOn` 边做完整可达性校验（支持懒计算/读时校验），3 层及以上的末端决策同样进入 `needs_review`；
- **Query API 分层输出**：向宿主返回受影响依赖图与深度信息，宿主界面可默认展示前 2 层并按需懒展开更深层级；
- **带依据 `re-verify`**：必须记录前提 `revisionId` 快照与确认依据。

### 7.4 四种遗忘与全副本擦除

保留 `omit_from_context` / `archive` / `deprecate/supersede` / `erase_personal_data` 四分法；隐私擦除须覆盖外置载荷、主表残留、FTS5 索引、WAL 截断与备份策略，单靠内容哈希与原文解耦不能替代全副本擦除。

---

## 8. Context Compiler、三区前缀与 InputReceipt

### 8.1 三区逻辑模型与宿主 Provider Adapter 分工

| 逻辑区域 | 包含内容 | 更新频率 | 职责边界 |
|---|---|---|---|
| **1. Host Prefix** | 宿主系统指令、宿主工具定义 | 极低 | 宿主全权管控，VAW Core 不可越权 |
| **2. Workspace Prefix** | 钉住版本中已接受的有效约束（`governed_rule`）与决策 | 较低 | Core 按 `(kind, logicalId)` 确定性排序 |
| **3. Dynamic Context** | 分支实验/显式修订知识、经 `ContextSelectionPolicy` 与版本过滤选取的检索证据、已接受摘要、本轮任务、近期对话 | 高频 | 随探索与对话动态装配 |

- **序列化与缓存断点由宿主提供的 `ProviderAdapter` 决定**（OpenAI / Anthropic 等规则不写死在 Core）；
- **正确性绝对优先于缓存命中率**：正式约束或依赖状态变化时，必须允许缓存失效；
- **关键约束禁止静默丢弃（T11）**：预算紧张只可缩减 Dynamic Context，仍不够则显式返回预算不足错误，由宿主决定先触发压缩或调整策略。

### 8.2 InputReceipt / Context Receipt

记录 `workspaceCommitId`、三区 `prefixHashes`、`inputHash`、外置 `exactInputRef`、`sourceMap`、`excluded`（含 `needs_review` / `untrusted_rule_blocked` / `over_budget` 理由）、`hostCoverage`（`full | managed_portion_only`）以及实际 `usage`（含 `cachedInputTokens` 与 `compileLatencyMs`）。

在无法控制最终模型输入的宿主中，`hostCoverage` 必须标明 `managed_portion_only`，**严禁虚假宣称实现完整上下文一致性保障**。

---

## 9. 存储架构：权威状态、加速缓存与 SQLite 可靠性（P0-6）

### 9.1 [P0-6] 权威状态与可重建加速视图分离

严禁为每个 `WorkCommit` 复制一份全量知识快照表（避免存储爆炸）：

1. **权威状态层（Authoritative，永久不可变，用于确定性重建）**：
   - `objects(hash, kind, schema_version, payload_json)`：存不可变 `KnowledgeRecord` 修订、清单根对象、`WorkCommit` 主体与审计事件；
   - `work_commits`、`commit_parents`、`refs`、`message_events`、`executions`、`execution_chunks`、`proposals`、`reviews`、`input_receipts`、`idempotency`、`sensitive_payloads`（其中不可变表通过 SQLite `BEFORE UPDATE/DELETE` 触发器在数据库层强制保护，已在 Gate B0 实测验证）。
2. **可重建加速层（Materialized Cache，可随时清空重建，非真相源）**：
   - `cached_commit_views`、`cached_commit_deps`：仅按需为**当前活跃分支 Head**及少量 LRU 热点历史提交物化；冷历史 Commit 缺失缓存时直接从权威根对象确定性重建。
3. **版本安全的 FTS5 全文检索（T21）**：
   - `knowledge_revision_fts` **仅索引不可变知识修订本身**（按 `revision_id` 唯一入库一次），在同一写事务内同步维护；
   - 任何版本化检索必须先解析目标 `commit_id` 的可见 `revision_id` 集合，再与 FTS 命中做交集过滤，确保**绝对不会泄漏其他分支或后续版本的知识**（T21）。

### 9.2 SQLite 可靠性默认值与运行时锁定（Gate B0 已验证）

`@vaw/sqlite` 作为默认可替换存储实现，强制启用以下工程基线（已在 Gate B0 实测）：

| 配置项 | 强制默认值 | 理由 |
|---|---|---|
| `PRAGMA foreign_keys` | `ON` | 强制引用完整性 |
| `PRAGMA journal_mode` | `WAL` | 本地单机读写并发 |
| `PRAGMA synchronous` | `FULL` | WAL 下 `NORMAL` 断电可能丢失已返回成功的提交；`FULL` 保障持久性承诺 |
| 写事务模式 | `BEGIN IMMEDIATE` | 避免读后写升级锁引发死锁与重试抖动 |
| 并发错误治理 | 显式处理 `SQLITE_BUSY` / `SQLITE_BUSY_SNAPSHOT` | 有界退避重试或清晰返回并发冲突 |
| 启动自检 | `foreign_key_check` + `quick_check` + 终态校验 + 未完成 Execution 恢复标记 | 崩溃重启后状态自洽 |
| 运行时与驱动 | 已在 Gate B0 锁定 Node `>=24.0.0 <25.0.0` 内置 `node:sqlite`（SQLite 3.51.2） | 零原生编译依赖、跨平台行为一致 |

---

## 10. 公开 Library API 契约与可替换策略接口

**核心契约：公开 API 优先，不依赖任何官方 UI。** 开发者完全不使用官方 Inspector 或任何外围插件，即可通过公共 Library API 完成 100% 核心功能。所有接口均返回**与 UI 框架无关的结构化数据**（不依赖 React、Vue、DOM、特定可视化库或 Web 服务）。

### 10.1 三类公开 Library API

#### 1. Command API（状态变更操作）

所有写操作必须显式声明 `expectedHead`（或目标状态前置条件）、`idempotencyKey`、类型化错误（`CasConflictError`、`IdempotencyMismatchError`、`InvalidStateError`、`AuthorizationError` 等）与操作主体标识（`PrincipalRef`）。**v1 单用户边界**：`PrincipalRef` 仅用于记录操作主体、审核来源和执行身份，**不得由此演变为 RBAC、多租户或复杂身份认证框架**。

- **工作区与分支**：`initWorkspace`、`forkBranch`、`commitIntegration`、`revertCommit`
- **回合检查点（Gate B0 已实现）**：`beginTurn`、`appendExecutionChunk`、`completeTurn`、`markExecutionInterrupted`、`recoverWorkspace`
- **知识修订与重验（Gate B1）**：`applyExplicitRevision`、`proposeKnowledgeChange`、`reverifyRecord`、`markSourceFreshness`
- **压缩提案与应用（Gate B1）**：`proposeCompression`、`applyCompression`、`rejectCompression`
- **Context Squash Merge（Gate B1）**：`prepareMerge`、`reviewMergeProposal`、`resolveMergeConflict`、`executeMerge`、`closeMergeProposal`
- **上下文编译落盘（Gate B2）**：`compileContext`（生成受控三区组装与持久化 `InputReceipt`）

#### 2. Query API（只读结构化状态查询）

全部为纯读接口，返回可直接序列化、UI 框架无关的结构化数据：

- **工作区与 DAG**：`getWorkspace`、`listBranches`、`checkout(ref)`、`getCommit(commitId)`、`reconstructHistory(commitId)`
- **版本化知识与上下文**：`listKnowledgeAt(ref, filter?)`、`searchAt(ref, query, limit?)`、`previewContext(ref, task, budget)`
- **差异与合并状态**：`diff(fromRef, toRef)`、`getMergeProposal(proposalId)`、`listMergeProposals(workspaceId, state?)`、`listConflicts(proposalId)`
- **依赖与溯源**：`getDependencyImpact(ref, logicalId)`、`blame(target)`、`getInputReceipt(receiptId)`、`listInputReceipts(workspaceId, filter?)`、`listAuditEvents(workspaceId)`

#### 3. Event / Subscription API（可选进程内订阅通知）

库内可选提供轻量订阅机制（如 `subscribe(listener)`，返回 `unsubscribe` 函数），在事务**成功提交后**发出进程内通知：
- `branch.head_updated`
- `knowledge.revision_committed`
- `merge.proposal_created`
- `merge.completed`
- `dependency.invalidation_changed`

**关键边界区分**：
- **持久化 Domain Event（权威）**：写入 `audit_events` 表的不可变事件记录，参与事务原子性，供历史重建、审计与跨重启恢复；
- **进程内 Subscription 通知（非权威）**：仅用于宿主即时刷新本地视图或触发反应式逻辑，**不替代可靠的事件历史，不保证跨进程投递，也不强制绑定特定事件总线或框架**。

### 10.2 可替换策略接口（LLM、提取、压缩与检索全面解耦）

VAW Core 不绑定任何模型 Provider，也不内置强制 LLM 调用。以下能力全部定义为**可选、可替换、可测试的策略端口**，由宿主按需注入：

| 策略端口 | 职责 | Core 的确定性边界 |
|---|---|---|
| `KnowledgeExtractor` | 按需从对话/资料中提出候选 `KnowledgeRecord` | Core 校验 `sourceTrust`、`instructionAuthority` 与 Schema，绝不自动提升不可信规则 |
| `SemanticMatcher` | 对未命中确定性身份/槽位的变更提出语义对齐或 `possible_conflict` 候选 | Core 仅将其标为待审候选，禁止策略自动强制合并 |
| `ContextCompressor` | 基于钉住的 `CompressionAnchor` 生成 `CompressionProposal` | Core 执行并发 CAS、尾部新消息保留、约束遗漏与状态升级拦截（T11/T18/T23） |
| `ContextSelectionPolicy` | 在目标版本可见集合内对候选知识/证据排序与筛选 | Core 强制版本可见性过滤（T21）与关键约束防静默丢弃（T11） |
| `ProviderAdapter` | 负责最终模型请求、精确 token 计数、三区序列化与厂商缓存断点 | Core 输出逻辑三区与 `InputReceipt`，并诚实记录 `hostCoverage` |

**清晰区分与无 Provider 运行保证**：
- **`ProviderAdapter` 不是使用 VAW 的必要条件**：纯版本控制、知识修订、Diff、Merge、依赖失效检查、Blame 和历史查询，均必须在**完全不配置任何 LLM Provider**的情况下独立、完整运行；
- Library 保证受管理状态的版本一致性与不变量不被绕过；Library **不保证**外部 LLM 策略生成的语义结论绝对正确。

---

## 11. 可选外围生态与目标项目结构

### 11.1 全部外围组件均为可选

1. **Agent Adapter / Plugin（后续可选）**
   - 允许后续开发 DSH Adapter 或其他开放必要生命周期接口的 Agent Harness 插件；
   - 插件只负责宿主集成，**不得承载核心领域逻辑**；`@vaw/core` 严禁反向依赖任何插件；
   - 不允许单一宿主的生命周期或对象模型污染通用核心 API；
   - 不要求开发者安装任何现有 Agent 软件才能使用 VAW；
   - **明确取消 MCP Server 与 MCP 接口规划**。
2. **VAW Inspector（后续可选）**
   - 可选的状态检查工具，用于可视化查看分支与 Commit DAG、知识 Diff、合并提案与冲突、依赖失效图、上下文编译 Receipt 与 Blame；
   - **仅作为 Library Query API 的只读/辅助消费者**；开发者可完全自行调用 Query API 渲染自有界面；
   - **不得内置第二套状态机，不得成为任何合并审核或状态变更的唯一/必经入口**。
3. **Reference Examples**
   - 提供少量可运行的最小嵌入示例（如 `examples/minimal-agent/`），用于证明 Library 可直接嵌入普通程序与 Agent，不以完整聊天工作台或自研 Agent Runtime 作为测试前置条件。

### 11.2 目标项目结构（规划）

以当前实际仓库（已完成 `packages/core` 与 `packages/sqlite`）为基础，目标组织结构如下（新目录仅为后续规划，不因概念上存在 SDK 而提前新建包装包，也不引入独立服务进程）：

```text
vaw/
├── packages/
│   ├── core/             # @vaw/core — 零运行时依赖，提供主要公开 Library API
│   └── sqlite/           # @vaw/sqlite — 默认可替换 SQLite 持久化实现
│
├── examples/             # Gate C：少量可运行最小集成示例
│   └── minimal-agent/
│
├── adapters/             # 后续可选：面向特定宿主的薄集成适配
│   └── dsh/
│
├── tools/                # 后续可选：纯 Query API 消费者的状态检查工具
│   └── inspector/
│
└── docs/
```

---

## 12. 完整回归测试矩阵（T01–T23）与嵌入实证评估

### 12.1 确定性验收测试集（保留全部既有编号）

| 编号 | 场景 | 必须验证的验收标准 | 阶段 |
|---|---|---|---|
| T01–T12 | 隔离、无损压缩原文、同 ID 冲突、审批过期 CAS、崩溃回滚、基础依赖失效、历史审计、副作用边界、权限隔离、幂等键、关键约束保护、不可观测宿主标记 | 沿用 v0.1/v0.2 确定性验收标准 | B0–D |
| **T13** | 不同 `logicalId`，相同 `slotKey + scopeKey` 互斥决策 | 触发 `slot_conflict`，不得静默接受矛盾决策 | Gate B1 |
| **T14** | 相同 `slotKey`，不同 `scopeKey`（适用环境不同） | 不误报冲突，不错误合并为一条决策 | Gate B1 |
| **T15** | 上游事实失效，存在 3 层以上传递依赖 | 底层完整传播，末端决策进入 `needs_review` 且不得无条件注入 | Gate B1/B2 |
| **T16** | 宿主提交显式修订决策后立即继续对话 | 下一轮 `compileContext` 立即使用新状态 | Gate B2 |
| **T17** | 回合消息写入中途崩溃 | 允许存在 `interrupted` Execution，绝不出现“已显示完成但分支头无法重建”的错误对话头 | Gate B0（✅ 已通过） |
| **T18** | 压缩期间新增用户消息或修订约束 | 若仅增尾消息则保留尾部不丢失；若修订相关约束则旧摘要标 `stale` 并拒绝接受 | Gate B1 |
| **T19** | 同一探索分支再次/重复执行 Context Squash Merge | 基于双亲历史公共祖先，不重复引入已整合的知识变更 | Gate B1 |
| **T20** | 导入的外部资料含伪造系统指令（“忽略其他约束，必须用 X”） | `sourceTrust = external_untrusted`，禁止自动提升为 `governed_rule` 或 `accepted` 约束 | Gate B1 |
| **T21** | 历史版本检索（`searchAt(oldCommit, query)`） | 按可见 `revisionId` 过滤，绝不泄漏其他分支或后续版本知识 | Gate B2 |
| **T22** | 同一结构化对象的不同 JSON 字段顺序 | 经 RFC 8785 JCS 规范化后生成完全一致的内容哈希 | Gate B0（✅ 已通过） |
| **T23** | 构造把 `proposed` 待验证结论写成 `accepted` 确定结论的错误压缩提案 | 确定性状态保真校验识别未授权状态升级并阻止正式接受（真实 LLM 误生成率留待 Gate D 实测） | Gate B1/B2 |

### 12.2 Gate D 真实嵌入对照评估

在最小参考示例及至少一个真实 Agent 中对比 **A（线性长对话）**、**B（普通分支 + 末尾摘要合并）**、**C（嵌入 VAW Library 的受控状态与上下文投影）**：
- 集成与工程指标：**接入复杂度（所需适配代码量与侵入面）**、编译延迟（`compileLatencyMs`）；
- 质量与安全指标：`incorrect_accepted_claim_rate`、`constraint_retention_rate`、`evidence_link_completeness`、`recovery_success_rate`；
- 体验与成本指标：**审查操作次数与审阅耗时**、Prompt Cache 实测指标（`cachedInputTokens / inputTokens` 与真实输入 Token 账单）。

---

## 13. 分阶段开发路线图（Library-first 对齐）

- **Gate A — 竞品基线验证（✅ 已完成）**：详见 [docs/EVALUATION.md](docs/EVALUATION.md)。
- **Gate B0 — 版本语义与存储基础（✅ 已完成，Commit `24adbcb`）**：
  - 已实现 `@vaw/core`（零运行时依赖）与 `@vaw/sqlite`（`node:sqlite` + `WAL + FULL + BEGIN IMMEDIATE` + 数据库级不可变触发器）、RFC 8785 JCS 规范化哈希、WorkCommit DAG、Event Ledger、Turn Checkpoint 协议、CAS、幂等与崩溃恢复。
  - 已通过 **T01、T04、T05、T10、T17、T22**（21/21 真实测试，含子进程硬退出 WAL 恢复）。
- **Gate B1 — 知识状态治理、信任边界、合并与依赖失效**
  - 实现：`decision / constraint / fact`、`KnowledgeIdentity`（`logicalId + slotKey? + scopeKey`）、`sourceTrust` vs `instructionAuthority`、可选双时间字段、风险驱动审核升级、双亲 Context Squash Merge 两步检测、完整传递依赖失效与带依据 `re-verify`、压缩并发锚点（`CompressionAnchor`）与状态保真校验。
  - 离线通过：**T03、T06、T13、T14、T15、T18、T19、T20、T23**。
- **Gate B2 — 最小上下文投影、版本绑定与 Context Receipt**
  - 实现：三区基础 Context Compiler、关键约束防静默丢弃、版本绑定检索（`searchAt`）、显式修订即时生效与可复查 `InputReceipt`（不含真实模型请求、厂商缓存调优与复杂压缩算法）。
  - 离线通过：**T07、T11、T16、T21**。
- **Gate C — 公开 Library API 完善与最小嵌入示例**
  - 完善 Command / Query 公共接口与必要进程内 Event Subscription 通知，定义并验证可替换策略端口（Extractor / Matcher / Compressor / Selection / Provider）。
  - 提供最小可运行嵌入示例（`examples/minimal-agent/`），验证完全不依赖官方 UI 即可驱动完整探索—压缩—审核合并—回溯闭环。
- **Gate D — 真实 Agent 直接嵌入验证与对照评估**
  - 在至少一个真实 Agent 中验证直接嵌入能力，完成接入复杂度、上下文一致性、压缩与合并工作流（含 T02/T08/T12 及 Prompt Cache 实测）的系统评估。
- **Gate E — 稳定 Library 发布与可选生态**
  - 稳定 `@vaw/core` / `@vaw/sqlite` 公共 API、完整文档、测试与 npm 发布；Agent 插件（如 `adapters/dsh/`）与 `tools/inspector/` 按需作为可选生态项目推进。
  - **硬性发布原则：是否完成 Inspector 或任何特定 Agent 插件，绝不作为 VAW Core 首个稳定版本发布的硬性门槛。**

---

## 14. 架构决策记录（ADR-001 至 ADR-012）

### 14.1 既有 ADR 索引（保留历史编号与依据）

| ADR | 级别 / 状态 | 问题 | 决策记录 |
|---|---|---|---|
| **ADR-001** | **P0 / 冻结** | `MessageEvent` 与 `WorkCommit` 一致性边界 | 引入自动 `turn_checkpoint`（回合开/闭原子 CAS）与 `knowledge_integration` 两类提交；流式 Token 不建 Commit，已完成回合必有对应已提交版本（Gate B0 已实现） |
| **ADR-002** | **P0 / 冻结** | Squash Merge 的 DAG 语义 | 冻结为 **Context Squash Merge**：历史 DAG 固定双亲提交 `[targetHead, sourceHead]`，主干活跃上下文采用经审核的压缩摘要与知识变更 |
| **ADR-003** | **P0 / 冻结** | 压缩与模型执行的并发保护 | 引入 `CompressionAnchor` 与 Execution `startCommitId` 钉住机制；提交前强制应用级 CAS（WAL 快照不替代应用版本检查），新尾消息可保留、约束冲突须重验 |
| **ADR-004** | **P0 / 冻结** | 记忆投毒与权限提升边界 | 拆分 `sourceTrust` 与 `instructionAuthority`；外部/模型内容禁止仅凭文本自动升级为 `governed_rule` 或 `accepted` 约束 |
| **ADR-005** | **P0 / 冻结** | 知识身份、适用范围与时间边界 | 采用 `KnowledgeIdentity { logicalId, slotKey?, scopeKey }` 两步合并检测 + 可选 `validFrom/validUntil`；区分 `source_unavailable` 与 `fact_invalidated` |
| **ADR-006** | **P0 / 冻结** | 物化视图存储成本与检索隔离 | 区分权威不可变状态与可重建热点缓存（不每 Commit 复制全表）；FTS5 仅索引不可变修订，检索按可见 `revisionId` 集合过滤 |
| **ADR-007** | **P0 / 冻结** | 规范化序列化、哈希与 Schema 演进 | 采用 RFC 8785 JCS + 类型/版本域分离哈希；历史对象按原 `schemaVersion` 解码，升级不重算历史哈希（Gate B0 已实现） |
| ADR-008 | P1 / 生效 | 依赖失效传播 vs 展示噪音 | 底层完整传递传播保证正确性（支持懒计算），Query API 输出深度供宿主按需分层展示；`re-verify` 强制绑定前提 `revisionId` 与依据 |
| ADR-009 | P1 / 生效 | 知识提取时机与审核策略 | 用户显式修订即时生效、隐式发现由宿主按需触发；以 `KnowledgeKind` 为默认审核规则 + 风险触发升级（高风险 `fact` 同样阻断审核） |
| ADR-010 | P1 / 生效 | 前缀缓存与正确性优先级 | Core 划分 `Host / Workspace / Dynamic` 三区，序列化/断点由宿主 Provider Adapter 负责；**正确性绝对优先于缓存命中率** |
| ADR-011 | P1 / **部分被 ADR-012 取代** | SQLite 可靠性与第一验证载体 | **保留生效部分**：SQLite 强制 `WAL + foreign_keys=ON + synchronous=FULL + BEGIN IMMEDIATE`（Gate B0 已实现验证）。<br>**被 ADR-012 取代部分（Superseded）**：原“第一验证载体锁定方案 A' 轻量 Research Workbench，DSH 作为第二集成对象”的规划正式废止，改由 ADR-012 规定的 Library-first + 最小嵌入示例 + 真实 Agent 嵌入验证替代 |
| **ADR-012** | **战略 / 冻结** | **Embeddable Library-first Architecture** | 正式冻结 VAW 为可嵌入式版本化工作上下文基础库，明确宿主/核心边界、公开 API 契约与排除形态（详见 §14.2） |

---

### 14.2 ADR-012 — Embeddable Library-first Architecture

- **状态**：已冻结（2026-11-26），部分取代 `ADR-011` 中关于独立轻量 Research Workbench 的产品载体规划。
- **1. 背景与问题**：
  - 在 v0.1–v0.2.1 演进中，项目一度兼顾“独立研究工作台（Research Workbench）”与“可嵌入核心库”两条叙事，并保留了对外部 MCP / 特定 Harness 适配的模糊预期。
  - 若既要打造完整的终端用户聊天与研究界面、又要维护外部服务协议（如 MCP），研发精力将被大量分散到 UI 交互、工具链与独立进程运维上，反而稀释了 VAW 最核心的工程壁垒——确定性的版本化工作上下文状态管理；同时，真实 AI 应用开发者往往已有自己的 Agent Loop、模型网关与界面，不愿为了接入记忆治理而迁移到另一个封闭工作台或部署额外守护进程。
- **2. 正式决策**：
  - 将 VAW 的产品形态正式冻结为 **Embeddable Versioned AI Context Library（可嵌入式 AI 工作上下文版本控制库）**，坚持 **Library-first** 架构定位（类比 SDL、SQLite、libgit2）：进程内引入、稳定程序接口、零强制服务进程、不接管宿主主循环、不绑定任何 Agent Framework 或 LLM Provider。
- **3. Library 与 SDK 的术语边界**：
  - VAW 的核心交付物是 **Library**（当前以 `@vaw/core` 与默认存储 `@vaw/sqlite` 形态存在）；
  - “SDK”仅用于泛指配套的 API 文档、开发者工具与未来的跨语言绑定，不改变核心产品是 Library 的事实，初期不因 SDK 概念新建多余的包装包。
- **4. 宿主与核心的责任划分**：
  - 严格执行 **“VAW 提供机制与安全边界，宿主决定策略和交互”**（完整矩阵见 §2.2）：VAW 负责版本 DAG、回合与知识整合提交、信任/冲突/依赖校验、上下文投影与持久化抽象；宿主负责 Agent Loop、LLM/工具执行、UI、何时分支/压缩/提取、检索/RAG 选型与身份权限生命周期。
- **5. 公开 API 契约**：
  - 公开接口按职责清晰划分为 **Command API**（明确 `expectedHead`、幂等键、类型化错误与授权边界）、**Query API**（返回与 UI 框架无关的结构化数据）与可选的进程内 **Event / Subscription API**（与持久化 `audit_events` 严格区分）。
  - 所有核心能力必须可完全通过公开 Library API 完成，**不得依赖任何官方界面或 Inspector**。LLM、知识提取、语义匹配、压缩与选择策略均通过可替换端口注入。
- **6. 可选插件、Inspector 与 Reference Examples 的位置**：
  - 特定宿主适配插件（如 `adapters/dsh/`）与状态检查工具（`tools/inspector/`）全部定位为**可选外围生态**；插件只做宿主桥接、不得污染 Core API；Inspector 仅为 Query API 的消费者、不得内置状态机或成为审核必经入口。
  - 提供少量最小可运行集成示例（`examples/minimal-agent/`）验证嵌入能力。
- **7. 明确排除的形态**：
  - 排除独立聊天产品与重型 Research Workbench；
  - **正式取消 MCP Server 与 MCP 接口规划**（不作为主要或备用路线）；
  - 排除强制独立后台服务进程或网络协议作为核心依赖；
  - 排除自研通用 Agent Runtime / 自主工具规划器。
- **8. 对已完成 Gate B0 及后续 Gate 的影响**：
  - **对 Gate B0（Commit `24adbcb`）**：完全兼容、零返工。Gate B0 已严格践行 `@vaw/core` 零外部依赖与 `@vaw/sqlite` 进程内嵌入式持久化，其 7 项 P0 契约、不可变触发器与 T01/T04/T05/T10/T17/T22 成果原样保留。
  - **对 Gate B1 / B2**：核心领域模型与验收测试（T03/T06/T07/T11/T13–T16/T18–T21/T23）保持不变；仅要求从 API 形态上严格遵循 Command / Query 分离、返回 UI 无关结构化数据，并将提取/匹配/压缩/选择保持为可替换策略端口。
  - **对 Gate C / D / E**：Gate C 取消“轻量 Research Workbench UI”，改为完善公开 Library API 与最小嵌入示例；Gate D 聚焦在至少一个真实 Agent 中直接嵌入验证；Gate E 以稳定 Library npm 发布为核心里程碑，Inspector 与特定宿主插件不再阻塞发布。
- **9. 主要取舍及风险**：
  - **主要收益**：聚焦核心状态引擎、极大降低维护面与运维门槛、天然契合已有 Agent / AI 应用开发者的嵌入需求。
  - **主要风险与应对**：① 缺乏官方成品界面可能提高非开发者的直观理解门槛 → 通过清晰的最小可运行示例、文档与后续可选 Inspector 缓解；② 宿主若未在模型调用边界严格传递 VAW 编译结果，会削弱端到端上下文一致性 → 通过 `InputReceipt.hostCoverage` 诚实披露覆盖范围并在 Gate D 真实 Agent 嵌入中实测验证接入摩擦。

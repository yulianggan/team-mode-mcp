# 设计原则 | Design Principles

## 核心定位

`team-mode-mcp` 是一个**能力层（capability layer）**，而非工作流框架。

它提供：
- 消息路由与可见性控制
- 团队/成员/收件箱状态持久化
- 标准 MCP 接口（任何 MCP 客户端均可接入）

它**不提供**：
- 固定的角色模板或工作流
- agent 行为的强制约束
- 对特定 CLI 工具的依赖

---

## 群聊为主界面

所有协作通过**群聊消息流**进行。这是系统的唯一共享视图。

- **user 和 lead** 可见完整流（V1 规则）
- **worker** 按 `visibility` / `mentions` 字段过滤，只收到与自己相关的消息（V2/V3 规则）
- 消息的 `effective_recipients` 字段由路由器写入，是可审计的事实依据

---

## @派工是唯一正式派单信号

协议层面：**只有包含至少一个有效 `@member` mention 的消息才是正式派单**。

没有 `@mention` 的消息是讨论/上下文，agent 不得将其解释为任务派单。这个规则防止了歧义：agent 不需要猜测一条消息是否是给自己的。

---

## 技能决定行为，协议不绑定

系统设计的核心取舍：

- **系统职责**：消息路由、状态存储、MCP 接口
- **agent 职责**：通过 `skills` 字段注入的 prompt 决定自己的行为

这意味着：
- 不需要修改系统代码就能改变 agent 行为
- 同一套协议可以服务完全不同的团队角色（工程、设计、研究、运营…）
- agent 可以跨 CLI 工具（Codex + Claude Code 混用同一个 Team）

---

## 可恢复性优先

所有状态写入 `.orchestry/` 目录的文件：

```
.orchestry/
  agents/    *.yml   — agent 定义，手工可读/可编辑
  teams/     *.yml   — 团队状态
  messages/  *.jsonl — 消息历史（append-only，防数据丢失）
```

设计保证：
- 进程重启后可从文件完整恢复状态
- `atomicWrite`（temp + rename）防止写入中断导致文件损坏
- 无 in-memory 状态：每次请求通过服务层独立完成

---

## 无状态请求处理

`TeamModeMcpRuntime.handleRequest()` 是无状态的：

- 没有 session 对象
- 没有跨请求的内存状态
- 每次调用通过 `LightContainer` 完整地从存储层读取/写入

这让服务天然支持：
- 多个 MCP 客户端并发连接（各自独立 stdio 进程）
- 进程重启后无缝继续（状态在文件里）
- 简单的故障排查（无 session 泄漏）

---

## 产品边界（v1 冻结规则）

v1 范围内**已确定**的设计：

- `room_id` 固定为 `main`（schema 稳定性字段，不是多房间功能承诺）
- 消息路由基于 `visibility` + `mentions` 显式字段（不做策略推导）
- `mirror_policy: always`（lead/user 总是镜像看到所有消息）

v1 范围内**开放**的问题：

- `visibility` 是否应该存储显式收件人、策略、或两者都存
- worker 间消息是否总是镜像到群流，还是选择性汇总
- CLI 是否渲染单一 transcript 还是同源多视图过滤层

这些决策留待 v2 根据实际使用场景决定。

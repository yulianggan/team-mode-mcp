# 架构设计 | Architecture

## 系统概览

`team-mode-mcp` 在 ORCH 引擎之上提供一个**跨 CLI 团队协作能力层**。

核心组件：执行运行时、群聊交互层、mention 路由、角色可见性规则、持久化存储。

---

## 组件架构

```
AI CLI (Codex / Claude Code / Cursor / OpenCode)
  |
  | stdio — JSON-RPC 2.0 (Content-Length framing)
  |
[MCP Server]  src/cli/commands/mcp-server.ts
  - Content-Length 帧解析/编码
  - 请求队列（串行处理）
  - --verbose 调试日志 → stderr（不污染 stdout 协议流）
  |
[TeamModeMcpRuntime]  src/infrastructure/mcp/team-mode-mcp-runtime.ts
  - 18 个工具路由（tools/list + tools/call）
  - JSON-RPC 错误映射（-32600 / -32601 / -32000）
  - 无状态：每次请求独立通过服务层完成
  |
[Application Services]
  - TeamService    src/application/team-service.ts
  - MessageService src/application/message-service.ts
  |
[Domain]  src/domain/
  - Team / TeamMember (team.ts)
  - Message / InboxItem (message.ts)
  - OrchestryError / InvalidArgumentsError (errors.ts)
  |
[Infrastructure]  src/infrastructure/storage/
  - TeamStore / AgentStore / MessageStore
  - atomicWrite（temp + rename，防止文件损坏）
  - readJsonlTail（末尾读取，OOM 防护）
  |
.orchestry/
  agents/    *.yml   — agent 定义（id, name, adapter, config）
  teams/     *.yml   — 团队状态（members, lead_agent_id）
  messages/  *.jsonl — 消息历史（append-only）
```

---

## 数据流

```
1. AI CLI 发送 tools/call 请求（Content-Length 帧 + JSON-RPC body）
2. mcp-server.ts 解帧 → 调用 TeamModeMcpRuntime.handleRequest()
3. runtime 路由到对应 service（TeamService / MessageService）
4. service 读写 .orchestry/ 文件
5. 返回结果 → runtime 包装为 MCP content envelope
6. mcp-server.ts 编帧 → 写入 stdout
```

---

## 消息可见性规则

| 规则 | 说明 |
|------|------|
| V1 | user 和 lead 可读完整群聊流 |
| V2 | worker 在 visibility 或 mentions 中时收到消息 |
| V3 | 未被 mention 的 worker 默认不消费无关流量 |
| V4 | worker 间直接 handoff 允许，lead/user 按策略可见 |

---

## 关键文件索引

| 文件 | 职责 |
|------|------|
| `src/infrastructure/mcp/team-mode-mcp-runtime.ts` | 18 工具实现，核心 |
| `src/cli/commands/mcp-server.ts` | stdio 传输，帧解析，日志 |
| `src/cli/commands/mcp.ts` | `orch mcp` CLI 命令组 |
| `src/application/team-service.ts` | 团队 CRUD |
| `src/application/message-service.ts` | 消息路由/收件箱 |
| `src/domain/team.ts` | Team / TeamMember 类型 |
| `src/domain/message.ts` | Message / InboxItem 类型 |
| `src/infrastructure/storage/fs-utils.ts` | atomicWrite / readJsonlTail |
| `src/container.ts` | DI 容器（LightContainer / Container） |

---

## DI 容器分层

`src/container.ts` 定义两层：

- **LightContainer**：store + service 层，用于只读命令（team、msg、status 等）
- **Container**（extends Light）：+ orchestrator + adapters + ProcessManager，用于 run、tui 等完整运行时

MCP server 使用 **LightContainer**，只需 TeamService + MessageService，启动轻量。

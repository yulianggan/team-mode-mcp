# team-mode-mcp

**Turn any AI CLI into a coordinated engineering team**
让任何 AI CLI 工具变成协作的工程团队

---

## 它是什么 | What is it

`team-mode-mcp` 是一个**基于 MCP 协议的跨 CLI 团队聊天能力层**。

- **18 个 MCP 工具**：team / member / room / message / inbox / thread 全覆盖
- **任何支持 MCP 的 AI 工具都能接入**：Codex、Claude Code、Cursor、OpenCode
- **群聊为主界面**：user 和 lead 看到完整消息流；worker 按 visibility/mentions 过滤收件
- **不绑定工作流**：系统只提供消息路由和状态存储，技能（skills）决定 agent 行为
- **零数据库**：所有状态存在 `.orchestry/` 目录的 YAML/JSON 文件中，开箱即用

---

## Quick Start

```bash
# 安装依赖
npm install

# 构建
npm run build

# 运行端到端测试（验证 18 个工具全部正常）
node scripts/test_mcp_e2e.mjs

# 启动 MCP server（stdio 传输）
node dist/cli.js mcp-server stdio

# 启动时开启调试日志（输出到 stderr）
node dist/cli.js mcp-server stdio --verbose
```

---

## MCP 工具列表 | Tool Reference

所有工具通过 `tools/call` 调用，响应格式：

```json
{
  "content": [{ "type": "text", "text": "<JSON payload>" }],
  "structuredContent": "<payload>"
}
```

### Team 工具

| 工具 | 说明 | 必填参数 |
|------|------|---------|
| `team_create` | 创建团队 | `name`, `lead_agent_id` |
| `team_get` | 获取团队详情 | `team_id` |
| `team_list` | 列出所有团队 | — |
| `team_delete` | 解散团队 | `team_id` |

### Member 工具

| 工具 | 说明 | 必填参数 |
|------|------|---------|
| `member_add` | 添加成员 | `team_id`, `agent_id` |
| `member_remove` | 移除成员 | `team_id`, `agent_id` |
| `member_update` | 更新成员（支持设为 lead） | `team_id`, `agent_id` |
| `member_list` | 列出团队成员 | `team_id` |
| `member_get` | 获取单个成员信息 | `team_id`, `agent_id` |

### Room / Message 工具

| 工具 | 说明 | 必填参数 |
|------|------|---------|
| `room_post_message` | 发送消息到主房间 | `sender`, `body` |
| `room_read_messages` | 读取房间消息记录 | — |
| `room_list` | 列出房间（v1 固定 main） | — |

### Inbox 工具

| 工具 | 说明 | 必填参数 |
|------|------|---------|
| `inbox_peek` | 查看未读消息（不修改状态） | `agent_id` |
| `inbox_read` | 标记消息为已读 | `agent_id`, `message_ids` |
| `inbox_ack` | 确认消息 | `agent_id`, `message_ids` |
| `inbox_count` | 统计收件箱状态 | `agent_id` |

### Thread 工具

| 工具 | 说明 | 必填参数 |
|------|------|---------|
| `thread_read` | 读取线程消息 | `agent_id`, `thread_id` |
| `thread_reply` | 在线程中回复 | `agent_id`, `thread_id`, `body` |

### JSON-RPC 错误码

| 代码 | 含义 | 触发条件 |
|------|------|---------|
| -32600 | Invalid Request | jsonrpc != "2.0" 或缺少 method |
| -32601 | Method/tool not found | 未知工具名 |
| -32000 | Server error | 参数校验失败或运行时异常 |

---

## 架构概览 | Architecture

```
AI CLI (Codex / Claude Code / Cursor / OpenCode)
  |
  | stdio JSON-RPC (MCP Protocol, Content-Length framing)
  |
MCP Server  (src/cli/commands/mcp-server.ts)
  — Content-Length 帧解析
  — --verbose 调试日志 → stderr
  |
TeamModeMcpRuntime  (src/infrastructure/mcp/team-mode-mcp-runtime.ts)
  — 18 个工具路由
  — JSON-RPC 错误映射
  |
Application Services
  — TeamService    (src/application/team-service.ts)
  — MessageService (src/application/message-service.ts)
  |
ORCH Engine (domain + infrastructure)
  — TeamStore / MessageStore / AgentStore
  — atomicWrite (temp + rename，防止文件损坏)
  |
.orchestry/  (YAML + JSONL + JSON 文件，无数据库)
  agents/    — agent 定义
  teams/     — 团队状态
  messages/  — 消息历史
```

**无状态请求分发**：每个 `handleRequest()` 调用通过 `LightContainer` 服务层独立完成，无 in-memory session。

---

## 接入指南 | Integration Guide

### Codex

在 Codex 的 MCP 配置中注册：

```json
{
  "mcpServers": {
    "team-mode": {
      "command": "node",
      "args": ["C:/orch-mcp/dist/cli.js", "mcp-server", "stdio"]
    }
  }
}
```

> **Windows 注意**：如果项目路径包含中文，创建 junction 绕过编码问题：
> ```cmd
> mklink /J C:\orch-mcp "E:\your\project\path"
> ```

### Claude Code

```json
{
  "mcpServers": {
    "team-mode": {
      "command": "node",
      "args": ["/path/to/dist/cli.js", "mcp-server", "stdio"]
    }
  }
}
```

### 调试

```bash
# 将 stderr 日志重定向到文件
node dist/cli.js mcp-server stdio --verbose 2>debug.log
```

---

## 开发指南 | Development Guide

### 环境要求

- Node.js >= 20
- TypeScript（已包含在 devDependencies）

### 核心文件

| 文件 | 说明 |
|------|------|
| `src/infrastructure/mcp/team-mode-mcp-runtime.ts` | 18 个 MCP 工具实现，核心 |
| `src/cli/commands/mcp-server.ts` | stdio 传输层，Content-Length 帧 |
| `src/application/team-service.ts` | 团队 CRUD 业务逻辑 |
| `src/application/message-service.ts` | 消息发送/路由/收件箱逻辑 |
| `src/domain/team.ts` | Team / TeamMember 类型定义 |
| `src/domain/message.ts` | Message / InboxItem 类型定义 |
| `src/infrastructure/storage/` | YAML/JSON 持久化，atomicWrite |
| `scripts/test_mcp_e2e.mjs` | 端到端集成测试，10 步覆盖全流程 |

### 常用命令

```bash
npm run build       # 构建 ESM + DTS
npm test            # 运行所有单元测试（vitest）
npm run typecheck   # TypeScript 严格类型检查
npm run coverage    # 测试覆盖率报告
node scripts/test_mcp_e2e.mjs  # MCP 端到端集成测试
```

### 添加新 MCP 工具

1. 在 `team-mode-mcp-runtime.ts` 的 `listTools()` 返回数组中添加工具定义（name / description / inputSchema）
2. 在 `_callToolImpl()` 的 switch 中添加对应 case
3. 在 `scripts/test_mcp_e2e.mjs` 中添加对应测试步骤
4. 在 `docs/api-contracts.md` 中更新工具表格

---

## 设计原则 | Design Principles

### 群聊为主界面

所有协作通过群聊消息流进行。user 和 lead 可见完整流；worker 按 `visibility` / `mentions` 字段过滤，只收到与自己相关的消息。

### @派工是唯一正式派单信号

只有包含至少一个有效 `@member` mention 的消息才是正式派单。没有 `@mention` 的消息是讨论/上下文，不得被当作派单处理。

### 技能决定行为，协议不绑定

系统只提供消息路由和状态存储。agent 的具体行为由其 `skills` 字段注入到 prompt，与 Team Mode 协议解耦。

### 不依赖单一 CLI

MCP 协议层对 CLI 工具无要求，任何支持 `tools/call` 的 MCP 客户端均可接入。

### 可恢复性优先

所有状态写入 `.orchestry/` 目录的文件。进程重启后可从文件恢复完整状态，无需重建 in-memory 状态。

---

## License

MIT — 详见 [LICENSE](./LICENSE)

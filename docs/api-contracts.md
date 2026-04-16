# API 规范 | API Contracts

## MCP 传输层

所有通信通过 **Content-Length framing over stdio**（MCP 标准 stdio 传输）：

```
Content-Length: <byte-length>\r\n\r\n<JSON-RPC body>
```

> 注意：裸 JSON 换行行不通。必须使用 Content-Length header。

### 响应 envelope

```json
{
  "content": [{ "type": "text", "text": "<JSON-serialized payload>" }],
  "structuredContent": "<payload>"
}
```

错误响应：

```json
{
  "isError": true,
  "content": [{ "type": "text", "text": "<error message>" }]
}
```

### JSON-RPC 错误码

| 代码 | 含义 | 触发条件 |
|------|------|---------|
| -32700 | Parse error | Content-Length 帧格式错误 |
| -32600 | Invalid Request | jsonrpc != "2.0" 或缺少 method |
| -32601 | Method/tool not found | 未知 method 或工具名 |
| -32000 | Server error | 参数校验失败（InvalidArgumentsError）或运行时异常 |

---

## 核心消息 Envelope

| 字段 | 类型 | 必填 | 说明 |
|------|------|------|------|
| id | string | yes | `msg_*` 前缀，唯一消息 ID |
| room_id | string | yes | v1 固定为 `main` |
| thread_id | string | no | `thread_*` 会话线程 ID |
| sender | string | yes | 发送者角色名（如 `team-lead`、`backend-dev`） |
| visibility | string[] | yes | 发送者声明的目标受众 |
| mentions | string[] | yes | @mention 目标，无 mention 时为空数组 |
| kind | string | yes | `user_input` / `dispatch` / `progress` / `completion` / `review` / `system` |
| body | string | yes | 消息正文 |
| created_at | string | yes | ISO-8601 UTC |
| effective_recipients | string[] | yes | 路由器计算的实际收件人（审计依据） |
| delivery_status | string | yes | `pending` / `partial` / `success` / `failed` |

---

## MemberProfile DTO

由 `member_get`、`member_list`、`member_add`、`member_remove`、`member_update` 返回。

| 字段 | 类型 | 说明 |
|------|------|------|
| id | string | `agt_*` 前缀，唯一成员 ID |
| name | string | 显示名称 |
| handle | string | @mention 句柄（如 `@backend-dev`） |
| role_label | string | 能力标签，显示于 CLI/MCP 输出 |
| kind | `'lead'` \| `'member'` | 成员类型 |
| status | `'idle'` \| `'running'` \| `'error'` \| `'disabled'` \| `'unknown'` | 当前状态 |
| joined_at | string | ISO-8601 UTC，加入时间 |

---

## 工具参数与返回值

### Team 工具

#### `team_create`
- **必填**：`name` (string), `lead_agent_id` (string)
- **可选**：`member_agent_ids` (string[]), `description` (string), `auto_claim` (boolean)
- **返回**：Team 对象 (id, name, status, members[], lead_agent_id, created_at, updated_at, config)
- **注意**：`lead_agent_id` 必须在 `.orchestry/agents/` 中存在

#### `team_get`
- **必填**：`team_id` (string)
- **返回**：Team 对象

#### `team_list`
- **无参数**
- **返回**：`Team[]`

#### `team_delete`
- **必填**：`team_id` (string)
- **返回**：`{ ok: true, team_id: string }`

### Member 工具

#### `member_add`
- **必填**：`team_id` (string), `agent_id` (string)
- **返回**：更新后的 Team 对象

#### `member_remove`
- **必填**：`team_id` (string), `agent_id` (string)
- **返回**：更新后的 Team 对象

#### `member_update`
- **必填**：`team_id` (string), `agent_id` (string)
- **可选**：`set_lead` (boolean)
- **返回**：更新后的 Team 对象

#### `member_list`
- **必填**：`team_id` (string)
- **返回**：`MemberProfile[]`（直接数组）

#### `member_get`
- **必填**：`team_id` (string), `agent_id` (string)
- **返回**：`MemberProfile`

### Room / Message 工具

#### `room_post_message`
- **必填**：`sender` (string), `body` (string)
- **可选**：`team_id`, `mentions` (string[]), `visibility` (string[]), `kind`, `subject`, `thread_id`, `reply_to`, `ttl_ms`
- **返回**：`Message[]`（持久化 envelope 数组）

#### `room_read_messages`
- **无必填参数**
- **可选**：`room_id`, `thread_id`, `recipient`, `offset`, `limit`
- **返回**：`Message[]`

#### `room_list`
- **无参数**
- **返回**：`[{ id: "main", kind: "system", status: "active" }]`

### Inbox 工具

#### `inbox_peek`
- **必填**：`agent_id` (string)
- **可选**：`thread_id`, `offset`, `limit`
- **返回**：`InboxItem[]`（非破坏性读取）

#### `inbox_read`
- **必填**：`agent_id` (string), `message_ids` (string[])
- **返回**：`{ changed: number }`

#### `inbox_ack`
- **必填**：`agent_id` (string), `message_ids` (string[])
- **返回**：`{ changed: number }`

#### `inbox_count`
- **必填**：`agent_id` (string)
- **可选**：`thread_id`
- **返回**：`{ unread: number, read: number, acked: number, total: number }`

### Thread 工具

#### `thread_read`
- **必填**：`agent_id` (string), `thread_id` (string)
- **可选**：`offset`, `limit`
- **返回**：`InboxItem[]`

#### `thread_reply`
- **必填**：`agent_id` (string), `thread_id` (string), `body` (string)
- **可选**：`team_id`, `mentions`, `visibility`, `kind`, `subject`, `reply_to`, `ttl_ms`
- **返回**：`Message[]`

---

## 派工规则（Formal Dispatch Rule）

只有包含至少一个有效 `@member` mention 的消息才是正式派单信号。

```json
{ "body": "@backend-dev 请实现 inbox ack", "mentions": ["backend-dev"], "kind": "dispatch" }
```

无 mention 的消息是讨论/上下文，不得被当作正式派单。

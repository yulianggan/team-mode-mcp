# 开发指南 | Development Guide

## 环境搭建

```bash
# Node.js >= 20 required
node --version

# 安装依赖
npm install

# 构建
npm run build

# 验证：运行端到端测试
node scripts/test_mcp_e2e.mjs
```

---

## 代码结构

```
src/
  bin/
    cli.ts                    # CLI 入口，命令路由（lazy import）
  cli/
    commands/
      mcp-server.ts           # stdio 传输层，帧解析，--verbose 日志
      mcp.ts                  # orch mcp 命令组（团队管理 CLI）
      team.ts                 # orch team 命令
      msg.ts                  # orch msg 命令
      ...
  domain/
    team.ts                   # Team / TeamMember 类型
    message.ts                # Message / InboxItem 类型
    errors.ts                 # OrchestryError, InvalidArgumentsError
    transitions.ts            # 任务状态机
  application/
    team-service.ts           # 团队 CRUD
    message-service.ts        # 消息发送/路由/收件箱
    orchestrator.ts           # 任务调度主循环（非 MCP 核心）
  infrastructure/
    mcp/
      team-mode-mcp-runtime.ts  # 18 个 MCP 工具，核心
    storage/
      fs-utils.ts             # atomicWrite, readJsonlTail
      team-store.ts           # 团队持久化
      message-store.ts        # 消息持久化
      agent-store.ts          # agent 持久化
      ...
  container.ts                # DI 容器（LightContainer / Container）
  index.ts                    # npm 包导出

test/
  unit/
    infrastructure/mcp/       # MCP runtime 单元测试
    application/              # service 单元测试
    domain/                   # 领域逻辑测试
    ...

scripts/
  test_mcp_e2e.mjs            # MCP 端到端集成测试（10 步）
  golden_rules.py             # 代码规范检查
  run_ci.py                   # CI 流水线

skills/
  library/                    # 26 个内置技能（Markdown）
```

---

## 常用命令

```bash
npm run build         # 构建 ESM + DTS（tsup）
npm test              # 运行所有单元测试（vitest）
npm run typecheck     # TypeScript 严格类型检查（0 errors 为目标）
npm run coverage      # 测试覆盖率报告
npm run test:mcp      # MCP 端到端集成测试（等价于 node scripts/test_mcp_e2e.mjs）
```

---

## 添加新 MCP 工具

以添加 `room_clear`（清空房间消息）为例：

### 1. 在 `listTools()` 中声明工具

`src/infrastructure/mcp/team-mode-mcp-runtime.ts`：

```typescript
{
  name: 'room_clear',
  description: 'Clear all messages in a room',
  inputSchema: {
    type: 'object',
    properties: {
      room_id: { type: 'string' },
    },
    required: ['room_id'],
    additionalProperties: false,
  },
},
```

### 2. 在 `_callToolImpl()` 中实现

```typescript
case 'room_clear': {
  const roomId = asString(args['room_id'], 'room_id');
  await this.container.messageService.clearRoom(roomId);
  return mcpSuccess({ ok: true, room_id: roomId });
}
```

### 3. 在 MessageService 中实现业务逻辑

`src/application/message-service.ts` 添加 `clearRoom()` 方法。

### 4. 添加端到端测试

`scripts/test_mcp_e2e.mjs` 中添加一个 step：

```javascript
const sN = { num: N, name: 'room_clear' };
await runStep(sN, async () => {
  const res = await session.toolCall('room_clear', { room_id: 'main' });
  const { ok, parsed } = parseToolResult(res);
  if (!ok || parsed?.ok !== true) {
    fail(sN, '{ ok: true }', parsed ?? res);
  } else {
    pass(sN);
  }
});
```

### 5. 更新文档

`docs/api-contracts.md` 中的工具表格。

---

## 运行 MCP server 并手动测试

```bash
npm run build

# 方式 1：直接启动，用 Node.js 脚本发送请求
node scripts/test_mcp_e2e.mjs

# 方式 2：手动发送 initialize 请求
node -e "
const { spawn } = require('child_process');
const body = JSON.stringify({ jsonrpc:'2.0', id:1, method:'initialize', params:{ protocolVersion:'2024-11-05', capabilities:{}, clientInfo:{ name:'test', version:'0.1' } } });
const bodyBuf = Buffer.from(body);
const msg = Buffer.concat([Buffer.from('Content-Length: ' + bodyBuf.length + '\r\n\r\n'), bodyBuf]);
const p = spawn('node', ['dist/cli.js', 'mcp-server', 'stdio', '--verbose'], { stdio:['pipe','pipe','inherit'] });
p.stdout.on('data', d => console.log(d.toString()));
p.stdin.write(msg);
setTimeout(() => p.kill(), 2000);
"
```

---

## 测试结构

测试文件镜像 `src/` 目录结构，放在 `test/unit/` 下。

Mock 工厂在 `test/unit/application/helpers.ts`：

```typescript
makeTask()   // 创建测试用 Task
makeAgent()  // 创建测试用 Agent
makeRun()    // 创建测试用 Run
buildDeps()  // 构建 orchestrator 测试依赖
```

运行单个测试文件：

```bash
npm test -- test/unit/infrastructure/mcp/team-mode-mcp-runtime.test.ts
```

按名称过滤：

```bash
npm test -- --grep "tools/list"
```

---

## Windows 开发注意事项

1. **中文路径**：如果项目放在包含中文的路径下，某些 CLI 工具（如 Codex）可能无法正确解析路径。创建 junction 绕过：
   ```cmd
   mklink /J C:\team-mode-mcp "E:\your\中文路径\team-mode-mcp"
   ```

2. **文件编码**：所有文件 I/O 明确指定 `encoding: 'utf-8'`。

3. **路径分隔符**：代码中使用 `path.join()` / `pathlib.Path`，不手动拼接路径字符串。

4. **JSON 序列化**：包含中文内容时使用 `JSON.stringify(data)` 或 Python 的 `json.dumps(data, ensure_ascii=False)`。

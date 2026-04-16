/**
 * MCP end-to-end integration test script.
 * Usage: npm run build && node scripts/test_mcp_e2e.mjs
 */
import { spawn } from 'child_process';
import { fileURLToPath } from 'url';
import { dirname, join } from 'path';
import { writeFileSync, unlinkSync, existsSync, mkdirSync } from 'fs';

const __dirname = dirname(fileURLToPath(import.meta.url));
const CLI = join(__dirname, '..', 'dist', 'cli.js');
const STEP_TIMEOUT_MS = 5000;

// ── Content-Length framing ────────────────────────────────────────────────────

function encode(obj) {
  const body = Buffer.from(JSON.stringify(obj), 'utf8');
  return Buffer.concat([
    Buffer.from(`Content-Length: ${body.length}\r\n\r\n`, 'utf8'),
    body,
  ]);
}

const CRLF_CRLF = Buffer.from('\r\n\r\n', 'utf8');

function tryExtract(buffer) {
  const sep = buffer.indexOf(CRLF_CRLF);
  if (sep === -1) return { message: null, rest: buffer };

  const headerText = buffer.subarray(0, sep).toString('utf8');
  const clLine = headerText.split('\r\n').find((l) => l.toLowerCase().startsWith('content-length:'));
  if (!clLine) return { message: null, rest: buffer.subarray(sep + 4) };

  const contentLength = parseInt(clLine.slice('content-length:'.length).trim(), 10);
  if (!Number.isFinite(contentLength) || contentLength < 0) return { message: null, rest: buffer.subarray(sep + 4) };

  const bodyStart = sep + 4;
  if (buffer.length < bodyStart + contentLength) return { message: null, rest: buffer };

  const body = buffer.subarray(bodyStart, bodyStart + contentLength);
  const rest = buffer.subarray(bodyStart + contentLength);
  try {
    return { message: JSON.parse(body.toString('utf8')), rest };
  } catch {
    return { message: null, rest };
  }
}

// ── MCP client session ────────────────────────────────────────────────────────

function createSession() {
  const child = spawn('node', [CLI, 'mcp-server', 'stdio', '--verbose'], {
    stdio: ['pipe', 'pipe', 'pipe'],
  });

  let recvBuf = Buffer.alloc(0);
  const pending = new Map(); // id -> { resolve, reject, timer }

  child.stdout.on('data', (chunk) => {
    recvBuf = Buffer.concat([recvBuf, chunk]);
    while (true) {
      const { message, rest } = tryExtract(recvBuf);
      recvBuf = rest;
      if (!message) break;
      const id = message.id;
      const entry = pending.get(id);
      if (entry) {
        clearTimeout(entry.timer);
        pending.delete(id);
        entry.resolve(message);
      }
    }
  });

  child.stderr.on('data', (chunk) => {
    process.stderr.write(chunk);
  });

  let nextId = 1;

  function request(method, params = {}) {
    const id = nextId++;
    const msg = { jsonrpc: '2.0', id, method, params };
    child.stdin.write(encode(msg));
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        pending.delete(id);
        reject(new Error(`Timeout waiting for response to ${method} (id=${id})`));
      }, STEP_TIMEOUT_MS);
      pending.set(id, { resolve, reject, timer });
    });
  }

  function toolCall(name, args) {
    return request('tools/call', { name, arguments: args });
  }

  function kill() {
    child.stdin.end();
    child.kill();
  }

  return { request, toolCall, kill };
}

// ── Result helpers ────────────────────────────────────────────────────────────

function parseToolResult(res) {
  if (res.error) return { ok: false, raw: res, parsed: null };
  const text = res.result?.content?.[0]?.text;
  if (!text) return { ok: false, raw: res, parsed: null };
  try {
    return { ok: true, raw: res, parsed: JSON.parse(text) };
  } catch {
    return { ok: false, raw: res, parsed: null };
  }
}

// ── Test runner ───────────────────────────────────────────────────────────────

const results = [];

function pass(step, detail = '') {
  const label = `[E2E] Step ${step.num}: ${step.name.padEnd(22)}`;
  console.log(`${label} [PASS]${detail ? ' ' + detail : ''}`);
  results.push(true);
}

function fail(step, expected, actual) {
  const label = `[E2E] Step ${step.num}: ${step.name.padEnd(22)}`;
  console.log(`${label} [FAIL]`);
  console.log(`  Expected: ${expected}`);
  console.log(`  Actual:   ${JSON.stringify(actual).slice(0, 300)}`);
  results.push(false);
}

async function runStep(step, fn) {
  try {
    await fn();
  } catch (err) {
    fail(step, 'no error', err.message);
  }
}

// ── Main ──────────────────────────────────────────────────────────────────────

console.log('[E2E] Starting MCP integration test...\n');

// ── Setup: create temporary lead agent in .orchestry/agents/ ─────────────────
const LEAD_AGENT_ID = 'agt_e2e_lead';
const WORKER_AGENT_ID = 'agt_e2e_worker';
const orchryAgentsDir = join(__dirname, '..', '.orchestry', 'agents');
const leadAgentFile = join(orchryAgentsDir, `${LEAD_AGENT_ID}.yml`);
const workerAgentFile = join(orchryAgentsDir, `${WORKER_AGENT_ID}.yml`);

function writeAgentYaml(filePath, id, name) {
  const yaml = [
    `id: ${id}`,
    `name: ${name}`,
    'adapter: shell',
    'role: E2E test agent',
    'config:',
    '  model: ""',
    '  approval_policy: auto',
    '  max_turns: 1',
    '  timeout_ms: 60000',
    '  stall_timeout_ms: 60000',
    '  skills: []',
    'status: idle',
    'stats:',
    '  tasks_completed: 0',
    '  tasks_failed: 0',
    '  total_runs: 0',
    '  total_runtime_ms: 0',
  ].join('\n');
  writeFileSync(filePath, yaml, 'utf8');
}

if (!existsSync(orchryAgentsDir)) mkdirSync(orchryAgentsDir, { recursive: true });
writeAgentYaml(leadAgentFile, LEAD_AGENT_ID, 'E2E Lead');
writeAgentYaml(workerAgentFile, WORKER_AGENT_ID, 'E2E Worker');

function cleanup() {
  if (existsSync(leadAgentFile)) unlinkSync(leadAgentFile);
  if (existsSync(workerAgentFile)) unlinkSync(workerAgentFile);
}

const session = createSession();
let teamId = null;
let msgId = null;

// Step 1: initialize
const s1 = { num: 1, name: 'initialize' };
await runStep(s1, async () => {
  const res = await session.request('initialize', {
    protocolVersion: '2024-11-05',
    capabilities: {},
    clientInfo: { name: 'e2e-test', version: '0.1' },
  });
  const r = res.result;
  if (!r?.protocolVersion || !r?.serverInfo?.name || !r?.capabilities?.tools) {
    fail(s1, 'protocolVersion + serverInfo.name + capabilities.tools', r);
  } else {
    pass(s1, `protocolVersion=${r.protocolVersion}`);
  }
});

// Step 2: tools/list
const s2 = { num: 2, name: 'tools/list' };
await runStep(s2, async () => {
  const res = await session.request('tools/list', {});
  const tools = res.result?.tools;
  if (!Array.isArray(tools) || tools.length !== 18) {
    fail(s2, '18 tools', tools?.length ?? res);
  } else {
    pass(s2, `${tools.length} tools`);
  }
});

// Step 3: team_create
const s3 = { num: 3, name: 'team_create' };
await runStep(s3, async () => {
  const res = await session.toolCall('team_create', {
    name: 'e2e-test-team',
    lead_agent_id: LEAD_AGENT_ID,
  });
  const { ok, parsed } = parseToolResult(res);
  if (!ok || !parsed?.id) {
    fail(s3, 'team with id', res);
  } else {
    teamId = parsed.id;
    pass(s3, `team_id=${teamId}`);
  }
});

// Step 4: member_add
const s4 = { num: 4, name: 'member_add' };
await runStep(s4, async () => {
  if (!teamId) { fail(s4, 'teamId from step 3', 'null'); return; }
  const res = await session.toolCall('member_add', {
    team_id: teamId,
    agent_id: WORKER_AGENT_ID,
  });
  const { ok, parsed } = parseToolResult(res);
  if (!ok || !parsed?.id) {
    fail(s4, 'updated team', res);
  } else {
    pass(s4);
  }
});

// Step 5: member_list
const s5 = { num: 5, name: 'member_list' };
await runStep(s5, async () => {
  if (!teamId) { fail(s5, 'teamId from step 3', 'null'); return; }
  const res = await session.toolCall('member_list', { team_id: teamId });
  const { ok, parsed } = parseToolResult(res);
  // parsed is a direct array
  if (!ok || !Array.isArray(parsed)) {
    fail(s5, 'array of members', res);
  } else {
    const hasWorker = parsed.some((m) => m.id === WORKER_AGENT_ID);
    if (!hasWorker) {
      fail(s5, 'member agt_test1 in list', parsed.map((m) => m.id));
    } else {
      pass(s5, `${parsed.length} member(s)`);
    }
  }
});

// Step 6: room_post_message
const s6 = { num: 6, name: 'room_post_message' };
await runStep(s6, async () => {
  if (!teamId) { fail(s6, 'teamId from step 3', 'null'); return; }
  const res = await session.toolCall('room_post_message', {
    sender: LEAD_AGENT_ID,
    body: 'Hello team',
    team_id: teamId,
    mentions: [WORKER_AGENT_ID],
  });
  const { ok, parsed } = parseToolResult(res);
  // returns Message[]
  const msg = Array.isArray(parsed) ? parsed[0] : null;
  if (!ok || !msg?.id) {
    fail(s6, 'Message[] with id', res);
  } else {
    msgId = msg.id;
    pass(s6, `msg_id=${msgId}`);
  }
});

// Step 7: inbox_peek
const s7 = { num: 7, name: 'inbox_peek' };
await runStep(s7, async () => {
  const res = await session.toolCall('inbox_peek', { agent_id: WORKER_AGENT_ID });
  const { ok, parsed } = parseToolResult(res);
  if (!ok || !Array.isArray(parsed)) {
    fail(s7, 'array of inbox items', res);
  } else if (parsed.length === 0) {
    fail(s7, '>= 1 message in inbox', '0 messages');
  } else {
    pass(s7, `${parsed.length} message(s)`);
  }
});

// Step 8: room_read_messages
const s8 = { num: 8, name: 'room_read_messages' };
await runStep(s8, async () => {
  const res = await session.toolCall('room_read_messages', { room_id: 'main' });
  const { ok, parsed } = parseToolResult(res);
  if (!ok || !Array.isArray(parsed)) {
    fail(s8, 'Message[] array', res);
  } else {
    const hasMsg = parsed.some((m) => m.body === 'Hello team');
    if (!hasMsg) {
      fail(s8, 'message with body "Hello team"', parsed.map((m) => m.body));
    } else {
      pass(s8, `${parsed.length} message(s)`);
    }
  }
});

// Step 9: thread_reply
const s9 = { num: 9, name: 'thread_reply' };
await runStep(s9, async () => {
  if (!msgId) { fail(s9, 'msgId from step 6', 'null'); return; }
  const res = await session.toolCall('thread_reply', {
    agent_id: WORKER_AGENT_ID,
    thread_id: msgId,
    body: 'Got it',
  });
  const { ok, parsed } = parseToolResult(res);
  const reply = Array.isArray(parsed) ? parsed[0] : null;
  if (!ok || !reply?.id) {
    fail(s9, 'Message[] with id', res);
  } else {
    pass(s9);
  }
});

// Step 10: team_delete
const s10 = { num: 10, name: 'team_delete' };
await runStep(s10, async () => {
  if (!teamId) { fail(s10, 'teamId from step 3', 'null'); return; }
  const res = await session.toolCall('team_delete', { team_id: teamId });
  const { ok, parsed } = parseToolResult(res);
  if (!ok || parsed?.ok !== true) {
    fail(s10, '{ ok: true }', parsed ?? res);
  } else {
    pass(s10);
  }
});

// ── Summary ───────────────────────────────────────────────────────────────────

session.kill();
cleanup();

const passed = results.filter(Boolean).length;
const total = results.length;
console.log('\n[E2E] ================================');
console.log(`[E2E] Result: ${passed}/${total} PASS`);

process.exit(passed === total ? 0 : 1);

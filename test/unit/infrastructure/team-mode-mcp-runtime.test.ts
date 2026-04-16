import { beforeEach, describe, expect, it, vi } from 'vitest';
import { TeamModeMcpRuntime } from '../../../src/infrastructure/mcp/team-mode-mcp-runtime.js';
import type { LightContainer } from '../../../src/container.js';

function makeContainer(): LightContainer {
  return {
    context: { json: true, quiet: false, noColor: false, ascii: false, projectRoot: '/tmp' },
    teamService: {
      create: vi.fn(async (input) => ({ id: 'team_1', ...input, members: [], status: 'active' })),
      get: vi.fn(async () => ({
        id: 'team_1',
        name: 'team',
        status: 'active',
        members: [{ id: 'agt_1', name: 'agt_1', handle: '@agt_1', role_label: 'member', kind: 'member', status: 'idle', joined_at: '2025-01-01T00:00:00Z' }],
        task_pool: [],
        lead_agent_id: 'agt_lead',
        created_at: '2025-01-01T00:00:00Z',
        updated_at: '2025-01-01T00:00:00Z',
        config: { auto_claim: true },
      })),
      list: vi.fn(async () => []),
      disband: vi.fn(async () => {}),
      join: vi.fn(async () => ({ id: 'team_1' })),
      leave: vi.fn(async () => ({ id: 'team_1' })),
      setLead: vi.fn(async () => ({ id: 'team_1', lead_agent_id: 'agt_1' })),
    },
    messageService: {
      send: vi.fn(async () => [{ id: 'msg_1' }]),
      listAll: vi.fn(async () => []),
      peekInbox: vi.fn(async () => []),
      readInbox: vi.fn(async () => 1),
      ackInbox: vi.fn(async () => 1),
      countInbox: vi.fn(async () => ({ unread: 1, read: 0, acked: 0, total: 1 })),
    },
  } as unknown as LightContainer;
}

describe('TeamModeMcpRuntime', () => {
  let runtime: TeamModeMcpRuntime;
  let container: LightContainer;

  beforeEach(() => {
    container = makeContainer();
    runtime = new TeamModeMcpRuntime(container);
  });

  it('exposes minimal tool surface in tools/list', async () => {
    const response = await runtime.handleRequest({
      jsonrpc: '2.0',
      id: 1,
      method: 'tools/list',
      params: {},
    });

    expect(response?.jsonrpc).toBe('2.0');
    const tools = (response?.result as { tools: Array<{ name: string }> }).tools;
    const names = tools.map((x) => x.name);
    expect(names).toContain('team_create');
    expect(names).toContain('member_update');
    expect(names).toContain('room_post_message');
    expect(names).toContain('inbox_ack');
    expect(names).toContain('thread_reply');
    expect(names).not.toContain('workflow_step_next');
    expect(names).not.toContain('plan_approve');
    expect(names).not.toContain('task_assign');
    expect(names).not.toContain('task_claim');
    expect(names).not.toContain('role_generate');
  });

  it('handles tools/call for room_post_message', async () => {
    const response = await runtime.handleRequest({
      jsonrpc: '2.0',
      id: 2,
      method: 'tools/call',
      params: {
        name: 'room_post_message',
        arguments: {
          sender: 'agt_1',
          body: 'hello @agt_2',
          kind: 'dispatch',
          team_id: 'team_1',
        },
      },
    });

    expect(response?.error).toBeUndefined();
    expect(container.messageService.send).toHaveBeenCalled();
  });

  it('supports initialize and returns tools capability', async () => {
    const response = await runtime.handleRequest({
      jsonrpc: '2.0',
      id: 'init',
      method: 'initialize',
      params: {},
    });

    expect(response?.jsonrpc).toBe('2.0');
    expect((response?.result as any).capabilities.tools).toBeDefined();
  });

  it('returns method-not-found for unsupported JSON-RPC methods', async () => {
    const response = await runtime.handleRequest({
      jsonrpc: '2.0',
      id: 3,
      method: 'resources/subscribe',
      params: {},
    });

    expect(response?.error).toBeDefined();
    expect((response?.error as any).code).toBe(-32601);
  });

  it('uses set_lead flag instead of fixed role in member_update', async () => {
    const response = await runtime.handleRequest({
      jsonrpc: '2.0',
      id: 4,
      method: 'tools/call',
      params: {
        name: 'member_update',
        arguments: {
          team_id: 'team_1',
          agent_id: 'agt_1',
          set_lead: true,
        },
      },
    });

    expect(response?.error).toBeUndefined();
    expect(container.teamService.setLead).toHaveBeenCalledWith('team_1', 'agt_1');
  });
});

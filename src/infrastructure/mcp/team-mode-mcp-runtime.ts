import type { LightContainer } from '../../container.js';
import { InvalidArgumentsError } from '../../domain/errors.js';
import type { McpLogger } from '../../cli/commands/mcp-server.js';
import type { MessageKind } from '../../domain/message.js';
import { PACKAGE_VERSION } from '../../version.js';

interface JsonRpcRequest {
  jsonrpc?: string;
  id?: string | number | null;
  method?: string;
  params?: Record<string, unknown>;
}

interface McpTool {
  name: string;
  description: string;
  inputSchema: {
    type: 'object';
    properties: Record<string, unknown>;
    required?: string[];
    additionalProperties?: boolean;
  };
}

function asString(value: unknown, field: string): string {
  if (typeof value !== 'string' || value.trim().length === 0) {
    throw new InvalidArgumentsError(`${field} must be a non-empty string`);
  }
  return value.trim();
}

function asOptionalString(value: unknown): string | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

function asStringArray(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value
    .filter((item): item is string => typeof item === 'string')
    .map((item) => item.trim())
    .filter((item) => item.length > 0);
}

function asOptionalInt(value: unknown): number | undefined {
  if (typeof value === 'number' && Number.isInteger(value)) return value;
  if (typeof value === 'string') {
    const parsed = parseInt(value, 10);
    return Number.isNaN(parsed) ? undefined : parsed;
  }
  return undefined;
}

function asOptionalBoolean(value: unknown): boolean | undefined {
  if (typeof value === 'boolean') return value;
  return undefined;
}

function asOptionalKind(value: unknown): MessageKind | undefined {
  if (typeof value !== 'string') return undefined;
  const kind = value.trim();
  if (kind === 'user_input' || kind === 'dispatch' || kind === 'progress' || kind === 'completion' || kind === 'review' || kind === 'system') {
    return kind;
  }
  return undefined;
}

class UnknownToolError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'UnknownToolError';
  }
}

function mcpSuccess(data: unknown): Record<string, unknown> {
  // MCP spec: `structuredContent` MUST be a JSON object (record), not an array
  // or primitive. Wrap arrays in `{ items: [...] }` so list-returning tools
  // (member_list, room_read_messages, inbox_peek, etc.) pass spec validation
  // in strict clients like Claude Code. The text payload still carries the
  // original shape for clients that parse `content[0].text`.
  const structured = Array.isArray(data)
    ? { items: data }
    : (data && typeof data === 'object'
      ? (data as Record<string, unknown>)
      : { value: data });
  return {
    content: [{ type: 'text', text: JSON.stringify(data) }],
    structuredContent: structured,
  };
}

function mcpError(message: string): Record<string, unknown> {
  return {
    isError: true,
    content: [{ type: 'text', text: message }],
  };
}

const noop: McpLogger = () => { /* no-op default */ };

export class TeamModeMcpRuntime {
  private readonly log: McpLogger;

  constructor(private readonly container: LightContainer, log?: McpLogger) {
    this.log = log ?? noop;
  }

  listTools(): McpTool[] {
    return [
      {
        name: 'team_create',
        description: 'Create a team',
        inputSchema: {
          type: 'object',
          properties: {
            name: { type: 'string' },
            lead_agent_id: { type: 'string' },
            member_agent_ids: { type: 'array', items: { type: 'string' } },
            description: { type: 'string' },
            auto_claim: { type: 'boolean' },
          },
          required: ['name', 'lead_agent_id'],
          additionalProperties: false,
        },
      },
      {
        name: 'team_get',
        description: 'Get team by id',
        inputSchema: {
          type: 'object',
          properties: { team_id: { type: 'string' } },
          required: ['team_id'],
          additionalProperties: false,
        },
      },
      {
        name: 'team_list',
        description: 'List teams',
        inputSchema: { type: 'object', properties: {}, additionalProperties: false },
      },
      {
        name: 'team_delete',
        description: 'Disband a team',
        inputSchema: {
          type: 'object',
          properties: { team_id: { type: 'string' } },
          required: ['team_id'],
          additionalProperties: false,
        },
      },
      {
        name: 'member_add',
        description: 'Add member into team',
        inputSchema: {
          type: 'object',
          properties: {
            team_id: { type: 'string' },
            agent_id: { type: 'string' },
          },
          required: ['team_id', 'agent_id'],
          additionalProperties: false,
        },
      },
      {
        name: 'member_remove',
        description: 'Remove member from team',
        inputSchema: {
          type: 'object',
          properties: {
            team_id: { type: 'string' },
            agent_id: { type: 'string' },
          },
          required: ['team_id', 'agent_id'],
          additionalProperties: false,
        },
      },
      {
        name: 'member_update',
        description: 'Update member capability assignment (v1 supports lead assignment via set_lead=true)',
        inputSchema: {
          type: 'object',
          properties: {
            team_id: { type: 'string' },
            agent_id: { type: 'string' },
            set_lead: { type: 'boolean' },
          },
          required: ['team_id', 'agent_id'],
          additionalProperties: false,
        },
      },
      {
        name: 'member_list',
        description: 'List team members',
        inputSchema: {
          type: 'object',
          properties: { team_id: { type: 'string' } },
          required: ['team_id'],
          additionalProperties: false,
        },
      },
      {
        name: 'member_get',
        description: 'Get one member from team',
        inputSchema: {
          type: 'object',
          properties: { team_id: { type: 'string' }, agent_id: { type: 'string' } },
          required: ['team_id', 'agent_id'],
          additionalProperties: false,
        },
      },
      {
        name: 'room_post_message',
        description: 'Post one message into main room',
        inputSchema: {
          type: 'object',
          properties: {
            sender: { type: 'string' },
            body: { type: 'string' },
            kind: { type: 'string' },
            subject: { type: 'string' },
            thread_id: { type: 'string' },
            reply_to: { type: 'string' },
            team_id: { type: 'string' },
            mentions: { type: 'array', items: { type: 'string' } },
            visibility: { type: 'array', items: { type: 'string' } },
            ttl_ms: { type: 'integer' },
          },
          required: ['sender', 'body'],
          additionalProperties: false,
        },
      },
      {
        name: 'room_read_messages',
        description: 'Read room messages from transcript projection',
        inputSchema: {
          type: 'object',
          properties: {
            room_id: { type: 'string' },
            thread_id: { type: 'string' },
            recipient: { type: 'string' },
            offset: { type: 'integer' },
            limit: { type: 'integer' },
          },
          additionalProperties: false,
        },
      },
      {
        name: 'room_list',
        description: 'List rooms (v1 fixed room model)',
        inputSchema: { type: 'object', properties: {}, additionalProperties: false },
      },
      {
        name: 'inbox_peek',
        description: 'Peek inbox projection',
        inputSchema: {
          type: 'object',
          properties: {
            agent_id: { type: 'string' },
            thread_id: { type: 'string' },
            offset: { type: 'integer' },
            limit: { type: 'integer' },
          },
          required: ['agent_id'],
          additionalProperties: false,
        },
      },
      {
        name: 'inbox_read',
        description: 'Mark inbox items as read',
        inputSchema: {
          type: 'object',
          properties: {
            agent_id: { type: 'string' },
            message_ids: { type: 'array', items: { type: 'string' } },
          },
          required: ['agent_id', 'message_ids'],
          additionalProperties: false,
        },
      },
      {
        name: 'inbox_ack',
        description: 'Acknowledge inbox items',
        inputSchema: {
          type: 'object',
          properties: {
            agent_id: { type: 'string' },
            message_ids: { type: 'array', items: { type: 'string' } },
          },
          required: ['agent_id', 'message_ids'],
          additionalProperties: false,
        },
      },
      {
        name: 'inbox_count',
        description: 'Count inbox statuses',
        inputSchema: {
          type: 'object',
          properties: {
            agent_id: { type: 'string' },
            thread_id: { type: 'string' },
          },
          required: ['agent_id'],
          additionalProperties: false,
        },
      },
      {
        name: 'thread_read',
        description: 'Read a thread via inbox projection',
        inputSchema: {
          type: 'object',
          properties: {
            agent_id: { type: 'string' },
            thread_id: { type: 'string' },
            offset: { type: 'integer' },
            limit: { type: 'integer' },
          },
          required: ['agent_id', 'thread_id'],
          additionalProperties: false,
        },
      },
      {
        name: 'thread_reply',
        description: 'Reply in a thread',
        inputSchema: {
          type: 'object',
          properties: {
            agent_id: { type: 'string' },
            thread_id: { type: 'string' },
            body: { type: 'string' },
            kind: { type: 'string' },
            subject: { type: 'string' },
            reply_to: { type: 'string' },
            team_id: { type: 'string' },
            mentions: { type: 'array', items: { type: 'string' } },
            visibility: { type: 'array', items: { type: 'string' } },
            ttl_ms: { type: 'integer' },
          },
          required: ['agent_id', 'thread_id', 'body'],
          additionalProperties: false,
        },
      },
    ];
  }

  async callTool(name: string, args: Record<string, unknown> = {}): Promise<Record<string, unknown>> {
    const argsSummary = JSON.stringify(args).slice(0, 100);
    this.log('INFO', `tool=${name} args=${argsSummary}`);
    try {
      const result = await this._callToolImpl(name, args);
      this.log('INFO', `tool=${name} ok`);
      return result;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      this.log('ERROR', `tool=${name} error=${message}`);
      throw error;
    }
  }

  private async _callToolImpl(name: string, args: Record<string, unknown>): Promise<Record<string, unknown>> {
    switch (name) {
      case 'team_create': {
        const team = await this.container.teamService.create({
          name: asString(args['name'], 'name'),
          lead_agent_id: asString(args['lead_agent_id'], 'lead_agent_id'),
          member_agent_ids: asStringArray(args['member_agent_ids']),
          description: asOptionalString(args['description']),
          config: { auto_claim: asOptionalBoolean(args['auto_claim']) ?? true },
        });
        return mcpSuccess(team);
      }
      case 'team_get': {
        const team = await this.container.teamService.get(asString(args['team_id'], 'team_id'));
        return mcpSuccess(team);
      }
      case 'team_list': {
        const teams = await this.container.teamService.list();
        return mcpSuccess(teams);
      }
      case 'team_delete': {
        const teamId = asString(args['team_id'], 'team_id');
        await this.container.teamService.disband(teamId);
        return mcpSuccess({ ok: true, team_id: teamId });
      }
      case 'member_add': {
        const team = await this.container.teamService.join(
          asString(args['team_id'], 'team_id'),
          asString(args['agent_id'], 'agent_id'),
        );
        return mcpSuccess(team);
      }
      case 'member_remove': {
        const team = await this.container.teamService.leave(
          asString(args['team_id'], 'team_id'),
          asString(args['agent_id'], 'agent_id'),
        );
        return mcpSuccess(team);
      }
      case 'member_update': {
        const teamId = asString(args['team_id'], 'team_id');
        const agentId = asString(args['agent_id'], 'agent_id');
        const setLead = asOptionalBoolean(args['set_lead']);

        if (setLead) {
          const team = await this.container.teamService.setLead(teamId, agentId);
          return mcpSuccess(team);
        }

        const team = await this.container.teamService.get(teamId);
        const member = team.members.find((m) => m.id === agentId);
        if (!member) throw new InvalidArgumentsError(`Member not found in team: ${agentId}`);
        return mcpSuccess(member);
      }
      case 'member_list': {
        const team = await this.container.teamService.get(asString(args['team_id'], 'team_id'));
        return mcpSuccess(team.members);
      }
      case 'member_get': {
        const teamId = asString(args['team_id'], 'team_id');
        const agentId = asString(args['agent_id'], 'agent_id');
        const team = await this.container.teamService.get(teamId);
        const member = team.members.find((m) => m.id === agentId);
        if (!member) throw new InvalidArgumentsError(`Member not found in team: ${agentId}`);
        return mcpSuccess(member);
      }
      case 'room_post_message': {
        const messages = await this.container.messageService.send({
          sender: asString(args['sender'], 'sender'),
          room_id: 'main',
          body: asString(args['body'], 'body'),
          kind: asOptionalKind(args['kind']),
          subject: asOptionalString(args['subject']),
          thread_id: asOptionalString(args['thread_id']),
          reply_to: asOptionalString(args['reply_to']),
          team_id: asOptionalString(args['team_id']),
          mentions: asStringArray(args['mentions']),
          visibility: asStringArray(args['visibility']),
          ttl_ms: asOptionalInt(args['ttl_ms']),
        });
        return mcpSuccess(messages);
      }
      case 'room_read_messages': {
        const roomId = asOptionalString(args['room_id']) ?? 'main';
        if (roomId !== 'main') throw new InvalidArgumentsError('Only main room is supported in v1');

        const threadId = asOptionalString(args['thread_id']);
        const recipient = asOptionalString(args['recipient']);
        const offset = Math.max(0, asOptionalInt(args['offset']) ?? 0);
        const limit = Math.max(1, asOptionalInt(args['limit']) ?? 50);

        let messages = await this.container.messageService.listAll();
        messages = messages.filter((m) => m.room_id === 'main');
        if (threadId) messages = messages.filter((m) => m.thread_id === threadId);
        if (recipient) messages = messages.filter((m) => m.effective_recipients.includes(recipient));

        return mcpSuccess(messages.slice(offset, offset + limit));
      }
      case 'room_list': {
        return mcpSuccess([{ id: 'main', kind: 'system', status: 'active' }]);
      }
      case 'inbox_peek': {
        const items = await this.container.messageService.peekInbox(
          asString(args['agent_id'], 'agent_id'),
          {
            threadId: asOptionalString(args['thread_id']),
            offset: asOptionalInt(args['offset']),
            limit: asOptionalInt(args['limit']),
          },
        );
        return mcpSuccess(items);
      }
      case 'inbox_read': {
        const changed = await this.container.messageService.readInbox(
          asString(args['agent_id'], 'agent_id'),
          asStringArray(args['message_ids']),
        );
        return mcpSuccess({ changed });
      }
      case 'inbox_ack': {
        const changed = await this.container.messageService.ackInbox(
          asString(args['agent_id'], 'agent_id'),
          asStringArray(args['message_ids']),
        );
        return mcpSuccess({ changed });
      }
      case 'inbox_count': {
        const counts = await this.container.messageService.countInbox(
          asString(args['agent_id'], 'agent_id'),
          { threadId: asOptionalString(args['thread_id']) },
        );
        return mcpSuccess(counts);
      }
      case 'thread_read': {
        const items = await this.container.messageService.peekInbox(
          asString(args['agent_id'], 'agent_id'),
          {
            threadId: asString(args['thread_id'], 'thread_id'),
            offset: asOptionalInt(args['offset']),
            limit: asOptionalInt(args['limit']),
          },
        );
        return mcpSuccess(items);
      }
      case 'thread_reply': {
        const messages = await this.container.messageService.send({
          sender: asString(args['agent_id'], 'agent_id'),
          room_id: 'main',
          thread_id: asString(args['thread_id'], 'thread_id'),
          body: asString(args['body'], 'body'),
          kind: asOptionalKind(args['kind']),
          subject: asOptionalString(args['subject']),
          reply_to: asOptionalString(args['reply_to']),
          team_id: asOptionalString(args['team_id']),
          mentions: asStringArray(args['mentions']),
          visibility: asStringArray(args['visibility']),
          ttl_ms: asOptionalInt(args['ttl_ms']),
        });
        return mcpSuccess(messages);
      }
      default:
        throw new UnknownToolError(`Unknown tool: ${name}`);
    }
  }

  async handleRequest(request: JsonRpcRequest): Promise<Record<string, unknown> | null> {
    const id = request.id;
    const isNotification = id === undefined || id === null;

    if (request.jsonrpc !== '2.0' || typeof request.method !== 'string') {
      if (isNotification) return null;
      return {
        jsonrpc: '2.0',
        id,
        error: { code: -32600, message: 'Invalid Request' },
      };
    }

    try {
      if (request.method === 'initialize') {
        if (isNotification) return null;
        return {
          jsonrpc: '2.0',
          id,
          result: {
            protocolVersion: '2024-11-05',
            serverInfo: {
              name: 'orchestry-team-mode-mcp',
              version: PACKAGE_VERSION,
            },
            capabilities: {
              tools: {},
            },
          },
        };
      }

      if (request.method === 'notifications/initialized') {
        return null;
      }

      if (request.method === 'tools/list') {
        if (isNotification) return null;
        return {
          jsonrpc: '2.0',
          id,
          result: {
            tools: this.listTools(),
          },
        };
      }

      if (request.method === 'tools/call') {
        const params = request.params ?? {};
        const name = asString(params['name'], 'name');
        const args = (params['arguments'] as Record<string, unknown> | undefined) ?? {};
        const result = await this.callTool(name, args);
        if (isNotification) return null;
        return {
          jsonrpc: '2.0',
          id,
          result,
        };
      }

      if (isNotification) return null;
      return {
        jsonrpc: '2.0',
        id,
        error: { code: -32601, message: `Method not found: ${request.method}` },
      };
    } catch (error) {
      if (isNotification) return null;
      const message = error instanceof Error ? error.message : String(error);
      const code = error instanceof UnknownToolError ? -32601 : -32000;
      return {
        jsonrpc: '2.0',
        id,
        error: {
          code,
          message,
        },
      };
    }
  }
}

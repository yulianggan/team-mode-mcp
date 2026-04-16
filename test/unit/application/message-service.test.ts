import { describe, it, expect, vi, beforeEach } from 'vitest';
import { MessageService } from '../../../src/application/message-service.js';
import { EventBus } from '../../../src/application/event-bus.js';
import { InvalidArgumentsError } from '../../../src/domain/errors.js';
import type { IMessageStore, IAgentStore, ITeamStore } from '../../../src/infrastructure/storage/interfaces.js';
import type { Message } from '../../../src/domain/message.js';
import {
  makeAgent,
  createMockAgentStore,
  createMockMessageStore,
  createMockTeamStore,
} from './helpers.js';
import type { Team } from '../../../src/domain/team.js';

let messageStore: IMessageStore;
let agentStore: IAgentStore;
let teamStore: ITeamStore;
let eventBus: EventBus;
let service: MessageService;

function makeTeam(overrides: Partial<Team> = {}): Team {
  return {
    id: 'team_t1',
    name: 'Test Team',
    status: 'active',
    members: [
      { id: 'agt_lead', name: 'Lead', handle: '@Lead', role_label: 'lead', kind: 'lead', status: 'idle', joined_at: '2025-01-01T00:00:00Z' },
      { id: 'agt_m1', name: 'Member1', handle: '@Member1', role_label: 'member', kind: 'member', status: 'idle', joined_at: '2025-01-01T00:00:00Z' },
    ],
    task_pool: [],
    lead_agent_id: 'agt_lead',
    created_at: '2025-01-01T00:00:00Z',
    updated_at: '2025-01-01T00:00:00Z',
    config: { auto_claim: true },
    ...overrides,
  };
}

beforeEach(() => {
  messageStore = createMockMessageStore();
  agentStore = createMockAgentStore([
    makeAgent({ id: 'agt_sender', name: 'Sender' }),
    makeAgent({ id: 'agt_receiver', name: 'Receiver' }),
    makeAgent({ id: 'agt_lead', name: 'Lead' }),
    makeAgent({ id: 'agt_m1', name: 'Member1' }),
    makeAgent({ id: 'agt_disabled', name: 'Disabled', status: 'disabled' }),
  ]);
  teamStore = createMockTeamStore();
  eventBus = new EventBus();
  service = new MessageService(messageStore, agentStore, teamStore, eventBus);
});

describe('MessageService', () => {
  describe('send envelope and routing', () => {
    it('creates message with V1 mirror + explicit recipient', async () => {
      const messages = await service.send({
        sender: 'agt_sender',
        visibility: ['agt_receiver'],
        kind: 'progress',
        body: 'route to receiver',
      });

      expect(messages).toHaveLength(1);
      expect(messages[0].sender).toBe('agt_sender');
      expect(messages[0].room_id).toBe('main');
      expect(messages[0].kind).toBe('progress');
      expect(messages[0].effective_recipients).toEqual(expect.arrayContaining(['agt_receiver', 'team-lead', 'user']));
      expect(messages[0].effective_visibility_reason).toEqual(expect.arrayContaining(['in_visibility', 'mirror_lead_user']));
      expect(messages[0].delivery_status).toBe('pending');
      expect(messageStore.save).toHaveBeenCalledOnce();
    });

    it('requires @member for dispatch messages', async () => {
      await expect(
        service.send({
          sender: 'agt_sender',
          kind: 'dispatch',
          body: 'dispatch without mention',
        }),
      ).rejects.toThrow(InvalidArgumentsError);
    });

    it('parses @member from body for dispatch', async () => {
      const messages = await service.send({
        sender: 'agt_sender',
        kind: 'dispatch',
        body: 'please handle this @agt_receiver',
      });

      expect(messages[0].mentions).toContain('agt_receiver');
      expect(messages[0].effective_recipients).toEqual(expect.arrayContaining(['agt_receiver', 'team-lead', 'user']));
      expect(messages[0].effective_visibility_reason).toEqual(expect.arrayContaining(['mentioned', 'mirror_lead_user']));
    });

    it('rejects dispatch when @mention is not a valid team member', async () => {
      const team = makeTeam();
      (teamStore.get as ReturnType<typeof vi.fn>).mockResolvedValue(team);

      await expect(
        service.send({
          sender: 'agt_lead',
          kind: 'dispatch',
          team_id: 'team_t1',
          body: 'please handle this @agt_receiver',
        }),
      ).rejects.toThrow(InvalidArgumentsError);
    });

    it('filters invalid mentions out of recipients', async () => {
      const messages = await service.send({
        sender: 'agt_sender',
        kind: 'progress',
        body: 'heads up @not_a_member',
      });

      expect(messages[0].mentions).toEqual([]);
      expect(messages[0].effective_recipients).toEqual(expect.arrayContaining(['team-lead', 'user']));
      expect(messages[0].effective_recipients).not.toContain('not_a_member');
    });

    it('always includes lead/user mirror for team messages', async () => {
      const team = makeTeam();
      (teamStore.get as ReturnType<typeof vi.fn>).mockResolvedValue(team);

      const messages = await service.send({
        sender: 'agt_lead',
        team_id: 'team_t1',
        visibility: ['agt_m1'],
        kind: 'progress',
        body: 'team scoped update',
      });

      expect(messages[0].mirror_policy).toBe('always');
      expect(messages[0].effective_recipients).toEqual(expect.arrayContaining(['agt_m1', 'team-lead', 'user']));
      expect(messages[0].effective_visibility_reason).toEqual(expect.arrayContaining(['in_visibility', 'mirror_lead_user']));
    });

    it('routes by mentions when mention_only', async () => {
      const messages = await service.send({
        sender: 'agt_sender',
        audience_policy: 'mention_only',
        mentions: ['agt_receiver'],
        body: 'mention route',
      });

      expect(messages[0].effective_recipients).toEqual(expect.arrayContaining(['agt_receiver', 'team-lead', 'user']));
      expect(messages[0].effective_visibility_reason).toEqual(expect.arrayContaining(['mentioned', 'mirror_lead_user']));
    });

    it('routes explicit visibility and mirrors lead/user', async () => {
      const messages = await service.send({
        sender: 'agt_lead',
        team_id: 'team_t1',
        visibility: ['agt_m1'],
        body: 'team update',
      });

      expect(messages[0].effective_recipients).toEqual(expect.arrayContaining(['agt_m1', 'team-lead', 'user']));
      expect(messages[0].effective_recipients).not.toContain('agt_disabled');
      expect(messages[0].effective_visibility_reason).toContain('in_visibility');
    });

    it('throws if sender missing', async () => {
      await expect(
        service.send({
          body: 'missing sender',
        }),
      ).rejects.toThrow(InvalidArgumentsError);
    });

    it('throws if body is empty', async () => {
      await expect(
        service.send({
          sender: 'agt_sender',
          body: '   ',
        }),
      ).rejects.toThrow(InvalidArgumentsError);
    });

    it('throws if room is not main', async () => {
      await expect(
        service.send({
          sender: 'agt_sender',
          body: 'hello',
          room_id: 'secondary' as 'main',
        }),
      ).rejects.toThrow(InvalidArgumentsError);
    });

    it('assigns thread id for dispatch when missing', async () => {
      const messages = await service.send({
        sender: 'agt_sender',
        kind: 'dispatch',
        body: 'please check @agt_receiver',
      });

      expect(messages[0].thread_id).toMatch(/^thread_/);
    });
  });

  describe('drainMailbox', () => {
    it('returns pending messages and marks recipient delivered', async () => {
      const pending: Message[] = [
        {
          id: 'msg_1',
          room_id: 'main',
          sender: 'agt_sender',
          visibility: ['agt_receiver'],
          mentions: [],
          kind: 'progress',
          body: 'Hello',
          created_at: '2025-01-01T00:00:00Z',
          audience_policy: 'explicit',
          mirror_policy: 'always',
          effective_recipients: ['agt_receiver', 'team-lead', 'user'],
          effective_visibility_reason: ['in_visibility', 'mirror_lead_user'],
          delivered_to: [],
          dropped_for: [],
          delivery_status: 'pending',
        },
      ];
      (messageStore.listForRecipient as ReturnType<typeof vi.fn>).mockResolvedValue(pending);

      const result = await service.drainMailbox('agt_receiver', 'tsk_1');

      expect(result).toHaveLength(1);
      expect(messageStore.markDelivered).toHaveBeenCalledTimes(1);
      expect(messageStore.markDelivered).toHaveBeenCalledWith('msg_1', 'agt_receiver');
    });

    it('emits message:delivered events', async () => {
      const pending: Message[] = [
        {
          id: 'msg_ev',
          room_id: 'main',
          sender: 'agt_sender',
          visibility: ['agt_receiver'],
          mentions: [],
          kind: 'dispatch',
          body: 'Hello',
          created_at: '2025-01-01T00:00:00Z',
          audience_policy: 'explicit',
          mirror_policy: 'always',
          effective_recipients: ['agt_receiver', 'team-lead', 'user'],
          effective_visibility_reason: ['in_visibility', 'mirror_lead_user'],
          delivered_to: [],
          dropped_for: [],
          delivery_status: 'pending',
        },
      ];
      (messageStore.listForRecipient as ReturnType<typeof vi.fn>).mockResolvedValue(pending);

      const events: any[] = [];
      eventBus.on('message:delivered', (e) => events.push(e));

      await service.drainMailbox('agt_receiver', 'tsk_1');

      expect(events).toHaveLength(1);
      expect(events[0]).toMatchObject({
        type: 'message:delivered',
        messageId: 'msg_ev',
        recipient: 'agt_receiver',
        taskId: 'tsk_1',
      });
    });
  });

  describe('listForAgent', () => {
    it('returns messages sent by or delivered to agent', async () => {
      const messages: Message[] = [
        {
          id: 'msg_to',
          room_id: 'main',
          sender: 'agt_sender',
          visibility: ['agt_receiver'],
          mentions: [],
          kind: 'progress',
          body: 'To receiver',
          created_at: '2025-01-01T00:00:00Z',
          audience_policy: 'explicit',
          mirror_policy: 'always',
          effective_recipients: ['agt_receiver', 'team-lead', 'user'],
          effective_visibility_reason: ['in_visibility', 'mirror_lead_user'],
          delivered_to: [],
          dropped_for: [],
          delivery_status: 'pending',
        },
        {
          id: 'msg_from',
          room_id: 'main',
          sender: 'agt_receiver',
          visibility: ['agt_sender'],
          mentions: [],
          kind: 'completion',
          body: 'From receiver',
          created_at: '2025-01-01T00:01:00Z',
          audience_policy: 'explicit',
          mirror_policy: 'always',
          effective_recipients: ['agt_sender', 'team-lead', 'user'],
          effective_visibility_reason: ['in_visibility', 'mirror_lead_user'],
          delivered_to: [],
          dropped_for: [],
          delivery_status: 'pending',
        },
      ];
      (messageStore.list as ReturnType<typeof vi.fn>).mockResolvedValue(messages);

      const result = await service.listForAgent('agt_receiver');
      expect(result).toHaveLength(2);
      expect(result.map((m) => m.id).sort()).toEqual(['msg_from', 'msg_to']);
    });
  });

  describe('purgeExpired', () => {
    it('delegates to store', async () => {
      (messageStore.purgeExpired as ReturnType<typeof vi.fn>).mockResolvedValue(5);

      const count = await service.purgeExpired();
      expect(count).toBe(5);
      expect(messageStore.purgeExpired).toHaveBeenCalledOnce();
    });
  });

  describe('send emits message:sent event', () => {
    it('emits message:sent with sender/recipients/kind', async () => {
      const events: any[] = [];
      eventBus.on('message:sent', (e) => events.push(e));

      await service.send({
        sender: 'agt_sender',
        visibility: ['agt_receiver'],
        kind: 'progress',
        body: 'Hello',
      });

      expect(events).toHaveLength(1);
      expect(events[0]).toMatchObject({
        type: 'message:sent',
        sender: 'agt_sender',
        kind: 'progress',
      });
      expect(events[0].recipients).toEqual(expect.arrayContaining(['agt_receiver', 'team-lead', 'user']));
    });
  });

  describe('inbox projection APIs', () => {
    it('delegates peek/read/ack/count to store', async () => {
      (messageStore.peekInbox as ReturnType<typeof vi.fn>).mockResolvedValue([]);
      (messageStore.readInbox as ReturnType<typeof vi.fn>).mockResolvedValue(1);
      (messageStore.ackInbox as ReturnType<typeof vi.fn>).mockResolvedValue(1);
      (messageStore.countInbox as ReturnType<typeof vi.fn>).mockResolvedValue({ unread: 1, read: 2, acked: 3, total: 6 });

      await expect(service.peekInbox('agt_receiver')).resolves.toEqual([]);
      await expect(service.readInbox('agt_receiver', ['msg_1'])).resolves.toBe(1);
      await expect(service.ackInbox('agt_receiver', ['msg_1'])).resolves.toBe(1);
      await expect(service.countInbox('agt_receiver')).resolves.toEqual({ unread: 1, read: 2, acked: 3, total: 6 });

      expect(messageStore.peekInbox).toHaveBeenCalledWith('agt_receiver', undefined);
      expect(messageStore.readInbox).toHaveBeenCalledWith('agt_receiver', ['msg_1']);
      expect(messageStore.ackInbox).toHaveBeenCalledWith('agt_receiver', ['msg_1']);
      expect(messageStore.countInbox).toHaveBeenCalledWith('agt_receiver', undefined);
    });
  });

  describe('TTL validation', () => {
    it('throws if TTL is zero', async () => {
      await expect(
        service.send({
          sender: 'agt_sender',
          body: 'Hello',
          ttl_ms: 0,
        }),
      ).rejects.toThrow(InvalidArgumentsError);
    });

    it('throws if TTL exceeds max', async () => {
      await expect(
        service.send({
          sender: 'agt_sender',
          body: 'Hello',
          ttl_ms: 8 * 24 * 60 * 60 * 1000,
        }),
      ).rejects.toThrow(InvalidArgumentsError);
    });
  });
});

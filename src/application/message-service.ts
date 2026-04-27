/**
 * MessageService — business logic for transcript messaging.
 *
 * Handles envelope creation, deterministic routing (V1/V2),
 * and per-recipient delivery tracking.
 */

import { nanoid } from 'nanoid';
import type { Message, CreateMessageInput, InboxCount, InboxItem } from '../domain/message.js';
import { DEFAULT_MESSAGE_TTL_MS, MAX_MESSAGE_TTL_MS } from '../domain/message.js';
import { InvalidArgumentsError } from '../domain/errors.js';
import type { IMessageStore, IAgentStore, ITeamStore } from '../infrastructure/storage/interfaces.js';
import type { EventBus } from './event-bus.js';

export class MessageService {
  constructor(
    private readonly messageStore: IMessageStore,
    private readonly agentStore: IAgentStore,
    private readonly teamStore: ITeamStore,
    private readonly eventBus: EventBus,
  ) {}

  async send(input: CreateMessageInput): Promise<Message[]> {
    if (!input.body.trim()) throw new InvalidArgumentsError('Message body is required');
    if (input.room_id && input.room_id !== 'main') {
      throw new InvalidArgumentsError('Only main room is supported in v1');
    }

    const ttlMs = input.ttl_ms ?? DEFAULT_MESSAGE_TTL_MS;
    if (ttlMs <= 0 || ttlMs > MAX_MESSAGE_TTL_MS) {
      throw new InvalidArgumentsError(`TTL must be between 1ms and ${MAX_MESSAGE_TTL_MS}ms`);
    }

    const sender = this.resolveSender(input);
    if (!sender) {
      throw new InvalidArgumentsError('sender is required');
    }

    const senderAgent = await this.agentStore.get(sender);
    if (!senderAgent && sender !== 'cli' && sender !== 'user' && sender !== 'team-lead') {
      throw new InvalidArgumentsError(`Sender agent not found: ${sender}`);
    }

    const visibility = dedupeStrings(input.visibility ?? []);
    const bodyMentions = extractMentions(input.body);
    const mergedMentions = dedupeStrings([...(input.mentions ?? []), ...bodyMentions]);
    const mentions = await this.resolveMentions(input.team_id, mergedMentions);
    const baseAudiencePolicy = input.audience_policy ?? 'explicit';
    const audiencePolicy = input.kind === 'dispatch' ? 'mention_only' : baseAudiencePolicy;
    const mirrorPolicy = 'always';

    if (input.kind === 'dispatch' && mentions.length === 0) {
      throw new InvalidArgumentsError('dispatch message requires at least one valid @member mention');
    }

    const { recipients, reasons } = await this.computeRecipients({
      sender,
      teamId: input.team_id,
      visibility,
      mentions,
      audiencePolicy,
      mirrorPolicy,
    });

    const now = new Date();
    const message: Message = {
      id: `msg_${nanoid(7)}`,
      room_id: 'main',
      thread_id: input.thread_id ?? this.deriveThreadId(input),
      sender,
      visibility,
      mentions,
      kind: input.kind ?? 'system',
      subject: input.subject?.slice(0, 200),
      body: input.body.slice(0, 4000),
      correlation_id: input.correlation_id,
      created_at: now.toISOString(),
      audience_policy: audiencePolicy,
      mirror_policy: mirrorPolicy,
      effective_recipients: recipients,
      effective_visibility_reason: reasons,
      delivered_to: [],
      dropped_for: [],
      delivery_status: recipients.length === 0 ? 'failed' : 'pending',
      team_id: input.team_id,
      reply_to: input.reply_to,
      expires_at: new Date(now.getTime() + ttlMs).toISOString(),
    };

    await this.messageStore.save(message);
    this.emitSent(message);
    return [message];
  }

  async drainMailbox(agentId: string, taskId: string): Promise<Message[]> {
    const pending = await this.messageStore.listForRecipient(agentId);
    await Promise.all(pending.map((msg) => this.messageStore.markDelivered(msg.id, agentId)));
    for (const msg of pending) {
      this.eventBus.emit({
        type: 'message:delivered',
        messageId: msg.id,
        recipient: agentId,
        taskId,
      });
    }
    return pending;
  }

  async listAll(): Promise<Message[]> {
    return this.messageStore.list();
  }

  async listPendingForAgent(agentId: string): Promise<Message[]> {
    return this.messageStore.listForRecipient(agentId);
  }

  async listForAgent(agentId: string): Promise<Message[]> {
    const all = await this.messageStore.list();
    return all.filter((m) => m.sender === agentId || m.effective_recipients.includes(agentId));
  }

  async purgeExpired(): Promise<number> {
    return this.messageStore.purgeExpired();
  }

  async peekInbox(
    agentId: string,
    opts?: { limit?: number; offset?: number; roomId?: 'main'; threadId?: string },
  ): Promise<InboxItem[]> {
    return this.messageStore.peekInbox(agentId, opts);
  }

  async readInbox(agentId: string, ids: string[]): Promise<number> {
    return this.messageStore.readInbox(agentId, ids);
  }

  async ackInbox(agentId: string, ids: string[]): Promise<number> {
    return this.messageStore.ackInbox(agentId, ids);
  }

  async countInbox(
    agentId: string,
    opts?: { roomId?: 'main'; threadId?: string },
  ): Promise<InboxCount> {
    return this.messageStore.countInbox(agentId, opts);
  }

  private resolveSender(input: CreateMessageInput): string {
    return input.sender ?? '';
  }

  private deriveThreadId(input: CreateMessageInput): string | undefined {
    if (input.thread_id) return input.thread_id;
    if (input.kind === 'dispatch') return `thread_${nanoid(7)}`;
    return undefined;
  }

  private async listActiveWorkers(teamId?: string): Promise<string[]> {
    const agents = await this.agentStore.list();
    if (!teamId) {
      return agents.filter((a) => a.status !== 'disabled').map((a) => a.id);
    }

    const team = await this.teamStore.get(teamId);
    if (!team) return [];

    const memberIds = new Set(team.members.map((m) => m.id));
    return agents
      .filter((a) => a.status !== 'disabled' && memberIds.has(a.id))
      .map((a) => a.id);
  }

  private async resolveMentions(teamId: string | undefined, mentions: string[]): Promise<string[]> {
    if (mentions.length === 0) return [];

    if (!teamId) {
      const agents = await this.agentStore.list();
      const activeIds = new Set(agents.filter((a) => a.status !== 'disabled').map((a) => a.id));
      return mentions.filter((id) => activeIds.has(id));
    }

    const [team, agents] = await Promise.all([
      this.teamStore.get(teamId),
      this.agentStore.list(),
    ]);
    if (!team) return [];

    const memberIds = new Set(team.members.map((m) => m.id));
    const activeIds = new Set(
      agents.filter((a) => a.status !== 'disabled' && memberIds.has(a.id)).map((a) => a.id),
    );
    return mentions.filter((id) => activeIds.has(id));
  }

  private async computeRecipients(params: {
    sender: string;
    teamId?: string;
    visibility: string[];
    mentions: string[];
    audiencePolicy: 'explicit' | 'mention_only' | 'broadcast' | 'handoff';
    mirrorPolicy: 'always';
  }): Promise<{ recipients: string[]; reasons: string[] }> {
    const recipients = new Set<string>();
    const reasons = new Set<string>();

    if (params.audiencePolicy === 'broadcast') {
      const workers = await this.listActiveWorkers(params.teamId);
      for (const role of workers) {
        if (role !== params.sender) recipients.add(role);
      }
      if (workers.length > 0) reasons.add('broadcast_workers');
    }

    if (params.audiencePolicy === 'explicit' || params.audiencePolicy === 'handoff') {
      for (const role of params.visibility) {
        if (role !== params.sender) recipients.add(role);
      }
      if (params.visibility.length > 0) reasons.add('in_visibility');
    }

    if (
      params.audiencePolicy === 'explicit' ||
      params.audiencePolicy === 'mention_only' ||
      params.audiencePolicy === 'handoff'
    ) {
      for (const role of params.mentions) {
        if (role !== params.sender) recipients.add(role);
      }
      if (params.mentions.length > 0) reasons.add('mentioned');
    }

    if (params.mirrorPolicy === 'always') {
      let mirrored = false;
      if (params.sender !== 'user') {
        recipients.add('user');
        mirrored = true;
      }
      if (params.sender !== 'team-lead') {
        recipients.add('team-lead');
        mirrored = true;
      }
      if (mirrored) reasons.add('mirror_lead_user');
    }

    return {
      recipients: [...recipients],
      reasons: [...reasons],
    };
  }

  private emitSent(msg: Message): void {
    this.eventBus.emit({
      type: 'message:sent',
      messageId: msg.id,
      sender: msg.sender,
      recipients: msg.effective_recipients,
      kind: msg.kind,
    });
  }
}

function dedupeStrings(values: string[]): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const raw of values) {
    const normalized = raw.trim();
    if (!normalized || seen.has(normalized)) continue;
    seen.add(normalized);
    out.push(normalized);
  }
  return out;
}

function extractMentions(text: string): string[] {
  const matches = text.match(/@([A-Za-z0-9._-]+)/g) ?? [];
  return matches.map((token) => token.slice(1));
}

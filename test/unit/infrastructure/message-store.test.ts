import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { MessageStore } from '../../../src/infrastructure/storage/message-store.js';
import { Paths } from '../../../src/infrastructure/storage/paths.js';
import type { Message } from '../../../src/domain/message.js';

let tmpDir: string;
let paths: Paths;
let store: MessageStore;

function makeMessage(overrides: Partial<Message> = {}): Message {
  return {
    id: 'msg_test1',
    room_id: 'main',
    sender: 'agt_sender',
    visibility: ['agt_receiver'],
    mentions: [],
    kind: 'dispatch',
    subject: 'Hello',
    body: 'Test message body',
    created_at: '2025-01-01T00:00:00Z',
    audience_policy: 'explicit',
    mirror_policy: 'always',
    effective_recipients: ['agt_receiver', 'team-lead', 'user'],
    effective_visibility_reason: ['in_visibility', 'mirror_lead_user'],
    delivered_to: [],
    dropped_for: [],
    delivery_status: 'pending',
    ...overrides,
  };
}

beforeEach(async () => {
  tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'orchestry-msgstore-'));
  await fs.mkdir(path.join(tmpDir, '.orchestry'), { recursive: true });
  paths = new Paths(tmpDir);
  store = new MessageStore(paths);
});

afterEach(async () => {
  await fs.rm(tmpDir, { recursive: true, force: true });
});

describe('MessageStore', () => {
  it('save and get a message', async () => {
    const msg = makeMessage();
    await store.save(msg);
    const retrieved = await store.get('msg_test1');

    expect(retrieved).not.toBeNull();
    expect(retrieved!.id).toBe('msg_test1');
    expect(retrieved!.room_id).toBe('main');
    expect(retrieved!.sender).toBe('agt_sender');
    expect(retrieved!.effective_recipients).toEqual(expect.arrayContaining(['agt_receiver']));
    expect(retrieved!.delivery_status).toBe('pending');
  });

  it('appends transcript on every save as upsert events', async () => {
    const msg = makeMessage({ id: 'msg_transcript' });
    await store.save(msg);
    await store.save({ ...msg, subject: 'updated subject' });

    const transcript = await fs.readFile(paths.messagesTranscriptPath, 'utf-8');
    const lines = transcript.split('\n').filter((line) => line.trim().length > 0);
    expect(lines).toHaveLength(2);

    const first = JSON.parse(lines[0]) as { op: string; message: Message };
    const second = JSON.parse(lines[1]) as { op: string; message: Message };
    expect(first.op).toBe('upsert');
    expect(first.message.id).toBe('msg_transcript');
    expect(first.message.subject).toBe('Hello');
    expect(second.op).toBe('upsert');
    expect(second.message.id).toBe('msg_transcript');
    expect(second.message.subject).toBe('updated subject');
  });

  it('list returns all messages sorted by created_at', async () => {
    const msg1 = makeMessage({ id: 'msg_a', created_at: '2025-01-03T00:00:00Z' });
    const msg2 = makeMessage({ id: 'msg_b', created_at: '2025-01-01T00:00:00Z' });
    const msg3 = makeMessage({ id: 'msg_c', created_at: '2025-01-02T00:00:00Z' });

    await store.save(msg1);
    await store.save(msg2);
    await store.save(msg3);

    const list = await store.list();
    expect(list).toHaveLength(3);
    expect(list.map((m) => m.id)).toEqual(['msg_b', 'msg_c', 'msg_a']);
  });

  it('listForRecipient returns only undelivered messages for recipient and excludes expired/success', async () => {
    const pending = makeMessage({
      id: 'msg_pending',
      effective_recipients: ['agt_target', 'team-lead', 'user'],
      delivered_to: [],
      delivery_status: 'pending',
      expires_at: new Date(Date.now() + 60_000).toISOString(),
    });
    const alreadyDelivered = makeMessage({
      id: 'msg_delivered_to_target',
      effective_recipients: ['agt_target', 'team-lead', 'user'],
      delivered_to: ['agt_target'],
      delivery_status: 'partial',
    });
    const success = makeMessage({
      id: 'msg_success',
      effective_recipients: ['agt_target'],
      delivered_to: ['agt_target'],
      delivery_status: 'success',
    });
    const expired = makeMessage({
      id: 'msg_expired',
      effective_recipients: ['agt_target'],
      delivered_to: [],
      delivery_status: 'pending',
      expires_at: '2020-01-01T00:00:00Z',
    });

    await store.save(pending);
    await store.save(alreadyDelivered);
    await store.save(success);
    await store.save(expired);

    const result = await store.listForRecipient('agt_target');
    expect(result).toHaveLength(1);
    expect(result[0].id).toBe('msg_pending');
  });

  it('markDelivered appends recipient and updates delivery_status', async () => {
    const msg = makeMessage({
      id: 'msg_deliver',
      effective_recipients: ['agt_receiver', 'team-lead'],
    });
    await store.save(msg);

    await store.markDelivered('msg_deliver', 'agt_receiver');

    const partial = await store.get('msg_deliver');
    expect(partial).not.toBeNull();
    expect(partial!.delivered_to).toEqual(['agt_receiver']);
    expect(partial!.delivery_status).toBe('partial');

    await store.markDelivered('msg_deliver', 'team-lead');
    const success = await store.get('msg_deliver');
    expect(success!.delivered_to).toEqual(expect.arrayContaining(['agt_receiver', 'team-lead']));
    expect(success!.delivery_status).toBe('success');

    const transcript = await fs.readFile(paths.messagesTranscriptPath, 'utf-8');
    const lines = transcript.split('\n').filter((line) => line.trim().length > 0);
    const last = JSON.parse(lines[lines.length - 1]) as { op: string; message: Message };
    expect(last.op).toBe('upsert');
    expect(last.message.id).toBe('msg_deliver');
    expect(last.message.delivery_status).toBe('success');
  });

  it('markDelivered reads from transcript instead of projection file', async () => {
    const msg = makeMessage({
      id: 'msg_mark_from_transcript',
      effective_recipients: ['agt_receiver'],
    });
    await store.save(msg);

    const getSpy = vi.spyOn(store, 'get').mockResolvedValue(null);

    await store.markDelivered('msg_mark_from_transcript', 'agt_receiver');

    expect(getSpy).not.toHaveBeenCalled();
    getSpy.mockRestore();

    const updated = await store.get('msg_mark_from_transcript');
    expect(updated).not.toBeNull();
    expect(updated!.delivered_to).toEqual(['agt_receiver']);
    expect(updated!.delivery_status).toBe('success');
  });

  it('delete removes the file and appends transcript delete event', async () => {
    const msg = makeMessage({ id: 'msg_del' });
    await store.save(msg);

    await store.delete('msg_del');

    const result = await store.get('msg_del');
    expect(result).toBeNull();

    const transcript = await fs.readFile(paths.messagesTranscriptPath, 'utf-8');
    const lines = transcript.split('\n').filter((line) => line.trim().length > 0);
    const last = JSON.parse(lines[lines.length - 1]) as { op: string; id: string; deleted_at: string };
    expect(last.op).toBe('delete');
    expect(last.id).toBe('msg_del');
    expect(last.deleted_at).toBeTypeOf('string');
  });

  it('purgeExpired removes expired and success-delivered messages', async () => {
    const expiredMsg = makeMessage({
      id: 'msg_exp',
      delivery_status: 'pending',
      expires_at: '2020-01-01T00:00:00Z',
    });
    const deliveredMsg = makeMessage({
      id: 'msg_success',
      delivery_status: 'success',
      delivered_to: ['agt_receiver', 'team-lead', 'user'],
    });
    const freshMsg = makeMessage({
      id: 'msg_fresh',
      delivery_status: 'pending',
      expires_at: new Date(Date.now() + 60_000).toISOString(),
    });

    await store.save(expiredMsg);
    await store.save(deliveredMsg);
    await store.save(freshMsg);

    const count = await store.purgeExpired();
    expect(count).toBe(2);

    const remaining = await store.list();
    expect(remaining).toHaveLength(1);
    expect(remaining[0].id).toBe('msg_fresh');
  });

  it('get returns null for non-existent message', async () => {
    const result = await store.get('msg_nonexistent');
    expect(result).toBeNull();
  });

  it('peek/read/ack/count inbox projection with idempotent transitions', async () => {
    const m1 = makeMessage({ id: 'msg_i1', effective_recipients: ['agt_receiver'], thread_id: 'thread_a' });
    const m2 = makeMessage({ id: 'msg_i2', effective_recipients: ['agt_receiver'], thread_id: 'thread_a' });
    await store.save(m1);
    await store.save(m2);

    const before = await store.peekInbox('agt_receiver', { threadId: 'thread_a' });
    expect(before).toHaveLength(2);
    expect(before.every((x) => x.status === 'unread')).toBe(true);

    const readCount = await store.readInbox('agt_receiver', ['msg_i1']);
    expect(readCount).toBe(1);
    const afterRead = await store.peekInbox('agt_receiver', { threadId: 'thread_a' });
    expect(afterRead.find((x) => x.message.id === 'msg_i1')?.status).toBe('read');

    const readAgain = await store.readInbox('agt_receiver', ['msg_i1']);
    expect(readAgain).toBe(0);

    const ackCount = await store.ackInbox('agt_receiver', ['msg_i1']);
    expect(ackCount).toBe(1);
    const afterAck = await store.peekInbox('agt_receiver', { threadId: 'thread_a' });
    expect(afterAck.find((x) => x.message.id === 'msg_i1')?.status).toBe('acked');

    const ackAgain = await store.ackInbox('agt_receiver', ['msg_i1']);
    expect(ackAgain).toBe(0);

    const stats = await store.countInbox('agt_receiver', { threadId: 'thread_a' });
    expect(stats).toEqual({ unread: 1, read: 0, acked: 1, total: 2 });
  });

  it('serializes concurrent read operations per recipient to avoid double counting', async () => {
    const m1 = makeMessage({ id: 'msg_concurrent_read', effective_recipients: ['agt_receiver'] });
    await store.save(m1);

    const [r1, r2] = await Promise.all([
      store.readInbox('agt_receiver', ['msg_concurrent_read']),
      store.readInbox('agt_receiver', ['msg_concurrent_read']),
    ]);

    expect(r1 + r2).toBe(1);
    const item = await store.peekInbox('agt_receiver');
    expect(item.find((x) => x.message.id === 'msg_concurrent_read')?.status).toBe('read');
  });

  it('serializes concurrent read/ack operations per recipient and converges to acked', async () => {
    const m1 = makeMessage({ id: 'msg_concurrent_ack', effective_recipients: ['agt_receiver'] });
    await store.save(m1);

    const [readResult, ackResult] = await Promise.all([
      store.readInbox('agt_receiver', ['msg_concurrent_ack']),
      store.ackInbox('agt_receiver', ['msg_concurrent_ack']),
    ]);

    expect(readResult).toBeGreaterThanOrEqual(0);
    expect(readResult).toBeLessThanOrEqual(1);
    expect(ackResult).toBeGreaterThanOrEqual(0);
    expect(ackResult).toBeLessThanOrEqual(1);

    const item = await store.peekInbox('agt_receiver');
    expect(item.find((x) => x.message.id === 'msg_concurrent_ack')?.status).toBe('acked');

    const ackAgain = await store.ackInbox('agt_receiver', ['msg_concurrent_ack']);
    expect(ackAgain).toBe(0);
  });

  it('serializes concurrent ack operations per recipient to avoid duplicate ack counting', async () => {
    const m1 = makeMessage({ id: 'msg_concurrent_ack_dup', effective_recipients: ['agt_receiver'] });
    await store.save(m1);

    const [a1, a2] = await Promise.all([
      store.ackInbox('agt_receiver', ['msg_concurrent_ack_dup']),
      store.ackInbox('agt_receiver', ['msg_concurrent_ack_dup']),
    ]);

    expect(a1 + a2).toBe(1);
    const item = await store.peekInbox('agt_receiver');
    expect(item.find((x) => x.message.id === 'msg_concurrent_ack_dup')?.status).toBe('acked');
  });

  it('applies reconstructible thread join rule from thread_id + effective_recipients + visibility', async () => {
    const eligible = makeMessage({
      id: 'msg_thread_yes',
      thread_id: 'thread_rule',
      visibility: ['agt_receiver'],
      effective_recipients: ['agt_receiver'],
    });
    const blockedByVisibility = makeMessage({
      id: 'msg_thread_no_visibility',
      thread_id: 'thread_rule',
      visibility: ['agt_other'],
      effective_recipients: ['agt_receiver'],
    });
    const blockedByRecipient = makeMessage({
      id: 'msg_thread_no_recipient',
      thread_id: 'thread_rule',
      visibility: ['agt_receiver'],
      effective_recipients: ['agt_other'],
    });
    const noVisibilityConstraint = makeMessage({
      id: 'msg_thread_open',
      thread_id: 'thread_rule',
      visibility: [],
      effective_recipients: ['agt_receiver'],
    });

    await store.save(eligible);
    await store.save(blockedByVisibility);
    await store.save(blockedByRecipient);
    await store.save(noVisibilityConstraint);

    const items = await store.peekInbox('agt_receiver', { threadId: 'thread_rule' });
    expect(items.map((x) => x.message.id)).toEqual(['msg_thread_yes', 'msg_thread_open']);

    const stats = await store.countInbox('agt_receiver', { threadId: 'thread_rule' });
    expect(stats).toEqual({ unread: 2, read: 0, acked: 0, total: 2 });
  });
});

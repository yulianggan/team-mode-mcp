/**
 * File-based message store.
 *
 * Transcript is the source of truth (.orchestry/messages/transcript.jsonl).
 * Message files + _index.json are rebuildable projections for fast access.
 * All writes are atomic (temp → rename).
 */

import type { Message, InboxCount, InboxItem } from '../../domain/message.js';
import type { IMessageStore } from './interfaces.js';
import type { Paths } from './paths.js';
import { appendJsonl, ensureDir, readJson, readJsonl, writeJson } from './fs-utils.js';
import { IndexManager } from './index-manager.js';
import fs from 'node:fs/promises';

type MessageTranscriptEntry =
  | { op: 'upsert'; message: Message }
  | { op: 'delete'; id: string; deleted_at: string }
  | Message;

export class MessageStore implements IMessageStore {
  private readonly index: IndexManager<Message>;
  private readonly inboxTransitionLocks = new Map<string, Promise<void>>();

  constructor(private readonly paths: Paths) {
    this.index = new IndexManager<Message>({
      dir: paths.messagesDir,
      ext: '.json',
      itemPath: (id) => paths.messagePath(id),
      fileFilter: (fileName) => fileName !== '_index.json',
    });
  }

  async save(message: Message): Promise<void> {
    await ensureDir(this.paths.messagesDir);
    await writeJson(this.paths.messagePath(message.id), message);
    await this.index.updateIndex((idx) => {
      const filtered = idx.filter((m) => m.id !== message.id);
      filtered.push(message);
      return filtered;
    });

    await appendJsonl(this.paths.messagesTranscriptPath, {
      op: 'upsert',
      message,
    });
  }

  async get(id: string): Promise<Message | null> {
    return readJson<Message>(this.paths.messagePath(id));
  }

  async list(): Promise<Message[]> {
    const all = await this.readFromTranscript();
    await this.index.writeIndex(all);
    return all;
  }

  async listForRecipient(recipient: string): Promise<Message[]> {
    const all = await this.list();
    const now = Date.now();
    return all.filter((m) => {
      if (m.expires_at && new Date(m.expires_at).getTime() < now) return false;
      if (m.delivery_status === 'success') return false;
      return m.effective_recipients.includes(recipient) && !m.delivered_to.includes(recipient);
    });
  }

  async markDelivered(id: string, recipient: string): Promise<void> {
    const msg = await this.getFromTranscript(id);
    if (!msg) return;
    if (!msg.effective_recipients.includes(recipient)) return;
    if (msg.delivered_to.includes(recipient)) return;

    const delivered_to = [...msg.delivered_to, recipient];
    const allDelivered = msg.effective_recipients.every((r) => delivered_to.includes(r));
    const delivery_status = allDelivered ? 'success' : 'partial';

    const updated: Message = {
      ...msg,
      delivered_to,
      delivery_status,
    };

    await writeJson(this.paths.messagePath(id), updated);
    await this.index.updateIndex((idx) => {
      const filtered = idx.filter((m) => m.id !== id);
      filtered.push(updated);
      return filtered;
    });
    await appendJsonl(this.paths.messagesTranscriptPath, {
      op: 'upsert',
      message: updated,
    });
  }

  async peekInbox(
    recipient: string,
    opts?: { limit?: number; offset?: number; roomId?: 'main'; threadId?: string },
  ): Promise<InboxItem[]> {
    const all = await this.readFromTranscript();
    const now = Date.now();
    const roomId = opts?.roomId ?? 'main';
    const threadId = opts?.threadId;
    const offset = Math.max(0, opts?.offset ?? 0);
    const limit = Math.max(1, opts?.limit ?? 50);

    const projected = all
      .filter((m) => m.room_id === roomId)
      .filter((m) => {
        if (!threadId) return true;
        return this.canJoinThread(m, recipient, threadId);
      })
      .filter((m) => !m.expires_at || new Date(m.expires_at).getTime() >= now)
      .filter((m) => m.effective_recipients.includes(recipient))
      .map((m) => ({ message: m, status: this.getInboxStatus(m, recipient) }))
      .sort((a, b) => a.message.created_at.localeCompare(b.message.created_at));

    return projected.slice(offset, offset + limit);
  }

  async readInbox(recipient: string, ids: string[]): Promise<number> {
    return this.transitionInboxStatus(recipient, ids, 'read');
  }

  async ackInbox(recipient: string, ids: string[]): Promise<number> {
    return this.transitionInboxStatus(recipient, ids, 'acked');
  }

  async countInbox(
    recipient: string,
    opts?: { roomId?: 'main'; threadId?: string },
  ): Promise<InboxCount> {
    const all = await this.readFromTranscript();
    const now = Date.now();
    const roomId = opts?.roomId ?? 'main';
    const threadId = opts?.threadId;

    let unread = 0;
    let read = 0;
    let acked = 0;

    for (const m of all) {
      if (m.room_id !== roomId) continue;
      if (threadId && !this.canJoinThread(m, recipient, threadId)) continue;
      if (m.expires_at && new Date(m.expires_at).getTime() < now) continue;
      if (!m.effective_recipients.includes(recipient)) continue;

      const status = this.getInboxStatus(m, recipient);
      if (status === 'unread') unread += 1;
      else if (status === 'read') read += 1;
      else acked += 1;
    }

    return {
      unread,
      read,
      acked,
      total: unread + read + acked,
    };
  }

  async delete(id: string): Promise<void> {
    try {
      await fs.unlink(this.paths.messagePath(id));
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err;
    }
    await this.index.updateIndex((idx) => idx.filter((m) => m.id !== id));
    await appendJsonl(this.paths.messagesTranscriptPath, {
      op: 'delete',
      id,
      deleted_at: new Date().toISOString(),
    });
  }

  async purgeExpired(): Promise<number> {
    const all = await this.list();
    const now = Date.now();
    const toDelete = all.filter((m) => {
      const isExpired = m.expires_at && new Date(m.expires_at).getTime() < now;
      const isDelivered = m.delivery_status === 'success';
      return isExpired || isDelivered;
    });
    const idsToDelete = new Set(toDelete.map((m) => m.id));

    await Promise.all(
      toDelete.map(async (m) => {
        await this.delete(m.id);
      }),
    );

    await this.index.updateIndex((idx) => idx.filter((m) => !idsToDelete.has(m.id)));

    return toDelete.length;
  }

  private async getFromTranscript(id: string): Promise<Message | null> {
    const all = await this.readFromTranscript();
    return all.find((m) => m.id === id) ?? null;
  }

  private getInboxStatus(message: Message, recipient: string): 'unread' | 'read' | 'acked' {
    if (message.acked_by?.includes(recipient)) return 'acked';
    if (message.read_by?.includes(recipient)) return 'read';
    return 'unread';
  }

  private canJoinThread(message: Message, recipient: string, threadId: string): boolean {
    if (message.thread_id !== threadId) return false;
    if (!message.effective_recipients.includes(recipient)) return false;

    if (message.visibility.length === 0) return true;
    return message.visibility.includes(recipient);
  }

  private async transitionInboxStatus(
    recipient: string,
    ids: string[],
    to: 'read' | 'acked',
  ): Promise<number> {
    return this.withInboxTransitionLock(recipient, async () => {
      const targetIds = new Set(ids.map((id) => id.trim()).filter((id) => id.length > 0));
      if (targetIds.size === 0) return 0;

      const all = await this.readFromTranscript();
      const byId = new Map(all.map((m) => [m.id, m]));
      let changed = 0;

      for (const id of targetIds) {
        const msg = byId.get(id);
        if (!msg) continue;
        if (!msg.effective_recipients.includes(recipient)) continue;

        const readBy = msg.read_by ?? [];
        const ackedBy = msg.acked_by ?? [];

        let nextReadBy = readBy;
        let nextAckedBy = ackedBy;
        let updated = false;

        if (to === 'read') {
          if (!readBy.includes(recipient)) {
            nextReadBy = [...readBy, recipient];
            updated = true;
          }
        } else {
          if (!readBy.includes(recipient)) {
            nextReadBy = [...readBy, recipient];
            updated = true;
          }
          if (!ackedBy.includes(recipient)) {
            nextAckedBy = [...ackedBy, recipient];
            updated = true;
          }
        }

        if (!updated) continue;

        const next: Message = {
          ...msg,
          read_by: nextReadBy,
          acked_by: nextAckedBy,
        };

        await writeJson(this.paths.messagePath(id), next);
        await this.index.updateIndex((idx) => {
          const filtered = idx.filter((m) => m.id !== id);
          filtered.push(next);
          return filtered;
        });
        await appendJsonl(this.paths.messagesTranscriptPath, {
          op: 'upsert',
          message: next,
        });
        byId.set(id, next);
        changed += 1;
      }

      return changed;
    });
  }

  private async withInboxTransitionLock<T>(recipient: string, work: () => Promise<T>): Promise<T> {
    const previous = this.inboxTransitionLocks.get(recipient) ?? Promise.resolve();
    let releaseCurrent: (() => void) | undefined;
    const current = new Promise<void>((resolve) => {
      releaseCurrent = resolve;
    });
    const tail = previous.then(() => current);
    this.inboxTransitionLocks.set(recipient, tail);

    await previous;
    try {
      return await work();
    } finally {
      releaseCurrent?.();
      if (this.inboxTransitionLocks.get(recipient) === tail) {
        this.inboxTransitionLocks.delete(recipient);
      }
    }
  }

  private async readFromTranscript(): Promise<Message[]> {
    const records = await readJsonl<MessageTranscriptEntry>(this.paths.messagesTranscriptPath);
    if (records.length === 0) {
      const fallback = await this.index.readIndex();
      return fallback
        .filter((m): m is Message => m !== null)
        .sort((a, b) => a.created_at.localeCompare(b.created_at));
    }

    const byId = new Map<string, Message>();
    for (const record of records) {
      if (!record) continue;

      if ('op' in record && record.op === 'upsert') {
        byId.set(record.message.id, record.message);
        continue;
      }

      if ('op' in record && record.op === 'delete') {
        byId.delete(record.id);
        continue;
      }

      byId.set(record.id, record);
    }

    return [...byId.values()].sort((a, b) => a.created_at.localeCompare(b.created_at));
  }
}

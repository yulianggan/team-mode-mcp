/**
 * Message domain model.
 *
 * Canonical transcript event with routing intent + routing result.
 * Stored once and delivered to recipients derived by policy.
 */

export type MessageKind = 'user_input' | 'dispatch' | 'progress' | 'completion' | 'review' | 'system';

export type AudiencePolicy = 'explicit' | 'mention_only' | 'broadcast' | 'handoff';

export type DeliveryStatus = 'pending' | 'partial' | 'success' | 'failed';

export interface DeliveryDrop {
  role: string;
  reason: string;
}

export interface Message {
  id: string;
  room_id: 'main';
  thread_id?: string;
  sender: string;
  visibility: string[];
  mentions: string[];
  kind: MessageKind;
  subject?: string;
  body: string;
  correlation_id?: string;
  created_at: string;
  audience_policy: AudiencePolicy;
  mirror_policy: 'always';
  effective_recipients: string[];
  effective_visibility_reason: string[];
  delivered_to: string[];
  dropped_for: DeliveryDrop[];
  delivery_status: DeliveryStatus;
  read_by?: string[];
  acked_by?: string[];
  team_id?: string;
  reply_to?: string;
  expires_at?: string;
}

export interface InboxItem {
  message: Message;
  status: 'unread' | 'read' | 'acked';
}

export interface InboxCount {
  unread: number;
  read: number;
  acked: number;
  total: number;
}

export interface CreateMessageInput {
  sender?: string;
  room_id?: 'main';
  visibility?: string[];
  mentions?: string[];
  kind?: MessageKind;
  subject?: string;
  body: string;
  correlation_id?: string;
  thread_id?: string;
  audience_policy?: AudiencePolicy;
  mirror_policy?: 'always';
  ttl_ms?: number;
  team_id?: string;
  reply_to?: string;
}

/** Maximum TTL: 7 days */
export const MAX_MESSAGE_TTL_MS = 7 * 24 * 60 * 60 * 1000;

/** Default TTL: 24 hours */
export const DEFAULT_MESSAGE_TTL_MS = 24 * 60 * 60 * 1000;

/**
 * Team domain model.
 *
 * A Team groups agents with a lead for coordinated work.
 * Teams share a task pool and enable broadcast messaging.
 */

export type TeamStatus = 'active' | 'paused' | 'disbanded';

export interface TeamMember {
  /** Unique member id */
  id: string;
  /** Human-readable display name */
  name: string;
  /** @-handle for mention routing (e.g. "@backend-dev") */
  handle: string;
  /** Capability label visible in CLI/MCP output */
  role_label: string;
  /** Membership kind: lead or member */
  kind: 'lead' | 'member';
  /** Current agent status */
  status: 'idle' | 'running' | 'error' | 'disabled' | 'unknown';
  /** ISO-8601 timestamp when member joined */
  joined_at: string;
}

export interface Team {
  id: string;
  name: string;
  description?: string;
  status: TeamStatus;
  members: TeamMember[];
  task_pool: string[];
  lead_agent_id: string;
  created_at: string;
  updated_at: string;
  config: TeamConfig;
}

export interface TeamConfig {
  max_concurrent_tasks?: number;
  auto_claim: boolean;
  message_ttl_ms?: number;
}

export interface CreateTeamInput {
  name: string;
  description?: string;
  lead_agent_id: string;
  member_agent_ids?: string[];
  config?: Partial<TeamConfig>;
}

export const DEFAULT_TEAM_CONFIG: TeamConfig = {
  auto_claim: true,
  message_ttl_ms: 24 * 60 * 60 * 1000,
};

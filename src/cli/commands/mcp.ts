/**
 * `orch mcp` — minimal MCP tool surface for Team Mode v1.
 *
 * Exposes only atomic capabilities:
 * team/member/room/inbox/thread.
 */

import type { Command } from 'commander';
import type { LightContainer } from '../../container.js';
import { InvalidArgumentsError } from '../../domain/errors.js';
import type { MessageKind } from '../../domain/message.js';
import { printSuccess, dim, formatDurationSince, printTable } from '../output.js';

function parseIds(value: string | undefined): string[] {
  if (!value) return [];
  return value.split(',').map((x) => x.trim()).filter((x) => x.length > 0);
}

function parseOptionalInt(value: string | undefined): number | undefined {
  if (!value) return undefined;
  const parsed = parseInt(value, 10);
  return Number.isNaN(parsed) ? undefined : parsed;
}

function parseOptionalKind(value: string | undefined): MessageKind | undefined {
  if (!value) return undefined;
  const kind = value.trim();
  if (kind === 'user_input' || kind === 'dispatch' || kind === 'progress' || kind === 'completion' || kind === 'review' || kind === 'system') {
    return kind;
  }
  return undefined;
}

export function registerMcpCommand(program: Command, container: LightContainer): void {
  const mcp = program
    .command('mcp')
    .description('Minimal Team Mode MCP tool surface (v1)');

  // team_*
  mcp
    .command('team_create <name>')
    .description('Create a team')
    .requiredOption('--lead <agent-id>', 'Lead agent ID')
    .option('--members <ids>', 'Comma-separated member agent IDs')
    .option('-d, --description <desc>', 'Team description')
    .option('--no-auto-claim', 'Disable auto-claiming')
    .action(async (name: string, opts) => {
      const team = await container.teamService.create({
        name,
        description: opts.description,
        lead_agent_id: opts.lead,
        member_agent_ids: parseIds(opts.members),
        config: { auto_claim: opts.autoClaim !== false },
      });

      if (container.context.json) {
        console.log(JSON.stringify(team, null, 2));
      } else if (container.context.quiet) {
        console.log(team.id);
      } else {
        printSuccess(`team_create -> ${team.id}`);
      }
    });

  mcp
    .command('team_get <team-id>')
    .description('Get team by id')
    .action(async (teamId: string) => {
      const team = await container.teamService.get(teamId);
      if (container.context.json) {
        console.log(JSON.stringify(team, null, 2));
      } else {
        console.log(`\n  ${team.id} ${dim(team.name)} status=${team.status} lead=${team.lead_agent_id}\n`);
      }
    });

  mcp
    .command('team_list')
    .description('List teams')
    .action(async () => {
      const teams = await container.teamService.list();
      if (container.context.json) {
        console.log(JSON.stringify(teams, null, 2));
        return;
      }
      if (teams.length === 0) {
        console.log(dim('\n  No teams.\n'));
        return;
      }
      const headers = ['ID', 'NAME', 'STATUS', 'LEAD', 'MEMBERS'];
      const rows = teams.map((t) => [
        t.id,
        t.name,
        t.status,
        t.lead_agent_id,
        String(t.members.length),
      ]);
      console.log();
      printTable(headers, rows);
      console.log();
    });

  mcp
    .command('team_delete <team-id>')
    .description('Disband a team')
    .action(async (teamId: string) => {
      await container.teamService.disband(teamId);
      if (container.context.json) {
        console.log(JSON.stringify({ ok: true, team_id: teamId }, null, 2));
      } else {
        printSuccess(`team_delete -> ${teamId}`);
      }
    });

  // member_*
  mcp
    .command('member_add <team-id> <agent-id>')
    .description('Add member into team')
    .action(async (teamId: string, agentId: string) => {
      const team = await container.teamService.join(teamId, agentId);
      if (container.context.json) {
        console.log(JSON.stringify(team, null, 2));
      } else {
        printSuccess(`member_add -> ${agentId}`);
      }
    });

  mcp
    .command('member_remove <team-id> <agent-id>')
    .description('Remove member from team')
    .action(async (teamId: string, agentId: string) => {
      const team = await container.teamService.leave(teamId, agentId);
      if (container.context.json) {
        console.log(JSON.stringify(team, null, 2));
      } else {
        printSuccess(`member_remove -> ${agentId}`);
      }
    });

  mcp
    .command('member_update <team-id> <agent-id>')
    .description('Update member capability assignment (v1 supports set-lead operation)')
    .option('--set-lead', 'Assign this member as lead')
    .action(async (teamId: string, agentId: string, opts) => {
      if (!opts.setLead) {
        const team = await container.teamService.get(teamId);
        const member = team.members.find((m) => m.id === agentId);
        if (!member) {
          throw new InvalidArgumentsError(`Member not found in team: ${agentId}`);
        }
        if (container.context.json) {
          console.log(JSON.stringify(member, null, 2));
        } else {
          printSuccess(`member_update -> no-op for ${agentId}`);
        }
        return;
      }

      const team = await container.teamService.setLead(teamId, agentId);
      if (container.context.json) {
        console.log(JSON.stringify(team, null, 2));
      } else {
        printSuccess(`member_update -> set_lead=${agentId}`);
      }
    });

  mcp
    .command('member_list <team-id>')
    .description('List team members')
    .action(async (teamId: string) => {
      const team = await container.teamService.get(teamId);
      if (container.context.json) {
        console.log(JSON.stringify(team.members, null, 2));
        return;
      }
      if (team.members.length === 0) {
        console.log(dim('\n  No members.\n'));
        return;
      }
      const headers = ['ID', 'KIND', 'JOINED'];
      const rows = team.members.map((m) => [
        m.id,
        m.kind,
        formatDurationSince(m.joined_at),
      ]);
      console.log();
      printTable(headers, rows);
      console.log();
    });

  mcp
    .command('member_get <team-id> <agent-id>')
    .description('Get one member from team')
    .action(async (teamId: string, agentId: string) => {
      const team = await container.teamService.get(teamId);
      const member = team.members.find((m) => m.id === agentId);
      if (!member) {
        throw new InvalidArgumentsError(`Member not found in team: ${agentId}`);
      }
      if (container.context.json) {
        console.log(JSON.stringify(member, null, 2));
      } else {
        console.log(`\n  ${member.id} kind=${member.kind} joined=${member.joined_at}\n`);
      }
    });

  // room_*
  mcp
    .command('room_post_message <body>')
    .description('Post one message into main room')
    .requiredOption('--from <sender>', 'Sender identity')
    .option('--team <team-id>', 'Team context for mention validation')
    .option('--kind <kind>', 'Message kind (dispatch/progress/completion/review/system/user_input)')
    .option('--subject <subject>', 'Message subject')
    .option('--thread <thread-id>', 'Thread id')
    .option('--reply-to <message-id>', 'Reply-to message id')
    .option('--mentions <ids>', 'Comma-separated mentions')
    .option('--visibility <ids>', 'Comma-separated visibility intent')
    .option('--ttl <ms>', 'TTL in milliseconds')
    .action(async (body: string, opts) => {
      const messages = await container.messageService.send({
        sender: opts.from,
        room_id: 'main',
        kind: parseOptionalKind(opts.kind),
        subject: opts.subject,
        body,
        thread_id: opts.thread,
        reply_to: opts.replyTo,
        mentions: parseIds(opts.mentions),
        visibility: parseIds(opts.visibility),
        team_id: opts.team,
        ttl_ms: parseOptionalInt(opts.ttl),
      });

      if (container.context.json) {
        console.log(JSON.stringify(messages, null, 2));
      } else if (container.context.quiet) {
        console.log(messages[0]?.id ?? '');
      } else {
        printSuccess(`room_post_message -> ${messages[0]?.id}`);
      }
    });

  mcp
    .command('room_read_messages')
    .description('Read room transcript in main room')
    .option('--room <room-id>', 'Room id (v1 only supports main)')
    .option('--thread <thread-id>', 'Filter by thread id')
    .option('--recipient <agent-id>', 'Filter to one recipient visibility')
    .option('--limit <n>', 'Max items (default: 50)')
    .option('--offset <n>', 'Skip first N items')
    .action(async (opts) => {
      const roomId = (opts.room ?? 'main') as 'main';
      if (roomId !== 'main') {
        throw new InvalidArgumentsError('Only main room is supported in v1');
      }

      const offset = Math.max(0, parseOptionalInt(opts.offset) ?? 0);
      const limit = Math.max(1, parseOptionalInt(opts.limit) ?? 50);
      let messages = await container.messageService.listAll();

      messages = messages.filter((m) => m.room_id === 'main');
      if (opts.thread) {
        messages = messages.filter((m) => m.thread_id === opts.thread);
      }
      if (opts.recipient) {
        messages = messages.filter((m) => m.effective_recipients.includes(opts.recipient));
      }

      const paged = messages.slice(offset, offset + limit);

      if (container.context.json) {
        console.log(JSON.stringify(paged, null, 2));
      } else {
        const headers = ['ID', 'FROM', 'KIND', 'THREAD', 'RECIPIENTS', 'SENT'];
        const rows = paged.map((m) => [
          m.id,
          m.sender,
          m.kind,
          m.thread_id ?? '-',
          String(m.effective_recipients.length),
          formatDurationSince(m.created_at),
        ]);
        console.log();
        printTable(headers, rows);
        console.log(`\n  ${paged.length} message(s)\n`);
      }
    });

  mcp
    .command('room_list')
    .description('List rooms (v1 fixed room model)')
    .action(async () => {
      const rooms = [{ id: 'main', kind: 'system', status: 'active' }];
      if (container.context.json) {
        console.log(JSON.stringify(rooms, null, 2));
      } else {
        console.log('\n  main\n');
      }
    });

  // inbox_*
  mcp
    .command('inbox_peek <agent-id>')
    .description('Peek inbox projection')
    .option('--limit <n>', 'Max number of messages (default: 50)')
    .option('--offset <n>', 'Skip first N messages')
    .option('--thread <thread-id>', 'Filter by thread')
    .action(async (agentId: string, opts) => {
      const items = await container.messageService.peekInbox(agentId, {
        limit: parseOptionalInt(opts.limit),
        offset: parseOptionalInt(opts.offset),
        threadId: opts.thread,
      });

      if (container.context.json) {
        console.log(JSON.stringify(items, null, 2));
      } else {
        console.log(`\n  ${items.length} item(s)\n`);
      }
    });

  mcp
    .command('inbox_read <agent-id> <message-ids>')
    .description('Mark inbox items as read')
    .action(async (agentId: string, messageIds: string) => {
      const changed = await container.messageService.readInbox(agentId, parseIds(messageIds));
      if (container.context.json) {
        console.log(JSON.stringify({ changed }, null, 2));
      } else {
        printSuccess(`inbox_read -> changed=${changed}`);
      }
    });

  mcp
    .command('inbox_ack <agent-id> <message-ids>')
    .description('Acknowledge inbox items')
    .action(async (agentId: string, messageIds: string) => {
      const changed = await container.messageService.ackInbox(agentId, parseIds(messageIds));
      if (container.context.json) {
        console.log(JSON.stringify({ changed }, null, 2));
      } else {
        printSuccess(`inbox_ack -> changed=${changed}`);
      }
    });

  mcp
    .command('inbox_count <agent-id>')
    .description('Count inbox statuses')
    .option('--thread <thread-id>', 'Filter by thread')
    .action(async (agentId: string, opts) => {
      const counts = await container.messageService.countInbox(agentId, {
        threadId: opts.thread,
      });
      if (container.context.json) {
        console.log(JSON.stringify(counts, null, 2));
      } else {
        console.log(`\n  unread=${counts.unread} read=${counts.read} acked=${counts.acked} total=${counts.total}\n`);
      }
    });

  // thread_*
  mcp
    .command('thread_read <agent-id> <thread-id>')
    .description('Read one thread via inbox projection')
    .option('--limit <n>', 'Max number of messages (default: 50)')
    .option('--offset <n>', 'Skip first N messages')
    .action(async (agentId: string, threadId: string, opts) => {
      const items = await container.messageService.peekInbox(agentId, {
        limit: parseOptionalInt(opts.limit),
        offset: parseOptionalInt(opts.offset),
        threadId,
      });

      if (container.context.json) {
        console.log(JSON.stringify(items, null, 2));
      } else {
        console.log(`\n  ${items.length} item(s)\n`);
      }
    });

  mcp
    .command('thread_reply <agent-id> <thread-id> <body>')
    .description('Reply in a thread')
    .option('--team <team-id>', 'Team context for mention validation')
    .option('--kind <kind>', 'Message kind')
    .option('--subject <subject>', 'Message subject')
    .option('--reply-to <message-id>', 'Reply-to message id')
    .option('--mentions <ids>', 'Comma-separated mentions')
    .option('--visibility <ids>', 'Comma-separated visibility intent')
    .option('--ttl <ms>', 'TTL in milliseconds')
    .action(async (agentId: string, threadId: string, body: string, opts) => {
      const messages = await container.messageService.send({
        sender: agentId,
        room_id: 'main',
        thread_id: threadId,
        kind: parseOptionalKind(opts.kind),
        subject: opts.subject,
        body,
        reply_to: opts.replyTo,
        mentions: parseIds(opts.mentions),
        visibility: parseIds(opts.visibility),
        team_id: opts.team,
        ttl_ms: parseOptionalInt(opts.ttl),
      });

      if (container.context.json) {
        console.log(JSON.stringify(messages, null, 2));
      } else if (container.context.quiet) {
        console.log(messages[0]?.id ?? '');
      } else {
        printSuccess(`thread_reply -> ${messages[0]?.id}`);
      }
    });
}

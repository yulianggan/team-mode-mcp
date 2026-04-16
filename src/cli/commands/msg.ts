/**
 * `orch msg` — inter-agent messaging commands.
 */

import type { Command } from 'commander';
import type { LightContainer } from '../../container.js';
import { printSuccess, printTable, dim, formatDurationSince } from '../output.js';

function parseIds(value: string): string[] {
  return value.split(',').map((x) => x.trim()).filter((x) => x.length > 0);
}

export function registerMsgCommand(program: Command, container: LightContainer): void {
  const msg = program
    .command('msg')
    .description('Inter-agent messaging');

  msg
    .command('send <to-agent-id> <body>')
    .description('Deprecated: use mentions (e.g. @member) with orch msg broadcast')
    .action(async () => {
      throw new Error('msg send is deprecated. Use orch msg broadcast "... @agent_id" for formal dispatch.');
    });

  msg
    .command('broadcast <body>')
    .description('Send a message using mentions (formal dispatch uses @member)')
    .option('-s, --subject <subject>', 'Message subject')
    .option('--from <agent-id>', 'Sender agent ID (default: cli)')
    .option('--team <team-id>', 'Team context for validating mentioned members')
    .option('--ttl <ms>', 'TTL in milliseconds')
    .action(async (body: string, opts) => {

      const messages = await container.messageService.send({
        sender: opts.from ?? 'cli',
        kind: 'dispatch',
        subject: opts.subject ?? '',
        body,
        ttl_ms: opts.ttl ? parseInt(opts.ttl, 10) : undefined,
        team_id: opts.team,
      });
      if (container.context.json) {
        console.log(JSON.stringify(messages, null, 2));
      } else if (container.context.quiet) {
        console.log(messages.map((m) => m.id).join('\n'));
      } else {
        printSuccess(`Message sent: ${messages[0]?.id}`);
      }
    });

  msg
    .command('inbox <agent-id>')
    .description('Show inbox projection for an agent')
    .option('--limit <n>', 'Max number of messages (default: 50)')
    .option('--offset <n>', 'Skip first N messages')
    .option('--thread <thread-id>', 'Filter by thread')
    .action(async (agentId: string, opts) => {

      const items = await container.messageService.peekInbox(agentId, {
        limit: opts.limit ? parseInt(opts.limit, 10) : undefined,
        offset: opts.offset ? parseInt(opts.offset, 10) : undefined,
        threadId: opts.thread,
      });
      if (container.context.json) {
        console.log(JSON.stringify(items, null, 2));
        return;
      }
      if (items.length === 0) {
        console.log(dim('\n  No inbox items.\n'));
        return;
      }
      console.log();
      for (const item of items) {
        const m = item.message;
        const statusTag = item.status.toUpperCase();
        console.log(`  [${statusTag}] ${dim(m.id)} from ${m.sender}${m.subject ? ` — ${m.subject}` : ''}`);
        console.log(`  ${m.body}`);
        console.log();
      }
    });

  msg
    .command('inbox-read <agent-id> <message-ids>')
    .description('Mark inbox items as read (comma-separated ids)')
    .action(async (agentId: string, messageIds: string) => {
      const ids = parseIds(messageIds);
      const changed = await container.messageService.readInbox(agentId, ids);
      if (container.context.json) {
        console.log(JSON.stringify({ changed }, null, 2));
      } else {
        printSuccess(`Marked as read: ${changed}`);
      }
    });

  msg
    .command('inbox-ack <agent-id> <message-ids>')
    .description('Ack inbox items (comma-separated ids)')
    .action(async (agentId: string, messageIds: string) => {
      const ids = parseIds(messageIds);
      const changed = await container.messageService.ackInbox(agentId, ids);
      if (container.context.json) {
        console.log(JSON.stringify({ changed }, null, 2));
      } else {
        printSuccess(`Acked: ${changed}`);
      }
    });

  msg
    .command('inbox-count <agent-id>')
    .description('Count inbox items by status')
    .option('--thread <thread-id>', 'Filter by thread')
    .action(async (agentId: string, opts) => {
      const stats = await container.messageService.countInbox(agentId, { threadId: opts.thread });
      if (container.context.json) {
        console.log(JSON.stringify(stats, null, 2));
      } else {
        console.log(`\n  unread=${stats.unread} read=${stats.read} acked=${stats.acked} total=${stats.total}\n`);
      }
    });

  msg
    .command('list')
    .description('List all messages')
    .option('--agent <agent-id>', 'Filter by agent (sent or received)')
    .action(async (opts) => {

      let messages;
      if (opts.agent) {
        messages = await container.messageService.listForAgent(opts.agent);
      } else {
        messages = await container.messageService.listAll();
      }
      if (container.context.json) {
        console.log(JSON.stringify(messages, null, 2));
        return;
      }
      if (messages.length === 0) {
        console.log(dim('\n  No messages.\n'));
        return;
      }
      const headers = ['ID', 'FROM', 'TO', 'KIND', 'DELIVERY', 'SENT'];
      const rows = messages.map((m) => [
        m.id,
        m.sender,
        m.effective_recipients.join(',') || '*',
        m.kind,
        m.delivery_status,
        formatDurationSince(m.created_at),
      ]);
      console.log();
      printTable(headers, rows);
      console.log(`\n  ${messages.length} message(s)\n`);
    });
}

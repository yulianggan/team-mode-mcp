import type { Command } from 'commander';
import type { LightContainer } from '../../container.js';
import { TeamModeMcpRuntime } from '../../infrastructure/mcp/team-mode-mcp-runtime.js';

const HEADER_SEPARATOR = '\r\n\r\n';

export type McpLogLevel = 'INFO' | 'ERROR';
export type McpLogger = (level: McpLogLevel, message: string) => void;

function makeLogger(verbose: boolean): McpLogger {
  return (level: McpLogLevel, message: string) => {
    if (!verbose && level !== 'ERROR') return;
    process.stderr.write(`[MCP] ${new Date().toISOString()} ${level} ${message}\n`);
  };
}

export function encodeMcpStdioMessage(payload: Record<string, unknown>): Buffer {
  const body = Buffer.from(JSON.stringify(payload), 'utf8');
  const header = Buffer.from(`Content-Length: ${body.length}${HEADER_SEPARATOR}`, 'utf8');
  return Buffer.concat([header, body]);
}

function tryExtractMcpStdioMessage(buffer: Buffer): { message: Record<string, unknown> | null; rest: Buffer; protocolError: boolean } {
  const headerEnd = buffer.indexOf(HEADER_SEPARATOR);
  if (headerEnd === -1) {
    return { message: null, rest: buffer, protocolError: false };
  }

  const headerText = buffer.subarray(0, headerEnd).toString('utf8');
  const lines = headerText.split('\r\n');
  const contentLengthLine = lines.find((line) => line.toLowerCase().startsWith('content-length:'));
  if (!contentLengthLine) {
    return { message: null, rest: buffer.subarray(headerEnd + HEADER_SEPARATOR.length), protocolError: true };
  }

  const rawLength = contentLengthLine.slice('content-length:'.length).trim();
  const contentLength = parseInt(rawLength, 10);
  if (!Number.isFinite(contentLength) || contentLength < 0) {
    return { message: null, rest: buffer.subarray(headerEnd + HEADER_SEPARATOR.length), protocolError: true };
  }

  const bodyStart = headerEnd + HEADER_SEPARATOR.length;
  const bodyEnd = bodyStart + contentLength;
  if (buffer.length < bodyEnd) {
    return { message: null, rest: buffer, protocolError: false };
  }

  const body = buffer.subarray(bodyStart, bodyEnd);
  const rest = buffer.subarray(bodyEnd);

  try {
    const payload = JSON.parse(body.toString('utf8')) as Record<string, unknown>;
    return { message: payload, rest, protocolError: false };
  } catch {
    return { message: null, rest, protocolError: true };
  }
}

export function registerMcpServerCommand(program: Command, container: LightContainer): void {
  const mcp = program
    .command('mcp-server')
    .description('Run Team Mode MCP JSON-RPC runtime over stdio');

  mcp
    .command('stdio')
    .description('Start MCP server using stdio transport')
    .option('--verbose', 'Log all requests and responses to stderr (default: errors only)')
    .action(async (opts: { verbose?: boolean }) => {
      const log = makeLogger(opts.verbose === true);
      const runtime = new TeamModeMcpRuntime(container, log);
      let buffer = Buffer.alloc(0);
      let processing = Promise.resolve();

      log('INFO', `server starting, pid=${process.pid}, cwd=${process.cwd()}`);

      const processBufferedMessages = async (): Promise<void> => {
        while (true) {
          const extracted = tryExtractMcpStdioMessage(buffer);
          buffer = Buffer.from(extracted.rest);

          if (extracted.protocolError) {
            log('ERROR', `parse error, discarding ${buffer.length} bytes`);
            const parseError = {
              jsonrpc: '2.0',
              id: null,
              error: { code: -32700, message: 'Parse error' },
            };
            process.stdout.write(encodeMcpStdioMessage(parseError));
            continue;
          }

          if (!extracted.message) {
            break;
          }

          const reqId = extracted.message['id'] ?? null;
          const reqMethod = typeof extracted.message['method'] === 'string' ? extracted.message['method'] : '(unknown)';
          log('INFO', `req method=${reqMethod} id=${String(reqId)}`);

          try {
            const response = await runtime.handleRequest(extracted.message);
            if (!response) continue;
            const resError = response['error'] as { code?: number; message?: string } | undefined;
            if (resError) {
              log('ERROR', `res id=${String(reqId)} error=${String(resError.code)} ${resError.message ?? ''}`);
            } else {
              log('INFO', `res id=${String(reqId)} ok`);
            }
            process.stdout.write(encodeMcpStdioMessage(response));
          } catch (error) {
            const message = error instanceof Error ? error.message : String(error);
            log('ERROR', `res id=${String(reqId)} error=-32000 ${message}`);
            const runtimeError = {
              jsonrpc: '2.0',
              id: null,
              error: { code: -32000, message },
            };
            process.stdout.write(encodeMcpStdioMessage(runtimeError));
          }
        }
      };

      process.stdin.on('data', (chunk: Buffer) => {
        log('INFO', `stdin chunk, bytes=${chunk.length}`);
        buffer = Buffer.concat([buffer, chunk]);
        processing = processing.then(processBufferedMessages, processBufferedMessages);
      });

      process.stdin.on('end', () => {
        log('INFO', 'stdin ended, shutting down');
      });

      process.stdin.resume();
    });
}

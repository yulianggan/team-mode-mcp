import type { Command } from 'commander';
import type { LightContainer } from '../../container.js';
import { TeamModeMcpRuntime } from '../../infrastructure/mcp/team-mode-mcp-runtime.js';

const HEADER_SEPARATOR = '\r\n\r\n';

export type McpLogLevel = 'INFO' | 'ERROR';
export type McpLogger = (level: McpLogLevel, message: string) => void;

export type McpFraming = 'ndjson' | 'lsp';

function makeLogger(verbose: boolean): McpLogger {
  return (level: McpLogLevel, message: string) => {
    if (!verbose && level !== 'ERROR') return;
    process.stderr.write(`[MCP] ${new Date().toISOString()} ${level} ${message}\n`);
  };
}

export function encodeMcpStdioMessage(payload: Record<string, unknown>, framing: McpFraming = 'lsp'): Buffer {
  const body = Buffer.from(JSON.stringify(payload), 'utf8');
  if (framing === 'ndjson') {
    return Buffer.concat([body, Buffer.from('\n', 'utf8')]);
  }
  const header = Buffer.from(`Content-Length: ${body.length}${HEADER_SEPARATOR}`, 'utf8');
  return Buffer.concat([header, body]);
}

function detectFraming(buffer: Buffer): McpFraming | null {
  for (let i = 0; i < buffer.length; i += 1) {
    const byte = buffer[i];
    if (byte === 0x20 || byte === 0x09 || byte === 0x0a || byte === 0x0d) continue;
    if (byte === 0x7b) return 'ndjson';
    return 'lsp';
  }
  return null;
}

function tryExtractNdjsonMessage(buffer: Buffer): { message: Record<string, unknown> | null; rest: Buffer; protocolError: boolean } {
  const newlineIdx = buffer.indexOf(0x0a);
  if (newlineIdx === -1) {
    return { message: null, rest: buffer, protocolError: false };
  }
  const line = buffer.subarray(0, newlineIdx).toString('utf8').trim();
  const rest = buffer.subarray(newlineIdx + 1);
  if (line.length === 0) {
    return { message: null, rest, protocolError: false };
  }
  try {
    const payload = JSON.parse(line) as Record<string, unknown>;
    return { message: payload, rest, protocolError: false };
  } catch {
    return { message: null, rest, protocolError: true };
  }
}

function tryExtractLspMessage(buffer: Buffer): { message: Record<string, unknown> | null; rest: Buffer; protocolError: boolean } {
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

export function tryExtractMcpStdioMessage(buffer: Buffer, framing: McpFraming): { message: Record<string, unknown> | null; rest: Buffer; protocolError: boolean } {
  return framing === 'ndjson' ? tryExtractNdjsonMessage(buffer) : tryExtractLspMessage(buffer);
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
      let framing: McpFraming | null = null;

      log('INFO', `server starting, pid=${process.pid}, cwd=${process.cwd()}`);

      const writeError = (id: unknown, code: number, message: string): void => {
        const errorPayload = { jsonrpc: '2.0', id: id ?? null, error: { code, message } };
        process.stdout.write(encodeMcpStdioMessage(errorPayload, framing ?? 'lsp'));
      };

      const processBufferedMessages = async (): Promise<void> => {
        while (true) {
          if (framing === null) {
            framing = detectFraming(buffer);
            if (framing === null) break;
            log('INFO', `framing detected: ${framing}`);
          }

          const extracted = tryExtractMcpStdioMessage(buffer, framing);
          buffer = Buffer.from(extracted.rest);

          if (extracted.protocolError) {
            log('ERROR', `parse error, discarding ${buffer.length} bytes`);
            writeError(null, -32700, 'Parse error');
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
            process.stdout.write(encodeMcpStdioMessage(response, framing));
          } catch (error) {
            const message = error instanceof Error ? error.message : String(error);
            log('ERROR', `res id=${String(reqId)} error=-32000 ${message}`);
            writeError(null, -32000, message);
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

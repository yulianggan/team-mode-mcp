import { describe, expect, it } from 'vitest';
import { encodeMcpStdioMessage } from '../../../src/cli/commands/mcp-server.js';

function decode(buffer: Buffer): { header: string; body: string } {
  const sep = '\r\n\r\n';
  const idx = buffer.indexOf(sep);
  const header = buffer.subarray(0, idx).toString('utf8');
  const body = buffer.subarray(idx + sep.length).toString('utf8');
  return { header, body };
}

describe('mcp-server stdio framing', () => {
  it('encodes JSON-RPC response with Content-Length framing', () => {
    const payload = {
      jsonrpc: '2.0',
      id: 1,
      result: {
        protocolVersion: '2024-11-05',
      },
    };

    const framed = encodeMcpStdioMessage(payload);
    const parsed = decode(framed);

    expect(parsed.header).toMatch(/^Content-Length: \d+$/);
    expect(JSON.parse(parsed.body)).toEqual(payload);
  });

  it('uses utf8 byte length in Content-Length', () => {
    const payload = {
      jsonrpc: '2.0',
      id: 2,
      result: {
        text: '中文',
      },
    };

    const framed = encodeMcpStdioMessage(payload);
    const parsed = decode(framed);
    const expectedLength = Buffer.from(parsed.body, 'utf8').length;
    expect(parsed.header).toBe(`Content-Length: ${expectedLength}`);
  });
});

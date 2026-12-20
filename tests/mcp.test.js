// tests/mcp.test.js
import { StdioServerTransport } from '@modelcontextprotocol/server/stdio';
import assert from 'node:assert';
import { PassThrough } from 'node:stream';
import { createInterface } from 'node:readline';
import { after, before, describe, it } from 'node:test';
import { z } from 'zod';
import { ToolServer, UserError } from '../dist/mcp.js';

describe('ToolServer', () => {
  const stdin = new PassThrough();
  const stdout = new PassThrough();
  const pending = new Map();
  let handle;
  let nextId = 0;
  let received;

  const send = (message) => stdin.write(JSON.stringify({ jsonrpc: '2.0', ...message }) + '\n');
  const request = (method, params) => new Promise((resolve) => {
    const id = ++nextId;
    pending.set(id, resolve);
    send({ id, method, params });
  });
  const call = async (name, args) => (await request('tools/call', { name, arguments: args })).result;

  before(async () => {
    createInterface({ input: stdout }).on('line', (line) => {
      const message = JSON.parse(line);
      pending.get(message.id)?.(message);
    });
    const server = new ToolServer({ name: 'test', version: '1.0.0' });
    const parameters = z.object({ text: z.string(), times: z.number().optional().default(2) });
    server.addTool({
      name: 'echo', description: 'Echo', parameters,
      execute: async (args, { log }) => {
        received = args;
        log.info('called');
        return args.text.repeat(args.times);
      },
    });
    server.addTool({
      name: 'denied', description: 'Expected failure', parameters: z.object({}),
      execute: async () => { throw new UserError('Permission denied.'); },
    });
    server.addTool({
      name: 'broken', description: 'Unexpected failure', parameters: z.object({}),
      execute: async () => { throw new Error('socket closed'); },
    });
    handle = server.start({ transport: new StdioServerTransport(stdin, stdout) });
    await request('initialize', {
      protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'test', version: '1' },
    });
    send({ method: 'notifications/initialized' });
  });
  after(() => handle.close());

  it('tells the model which fields it may leave out', async () => {
    const { tools } = (await request('tools/list', {})).result;
    const echo = tools.find((tool) => tool.name === 'echo');
    assert.deepStrictEqual(echo.inputSchema.required, ['text']);
    assert.strictEqual(echo.inputSchema.properties.times.default, 2);
  });

  it('returns the tool text and fills in defaults', async () => {
    assert.deepStrictEqual(await call('echo', { text: 'ab' }), { content: [{ type: 'text', text: 'abab' }] });
  });

  it('never runs a tool with invalid arguments', async () => {
    received = undefined;
    const result = await call('echo', { text: 5 });
    assert.strictEqual(result.isError, true);
    assert.match(result.content[0].text, /text/);
    assert.strictEqual(received, undefined);
  });

  it('passes an expected failure on as is, so the user can act on it', async () => {
    const result = await call('denied', {});
    assert.deepStrictEqual(result, { content: [{ type: 'text', text: 'Permission denied.' }], isError: true });
  });

  it('names the tool when a failure was not expected', async () => {
    const result = await call('broken', {});
    assert.strictEqual(result.isError, true);
    assert.strictEqual(result.content[0].text, "Tool 'broken' execution failed: socket closed");
  });
});

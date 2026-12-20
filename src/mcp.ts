// src/mcp.ts
import { McpServer } from '@modelcontextprotocol/server';
import { serveStdio, type ServeStdioOptions } from '@modelcontextprotocol/server/stdio';
import type { z } from 'zod';

/** An expected failure: its message reaches the client as is. */
export class UserError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'UserError';
  }
}

// stdout carries the protocol, so every log line goes to stderr.
const log = {
  debug: (message: string, context?: unknown) => write('debug', message, context),
  info: (message: string, context?: unknown) => write('info', message, context),
  warn: (message: string, context?: unknown) => write('warn', message, context),
  error: (message: string, context?: unknown) => write('error', message, context),
};

function write(level: string, message: string, context?: unknown) {
  if (context === undefined) console.error(`[${level}] ${message}`);
  else console.error(`[${level}] ${message}`, context);
}

interface Tool<Schema extends z.ZodType> {
  name: string;
  description: string;
  parameters: Schema;
  execute: (args: z.output<Schema>, context: { log: typeof log }) => Promise<string>;
}

export class ToolServer {
  private tools: Tool<any>[] = [];

  constructor(private info: { name: string; version: string }) {}

  addTool<Schema extends z.ZodType>(tool: Tool<Schema>) {
    this.tools.push(tool);
  }

  start(options?: ServeStdioOptions) {
    return serveStdio(() => this.createServer(), options);
  }

  private createServer() {
    const server = new McpServer(this.info);
    for (const tool of this.tools) {
      server.registerTool(
        tool.name,
        { description: tool.description, inputSchema: tool.parameters },
        async (args: unknown) => {
          try {
            return { content: [{ type: 'text' as const, text: await tool.execute(args, { log }) }] };
          } catch (error) {
            const message = error instanceof Error ? error.message : String(error);
            const text = error instanceof UserError ? message : `Tool '${tool.name}' execution failed: ${message}`;
            return { content: [{ type: 'text' as const, text }], isError: true };
          }
        }
      );
    }
    return server;
  }
}

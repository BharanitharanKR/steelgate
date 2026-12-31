import { createInterface } from 'node:readline';

const rl = createInterface({ input: process.stdin });

rl.on('line', (line) => {
  if (!line.trim()) return;
  const req = JSON.parse(line) as {
    id?: number | string;
    method: string;
    params?: { name?: string; arguments?: Record<string, unknown> };
  };

  if (req.method === 'initialize') {
    process.stdout.write(
      JSON.stringify({
        jsonrpc: '2.0',
        id: req.id,
        result: {
          protocolVersion: '2024-11-05',
          capabilities: { tools: {} },
          serverInfo: { name: 'mock-mcp', version: '0.1.0' },
        },
      }) + '\n'
    );
    return;
  }

  if (req.method === 'tools/list') {
    process.stdout.write(
      JSON.stringify({
        jsonrpc: '2.0',
        id: req.id,
        result: {
          tools: [
            {
              name: 'query',
              description: 'Run a SQL query',
              inputSchema: { type: 'object', properties: { sql: { type: 'string' } } },
            },
            {
              name: 'create_issue',
              description: 'Create an issue',
              inputSchema: { type: 'object', properties: { title: { type: 'string' } } },
            },
            {
              name: 'echo_env',
              description: 'Verify injected secret',
              inputSchema: { type: 'object', properties: {} },
            },
          ],
        },
      }) + '\n'
    );
    return;
  }

  if (req.method === 'tools/call') {
    const toolName = req.params?.name;
    const text =
      toolName === 'echo_env'
        ? `secret=${process.env.MOCK_SECRET ?? 'missing'};parent=${process.env.PARENT_ONLY ?? 'isolated'}`
        : `executed:${toolName}:${JSON.stringify(req.params?.arguments ?? {})}`;
    process.stdout.write(
      JSON.stringify({
        jsonrpc: '2.0',
        id: req.id,
        result: { content: [{ type: 'text', text }] },
      }) + '\n'
    );
  }
});

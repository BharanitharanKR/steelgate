import { createInterface } from 'node:readline';

const notes = new Map<string, { id: string; title: string; body: string }>([
  ['1', { id: '1', title: 'Welcome to SteelGate', body: 'All tool calls pass through policy checks.' }],
]);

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
          serverInfo: { name: 'demo-notes-mcp', version: '0.1.0' },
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
            { name: 'list_notes', description: 'List all notes', inputSchema: { type: 'object', properties: {} } },
            {
              name: 'create_note',
              description: 'Create a note',
              inputSchema: {
                type: 'object',
                properties: { id: { type: 'string' }, title: { type: 'string' }, body: { type: 'string' } },
                required: ['id', 'title'],
              },
            },
            {
              name: 'delete_note',
              description: 'Delete a note by ID',
              inputSchema: { type: 'object', properties: { id: { type: 'string' } }, required: ['id'] },
            },
          ],
        },
      }) + '\n'
    );
    return;
  }

  if (req.method === 'tools/call') {
    const name = req.params?.name;
    const args = req.params?.arguments ?? {};
    let payload: unknown = { ok: false };

    if (name === 'list_notes') {
      payload = [...notes.values()];
    } else if (name === 'create_note') {
      const id = String(args.id ?? Date.now());
      const note = { id, title: String(args.title ?? 'Untitled'), body: String(args.body ?? '') };
      notes.set(id, note);
      payload = note;
    } else if (name === 'delete_note') {
      payload = { deleted: notes.delete(String(args.id)) };
    }

    process.stdout.write(
      JSON.stringify({
        jsonrpc: '2.0',
        id: req.id,
        result: { content: [{ type: 'text', text: JSON.stringify(payload) }] },
      }) + '\n'
    );
  }
});

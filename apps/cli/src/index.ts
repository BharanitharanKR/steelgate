#!/usr/bin/env node
import { existsSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { generateMasterKey } from '@steelgate/crypto';

function printHelp(): void {
  console.log(`SteelGate CLI (v0.1.0)

Usage:
  steelgate init [--dir <path>]           Create a local .env with a fresh 256-bit master key
  steelgate connect <url> --token <tok>   Bridge stdio MCP clients (Cursor/Claude) to a SteelGate URL
  steelgate health [url]                  Check gateway health (default: http://127.0.0.1:4310)
  steelgate logs [url] [--limit 20]       Print recent redacted tool call audit logs
  steelgate approve <id> [url]            Approve a pending HITL tool call request
  steelgate reject <id> [url]             Reject a pending HITL tool call request
  steelgate tail [url]                    Stream live SSE gateway events in the terminal
  steelgate kill-switch <on|off> [url]    Toggle the global emergency kill switch
`);
}

function runInit(args: string[]): void {
  const dirFlagIdx = args.indexOf('--dir');
  const targetDir = dirFlagIdx >= 0 && args[dirFlagIdx + 1] ? args[dirFlagIdx + 1] : '.';
  const envPath = resolve(targetDir, '.env');

  if (existsSync(envPath)) {
    console.log(`[steelgate] ${envPath} already exists; leaving untouched.`);
    return;
  }

  const masterKey = generateMasterKey();
  const content = [
    'PORT=4310',
    'HOST=127.0.0.1',
    `STEELGATE_MASTER_KEY=${masterKey}`,
    'STEELGATE_DB_PATH=./data/steelgate.db',
    '',
  ].join('\n');
  writeFileSync(envPath, content, { mode: 0o600 });
  console.log(`[steelgate] Initialized ${envPath} with a fresh AES-256-GCM master key.`);
}

async function runHealth(url = 'http://127.0.0.1:4310'): Promise<void> {
  const res = await fetch(`${url.replace(/\/+$/, '')}/health`);
  const body = await res.json();
  console.log(JSON.stringify(body, null, 2));
  if (!res.ok) process.exit(1);
}

async function runConnect(args: string[]): Promise<void> {
  const endpointUrl = args[0];
  const tokenIdx = args.indexOf('--token');
  const token = (tokenIdx >= 0 ? args[tokenIdx + 1] : undefined) ?? process.env.STEELGATE_TOKEN;

  if (!endpointUrl || !token) {
    console.error('Usage: steelgate connect <endpoint-url> --token <sg_live_...>');
    process.exit(1);
  }

  const rl = createInterface({ input: process.stdin });
  for await (const line of rl) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    try {
      const res = await fetch(endpointUrl, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: trimmed,
      });
      const text = await res.text();
      if (text.trim()) {
        process.stdout.write(text.trim() + '\n');
      }
    } catch (err) {
      const msg = (err as Error).message;
      process.stdout.write(
        JSON.stringify({
          jsonrpc: '2.0',
          id: null,
          error: { code: -32000, message: `SteelGate bridge error: ${msg}` },
        }) + '\n'
      );
    }
  }
}

async function runLogs(args: string[]): Promise<void> {
  const limitIdx = args.indexOf('--limit');
  const limit = limitIdx >= 0 && args[limitIdx + 1] ? Number(args[limitIdx + 1]) : 20;
  const url = args.find((a) => a.startsWith('http')) ?? 'http://127.0.0.1:4310';
  const res = await fetch(`${url.replace(/\/+$/, '')}/api/logs?limit=${limit}`);
  const body = await res.json();
  console.log(JSON.stringify(body, null, 2));
}

async function runKillSwitch(args: string[]): Promise<void> {
  const mode = args[0];
  if (mode !== 'on' && mode !== 'off') {
    console.error('Usage: steelgate kill-switch <on|off> [url]');
    process.exit(1);
  }
  const url = args.find((a) => a.startsWith('http')) ?? 'http://127.0.0.1:4310';
  const res = await fetch(`${url.replace(/\/+$/, '')}/api/kill-switch`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      active: mode === 'on',
      reason: mode === 'on' ? 'Activated via steelgate CLI' : 'Cleared via steelgate CLI',
    }),
  });
  const body = await res.json();
  console.log(JSON.stringify(body, null, 2));
}

async function runResolve(status: 'approved' | 'rejected', args: string[]): Promise<void> {
  const id = args[0];
  if (!id) {
    console.error(`Usage: steelgate ${status === 'approved' ? 'approve' : 'reject'} <approval-id> [url]`);
    process.exit(1);
  }
  const url = args.find((a) => a.startsWith('http')) ?? 'http://127.0.0.1:4310';
  const res = await fetch(`${url.replace(/\/+$/, '')}/api/approvals/${id}/resolve`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ status, reviewer: 'cli' }),
  });
  console.log(JSON.stringify(await res.json(), null, 2));
  if (!res.ok) process.exit(1);
}

async function runTail(args: string[]): Promise<void> {
  const url = args.find((a) => a.startsWith('http')) ?? 'http://127.0.0.1:4310';
  const res = await fetch(`${url.replace(/\/+$/, '')}/api/events`);
  if (!res.ok || !res.body) {
    console.error(`Failed to connect to SSE stream: HTTP ${res.status}`);
    process.exit(1);
  }
  const decoder = new TextDecoder();
  for await (const chunk of res.body) {
    process.stdout.write(decoder.decode(chunk, { stream: true }));
  }
}

const [, , command, ...rest] = process.argv;

if (!command || command === '--help' || command === '-h') {
  printHelp();
} else if (command === 'init') {
  runInit(rest);
} else if (command === 'health') {
  await runHealth(rest[0]);
} else if (command === 'connect') {
  await runConnect(rest);
} else if (command === 'logs') {
  await runLogs(rest);
} else if (command === 'approve') {
  await runResolve('approved', rest);
} else if (command === 'reject') {
  await runResolve('rejected', rest);
} else if (command === 'tail') {
  await runTail(rest);
} else if (command === 'kill-switch') {
  await runKillSwitch(rest);
} else {
  console.error(`Unknown command: ${command}`);
  printHelp();
  process.exit(1);
}

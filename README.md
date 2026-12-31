# SteelGate

> **The open-source MCP & AI Tool Gateway.** Aggregate, authorize, observe, and govern every tool call your AI agents make.

Modern AI agents (Claude Desktop, Cursor, custom agentic apps) connect to dozens of MCP servers, internal REST APIs, and databases. **SteelGate** puts a single zero-trust control plane in front of all of them.

## Core Capabilities

- **Unified MCP Aggregation:** Expose multiple `stdio`, remote HTTP/SSE, and OpenAPI tools behind one namespaced endpoint (`github__create_issue`, `postgres__query`).
- **Encrypted Secret Vault:** Agents authenticate with scoped SteelGate Bearer tokens (`sg_live_...`). Raw upstream API keys and DB credentials stay AES-256-GCM encrypted on the server.
- **Deterministic Policy Engine:** Enforce `allow`, `deny`, and `require_approval` rules with tool glob patterns, SQL/argument guards, and rate limits.
- **Human-in-the-Loop (HITL) Approvals & Kill Switch:** Pause risky tool calls until a human approves or rejects them, with a global emergency kill switch.
- **Live Observability:** Real-time SSE stream of tool calls, latency, policy verdicts, and redacted audit logs.

## Architecture

```text
AI Clients (Cursor / Claude / Agents)
        │  MCP (HTTP / SSE / stdio bridge)
        ▼
┌─────────────────────────────────────────┐
│             SteelGate Core              │
│  Virtual Endpoints ─▶ Policy Engine     │
│        │                    │           │
│   Secret Vault       HITL Approval      │
│        │                    │           │
│   Audit Logs (SSE)   Upstream Manager   │
└─────────────────────────────────────────┘
        │          │              │
        ▼          ▼              ▼
   stdio MCP   Remote MCP   OpenAPI Adapter
```

## Monorepo Layout

- `apps/gateway` — Core MCP proxy, router, policy guard, HITL approval manager, and SSE stream
- `apps/cli` — `steelgate` CLI for init, local start, and stdio bridging
- `apps/web` — Next.js observability & policy dashboard
- `packages/shared` — Shared Zod schemas, MCP types, and config contracts
- `packages/crypto` — AES-256-GCM secret vault & API key utilities
- `packages/policy-engine` — Policy evaluator, argument guards, and rate limiter
- `packages/db` — Persistence layer & audit log store

## Quickstart

```bash
node scripts/link-workspaces.mjs
node --conditions=development apps/cli/src/index.ts init
node --conditions=development apps/gateway/src/index.ts
# Open http://127.0.0.1:4310 for the Control Plane Dashboard
```

## Key HTTP &amp; Observability Endpoints

- `GET /` — Built-in Control Plane UI (Live Inspector, HITL Approvals, Tool Playground, Secret Vault, Policies)
- `POST /mcp/:slug` — Virtual MCP endpoint (`Authorization: Bearer sg_live_...`)
- `GET /api/events` — Real-time Server-Sent Events stream
- `GET /api/tools` / `POST /api/tools/toggle` / `POST /api/tools/invoke` — Tool catalog &amp; playground
- `GET /api/metrics` &amp; `GET /metrics` — JSON analytics &amp; Prometheus OpenMetrics
- `GET /api/logs/export?format=jsonl|csv` — Redacted audit log export

## License

[Apache-2.0](./LICENSE)

import type { ServerResponse } from 'node:http';

export type GatewayEventType =
  | 'tool_call'
  | 'approval_required'
  | 'approval_resolved'
  | 'kill_switch';

export interface GatewayEvent {
  type: GatewayEventType;
  timestamp: string;
  data: unknown;
}

/**
 * Lightweight SSE event bus for streaming live gateway activity to the dashboard.
 */
export class GatewayEventBus {
  private readonly clients = new Set<ServerResponse>();

  subscribe(res: ServerResponse): () => void {
    res.writeHead(200, {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-cache',
      Connection: 'keep-alive',
    });
    res.write(`event: connected\ndata: ${JSON.stringify({ ok: true })}\n\n`);
    this.clients.add(res);
    return () => {
      this.clients.delete(res);
    };
  }

  emit(type: GatewayEventType, data: unknown): void {
    const payload: GatewayEvent = {
      type,
      timestamp: new Date().toISOString(),
      data,
    };
    const frame = `event: ${type}\ndata: ${JSON.stringify(payload)}\n\n`;
    for (const client of this.clients) {
      if (!client.writableEnded) {
        client.write(frame);
      } else {
        this.clients.delete(client);
      }
    }
  }

  closeAll(): void {
    for (const client of this.clients) {
      if (!client.writableEnded) {
        client.end();
      }
    }
    this.clients.clear();
  }
}

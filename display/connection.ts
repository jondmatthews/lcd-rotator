import type { Scheduler } from './rotation.ts';
import type { ClientMessage, ServerMessage } from '../shared/protocol.ts';

const MAX_QUEUE = 200;

export function backoffMs(attempt: number): number {
  return Math.min(30_000, 1000 * 2 ** attempt);
}

/**
 * The server's WebSocket address, with the ticket it asks for: iCUE's browser opens WebSockets with Origin "null", as
 * any website's sandboxed iframe can, so the server wants proof that we could read from it first.
 */
export async function socketUrl(serverUrl: string, fetchImpl: typeof fetch = (...a) => fetch(...a)): Promise<string> {
  const url = `${serverUrl.replace(/^http/, 'ws')}/ws`;
  try {
    const r = await fetchImpl(`${serverUrl}/api/ws-ticket`, { cache: 'no-store', signal: AbortSignal.timeout(5000) });
    const { ticket } = await r.json() as { ticket?: unknown };
    if (r.ok && typeof ticket === 'string') return `${url}?ticket=${encodeURIComponent(ticket)}`;
  } catch { /* the server is down, or older: try without */ }
  return url;
}

interface ConnectionOpts {
  /** the address, or how to get it (asked before every attempt) */
  url: string | (() => Promise<string>);
  sched: Scheduler;
  WebSocketImpl?: typeof WebSocket;
  onOpen(): void;
  onMessage(m: ServerMessage): void;
  onClose?(): void;
}

function parseServerMessage(raw: unknown): ServerMessage | null {
  let v: unknown;
  try { v = JSON.parse(String(raw)); } catch { return null; }
  if (typeof v !== 'object' || v === null) return null;
  const t = (v as { t?: unknown }).t;
  if (t === 'config' && typeof (v as { config?: unknown }).config === 'object') return v as ServerMessage;
  if (t === 'command' && typeof (v as { command?: unknown }).command === 'object') return v as ServerMessage;
  return null;
}

// WebSocket client that reconnects with backoff and queues outgoing messages while down.
// onOpen runs before the queue is flushed, so a hello sent there always goes first.
export class Connection {
  private opts: ConnectionOpts;
  private ws: WebSocket | null = null;
  private queue: string[] = [];
  private attempt = 0;
  private closed = false;
  private isConnected = false;
  private retryTimer: unknown = null;

  constructor(opts: ConnectionOpts) { this.opts = opts; }

  get connected(): boolean { return this.isConnected; }

  start(): void {
    this.closed = false;
    this.open();
  }

  send(m: ClientMessage): void {
    const data = JSON.stringify(m);
    if (this.isConnected && this.ws) {
      try { this.ws.send(data); return; } catch { /* fall through to queue */ }
    }
    this.queue.push(data);
    if (this.queue.length > MAX_QUEUE) this.queue.splice(0, this.queue.length - MAX_QUEUE);
  }

  close(): void {
    this.closed = true;
    if (this.retryTimer !== null) this.opts.sched.clearTimeout(this.retryTimer);
    this.retryTimer = null;
    const ws = this.ws;
    this.ws = null;
    this.isConnected = false;
    try { ws?.close(); } catch { /* ignore */ }
  }

  private open(): void {
    if (this.closed) return;
    const { url } = this.opts;
    if (typeof url === 'string') { this.connect(url); return; }
    url().then((u) => { if (!this.closed && !this.ws) this.connect(u); }, () => this.scheduleReconnect());
  }

  private connect(url: string): void {
    const Impl = this.opts.WebSocketImpl ?? WebSocket;
    let ws: WebSocket;
    try {
      ws = new Impl(url);
    } catch {
      this.scheduleReconnect();
      return;
    }
    this.ws = ws;
    ws.onopen = () => {
      if (this.ws !== ws) return;
      this.attempt = 0;
      this.isConnected = true;
      this.opts.onOpen();
      const pending = this.queue;
      this.queue = [];
      for (const d of pending) ws.send(d);
    };
    ws.onmessage = (e: MessageEvent) => {
      if (this.ws !== ws) return;
      const m = parseServerMessage(e.data);
      if (m) this.opts.onMessage(m);
    };
    ws.onerror = () => { /* close follows */ };
    ws.onclose = () => {
      if (this.ws !== ws) return;
      this.ws = null;
      this.isConnected = false;
      this.opts.onClose?.();
      this.scheduleReconnect();
    };
  }

  private scheduleReconnect(): void {
    if (this.closed) return;
    const delay = backoffMs(this.attempt++);
    this.retryTimer = this.opts.sched.setTimeout(() => { this.retryTimer = null; this.open(); }, delay);
  }
}

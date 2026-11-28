import type http from 'node:http';
import type { Duplex } from 'node:stream';
import { WebSocketServer, WebSocket } from 'ws';
import type { Store } from './store.ts';
import {
  parseClientMessage,
  type BootPath, type Command, type LogLevel, type Role, type SensorInfo, type ServerMessage, type VideoPos,
} from '../shared/protocol.ts';

export interface LogEntry { at: number; role: Role; level: LogLevel; msg: string; data?: unknown }
export interface ClientInfo {
  id: number; role: Role; displayVersion: string; loaderVersion: string; bootPath: BootPath;
  viewport: [number, number]; connectedAt: number;
}
export interface CurrentStatus { role: Role; slideId: string | null; paused: boolean; fpsLimit: number | null; videoId: string | null; video: VideoPos | null; at: number }
export interface Hub {
  handleUpgrade(req: http.IncomingMessage, socket: Duplex, head: Buffer): void;
  broadcastConfig(): void;
  sendCommand(c: Command): number;
  clients(): ClientInfo[];
  current(): CurrentStatus | null;
  catalog(): SensorInfo[];
  /** latest live reading per sensor id, as reported by the LCD */
  sensorValues(): Record<string, string>;
  logs(since?: number): LogEntry[];
  close(): void;
}

// heartbeatMs: every this often each client is pinged; one that didn't answer the previous ping is
// dropped. Without it, an LCD that vanished without closing its socket (sleep, network drop) stays
// listed, and its last status keeps being reported, until TCP gives up hours later.
// currentDisplayVersion: when given, a display that says hello with a different (non-"dev")
// version is told to reload so it picks up the current bundle (e.g. after running a cached copy).
export function createHub(opts: {
  store: Store;
  logLimit?: number;
  heartbeatMs?: number;
  currentDisplayVersion?: () => string | null;
  onCatalog?: (sensors: SensorInfo[], role: Role) => void;
}): Hub {
  const logLimit = opts.logLimit ?? 2000;
  const wss = new WebSocketServer({ noServer: true });
  const registered = new Map<WebSocket, ClientInfo>();
  let nextId = 1;
  let current: CurrentStatus | null = null;
  let currentFrom: WebSocket | null = null;   // the client whose status `current` holds
  let catalog: SensorInfo[] = [];
  const liveValues: Record<string, string> = {};   // latest sensor readings from the LCD
  const logs: LogEntry[] = [];

  function addLog(entry: LogEntry): void {
    logs.push(entry);
    if (logs.length > logLimit) logs.splice(0, logs.length - logLimit);
    const line = `[${entry.role}] ${entry.level} ${entry.msg}`;
    (entry.level === 'error' ? console.error : console.log)(entry.data === undefined ? line : `${line} ${JSON.stringify(entry.data)}`);
  }

  const hasDevice = () => [...registered.values()].some((c) => c.role === 'device');
  // device is authoritative; a desktop browser counts only when no device is connected.
  const authoritative = (role: Role) => role === 'device' || (role === 'browser' && !hasDevice());

  function send(ws: WebSocket, m: ServerMessage): void {
    if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(m));
  }

  const alive = new WeakMap<WebSocket, boolean>();
  const heartbeat = setInterval(() => {
    for (const ws of wss.clients) {
      if (alive.get(ws) === false) { ws.terminate(); continue; }   // 'close' follows and unregisters it
      alive.set(ws, false);
      try { ws.ping(); } catch { /* closing anyway */ }
    }
  }, opts.heartbeatMs ?? 30_000);
  heartbeat.unref();

  wss.on('connection', (ws) => {
    alive.set(ws, true);
    ws.on('pong', () => alive.set(ws, true));
    ws.on('message', (data) => {
      const msg = parseClientMessage(String(data));
      const info = registered.get(ws);
      if (!msg) {
        addLog({ at: Date.now(), role: info?.role ?? 'browser', level: 'warn', msg: 'hub: invalid message', data: String(data).slice(0, 200) });
        return;
      }
      if (msg.t === 'hello') {
        registered.set(ws, {
          id: info?.id ?? nextId++, role: msg.role, displayVersion: msg.displayVersion, loaderVersion: msg.loaderVersion,
          bootPath: msg.bootPath, viewport: msg.viewport, connectedAt: Date.now(),
        });
        send(ws, { t: 'config', config: opts.store.getConfig() });
        const want = opts.currentDisplayVersion?.();
        if (want && msg.displayVersion !== 'dev' && msg.displayVersion !== want) {
          addLog({ at: Date.now(), role: msg.role, level: 'info', msg: `hub: display ${msg.displayVersion} is outdated (${want}); reloading` });
          send(ws, { t: 'command', command: { name: 'reload' } });
        }
        return;
      }
      if (!info) return;
      switch (msg.t) {
        case 'status':
          if (authoritative(info.role)) {
            current = { role: info.role, slideId: msg.slideId, paused: msg.paused, fpsLimit: msg.fpsLimit, videoId: msg.videoId, video: msg.video, at: Date.now() };
            currentFrom = ws;
          }
          break;
        case 'sensorCatalog':
          if (authoritative(info.role)) {
            catalog = msg.sensors;
            try {
              opts.onCatalog?.(msg.sensors, info.role);
            } catch (err) {
              // A store error here must never take down the server that drives the LCD.
              addLog({ at: Date.now(), role: info.role, level: 'error', msg: `hub: handling sensor catalog failed: ${err instanceof Error ? err.message : String(err)}` });
            }
          }
          break;
        case 'sensorValues':
          if (authoritative(info.role)) Object.assign(liveValues, msg.values);
          break;
        case 'log': {
          const entry: LogEntry = { at: Date.now(), role: info.role, level: msg.level, msg: msg.msg };
          if (msg.data !== undefined) entry.data = msg.data;
          addLog(entry);
          break;
        }
      }
    });
    const gone = () => {
      registered.delete(ws);
      if (currentFrom === ws) { current = null; currentFrom = null; }   // don't report a screen nobody is showing
    };
    ws.on('close', gone);
    ws.on('error', gone);
  });

  return {
    handleUpgrade(req, socket, head) {
      wss.handleUpgrade(req, socket, head, (ws) => wss.emit('connection', ws, req));
    },
    broadcastConfig() {
      const config = opts.store.getConfig();
      for (const ws of registered.keys()) send(ws, { t: 'config', config });
    },
    sendCommand(command) {
      let n = 0;
      for (const ws of registered.keys()) {
        if (ws.readyState === WebSocket.OPEN) { send(ws, { t: 'command', command }); n++; }
      }
      return n;
    },
    clients: () => [...registered.values()],
    current: () => current,
    catalog: () => catalog,
    sensorValues: () => ({ ...liveValues }),
    logs: (since) => (since === undefined ? [...logs] : logs.filter((l) => l.at > since)),
    close() {
      clearInterval(heartbeat);
      for (const ws of wss.clients) ws.terminate();
      wss.close();
    },
  };
}

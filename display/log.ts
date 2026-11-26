import type { ClientMessage, LogLevel } from '../shared/protocol.ts';

export interface Logger {
  debug(msg: string, data?: unknown): void;
  info(msg: string, data?: unknown): void;
  warn(msg: string, data?: unknown): void;
  error(msg: string, data?: unknown): void;
}

// Errors don't survive JSON.stringify; turn them into plain objects first.
function plain(data: unknown): unknown {
  if (data instanceof Error) return { name: data.name, message: data.message, stack: data.stack };
  return data;
}

export function createLogger(send: (m: ClientMessage) => void, now: () => number): Logger {
  const emit = (level: LogLevel) => (msg: string, data?: unknown) => {
    (console[level] ?? console.log)(`[rotator] ${msg}`, ...(data === undefined ? [] : [data]));
    const m: ClientMessage = { t: 'log', level, msg, at: now() };
    if (data !== undefined) m.data = plain(data);
    try { send(m); } catch { /* never let logging throw */ }
  };
  return { debug: emit('debug'), info: emit('info'), warn: emit('warn'), error: emit('error') };
}

export function captureGlobalErrors(win: Window, log: Logger): void {
  win.addEventListener('error', (e: ErrorEvent) => {
    log.error(e.message || 'error', { source: e.filename, line: e.lineno, stack: e.error?.stack });
  });
  win.addEventListener('unhandledrejection', (e: PromiseRejectionEvent) => {
    log.error('unhandledrejection', { reason: e.reason instanceof Error ? plain(e.reason) : String(e.reason) });
  });
}

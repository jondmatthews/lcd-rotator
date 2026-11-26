import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import type { AppConfig } from './config.ts';
import type { BundleSource } from './bundle.ts';
import type { Hub } from './hub.ts';
import { StoreError, type Store } from './store.ts';
import { parseCommand, type Prefs, type SlideInstance } from '../shared/protocol.ts';

const MAX_BODY = 1024 * 1024;
const DEV_CONTROL = path.join(import.meta.dirname, 'dev-control.html');

class HttpError extends Error {
  status: number;
  constructor(status: number, message: string) { super(message); this.status = status; }
}

function cors(res: http.ServerResponse): void {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, PATCH, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', '*');
  res.setHeader('Access-Control-Allow-Private-Network', 'true');
}

function sendJson(res: http.ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(body));
}

function readJson(req: http.IncomingMessage): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    req.on('data', (c: Buffer) => {
      size += c.length;
      if (size > MAX_BODY) { reject(new HttpError(413, 'body too large')); req.resume(); return; }
      chunks.push(c);
    });
    req.on('end', () => {
      if (size > MAX_BODY) return;
      try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8'))); } catch { reject(new HttpError(400, 'invalid JSON')); }
    });
    req.on('error', reject);
  });
}

const ROOT_HTML = `<!DOCTYPE html><html><head><meta charset="utf-8"><title>LCD Rotator</title></head>
<body style="font:16px system-ui;margin:2rem"><h1>LCD Rotator</h1><ul>
<li><a href="/dev">Dev control page</a></li>
<li><a href="/widget/lcd-rotator.icuewidget">Download the iCUE widget</a></li>
<li><a href="/api/state">State (JSON)</a></li></ul></body></html>`;

// Runs the display in a desktop browser at the LCD's size, without the widget loader.
const DISPLAY_DEV_HTML = `<!DOCTYPE html><html><head><meta charset="utf-8"><title>LCD Rotator - display (dev)</title>
<style>html,body{margin:0;background:#222}#app{width:1256px;height:696px;margin:24px auto;box-shadow:0 0 0 1px #444}</style>
</head><body><div id="app"></div>
<script>window.__rotatorBoot = { path: 'dev', serverUrl: location.origin, loaderVersion: 'none' };</script>
<script src="/display/display.js"></script></body></html>`;

export function createServer(opts: { config: AppConfig; store: Store; hub: Hub; bundle: BundleSource }): http.Server {
  const { config, store, hub, bundle } = opts;

  async function route(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    const url = new URL(req.url ?? '/', 'http://x');
    const key = `${req.method} ${url.pathname}`;
    switch (key) {
      case 'GET /':
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        return void res.end(ROOT_HTML);
      case 'GET /dev':
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
        return void res.end(fs.readFileSync(DEV_CONTROL));
      case 'GET /display/dev.html':
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
        return void res.end(DISPLAY_DEV_HTML);
      case 'GET /display/manifest.json': {
        const b = bundle.current();
        if (!b) throw new HttpError(503, 'display bundle not built');
        return sendJson(res, 200, { version: b.version, url: `/display/display.js?v=${b.version}` });
      }
      case 'GET /display/display.js': {
        const b = bundle.current();
        if (!b) throw new HttpError(503, 'display bundle not built');
        res.writeHead(200, { 'Content-Type': 'text/javascript; charset=utf-8', 'Cache-Control': 'no-store' });
        return void res.end(b.code);
      }
      case 'GET /widget/lcd-rotator.icuewidget': {
        let data: Buffer;
        try { data = fs.readFileSync(config.widgetPackagePath); } catch { throw new HttpError(404, 'widget not packaged yet (npm run package:widget)'); }
        res.writeHead(200, {
          'Content-Type': 'application/octet-stream',
          'Content-Disposition': 'attachment; filename="lcd-rotator.icuewidget"',
          'Content-Length': data.length,
        });
        return void res.end(data);
      }
      case 'GET /api/state':
        return sendJson(res, 200, {
          config: store.getConfig(), clients: hub.clients(), current: hub.current(),
          displayVersion: bundle.current()?.version ?? null,
        });
      case 'PUT /api/slides': {
        const config2 = store.setSlides((await readJson(req)) as SlideInstance[]);
        hub.broadcastConfig();
        return sendJson(res, 200, config2);
      }
      case 'PATCH /api/prefs': {
        const body = await readJson(req);
        if (typeof body !== 'object' || body === null || Array.isArray(body)) throw new HttpError(400, 'prefs must be an object');
        const config2 = store.patchPrefs(body as Partial<Prefs>);
        hub.broadcastConfig();
        return sendJson(res, 200, config2);
      }
      case 'POST /api/commands': {
        const cmd = parseCommand(await readJson(req));
        if (!cmd) throw new HttpError(400, 'invalid command');
        return sendJson(res, 200, { reached: hub.sendCommand(cmd) });
      }
      case 'GET /api/logs': {
        const since = url.searchParams.get('since');
        return sendJson(res, 200, hub.logs(since === null ? undefined : Number(since)));
      }
      case 'GET /api/sensors':
        return sendJson(res, 200, hub.catalog());
      default:
        throw new HttpError(404, 'not found');
    }
  }

  const server = http.createServer((req, res) => {
    cors(res);
    if (req.method === 'OPTIONS') { res.writeHead(204); res.end(); return; }
    route(req, res).catch((e: unknown) => {
      const status = e instanceof HttpError ? e.status : e instanceof StoreError ? 400 : 500;
      if (status === 500) console.error(e);
      if (!res.headersSent) sendJson(res, status, { error: e instanceof Error ? e.message : String(e) });
      else res.end();
    });
  });
  server.on('upgrade', (req, socket, head) => {
    if (new URL(req.url ?? '/', 'http://x').pathname === '/ws') hub.handleUpgrade(req, socket, head);
    else socket.destroy();
  });
  return server;
}

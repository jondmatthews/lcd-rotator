// Settings → Integrations: the UniFi console's address and API keys, and an optional NASA key. Keys are
// write-only: reads give only their last 4 characters. Everything lives server-side (store secrets).
import type http from 'node:http';
import type { Store } from './store.ts';
import { HttpError, readJson, sendJson } from './http-util.ts';

export const DEFAULT_UNIFI_HOST = '192.168.0.1';
const KEYS = ['unifiNetworkKey', 'unifiProtectKey', 'nasaKey'] as const;
const KEY_RE = /^[A-Za-z0-9._~+/=-]{8,512}$/;
const HOST_RE = /^[A-Za-z0-9.-]{1,253}(:\d{1,5})?$/;

export interface IntegrationsDeps {
  store: Store;
  /** Check UniFi with the saved settings (Settings → Test connection). */
  testUnifi?(): Promise<unknown>;
}

export const unifiHost = (store: Store) => store.secret('unifiHost') ?? DEFAULT_UNIFI_HOST;

export async function handleIntegrations(req: http.IncomingMessage, res: http.ServerResponse, url: URL, d: IntegrationsDeps): Promise<boolean> {
  const { store } = d;
  if (url.pathname === '/api/integrations/unifi/test' && req.method === 'POST') {
    if (!d.testUnifi) throw new HttpError(404, 'not available');
    sendJson(res, 200, await d.testUnifi());
    return true;
  }
  if (url.pathname !== '/api/integrations') return false;
  const view = () => ({
    unifiHost: unifiHost(store),
    ...Object.fromEntries(KEYS.map((k) => [k, store.secret(k)?.slice(-4) ?? null])),
  });
  if (req.method === 'GET') { sendJson(res, 200, view()); return true; }
  if (req.method !== 'PUT') throw new HttpError(405, 'method not allowed');
  const body = await readJson(req) as Record<string, unknown> | null;
  if (typeof body !== 'object' || body === null || Array.isArray(body)) throw new HttpError(400, 'settings must be an object');
  const changes: [string, string | null][] = [];
  if ('unifiHost' in body) {
    const h = typeof body.unifiHost === 'string' ? body.unifiHost.trim() : '';
    if (h === '') changes.push(['unifiHost', null]);
    else if (!HOST_RE.test(h)) throw new HttpError(400, 'the UniFi address should look like 192.168.0.1 (an address or host name, no http://)');
    else changes.push(['unifiHost', h]);
  }
  for (const k of KEYS) {
    if (!(k in body)) continue;
    const v = body[k];
    if (v === null) { changes.push([k, null]); continue; }
    const key = typeof v === 'string' ? v.trim() : '';
    if (!KEY_RE.test(key)) throw new HttpError(400, "that doesn't look like an API key");
    changes.push([k, key]);
  }
  // A new console address never inherits the keys: they would be sent to whatever answers there.
  const newHost = changes.find(([k]) => k === 'unifiHost');
  if (newHost && (newHost[1] ?? DEFAULT_UNIFI_HOST) !== unifiHost(store)) {
    for (const k of ['unifiNetworkKey', 'unifiProtectKey']) if (!changes.some(([c]) => c === k)) changes.push([k, null]);
  }
  for (const [k, v] of changes) store.setSecret(k, v);
  sendJson(res, 200, view());
  return true;
}

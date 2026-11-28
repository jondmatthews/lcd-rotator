// Jon's UniFi console (Plan 5): the official local Integration APIs for Network and Protect, at
// https://<host>/proxy/<app>/integration/v1/..., authenticated with an API key per app. The console uses a
// self-signed certificate, so that check is skipped for this host only (the request is made with its own
// agent, never the global one).
import https from 'node:https';

export type UnifiApp = 'network' | 'protect';
export type UnifiRequest = (o: { host: string; path: string; key: string; accept?: string }) =>
  Promise<{ status: number; body: Buffer; contentType: string }>;

export class UnifiError extends Error {
  readonly kind: 'nokey' | 'auth' | 'network' | 'http';
  constructor(message: string, kind: UnifiError['kind']) { super(message); this.kind = kind; }
}

const TIMEOUT_MS = 8000;
const MAX_BYTES = 20 * 1024 * 1024;
const NAMES: Record<UnifiApp, string> = { network: 'Network', protect: 'Protect' };

/** The real request: HTTPS to the console, its self-signed certificate accepted, a timeout, a size cap. */
export const httpsRequest: UnifiRequest = (o) => new Promise((resolve, reject) => {
  const [hostname, port] = o.host.split(':');
  const req = https.request({
    hostname, port: port ? Number(port) : 443, path: o.path, method: 'GET',
    headers: { 'X-API-KEY': o.key, Accept: o.accept ?? 'application/json' },
    rejectUnauthorized: false, agent: false, timeout: TIMEOUT_MS,
  }, (res) => {
    const chunks: Buffer[] = [];
    let size = 0;
    res.on('data', (c: Buffer) => {
      size += c.length;
      if (size > MAX_BYTES) { req.destroy(new Error('response too large')); return; }
      chunks.push(c);
    });
    res.on('end', () => resolve({ status: res.statusCode ?? 0, body: Buffer.concat(chunks), contentType: String(res.headers['content-type'] ?? '') }));
    res.on('error', reject);
  });
  req.on('timeout', () => req.destroy(new Error('it took too long')));
  req.on('error', reject);
  req.end();
});

export interface Unifi {
  json(app: UnifiApp, path: string): Promise<unknown>;
  bytes(app: UnifiApp, path: string): Promise<{ body: Buffer; contentType: string }>;
}

export function createUnifi(o: { host(): string; key(app: UnifiApp): string | null; request?: UnifiRequest }): Unifi {
  const request = o.request ?? httpsRequest;
  async function get(app: UnifiApp, path: string, accept?: string) {
    const key = o.key(app);
    if (!key) throw new UnifiError(`Add a UniFi ${NAMES[app]} key in Settings`, 'nokey');
    const host = o.host();
    let r;
    try { r = await request({ host, path: `/proxy/${app}/integration/v1${path}`, key, accept }); }
    catch (e) { throw new UnifiError(`couldn't reach the UniFi console at ${host} (${e instanceof Error ? e.message : String(e)})`, 'network'); }
    if (r.status === 401 || r.status === 403) throw new UnifiError(`UniFi refused the ${NAMES[app]} key`, 'auth');
    if (r.status < 200 || r.status >= 300) throw new UnifiError(`UniFi ${NAMES[app]} answered HTTP ${r.status}`, 'http');
    return r;
  }
  return {
    async json(app, path) {
      const r = await get(app, path);
      try { return JSON.parse(r.body.toString('utf8')) as unknown; }
      catch { throw new UnifiError(`UniFi ${NAMES[app]} sent something unexpected`, 'http'); }
    },
    async bytes(app, path) {
      const r = await get(app, path, 'image/jpeg,image/*');
      if (!/^image\//i.test(r.contentType)) throw new UnifiError(`UniFi ${NAMES[app]} sent something that's not a picture`, 'http');
      return { body: r.body, contentType: r.contentType };
    },
  };
}

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);
/** A Network list response's items (`{ data: [...] }`) or a plain array. */
export const listOf = (v: unknown): Obj[] => (Array.isArray(v) ? v : isObj(v) && Array.isArray(v.data) ? v.data : []).filter(isObj);
/** A Network list response's total (`totalCount`), else its length. */
export const totalOf = (v: unknown): number => (isObj(v) && typeof v.totalCount === 'number' ? v.totalCount : listOf(v).length);

/** The first (usually only) Network site's id. */
export async function siteId(u: Unifi): Promise<string> {
  const id = listOf(await u.json('network', '/sites'))[0]?.id;
  if (typeof id !== 'string') throw new UnifiError('UniFi Network has no sites', 'http');
  return id;
}

/** Settings → Test connection: one line per app. */
export async function testUnifi(u: Unifi): Promise<{ network: { ok: boolean; text: string }; protect: { ok: boolean; text: string } }> {
  const network = await (async () => {
    try {
      const n = totalOf(await u.json('network', `/sites/${await siteId(u)}/clients?limit=1`));
      return { ok: true, text: `${n} client${n === 1 ? '' : 's'} connected` };
    } catch (e) { return { ok: false, text: e instanceof Error ? e.message : String(e) }; }
  })();
  const protect = await (async () => {
    try {
      const n = listOf(await u.json('protect', '/cameras')).length;
      return { ok: true, text: `${n} camera${n === 1 ? '' : 's'}` };
    } catch (e) { return { ok: false, text: e instanceof Error ? e.message : String(e) }; }
  })();
  return { network, protect };
}

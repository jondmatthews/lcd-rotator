// Camera (Plan 5): Jon's UniFi Protect cameras through the server. Lists them for the slide's settings and passes
// snapshots through, fetching each camera at most once a second whatever is watching (and one fetch for
// requests that arrive together).
import type { SlidePartContext, SlideServerPart } from '../../server/slide-servers.ts';
import { listOf, UnifiError } from '../../server/unifi.ts';

const ID_RE = /^[A-Za-z0-9_-]{1,64}$/;
const FRESH_MS = 1000;

export function createCameraServer(): SlideServerPart {
  let ctx: SlidePartContext | null = null;
  const shots = new Map<string, { at: number; body: Buffer; contentType: string }>();
  const inflight = new Map<string, Promise<{ body: Buffer; contentType: string }>>();
  const fail = (e: unknown) => ({ status: 502, body: { error: e instanceof UnifiError ? e.message : `camera unavailable: ${e instanceof Error ? e.message : String(e)}` } });

  return {
    type: 'unifi-camera',
    init(c) { ctx = c; },
    async handle(req) {
      if (!ctx || req.method !== 'GET') return { status: 404, body: { error: 'not found' } };
      if (req.path === '/cameras') {
        try {
          const cams = listOf(await ctx.unifi.json('protect', '/cameras'));
          return { status: 200, body: cams.filter((c) => typeof c.id === 'string').map((c) => ({
            value: c.id as string,
            label: `${typeof c.name === 'string' && c.name ? c.name : c.id}${c.state && c.state !== 'CONNECTED' ? ' (offline)' : ''}`,
          })) };
        } catch (e) { return fail(e); }
      }
      const m = /^\/snapshot\/([^/]+)$/.exec(req.path);
      if (!m) return { status: 404, body: { error: 'not found' } };
      let id: string;
      try { id = decodeURIComponent(m[1]!); } catch { return { status: 404, body: { error: 'not found' } }; }
      if (!ID_RE.test(id)) return { status: 404, body: { error: 'not found' } };
      const now = ctx.now();
      const hit = shots.get(id);
      if (hit && now - hit.at < FRESH_MS) return { status: 200, bytes: hit.body, contentType: hit.contentType };
      try {
        let p = inflight.get(id);
        if (!p) {
          p = ctx.unifi.bytes('protect', `/cameras/${encodeURIComponent(id)}/snapshot`).finally(() => inflight.delete(id));
          inflight.set(id, p);
        }
        const shot = await p;
        shots.set(id, { at: now, ...shot });
        return { status: 200, bytes: shot.body, contentType: shot.contentType };
      } catch (e) { return fail(e); }
    },
  };
}

export default createCameraServer();

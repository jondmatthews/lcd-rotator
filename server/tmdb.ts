// The Movie Database (TMDB) API: the three calls trailer feeds need. The key is passed per call so it
// lives in one place (the store) and is never written into a message, log or error.
import type { Candidate, DateRange, TmdbVideo } from '../shared/trailers.ts';

export const TMDB_URL = 'https://api.themoviedb.org/3';
const TIMEOUT_MS = 10_000;

export class TmdbError extends Error {
  readonly kind: 'auth' | 'network' | 'http';
  constructor(message: string, kind: 'auth' | 'network' | 'http') { super(message); this.kind = kind; }
}

export interface Tmdb {
  /** Resolves when TMDB accepts the key. */
  check(key: string): Promise<void>;
  discover(key: string, range: DateRange, page: number): Promise<{ results: Candidate[]; totalPages: number }>;
  videos(key: string, movieId: number): Promise<TmdbVideo[]>;
}

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);

export function createTmdb(o: { baseUrl?: string; fetch?: typeof fetch } = {}): Tmdb {
  const base = (o.baseUrl ?? TMDB_URL).replace(/\/$/, '');
  const fetchImpl = o.fetch ?? fetch;

  async function get(key: string, path: string, params: Record<string, string> = {}): Promise<Obj> {
    const url = new URL(base + path);
    for (const [k, v] of Object.entries(params)) url.searchParams.set(k, v);
    const headers: Record<string, string> = { Accept: 'application/json' };
    // A v4 read access token is a JWT; anything else is a v3 API key.
    if (key.startsWith('eyJ')) headers.Authorization = `Bearer ${key}`;
    else url.searchParams.set('api_key', key);
    let r: Response;
    try {
      r = await fetchImpl(url, { headers, signal: AbortSignal.timeout(TIMEOUT_MS) });
    } catch (e) {
      const why = e instanceof Error && e.name === 'TimeoutError' ? 'it took too long' : 'the connection failed';
      throw new TmdbError(`couldn't reach TMDB (${why})`, 'network');
    }
    if (r.status === 401) throw new TmdbError('TMDB refused the key', 'auth');
    if (!r.ok) throw new TmdbError(`TMDB answered HTTP ${r.status}`, 'http');
    const body: unknown = await r.json().catch(() => null);
    if (!isObj(body)) throw new TmdbError('TMDB sent something unexpected', 'http');
    return body;
  }

  return {
    async check(key) { await get(key, '/authentication'); },
    async discover(key, range, page) {
      const params: Record<string, string> = {
        'primary_release_date.gte': range.gte, 'primary_release_date.lte': range.lte,
        sort_by: 'popularity.desc', include_adult: 'false', include_video: 'false', language: 'en-US', page: String(page),
      };
      if (range.minVotes !== null) params['vote_count.gte'] = String(range.minVotes);
      const body = await get(key, '/discover/movie', params);
      const results = (Array.isArray(body.results) ? body.results : []).filter((m): m is Obj =>
        isObj(m) && Number.isInteger(m.id) && typeof m.title === 'string' && typeof m.release_date === 'string' && typeof m.popularity === 'number')
        .map((m) => ({ id: m.id as number, title: m.title as string, releaseDate: m.release_date as string, popularity: m.popularity as number }));
      return { results, totalPages: Number.isInteger(body.total_pages) ? body.total_pages as number : 1 };
    },
    async videos(key, movieId) {
      const body = await get(key, `/movie/${movieId}/videos`, { language: 'en-US' });
      return (Array.isArray(body.results) ? body.results : []).filter((v): v is Obj =>
        isObj(v) && typeof v.key === 'string' && typeof v.site === 'string' && typeof v.type === 'string')
        .map((v) => ({ key: v.key as string, site: v.site as string, type: v.type as string, official: v.official === true,
          published_at: typeof v.published_at === 'string' ? v.published_at : '' }));
    },
  };
}

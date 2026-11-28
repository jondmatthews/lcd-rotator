// Optional server half of a slide type (slides/<type>/server.ts). It fetches and caches outside
// data so the display never talks to other domains. Requests arrive at /api/slides/<type>/<path>.
import type { SensorMap } from '../shared/protocol.ts';
import type { Unifi } from './unifi.ts';

/** A request; `body` is parsed JSON, or a Buffer when an image was sent (Content-Type image/*). */
export interface SlideRequest { method: string; path: string; query: URLSearchParams; body: unknown }
/** JSON `body`, or `bytes` (an image) with their `contentType` and how long browsers may cache them. */
export interface SlideResponse { status: number; body?: unknown; bytes?: Buffer; contentType?: string; cacheSeconds?: number }

/** What the server hands a part once at start. */
export interface SlidePartContext {
  /** DATA_DIR: keep files under `<dataDir>/slides/<type>/`. */
  dataDir: string;
  now(): number;
  fetch: typeof fetch;
  /** A server-side secret (Settings → Integrations), or null. Never sent to the display. */
  secret(name: string): string | null;
  /** The LCD's latest sensor readings, by sensor id. */
  sensorValues(): Record<string, string>;
  /** Which sensor feeds each role (Sensors page). */
  sensorMap(): SensorMap;
  /** The ids of the slides in the rotation now (things a part keeps per slide can be tidied). */
  slideIds(): string[];
  /** An uploaded photo as an upright JPEG, aspect kept, ≤ 2400×1600 (rejects anything not JPEG/PNG/WebP). */
  normalizePhoto(b: Buffer): Promise<Buffer>;
  /** Jon's UniFi console (Settings → Integrations). */
  unifi: Unifi;
  log(msg: string): void;
}

export interface SlideServerPart {
  type: string;
  /** Called once when the server starts. */
  init?(ctx: SlidePartContext): void;
  /** Called when the server stops (clear timers). */
  close?(): void;
  handle(req: SlideRequest): Promise<SlideResponse>;
}

// The contract every slide type implements. See slides/README.md.
import type { Logger } from './log.ts';
import type { MediaApi } from './media.ts';
import type { Prefs, SensorInfo, SensorRole } from '../shared/protocol.ts';

export type SettingKind = 'text' | 'number' | 'boolean' | 'select' | 'sensor' | 'location' | 'playlist' | 'duration' | 'multi' | 'photos';

export interface SettingField {
  key: string;
  label: string;
  kind: SettingKind;
  default: unknown;
  options?: { value: string; label: string }[];
  min?: number;
  max?: number;
  /** Only applies while the boolean setting with this key is on: hidden in the form and the summary otherwise. */
  when?: string;
  /**
   * select / multi: load the options instead of listing them. A path on the slide's server part ('/cameras'
   * → GET /api/slides/<type>/cameras, answering [{ value, label }]), or 'sensors:<units>' for the sensors
   * iCUE reports in those units (e.g. 'sensors:rpm').
   */
  source?: string;
}

export interface SlideContext {
  /** This slide's id in the rotation (e.g. "photo-frame-1"): things it owns on the server are keyed by it. */
  slideId: string;
  settings: Record<string, unknown>;
  prefs: Prefs;
  sensors: { value(id: string): string | null; onChange(cb: () => void): () => void };
  /** The sensor mapped to a role (Sensors page), or null when unmapped or not reported by iCUE. */
  sensor(role: SensorRole): { value: string | null; units: string; name: string } | null;
  /** Every sensor iCUE reports (e.g. all fans for a cooling view), with its latest value. */
  sensorList(): SensorInfo[];
  /** fetch() against this slide type's own server part: `${server}/api/slides/${type}${path}` */
  api(path: string, init?: RequestInit): Promise<Response>;
  /** The same address as a URL, for an <img src> (images from the slide's server part). */
  apiUrl(path: string): string;
  /** The slide's Duration ("Show for") as it is now. The video slide uses it as the most each video plays. */
  durationSec(): number;
  /** self-timed slides call this when they're finished */
  done(): void;
  log: Logger;
  now(): number;
  /** Playlists, the shared "next video" cursor and media URLs (the video slide). */
  media: MediaApi;
  /** true in a theme card's preview on the control page: keep it light (no video playback). */
  thumb: boolean;
  /** Rotation is paused: a self-timed slide should keep going rather than finish. */
  isPaused(): boolean;
}

export interface MountedSlide {
  show(): void;
  hide(): void;
  update(settings: Record<string, unknown>, prefs: Prefs): void;
  destroy(): void;
  /** iCUE.fpsLimit wanted while visible (default 5) */
  fps?: number;
  /** true: rotation waits for ctx.done() instead of the slide's duration */
  selfTimed?: boolean;
  /** Skip video: move on within the slide (only slides that play a list, like Video). */
  skip?(): void;
}

export interface SlideModule {
  type: string;
  name: string;
  /** One line for the Slides page's Add-slide menu. */
  description: string;
  version: string;
  settings: SettingField[];
  mount(root: HTMLElement, ctx: SlideContext): MountedSlide;
}

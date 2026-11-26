import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type { DisplayConfig, Prefs, SlideInstance } from '../shared/protocol.ts';
import { emptySensorMap } from '../shared/sensor-roles.ts';

export class StoreError extends Error {}

export interface Store {
  getConfig(): DisplayConfig;
  setSlides(slides: SlideInstance[]): DisplayConfig;
  patchPrefs(p: Partial<Prefs>): DisplayConfig;
  close(): void;
}

const MIN_DURATION_SEC = 3;
const MAX_DURATION_SEC = 86_400;

const SEED_SLIDES: SlideInstance[] = [
  { id: 'clock-1', type: 'clock-weather', enabled: true, durationSec: 20, settings: {} },
  { id: 'test-card-1', type: 'test-card', enabled: false, durationSec: 15, settings: { fps: 30 } },
];
const SEED_PREFS: Prefs = { units: 'C', clock24h: false };

function validateSlides(slides: unknown): SlideInstance[] {
  if (!Array.isArray(slides)) throw new StoreError('slides must be an array');
  const seen = new Set<string>();
  return slides.map((s, i) => {
    if (typeof s !== 'object' || s === null) throw new StoreError(`slide ${i} must be an object`);
    const { id, type, enabled, durationSec, settings } = s as Record<string, unknown>;
    if (typeof id !== 'string' || !id) throw new StoreError(`slide ${i}: id must be a non-empty string`);
    if (seen.has(id)) throw new StoreError(`duplicate slide id "${id}"`);
    seen.add(id);
    if (typeof type !== 'string' || !type) throw new StoreError(`slide "${id}": type must be a non-empty string`);
    if (typeof enabled !== 'boolean') throw new StoreError(`slide "${id}": enabled must be a boolean`);
    if (typeof durationSec !== 'number' || !Number.isInteger(durationSec) || durationSec < MIN_DURATION_SEC || durationSec > MAX_DURATION_SEC) {
      throw new StoreError(`slide "${id}": durationSec must be an integer from ${MIN_DURATION_SEC} to ${MAX_DURATION_SEC}`);
    }
    if (typeof settings !== 'object' || settings === null || Array.isArray(settings)) {
      throw new StoreError(`slide "${id}": settings must be an object`);
    }
    return { id, type, enabled, durationSec, settings: settings as Record<string, unknown> };
  });
}

function validatePrefs(p: Prefs): Prefs {
  if (p.units !== 'C' && p.units !== 'F') throw new StoreError('units must be "C" or "F"');
  if (typeof p.clock24h !== 'boolean') throw new StoreError('clock24h must be a boolean');
  return { units: p.units, clock24h: p.clock24h };
}

export function openStore(dbPath: string): Store {
  fs.mkdirSync(path.dirname(dbPath), { recursive: true });
  const db = new DatabaseSync(dbPath);
  db.exec(`
    CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS slides (
      id TEXT PRIMARY KEY, position INTEGER NOT NULL, type TEXT NOT NULL,
      enabled INTEGER NOT NULL, duration_sec INTEGER NOT NULL, settings TEXT NOT NULL
    );
  `);

  const getMeta = db.prepare('SELECT value FROM meta WHERE key = ?');
  const putMeta = db.prepare('INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value');
  const insertSlide = db.prepare('INSERT INTO slides (id, position, type, enabled, duration_sec, settings) VALUES (?, ?, ?, ?, ?, ?)');
  const selectSlides = db.prepare('SELECT id, type, enabled, duration_sec, settings FROM slides ORDER BY position');

  const meta = (key: string): string | undefined => (getMeta.get(key) as { value: string } | undefined)?.value;

  function tx(fn: () => void): void {
    db.exec('BEGIN');
    try { fn(); db.exec('COMMIT'); } catch (e) { db.exec('ROLLBACK'); throw e; }
  }
  function writeSlides(slides: SlideInstance[]): void {
    db.exec('DELETE FROM slides');
    slides.forEach((s, i) => insertSlide.run(s.id, i, s.type, s.enabled ? 1 : 0, s.durationSec, JSON.stringify(s.settings)));
  }
  function bump(): void {
    putMeta.run('version', String(Number(meta('version') ?? '0') + 1));
  }

  if (meta('version') === undefined) {
    tx(() => {
      writeSlides(SEED_SLIDES);
      putMeta.run('prefs', JSON.stringify(SEED_PREFS));
      putMeta.run('version', '1');
    });
  }

  function getConfig(): DisplayConfig {
    const rows = selectSlides.all() as { id: string; type: string; enabled: number; duration_sec: number; settings: string }[];
    return {
      version: Number(meta('version')),
      slides: rows.map((r) => ({
        id: r.id, type: r.type, enabled: r.enabled === 1, durationSec: r.duration_sec, settings: JSON.parse(r.settings),
      })),
      prefs: JSON.parse(meta('prefs') ?? JSON.stringify(SEED_PREFS)),
      sensorMap: emptySensorMap(),   // persisted in Task 2
    };
  }

  return {
    getConfig,
    setSlides(slides) {
      const valid = validateSlides(slides);
      tx(() => { writeSlides(valid); bump(); });
      return getConfig();
    },
    patchPrefs(p) {
      const next = validatePrefs({ ...getConfig().prefs, ...p });
      tx(() => { putMeta.run('prefs', JSON.stringify(next)); bump(); });
      return getConfig();
    },
    close() { db.close(); },
  };
}

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

export interface BundleSource {
  current(): { version: string; code: string } | null;
  onChange(cb: () => void): void;
  close(): void;
}

const versionOf = (code: string) => crypto.createHash('sha256').update(code).digest('hex').slice(0, 12);

// Serves the built display bundle and notices rebuilds. Watches the directory (not the file)
// because esbuild replaces the file, which breaks a file-level watch on macOS.
export function watchBundle(filePath: string): BundleSource {
  let cur: { version: string; code: string } | null = null;
  const cbs: (() => void)[] = [];

  const read = (): boolean => {
    let code: string;
    try { code = fs.readFileSync(filePath, 'utf8'); } catch { return false; }
    const version = versionOf(code);
    if (cur?.version === version) return false;
    cur = { version, code };
    return true;
  };
  read();

  const dir = path.dirname(filePath);
  fs.mkdirSync(dir, { recursive: true });
  let timer: NodeJS.Timeout | undefined;
  const watcher = fs.watch(dir, () => {
    clearTimeout(timer);
    timer = setTimeout(() => { if (read()) cbs.forEach((cb) => cb()); }, 200);
  });

  return {
    current: () => cur,
    onChange: (cb) => { cbs.push(cb); },
    close: () => { clearTimeout(timer); watcher.close(); },
  };
}

import { useEffect, useRef, useState } from 'preact/hooks';

/** Calls `load` now and every `ms`; returns the latest value and error. */
export function usePoll<T>(load: () => Promise<T>, ms: number, deps: unknown[] = []): { data: T | null; error: string | null; reload: () => void } {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [nonce, setNonce] = useState(0);
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    let timer: ReturnType<typeof setTimeout>;
    const run = async () => {
      try { const v = await load(); if (alive.current) { setData(v); setError(null); } }
      catch (e) { if (alive.current) setError(e instanceof Error ? e.message : String(e)); }
      if (alive.current) timer = setTimeout(run, ms);
    };
    void run();
    return () => { alive.current = false; clearTimeout(timer); };
  }, [...deps, nonce]);
  return { data, error, reload: () => setNonce((n) => n + 1) };
}

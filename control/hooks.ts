import { useEffect, useState } from 'preact/hooks';

/** Calls `load` now and every `ms`; returns the latest value and error. */
export function usePoll<T>(load: () => Promise<T>, ms: number, deps: unknown[] = []): { data: T | null; error: string | null; reload: () => void } {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [nonce, setNonce] = useState(0);
  useEffect(() => {
    // Each run has its own flag: an answer for the old deps that lands after they changed is dropped, and that
    // run's loop stops (a shared flag would let it carry on alongside the new one).
    let alive = true;
    let timer: ReturnType<typeof setTimeout>;
    const run = async () => {
      try { const v = await load(); if (alive) { setData(v); setError(null); } }
      catch (e) { if (alive) setError(e instanceof Error ? e.message : String(e)); }
      if (alive) timer = setTimeout(run, ms);
    };
    void run();
    return () => { alive = false; clearTimeout(timer); };
  }, [...deps, nonce]);
  return { data, error, reload: () => setNonce((n) => n + 1) };
}

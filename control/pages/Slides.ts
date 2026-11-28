// The rotation: which slides the LCD shows, in what order, and their settings. Changes save as you go
// (a moment after the last edit), like every other page; Remove can be undone for a few seconds.
import { html } from 'htm/preact';
import { useEffect, useRef, useState } from 'preact/hooks';
import { api as defaultApi, ApiError, type Api, type SlideTypeInfo } from '../api.ts';
import { SettingsForm, type SensorOption } from '../SettingsForm.ts';
import { MAX_DURATION_SEC, MIN_DURATION_SEC, move, newInstance, slideSummary, validateDraft } from '../slide-edit.ts';
import { isUsable } from '../../shared/sensor-roles.ts';
import type { DisplayConfig, SlideInstance } from '../../shared/protocol.ts';
import { Icon } from '../icons.ts';
import { Empty, Menu, Notice, explain } from '../ui.ts';
import { PhotoAlbum } from '../PhotoAlbum.ts';

type Status = { kind: 'idle' | 'saving' | 'saved' | 'problem' | 'error'; text: string };

function Duration(p: { value: number; set(n: number): void; label?: string }) {
  const step = (d: number) => p.set(Math.min(MAX_DURATION_SEC, Math.max(MIN_DURATION_SEC, (Number.isFinite(p.value) ? p.value : 0) + d)));
  return html`<div class="field inline">
    <span><span class="field-label">${p.label ?? 'Show for'}</span><div class="field-hint">seconds</div></span>
    <span class="with-suffix">
      <span class="stepper">
        <button type="button" aria-label="5 seconds shorter" onClick=${() => step(-5)} disabled=${p.value <= MIN_DURATION_SEC}><${Icon} name="minus" size=${18} /></button>
        <input type="number" inputmode="numeric" min=${MIN_DURATION_SEC} max=${MAX_DURATION_SEC} step="1" aria-label="seconds" value=${p.value}
          onInput=${(e: Event) => p.set(Number((e.target as HTMLInputElement).value))} />
        <button type="button" aria-label="5 seconds longer" onClick=${() => step(5)}><${Icon} name="plus" size=${18} /></button>
      </span>
    </span>
  </div>`;
}

const same = (a: SlideInstance[], b: SlideInstance[]) => JSON.stringify(a) === JSON.stringify(b);

export function Slides(props: { apiImpl?: Api; saveDelayMs?: number } = {}) {
  const api = props.apiImpl ?? defaultApi;
  const delay = props.saveDelayMs ?? 600;
  const [types, setTypes] = useState<SlideTypeInfo[]>([]);
  const [base, setBase] = useState<DisplayConfig | null>(null);   // the last config the server confirmed
  const [draft, setDraft] = useState<SlideInstance[]>([]);
  const [open, setOpen] = useState<string | null>(null);
  const [undo, setUndo] = useState<{ slide: SlideInstance; index: number } | null>(null);
  const [sensorOptions, setSensorOptions] = useState<SensorOption[]>([]);
  const [status, setStatus] = useState<Status>({ kind: 'idle', text: '' });
  const [loadError, setLoadError] = useState<string | null>(null);
  const baseRef = useRef(base);
  const draftRef = useRef(draft);
  baseRef.current = base;
  draftRef.current = draft;
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const undoTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const inFlight = useRef<Promise<boolean> | null>(null);
  const again = useRef(false);
  const saveRef = useRef<() => Promise<boolean>>(async () => true);
  // Leaving the page (another tab, reload) before the save timer fires still saves the last edit.
  useEffect(() => {
    const flush = () => {
      const b = baseRef.current;
      if (b && !same(b.slides, draftRef.current) && !validateDraft(draftRef.current)) void saveRef.current();
    };
    window.addEventListener('pagehide', flush);
    return () => { window.removeEventListener('pagehide', flush); clearTimeout(undoTimer.current); clearTimeout(timer.current); flush(); };
  }, []);

  const load = async () => {
    try {
      const [t, s] = await Promise.all([api.getSlideTypes(), api.getState()]);
      setTypes(t);
      setBase(s.config);
      setDraft(s.config.slides);
      setLoadError(null);
    } catch (e) { setLoadError(e instanceof Error ? e.message : String(e)); }
    api.getSensors().then((x) => setSensorOptions(x.catalog.filter(isUsable).map((c) => ({ id: c.id, label: `${c.device} / ${c.name}`, units: c.units })))).catch(() => {});
  };
  useEffect(() => { void load(); }, []);

  /** Save what's on the page now. One save at a time; edits made meanwhile are saved right after it. Resolves
   *  false when it couldn't (a problem to fix, or the server said no). */
  const saveNow = async (): Promise<boolean> => {
    clearTimeout(timer.current);
    if (inFlight.current) { again.current = true; return inFlight.current; }
    const run = (async () => {
      let ok = true;
      do {
        again.current = false;
        const b = baseRef.current;
        const sent = draftRef.current;
        if (!b || same(b.slides, sent)) break;
        const problem = validateDraft(sent);
        if (problem) { setStatus({ kind: 'problem', text: problem }); ok = false; break; }
        setStatus({ kind: 'saving', text: 'Saving…' });
        try {
          const cfg = await api.putSlides(b.slidesVersion, sent);
          baseRef.current = cfg;
          setBase(cfg);
          if (draftRef.current === sent) { draftRef.current = cfg.slides; setDraft(cfg.slides); }
          setStatus({ kind: 'saved', text: 'Saved · the LCD updates in a moment' });
        } catch (e) {
          if (e instanceof ApiError && e.status === 409) {
            const cfg = (e.body as { config: DisplayConfig }).config;
            baseRef.current = cfg;
            draftRef.current = cfg.slides;
            setBase(cfg);
            setDraft(cfg.slides);
            setUndo(null);
            setStatus({ kind: 'error', text: 'Changed somewhere else, so the latest list is loaded. Make your change again.' });
          } else setStatus({ kind: 'error', text: explain(e instanceof Error ? e.message : String(e)) });
          ok = false;
          break;
        }
      } while (again.current);
      return ok;
    })();
    inFlight.current = run;
    try { return await run; } finally { inFlight.current = null; }
  };
  saveRef.current = saveNow;

  // Every change saves itself a moment later, so typing a number doesn't send each keystroke.
  useEffect(() => {
    if (!base) return;
    clearTimeout(timer.current);
    if (same(base.slides, draft)) {
        setStatus((st) => (st.kind === 'problem' ? { kind: 'idle', text: '' } : st));
      return;
    }
    const problem = validateDraft(draft);
    if (problem) { setStatus({ kind: 'problem', text: problem }); return; }
    timer.current = setTimeout(() => { void saveNow(); }, delay);
  }, [draft]);

  const typeOf = (t: string) => types.find((x) => x.type === t);
  const playlists = (base?.playlists ?? []).map((p) => ({ id: p.id, name: p.name }));
  const patch = (id: string, p: Partial<SlideInstance>) => setDraft((d) => d.map((s) => (s.id === id ? { ...s, ...p } : s)));

  const remove = (s: SlideInstance) => {
    const index = draft.findIndex((x) => x.id === s.id);
    setDraft(draft.filter((x) => x.id !== s.id));
    setOpen(null);
    setUndo({ slide: s, index });
    clearTimeout(undoTimer.current);
    undoTimer.current = setTimeout(() => setUndo(null), 8000);
  };
  // Undo is withdrawn once its slide's id is taken again (adding a slide can reuse it): no duplicate ids.
  const canUndo = undo !== null && !draft.some((x) => x.id === undo.slide.id);
  const undoRemove = () => {
    if (!undo || !canUndo) return;
    const next = draft.slice();
    next.splice(Math.min(undo.index, next.length), 0, undo.slide);
    setDraft(next);
    setUndo(null);
  };
  const add = (t: SlideTypeInfo) => {
    const inst = newInstance(t, draft);
    setDraft([...draft, inst]);
    setOpen(inst.id);
  };
  const showNow = async (s: SlideInstance) => {
    try {
      await new Promise((r) => setTimeout(r, 0));   // let an edit made just before the click render first
      if (!(await saveNow())) return;   // the status says why
      await api.command({ name: 'goto', slideId: s.id });
    }
    catch (e) { setStatus({ kind: 'error', text: explain(e instanceof Error ? e.message : String(e)) }); }
  };

  if (!base) {
    return html`<div class="page">
      ${loadError ? html`<${Notice} action=${{ label: 'Retry', run: () => void load() }}>${explain(loadError)}<//>` : html`<div class="loading">Loading slides…</div>`}
    </div>`;
  }

  return html`<div class="page slides-page">
    <div class="lead-row">
      <p class="lead">The LCD shows these in order, top to bottom. Click a slide to change it.</p>
      <span class=${`save-status ${status.kind}`} data-testid="save-status" role="status">
        ${status.kind === 'saved' && html`<${Icon} name="check" size=${16} />`}${(status.kind === 'problem' || status.kind === 'error') && html`<${Icon} name="alert" size=${16} />`}
        ${status.text}</span>
    </div>
    ${canUndo && html`<${Notice} kind="info" action=${{ label: 'Undo', run: undoRemove }}>Removed ${typeOf(undo.slide.type)?.name ?? undo.slide.type}.<//>`}
    <section class="card flush" aria-label="Rotation">
      <div class="rows">
        ${draft.length === 0 && html`<${Empty} title="No slides yet">Add one below.<//>`}
        ${draft.map((s, i) => {
          const t = typeOf(s.type);
          const isOpen = open === s.id;
          const sum = slideSummary(s, t?.settings ?? [], playlists);
          return html`<div key=${s.id} class=${`slide ${isOpen ? 'open' : ''} ${s.enabled ? '' : 'off'}`} data-slide=${s.id}>
            <div class="slide-head">
              <button type="button" class="slide-open" data-open aria-expanded=${isOpen} onClick=${() => setOpen(isOpen ? null : s.id)}>
                <span class="chev"><${Icon} name="chevron" size=${20} /></span>
                <span class="slide-text">
                  <span class="slide-name">${t?.name ?? s.type}</span>
                  <span class="slide-sum" style="display:block">${s.enabled ? sum : `Off · ${sum}`}</span>
                </span>
              </button>
              <label class="switch-hit" title=${s.enabled ? 'In rotation' : 'Not in rotation'}>
                <span class="sr-only">Show ${t?.name ?? s.type} in the rotation</span>
                <input type="checkbox" class="switch" data-enable=${s.id} checked=${s.enabled}
                  onChange=${(e: Event) => patch(s.id, { enabled: (e.target as HTMLInputElement).checked })} />
              </label>
            </div>
            ${isOpen && html`<div class="slide-panel">
              <${Duration} value=${s.durationSec} set=${(n: number) => patch(s.id, { durationSec: n })}
                label=${s.type === 'video' ? 'Each video plays up to' : undefined} />
              <${SettingsForm} fields=${t?.settings ?? []} value=${s.settings}
                onChange=${(v: Record<string, unknown>) => patch(s.id, { settings: v })} geocode=${api.geocode} sensorOptions=${sensorOptions}
                playlistOptions=${playlists}
                loadOptions=${(src: string) => api.slide<{ value: string; label: string }[]>(s.type, 'GET', src)}
                renderPhotos=${() => html`<${PhotoAlbum} api=${api} slideId=${s.id} />`} />
              <div class="panel-actions">
                <button type="button" class="btn icon-only" onClick=${() => setDraft(move(draft, s.id, -1))} disabled=${i === 0} aria-label="Move up" title="Move up"><${Icon} name="up" /></button>
                <button type="button" class="btn icon-only" onClick=${() => setDraft(move(draft, s.id, 1))} disabled=${i === draft.length - 1} aria-label="Move down" title="Move down"><${Icon} name="down" /></button>
                <span class="spacer"></span>
                <button type="button" class="btn" onClick=${() => showNow(s)} disabled=${!s.enabled}
                  title=${!s.enabled ? 'Turn it on first' : 'Show this on the LCD now'}><${Icon} name="eye" size=${18} />Show now</button>
              </div>
              <div class="panel-foot">
                <span class="mono faint">${s.id}</span>
                <button type="button" class="btn sm ghost danger" onClick=${() => remove(s)}>Remove slide</button>
              </div>
            </div>`}
          </div>`;
        })}
      </div>
      <div class="add-row">
        <${Menu} align="left" triggerClass="btn" label=${html`<${Icon} name="plus" size=${18} />Add slide`} items=${() => types.map((t) => html`
          <button type="button" class="menu-item" role="menuitem" data-add-type=${t.type} onClick=${() => add(t)}>
            ${t.name}${t.description && html`<span class="menu-sub">${t.description}</span>`}</button>`)} />
      </div>
    </section>
  </div>`;
}

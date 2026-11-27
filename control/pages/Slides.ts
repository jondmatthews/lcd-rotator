import { html } from 'htm/preact';
import { useEffect, useRef, useState } from 'preact/hooks';
import { api, ApiError, type SlideTypeInfo } from '../api.ts';
import { SettingsForm, type SensorOption } from '../SettingsForm.ts';
import { MAX_DURATION_SEC, MIN_DURATION_SEC, move, newInstance, validateDraft } from '../slide-edit.ts';
import { isUsable } from '../../shared/sensor-roles.ts';
import type { DisplayConfig, SlideInstance } from '../../shared/protocol.ts';
import type { SettingField } from '../../display/slide-api.ts';
import { Icon } from '../icons.ts';
import { formatDuration } from '../format.ts';
import { ConfirmDialog, Empty, Notice, explain } from '../ui.ts';

type Msg = { kind: 'error' | 'saved'; text: string };

/** One line describing a slide's settings, e.g. "Ann Arbor, Michigan" or "Frame rate 30". */
function summarize(fields: SettingField[], settings: Record<string, unknown>): string {
  return fields.map((f) => {
    const v = settings[f.key] ?? f.default;
    if (v === null || v === undefined || v === '') return '';
    switch (f.kind) {
      case 'location': return String((v as { name?: string }).name ?? '');
      case 'select': return f.options?.find((o) => o.value === v)?.label ?? String(v);
      case 'boolean': return v === true ? f.label : '';
      case 'number': case 'duration': return `${f.label} ${String(v)}`;
      case 'text': return String(v);
      default: return '';
    }
  }).filter(Boolean).join(' · ');
}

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

export function Slides() {
  const [types, setTypes] = useState<SlideTypeInfo[]>([]);
  const [base, setBase] = useState<DisplayConfig | null>(null);   // last saved/loaded config
  const [draft, setDraft] = useState<SlideInstance[]>([]);
  const [open, setOpen] = useState<string | null>(null);
  const [pendingRemove, setPendingRemove] = useState<SlideInstance | null>(null);
  const [addType, setAddType] = useState('');
  const [sensorOptions, setSensorOptions] = useState<SensorOption[]>([]);
  const [msg, setMsg] = useState<Msg | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const msgTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => () => clearTimeout(msgTimer.current), []);

  const flash = (m: Msg | null) => {
    clearTimeout(msgTimer.current);
    setMsg(m);
    if (m?.kind === 'saved') msgTimer.current = setTimeout(() => setMsg(null), 3500);
  };

  const load = async () => {
    try {
      const [t, s] = await Promise.all([api.getSlideTypes(), api.getState()]);
      setTypes(t);
      setBase(s.config);
      setDraft(s.config.slides);
      if (!addType && t[0]) setAddType(t[0].type);
      setLoadError(null);
      flash(null);
    } catch (e) { setLoadError(e instanceof Error ? e.message : String(e)); }
    api.getSensors().then((x) => setSensorOptions(x.catalog.filter(isUsable).map((c) => ({ id: c.id, label: `${c.device} / ${c.name}` })))).catch(() => {});
  };
  useEffect(() => { void load(); }, []);

  const typeOf = (t: string) => types.find((x) => x.type === t);
  const dirty = base !== null && JSON.stringify(base.slides) !== JSON.stringify(draft);
  const problem = validateDraft(draft);
  const patch = (id: string, p: Partial<SlideInstance>) => { setDraft(draft.map((s) => (s.id === id ? { ...s, ...p } : s))); if (msg?.kind === 'saved') flash(null); };
  const changed = (s: SlideInstance) => JSON.stringify(base?.slides.find((b) => b.id === s.id)) !== JSON.stringify(s);

  const save = async () => {
    if (!base || problem) return;
    setSaving(true);
    try {
      const cfg = await api.putSlides(base.slidesVersion, draft);
      setBase(cfg); setDraft(cfg.slides); flash({ kind: 'saved', text: 'Saved. The LCD updates in a moment.' });
    } catch (e) {
      if (e instanceof ApiError && e.status === 409) {
        const cfg = (e.body as { config: DisplayConfig }).config;
        setBase(cfg); setDraft(cfg.slides); flash({ kind: 'error', text: 'Changed somewhere else, so the latest list is loaded. Make your edit again.' });
      } else flash({ kind: 'error', text: explain(e instanceof Error ? e.message : String(e)) });
    } finally { setSaving(false); }
  };

  const remove = (s: SlideInstance) => setPendingRemove(s);
  const confirmRemove = () => {
    const s = pendingRemove;
    setPendingRemove(null);
    if (s) { setDraft(draft.filter((x) => x.id !== s.id)); setOpen(null); }
  };

  const add = () => {
    const t = typeOf(addType);
    if (!t) return;
    const inst = newInstance(t, draft);
    setDraft([...draft, inst]);
    setOpen(inst.id);
  };

  const showNow = (s: SlideInstance) => api.command({ name: 'goto', slideId: s.id }).catch((e) => flash({ kind: 'error', text: explain(e instanceof Error ? e.message : String(e)) }));

  if (!base) {
    return html`<div class="page">
      ${loadError ? html`<${Notice} action=${{ label: 'Retry', run: () => void load() }}>${explain(loadError)}<//>` : html`<div class="loading">Loading slides…</div>`}
    </div>`;
  }

  const showBar = dirty || saving || msg !== null;
  return html`<div class="page slides-page">
    <p class="lead">The LCD shows these in order, top to bottom. Tap a slide to change it.</p>
    <section class="card flush" aria-label="Rotation">
      <div class="rows">
        ${draft.length === 0 && html`<${Empty} title="No slides yet">Pick a type below and add one.<//>`}
        ${draft.map((s, i) => {
          const t = typeOf(s.type);
          const isOpen = open === s.id;
          const sum = [formatDuration(s.durationSec), summarize(t?.settings ?? [], s.settings)].filter(Boolean).join(' · ');
          return html`<div class=${`slide ${isOpen ? 'open' : ''} ${s.enabled ? '' : 'off'}`} data-slide=${s.id}>
            <div class="slide-head">
              <button type="button" class="slide-open" data-open aria-expanded=${isOpen} onClick=${() => setOpen(isOpen ? null : s.id)}>
                <span class="chev"><${Icon} name="chevron" size=${20} /></span>
                <span class="slide-text">
                  <span class="slide-name" style="display:flex;align-items:center;gap:8px">${t?.name ?? s.type}${changed(s) && html`<span class="dirty-dot" title="Unsaved change"></span>`}</span>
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
                playlistOptions=${(base?.playlists ?? []).map((p) => ({ id: p.id, name: p.name }))} />
              <div class="panel-actions">
                <button type="button" class="btn icon-only" onClick=${() => setDraft(move(draft, s.id, -1))} disabled=${i === 0} aria-label="Move up" title="Move up"><${Icon} name="up" /></button>
                <button type="button" class="btn icon-only" onClick=${() => setDraft(move(draft, s.id, 1))} disabled=${i === draft.length - 1} aria-label="Move down" title="Move down"><${Icon} name="down" /></button>
                <span class="spacer"></span>
                <button type="button" class="btn" onClick=${() => showNow(s)} disabled=${dirty || !s.enabled}
                  title=${dirty ? 'Save first' : !s.enabled ? 'Turn it on first' : 'Show this on the LCD now'}><${Icon} name="eye" size=${18} />Show now</button>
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
        <select value=${addType} onChange=${(e: Event) => setAddType((e.target as HTMLSelectElement).value)} aria-label="Slide type">
          ${types.map((t) => html`<option value=${t.type}>${t.name}</option>`)}
        </select>
        <button type="button" class="btn" data-testid="add" onClick=${add}><${Icon} name="plus" size=${18} />Add slide</button>
      </div>
    </section>

    ${showBar && html`<div class="savebar" role="region" aria-label="Save changes">
      <div class="savebar-inner">
        ${msg && !dirty
          ? html`<div class=${`savebar-msg ${msg.kind}`}><${Icon} name=${msg.kind === 'saved' ? 'check' : 'alert'} size=${18} /><span>${msg.text}</span></div>
              ${msg.kind === 'error' && html`<button type="button" class="btn sm ghost" onClick=${() => flash(null)}>OK</button>`}`
          : html`<div class=${`savebar-msg ${problem ? 'problem' : msg?.kind === 'error' ? 'error' : ''}`}>
                ${problem || msg?.kind === 'error' ? html`<${Icon} name="alert" size=${18} />` : html`<span class="dirty-dot"></span>`}
                <span>${problem ?? (msg?.kind === 'error' ? msg.text : 'Unsaved changes')}</span></div>
              <button type="button" class="btn ghost" onClick=${() => load()} disabled=${saving}>Discard</button>
              <button type="button" class="btn primary" data-testid="save" onClick=${save} disabled=${!dirty || !!problem || saving}>${saving ? 'Saving…' : 'Save'}</button>`}
      </div>
    </div>`}

    <${ConfirmDialog} open=${pendingRemove !== null} danger=${true} confirmLabel="Remove"
      title=${`Remove ${pendingRemove ? typeOf(pendingRemove.type)?.name ?? pendingRemove.type : 'slide'}?`}
      onConfirm=${confirmRemove} onCancel=${() => setPendingRemove(null)}>
      It leaves the rotation when you save. Until then you can still Discard.
    <//>
  </div>`;
}

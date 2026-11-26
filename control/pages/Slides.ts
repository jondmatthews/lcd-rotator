import { html } from 'htm/preact';
import { useEffect, useState } from 'preact/hooks';
import { api, ApiError, type SlideTypeInfo } from '../api.ts';
import { SettingsForm, type SensorOption } from '../SettingsForm.ts';
import { move, newInstance, validateDraft } from '../slide-edit.ts';
import { isUsable } from '../../shared/sensor-roles.ts';
import type { DisplayConfig, SlideInstance } from '../../shared/protocol.ts';

export function Slides() {
  const [types, setTypes] = useState<SlideTypeInfo[]>([]);
  const [base, setBase] = useState<DisplayConfig | null>(null);   // last saved/loaded config
  const [draft, setDraft] = useState<SlideInstance[]>([]);
  const [open, setOpen] = useState<string | null>(null);
  const [addType, setAddType] = useState('');
  const [sensorOptions, setSensorOptions] = useState<SensorOption[]>([]);
  const [msg, setMsg] = useState<{ kind: 'error' | 'info'; text: string } | null>(null);
  const [saving, setSaving] = useState(false);

  const load = async (note?: string) => {
    try {
      const [t, s] = await Promise.all([api.getSlideTypes(), api.getState()]);
      setTypes(t);
      setBase(s.config);
      setDraft(s.config.slides);
      if (!addType && t[0]) setAddType(t[0].type);
      setMsg(note ? { kind: 'info', text: note } : null);
    } catch (e) { setMsg({ kind: 'error', text: e instanceof Error ? e.message : String(e) }); }
    api.getSensors().then((x) => setSensorOptions(x.catalog.filter(isUsable).map((c) => ({ id: c.id, label: `${c.device} / ${c.name}` })))).catch(() => {});
  };
  useEffect(() => { void load(); }, []);

  const typeOf = (t: string) => types.find((x) => x.type === t);
  const dirty = base !== null && JSON.stringify(base.slides) !== JSON.stringify(draft);
  const problem = validateDraft(draft);
  const patch = (id: string, p: Partial<SlideInstance>) => setDraft(draft.map((s) => (s.id === id ? { ...s, ...p } : s)));

  const save = async () => {
    if (!base || problem) return;
    setSaving(true);
    try {
      const cfg = await api.putSlides(base.slidesVersion, draft);
      setBase(cfg); setDraft(cfg.slides); setMsg({ kind: 'info', text: 'Saved — the LCD updates in a moment.' });
    } catch (e) {
      if (e instanceof ApiError && e.status === 409) {
        const cfg = (e.body as { config: DisplayConfig }).config;
        setBase(cfg); setDraft(cfg.slides); setMsg({ kind: 'error', text: 'Changed elsewhere — reloaded the latest. Make your edit again.' });
      } else setMsg({ kind: 'error', text: e instanceof Error ? e.message : String(e) });
    } finally { setSaving(false); }
  };

  const remove = (s: SlideInstance) => {
    if (confirm(`Remove "${typeOf(s.type)?.name ?? s.type}" (${s.id})?`)) setDraft(draft.filter((x) => x.id !== s.id));
  };

  return html`
    ${msg && html`<div class=${msg.kind === 'error' ? 'error-banner' : 'card muted'}>${msg.text}</div>`}
    <div class="card">
      <h2>Rotation</h2>
      <div class="list">
        ${draft.length === 0 && html`<div class="item muted">No slides. Add one below.</div>`}
        ${draft.map((s, i) => html`<div class="item" data-slide=${s.id}>
          <div class="row spread">
            <label class="row"><input type="checkbox" data-enable=${s.id} checked=${s.enabled}
              onChange=${(e: Event) => patch(s.id, { enabled: (e.target as HTMLInputElement).checked })} />
              <strong>${typeOf(s.type)?.name ?? s.type}</strong><span class="muted hide-sm">${s.id}</span></label>
            <span class="row">
              <input type="number" min="3" aria-label="seconds" value=${s.durationSec}
                onInput=${(e: Event) => patch(s.id, { durationSec: Number((e.target as HTMLInputElement).value) })} /><span class="muted">s</span>
            </span>
          </div>
          <div class="row" style="margin-top:8px">
            <button onClick=${() => setDraft(move(draft, s.id, -1))} disabled=${i === 0} aria-label="Move up">↑</button>
            <button onClick=${() => setDraft(move(draft, s.id, 1))} disabled=${i === draft.length - 1} aria-label="Move down">↓</button>
            <button onClick=${() => setOpen(open === s.id ? null : s.id)}>${open === s.id ? 'Close' : 'Settings'}</button>
            <button onClick=${() => api.command({ name: 'goto', slideId: s.id })} disabled=${dirty || !s.enabled}>Show now</button>
            <button class="danger" onClick=${() => remove(s)}>Remove</button>
          </div>
          ${open === s.id && html`<div style="margin-top:8px"><${SettingsForm} fields=${typeOf(s.type)?.settings ?? []} value=${s.settings}
            onChange=${(v: Record<string, unknown>) => patch(s.id, { settings: v })} geocode=${api.geocode} sensorOptions=${sensorOptions} /></div>`}
        </div>`)}
      </div>
      <div class="row" style="margin-top:12px">
        <select value=${addType} onChange=${(e: Event) => setAddType((e.target as HTMLSelectElement).value)} aria-label="Slide type">
          ${types.map((t) => html`<option value=${t.type}>${t.name}</option>`)}
        </select>
        <button data-testid="add" onClick=${() => { const t = typeOf(addType); if (t) setDraft([...draft, newInstance(t, draft)]); }}>Add slide</button>
      </div>
    </div>
    <div class="row" style="margin-top:16px">
      <button class="primary" data-testid="save" onClick=${save} disabled=${!dirty || !!problem || saving}>${saving ? 'Saving…' : 'Save'}</button>
      <button onClick=${() => load()} disabled=${saving}>${dirty ? 'Discard changes' : 'Reload'}</button>
      ${problem && html`<span class="muted">${problem}</span>`}
    </div>`;
}

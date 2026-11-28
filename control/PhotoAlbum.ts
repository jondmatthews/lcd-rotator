// A Photo frame slide's album (Plan 5), inside the slide's settings on the Slides page: thumbnails, add
// photos (several at once), delete. The album belongs to that slide (its id), so no new page is needed.
import { html } from 'htm/preact';
import { useEffect, useRef, useState } from 'preact/hooks';
import type { Api } from './api.ts';

const errText = (e: unknown) => (e instanceof Error ? e.message : String(e));

export function PhotoAlbum(p: { api: Api; slideId: string }) {
  const [photos, setPhotos] = useState<{ id: string }[] | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [errors, setErrors] = useState<string[]>([]);
  const input = useRef<HTMLInputElement>(null);
  const album = `/album/${encodeURIComponent(p.slideId)}`;
  const load = async () => {
    try { setPhotos((await p.api.slide<{ photos: { id: string }[] }>('photo-frame', 'GET', album)).photos); }
    catch (e) { setErrors([errText(e)]); }
  };
  useEffect(() => { void load(); }, [p.slideId]);

  const add = async (e: Event) => {
    const files = [...((e.target as HTMLInputElement).files ?? [])];
    if (!files.length) return;
    const failed: string[] = [];
    for (const [i, f] of files.entries()) {
      setBusy(`Adding ${i + 1} of ${files.length}…`);
      try { await p.api.slide('photo-frame', 'POST', album, f); }
      catch (err) { failed.push(`${f.name}: ${errText(err)}`); }
    }
    setBusy(null);
    setErrors(failed);
    if (input.current) input.current.value = '';
    await load();
  };
  const remove = async (id: string) => {
    try { await p.api.slide('photo-frame', 'DELETE', `${album}/${encodeURIComponent(id)}`); await load(); }
    catch (err) { setErrors([errText(err)]); }
  };

  return html`<div class="album">
    <div class="album-head">
      <span class="faint">${photos === null ? 'Loading…' : `${photos.length} photo${photos.length === 1 ? '' : 's'}`}</span>
      <label class="btn sm">Add photos
        <input ref=${input} type="file" accept="image/jpeg,image/png,image/webp" multiple class="sr-only" onChange=${add} disabled=${busy !== null} /></label>
      ${busy && html`<span class="faint">${busy}</span>`}
    </div>
    ${errors.length > 0 && html`<div class="field-error" role="alert">${errors.map((x) => html`<div>${x}</div>`)}</div>`}
    ${photos && photos.length > 0 && html`<div class="album-grid">${photos.map((ph) => html`<div class="album-item" key=${ph.id}>
      <img src=${`/api/slides/photo-frame/photo/${encodeURIComponent(p.slideId)}/${encodeURIComponent(ph.id)}`} alt="" loading="lazy" />
      <button type="button" class="album-del" aria-label=${`Delete photo ${ph.id}`} title="Delete" onClick=${() => remove(ph.id)}>×</button>
    </div>`)}</div>`}
  </div>`;
}

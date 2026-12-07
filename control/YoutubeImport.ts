// The dialog for adding a whole YouTube playlist: reads what's in it, says how much that is, lets you pick
// where it goes, then queues the videos. Never the browser's confirm().
import { html } from 'htm/preact';
import { useEffect, useState } from 'preact/hooks';
import type { Api } from './api.ts';
import { ConfirmDialog, explain } from './ui.ts';
import { IMPORT_MAX, parsePlaylistLink, type YtImportResult, type YtPlaylistPreview } from '../shared/youtube.ts';

/** "about 2 h 10 m", "about 12 m", "under a minute"; "at least …" when some lengths are unknown; "" when none are. */
export function totalLength(entries: { durationSec: number | null }[]): string {
  const known = entries.filter((e) => e.durationSec !== null);
  if (!known.length) return '';
  const sec = known.reduce((s, e) => s + e.durationSec!, 0);
  const lead = known.length < entries.length ? 'at least' : 'about';
  if (sec < 60) return known.length < entries.length ? 'at least a minute' : 'under a minute';
  const m = Math.round(sec / 60), h = Math.floor(m / 60), mm = m % 60;
  return `${lead} ${h ? `${h} h${mm ? ` ${mm} m` : ''}` : `${mm} m`}`;
}

const videos = (n: number) => `${n} video${n === 1 ? '' : 's'}`;
const NEW_NAME_FALLBACK = 'YouTube playlist';

export function YoutubeImportDialog(p: {
  api: Api;
  link: string;
  playlist: { id: string; name: string };
  onDone(r: YtImportResult): void;
  onJustThisVideo(): void;
  onCancel(): void;
}) {
  const [preview, setPreview] = useState<YtPlaylistPreview | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [target, setTarget] = useState<'here' | 'new'>('here');
  const [busy, setBusy] = useState(false);
  const parsed = parsePlaylistLink(p.link);
  const videoId = parsed?.kind === 'playlist' ? parsed.videoId : null;

  useEffect(() => {
    let live = true;
    p.api.previewYoutubePlaylist(p.link, p.playlist.id)
      .then((r) => { if (live) setPreview(r); })
      .catch((e: unknown) => { if (live) setError(explain(e instanceof Error ? e.message : String(e))); });
    return () => { live = false; };
  }, [p.link, p.playlist.id]);

  const pool = preview ? (target === 'new' ? preview.entries : preview.entries.filter((e) => !e.here)) : [];
  const chosen = pool.slice(0, IMPORT_MAX);
  const capped = pool.length > IMPORT_MAX || !!preview?.truncated;
  const hereCount = preview ? preview.entries.filter((e) => e.here).length : 0;
  const newName = preview?.title.trim() || NEW_NAME_FALLBACK;
  const skipped = [
    preview?.unavailable ? `${preview.unavailable} unavailable` : '',
    hereCount ? `${hereCount} already in ${p.playlist.name}` : '',
  ].filter(Boolean).join(', ');

  const add = async () => {
    if (!preview || !chosen.length) return;
    setBusy(true);
    setError(null);
    try {
      const list = chosen.map((e) => ({ id: e.id, title: e.title }));
      p.onDone(await p.api.importYoutubePlaylist(target === 'new' ? { videos: list, newPlaylist: newName } : { videos: list, playlist: p.playlist.id }));
    } catch (e) {
      setError(explain(e instanceof Error ? e.message : String(e)));
      setBusy(false);
    }
  };

  return html`<${ConfirmDialog} open=${true} title=${preview ? `Add "${newName}"?` : 'Add a YouTube playlist'}
    confirmLabel=${preview ? `Add ${videos(chosen.length)}` : 'Add'} confirmDisabled=${!preview || !chosen.length || busy}
    extra=${videoId ? { label: 'Just this video', onClick: p.onJustThisVideo } : undefined}
    onConfirm=${add} onCancel=${p.onCancel}>
    <div class="yt-import">
      ${!preview && !error && html`<p class="faint">Reading playlist…</p>`}
      ${preview && html`
        <p><strong>${newName}</strong></p>
        <p>${videos(chosen.length)} to add${totalLength(chosen) ? ` · ${totalLength(chosen)}` : ''}</p>
        ${skipped && html`<p class="faint yt-skipped">Skipped: ${skipped}</p>`}
        ${capped && html`<p class="faint">The playlist is longer. Only the first ${IMPORT_MAX} are offered.</p>`}
        <fieldset class="yt-target">
          <legend>Add to</legend>
          <label><input type="radio" name="yt-target" data-target="here" checked=${target === 'here'}
            onChange=${() => setTarget('here')} /> ${p.playlist.name}</label>
          <label><input type="radio" name="yt-target" data-target="new" checked=${target === 'new'}
            onChange=${() => setTarget('new')} /> New playlist "${newName}"</label>
        </fieldset>
        <p class="faint">Each video downloads and converts in turn, which can take a while.</p>`}
      ${error && html`<p class="yt-error" role="alert">${error}</p>`}
    </div>
  <//>`;
}

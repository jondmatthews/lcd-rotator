// Videos: add clips (upload or YouTube link), watch them convert, set how each plays, order the playlist,
// and Play now. Polls quickly while anything is converting.
import { html } from 'htm/preact';
import { useEffect, useMemo, useRef, useState } from 'preact/hooks';
import { api as defaultApi, ApiError, type Api } from '../api.ts';
import { usePoll } from '../hooks.ts';
import { Icon } from '../icons.ts';
import { ConfirmDialog, Empty, Menu, Notice, explain } from '../ui.ts';
import { formatDuration } from '../format.ts';
import { formatTime } from '../time.ts';
import { VideoEdit } from '../VideoEdit.ts';
import { YoutubeImportDialog } from '../YoutubeImport.ts';
import { TrailerFeedPanel } from '../Trailers.ts';
import type { VideoInfo } from '../../shared/videos.ts';
import { parsePlaylistLink, type YtImportResult } from '../../shared/youtube.ts';

const WORKING = new Set(['queued', 'downloading', 'converting']);
const KEEPS_PLAYING = ' — still playing the current version';

export function statusText(v: VideoInfo): string {
  const pct = `${Math.floor(v.progress * 100)}%`;
  const keep = v.file ? KEEPS_PLAYING : '';
  switch (v.status) {
    case 'queued': return `Queued${keep}`;
    case 'downloading': return `Downloading ${pct}${keep}`;
    case 'converting': return `Converting ${pct}${keep}`;
    case 'failed': return `Failed: ${v.error ?? 'unknown error'}`;
    default: return 'Ready';
  }
}

export function modeSummary(v: VideoInfo): string {
  return v.resume ? `${playSummary(v)} · continues across visits` : playSummary(v);
}

function playSummary(v: VideoInfo): string {
  switch (v.mode) {
    case 'segment': return `${formatTime(v.startSec)}–${formatTime(v.endSec ?? v.durationSec ?? 0)}`;
    case 'duration': return `${v.playSec} s from ${v.random ? 'a random point' : formatTime(v.startSec)}`;
    default: return 'Whole video';
  }
}

/** Videos that can't play yet (first download/conversion) go in the Downloading strip; the rest are rows. */
export function splitPending(videos: VideoInfo[]): { pending: VideoInfo[]; shown: VideoInfo[] } {
  const isPending = (v: VideoInfo) => v.file === null && WORKING.has(v.status);
  return { pending: videos.filter(isPending), shown: videos.filter((v) => !isPending(v)) };
}
const pendingActive = (pending: VideoInfo[]) => pending.find((v) => v.status === 'downloading' || v.status === 'converting');
/** "Converting Avengers: Doomsday 25% · 15 waiting" */
export function pendingTitle(pending: VideoInfo[]): string {
  const a = pendingActive(pending);
  const waiting = pending.length - (a ? 1 : 0);
  const head = a ? `${a.status === 'downloading' ? 'Downloading' : 'Converting'} ${a.title} ${Math.floor(a.progress * 100)}%` : '';
  const tail = waiting ? `${waiting} waiting` : '';
  return [head, tail].filter(Boolean).join(' · ');
}
/** "Video slide", or "Video slide 2" when there are several. */
export function slideLabel(id: string, slides: { id: string }[]): string {
  if (slides.length <= 1) return 'Video slide';
  const n = /-(\d+)$/.exec(id)?.[1];
  return n ? `Video slide ${n}` : id;
}

export const pollInterval = (videos: VideoInfo[]): number => (videos.some((v) => WORKING.has(v.status)) ? 1000 : 10_000);

const size = (b: number) => {
  const mb = b / 1024 ** 2;
  return mb >= 1024 ? `${(mb / 1024).toFixed(1)} GB` : mb >= 10 ? `${Math.round(mb)} MB` : `${mb.toFixed(1)} MB`;
};

function browserPlaysVp9(): boolean {
  try { return document.createElement('video').canPlayType('video/webm; codecs="vp9"') !== ''; } catch { return false; }
}

export function Videos(p: { apiImpl?: Api; canPlayVp9?: () => boolean }) {
  const api = p.apiImpl ?? defaultApi;
  const [ms, setMs] = useState(10_000);
  const [playlist, setPlaylist] = useState('main');
  const list = usePoll(() => api.listVideos(playlist), ms, [ms, playlist]);
  const data = list.data;
  useEffect(() => { if (data) setMs(pollInterval(data.videos)); }, [data]);
  const canPlay = useMemo(() => (p.canPlayVp9 ?? browserPlaysVp9)(), []);

  const [notice, setNotice] = useState<{ kind: 'error' | 'info'; text: string } | null>(null);
  const [open, setOpen] = useState<string | null>(null);
  const [pendingDelete, setPendingDelete] = useState<VideoInfo | null>(null);
  const [uploading, setUploading] = useState<number | null>(null);
  const [link, setLink] = useState('');
  const [adding, setAdding] = useState(false);
  /** the playlist link whose import dialog is open */
  const [importing, setImporting] = useState<string | null>(null);
  const [ytBusy, setYtBusy] = useState(false);
  const [ytResult, setYtResult] = useState<string | null>(null);
  const [naming, setNaming] = useState<{ mode: 'new' | 'rename'; value: string } | null>(null);
  const [pendingPlaylistDelete, setPendingPlaylistDelete] = useState(false);
  const [showPending, setShowPending] = useState(false);
  const dragId = useRef<string | null>(null);
  // The playlist being viewed was deleted (here or in another tab): go back to Main.
  useEffect(() => { if (playlist !== 'main' && list.error && /no playlist/.test(list.error)) setPlaylist('main'); }, [list.error]);
  const fileInput = useRef<HTMLInputElement>(null);

  const fail = (e: unknown) => setNotice({ kind: 'error', text: explain(e instanceof Error ? e.message : String(e)) });
  const act = async (fn: () => Promise<unknown>) => {
    try { await fn(); setNotice(null); } catch (e) { fail(e); }
    list.reload();
  };

  const reorder = async (ids: string[]) => {
    if (!data) return;
    try {
      await api.setVideoOrder(ids, data.playlistVersion, playlist);
      setNotice(null);
    } catch (e) {
      if (e instanceof ApiError && e.status === 409) setNotice({ kind: 'info', text: 'The playlist changed elsewhere. This is the latest order.' });
      else fail(e);
    }
    list.reload();
  };
  /** Move a row past its visible neighbour (videos still downloading aren't rows, so they're stepped over). */
  const move = (id: string, dir: -1 | 1) => {
    if (!data) return;
    const rows = splitPending(data.videos).shown.map((v) => v.id);
    const neighbour = rows[rows.indexOf(id) + dir];
    if (!neighbour) return;
    const ids = data.videos.map((v) => v.id).filter((x) => x !== id);
    const k = ids.indexOf(neighbour);
    ids.splice(dir > 0 ? k + 1 : k, 0, id);
    void reorder(ids);
  };
  const dropOn = (target: string) => {
    const from = dragId.current;
    dragId.current = null;
    if (!data || !from || from === target) return;
    const ids = data.videos.map((v) => v.id).filter((x) => x !== from);
    ids.splice(ids.indexOf(target), 0, from);
    void reorder(ids);
  };

  const onFile = async (e: Event) => {
    const input = e.target as HTMLInputElement;
    const file = input.files?.[0];
    if (!file) return;
    setUploading(0);
    try { await api.uploadVideo(file, (f) => setUploading(f), playlist); setNotice(null); } catch (err) { fail(err); }
    finally { setUploading(null); input.value = ''; list.reload(); }
  };
  const addSingle = async (url: string) => {
    setAdding(true);
    try { await api.addYoutube(url, playlist); setLink(''); setNotice(null); } catch (err) { fail(err); }
    finally { setAdding(false); list.reload(); }
  };
  const addLink = async (e: Event) => {
    e.preventDefault();
    const url = link.trim();
    if (!url) return;
    const pl = parsePlaylistLink(url);
    if (pl?.kind === 'mix') { setNotice({ kind: 'error', text: "Mixes can't be added; open the playlist itself" }); return; }
    if (pl?.kind === 'playlist') { setNotice(null); setImporting(url); return; }
    await addSingle(url);
  };
  const imported = (r: YtImportResult) => {
    setImporting(null);
    setLink('');
    setOpen(null);
    setPlaylist(r.playlist.id);
    const n = `${r.added} video${r.added === 1 ? '' : 's'}`;
    setNotice({ kind: 'info', text: `Added ${n} to ${r.playlist.name}${r.skipped ? `, skipped ${r.skipped} already there` : ''}` });
    list.reload();
  };
  const updateYtdlp = async () => {
    setYtBusy(true);
    setYtResult(null);
    try { const r = await api.updateYtdlp(); setYtResult(`Updated to ${r.version}`); } catch (e) { setYtResult(e instanceof Error ? e.message : String(e)); }
    finally { setYtBusy(false); list.reload(); }
  };
  const playlists = data?.playlists ?? [];
  const current = playlists.find((p) => p.id === playlist);
  const saveName = async () => {
    if (!naming) return;
    try {
      if (naming.mode === 'new') { const r = await api.createPlaylist(naming.value); setPlaylist(r.playlist.id); }
      else await api.renamePlaylist(playlist, naming.value);
      setNaming(null);
      setNotice(null);
    } catch (e) { fail(e); }
    list.reload();
  };
  const confirmPlaylistDelete = () => {
    setPendingPlaylistDelete(false);
    const id = playlist;
    void act(async () => { await api.deletePlaylist(id); setPlaylist('main'); });
  };
  const confirmDelete = () => {
    const v = pendingDelete;
    setPendingDelete(null);
    if (v) void act(() => api.deleteVideo(v.id));
  };
  const select = (id: string) => { setOpen(null); setNaming(null); setShowPending(false); setPlaylist(id); };
  const onDropFile = async (e: DragEvent) => {
    if (dragId.current || !e.dataTransfer?.files?.length) return;
    e.preventDefault();
    const file = e.dataTransfer.files[0]!;
    setUploading(0);
    try { await api.uploadVideo(file, (f) => setUploading(f), playlist); setNotice(null); } catch (err) { fail(err); }
    finally { setUploading(null); list.reload(); }
  };

  const videos = data?.videos ?? [];
  const { pending, shown } = splitPending(videos);
  const slides = data?.videoSlides ?? [];
  const nameOf = (id: string) => playlists.find((p) => p.id === id)?.name ?? 'Main';
  const playOn = (slideId: string | null) => act(() => api.playOn(playlist, slideId));
  const nameForm = (mode: 'new' | 'rename') => naming?.mode === mode && html`<form class="playlist-name" onSubmit=${(e: Event) => { e.preventDefault(); void saveName(); }}>
    <input type="text" data-playlist-name maxlength="40" aria-label="Playlist name" placeholder="Playlist name" value=${naming.value}
      onInput=${(e: Event) => setNaming({ ...naming, value: (e.target as HTMLInputElement).value })} />
    <button type="submit" class="btn sm primary" disabled=${!naming.value.trim()}>${mode === 'new' ? 'Create' : 'Save name'}</button>
    <button type="button" class="btn sm ghost" onClick=${() => setNaming(null)}>Cancel</button>
  </form>`;

  const onLcd = () => {
    const mine = slides.filter((x) => x.playlist === playlist);
    const on = mine.filter((x) => x.enabled);
    if (on.length) {
      const x = on[0]!;
      const more = on.length > 1 ? ` and ${on.length - 1} more` : '';
      return html`<div class="pl-lcd ok" data-testid="on-lcd"><span class="dot"></span>
        On the LCD · ${slideLabel(x.id, slides)}${more} · ${x.itemsPerVisit} per visit · up to ${formatDuration(x.durationSec)} each</div>`;
    }
    const others = slides.filter((x) => x.playlist !== playlist || !x.enabled);
    return html`<div class="pl-lcd off" data-testid="on-lcd"><span class="dot"></span>
      <span>${mine.length ? `Not on the LCD: ${slideLabel(mine[0]!.id, slides)} is off` : 'Not on the LCD: no Video slide plays this playlist'}</span>
      <span class="spacer"></span>
      ${mine.length
        ? html`<button type="button" class="btn sm" onClick=${() => playOn(mine[0]!.id)}>Turn ${slideLabel(mine[0]!.id, slides)} on</button>`
        : others.length === 1
          ? html`<button type="button" class="btn sm" title=${`It plays ${nameOf(others[0]!.playlist)} now`} onClick=${() => playOn(others[0]!.id)}>
              Switch ${slideLabel(others[0]!.id, slides)} to ${current?.name ?? 'this playlist'}</button>`
          : others.length > 1
            ? html`<${Menu} triggerClass="btn sm" label="Switch a Video slide to it…" items=${() => others.map((x) => html`
                <button type="button" class="menu-item" role="menuitem" onClick=${() => playOn(x.id)}>${slideLabel(x.id, slides)}
                  <span class="menu-sub">Now plays ${nameOf(x.playlist)}${x.enabled ? '' : ' (off)'}</span></button>`)} />`
            : null}
      <button type="button" class="btn sm ghost" onClick=${() => playOn(null)}>Add a Video slide</button>
    </div>`;
  };

  return html`<div class="page wide videos">
    ${(notice || list.error) && html`<${Notice} kind=${notice?.kind ?? 'error'}>${notice?.text ?? explain(list.error!)}<//>`}
    <div class="videos-layout">
      <aside class="card flush playlists" aria-label="Playlists">
        <div class="card-head"><span class="eyebrow">Playlists</span></div>
        <div class="pl-list">
          ${playlists.map((pl) => {
            const plays = slides.some((x) => x.playlist === pl.id && x.enabled);
            return html`<button type="button" class=${`pl-item ${pl.id === playlist ? 'on' : ''}`} data-playlist=${pl.id}
              aria-current=${pl.id === playlist ? 'true' : undefined} onClick=${() => select(pl.id)}>
              <span class="pl-name">${pl.name}</span><span class="pl-count">${pl.count}</span>
              <span class=${`pl-sub ${plays ? '' : 'off'}`}>${plays ? 'On the LCD' : 'Not on the LCD'}</span>
            </button>`;
          })}
        </div>
        <div class="pl-new">${naming?.mode === 'new' ? nameForm('new')
          : html`<button type="button" class="btn sm ghost" onClick=${() => setNaming({ mode: 'new', value: '' })}><${Icon} name="plus" size=${16} />New playlist</button>`}</div>
      </aside>

      <div class="playlist-main" onDragOver=${(e: DragEvent) => { if (!dragId.current) e.preventDefault(); }} onDrop=${onDropFile}>
        <section class="card pl-header" aria-label="Playlist">
          <div class="pl-title-row">
            ${naming?.mode === 'rename' ? nameForm('rename') : html`<h2 class="pl-title">${current?.name ?? ''}</h2>
              <span class="faint">${videos.length} video${videos.length === 1 ? '' : 's'}</span>
              <span class="spacer"></span>
              <${Menu} ariaLabel="Playlist options" triggerClass="btn sm ghost icon-only" label=${html`<${Icon} name="more" size=${20} />`} items=${() => html`
                <button type="button" class="menu-item" role="menuitem" onClick=${() => setNaming({ mode: 'rename', value: current?.name ?? '' })}>Rename</button>
                ${playlist !== 'main' && html`<button type="button" class="menu-item danger" role="menuitem" onClick=${() => setPendingPlaylistDelete(true)}>Delete playlist</button>`}`} />`}
          </div>
          ${data && onLcd()}
          <div class="add-video">
            <label class="btn">
              <${Icon} name="plus" size=${18} />Upload a file
              <input ref=${fileInput} type="file" accept="video/*,.mkv,.webm,.mov,.avi,.ts" class="sr-only" onChange=${onFile} disabled=${uploading !== null} />
            </label>
            ${data?.youtube && html`<form class="add-link" onSubmit=${addLink}>
              <input type="url" inputmode="url" placeholder="Paste a YouTube link (a video or a playlist)" aria-label="YouTube link" value=${link}
                onInput=${(e: Event) => setLink((e.target as HTMLInputElement).value)} />
              <button type="submit" class="btn" disabled=${adding || !link.trim()}>Add</button>
            </form>`}
          </div>
          ${uploading !== null && html`<div class="upload-progress"><div class="bar"><i style=${`width:${Math.round(uploading * 100)}%`}></i></div>
            <span class="faint">Uploading ${Math.round(uploading * 100)}%</span></div>`}
          <div class="faint drop-hint">You can also drop a video file anywhere here.</div>
          ${data?.youtube && html`<${TrailerFeedPanel} key=${data.playlist} api=${api} playlistId=${data.playlist} feed=${data.trailers ?? null}
            tmdbConfigured=${data.tmdbConfigured ?? false} now=${Date.now()} onChanged=${() => list.reload()} />`}
        </section>

        ${pending.length > 0 && html`<section class="card pending" aria-label="Downloading" data-testid="pending">
          <div class="pending-head">
            <span class="pending-title">${pendingTitle(pending)}</span>
            <span class="spacer"></span>
            <button type="button" class="btn sm ghost" aria-expanded=${showPending} onClick=${() => setShowPending(!showPending)}>${showPending ? 'Hide' : 'Show all'}</button>
          </div>
          ${pendingActive(pending) && html`<div class="bar"><i style=${`width:${Math.round(pendingActive(pending)!.progress * 100)}%`}></i></div>`}
          ${showPending && html`<div class="pending-list">${pending.map((v) => html`<div key=${v.id} class="pending-item" data-pending=${v.id}>
            <span class="pending-name">${v.title}</span><span class=${`video-status ${v.status}`}>${statusText(v)}</span>
            <button type="button" class="btn sm ghost" onClick=${() => act(() => api.cancelVideo(v.id))}>Cancel</button></div>`)}</div>`}
        </section>`}

        <section class="card flush" aria-label="Videos">
          ${data && !shown.length && !pending.length && (data.youtube && data.trailers
            ? html`<${Empty} title="Trailers on the way">They appear here as they download and convert.<//>`
            : html`<${Empty} title="No videos yet">${data.youtube ? 'Upload a clip, paste a YouTube link, or drop a file here.' : 'Upload a clip or drop a file here.'}<//>`)}
          ${data && !shown.length && pending.length > 0 && html`<${Empty} title="Nothing ready yet">Videos appear here once they're converted.<//>`}
          <div class="rows">
            ${shown.map((v, i) => {
              const working = WORKING.has(v.status);
              const isOpen = open === v.id;
              return html`<div key=${v.id} class=${`vrow ${isOpen ? 'open' : ''}`} data-video=${v.id} draggable="true"
                onDragStart=${() => { dragId.current = v.id; }} onDragEnd=${() => { dragId.current = null; }}
                onDragOver=${(e: DragEvent) => e.preventDefault()} onDrop=${(e: DragEvent) => { e.preventDefault(); dropOn(v.id); }}>
                <div class="vrow-main">
                  <span class="grip" title="Drag to reorder"><${Icon} name="grip" size=${18} /></span>
                  ${v.poster ? html`<img class="vrow-poster" src=${`/media/videos/${v.poster}`} alt="" />` : html`<div class="vrow-poster empty"></div>`}
                  <div class="vrow-text">
                    <div class="video-title">${v.title}</div>
                    <div class="video-meta">
                      ${v.durationSec ? html`<span>${formatTime(Math.round(v.durationSec))}</span>` : null}
                      <span>${modeSummary(v)}</span>
                      ${v.status !== 'ready' && html`<span class=${`video-status ${v.status}`}>${statusText(v)}</span>`}
                    </div>
                    ${working && html`<div class="bar"><i style=${`width:${Math.round(v.progress * 100)}%`}></i></div>`}
                  </div>
                  <div class="vrow-actions">
                    ${v.file && html`<button type="button" class="btn sm icon-only" aria-label=${`Play now: ${v.title}`} title="Play now"
                      onClick=${() => act(() => api.playVideo(v.id))}><${Icon} name="play" size=${16} /></button>`}
                    ${working && html`<button type="button" class="btn sm ghost" onClick=${() => act(() => api.cancelVideo(v.id))}>Cancel</button>`}
                    ${v.status === 'failed' && html`<button type="button" class="btn sm ghost" onClick=${() => act(() => api.retryVideo(v.id))}>Retry</button>`}
                    <button type="button" class="btn sm ghost" aria-label=${`Edit ${v.title}`} aria-expanded=${isOpen}
                      onClick=${() => setOpen(isOpen ? null : v.id)}>Edit</button>
                    <${Menu} ariaLabel=${`More for ${v.title}`} triggerClass="btn sm ghost icon-only" label=${html`<${Icon} name="more" size=${20} />`} items=${() => html`
                      ${playlists.filter((x) => x.id !== playlist).map((x) => html`<button type="button" class="menu-item" role="menuitem" data-move-to=${x.id}
                        onClick=${() => act(() => api.moveVideo(v.id, x.id))}>Move to ${x.name}</button>`)}
                      ${playlists.length > 1 && html`<div class="menu-sep"></div>`}
                      <button type="button" class="menu-item" role="menuitem" disabled=${i === 0} onClick=${() => move(v.id, -1)}>Move up</button>
                      <button type="button" class="menu-item" role="menuitem" disabled=${i === shown.length - 1} onClick=${() => move(v.id, 1)}>Move down</button>
                      <div class="menu-sep"></div>
                      <button type="button" class="menu-item danger" role="menuitem" onClick=${() => setPendingDelete(v)}>Delete</button>`} />
                  </div>
                </div>
                ${isOpen && html`<${VideoEdit} video=${v} api=${api} canPlay=${canPlay}
                  onSaved=${() => { setOpen(null); list.reload(); }} onClose=${() => setOpen(null)} />`}
              </div>`;
            })}
          </div>
        </section>

        ${data && html`<div class="videos-foot faint">
          <span>Videos ${size(data.disk.videosBytes)} · originals ${size(data.disk.sourcesBytes)}</span>
          <span class="spacer"></span>
          ${data.youtube && html`<span>yt-dlp ${data.ytdlp.version ?? 'not found'}</span>
            <button type="button" class="btn sm ghost" onClick=${updateYtdlp} disabled=${ytBusy}>${ytBusy ? 'Updating…' : 'Update yt-dlp'}</button>
            ${ytResult && html`<span>${ytResult}</span>`}`}
        </div>`}
      </div>
    </div>

    <${ConfirmDialog} open=${pendingPlaylistDelete} danger=${true} confirmLabel="Delete playlist"
      title=${current && current.count ? `Delete ${current.name} and its ${current.count} video${current.count === 1 ? '' : 's'}?` : `Delete ${current?.name ?? 'this playlist'}?`}
      onConfirm=${confirmPlaylistDelete} onCancel=${() => setPendingPlaylistDelete(false)}>
      ${current && current.count ? "The videos and their original files are removed too. It can't be undone." : 'It has no videos.'}
      Video slides set to it will play Main.
    <//>
    ${importing && html`<${YoutubeImportDialog} api=${api} link=${importing} playlist=${{ id: playlist, name: current?.name ?? 'Main' }}
      onDone=${imported} onCancel=${() => setImporting(null)}
      onJustThisVideo=${() => { const url = importing; setImporting(null); void addSingle(url); }} />`}
    <${ConfirmDialog} open=${pendingDelete !== null} danger=${true} confirmLabel="Delete"
      title=${`Delete "${pendingDelete?.title ?? ''}"?`} onConfirm=${confirmDelete} onCancel=${() => setPendingDelete(null)}>
      This removes the video and its original file. It can't be undone.
    <//>
  </div>`;
}

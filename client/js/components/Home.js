import { html, useState, useEffect, useRef } from '../lib.js';
import { api } from '../api.js';
import { clock } from '../util.js';
import { Icon, IconBtn } from './ui.js';

const ACCEPT = '.mp4,.mov,.webm,.mkv,.avi,.m4v';
const BUSY = new Set(['uploaded', 'transcribing']);

function ago(stamp) {
  if (!stamp) return '';
  const then = new Date(stamp.replace(' ', 'T') + 'Z').getTime();
  const m = Math.round((Date.now() - then) / 60000);
  if (m < 1) return 'just now';
  if (m < 60) return `${m} min ago`;
  if (m < 60 * 24) return `${Math.round(m / 60)} h ago`;
  return new Date(then).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' });
}

const STATUS = {
  uploaded: 'Queued', transcribing: 'Transcribing…', ready: 'Ready',
  rendering: 'Rendering…', rendered: 'Exported', error: 'Failed',
};

export function Home({ onOpen }) {
  const [sessions, setSessions] = useState(null);
  const [offline, setOffline] = useState(false);
  const [upload, setUpload] = useState(null);       // { name, progress, id, error }
  const [dragging, setDragging] = useState(false);
  const [renaming, setRenaming] = useState(null);
  const [confirming, setConfirming] = useState(null);
  const input = useRef();
  const autoOpen = useRef(null);

  const load = async () => {
    try {
      const { sessions } = await api.sessions();
      setSessions(sessions); setOffline(false);
      const mine = sessions.find(s => s.job_id === autoOpen.current);
      if (mine?.status === 'ready') { autoOpen.current = null; onOpen(mine.job_id); }
      if (mine?.status === 'error') { autoOpen.current = null; setUpload(null); }
    } catch { setOffline(true); }
  };

  useEffect(() => { load(); }, []);
  useEffect(() => {
    if (!sessions?.some(s => BUSY.has(s.status)) && !offline) return;
    const t = setInterval(load, 2000);
    return () => clearInterval(t);
  }, [sessions, offline]);

  const importFile = async file => {
    if (!file) return;
    setUpload({ name: file.name, progress: 0 });
    try {
      const { job_id } = await api.upload(file, p => setUpload(u => u && { ...u, progress: p }));
      autoOpen.current = job_id;
      setUpload({ name: file.name, progress: 1, id: job_id });
      load();
    } catch (err) {
      setUpload({ name: file.name, error: err.message });
    }
  };

  const rename = async (s, name) => {
    setRenaming(null);
    name = name.trim();
    if (!name || name === s.display_name) return;
    setSessions(list => list.map(x => (x.job_id === s.job_id ? { ...x, display_name: name } : x)));
    try { await api.rename(s.job_id, name); } catch { load(); }
  };

  const remove = async s => {
    setConfirming(null);
    try { await api.remove(s.job_id); } finally { load(); }
  };

  return html`<div class=${'home' + (dragging ? ' dragging' : '')}
    onDragOver=${e => { e.preventDefault(); setDragging(true); }}
    onDragLeave=${e => e.currentTarget === e.target && setDragging(false)}
    onDrop=${e => { e.preventDefault(); setDragging(false); importFile(e.dataTransfer.files[0]); }}>
    <header class="topbar">
      <span class="brand">WordLevel</span>
      <span class="grow"/>
      <button class="btn primary" onClick=${() => input.current.click()}><${Icon} name="plus" size=${13}/> Import media</button>
      <input ref=${input} type="file" accept=${ACCEPT} hidden onChange=${e => { importFile(e.target.files[0]); e.target.value = ''; }}/>
    </header>

    <main class="home-main">
      <div class="home-head">
        <h1>Projects</h1>
        <p class="muted">Import a talking-head recording. WordLevel transcribes it, tightens the pauses,
          finds your retakes, and lets you cut by editing the text.</p>
      </div>

      ${offline && html`<div class="notice error">
        Cannot reach the WordLevel server. Start it with <code>uvicorn main:app --port 8000</code> in the <code>server</code> folder.
      </div>`}

      ${upload && html`<div class=${'notice' + (upload.error ? ' error' : '')}>
        <b>${upload.name}</b>
        ${upload.error ? html` — ${upload.error}` : upload.id ? ' — uploaded, transcribing. The editor opens when it is ready.'
          : html` — uploading ${Math.round(upload.progress * 100)}%<div class="bar"><i style=${`width:${upload.progress * 100}%`}/></div>`}
        ${upload.error && html`<button class="link" onClick=${() => setUpload(null)}>Dismiss</button>`}
      </div>`}

      <div class="bin">
        <div class="bin-row bin-head"><span>Name</span><span>Duration</span><span>Status</span><span>Modified</span><span/></div>
        ${sessions?.map(s => {
          const openable = s.status === 'ready' || s.status === 'rendered';
          return html`<div class=${'bin-row' + (openable ? ' can' : '')} key=${s.job_id}
            onDblClick=${() => openable && renaming !== s.job_id && onOpen(s.job_id)}>
            <span class="bin-name">
              ${renaming === s.job_id
                ? html`<input type="text" value=${s.display_name} ref=${el => el && el.dataset.f !== '1' && (el.dataset.f = '1', el.focus(), el.select())}
                    onBlur=${e => rename(s, e.target.value)}
                    onKeyDown=${e => { if (e.key === 'Enter') e.target.blur(); if (e.key === 'Escape') setRenaming(null); }}/>`
                : html`<button class="bin-open" disabled=${!openable} onClick=${() => onOpen(s.job_id)}>${s.display_name}</button>`}
            </span>
            <span class="mono">${s.duration ? clock(s.duration) : '—'}</span>
            <span class=${'status st-' + s.status} title=${s.error || ''}>${STATUS[s.status] || s.status}${s.status === 'error' && s.error ? html`<em> — ${s.error}</em>` : ''}</span>
            <span class="muted">${ago(s.updated_at)}</span>
            <span class="bin-actions">
              ${confirming === s.job_id
                ? html`<button class="btn sm danger" onClick=${() => remove(s)}>Delete</button>
                       <button class="btn sm" onClick=${() => setConfirming(null)}>Cancel</button>`
                : html`<${IconBtn} icon="pencil" label="Rename" onClick=${() => setRenaming(s.job_id)}/>
                       <${IconBtn} icon="trash" label="Delete project and its media" onClick=${() => setConfirming(s.job_id)}/>`}
            </span>
          </div>`;
        })}
        ${sessions && !sessions.length && html`<div class="bin-empty">
          No projects yet. Drop a video anywhere in this window, or use Import media.
          <span class="muted">MP4, MOV, WebM, MKV, AVI</span>
        </div>`}
      </div>
    </main>
    ${dragging && html`<div class="drop-veil">Drop to import</div>`}
  </div>`;
}

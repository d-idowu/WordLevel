import { html, useState, useEffect, useRef } from '../lib.js';
import { useStore, useDerived, get, set, setUi, openProject, closeProject, flushSave, undo, redo,
  addRangeCut, restorePiece, renderOperations } from '../store.js';
import { api } from '../api.js';
import * as player from '../player.js';
import { buildXmeml, buildFcpxml, buildEdl } from '../export.js';
import { dur, downloadText, isMac, modKey } from '../util.js';
import { Icon, IconBtn, Dialog, toast } from './ui.js';
import { Transcript, Retakes, targetWords, applyToWords, transcriptSelection } from './Transcript.js';
import { Monitor, Inspector } from './Monitor.js';
import { Timeline, timelineApi } from './Timeline.js';

const MOD = isMac ? '⌘' : 'Ctrl+';

// ── keyboard ────────────────────────────────────────────────────────────────

function onKey(e) {
  const tag = e.target.tagName;
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') {
    if (e.key === 'Escape') e.target.blur();
    return;
  }
  const { ui } = get();
  if (ui.dialog) return;
  const mod = modKey(e), k = e.key.length === 1 ? e.key.toLowerCase() : e.key;
  const done = () => e.preventDefault();

  if (mod && k === 'z') { e.shiftKey ? redo() : undo(); return done(); }
  if (mod && k === 'y') { redo(); return done(); }
  if (mod && k === 'e') { setUi({ dialog: 'export' }); return done(); }
  if (mod || e.altKey) return;

  switch (k) {
    case ' ': player.toggle(); return done();
    case 'k': player.shuttle(0); return done();
    case 'l': player.shuttle(1); return done();
    case 'j': player.shuttle(-1); return done();
    case 'ArrowLeft':  player.step(e.shiftKey ? -5 : -1); return done();
    case 'ArrowRight': player.step(e.shiftKey ? 5 : 1); return done();
    case 'ArrowUp':    player.jumpEdit(-1); return done();
    case 'ArrowDown':  player.jumpEdit(1); return done();
    case 'Home': player.seek(0); return done();
    case 'End':  player.seek(get().duration); return done();
    case 'i': setUi({ markIn: player.now, markOut: ui.markOut != null && ui.markOut <= player.now ? null : ui.markOut }); return done();
    case 'o': setUi({ markOut: player.now, markIn: ui.markIn != null && ui.markIn >= player.now ? null : ui.markIn }); return done();
    case 'p': setUi({ mode: ui.mode === 'program' ? 'source' : 'program' }); return done();
    case '=': case '+': timelineApi.zoomBy(1.4); return done();
    case '-': case '_': timelineApi.zoomBy(1 / 1.4); return done();
    case '\\': timelineApi.fit(); return done();
    case '?': setUi({ dialog: 'keys' }); return done();
    case 'Escape': setUi({ markIn: null, markOut: null, selected: null }); window.getSelection().removeAllRanges(); return;
    case 'b': applyToWords(targetWords(player.now), 'bleep'); return done();
    case 'm': applyToWords(targetWords(player.now), 'mute'); return done();
    case 'r': applyToWords(targetWords(player.now), 'keep'); return done();
    case 'Delete': case 'Backspace': {
      done();
      // Most specific target wins: selected text, then a marked range,
      // then a selected cut (deleting a cut restores it), then the word at the playhead.
      if (transcriptSelection().length) return applyToWords(transcriptSelection(), 'cut');
      if (ui.markIn != null || ui.markOut != null) {
        addRangeCut(ui.markIn ?? 0, ui.markOut ?? get().duration);
        return setUi({ markIn: null, markOut: null });
      }
      if (ui.selected) return restorePiece(ui.selected);
      return applyToWords(targetWords(player.now), 'cut');
    }
  }
}

const KEYS = [
  ['Playback', [['Space', 'Play / pause'], ['J  K  L', 'Reverse · stop · forward (press again to go faster)'],
    ['←  →', 'Step one frame (Shift: five)'], ['↑  ↓', 'Previous / next edit point'], ['Home  End', 'Start / end'],
    ['P', 'Switch Source / Program monitor']]],
  ['Editing', [['⌫', 'Cut the selected words, marked range, or word at the playhead'], ['I  O', 'Mark in / out'],
    ['Esc', 'Clear marks and selection'], ['B', 'Bleep'], ['M', 'Mute'], ['R', 'Restore'],
    [`${MOD}Z`, 'Undo'], [`${isMac ? '⇧⌘Z' : 'Ctrl+Y'}`, 'Redo']]],
  ['Timeline', [['+  −', 'Zoom in / out'], ['\\', 'Fit the whole sequence'], [`${MOD}scroll`, 'Zoom at the pointer'],
    ['Drag', 'Mark a range · drag the ruler to scrub'], ['Double-click a cut', 'Restore it'], [`${MOD}E`, 'Export']]],
];

function KeysDialog({ onClose }) {
  return html`<${Dialog} title="Keyboard shortcuts" onClose=${onClose} wide>
    <div class="keys">${KEYS.map(([group, rows]) => html`<section><h3>${group}</h3>
      ${rows.map(([k, what]) => html`<div class="key-row"><kbd>${k}</kbd><span>${what}</span></div>`)}</section>`)}
    </div>
  <//>`;
}

// ── export ──────────────────────────────────────────────────────────────────

function ExportDialog({ onClose }) {
  const project = useStore(s => s.project);
  const d = useDerived();
  const stem = project.name.replace(/\.[^.]+$/, '');
  const [name, setName] = useState(`${stem} (edit)`);
  const [job, setJob] = useState(null);        // { state: 'rendering' | 'done' | 'error', error }
  const timer = useRef(0);
  useEffect(() => () => clearInterval(timer.current), []);

  const safe = (name.trim() || 'edit').replace(/[\\/:*?"<>|]/g, '-');
  const info = { name: safe, mediaPath: project.mediaPath, meta: project.meta, keeps: d.keeps, duration: d.duration };

  const render = async () => {
    setJob({ state: 'rendering' });
    try {
      await flushSave();
      const a = get().edit.audio;
      await api.render({
        job_id: project.id,
        operations: renderOperations(),
        output_filename: `${safe}.mp4`,
        audio: { noise_gate: a.denoise, compressor: a.compress, loudnorm: a.loudnorm, target_lufs: a.lufs },
      });
      timer.current = setInterval(async () => {
        try {
          const s = await api.status(project.id);
          if (s.status === 'rendering') return;
          clearInterval(timer.current);
          if (s.status === 'rendered') { setJob({ state: 'done' }); window.location.href = api.downloadUrl(project.id); }
          else setJob({ state: 'error', error: s.error || 'The render failed.' });
        } catch { /* keep polling through a blip */ }
      }, 1500);
    } catch (err) {
      setJob({ state: 'error', error: err.message });
    }
  };

  const save = (ext, build, type) => {
    downloadText(`${safe}.${ext}`, build(info), type);
    toast(`Saved ${safe}.${ext}`);
  };

  return html`<${Dialog} title="Export" onClose=${onClose}>
    <p class="export-summary">${d.keeps.length} clips · <b>${dur(d.edited)}</b> from ${dur(d.duration)} of source</p>
    <label class="field stack">
      <span class="field-label">Name</span>
      <input type="text" value=${name} spellcheck="false" onInput=${e => setName(e.target.value)}/>
    </label>

    <section class="export-block">
      <h3>Finished video</h3>
      <p class="hint">H.264 MP4 with cuts, bleeps, mutes and audio processing applied.</p>
      ${job?.state === 'rendering'
        ? html`<div class="bar busy"><i/></div><p class="hint">Rendering… this can take a while for long videos.</p>`
        : html`<button class="btn primary" onClick=${render}>Render MP4</button>`}
      ${job?.state === 'done' && html`<p class="hint ok">Done — the download has started.</p>`}
      ${job?.state === 'error' && html`<pre class="error-box">${job.error}</pre>`}
    </section>

    <section class="export-block">
      <h3>Continue in another editor</h3>
      <p class="hint">Opens as a cut-up sequence that points at your original file, so you can keep editing with full quality.
        Carries cuts only — bleeps and mutes need the rendered video.</p>
      <div class="export-row">
        <button class="btn" onClick=${() => save('xml', buildXmeml, 'application/xml')}>Premiere Pro / Resolve <em>.xml</em></button>
        <button class="btn" onClick=${() => save('fcpxml', buildFcpxml, 'application/xml')}>Final Cut Pro <em>.fcpxml</em></button>
        <button class="btn" onClick=${() => save('edl', buildEdl, 'text/plain')}>EDL <em>.edl</em></button>
      </div>
      <p class="hint mono path" title="The media file these sequences link to">${project.mediaPath}</p>
    </section>
  <//>`;
}

// ── shell ───────────────────────────────────────────────────────────────────

function TopBar({ onExit }) {
  const project = useStore(s => s.project);
  const saving = useStore(s => s.saving);
  const canUndo = useStore(s => s.history.length > 0);
  const canRedo = useStore(s => s.future.length > 0);
  const [renaming, setRenaming] = useState(false);

  const rename = async value => {
    setRenaming(false);
    const name = value.trim();
    if (!name || name === project.name) return;
    set(s => ({ project: { ...s.project, name } }));
    try { await api.rename(project.id, name); } catch { toast('Could not rename the project'); }
  };

  return html`<header class="topbar">
    <button class="btn ghost" onClick=${onExit} title="Back to projects"><${Icon} name="back" size=${13}/> Projects</button>
    <span class="tl-sep"/>
    ${renaming
      ? html`<input class="title-input" type="text" value=${project.name} ref=${el => el && el.dataset.f !== '1' && (el.dataset.f = '1', el.focus(), el.select())}
          onBlur=${e => rename(e.target.value)}
          onKeyDown=${e => { if (e.key === 'Enter') e.target.blur(); if (e.key === 'Escape') setRenaming(false); }}/>`
      : html`<button class="title" onClick=${() => setRenaming(true)} title="Rename project">${project.name}</button>`}
    <span class=${'save-state ' + saving}>${saving === 'saving' ? 'Saving…' : saving === 'error' ? 'Not saved — server unreachable' : 'Saved'}</span>
    <span class="grow"/>
    <${IconBtn} icon="undo" label="Undo" keys=${`${MOD}Z`} disabled=${!canUndo} onClick=${undo}/>
    <${IconBtn} icon="redo" label="Redo" keys=${isMac ? '⇧⌘Z' : 'Ctrl+Y'} disabled=${!canRedo} onClick=${redo}/>
    <${IconBtn} icon="keys" label="Keyboard shortcuts" keys="?" onClick=${() => setUi({ dialog: 'keys' })}/>
    <button class="btn primary" onClick=${() => setUi({ dialog: 'export' })} title=${`Export (${MOD}E)`}>
      <${Icon} name="export" size=${13}/> Export</button>
  </header>`;
}

export function Editor({ id, onExit }) {
  const project = useStore(s => s.project);
  const tab = useStore(s => s.ui.leftTab);
  const dialog = useStore(s => s.ui.dialog);
  const groups = useStore(s => s.groups);
  const takes = useStore(s => s.edit.takes);
  const [error, setError] = useState(null);
  const root = useRef();

  useEffect(() => {
    openProject(id).catch(err => setError(err.message));
    window.addEventListener('keydown', onKey);
    window.addEventListener('beforeunload', flushSave);
    return () => {
      window.removeEventListener('keydown', onKey);
      window.removeEventListener('beforeunload', flushSave);
      closeProject();
    };
  }, [id]);

  const startResize = e => {
    e.preventDefault();
    const move = ev => {
      const w = Math.min(Math.max(ev.clientX - root.current.getBoundingClientRect().left, 260), window.innerWidth - 620);
      root.current.style.setProperty('--left-w', `${w}px`);
      localStorage.setItem('wl-left-w', w);
    };
    const up = () => { window.removeEventListener('mousemove', move); window.removeEventListener('mouseup', up); };
    window.addEventListener('mousemove', move);
    window.addEventListener('mouseup', up);
  };

  if (error) {
    return html`<div class="fullmsg"><p>Could not open this project.</p><pre class="error-box">${error}</pre>
      <button class="btn" onClick=${onExit}>Back to projects</button></div>`;
  }
  if (!project || project.id !== id) return html`<div class="fullmsg"><p class="muted">Opening project…</p></div>`;

  const open = groups.filter(g => takes[g.key] == null).length;
  const leftW = localStorage.getItem('wl-left-w');

  return html`<div class="editor" ref=${root} style=${leftW ? `--left-w:${leftW}px` : ''}>
    <${TopBar} onExit=${onExit}/>
    <div class="workspace">
      <section class="panel left">
        <header class="panel-head">
          <div class="tabs" role="tablist">
            <button role="tab" aria-selected=${tab === 'transcript'} class=${tab === 'transcript' ? 'on' : ''}
              onClick=${() => setUi({ leftTab: 'transcript' })}>Transcript</button>
            <button role="tab" aria-selected=${tab === 'retakes'} class=${tab === 'retakes' ? 'on' : ''}
              onClick=${() => setUi({ leftTab: 'retakes' })}>Retakes${groups.length ? html` <span class=${'count' + (open ? ' hot' : '')}>${open || groups.length}</span>` : ''}</button>
          </div>
        </header>
        ${tab === 'transcript' ? html`<${Transcript}/>` : html`<${Retakes}/>`}
      </section>
      <div class="splitter" onMouseDown=${startResize} role="separator" aria-orientation="vertical"/>
      <${Monitor}/>
      <${Inspector}/>
    </div>
    <${Timeline}/>
    ${dialog === 'export' && html`<${ExportDialog} onClose=${() => setUi({ dialog: null })}/>`}
    ${dialog === 'keys' && html`<${KeysDialog} onClose=${() => setUi({ dialog: null })}/>`}
  </div>`;
}

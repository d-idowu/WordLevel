import { html, useEffect, useRef, useState } from '../lib.js';
import { useStore, useDerived, get, setUi, setPacing, setFillers, setAudio, toggleFiller, runAiFillers, clearAiFillers, setAiLevel } from '../store.js';
import { SUGGESTED_FILLERS, AI_LEVELS, toEdited, norm } from '../derive.js';
import { api } from '../api.js';
import * as player from '../player.js';
import { tc, dur } from '../util.js';
import { IconBtn } from './ui.js';

/** Timecode readout that updates from the player without re-rendering. */
export function Timecode({ cls = '' }) {
  const ref = useRef();
  const mode = useStore(s => s.ui.mode);
  const d = useDerived();
  const fps = useStore(s => s.project?.meta?.fps) || 30;
  useEffect(() => {
    const show = t => { if (ref.current) ref.current.textContent = tc(mode === 'program' ? toEdited(d.keeps, t) : t, fps); };
    show(player.now);
    return player.onTime(show);
  }, [mode, d, fps]);
  // No children: the text is written imperatively so playback never re-renders.
  return html`<span class=${'tc ' + cls} ref=${ref}/>`;
}

export function Monitor() {
  const project = useStore(s => s.project);
  const mode = useStore(s => s.ui.mode);
  const playing = useStore(s => s.playing);
  const rate = useStore(s => s.rate);
  const d = useDerived();
  const video = useRef();
  const [error, setError] = useState(null);
  const meta = project.meta;
  const fps = meta?.fps || 30;

  useEffect(() => {
    player.attach(video.current);
    return () => { player.pause(); player.attach(null); };
  }, [project.id]);

  const total = mode === 'program' ? d.edited : d.duration;
  const info = meta?.has_video ? `${meta.width}×${meta.height} · ${+fps.toFixed(2)} fps` : meta ? 'Audio only' : '';

  return html`<section class="panel monitor">
    <header class="panel-head">
      <div class="tabs" role="tablist">
        <button role="tab" aria-selected=${mode === 'source'} class=${mode === 'source' ? 'on' : ''}
          onClick=${() => setUi({ mode: 'source' })} title="Play the original recording (P)">Source</button>
        <button role="tab" aria-selected=${mode === 'program'} class=${mode === 'program' ? 'on' : ''}
          onClick=${() => setUi({ mode: 'program' })} title="Play the edit: cuts are skipped live (P)">Program</button>
      </div>
      <span class="muted">${info}</span>
    </header>
    <div class="viewer" onClick=${player.toggle}>
      <video ref=${video} src=${api.videoUrl(project.id)} playsinline preload="auto"
        onError=${() => setError('This file cannot be played in the browser preview.')}></video>
      ${error && html`<div class="viewer-msg">${error}</div>`}
      ${!error && meta && !meta.has_video && html`<div class="viewer-msg">Audio only</div>`}
    </div>
    <div class="transport">
      <${Timecode} cls="lg"/>
      <div class="transport-btns">
        <${IconBtn} icon="toStart" label="Go to start" keys="Home" onClick=${() => player.seek(0)}/>
        <${IconBtn} icon="prevEdit" label="Previous edit point" keys="↑" onClick=${() => player.jumpEdit(-1)}/>
        <${IconBtn} icon="stepBack" label="Step back one frame" keys="←" onClick=${() => player.step(-1)}/>
        <button class="ib play" title="Play / pause (Space)" aria-label="Play or pause" onClick=${player.toggle}>
          ${playing ? html`<svg width="16" height="16" viewBox="0 0 16 16"><path d="M3.5 2.5h3.2v11H3.5zM9.3 2.5h3.2v11H9.3z" fill="currentColor"/></svg>`
                    : html`<svg width="16" height="16" viewBox="0 0 16 16"><path d="M4 2.5v11l9.5-5.5z" fill="currentColor"/></svg>`}
        </button>
        <${IconBtn} icon="stepFwd" label="Step forward one frame" keys="→" onClick=${() => player.step(1)}/>
        <${IconBtn} icon="nextEdit" label="Next edit point" keys="↓" onClick=${() => player.jumpEdit(1)}/>
        <${IconBtn} icon="toEnd" label="Go to end" keys="End" onClick=${() => player.seek(d.duration)}/>
      </div>
      <span class="transport-right">
        ${rate !== 1 && html`<span class="rate">${rate}×</span>`}
        <span class="tc dim" title=${mode === 'program' ? 'Edited duration' : 'Source duration'}>${tc(total, fps)}</span>
      </span>
    </div>
  </section>`;
}

// ── Inspector ───────────────────────────────────────────────────────────────

function Slider({ label, value, min, max, step, unit = 's', onInput, disabled }) {
  return html`<label class=${'field' + (disabled ? ' off' : '')}>
    <span class="field-label">${label}</span>
    <input type="range" min=${min} max=${max} step=${step} value=${value} disabled=${disabled}
      onInput=${e => onInput(+e.target.value)}/>
    <span class="field-value">${value.toFixed(2)}${unit}</span>
  </label>`;
}

function Check({ label, checked, onChange, hint }) {
  return html`<label class="check" title=${hint}>
    <input type="checkbox" checked=${checked} onChange=${e => onChange(e.target.checked)}/>
    <span>${label}</span>
  </label>`;
}

/** Contextual filler detection: a local model scans for possible fillers and rates each one. */
function AiFillers() {
  const ai = useStore(s => s.edit.ai);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState(null);       // { error, text }
  const items = ai?.items || [];

  const run = async () => {
    setBusy(true); setNote(null);
    try {
      const r = await runAiFillers();
      if (!r.candidates) setNote({ text: 'The model found no possible fillers in this transcript.' });
      else if (!r.items.length) setNote({ error: true, text: 'The model did not return usable ratings. Try a larger model.' });
    } catch (err) {
      setNote({ error: true, text: err.message });
    }
    setBusy(false);
  };

  const level = ai?.level || 'medium';
  const count = l => items.filter(it => it.confidence >= AI_LEVELS[l]).length;
  const LABEL = { high: 'High', medium: 'Medium', low: 'Low' };
  const TIP = {
    high: 'Only cut what the model is very sure about (70% or more)',
    medium: 'Cut what the model thinks is probably a filler (55% or more)',
    low: 'Cut anything the model thinks could be a filler (35% or more). Expect some wrong cuts',
  };

  return html`<div class="ai">
    <div class="ai-row">
      <button class="btn sm" disabled=${busy} onClick=${run}
        title="A model on this computer scans the transcript for possible fillers and rates each one in context">
        ${busy ? 'Scanning…' : items.length ? 'Re-scan with AI' : 'Scan with AI'}</button>
      ${ai && !busy && html`<button class="link" onClick=${clearAiFillers}>Clear</button>`}
    </div>
    ${busy && html`<div class="bar busy"><i/></div>`}
    ${items.length > 0 && !busy && html`
      <div class="field-label ai-label">Confidence needed to cut</div>
      <div class="seg" role="radiogroup" aria-label="Confidence needed to cut">
        ${['high', 'medium', 'low'].map(l => html`<button role="radio" aria-checked=${level === l}
          class=${level === l ? 'on' : ''} title=${TIP[l]} onClick=${() => setAiLevel(l)}>
          ${LABEL[l]}<em>${count(l)}</em></button>`)}
      </div>
      <p class="hint">${`${ai.model} rated ${items.length} possible ${items.length === 1 ? 'filler' : 'fillers'}; ${count(level)} meet this threshold. Hover a word in the transcript to see its rating.`}</p>`}
    ${!items.length && !busy && !note && html`<p class="hint">Uses a model on this computer (Ollama) to tell
      “it was, like, huge” from “I like it”. Nothing is uploaded.</p>`}
    ${note && html`<p class=${'hint' + (note.error ? ' err' : '')}>${note.text}</p>`}
  </div>`;
}

export function Inspector() {
  const edit = useStore(s => s.edit);
  const d = useDerived();
  const [draft, setDraft] = useState('');
  const { pacing, fillers, audio } = edit;
  const saved = d.duration - d.edited;
  const pct = d.duration ? Math.round((saved / d.duration) * 100) : 0;
  const chips = [...new Set([...fillers.list, ...SUGGESTED_FILLERS])];
  const s = d.stats;

  const addFiller = e => {
    e.preventDefault();
    const w = norm(draft);
    if (w && !fillers.list.includes(w)) toggleFiller(w);
    setDraft('');
  };

  const row = (label, n, extra, cls) => html`<div class="stat-row">
    <span><i class=${'sw ' + cls}/>${label}</span><span>${n}${extra ? html` <em>${extra}</em>` : ''}</span></div>`;

  return html`<aside class="panel inspector">
    <header class="panel-head"><span class="panel-title">Inspector</span></header>
    <div class="inspector-body">
      <section>
        <h3>Sequence</h3>
        <div class="durations">
          <div><span class="muted">Source</span><b>${dur(d.duration)}</b></div>
          <div><span class="muted">Edited</span><b>${dur(d.edited)}</b></div>
          <div><span class="muted">Removed</span><b>${dur(saved)} <em>${pct}%</em></b></div>
        </div>
        <div class="bar" title=${`${pct}% removed`}><i style=${`width:${100 - pct}%`}/></div>
        ${row('Pauses tightened', s.silences, s.silences ? `−${dur(s.silenceSec)}` : '', 'silence')}
        ${row('Filler words', s.fillers, '', 'filler')}
        ${row('Retakes cut', s.retakes, '', 'retake')}
        ${row('Manual cuts', s.manual, '', 'manual')}
        ${row('Bleeps / mutes', `${s.bleeps} / ${s.mutes}`, '', 'bleep')}
      </section>

      <section>
        <h3><${Check} label="Pacing" checked=${pacing.on} onChange=${on => setPacing({ on })}
          hint="Shorten long pauses instead of leaving dead air"/></h3>
        <${Slider} label="Tighten pauses longer than" value=${pacing.min} min=${0.3} max=${3} step=${0.05}
          disabled=${!pacing.on} onInput=${v => setPacing({ min: v, keep: Math.min(pacing.keep, v - 0.05) })}/>
        <${Slider} label="Leave this much pause" value=${pacing.keep} min=${0} max=${1} step=${0.05}
          disabled=${!pacing.on} onInput=${v => setPacing({ keep: Math.min(v, pacing.min - 0.05) })}/>
        <p class="hint">Applies everywhere at once. Click a pause chip in the transcript to exempt it.</p>
      </section>

      <section>
        <h3><${Check} label="Remove filler words" checked=${fillers.on} onChange=${on => setFillers({ on })}/></h3>
        <div class=${'chips' + (fillers.on ? '' : ' off')}>
          ${chips.map(w => html`<button class=${'chip' + (fillers.list.includes(w) ? ' on' : '')}
            aria-pressed=${fillers.list.includes(w)} onClick=${() => toggleFiller(w)}>${w}</button>`)}
        </div>
        <form class="add-filler" onSubmit=${addFiller}>
          <input type="text" placeholder="Add a word or phrase" value=${draft} spellcheck="false"
            onInput=${e => setDraft(e.target.value)}/>
          <button class="btn sm" type="submit" disabled=${!norm(draft)}>Add</button>
        </form>
        <${AiFillers}/>
      </section>

      <section>
        <h3>Audio on export</h3>
        <${Check} label="Noise reduction" checked=${audio.denoise} onChange=${v => setAudio({ denoise: v })}/>
        <${Check} label="Compressor" checked=${audio.compress} onChange=${v => setAudio({ compress: v })}/>
        <${Check} label="Loudness normalise" checked=${audio.loudnorm} onChange=${v => setAudio({ loudnorm: v })}/>
        <label class=${'field' + (audio.loudnorm ? '' : ' off')}>
          <span class="field-label">Target</span>
          <select disabled=${!audio.loudnorm} value=${audio.lufs} onChange=${e => setAudio({ lufs: +e.target.value })}>
            <option value="-14">−14 LUFS · YouTube</option>
            <option value="-16">−16 LUFS · Podcast</option>
            <option value="-23">−23 LUFS · Broadcast</option>
          </select>
        </label>
        <p class="hint">Applied when you render. The live preview plays the original audio.</p>
      </section>
    </div>
  </aside>`;
}

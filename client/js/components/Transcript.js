import { html, useState, useMemo, useEffect, useRef } from '../lib.js';
import { useStore, useDerived, get, setWords, setAllSimilar, toggleSilence, toggleFiller, chooseTake, keepLastTakes } from '../store.js';
import { norm, normWords } from '../derive.js';
import { onTime, seek, playRange } from '../player.js';
import { clock, dur, wordAt } from '../util.js';
import { Icon, IconBtn, openMenu, toast } from './ui.js';

let bodyEl = null;

/** Word indices covered by the browser text selection inside the transcript. */
export function transcriptSelection() {
  const sel = window.getSelection();
  if (!bodyEl || !sel.rangeCount || sel.isCollapsed) return [];
  const range = sel.getRangeAt(0);
  if (!bodyEl.contains(range.commonAncestorContainer)) return [];
  const out = [];
  for (const el of bodyEl.querySelectorAll('.w')) {
    if (range.intersectsNode(el) && range.toString().trim()) out.push(+el.dataset.i);
  }
  return out;
}

/** The words an action should apply to: the selection, else the word under the playhead. */
export function targetWords(now) {
  const sel = transcriptSelection();
  if (sel.length) return sel;
  const { words } = get();
  const i = wordAt(words, now);
  return i >= 0 && now <= words[i].end + 0.05 ? [i] : [];
}

export function applyToWords(indices, status) {
  if (!indices.length) return;
  setWords(indices, status);
  window.getSelection().removeAllRanges();
}

function paragraphs(words) {
  const out = [];
  let from = 0;
  for (let i = 1; i < words.length; i++) {
    const gap = words[i].start - words[i - 1].end;
    const long = i - from >= 45 && /[.?!]$/.test(words[i - 1].text || '');
    if (gap >= 0.9 || long || i - from >= 90) { out.push([from, i - 1]); from = i; }
  }
  if (words.length) out.push([from, words.length - 1]);
  return out;
}

export function Transcript() {
  const words = useStore(s => s.words);
  const d = useDerived();
  const [query, setQuery] = useState('');
  const [hitAt, setHitAt] = useState(0);
  const body = useRef();
  const paras = useMemo(() => paragraphs(words), [words]);

  const hits = useMemo(() => {
    const q = norm(query).split(' ').filter(Boolean);
    if (!q.length) return [];
    const n = normWords(words), out = [];
    for (let i = 0; i + q.length <= n.length; i++) {
      if (q.every((tok, k) => (k === q.length - 1 ? n[i + k].startsWith(tok) : n[i + k] === tok))) {
        for (let k = 0; k < q.length; k++) out.push(i + k);
      }
    }
    return out;
  }, [query, words]);
  const hitSet = useMemo(() => new Set(hits), [hits]);

  // Follow the playhead without re-rendering thousands of words.
  useEffect(() => {
    bodyEl = body.current;
    let current = -1;
    const off = onTime(t => {
      let i = wordAt(words, t);
      if (i >= 0 && t > words[i].end + 0.25) i = -1;
      if (i === current) return;
      body.current.querySelector('.w.now')?.classList.remove('now');
      current = i;
      if (i < 0) return;
      const el = body.current.querySelector(`.w[data-i="${i}"]`);
      if (!el) return;
      el.classList.add('now');
      if (get().playing) {
        const box = body.current.getBoundingClientRect(), r = el.getBoundingClientRect();
        if (r.top < box.top + 20 || r.bottom > box.bottom - 40) el.scrollIntoView({ block: 'center', behavior: 'smooth' });
      }
    });
    return () => { off(); bodyEl = null; };
  }, [words]);

  const jumpToHit = dir => {
    if (!hits.length) return;
    const next = (hitAt + dir + hits.length) % hits.length;
    setHitAt(next);
    seek(words[hits[next]].start);
    body.current.querySelector(`.w[data-i="${hits[next]}"]`)?.scrollIntoView({ block: 'center' });
  };

  const onClick = e => {
    const gap = e.target.closest('.gap.can');
    if (gap) return toggleSilence(+gap.dataset.gap);
    const time = e.target.closest('.ptime');
    if (time) return seek(+time.dataset.t);
    if (!window.getSelection().isCollapsed) return;
    const w = e.target.closest('.w');
    if (w) seek(words[+w.dataset.i].start);
  };

  const onContext = e => {
    const el = e.target.closest('.w');
    if (!el) return;
    const i = +el.dataset.i;
    const sel = transcriptSelection();
    const target = sel.includes(i) ? sel : [i];
    const many = target.length > 1;
    const word = words[i].word;
    const isFiller = get().edit.fillers.list.includes(norm(word));
    openMenu(e, [
      { label: many ? `Cut ${target.length} words` : 'Cut word', keys: '⌫', onClick: () => applyToWords(target, 'cut') },
      { label: 'Bleep', keys: 'B', onClick: () => applyToWords(target, 'bleep') },
      { label: 'Mute', keys: 'M', onClick: () => applyToWords(target, 'mute') },
      { label: 'Restore', keys: 'R', onClick: () => applyToWords(target, 'keep') },
      !many && 'sep',
      !many && { label: `Cut every “${word}”`, onClick: () => toast(`Cut ${setAllSimilar(word, 'cut')} × “${word}”`) },
      !many && { label: `Bleep every “${word}”`, onClick: () => toast(`Bleeped ${setAllSimilar(word, 'bleep')} × “${word}”`) },
      !many && { label: `Restore every “${word}”`, onClick: () => setAllSimilar(word, 'keep') },
      !many && 'sep',
      !many && { label: isFiller ? `Stop treating “${word}” as filler` : `Treat “${word}” as a filler word`, onClick: () => toggleFiller(word) },
    ]);
  };

  const gapChip = key => {
    const g = d.gaps.get(key);
    if (!g || g.dur < 0.4) return null;
    const cls = 'gap' + (g.cut ? ' cut' : '') + (g.eligible ? ' can' : '');
    const tip = !g.eligible ? `${g.dur.toFixed(2)}s pause (shorter than the pacing threshold)`
      : g.cut ? 'Pause tightened — click to keep it at full length' : 'Pause kept — click to tighten it';
    return html`<span class=${cls} data-gap=${key} title=${tip}>${g.dur.toFixed(1)}s</span>`;
  };

  const renderWord = i => {
    const w = words[i], st = d.status[i];
    let cls = 'w';
    if (st !== 'keep') cls += ` ${st} r-${d.reason[i]}`;
    else if (d.filler[i]) cls += ' filler';
    if (d.take[i] >= 0) cls += ' tk';
    if (hitSet.has(i)) cls += ' hit';
    const conf = d.aiConf.get(i);
    if (conf != null) cls += ' ai';
    const tip = conf != null ? `AI: ${conf}% likely a filler` : undefined;
    return [html`<span class=${cls} data-i=${i} title=${tip}>${w.text || w.word}</span>`, ' ', gapChip(i)];
  };

  return html`<div class="transcript">
    <div class="panel-tools">
      <label class="search">
        <${Icon} name="search" size=${13}/>
        <input type="text" placeholder="Find in transcript" value=${query} spellcheck="false"
          onInput=${e => { setQuery(e.target.value); setHitAt(0); }}
          onKeyDown=${e => e.key === 'Enter' && jumpToHit(e.shiftKey ? -1 : 1)}/>
        ${query && html`<span class="search-count">${hits.length ? `${Math.min(hitAt + 1, hits.length)}/${hits.length}` : 'none'}</span>`}
      </label>
    </div>
    <div class="transcript-body" ref=${body} onClick=${onClick} onContextMenu=${onContext}>
      ${!words.length && html`<p class="empty">No speech was found in this clip.</p>`}
      ${paras.map(([from, to], pi) => {
        const out = [];
        for (let i = from; i <= to; i++) out.push(renderWord(i));
        return html`<div class="para" key=${from}>
          <button class="ptime" data-t=${words[from].start} title="Jump here">${clock(words[from].start)}</button>
          <p>${pi === 0 && gapChip(-1)}${out}</p>
        </div>`;
      })}
    </div>
  </div>`;
}

// ── Retakes panel ───────────────────────────────────────────────────────────

export function Retakes() {
  const groups = useStore(s => s.groups);
  const takes = useStore(s => s.edit.takes);
  const unresolved = groups.filter(g => takes[g.key] == null).length;

  if (!groups.length) {
    return html`<div class="retakes"><p class="empty">
      No repeated lines found. When you restart a sentence or say a line twice,
      the attempts show up here so you can keep the best one.</p></div>`;
  }

  return html`<div class="retakes">
    <div class="panel-tools">
      <span class="muted">${groups.length} repeated ${groups.length === 1 ? 'line' : 'lines'}${unresolved ? ` · ${unresolved} to review` : ' · all resolved'}</span>
      <button class="btn sm" disabled=${!unresolved} onClick=${keepLastTakes}
        title="For every unreviewed line, keep the final attempt and cut the earlier ones">Keep last takes</button>
    </div>
    <div class="retakes-body">
      ${groups.map((g, gi) => {
        const chosen = takes[g.key];
        return html`<section class=${'tg' + (chosen != null ? ' done' : '')} key=${g.key}>
          <header>
            <button class="ptime" onClick=${() => seek(g.takes[0].start)} title="Jump here">${clock(g.takes[0].start)}</button>
            <span class="tg-title">Line ${gi + 1} · ${g.takes.length} takes</span>
            ${chosen != null && html`<button class="link" onClick=${() => chooseTake(g.key, null)}>Keep all</button>`}
          </header>
          ${g.takes.map((t, ti) => {
            const state = chosen == null ? '' : chosen === ti ? ' keep' : ' drop';
            return html`<div class=${'take' + state} key=${ti}>
              <${IconBtn} icon="play" label=${`Play take ${ti + 1}`} size=${11} onClick=${() => playRange(t.start, t.end + 0.15)}/>
              <button class="take-text" onClick=${() => chooseTake(g.key, ti)}
                title=${chosen === ti ? 'This take is kept' : 'Keep this take, cut the others'}>
                <span class="take-n">${ti + 1}</span>
                <span class="take-words">${t.text}</span>
              </button>
              <span class="take-dur">${dur(t.end - t.start)}</span>
              <span class="take-mark">${chosen === ti ? html`<${Icon} name="check" size=${12}/>` : ''}</span>
            </div>`;
          })}
        </section>`;
      })}
    </div>
  </div>`;
}

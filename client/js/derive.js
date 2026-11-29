/**
 * derive.js — turns the edit document into concrete cuts.
 *
 * The edit document stores *intent* (word overrides, range cuts, pacing rules,
 * filler list, chosen takes). Everything the UI and renderer need — which words
 * are cut, the merged cut ranges, the kept segments, the edited duration — is
 * computed from it here, so changing one slider re-flows the whole edit.
 */

export const DEFAULT_EDIT = {
  wordState: {},      // word index -> 'cut' | 'keep' | 'bleep' | 'mute' (explicit overrides)
  rangeCuts: [],      // [{ id, start, end }] free time ranges cut on the timeline
  keepSilence: {},    // gap key (index of the word before the pause, -1 = head) -> true
  takes: {},          // retake group key -> index of the take to keep
  pacing: { on: true, min: 0.8, keep: 0.25 },
  fillers: { on: true, list: ['um', 'uh', 'uhm', 'erm', 'hmm', 'mhm'] },
  ai: null,           // { model, level, items: [{ indices, confidence }] } from the local model
  audio: { denoise: true, compress: true, loudnorm: true, lufs: -14 },
};

/** Minimum model confidence (0-100) for a word to count as a filler, per threshold setting. */
export const AI_LEVELS = { high: 70, medium: 55, low: 35 };

export const SUGGESTED_FILLERS = ['like', 'you know', 'i mean', 'basically', 'literally', 'actually', 'sort of', 'kind of'];

export const norm = s => (s || '').toLowerCase().replace(/[^\p{L}\p{N}' ]/gu, '').trim();

const normCache = new WeakMap();
export function normWords(words) {
  let n = normCache.get(words);
  if (!n) { n = words.map(w => norm(w.word)); normCache.set(words, n); }
  return n;
}

/** Flags words matching the filler list. Two-word fillers ("you know") flag both words. */
export function fillerFlags(words, list) {
  const singles = new Set(), pairs = new Set();
  for (const f of list) {
    const n = norm(f);
    if (n) (n.includes(' ') ? pairs : singles).add(n);
  }
  const n = normWords(words);
  const flags = new Uint8Array(words.length);
  for (let i = 0; i < n.length; i++) {
    if (singles.has(n[i])) flags[i] = 1;
    if (i + 1 < n.length && pairs.has(`${n[i]} ${n[i + 1]}`)) { flags[i] = 1; flags[i + 1] = 1; }
  }
  return flags;
}

function mergeRanges(ranges, joinGap = 0.03) {
  const sorted = ranges.filter(r => r.end > r.start).sort((a, b) => a.start - b.start);
  const out = [];
  for (const r of sorted) {
    const last = out[out.length - 1];
    if (last && r.start <= last.end + joinGap) last.end = Math.max(last.end, r.end);
    else out.push({ start: r.start, end: r.end });
  }
  return out;
}

export function derive(words, edit, duration, groups) {
  const N = words.length;
  if (!duration) duration = N ? words[N - 1].end + 0.5 : 0;
  const { pacing, fillers, rangeCuts } = edit;
  const filler = fillerFlags(words, fillers.list);
  // Where the local model rated a word in context, its rating (against the
  // chosen confidence threshold) replaces the word list's verdict.
  const aiConf = new Map();
  if (edit.ai?.items) {
    const min = AI_LEVELS[edit.ai.level] ?? AI_LEVELS.medium;
    for (const it of edit.ai.items) {
      for (const i of it.indices) {
        if (i >= N) continue;
        aiConf.set(i, it.confidence);
        filler[i] = it.confidence >= min ? 1 : 0;
      }
    }
  }

  // Which retake group each word belongs to, and whether its take was rejected.
  const take = new Int32Array(N).fill(-1);
  const takeCut = new Uint8Array(N);
  groups.forEach((g, gi) => {
    const chosen = edit.takes[g.key];
    g.takes.forEach((t, ti) => {
      for (let i = t.from; i <= t.to; i++) {
        take[i] = gi;
        if (chosen != null && chosen !== ti) takeCut[i] = 1;
      }
    });
  });

  // Per-word status. `base` = what the rules alone would do, before overrides.
  const status = new Array(N), reason = new Array(N), base = new Uint8Array(N);
  for (let i = 0; i < N; i++) {
    let st = 'keep', why = null;
    if (takeCut[i]) { st = 'cut'; why = 'retake'; }
    else if (fillers.on && filler[i]) { st = 'cut'; why = 'filler'; }
    base[i] = st === 'cut' ? 1 : 0;
    const o = edit.wordState[i];
    if (o === 'keep') { st = 'keep'; why = null; }
    else if (o) { st = o; why = 'manual'; }
    if (rangeCuts.length) {
      const mid = (words[i].start + words[i].end) / 2;
      if (rangeCuts.some(r => mid >= r.start && mid < r.end)) { st = 'cut'; why = 'range'; }
    }
    status[i] = st; reason[i] = why;
  }

  // Walk the stretches between consecutive *kept* words. Each stretch holds
  // any cut words plus the silence around them; pacing decides how much of
  // that silence survives.
  const pieces = [];
  const gaps = new Map();   // key (kept word before the stretch) -> { dur, eligible, cut }
  const within = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
  const stretch = (a, b) => {
    const s0 = a < 0 ? 0 : words[a].end;
    const s1 = b >= N ? duration : Math.max(s0, words[b].start);
    let silence = s1 - s0;
    if (b - a > 1) {
      const first = a + 1, last = b - 1;
      const cs = within(words[first].start, s0, s1), ce = within(words[last].end, cs, s1);
      for (let i = first; i <= last;) {
        let j = i;
        while (j < last && reason[j + 1] === reason[i]) j++;
        if (reason[i] !== 'range') {
          pieces.push({
            start: i === first ? cs : within(words[i].start, cs, ce),
            end: j === last ? ce : within(words[j + 1].start, cs, ce),
            src: reason[i], from: i, to: j,
          });
        }
        i = j + 1;
      }
      silence -= ce - cs;
    }
    const eligible = silence >= pacing.min - 1e-6;
    const cut = pacing.on && eligible && !edit.keepSilence[a];
    if (cut) {
      const cs = s0 + (a < 0 ? 0 : pacing.keep / 2);
      const ce = s1 - (b >= N ? 0 : pacing.keep / 2);
      if (ce - cs > 0.02) pieces.push({ start: cs, end: ce, src: 'silence', key: a });
    }
    gaps.set(a, { dur: silence, eligible, cut });
  };
  let prev = -1;
  for (let i = 0; i < N; i++) if (status[i] !== 'cut') { stretch(prev, i); prev = i; }
  stretch(prev, N);

  for (const r of rangeCuts) pieces.push({ start: r.start, end: r.end, src: 'range', id: r.id });

  // Merge everything into the final cut list, then absorb keep-slivers too
  // short to be a real clip (they would render as a glitch frame).
  let cuts = mergeRanges(pieces.map(p => ({
    start: within(p.start, 0, duration), end: within(p.end, 0, duration),
  })));
  cuts = mergeRanges(cuts, 0.05);
  if (cuts.length && cuts[0].start < 0.05) cuts[0].start = 0;
  if (cuts.length && duration - cuts[cuts.length - 1].end < 0.05) cuts[cuts.length - 1].end = duration;

  const keeps = [];
  let at = 0;
  for (const c of cuts) {
    if (c.start > at) keeps.push({ start: at, end: c.start });
    at = c.end;
  }
  if (duration > at) keeps.push({ start: at, end: duration });
  let offset = 0;
  for (const k of keeps) { k.offset = offset; offset += k.end - k.start; }

  // Bleep / mute ranges: runs of consecutive words with that status.
  const runs = kind => {
    const out = [];
    for (let i = 0; i < N; i++) {
      if (status[i] !== kind) continue;
      let j = i;
      while (j + 1 < N && status[j + 1] === kind) j++;
      out.push({ start: words[i].start, end: words[j].end, from: i, to: j });
      i = j;
    }
    return out;
  };

  const silences = pieces.filter(p => p.src === 'silence');
  const count = why => reason.reduce((n, r, i) => n + (status[i] === 'cut' && r === why ? 1 : 0), 0);
  const stats = {
    silences: silences.length,
    silenceSec: silences.reduce((s, p) => s + p.end - p.start, 0),
    fillers: count('filler'),
    retakes: groups.reduce((n, g) => n + (edit.takes[g.key] != null ? g.takes.length - 1 : 0), 0),
    manual: count('manual') + rangeCuts.length,
    bleeps: status.filter(s => s === 'bleep').length,
    mutes: status.filter(s => s === 'mute').length,
  };

  return {
    duration, status, reason, base, filler, aiConf, take, pieces, cuts, keeps, gaps,
    bleeps: runs('bleep'), mutes: runs('mute'),
    edited: offset, stats,
  };
}

/** Source time -> time in the edited programme (a time inside a cut maps to the cut point). */
export function toEdited(keeps, t) {
  let out = 0;
  for (const k of keeps) {
    if (t >= k.end) out = k.offset + (k.end - k.start);
    else { if (t > k.start) out = k.offset + (t - k.start); else out = k.offset; break; }
  }
  return out;
}

/** Remove [start,end] from a list of range cuts (used when restoring words under a range cut). */
export function subtractRange(rangeCuts, start, end, nextId) {
  const out = [];
  for (const r of rangeCuts) {
    if (end <= r.start || start >= r.end) { out.push(r); continue; }
    if (start - r.start > 0.02) out.push({ ...r, end: start });
    if (r.end - end > 0.02) out.push({ id: nextId(), start: end, end: r.end });
  }
  return out;
}

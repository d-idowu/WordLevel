/**
 * store.js — app state, undo history, autosave, and every edit action.
 */

import { useState, useEffect } from './lib.js';
import { api } from './api.js';
import { DEFAULT_EDIT, derive, subtractRange, normWords, norm } from './derive.js';
import { findRetakes } from './retakes.js';

let state = {
  project: null,        // { id, name, filename, mediaPath, meta }
  words: [],
  groups: [],           // retake groups (computed once per project)
  duration: 0,
  edit: DEFAULT_EDIT,
  history: [],
  future: [],
  saving: 'saved',      // 'saved' | 'saving' | 'error'
  playing: false,
  rate: 1,
  ui: {
    mode: 'program',    // 'program' plays the cut, 'source' plays the original
    leftTab: 'transcript',
    zoom: 60,           // timeline pixels per second
    markIn: null,
    markOut: null,
    selected: null,     // a cut piece selected on the timeline
    dialog: null,       // 'export' | 'keys' | null
  },
};

const subs = new Set();
export const get = () => state;
export function set(patch) {
  state = { ...state, ...(typeof patch === 'function' ? patch(state) : patch) };
  subs.forEach(f => f());
}
export const setUi = patch => set(s => ({ ui: { ...s.ui, ...patch } }));

export function useStore(selector) {
  const [value, setValue] = useState(() => selector(state));
  useEffect(() => {
    const update = () => setValue(() => selector(state));
    subs.add(update);
    update();
    return () => subs.delete(update);
  }, []);
  return value;
}

// ── derived edit (memoised on its inputs) ───────────────────────────────────

let memo = { edit: null, duration: null, words: null, value: null };
export function derived() {
  if (memo.edit !== state.edit || memo.duration !== state.duration || memo.words !== state.words) {
    memo = {
      edit: state.edit, duration: state.duration, words: state.words,
      value: derive(state.words, state.edit, state.duration, state.groups),
    };
  }
  return memo.value;
}
export const useDerived = () => { useStore(s => s.edit); useStore(s => s.duration); useStore(s => s.words); return derived(); };

// ── project load / save ─────────────────────────────────────────────────────

export async function openProject(id) {
  const data = await api.project(id);
  const words = data.words || [];
  const saved = data.state?.edit;
  const edit = saved ? {
    ...DEFAULT_EDIT, ...saved,
    pacing: { ...DEFAULT_EDIT.pacing, ...saved.pacing },
    fillers: { ...DEFAULT_EDIT.fillers, ...saved.fillers },
    audio: { ...DEFAULT_EDIT.audio, ...saved.audio },
  } : DEFAULT_EDIT;
  set(s => ({
    project: {
      id, name: data.display_name, filename: data.filename,
      mediaPath: data.media_path, meta: data.meta,
    },
    words,
    groups: findRetakes(words),
    duration: data.meta?.duration || 0,
    edit, history: [], future: [], saving: 'saved', playing: false, rate: 1,
    ui: { ...s.ui, markIn: null, markOut: null, selected: null, dialog: null, leftTab: 'transcript' },
  }));
}

export function closeProject() {
  flushSave();
  set({ project: null, words: [], groups: [] });
}

let saveTimer = 0;
function scheduleSave() {
  clearTimeout(saveTimer);
  set({ saving: 'saving' });
  saveTimer = setTimeout(flushSave, 700);
}
export async function flushSave() {
  clearTimeout(saveTimer);
  const { project, edit, saving } = state;
  if (!project || saving !== 'saving') return;
  try {
    await api.saveState(project.id, { v: 2, edit });
    if (state.edit === edit) set({ saving: 'saved' });
  } catch {
    set({ saving: 'error' });
  }
}

// ── undo / redo ─────────────────────────────────────────────────────────────

let lastKey = null, lastAt = 0;

/** Apply an immutable change to the edit document. Passing the same `key`
 *  in quick succession (slider drags) coalesces into one undo step. */
export function commit(mutate, key = null) {
  const prev = state.edit;
  const next = mutate(prev);
  if (!next || next === prev) return;
  const now = Date.now();
  const coalesce = key && key === lastKey && now - lastAt < 900;
  lastKey = key; lastAt = now;
  set({
    edit: next,
    history: coalesce ? state.history : [...state.history.slice(-99), prev],
    future: [],
  });
  scheduleSave();
}

export function undo() {
  if (!state.history.length) return;
  lastKey = null;
  set(s => ({
    edit: s.history[s.history.length - 1],
    history: s.history.slice(0, -1),
    future: [...s.future, s.edit],
    ui: { ...s.ui, selected: null },
  }));
  scheduleSave();
}

export function redo() {
  if (!state.future.length) return;
  lastKey = null;
  set(s => ({
    edit: s.future[s.future.length - 1],
    future: s.future.slice(0, -1),
    history: [...s.history, s.edit],
    ui: { ...s.ui, selected: null },
  }));
  scheduleSave();
}

// ── edit actions ────────────────────────────────────────────────────────────

const newId = () => Date.now() * 1000 + Math.floor(Math.random() * 1000);

/** Set words to 'cut' | 'bleep' | 'mute' | 'keep' (keep = restore). */
export function setWords(indices, status) {
  if (!indices.length) return;
  const d = derived();
  const { words } = state;
  commit(edit => {
    const wordState = { ...edit.wordState };
    let rangeCuts = edit.rangeCuts;
    for (const i of indices) {
      if (status === 'keep') {
        if (d.reason[i] === 'range') rangeCuts = subtractRange(rangeCuts, words[i].start, words[i].end, newId);
        if (d.base[i]) wordState[i] = 'keep'; else delete wordState[i];
      } else if (status === 'cut' && d.base[i]) {
        delete wordState[i];              // the rules already cut it; drop any override
      } else {
        wordState[i] = status;
      }
    }
    return { ...edit, wordState, rangeCuts };
  });
}

/** Apply a status to every occurrence of a word. Returns how many matched. */
export function setAllSimilar(word, status) {
  const n = normWords(state.words), target = norm(word);
  const hits = [];
  n.forEach((w, i) => { if (w === target) hits.push(i); });
  setWords(hits, status);
  return hits.length;
}

export function toggleSilence(key) {
  commit(edit => {
    const keepSilence = { ...edit.keepSilence };
    if (keepSilence[key]) delete keepSilence[key]; else keepSilence[key] = true;
    return { ...edit, keepSilence };
  });
}

export function addRangeCut(start, end) {
  if (end - start < 0.03) return;
  commit(edit => ({ ...edit, rangeCuts: [...edit.rangeCuts, { id: newId(), start, end }] }));
}

export function updateRangeCut(id, start, end) {
  commit(edit => ({
    ...edit,
    rangeCuts: edit.rangeCuts.map(r => (r.id === id ? { ...r, start, end } : r)),
  }), `range-${id}`);
}

/** Undo one cut shown on the timeline, whatever produced it. */
export function restorePiece(piece) {
  if (!piece) return;
  if (piece.src === 'silence') {
    commit(edit => ({ ...edit, keepSilence: { ...edit.keepSilence, [piece.key]: true } }));
  } else if (piece.src === 'range') {
    commit(edit => ({ ...edit, rangeCuts: edit.rangeCuts.filter(r => r.id !== piece.id) }));
  } else {
    const indices = [];
    for (let i = piece.from; i <= piece.to; i++) indices.push(i);
    setWords(indices, 'keep');
  }
  setUi({ selected: null });
}

/** Choose which take of a retake group survives (null = keep them all). */
export function chooseTake(key, index) {
  const group = state.groups.find(g => g.key === key);
  if (!group) return;
  commit(edit => {
    const takes = { ...edit.takes };
    if (index == null) delete takes[key]; else takes[key] = index;
    // Drop word overrides inside the group so the choice takes effect cleanly.
    const wordState = { ...edit.wordState };
    for (const t of group.takes) for (let i = t.from; i <= t.to; i++) delete wordState[i];
    return { ...edit, takes, wordState };
  });
}

export function keepLastTakes() {
  commit(edit => {
    const takes = { ...edit.takes };
    for (const g of state.groups) if (takes[g.key] == null) takes[g.key] = g.takes.length - 1;
    return { ...edit, takes };
  });
}

export const setPacing  = patch => commit(e => ({ ...e, pacing:  { ...e.pacing,  ...patch } }), 'pacing-' + Object.keys(patch));
export const setFillers = patch => commit(e => ({ ...e, fillers: { ...e.fillers, ...patch } }));
export const setAudio   = patch => commit(e => ({ ...e, audio:   { ...e.audio,   ...patch } }));

/** Run contextual filler detection on the local model and store its verdicts. */
export async function runAiFillers() {
  const { project } = state;
  const result = await api.aiFillers(project.id);
  if (state.project?.id !== project.id) return result;
  commit(e => ({ ...e, ai: { model: result.model, level: e.ai?.level || 'medium', items: result.items } }));
  return result;
}
export const clearAiFillers = () => commit(e => ({ ...e, ai: null }));
export const setAiLevel = level => commit(e => (e.ai ? { ...e, ai: { ...e.ai, level } } : e));

export function toggleFiller(word) {
  const w = norm(word);
  if (!w) return;
  const list = state.edit.fillers.list;
  setFillers({ list: list.includes(w) ? list.filter(f => f !== w) : [...list, w] });
}

/** Operations in the shape the render endpoint expects. */
export function renderOperations() {
  const d = derived();
  let id = 1;
  const op = (type, r) => ({ id: id++, type, start: +r.start.toFixed(3), end: +r.end.toFixed(3), enabled: true });
  return [
    ...d.cuts.map(r => op('free_cut', r)),
    ...d.bleeps.map(r => op('bleep', r)),
    ...d.mutes.map(r => op('mute', r)),
  ];
}

/**
 * player.js — playback engine.
 *
 * One <video> element plays the *source* file. In Program mode this module
 * makes it behave like the finished edit: it jumps over every cut as the
 * playhead reaches it, silences muted words and plays a tone over bleeped
 * ones — so the cut can be watched without rendering.
 */

import { get, set, derived } from './store.js';
import { clamp, findRange } from './util.js';

let video = null;
let raf = 0;
let audition = null;       // { end } while previewing a raw source range (take audition)
let reverse = 0;           // interval id while shuttling backwards (J)
let reverseSpeed = 0;
let audioCtx = null, toneGain = null;

const listeners = new Set();
export let now = 0;
export const onTime = fn => { listeners.add(fn); return () => listeners.delete(fn); };
const emit = () => listeners.forEach(fn => fn(now));

const fps = () => get().project?.meta?.fps || 30;

export function attach(el) {
  video = el;
  now = 0;
  if (!el) return;
  el.addEventListener('loadedmetadata', () => {
    if (isFinite(el.duration) && Math.abs(el.duration - get().duration) > 0.05 && !get().project?.meta?.duration) {
      set({ duration: el.duration });
    }
  });
  el.addEventListener('play', () => { set({ playing: true }); loop(); });
  el.addEventListener('pause', () => { set({ playing: false }); applyAudio(null); sync(); });
  el.addEventListener('ended', () => { set({ playing: false }); applyAudio(null); });
  el.addEventListener('seeked', sync);
  el.addEventListener('ratechange', () => set({ rate: el.playbackRate }));
}

function sync() {
  if (!video) return;
  now = video.currentTime;
  emit();
}

function loop() {
  cancelAnimationFrame(raf);
  const tick = () => {
    if (!video || video.paused) return;
    guard();
    now = video.currentTime;
    emit();
    raf = requestAnimationFrame(tick);
  };
  raf = requestAnimationFrame(tick);
}

/** Runs every frame during playback: skip cuts, gate mutes and bleeps. */
function guard() {
  const t = video.currentTime;
  if (audition) {
    if (t >= audition.end) { audition = null; video.pause(); }
    return applyAudio(null);
  }
  if (get().ui.mode !== 'program') return applyAudio(null);
  const d = derived();
  const cut = findRange(d.cuts, t + 0.02);          // look one frame ahead
  if (cut) {
    if (cut.end >= d.duration - 0.05) { video.pause(); return; }
    video.currentTime = cut.end + 0.001;
    return;
  }
  applyAudio(findRange(d.mutes, t) ? 'mute' : findRange(d.bleeps, t) ? 'bleep' : null);
}

function applyAudio(kind) {
  if (!video) return;
  const muted = kind != null;
  if (video.muted !== muted) video.muted = muted;
  if (toneGain) toneGain.gain.value = kind === 'bleep' ? 0.08 : 0;
}

function ensureTone() {
  if (audioCtx) { audioCtx.resume?.(); return; }
  try {
    audioCtx = new (window.AudioContext || window.webkitAudioContext)();
    const osc = audioCtx.createOscillator();
    toneGain = audioCtx.createGain();
    osc.frequency.value = 1000;
    toneGain.gain.value = 0;
    osc.connect(toneGain).connect(audioCtx.destination);
    osc.start();
  } catch { /* no Web Audio: bleeps preview as silence */ }
}

function stopReverse() {
  if (reverse) { clearInterval(reverse); reverse = 0; reverseSpeed = 0; set({ rate: 1 }); }
}

export function play() {
  if (!video) return;
  stopReverse();
  audition = null;
  ensureTone();
  const d = derived();
  if (get().ui.mode === 'program') {
    const last = d.keeps[d.keeps.length - 1];
    if (!last || video.currentTime >= last.end - 0.05) video.currentTime = d.keeps[0]?.start || 0;
  } else if (video.currentTime >= d.duration - 0.05) {
    video.currentTime = 0;
  }
  video.play().catch(() => {});
}

export function pause() {
  stopReverse();
  audition = null;
  video?.pause();
  if (get().playing) set({ playing: false });
}

export const toggle = () => (video && !video.paused) || reverse ? pause() : play();

export function seek(t) {
  if (!video) return;
  audition = null;
  t = clamp(t, 0, Math.max(0, derived().duration - 0.001));
  video.currentTime = t;
  now = t;
  emit();
}

export const step = frames => { pause(); seek(now + frames / fps()); };

/** Jump to the previous / next edit point (the edges of every cut). */
export function jumpEdit(dir) {
  const d = derived();
  const points = [0, ...d.cuts.flatMap(c => [c.start, c.end]), d.duration];
  const eps = 0.02;
  const target = dir > 0
    ? points.find(p => p > now + eps)
    : [...points].reverse().find(p => p < now - eps);
  if (target != null) seek(target);
}

/** J / K / L shuttle. L speeds up forwards, J plays backwards, K stops. */
export function shuttle(dir) {
  if (!video) return;
  if (dir === 0) { video.playbackRate = 1; pause(); return; }
  if (dir > 0) {
    const wasReverse = !!reverse;
    stopReverse();
    video.playbackRate = video.paused || wasReverse ? 1 : Math.min(4, video.playbackRate * 2);
    if (video.paused) play();
    return;
  }
  // Browsers cannot play media backwards, so reverse is stepped seeks (silent).
  video.pause();
  reverseSpeed = reverse ? Math.min(8, reverseSpeed * 2) : 1;
  clearInterval(reverse);
  set({ rate: -reverseSpeed, playing: true });
  reverse = setInterval(() => {
    const t = now - 0.08 * reverseSpeed;
    if (t <= 0) { seek(0); stopReverse(); set({ playing: false }); return; }
    video.currentTime = t; now = t; emit();
  }, 80);
}

/** Play a raw stretch of the source, ignoring cuts — used to audition takes. */
export function playRange(start, end) {
  if (!video) return;
  stopReverse();
  ensureTone();
  video.playbackRate = 1;
  video.currentTime = start;
  audition = { end };
  video.play().catch(() => {});
}

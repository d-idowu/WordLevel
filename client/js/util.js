export const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));

/** Integer timebase used for timecode (29.97 → 30, 23.976 → 24). */
export const timebase = fps => Math.max(1, Math.round(fps || 30));

/** HH:MM:SS:FF timecode, non-drop-frame. */
export function tc(t, fps = 30) {
  const tb = timebase(fps);
  let f = Math.max(0, Math.round((t || 0) * tb));
  const ff = f % tb; f = (f - ff) / tb;
  const ss = f % 60; f = (f - ss) / 60;
  const mm = f % 60; const hh = (f - mm) / 60;
  const p = n => String(n).padStart(2, '0');
  return `${p(hh)}:${p(mm)}:${p(ss)}:${p(ff)}`;
}

/** Compact clock for rulers and lists: M:SS or H:MM:SS. */
export function clock(t) {
  t = Math.max(0, Math.round(t || 0));
  const s = t % 60, m = Math.floor(t / 60) % 60, h = Math.floor(t / 3600);
  const p = n => String(n).padStart(2, '0');
  return h ? `${h}:${p(m)}:${p(s)}` : `${m}:${p(s)}`;
}

/** Duration for humans: 4.2s, 1m 12s. */
export function dur(t) {
  t = Math.max(0, t || 0);
  if (t < 60) return `${t.toFixed(1)}s`;
  return `${Math.floor(t / 60)}m ${String(Math.round(t % 60)).padStart(2, '0')}s`;
}

/** Binary search a sorted, non-overlapping [{start,end}] list for the range containing t. */
export function findRange(ranges, t) {
  let lo = 0, hi = ranges.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1, r = ranges[mid];
    if (t < r.start) hi = mid - 1;
    else if (t >= r.end) lo = mid + 1;
    else return r;
  }
  return null;
}

/** Index of the word playing at time t (or the last word that started before it), -1 if none. */
export function wordAt(words, t) {
  let lo = 0, hi = words.length - 1, ans = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (words[mid].start <= t) { ans = mid; lo = mid + 1; } else hi = mid - 1;
  }
  return ans;
}

export function downloadText(filename, text, type = 'text/plain') {
  const url = URL.createObjectURL(new Blob([text], { type }));
  const a = Object.assign(document.createElement('a'), { href: url, download: filename });
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export const isMac = /Mac|iPhone|iPad/.test(navigator.platform);
export const modKey = e => (isMac ? e.metaKey : e.ctrlKey);

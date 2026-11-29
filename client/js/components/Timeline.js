import { html, useEffect, useRef, useState, useCallback } from '../lib.js';
import { useStore, useDerived, get, setUi, addRangeCut, updateRangeCut, restorePiece } from '../store.js';
import { api } from '../api.js';
import * as player from '../player.js';
import { clamp, tc, clock, timebase } from '../util.js';
import { IconBtn, openMenu } from './ui.js';
import { Timecode } from './Monitor.js';

const RULER = 24, V_Y = 26, V_H = 46, A_Y = 74, A_H = 62, T_Y = 140, T_H = 14, HEIGHT = 160;
const THUMB_W = 106, THUMB_H = 60;

export const SRC_COLOR = {
  silence: '#5f86c4', filler: '#d9a23a', manual: '#e2584a', range: '#e2584a',
  retake: '#b07ae8', bleep: '#3fc1b0', mute: '#8d8d97',
};

// Lets keyboard shortcuts drive the timeline without prop drilling.
export const timelineApi = { fit: () => {}, zoomBy: () => {} };

let hatch = null;
function hatchPattern(ctx) {
  if (hatch) return hatch;
  const c = document.createElement('canvas');
  c.width = c.height = 8;
  const g = c.getContext('2d');
  g.strokeStyle = 'rgba(255,255,255,0.09)';
  g.lineWidth = 1;
  g.beginPath(); g.moveTo(0, 8); g.lineTo(8, 0); g.moveTo(-2, 2); g.lineTo(2, -2); g.moveTo(6, 10); g.lineTo(10, 6);
  g.stroke();
  return (hatch = ctx.createPattern(c, 'repeat'));
}

const samePiece = (a, b) => a && b && a.src === b.src &&
  (a.src === 'silence' ? a.key === b.key : a.src === 'range' ? a.id === b.id : a.from === b.from);

export function Timeline() {
  const project = useStore(s => s.project);
  const ui = useStore(s => s.ui);
  const groups = useStore(s => s.groups);
  const takes = useStore(s => s.edit.takes);
  const rangeCuts = useStore(s => s.edit.rangeCuts);
  const d = useDerived();
  const scroller = useRef(), canvas = useRef(), head = useRef();
  const [viewW, setViewW] = useState(800);
  const [peaks, setPeaks] = useState(null);
  const [thumbs, setThumbs] = useState(null);
  const pendingScroll = useRef(null);
  const fitted = useRef(null);
  const fps = project.meta?.fps || 30;
  const { zoom } = ui;
  const duration = d.duration;
  const contentW = Math.max(viewW, Math.ceil(duration * zoom) + 120);

  // ── data ──────────────────────────────────────────────────────────────────
  useEffect(() => {
    let live = true;
    setPeaks(null); setThumbs(null);
    api.peaks(project.id).then(p => live && setPeaks(p)).catch(() => {});
    if (project.meta?.has_video !== false) {
      const img = new Image();
      img.onload = () => live && setThumbs(img);
      img.src = api.thumbsUrl(project.id);
    }
    return () => { live = false; };
  }, [project.id]);

  useEffect(() => {
    const ro = new ResizeObserver(() => setViewW(scroller.current.clientWidth));
    ro.observe(scroller.current);
    return () => ro.disconnect();
  }, []);

  // ── zoom ──────────────────────────────────────────────────────────────────
  const fitZoom = duration ? clamp((viewW - 40) / duration, 0.5, 600) : 60;
  const setZoom = useCallback((z, anchorX = null) => {
    const el = scroller.current;
    const next = clamp(z, Math.min(fitZoom * 0.6, 20), 600);
    const x = anchorX ?? clamp(player.now * get().ui.zoom - el.scrollLeft, 0, el.clientWidth);
    const t = (el.scrollLeft + x) / get().ui.zoom;
    pendingScroll.current = t * next - x;
    setUi({ zoom: next });
  }, [fitZoom]);

  timelineApi.fit = () => { pendingScroll.current = 0; setUi({ zoom: fitZoom }); };
  timelineApi.zoomBy = f => setZoom(get().ui.zoom * f);

  // Fit once per project, as soon as the duration and width are known.
  useEffect(() => {
    if (duration && viewW > 100 && fitted.current !== project.id) {
      fitted.current = project.id;
      setUi({ zoom: Math.max(fitZoom, Math.min(40, fitZoom * 4)) });
    }
  }, [duration, viewW, project.id]);

  // ── drawing ───────────────────────────────────────────────────────────────
  const draw = useCallback(() => {
    const cv = canvas.current, el = scroller.current;
    if (!cv || !el) return;
    const dpr = window.devicePixelRatio || 1;
    const W = el.clientWidth;
    if (cv.width !== W * dpr || cv.height !== HEIGHT * dpr) { cv.width = W * dpr; cv.height = HEIGHT * dpr; }
    const ctx = cv.getContext('2d');
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, W, HEIGHT);
    const x0 = el.scrollLeft;
    const X = t => t * zoom - x0;
    const vis = r => X(r.end) > 0 && X(r.start) < W;
    const css = name => getComputedStyle(document.documentElement).getPropertyValue(name).trim();

    // ruler
    ctx.fillStyle = css('--bg2'); ctx.fillRect(0, 0, W, RULER);
    const tb = timebase(fps);
    const steps = [1 / tb, 2 / tb, 5 / tb, 10 / tb, 0.5, 1, 2, 5, 10, 15, 30, 60, 120, 300, 600, 1800, 3600];
    const step = steps.find(s => s * zoom >= 84) || 3600;
    const minor = step / (step >= 1 ? 5 : step * tb >= 5 ? 5 : 1);
    ctx.font = '10px ui-monospace, "SF Mono", "Cascadia Mono", Consolas, monospace';
    ctx.textBaseline = 'middle';
    for (let t = Math.floor(x0 / zoom / minor) * minor; t <= (x0 + W) / zoom; t += minor) {
      const x = Math.round(X(t)) + 0.5;
      const major = Math.abs(t / step - Math.round(t / step)) < 1e-6;
      ctx.strokeStyle = major ? css('--tx3') : css('--line2');
      ctx.beginPath(); ctx.moveTo(x, major ? 10 : 17); ctx.lineTo(x, RULER); ctx.stroke();
      if (major && t >= 0) {
        ctx.fillStyle = css('--tx2');
        ctx.fillText(step < 1 ? tc(t, fps) : clock(t), x + 4, 8);
      }
    }

    // clips
    const cx = Math.max(0, X(0)), cw = Math.min(W, X(duration)) - cx;
    if (cw > 0) {
      ctx.fillStyle = '#263c56'; ctx.fillRect(cx, V_Y, cw, V_H);
      if (thumbs) {
        const frames = Math.max(1, Math.round(thumbs.width / THUMB_W));
        const fw = V_H * THUMB_W / THUMB_H;
        ctx.save(); ctx.beginPath(); ctx.rect(cx, V_Y, cw, V_H); ctx.clip();
        for (let x = Math.floor(x0 / fw) * fw; x < x0 + W; x += fw) {
          const t = (x + fw / 2) / zoom;
          if (t > duration) break;
          const i = Math.min(frames - 1, Math.floor((t / duration) * frames));
          ctx.drawImage(thumbs, i * THUMB_W, 0, THUMB_W, THUMB_H, x - x0, V_Y, fw + 0.5, V_H);
        }
        ctx.restore();
      }
      ctx.fillStyle = '#1c3a33'; ctx.fillRect(cx, A_Y, cw, A_H);
      if (peaks?.peaks?.length) {
        ctx.fillStyle = '#62c9a6';
        const mid = A_Y + A_H / 2, rate = peaks.rate;
        for (let px = Math.floor(cx); px < cx + cw; px++) {
          const a = Math.floor(((x0 + px) / zoom) * rate), b = Math.max(a + 1, Math.floor(((x0 + px + 1) / zoom) * rate));
          let m = 0;
          for (let i = a; i < b && i < peaks.peaks.length; i++) if (peaks.peaks[i] > m) m = peaks.peaks[i];
          const h = Math.max(1, m * (A_H - 8));
          ctx.fillRect(px, mid - h / 2, 1, h);
        }
      }
      // clip name tabs
      ctx.font = '10px -apple-system, "Segoe UI", system-ui, sans-serif';
      const name = project.filename || project.name;
      for (const y of [V_Y, A_Y]) {
        const tw = Math.min(ctx.measureText(name).width + 10, cw);
        ctx.fillStyle = 'rgba(0,0,0,0.55)'; ctx.fillRect(cx, y, tw, 14);
        ctx.save(); ctx.beginPath(); ctx.rect(cx, y, tw, 14); ctx.clip();
        ctx.fillStyle = 'rgba(255,255,255,0.85)'; ctx.fillText(name, cx + 5, y + 7.5);
        ctx.restore();
      }
    }

    // cuts: dim + hatch, then a coloured cap per cause
    for (const c of d.cuts) {
      if (!vis(c)) continue;
      const x = X(c.start), w = Math.max(1, X(c.end) - x);
      for (const [y, h] of [[V_Y, V_H], [A_Y, A_H]]) {
        ctx.fillStyle = 'rgba(14,14,16,0.8)'; ctx.fillRect(x, y, w, h);
        ctx.fillStyle = hatchPattern(ctx); ctx.fillRect(x, y, w, h);
      }
    }
    const ordered = [...d.pieces].sort((a, b) => (a.src === 'silence' ? 0 : 1) - (b.src === 'silence' ? 0 : 1));
    for (const p of ordered) {
      if (!vis(p)) continue;
      const x = X(p.start), w = Math.max(1.5, X(p.end) - x);
      ctx.fillStyle = SRC_COLOR[p.src]; ctx.fillRect(x, V_Y, w, 3);
      ctx.globalAlpha = 0.5; ctx.fillRect(x, A_Y + A_H - 2, w, 2); ctx.globalAlpha = 1;
      if (samePiece(p, ui.selected)) {
        ctx.strokeStyle = '#fff'; ctx.lineWidth = 1;
        ctx.strokeRect(Math.round(x) + 0.5, V_Y + 0.5, Math.max(2, Math.round(w) - 1), A_Y + A_H - V_Y - 1);
      }
    }
    for (const r of rangeCuts) {          // trim handles on free range cuts
      for (const t of [r.start, r.end]) {
        const x = Math.round(X(t));
        if (x < -2 || x > W + 2) continue;
        ctx.fillStyle = SRC_COLOR.range; ctx.fillRect(x - 1, V_Y, 2, A_Y + A_H - V_Y);
      }
    }

    // bleeps / mutes on the audio track
    for (const [list, kind] of [[d.bleeps, 'bleep'], [d.mutes, 'mute']]) {
      for (const r of list) {
        if (!vis(r)) continue;
        const x = X(r.start), w = Math.max(2, X(r.end) - x);
        ctx.globalAlpha = 0.45; ctx.fillStyle = SRC_COLOR[kind]; ctx.fillRect(x, A_Y, w, A_H); ctx.globalAlpha = 1;
        ctx.fillRect(x, A_Y, w, 2);
        if (w > 34) { ctx.fillStyle = '#0e0e10'; ctx.fillText(kind, x + 4, A_Y + A_H - 8); }
      }
    }

    // takes lane
    groups.forEach(g => {
      const chosen = takes[g.key];
      const gx0 = X(g.takes[0].start), gx1 = X(g.takes[g.takes.length - 1].end);
      if (gx1 < 0 || gx0 > W) return;
      ctx.strokeStyle = 'rgba(176,122,232,0.45)'; ctx.lineWidth = 1;
      ctx.beginPath(); ctx.moveTo(gx0, T_Y + T_H / 2 + 0.5); ctx.lineTo(gx1, T_Y + T_H / 2 + 0.5); ctx.stroke();
      g.takes.forEach((t, ti) => {
        const x = X(t.start), w = Math.max(3, X(t.end) - x);
        if (chosen == null) {
          ctx.fillStyle = css('--bg1'); ctx.fillRect(x, T_Y, w, T_H);
          ctx.strokeStyle = SRC_COLOR.retake; ctx.strokeRect(Math.round(x) + 0.5, T_Y + 0.5, Math.round(w) - 1, T_H - 1);
        } else {
          ctx.fillStyle = chosen === ti ? SRC_COLOR.retake : '#3a3144'; ctx.fillRect(x, T_Y, w, T_H);
        }
        if (w > 16) {
          ctx.fillStyle = chosen === ti ? '#0e0e10' : SRC_COLOR.retake;
          ctx.fillText(String(ti + 1), x + 4, T_Y + T_H / 2 + 0.5);
        }
      });
    });

    // in/out range
    if (ui.markIn != null || ui.markOut != null) {
      const a = ui.markIn ?? 0, b = ui.markOut ?? duration;
      const x = X(a), w = X(b) - x;
      ctx.fillStyle = 'rgba(77,159,255,0.16)'; ctx.fillRect(x, 0, w, T_Y - 2);
      ctx.fillStyle = css('--accent');
      ctx.fillRect(x, 0, w, 3);
      if (ui.markIn != null) ctx.fillRect(Math.round(x), 0, 1, T_Y - 2);
      if (ui.markOut != null) ctx.fillRect(Math.round(x + w) - 1, 0, 1, T_Y - 2);
    }
  }, [d, ui, zoom, peaks, thumbs, groups, takes, rangeCuts, duration, fps, project]);

  useEffect(() => {
    if (pendingScroll.current != null) { scroller.current.scrollLeft = pendingScroll.current; pendingScroll.current = null; }
    draw();
    placeHead(player.now);
  });

  // ── playhead ──────────────────────────────────────────────────────────────
  const placeHead = t => {
    if (!head.current) return;
    const x = t * get().ui.zoom;
    head.current.style.transform = `translateX(${x}px)`;
    const el = scroller.current;
    if (get().playing && (x > el.scrollLeft + el.clientWidth - 30 || x < el.scrollLeft)) {
      el.scrollLeft = Math.max(0, x - 80);          // page-flip to follow playback
    }
  };
  useEffect(() => player.onTime(placeHead), []);

  // ── hit testing ───────────────────────────────────────────────────────────
  const pos = e => {
    const r = scroller.current.getBoundingClientRect();
    const x = e.clientX - r.left + scroller.current.scrollLeft, y = e.clientY - r.top;
    return { x, y, t: clamp(x / zoom, 0, duration) };
  };
  const pieceAt = (t, y) => {
    if (y < V_Y || y > A_Y + A_H) return null;
    const hits = d.pieces.filter(p => t >= p.start && t < p.end);
    return hits.find(p => p.src !== 'silence') || hits[0] || null;
  };
  const edgeAt = (x, y) => {
    if (y < V_Y || y > A_Y + A_H) return null;
    for (const r of rangeCuts) {
      if (Math.abs(r.start * zoom - x) <= 5) return { id: r.id, side: 'start' };
      if (Math.abs(r.end * zoom - x) <= 5) return { id: r.id, side: 'end' };
    }
    return null;
  };

  const onMouseDown = e => {
    if (e.button !== 0) return;
    const p = pos(e);
    if (p.y > HEIGHT) return;                       // the scrollbar
    const edge = edgeAt(p.x, p.y);
    let drag = p.y < RULER ? { type: 'scrub' } : edge ? { type: 'trim', ...edge } : { type: 'pending', x: p.x, t: p.t };
    if (drag.type === 'scrub') player.seek(p.t);
    const move = ev => {
      const q = pos(ev);
      if (drag.type === 'scrub') return player.seek(q.t);
      if (drag.type === 'pending' && Math.abs(q.x - drag.x) > 4) drag = { type: 'range', t: drag.t };
      if (drag.type === 'range') {
        setUi({ markIn: Math.min(drag.t, q.t), markOut: Math.max(drag.t, q.t), selected: null });
      } else if (drag.type === 'trim') {
        const r = get().edit.rangeCuts.find(c => c.id === drag.id);
        if (!r) return;
        if (drag.side === 'start') updateRangeCut(r.id, Math.min(q.t, r.end - 0.05), r.end);
        else updateRangeCut(r.id, r.start, Math.max(q.t, r.start + 0.05));
      }
    };
    const up = ev => {
      window.removeEventListener('mousemove', move);
      window.removeEventListener('mouseup', up);
      if (drag.type !== 'pending') return;
      const q = pos(ev);
      setUi({ selected: pieceAt(q.t, q.y) });
      player.seek(q.t);
    };
    window.addEventListener('mousemove', move);
    window.addEventListener('mouseup', up);
  };

  const onMouseMove = e => {
    if (e.buttons) return;
    const p = pos(e);
    scroller.current.style.cursor = edgeAt(p.x, p.y) ? 'ew-resize' : p.y < RULER ? 'col-resize' : 'default';
  };

  const onDblClick = e => { const p = pos(e); const piece = pieceAt(p.t, p.y); if (piece) restorePiece(piece); };

  const cutMarked = () => {
    const { markIn, markOut } = get().ui;
    if (markIn == null && markOut == null) return;
    addRangeCut(markIn ?? 0, markOut ?? duration);
    setUi({ markIn: null, markOut: null });
  };

  const onContext = e => {
    const p = pos(e);
    const piece = pieceAt(p.t, p.y);
    const marked = ui.markIn != null || ui.markOut != null;
    const label = { silence: 'pause', filler: 'filler word', retake: 'retake', manual: 'cut', range: 'cut' };
    openMenu(e, [
      piece && { label: `Restore this ${label[piece.src]}`, onClick: () => restorePiece(piece) },
      piece && 'sep',
      marked && { label: 'Cut marked range', keys: '⌫', onClick: cutMarked },
      marked && { label: 'Clear in and out', keys: 'Esc', onClick: () => setUi({ markIn: null, markOut: null }) },
      marked && 'sep',
      { label: 'Mark in here', keys: 'I', onClick: () => setUi({ markIn: p.t }) },
      { label: 'Mark out here', keys: 'O', onClick: () => setUi({ markOut: p.t }) },
    ]);
  };

  useEffect(() => {
    const el = scroller.current;
    const wheel = e => {
      if (e.ctrlKey || e.metaKey) {
        e.preventDefault();
        setZoom(get().ui.zoom * Math.exp(-e.deltaY * 0.004), e.clientX - el.getBoundingClientRect().left);
      } else if (Math.abs(e.deltaY) > Math.abs(e.deltaX)) {
        e.preventDefault();
        el.scrollLeft += e.deltaY;
      }
    };
    el.addEventListener('wheel', wheel, { passive: false });
    return () => el.removeEventListener('wheel', wheel);
  }, [setZoom]);

  const marked = ui.markIn != null || ui.markOut != null;
  const legend = [['silence', 'Pause'], ['filler', 'Filler'], ['retake', 'Retake'], ['manual', 'Cut'], ['bleep', 'Bleep'], ['mute', 'Mute']];

  return html`<section class="panel timeline">
    <div class="tl-toolbar">
      <${Timecode} cls="md"/>
      <span class="tl-sep"/>
      <${IconBtn} icon="markIn" label="Mark in" keys="I" active=${ui.markIn != null} onClick=${() => setUi({ markIn: player.now })}/>
      <${IconBtn} icon="markOut" label="Mark out" keys="O" active=${ui.markOut != null} onClick=${() => setUi({ markOut: player.now })}/>
      <button class="btn sm" disabled=${!marked} onClick=${cutMarked} title="Cut the marked range (Delete)">Cut range</button>
      ${ui.selected && html`<button class="btn sm" onClick=${() => restorePiece(ui.selected)} title="Restore the selected cut (Delete)">Restore cut</button>`}
      <span class="tl-legend">${legend.map(([k, l]) => html`<span><i style=${`background:${SRC_COLOR[k]}`}/>${l}</span>`)}</span>
      <span class="tl-zoom">
        <${IconBtn} icon="minus" label="Zoom out" keys="−" onClick=${() => setZoom(zoom / 1.4)}/>
        <input type="range" min="0" max="1" step="0.001" aria-label="Timeline zoom"
          value=${Math.log(zoom / 0.5) / Math.log(600 / 0.5)}
          onInput=${e => setZoom(0.5 * Math.pow(600 / 0.5, +e.target.value))}/>
        <${IconBtn} icon="plus" label="Zoom in" keys="+" onClick=${() => setZoom(zoom * 1.4)}/>
        <${IconBtn} icon="fit" label="Fit sequence" keys="\\" onClick=${timelineApi.fit}/>
      </span>
    </div>
    <div class="tl-body">
      <div class="tl-heads" style=${`height:${HEIGHT}px`}>
        <span style=${`top:${V_Y}px;height:${V_H}px`}>V1</span>
        <span style=${`top:${A_Y}px;height:${A_H}px`}>A1</span>
        <span class="small" style=${`top:${T_Y}px;height:${T_H}px`}>Takes</span>
      </div>
      <div class="tl-scroll" ref=${scroller} onScroll=${draw} onMouseDown=${onMouseDown}
        onMouseMove=${onMouseMove} onDblClick=${onDblClick} onContextMenu=${onContext}>
        <div class="tl-content" style=${`width:${contentW}px;height:${HEIGHT}px`}>
          <canvas ref=${canvas} style=${`width:${viewW}px;height:${HEIGHT}px`}/>
          <div class="playhead" ref=${head}><i/></div>
        </div>
      </div>
    </div>
  </section>`;
}

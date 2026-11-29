import { html, useState, useEffect } from '../lib.js';

const PATHS = {
  play:     { fill: 'M4 2.5v11l9.5-5.5z' },
  pause:    { fill: 'M3.5 2.5h3.2v11H3.5zM9.3 2.5h3.2v11H9.3z' },
  toStart:  { stroke: 'M3.5 3v10', fill: 'M13 3v10L5.5 8z' },
  toEnd:    { stroke: 'M12.5 3v10', fill: 'M3 3v10l7.5-5z' },
  stepBack: { stroke: 'M10 3.5L5.5 8l4.5 4.5' },
  stepFwd:  { stroke: 'M6 3.5L10.5 8 6 12.5' },
  prevEdit: { stroke: 'M4 3v10M12 3.5L7.5 8l4.5 4.5' },
  nextEdit: { stroke: 'M12 3v10M4 3.5L8.5 8 4 12.5' },
  undo:     { stroke: 'M3 6h6.5a3.5 3.5 0 010 7H6M3 6l3-3M3 6l3 3' },
  redo:     { stroke: 'M13 6H6.5a3.5 3.5 0 000 7H10M13 6l-3-3M13 6l-3 3' },
  export:   { stroke: 'M8 10V2M5 5l3-3 3 3M3 10v3.5h10V10' },
  search:   { stroke: 'M7 12A5 5 0 107 2a5 5 0 000 10zM10.6 10.6L14 14' },
  close:    { stroke: 'M4 4l8 8M12 4l-8 8' },
  cut:      { stroke: 'M4.5 6.5a2 2 0 100-4 2 2 0 000 4zM4.5 13.5a2 2 0 100-4 2 2 0 000 4zM6.2 5.6L14 12M6.2 10.4L14 4' },
  markIn:   { stroke: 'M10.5 2.5h-4v11h4' },
  markOut:  { stroke: 'M5.5 2.5h4v11h-4' },
  fit:      { stroke: 'M2 8h12M2 8l3-3M2 8l3 3M14 8l-3-3M14 8l-3 3' },
  trash:    { stroke: 'M3 4.5h10M6.5 4.5v-2h3v2M4.5 4.5l.5 9h6l.5-9' },
  back:     { stroke: 'M10 3L5 8l5 5' },
  check:    { stroke: 'M3 8.5l3.5 3.5L13 4.5' },
  keys:     { stroke: 'M1.5 4.5h13v7h-13zM4.5 7.2h.01M7 7.2h.01M9.5 7.2h.01M12 7.2h.01M5 9.4h6' },
  plus:     { stroke: 'M8 3v10M3 8h10' },
  minus:    { stroke: 'M3 8h10' },
  pencil:   { stroke: 'M10.5 2.5l3 3L6 13H3v-3z' },
};

export function Icon({ name, size = 14 }) {
  const p = PATHS[name];
  if (!p) return null;
  return html`<svg class="icon" width=${size} height=${size} viewBox="0 0 16 16" aria-hidden="true">
    ${p.stroke && html`<path d=${p.stroke} fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/>`}
    ${p.fill && html`<path d=${p.fill} fill="currentColor"/>`}
  </svg>`;
}

/** Icon button with a native tooltip that includes the shortcut. */
export function IconBtn({ icon, label, keys, onClick, disabled, active, size }) {
  return html`<button class=${'ib' + (active ? ' on' : '')} title=${keys ? `${label} (${keys})` : label}
    aria-label=${label} disabled=${disabled} onClick=${onClick}><${Icon} name=${icon} size=${size}/></button>`;
}

// ── context menu ────────────────────────────────────────────────────────────

let showMenu = () => {};
/** items: [{ label, keys, onClick, disabled } | 'sep'] */
export const openMenu = (e, items) => { e.preventDefault(); showMenu({ x: e.clientX, y: e.clientY, items }); };

export function MenuHost() {
  const [menu, setMenu] = useState(null);
  showMenu = setMenu;
  useEffect(() => {
    if (!menu) return;
    const close = () => setMenu(null);
    const key = e => e.key === 'Escape' && close();
    window.addEventListener('mousedown', close);
    window.addEventListener('blur', close);
    window.addEventListener('keydown', key);
    return () => {
      window.removeEventListener('mousedown', close);
      window.removeEventListener('blur', close);
      window.removeEventListener('keydown', key);
    };
  }, [menu]);
  if (!menu) return null;
  const rows = menu.items.filter(Boolean);
  const height = rows.reduce((h, r) => h + (r === 'sep' ? 9 : 26), 10);
  const x = Math.min(menu.x, window.innerWidth - 240), y = Math.min(menu.y, window.innerHeight - height - 4);
  return html`<div class="menu" style=${`left:${x}px;top:${y}px`} role="menu" onMouseDown=${e => e.stopPropagation()}>
    ${rows.map(r => r === 'sep' ? html`<div class="menu-sep"/>` : html`
      <button class="menu-item" role="menuitem" disabled=${r.disabled}
        onClick=${() => { setMenu(null); r.onClick(); }}>
        <span>${r.label}</span>${r.keys && html`<kbd>${r.keys}</kbd>`}
      </button>`)}
  </div>`;
}

// ── toast ───────────────────────────────────────────────────────────────────

let showToast = () => {};
export const toast = msg => showToast(msg);

export function ToastHost() {
  const [msg, setMsg] = useState(null);
  showToast = m => setMsg({ text: m, at: Date.now() });
  useEffect(() => {
    if (!msg) return;
    const t = setTimeout(() => setMsg(null), 2200);
    return () => clearTimeout(t);
  }, [msg]);
  return msg && html`<div class="toast" role="status">${msg.text}</div>`;
}

export function Dialog({ title, onClose, children, wide }) {
  useEffect(() => {
    const key = e => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', key);
    return () => window.removeEventListener('keydown', key);
  }, []);
  return html`<div class="scrim" onMouseDown=${e => e.target === e.currentTarget && onClose()}>
    <div class=${'dialog' + (wide ? ' wide' : '')} role="dialog" aria-modal="true" aria-label=${title}>
      <header><h2>${title}</h2><${IconBtn} icon="close" label="Close" keys="Esc" onClick=${onClose}/></header>
      <div class="dialog-body">${children}</div>
    </div>
  </div>`;
}

// Theme picker + editor (v0.1 U5), mounted into the settings page's persistent
// #appearance-themes (created once by settings.js, moved between renders, never rebuilt).
//
// Picker: a grid of tiles, each a tiny DOM dashboard styled by that theme's variables
//   (inline custom properties on the tile root: every registry default, overlaid by the
//   theme's vars, so a tile never inherits the page's own theme; album photos as
//   thumbnails). Tap applies it (PATCH /api/config/settings {theme}); long-press or the
//   ⋮ button opens a menu: Edit, Duplicate, and for user themes Rename and Delete
//   ("Reset to preset" for an overlay, i.e. a user file with a preset's id, `base` set).
//   Built-ins are read-only: "Edit a copy" opens an unsaved <id>-copy, created on its
//   first Save.
// Editor: one section per registry themeVars group, basic entries shown and an Advanced
//   fold per group; every input is registry.control() (no per-variable code), plus a
//   per-field "Default" reset. The preview (one card of each --card-style over the
//   background) follows every onChange. Save = PUT /api/config/themes/<id> (the
//   server's config SSE event pushes it to every screen), after a stale check (GET; if
//   it changed elsewhere: Overwrite / Load theirs). Revert drops the draft; unsaved
//   changes are guarded on close, switching themes and leaving the page. An overlay
//   saves only its difference from the preset (overlayBody) when the server sends the
//   bare preset as `preset` on the overlay; otherwise the whole theme.
// No canvas, no libraries, no prompt()/confirm() (Android WebViews may not show them).
import * as settingsMod from './settings.js';
import * as registry from './registry.js';
import { store } from './store.js';

const { h, flash, apiGet, apiSend } = settingsMod;
const ID_MAX = 64;
const ALBUM_CHUNK = 60;
const enc = (s) => encodeURIComponent(s);
const encPath = (p) => p.split('/').map(encodeURIComponent).join('/');

// ---------------------------------------------------------------- pure logic

/** A built-in is read-only; anything else (incl. an overlay of a preset) is the user's. */
export const isUserTheme = (theme) => !theme?.builtin;

/**
 * A free id for a copy of `id`: <id>-copy, <id>-copy-2, ... A copy of a copy reuses the
 * stem (midnight-copy -> midnight-copy-2). Always a valid config id (<= 64 chars).
 */
export function copyId(id, taken) {
  const used = taken instanceof Set ? taken : new Set(taken || []);
  let stem = String(id).toLowerCase().replace(/[^a-z0-9_-]+/g, '-').replace(/^[-_]+|-+$/g, '');
  stem = stem.replace(/-copy(?:-\d+)?$/, '') || 'theme';
  for (let n = 1; ; n += 1) {
    const suffix = n === 1 ? '-copy' : `-copy-${n}`;
    const cand = stem.slice(0, ID_MAX - suffix.length).replace(/-+$/, '') + suffix;
    if (!used.has(cand)) return cand;
  }
}

/** {id, theme}: a user copy of `theme` (vars and css; no builtin/base/preview). */
export function duplicateTheme(theme, taken) {
  const id = copyId(theme.id, taken);
  const copy = { id, label: `${theme.label || theme.id} (copy)`, vars: { ...(theme.vars || {}) } };
  if (typeof theme.css === 'string') copy.css = theme.css;
  return { id, theme: copy };
}

const sameVars = (a, b) => {
  const ka = Object.keys(a || {});
  return ka.length === Object.keys(b || {}).length && ka.every((k) => Object.prototype.hasOwnProperty.call(b, k) && a[k] === b[k]);
};

/** Same label, vars and css (ignores id, builtin, base, preview). */
export function sameTheme(a, b) {
  if (!a || !b) return false;
  const css = (t) => (typeof t.css === 'string' ? t.css : '');
  return (a.label || a.id) === (b.label || b.id) && css(a) === css(b) && sameVars(a.vars, b.vars);
}

/**
 * An editable copy of a theme. set(name, null) drops the var (back to the default).
 * dirty() compares with the saved state; revert() returns to it. markSaved(sent) makes
 * `sent` (the PUT body that succeeded, possibly under a new id) the saved state, so
 * edits made while the request was in flight stay dirty. toTheme() is the PUT body.
 * Never mutates `theme`.
 */
export function createDraft(theme) {
  const snap = (t) => ({ id: t.id, label: t.label || t.id, vars: { ...(t.vars || {}) }, css: t.css });
  let saved = snap(theme);
  let label = saved.label;
  let vars = { ...saved.vars };
  return {
    get id() { return saved.id; },
    get label() { return label; },
    get vars() { return vars; },
    get saved() { return saved; },
    get(name) { return vars[name]; },
    set(name, value) {
      if (value === null || value === undefined) delete vars[name];
      else vars[name] = String(value);
    },
    setLabel(l) { label = String(l); },
    dirty() { return label !== saved.label || !sameVars(vars, saved.vars); },
    revert() { label = saved.label; vars = { ...saved.vars }; },
    markSaved(sent) { saved = snap(sent); },
    toTheme() {
      const t = { id: saved.id, label, vars: { ...vars } };
      if (typeof saved.css === 'string') t.css = saved.css;
      return t;
    },
  };
}

/**
 * The PUT body for an overlay (a user file with a preset's id, `base` set): only what
 * differs from the bare `preset` (vars, label; css minus the preset's own css, which
 * the server prepends), so preset values never get frozen into the user file.
 */
export function overlayBody(theme, preset) {
  const pv = preset.vars || {};
  const body = { id: theme.id, vars: {} };
  for (const [k, v] of Object.entries(theme.vars || {})) if (pv[k] !== v) body.vars[k] = v;
  if (theme.label && theme.label !== (preset.label || preset.id)) body.label = theme.label;
  let css = typeof theme.css === 'string' ? theme.css : '';
  const pcss = typeof preset.css === 'string' ? preset.css : '';
  if (pcss && css.startsWith(pcss)) css = css.slice(pcss.length).replace(/^\n/, '');
  if (css) body.css = css;
  return body;
}

/** Inline custom properties for a preview root: every registry default, then the theme's. */
export function scopeVars(vars) {
  const out = {};
  for (const e of registry.entries('themeVars')) out[e.name] = String(e.default);
  for (const [k, v] of Object.entries(vars || {})) if (k.startsWith('--')) out[k] = String(v);
  return out;
}

/** A background image for a small tile: album photos at ?size=thumb, anything else as is. */
export function thumbBg(v) {
  if (typeof v !== 'string') return v;
  return v.replace(/url\((["']?)(\/media\/[^"')?]+)(?:\?[^"')]*)?\1\)/g, (_m, q, p) => `url(${q}${p}?size=thumb${q})`);
}

// ---------------------------------------------------------------- mini dashboards

const defaultOf = (name) => registry.get(name)?.default;

function paint(el, vars, { thumbs = false } = {}) {
  const all = scopeVars(vars);
  if (thumbs) all['--bg-image'] = thumbBg(all['--bg-image']);
  for (const [k, v] of Object.entries(all)) el.style.setProperty(k, v);
}

function cardStyles() {
  const opts = registry.get('--card-style')?.options || [];
  return opts.length ? opts : ['solid', 'tonal', 'outlined', 'glass'].map((v) => ({ value: v, label: v }));
}

function styleOf(vars) {
  const v = String(vars?.['--card-style'] || defaultOf('--card-style') || 'solid').trim();
  return cardStyles().some((o) => o.value === v) ? v : 'solid';
}

/** A tile's tiny dashboard: three cards in the theme's style, drawn with bars, not text. */
function miniTile(theme) {
  const style = styleOf(theme.vars);
  const card = (cls) => h('div', { class: `card te-card ${cls}`, 'data-card-style': style },
    h('div', { class: 'te-bar te-bar-title' }),
    h('div', { class: 'te-bar te-bar-big' }),
    h('div', { class: 'te-dots' }, h('i', { class: 'te-dot te-dot-accent' }), h('i', { class: 'te-chip' })));
  const scope = h('div', { class: 'te-scope te-mini', 'aria-hidden': 'true' },
    h('div', { class: 'te-bg' }),
    h('div', { class: 'te-grid' }, card('te-tall'), card(''), card('')));
  paint(scope, theme.vars, { thumbs: true });
  return scope;
}

/**
 * The editor's preview: one card per --card-style, the theme's own marked "in use".
 * update(vars) repaints everything; set(name, value) changes one property.
 */
function previewPane() {
  const cards = cardStyles().map((o) => {
    const title = h('div', { class: 'card-title' });
    const c = h('div', { class: 'card te-card', 'data-card-style': o.value },
      title,
      h('div', { class: 'te-big', text: '21°' }),
      h('div', { class: 'te-text', text: 'Partly cloudy' }),
      h('div', { class: 'te-dots' },
        h('i', { class: 'te-dot te-dot-accent', title: 'accent' }),
        h('i', { class: 'te-dot te-dot-ok', title: 'ok' }),
        h('i', { class: 'te-dot te-dot-warn', title: 'warning' }),
        h('i', { class: 'te-dot te-dot-bad', title: 'problem' }),
        h('span', { class: 'chip', text: 'now' })));
    c.titleEl = title;
    c.styleLabel = o.label;
    return c;
  });
  const scope = h('div', { class: 'te-scope te-live' }, h('div', { class: 'te-bg' }), h('div', { class: 'te-grid' }, cards));
  const markStyle = (used) => {
    for (const c of cards) {
      const on = c.dataset.cardStyle === used;
      c.titleEl.textContent = on ? `${c.styleLabel} · in use` : c.styleLabel;
      c.classList.toggle('te-in-use', on);
    }
  };
  scope.update = (vars) => {
    paint(scope, vars);
    markStyle(styleOf(vars));
  };
  scope.set = (name, value) => {
    scope.style.setProperty(name, String(value ?? defaultOf(name) ?? ''));
    if (name === '--card-style') markStyle(styleOf({ '--card-style': value }));
  };
  return scope;
}

// ---------------------------------------------------------------- picker

const state = { root: null, grid: null, editorBox: null, themes: {}, editor: null, menu: null };

const currentId = () => document.documentElement.dataset.theme || '';
const sortedIds = () => Object.keys(state.themes).sort((a, b) => {
  const ta = state.themes[a];
  const tb = state.themes[b];
  if (!!ta.builtin !== !!tb.builtin) return ta.builtin ? -1 : 1; // presets first
  return String(ta.label || a).localeCompare(String(tb.label || b));
});

/** Let settings.js re-read config and restyle the page (it applies the settings theme). */
const refreshPage = () => settingsMod.refresh?.();

/**
 * The themes on the server now ({id: theme}, as /api/config merges them). Read from the
 * listing rather than GET /api/config/themes/<id>, whose 404 for a free id the browser
 * logs as a console error.
 */
async function serverThemes() {
  return (await apiGet('/api/config')).themes || {};
}

/** A copy id free in the picker AND on the server (another screen may have made one). */
async function freeCopyId(id) {
  const remote = await serverThemes();
  return copyId(id, new Set([...Object.keys(state.themes), ...Object.keys(remote)]));
}

/** The PUT body for `theme` (whole theme; an overlay's difference when the preset is known). */
function putBody(theme) {
  const known = state.themes[theme.id];
  const preset = known?.preset;
  return known?.base && preset && typeof preset === 'object' ? overlayBody(theme, preset) : theme;
}

async function reload() {
  const config = await apiGet('/api/config');
  state.themes = {};
  for (const [id, t] of Object.entries(config.themes || {})) state.themes[id] = { ...t, id };
  renderGrid();
}

function closeMenu() {
  if (!state.menu) return;
  state.menu.remove();
  state.menu = null;
  document.removeEventListener('pointerdown', onOutside, true);
  document.removeEventListener('keydown', onMenuKey, true);
}
function onOutside(e) {
  if (state.menu && !state.menu.contains(e.target) && !e.target.closest?.('.te-more')) closeMenu();
}
function onMenuKey(e) {
  if (e.key === 'Escape') closeMenu();
}

async function apply(id) {
  try {
    await apiSend('PATCH', '/api/config/settings', { theme: id });
    document.documentElement.dataset.theme = id;
    flash(`Theme: ${state.themes[id]?.label || id}`);
    renderGrid();
    refreshPage();
  } catch (err) {
    flash(`Theme not applied: ${err.message}`, true);
  }
}

async function duplicate(id) {
  try {
    const newId = await freeCopyId(id);
    const { theme } = duplicateTheme(state.themes[id], []);
    theme.id = newId;
    await apiSend('PUT', `/api/config/themes/${enc(newId)}`, theme);
    state.themes[newId] = theme;
    renderGrid();
    flash(`Duplicated as ${theme.label}`);
  } catch (err) {
    flash(`Not duplicated: ${err.message}`, true);
  }
}

async function remove(id) {
  const t = state.themes[id];
  try {
    await apiSend('DELETE', `/api/config/themes/${enc(id)}`);
  } catch (err) {
    flash(`Not deleted: ${err.message}`, true);
    return;
  }
  if (state.editor?.draft.id === id) closeEditor(true);
  flash(t.base ? `${t.label || id} reset to the preset` : `Deleted ${t.label || id}`);
  await reload();
  if (id === currentId()) refreshPage();
}

function startRename(tile, id) {
  const t = state.themes[id];
  const name = tile.querySelector('.te-name');
  const input = h('input', { class: 'te-rename', value: t.label || id, 'aria-label': 'Theme name' });
  let done = false;
  const commit = async (save) => {
    if (done) return;
    done = true;
    const label = input.value.trim();
    if (save && label && label !== (t.label || id)) {
      const theme = { id, label, vars: t.vars || {} };
      if (typeof t.css === 'string') theme.css = t.css;
      try {
        await apiSend('PUT', `/api/config/themes/${enc(id)}`, putBody(theme));
        state.themes[id] = { ...t, label };
      } catch (err) {
        flash(`Not renamed: ${err.message}`, true);
      }
    }
    renderGrid();
  };
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') commit(true);
    if (e.key === 'Escape') commit(false);
  });
  input.addEventListener('blur', () => commit(true));
  name.replaceWith(input);
  input.focus();
  input.select();
}

function openMenu(tile, id) {
  closeMenu();
  const t = state.themes[id];
  const item = (text, run, cls = '') => h('button', {
    type: 'button', role: 'menuitem', class: `te-menu-item ${cls}`, text,
    onclick: (e) => { e.stopPropagation(); run(e.currentTarget); },
  });
  const items = [
    item(t.builtin ? 'Edit a copy' : 'Edit', () => { closeMenu(); openEditor(id); }),
    item('Duplicate', () => { closeMenu(); duplicate(id); }),
  ];
  if (isUserTheme(t)) {
    items.push(item('Rename', () => {
      closeMenu();
      // The open editor owns this theme's name (its draft would overwrite a rename).
      if (state.editor?.draft.id === id) state.editor.labelInput.focus();
      else startRename(tile, id);
    }));
    const what = t.base ? 'Reset to preset' : 'Delete';
    items.push(item(what, (btn) => {
      if (btn.dataset.armed) { closeMenu(); remove(id); return; }
      btn.dataset.armed = '1';
      btn.textContent = `${what}? Tap again`;
      setTimeout(() => { if (btn.isConnected) { delete btn.dataset.armed; btn.textContent = what; } }, 4000);
    }, 'te-danger'));
  }
  state.menu = h('div', { class: 'te-menu surface-3 elevation-2 shape-s', role: 'menu', 'aria-label': `${t.label || id} actions` }, items);
  tile.append(state.menu);
  items[0].focus();
  document.addEventListener('pointerdown', onOutside, true);
  document.addEventListener('keydown', onMenuKey, true);
}

/** Long-press on `el` calls fn (and swallows the click that follows); a drag cancels it. */
function longPress(el, fn) {
  let timer = null;
  let fired = false;
  let x = 0;
  let y = 0;
  const cancel = () => { clearTimeout(timer); timer = null; };
  el.addEventListener('pointerdown', (e) => {
    fired = false;
    x = e.clientX;
    y = e.clientY;
    cancel();
    const ms = Number(store.get('config')?.settings?.longPressMs) || 600;
    timer = setTimeout(() => { timer = null; fired = true; fn(); }, ms);
  });
  el.addEventListener('pointermove', (e) => { if (timer && Math.hypot(e.clientX - x, e.clientY - y) > 10) cancel(); });
  for (const t of ['pointerup', 'pointercancel', 'pointerleave']) el.addEventListener(t, cancel);
  el.addEventListener('contextmenu', (e) => e.preventDefault());
  el.addEventListener('click', (e) => {
    if (fired) {
      fired = false;
      e.stopImmediatePropagation();
      e.preventDefault();
    }
  }, true);
}

function tileFor(id) {
  const t = state.themes[id];
  const active = id === currentId();
  const label = t.label || id;
  const pick = h('button', {
    type: 'button', class: 'te-apply', 'aria-pressed': String(active),
    title: `Use ${label}`, onclick: () => { if (id !== currentId()) apply(id); },
  }, miniTile(t), h('span', { class: 'te-name', text: label }),
  h('span', { class: 'te-tags' },
    active ? h('span', { class: 'te-tag te-tag-on', text: 'In use' }) : null,
    t.builtin ? h('span', { class: 'te-tag', text: 'Preset' }) : t.base ? h('span', { class: 'te-tag', text: 'Edited preset' }) : null));
  const tile = h('div', { class: `te-tile shape-m${active ? ' te-active' : ''}`, 'data-theme-id': id });
  const more = h('button', {
    type: 'button', class: 'te-more', 'aria-haspopup': 'menu', 'aria-label': `${label}: more actions`, text: '⋮',
    onclick: (e) => { e.stopPropagation(); if (state.menu?.parentNode === tile) closeMenu(); else openMenu(tile, id); },
  });
  longPress(pick, () => openMenu(tile, id));
  tile.append(pick, more);
  return tile;
}

function renderGrid() {
  closeMenu();
  state.grid.replaceChildren(...sortedIds().map(tileFor));
}

// ---------------------------------------------------------------- editor

/** Show the field's "Default" button only while the draft overrides the variable. */
function syncReset(name) {
  const ed = state.editor;
  const btn = ed?.fields.get(name)?.resetBtn;
  if (btn) btn.hidden = ed.draft.get(name) === undefined;
}

function syncEditor() {
  const ed = state.editor;
  if (!ed) return;
  for (const [name, field] of ed.fields) {
    field.setValue(ed.draft.get(name));
    syncReset(name);
  }
  ed.labelInput.value = ed.draft.label;
  ed.preview.update(ed.draft.vars);
  dirtyChanged();
}

function dirtyChanged() {
  const ed = state.editor;
  if (!ed) return;
  const dirty = ed.draft.dirty();
  ed.root.classList.toggle('te-dirty', dirty || ed.isNew);
  ed.status.textContent = ed.isNew ? 'New copy, not saved yet' : dirty ? 'Unsaved changes' : 'Saved';
  ed.save.disabled = ed.busy || !(dirty || ed.isNew);
  ed.revert.disabled = !dirty;
}

/**
 * An in-page question in the editor's prompt bar: text + [{label, run, primary}].
 * Choosing any button hides the bar first.
 */
function ask(text, choices) {
  const ed = state.editor;
  const btns = choices.map((c) => h('button', {
    type: 'button', class: `btn ${c.primary ? 'btn-filled' : ''} ${c.cls || ''}`, text: c.label,
    onclick: () => { ed.confirm.hidden = true; c.run?.(); },
  }));
  ed.confirm.replaceChildren(h('span', { text }), ...btns);
  ed.confirm.hidden = false;
  btns[btns.length - 1].focus();
  ed.confirm.scrollIntoView?.({ block: 'nearest' });
}

/** Run `go` now, or after "Discard" when the open editor has unsaved changes. */
function guard(go) {
  const ed = state.editor;
  if (!ed || !(ed.draft.dirty() || ed.isNew && ed.touched)) return go();
  ask('Discard unsaved changes?', [
    { label: 'Discard', run: go, primary: true, cls: 'te-discard' },
    { label: 'Keep editing', cls: 'te-keep' },
  ]);
}

function closeEditor(force = false) {
  const go = () => {
    state.editor = null;
    state.editorBox.replaceChildren();
  };
  if (force) go();
  else guard(go);
}

async function saveEditor({ overwrite = false } = {}) {
  const ed = state.editor;
  if (ed.busy) return;
  ed.busy = true;
  dirtyChanged();
  try {
    let sent = ed.draft.toTheme();
    if (!sent.label.trim()) sent.label = sent.id;
    if (ed.isNew) {
      // Created lazily: pick an id that is free on the server right now.
      if ((await serverThemes())[sent.id]) sent = { ...sent, id: await freeCopyId(sent.id) };
    } else if (!overwrite) {
      const remote = (await serverThemes())[sent.id];
      if (remote && !sameTheme(remote, ed.draft.saved)) {
        ask('This theme was changed on another screen.', [
          { label: 'Load theirs', run: () => { state.themes[sent.id] = { ...state.themes[sent.id], ...remote, id: sent.id }; buildEditor(sent.id); renderGrid(); }, cls: 'te-theirs' },
          { label: 'Overwrite', run: () => saveEditor({ overwrite: true }), primary: true, cls: 'te-overwrite' },
        ]);
        return;
      }
    }
    const r = await apiSend('PUT', `/api/config/themes/${enc(sent.id)}`, putBody(sent));
    ed.draft.markSaved(sent);
    ed.isNew = false;
    ed.root.dataset.themeId = sent.id;
    ed.idLabel.textContent = sent.id;
    state.themes[sent.id] = { ...state.themes[sent.id], ...sent, builtin: false };
    const warn = r?.warnings?.length ? ` (warnings: ${r.warnings.join('; ')})` : '';
    flash(`${sent.label} saved${warn}`, !!warn);
    renderGrid();
    if (sent.id === currentId()) refreshPage();
  } catch (err) {
    const more = Array.isArray(err.details) && err.details.length ? `: ${err.details.join('; ')}` : '';
    flash(`Not saved: ${err.message}${more}`, true);
  } finally {
    ed.busy = false;
    dirtyChanged();
  }
}

/** Edit a user theme; for a built-in, an unsaved copy (created on its first Save). */
function openEditor(id) {
  guard(() => {
    const t = state.themes[id];
    if (!t.builtin) return buildEditor(id);
    const { theme } = duplicateTheme(t, Object.keys(state.themes));
    return buildEditor(theme.id, theme);
  });
}

function buildEditor(id, newTheme = null) {
  const theme = newTheme || state.themes[id];
  const draft = createDraft(theme);
  const fields = new Map();
  const fieldFor = (entry) => {
    const name = entry.name;
    const f = registry.control(entry, draft.get(name), (v) => {
      draft.set(name, v);
      ed.touched = true;
      ed.preview.set(name, v);
      syncReset(name);
      dirtyChanged();
    }, entry.type === 'image' ? { albumPicker: true } : {});
    f.resetBtn = h('button', {
      type: 'button', class: 'te-reset', text: 'Default', title: `Reset to the default (${entry.default})`,
      onclick: () => {
        draft.set(name, null);
        ed.touched = true;
        f.setValue(undefined);
        ed.preview.set(name, null);
        syncReset(name);
        dirtyChanged();
      },
    });
    f.append(f.resetBtn); // not inside .field-input: setValue() re-renders that
    fields.set(name, f);
    return f;
  };
  const groups = registry.groups('themeVars').map((group) => {
    const basic = registry.entries('themeVars', { group, level: 'basic' }).map(fieldFor);
    const adv = registry.entries('themeVars', { group, level: 'advanced' }).map(fieldFor);
    if (!basic.length && !adv.length) return null;
    return h('section', { class: 'te-group', 'data-group': group },
      h('h3', { class: 'te-group-title', text: group }),
      basic.length ? h('div', { class: 'fields surface-1 elevation-1 shape-m' }, basic) : null,
      adv.length ? h('details', { class: 'advanced surface-1 elevation-1 shape-m' },
        h('summary', { class: 'ripple' }, h('span', { text: `Advanced (${adv.length})` })),
        h('div', { class: 'fields' }, adv)) : null);
  });
  const labelInput = h('input', { class: 'te-label-input', value: draft.label, 'aria-label': 'Theme name' });
  labelInput.addEventListener('input', () => { draft.setLabel(labelInput.value); ed.touched = true; dirtyChanged(); });
  const idLabel = h('span', { class: 'field-name te-id', text: id });
  const status = h('span', { class: 'te-status', role: 'status' });
  const save = h('button', { type: 'button', class: 'btn btn-filled te-save', text: 'Save', onclick: () => saveEditor() });
  const revert = h('button', { type: 'button', class: 'btn btn-tonal te-revert', text: 'Revert', onclick: () => { draft.revert(); syncEditor(); } });
  const close = h('button', { type: 'button', class: 'btn te-close', text: 'Close', onclick: () => closeEditor() });
  const confirm = h('div', { class: 'te-confirm surface-3 shape-s', role: 'alertdialog', hidden: true });
  const preview = previewPane();
  const head = h('div', { class: 'te-head surface-2 elevation-1 shape-m' },
    h('label', { class: 'te-head-name' }, h('span', { class: 'type-label', text: 'Editing' }), labelInput, idLabel),
    status, revert, save, close);
  const previewWrap = h('div', { class: 'te-preview-wrap' }, h('div', { class: 'type-label', text: 'Preview' }), preview);
  const root = h('div', { class: 'te-editor', 'data-theme-id': id },
    head, confirm,
    h('div', { class: 'te-body' }, h('div', { class: 'te-form' }, groups), previewWrap));
  root.addEventListener('pick-image', (ev) => {
    ev.preventDefault();
    albumBrowser(ev.detail.set);
  });
  const ed = { root, draft, fields, preview, labelInput, idLabel, status, save, revert, confirm, head, previewWrap, isNew: !!newTheme, touched: false, busy: false };
  state.editor = ed;
  state.editorBox.replaceChildren(root);
  preview.update(draft.vars);
  for (const name of fields.keys()) syncReset(name);
  dirtyChanged();
  stickyOffsets();
  root.scrollIntoView?.({ block: 'start', behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
}

/**
 * Sticky offsets, measured (no hard-coded px): the editor head sits under the page's
 * own sticky app bar, the preview under the editor head. Re-measured when either resizes.
 */
let sizeObserver = null;
function stickyOffsets() {
  const place = () => {
    const ed = state.editor;
    if (!ed) return;
    const pageHead = document.querySelector('.page-head');
    const top = pageHead ? Math.ceil(pageHead.getBoundingClientRect().height) : 0;
    ed.head.style.top = `${top + 4}px`;
    ed.previewWrap.style.top = `${top + 4 + Math.ceil(ed.head.getBoundingClientRect().height) + 8}px`;
    ed.root.style.scrollMarginTop = `${top + 8}px`;
  };
  if (typeof ResizeObserver === 'function') {
    if (!sizeObserver) sizeObserver = new ResizeObserver(place);
    sizeObserver.disconnect();
    const pageHead = document.querySelector('.page-head');
    if (pageHead) sizeObserver.observe(pageHead);
    sizeObserver.observe(state.editor.head);
  }
  place();
}

// ---------------------------------------------------------------- album browser

function albumBrowser(set) {
  const body = h('div', { class: 'te-albums-body' });
  const title = h('h3', { class: 'te-albums-title', text: 'Pick a photo' });
  const back = h('button', { type: 'button', class: 'btn te-albums-back', text: '← Albums', hidden: true });
  let io = null;
  const close = () => {
    io?.disconnect();
    overlay.remove();
    document.removeEventListener('keydown', onKey, true);
  };
  const onKey = (e) => { if (e.key === 'Escape') close(); };
  const shut = h('button', { type: 'button', class: 'btn te-albums-close', text: 'Close', onclick: close });
  const sheet = h('div', { class: 'te-albums-sheet surface-2 elevation-3 shape-m', role: 'dialog', 'aria-modal': 'true', 'aria-label': 'Pick a photo' },
    h('div', { class: 'te-albums-head' }, back, title, shut), body);
  const overlay = h('div', { class: 'te-albums' }, sheet);
  overlay.addEventListener('click', (e) => { if (e.target === overlay) close(); });
  document.addEventListener('keydown', onKey, true);
  document.body.append(overlay);

  const fail = (err) => body.replaceChildren(h('p', { class: 'hint', text: `Could not load: ${err.message}` }));
  const listAlbums = async () => {
    io?.disconnect();
    back.hidden = true;
    title.textContent = 'Pick a photo';
    body.replaceChildren(h('p', { class: 'hint', text: 'Loading…' }));
    try {
      const albums = await apiGet('/api/albums');
      if (!albums.length) {
        body.replaceChildren(h('p', { class: 'hint' }, 'No albums yet. ', h('a', { href: '/albums', text: 'Add photos' })));
        return;
      }
      body.replaceChildren(h('div', { class: 'te-album-list' }, albums.map((a) => h('button', {
        type: 'button', class: 'btn btn-tonal te-album', onclick: () => listPhotos(a.name),
      }, `${a.name} `, h('span', { class: 'te-count', text: String(a.count) })))));
    } catch (err) {
      fail(err);
    }
  };
  const photoBtn = (album, p) => h('button', {
    type: 'button', class: 'te-photo shape-s', title: p.name || p.path,
    onclick: () => { set(`url("/media/${enc(album)}/${encPath(p.path)}?size=screen")`); close(); },
  }, h('img', { src: `/media/${enc(album)}/${encPath(p.path)}?size=thumb`, alt: p.name || p.path, loading: 'lazy' }));
  const listPhotos = async (album) => {
    back.hidden = false;
    back.onclick = listAlbums;
    title.textContent = album;
    body.replaceChildren(h('p', { class: 'hint', text: 'Loading…' }));
    let photos;
    try {
      photos = await apiGet(`/api/albums/${enc(album)}/photos?recursive=1`);
    } catch (err) {
      fail(err);
      return;
    }
    if (!photos.length) {
      body.replaceChildren(h('p', { class: 'hint', text: 'This album is empty.' }));
      return;
    }
    // ALBUM_CHUNK thumbnails at a time: the "Show more" button loads the next chunk,
    // by tap or as soon as it scrolls into view.
    const grid = h('div', { class: 'te-photo-grid' });
    const more = h('button', { type: 'button', class: 'btn btn-tonal te-more-photos' });
    let shown = 0;
    const next = () => {
      grid.append(...photos.slice(shown, shown + ALBUM_CHUNK).map((p) => photoBtn(album, p)));
      shown = Math.min(photos.length, shown + ALBUM_CHUNK);
      more.textContent = `Show more (${photos.length - shown} left)`;
      more.hidden = shown >= photos.length;
      if (more.hidden) io?.disconnect();
    };
    more.onclick = next;
    body.replaceChildren(grid, more);
    next();
    io?.disconnect();
    if (!more.hidden && typeof IntersectionObserver === 'function') {
      io = new IntersectionObserver((es) => { if (es.some((e) => e.isIntersecting) && !more.hidden) next(); }, { root: body, rootMargin: '200px' });
      io.observe(more);
    }
  };
  listAlbums();
  shut.focus();
}

// ---------------------------------------------------------------- mount

/** Build the picker (and an editor slot) into `mount`. */
export async function mountThemes(mount) {
  state.root = mount;
  state.grid = h('div', { class: 'te-grid-tiles', role: 'list', 'aria-label': 'Themes' });
  state.editorBox = h('div', { class: 'te-editor-box' });
  mount.replaceChildren(
    h('div', { class: 'te-picker-head' },
      h('h3', { class: 'te-picker-title', text: 'Themes' }),
      h('span', { class: 'hint', text: 'Tap to use. Long-press or ⋮ to edit, duplicate, rename or delete.' })),
    state.grid, state.editorBox);
  mount.dataset.themes = 'loading';
  window.addEventListener('beforeunload', (e) => {
    const ed = state.editor;
    if (ed && (ed.draft.dirty() || (ed.isNew && ed.touched))) {
      e.preventDefault();
      e.returnValue = '';
    }
  });
  try {
    await registry.load();
    await reload();
    mount.dataset.themes = 'ready';
  } catch (err) {
    mount.dataset.themes = 'error';
    state.grid.replaceChildren(h('p', { class: 'hint', text: `Themes unavailable: ${err.message}` }));
  }
}

/** settings.js creates #appearance-themes after login; mount as soon as it exists. */
function whenMount() {
  const found = () => {
    const el = document.getElementById('appearance-themes');
    if (el && !el.dataset.themes) mountThemes(el);
    return !!el;
  };
  if (found()) return;
  const mo = new MutationObserver(() => { if (found()) mo.disconnect(); });
  mo.observe(document.body, { childList: true, subtree: true });
}

if (globalThis.document?.body?.dataset?.page === 'settings') whenMount();

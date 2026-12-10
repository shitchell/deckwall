// Settings page (v0.1 design §3, plan U4). A pure client of the HTTP API (api.js).
// A rail of the registry's settings groups (Appearance … System; a top tab bar when
// narrow). Each section shows its basic settings, generated from the registry with
// registry.control(), then an Advanced fold per section with the advanced settings and
// that section's v0 panels: per-kind editors (a schema form with Form / JSON tabs for
// every kind: sources, cards with their update cues and focused overlay, dashboards with
// their layouts shown read-only, menus, webhooks, themes; a kind without a schema file
// opens as JSON) with inline 422 details, the source Test panel, secrets (write-only),
// PIN and tokens, nodes, webhooks, "Edit as JSON: all settings", backups and undo, logs
// and plugins. "why?" (rules.explain against the client context from store.js) sits next
// to every rule-type setting. A rule- or json-type setting whose registry entry names a
// `schema` (every one of them: cues.enabled, theme, dashboard, sourceEvery, menuIcon.style,
// gestures, chrome, nodes (read-only), open.command, server.allowedHosts) is edited with
// schemaField and saved with its own Save button; the others save on commit.
// A setting saves on commit (change/blur) via PATCH /api/config/settings with the dotted
// key expanded; a toast offers Undo (POST /api/config/undo).
// Each section carries data-state: loading | ready | error.
// Hashes: #<group slug> (#data-sources), #<kind>/<id> (#cards/weather opens Cards ->
// Advanced -> that card), and the v0 section names (#auth, #logs, ...).
// U5 mounts the theme picker/editor into #appearance-themes, created once and kept.
// The page wears the settings theme's vars (applyPageTheme) and m3.css's classes.
// refresh() re-applies the theme and re-renders the visible section (U5 calls it).
// Also exports the small DOM/login helpers albums.js shares.
import { getJSON, send } from './api.js';
import * as registry from './registry.js';
import { schemaForm, schemaField } from './schemaform.js';
import { overlayBody } from './themebody.js';
import { explain, matching, resolve_value } from './rules.js';
import { store } from './store.js';
import { format, resolvePrefs } from './units.js';
import { createPlayer } from './cues/sound.js';

const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const pretty = (v) => JSON.stringify(v, null, 2);

// ---------------------------------------------------------------- shared helpers

/** h('div', {class, text, onclick, 'data-x': 1, ...props}, ...children). Text via textContent. */
export function h(tag, attrs = {}, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v === undefined || v === null || v === false) continue;
    if (k === 'class') el.className = v;
    else if (k === 'text') el.textContent = v;
    else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (k.startsWith('data-') || k.startsWith('aria-') || k === 'role' || k === 'for' || k === 'href' || k === 'download') el.setAttribute(k, v);
    else el[k] = v;
  }
  for (const kid of kids.flat(Infinity)) {
    if (kid === null || kid === undefined || kid === false) continue;
    el.append(kid instanceof Node ? kid : String(kid));
  }
  return el;
}

let flashTimer = null;
/**
 * A transient toast at the bottom of the page. `action` ({label, run}) adds a button
 * (e.g. Undo) and keeps the toast up longer.
 */
export function flash(msg, bad = false, action = null) {
  const el = document.querySelector('.flash');
  if (!el) return;
  el.replaceChildren(h('span', { class: 'flash-text', text: msg }));
  if (action) el.append(h('button', {
    type: 'button',
    class: 'flash-action',
    text: action.label,
    onclick: () => { el.hidden = true; action.run(); },
  }));
  el.classList.toggle('bad', bad);
  el.hidden = false;
  clearTimeout(flashTimer);
  flashTimer = setTimeout(() => { el.hidden = true; }, action ? 8000 : 4000);
}

/** Fill `box` with an error list: an ApiError's `details` (422) or its message. */
export function showErrors(box, err) {
  box.replaceChildren();
  if (!err) return;
  const items = Array.isArray(err.details) && err.details.length ? err.details : [err.message || String(err)];
  box.append(h('ul', {}, items.map((d) => h('li', { text: typeof d === 'string' ? d : JSON.stringify(d) }))));
}

let loginPending = null;

/**
 * Show the login box (form.login) in place of <main> until a good PIN is entered.
 * Concurrent callers share one prompt. Resolves once the session cookie is set.
 */
export function login() {
  if (loginPending) return loginPending;
  const form = document.querySelector('form.login');
  const main = document.querySelector('main');
  const input = h('input', { type: 'password', inputMode: 'numeric', autocomplete: 'current-password', placeholder: 'PIN' });
  const errors = h('div', { class: 'errors' });
  form.replaceChildren(h('h2', { text: 'Enter PIN' }), input, h('button', { type: 'submit', text: 'Log in' }), errors);
  main.hidden = true;
  form.hidden = false;
  input.focus();
  loginPending = new Promise((resolve) => {
    form.onsubmit = async (e) => {
      e.preventDefault();
      try {
        await send('POST', '/api/login', { pin: input.value });
      } catch (err) {
        showErrors(errors, err.status === 401 ? new Error('wrong PIN') : err);
        input.select();
        return;
      }
      form.hidden = true;
      main.hidden = false;
      loginPending = null;
      resolve();
    };
  });
  return loginPending;
}

/** Run an API call; on 401 (PIN set, no or expired session) log in and retry once. */
export async function withLogin(fn) {
  try {
    return await fn();
  } catch (err) {
    if (err?.status !== 401) throw err;
    await login();
    return fn();
  }
}

/** api.js getJSON / send, with the 401 -> login -> retry behaviour. */
export const apiGet = (path) => withLogin(() => getJSON(path));
export const apiSend = (method, path, body) => withLogin(() => send(method, path, body));

/** With a PIN set and no session, log in first; then reveal <main> and call onReady(). */
export async function ensureLogin(onReady) {
  const health = await getJSON('/api/health');
  if (health.auth?.pin && !health.auth.authenticated) await login();
  document.querySelector('main').hidden = false;
  return onReady();
}

// ---------------------------------------------------------------- page pieces

function textarea(value) {
  return h('textarea', { class: 'json', spellcheck: false, value: typeof value === 'string' ? value : pretty(value) });
}

function parseJSON(ta, errors) {
  try {
    return JSON.parse(ta.value);
  } catch (e) {
    showErrors(errors, new Error(`invalid JSON: ${e.message}`));
    return undefined;
  }
}

function table(head, rows) {
  return h('table', {},
    h('thead', {}, h('tr', {}, head.map((c) => h('th', { text: c })))),
    h('tbody', {}, rows.map((r) => h('tr', {}, r.map((c) => h('td', {}, c ?? ''))))));
}

/** Epoch seconds -> "14 Nov 22:13" (date short + time, per the clock setting); '' for none. */
export function whenText(t, settings) {
  if (!t) return '';
  const prefs = resolvePrefs(null, settings);
  return `${format('date', t, prefs, null, 'short')} ${format('time', t, prefs)}`;
}
// The home's own settings (what loadContext put in the store) pick the clock.
const when = (t) => whenText(t, store.get('config.settings'));

/** Fill the store with what store.context() reads, so "why?" sees the client's context. */
async function loadContext() {
  const [config, screen, nodes, values] = await Promise.all(
    ['/api/config', '/api/screen', '/api/nodes', '/api/values'].map(apiGet));
  store.set('config', config);
  store.set('values', values);
  store.set('screen', screen);
  store.set('nodes', nodes);
  store.set('client', {
    orientation: matchMedia('(orientation: portrait)').matches ? 'portrait' : 'landscape',
    screen_on: true,
    online: navigator.onLine,
  });
  return config;
}

// Merge-style specs combine every matching element (rules.resolve_merge); value-style
// specs take the last match (rules.resolve_value).
const MERGE = (path) => path === 'menuIcon.style' || path.startsWith('chrome.') || path === 'style';

/** Rule specs inside effective settings: [{path, spec}]. Gestures are dispatch rules, not values. */
export function ruleSpecs(settings) {
  const out = [];
  for (const key of ['dashboard', 'theme', 'sourceEvery']) if (key in settings) out.push({ path: key, spec: settings[key] });
  if (settings.menuIcon?.style !== undefined) out.push({ path: 'menuIcon.style', spec: settings.menuIcon.style });
  for (const [name, spec] of Object.entries(settings.chrome || {})) out.push({ path: `chrome.${name}`, spec });
  const known = new Set(['dashboard', 'theme', 'sourceEvery', 'menuIcon', 'chrome', 'gestures']);
  for (const [key, spec] of Object.entries(settings)) {
    if (!known.has(key) && Array.isArray(spec) && spec.some((el) => isObj(el) && 'when' in el)) out.push({ path: key, spec });
  }
  return out;
}

/**
 * What applies for a spec: {mode, active: [indexes], note}. Merge specs mark every
 * matching element; value specs the single winner. `note` says when something outside
 * the rule overrides it (a held manual dashboard; the dashboard's own theme).
 */
export function explainRule(path, spec, ctx, state = {}) {
  const els = spec === null || spec === undefined ? [] : Array.isArray(spec) ? spec : [spec];
  if (!els.length) return { mode: 'empty', active: [], note: null };
  let note = null;
  if (path === 'dashboard' && state.screen?.manual) {
    note = `overridden: the dashboard "${state.screen.dashboard}" was chosen manually and is being held`;
  } else if (path === 'theme') {
    const dash = state.config?.dashboards?.[state.screen?.dashboard];
    if (dash && dash.theme !== undefined && dash.theme !== null) {
      const t = resolve_value(dash.theme, ctx, null);
      if (t !== null) note = `overridden: dashboard "${dash.id}" sets its own theme "${t}"`;
    }
  }
  if (MERGE(path)) {
    const active = els.map((el, i) => (matching([el], ctx).length ? i : -1)).filter((i) => i >= 0);
    return { mode: 'merge', active, note };
  }
  const i = explain(els, ctx);
  return { mode: 'value', active: i === null ? [] : [i], note };
}

/** One rule spec with a "why?" button. `context()` gives the `when` context to test. */
export function ruleView({ path, spec, context = () => store.context() }) {
  const els = spec === null || spec === undefined ? [] : Array.isArray(spec) ? spec : [spec];
  const head = h('div', { class: 'rule-head' }, h('code', { text: path }));
  const box = h('div', { class: 'rule', 'data-rule': path }, head);
  if (!els.length) {
    box.append(h('div', { class: 'hint empty', text: 'no rules' }));
    return box;
  }
  const items = els.map((el, i) => h('li', { class: 'rule-el', 'data-index': i },
    h('span', { class: 'el-json', text: JSON.stringify(el) }), h('span', { class: 'tag' })));
  const list = h('ol', { class: 'rule-els', start: 0 }, items);
  const verdict = h('div', { class: 'verdict' });
  const note = h('div', { class: 'note', hidden: true });
  head.append(h('button', {
    class: 'why',
    type: 'button',
    text: 'why?',
    onclick: () => {
      const r = explainRule(path, spec, context(), { screen: store.get('screen'), config: store.get('config') });
      const label = r.mode === 'merge' ? 'merged' : 'wins';
      items.forEach((li, i) => {
        const on = r.active.includes(i);
        li.classList.toggle('winner', on);
        li.querySelector('.tag').textContent = on ? label : '';
      });
      if (!r.active.length) verdict.textContent = 'no element matches: the default applies';
      else if (r.mode === 'merge') verdict.textContent = `${r.active.length} matching element(s) merged in order (later keys win)`;
      else verdict.textContent = `element ${r.active[0]} wins (the last match)`;
      note.textContent = r.note || '';
      note.hidden = !r.note;
    },
  }));
  box.append(list, verdict, note);
  return box;
}

// ---------------------------------------------------------------- panels (Advanced folds)

const KINDS = ['sources', 'cards', 'dashboards', 'themes', 'webhooks', 'menus'];
const KIND_TITLES = { sources: 'Sources', cards: 'Cards', dashboards: 'Dashboards', themes: 'Themes', webhooks: 'Webhooks', menus: 'Menus' };

async function settingsPanel(sec) {
  const node = page.node; // this panel edits that node's file, whatever is picked later
  const { s } = await data();
  const ta = textarea(s.raw);
  trackDirty(ta, () => ta.value !== pretty(s.raw));
  ta.setAttribute('aria-label', 'Stored settings (JSON)');
  const errors = h('div', { class: 'errors' });
  let base = JSON.stringify(s.raw); // what the editor was loaded from
  // PUT replaces the stored settings wholesale. After a 401 + login, re-read them first
  // and retry only if they are unchanged, so a stale editor never clobbers newer settings.
  const put = async (obj) => {
    try {
      return await send('PUT', nodePath(node, '/api/config/settings'), obj);
    } catch (err) {
      if (err?.status !== 401) throw err;
      await login();
      const fresh = await getJSON(nodePath(node, '/api/config/settings'));
      if (JSON.stringify(fresh.raw) !== base) {
        base = JSON.stringify(fresh.raw);
        throw new Error('the stored settings changed since this page loaded; reload the section, re-apply your edit and save again');
      }
      return send('PUT', nodePath(node, '/api/config/settings'), obj);
    }
  };
  const save = async () => {
    const obj = parseJSON(ta, errors);
    if (obj === undefined) return;
    try {
      const r = await put(obj);
      showErrors(errors, null);
      flash(r.warnings?.length ? `saved (warnings: ${r.warnings.join('; ')})` : 'settings saved');
      afterChange('settings'); // the fields above show these values
    } catch (err) {
      showErrors(errors, err);
    }
  };
  const problems = s.problems?.length
    ? h('div', { class: 'problems' }, h('h3', { text: 'Config files that failed to load' }),
      h('ul', {}, s.problems.map((p) => h('li', { text: `${p.file}: ${p.error}` }))))
    : null;
  // Rule specs no registry entry owns (custom keys); the rest show by their setting.
  const other = ruleSpecs(s.effective).filter((r) => !registry.get(r.path) && !registry.get(r.path.split('.')[0]));
  // The client context is this browser's (for "why?" on this node); a satellite has none.
  const ctxView = page.node ? null : h('details', {}, h('summary', { text: 'client context' }), h('pre', { text: pretty(store.context()) }));
  sec.append(...[
    h('h3', { text: 'Edit as JSON: all settings' }),
    h('p', { class: 'hint', text: `Advanced. Every setting has its own field in its group; this is the stored file itself${page.node ? ` on ${page.node}` : ''} (only what differs from the defaults). Save replaces the stored settings.` }),
    ta, h('div', { class: 'row' }, h('button', { class: 'save', type: 'button', text: 'Save', onclick: save })), errors, problems,
    ...(other.length ? [h('h4', { text: 'Other rules' }), h('p', { class: 'hint', text: 'Rule lists under keys no setting owns (shown, with why?; edit them as JSON above).' }), ...other.map(ruleView)] : []),
    ctxView].filter(Boolean)); // Element.append would print a null
}

const selected = {}; // kind -> id picked in that kind's editor (also set by #kind/id)

/**
 * What a kind's "New" opens for the typed id: {id, obj, exists}, or null for no id. An
 * id that exists opens that object as saved, never an empty one whose Save would
 * replace it.
 */
export function newObject(objs, typed) {
  const id = String(typed ?? '').trim();
  if (!id) return null;
  const exists = Object.prototype.hasOwnProperty.call(objs, id);
  return { id, obj: exists ? objs[id] : { id }, exists };
}

function kindPanel(kind) {
  return async function render(sec) {
    const { config } = await data(); // card "why?" needs config, values and screen
    const objs = config[kind] || {};
    const editor = h('div', { class: 'col editor' });
    let ctx = null;
    if (page.schemas[kind]) {
      pluginLists.clear(); // re-list satellites' plugins on each panel load
      const albums = kind === 'sources' && !page.node ? await apiGet('/api/albums').catch(() => null) : null;
      ctx = (id) => formContext(config, id, albums, kind);
    }
    let open = null; // the open editor's {dirty(), ask()}
    trackDirty(editor, () => !!open?.dirty?.());
    const pick = (id, obj) => {
      const go = () => {
        selected[kind] = id;
        sec.querySelectorAll('.ids button').forEach((b) => b.classList.toggle('active', b.dataset.id === id));
        open = { stored: Object.prototype.hasOwnProperty.call(objs, id) }; // saved before (not New)
        editor.replaceChildren(...objEditor(kind, id, obj, sec, ctx && ctx(id), open));
      };
      // Unsaved edits: ask in the page (an Android WebView may not show confirm()).
      if (open?.dirty?.()) {
        open.ask(`Discard your unsaved changes to ${open.id}?`, [
          { label: 'Discard', run: go, primary: true, cls: 'ask-discard' },
          { label: 'Keep editing', cls: 'ask-keep' },
        ]);
      } else {
        go();
      }
    };
    const newId = h('input', { class: 'new-id', placeholder: 'new id', 'aria-label': `New ${kind.replace(/s$/, '')} id` });
    const ids = Object.keys(objs).sort();
    sec.append(h('div', { class: 'cols kind' },
      h('div', { class: 'col list' },
        h('h3', { text: KIND_TITLES[kind] }),
        h('div', { class: 'ids' }, ids.map((id) => h('button', { type: 'button', 'data-id': id, text: id, onclick: () => pick(id, objs[id]) }))),
        h('div', { class: 'row' }, newId, h('button', {
          type: 'button',
          text: 'New',
          onclick: () => {
            const n = newObject(objs, newId.value);
            if (!n) return;
            if (n.exists) flash(`${n.id} already exists: opened it (pick another id for a new one)`);
            pick(n.id, n.obj);
          },
        }))),
      editor));
    sec.pick = (id) => objs[id] && pick(id, objs[id]); // #kind/id on an already-rendered panel
    if (objs[selected[kind]]) pick(selected[kind], objs[selected[kind]]);
    else editor.append(h('p', { class: 'hint', text: `Pick one of the ${kind}, or create a new one.` }));
  };
}

// Satellites' plugin lists for the source form: node -> list | {error} | Promise.
const pluginLists = new Map();

/**
 * The pickers' choices for a schema form (see schemaform.js "context"), the `when`
 * context for the "now" marks (this browser's store.context()) and a template sample
 * ({now, source: {id}}, as a source's templates get). A source's own id isn't among its
 * sources (a merge can't read itself); for cards, objEditor swaps in the edited card's
 * context (store.cardContext) and a sound preview.
 */
export function formContext(config, id, albums, kind = 'sources', sat = page.node) {
  // Editing satellite `sat`: its sources run there, so `node` has nothing to pick, and
  // its plugins are the ones in its own config.
  const paired = sat ? [] : store.get('nodes')?.paired || [];
  const opts = (names) => names.map((n) => ({ value: n, label: n }));
  const base = {
    nodes: paired.map((n) => ({ value: n.name, label: n.online ? n.name : `${n.name} (offline)` })),
    sources: opts(Object.keys(config.sources || {}).filter((s) => kind !== 'sources' || s !== id).sort()),
    albums: Array.isArray(albums) ? opts(albums.map((a) => a.name)) : null,
    dashboards: choiceList(config.dashboards),
    themes: choiceList(config.themes),
    cards: choiceList(config.cards),
    menus: choiceList(config.menus),
    whenContext: () => store.context(),
    templateSample: () => ({ now: Date.now() / 1000, source: { id } }),
    plugins(node) {
      if (sat) return !node || node === sat ? config.plugins || [] : { error: `a source on ${sat} runs there` };
      if (!node || node === 'home' || node === page.nodeName) return config.plugins || []; // this node
      if (!paired.some((n) => n.name === node)) return { error: 'not a paired node' };
      if (!pluginLists.has(node)) {
        pluginLists.set(node, apiGet(`/api/nodes/${encodeURIComponent(node)}/plugins`).then(
          (list) => { pluginLists.set(node, list); return list; },
          (err) => { pluginLists.set(node, { error: err.message || String(err) }); }));
      }
      return pluginLists.get(node);
    },
  };
  return { ...base, ...KIND_CONTEXT[kind]?.(id) };
}

// What a kind's form needs beyond the pickers: the sample its template previews render
// against (a menu's: this browser's context; a webhook's: an event), and the dashboard
// form's way to its layouts (show the dashboard on the screen, where edit mode is).
const KIND_CONTEXT = {
  menus: () => ({ templateSample: () => store.context() }),
  webhooks: () => ({
    templateSample: () => ({ event: { type: 'action.done', id: 'todo', action: 'checklist.toggle', args: { text: 'milk' }, ts: Date.now() / 1000 } }),
  }),
  dashboards: () => ({
    showDashboard: (dash) => apiSend('POST', '/api/screen', { dashboard: dash }).then(
      () => flash(`${dash} is on the screen (held for a while); long-press a card there to move or resize it`),
      (err) => flash(`Not shown: ${err.message || err}`, true)),
    // The dashboard page shows the screen's dashboard: put this one there, then go.
    openDashboard: (dash) => apiSend('POST', '/api/screen', { dashboard: dash }).then(
      () => { location.href = '/'; },
      (err) => flash(`Not opened: ${err.message || err}`, true)),
  }),
};

/**
 * The body a form save sends for `kind`. A dashboard keeps the layouts the server has
 * now (`server`: its current copy, or null when new): the form shows layouts but never
 * edits them, and edit mode on a screen may have saved new ones since the form loaded.
 * Unless `layoutsEdited`: the JSON tab changed them in this editor, so they are sent as
 * edited (or left out, when the JSON tab removed them).
 * A theme overlay (`loaded` has `preset`) is saved as its differences from the preset
 * (theme-editor.js overlayBody), so the merged built-in is never frozen into the file.
 */
export function kindBody(kind, value, { server = null, loaded = null, layoutsEdited = false } = {}) {
  if (kind === 'dashboards' && server && !layoutsEdited) {
    const out = { ...value };
    if (server.layouts === undefined) delete out.layouts;
    else out.layouts = server.layouts;
    return out;
  }
  if (kind === 'themes' && isObj(loaded?.preset)) return overlayBody(value, loaded.preset);
  return value;
}

const editorTab = {}; // kind -> 'form' | 'json', the tab last used (kept across reloads)

const JSON_SETTLE_MS = 300; // the JSON tab updates the form this long after typing stops
let cuePlayer = null;
/** Plays a cue sound at once (the card form's ▶), at the settings' cue volume. */
function previewSound(name) {
  if (!name) {
    flash('pick a sound to preview');
    return;
  }
  if (!cuePlayer) cuePlayer = createPlayer({ windowMs: 0 }); // play at once, not after a burst window
  cuePlayer.request(name, { cooldownMs: 0, volume: page.effective?.cues?.volume });
}

/**
 * The editor for one object: [heading, editor, buttons, errors, test output, ...].
 * `handle` gets {id, dirty(), ask(text, choices), value()} for the panel's
 * unsaved-changes guard.
 * THE PREVIEW HOOK (graphical config design, principle 7): the editor keeps the object
 * as one value and, on every edit (form or a valid JSON edit), dispatches a bubbling
 * `configchange` event from its box with detail {kind, id, value} (a copy). A live card
 * preview can listen for it and render `value` with renderCard, with no change here.
 */
function objEditor(kind, id, obj, sec, context = null, handle = {}) {
  const node = page.node; // the node this editor saves to, even after a switch
  const on = (path) => nodePath(node, path);
  const schema = page.schemas[kind];
  const ta = textarea(obj);
  ta.setAttribute('aria-label', `${kind} / ${id} (JSON)`);
  const errors = h('div', { class: 'errors' });
  const testOut = h('div', { class: 'test-out' });
  let latest = obj; // the object as last edited
  let editorBox = ta;
  const changed = (o) => {
    latest = o;
    editorBox.dispatchEvent?.(new CustomEvent('configchange', { bubbles: true, detail: { kind, id, value: o } }));
  };
  // With a schema: a form (the object's source of truth while it shows) and the JSON
  // tab, kept in step both ways. A JSON tab that doesn't parse blocks the Form tab.
  let form = null;
  let tab = 'json';
  const jsonError = h('div', { class: 'errors json-error', role: 'alert' });
  if (schema) {
    const ctx = { ...(context || {}) };
    // Leaving the page from inside the form (the dashboard link) asks first when unsaved.
    ctx.confirmLeave = (go) => (handle.dirty?.()
      ? handle.ask(`Leave with unsaved changes to ${id}?`, [
        { label: 'Leave', run: go, primary: true, cls: 'ask-discard' },
        { label: 'Keep editing', cls: 'ask-keep' },
      ])
      : go());
    if (kind === 'cards') {
      // The "now" marks and template previews see the edited card's context (its data).
      // One context per edit, shared by every mark and preview (not one per widget).
      let ctxOf = null;
      let ctxVal = null;
      const cardCtx = () => {
        if (ctxOf !== latest) {
          ctxOf = latest;
          ctxVal = store.cardContext(latest);
        }
        return ctxVal;
      };
      ctx.whenContext = cardCtx;
      ctx.templateSample = cardCtx;
      ctx.previewSound = previewSound;
    }
    form = schemaForm(schema, obj, {
      context: ctx,
      onChange: (o) => {
        ta.value = pretty(o);
        changed(o);
      },
    });
    tab = editorTab[kind] || 'form';
  }
  // The object to send, or undefined (with the reason shown) when it can't be: bad
  // JSON, or a form field still showing a rejected edit (its old value would be sent).
  const body = () => {
    if (tab !== 'form') return parseJSON(ta, errors);
    const bad = form.invalid();
    if (bad.length) {
      showErrors(errors, new Error(`Fix ${bad.map((b) => b.label).join(', ')} first: ${bad.map((b) => b.problem).join('; ')}`));
      return undefined;
    }
    return form.value();
  };
  const askBar = h('div', { class: 'ask-bar', role: 'alertdialog', hidden: true });
  const loaded = pretty(obj);
  // A dashboard's layouts as loaded or last saved here. Only the JSON tab changes them in
  // this editor, so a difference at Save is an edit made there, and it is sent.
  const layoutsOf = (o) => JSON.stringify(isObj(o) ? o.layouts ?? null : null);
  let layoutsBase = layoutsOf(obj);
  Object.assign(handle, {
    id,
    value: () => JSON.parse(JSON.stringify(latest)),
    dirty: () => (form && tab === 'form' ? pretty(form.value()) !== loaded || form.invalid().length > 0 : ta.value !== loaded),
    ask(text, choices) {
      const btns = choices.map((c) => h('button', {
        type: 'button', class: `${c.primary ? 'save' : ''} ${c.cls || ''}`, text: c.label,
        onclick: () => { askBar.hidden = true; c.run?.(); },
      }));
      askBar.replaceChildren(h('span', { text }), ...btns);
      askBar.hidden = false;
      btns[btns.length - 1].focus();
      askBar.scrollIntoView?.({ block: 'nearest' });
    },
  });
  // A 422's details go onto the form's fields (the rest at the form's top); the box
  // under the editor shows them all only in the JSON tab, and any other error.
  const failed = (err) => {
    const details = Array.isArray(err?.details) && err.details.length > 0;
    if (form && details) form.setErrors(err.details);
    showErrors(errors, form && details && tab === 'form' ? null : err);
  };
  const save = async () => {
    let data = body();
    if (data === undefined) return;
    try {
      if (tab === 'form') {
        // Layouts edited on a screen meanwhile win (the form never edits them), unless
        // the JSON tab edited them in this editor: then that edit is sent.
        const layoutsEdited = kind === 'dashboards' && layoutsOf(data) !== layoutsBase;
        const server = kind === 'dashboards' && handle.stored && !layoutsEdited
          ? await apiGet(on(`/api/config/dashboards/${encodeURIComponent(id)}`)).catch((e) => { if (e?.status === 404) return null; throw e; })
          : null;
        data = kindBody(kind, data, { server, loaded: obj, layoutsEdited });
      }
      const r = await apiSend('PUT', on(`/api/config/${kind}/${encodeURIComponent(id)}`), data);
      layoutsBase = layoutsOf(data);
      handle.stored = true;
      showErrors(errors, null);
      form?.setErrors([]);
      flash(r.warnings?.length ? `saved with warnings: ${r.warnings.join('; ')}` : `${id} saved`, !!r.warnings?.length);
      if (node === page.node) afterChange(kind);
    } catch (err) {
      failed(err);
    }
  };
  const del = async () => {
    if (!confirm(`Delete ${kind}/${id}?`)) return;
    try {
      await apiSend('DELETE', on(`/api/config/${kind}/${encodeURIComponent(id)}`));
      flash(`${id} deleted (undo in System → Backups)`);
      afterChange(kind);
    } catch (err) {
      showErrors(errors, err);
    }
  };
  const test = async () => {
    const data = body();
    if (data === undefined) return;
    testOut.replaceChildren(h('p', { class: 'hint', text: 'testing…' }));
    try {
      const r = await apiSend('POST', on(`/api/sources/${encodeURIComponent(id)}/test`), data);
      showErrors(errors, null);
      form?.setErrors([]);
      testOut.replaceChildren(h('div', {},
        h('div', { class: 'test-meta', text: `${r.ms} ms${r.truncated ? ' · raw truncated' : ''}` }),
        r.error ? h('div', { class: 'errors' }, h('ul', {}, h('li', { text: r.error }))) : null,
        h('div', { class: 'split' },
          h('div', {}, h('h4', { text: 'raw' }), h('pre', { class: 'test-raw', text: pretty(r.raw) })),
          h('div', {}, h('h4', { text: 'picked' }), h('pre', { class: 'test-picked', text: pretty(r.picked) })))));
    } catch (err) {
      testOut.replaceChildren();
      failed(err);
    }
  };
  if (form) {
    const formPane = h('div', { class: 'tab-pane form-pane', role: 'tabpanel' }, form.el);
    const jsonPane = h('div', { class: 'tab-pane json-pane', role: 'tabpanel' }, ta, jsonError);
    const tabBtn = (name, text) => h('button', {
      type: 'button', class: `tab tab-${name}`, role: 'tab', text, onclick: () => show(name),
    });
    const btns = { form: tabBtn('form', 'Form'), json: tabBtn('json', 'JSON') };
    // A valid JSON edit re-renders the (hidden) form at once; an invalid one is shown
    // and keeps the Form tab shut until fixed.
    // The form follows a valid edit JSON_SETTLE_MS after the typing stops (a form
    // re-render per keystroke is slow on the tablet); showing the form applies it at once.
    let jsonBad = null;
    let pending = null;
    const applyJson = () => {
      if (!pending) return;
      clearTimeout(pending.timer);
      const { parsed } = pending;
      pending = null;
      form.setValue(parsed);
      changed(form.value());
    };
    ta.addEventListener('input', () => {
      try {
        const parsed = JSON.parse(ta.value);
        if (!isObj(parsed)) throw new Error('the JSON must be an object');
        jsonBad = null;
        if (pending) clearTimeout(pending.timer);
        pending = { parsed, timer: setTimeout(applyJson, JSON_SETTLE_MS) };
      } catch (e) {
        jsonBad = e.message;
        if (pending) clearTimeout(pending.timer);
        pending = null;
      }
      jsonError.replaceChildren(...(jsonBad ? [h('p', { text: `invalid JSON: ${jsonBad}` })] : []));
    });
    const show = (name) => {
      if (name === 'form') applyJson();
      if (name === 'form' && jsonBad) {
        jsonError.replaceChildren(h('p', { text: `Fix the JSON before going back to the form: ${jsonBad}` }));
        return;
      }
      if (name === 'json' && tab !== 'json') ta.value = pretty(form.value());
      tab = name;
      editorTab[kind] = name;
      formPane.hidden = name !== 'form';
      jsonPane.hidden = name !== 'json';
      for (const [n, b] of Object.entries(btns)) {
        b.classList.toggle('active', n === name);
        b.setAttribute('aria-selected', String(n === name));
      }
    };
    editorBox = h('div', { class: 'obj-tabs' }, h('div', { class: 'tabs', role: 'tablist' }, btns.form, btns.json), formPane, jsonPane);
    show(tab);
  }
  return [
    h('h3', { text: page.node ? `${page.node}: ${kind} / ${id}` : `${kind} / ${id}` }),
    kind === 'sources' ? copyNote(id, obj) : null,
    askBar,
    editorBox,
    h('div', { class: 'row' },
      h('button', { class: 'save', type: 'button', text: 'Save', onclick: save }),
      kind === 'sources' ? h('button', { class: 'test', type: 'button', text: 'Test', onclick: test }) : null,
      h('button', { class: 'danger', type: 'button', text: 'Delete', onclick: del })),
    errors,
    testOut,
    kind === 'cards' ? cardRules(id, obj) : null,
  ].filter(Boolean);
}

/**
 * The home's copy of a satellite source (same id, `node` = that satellite), or null.
 * A run of the home's copy runs the satellite's, with the home copy's plugin options
 * merged over its own (nodes.run_remote).
 */
export function homeCopyOf(homeConfig, node, id) {
  const src = homeConfig?.sources?.[id];
  return node && isObj(src) && src.node === node ? src : null;
}

/**
 * A note linking the two copies of a source that runs on a satellite: in the satellite's
 * editor, the home's copy (if any); in the home's, the satellite's copy.
 */
function copyNote(id, obj) {
  const enc = encodeURIComponent(id);
  if (page.node) {
    if (!homeCopyOf(store.get('config'), page.node, id)) return null;
    return h('p', { class: 'hint copy-note' },
      `This node's source "${id}" runs this one: the home's copy passes options to this one. `,
      h('a', { href: nodeHash(null, `sources/${enc}`), text: "Open the home's copy" }));
  }
  const node = obj?.node;
  const paired = (store.get('nodes')?.paired || []).some((n) => n.name === node);
  if (!node || !paired) return null;
  return h('p', { class: 'hint copy-note' },
    `This source runs on ${node}, as ${node}'s own copy of "${id}" (this copy's plugin options are merged over it). `,
    h('a', { href: nodeHash(node, `sources/${enc}`), text: `Edit ${node}'s copy` }));
}

/** "why?" for a saved card's `style` (merged) and `visible` rules, in that card's context. */
function cardRules(id, card) {
  const context = () => store.cardContext(card);
  return h('div', { class: 'card-rules' },
    h('h4', { text: 'Rules (as saved)' }),
    ruleView({ path: 'style', spec: card.style, context }),
    ruleView({ path: 'visible', spec: card.visible, context }));
}

async function secretsPanel(sec) {
  const node = page.node;
  const on = (path) => nodePath(node, path);
  const { names } = await apiGet(on('/api/secrets'));
  const name = h('input', { placeholder: 'name', 'aria-label': 'Secret name' });
  const value = h('input', { type: 'password', placeholder: 'value', autocomplete: 'new-password', 'aria-label': 'Secret value' });
  const errors = h('div', { class: 'errors' });
  const act = (fn, msg) => async () => {
    try {
      await fn();
      flash(msg());
      load(sec);
    } catch (err) {
      showErrors(errors, err);
    }
  };
  sec.append(
    h('h3', { text: 'Secrets' }),
    h('p', { class: 'hint', text: `Write-only: values are never shown. Use them in sources as {{secret:NAME}}.${node ? ` These are ${node}'s own secrets, for its sources.` : ''}` }),
    names.length
      ? table(['name', ''], names.map((n) => [n, h('button', {
        class: 'danger', type: 'button', text: 'delete',
        onclick: () => confirm(`Delete secret ${n}?`) && act(() => apiSend('DELETE', on(`/api/secrets/${encodeURIComponent(n)}`)), () => `${n} deleted`)(),
      })]))
      : h('p', { class: 'hint', text: 'No secrets yet.' }),
    h('div', { class: 'row' }, name, value, h('button', {
      type: 'button', text: 'Set',
      onclick: act(() => apiSend('PUT', on(`/api/secrets/${encodeURIComponent(name.value)}`), { value: value.value }), () => `${name.value} set`),
    })),
    errors);
}

/**
 * Clear localStorage.serverUrl (left by the removed "point the UI at another server"
 * setting). Pure browser-storage operation, no API call, so it works even when the
 * saved URL is unreachable. Returns {ok, msg}.
 */
export function resetServerUrl(storage = globalThis.localStorage) {
  try {
    storage.removeItem('serverUrl');
    return { ok: true, msg: 'saved server URL cleared' };
  } catch {
    return { ok: false, msg: 'browser storage is blocked' };
  }
}

/** Run fn, showing its error (if any) in `errors`. */
const guarded = (errors) => async (fn) => {
  try {
    showErrors(errors, null);
    return await fn();
  } catch (err) {
    showErrors(errors, err);
    return undefined;
  }
};

/** Security, basic: set or clear the PIN, log out. */
async function pinPanel(sec) {
  const errors = h('div', { class: 'errors' });
  const run = guarded(errors);
  const pin = h('input', { type: 'password', inputMode: 'numeric', placeholder: 'new PIN', autocomplete: 'new-password', 'aria-label': 'New PIN' });
  const health = await apiGet('/api/health');
  const has = !!health.auth?.pin;
  sec.append(
    h('h3', { text: 'PIN' }),
    h('p', { class: 'hint', text: has ? 'A PIN is set: changes need a login.' : 'No PIN: everything is open on the network.' }),
    h('div', { class: 'row' }, pin,
      h('button', { type: 'button', class: 'set-pin', text: has ? 'Change PIN' : 'Set PIN', onclick: () => run(async () => { await apiSend('POST', '/api/auth/pin', { pin: pin.value }); flash('PIN set'); load(sec); }) }),
      has ? h('button', { class: 'danger', type: 'button', text: 'Clear PIN', onclick: () => run(async () => { await apiSend('POST', '/api/auth/pin', { pin: null }); flash('PIN cleared'); load(sec); }) }) : null,
      has ? h('button', { type: 'button', text: 'Log out', onclick: () => run(async () => { await apiSend('POST', '/api/logout'); location.reload(); }) }) : null),
    errors);
}

/** Security, advanced: API tokens and this browser's saved server URL. */
async function tokensPanel(sec) {
  const errors = h('div', { class: 'errors' });
  const run = guarded(errors);
  const tokenName = h('input', { placeholder: 'token name', 'aria-label': 'New token name' });
  const tokenOut = h('div', { class: 'token-out' });
  // Only the token list re-renders on create/revoke; the shown-once token (tokenOut)
  // sits outside it, so it is never wiped by a refresh.
  const tokensBox = h('div', { class: 'tokens' });
  const refreshTokens = async () => {
    const { names } = await apiGet('/api/auth/tokens');
    tokensBox.replaceChildren(names.length
      ? table(['name', ''], names.map((n) => [n, h('button', {
        class: 'danger', type: 'button', text: 'revoke',
        onclick: () => confirm(`Revoke ${n}?`) && run(async () => {
          await apiSend('DELETE', `/api/auth/tokens/${encodeURIComponent(n)}`);
          await refreshTokens();
        }),
      })]))
      : h('p', { class: 'hint', text: 'No tokens.' }));
  };
  await refreshTokens();
  sec.append(
    h('h3', { text: 'API tokens' }),
    tokensBox,
    h('div', { class: 'row' }, tokenName, h('button', {
      type: 'button', text: 'Create token',
      onclick: () => run(async () => {
        const r = await apiSend('POST', '/api/auth/tokens', { name: tokenName.value.trim() });
        tokenOut.replaceChildren(h('p', { text: `Token "${r.name}" (shown once):` }), h('code', { class: 'token', text: r.token }));
        tokenName.value = '';
        await refreshTokens();
      }),
    })),
    tokenOut,
    h('h3', { text: 'Server' }),
    h('p', { class: 'hint', text: 'Older builds could point this browser at another server. If the dashboard talks to the wrong server, reset it here (this browser only).' }),
    h('div', { class: 'row' }, h('button', {
      type: 'button', text: 'Reset this browser\'s saved server URL', 'data-action': 'reset-server-url',
      onclick: () => { const r = resetServerUrl(); flash(r.msg, !r.ok); },
    })),
    errors);
}

const dot = (state, label) => h('span', { class: `dot state-${state}`, role: 'img', 'aria-label': label, title: label });

/** Nodes, basic: paired satellites with their online state, and the pair form. */
async function pairedPanel(sec) {
  const nodes = await apiGet('/api/nodes');
  const errors = h('div', { class: 'errors' });
  const run = guarded(errors);
  const name = h('input', { name: 'node-name', placeholder: 'name', 'aria-label': 'Satellite name' });
  const nodeUrl = h('input', { name: 'node-url', placeholder: 'http://host:8090', 'aria-label': 'Satellite URL' });
  const token = h('input', { name: 'node-token', type: 'password', placeholder: 'node token', autocomplete: 'off', 'aria-label': 'Satellite node token' });
  sec.append(
    h('h3', { text: 'Paired satellites' }),
    nodes.paired?.length
      ? table(['', 'name', 'url', 'last seen', ''], nodes.paired.map((n) => [dot(n.online ? 'ok' : 'off', n.online ? 'online' : 'offline'), n.name, n.url, when(n.last_seen),
        h('button', { class: 'danger', type: 'button', text: 'unpair', onclick: () => confirm(`Unpair ${n.name}?`) && run(async () => { await apiSend('DELETE', `/api/nodes/${encodeURIComponent(n.name)}`); load(sec); }) })]))
      : h('p', { class: 'hint', text: 'No paired satellites.' }),
    h('h3', { text: 'Pair a satellite' }),
    h('div', { class: 'row' }, name, nodeUrl, token, h('button', {
      type: 'button', text: 'Pair',
      onclick: () => run(async () => { await apiSend('POST', '/api/nodes/pair', { name: name.value, url: nodeUrl.value, token: token.value }); load(sec); }),
    })),
    errors);
}

/** Nodes, advanced: what UDP discovery has seen; "pair…" fills the basic pair form. */
async function discoveryPanel(sec) {
  const nodes = await apiGet('/api/nodes');
  const fill = (n) => {
    const form = sec.closest('section')?.querySelector('[data-panel="paired"]');
    if (!form) return;
    form.querySelector('[name="node-name"]').value = n.name;
    form.querySelector('[name="node-url"]').value = n.url;
    form.querySelector('[name="node-token"]').focus();
  };
  sec.append(
    h('h3', { text: 'Discovered on the LAN' }),
    nodes.discovered?.length
      ? table(['name', 'role', 'url', 'last seen', ''], nodes.discovered.map((n) => [n.name, n.role, n.url, when(n.last_seen),
        n.paired ? 'paired' : h('button', { type: 'button', text: 'pair…', onclick: () => fill(n) })]))
      : h('p', { class: 'hint', text: 'Nothing discovered.' }));
}

/** Data sources, basic: every source with its state, last update and a Test button. */
async function sourceListPanel(sec) {
  const { config } = await data();
  const sources = config.sources || {};
  const node = page.node;
  const values = node ? {} : store.get('values') || {}; // a satellite's values live on the home's copies
  const ids = Object.keys(sources).sort();
  const test = async (id, out) => {
    out.replaceChildren(h('p', { class: 'hint', text: 'testing…' }));
    try {
      const r = await apiSend('POST', nodePath(node, `/api/sources/${encodeURIComponent(id)}/test`), {}); // the saved source, as a real run
      out.replaceChildren(
        h('div', { class: 'test-meta', text: `${r.error ? 'failed' : 'ok'} · ${r.ms} ms` }),
        r.error ? h('div', { class: 'errors' }, h('ul', {}, h('li', { text: r.error }))) : h('pre', { class: 'test-picked', text: pretty(r.picked) }));
    } catch (err) {
      const errors = h('div', { class: 'errors' });
      showErrors(errors, err);
      out.replaceChildren(errors);
    }
  };
  sec.append(
    h('h3', { text: 'Sources' }),
    ids.length ? h('ul', { class: 'source-list' }, ids.map((id) => {
      const v = values[id] || {};
      const state = v.state || 'pending';
      const out = h('div', { class: 'source-test' });
      return h('li', { class: 'source-row', 'data-source': id },
        h('div', { class: 'source-line' },
          page.node ? null : dot(state === 'ok' ? 'ok' : state === 'error' ? 'bad' : 'off', state),
          h('a', { class: 'source-id', href: nodeHash(page.node, `sources/${encodeURIComponent(id)}`), text: id, title: 'Edit (Advanced)' }),
          h('span', { class: 'hint source-kind', text: sources[id].kind || '' }),
          page.node ? null : h('span', { class: 'hint source-when', text: v.at ? `updated ${when(v.at)}` : 'not fetched yet' }),
          h('button', { type: 'button', class: 'test', text: 'Test', 'aria-label': `Test ${id}`, onclick: () => test(id, out) })),
        out);
    })) : h('p', { class: 'hint', text: 'No sources yet: add one under Advanced.' }));
}

/** System, basic: what's running. */
async function healthPanel(sec) {
  const hl = await apiGet(at('/api/health'));
  const up = hl.uptime >= 86400 ? `${Math.floor(hl.uptime / 86400)} d` : hl.uptime >= 3600 ? `${Math.floor(hl.uptime / 3600)} h` : `${Math.floor(hl.uptime / 60)} min`;
  sec.append(
    h('h3', { text: 'Server' }),
    h('p', { class: 'server-health' }, dot(hl.ok ? 'ok' : 'bad', hl.ok ? 'healthy' : 'unhealthy'),
      ` deckwall ${hl.version} · ${hl.role}${hl.node ? ` "${hl.node}"` : ''} · up ${up}`));
}

/** System, basic: recent changes (newest first) and Undo newest. */
async function backupsPanel(sec) {
  const list = await apiGet(at('/api/config/backups'));
  sec.append(
    h('h3', { text: 'Recent changes' }),
    h('div', { class: 'row' }, h('button', { type: 'button', class: 'undo-newest', text: 'Undo newest change', onclick: () => undoChange(null, page.node) })),
    list.length
      ? table(['#', 'change', 'at'], list.slice(0, 10).map((b) => [String(b.seq), describeBackup(b), when(b.at)]))
      : h('p', { class: 'hint', text: 'No changes to undo.' }));
}

/**
 * A plugin's heading in the plugins panel (pure): its source KIND, its todo PROVIDER
 * kind (a provider-only plugin lists with `kind: null`), both, or, for one that failed
 * to load, its file name.
 */
export function pluginTitle(p) {
  const kind = p?.kind || null;
  const provider = p?.provider || null;
  if (kind && provider) return `${kind}, todo provider ${provider}`;
  if (kind) return kind;
  if (provider) return `${provider} (todo provider)`;
  return String(p?.file || '?').split('/').pop();
}

async function pluginsPanel(sec) {
  const plugins = await apiGet(at('/api/plugins'));
  sec.append(h('h3', { text: 'Plugins' }));
  if (!plugins.length) sec.append(h('p', { class: 'hint', text: 'No plugins loaded.' }));
  for (const p of plugins) {
    const opts = Object.entries(p.options || {});
    sec.append(h('div', { class: 'plugin' },
      h('h4', {}, h('code', { text: pluginTitle(p) }), p.file ? h('span', { class: 'hint', text: `  ${p.file}` }) : null),
      p.error ? h('div', { class: 'errors' }, h('pre', { text: p.error })) : null,
      opts.length
        ? table(['option', 'type', 'default', 'label'], opts.map(([k, o]) => [k, o?.type ?? '', JSON.stringify(o?.default ?? null), o?.label ?? '']))
        : h('p', { class: 'hint', text: 'no options' }),
      h('p', { class: 'hint', text: `actions: ${(p.actions || []).join(', ') || 'none'}` })));
  }
}

async function logsPanel(sec) {
  const lines = h('input', { type: 'number', min: 1, max: 5000, value: 200, class: 'lines', 'aria-label': 'Log lines to show' });
  const pre = h('pre', { class: 'log' });
  const refresh = async () => {
    const r = await apiGet(`/api/logs?lines=${encodeURIComponent(lines.value || 200)}`);
    pre.textContent = r.lines.join('\n') || '(empty)';
    pre.scrollTop = pre.scrollHeight;
  };
  sec.append(h('h3', { text: 'Server log' }), h('div', { class: 'row' }, lines, h('button', { type: 'button', text: 'Refresh', onclick: refresh })), pre);
  await refresh();
}

/**
 * One node's /api/update status as {dot, text, why} (pure; the update panel and its
 * satellite rows use it).
 */
export function updateSummary(st) {
  if (!st || st.error) return { dot: 'off', text: 'unknown', why: st?.error || '' };
  const bad = st.state === 'error' || st.state === 'rolled-back';
  const dotState = bad ? 'bad' : st.available ? 'off' : 'ok';
  const latest = st.latest && st.latest !== st.version ? ` · latest ${st.latest}` : '';
  return { dot: dotState, text: `${st.version}${latest} · ${st.state}`, why: st.reason || '' };
}

/** System, basic (editing a satellite): that satellite's update status and its buttons. */
async function satUpdatePanel(sec) {
  const errors = h('div', { class: 'errors' });
  const run = guarded(errors);
  const nodes = (await apiGet('/api/update/nodes')).nodes || [];
  const n = nodes.find((x) => x.node === page.node) || { node: page.node, error: 'not listed' };
  const s = updateSummary(n);
  const path = (op) => `/api/update/nodes/${encodeURIComponent(n.node)}/${op}`;
  sec.append(
    h('h3', { text: 'Updates' }),
    h('p', { class: 'update-status' }, dot(s.dot, n.state || 'unknown'), ` ${n.node}: deckwall ${s.text}`),
    s.why ? h('p', { class: 'hint update-reason', text: s.why }) : null,
    h('div', { class: 'row' },
      h('button', { type: 'button', class: 'update-check', text: 'Check now', onclick: () => run(async () => { await apiSend('POST', path('check'), {}); load(sec); }) }),
      h('button', {
        type: 'button', class: 'update-apply', text: 'Update now', disabled: !(n.available && n.can_apply),
        onclick: () => confirm(`Install ${n.latest} on ${n.node} and restart it?`) && run(async () => {
          await apiSend('POST', path('apply'), {});
          flash(`${n.node}: installing ${n.latest}, then restarting`);
          setTimeout(() => load(sec), 4000);
        }),
      })),
    errors);
}

/** System, basic: version, latest release, Check now / Update now, satellites. */
async function updatePanel(sec) {
  if (page.node) return satUpdatePanel(sec);
  const st = await apiGet('/api/update');
  const errors = h('div', { class: 'errors' });
  const run = guarded(errors);
  const sum = updateSummary(st);
  const apply = (path, label) => confirm(`Install ${label} and restart?`) && run(async () => {
    await apiSend('POST', path, {});
    flash(`${label}: installing, then restarting`);
    setTimeout(() => load(sec), 4000);
  });
  sec.append(
    h('h3', { text: 'Updates' }),
    h('p', { class: 'update-status' }, dot(sum.dot, st.state), ` deckwall ${sum.text}`),
    sum.why ? h('p', { class: 'hint update-reason', text: sum.why }) : null,
    st.blocked && !sum.why.includes(st.blocked) ? h('p', { class: 'hint update-blocked', text: `Can't update itself: ${st.blocked}` }) : null,
    h('p', { class: 'hint', text: st.last_check ? `checked ${when(st.last_check)} · ${st.repo}` : `not checked yet · ${st.repo}` }),
    h('div', { class: 'row' },
      h('button', { type: 'button', class: 'update-check', text: 'Check now', onclick: () => run(async () => { await apiSend('POST', '/api/update/check', {}); load(sec); }) }),
      h('button', { type: 'button', class: 'update-apply', text: 'Update now', disabled: !(st.available && st.can_apply) || st.state === 'trial', onclick: () => apply('/api/update/apply', st.latest) })),
    errors);
  let nodes = [];
  try {
    nodes = (await apiGet('/api/update/nodes')).nodes || [];
  } catch { /* a satellite, or no satellites reachable */ }
  if (!nodes.length) return;
  const nodePath = (n, op) => `/api/update/nodes/${encodeURIComponent(n.node)}/${op}`;
  sec.append(h('h4', { text: 'Satellites' }), table(['', 'node', 'version', 'why', ''], nodes.map((n) => {
    const s = updateSummary(n);
    return [dot(s.dot, n.state || 'unknown'), n.node, s.text, s.why, h('span', {},
      h('button', { type: 'button', text: 'check', onclick: () => run(async () => { await apiSend('POST', nodePath(n, 'check'), {}); load(sec); }) }),
      h('button', { type: 'button', text: 'update', disabled: !(n.available && n.can_apply), onclick: () => apply(nodePath(n, 'apply'), `${n.node} ${n.latest}`) }))];
  })));
}

// ---------------------------------------------------------------- page model (pure)

/**
 * Panels per settings group. `basic` panels are common tasks and show with the basic
 * settings; `advanced` ones sit in the group's Advanced fold (loaded when it opens).
 */
export const PANELS = {
  Appearance: { basic: [], advanced: ['themes'] },
  Dashboards: { basic: [], advanced: ['dashboards'] },
  Cards: { basic: [], advanced: ['cards', 'menus'] },
  'Data sources': { basic: ['sourceList'], advanced: ['sources'] },
  Todo: { basic: [], advanced: [] },
  Nodes: { basic: ['paired'], advanced: ['discovery'] },
  Security: { basic: ['pin'], advanced: ['tokens', 'secrets'] },
  System: { basic: ['health', 'backups', 'update'], advanced: ['settings', 'webhooks', 'logs', 'plugins'] },
};
const ALIASES = { auth: 'pin', nodes: 'paired' }; // v0 section names

/**
 * Panels when the page edits a satellite (#node=<name>/...): only what a satellite uses.
 * Its settings are the registry entries whose `roles` include "satellite". Cards,
 * dashboards, menus, themes, gestures, photos, pairing, the PIN and tokens belong to
 * the home node, so their groups and panels are not shown. Webhooks are shown: a
 * satellite runs its own on its own bus (its actions' action.done and action.failed).
 */
export const SATELLITE_PANELS = {
  'Data sources': { basic: ['sourceList'], advanced: ['sources'] },
  Todo: { basic: [], advanced: [] }, // per-node providers (todo.providers)
  Nodes: { basic: [], advanced: [] },
  Security: { basic: [], advanced: ['secrets'] },
  System: { basic: ['health', 'backups', 'update'], advanced: ['settings', 'webhooks', 'plugins'] },
};

/** The groups a satellite's settings page shows: those with its panels or its settings. */
export function satelliteGroups(groups, entries) {
  return groups.filter((g) => SATELLITE_PANELS[g]
    && (SATELLITE_PANELS[g].basic.length + SATELLITE_PANELS[g].advanced.length > 0
      || entries.some((e) => e.group === g)));
}

// A paired node's name (app/config.py check_id): never "..", "." or a path.
const NODE_NAME = /^[a-z0-9][a-z0-9_-]{0,63}$/;

// API paths a satellite's page may use, and their home-node proxy (app/node_config.py).
const NODE_PATHS = [/^\/api\/config(\/|$)/, /^\/api\/secrets(\/|$)/, /^\/api\/sources\/[^/]+\/test$/, /^\/api\/(plugins|schemas|registry|health)$/];

/**
 * The path for API `path` on `node`: itself for this node (null), else the home's proxy
 * /api/nodes/<node>/... Anything else throws, so a satellite's page can never write
 * this node's config by mistake.
 */
export function nodePath(node, path) {
  if (!node) return path;
  if (!NODE_NAME.test(String(node))) throw new Error(`${node} is not a node name`);
  if (!NODE_PATHS.some((re) => re.test(path))) throw new Error(`${path} can't be edited on a satellite`);
  return `/api/nodes/${encodeURIComponent(node)}${path.slice(4)}`;
}

/** '#node=libre/sources/x' -> {node: 'libre', rest: 'sources/x'}; '#cards' -> {node: null, rest: 'cards'}. */
export function nodeRoute(hash) {
  const raw = String(hash || '').replace(/^#/, '');
  const m = /^node=([^/]*)(?:\/(.*))?$/.exec(raw);
  if (!m) return { node: null, rest: raw };
  let node = null;
  try {
    node = decodeURIComponent(m[1]) || null;
  } catch { /* a bad escape: this node */ }
  return { node, rest: m[2] || '' };
}

/** The hash for `rest` ('sources/x', a group slug or '') on `node` (null = this node). */
export const nodeHash = (node, rest = '') => (node ? `#node=${encodeURIComponent(node)}${rest ? `/${rest}` : ''}` : `#${rest}`);

const PANEL_FNS = {
  settings: settingsPanel,
  ...Object.fromEntries(KINDS.map((k) => [k, kindPanel(k)])),
  sourceList: sourceListPanel,
  secrets: secretsPanel,
  pin: pinPanel,
  tokens: tokensPanel,
  paired: pairedPanel,
  discovery: discoveryPanel,
  health: healthPanel,
  backups: backupsPanel,
  plugins: pluginsPanel,
  logs: logsPanel,
  update: updatePanel,
};

// Panels to reload after a change to a config kind (plus 'backups', always).
const SHOWS = { sources: ['sources', 'sourceList'], cards: ['cards'], menus: ['menus'], dashboards: ['dashboards'], themes: ['themes'], webhooks: ['webhooks'], settings: ['settings'] };

/** 'Data sources' -> 'data-sources' (the section's hash). */
export const slug = (group) => group.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');

/** 'albums.screenMax', 1600 -> {albums: {screenMax: 1600}}. */
export function expandKey(key, value) {
  return key.split('.').reduceRight((v, k) => ({ [k]: v }), value);
}

/** The value at a dotted key, or undefined. */
export function getPath(obj, key) {
  let o = obj;
  for (const k of key.split('.')) {
    if (!isObj(o) || !(k in o)) return undefined;
    o = o[k];
  }
  return o;
}

/**
 * A PATCH body that turns `old` into `nw`. PATCH deep-merges objects, so keys missing
 * from `nw` are sent as null (null deletes). Anything that isn't object-over-object
 * replaces wholesale.
 */
export function objectPatch(old, nw) {
  if (!isObj(old) || !isObj(nw)) return nw;
  const out = {};
  for (const k of Object.keys(old)) if (!(k in nw)) out[k] = null;
  for (const [k, v] of Object.entries(nw)) out[k] = objectPatch(old[k], v);
  return out;
}

/** PATCH body for setting `entry` to `value`; the default (or null) deletes the key. */
export function settingPatch(entry, value, raw) {
  if (value === null || value === undefined || JSON.stringify(value) === JSON.stringify(entry.default)) {
    return expandKey(entry.name, null);
  }
  return expandKey(entry.name, objectPatch(getPath(raw, entry.name), value));
}

/** `partial` deep-merged into `base` as the server's PATCH does (app/config.py patch_obj). */
export function applyPatch(base, partial) {
  const out = isObj(base) ? JSON.parse(JSON.stringify(base)) : {};
  for (const [k, v] of Object.entries(partial)) {
    if (v === null) delete out[k];
    else if (isObj(v)) out[k] = applyPatch(isObj(out[k]) ? out[k] : {}, v);
    else out[k] = JSON.parse(JSON.stringify(v));
  }
  return out;
}

/**
 * How to save `entry` = `value`: {method: 'PATCH', body} normally; but when the merge
 * would not give exactly `value` (a renamed key would move to the end of its object),
 * {method: 'PUT', body: the whole settings} with the value in place, in order.
 */
export function settingWrite(entry, value, raw) {
  const patch = settingPatch(entry, value, raw);
  const resets = value === null || value === undefined || JSON.stringify(value) === JSON.stringify(entry.default);
  if (resets || JSON.stringify(getPath(applyPatch(raw, patch), entry.name)) === JSON.stringify(value)) {
    return { method: 'PATCH', body: patch };
  }
  const body = isObj(raw) ? JSON.parse(JSON.stringify(raw)) : {};
  const keys = entry.name.split('.');
  let o = body;
  for (const k of keys.slice(0, -1)) {
    if (!isObj(o[k])) o[k] = {};
    o = o[k];
  }
  o[keys[keys.length - 1]] = JSON.parse(JSON.stringify(value));
  return { method: 'PUT', body };
}

/**
 * location.hash -> {group, panel, id}. '#data-sources'; '#cards/weather' (a kind panel
 * with that object picked); a panel or v0 section name ('#auth', '#logs') shows its
 * panel. Anything else -> the first group.
 */
export function route(hash, groups, panels = PANELS) {
  const [head0, ...rest] = String(hash || '').replace(/^#/, '').split('/');
  const id = rest.length ? decodeURIComponent(rest.join('/')) : null;
  const head = ALIASES[head0] || head0;
  const home = Object.keys(panels).find((g) => groups.includes(g)
    && (panels[g].basic.includes(head) || panels[g].advanced.includes(head)));
  if (id !== null && home) return { group: home, panel: head, id };
  const g = groups.find((x) => slug(x) === head0);
  if (g) return { group: g, panel: null, id: null };
  if (home) return { group: home, panel: head, id: null };
  return { group: groups[0], panel: null, id: null };
}

const NOUNS = { sources: 'source', cards: 'card', dashboards: 'dashboard', themes: 'theme', webhooks: 'webhook', menus: 'menu' };
const VERBS = { put: 'saving', delete: 'deleting', create: 'creating' };

/** A backup entry (or undo result) in words: 'saving card "weather"', 'a settings change'. */
export function describeBackup(b) {
  if (!b) return 'nothing';
  if (b.kind === 'settings') return 'a settings change';
  return `${VERBS[b.op] || b.op} ${NOUNS[b.kind] || b.kind} "${b.id}"`;
}

// ---------------------------------------------------------------- sections

const page = {
  groups: [], raw: {}, effective: {}, open: new Set(), themesMount: null, data: null, schemas: {}, nodeName: null,
  // Editing a satellite (#node=<name>/...): its name, else null; `sat` is what was learnt
  // about it ({version, known: Set of its setting names | null, note}); `config` is the
  // config being edited (this node's or the satellite's).
  node: null, sat: null, config: null, homeSchemas: {},
};

/** The page's state, for tests only (which node is edited, its raw settings). */
export const _page = page;

/** API `path` for the node being edited (see nodePath). */
const at = (path) => nodePath(page.node, path);

/**
 * Settings + client context for the current render, fetched once and shared by the
 * section and its panels. Reset (page.data = null) whenever something changed.
 */
function data() {
  if (!page.data) {
    // A satellite's settings and config come through the home's proxy; the store keeps
    // this node's (the pickers' paired nodes, the same-id notes, "why?").
    page.data = Promise.all([apiGet(at('/api/config/settings')), loadContext(), page.node ? apiGet(at('/api/config')) : null])
      .then(([s, config, satConfig]) => ({ s, config: satConfig || config }), (err) => { page.data = null; throw err; });
  }
  return page.data;
}

// Saves and undos run one at a time, in order, so each PATCH is computed from the
// previous response and an Undo can't overtake the save it belongs to.
let queue = Promise.resolve();
function enqueue(fn) {
  const p = queue.then(fn);
  queue = p.catch(() => {});
  return p;
}

const visibleSection = () => document.querySelector('#sections > section:not([hidden])');

/** Choices for a rule entry's select: the ids of config[kind] ('themes' | 'dashboards'). */
function choiceList(objs) {
  return Object.keys(objs || {}).sort().map((id) => ({ value: id, label: objs[id]?.label || objs[id]?.title || id }));
}

/** Show (or clear) a save problem in the field's own error line. */
function fieldProblem(field, err) {
  const box = field.errorLine || field.querySelector('.field-error');
  const msg = !err ? '' : Array.isArray(err.details) && err.details.length ? err.details.map(String).join('; ') : err.message || String(err);
  box.textContent = msg;
  box.hidden = !msg;
  field.classList.toggle('invalid', !!msg);
}

const whyFor = (entry, specs) => specs.filter((r) => r.path === entry.name || r.path.startsWith(`${entry.name}.`));

/** Re-show every setting field in `sec` from fresh settings; leaves a focused field alone. */
async function refreshFields(sec) {
  const s = await apiGet(at('/api/config/settings'));
  page.raw = s.raw;
  page.effective = s.effective;
  if (!page.node) applyPageTheme(s.effective); // a satellite's settings never theme this page
  if (!sec) return;
  const specs = ruleSpecs(s.effective);
  for (const field of sec.querySelectorAll('.field[data-name]')) {
    const entry = registry.get(field.dataset.name);
    if (!entry || entry.kind !== 'settings') continue;
    if (!field.contains(document.activeElement)) field.setValue?.(getPath(s.effective, entry.name));
    field.why?.replaceChildren(...whyFor(entry, specs).map(ruleView));
  }
}

/** After a change to config `kind`: refresh what shows it in the visible section. */
async function afterChange(kind) {
  page.data = null;
  const sec = visibleSection();
  if (kind === 'settings') await refreshFields(sec).catch(() => {});
  const names = [...(SHOWS[kind] || []), 'backups'];
  for (const box of sec?.querySelectorAll('.panel[data-loaded]') || []) {
    if (names.includes(box.dataset.panel)) load(box);
  }
}

/**
 * Undo a change on `node` (null = this node; `mine.node` when given). With `mine`
 * ({seq, what, node}), only when the newest backup there is still that change;
 * otherwise say so and leave the newer change alone. Without it, the newest.
 * The node is fixed when the action starts: switching nodes meanwhile never redirects it.
 */
export function undoChange(mine = null, node = mine ? mine.node : page.node) {
  const on = (path) => nodePath(node, path);
  return enqueue(async () => {
    try {
      if (mine) {
        const [top] = await apiGet(on('/api/config/backups'));
        if (!top || top.seq !== mine.seq) {
          flash(`Not undone: ${describeBackup(top)} came after the ${mine.what}. Undo that first (System → Recent changes).`, true);
          return;
        }
      }
      const r = await apiSend('POST', on('/api/config/undo'));
      flash(mine ? `Undid the ${mine.what}` : `Undid ${describeBackup(r)}`);
      if (node === page.node) await afterChange(r.kind);
    } catch (err) {
      flash(err.status === 409 ? 'Nothing to undo' : err.message, true);
    }
  });
}

/**
 * Save setting `entry` = `value` on the node being edited when the save starts (queued
 * behind earlier saves; a node switch meanwhile never redirects it).
 */
export function saveSetting(entry, value, field) {
  const node = page.node;
  const on = (path) => nodePath(node, path);
  return enqueue(async () => {
    try {
      const here = () => node === page.node; // still showing that node
      let raw = here() ? page.raw : (await apiGet(on('/api/config/settings'))).raw;
      let w = settingWrite(entry, value, raw);
      if (w.method === 'PUT') {
        // A whole-settings write: start from the settings as stored now, not as loaded.
        raw = (await apiGet(on('/api/config/settings'))).raw;
        w = settingWrite(entry, value, raw);
      }
      const r = await apiSend(w.method, on('/api/config/settings'), w.body);
      if (here()) page.raw = r.obj;
      fieldProblem(field, null);
      const [top] = await apiGet(on('/api/config/backups')); // this save's backup, for Undo
      const mine = { seq: top?.seq, what: `${entry.label} change`, node };
      const warn = r.warnings?.length ? ` (warnings: ${r.warnings.join('; ')})` : '';
      flash(`${entry.label} saved${warn}`, !!warn, { label: 'Undo', run: () => undoChange(mine) });
      if (!here()) return true; // saved there; this page now shows another node
      page.data = null;
      if (field.why || entry.name === 'theme') await refreshFields(null);
      if (field.why) field.why.replaceChildren(...whyFor(entry, ruleSpecs(page.effective)).map(ruleView));
      for (const box of visibleSection()?.querySelectorAll('.panel[data-loaded]') || []) {
        if (['settings', 'backups'].includes(box.dataset.panel)) load(box);
      }
      return true;
    } catch (err) {
      fieldProblem(field, err);
      flash(`${entry.label}: not saved`, true);
      return false;
    }
  });
}

/**
 * A rule-type setting with a registry `schema`: the shared editor (schemaField) with
 * Save and Revert. Structured edits (add a row, then fill it) save together, never
 * half-built. setValue() (refreshFields) leaves unsaved edits alone.
 */
function schemaSetting(entry) {
  const config = (page.node ? page.config : store.get('config')) || {};
  // UI-side templates (a toast, an open URL) render with the `when` context.
  const context = { ...formContext(config, null, null), templateSample: () => store.context() };
  const value = getPath(page.effective, entry.name);
  let saved = JSON.stringify(value ?? null);
  const field = h('div', {
    class: `field field-rule field-schema field-schema-${entry.schema.type}`, 'data-name': entry.name, 'data-level': entry.level,
  });
  field.errorLine = h('div', { class: 'field-error setting-error', role: 'alert', hidden: true });
  let sf = null;
  const dirty = () => JSON.stringify(sf.value() ?? null) !== saved || sf.invalid().length > 0;
  const saveBtn = h('button', { type: 'button', class: 'save setting-save', text: 'Save', disabled: true, 'aria-label': `Save ${entry.label}` });
  const revertBtn = h('button', { type: 'button', class: 'setting-revert', text: 'Revert', disabled: true, 'aria-label': `Revert ${entry.label}` });
  const sync = () => {
    const d = dirty();
    saveBtn.disabled = !d;
    revertBtn.disabled = !d;
    field.classList.toggle('dirty', d);
  };
  sf = schemaField({ ...entry.schema, label: entry.label, help: entry.help }, value, { context, onChange: sync });
  trackDirty(field, dirty);
  saveBtn.addEventListener('click', async () => {
    const bad = sf.invalid();
    if (bad.length) {
      fieldProblem(field, new Error(`Fix ${bad.map((b) => b.label).join(', ')} first: ${bad.map((b) => b.problem).join('; ')}`));
      return;
    }
    const v = sf.value();
    if (await saveSetting(entry, v === undefined ? null : v, field)) {
      saved = JSON.stringify(v ?? null);
      sync();
    }
  });
  revertBtn.addEventListener('click', () => {
    sf.setValue(JSON.parse(saved) ?? undefined);
    fieldProblem(field, null);
    sync();
  });
  field.setValue = (v) => {
    if (dirty()) return; // unsaved edits win over a refresh
    saved = JSON.stringify(v ?? null);
    sf.setValue(v);
    sync();
  };
  field.append(h('div', { class: 'field-input' }, sf.el, h('div', { class: 'row setting-tools' }, saveBtn, revertBtn)), field.errorLine);
  return field;
}

/** One registry setting: the shared control (or editor), plus "why?" for its rule specs. */
function settingField(entry, specs) {
  const opts = entry.choices ? { choices: choiceList(store.get('config')?.[entry.choices]) } : {};
  const field = entry.schema ? schemaSetting(entry) : registry.control(entry, getPath(page.effective, entry.name), (v, { final }) => {
    if (final) saveSetting(entry, v, field);
  }, opts);
  const mine = whyFor(entry, specs);
  if (mine.length) {
    field.why = h('div', { class: 'field-why' }, mine.map(ruleView));
    field.append(field.why);
  }
  return field;
}

let themed = [];
/**
 * Give this page the settings theme's variables (the settings `theme` rule resolved in
 * this browser's context; dashboard themes don't apply here), so the m3.css surfaces
 * follow the theme editor. Only `--*` vars; a theme's `css` is for the dashboard.
 */
function applyPageTheme(settings) {
  const id = resolve_value(settings.theme, store.context(), 'midnight');
  const vars = store.get('config')?.themes?.[id]?.vars || {};
  const root = document.documentElement;
  for (const k of themed) if (!(k in vars)) root.style.removeProperty(k);
  themed = Object.keys(vars).filter((k) => k.startsWith('--'));
  for (const k of themed) root.style.setProperty(k, String(vars[k]));
  root.dataset.theme = id ?? '';
}

/**
 * The settings a group shows at `level`: all of them on this node; on a satellite, the
 * ones whose registry `roles` include "satellite" and that its version knows (its own
 * /api/registry; a key it lacks would do nothing there).
 */
function settingEntries(group, level) {
  if (!page.node) return registry.entries('settings', { group, level });
  return registry.entries('settings', { group, level, role: 'satellite' })
    .filter((e) => !page.sat?.known || page.sat.known.has(e.name));
}

/** Content a group shows above its settings; `counts` says whether it is a task. */
function basicExtras(group) {
  if (group === 'Appearance') return { nodes: [page.themesMount], counts: true };
  if (group === 'Photos') return { nodes: [h('p', { class: 'row' }, h('a', { class: 'button btn-tonal ripple', href: '/albums', text: 'Manage albums' }))], counts: false };
  return { nodes: [], counts: false };
}

/**
 * (Re)render one panel from fresh API data. The panel function fills a new
 * div.panel-body, swapped in when done (so a slower older load never wins); panel code
 * may call load() with that body.
 */
async function load(box) {
  if (box.classList.contains('panel-body')) box = box.parentElement;
  if (!box) return;
  box.dataset.loaded = '1';
  const seq = (box.seq = (box.seq || 0) + 1);
  const fresh = h('div', { class: 'panel-body' });
  try {
    await PANEL_FNS[box.dataset.panel](fresh);
  } catch (err) {
    const errors = h('div', { class: 'errors' });
    showErrors(errors, err);
    fresh.replaceChildren(errors);
  }
  if (seq !== box.seq) return; // a newer load of this panel won
  box.replaceChildren(fresh);
  box.pick = fresh.pick;
  if (box.pendingPick) {
    box.pick?.(box.pendingPick);
    box.pendingPick = null;
  }
}

async function renderSection(sec, r) {
  const group = sec.dataset.group;
  const seq = (sec.seq = (sec.seq || 0) + 1);
  sec.dataset.state = 'loading'; // 'ready' once rendered (tests and U5 can wait on it)
  page.data = null;
  let d;
  try {
    d = await data();
  } catch (err) {
    const errors = h('div', { class: 'errors' });
    showErrors(errors, err);
    sec.replaceChildren(h('h2', { text: group }), errors);
    sec.dataset.state = 'error';
    return;
  }
  if (seq !== sec.seq) return; // a newer render started meanwhile
  page.raw = d.s.raw;
  page.effective = d.s.effective;
  page.config = d.config;
  if (!page.node) applyPageTheme(d.s.effective);
  const specs = ruleSpecs(d.s.effective);
  const fields = (level) => settingEntries(group, level).map((e) => settingField(e, specs));
  const panel = (name) => h('div', { class: 'panel', 'data-panel': name });
  const panels = page.node ? SATELLITE_PANELS : PANELS;
  const extras = page.node ? { nodes: [], counts: false } : basicExtras(group);
  const basicFields = fields('basic');
  const basicPanels = (panels[group]?.basic || []).map(panel);
  const adv = fields('advanced');
  const advPanels = (panels[group]?.advanced || []).map(panel);
  if (r.panel && r.id !== null) selected[r.panel] = r.id;
  const hasBasic = extras.counts || basicFields.length > 0 || basicPanels.length > 0;
  const routed = !!r.panel && advPanels.some((b) => b.dataset.panel === r.panel);
  const open = !hasBasic || page.open.has(group) || routed;
  const fold = h('details', { class: 'advanced surface-1 elevation-1 shape-m', open },
    h('summary', { class: 'ripple' }, h('span', { text: 'Advanced' })),
    adv.length ? h('div', { class: 'fields' }, adv) : null,
    advPanels);
  let loaded = false;
  const loadAdvanced = () => {
    if (loaded) return;
    loaded = true;
    advPanels.forEach(load);
  };
  fold.addEventListener('toggle', () => {
    if (fold.open) {
      page.open.add(group);
      loadAdvanced();
    } else {
      page.open.delete(group);
    }
  });
  const basic = [...extras.nodes, ...basicFields, ...basicPanels];
  sec.replaceChildren(...[
    h('h2', { class: 'type-title', text: group }),
    basic.length ? h('div', { class: 'fields surface-1 elevation-1 shape-m' }, basic) : null,
    adv.length || advPanels.length ? fold : null,
  ].filter(Boolean));
  sec.dirty = false;
  sec.dataset.state = 'ready';
  basicPanels.forEach(load);
  if (open) loadAdvanced();
  if (r.panel) sec.querySelector(`[data-panel="${r.panel}"]`)?.scrollIntoView?.({ block: 'start' });
}

/**
 * A section with unsaved typing is not re-rendered when shown again: it is revealed
 * as it was, with only the route applied (open the fold, pick #kind/id).
 */
function reveal(sec, r) {
  if (!r.panel) return;
  const box = sec.querySelector(`[data-panel="${r.panel}"]`);
  if (!box) return;
  const fold = box.closest('details');
  if (fold && !fold.open) fold.open = true; // its toggle handler loads the panels
  if (r.id !== null) {
    selected[r.panel] = r.id;
    if (box.pick) box.pick(r.id);
    else box.pendingPick = r.id;
  }
  box.scrollIntoView?.({ block: 'start' });
}

/** Keep the active tab in view in the narrow tab bar, and fade the clipped edges. */
function railScroll(nav, active) {
  if (active && nav.scrollWidth > nav.clientWidth) {
    const a = active.getBoundingClientRect();
    const n = nav.getBoundingClientRect();
    nav.scrollLeft += a.left - n.left - (n.width - a.width) / 2;
  }
  railFades(nav);
}

function railFades(nav) {
  const wrap = nav.parentElement;
  wrap.classList.toggle('fade-l', nav.scrollLeft > 1);
  wrap.classList.toggle('fade-r', nav.scrollLeft + nav.clientWidth < nav.scrollWidth - 1);
}

/** The groups shown for the node being edited. */
const shownGroups = () => (page.node
  ? satelliteGroups(page.groups, registry.entries('settings', { role: 'satellite' }))
  : page.groups);

let showSeq = 0;
let shownHash = null; // the hash last shown (put back when a node switch is cancelled)
async function show() {
  const seq = ++showSeq;
  const { node, rest } = nodeRoute(location.hash);
  if (node !== page.node || (node && !page.sat)) {
    if (node !== page.node && unsaved() && !(await askSwitch(node))) {
      // Keep editing: back to the node being edited, without another hashchange.
      if (seq === showSeq && shownHash !== null) history.replaceState(null, '', shownHash || location.pathname);
      nodeBar();
      return;
    }
    if (!(await enterNode(node)) || seq !== showSeq) return;
  }
  shownHash = location.hash;
  const groups = shownGroups();
  const r = route(`#${rest}`, groups, page.node ? SATELLITE_PANELS : PANELS);
  const nav = document.querySelector('nav.rail');
  let active = null;
  nav.querySelectorAll('a').forEach((a) => {
    a.hidden = !groups.includes(a.dataset.group);
    a.setAttribute('href', nodeHash(page.node, slug(a.dataset.group)));
    const on = a.dataset.group === r.group;
    a.classList.toggle('active', on);
    if (on) {
      a.setAttribute('aria-current', 'page');
      active = a;
    } else {
      a.removeAttribute('aria-current');
    }
  });
  railScroll(nav, active);
  document.querySelectorAll('#sections > section').forEach((s) => {
    const on = s.dataset.group === r.group;
    s.hidden = !on;
    if (!on) return;
    if (s.dirty && s.dataset.state === 'ready') reveal(s, r);
    else renderSection(s, r);
  });
}

/**
 * Re-read config, re-apply the page theme and re-render the visible section (for U5,
 * after it applies or saves a theme). #appearance-themes is moved, never rebuilt, so
 * the picker is untouched. A section with unsaved typing only gets its field values
 * refreshed (focused field left alone). Resolves when done.
 */
export async function refresh() {
  page.data = null;
  const sec = visibleSection();
  if (!sec) return;
  if (sec.dirty && sec.dataset.state === 'ready') {
    await loadContext();
    await refreshFields(sec);
    return;
  }
  const { rest } = nodeRoute(location.hash);
  await renderSection(sec, { ...route(`#${rest}`, shownGroups(), page.node ? SATELLITE_PANELS : PANELS), panel: null, id: null });
}

/**
 * Switch the page to edit `node` (a paired satellite) or this node (null). Learns the
 * satellite's version, its schemas (the forms) and the settings its registry knows;
 * when it serves none (an older version), this node's are used and the banner says so.
 * Every section re-renders afterwards. Resolves false when it went back to this node.
 */
async function enterNode(node) {
  // Saves and undos already queued finish first, on the node they were made on.
  await queue;
  if (node) {
    // Checked before anything changes: a name that isn't paired leaves the page as it was.
    const paired = NODE_NAME.test(node) ? (await apiGet('/api/nodes').catch(() => ({}))).paired || [] : [];
    if (!paired.some((n) => n.name === node)) {
      flash(`${node} is not a paired satellite`, true);
      location.hash = page.node ? nodeHash(page.node) : '';
      return false;
    }
  }
  for (const sec of document.querySelectorAll('#sections > section')) {
    sec.dirty = false;
    sec.replaceChildren();
    delete sec.dataset.state;
  }
  for (const k of Object.keys(selected)) delete selected[k];
  pluginLists.clear();
  page.data = null;
  page.node = node;
  page.sat = null;
  page.schemas = page.homeSchemas;
  if (!node) {
    nodeBar();
    return true;
  }
  const soft = (p) => apiGet(nodePath(node, p)).then((v) => ({ v }), (err) => ({ err }));
  const [sch, reg, hl] = await Promise.all([soft('/api/schemas'), soft('/api/registry'), soft('/api/health')]);
  if (page.node !== node) return false; // switched again meanwhile
  // Asking it just now updated its online state: the selector shows that.
  const nodes = await apiGet('/api/nodes').catch(() => null);
  if (nodes) store.set('nodes', nodes);
  const info = (nodes?.paired || []).find((n) => n.name === node) || {};
  const notes = [];
  if (sch.v && isObj(sch.v)) page.schemas = sch.v;
  else notes.push(`its forms: ${sch.err?.status === 501 ? 'it runs an older version, so this node\'s are used; fields it doesn\'t know are kept as they are' : `unavailable (${sch.err?.message || 'no schemas'}), so this node's are used`}`);
  const known = isObj(reg.v?.settings) ? new Set(Object.keys(reg.v.settings)) : null;
  if (!known && !hl.err) notes.push('its settings: it lists none (an older version), so every setting a satellite can use is shown, including ones it may not know');
  page.sat = { version: hl.v?.version || null, online: !!info.online && !hl.err, offline: hl.err?.status === 502, known, note: notes.join('; '), error: hl.err?.message || null };
  nodeBar();
  return true;
}

// Editors with unsaved edits, registered by the panels: {el, dirty()}. A switch to
// another node rebuilds every section, so it asks first when any is dirty.
const dirtyChecks = new Set();
function trackDirty(el, dirty) {
  dirtyChecks.add({ el, dirty });
}
function unsaved() {
  for (const c of [...dirtyChecks]) {
    if (!c.el.isConnected) {
      dirtyChecks.delete(c);
      continue;
    }
    try {
      if (c.dirty()) return true;
    } catch { /* a half-built editor: not dirty */ }
  }
  return false;
}

/** Ask in the page (not confirm(), which a WebView may not show) before a node switch drops unsaved edits. */
function askSwitch(node) {
  const bar = document.querySelector('.node-ask');
  if (!bar) return Promise.resolve(true);
  return new Promise((resolve) => {
    const done = (ok) => () => { bar.hidden = true; bar.replaceChildren(); resolve(ok); };
    const keep = h('button', { type: 'button', class: 'ask-keep', text: 'Keep editing', onclick: done(false) });
    bar.replaceChildren(
      h('span', { text: `Discard your unsaved changes on ${page.node || 'this node'} and edit ${node || 'this node'}?` }),
      h('button', { type: 'button', class: 'save ask-discard', text: 'Discard', onclick: done(true) }),
      keep);
    bar.hidden = false;
    keep.focus();
  });
}

/** The "Editing: this node / <satellite>" selector and, for a satellite, its banner. */
function nodeBar() {
  const bar = document.querySelector('.node-bar');
  if (!bar) return;
  const paired = store.get('nodes')?.paired || [];
  const sel = bar.querySelector('select');
  const here = page.nodeName ? `this node (${page.nodeName})` : 'this node';
  sel.replaceChildren(h('option', { value: '', text: here }),
    ...paired.map((n) => h('option', { value: n.name, text: n.online ? n.name : `${n.name} (offline)` })));
  if (page.node && !paired.some((n) => n.name === page.node)) sel.append(h('option', { value: page.node, text: page.node }));
  sel.value = page.node || '';
  bar.hidden = !paired.length && !page.node;
  const banner = document.querySelector('.node-banner');
  banner.hidden = !page.node;
  document.body.classList.toggle('editing-satellite', !!page.node);
  if (!page.node) return banner.replaceChildren();
  const st = page.sat || {};
  const state = st.offline ? `offline: ${st.error}` : st.error ? st.error : `deckwall ${st.version || '?'}`;
  banner.replaceChildren(...[
    h('div', { class: 'node-banner-head' },
      h('strong', { text: `Editing satellite ${page.node}` }),
      h('span', { class: 'node-banner-state', text: state }),
      h('a', { class: 'node-home', href: '#', text: `Back to ${here}` })),
    h('p', { class: 'hint', text: `Changes are saved on ${page.node} itself. Only what a satellite uses is here: its data sources, secrets, webhooks, settings, updates and backups. Cards, dashboards, menus, themes, gestures, photos and pairing belong to the home node.` }),
    st.note ? h('p', { class: 'hint node-note', text: `Version: ${st.note}.` }) : null].filter(Boolean)); // append would print a null
}

// ---------------------------------------------------------------- boot

async function boot() {
  await registry.load();
  // Config schemas (spec/schemas): kinds with one get a form. Without them, JSON only.
  page.schemas = await apiGet('/api/schemas').catch(() => ({}));
  page.homeSchemas = page.schemas;
  page.nodeName = (await getJSON('/api/health').catch(() => ({}))).node || null; // "this node" for `node`
  await loadContext().catch(() => {}); // the paired nodes, for the selector
  const main = document.querySelector('main');
  const pick = h('select', {
    class: 'node-select', 'aria-label': 'Node to edit',
    onchange: (e) => { location.hash = nodeHash(e.target.value || null, nodeRoute(location.hash).rest.split('/')[0]); },
  });
  main.prepend(
    h('div', { class: 'node-bar', hidden: true }, h('label', {}, h('span', { text: 'Editing: ' }), pick),
      h('div', { class: 'ask-bar node-ask', role: 'alertdialog', hidden: true })),
    h('div', { class: 'node-banner surface-2 shape-m', role: 'status', hidden: true }));
  nodeBar();
  page.groups = registry.groups('settings');
  // Created once and moved, never rebuilt, so U5's picker survives re-renders.
  page.themesMount = h('div', { id: 'appearance-themes', class: 'themes-mount' },
    h('p', { class: 'hint', text: 'The theme in use is under Advanced → Theme.' }));
  const nav = document.querySelector('nav.rail');
  const box = document.querySelector('#sections');
  for (const g of page.groups) {
    nav.append(h('a', { href: `#${slug(g)}`, class: 'ripple shape-l', 'data-group': g, text: g }));
    const sec = h('section', { 'data-section': slug(g), 'data-group': g, hidden: true });
    // Typing marks the section dirty until its next render (see reveal()).
    // The theme editor (#appearance-themes) keeps its own draft; its typing is not ours.
    sec.addEventListener('input', (e) => { if (!e.target?.closest?.('#appearance-themes')) sec.dirty = true; });
    box.append(sec);
  }
  nav.addEventListener('scroll', () => railFades(nav), { passive: true });
  window.addEventListener('resize', () => railFades(nav));
  window.addEventListener('hashchange', show);
  show();
}

if (document.body?.dataset.page === 'settings') {
  ensureLogin(boot).catch((err) => flash(`cannot reach the server: ${err.message}`, true));
}

// Settings page (plan §2 "Settings UI v0"). A pure client of the HTTP API (api.js):
// per-kind JSON editors with inline 422 details, a source Test panel, a "why?" view for
// settings rule specs (rules.explain against the client context from store.js), secrets
// (write-only), PIN and tokens, nodes, backups and undo, plugins and a log viewer.
// Also exports the small DOM/login helpers albums.js shares.
import { getJSON, send } from './api.js';
import { explain, matching, resolve_value } from './rules.js';
import { store } from './store.js';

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
    else if (k.startsWith('data-') || k === 'for' || k === 'href' || k === 'download') el.setAttribute(k, v);
    else el[k] = v;
  }
  for (const kid of kids.flat(Infinity)) {
    if (kid === null || kid === undefined || kid === false) continue;
    el.append(kid instanceof Node ? kid : String(kid));
  }
  return el;
}

let flashTimer = null;
/** A transient status line at the bottom of the page. */
export function flash(msg, bad = false) {
  const el = document.querySelector('.flash');
  if (!el) return;
  el.textContent = msg;
  el.classList.toggle('bad', bad);
  el.hidden = false;
  clearTimeout(flashTimer);
  flashTimer = setTimeout(() => { el.hidden = true; }, 4000);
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

const when = (t) => (t ? new Date(t * 1000).toLocaleString() : '');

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

// ---------------------------------------------------------------- sections

const KINDS = ['sources', 'cards', 'dashboards', 'themes', 'webhooks'];

async function settingsSection(sec) {
  const [s] = await Promise.all([apiGet('/api/config/settings'), loadContext()]);
  const ta = textarea(s.raw);
  const errors = h('div', { class: 'errors' });
  let base = JSON.stringify(s.raw); // what the editor was loaded from
  // PUT replaces the stored settings wholesale. After a 401 + login, re-read them first
  // and retry only if they are unchanged, so a stale editor never clobbers newer settings.
  const put = async (obj) => {
    try {
      return await send('PUT', '/api/config/settings', obj);
    } catch (err) {
      if (err?.status !== 401) throw err;
      await login();
      const fresh = await getJSON('/api/config/settings');
      if (JSON.stringify(fresh.raw) !== base) {
        base = JSON.stringify(fresh.raw);
        throw new Error('the stored settings changed since this page loaded; reload the section, re-apply your edit and save again');
      }
      return send('PUT', '/api/config/settings', obj);
    }
  };
  const save = async () => {
    const obj = parseJSON(ta, errors);
    if (obj === undefined) return;
    try {
      const r = await put(obj);
      showErrors(errors, null);
      flash(r.warnings?.length ? `saved (warnings: ${r.warnings.join('; ')})` : 'settings saved');
      load(sec);
    } catch (err) {
      showErrors(errors, err);
    }
  };
  const problems = s.problems?.length
    ? h('div', { class: 'problems' }, h('h3', { text: 'Config files that failed to load' }),
      h('ul', {}, s.problems.map((p) => h('li', { text: `${p.file}: ${p.error}` }))))
    : null;
  const ctxView = h('details', {}, h('summary', { text: 'client context' }), h('pre', { text: pretty(store.context()) }));
  sec.append(
    h('div', { class: 'cols' },
      h('div', { class: 'col' },
        h('h2', { text: 'Stored settings' }),
        h('p', { class: 'hint', text: 'Only what differs from the defaults. Save replaces the stored settings.' }),
        ta, h('div', { class: 'row' }, h('button', { class: 'save', type: 'button', text: 'Save', onclick: save })), errors, problems),
      h('div', { class: 'col' },
        h('h2', { text: 'Rules' }),
        h('p', { class: 'hint', text: '"why?" evaluates each rule against this browser\'s context: value rules mark the winning element, style rules every merged one.' }),
        ruleSpecs(s.effective).map(ruleView), ctxView)));
}

function kindSection(kind) {
  let selected = null;
  return async function render(sec) {
    const config = await loadContext(); // card "why?" needs config, values and screen
    const objs = config[kind] || {};
    const editor = h('div', { class: 'col editor' });
    const pick = (id, obj) => {
      selected = id;
      sec.querySelectorAll('.ids button').forEach((b) => b.classList.toggle('active', b.dataset.id === id));
      editor.replaceChildren(...objEditor(kind, id, obj, sec));
    };
    const newId = h('input', { class: 'new-id', placeholder: 'new id' });
    const ids = Object.keys(objs).sort();
    sec.append(h('div', { class: 'cols kind' },
      h('div', { class: 'col list' },
        h('h2', { text: kind }),
        h('div', { class: 'ids' }, ids.map((id) => h('button', { type: 'button', 'data-id': id, text: id, onclick: () => pick(id, objs[id]) }))),
        h('div', { class: 'row' }, newId, h('button', {
          type: 'button',
          text: 'New',
          onclick: () => { const id = newId.value.trim(); if (id) pick(id, { id }); },
        }))),
      editor));
    if (selected && objs[selected]) pick(selected, objs[selected]);
    else editor.append(h('p', { class: 'hint', text: `Pick one of the ${kind}, or create a new one.` }));
  };
}

function objEditor(kind, id, obj, sec) {
  const ta = textarea(obj);
  const errors = h('div', { class: 'errors' });
  const testOut = h('div', { class: 'test-out' });
  const save = async () => {
    const body = parseJSON(ta, errors);
    if (body === undefined) return;
    try {
      const r = await apiSend('PUT', `/api/config/${kind}/${encodeURIComponent(id)}`, body);
      showErrors(errors, null);
      flash(r.warnings?.length ? `saved with warnings: ${r.warnings.join('; ')}` : `${id} saved`, !!r.warnings?.length);
      load(sec);
    } catch (err) {
      showErrors(errors, err);
    }
  };
  const del = async () => {
    if (!confirm(`Delete ${kind}/${id}?`)) return;
    try {
      await apiSend('DELETE', `/api/config/${kind}/${encodeURIComponent(id)}`);
      flash(`${id} deleted (undo in Backups)`);
      load(sec);
    } catch (err) {
      showErrors(errors, err);
    }
  };
  const test = async () => {
    const body = parseJSON(ta, errors);
    if (body === undefined) return;
    testOut.replaceChildren(h('p', { class: 'hint', text: 'testing…' }));
    try {
      const r = await apiSend('POST', `/api/sources/${encodeURIComponent(id)}/test`, body);
      showErrors(errors, null);
      testOut.replaceChildren(h('div', {},
        h('div', { class: 'test-meta', text: `${r.ms} ms${r.truncated ? ' · raw truncated' : ''}` }),
        r.error ? h('div', { class: 'errors' }, h('ul', {}, h('li', { text: r.error }))) : null,
        h('div', { class: 'split' },
          h('div', {}, h('h3', { text: 'raw' }), h('pre', { class: 'test-raw', text: pretty(r.raw) })),
          h('div', {}, h('h3', { text: 'picked' }), h('pre', { class: 'test-picked', text: pretty(r.picked) })))));
    } catch (err) {
      testOut.replaceChildren();
      showErrors(errors, err);
    }
  };
  return [
    h('h2', { text: `${kind} / ${id}` }),
    ta,
    h('div', { class: 'row' },
      h('button', { class: 'save', type: 'button', text: 'Save', onclick: save }),
      kind === 'sources' ? h('button', { class: 'test', type: 'button', text: 'Test', onclick: test }) : null,
      h('button', { class: 'danger', type: 'button', text: 'Delete', onclick: del })),
    errors,
    testOut,
    kind === 'cards' ? cardRules(id, obj) : null,
  ].filter(Boolean);
}

/** "why?" for a saved card's `style` (merged) and `visible` rules, in that card's context. */
function cardRules(id, card) {
  const context = () => store.cardContext(card);
  return h('div', { class: 'card-rules' },
    h('h3', { text: 'Rules (as saved)' }),
    ruleView({ path: 'style', spec: card.style, context }),
    ruleView({ path: 'visible', spec: card.visible, context }));
}

async function secretsSection(sec) {
  const { names } = await apiGet('/api/secrets');
  const name = h('input', { placeholder: 'name' });
  const value = h('input', { type: 'password', placeholder: 'value', autocomplete: 'new-password' });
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
    h('h2', { text: 'Secrets' }),
    h('p', { class: 'hint', text: 'Write-only: values are never shown. Use them in sources as {{secret:NAME}}.' }),
    names.length
      ? table(['name', ''], names.map((n) => [n, h('button', {
        class: 'danger', type: 'button', text: 'delete',
        onclick: () => confirm(`Delete secret ${n}?`) && act(() => apiSend('DELETE', `/api/secrets/${encodeURIComponent(n)}`), () => `${n} deleted`)(),
      })]))
      : h('p', { class: 'hint', text: 'No secrets yet.' }),
    h('div', { class: 'row' }, name, value, h('button', {
      type: 'button', text: 'Set',
      onclick: act(() => apiSend('PUT', `/api/secrets/${encodeURIComponent(name.value)}`, { value: value.value }), () => `${name.value} set`),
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

async function authSection(sec) {
  const errors = h('div', { class: 'errors' });
  const pin = h('input', { type: 'password', inputMode: 'numeric', placeholder: 'new PIN', autocomplete: 'new-password' });
  const tokenName = h('input', { placeholder: 'token name' });
  const tokenOut = h('div', { class: 'token-out' });
  const run = async (fn) => {
    try {
      showErrors(errors, null);
      return await fn();
    } catch (err) {
      showErrors(errors, err);
      return undefined;
    }
  };
  const h2 = await apiGet('/api/health');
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
    h('h2', { text: 'PIN' }),
    h('p', { class: 'hint', text: h2.auth?.pin ? 'A PIN is set: changes need a login.' : 'No PIN: everything is open on the network.' }),
    h('div', { class: 'row' }, pin,
      h('button', { type: 'button', text: 'Set PIN', onclick: () => run(async () => { await apiSend('POST', '/api/auth/pin', { pin: pin.value }); flash('PIN set'); load(sec); }) }),
      h2.auth?.pin ? h('button', { class: 'danger', type: 'button', text: 'Clear PIN', onclick: () => run(async () => { await apiSend('POST', '/api/auth/pin', { pin: null }); flash('PIN cleared'); load(sec); }) }) : null,
      h2.auth?.pin ? h('button', { type: 'button', text: 'Log out', onclick: () => run(async () => { await apiSend('POST', '/api/logout'); location.reload(); }) }) : null),
    h('h2', { text: 'API tokens' }),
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
    h('h2', { text: 'Server' }),
    h('p', { class: 'hint', text: 'Older builds could point this browser at another server. If the dashboard talks to the wrong server, reset it here (this browser only).' }),
    h('div', { class: 'row' }, h('button', {
      type: 'button', text: 'Reset this browser\'s saved server URL', 'data-action': 'reset-server-url',
      onclick: () => { const r = resetServerUrl(); flash(r.msg, !r.ok); },
    })),
    errors);
}

async function nodesSection(sec) {
  const nodes = await apiGet('/api/nodes');
  const errors = h('div', { class: 'errors' });
  const name = h('input', { placeholder: 'name' });
  const nodeUrl = h('input', { placeholder: 'http://host:8090' });
  const token = h('input', { type: 'password', placeholder: 'node token', autocomplete: 'off' });
  const act = async (fn) => {
    try {
      await fn();
      load(sec);
    } catch (err) {
      showErrors(errors, err);
    }
  };
  sec.append(
    h('h2', { text: 'Paired nodes' }),
    nodes.paired?.length
      ? table(['name', 'url', 'online', 'last seen', ''], nodes.paired.map((n) => [n.name, n.url, n.online ? 'yes' : 'no', when(n.last_seen),
        h('button', { class: 'danger', type: 'button', text: 'unpair', onclick: () => confirm(`Unpair ${n.name}?`) && act(() => apiSend('DELETE', `/api/nodes/${encodeURIComponent(n.name)}`)) })]))
      : h('p', { class: 'hint', text: 'No paired satellites.' }),
    h('h2', { text: 'Discovered on the LAN' }),
    nodes.discovered?.length
      ? table(['name', 'role', 'url', 'last seen', ''], nodes.discovered.map((n) => [n.name, n.role, n.url, when(n.last_seen),
        n.paired ? 'paired' : h('button', { type: 'button', text: 'pair…', onclick: () => { name.value = n.name; nodeUrl.value = n.url; token.focus(); } })]))
      : h('p', { class: 'hint', text: 'Nothing discovered.' }),
    h('h2', { text: 'Pair a satellite' }),
    h('div', { class: 'row' }, name, nodeUrl, token, h('button', {
      type: 'button', text: 'Pair',
      onclick: () => act(() => apiSend('POST', '/api/nodes/pair', { name: name.value, url: nodeUrl.value, token: token.value })),
    })),
    errors);
}

async function backupsSection(sec) {
  const list = await apiGet('/api/config/backups');
  sec.append(
    h('h2', { text: 'Backups' }),
    h('div', { class: 'row' }, h('button', {
      type: 'button', text: 'Undo newest change',
      onclick: async () => {
        try {
          const r = await apiSend('POST', '/api/config/undo');
          flash(`undid ${r.op} of ${r.kind}/${r.id}`);
        } catch (err) {
          flash(err.status === 409 ? 'nothing to undo' : err.message, true);
        }
        load(sec);
      },
    })),
    list.length
      ? table(['#', 'kind', 'id', 'op', 'at'], list.map((b) => [String(b.seq), b.kind, b.id, b.op, when(b.at)]))
      : h('p', { class: 'hint', text: 'No backups yet.' }));
}

async function pluginsSection(sec) {
  const plugins = await apiGet('/api/plugins');
  sec.append(h('h2', { text: 'Plugins' }));
  if (!plugins.length) sec.append(h('p', { class: 'hint', text: 'No plugins loaded.' }));
  for (const p of plugins) {
    const opts = Object.entries(p.options || {});
    sec.append(h('div', { class: 'plugin' },
      h('h3', {}, h('code', { text: p.kind }), p.file ? h('span', { class: 'hint', text: `  ${p.file}` }) : null),
      p.error ? h('div', { class: 'errors' }, h('pre', { text: p.error })) : null,
      opts.length
        ? table(['option', 'type', 'default', 'label'], opts.map(([k, o]) => [k, o?.type ?? '', JSON.stringify(o?.default ?? null), o?.label ?? '']))
        : h('p', { class: 'hint', text: 'no options' }),
      h('p', { class: 'hint', text: `actions: ${(p.actions || []).join(', ') || 'none'}` })));
  }
}

async function logsSection(sec) {
  const lines = h('input', { type: 'number', min: 1, max: 5000, value: 200, class: 'lines' });
  const pre = h('pre', { class: 'log' });
  const refresh = async () => {
    const r = await apiGet(`/api/logs?lines=${encodeURIComponent(lines.value || 200)}`);
    pre.textContent = r.lines.join('\n') || '(empty)';
    pre.scrollTop = pre.scrollHeight;
  };
  sec.append(h('h2', { text: 'Server log' }), h('div', { class: 'row' }, lines, h('button', { type: 'button', text: 'Refresh', onclick: refresh })), pre);
  await refresh();
}

// ---------------------------------------------------------------- boot

const SECTIONS = {
  settings: settingsSection,
  ...Object.fromEntries(KINDS.map((k) => [k, kindSection(k)])),
  secrets: secretsSection,
  auth: authSection,
  nodes: nodesSection,
  backups: backupsSection,
  plugins: pluginsSection,
  logs: logsSection,
};

/** (Re)render one section from fresh API data. */
async function load(sec) {
  const name = sec.dataset.section;
  sec.replaceChildren();
  try {
    await SECTIONS[name](sec);
  } catch (err) {
    sec.replaceChildren();
    const errors = h('div', { class: 'errors' });
    showErrors(errors, err);
    sec.append(errors);
  }
}

function show() {
  const name = SECTIONS[location.hash.slice(1)] ? location.hash.slice(1) : 'settings';
  document.querySelectorAll('nav a').forEach((a) => a.classList.toggle('active', a.getAttribute('href') === `#${name}`));
  document.querySelectorAll('#sections > section').forEach((s) => {
    const on = s.dataset.section === name;
    s.hidden = !on;
    if (on) load(s);
  });
}

function boot() {
  const nav = document.querySelector('nav');
  const box = document.querySelector('#sections');
  for (const name of Object.keys(SECTIONS)) {
    nav.append(h('a', { href: `#${name}`, text: name }));
    box.append(h('section', { 'data-section': name, hidden: true }));
  }
  window.addEventListener('hashchange', show);
  show();
}

if (document.body?.dataset.page === 'settings') {
  ensureLogin(boot).catch((err) => flash(`cannot reach the server: ${err.message}`, true));
}

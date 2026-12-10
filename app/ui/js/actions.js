// Actions: what gestures, menus and chrome do (contract: v0 plan §1.10).
// createActions({store, api, chrome, win}) ->
//   {run(action, ctx, {trusted, fromHistory, throwErrors, failFast, fallback}), open(url, target?, {fallback}), back, reportTap}.
// `run` never throws: failures become toasts (and it returns undefined), unless
// `throwErrors` is set (a menu's `from` fetch shows the error inline instead), or
// `failFast` is: a failure still toasts, but the rest of an action list is skipped and
// `run` rejects (a table `action` column's button undims its row). Otherwise
// it returns what the action returned: a source action resolves to the response's
// `result` (a menu's `from` list); `open` to true when the URL was sent or shown, false
// when not. `fallback: false` keeps a failed send to a node from opening the local
// viewer. `js` actions run only when `trusted` (the rule came from settings), never from
// cards or show payloads. `{input, then}` asks for text (chrome.ask) and runs `then`
// with {{input}}.
import { render_obj, render } from './template.js';
import { neighbourDashboard } from './pager.js';
import { msUntilMidnight } from './chrome.js';
import { itemKey, toggleExpanded } from './views/util.js';
import { effectiveCard } from './focused.js';

const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const has = (o, k) => Object.prototype.hasOwnProperty.call(o, k);
const BAD_SEGMENTS = new Set(['__proto__', 'prototype', 'constructor']);

/**
 * "ui.menu.revealed" and "menu.revealed" both mean store path ui.menu.revealed.
 * Throws on empty or prototype-polluting segments (__proto__, prototype, constructor).
 */
export function uiPath(k) {
  const p = String(k).startsWith('ui.') ? String(k) : `ui.${k}`;
  if (p.split('.').some((seg) => seg === '' || BAD_SEGMENTS.has(seg))) throw new Error(`bad ui key: ${k}`);
  return p;
}

const enc = encodeURIComponent;

// An error already shown as a toast: a failFast caller rethrows it without a second one.
const reported = (e) => {
  const err = e instanceof Error ? e : new Error(String(e));
  err.reported = true;
  return err;
};

export function createActions({ store, api, chrome, edit = null, win = globalThis }) {
  const toast = (t) => chrome.toast(String(t));

  function fail(e, what) {
    const msg = e && e.message ? e.message : String(e);
    console.warn(`${what}: ${msg}`);
    // 401: a PIN is set and this browser has no session; logging in happens in settings.
    toast(e && e.status === 401 ? 'login required — open /settings' : msg);
  }

  // ---- focus ----

  function focus(ctx) {
    const id = ctx.card?.id;
    if (!id) return;
    // card.focus = false: this card doesn't focus (nothing to gain; see docs/config.md).
    if (store.get(`config.cards.${id}`)?.focus === false) return;
    const was = store.get('ui.focus');
    store.set('ui.focus', id);
    const h = win.history;
    if (h) {
      // One history entry per focus session, so Back always means "unfocus".
      if (was != null && h.state && h.state.focus) h.replaceState({ focus: id }, '');
      else h.pushState({ focus: id }, '');
    }
  }

  // ui.focus = null means "no card focused" and wins over screen.focus (a new
  // server screen.focus clears the local key again; T13 store contract).
  // Unfocusing also collapses that card's expanded rows (ui.expanded.<id>, see expand).
  function unfocus(opts) {
    const own = store.get('ui.focus');
    const was = own !== undefined ? own : store.get('screen.focus'); // as store.focusedId()
    if (was != null && store.get(uiPath(`expanded.${was}`)) != null) store.set(uiPath(`expanded.${was}`), null);
    if (own !== null) store.set('ui.focus', null);
    const h = win.history;
    if (!opts.fromHistory && h && h.state && h.state.focus) h.back();
  }

  // ---- dashboards ----

  function dashboardTarget(which) {
    if (which !== 'next' && which !== 'prev') return which;
    // From the dashboard on screen (rules included), not only a manual choice.
    return neighbourDashboard(store.get('config.dashboards'), store.context().dashboard?.id, which);
  }

  async function dashboard(which) {
    const target = dashboardTarget(which);
    if (!target) return;
    if (store.get('ui.focus') != null) unfocus({}); // also pops the focus history entry
    if (target !== 'auto') store.set('screen.dashboard', target); // optimistic; the server confirms
    try {
      await api.send('POST', '/api/screen', { dashboard: target });
    } catch (e) {
      fail(e, 'dashboard');
    }
  }

  // ---- source actions ----

  function optimisticToggle(srcId, args) {
    const path = `values.${srcId}`;
    const entry = store.get(path);
    if (!entry || !Array.isArray(entry.value)) return null;
    const hasId = args.id != null;
    const hasText = args.text != null;
    const i = entry.value.findIndex((it) => isObj(it)
      && (!hasId || String(it.id) === String(args.id))
      && (!hasText || String(it.text).trim() === String(args.text).trim()));
    if (i < 0 || (!hasId && !hasText)) return null;
    const value = entry.value.slice();
    value[i] = { ...value[i], done: !value[i].done };
    store.set(path, { ...entry, value });
    // store.set writes a structurally-shared copy: remember what is actually stored.
    return { path, prev: entry, next: store.get(path) };
  }

  /**
   * A todo source's toggle (its value is {items: [...]}): flip only the tapped row, found
   * by `args.key`, else `args.provider` + `args.id` (ids are unique only within a
   * provider). Cascades come with the refresh after the action.
   */
  function optimisticTodoToggle(srcId, args) {
    const path = `values.${srcId}`;
    const entry = store.get(path);
    const items = isObj(entry) && isObj(entry.value) && Array.isArray(entry.value.items) ? entry.value.items : null;
    if (!items) return null;
    let match;
    if (args.key != null) match = (it) => String(it.key) === String(args.key);
    else if (args.provider != null && args.id != null) {
      match = (it) => String(it.provider) === String(args.provider) && String(it.id) === String(args.id);
    } else return null;
    const i = items.findIndex((it) => isObj(it) && match(it));
    if (i < 0) return null;
    const next = items.slice();
    next[i] = { ...next[i], done: !next[i].done };
    store.set(path, { ...entry, value: { ...entry.value, items: next } });
    return { path, prev: entry, next: store.get(path) };
  }

  /**
   * {action, args?, toast?}: POST the context source's action. `toast` (a template,
   * rendered against ctx) is shown only when the action succeeded.
   */
  async function sourceAction(a, ctx, throwErrors, failFast) {
    const srcId = ctx.source?.id ?? store.get(`config.cards.${ctx.card?.id}`)?.source;
    if (!srcId) {
      const msg = `action ${a.action}: card has no source`;
      if (throwErrors) throw new Error(msg);
      toast(msg);
      if (failFast) throw reported(msg);
      return undefined;
    }
    const args = isObj(a.args) ? render_obj(a.args, ctx) : {};
    const spec = store.get(`config.sources.${srcId}.actions.${a.action}`);
    let undo = null;
    if (isObj(spec) && spec.builtin === 'checklist.toggle') undo = optimisticToggle(srcId, args);
    else if (a.action === 'toggle' && store.get(`config.sources.${srcId}.kind`) === 'todo') undo = optimisticTodoToggle(srcId, args);
    try {
      const res = await api.send('POST', `/api/sources/${enc(srcId)}/actions/${enc(a.action)}`, {
        args,
        item: ctx.item ?? null,
      });
      if (typeof a.toast === 'string' && a.toast !== '') toast(render(a.toast, ctx));
      return isObj(res) ? res.result : undefined;
    } catch (e) {
      // Roll back unless a newer server value already replaced ours.
      if (undo && store.get(undo.path) === undo.next) store.set(undo.path, undo.prev);
      if (throwErrors) throw e;
      fail(e, `action ${a.action}`);
      if (failFast) throw reported(e);
    }
  }

  // ---- misc ----

  /** "local", "home", "" and this node's own name mean this screen; anything else is a paired node. */
  function isLocalTarget(t) {
    if (t == null || t === '' || t === 'local' || t === 'home') return true;
    const own = store.get('config.settings')?.node?.name;
    return own != null && t === own;
  }

  /** POST /api/open on `node` (its desktop browser opens it). Never throws; true when sent. */
  async function sendTo(href, node) {
    try {
      await api.send('POST', '/api/open', { url: href, node });
      toast(`Sent to ${node}`);
      return true;
    } catch (e) {
      const msg = e && e.message ? e.message : String(e);
      console.warn(`open on ${node}: ${msg}`);
      toast(e && e.status === 401 ? 'login required — open /settings' : `open on ${node} failed: ${msg}`);
      return false;
    }
  }

  function showHere(href) {
    if (chrome.openPage) chrome.openPage(href);
    else win.open(href, '_blank', 'noopener');
  }

  /**
   * http(s) only. Same-origin pages (settings, albums) open in this window. Others go
   * where `target` says (the action's `in`, else settings.links.openIn, else "local"):
   * a paired node's browser (POST /api/open), or locally the page overlay
   * (chrome.openPage), since the kiosk browser drops window.open. A failed send toasts
   * and, unless `fallback` is false, shows the page here so the user isn't stuck.
   * A non-string settings.links.openIn means local. Resolves to true when sent/shown.
   */
  async function open(url, target, { fallback = true } = {}) {
    const u = String(url || '');
    let parsed = null;
    try {
      parsed = new URL(u, win.location.href);
    } catch {
      parsed = null;
    }
    if (!parsed || (parsed.protocol !== 'http:' && parsed.protocol !== 'https:')) {
      toast(`open: URL not allowed: ${u.slice(0, 60)}`);
      return false;
    }
    if (parsed.origin === new URL(win.location.href).origin) {
      win.location.href = parsed.href;
      return true;
    }
    const setting = store.get('config.settings')?.links?.openIn;
    const t = target != null ? String(target) : typeof setting === 'string' ? setting : undefined;
    if (!isLocalTarget(t)) {
      if (await sendTo(parsed.href, t)) return true;
      if (!fallback) return false;
      showHere(parsed.href);
      return false;
    }
    showHere(parsed.href);
    return true;
  }

  /**
   * Android Back (popstate). Chrome goes first: the page overlay, then an open drawer
   * or sheet; each owns its own history entry, so the pop just closes it (closePage() /
   * closeMenu() -> true; they also swallow the pops they cause themselves). Otherwise
   * Back unfocuses.
   */
  function back() {
    if (chrome.closePage && chrome.closePage()) return;
    if (chrome.closeMenu && chrome.closeMenu()) return;
    if (edit && edit.active()) return edit.exit();
    unfocus({ fromHistory: true });
  }

  async function theme(id) {
    if (!id) return;
    if (!isObj(store.get(`config.themes.${id}`))) return toast(`unknown theme: ${id}`);
    try {
      await api.send('PATCH', '/api/config/settings', { theme: id });
    } catch (e) {
      fail(e, 'theme');
    }
  }

  async function dismissShow() {
    const id = store.get('screen.show')?.id;
    store.set('screen.show', null);
    try {
      await api.send('DELETE', '/api/show' + (id != null ? `?id=${enc(id)}` : ''));
    } catch (e) {
      fail(e, 'dismiss');
    }
  }

  async function refresh(ctx) {
    const src = ctx.source?.id;
    if (!src) return;
    try {
      await api.send('POST', `/api/sources/${enc(src)}/refresh`);
    } catch (e) {
      fail(e, 'refresh');
    }
  }

  function setUi(map, forSpec) {
    // store.set parses `for` ("5s", or a number) with views/util.js parseDuration.
    for (const [k, v] of Object.entries(map)) store.set(uiPath(k), v, forSpec != null ? { for: forSpec } : {});
  }

  /**
   * Toggle the context row's detail (the card's `items.detail`) in ui.expanded.<card>.
   * The key is the row's data-key when the gesture came from one (ctx.itemKey, set by
   * gestures.js), so it always matches what the view rendered; else the item's id/key,
   * else item.index (string rows). No item, key or card: a no-op.
   */
  function expand(ctx) {
    const id = ctx.card?.id;
    const item = ctx.item;
    if (!id || item === null || item === undefined) return;
    const key = ctx.itemKey != null && ctx.itemKey !== '' ? String(ctx.itemKey) : itemKey(item, item?.index);
    if (!key) return;
    const many = !!effectiveCard(store.get(`config.cards.${id}`), ctx.card.focused)?.items?.expandMany;
    const path = uiPath(`expanded.${id}`);
    store.set(path, toggleExpanded(store.get(path), key, many));
  }

  /** Hide the context card until the next local midnight (unfocusing it first). */
  function hideUntilTomorrow(ctx) {
    const id = ctx.card?.id;
    if (!id) return;
    if (ctx.card.focused) unfocus({});
    setUi({ [`hidden.${id}`]: true }, msUntilMidnight());
  }

  function runJs(code, ctx) {
    const helper = {
      get: (p) => store.get(p),
      set: (p, v, o = {}) => store.set(p, v, o),
      run: (a, c = ctx) => run(a, c, { trusted: true }),
      api,
    };
    // eslint-disable-next-line no-new-func
    return new Function('app', 'ctx', String(code))(helper, ctx);
  }

  /**
   * {"input": LABEL | {label, placeholder?, value?}, "then": ACTION}: ask for a line of
   * text (chrome.ask, a sheet with a real <input>), then run `then` with the context plus
   * `input` (the trimmed text), so its templates use {{input}}. Label, placeholder and
   * value are templates. Cancel or empty text runs nothing.
   */
  async function askThen(action, ctx, opts) {
    const spec = isObj(action.input) ? action.input : { label: action.input };
    const text = await chrome.ask({
      label: render(spec.label ?? '', ctx),
      placeholder: render(spec.placeholder ?? '', ctx),
      value: render(spec.value ?? '', ctx),
    });
    if (typeof text !== 'string' || !text.trim()) return undefined;
    return run(action.then, { ...ctx, input: text.trim() }, opts);
  }

  async function run(action, ctx = store.context(), opts = {}) {
    const trusted = isObj(opts) && has(opts, 'trusted') && opts.trusted === true;
    const throwErrors = isObj(opts) && opts.throwErrors === true;
    const failFast = isObj(opts) && opts.failFast === true;
    try {
      if (Array.isArray(action)) {
        for (const a of action) await run(a, ctx, opts);
        return;
      }
      if (typeof action === 'string') {
        switch (action) {
          case 'focus': return focus(ctx);
          case 'unfocus': return unfocus(isObj(opts) ? opts : {});
          case 'refresh': return await refresh(ctx);
          case 'reload': return win.location.reload();
          case 'dismiss-show': return await dismissShow();
          case 'hide-until-tomorrow': return hideUntilTomorrow(ctx);
          case 'expand': return expand(ctx);
          default: return toast(`unknown action: ${action}`);
        }
      }
      if (!isObj(action)) return;
      if (has(action, 'menu')) return chrome.openMenu(action.menu, ctx);
      if (has(action, 'edit')) {
        // {"edit": "card"}: edit the context card's place on the dashboard (editmode.js).
        // From a long-press whose finger is still down, that pointer is handed over, so
        // dragging on without lifting moves the card. It starts from where the finger is
        // now (cx, cy), not where it landed: it may have drifted during the hold.
        // {"edit": "layout"}: edit mode for the dashboard, no card selected (the drawer).
        if (!edit) return;
        if (action.edit === 'layout') return edit.enter(null);
        if (!ctx.card?.id) return toast('edit: no card here');
        const g = ctx.gesture;
        const held = g && g.type === 'longpress' && g.held === true && g.pointerId != null;
        return edit.enter(ctx.card.id, held ? { pointerId: g.pointerId, x: g.cx ?? g.x, y: g.cy ?? g.y } : undefined);
      }
      if (has(action, 'dashboard')) return await dashboard(String(action.dashboard));
      if (has(action, 'theme')) return await theme(String(action.theme ?? ''));
      if (has(action, 'action')) return await sourceAction(action, ctx, throwErrors, failFast);
      if (has(action, 'open')) {
        const target = has(action, 'in') ? render(action.in, ctx) : undefined;
        return await open(render(action.open, ctx), target, { fallback: !(isObj(opts) && opts.fallback === false) });
      }
      if (has(action, 'set')) return isObj(action.set) && setUi(action.set, action.for);
      if (has(action, 'toggle')) {
        const p = uiPath(action.toggle);
        return store.set(p, !store.get(p));
      }
      if (has(action, 'toast')) return toast(render(action.toast, ctx));
      if (has(action, 'input')) return await askThen(action, ctx, opts);
      if (has(action, 'js')) {
        if (!trusted) return toast('js actions are allowed only in settings');
        return await runJs(action.js, ctx);
      }
      toast(`unknown action: ${JSON.stringify(action).slice(0, 60)}`);
    } catch (e) {
      if (throwErrors) throw e;
      if (!(e && e.reported)) fail(e, 'action');
      if (failFast) throw reported(e);
    }
  }

  /** POST /api/client/event {type: "card.tap"}: the server's only view of taps. */
  async function reportTap(cardId, item) {
    try {
      await api.send('POST', '/api/client/event', {
        type: 'card.tap',
        card: cardId,
        dashboard: store.get('screen.dashboard') ?? null,
        item: item ?? null,
      });
    } catch (e) {
      console.debug('card.tap report failed', e.message);
    }
  }

  return { run, open, back, reportTap };
}

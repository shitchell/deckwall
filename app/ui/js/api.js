// HTTP + SSE client for the UI. Everything goes through `base`, which is same-origin
// by default. localStorage.serverUrl is honoured ONLY when a page opts in with
// configure({allowServerUrl: true}); only the dashboard (index.html / app.js) may do
// that, and in v0 it doesn't. The settings and albums pages must always talk to the
// server that served them, or a bad saved URL would lock the user out of the very page
// that could fix it (the server also sends no CORS headers and 403s cross-origin writes).
// configure() swaps base/fetch/EventSource/timers for tests or fakes.

export class ApiError extends Error {
  constructor(message, status, details) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.details = details;
  }
}

function storedBase() {
  try {
    return globalThis.localStorage?.getItem('serverUrl') || '';
  } catch {
    return '';
  }
}

const env = {
  base: null, // null = same-origin, or localStorage.serverUrl if allowServerUrl
  allowServerUrl: false, // dashboard-only opt-in; settings/albums never set it
  fetch: (...a) => globalThis.fetch(...a),
  EventSource: (...a) => new globalThis.EventSource(...a),
  setTimeout: (fn, ms) => globalThis.setTimeout(fn, ms),
  clearTimeout: (id) => globalThis.clearTimeout(id),
  watchdogMs: 40000, // no event (pings included) for this long -> reconnect
  stableMs: 5000, // backoff resets once a connection has stayed up this long
};

/**
 * configure({base, allowServerUrl, fetch, EventSource, setTimeout, clearTimeout,
 *            watchdogMs, stableMs}).
 * EventSource is a factory (url, init) => es.
 */
export function configure(opts) {
  Object.assign(env, opts);
}

function currentBase() {
  return (env.base ?? (env.allowServerUrl ? storedBase() : '')).replace(/\/+$/, '');
}

export function url(path) {
  return currentBase() + path;
}

async function handle(res) {
  const text = await res.text();
  let body = null;
  if (text) {
    try {
      body = JSON.parse(text);
    } catch {
      body = text;
    }
  }
  if (!res.ok) {
    const msg = (body && typeof body === 'object' && body.error) || `HTTP ${res.status}`;
    throw new ApiError(msg, res.status, body && typeof body === 'object' ? body.details : undefined);
  }
  return body;
}

const opts = () => ({ credentials: currentBase() ? 'include' : 'same-origin' });

export async function getJSON(path) {
  return handle(await env.fetch(url(path), { ...opts(), headers: { Accept: 'application/json' } }));
}

export async function send(method, path, body) {
  const init = { ...opts(), method, headers: { Accept: 'application/json' } };
  if (body !== undefined) {
    init.headers['Content-Type'] = 'application/json';
    init.body = JSON.stringify(body);
  }
  return handle(await env.fetch(url(path), init));
}

export const LIVE_EVENTS = ['snapshot', 'value', 'screen', 'config', 'nodes'];

/**
 * live(onMessage, {onStatus}) opens /api/live and keeps it open.
 * onMessage(type, data, id) per event; onStatus('open' | 'down') on connect / loss.
 * The server sends a named `ping` event every 15 s; if no event at all arrives for
 * watchdogMs (40 s), the connection is treated as dead and reopened.
 * Reconnects with exponential backoff (0.5 s doubling, capped at 10 s; reset after the
 * connection stays up 5 s or delivers an event), passing the last event id as
 * ?last_event_id= (a fresh EventSource cannot set Last-Event-ID).
 * Returns {close()}.
 */
export function live(onMessage, { onStatus = () => {} } = {}) {
  let es = null;
  let lastId = null;
  let delay = 500;
  let retryTimer = null;
  let watchdog = null;
  let stable = null;
  let closed = false;

  const clear = (t) => { if (t !== null) env.clearTimeout(t); return null; };

  function alive() {
    watchdog = clear(watchdog);
    if (!closed) watchdog = env.setTimeout(drop, env.watchdogMs);
  }

  function drop() {
    watchdog = clear(watchdog);
    stable = clear(stable);
    if (es) {
      try { es.close(); } catch { /* already gone */ }
      es = null;
    }
    onStatus('down');
    if (!closed && retryTimer === null) {
      retryTimer = env.setTimeout(connect, delay);
      delay = Math.min(delay * 2, 10000);
    }
  }

  function connect() {
    retryTimer = null;
    if (closed) return;
    const q = lastId != null ? `?last_event_id=${encodeURIComponent(lastId)}` : '';
    try {
      es = env.EventSource(url('/api/live' + q), { withCredentials: !!currentBase() });
    } catch (e) {
      es = null;
      drop();
      return;
    }
    alive();
    es.onopen = () => {
      alive();
      stable = clear(stable);
      stable = env.setTimeout(() => { stable = null; delay = 500; }, env.stableMs);
      onStatus('open');
    };
    es.onerror = drop;
    es.addEventListener('ping', alive);
    for (const type of LIVE_EVENTS) {
      es.addEventListener(type, (ev) => {
        alive();
        delay = 500;
        if (ev.lastEventId) lastId = ev.lastEventId;
        let data;
        try {
          data = JSON.parse(ev.data);
        } catch {
          data = ev.data;
        }
        onMessage(type, data, ev.lastEventId || null);
      });
    }
  }

  connect();
  return {
    close() {
      closed = true;
      retryTimer = clear(retryTimer);
      watchdog = clear(watchdog);
      stable = clear(stable);
      if (es) es.close();
      es = null;
    },
  };
}

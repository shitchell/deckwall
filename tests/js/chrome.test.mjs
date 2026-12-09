import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  showDeadline, formatCountdown, menuItems, toastText, msUntilMidnight, drawerModel, themeSwatch,
  focusCss, createMenuState, themePickNeedsConfirm,
} from '../../app/ui/js/chrome.js';

test('showDeadline: pinned, expires, at+ttl, receive time + ttl, default ttl', () => {
  assert.equal(showDeadline({ pin: true, ttl: '5m' }, 1000, '15m'), null);
  assert.equal(showDeadline({ expires: 2000 }, 0, '15m'), 2000 * 1000, 'epoch seconds');
  assert.equal(showDeadline({ expires: 2e12 }, 0, '15m'), 2e12, 'epoch ms');
  assert.equal(showDeadline({ at: 100, ttl: '30s' }, 0, '15m'), 130000);
  assert.equal(showDeadline({ ttl: '10s' }, 5000, '15m'), 15000);
  assert.equal(showDeadline({}, 5000, '15m'), 5000 + 900000);
  assert.equal(showDeadline({}, 5000, undefined), 5000 + 900000);
});

test('formatCountdown', () => {
  assert.equal(formatCountdown(0), '0:00');
  assert.equal(formatCountdown(-5), '0:00');
  assert.equal(formatCountdown(59001), '1:00');
  assert.equal(formatCountdown(61000), '1:01');
  assert.equal(formatCountdown(3600000 + 5000), '1:00:05');
});

test('toastText accepts a string or {text}', () => {
  assert.equal(toastText('hi'), 'hi');
  assert.equal(toastText({ text: 'yo' }), 'yo');
  assert.equal(toastText(null), null);
  assert.equal(toastText({}), null);
});

// ---------------------------------------------------------------- hide until tomorrow

test('msUntilMidnight: to the next local midnight, never zero', () => {
  assert.equal(msUntilMidnight(new Date(2026, 11, 4, 23, 59, 0, 0)), 60000);
  assert.equal(msUntilMidnight(new Date(2026, 11, 4, 12, 0, 0, 0)), 12 * 3600000);
  assert.equal(msUntilMidnight(new Date(2026, 11, 4, 0, 0, 0, 0)), 24 * 3600000, 'at midnight: the next one');
  // Month and year rollover.
  assert.equal(msUntilMidnight(new Date(2026, 11, 31, 23, 0, 0, 0)), 3600000);
});

const config = {
  dashboards: { work: { id: 'work' }, main: { id: 'main' }, claude: { id: 'claude' }, photos: { id: 'photos', bare: true } },
  cards: { todo: { id: 'todo', title: 'Todo', source: 'todo' }, clock: { id: 'clock', view: 'text' } },
  themes: {
    midnight: { id: 'midnight', label: 'Midnight', vars: { '--bg': '#000', '--card-bg': '#111', '--accent': '#09f' }, builtin: true },
    mine: { id: 'mine', vars: {}, preview: { bg: '#fff', card: '#eee', accent: '#f00' } },
  },
};

test('card sheet: refresh (with a source), focus/unfocus, hide until tomorrow, edit, menu', () => {
  const now = new Date(2026, 11, 4, 23, 0, 0, 0);
  let items = menuItems('card', { card: { id: 'todo', focused: false }, source: { id: 'todo' } }, config, now);
  assert.deepEqual(items.map((i) => i.label), ['Refresh', 'Focus', 'Hide until tomorrow', 'Edit card', 'Menu…']);
  const byLabel = Object.fromEntries(items.map((i) => [i.label, i.do]));
  assert.equal(byLabel.Refresh, 'refresh');
  assert.equal(byLabel.Focus, 'focus');
  assert.deepEqual(byLabel['Hide until tomorrow'], { set: { 'hidden.todo': true }, for: 3600000 });
  assert.deepEqual(byLabel['Edit card'], { open: '/settings#cards/todo' });
  assert.deepEqual(byLabel['Menu…'], { menu: 'global' });

  items = menuItems('card', { card: { id: 'clock', focused: true }, source: { id: null } }, config, now);
  assert.deepEqual(items.map((i) => i.label), ['Unfocus', 'Hide until tomorrow', 'Edit card', 'Menu…']);
  // Hiding the focused card unfocuses it first.
  assert.deepEqual(items[1].do, ['unfocus', { set: { 'hidden.clock': true }, for: 3600000 }]);
});

test('card sheet: no "Focus" for a card with focus false; "Unfocus" still when focused (screen.focus)', () => {
  const now = new Date(2026, 11, 4, 23, 0, 0, 0);
  const cfg = { ...config, cards: { ...config.cards, note: { id: 'note', view: 'text', focus: false } } };
  let items = menuItems('card', { card: { id: 'note', focused: false }, source: { id: null } }, cfg, now);
  assert.deepEqual(items.map((i) => i.label), ['Hide until tomorrow', 'Edit card', 'Menu…']);
  // focused anyway (an explicit server screen.focus): it can still be unfocused from the sheet
  items = menuItems('card', { card: { id: 'note', focused: true }, source: { id: null } }, cfg, now);
  assert.deepEqual(items.map((i) => i.label), ['Unfocus', 'Hide until tomorrow', 'Edit card', 'Menu…']);
  // "magnify" focuses: the item stays
  cfg.cards.note = { ...cfg.cards.note, focus: 'magnify' };
  items = menuItems('card', { card: { id: 'note', focused: false }, source: { id: null } }, cfg, now);
  assert.equal(items[0].label, 'Focus');
});

// ---------------------------------------------------------------- drawer

test('themeSwatch: preview wins, else the theme vars, else defaults', () => {
  assert.deepEqual(themeSwatch(config.themes.mine), { bg: '#fff', card: '#eee', accent: '#f00' });
  assert.deepEqual(themeSwatch(config.themes.midnight), { bg: '#000', card: '#111', accent: '#09f' });
  const s = themeSwatch({ vars: { '--bg': 'url(x)' } });
  assert.equal(typeof s.bg, 'string');
  assert.ok(!/url/.test(s.bg), 'only colour-ish values reach the swatch');
});

test('drawerModel: dashboards (current marked), photo frame, themes, pages, status', () => {
  const m = drawerModel({
    ctx: { dashboard: { id: 'main' } },
    config,
    themeId: 'mine',
    connected: true,
    nodes: { paired: [{ name: 'work', online: false }, { name: 'den', online: true }] },
  });
  assert.deepEqual(m.dashboards.map((d) => [d.id, d.current]), [['main', true], ['work', false]]);
  assert.deepEqual(m.dashboards[1].do, { dashboard: 'work' });
  assert.deepEqual(m.auto.do, { dashboard: 'auto' });
  assert.deepEqual(m.photoFrame, { label: 'Photo frame', do: { dashboard: 'photos' }, current: false });
  assert.deepEqual(m.themes.map((t) => [t.id, t.label, t.current]), [['midnight', 'Midnight', false], ['mine', 'mine', true]]);
  assert.deepEqual(m.themes[0].do, { theme: 'midnight' });
  assert.deepEqual(m.pages.map((p) => p.do), [{ edit: 'layout' }, { open: '/settings' }, { open: '/albums' }, 'reload']);
  assert.equal(m.pages[0].label, 'Edit layout');
  assert.deepEqual(m.status, { connected: true, nodes: [{ name: 'den', online: true }, { name: 'work', online: false }] });
});

test('drawerModel: no Edit layout with settings.layoutEdit.enabled = false, or with no dashboard shown', () => {
  const off = drawerModel({ ctx: { dashboard: { id: 'main' } }, config: { ...config, settings: { layoutEdit: { enabled: false } } } });
  assert.ok(!off.pages.some((p) => p.label === 'Edit layout'));
  const none = drawerModel({ ctx: {}, config });
  assert.ok(!none.pages.some((p) => p.label === 'Edit layout'));
});

test('drawerModel: the first bare dashboard is the Photo frame entry (not listed again); none -> no entry', () => {
  const m = drawerModel({ ctx: { dashboard: { id: 'photos' } }, config, themeId: null, connected: false, nodes: null });
  assert.equal(m.photoFrame.current, true);
  assert.ok(!m.dashboards.some((d) => d.id === 'photos' || d.id === 'claude'));
  const n = drawerModel({ ctx: { dashboard: { id: 'main' } }, config: { dashboards: { main: {} } } });
  assert.equal(n.photoFrame, null);
  assert.deepEqual(n.themes, []);
  assert.deepEqual(n.status, { connected: false, nodes: [] });
});

// ---------------------------------------------------------------- generated css

test('focusCss: the zoom margin is at least 48px', () => {
  assert.match(focusCss(48), /max\(5vh, 48px\)/);
  assert.match(focusCss(10), /48px/, 'clamped up to 48');
  assert.match(focusCss('nope'), /48px/);
  assert.match(focusCss(80), /80px/);
  assert.match(focusCss(80), /data-focus-mode="zoom"/);
});

// ---------------------------------------------------------------- menu state machine

function fakeHistory() {
  const h = {
    stack: [null],
    i: 0,
    log: [],
    onpop: null,
    get state() { return this.stack[this.i]; },
    pushState(s) { this.stack = this.stack.slice(0, this.i + 1); this.stack.push(s); this.i++; this.log.push('push'); },
    replaceState(s) { this.stack[this.i] = s; this.log.push('replace'); },
    back() { this.log.push('back'); this.pending = true; },
    // The browser delivers popstate later (async): tests call deliver().
    deliver() { if (this.pending) { this.pending = false; this.i = Math.max(0, this.i - 1); this.onpop(); } },
    userBack() { this.i = Math.max(0, this.i - 1); this.onpop(); },
  };
  return h;
}

function machine() {
  const history = fakeHistory();
  const shown = [];
  const timers = [];
  const cleared = [];
  const m = createMenuState({
    history,
    show: (kind) => shown.push(['show', kind]),
    hide: (kind) => shown.push(['hide', kind]),
    setTimeout: (fn) => { timers.push(fn); return timers.length; },
    clearTimeout: (id) => cleared.push(id),
  });
  history.onpop = () => { m.back() || shown.push('unhandled-back'); };
  return { m, history, shown, timers, cleared };
}

test('menu state: open pushes a history entry; Back closes it without unfocusing', () => {
  const { m, history, shown } = machine();
  m.open('global');
  assert.equal(m.current(), 'global');
  assert.deepEqual(history.state, { menu: 'global' });
  history.userBack();
  assert.equal(m.current(), null);
  assert.deepEqual(shown, [['show', 'global'], ['hide', 'global']]);
  assert.equal(history.state, null);
});

test('menu state: closing by scrim pops our entry, and that pop is swallowed', () => {
  const { m, history, shown } = machine();
  history.pushState({ focus: 'todo' });
  m.open('card');
  let ran = 0;
  assert.equal(m.close(() => ran++), true);
  assert.equal(m.current(), null);
  assert.equal(ran, 0, 'the follow-up waits for the popstate');
  history.deliver();
  assert.equal(ran, 1);
  assert.ok(!shown.includes('unhandled-back'), 'the self-induced pop did not reach unfocus');
  assert.deepEqual(history.state, { focus: 'todo' }, 'the focus entry is still armed');
  // A real Back now falls through (-> unfocus).
  history.userBack();
  assert.ok(shown.includes('unhandled-back'));
});

test('menu state: switching menus replaces the entry; close() with nothing open runs at once', () => {
  const { m, history } = machine();
  m.open('card');
  m.open('global');
  assert.deepEqual(history.log, ['push', 'replace']);
  assert.equal(history.stack.length, 2);
  m.close();
  history.deliver();
  let ran = 0;
  assert.equal(m.close(() => ran++), false);
  assert.equal(ran, 1);
});

test('menu state: a lost popstate still runs the follow-up (timer), and the late pop is swallowed', () => {
  const { m, history, shown, timers } = machine();
  m.open('global');
  let ran = 0;
  m.close(() => ran++);
  timers.forEach((f) => f());
  assert.equal(ran, 1);
  history.deliver();
  assert.equal(ran, 1, 'not twice');
  assert.ok(!shown.includes('unhandled-back'));
});

test('menu state: works without history (no entries, close runs immediately)', () => {
  const shown = [];
  const m = createMenuState({ history: null, show: (k) => shown.push(k), hide: () => {} });
  m.open('global');
  let ran = 0;
  m.close(() => ran++);
  assert.equal(ran, 1);
  assert.equal(m.back(), false);
});

test('menu state: the pop clears the fallback timer', () => {
  const { m, history, cleared } = machine();
  m.open('global');
  m.close();
  history.deliver();
  assert.deepEqual(cleared, [1]);
});

test('menu state: open() while our pop is pending waits for it (no push/back race)', () => {
  const { m, history, shown } = machine();
  m.open('global');
  m.close();
  m.open('card'); // e.g. a long-press right after a scrim tap
  assert.equal(m.current(), null, 'deferred');
  assert.deepEqual(history.log, ['push', 'back']);
  history.deliver();
  assert.equal(m.current(), 'card');
  assert.deepEqual(history.log, ['push', 'back', 'push']);
  assert.deepEqual(history.state, { menu: 'card' });
  assert.ok(!shown.includes('unhandled-back'));
});

test('themePickNeedsConfirm: only a plain id (or nothing) is replaced silently', () => {
  assert.equal(themePickNeedsConfirm('midnight'), false);
  assert.equal(themePickNeedsConfirm(null), false);
  assert.equal(themePickNeedsConfirm(undefined), false);
  assert.equal(themePickNeedsConfirm(['midnight', { when: 'time.hour in 7..18', value: 'daylight' }]), true);
  assert.equal(themePickNeedsConfirm({ when: 'x', value: 'y' }), true);
});

test('dashboardSwitchToast: per settings.screen.dashboardSwitchToast (all / manual / off), with the title', async () => {
  const { dashboardSwitchToast } = await import('../../app/ui/js/chrome.js');
  const dashboards = { work: { title: 'Work' }, main: {} };
  const t = (mode, prev, next, manual) => dashboardSwitchToast({ mode, prev, next, manual, dashboards });
  assert.equal(t('all', 'main', 'work', false), 'Work');
  assert.equal(t('all', 'work', 'main', true), 'main', 'no title: the id');
  assert.equal(t('manual', 'main', 'work', false), null, 'automatic switches only toast on all');
  assert.equal(t('manual', 'main', 'work', true), 'Work');
  assert.equal(t('off', 'main', 'work', true), null);
  assert.equal(t('all', null, 'work', true), null, 'not on first load');
  assert.equal(t('all', 'work', 'work', true), null, 'not when unchanged');
  assert.equal(t(undefined, 'main', 'work', false), 'Work', 'default all');
});

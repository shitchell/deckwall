import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { installFakeDOM } from './fakedom.mjs';

installFakeDOM(); // theme-editor.js imports settings.js, which checks document.body at import
const registry = await import('../../app/ui/js/registry.js');
registry.use(JSON.parse(readFileSync(new URL('../../spec/registry.json', import.meta.url), 'utf8')));
const { copyId, duplicateTheme, createDraft, scopeVars, isUserTheme, overlayBody, sameTheme, thumbBg } = await import('../../app/ui/js/theme-editor.js');

const midnight = {
  id: 'midnight', label: 'Midnight', builtin: true,
  preview: { bg: '#0f1420', card: '#1a2130', accent: '#5aa9ff' },
  vars: { '--bg': '#0f1420', '--card-style': 'solid' },
};

// ---- duplicate a built-in: id generation ----

test('copyId appends -copy, then -copy-2, -copy-3 ... until unused', () => {
  assert.equal(copyId('midnight', []), 'midnight-copy');
  assert.equal(copyId('midnight', ['midnight', 'midnight-copy']), 'midnight-copy-2');
  assert.equal(copyId('midnight', new Set(['midnight-copy', 'midnight-copy-2'])), 'midnight-copy-3');
});

test('copyId of a copy does not stack suffixes', () => {
  assert.equal(copyId('midnight-copy', ['midnight-copy']), 'midnight-copy-2');
  assert.equal(copyId('midnight-copy-2', ['midnight-copy', 'midnight-copy-2']), 'midnight-copy-3');
});

test('copyId stays a valid config id (<= 64 chars, [a-z0-9_-])', () => {
  const long = 'a'.repeat(64);
  const id = copyId(long, [long]);
  assert.ok(id.length <= 64, id);
  assert.match(id, /^[a-z0-9][a-z0-9_-]{0,63}$/);
  assert.ok(id.endsWith('-copy'));
  assert.equal(copyId('Odd Name!', []), 'odd-name-copy');
});

test('duplicateTheme copies vars and css, drops builtin/preview, labels it a copy', () => {
  const t = { ...midnight, css: '.x{}' };
  const { id, theme } = duplicateTheme(t, ['midnight', 'daylight']);
  assert.equal(id, 'midnight-copy');
  assert.deepEqual(theme, { id: 'midnight-copy', label: 'Midnight (copy)', vars: midnight.vars, css: '.x{}' });
  assert.notEqual(theme.vars, midnight.vars, 'vars are a copy, not shared');
  assert.equal('builtin' in theme, false);
});

test('isUserTheme: built-ins are read-only', () => {
  assert.equal(isUserTheme(midnight), false);
  assert.equal(isUserTheme({ id: 'mine', vars: {} }), true);
});

// ---- draft / revert ----

test('a draft starts clean and reads saved values', () => {
  const d = createDraft(midnight);
  assert.equal(d.dirty(), false);
  assert.equal(d.get('--bg'), '#0f1420');
  assert.equal(d.get('--card-bg'), undefined);
});

test('set makes it dirty; setting back to the saved value makes it clean again', () => {
  const d = createDraft(midnight);
  d.set('--card-bg', '#ff0000');
  assert.equal(d.dirty(), true);
  d.set('--card-bg', null); // null = drop the var (back to the default)
  assert.equal(d.dirty(), false);
  d.set('--bg', '#000000');
  assert.equal(d.dirty(), true);
  d.set('--bg', '#0f1420');
  assert.equal(d.dirty(), false);
});

test('revert drops every unsaved edit, label included', () => {
  const d = createDraft(midnight);
  d.set('--card-bg', '#ff0000');
  d.set('--card-style', 'glass');
  d.setLabel('Mine');
  assert.equal(d.dirty(), true);
  d.revert();
  assert.equal(d.dirty(), false);
  assert.equal(d.get('--card-bg'), undefined);
  assert.equal(d.get('--card-style'), 'solid');
  assert.equal(d.label, 'Midnight');
});

test('the draft never mutates the theme it was made from', () => {
  const t = JSON.parse(JSON.stringify(midnight));
  const d = createDraft(t);
  d.set('--bg', '#000');
  d.set('--new', '1px');
  assert.deepEqual(t, midnight);
});

test('markSaved(sent) makes what was sent the new revert point', () => {
  const d = createDraft(midnight);
  d.set('--card-bg', '#123456');
  d.markSaved(d.toTheme());
  assert.equal(d.dirty(), false);
  d.set('--card-bg', '#654321');
  d.revert();
  assert.equal(d.get('--card-bg'), '#123456');
});

test('toTheme is the PUT body: id, label, vars, css; no builtin/preview', () => {
  const d = createDraft({ ...midnight, id: 'midnight-copy', builtin: undefined, css: 'a{}' });
  d.set('--card-bg', '#abcdef');
  assert.deepEqual(d.toTheme(), {
    id: 'midnight-copy', label: 'Midnight',
    vars: { '--bg': '#0f1420', '--card-style': 'solid', '--card-bg': '#abcdef' }, css: 'a{}',
  });
});

// ---- preview scope ----

test('scopeVars = every registry default, overlaid by the theme vars (only --*)', () => {
  const s = scopeVars({ '--card-bg': '#f00', notavar: 'x' });
  assert.equal(s['--card-bg'], '#f00');
  assert.equal(s['--bg'], registry.get('--bg').default);
  assert.equal(s['--card-fg'], 'var(--fg)'); // re-resolved inside the tile, against the tile's --fg
  assert.equal('notavar' in s, false);
  assert.equal(Object.keys(s).length, registry.entries('themeVars').length);
});

// ---- overlays (a user file with a preset's id) ----

test('isUserTheme: an overlay of a preset is the user\'s (editable, deletable)', () => {
  assert.equal(isUserTheme({ id: 'midnight', builtin: false, base: 'midnight', vars: {} }), true);
});

test('overlayBody keeps only what differs from the preset', () => {
  const preset = { id: 'midnight', label: 'Midnight', vars: { '--bg': '#0f1420', '--card-style': 'solid' }, css: '.p{}' };
  const merged = { id: 'midnight', label: 'Midnight', vars: { '--bg': '#0f1420', '--card-style': 'glass', '--card-bg': '#f00' }, css: '.p{}\n.u{}' };
  assert.deepEqual(overlayBody(merged, preset), {
    id: 'midnight', vars: { '--card-style': 'glass', '--card-bg': '#f00' }, css: '.u{}',
  });
  assert.deepEqual(overlayBody({ ...merged, label: 'Mine', css: '.p{}' }, preset).label, 'Mine');
  assert.equal('css' in overlayBody({ ...merged, css: '.p{}' }, preset), false);
});

test("overlayBody keeps the theme form's other keys only where they differ from the preset (preview); never the served ones", () => {
  const preset = { label: 'Midnight', vars: { '--bg': '#000' }, preview: { bg: '#000', card: '#111', accent: '#5af' } };
  const served = { id: 'midnight', label: 'Midnight', vars: { '--bg': '#000' }, preview: { ...preset.preview }, builtin: false, base: 'midnight', preset };
  assert.deepEqual(overlayBody(served, preset), { id: 'midnight', vars: {} }, 'an untouched overlay stores nothing of the preset');
  const edited = { ...served, preview: { ...preset.preview, accent: '#f80' }, note: 'mine' };
  assert.deepEqual(overlayBody(edited, preset), { id: 'midnight', vars: {}, preview: { bg: '#000', card: '#111', accent: '#f80' }, note: 'mine' });
});

test('an edit made while the PUT is in flight stays dirty after markSaved(sent)', () => {
  const d = createDraft(midnight);
  d.set('--card-bg', '#111111');
  const sent = d.toTheme(); // the PUT body
  d.set('--card-bg', '#222222'); // typed while the request was in flight
  d.setLabel('Later');
  d.markSaved(sent); // the response arrives
  assert.equal(d.dirty(), true);
  assert.equal(d.get('--card-bg'), '#222222');
  d.revert();
  assert.equal(d.get('--card-bg'), '#111111');
  assert.equal(d.label, 'Midnight');
});

test('markSaved can move the draft to a new id (a lazily created copy)', () => {
  const d = createDraft({ id: 'midnight-copy', label: 'Midnight (copy)', vars: {} });
  const sent = { ...d.toTheme(), id: 'midnight-copy-2' };
  d.markSaved(sent);
  assert.equal(d.id, 'midnight-copy-2');
  assert.equal(d.toTheme().id, 'midnight-copy-2');
});

// ---- stale check ----

test('sameTheme compares label, vars and css only', () => {
  const a = { id: 'x', label: 'X', vars: { '--bg': '#000', '--fg': '#fff' } };
  assert.equal(sameTheme(a, { ...a, builtin: false, base: 'x', vars: { '--fg': '#fff', '--bg': '#000' } }), true);
  assert.equal(sameTheme(a, { ...a, vars: { '--bg': '#001', '--fg': '#fff' } }), false);
  assert.equal(sameTheme(a, { ...a, label: 'Y' }), false);
  assert.equal(sameTheme(a, { ...a, css: 'a{}' }), false);
  assert.equal(sameTheme(a, null), false);
});

// ---- tiles use thumbnails ----

test('thumbBg swaps album photos to ?size=thumb, leaves other images alone', () => {
  assert.equal(thumbBg('url("/media/photos/a b.jpg?size=screen")'), 'url("/media/photos/a b.jpg?size=thumb")');
  assert.equal(thumbBg('url("/media/photos/a.jpg")'), 'url("/media/photos/a.jpg?size=thumb")');
  assert.equal(thumbBg('linear-gradient(red, blue)'), 'linear-gradient(red, blue)');
  assert.equal(thumbBg('url("https://x/y.jpg")'), 'url("https://x/y.jpg")');
  assert.equal(thumbBg(undefined), undefined);
});

test('overlayBody of a rename sends only the label and the overlay\'s own vars', () => {
  const preset = { id: 'daylight', label: 'Daylight', vars: { '--bg': '#fff' } };
  const merged = { id: 'daylight', label: 'Sunny', vars: { '--bg': '#fff', '--accent': '#f00' } };
  assert.deepEqual(overlayBody(merged, preset), { id: 'daylight', label: 'Sunny', vars: { '--accent': '#f00' } });
});

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { installFakeDOM } from './fakedom.mjs';

installFakeDOM(); // settings.js checks document.body at import; body has no data-page, so no boot
const { resetServerUrl } = await import('../../app/ui/js/settings.js');

test('resetServerUrl clears a saved serverUrl without touching other keys', () => {
  const store = new Map([['serverUrl', 'http://bad:1'], ['other', 'x']]);
  const storage = { removeItem: (k) => store.delete(k), getItem: (k) => store.get(k) ?? null };
  const r = resetServerUrl(storage);
  assert.equal(r.ok, true);
  assert.equal(store.has('serverUrl'), false);
  assert.equal(store.get('other'), 'x');
});

test('resetServerUrl reports blocked storage instead of throwing', () => {
  const storage = { removeItem: () => { throw new Error('SecurityError'); } };
  const r = resetServerUrl(storage);
  assert.equal(r.ok, false);
  assert.match(r.msg, /blocked/);
});

test('settings.js no longer offers a way to save serverUrl', () => {
  const src = readFileSync(new URL('../../app/ui/js/settings.js', import.meta.url), 'utf8');
  assert.doesNotMatch(src, /setItem\(\s*['"]serverUrl/);
});

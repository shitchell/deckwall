// settings.chrome: every UI part the settings form offers (spec/registry.json keyOptions)
// gets its style rules applied by createChrome. Mounted on the fake DOM.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { installFakeDOM } from './fakedom.mjs';

installFakeDOM();
if (!document.head) document.head = document.createElement('head');
document.addEventListener ??= () => {};
globalThis.window ??= globalThis;
window.addEventListener ??= () => {};
globalThis.requestAnimationFrame ??= (f) => setTimeout(f, 0);

const { createChrome } = await import('../../app/ui/js/chrome.js');
const registry = JSON.parse(readFileSync(new URL('../../spec/registry.json', import.meta.url), 'utf8'));

const find = (n, name, out = []) => {
  if (n.dataset?.chrome === name) out.push(n);
  for (const c of n.childNodes || []) find(c, name, out);
  return out;
};

test('chrome: every UI part offered in the settings form gets its style rules', () => {
  const parts = registry.settings.chrome.schema.keyOptions.map((o) => o.value);
  assert.ok(parts.includes('show-close') && parts.length >= 10, String(parts));
  const chrome = {};
  for (const p of parts) chrome[p] = { outlineColor: `c-${p}` };
  const state = { config: { settings: { chrome } } };
  const store = { get: (p) => p.split('.').reduce((o, k) => o?.[k], state), context: () => state, subscribe: () => {} };
  createChrome({ store, run: () => {}, win: globalThis });
  // 'toast' is each toast, styled as it is made (no toast is up here)
  for (const p of parts.filter((x) => x !== 'toast')) {
    const [node] = find(document.body, p);
    assert.ok(node, `a [data-chrome="${p}"] element`);
    assert.equal(node.style['outline-color'], `c-${p}`, `settings.chrome["${p}"] is applied`);
  }
});

// fps overlay: `?fps=1` or settings.debug.fpsOverlay turns it on; rAF frames per second.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { installFakeDOM } from './fakedom.mjs';
import { fpsWanted, createFpsOverlay } from '../../app/ui/js/fps.js';

const doc = installFakeDOM();

test('fpsWanted: off by default; the URL flag or the setting turns it on', () => {
  assert.equal(fpsWanted('', {}), false);
  assert.equal(fpsWanted('', undefined), false);
  assert.equal(fpsWanted('?fps=1', {}), true);
  assert.equal(fpsWanted('?a=b&fps=1', {}), true);
  assert.equal(fpsWanted('?fps=0', {}), false);
  assert.equal(fpsWanted('', { debug: { fpsOverlay: true } }), true);
  assert.equal(fpsWanted('', { debug: { fpsOverlay: false } }), false);
});

test('overlay: counts frames, shows fps once a second, removed when off', () => {
  const frames = [];
  let cancelled = 0;
  const o = createFpsOverlay({
    doc,
    raf: (fn) => frames.push(fn),
    caf: () => { cancelled += 1; },
  });
  o.set(false);
  assert.equal(doc.body.querySelectorAll('.fps-overlay').length, 0);
  assert.equal(frames.length, 0);

  o.set(true);
  o.set(true); // idempotent: one element, one loop
  assert.equal(doc.body.querySelectorAll('.fps-overlay').length, 1);
  assert.equal(frames.length, 1);
  // 30 frames over 0..1000 ms -> "30 fps" at the 1000 ms frame.
  for (let i = 0; i <= 30; i += 1) frames.shift()(i * (1000 / 30));
  assert.equal(doc.body.querySelector('.fps-overlay').textContent, '30 fps');

  o.set(false);
  assert.equal(doc.body.querySelectorAll('.fps-overlay').length, 0);
  assert.equal(cancelled, 1);
});

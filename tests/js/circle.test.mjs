// The circle gesture: a pure recogniser over a finger path, plus the turn tracker
// that decides when to start the sparkle trail.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as circleModule from '../../app/ui/js/circle.js';
const { circleOf, turnOf, CIRCLE_MIN_R } = circleModule;

// n points around (cx, cy), radius r (or rx/ry), from angle a0 sweeping `sweep` radians.
function arc({ cx = 400, cy = 640, r = 120, rx = r, ry = r, a0 = 0, sweep = 2 * Math.PI, n = 40, ms = 900, jitter = 0 }) {
  const pts = [];
  for (let i = 0; i <= n; i++) {
    const a = a0 + (sweep * i) / n;
    const j = jitter ? Math.sin(i * 7.3) * jitter : 0;
    pts.push({ x: cx + (rx + j) * Math.cos(a), y: cy + (ry + j) * Math.sin(a), t: (ms * i) / n });
  }
  return pts;
}

test('a full circle is recognised, either way round, with its centre and radius', () => {
  const cw = circleOf(arc({}));
  assert.ok(cw);
  assert.equal(cw.dir, 'cw'); // y grows downward on screens
  assert.ok(Math.abs(cw.x - 400) < 8 && Math.abs(cw.y - 640) < 8, JSON.stringify(cw));
  assert.ok(Math.abs(cw.r - 120) < 10);
  assert.equal(circleOf(arc({ sweep: -2 * Math.PI })).dir, 'ccw');
});

test('a wobbly, slightly oval, not-quite-closed circle still counts', () => {
  assert.ok(circleOf(arc({ rx: 140, ry: 100, sweep: 1.75 * Math.PI, jitter: 12 })));
});

test('not circles: lines, arcs, tiny scribbles, slow or instant strokes, zig-zags', () => {
  const line = Array.from({ length: 30 }, (_, i) => ({ x: 100 + i * 15, y: 600, t: i * 20 }));
  assert.equal(circleOf(line), null, 'straight swipe');
  assert.equal(circleOf(arc({ sweep: Math.PI })), null, 'half circle (a C)');
  assert.equal(circleOf(arc({ r: CIRCLE_MIN_R / 2 })), null, 'too small');
  assert.equal(circleOf(arc({ ms: 4000 })), null, 'too slow');
  assert.equal(circleOf(arc({ ms: 80 })), null, 'too fast');
  assert.equal(circleOf(arc({ rx: 220, ry: 20 })), null, 'too flat');
  const zig = Array.from({ length: 40 }, (_, i) => ({ x: 200 + i * 10, y: 600 + (i % 2 ? 80 : -80), t: i * 20 }));
  assert.equal(circleOf(zig), null, 'zig-zag');
  assert.equal(circleOf([]), null);
  assert.equal(circleOf(arc({ n: 4 })), null, 'too few points');
});

test('turnOf: total signed turning of a path, in radians', () => {
  assert.ok(Math.abs(turnOf(arc({ sweep: Math.PI / 2, n: 20 })) - Math.PI / 2) < 0.3);
  const line = Array.from({ length: 10 }, (_, i) => ({ x: i * 10, y: 0 }));
  assert.equal(turnOf(line), 0);
});

// bindCircle on a stand-in document: touch strokes in, the trail canvas and onCircle out.
function fakeDoc() {
  const on = {};
  const canvases = [];
  const doc = {
    addEventListener: (type, fn) => (on[type] ||= []).push(fn),
    createElement: () => {
      const c = { style: {}, setAttribute() {}, getContext: () => ({ clearRect() {}, fillRect() {} }) };
      canvases.push(c);
      return c;
    },
    body: { appendChild() {} },
  };
  const fire = (type, e) => (on[type] || []).forEach((fn) => fn({ timeStamp: e.t ?? 0, ...e }));
  return { doc, canvases, fire };
}

function strokeOf(fire, pts) {
  const touch = (p) => ({ touches: [{ clientX: p.x, clientY: p.y }], t: p.t });
  fire('touchstart', touch(pts[0]));
  for (const p of pts.slice(1)) fire('touchmove', touch(p));
  fire('pointerup', { pointerType: 'touch' });
  fire('touchend', { touches: [] });
}

test('bindCircle: no trail and no circle for a stroke whose pointer a long-press holds (a card drag)', () => {
  globalThis.window ??= { innerWidth: 800, innerHeight: 1280 };
  globalThis.requestAnimationFrame ??= () => 1;
  const { bindCircle } = circleModule;
  for (const held of [false, true]) {
    const { doc, canvases, fire } = fakeDoc();
    const circles = [];
    bindCircle({ doc, onCircle: (c) => circles.push(c), paused: () => held });
    strokeOf(fire, arc({}));
    const shown = canvases.some((c) => c.style.display === 'block');
    if (held) {
      assert.equal(circles.length, 0, 'held: no circle');
      assert.equal(shown, false, 'held: no sparkle trail or burst');
    } else {
      assert.equal(circles.length, 1, 'not held: the circle is recognised (the harness works)');
      assert.equal(shown, true, 'not held: the trail shows');
    }
  }
});

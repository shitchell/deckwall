// The circle gesture: draw a circle anywhere with one finger (by default it opens the
// menu) and a glittery trail follows the finger once the stroke starts to curve.
//
// Why a separate tracker: the grid allows vertical panning (touch-action: pan-y), so
// as soon as a finger moves vertically the browser starts a scroll and sends
// pointercancel, which ends the pointer recogniser's stroke. Touch events keep
// arriving during a scroll, so this tracker follows touch events (and the mouse via
// pointer events) on its own. It evaluates a stroke before the pointer recogniser
// sees pointerup (capture phase), so a quick circle can't also count as a swipe.
//
// Cost on the K88: the canvas is display:none until a stroke has turned 90°, and the
// animation loop runs only while sparkles are alive.

export const CIRCLE_MIN_R = 40; // px
const MIN_POINTS = 12;
const MIN_MS = 250;
const MAX_MS = 3000;
const MIN_SWEEP = 1.6 * Math.PI; // about the centre: 288°
const MIN_TURN = 1.5 * Math.PI; // of the heading: rules out arcs and zig-zags
const MAX_SPREAD = 0.35; // radius std-dev / mean
const MIN_ROUNDNESS = 0.35; // smallest / largest radius
const SPARKLE_TURN = Math.PI / 2; // start the trail once the stroke has turned this much

const wrap = (a) => (a > Math.PI ? a - 2 * Math.PI : a < -Math.PI ? a + 2 * Math.PI : a);

/** Total signed turning of the path's heading, in radians (segments < 2 px skipped). */
export function turnOf(points) {
  let turn = 0;
  let prev = null;
  let last = points[0];
  for (let i = 1; i < points.length; i++) {
    const p = points[i];
    if (Math.hypot(p.x - last.x, p.y - last.y) < 2) continue;
    const heading = Math.atan2(p.y - last.y, p.x - last.x);
    if (prev !== null) turn += wrap(heading - prev);
    prev = heading;
    last = p;
  }
  return turn;
}

/**
 * points: [{x, y, t}] in screen px / ms. -> {type: 'circle', x, y, r, dir: 'cw'|'ccw'}
 * (the centre, mean radius and direction as seen on screen), or null.
 */
export function circleOf(points) {
  if (!Array.isArray(points) || points.length < MIN_POINTS) return null;
  const dt = points[points.length - 1].t - points[0].t;
  if (!(dt >= MIN_MS && dt <= MAX_MS)) return null;
  let cx = 0;
  let cy = 0;
  for (const p of points) {
    cx += p.x;
    cy += p.y;
  }
  cx /= points.length;
  cy /= points.length;
  const radii = points.map((p) => Math.hypot(p.x - cx, p.y - cy));
  const r = radii.reduce((a, b) => a + b, 0) / radii.length;
  if (r < CIRCLE_MIN_R) return null;
  const spread = Math.sqrt(radii.reduce((a, b) => a + (b - r) ** 2, 0) / radii.length) / r;
  if (spread > MAX_SPREAD) return null;
  if (Math.min(...radii) / Math.max(...radii) < MIN_ROUNDNESS) return null;
  let sweep = 0;
  for (let i = 1; i < points.length; i++) {
    const a = Math.atan2(points[i - 1].y - cy, points[i - 1].x - cx);
    const b = Math.atan2(points[i].y - cy, points[i].x - cx);
    sweep += wrap(b - a);
  }
  const turn = turnOf(points);
  if (Math.abs(sweep) < MIN_SWEEP || Math.abs(turn) < MIN_TURN || Math.sign(sweep) !== Math.sign(turn)) return null;
  return { type: 'circle', x: cx, y: cy, r, dir: sweep > 0 ? 'cw' : 'ccw' };
}

// ---------------------------------------------------------------- sparkles (DOM)

const HUES = [45, 50, 320, 190, 0]; // gold, gold, pink, cyan, white (s=0)

function createSparkles(doc) {
  let canvas = null;
  let ctx = null;
  let parts = [];
  let raf = 0;
  let last = 0;

  function ensure() {
    if (canvas) return;
    canvas = doc.createElement('canvas');
    canvas.className = 'sparkles';
    canvas.setAttribute('aria-hidden', 'true');
    doc.body.appendChild(canvas);
    ctx = canvas.getContext('2d');
  }

  function show() {
    ensure();
    const w = window.innerWidth;
    const h = window.innerHeight;
    if (canvas.width !== w || canvas.height !== h) {
      canvas.width = w;
      canvas.height = h;
    }
    canvas.style.display = 'block';
  }

  function add(x, y, n = 3) {
    for (let i = 0; i < n; i++) {
      const hue = HUES[(Math.random() * HUES.length) | 0];
      const a = Math.random() * 2 * Math.PI;
      const v = 0.02 + Math.random() * 0.08; // px per ms
      parts.push({
        x: x + (Math.random() - 0.5) * 10,
        y: y + (Math.random() - 0.5) * 10,
        vx: Math.cos(a) * v,
        vy: Math.sin(a) * v - 0.02,
        life: 500 + Math.random() * 500,
        age: 0,
        size: 1 + Math.random() * 2.5,
        color: hue === 0 ? '255,255,255' : hue === 45 || hue === 50 ? '255,214,102' : hue === 320 ? '255,140,220' : '140,230,255',
      });
    }
    if (parts.length > 400) parts = parts.slice(-400);
    if (!raf) {
      last = performance.now();
      raf = requestAnimationFrame(frame);
    }
  }

  function frame(now) {
    const dt = Math.min(50, now - last);
    last = now;
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    ctx.globalCompositeOperation = 'lighter';
    parts = parts.filter((p) => (p.age += dt) < p.life);
    for (const p of parts) {
      p.x += p.vx * dt;
      p.y += p.vy * dt;
      p.vy += 0.00008 * dt; // a little gravity
      const k = 1 - p.age / p.life;
      const twinkle = 0.6 + 0.4 * Math.sin((p.age + p.x) / 40);
      ctx.fillStyle = `rgba(${p.color},${(k * twinkle).toFixed(3)})`;
      const s = p.size * (0.5 + k);
      ctx.fillRect(p.x - s / 2, p.y - s / 2, s, s);
      if (p.size > 2.6) {
        // a few sparkles get a little cross of light
        ctx.fillRect(p.x - s * 1.5, p.y - 0.5, s * 3, 1);
        ctx.fillRect(p.x - 0.5, p.y - s * 1.5, 1, s * 3);
      }
    }
    if (parts.length) {
      raf = requestAnimationFrame(frame);
    } else {
      raf = 0;
      ctx.clearRect(0, 0, canvas.width, canvas.height);
      canvas.style.display = 'none';
    }
  }

  /** A burst around a recognised circle. */
  function burst(c) {
    show();
    for (let i = 0; i < 24; i++) {
      const a = (i / 24) * 2 * Math.PI;
      add(c.x + c.r * Math.cos(a), c.y + c.r * Math.sin(a), 2);
    }
  }

  return { show, add, burst };
}

/**
 * bindCircle({onCircle, enabled, paused}): track one-finger strokes on the document and call
 * onCircle({type: 'circle', x, y, r, dir, target}) for a circle. `enabled()` is read per
 * stroke (no trail and no gesture when it returns false). `paused()` is read as the stroke
 * goes: once it returns true the stroke is dropped, trail and burst included (a long-press
 * holds the pointer: edit mode drags the card with it).
 */
export function bindCircle({ onCircle, enabled = () => true, paused = () => false, doc = document }) {
  const sparkles = createSparkles(doc);
  let stroke = null; // {id, points, sparkling, done}
  let circledAt = -Infinity;

  function start(id, x, y, t, target) {
    stroke = enabled() ? { id, points: [{ x, y, t }], target, sparkling: false, done: false } : null;
  }

  function move(id, x, y, t) {
    if (!stroke || stroke.id !== id || stroke.done) return;
    if (paused()) {
      stroke.done = true; // the trail so far fades out on its own
      return;
    }
    stroke.points.push({ x, y, t });
    if (!stroke.sparkling && stroke.points.length > 6 && Math.abs(turnOf(stroke.points)) >= SPARKLE_TURN) {
      stroke.sparkling = true;
      sparkles.show();
      for (const p of stroke.points) sparkles.add(p.x, p.y, 1); // backfill the trail so far
    }
    if (stroke.sparkling) sparkles.add(x, y, 3);
  }

  function end(id) {
    if (!stroke || stroke.id !== id || stroke.done) return;
    stroke.done = true;
    if (paused()) return;
    const c = circleOf(stroke.points);
    if (c) {
      circledAt = performance.now();
      sparkles.burst(c);
      onCircle({ ...c, target: stroke.target });
    }
  }

  // Touch: keeps flowing while the browser scrolls (pointer events get cancelled).
  doc.addEventListener('touchstart', (e) => {
    if (e.touches.length !== 1) {
      stroke = null; // multi-touch is never a circle
      return;
    }
    const t = e.touches[0];
    start('touch', t.clientX, t.clientY, e.timeStamp, e.target);
  }, { passive: true, capture: true });
  doc.addEventListener('touchmove', (e) => {
    if (e.touches.length !== 1) return;
    const t = e.touches[0];
    move('touch', t.clientX, t.clientY, e.timeStamp);
  }, { passive: true, capture: true });
  doc.addEventListener('touchend', () => end('touch'), { passive: true, capture: true });
  doc.addEventListener('touchcancel', () => (stroke = null), { passive: true, capture: true });
  // pointerup (capture, before the recogniser) for touch too: decide before a swipe can fire.
  doc.addEventListener('pointerup', (e) => end(e.pointerType === 'mouse' ? 'mouse' : 'touch'), { capture: true });

  // Mouse (desktop browsers, tests): pointer events, which a mouse never has cancelled.
  doc.addEventListener('pointerdown', (e) => {
    if (e.pointerType === 'mouse' && e.button === 0) start('mouse', e.clientX, e.clientY, e.timeStamp, e.target);
  }, { capture: true });
  doc.addEventListener('pointermove', (e) => {
    if (e.pointerType === 'mouse') move('mouse', e.clientX, e.clientY, e.timeStamp);
  }, { capture: true });

  /** Whether a circle was recognised in the last `ms` (the recogniser then skips its swipe). */
  return { justCircled: (ms = 400) => performance.now() - circledAt < ms };
}

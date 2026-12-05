// Dashboard pager: a two-finger horizontal drag slides the shown dashboard aside and
// pulls the neighbouring one in beside it, following the fingers; on release it snaps
// to whichever is nearer (or was flicked toward). settings.screen.dashboardPager turns
// it off (then two-finger swipes switch instantly through the gesture rules); its
// dashboardPagerBlur / Background / SnapMs siblings trade looks for speed.
//
// Only the shown dashboard and, during a drag, the one neighbour are rendered: the
// neighbour lives in #peek with its own card elements, built when the drag starts and
// disposed (views destroyed, display: none) when it ends. The pure helpers below are
// unit-tested; createPager is the DOM side.

const SLOP_PX = 12; // horizontal travel before a two-finger move counts as a page drag
const COMMIT_FRACTION = 1 / 3; // of the width
const FLICK = 0.5; // px/ms
const SNAP_MS = 220; // default; settings.screen.dashboardPagerSnapMs

/** The next/previous dashboard after `current` (id order, wrapping, no `claude`), or null. */
export function neighbourDashboard(dashboards, current, dir) {
  const ids = Object.keys(dashboards || {}).filter((id) => id !== 'claude').sort();
  if (ids.length < 2) return null;
  const i = ids.indexOf(current);
  if (i < 0) return ids[0];
  return ids[(i + (dir === 'next' ? 1 : -1) + ids.length) % ids.length];
}

/** From the fingers' average travel: null (undecided), 'next', 'prev' or 'none' (vertical). */
export function pagerIntent(dx, dy) {
  if (Math.max(Math.abs(dx), Math.abs(dy)) < SLOP_PX) return null;
  if (Math.abs(dy) > Math.abs(dx)) return 'none';
  return dx < 0 ? 'next' : 'prev';
}

/** A released drag: 'commit' (go to the neighbour) or 'cancel' (spring back). */
export function pagerSettle({ dx, width, velocity = 0, dir = dx < 0 ? 'next' : 'prev' }) {
  const toward = dir === 'next' ? -1 : 1; // the sign of travel that brings the neighbour in
  if (velocity * toward > FLICK) return 'commit';
  if (velocity * toward < -FLICK) return 'cancel';
  return dx * toward > width * COMMIT_FRACTION ? 'commit' : 'cancel';
}

/**
 * createPager({grid, peek, renderPeek(id), disposePeek(), current(), dashboards(), go(id), whenShown(id), options()})
 *   options() -> {blur, background: 'keep'|'solid', snapMs} (settings.screen.dashboardPager*)
 *   renderPeek(id) fills #peek with dashboard `id`; disposePeek() empties it;
 *   go(id) switches dashboards; whenShown(id) resolves once #grid shows `id`.
 * -> {start(), move(dx, dy, t), end(), active()}
 */
export function createPager({ grid, peek, renderPeek, disposePeek, current, dashboards, go, whenShown, options = () => ({}) }) {
  let s = null; // {dir, target, dx, last: [{dx, t}], width}

  function place(dx) {
    const w = s.width;
    const off = s.dir === 'next' ? w : -w; // where the neighbour waits
    grid.style.transform = `translate3d(${dx}px, 0, 0)`;
    peek.style.transform = `translate3d(${off + dx}px, 0, 0)`;
  }

  function reset() {
    grid.style.transition = peek.style.transition = '';
    grid.style.transform = peek.style.transform = '';
    grid.style.willChange = peek.style.willChange = '';
    peek.style.display = 'none';
    peek.classList.remove('solid');
    document.body.classList.remove('paging', 'paging-noblur');
    disposePeek();
    s = null;
  }

  function begin(dir) {
    const target = neighbourDashboard(dashboards(), current(), dir);
    if (!target || target === current()) return false;
    s = { dir, target, dx: 0, last: [], width: window.innerWidth, settling: false };
    const o = options();
    s.snapMs = Number.isFinite(o.snapMs) && o.snapMs >= 0 ? o.snapMs : SNAP_MS;
    document.body.classList.add('paging');
    document.body.classList.toggle('paging-noblur', o.blur === false);
    peek.classList.toggle('solid', o.background === 'solid');
    renderPeek(target);
    peek.style.display = '';
    grid.style.willChange = peek.style.willChange = 'transform';
    place(0);
    return true;
  }

  return {
    active: () => !!s,
    /** Called with the fingers' average travel since they landed. */
    move(dx, dy, t) {
      if (s && s.settling) return;
      if (!s) {
        const intent = pagerIntent(dx, dy);
        if (intent !== 'next' && intent !== 'prev') return intent;
        if (!begin(intent)) return 'none';
      }
      // Resist dragging the wrong way past the start.
      const toward = s.dir === 'next' ? -1 : 1;
      s.dx = dx * toward < 0 ? dx / 4 : dx;
      s.last.push({ dx: s.dx, t });
      if (s.last.length > 5) s.last.shift();
      place(s.dx);
      return s.dir;
    },
    async end() {
      if (!s || s.settling) return;
      s.settling = true;
      const a = s.last[0];
      const b = s.last[s.last.length - 1];
      const velocity = a && b && b.t > a.t ? (b.dx - a.dx) / (b.t - a.t) : 0;
      const verdict = pagerSettle({ dx: s.dx, width: s.width, velocity, dir: s.dir });
      const final = verdict === 'commit' ? (s.dir === 'next' ? -s.width : s.width) : 0;
      grid.style.transition = peek.style.transition = `transform ${s.snapMs}ms ease-out`;
      place(final);
      await new Promise((r) => setTimeout(r, s.snapMs + 20));
      if (verdict === 'commit') {
        // The peek now covers the screen; switch, and drop it once #grid shows the target.
        const target = s.target;
        go(target);
        await whenShown(target);
      }
      reset();
    },
  };
}

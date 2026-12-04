// Debug fps overlay: a tiny corner readout of requestAnimationFrame callbacks per
// second, updated once a second. On with `?fps=1` in the URL or the advanced setting
// `debug.fpsOverlay`; off by default, and when off there is no element and no loop.

/** Is the overlay wanted, given location.search and the effective settings? */
export function fpsWanted(search, settings) {
  return new URLSearchParams(search || '').get('fps') === '1' || settings?.debug?.fpsOverlay === true;
}

const STYLE = 'position:fixed;left:4px;bottom:4px;z-index:9999;pointer-events:none;'
  + 'font:12px/1.2 monospace;padding:2px 6px;border-radius:4px;background:rgba(0,0,0,.6);color:#0f0';

export function createFpsOverlay({
  doc = document,
  raf = (fn) => requestAnimationFrame(fn),
  caf = (id) => cancelAnimationFrame(id),
} = {}) {
  let el = null;
  let req = null;
  let start = null;
  let frames = 0;

  function tick(t) {
    req = raf(tick);
    if (start === null) {
      start = t;
      return;
    }
    frames += 1;
    if (t - start >= 1000) {
      el.textContent = `${Math.round((frames * 1000) / (t - start))} fps`;
      start = t;
      frames = 0;
    }
  }

  function set(on) {
    if (on && !el) {
      el = doc.createElement('div');
      el.className = 'fps-overlay';
      el.style.cssText = STYLE;
      el.textContent = '… fps';
      doc.body.appendChild(el);
      start = null;
      frames = 0;
      req = raf(tick);
    } else if (!on && el) {
      caf(req);
      req = null;
      el.parentNode?.removeChild(el);
      el = null;
    }
  }

  return { set };
}

// Layout edit mode (the `{"edit": "card"}` action, a long-press by default): the card
// gets a frame with four draggable edges (resize) and two buttons on its top edge:
// ✥ (hold and drag to move; dropping on a card swaps them, see
// settings.layoutEdit.collision) and ⋯ (the card's sheet). Every change saves the
// dashboard's layout for the current orientation at once. A tap outside the card ends
// edit mode. Geometry lives in editlayout.js (pure, unit-tested); this is the DOM.
//
// While ✥ is dragged, a dashed outline (.edit-snap) shows the place the card will drop
// into. A resize edge stops at a neighbour or the grid's edge (resizeClamped).
//
// The frame, its edges, the snap outline and the scrim are chrome ([data-chrome]): the gesture recogniser
// ignores them, and touch-action: none keeps the browser from panning mid-drag.
import { cellAt, snapCorner, resizeClamped, movePlace, layoutFromRects } from './editlayout.js';

const EDGES = ['top', 'right', 'bottom', 'left'];


function mk(tag, cls, text) {
  const e = document.createElement(tag);
  e.className = cls;
  e.setAttribute('data-chrome', 'edit');
  if (text) e.textContent = text;
  return e;
}

/**
 * createEditMode({store, send, toast, grid, cardEl, openSheet, currentDashboard})
 *   send(method, path, body) -> Promise (the API); cardEl(id) -> the card element;
 *   openSheet(id) opens the card sheet; currentDashboard() -> the shown dashboard id.
 * -> {enter(id), exit(), active() -> id | null, sync(), reapply()}
 */
export function createEditMode({ store, send, toast, grid, cardEl, openSheet, currentDashboard }) {
  const scrim = mk('div', 'edit-scrim');
  const frame = mk('div', 'edit-frame');
  const edges = EDGES.map((side) => {
    const e = mk('div', `edit-edge edge-${side}`);
    e.dataset.edge = side;
    return e;
  });
  const tools = mk('div', 'edit-tools');
  const moveBtn = mk('button', 'edit-move', '✥'); // ✥
  const ctxBtn = mk('button', 'edit-ctx', '⋯'); // ⋯
  moveBtn.type = ctxBtn.type = 'button';
  moveBtn.setAttribute('aria-label', 'Move card');
  ctxBtn.setAttribute('aria-label', 'Card actions');
  tools.append(moveBtn, ctxBtn);
  frame.append(...edges, tools);
  const snap = mk('div', 'edit-snap');
  scrim.hidden = frame.hidden = snap.hidden = true;
  document.body.append(scrim, snap, frame);

  let id = null; // the card being edited
  let state = null; // {dashId, orientation, grid, place, dash}
  let drag = null;

  const settings = () => store.get('config.settings') || {};

  /** The grid's box for editlayout.js: its rect, padding, and the cards' margin. */
  function box() {
    const r = grid.getBoundingClientRect();
    const cs = getComputedStyle(grid);
    const card = grid.querySelector(':scope > .card:not(.focused)');
    const margin = card ? parseFloat(getComputedStyle(card).marginLeft) || 0 : 0;
    return { left: r.left, top: r.top, width: r.width, height: r.height, pad: parseFloat(cs.paddingLeft) || 0, margin };
  }

  /** Show the snap outline over place p ([col, row, colspan, rowspan]); null hides it. */
  function showSnap(p, bad) {
    if (!p) {
      snap.hidden = true;
      return;
    }
    const b = box();
    const cw = (b.width - 2 * b.pad) / state.grid[0];
    const ch = (b.height - 2 * b.pad) / state.grid[1];
    Object.assign(snap.style, {
      left: `${b.left + b.pad + p[0] * cw + b.margin}px`,
      top: `${b.top + b.pad + p[1] * ch + b.margin}px`,
      width: `${Math.max(0, p[2] * cw - 2 * b.margin)}px`,
      height: `${Math.max(0, p[3] * ch - 2 * b.margin)}px`,
    });
    snap.classList.toggle('bad', !!bad);
    snap.hidden = false;
  }

  /** The layout being edited: the dashboard's, or one made from the cards on screen. */
  function load() {
    const dashId = currentDashboard();
    const dash = store.get(`config.dashboards.${dashId}`);
    if (!dash) return null;
    const orientation = store.context().orientation;
    const lay = dash.layouts && dash.layouts[orientation];
    if (lay && Array.isArray(lay.grid) && lay.place) {
      return { dashId, dash, orientation, grid: lay.grid, place: { ...lay.place } };
    }
    // Autoflow: freeze what the screen shows into a layout first.
    const rects = {};
    for (const cid of dash.cards || []) {
      const el = cardEl(cid);
      if (el && !el.hidden) rects[cid] = el.getBoundingClientRect();
    }
    const cols = getComputedStyle(grid).gridTemplateColumns.split(' ').filter(Boolean).length || 1;
    const made = layoutFromRects(rects, box(), cols);
    return { dashId, dash, orientation, grid: made.grid, place: made.place };
  }

  function place(el, p) {
    el.style.gridColumn = `${p[0] + 1} / span ${p[2]}`;
    el.style.gridRow = `${p[1] + 1} / span ${p[3]}`;
  }

  function applyAll(p) {
    if (state.grid) {
      grid.classList.remove('autoflow');
      grid.style.gridTemplateColumns = `repeat(${state.grid[0]}, minmax(0, 1fr))`;
      grid.style.gridTemplateRows = `repeat(${state.grid[1]}, minmax(0, 1fr))`;
    }
    for (const [cid, pl] of Object.entries(p)) {
      const el = cardEl(cid);
      if (el) place(el, pl);
    }
  }

  /** Put the frame over the card (after layout changes, scrolls, rotation). */
  function sync() {
    // Mid-move the card and frame share a transform; re-measuring the (moved) card here
    // would add the offset twice and throw the frame off the card.
    if (!id || (drag && drag.kind === 'move')) return;
    const el = cardEl(id);
    if (!el) return exit();
    const r = el.getBoundingClientRect();
    Object.assign(frame.style, { left: `${r.left}px`, top: `${r.top}px`, width: `${r.width}px`, height: `${r.height}px` });
  }

  /**
   * After the app re-rendered the grid from the stored layout (any config or screen
   * event does): a resize in progress puts its placement back, so the dragged edge
   * doesn't jump to the stored size until the next pointermove. Synchronous, so nothing
   * is painted in between. (A move only transforms the card; its place is the stored one.)
   */
  function reapply() {
    if (id && state && drag && drag.kind === 'resize') applyAll(drag.next || drag.start);
  }

  async function save(next) {
    const lay = { grid: state.grid, place: next };
    const dash = { ...state.dash, layouts: { ...(state.dash.layouts || {}), [state.orientation]: lay } };
    const before = state.dash;
    state.dash = dash;
    state.place = { ...next };
    store.set(`config.dashboards.${state.dashId}`, dash); // render now; the server echoes it
    try {
      await send('PUT', `/api/config/dashboards/${encodeURIComponent(state.dashId)}`, dash);
    } catch (e) {
      store.set(`config.dashboards.${state.dashId}`, before);
      state.dash = before;
      toast(`layout not saved: ${e && e.message ? e.message : e}`);
    }
  }

  function enter(cardId) {
    if (settings().layoutEdit?.enabled === false) return toast('layout editing is off (settings: layoutEdit)');
    const s = load();
    if (!s || !(cardId in s.place)) return toast('this card has no place on the dashboard');
    id = cardId;
    state = s;
    applyAll(state.place);
    document.body.classList.add('editing');
    for (const el of document.querySelectorAll('.card.edit-target')) el.classList.remove('edit-target');
    cardEl(id)?.classList.add('edit-target');
    scrim.hidden = frame.hidden = false;
    requestAnimationFrame(sync);
  }

  function exit() {
    if (!id) return;
    cardEl(id)?.classList.remove('edit-target');
    id = null;
    state = null;
    drag = null;
    frame.classList.remove('bad', 'moving');
    scrim.hidden = frame.hidden = snap.hidden = true;
    document.body.classList.remove('editing');
  }

  // On the K88's WebView, touch-action: none on these handles is not enough: the
  // browser still starts a scroll after ~10 px and cancels the pointer (seen on the
  // device, 2026-12-04; desktop Chromium doesn't). A non-passive touch listener that
  // calls preventDefault() makes the browser ask the page first, and keeps the drag.
  const holdTouch = (e) => {
    if (id && e.cancelable) e.preventDefault();
  };
  for (const el of [...edges, moveBtn]) {
    el.addEventListener('touchstart', holdTouch, { passive: false });
    el.addEventListener('touchmove', holdTouch, { passive: false });
  }

  // ---- resize: drag an edge -----------------------------------------------------
  for (const e of edges) {
    e.addEventListener('pointerdown', (ev) => {
      if (!id) return;
      ev.preventDefault();
      e.setPointerCapture(ev.pointerId);
      drag = { kind: 'resize', edge: e.dataset.edge, pointer: ev.pointerId, start: { ...state.place }, next: null };
    });
    e.addEventListener('pointermove', (ev) => {
      if (!drag || drag.kind !== 'resize' || ev.pointerId !== drag.pointer) return;
      const cell = cellAt(ev.clientX, ev.clientY, box(), state.grid);
      // Clamped: past a neighbour or the grid's edge the edge stops there (it used to
      // snap back to the start size, which flickered as the finger jittered).
      drag.next = resizeClamped(drag.start, state.grid, id, drag.edge, cell);
      frame.classList.toggle('bad', !drag.next);
      applyAll(drag.next || drag.start);
      sync();
    });
    const end = (ev) => {
      if (!drag || drag.kind !== 'resize' || ev.pointerId !== drag.pointer) return;
      const { next, start } = drag;
      drag = null;
      frame.classList.remove('bad');
      const changed = next && JSON.stringify(next[id]) !== JSON.stringify(start[id]);
      if (changed) save(next);
      else applyAll(start);
      requestAnimationFrame(sync);
    };
    e.addEventListener('pointerup', end);
    e.addEventListener('pointercancel', end);
  }

  // ---- move: hold and drag ✥ ----------------------------------------------------
  moveBtn.addEventListener('pointerdown', (ev) => {
    if (!id) return;
    ev.preventDefault();
    moveBtn.setPointerCapture(ev.pointerId);
    const r = cardEl(id).getBoundingClientRect();
    drag = { kind: 'move', pointer: ev.pointerId, x0: ev.clientX, y0: ev.clientY, rect: r, next: null };
    frame.classList.add('moving');
    cardEl(id).classList.add('edit-moving');
  });
  moveBtn.addEventListener('pointermove', (ev) => {
    if (!drag || drag.kind !== 'move' || ev.pointerId !== drag.pointer) return;
    const dx = ev.clientX - drag.x0;
    const dy = ev.clientY - drag.y0;
    const t = `translate(${dx}px, ${dy}px)`;
    cardEl(id).style.transform = t;
    frame.style.transform = t;
    // Where the card lands: its top-left corner (outside its margin, on the track lines)
    // snapped to the nearest track boundary, kept inside the grid.
    const b = box();
    const cur = state.place[id];
    const cell = snapCorner(drag.rect.left - b.margin + dx, drag.rect.top - b.margin + dy, b, state.grid, [cur[2], cur[3]]);
    drag.next = movePlace(state.place, state.grid, id, cell, settings().layoutEdit?.collision || 'swap');
    const bad = !drag.next && (cell.col !== cur[0] || cell.row !== cur[1]);
    frame.classList.toggle('bad', bad);
    showSnap(drag.next ? drag.next[id] : [cell.col, cell.row, cur[2], cur[3]], bad);
  });
  const endMove = (ev) => {
    if (!drag || drag.kind !== 'move' || ev.pointerId !== drag.pointer) return;
    const { next } = drag;
    drag = null;
    const el = cardEl(id);
    el.style.transform = '';
    el.classList.remove('edit-moving');
    frame.style.transform = '';
    frame.classList.remove('moving', 'bad');
    snap.hidden = true;
    if (next) {
      applyAll(next);
      save(next);
    }
    requestAnimationFrame(sync);
  };
  moveBtn.addEventListener('pointerup', endMove);
  moveBtn.addEventListener('pointercancel', endMove);

  // ---- ⋯ and leaving ------------------------------------------------------------
  ctxBtn.addEventListener('click', () => {
    const cid = id;
    exit();
    if (cid) openSheet(cid);
  });
  // A tap on the scrim leaves (pointer events, not click: a click is not always
  // synthesised after the pointer captures used by the drags).
  let scrimDown = null;
  scrim.addEventListener('pointerdown', (ev) => (scrimDown = { x: ev.clientX, y: ev.clientY }));
  scrim.addEventListener('pointerup', (ev) => {
    if (scrimDown && Math.hypot(ev.clientX - scrimDown.x, ev.clientY - scrimDown.y) < 12) exit();
    scrimDown = null;
  });
  window.addEventListener('resize', () => requestAnimationFrame(sync));

  return { enter, exit, sync, reapply, active: () => id };
}

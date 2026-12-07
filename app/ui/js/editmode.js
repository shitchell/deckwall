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
// Long-press then drag: when edit mode is entered by a long-press whose finger is still
// down (enter(id, {pointerId, x, y})), that finger moves the card as ✥ does, once it has
// moved TAP_SLOP_PX from where it was when the long-press fired (x, y: the gesture's
// cx, cy); lifted without moving, it is plain edit mode. Both use beginMove.
//
// The app re-renders the grid from the stored layout on any config or screen event;
// reapply() puts the edited layout back (an autoflow dashboard's frozen layout exists
// only here until its first save), and leaves edit mode after a rotation.
//
// The frame, its edges, the snap outline and the scrim are chrome ([data-chrome]): the gesture recogniser
// ignores them, and touch-action: none keeps the browser from panning mid-drag.
import { cellAt, moveDrop, resizeClamped, layoutFromRects } from './editlayout.js';
import { TAP_SLOP_PX } from './gestures.js';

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
 * -> {enter(id, handoff?), exit(), active() -> id | null, sync(), reapply()}
 *   handoff {pointerId, x, y}: a pointer still down (a long-press; x, y = where it is
 *   now) that drags the card if it moves on.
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

  /**
   * The grid's box for editlayout.js: its rect, padding, and the cards' margin. The margin
   * equals the padding by construction (both --gap / 2, both 0 when bare: base.css), so
   * it isn't read from a card, whose own inline margin would skew every snap. It forces
   * a style recalc, so a drag measures it once (drag.box) and reuses it.
   */
  function box() {
    const r = grid.getBoundingClientRect();
    const pad = parseFloat(getComputedStyle(grid).paddingLeft) || 0;
    return { left: r.left, top: r.top, width: r.width, height: r.height, pad, margin: pad };
  }

  /** Show the snap outline over place p ([col, row, colspan, rowspan]) in box b; null hides it. */
  function showSnap(p, bad, b) {
    if (!p) {
      snap.hidden = true;
      return;
    }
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

  // Room the ✥ / ⋯ tools need above the frame (chrome.css .edit-tools: 44 px buttons
  // centred on the top edge); a frame nearer the viewport's top gets them inside.
  const TOOLS_ROOM_PX = 24;

  /** Put the frame over the card (after layout changes, scrolls, rotation). */
  function sync() {
    // Mid-move the card and frame share a transform; re-measuring the (moved) card here
    // would add the offset twice and throw the frame off the card.
    if (!id || (drag && drag.kind === 'move' && !drag.pending)) return;
    const el = cardEl(id);
    if (!el) return exit();
    const r = el.getBoundingClientRect();
    Object.assign(frame.style, { left: `${r.left}px`, top: `${r.top}px`, width: `${r.width}px`, height: `${r.height}px` });
    frame.classList.toggle('tools-inside', r.top < TOOLS_ROOM_PX);
  }

  /**
   * After the app re-rendered the grid from the stored layout (any config or screen
   * event does): put the edited placement back, grid template included. A resize in
   * progress shows its own placement, so the dragged edge doesn't jump to the stored
   * size until the next pointermove; otherwise the edited layout (state.place, which
   * save() keeps equal to what was saved). That matters for an autoflow dashboard before
   * its first save: its frozen layout exists only here, and the re-render restores
   * autoflow, which would shift a card being moved (a transform from its base place)
   * under the finger. Synchronous, so nothing is painted in between.
   * After a rotation the layout being edited is the other orientation's: leave edit mode.
   */
  function reapply() {
    if (!id || !state) return;
    if (store.context().orientation !== state.orientation) return exit();
    applyAll(drag && drag.kind === 'resize' ? drag.next || drag.start : state.place);
  }

  async function save(next) {
    const st = state;
    const lay = { grid: st.grid, place: next };
    const dash = { ...st.dash, layouts: { ...(st.dash.layouts || {}), [st.orientation]: lay } };
    const before = st.dash;
    const prevPlace = st.place;
    st.dash = dash;
    st.place = { ...next };
    store.set(`config.dashboards.${st.dashId}`, dash); // render now; the server echoes it
    try {
      await send('PUT', `/api/config/dashboards/${encodeURIComponent(st.dashId)}`, dash);
    } catch (e) {
      // Back to the saved layout, the editor's copy too: else the re-render (reapply)
      // would show the unsaved layout and a later save would persist it.
      st.dash = before;
      st.place = prevPlace;
      store.set(`config.dashboards.${st.dashId}`, before);
      toast(`layout not saved: ${e && e.message ? e.message : e}`);
    }
  }

  function enter(cardId, handoff) {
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
    if (handoff && handoff.pointerId != null) {
      sync(); // now: a move drag stops sync() until it ends
      beginMove(handoff.pointerId, handoff.x, handoff.y, true);
    }
    requestAnimationFrame(sync);
  }

  function exit() {
    if (!id) return;
    if (drag && drag.kind === 'move') stopMove();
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
  // A long-press drag starts on the card itself (a pan-y area, maybe a scrolling body),
  // so the grid needs the same. Chromium picks a touch sequence's blocking listeners when
  // it starts, so this one is always there and only checks a flag.
  grid.addEventListener('touchmove', (e) => {
    if (drag && drag.handoff && e.cancelable) e.preventDefault();
  }, { passive: false });

  // ---- resize: drag an edge -----------------------------------------------------
  for (const e of edges) {
    e.addEventListener('pointerdown', (ev) => {
      if (!id) return;
      ev.preventDefault();
      if (drag && drag.kind === 'move') stopMove(); // a second finger: the new drag wins
      e.setPointerCapture(ev.pointerId);
      drag = { kind: 'resize', edge: e.dataset.edge, pointer: ev.pointerId, start: { ...state.place }, next: null, box: box() };
    });
    e.addEventListener('pointermove', (ev) => {
      if (!drag || drag.kind !== 'resize' || ev.pointerId !== drag.pointer) return;
      const cell = cellAt(ev.clientX, ev.clientY, drag.box, state.grid);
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

  // ---- move: hold and drag ✥, or a long-press that drags on ---------------------
  /**
   * Start a move drag for pointer `pointer`, which went down at (x0, y0). `handoff`: the
   * pointer came from a long-press on the card (not ✥): it is followed at the document,
   * and the card only starts moving once the finger has moved TAP_SLOP_PX.
   */
  function beginMove(pointer, x0, y0, handoff = false) {
    const r = cardEl(id).getBoundingClientRect();
    // The grid doesn't move during a drag: measure it once (box() forces a style recalc).
    drag = { kind: 'move', pointer, x0, y0, rect: r, box: box(), next: null, pending: handoff, handoff };
    if (handoff) {
      document.addEventListener('pointermove', moveTo);
      document.addEventListener('pointerup', endMove);
      document.addEventListener('pointercancel', endMove);
    } else startMoving();
  }

  function startMoving() {
    drag.pending = false;
    frame.classList.add('moving');
    cardEl(id).classList.add('edit-moving');
  }

  function moveTo(ev) {
    if (!drag || drag.kind !== 'move' || ev.pointerId !== drag.pointer) return;
    // A mouse released where we never heard it (outside the window): drop here.
    if (ev.pointerType === 'mouse' && !(ev.buttons & 1)) return endMove(ev);
    const dx = ev.clientX - drag.x0;
    const dy = ev.clientY - drag.y0;
    if (drag.pending) {
      if (Math.hypot(dx, dy) < TAP_SLOP_PX) return;
      startMoving();
    }
    const t = `translate(${dx}px, ${dy}px)`;
    cardEl(id).style.transform = t;
    frame.style.transform = t;
    const d = moveDrop({
      place: state.place, grid: state.grid, id, rect: drag.rect, dx, dy, box: drag.box,
      collision: settings().layoutEdit?.collision || 'swap',
    });
    drag.next = d.next;
    frame.classList.toggle('bad', d.bad);
    showSnap(d.preview, d.bad, drag.box);
  }

  /** Undo a move drag's visuals and listeners. -> the drag that was in progress. */
  function stopMove() {
    const was = drag;
    drag = null;
    if (was.handoff) {
      document.removeEventListener('pointermove', moveTo);
      document.removeEventListener('pointerup', endMove);
      document.removeEventListener('pointercancel', endMove);
    }
    const el = cardEl(id);
    if (el) {
      el.style.transform = '';
      el.classList.remove('edit-moving');
    }
    frame.style.transform = '';
    frame.classList.remove('moving', 'bad');
    snap.hidden = true;
    return was;
  }

  function endMove(ev) {
    if (!drag || drag.kind !== 'move' || ev.pointerId !== drag.pointer) return;
    const { next } = stopMove();
    if (next && ev.type !== 'pointercancel') {
      applyAll(next);
      save(next);
    }
    requestAnimationFrame(sync);
  }

  moveBtn.addEventListener('pointerdown', (ev) => {
    if (!id) return;
    ev.preventDefault();
    if (drag && drag.kind === 'move') stopMove();
    moveBtn.setPointerCapture(ev.pointerId);
    beginMove(ev.pointerId, ev.clientX, ev.clientY);
  });
  moveBtn.addEventListener('pointermove', moveTo);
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
  // A rotation is also caught by reapply() (the app re-renders for it); this covers a
  // resize that changes the orientation before the client state does.
  window.addEventListener('resize', () => requestAnimationFrame(() => {
    if (id && state && store.context().orientation !== state.orientation) exit();
    else sync();
  }));

  return { enter, exit, sync, reapply, active: () => id };
}

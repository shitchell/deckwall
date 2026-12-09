// Layout edit mode (the `{"edit": "card"}` action, a long-press by default): the card
// gets a frame with four draggable edges (resize) and two buttons on its top edge:
// ✥ (hold and drag to move; dropping on a card swaps them, see
// settings.layoutEdit.collision) and ⋯ (the card's sheet). Every change saves the
// dashboard's layout for the current orientation at once. A tap on another card selects
// it; a tap on empty space or the toolbar's Done ends edit mode. Geometry lives in
// editlayout.js (pure, unit-tested); this is the DOM.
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
//
// The toolbar (.edit-bar, at the bottom; at the top when the edited card is under it)
// is for the whole dashboard, so edit mode can also run with no card selected
// (enter(null): the drawer's "Edit layout"). Its buttons:
//   Cards (n)  the tray of the dashboard's cards with no place in this orientation; tap a
//              card to put it at the first free spot (editlayout.js firstFree) at its
//              natural size (naturalSpan), or drag it onto the grid (placeAt). It opens
//              by itself when there are unplaced cards.
//   Grid c×r   column and row steppers. Places are kept; new tracks go at the right and
//              bottom; a shrink that would cut a card is refused (resizeGrid).
//   Remove     takes the selected card off this layout (its place is deleted; it stays
//              in the dashboard's cards and comes back in the tray).
//   Auto… / Create layout   with a saved layout: an in-page prompt, then delete
//              layouts[orientation] (the dashboard autoflows; edit mode ends). On
//              autoflow: save the layout frozen from the screen now (it is otherwise
//              saved by the first change).
//   Done       leaves edit mode.
// A tap on a card (through the scrim) selects it; a tap on empty space leaves.
import {
  cellAt, moveDrop, resizeClamped, layoutFromRects, cardAt, naturalSpan, firstFree, placeAt, resizeGrid, cleanPlace,
  validPlace,
} from './editlayout.js';
import { TAP_SLOP_PX } from './gestures.js';

const EDGES = ['top', 'right', 'bottom', 'left'];


function mk(tag, cls, text) {
  const e = document.createElement(tag);
  e.className = cls;
  e.setAttribute('data-chrome', 'edit');
  if (text) e.textContent = text;
  return e;
}

function btn(cls, text, label) {
  const b = mk('button', cls, text);
  b.type = 'button';
  if (label) b.setAttribute('aria-label', label);
  return b;
}

/**
 * createEditMode({store, send, toast, grid, cardEl, openSheet, currentDashboard})
 *   send(method, path, body) -> Promise (the API); cardEl(id) -> the card element;
 *   openSheet(id) opens the card sheet; currentDashboard() -> the shown dashboard id.
 * -> {enter(id | null, handoff?), exit(), active() -> selected card id | null,
 *     editing() -> bool, sync(), reapply()}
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
  // The toolbar: a panel (tray, grid steppers or the automatic-layout prompt) over a row
  // of buttons.
  const bar = mk('div', 'edit-bar');
  bar.setAttribute('role', 'toolbar');
  bar.setAttribute('aria-label', 'Layout');
  const panel = mk('div', 'edit-panel');
  const row = mk('div', 'edit-bar-row');
  const trayBtn = btn('edit-tray-btn', 'Cards');
  const gridBtn = btn('edit-grid-btn', 'Grid');
  const removeBtn = btn('edit-remove', 'Remove', 'Remove from this layout');
  const autoBtn = btn('edit-auto-btn', 'Auto…');
  const doneBtn = btn('edit-done', 'Done', 'Done editing the layout');
  row.append(trayBtn, gridBtn, removeBtn, autoBtn, doneBtn);
  bar.append(panel, row);
  scrim.hidden = frame.hidden = snap.hidden = bar.hidden = panel.hidden = true;
  document.body.append(scrim, snap, frame, bar);

  let on = false; // edit mode is open
  let id = null; // the selected card (framed), or null
  let state = null; // {dashId, orientation, grid, place, extra, saved, dash, confirmed}
  let drag = null;
  let open = null; // the toolbar's open panel: 'tray' | 'grid' | 'auto' | null
  let panelKey = null; // what the panel shows (rebuilt only when it changes)
  let tray = null; // a tray card being placed: {cid, pointer, x0, y0, moved, box, size, at}
  let pendingSelect = null; // a card just placed: select it once it is rendered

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
    const ids = Array.isArray(dash.cards) ? dash.cards : [];
    if (lay && Array.isArray(lay.grid) && lay.grid.length === 2 && lay.grid.every((n) => Number.isInteger(n) && n > 0)) {
      // The cards' drawable places; the places of ids not in `cards` are kept as they
      // are (saved back) but not edited: the tray lists them as Missing.
      const stored = lay.place && typeof lay.place === 'object' ? lay.place : {};
      const extra = {};
      for (const k of Object.keys(stored)) if (!ids.includes(k)) extra[k] = stored[k];
      const st = { dashId, dash, orientation, grid: lay.grid, place: cleanPlace(stored, lay.grid, ids), extra, saved: true };
      st.confirmed = snapshot(st, lay); // what the server has: a failed save goes back to it
      return st;
    }
    // Autoflow: freeze what the screen shows into a layout first.
    const rects = {};
    for (const cid of dash.cards || []) {
      const el = cardEl(cid);
      if (el && !el.hidden) rects[cid] = el.getBoundingClientRect();
    }
    const cols = getComputedStyle(grid).gridTemplateColumns.split(' ').filter(Boolean).length || 1;
    const made = layoutFromRects(rects, box(), cols);
    const st = { dashId, dash, orientation, grid: made.grid, place: made.place, extra: {}, saved: false };
    st.confirmed = snapshot(st, undefined);
    return st;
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

  /**
   * Which side the toolbar goes: the user's flip (a tap on its empty strip) until the
   * selection changes; else, with a card selected, the top when that card reaches under
   * the toolbar and has room above it; with none, the side with fewer cards under it.
   */
  let manualTop = null;
  function barOnTop() {
    if (manualTop !== null) return manualTop;
    const h = bar.getBoundingClientRect().height;
    const H = window.innerHeight;
    if (id) {
      const r = cardEl(id).getBoundingClientRect();
      return r.bottom > H - h && r.top > h + TOOLS_ROOM_PX;
    }
    let top = 0;
    let bottom = 0;
    for (const cid of Object.keys(state ? state.place : {})) {
      const el = cardEl(cid);
      if (!el || el.hidden) continue;
      const r = el.getBoundingClientRect();
      if (r.top < h) top += 1;
      if (r.bottom > H - h) bottom += 1;
    }
    return top < bottom;
  }

  /** Put the frame over the card (after layout changes, scrolls, rotation), and the toolbar out of its way. */
  function sync() {
    if (!on) return;
    // Mid-move the card and frame share a transform; re-measuring the (moved) card here
    // would add the offset twice and throw the frame off the card.
    if (drag && drag.kind === 'move' && !drag.pending) return;
    if (id) {
      const el = cardEl(id);
      if (!el) return select(null);
      const r = el.getBoundingClientRect();
      Object.assign(frame.style, { left: `${r.left}px`, top: `${r.top}px`, width: `${r.width}px`, height: `${r.height}px` });
      frame.classList.toggle('tools-inside', r.top < TOOLS_ROOM_PX);
    }
    bar.classList.toggle('top', barOnTop());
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
   * After a rotation the layout being edited is the other orientation's, and after a
   * dashboard switch another dashboard's: leave edit mode.
   * The rest of the dashboard (its cards, the other orientation's layout: changed in
   * /settings or on another screen) is the store's; this orientation's layout is the
   * editor's (every PUT is built from the store's dashboard, replacing only it). A card
   * gone from `cards` keeps its place as a Missing one; a card back in `cards` gets its
   * old place back when that is free, else it is in the tray. A selected card no longer
   * drawn is deselected; a card just placed from the tray is selected once drawn.
   */
  function reapply() {
    if (!on || !state) return;
    if (store.context().orientation !== state.orientation || currentDashboard() !== state.dashId) return exit();
    const cur = store.get(`config.dashboards.${state.dashId}`);
    if (cur && cur !== state.dash) {
      state.dash = cur;
      const ids = Array.isArray(cur.cards) ? cur.cards : [];
      for (const k of Object.keys(state.place)) {
        if (!ids.includes(k)) {
          state.extra[k] = state.place[k];
          delete state.place[k];
        }
      }
      for (const k of Object.keys(state.extra)) {
        if (!ids.includes(k)) continue;
        const q = cleanPlace({ [k]: state.extra[k] }, state.grid, [k])[k];
        delete state.extra[k];
        if (q && validPlace({ ...state.place, [k]: q }, state.grid)) state.place[k] = q;
      }
    }
    applyAll(drag && drag.kind === 'resize' ? drag.next || drag.start : state.place);
    if (id && !cardEl(id)) select(null);
    if (pendingSelect && cardEl(pendingSelect) && !drag) {
      const cid = pendingSelect;
      pendingSelect = null;
      if (cid in state.place) select(cid);
    }
    renderBar();
  }

  // ---- saving -----------------------------------------------------------------------
  // Saves are optimistic (the editor and the store change at once) and sent one at a
  // time, in order (settings.js enqueue does the same). A failed PUT puts the editor and
  // the store back to the last layout the server confirmed (st.confirmed), and the saves
  // queued behind it, which were built on the failed one, are dropped (gen).
  let queue = Promise.resolve();
  let gen = 0;

  const dashPath = (st) => `config.dashboards.${st.dashId}`;

  /** `dash` with layouts[o] = lay (null / undefined: deleted; no layouts left: no key). */
  function withLayout(dash, o, lay) {
    const layouts = { ...((dash && dash.layouts) || {}) };
    if (lay) layouts[o] = lay;
    else delete layouts[o];
    const out = { ...dash, layouts };
    if (!Object.keys(layouts).length) delete out.layouts;
    return out;
  }

  const snapshot = (st, lay) => ({ place: { ...st.place }, grid: st.grid, saved: st.saved, extra: { ...st.extra }, lay });

  /**
   * Save this orientation's layout `lay` (null: delete it) for editor state `st`, after
   * `apply(st)` changed it. -> Promise<true when the server took it>.
   */
  function persist(st, lay, apply = () => {}) {
    apply(st);
    const snap = snapshot(st, lay);
    const mine = gen;
    store.set(dashPath(st), withLayout(store.get(dashPath(st)) || st.dash, st.orientation, lay)); // render now
    if (state === st) renderBar();
    const job = queue.then(async () => {
      if (mine !== gen) return false; // built on a save that failed
      // From the store's dashboard now: other screens' changes (cards, the other
      // orientation) are kept; only this orientation's layout is ours.
      const body = withLayout(store.get(dashPath(st)) || st.dash, st.orientation, lay);
      try {
        await send('PUT', `/api/config/dashboards/${encodeURIComponent(st.dashId)}`, body);
        st.confirmed = snap;
        return true;
      } catch (e) {
        gen += 1;
        const c = st.confirmed;
        Object.assign(st, { place: { ...c.place }, grid: c.grid, saved: c.saved, extra: { ...c.extra } });
        store.set(dashPath(st), withLayout(store.get(dashPath(st)) || st.dash, st.orientation, c.lay));
        toast(`layout not saved: ${e && e.message ? e.message : e}`);
        if (state === st) {
          if (id && !(id in st.place)) select(null);
          applyAll(st.place);
          renderBar();
        }
        return false;
      }
    });
    queue = job.catch(() => {});
    return job;
  }

  /** Save the layout `next` (a place map) on grid `g`, with the Missing places `extra`. */
  function save(next, g = state.grid, extra = state.extra) {
    const lay = { grid: g, place: { ...extra, ...next } };
    return persist(state, lay, (s) => {
      s.place = { ...next };
      s.grid = g;
      s.extra = { ...extra };
      s.saved = true;
    });
  }

  /** Select card `cid` (framed, resizable, movable), or none (null). */
  function select(cid) {
    if (id && drag && drag.kind === 'move') stopMove();
    for (const el of document.querySelectorAll('.card.edit-target')) el.classList.remove('edit-target');
    if (id) cardEl(id)?.classList.remove('edit-target');
    id = cid && state && cid in state.place && cardEl(cid) ? cid : null;
    manualTop = null;
    frame.classList.remove('bad', 'moving');
    frame.hidden = !id;
    if (id) cardEl(id).classList.add('edit-target');
    sync();
    renderBar();
  }

  /**
   * Enter edit mode for the shown dashboard, with card `cardId` selected (null: none).
   * The tray opens by itself when some of the dashboard's cards have no place here, or
   * some places are Missing.
   */
  function enter(cardId, handoff) {
    if (settings().layoutEdit?.enabled === false) return toast('layout editing is off (settings: layoutEdit)');
    if (on) exit();
    const s = load();
    if (!s) return toast('no dashboard to edit');
    on = true;
    state = s;
    applyAll(state.place);
    document.body.classList.add('editing');
    scrim.hidden = bar.hidden = false;
    open = unplaced().length || missing().length ? 'tray' : null;
    panelKey = null;
    select(cardId != null && cardId in s.place ? cardId : null);
    if (cardId != null && !id) toast('that card has no place here: place it from the tray');
    if (id && handoff && handoff.pointerId != null) {
      sync(); // now: a move drag stops sync() until it ends
      beginMove(handoff.pointerId, handoff.x, handoff.y, true);
    }
    requestAnimationFrame(sync);
  }

  function exit() {
    if (!on) return;
    if (drag && drag.kind === 'move') stopMove();
    if (tray) endTray(null);
    if (id) cardEl(id)?.classList.remove('edit-target');
    on = false;
    id = null;
    state = null;
    drag = null;
    open = null;
    pendingSelect = null;
    manualTop = null;
    frame.classList.remove('bad', 'moving');
    bar.classList.remove('top', 'dragging');
    scrim.hidden = frame.hidden = snap.hidden = bar.hidden = true;
    document.body.classList.remove('editing');
  }

  // ---- the toolbar ----------------------------------------------------------------
  /** The dashboard's cards (that exist) with no place in the layout being edited. */
  function unplaced() {
    if (!state) return [];
    const cards = store.get('config.cards') || {};
    const ids = Array.isArray(state.dash.cards) ? state.dash.cards : [];
    return ids.filter((cid, i) => cards[cid] && !(cid in state.place) && ids.indexOf(cid) === i);
  }

  /**
   * Places nothing draws: [{cid, why}] for ids not in the dashboard's `cards` (st.extra)
   * and for cards in `cards` whose card was deleted. They still take room (a grid shrink
   * counts them), so the tray lists them, each with a Remove.
   */
  function missing() {
    if (!state) return [];
    const cards = store.get('config.cards') || {};
    const out = Object.keys(state.extra).map((cid) => ({ cid, why: 'not on this dashboard' }));
    for (const cid of Object.keys(state.place)) if (!cards[cid]) out.push({ cid, why: 'its card was deleted' });
    return out;
  }
  const isMissing = (cid) => !!state && (cid in state.extra || !(store.get('config.cards') || {})[cid]);

  const cardTitle = (cid) => {
    const c = store.get(`config.cards.${cid}`);
    return (c && typeof c.title === 'string' && c.title.trim()) || cid;
  };

  /** The panel and button states from `state`, `id` and `open`. */
  function renderBar() {
    if (!on || !state) return;
    const free = unplaced();
    const miss = missing();
    trayBtn.textContent = `Cards ${free.length + miss.length}`;
    trayBtn.setAttribute('aria-label', `Cards not on this layout: ${free.length}${miss.length ? `, missing: ${miss.length}` : ''}`);
    gridBtn.textContent = `Grid ${state.grid[0]}×${state.grid[1]}`;
    gridBtn.setAttribute('aria-label', `Grid size: ${state.grid[0]} columns, ${state.grid[1]} rows`);
    removeBtn.disabled = !id;
    autoBtn.textContent = state.saved ? 'Auto…' : 'Create layout';
    autoBtn.setAttribute('aria-label', state.saved ? 'Use automatic layout' : 'Create a layout');
    trayBtn.classList.toggle('on', open === 'tray');
    gridBtn.classList.toggle('on', open === 'grid');
    autoBtn.classList.toggle('on', open === 'auto');
    if (tray) return; // a tray card is being dragged: its chip must stay
    const key = JSON.stringify([open, open === 'tray' ? [free.map((c) => [c, cardTitle(c)]), miss] : null,
      open === 'grid' ? state.grid : null, state.orientation]);
    if (key === panelKey) return;
    panelKey = key;
    panel.hidden = !open;
    if (open === 'tray') panel.replaceChildren(...trayPanel(free, miss));
    else if (open === 'grid') panel.replaceChildren(...gridPanel());
    else if (open === 'auto') panel.replaceChildren(...autoPanel());
    else panel.replaceChildren();
    requestAnimationFrame(sync); // the toolbar's height changed
  }

  function toggle(which) {
    open = open === which ? null : which;
    renderBar();
  }

  function trayPanel(free, miss) {
    const out = [mk('div', 'edit-panel-title', free.length
      ? 'Not on this layout: tap a card to place it, or drag it onto the grid.'
      : 'Every card of this dashboard is on this layout.')];
    if (free.length) {
      const chips = mk('div', 'edit-chips');
      for (const cid of free) {
        const c = btn('edit-chip', cardTitle(cid), `Place ${cardTitle(cid)}`);
        c.dataset.card = cid;
        c.addEventListener('touchstart', chipTouch, { passive: false });
        c.addEventListener('touchmove', chipTouch, { passive: false });
        c.addEventListener('pointerdown', (ev) => startTray(ev, c, cid));
        c.addEventListener('pointermove', moveTray);
        c.addEventListener('pointerup', (ev) => endTray(ev));
        c.addEventListener('pointercancel', () => endTray(null));
        c.addEventListener('lostpointercapture', () => endTray(null));
        chips.append(c);
      }
      out.push(chips);
    }
    if (miss.length) {
      const box = mk('div', 'edit-missing');
      box.append(mk('div', 'edit-panel-title', 'Missing: places on this layout that nothing draws. They still take room.'));
      for (const { cid, why } of miss) {
        const line = mk('div', 'edit-missing-row');
        const rm = btn('edit-missing-remove', 'Remove', `Remove the place of ${cid}`);
        rm.dataset.card = cid;
        rm.addEventListener('click', () => removeMissing(cid));
        line.append(mk('span', 'edit-missing-name', `${cid} (${why})`), rm);
        box.append(line);
      }
      out.push(box);
    }
    return out;
  }

  function gridPanel() {
    const stepper = (label, axis) => {
      const wrap = mk('div', 'edit-stepper');
      const minus = btn('edit-step', '−', `Fewer ${label.toLowerCase()}`);
      const plus = btn('edit-step', '+', `More ${label.toLowerCase()}`);
      minus.dataset.step = `${axis}-`;
      plus.dataset.step = `${axis}+`;
      minus.addEventListener('click', () => step(axis, -1));
      plus.addEventListener('click', () => step(axis, 1));
      wrap.append(mk('span', 'edit-step-label', label), minus, mk('span', 'edit-step-value', String(state.grid[axis])), plus);
      return wrap;
    };
    return [
      mk('div', 'edit-panel-title', 'New columns and rows are added at the right and bottom; cards keep their cells.'),
      stepper('Columns', 0),
      stepper('Rows', 1),
    ];
  }

  function autoPanel() {
    const box = mk('div', 'edit-confirm');
    box.setAttribute('role', 'alertdialog');
    box.append(mk('div', 'edit-panel-title',
      `Use the automatic layout in ${state.orientation}? This deletes the hand-made ${state.orientation} layout and the cards flow in order. `
      + 'To undo it: Settings → System → Recent changes → Undo newest change, while it is still the newest change.'));
    const actions = mk('div', 'edit-confirm-actions');
    const no = btn('edit-auto-cancel', 'Cancel');
    const yes = btn('edit-auto-yes', 'Use automatic layout');
    no.addEventListener('click', () => toggle('auto'));
    yes.addEventListener('click', useAuto);
    actions.append(no, yes);
    box.append(actions);
    return [box];
  }

  /** Grid steppers: one more or fewer column (axis 0) or row (1). Missing places count. */
  function step(axis, by) {
    if (!state) return;
    const to = [...state.grid];
    to[axis] += by;
    const r = resizeGrid({ ...state.extra, ...state.place }, state.grid, to);
    if (!r.grid) {
      if (r.cut.length) {
        const what = axis === 0 ? 'the last column' : 'the last row';
        const names = r.cut.map((c) => (isMissing(c) ? `${c} (Cards → Missing)` : cardTitle(c)));
        toast(`${names.join(', ')} ${r.cut.length > 1 ? 'use' : 'uses'} ${what}: move, shrink or remove ${r.cut.length > 1 ? 'them' : 'it'} first`);
      }
      return;
    }
    save(state.place, r.grid);
    applyAll(state.place);
    requestAnimationFrame(sync);
  }

  /** Delete this orientation's layout: the dashboard autoflows. Ends edit mode. */
  function useAuto() {
    if (!state) return;
    const st = state;
    exit();
    persist(st, null, (s) => {
      s.saved = false;
    }).then((ok) => ok && toast(`automatic layout (${st.orientation})`));
  }

  function removeSelected() {
    if (!id || !state) return;
    const next = { ...state.place };
    delete next[id];
    select(null);
    open = 'tray';
    save(next);
  }

  /** Delete a Missing place (an id not in cards, or a deleted card's). */
  function removeMissing(cid) {
    if (!state) return;
    const next = { ...state.place };
    const extra = { ...state.extra };
    delete next[cid];
    delete extra[cid];
    save(next, state.grid, extra);
  }

  /** Put tray card `cid` at place `p`, save, and select it once it is drawn. */
  function placeCard(cid, p) {
    pendingSelect = cid;
    if (unplaced().length + missing().length <= 1) open = null;
    save({ ...state.place, [cid]: p });
  }

  /** The grid's unit for naturalSpan: one autoflow cell (--auto-cols, --auto-row + gap). */
  function unitPx(b) {
    const cs = getComputedStyle(document.documentElement);
    const portrait = state.orientation === 'portrait';
    const cols = parseInt(cs.getPropertyValue('--auto-cols'), 10) || (portrait ? 2 : 4);
    const raw = String(cs.getPropertyValue('--auto-row') || '').trim();
    const n = parseFloat(raw);
    let rowPx = (portrait ? 0.22 : 0.3) * window.innerHeight;
    if (Number.isFinite(n) && /vh$/.test(raw)) rowPx = (n / 100) * window.innerHeight;
    else if (Number.isFinite(n) && /px$/.test(raw)) rowPx = n;
    return { w: (b.width - 2 * b.pad) / cols, h: rowPx + 2 * b.margin };
  }

  // A tray card: a tap places it; a drag (once it has moved TAP_SLOP_PX) puts it where it
  // is dropped. When the tray scrolls (more cards than fit), a quick vertical swipe is
  // left to the browser to scroll it; a drag then starts sideways, or after holding the
  // card HOLD_MS. The K88 WebView cancels a pointer the browser pans unless a non-passive
  // touch listener calls preventDefault() (chipTouch), so a drag does that.
  const HOLD_MS = 250;

  function chipTouch(e) {
    if (!on || !e.cancelable || !tray) return;
    if (tray.dragging || (!tray.scrollable && e.type === 'touchmove') || (!tray.scrollable && e.type === 'touchstart')) e.preventDefault();
  }

  function startTray(ev, chip, cid) {
    if (!on || !state || drag || tray) return;
    if (ev.pointerType !== 'touch') ev.preventDefault();
    chip.setPointerCapture(ev.pointerId);
    const b = box();
    const card = store.get(`config.cards.${cid}`) || {};
    tray = {
      cid, pointer: ev.pointerId, x0: ev.clientX, y0: ev.clientY, t0: Date.now(), dragging: false, scroll: false,
      scrollable: panel.scrollHeight > panel.clientHeight + 1, box: b, size: naturalSpan(card.size, state.grid, b, unitPx(b)), at: null,
    };
  }

  function moveTray(ev) {
    if (!tray || ev.pointerId !== tray.pointer || tray.scroll) return;
    if (!tray.dragging) {
      const dx = ev.clientX - tray.x0;
      const dy = ev.clientY - tray.y0;
      if (Math.hypot(dx, dy) < TAP_SLOP_PX) return;
      if (tray.scrollable && Math.abs(dy) > Math.abs(dx) && Date.now() - tray.t0 < HOLD_MS) {
        tray.scroll = true; // the browser scrolls the tray (and cancels this pointer)
        return;
      }
      tray.dragging = true;
      bar.classList.add('dragging');
    }
    // The card is centred on the finger; its top-left snaps to the nearest track line.
    const b = tray.box;
    const [cs, rs] = tray.size;
    const cw = (b.width - 2 * b.pad) / state.grid[0];
    const ch = (b.height - 2 * b.pad) / state.grid[1];
    const corner = cellAt(ev.clientX - ((cs - 1) * cw) / 2, ev.clientY - ((rs - 1) * ch) / 2, b, state.grid);
    tray.at = placeAt(state.place, state.grid, corner, tray.size);
    showSnap(tray.at || [corner.col, corner.row, Math.min(cs, state.grid[0] - corner.col), Math.min(rs, state.grid[1] - corner.row)], !tray.at, b);
  }

  /** A tray drag ends: ev = the pointerup (null: cancelled). A drop on the toolbar cancels. */
  function endTray(ev) {
    const t = tray;
    if (!t || (ev && ev.pointerId !== t.pointer)) return;
    tray = null;
    snap.hidden = true;
    bar.classList.remove('dragging');
    if (!ev || !on || t.scroll) return renderBar();
    if (!t.dragging) {
      const p = firstFree(state.place, state.grid, t.size);
      if (!p) {
        toast('no free space: add rows or columns (Grid) first');
        return renderBar();
      }
      return placeCard(t.cid, p);
    }
    const r = bar.getBoundingClientRect();
    if (ev.clientX >= r.left && ev.clientX <= r.right && ev.clientY >= r.top && ev.clientY <= r.bottom) return renderBar();
    if (!t.at) {
      toast('no room there');
      return renderBar();
    }
    placeCard(t.cid, t.at);
  }

  trayBtn.addEventListener('click', () => toggle('tray'));
  gridBtn.addEventListener('click', () => toggle('grid'));
  autoBtn.addEventListener('click', () => {
    if (!state) return;
    if (state.saved) return toggle('auto');
    const o = state.orientation;
    save(state.place).then((ok) => ok && toast(`layout created (${o})`)); // autoflow: keep the layout frozen from the screen
  });
  removeBtn.addEventListener('click', removeSelected);
  doneBtn.addEventListener('click', exit);
  // A tap on the toolbar's empty strip (not a button) flips it between bottom and top,
  // to reach a card under it.
  bar.addEventListener('pointerup', (ev) => {
    if (!on || (ev.target !== bar && ev.target !== row)) return;
    manualTop = !bar.classList.contains('top');
    bar.classList.toggle('top', manualTop);
  });

  // On the K88's WebView, touch-action: none on these handles is not enough: the
  // browser still starts a scroll after ~10 px and cancels the pointer (seen on the
  // device, 2026-12-04; desktop Chromium doesn't). A non-passive touch listener that
  // calls preventDefault() makes the browser ask the page first, and keeps the drag.
  function holdTouch(e) {
    if (on && e.cancelable) e.preventDefault();
  }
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
  // A tap on the scrim selects the drawn card under it, or leaves over empty space (pointer
  // events, not click: a click is not always synthesised after the pointer captures used
  // by the drags).
  let scrimDown = null;
  scrim.addEventListener('pointerdown', (ev) => (scrimDown = { x: ev.clientX, y: ev.clientY }));
  scrim.addEventListener('pointerup', (ev) => {
    const tap = scrimDown && Math.hypot(ev.clientX - scrimDown.x, ev.clientY - scrimDown.y) < 12;
    scrimDown = null;
    if (!tap || !on) return;
    const hit = state ? cardAt(state.place, cellAt(ev.clientX, ev.clientY, box(), state.grid)) : null;
    if (hit && hit === id) return; // the selected card: nothing (Done or empty space leave)
    const el = hit ? cardEl(hit) : null;
    if (el && !el.hidden) select(hit);
    else exit();
  });
  // A rotation is also caught by reapply() (the app re-renders for it); this covers a
  // resize that changes the orientation before the client state does.
  window.addEventListener('resize', () => requestAnimationFrame(() => {
    if (on && state && store.context().orientation !== state.orientation) exit();
    else sync();
  }));

  return { enter, exit, sync, reapply, active: () => id, editing: () => on };
}

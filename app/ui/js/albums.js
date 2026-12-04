// Albums page: list/create/rename/delete albums, a thumbnail grid (?size=thumb),
// multi-file upload (file picker and drag-and-drop), photo delete and zip download.
// A client of the HTTP API; JSON calls go through api.js, the multipart upload is the
// one request api.js's JSON `send` can't make.
import { url, ApiError } from './api.js';
import { h, flash, showErrors, ensureLogin, withLogin, apiGet, apiSend } from './settings.js';

const enc = (a) => encodeURIComponent(a);
const encPath = (p) => p.split('/').map(encodeURIComponent).join('/');

const main = document.querySelector('main');
let current = null; // selected album name
let pending = null; // an error to show after the next render

// Per-file upload status, kept across re-renders: [{name, state, error?}].
const statusList = h('ul', { class: 'upload-status' });
let statuses = [];

function drawStatus() {
  statusList.replaceChildren(...statuses.map((st) => h('li', {
    class: st.state === 'added' ? 'ok' : st.state === 'failed' ? 'bad' : '',
    text: `${st.name}: ${st.state === 'failed' ? st.error : st.state}`,
  })));
}

/** POST one file. Throws ApiError (401s go through withLogin's login + retry). */
async function postFile(album, file) {
  return withLogin(async () => {
    const fd = new FormData();
    fd.append('file', file, file.name);
    const res = await fetch(url(`/api/albums/${enc(album)}/photos`), { method: 'POST', body: fd, credentials: 'include' });
    const b = await res.json().catch(() => ({}));
    if (!res.ok) {
      const why = b.rejected?.[0]?.error || b.error || `HTTP ${res.status}`;
      throw new ApiError(why, res.status);
    }
    return b;
  });
}

/** Upload files one request each (bounded memory on the tablet), reporting per file. */
async function upload(album, files) {
  statuses = files.map((f) => ({ name: f.name, state: 'waiting' }));
  drawStatus();
  for (const [i, f] of files.entries()) {
    statuses[i].state = 'uploading';
    drawStatus();
    try {
      const b = await postFile(album, f);
      if (b.added?.length) {
        statuses[i].state = 'added';
      } else {
        statuses[i].state = 'failed';
        statuses[i].error = b.rejected?.[0]?.error || 'not added';
      }
    } catch (err) {
      statuses[i].state = 'failed';
      statuses[i].error = err.message;
    }
    drawStatus();
  }
  const bad = statuses.filter((st) => st.state === 'failed').length;
  flash(`added ${files.length - bad} of ${files.length}`, bad > 0);
}

let renderSeq = 0;

/** Re-render from the server. Only the newest call draws; errors become a flash. */
async function render() {
  const my = ++renderSeq;
  try {
    await draw(() => my !== renderSeq);
  } catch (err) {
    if (my === renderSeq) flash(err.message, true);
  }
}

async function draw(stale) {
  const albums = await apiGet('/api/albums');
  if (stale()) return;
  if (current && !albums.some((a) => a.name === current)) current = null;
  if (!current && albums.length) current = albums[0].name;

  const errors = h('div', { class: 'errors' });
  showErrors(errors, pending);
  pending = null;
  // Run an action, then re-render from the server; a failure shows in the new render.
  const guard = (fn) => async (...a) => {
    try {
      await fn(...a);
    } catch (err) {
      pending = err;
    }
    await render();
  };

  const newName = h('input', { class: 'new-album', placeholder: 'new album' });
  const side = h('div', { class: 'col' },
    h('div', { class: 'album-list' }, albums.map((a) => h('button', {
      type: 'button',
      class: a.name === current ? 'active' : '',
      'data-album': a.name,
      onclick: () => { current = a.name; statuses = []; drawStatus(); render(); },
    }, h('span', { text: a.name }), h('span', { class: 'count', text: String(a.count) })))),
    h('div', { class: 'row' }, newName, h('button', {
      type: 'button',
      class: 'create-album',
      text: 'Create',
      onclick: guard(async () => {
        const name = newName.value.trim();
        if (!name) return;
        await apiSend('POST', '/api/albums', { name });
        current = name;
      }),
    })));

  const body = h('div', { class: 'col' });
  main.replaceChildren(side, body);
  if (!current) {
    body.append(h('p', { class: 'hint', text: 'No albums yet: create one.' }), errors);
    return;
  }

  const album = current;
  const photos = await apiGet(`/api/albums/${enc(album)}/photos?recursive=1`);
  if (stale()) return;
  const input = h('input', { type: 'file', multiple: true, accept: 'image/*' });
  input.addEventListener('change', guard(async () => {
    if (input.files.length) await upload(album, [...input.files]);
  }));
  const drop = h('label', { class: 'drop' }, 'Drop photos here, or ', input);
  drop.addEventListener('dragover', (e) => { e.preventDefault(); drop.classList.add('over'); });
  drop.addEventListener('dragleave', () => drop.classList.remove('over'));
  drop.addEventListener('drop', (e) => {
    e.preventDefault();
    drop.classList.remove('over');
    const files = [...(e.dataTransfer?.files || [])];
    if (files.length) guard(() => upload(album, files))();
  });

  body.append(
    h('div', { class: 'row' },
      h('h2', { text: album }),
      h('a', { class: 'button zip', href: url(`/api/albums/${enc(album)}/zip`), download: `${album}.zip`, text: 'Download zip' }),
      h('button', {
        type: 'button',
        text: 'Rename',
        onclick: guard(async () => {
          const name = prompt('New album name', album);
          if (!name || name === album) return;
          await apiSend('PATCH', `/api/albums/${enc(album)}`, { name });
          current = name;
        }),
      }),
      h('button', {
        type: 'button',
        class: 'danger',
        text: 'Delete album',
        onclick: guard(async () => {
          const n = photos.length;
          if (!confirm(n ? `Delete "${album}" and its ${n} photo(s)?` : `Delete "${album}"?`)) return;
          await apiSend('DELETE', `/api/albums/${enc(album)}${n ? '?force=1' : ''}`);
          current = null;
        }),
      })),
    drop,
    statusList,
    errors,
    photos.length
      ? h('div', { class: 'thumbs' }, photos.map((p) => h('figure', { class: 'thumb', 'data-path': p.path },
        h('img', { src: url(`/media/${enc(album)}/${encPath(p.path)}?size=thumb`), alt: p.name, loading: 'lazy' }),
        h('figcaption', { text: p.path }),
        h('button', {
          type: 'button',
          title: 'delete',
          text: '×',
          onclick: guard(async () => {
            if (!confirm(`Delete ${p.path}?`)) return;
            await apiSend('DELETE', `/api/albums/${enc(album)}/photos/${encPath(p.path)}`);
          }),
        }))))
      : h('p', { class: 'hint', text: 'This album is empty.' }));
}

ensureLogin(render)
  .catch((err) => flash(`cannot reach the server: ${err.message}`, true));

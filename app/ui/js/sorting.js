// Row sorting shared by the table/list views and the merge source (spec/sort.md).
// The Python twin is app/sorting.py; both pass spec/sort-vectors.json.
//
// A sort spec is one key or a list of keys: {by: "<dotted key>", desc?: bool, as?: "time"}.
// Later keys break ties; rows that tie on every key keep their source order (the sort
// is stable). Per key, numbers come before strings, and missing, null, bool, non-finite,
// object/array and (with as: "time") unparseable values go last whatever `desc` says.
// Malformed keys are skipped.

const NUM = 0;
const STR = 1;
const REST = 2;

// Strict ISO-8601, the same pattern as app/sorting.py (Date.parse accepts too much, and reads
// an offset-less time as local): the offset is required, never guessed (DECISIONS "No silent UTC").
const ISO = /^(\d{4})-(\d{2})-(\d{2})[Tt ](\d{2}):(\d{2})(?::(\d{2})(?:[.,](\d+))?)?([Zz]|[+-]\d{2}(?::?\d{2})?)$/;

const isNum = (v) => typeof v === 'number' && Number.isFinite(v);
const isPlainObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const own = (o, k) => Object.prototype.hasOwnProperty.call(o, k);

/** Dotted lookup through objects only (never array indexes or prototype names); missing -> undefined. */
export function getPath(obj, dotted) {
  let cur = obj;
  for (const k of String(dotted).split('.')) {
    if (!isPlainObj(cur) || !own(cur, k)) return undefined;
    cur = cur[k];
  }
  return cur;
}

/** An ISO-8601 date-time with an offset, or epoch seconds -> epoch seconds, else null. */
export function parseTime(v) {
  if (isNum(v)) return v;
  if (typeof v !== 'string') return null;
  const m = ISO.exec(v);
  if (!m) return null;
  const [, y, mo, d, hh, mi, ss = '0', frac, off] = m;
  const Y = Number(y), M = Number(mo), D = Number(d), H = Number(hh), MI = Number(mi), S = Number(ss);
  if (Y < 1 || M < 1 || M > 12 || H > 23 || MI > 59 || S > 59 || D < 1) return null; // year 0: Python's datetime has none
  const date = new Date(0);
  date.setUTCFullYear(Y, M - 1, D); // setUTCFullYear: years 0-99 stay literal (Date.UTC maps them to 19xx)
  if (date.getUTCFullYear() !== Y || date.getUTCMonth() !== M - 1 || date.getUTCDate() !== D) return null; // Feb 30
  let shift = 0;
  if (off !== 'Z' && off !== 'z') {
    const oh = Number(off.slice(1, 3));
    const om = Number(off.slice(3).replace(':', '') || 0);
    if (oh > 23 || om > 59) return null;
    shift = (oh * 3600 + om * 60) * (off[0] === '-' ? -1 : 1);
  }
  // Whole seconds first, then the fraction: the same arithmetic as the Python side.
  const whole = date.getTime() / 1000 + H * 3600 + MI * 60 + S - shift;
  return whole + (frac ? parseFloat(`0.${frac}`) : 0);
}

function keysOf(spec) {
  const list = Array.isArray(spec) ? spec : isPlainObj(spec) ? [spec] : [];
  const out = [];
  for (const k of list) {
    if (!isPlainObj(k) || typeof k.by !== 'string' || !k.by) continue;
    if (k.as !== undefined && k.as !== null && k.as !== 'time') continue;
    out.push({ by: k.by, desc: k.desc === true, time: k.as === 'time' });
  }
  return out;
}

function rank(v, time) {
  if (time) {
    const t = parseTime(v);
    return t === null ? [REST, null] : [NUM, t];
  }
  if (isNum(v)) return [NUM, v];
  if (typeof v === 'string') return [STR, v];
  return [REST, null];
}

// By code point, like Python (JS `<` compares UTF-16 units, which puts astral
// characters before U+E000..U+FFFF).
function cmpStr(a, b) {
  const n = Math.min(a.length, b.length);
  for (let i = 0; i < n; i++) {
    const x = a.charCodeAt(i);
    const y = b.charCodeAt(i);
    if (x === y) continue;
    const surr = (c) => c >= 0xd800 && c <= 0xdfff;
    if (surr(x) !== surr(y)) return surr(x) ? 1 : -1; // a surrogate pair is above any BMP unit
    return x < y ? -1 : 1;
  }
  return a.length === b.length ? 0 : a.length < b.length ? -1 : 1;
}

/** The source indexes of `rows` in sorted order (`rows` is untouched). */
export function sortedIndices(rows, spec) {
  if (!Array.isArray(rows)) return [];
  const idx = rows.map((_, i) => i);
  const keys = keysOf(spec);
  if (!keys.length) return idx;
  const ranks = rows.map((r) => keys.map((k) => rank(getPath(r, k.by), k.time)));
  // Array.prototype.sort is stable (V8 7.0+, so Chromium 70+).
  idx.sort((i, j) => {
    for (let n = 0; n < keys.length; n++) {
      const [ca, va] = ranks[i][n];
      const [cb, vb] = ranks[j][n];
      if (ca !== cb) return ca < cb ? -1 : 1; // class order ignores desc
      if (ca === REST) continue;
      const c = ca === STR ? cmpStr(va, vb) : va === vb ? 0 : va < vb ? -1 : 1;
      if (c) return keys[n].desc ? -c : c;
    }
    return 0;
  });
  return idx;
}

/** A sorted copy of `rows` (a new array holding the same row objects). */
export function sortRows(rows, spec) {
  return sortedIndices(rows, spec).map((i) => rows[i]);
}

const SPEC_MSG = 'must be a key {by, desc?, as?} or a non-empty list of them';
const KEY_FIELDS = ['by', 'desc', 'as'];

function keyErrors(k, where) {
  const out = [];
  if (typeof k.by !== 'string' || !k.by) out.push(`${where}.by must be a non-empty string`);
  if (own(k, 'desc') && typeof k.desc !== 'boolean') out.push(`${where}.desc must be a boolean`);
  if (own(k, 'as') && k.as !== 'time') out.push(`${where}.as must be "time"`);
  for (const extra of Object.keys(k).filter((x) => !KEY_FIELDS.includes(x)).sort()) out.push(`${where}: unknown key ${extra}`);
  return out;
}

/** Shape errors for a sort spec ([] when valid). Twin of app/sorting.py sort_errors; vectors "fn": "errors". */
export function sortErrors(spec, where = 'sort') {
  if (isPlainObj(spec)) return keyErrors(spec, where);
  if (!Array.isArray(spec) || !spec.length) return [`${where} ${SPEC_MSG}`];
  const out = [];
  spec.forEach((k, i) => {
    const here = `${where}[${i}]`;
    if (!isPlainObj(k)) out.push(`${here} must be an object {by, desc?, as?}`);
    else out.push(...keyErrors(k, here));
  });
  return out;
}

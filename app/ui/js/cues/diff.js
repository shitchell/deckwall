// The update-cue diff (plan 2026-12-06-claude-status-and-cues, Task C1): what changed
// between a source's previous and next value, as a list of per-row changes that the cue
// rules (cues/rules.js) evaluate. Pure: no DOM, no clock.
import { itemsOf, itemKey, isObj } from '../views/util.js';

const own = (o, k) => Object.prototype.hasOwnProperty.call(o, k);
const missing = (v) => v === null || v === undefined;

// Structural equality over own enumerable keys (JSON-shaped data). NaN equals NaN.
export function deepEqual(a, b) {
  if (Object.is(a, b)) return true;
  if (Array.isArray(a) || Array.isArray(b)) {
    if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false;
    return a.every((v, i) => deepEqual(v, b[i]));
  }
  if (!isObj(a) || !isObj(b)) return false;
  const ka = Object.keys(a);
  if (ka.length !== Object.keys(b).length) return false;
  return ka.every((k) => own(b, k) && deepEqual(a[k], b[k]));
}

// Keys starting with `_` (merge tags such as `_source`) never count.
const visibleKeys = (o) => Object.keys(o).filter((k) => !k.startsWith('_'));

// The fields a whole row (or row-less value) has: its keys, or ['value'] for a scalar.
const fieldsOf = (v) => (isObj(v) ? visibleKeys(v) : ['value']);

// The fields that differ between two versions of one row. Two objects (a missing side
// counts as {}) compare by top-level key, next's keys first; anything else is
// ['value'] when not deep-equal. [] means unchanged.
function fieldsBetween(old, row) {
  if ((isObj(old) || missing(old)) && (isObj(row) || missing(row)) && (isObj(old) || isObj(row))) {
    const a = isObj(old) ? old : {};
    const b = isObj(row) ? row : {};
    const keys = visibleKeys(b);
    for (const k of visibleKeys(a)) if (!own(b, k)) keys.push(k);
    return keys.filter((k) => own(a, k) !== own(b, k) || !deepEqual(a[k], b[k]));
  }
  return deepEqual(old, row) ? [] : ['value'];
}

// Rows in the sense of itemsOf: a list, or {items: [...]}. (itemsOf alone can't tell an
// empty list from a value without rows; this can.)
const hasRows = (v) => Array.isArray(v) || (isObj(v) && Array.isArray(v.items));

// key -> {row} for the rows of a list value, in order; a repeated key keeps its first row.
function byKey(value) {
  const map = new Map();
  itemsOf(value).forEach((row, i) => {
    const key = itemKey(row, i);
    if (!map.has(key)) map.set(key, row);
  });
  return map;
}

/**
 * diffValue(prev, next, {watch}) -> [{kind: 'added'|'removed'|'changed', key, row, old, fields}]
 *
 * - Values with rows (a list or {items: [...]}; a null/undefined side next to rows counts
 *   as no rows) match rows by itemKey (id, else key, else index). added: fields = the
 *   row's keys, old undefined. removed: row = old = the old row, fields = its keys.
 *   changed: fields = the top-level keys whose values differ. Other keys of an {items}
 *   value (e.g. a total) are not compared. A repeated key keeps its first row.
 * - Anything else is one row with key '': objects compare top-level keys, scalars give
 *   fields ['value']. Always kind 'changed'.
 * - `_`-prefixed keys are ignored. `watch` (a non-empty list of field names) drops
 *   changed entries that touch none of them and narrows the rest's fields to them.
 * - Order: removed (prev order), then added and changed (next order).
 *
 * prev undefined means "no baseline" to the caller (cues/manager.js records it instead
 * of diffing); called anyway, it doesn't throw.
 */
export function diffValue(prev, next, { watch } = {}) {
  const watched = Array.isArray(watch) && watch.length ? new Set(watch.map(String)) : null;
  const keep = (change) => {
    if (change.kind !== 'changed' || !watched) return change;
    const fields = change.fields.filter((f) => watched.has(f));
    return fields.length ? { ...change, fields } : null;
  };

  const rowsMode = (hasRows(prev) || hasRows(next)) && (hasRows(prev) || missing(prev))
    && (hasRows(next) || missing(next));
  if (!rowsMode) {
    const fields = fieldsBetween(prev, next);
    const change = fields.length ? keep({ kind: 'changed', key: '', row: next, old: prev, fields }) : null;
    return change ? [change] : [];
  }

  const before = byKey(prev);
  const after = byKey(next);
  const out = [];
  for (const [key, old] of before) {
    if (!after.has(key)) out.push({ kind: 'removed', key, row: old, old, fields: fieldsOf(old) });
  }
  for (const [key, row] of after) {
    if (!before.has(key)) {
      out.push({ kind: 'added', key, row, old: undefined, fields: fieldsOf(row) });
      continue;
    }
    const old = before.get(key);
    const fields = fieldsBetween(old, row);
    const change = fields.length ? keep({ kind: 'changed', key, row, old, fields }) : null;
    if (change) out.push(change);
  }
  return out;
}

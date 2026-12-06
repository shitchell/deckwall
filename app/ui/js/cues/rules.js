// The update-cue rules (plan 2026-12-06-claude-status-and-cues, Task C2): Basic and Advanced
// cue config turned into rules, and the rules evaluated over a diff (cues/diff.js) to decide
// one sound, the row/card highlights and the toasts. Pure: no DOM, no clock.
//
// The shared cue vocabulary (sounds, their priority, highlight styles and defaults) lives
// here; sound.js, config validation and the settings form use the same lists.
import { parse, matches } from '../expr.js';
import { render } from '../template.js';
import { parseDuration, isObj } from '../views/util.js';

export const SOUNDS = ['chime', 'ping', 'pop', 'alert'];
/** Highest priority first: when several fired rules have sounds, the earliest here wins. */
export const SOUND_PRIORITY = ['alert', 'ping', 'chime', 'pop'];
export const HIGHLIGHT_STYLES = ['tint', 'badge', 'pulse', 'field'];
export const DEFAULT_HIGHLIGHT_STYLE = 'tint';
export const DEFAULT_HIGHLIGHT_FOR = '30s';
export const MAX_TOASTS = 3;

const BASIC_WHEN = {
  added: "change.kind == 'added'",
  changed: "change.kind == 'changed'",
  any: "change.kind != 'removed'",
};
const EFFECTS = ['sound', 'highlight', 'toast'];

/** Basic cue config -> one rule. `watch` is not part of it (diffValue applies it). */
export function compileBasic(cues) {
  const c = isObj(cues) ? cues : {};
  const rule = { when: BASIC_WHEN[c.on] || BASIC_WHEN.any };
  for (const k of EFFECTS) if (c[k] !== undefined) rule[k] = c[k];
  return [rule];
}

/** The rules a card's `cues` stands for: Advanced's own list, else Basic compiled. */
export function rulesOf(cues) {
  if (isObj(cues) && cues.mode === 'advanced') return Array.isArray(cues.rules) ? cues.rules : [];
  return compileBasic(cues);
}

// Parsed `when` per source string; null = does not parse (warned once, rule skipped).
const parsed = new Map();
const PARSE_CACHE_MAX = 512;

function compiledWhen(when) {
  if (when === null || when === undefined || when === '') return { always: true };
  const key = typeof when === 'string' ? when : `\u0000${String(when)}`;
  if (!parsed.has(key)) {
    let node = null;
    try {
      if (typeof when !== 'string') throw new Error('not a string');
      node = parse(when);
    } catch (e) {
      console.warn(`cue rule when ${JSON.stringify(String(when))} skipped: ${e?.message ?? e}`);
    }
    if (parsed.size >= PARSE_CACHE_MAX) parsed.clear();
    parsed.set(key, node);
  }
  const node = parsed.get(key);
  return node ? { node } : null;
}

function highlightOf(spec) {
  const h = isObj(spec) ? spec : {};
  const style = HIGHLIGHT_STYLES.includes(h.style) ? h.style : DEFAULT_HIGHLIGHT_STYLE;
  const dflt = parseDuration(DEFAULT_HIGHLIGHT_FOR);
  const ms = parseDuration(h.for === undefined ? DEFAULT_HIGHLIGHT_FOR : h.for, dflt);
  return { style, ms: ms > 0 ? ms : dflt };
}

/**
 * Evaluate a card's cues over a diff.
 * @returns {{sound: string|null, rows: Map<string, {style, ms, fields}>,
 *            card: {style, ms}|null, toasts: string[]}}
 * `rows` holds row highlights by row key (`field` style targets `fields`); `card` is the
 * whole-card highlight from a row-less change (key ''). Removed rows never highlight.
 */
export function evaluateCues(cues, changes, baseCtx) {
  const out = { sound: null, rows: new Map(), card: null, toasts: [] };
  const list = Array.isArray(changes) ? changes : [];
  if (!list.length) return out;
  const rules = rulesOf(cues)
    .filter(isObj)
    .map((rule) => ({ rule, when: compiledWhen(rule.when) }))
    .filter((r) => r.when);
  if (!rules.length) return out;

  const counts = { added: 0, changed: 0, removed: 0 };
  for (const c of list) if (c && counts[c.kind] !== undefined) counts[c.kind]++;
  let soundRank = SOUND_PRIORITY.length;

  for (const c of list) {
    if (!c) continue;
    const fields = Array.isArray(c.fields) ? c.fields : [];
    const ctx = {
      ...(isObj(baseCtx) ? baseCtx : {}),
      row: c.row,
      old: c.old,
      change: { kind: c.kind, key: c.key, fields },
      changes: counts,
    };
    for (const { rule, when } of rules) {
      if (!when.always && !matches(when.node, ctx)) continue;
      const rank = SOUND_PRIORITY.indexOf(rule.sound);
      if (rank >= 0 && rank < soundRank) {
        soundRank = rank;
        out.sound = rule.sound;
      }
      if (rule.highlight !== undefined && rule.highlight !== null && c.kind !== 'removed') {
        const key = c.key === undefined || c.key === null ? '' : String(c.key);
        if (key === '') {
          if (!out.card) out.card = highlightOf(rule.highlight);
        } else if (!out.rows.has(key)) {
          out.rows.set(key, { ...highlightOf(rule.highlight), fields: fields.slice() });
        }
      }
      if (typeof rule.toast === 'string' && out.toasts.length < MAX_TOASTS) {
        let text = '';
        try {
          text = render(rule.toast, ctx);
        } catch (e) {
          console.warn(`cue toast ${JSON.stringify(rule.toast)} failed: ${e?.message ?? e}`);
        }
        if (text && !out.toasts.includes(text)) out.toasts.push(text);
      }
    }
  }
  return out;
}

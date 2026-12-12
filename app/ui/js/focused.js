// A card's `focused` overlay (docs/config.md, "Focused overlay"): while the card is
// focused, the card shown is the card deep-merged with `card.focused`, so focus can show
// an entirely different view, title (or title bar: showTitle), chips, style, options or
// item rules without hidden DOM. Only FOCUSED_KEYS apply; id, source, size, visible and cues stay the card's own
// (app/config.py rejects them in `focused`), so the data and in-use logic don't change.
// Everything that reads a card for display or gestures goes through effectiveCard(); the
// cues manager keeps the base card, so focus never resets its baselines.

export const FOCUSED_KEYS = Object.freeze(['view', 'title', 'showTitle', 'options', 'chips', 'items', 'style']);

const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

const put = (o, k, v) => Object.defineProperty(o, k, { value: v, writable: true, enumerable: true, configurable: true });

/**
 * The JS twin of app/config.py deep_merge: objects merge recursively; lists and scalars
 * in `over` replace. Neither argument is mutated (merged objects are fresh copies; values
 * taken from `over` are shared, as config values are never mutated in place).
 * defineProperty keeps a `__proto__` key an own data property, as in Python.
 */
export function deepMerge(base, over) {
  const out = {};
  for (const k of Object.keys(base)) put(out, k, base[k]);
  for (const k of Object.keys(over)) {
    const v = over[k];
    put(out, k, isObj(v) && isObj(out[k]) ? deepMerge(out[k], v) : v);
  }
  return out;
}

// card -> its focused effective card. Keyed on the card object: a config change hands
// over a new card object, and so a new effective card; an unchanged one keeps its
// identity, so renderCard doesn't re-render bodies needlessly.
const memo = new WeakMap();

/** The card to show: `card` itself unless focused with an object `focused` overlay. */
export function effectiveCard(card, focused) {
  if (!focused || !isObj(card) || !isObj(card.focused)) return card;
  const hit = memo.get(card);
  if (hit) return hit;
  const over = {};
  for (const k of FOCUSED_KEYS) if (Object.prototype.hasOwnProperty.call(card.focused, k)) over[k] = card.focused[k];
  const { focused: _drop, ...rest } = card;
  const out = deepMerge(rest, over);
  memo.set(card, out);
  return out;
}

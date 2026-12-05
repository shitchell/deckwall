// Custom action panels ("menus", config kind `menus`): pure expansion of a menu
// definition against a context. chrome.js fetches the `from` lists and draws the sheet.
//
// An item is {label, do, when?, confirm?} or a `from` entry
// {from: {action, args?}, label, do, when?, confirm?}: the named source action of the
// context card's source returns an array, and the panel gets one entry per element,
// with `entry` (the element) available in that entry's label and do templates.
import { render } from './template.js';
import { matches } from './expr.js';

const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const itemsOf = (menu) => (isObj(menu) && Array.isArray(menu.items) ? menu.items : []);

/** Does an item's `when` hold? Missing -> yes; boolean -> itself; string -> expression (errors -> no). */
function holds(when, ctx) {
  if (when === undefined || when === null) return true;
  if (typeof when === 'boolean') return when;
  if (typeof when === 'string') return matches(when, ctx); // matches() warns on a bad expression
  return false;
}

const isFrom = (item) => isObj(item) && isObj(item.from) && typeof item.from.action === 'string';

/**
 * {title, entries: [{label, do, ctx?, confirm?, loading?, error?}]}.
 * fromResults[i] (i = index in menu.items) is undefined (loading), {error} or an array.
 * `do` is never rendered here: actions render their own templates at run time, so data
 * containing `{{...}}` is expanded once. Plain entries run against the sheet's ctx;
 * `from` entries carry their own `ctx` (the sheet's plus `entry`) to run `do` with.
 */
export function expandMenu(menu, ctx, fromResults = {}) {
  const title = render(isObj(menu) ? menu.title ?? '' : '', ctx);
  const entries = [];
  itemsOf(menu).forEach((item, i) => {
    if (!isObj(item) || !holds(item.when, ctx)) return;
    if (isFrom(item)) {
      const res = fromResults[i];
      if (res === undefined) {
        entries.push({ label: 'loading…', loading: true });
      } else if (Array.isArray(res)) {
        for (const e of res) {
          const ctx2 = { ...ctx, entry: e };
          const out = { label: render(item.label ?? '', ctx2), do: item.do };
          if (item.confirm) out.confirm = true;
          out.ctx = ctx2;
          entries.push(out);
        }
      } else {
        const msg = isObj(res) && res.error != null ? String(res.error) : 'no list returned';
        entries.push({ label: msg, error: true });
      }
      return;
    }
    const out = { label: render(item.label ?? '', ctx), do: item.do };
    if (item.confirm) out.confirm = true;
    entries.push(out);
  });
  return { title, entries };
}

/**
 * [{index, action, args}] for the `from` items (args unrendered). With `ctx`, only the
 * items whose `when` holds (no point fetching a list that is not shown).
 */
export function fromItems(menu, ctx) {
  const out = [];
  itemsOf(menu).forEach((item, index) => {
    if (!isFrom(item)) return;
    if (ctx !== undefined && !holds(item.when, ctx)) return;
    out.push({ index, action: item.from.action, args: item.from.args });
  });
  return out;
}

// clock view: a world clock; needs no source.
//   options: zones [{label, tz}] (tz as for the `tz` template filter), format
//   (strftime; absent: the card's clock pref, 24h "19:24" or 12h "7:24 PM", via
//   units.js), showDate (bool: the `date` kind, "Tue 9 Dec"), showLocal (bool: a big local time
//   on top), hint (bool, default true: offset vs local, e.g. "+13h" or "+0h", and
//   "today"/"tomorrow"/"yesterday"; every row gets one, so rows line up).
//   A zone may add `extra`: a template rendered with {data, zone, card, now} and shown
//   between the label and the time, e.g. a temperature from the card's source, in the
//   card's units (metric or imperial, via |temp):
//   {"label": "Manila", "tz": "Asia/Manila", "extra": "{{data[1].current.temperature_2m|temp}}"}.
//   Without data (no source, or not loaded yet) it shows nothing. `extra` may also be a
//   value rule spec over the card context (last match wins).
// The DOM is built once per options object; ticks only rewrite textContent. Ticks come
// from the shared timer in app.js (card.nowTickOf reads this module's tick()).
import { tz, strftime, Zoned, render as renderTemplate } from '../template.js';
import { h, opts, subContext } from './util.js';
import { resolve_value } from '../rules.js';
import { format as fmtUnit, prefsOf } from '../units.js';

// The options this view reads (the settings card form has a field for each: a test,
// tests/js/cardform.test.mjs, checks spec/schemas/cards.json and this file's code against it).
export const OPTION_KEYS = ['zones', 'format', 'showDate', 'showLocal', 'hint'];
export const ZONE_KEYS = ['label', 'tz', 'extra'];

const DAY_FORMAT = '%Y-%m-%d';

/** Minutes ahead of local as "+13h", "-9h30", "+0h". */
export function offsetHint(diff) {
  if (!diff) return '+0h';
  const a = Math.abs(diff);
  const m = a % 60;
  return (diff < 0 ? '-' : '+') + Math.floor(a / 60) + 'h' + (m ? String(m).padStart(2, '0') : '');
}

/**
 * -> {offset, day} hints for a zone vs local time at `now` (epoch s), or null. `zone` is
 * a Zoned already resolved for `now` (what render passes) or a zone name.
 */
export function hints(now, zone) {
  const z = zone instanceof Zoned ? zone : tz(now, zone);
  if (!z) return null;
  const local = -new Date(z.secs * 1000).getTimezoneOffset();
  const here = strftime(z.secs, DAY_FORMAT);
  const there = strftime(z, DAY_FORMAT);
  const day = there > here ? 'tomorrow' : there < here ? 'yesterday' : 'today';
  return { offset: offsetHint(z.off - local), day };
}

const labelOf = (zone) =>
  zone.label ?? String(zone.tz ?? '').split('/').pop().replace(/_/g, ' ');

function build(el, o) {
  const root = h('div', 'view-clock');
  const st = { root, local: null, rows: [] };
  if (o.showLocal) {
    st.local = { big: h('div', 'clock-big'), date: o.showDate ? h('div', 'clock-date') : null };
    const box = h('div', 'clock-local');
    box.append(st.local.big);
    if (st.local.date) box.append(st.local.date);
    root.append(box);
  }
  const zones = Array.isArray(o.zones) ? o.zones.filter((z) => z && typeof z === 'object') : [];
  for (const zone of zones) {
    const row = h('div', 'clock-row');
    const r = { zone, time: h('span', 'clock-time'), hint: h('span', 'clock-hint'), extra: null };
    row.append(h('span', 'clock-label', labelOf(zone)));
    if ((typeof zone.extra === 'string' && zone.extra) || Array.isArray(zone.extra)) {
      r.extra = h('span', 'clock-extra');
      row.append(r.extra);
    } else {
      row.classList.add('no-extra');
    }
    row.append(r.time, r.hint);
    root.append(row);
    st.rows.push(r);
  }
  el.replaceChildren(root);
  return st;
}

function render(el, data, card, ctx) {
  const o = opts(card);
  if (!el.__clock || el.__clock.options !== o || el.__clock.root.parentNode !== el) {
    el.__clock = { ...build(el, o), options: o };
  }
  const st = el.__clock;
  const now = ctx?.now ?? Date.now() / 1000;
  const prefs = prefsOf(ctx);
  // An explicit format wins; none follows the clock pref.
  const timeOf = typeof o.format === 'string' ? (t) => strftime(t, o.format) : (t) => fmtUnit('time', t, prefs);
  const dateOf = (t) => fmtUnit('date', t, prefs);
  if (st.local) {
    st.local.big.textContent = timeOf(now);
    if (st.local.date) st.local.date.textContent = dateOf(now);
  }
  for (const r of st.rows) {
    const z = tz(now, r.zone.tz);
    r.time.textContent = z ? timeOf(z) : '--:--';
    const parts = [];
    if (z && o.showDate) parts.push(dateOf(z));
    if (z && o.hint !== false) {
      const hi = hints(now, z);
      if (hi.offset) parts.push(hi.offset);
      if (hi.day) parts.push(hi.day);
    }
    r.hint.textContent = parts.join(' · ');
    if (r.extra) {
      const tpl = resolve_value(r.zone.extra, { ui: {}, ...ctx, data, card }, '');
      r.extra.textContent =
        data === null || data === undefined || typeof tpl !== 'string'
          ? ''
          : renderTemplate(tpl, subContext(ctx, { data, zone: r.zone, card, now, ui: ctx?.ui ?? {} }));
    }
  }
}

/** Re-render interval in ms: each second only when the format shows seconds. */
function tick(card) {
  const f = opts(card).format;
  return typeof f === 'string' && /%[Ss]/.test(f) ? 1000 : 60000;
}

export default { render, update: render, tick };

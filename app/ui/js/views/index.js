// View registry: {name: module}. Each module exports render(el, data, card, ctx)
// and optionally update(el, data, card, ctx) and tick(card) (ms between re-renders
// for views that show the time: 0, 1000 or 60000; see card.nowTickOf). `claude` is not a view: card.js maps
// the claude card onto the payload's own view. stack imports this registry back (a cycle
// read only at render time) to render its sections' child views.
import * as bignum from './bignum.js';
import * as list from './list.js';
import * as table from './table.js';
import * as kv from './kv.js';
import * as text from './text.js';
import * as logtail from './logtail.js';
import * as image from './image.js';
import * as slideshow from './slideshow.js';
import * as sparkline from './sparkline.js';
import * as html from './html.js';
import * as template from './template.js';
import * as clock from './clock.js';
import * as counters from './counters.js';
import * as stack from './stack.js';
import * as calendar from './calendar.js';
import * as todo from './todo.js';

export const views = { bignum, list, table, kv, text, logtail, image, slideshow, sparkline, html, template, clock, counters, stack, calendar, todo };
export default views;

// Options every view takes: the card's clock/units override (units.js resolvePrefs;
// store.cardContext). Not in any view's OPTION_KEYS; the card form adds them to each.
export const COMMON_OPTION_KEYS = ['clock', 'units'];

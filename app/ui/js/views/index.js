// View registry: {name: module}. Each module exports render(el, data, card, ctx)
// and optionally update(el, data, card, ctx). `claude` is not a view: card.js maps
// the claude card onto the payload's own view.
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

export const views = { bignum, list, table, kv, text, logtail, image, slideshow, sparkline, html, template };
export default views;

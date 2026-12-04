// template view: options.template rendered with {data, card}, shown like the
// text view (so options.format = "markdown" works here too).
import { render as renderTemplate } from '../template.js';
import { opts } from './util.js';
import text from './text.js';

function render(el, data, card, ctx) {
  text.render(el, renderTemplate(opts(card).template ?? '', { data, card }), card, ctx);
}

export default { render, update: render };

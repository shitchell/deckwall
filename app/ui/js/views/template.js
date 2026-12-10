// template view: options.template rendered with {data, card, now}, shown like the
// text view (so options.format = "markdown" works here too).
import { render as renderTemplate, nowInterval } from '../template.js';
import { opts, subContext } from './util.js';
import text from './text.js';

// The options this view reads (the settings card form has a field for each: a test,
// tests/js/cardform.test.mjs, checks spec/schemas/cards.json and this file's code against it).
export const OPTION_KEYS = ['template', 'format'];

function render(el, data, card, ctx) {
  text.render(el, renderTemplate(opts(card).template ?? '', subContext(ctx, { data, card, now: ctx?.now ?? Date.now() / 1000 })), card, ctx);
}

// Re-render on the shared ticker when the template renders `now`.
const tick = (card) => nowInterval(opts(card).template);

export default { render, update: render, tick };

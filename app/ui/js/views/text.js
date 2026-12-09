// text view: a string; options.format = "markdown" renders via markdown.js.
import { h, toStr, opts } from './util.js';
import { renderMarkdown } from '../markdown.js';

// The options this view reads (the settings card form has a field for each: a test,
// tests/js/cardform.test.mjs, checks spec/schemas/cards.json and this file's code against it).
export const OPTION_KEYS = ['format'];

function render(el, data, card) {
  const s = toStr(data);
  let root;
  if (opts(card).format === 'markdown') {
    root = h('div', 'view-text markdown');
    root.appendChild(renderMarkdown(s));
  } else {
    root = h('div', 'view-text', s);
    root.style.whiteSpace = 'pre-wrap';
  }
  el.replaceChildren(root);
}

export default { render, update: render };

// text view: a string; options.format = "markdown" renders via markdown.js.
import { h, toStr, opts } from './util.js';
import { renderMarkdown } from '../markdown.js';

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

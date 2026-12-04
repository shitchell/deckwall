// logtail view: a string or an array of lines; monospace, keeps the last
// options.maxLines (default 200) and sticks to the bottom unless scrolled up.
import { h, toStr, opts } from './util.js';

export function tailLines(data, maxLines) {
  let lines;
  if (typeof data === 'string') {
    lines = data.split('\n');
    if (lines.length && lines[lines.length - 1] === '') lines.pop();
  } else if (Array.isArray(data)) lines = data.map(toStr);
  else return [];
  return maxLines > 0 ? lines.slice(-maxLines) : lines;
}

function render(el, data, card) {
  let pre = el.firstChild && el.firstChild.classList && el.firstChild.classList.contains('view-logtail') ? el.firstChild : null;
  const atBottom = !pre || pre.scrollHeight - pre.scrollTop - pre.clientHeight < 8 || !pre.clientHeight;
  if (!pre) {
    pre = h('pre', 'view-logtail');
    Object.assign(pre.style, { fontFamily: 'var(--font-mono)', margin: '0', overflow: 'auto', height: '100%', whiteSpace: 'pre-wrap' });
    el.replaceChildren(pre);
  }
  const max = Number(opts(card).maxLines) || 200;
  pre.textContent = tailLines(data, max).join('\n');
  if (atBottom) pre.scrollTop = pre.scrollHeight;
}

export default { render, update: render };

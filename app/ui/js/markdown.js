// A small, safe markdown renderer (v0 plan, Task 14).
//
// Supports headings, paragraphs (with hard line breaks), **bold**/*italic*/`code`, fenced code,
// ordered/unordered (nested) lists, `- [ ]` checklists, links (http/https
// only, rel=noopener), pipe tables and blockquotes. Raw HTML is never
// interpreted: it comes out as text.
//
// One parser produces a tiny tree ({tag, attrs, children} | string); two
// serialisers turn it into DOM (renderMarkdown, via createElement and text
// nodes) or an escaped HTML string (toHTMLString, for node tests). Attributes
// are only ever ones this module sets itself.

const ESC = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
const escapeHTML = (s) => String(s).replace(/[&<>"']/g, (c) => ESC[c]);
const VOID = new Set(['br', 'hr', 'input']);

// Limits that keep hostile input linear and the recursion shallow.
export const MAX_INPUT = 64 * 1024; // characters; longer input is truncated
export const MAX_DEPTH = 16; // nested blocks (quotes/lists); separately, nested inline emphasis/links
const TRUNCATED = '\n\n\u2026 (truncated)';

const node = (tag, attrs, children) => ({ tag, attrs: attrs || null, children: children || [] });

// Only absolute http(s) URLs become links; anything else renders as text.
export function safeUrl(url) {
  const u = String(url || '');
  return /^https?:\/\/[^\s<>"'`]+$/i.test(u) ? u : null;
}

// ------------------------------------------------------------------ inline

const PUNCT = /[\\`*_{}\[\]()#+\-.!|>~<"']/;
const isAlnum = (c) => !!c && /[A-Za-z0-9]/.test(c);
const LINK_RE = /\[((?:[^\[\]]|\[[^\[\]]*\])*)\]\(\s*([^\s()]*(?:\([^\s()]*\)[^\s()]*)*)(?:\s+"[^"]*")?\s*\)/y;
const AUTOLINK_RE = /<([A-Za-z][A-Za-z0-9+.-]*:[^\s<>]*)>/y;
const TICKS_RE = /`+/y;
const STARS_RE = /\*+/y;
const UNDERS_RE = /_+/y;

const stickyExec = (re, src, i) => {
  re.lastIndex = i;
  return re.exec(src);
};

// Every search that can fail remembers where it failed (`failed`), so the same
// failing scan is never repeated: a closer missing after position p is also
// missing after any later position.
export function parseInline(src, depth = 0) {
  if (depth >= MAX_DEPTH) return src ? [src] : [];
  const out = [];
  const failed = {};
  let buf = '';
  const flush = () => {
    if (buf) out.push(buf);
    buf = '';
  };
  let i = 0;
  while (i < src.length) {
    const c = src[i];

    if (c === '\\' && i + 1 < src.length && PUNCT.test(src[i + 1])) {
      buf += src[i + 1];
      i += 2;
      continue;
    }

    if (c === '`') {
      const run = stickyExec(TICKS_RE, src, i)[0];
      const key = 'code' + run.length;
      const end = i >= (failed[key] ?? Infinity) ? -1 : src.indexOf(run, i + run.length);
      if (end < 0) failed[key] = Math.min(failed[key] ?? Infinity, i);
      if (end > 0) {
        flush();
        out.push(node('code', null, [src.slice(i + run.length, end).trim() || src.slice(i + run.length, end)]));
        i = end + run.length;
        continue;
      }
      buf += run;
      i += run.length;
      continue;
    }

    if (c === '[') {
      const m = stickyExec(LINK_RE, src, i);
      if (m) {
        flush();
        const href = safeUrl(m[2]);
        const kids = parseInline(m[1], depth + 1);
        if (href) out.push(node('a', { href, rel: 'noopener noreferrer', target: '_blank' }, kids));
        else out.push(...kids);
        i += m[0].length;
        continue;
      }
    }

    if (c === '<') {
      const m = stickyExec(AUTOLINK_RE, src, i);
      if (m && safeUrl(m[1])) {
        flush();
        out.push(node('a', { href: m[1], rel: 'noopener noreferrer', target: '_blank' }, [m[1]]));
        i += m[0].length;
        continue;
      }
    }

    if (c === '*' || c === '_') {
      const em = emphasis(src, i, failed, depth);
      if (em) {
        flush();
        out.push(em.node);
        i = em.end;
        continue;
      }
      const run = stickyExec(c === '*' ? STARS_RE : UNDERS_RE, src, i)[0];
      buf += run;
      i += run.length;
      continue;
    }

    buf += c;
    i += 1;
  }
  flush();
  return out;
}

// Try `***x***`, `**x**`, then `*x*` (same for `_`) starting at i.
function emphasis(src, i, failed, depth) {
  const c = src[i];
  // `_` does not open inside a word (snake_case_name).
  if (c === '_' && isAlnum(src[i - 1])) return null;
  for (const n of [3, 2, 1]) {
    const delim = c.repeat(n);
    if (src.slice(i, i + n) !== delim) continue;
    const start = i + n;
    if (start >= src.length || /\s/.test(src[start])) continue;
    // Whether a closer at j is valid depends only on j (and j > start), so a
    // search that failed from an earlier start fails from this one too.
    if (start >= (failed[delim] ?? Infinity)) continue;
    let j = start;
    let found = false;
    while ((j = src.indexOf(delim, j)) !== -1) {
      const ok =
        j > start &&
        !/\s/.test(src[j - 1]) &&
        src[j + n] !== c &&
        (c !== '_' || !isAlnum(src[j + n]));
      if (ok) {
        found = true;
        const kids = parseInline(src.slice(start, j), depth + 1);
        const el =
          n === 3 ? node('strong', null, [node('em', null, kids)]) : node(n === 2 ? 'strong' : 'em', null, kids);
        return { node: el, end: j + n };
      }
      j += 1;
    }
    if (!found) failed[delim] = Math.min(failed[delim] ?? Infinity, start);
  }
  return null;
}

// ------------------------------------------------------------------- block

const FENCE_RE = /^ {0,3}(`{3,}|~{3,})\s*([^`\s]*)?.*$/;
const HEADING_RE = /^ {0,3}(#{1,6})(?:[ \t]+(.*))?$/;
const HR_RE = /^ {0,3}([-*_])(?:\s*\1){2,}\s*$/;
const QUOTE_RE = /^ {0,3}> ?(.*)$/;
const LIST_RE = /^( *)([-*+]|\d{1,9}[.)])\s+(.*)$/;
const TASK_RE = /^\[([ xX])\]\s+(.*)$/;
const TABLE_SEP_RE = /^\s*\|?\s*:?-+:?\s*(\|\s*:?-+:?\s*)*\|?\s*$/;

const blank = (l) => /^\s*$/.test(l);

function splitRow(line) {
  let s = line.trim();
  if (s.startsWith('|')) s = s.slice(1);
  if (s.endsWith('|') && !s.endsWith('\\|')) s = s.slice(0, -1);
  const cells = [];
  let cur = '';
  for (let i = 0; i < s.length; i++) {
    if (s[i] === '\\' && s[i + 1] === '|') {
      cur += '|';
      i++;
    } else if (s[i] === '|') {
      cells.push(cur.trim());
      cur = '';
    } else cur += s[i];
  }
  cells.push(cur.trim());
  return cells;
}

function startsBlock(lines, i) {
  const l = lines[i];
  return (
    FENCE_RE.test(l) ||
    HEADING_RE.test(l) ||
    HR_RE.test(l) ||
    QUOTE_RE.test(l) ||
    LIST_RE.test(l) ||
    (l.includes('|') && i + 1 < lines.length && TABLE_SEP_RE.test(lines[i + 1]) && lines[i + 1].includes('-'))
  );
}

// "Title ##" -> "Title"; "##" alone -> "". A plain loop, no backtracking regex.
function headingText(s) {
  s = s.trimEnd();
  let j = s.length;
  while (j > 0 && s[j - 1] === '#') j--;
  if (j === 0) return '';
  if (j < s.length && (s[j - 1] === ' ' || s[j - 1] === '\t')) return s.slice(0, j).trimEnd();
  return s;
}

function parseBlocks(lines, depth = 0) {
  // Too deep: the rest is plain text (no RangeError, no quadratic re-parsing).
  if (depth >= MAX_DEPTH) {
    const text = lines.filter((l) => !blank(l)).map((l) => l.trim()).join(' ');
    return text ? [node('p', null, [text])] : [];
  }
  const out = [];
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    if (blank(line)) {
      i++;
      continue;
    }

    let m = FENCE_RE.exec(line);
    if (m) {
      const fence = m[1];
      const lang = /^[A-Za-z0-9_+-]+$/.test(m[2] || '') ? m[2] : '';
      const body = [];
      i++;
      while (i < lines.length && !new RegExp('^ {0,3}' + fence[0] + '{' + fence.length + ',}\\s*$').test(lines[i])) {
        body.push(lines[i]);
        i++;
      }
      i++; // closing fence (or past the end)
      out.push(node('pre', null, [node('code', lang ? { class: 'language-' + lang } : null, [body.join('\n')])]));
      continue;
    }

    m = HEADING_RE.exec(line);
    if (m) {
      out.push(node('h' + m[1].length, null, parseInline(headingText(m[2] || ''))));
      i++;
      continue;
    }

    if (HR_RE.test(line)) {
      out.push(node('hr'));
      i++;
      continue;
    }

    if (QUOTE_RE.test(line)) {
      const body = [];
      while (i < lines.length && !blank(lines[i])) {
        const q = QUOTE_RE.exec(lines[i]);
        if (!q && startsBlock(lines, i)) break;
        body.push(q ? q[1] : lines[i]);
        i++;
      }
      out.push(node('blockquote', null, parseBlocks(body, depth + 1)));
      continue;
    }

    if (LIST_RE.test(line)) {
      i = parseList(lines, i, out, depth);
      continue;
    }

    if (line.includes('|') && i + 1 < lines.length && TABLE_SEP_RE.test(lines[i + 1]) && lines[i + 1].includes('-')) {
      i = parseTable(lines, i, out);
      continue;
    }

    // Lines join with a space, except after a hard break (two trailing spaces or a
    // trailing backslash, as in CommonMark), which becomes <br>.
    const segs = [[]];
    while (i < lines.length && !blank(lines[i]) && (segs.length + segs[segs.length - 1].length === 1 || !startsBlock(lines, i))) {
      const raw = lines[i];
      const hard = / {2,}$/.test(raw) || /\\$/.test(raw.trimEnd());
      segs[segs.length - 1].push(raw.trim().replace(/\\$/, (m) => (hard ? '' : m)).trimEnd());
      i++;
      if (hard) segs.push([]);
    }
    while (segs.length > 1 && segs[segs.length - 1].length === 0) segs.pop();
    const children = [];
    segs.forEach((seg, k) => {
      if (k) children.push(node('br'));
      children.push(...parseInline(seg.join(' ')));
    });
    out.push(node('p', null, children));
  }
  return out;
}

function parseList(lines, i, out, depth) {
  const first = LIST_RE.exec(lines[i]);
  const indent = first[1].length;
  const ordered = /\d/.test(first[2]);
  const items = [];
  while (i < lines.length) {
    const m = LIST_RE.exec(lines[i]);
    if (!m || m[1].length !== indent || /\d/.test(m[2]) !== ordered) break;
    const body = [];
    i++;
    // Continuation: indented deeper than the marker, or blank lines followed by such.
    while (i < lines.length) {
      if (blank(lines[i])) {
        if (i + 1 < lines.length && /^\s+/.test(lines[i + 1]) && leading(lines[i + 1]) > indent) {
          body.push('');
          i++;
          continue;
        }
        break;
      }
      if (leading(lines[i]) <= indent) break;
      body.push(lines[i]);
      i++;
    }
    items.push({ text: m[3], body });
  }

  const isChecklist = !ordered && items.some((it) => TASK_RE.test(it.text));
  const lis = items.map((it) => {
    const t = !ordered ? TASK_RE.exec(it.text) : null;
    let strip = Infinity;
    for (const l of it.body) if (!blank(l)) strip = Math.min(strip, leading(l));
    const sub = parseBlocks(
      it.body.map((l) => l.slice(Number.isFinite(strip) ? strip : 0)),
      depth + 1,
    );
    if (t) {
      const done = t[1] !== ' ';
      const box = node('input', done ? { type: 'checkbox', disabled: '', checked: '' } : { type: 'checkbox', disabled: '' });
      return node('li', { class: done ? 'task done' : 'task' }, [box, ...parseInline(t[2]), ...sub]);
    }
    return node('li', null, [...parseInline(it.text), ...sub]);
  });

  const attrs = {};
  if (isChecklist) attrs.class = 'checklist';
  if (ordered) {
    const start = parseInt(first[2], 10);
    if (start !== 1) attrs.start = String(start);
  }
  out.push(node(ordered ? 'ol' : 'ul', Object.keys(attrs).length ? attrs : null, lis));
  return i;
}

const leading = (l) => /^ */.exec(l)[0].length;

function parseTable(lines, i, out) {
  const head = splitRow(lines[i]);
  const aligns = splitRow(lines[i + 1]).map((s) =>
    s.startsWith(':') && s.endsWith(':') ? 'center' : s.endsWith(':') ? 'right' : s.startsWith(':') ? 'left' : null,
  );
  const cellAttrs = (k) => (aligns[k] ? { style: 'text-align:' + aligns[k] } : null);
  const row = (cells, tag) =>
    node(
      'tr',
      null,
      head.map((_, k) => node(tag, cellAttrs(k), parseInline(cells[k] || ''))),
    );
  i += 2;
  const body = [];
  while (i < lines.length && !blank(lines[i]) && lines[i].includes('|')) {
    body.push(row(splitRow(lines[i]), 'td'));
    i++;
  }
  out.push(node('table', null, [node('thead', null, [row(head, 'th')]), node('tbody', null, body)]));
  return i;
}

export function parse(md) {
  if (md === null || md === undefined) return [];
  let text = String(md);
  if (text.length > MAX_INPUT) {
    let cut = MAX_INPUT;
    if (/[\udc00-\udfff]/.test(text[cut])) cut -= 1; // don't split a surrogate pair
    text = text.slice(0, cut) + TRUNCATED;
  }
  text = text.replace(/\r\n?/g, '\n').replace(/\t/g, '    ');
  return parseBlocks(text.split('\n'));
}

// -------------------------------------------------------------- serialisers

function toString(n) {
  if (typeof n === 'string') return escapeHTML(n);
  const attrs = n.attrs ? Object.entries(n.attrs).map(([k, v]) => ` ${k}="${escapeHTML(v)}"`).join('') : '';
  if (VOID.has(n.tag)) return `<${n.tag}${attrs}>`;
  return `<${n.tag}${attrs}>${n.children.map(toString).join('')}</${n.tag}>`;
}

function toDOM(n, doc) {
  if (typeof n === 'string') return doc.createTextNode(n);
  const el = doc.createElement(n.tag);
  if (n.attrs) for (const [k, v] of Object.entries(n.attrs)) el.setAttribute(k, v);
  for (const c of n.children) el.appendChild(toDOM(c, doc));
  return el;
}

// Escaped HTML string (for tests and anywhere a string is unavoidable).
export function toHTMLString(md) {
  return parse(md).map(toString).join('');
}

// A DocumentFragment built with createElement/createTextNode only.
export function renderMarkdown(md, doc = globalThis.document) {
  const frag = doc.createDocumentFragment();
  for (const n of parse(md)) frag.appendChild(toDOM(n, doc));
  return frag;
}

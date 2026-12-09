// A tiny DOM stand-in for node tests: just enough of the API the views and
// markdown.js use, plus `outerHTML` so tests can assert on structure.
const VOID = new Set(['br', 'hr', 'img', 'input']);
const esc = (s) =>
  String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

class Node {
  constructor() {
    this.childNodes = [];
    this.parentNode = null;
  }
  appendChild(n) {
    if (n.isFragment) {
      for (const c of [...n.childNodes]) this.appendChild(c);
      n.childNodes = [];
      return n;
    }
    if (n.parentNode) n.parentNode.removeChild(n);
    n.parentNode = this;
    this.childNodes.push(n);
    return n;
  }
  append(...ns) {
    for (const n of ns) this.appendChild(typeof n === 'string' ? new Text(n) : n);
  }
  insertBefore(n, ref) {
    if (!ref) return this.appendChild(n);
    if (n.parentNode) n.parentNode.removeChild(n);
    n.parentNode = this;
    this.childNodes.splice(this.childNodes.indexOf(ref), 0, n);
    return n;
  }
  removeChild(n) {
    this.childNodes = this.childNodes.filter((c) => c !== n);
    n.parentNode = null;
    return n;
  }
  replaceChildren(...ns) {
    for (const c of [...this.childNodes]) this.removeChild(c);
    this.append(...ns);
  }
  // Connected = its topmost ancestor is the fake document's <html> or <body>.
  get isConnected() {
    let n = this;
    while (n.parentNode) n = n.parentNode;
    return n === globalThis.document?.documentElement || n === globalThis.document?.body;
  }
  get nextSibling() {
    const p = this.parentNode;
    if (!p) return null;
    return p.childNodes[p.childNodes.indexOf(this) + 1] || null;
  }
  get firstChild() {
    return this.childNodes[0] || null;
  }
  get lastChild() {
    return this.childNodes[this.childNodes.length - 1] || null;
  }
  get children() {
    return this.childNodes.filter((c) => c instanceof Element);
  }
  get textContent() {
    return this.childNodes.map((c) => c.textContent).join('');
  }
  set textContent(v) {
    this.replaceChildren();
    if (v !== '' && v != null) this.appendChild(new Text(String(v)));
  }
  get innerHTML() {
    return this.childNodes.map((c) => c.outerHTML).join('');
  }
  set innerHTML(_v) {
    throw new Error('innerHTML is forbidden in views');
  }
  querySelectorAll(sel) {
    const out = [];
    const match = (e) =>
      sel.startsWith('.') ? e.classList.contains(sel.slice(1))
      : sel.startsWith('[') ? e.hasAttribute(sel.slice(1, -1))
      : e.tagName.toLowerCase() === sel;
    const walk = (n) => {
      for (const c of n.children) {
        if (match(c)) out.push(c);
        walk(c);
      }
    };
    walk(this);
    return out;
  }
  querySelector(sel) {
    return this.querySelectorAll(sel)[0] || null;
  }
}

class Text extends Node {
  constructor(s) {
    super();
    this.data = s;
  }
  get textContent() {
    return this.data;
  }
  get outerHTML() {
    return esc(this.data);
  }
}

class Element extends Node {
  constructor(tag) {
    super();
    this.tagName = tag.toUpperCase();
    this.attributes = new Map();
    this.style = new Proxy(
      {},
      {
        set: (o, k, v) => ((o[k] = v), true),
      },
    );
    this.style.setProperty = (k, v) => {
      this.style[k] = v;
    };
    this.dataset = {};
    this.scrollTop = 0;
    this.scrollHeight = 100;
    const self = this;
    this.classList = {
      add: (...c) => (self.className = [...new Set([...self.className.split(' ').filter(Boolean), ...c])].join(' ')),
      remove: (...c) => (self.className = self.className.split(' ').filter((x) => x && !c.includes(x)).join(' ')),
      contains: (c) => self.className.split(' ').includes(c),
      toggle: (c, on) => (on ?? !self.classList.contains(c) ? self.classList.add(c) : self.classList.remove(c)),
    };
  }
  get className() {
    return this.attributes.get('class') || '';
  }
  set className(v) {
    this.attributes.set('class', v);
  }
  setAttribute(k, v) {
    this.attributes.set(k, String(v));
  }
  getAttribute(k) {
    return this.attributes.has(k) ? this.attributes.get(k) : null;
  }
  hasAttribute(k) {
    return this.attributes.has(k);
  }
  removeAttribute(k) {
    this.attributes.delete(k);
  }
  get outerHTML() {
    const t = this.tagName.toLowerCase();
    const attrs = [...this.attributes]
      .filter(([, v]) => v !== '' || true)
      .map(([k, v]) => ` ${k}="${esc(v)}"`)
      .join('');
    if (VOID.has(t)) return `<${t}${attrs}>`;
    return `<${t}${attrs}>${this.innerHTML}</${t}>`;
  }
  addEventListener() {}
  removeEventListener() {}
}

class Fragment extends Node {
  get isFragment() {
    return true;
  }
}

export function installFakeDOM() {
  const doc = {
    createElement: (t) => new Element(t),
    createElementNS: (_ns, t) => new Element(t),
    createTextNode: (s) => new Text(s),
    createDocumentFragment: () => new Fragment(),
    documentElement: new Element('html'),
    body: new Element('body'),
  };
  globalThis.document = doc;
  globalThis.getComputedStyle = () => ({ getPropertyValue: () => '' });
  return doc;
}

// `when` expressions: a small, safe condition language (spec: spec/expr.md).
// A hand-written tokenizer and recursive-descent parser; nothing is eval'ed.
// The Python twin is app/expr.py; both pass spec/expr-vectors.json.

const MAX_DEPTH = 64;
const KEYWORDS = new Map([['true', true], ['false', false], ['null', null]]);
const IDENT = /[A-Za-z_][A-Za-z0-9_-]*/y;
const NUMBER = /-?[0-9]+(?:\.[0-9]+)?/y;
const OPS = ['..', '==', '!=', '<=', '>=', '=~', '!~', '&&', '||', '<', '>', '!'];
const PUNCT = '()[],.';
const ESCAPES = { '\\': '\\', "'": "'", '"': '"', n: '\n' };
const CMP_OPS = new Set(['==', '!=', '<', '<=', '>', '>=', '=~', '!~']);
const hasOwn = (o, k) => Object.prototype.hasOwnProperty.call(o, k);

export class ExprError extends Error {
  constructor(message, pos = 0) {
    super(`${message} (at ${pos})`);
    this.name = 'ExprError';
    this.message = message;
    this.pos = pos;
  }
}

/** An AST node. Kinds: lit, path, list, not, and, or, cmp, range, re. */
export class ExprNode {
  constructor(kind, a, b, c) {
    this.kind = kind;
    this.a = a;
    this.b = b;
    this.c = c;
    Object.freeze(this);
  }
}

// --- tokenizer ---------------------------------------------------------------

function matchAt(re, src, i) {
  re.lastIndex = i;
  const m = re.exec(src);
  return m ? m[0] : null;
}

function tokenize(src) {
  const toks = [];
  const n = src.length;
  let i = 0;
  while (i < n) {
    const c = src[i];
    if (' \t\r\n'.includes(c)) { i++; continue; }
    const num = matchAt(NUMBER, src, i);
    if (num !== null) {
      const after = src[i + num.length];
      if (after !== undefined && /[A-Za-z0-9_]/.test(after)) throw new ExprError('invalid number', i);
      toks.push({ kind: 'num', value: Number(num), isInt: !num.includes('.'), pos: i });
      i += num.length;
      continue;
    }
    if (c === "'" || c === '"') { i = readString(src, i, toks); continue; }
    const id = matchAt(IDENT, src, i);
    if (id !== null) {
      toks.push({ kind: 'ident', value: id, pos: i });
      i += id.length;
      continue;
    }
    const op = OPS.find((o) => src.startsWith(o, i));
    if (op) {
      toks.push({ kind: 'op', value: op, pos: i });
      i += op.length;
    } else if (PUNCT.includes(c)) {
      toks.push({ kind: 'op', value: c, pos: i });
      i++;
    } else {
      throw new ExprError(`unexpected character ${JSON.stringify(c)}`, i);
    }
  }
  toks.push({ kind: 'end', value: null, pos: n });
  return toks;
}

function readString(src, start, toks) {
  const quote = src[start];
  let out = '';
  let i = start + 1;
  while (i < src.length) {
    const c = src[i];
    if (c === quote) {
      toks.push({ kind: 'str', value: out, pos: start });
      return i + 1;
    }
    if (c === '\\') {
      const e = src[i + 1];
      if (e === undefined || !hasOwn(ESCAPES, e)) throw new ExprError('invalid escape', i);
      out += ESCAPES[e];
      i += 2;
      continue;
    }
    out += c;
    i++;
  }
  throw new ExprError('unterminated string', start);
}

// --- parser ------------------------------------------------------------------

class Parser {
  constructor(src) {
    this.toks = tokenize(src);
    this.i = 0;
    this.depth = 0;
  }

  peek() { return this.toks[this.i]; }

  at(kind, value) {
    const t = this.toks[this.i];
    return t.kind === kind && (value === undefined || t.value === value);
  }

  next() { return this.toks[this.i++]; }

  expect(value) {
    const t = this.peek();
    if (!(t.kind === 'op' && t.value === value)) throw new ExprError(`expected '${value}'`, t.pos);
    return this.next();
  }

  enter() {
    if (++this.depth > MAX_DEPTH) throw new ExprError('expression nested too deeply', this.peek().pos);
  }

  leave() { this.depth--; }

  parse() {
    if (this.at('end')) throw new ExprError('empty expression', 0);
    const node = this.expr();
    if (!this.at('end')) throw new ExprError('unexpected token', this.peek().pos);
    return node;
  }

  expr() { return this.or(); }

  or() {
    const parts = [this.and()];
    while (this.at('op', '||')) { this.next(); parts.push(this.and()); }
    return parts.length === 1 ? parts[0] : new ExprNode('or', Object.freeze(parts));
  }

  and() {
    const parts = [this.not()];
    while (this.at('op', '&&')) { this.next(); parts.push(this.not()); }
    return parts.length === 1 ? parts[0] : new ExprNode('and', Object.freeze(parts));
  }

  not() {
    if (this.at('op', '!')) {
      this.next();
      this.enter();
      const node = new ExprNode('not', this.not());
      this.leave();
      return node;
    }
    return this.cmp();
  }

  cmp() {
    const left = this.operand();
    const t = this.peek();
    let op = null;
    if (t.kind === 'op' && CMP_OPS.has(t.value)) {
      op = t.value;
      this.next();
    } else if (t.kind === 'ident' && t.value === 'in') {
      op = 'in';
      this.next();
    } else if (t.kind === 'ident' && t.value === 'not') {
      this.next();
      if (!this.at('ident', 'in')) throw new ExprError("expected 'in' after 'not'", this.peek().pos);
      this.next();
      op = 'not in';
    }
    if (left.kind === 'range') throw new ExprError("a range is only valid after 'in'", t.pos);
    if (op === null) return left;
    if (op === '=~' || op === '!~') {
      const rt = this.next();
      if (rt.kind !== 'str' || this.at('op', '..')) {
        throw new ExprError(`the right side of ${op} must be a string literal`, rt.pos);
      }
      return new ExprNode('cmp', op, left, new ExprNode('re', compileRegex(rt.value, rt.pos)));
    }
    const rpos = this.peek().pos;
    const right = this.operand();
    if (right.kind === 'range' && op !== 'in' && op !== 'not in') {
      throw new ExprError("a range is only valid after 'in'", rpos);
    }
    return new ExprNode('cmp', op, left, right);
  }

  operand() {
    const lo = this.atom();
    if (this.at('op', '..')) {
      this.next();
      return new ExprNode('range', lo, this.atom());
    }
    return lo;
  }

  atom() {
    const { kind, value, pos } = this.next();
    if (kind === 'num' || kind === 'str') return new ExprNode('lit', value);
    if (kind === 'ident') {
      if (KEYWORDS.has(value)) return new ExprNode('lit', KEYWORDS.get(value));
      if (value === 'in' || value === 'not') throw new ExprError(`unexpected keyword '${value}'`, pos);
      return this.path(value);
    }
    if (kind === 'op' && value === '(') {
      this.enter();
      const node = this.expr();
      this.expect(')');
      this.leave();
      return node;
    }
    if (kind === 'op' && value === '[') {
      this.enter();
      const items = [];
      if (!this.at('op', ']')) {
        items.push(this.expr());
        while (this.at('op', ',')) { this.next(); items.push(this.expr()); }
      }
      this.expect(']');
      this.leave();
      return new ExprNode('list', Object.freeze(items));
    }
    throw new ExprError(`unexpected ${kind === 'end' ? 'end' : JSON.stringify(value)}`, pos);
  }

  path(first) {
    const steps = [first];
    for (;;) {
      if (this.at('op', '.')) {
        this.next();
        const t = this.next();
        if (t.kind !== 'ident') throw new ExprError("expected a key after '.'", t.pos);
        steps.push(t.value);
      } else if (this.at('op', '[')) {
        this.next();
        const t = this.next();
        if (t.kind !== 'num' || !t.isInt || t.value < 0) {
          throw new ExprError('index must be a non-negative integer', t.pos);
        }
        steps.push(t.value);
        this.expect(']');
      } else {
        return new ExprNode('path', Object.freeze(steps));
      }
    }
  }
}

// LRU cache of parse results (Map keeps insertion order; re-insert on hit).
const CACHE_MAX = 512;
const cache = new Map();

/** Parse `src` into an ExprNode. Throws ExprError(message, pos). */
export function parse(src) {
  if (typeof src !== 'string') throw new ExprError('expression must be a string', 0);
  let node = cache.get(src);
  if (node !== undefined) {
    cache.delete(src);
  } else {
    node = new Parser(src).parse();
    if (cache.size >= CACHE_MAX) cache.delete(cache.keys().next().value);
  }
  cache.set(src, node);
  return node;
}

// --- evaluation --------------------------------------------------------------

const isNum = (v) => typeof v === 'number';
const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

function eq(a, b) {
  if (a === undefined) a = null;
  if (b === undefined) b = null;
  if (Array.isArray(a) || Array.isArray(b)) {
    return Array.isArray(a) && Array.isArray(b) && a.length === b.length && a.every((x, i) => eq(x, b[i]));
  }
  if (isObj(a) || isObj(b)) {
    if (!(isObj(a) && isObj(b))) return false;
    const ka = Object.keys(a);
    return ka.length === Object.keys(b).length && ka.every((k) => hasOwn(b, k) && eq(a[k], b[k]));
  }
  return a === b;
}

export function truthy(v) {
  if (v === null || v === undefined || v === false) return false;
  if (isNum(v)) return v !== 0 && !Number.isNaN(v);
  if (typeof v === 'string' || Array.isArray(v)) return v.length > 0;
  if (isObj(v)) return Object.keys(v).length > 0;
  return true;
}

const ESC_OK = new Set('dDwWsSbBntrfv'); // plus \xHH and \uHHHH; no digit escapes
const GROUP_OK = new Set([':', '=', '!']);

/**
 * Check `pattern` against the portable subset (spec/expr.md, "Portable regex").
 * Returns {body, ignoreCase}. Throws ExprError.
 */
export function portableRegex(pattern, pos = 0) {
  const ignoreCase = pattern.startsWith('(?i)');
  const src = ignoreCase ? pattern.slice(4) : pattern;
  const n = src.length;
  let i = 0;
  let inClass = false;
  while (i < n) {
    const c = src[i];
    if (c === '\\') {
      if (i + 1 >= n) throw new ExprError('regex ends with a backslash', pos);
      const d = src[i + 1];
      const size = d === 'x' ? 2 : d === 'u' ? 4 : 0;
      if (size && !new RegExp(`^[0-9A-Fa-f]{${size}}$`).test(src.slice(i + 2, i + 2 + size))) {
        throw new ExprError(`regex escape \\${d} needs ${size} hex digits`, pos);
      }
      if (!size && /[A-Za-z0-9]/.test(d) && !ESC_OK.has(d)) {
        throw new ExprError(`regex escape \\${d} is not portable`, pos);
      }
      i += 2 + size;
      continue;
    }
    if (inClass) {
      inClass = c !== ']';
      i++;
      continue;
    }
    if (c === '[') {
      let j = i + 1;
      if (src.startsWith('^', j)) j++;
      if (src.startsWith(']', j)) throw new ExprError('regex class starting with ] is not portable', pos);
      inClass = true;
      i = j;
      continue;
    }
    const group = src.slice(i + 2, i + 3);
    if (c === '(' && src.startsWith('?', i + 1) && !GROUP_OK.has(group)) {
      throw new ExprError(`regex group (?${group} is not portable`, pos);
    }
    if (c === '{' && src.startsWith(',', i + 1)) throw new ExprError('regex quantifier {,n} is not portable', pos);
    i++;
  }
  // JS `$` (no m flag) already matches only at the very end; Python rewrites it to \Z.
  return { body: src, ignoreCase };
}

/** Compile a portable regex. Throws ExprError. */
export function compileRegex(pattern, pos = 0) {
  const { body, ignoreCase } = portableRegex(pattern, pos);
  try {
    return new RegExp(body, ignoreCase ? 'i' : '');
  } catch (e) {
    throw new ExprError(`invalid regex ${JSON.stringify(pattern)}: ${e.message}`, pos);
  }
}

function step(cur, key) {
  if (Array.isArray(cur)) {
    return typeof key === 'number' && key < cur.length ? cur[key] : null;
  }
  if (isObj(cur)) {
    const k = String(key);
    return hasOwn(cur, k) ? cur[k] : null;
  }
  return null;
}

function inOp(left, node, ctx) {
  if (node.kind === 'range') {
    const lo = ev(node.a, ctx);
    const hi = ev(node.b, ctx);
    return isNum(left) && isNum(lo) && isNum(hi) && lo <= left && left <= hi;
  }
  const right = ev(node, ctx);
  if (Array.isArray(right)) return right.some((x) => eq(left, x));
  if (typeof right === 'string') return typeof left === 'string' && right.includes(left);
  if (isObj(right)) return typeof left === 'string' && hasOwn(right, left);
  return false;
}

function cmpOp(op, left, right) {
  if (op === '==') return eq(left, right);
  if (op === '!=') return !eq(left, right);
  if (op === '=~' || op === '!~') {
    // right is the RegExp compiled at parse time
    const hit = typeof left === 'string' && right.test(left);
    return op === '=~' ? hit : !hit;
  }
  const comparable = (isNum(left) && isNum(right)) || (typeof left === 'string' && typeof right === 'string');
  if (!comparable) return false;
  if (op === '<') return left < right;
  if (op === '<=') return left <= right;
  if (op === '>') return left > right;
  return left >= right;
}

function ev(node, ctx) {
  switch (node.kind) {
    case 'lit':
      return node.a;
    case 'path': {
      let cur = ctx;
      for (const key of node.a) {
        cur = step(cur, key);
        if (cur === null || cur === undefined) return null;
      }
      return cur;
    }
    case 'list':
      return node.a.map((x) => ev(x, ctx));
    case 'not':
      return !truthy(ev(node.a, ctx));
    case 'and':
      return node.a.every((x) => truthy(ev(x, ctx)));
    case 'or':
      return node.a.some((x) => truthy(ev(x, ctx)));
    case 'cmp': {
      const left = ev(node.b, ctx);
      if (node.a === 'in') return inOp(left, node.c, ctx);
      if (node.a === 'not in') return !inOp(left, node.c, ctx);
      return cmpOp(node.a, left, node.c.kind === 're' ? node.c.a : ev(node.c, ctx));
    }
    default:
      throw new ExprError(`bad node ${node.kind}`, 0);
  }
}

/** Evaluate an expression (source string or parsed ExprNode) against `ctx`. */
export function evaluate(srcOrNode, ctx) {
  const node = srcOrNode instanceof ExprNode ? srcOrNode : parse(srcOrNode);
  return ev(node, ctx ?? {});
}

const logged = new Set();

/** True if `when` holds in `ctx`. null/undefined/"" is true; any error is false (warned once). */
export function matches(when, ctx) {
  if (when === null || when === undefined || when === '') return true;
  try {
    return truthy(evaluate(when, ctx));
  } catch (e) {
    try {
      const key = typeof when === 'string' ? when : JSON.stringify(when) ?? String(when);
      if (!logged.has(key)) {
        if (logged.size >= 1024) logged.clear();
        logged.add(key);
        console.warn(`when expression ${JSON.stringify(when)} failed: ${e?.message ?? e}`);
      }
    } catch {
      // logging must never make matches() throw (circular objects, BigInt, ...)
    }
    return false;
  }
}

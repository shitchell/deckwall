# `when` expressions

A small, safe expression language used for `when` rules, event filters and anything
else that needs a condition. It is never `eval`ed: both implementations are
hand-written recursive-descent parsers.

- Python: `app/expr.py`
- JS: `app/ui/js/expr.js`
- Shared test vectors: `spec/expr-vectors.json` (both suites load this one file)
- Rules built on top of it: `app/rules.py`, `app/ui/js/rules.js`, vectors in
  `spec/rules-vectors.json` (see "Rules" below)

## Grammar

Precedence, low to high:

```
expr    := or
or      := and ( '||' and )*
and     := not ( '&&' not )*
not     := '!' not | cmp
cmp     := operand ( ( '==' | '!=' | '<' | '<=' | '>' | '>=' | '=~' | '!~' | 'in' | 'not' 'in' ) operand )?
operand := range | atom
range   := atom '..' atom                       # inclusive numeric range, only valid as RHS of in / not in
atom    := NUMBER | STRING | 'true' | 'false' | 'null' | path | '[' (expr (',' expr)*)? ']' | '(' expr ')'
path    := IDENT ( '.' IDENT | '[' NUMBER ']' )*  # IDENT = [A-Za-z_][A-Za-z0-9_-]* ; '-' allowed inside (e.g. ui.menu-icon)
STRING  := '...' or "..." with \\ \' \" \n escapes
```

Lexical details the grammar leaves implicit:

- `NUMBER := '-'? DIGITS ( '.' DIGITS )?`. A `.` is part of a number only when a digit
  follows it, so `1..5` is the range `1 .. 5`. There is no arithmetic, so the leading `-`
  is only ever a sign (`x > -5`).
- Inside `[ ]` of a path, the NUMBER must be a non-negative integer (`a[0]`, `a[12]`);
  `a[-1]` and `a[1.5]` are parse errors. Leading zeros are allowed and ignored: `o[01]` is
  the index 1, which on an object is the key `"1"` (not `"01"`).
- `true`, `false`, `null`, `in` and `not` are keywords (case-sensitive, whole words).
  They cannot start a path, but may follow a `.` (`a.in` is the key `in` of `a`).
  `notify` and `in-progress` are ordinary identifiers.
- `-` inside an identifier is part of it: `a-b` is one key, not a subtraction.
- `..` is lexed before `.`, so `lo..hi` is a range between two paths.
- Strings accept exactly the escapes `\\`, `\'`, `\"` and `\n`. Any other escape (such as
  `\d`) is a parse error; write `'\\d+'` for the regex `\d+`. An unterminated string is a
  parse error.
- Whitespace (space, tab, CR, LF) separates tokens and is otherwise ignored.
- Comparisons do not chain: `a == b == c` is a parse error.
- `!` binds looser than comparisons (`not := '!' not | cmp`), so `!n == 5` means
  `!(n == 5)`, unlike C or JS, where it would mean `(!n) == 5`.
- The right side of `=~` / `!~` must be a string literal: `s =~ n`, `s =~ ('x')` and
  `s =~ l[0]` are parse errors. The regex is checked and compiled at parse time, so a
  regex is never supplied by data, and an invalid or non-portable regex is a parse error
  (even on a side of `&&` / `||` that would be short-circuited).
- A range anywhere other than the RHS of `in` / `not in` is a parse error (`1..3`,
  `x == 1..3`, `[1..3]`, `x in (1..3)`).
- List literals take no trailing comma. Single `=`, `&`, `|` are parse errors.
- The empty expression is a parse error (but `matches` treats `None` / `""` as true).
- Nesting deeper than 64 levels (`(`, `[`, `!`) is a parse error, so hostile input
  cannot exhaust the stack.

## Semantics

- **Paths.** A path starts at the context object. `.key` indexes an object by key;
  `[N]` indexes a list by integer (and an object by the key `"N"`). Anything missing
  resolves to `null`, never an error: an absent key, an out-of-range index, `.key` on a
  list or scalar, or a step through `null`. Only own keys count (in JS, `constructor` or
  `toString` on a plain object is `null`).
- **Equality.** `==` / `!=` are strict: no type coercion. Numbers compare by value, so
  `1 == 1.0` is true, but `1 == true`, `0 == false`, `"1" == 1` and `null == false` are all
  false. Lists and objects compare structurally (same length/keys, elements equal under
  these same rules).
- **Ordering.** `<`, `<=`, `>`, `>=` compare two numbers or two strings (strings by code
  point in Python, UTF-16 code unit in JS; these differ only for characters beyond the
  BMP, which the vectors avoid). Any other pairing, including anything with `null` or a boolean, is `false`.
- **Regex.** `=~` / `!~`: the RHS is a regex string literal (see "Portable regex"),
  searched, not anchored (Python `re.search`, JS `RegExp.prototype.test`). If the LHS is
  not a string, `=~` is `false` (so `!~` is `true`).
- **`in`.** The RHS can be:
  - a list: membership under `==` semantics;
  - a range `a..b`: `a <= x <= b`; `false` unless `x`, `a` and `b` are all numbers;
  - a string: substring test; `false` unless the LHS is also a string;
  - an object: key membership; `false` unless the LHS is a string.
  Any other RHS (`null`, a number, a boolean) gives `false`.
  `x not in y` is exactly `!(x in y)`.
- **Truthiness** is JS-like: `null`, `false`, `0`, `""`, `[]` and `{}` are falsy;
  everything else is truthy.
- **Results.** `!`, `&&`, `||` and every comparison return booleans. `&&` and `||`
  short-circuit (the skipped side is not evaluated). An atom on its own returns its value (`evaluate("a.b", ctx)` returns the value at
  `a.b`, a list literal returns a list).

- **Large integers.** Python integers are exact; JS numbers are IEEE doubles, so context
  integers above 2^53 (9007199254740992) lose precision in JS, and `==` / ordering on them
  can differ between the server and the browser. Pass such values (IDs, nanosecond
  timestamps) as strings. The vectors avoid them.

## Portable regex

Regexes must mean the same thing in Python `re` and JS `RegExp`, so both implementations
accept only this subset, checked at parse time (anything else is a parse error):

- **Flags:** a single leading `(?i)` makes the match case-insensitive (JS strips it and
  uses the `i` flag). No other inline flag, and `(?i)` anywhere but the very start, is
  accepted: `(?m)`, `(?s)`, `(?i-m)`, `h(?i)e`, `(?i)(?i)h` are errors.
- **Groups:** `( )`, `(?: )`, lookahead `(?= )` and `(?! )` only. `(?P…`, `(?<…` (named
  groups and lookbehind), `(?#…`, and any other `(?` form are errors.
- **Escapes:** `\d \D \w \W \s \S \b \B \n \t \r \f \v`, `\xHH` (exactly 2 hex digits),
  `\uHHHH` (exactly 4), and a backslash before any non-alphanumeric character (`\.`, `\$`,
  `\\`). Every other letter or digit escape is an error: `\A`, `\Z`, `\z`, `\p{…}`, `\k`,
  and `\1` or `\0` (backreferences and octal escapes differ between the engines). A
  trailing lone backslash is an error.
- **Classes:** a class may not start with `]` (`[]a]`, `[^]a]`): Python reads that `]` as
  a literal, JS as an empty class.
- **Quantifiers:** `{,n}` is an error (a quantifier in Python, literal text in JS). `{n}`,
  `{n,}`, `{n,m}`, `*`, `+`, `?` and lazy forms are fine.
- **ASCII semantics:** Python compiles with `re.ASCII`, so `\d`, `\w` and `\b` match ASCII
  only, as in JS without the `u` flag. Two differences remain, and the vectors avoid them:
  JS `\s` also matches non-ASCII whitespace (such as U+00A0), and JS `(?i)` folds
  non-ASCII letters (`é`/`É`) where Python's ASCII mode does not.
- **`$`** matches only at the very end of the string in both. JS `$` (no `m` flag) already
  does; Python's `$` would also match before a trailing newline, so the Python side rewrites
  every unescaped `$` outside a class to `\Z`. `^` matches only at the start in both.

## API

Python (`app.expr`) and JS (`app/ui/js/expr.js`) export the same names (the AST class is
`Node` in Python and `ExprNode` in JS, so it does not shadow the DOM's `Node`):

- `parse(src) -> Node`: raises `ExprError(message, pos)` (`pos` is a 0-based character
  offset into `src`). Results are cached (LRU, 512 entries).
- `evaluate(src_or_node, ctx) -> value`: parses if given a string (raising `ExprError` on
  a parse error). Evaluating a parsed node never raises: every type mismatch is `null` or
  `false`.
- `truthy(v) -> bool`
- `matches(when, ctx) -> bool`: `None` / `""` (JS also `undefined`) means `true`.
  Otherwise `truthy(evaluate(when, ctx))`. Any error (parse, evaluation, or a non-string
  `when`) gives `false` and is logged once per distinct `when`. It never raises, even when
  `when` cannot be printed.

## Test vectors (`spec/expr-vectors.json`)

A JSON array. Each element is one of:

- `{"expr": str, "ctx": object, "result": any}`: `evaluate(expr, ctx)` must equal
  `result` under the `==` semantics above (and booleans must be booleans).
- `{"expr": str, "ctx"?: object, "error": true}`: `evaluate(expr, ctx)` must raise
  `ExprError` (`ctx` defaults to `{}`).

An optional `"note"` is a human-readable label. Both suites also check that
`matches(expr, ctx) == truthy(result)` for result vectors and is `false` for error
vectors.

## Rules

A *rule spec* is either a non-list value or a list of elements. Each element is:

- a non-object value (scalar or list): an unconditional value;
- an object with an optional `"when"`. If the object has `"value"`, that is its value;
  otherwise its value is the object minus `when`.

A non-list spec is treated as a one-element list, so a bare scalar or a plain object is
one unconditional value (and a bare object with a `when` is conditional). A `null` spec
(JS: also `undefined`) means "no rules": nothing matches, so callers can pass a missing
setting straight through and get their default.

- `resolve_value(spec, ctx, default=None)`: the value of the **last** matching element,
  or `default`.
- `resolve_merge(spec, ctx) -> dict`: a shallow merge, in order, of the values of every
  matching element whose value is an object (for an element without `"value"`, that is the
  object minus `when`). Non-object values are skipped.
- `matching(spec, ctx) -> list`: all matching elements (the raw elements), in order.
- `explain(spec, ctx) -> int | None`: the index of the winning (last matching) element,
  or `None` (JS: `null`). A non-list spec has index 0.

`spec/rules-vectors.json` is a JSON array of
`{"fn": "resolve_value" | "resolve_merge" | "matching" | "explain", "spec": any,
"ctx": object, "default"?: any, "result": any, "note"?: str}`.

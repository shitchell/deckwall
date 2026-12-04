import { test } from 'node:test';
import assert from 'node:assert/strict';
import { toHTMLString, renderMarkdown, parseInline, MAX_DEPTH } from '../../app/ui/js/markdown.js';
import { installFakeDOM } from './fakedom.mjs';

const md = (s) => toHTMLString(s);

test('headings and paragraphs', () => {
  assert.equal(md('# Title\n\nHello\nworld'), '<h1>Title</h1><p>Hello world</p>');
  assert.equal(md('###### six'), '<h6>six</h6>');
  assert.equal(md('####### seven'), '<p>####### seven</p>');
});

test('hard line breaks: two trailing spaces or a backslash end a line inside a paragraph', () => {
  assert.equal(md('Teams **4**  \nOutlook **9**'), '<p>Teams <strong>4</strong><br>Outlook <strong>9</strong></p>');
  assert.equal(md('a\\\nb'), '<p>a<br>b</p>');
  assert.equal(md('a \nb'), '<p>a b</p>', 'one space is a soft break');
  assert.equal(md('last line  '), '<p>last line</p>', 'not at the end of the paragraph');
});

test('inline emphasis and code', () => {
  assert.equal(md('**b** and *i* and _i2_ and __b2__'), '<p><strong>b</strong> and <em>i</em> and <em>i2</em> and <strong>b2</strong></p>');
  assert.equal(md('`a *not em* <b>`'), '<p><code>a *not em* &lt;b&gt;</code></p>');
  assert.equal(md('snake_case_name'), '<p>snake_case_name</p>');
  assert.equal(md('\\*literal\\*'), '<p>*literal*</p>');
  assert.equal(md('a * b * c'), '<p>a * b * c</p>');
  assert.equal(md('***both***'), '<p><strong><em>both</em></strong></p>');
});

test('fenced code keeps content verbatim and escaped', () => {
  assert.equal(md('```js\nif (a < b) **x**\n```'), '<pre><code class="language-js">if (a &lt; b) **x**</code></pre>');
  assert.equal(md('~~~\nx\n~~~'), '<pre><code>x</code></pre>');
  // unterminated fence runs to the end
  assert.equal(md('```\nx\ny'), '<pre><code>x\ny</code></pre>');
  // a hostile language tag cannot inject attributes
  assert.equal(md('```" onclick="x\nz\n```'), '<pre><code>z</code></pre>');
});

test('lists, ordered lists and nesting', () => {
  assert.equal(md('- a\n- b'), '<ul><li>a</li><li>b</li></ul>');
  assert.equal(md('1. a\n2. b'), '<ol><li>a</li><li>b</li></ol>');
  assert.equal(md('* a\n  - n1\n  - n2\n* b'), '<ul><li>a<ul><li>n1</li><li>n2</li></ul></li><li>b</li></ul>');
  assert.equal(md('3. three\n4. four'), '<ol start="3"><li>three</li><li>four</li></ol>');
});

test('checklists', () => {
  assert.equal(
    md('- [ ] todo\n- [x] done'),
    '<ul class="checklist"><li class="task"><input type="checkbox" disabled="">todo</li>' +
      '<li class="task done"><input type="checkbox" disabled="" checked="">done</li></ul>',
  );
});

test('links: http(s) only, rel=noopener', () => {
  assert.equal(
    md('[site](https://example.com/a?b=1&c=2)'),
    '<p><a href="https://example.com/a?b=1&amp;c=2" rel="noopener noreferrer" target="_blank">site</a></p>',
  );
  assert.equal(md('<http://x.org>'), '<p><a href="http://x.org" rel="noopener noreferrer" target="_blank">http://x.org</a></p>');
  assert.equal(md('[**bold** link](http://x.org)'), '<p><a href="http://x.org" rel="noopener noreferrer" target="_blank"><strong>bold</strong> link</a></p>');
});

test('tables with alignment', () => {
  assert.equal(
    md('| a | b |\n|:--|--:|\n| 1 | *2* |\n| 3 |'),
    '<table><thead><tr><th style="text-align:left">a</th><th style="text-align:right">b</th></tr></thead>' +
      '<tbody><tr><td style="text-align:left">1</td><td style="text-align:right"><em>2</em></td></tr>' +
      '<tr><td style="text-align:left">3</td><td style="text-align:right"></td></tr></tbody></table>',
  );
  assert.equal(md('a | b\n---|---\nc | d'), '<table><thead><tr><th>a</th><th>b</th></tr></thead><tbody><tr><td>c</td><td>d</td></tr></tbody></table>');
});

test('blockquotes and rules', () => {
  assert.equal(md('> quoted\n> **more**\n\nafter'), '<blockquote><p>quoted <strong>more</strong></p></blockquote><p>after</p>');
  assert.equal(md('> # h\n> - a'), '<blockquote><h1>h</h1><ul><li>a</li></ul></blockquote>');
  assert.equal(md('a\n\n---\n\nb'), '<p>a</p><hr><p>b</p>');
});

test('XSS: raw HTML is text', () => {
  assert.equal(md('<script>alert(1)</script>'), '<p>&lt;script&gt;alert(1)&lt;/script&gt;</p>');
  assert.equal(md('<img src=x onerror=alert(1)>'), '<p>&lt;img src=x onerror=alert(1)&gt;</p>');
  assert.equal(md('# <b onmouseover="x">'), '<h1>&lt;b onmouseover=&quot;x&quot;&gt;</h1>');
});

test('XSS: dangerous link schemes render as plain text', () => {
  for (const url of ['javascript:alert(1)', 'JAVASCRIPT:alert(1)', ' javascript:alert(1)', 'java\tscript:x', 'data:text/html,<script>', 'vbscript:x', '//evil.com', '/relative']) {
    const out = md(`[click](${url})`);
    assert.ok(!out.includes('<a'), `${JSON.stringify(url)} -> ${out}`);
    assert.ok(out.includes('click'), out);
  }
  assert.ok(!md('<javascript:alert(1)>').includes('<a'));
});

test('XSS: attribute injection through hrefs is escaped', () => {
  const out = md('[x](https://a.com/"onmouseover="alert(1))');
  assert.ok(!/<a [^>]*onmouseover=/.test(out), out);
  const out2 = md("[x](https://a.com/'><script>alert(1)</script>)");
  assert.ok(!out2.includes('<script>'), out2);
});

test('non-string input renders as empty / stringified', () => {
  assert.equal(md(null), '');
  assert.equal(md(undefined), '');
  assert.equal(md(42), '<p>42</p>');
});

test('renderMarkdown builds the same DOM as toHTMLString, without innerHTML', () => {
  const doc = installFakeDOM();
  const src = '# T\n\n- [x] a <b>\n- [ ] [l](https://e.com)\n\n| h |\n|---|\n| `c` |\n\n> q\n\n```\n<x>\n```';
  const frag = renderMarkdown(src, doc);
  const host = doc.createElement('div');
  host.appendChild(frag); // fake DOM throws on any innerHTML write
  assert.equal(host.innerHTML, toHTMLString(src));
});

// ------------------------------------------------- hostile input (review)

const timed = (s) => {
  const a = performance.now();
  const out = md(s);
  return { out, ms: performance.now() - a };
};

test('headings: trailing #s, bare #, and 10k spaces stay linear', () => {
  assert.equal(md('## Title ##'), '<h2>Title</h2>');
  assert.equal(md('# Title#'), '<h1>Title#</h1>');
  assert.equal(md('# ###'), '<h1></h1>');
  assert.equal(md('#'), '<h1></h1>');
  assert.equal(md('#\tTab'), '<h1>Tab</h1>');
  assert.equal(md('#nospace'), '<p>#nospace</p>');
  const r = timed('# a' + ' '.repeat(10000) + 'x');
  assert.ok(r.ms < 50, `${r.ms}ms`);
  assert.ok(r.out.startsWith('<h1>a'));
});

test('emphasis: unclosed delimiters stay linear', () => {
  for (const s of ['*a '.repeat(8000), '*a _b '.repeat(8000), '**a '.repeat(8000), '``a '.repeat(8000)]) {
    const r = timed(s);
    assert.ok(r.ms < 200, `${JSON.stringify(s.slice(0, 6))}: ${r.ms}ms`);
  }
  // memoised failures don't break later valid matches
  assert.equal(md('*a* x *b*'), '<p><em>a</em> x <em>b</em></p>');
  assert.equal(md('**a** and **b** *c'), '<p><strong>a</strong> and <strong>b</strong> *c</p>');
});

test('nesting is capped at MAX_DEPTH: deeper renders as text, no RangeError', () => {
  const r = timed('>'.repeat(8000) + ' x');
  assert.ok(r.ms < 200, `${r.ms}ms`);
  assert.equal((r.out.match(/<blockquote>/g) || []).length, 16);
  assert.ok(r.out.includes('&gt;'));
  const lines = Array.from({ length: 3000 }, (_, i) => ' '.repeat(2 * i) + '- x').join('\n');
  const r2 = timed(lines);
  assert.ok(r2.ms < 500, `${r2.ms}ms`);
  assert.ok((r2.out.match(/<ul>/g) || []).length <= 17);
  // inline nesting (emphasis/links) has its own cap
  assert.deepEqual(parseInline('*a*', MAX_DEPTH - 1), [{ tag: 'em', attrs: null, children: ['a'] }]);
  assert.deepEqual(parseInline('*a*', MAX_DEPTH), ['*a*']);
});

test('input over 64 KB is truncated with a marker', () => {
  const out = md('a'.repeat(70000));
  assert.ok(out.length < 66000);
  assert.ok(out.endsWith('… (truncated)</p>'), out.slice(-40));
});

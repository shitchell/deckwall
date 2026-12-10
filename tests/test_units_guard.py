"""Guard against ad-hoc time, date and unit formatting outside `units`.

Every built-in surface formats times, dates and measurements through `app/units.py` /
`app/ui/js/units.js` (and the `template` filters built on them), so the `clock` and `units`
settings reach everything. This test scans the code for the usual ways a surface formats on
its own and fails on any hit that isn't on the short allow-list below.
"""

import io
import os
import re
import tokenize
import unittest

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))

PATTERNS = {
    "getHours/getMinutes": re.compile(r"\.get(?:UTC)?(?:Hours|Minutes)\("),
    "toLocale*": re.compile(r"\.toLocale(?:Time|Date)?String\("),
    "strftime": re.compile(r"\bstrftime\("),
    "°F/°C literal": re.compile("°[FC]"),
    "weekday table": re.compile(
        r"(?i)(?:\b(?:sun|mon|tue|wed|thu|fri|sat)\w*\b\W+){3}"
    ),
    "month table": re.compile(
        r"(?i)(?:\b(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)\w*\b\W+){3}"
    ),
    "Intl.DateTimeFormat": re.compile(r"\bIntl\.DateTimeFormat\b"),
    # hand-built HH:MM: "%02d:%02d" % (...), "{:02d}:{:02d}", f"{h:02}:{m:02}"
    "hand-built HH:MM": re.compile(r"%0?2d:%0?2d|\{[^{}]*:0?2d?\}:\{[^{}]*:0?2d?\}"),
    # Python: an hour and a minute composed on one line (t.hour ... t.minute)
    "hour/minute composition": re.compile(r"\.hour\b.*\.minute\b"),
}

# Patterns checked only in one language. (In JS, "time.hour, time.minute" is rule help
# text; JS display code would need getHours/getMinutes, caught above.)
PY_ONLY = {"hour/minute composition"}

# The formatters themselves.
SKIP = {
    "app/units.py",
    "app/ui/js/units.js",
    "app/template.py",
    "app/ui/js/template.js",
}

# (file, pattern) -> reason. Every entry must still match something.
ALLOW = {
    ("app/ui/js/store.js", "getHours/getMinutes"): (
        "time.hour / time.minute in the `when` rule context: numbers for rules, not display"
    ),
    ("app/server.py", "strftime"): (
        "time.date (YYYY-MM-DD) in the server-side `when` rule context, not display"
    ),
    ("app/ui/js/views/clock.js", "strftime"): (
        "hints() compares days as %Y-%m-%d (not shown); an explicit `format` option is the"
        " owner's own and wins by design"
    ),
    ("app/ui/js/views/calendar.js", "weekday table"): (
        "DOW parses `weekStart` config values ('mon', 'sun'); the header goes through"
        " units date:weekday"
    ),
    ("examples/satellite-work/plugins/m365.py", "weekday table"): (
        "_day_label on the satellite, kept for homes before the units settings (design:"
        " the plugin keeps sending `time`/labels for older homes); a satellite can't read"
        " the home's prefs, and newer homes format start/end through units"
    ),
    ("examples/satellite-work/plugins/m365.py", "month table"): (
        "_day_label on the satellite, kept for homes before the units settings (see the"
        " weekday-table entry)"
    ),
    ("examples/satellite-work/plugins/m365.py", "hand-built HH:MM"): (
        "_hm builds the legacy `time` text on the satellite for homes before the units"
        " settings (see the weekday-table entry)"
    ),
    ("examples/satellite-work/plugins/m365.py", "hour/minute composition"): (
        "_hm, the same legacy `time` text (see the hand-built HH:MM entry)"
    ),
    ("app/todo/text.py", "strftime"): (
        "file format (c:/d: stamps in the todo file's metadata comments), not display"
    ),
    ("examples/satellite-work/plugins/m365.py", "strftime"): (
        "Graph API calendarView query bounds (UTC wire format), not display"
    ),
}


def _scanned_files():
    out = []
    for base, exts in (
        ("app/ui/js", (".js",)),
        ("app", (".py",)),
        ("app/sources", (".py",)),
        ("app/todo", (".py",)),
    ):
        recurse = base == "app/ui/js"
        top = os.path.join(ROOT, base)
        for dirpath, dirnames, filenames in os.walk(top):
            dirnames.sort()
            for name in sorted(filenames):
                if name.endswith(exts):
                    out.append(os.path.relpath(os.path.join(dirpath, name), ROOT))
            if not recurse:
                break
    ex = os.path.join(ROOT, "examples")
    for d in sorted(os.listdir(ex)):
        plugins = os.path.join(ex, d, "plugins")
        if os.path.isdir(plugins):
            for name in sorted(os.listdir(plugins)):
                if name.endswith(".py"):
                    out.append(os.path.relpath(os.path.join(plugins, name), ROOT))
    return [p.replace(os.sep, "/") for p in out if p.replace(os.sep, "/") not in SKIP]


def strip_js(src):
    """Blank out // and /* */ comments, keeping strings and line numbers."""
    out = []
    i, n = 0, len(src)
    quote = None
    while i < n:
        c = src[i]
        if quote:
            out.append(c)
            if c == "\\" and i + 1 < n:
                out.append(src[i + 1])
                i += 2
                continue
            if c == quote:
                quote = None
            i += 1
            continue
        if c in "'\"`":
            quote = c
            out.append(c)
            i += 1
            continue
        if src.startswith("//", i):
            j = src.find("\n", i)
            j = n if j < 0 else j
            i = j
            continue
        if src.startswith("/*", i):
            j = src.find("*/", i + 2)
            j = n if j < 0 else j + 2
            out.append(re.sub(r"[^\n]", " ", src[i:j]))
            i = j
            continue
        out.append(c)
        i += 1
    return "".join(out)


def strip_py(src):
    """Blank out comments and docstrings, keeping other strings and line numbers."""
    lines = src.splitlines(True)
    drop = []  # (start, end) positions to blank
    prev = tokenize.INDENT
    for tok in tokenize.generate_tokens(io.StringIO(src).readline):
        if tok.type == tokenize.COMMENT:
            drop.append((tok.start, tok.end))
        elif tok.type == tokenize.STRING and prev in (
            tokenize.INDENT,
            tokenize.NEWLINE,
            tokenize.DEDENT,
        ):
            drop.append((tok.start, tok.end))
        if tok.type not in (tokenize.NL, tokenize.COMMENT):
            prev = tok.type
    for (sr, sc), (er, ec) in reversed(drop):
        if sr == er:
            ln = lines[sr - 1]
            lines[sr - 1] = ln[:sc] + " " * (ec - sc) + ln[ec:]
        else:
            lines[sr - 1] = lines[sr - 1][:sc] + "\n"
            for r in range(sr, er - 1):
                lines[r] = "\n"
            lines[er - 1] = " " * ec + lines[er - 1][ec:]
    return "".join(lines)


def scan(text, path):
    """Return [(pattern name, line number, line)] for every hit in `text`."""
    code = strip_py(text) if path.endswith(".py") else strip_js(text)
    hits = []
    for no, line in enumerate(code.splitlines(), 1):
        for name, rx in PATTERNS.items():
            if name in PY_ONLY and not path.endswith(".py"):
                continue
            if rx.search(line):
                hits.append((name, no, line.strip()))
    return hits


def scan_repo():
    found = {}
    for rel in _scanned_files():
        with open(os.path.join(ROOT, rel), encoding="utf-8") as f:
            for name, no, line in scan(f.read(), rel):
                found.setdefault((rel, name), []).append((no, line))
    return found


class UnitsGuardTest(unittest.TestCase):
    maxDiff = None

    def test_no_ad_hoc_formatting(self):
        found = scan_repo()
        bad = [
            "%s:%d [%s] %s" % (rel, no, name, line)
            for (rel, name), hits in sorted(found.items())
            if (rel, name) not in ALLOW
            for no, line in hits
        ]
        self.assertEqual(
            bad,
            [],
            "format through units (app/units.py, app/ui/js/units.js) or add an"
            " allow-list entry with a reason:\n  " + "\n  ".join(bad),
        )

    def test_allow_list_not_stale(self):
        found = scan_repo()
        stale = sorted(k for k in ALLOW if k not in found)
        self.assertEqual(stale, [], "allow-list entries that match nothing")

    def test_allow_list_has_reasons(self):
        for key, reason in ALLOW.items():
            self.assertTrue(reason and len(reason) > 15, key)

    def test_scanner_bites(self):
        js = "const s = new Date().toLocaleTimeString();\n"
        self.assertEqual([h[0] for h in scan(js, "x.js")], ["toLocale*"])
        js = "el.textContent = d.getHours() + ':' + d.getMinutes();\n"
        self.assertIn("getHours/getMinutes", [h[0] for h in scan(js, "x.js")])
        js = "const DAYS = ['Sun', 'Mon', 'Tue', 'Wed'];\n"
        self.assertEqual([h[0] for h in scan(js, "x.js")], ["weekday table"])
        js = "const M = ['January', 'February', 'March'];\n"
        self.assertEqual([h[0] for h in scan(js, "x.js")], ["month table"])
        py = "label = '%d°F' % t\n"
        self.assertEqual([h[0] for h in scan(py, "x.py")], ["°F/°C literal"])
        js = "const f = new Intl.DateTimeFormat('en', { hour: 'numeric' });\n"
        self.assertEqual([h[0] for h in scan(js, "x.js")], ["Intl.DateTimeFormat"])
        py = "s = '%02d:%02d' % (h, m)\n"
        self.assertEqual([h[0] for h in scan(py, "x.py")], ["hand-built HH:MM"])
        py = "s = '{:02d}:{:02d}'.format(h, m)\n"
        self.assertEqual([h[0] for h in scan(py, "x.py")], ["hand-built HH:MM"])
        py = "s = f'{t.hour:02}:{t.minute:02}'\n"
        self.assertIn("hand-built HH:MM", [h[0] for h in scan(py, "x.py")])
        py = "s = str(t.hour) + ':' + str(t.minute)\n"
        self.assertEqual([h[0] for h in scan(py, "x.py")], ["hour/minute composition"])
        js = "const help = 'time.hour, time.minute';\n"
        self.assertEqual(scan(js, "x.js"), [])
        py = "s = time.strftime('%H:%M')\n"
        self.assertEqual([h[0] for h in scan(py, "x.py")], ["strftime"])

    def test_comments_and_docstrings_ignored(self):
        js = "// d.getHours() °C\n/* toLocaleString( */ const url = 'http://x';\n"
        self.assertEqual(scan(js, "x.js"), [])
        py = '"""Mon Tue Wed °F."""\n\n\ndef f():\n    """strftime( here."""\n    return 1  # °C\n'
        self.assertEqual(scan(py, "x.py"), [])

    def test_strings_still_scanned(self):
        js = "const s = '// not a comment °C';\n"
        self.assertEqual([h[0] for h in scan(js, "x.js")], ["°F/°C literal"])


if __name__ == "__main__":
    unittest.main()

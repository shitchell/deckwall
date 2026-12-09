---
name: deckwall
description: Drive the deckwall wall dashboard (a tablet on the wall) through its `deckwall` CLI — show text, markdown, numbers, tables or HTML on the screen, set the persistent claude card, switch dashboards, read what is on screen and source values, run source actions (check off a todo), upload photos, and watch the event stream. Use when the user says "show me X on the tablet/dashboard/wall", "put this on the deckwall", "what's on the screen", "switch the dashboard to …", "tell me when I check off …", or asks to change deckwall config, albums or sources.
---

# deckwall

`deckwall` is a client of the server's HTTP API. Server: `--server URL`, else
`$DECKWALL_SERVER`, else `~/.config/deckwall/cli.json`, else a 3 s LAN discovery,
else `http://localhost:8088`. If a PIN is set, mutations need a token: run
`deckwall login --server http://HOST:8088` once (login needs --server the first time;
it prompts, and the user should type the PIN, not you). Tokens are stored per server
and are never sent to a server found by LAN discovery.

Output: data commands print one line of compact JSON (pipe to `jq`); mutations print
a short line. `--json` forces JSON. Exit codes: 0 ok, 1 server or API error (message on
stderr), 2 usage error, 130 interrupted.
Values for `--md`, `--data`, `--options`, `--html` and `config set` accept `-` (stdin)
and `@file` (`@@x` is a literal `@x`): prefer them for multi-line content. The
positional TEXT of `show` is always literal (`"@guy lunch"` is fine); only `-` reads stdin.

## The 12 most useful invocations

```sh
deckwall show "Build is green" --ttl 2m          # plain text overlay (default ttl 15m)
deckwall show --md - --title "Plan" < plan.md    # markdown overlay from stdin
deckwall show --view table --data @rows.json --options '{"columns":["name","eta"]}' --pin
deckwall show --md @notes.md --canvas            # full claude dashboard, not an overlay
deckwall dismiss                                 # end the active show
deckwall card claude --md @today.md              # the persistent claude card (--clear)
deckwall get screen                              # what is on screen right now
deckwall get values | jq '.weather.value'        # every source's latest value
deckwall screen --dashboard work                 # switch (manual hold); "auto" resumes rules
deckwall screen --toast "Tea's ready"            # brief toast
deckwall action todo toggle --arg id=3 --arg text=milk   # run a source action
deckwall events watch --when "type == 'action.done'"     # stream events (see Monitor)
```

More: `get config [KIND [ID]]`, `config set KIND ID @obj.json`, `config rm KIND ID`,
`config undo`, `sources ls|test ID|refresh ID`, `albums ls|mk A|put A FILES…|get A -o
a.zip|rm A [--force]`, `nodes ls|pair NAME URL` (token on stdin), `secret set NAME` (value on stdin;
never put a secret in argv), `update status|check|apply [--node NAME]` (self-update from GitHub
releases; `apply` restarts the server). Config kinds: sources, cards, dashboards, themes, webhooks.

## Show payload views

`show` / `card claude` build `{title, view, data, md, html, options}`:

| view | data |
|---|---|
| `text` (positional TEXT) | a string |
| `markdown` (`--md`) | — (uses `md`) |
| `html` (`--html FILE`) | — sandboxed iframe, scripts allowed, no network |
| `bignum` | number, string or `{value, label, unit}` |
| `list` | strings or `{text, sub, done, url}` (checklist if any `done`) |
| `table` | array of objects; `options.columns = ["key" or {key,label}]` |
| `kv` | object or `[[k, v]]` |
| `counters` | anything; `options.items = [{"icon":"mail","value":"{{data.n}}","label":"Mail"}]` (icons: mail chat bell ticket build calendar alert check star, or any text) |
| `sparkline` | numbers or `{t, v}` |
| `logtail` | string or array of lines; `options.maxLines` |
| `image` | URL or `{src, fit}` |
| `template` | anything; `options.template` e.g. `"{{ now \| strftime:'%H:%M' }}"` |
| `clock` | none; `options.zones = [{"label","tz"}]` (IANA names ok), `showLocal`, `showDate` |

Show flags: `--ttl 30s|15m|1h`, `--pin` (stays until dismissed), `--canvas` (switches
to the `claude` dashboard; ending the show restores the previous one). A new show
replaces the old one.

## Watching events with the Monitor tool

`events watch` prints one JSON line per bus event, flushed, skips pings, and
reconnects by itself from the last id. Each line becomes one notification, so always
filter with `--when`:

```
Monitor(
  command: "deckwall events watch --when \"type == 'action.done' && source == 'todo'\"",
  description: "deckwall: todo items checked off",
  timeout_ms: 1800000,
)
```

When it expires, re-arm with `--since <last id you saw>` so nothing is missed.
Outages go to stderr ("disconnected (...), retrying"); add `--status` to also get
`{"type": "watch.disconnected"}` / `{"type": "watch.reconnected"}` lines on stdout.
For "tell me once when X", prefer Bash `run_in_background` with
`deckwall events watch --when '…' --count 1`: it exits after the first match
(don't pipe to `head`; the watcher would linger until a second event).

Useful filters (`type` plus event fields): `type == 'action.done'` (`source`,
`action`, `args`, `item`), `type == 'card.tap'` (`card`, `dashboard`, `item`),
`type == 'source.error'` (`source`, `error`), `type == 'show.dismissed'`
(`show_id`, `reason`: timeout/tap/api/replaced), `type == 'source.changed'`,
`type == 'album.added'`. Without `--since`, only new events are streamed; with
`--since N` buffered events after N replay first.

## Notes

- The screen is a wall tablet that others may see: keep shows short and glanceable.
- `get screen` shows `show`, `toast`, `claude`, `dashboard`, `manual`, `focus`.
- `config set` replies `422` with a list of problems when an object is invalid.

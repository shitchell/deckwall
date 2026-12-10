# Units: system-wide 24h clock and Imperial/Metric, through one formatter

Agreed with Shaun on 2026-12-09. Branch `feat/units` off `main` at `f0b3188` (v0.9.1 + status).

## The ask (verbatim)

> "can we have a system-level setting for both 24H and Imperial/Metric?"

Sent while the design was being explored:

> "and then make sure anywhere that uses time/temperature (or any future metric) uses some
> standard object / class / typing / functions so that it inherits the change automatically?"

On defaults:

> "we'll use my preference for defaults :p 24H and metric :)"

On scope (he replaced YAGNI with this rule; it decided the "also in scope" list below):

> "i actually prefer YMGNI: look at the ratio of 1) how cheap it is now vs 2) how much future
> flexibility it buys us vs 3) how likely the future flexibility is to come up. something like
> `(effortSavedLater * probabilityOfNeedingFutureFlexibility) / effortNow`. if that ratio is
> big enough, then go ahead and add it now."

Choices made through multiple-choice questions:
- **Scope:** "Everything built-in": the clock view, calendar meeting times, template time and
  temperature filters, html cards such as the K88 weather card, and the world clock's
  temperatures.
- **Approach:** "Central formatter", not typed values in data and not server pre-formatting.

Rationale for the two choices: TBD (picked from options; the option text is in the
"Approach" section).

## Context

Before this change every surface formatted on its own:
- the `clock` view defaults to `%H:%M`;
- templates use `strftime:FMT`, `celsius` and `fahrenheit`;
- the m365 plugin formats meeting times on the satellite (`time: "09:00–09:30"`) and day
  labels (`_day_label`);
- the world card switches °F/°C per screen with `ui.celsius`;
- the K88 weather card (an `html` card fed by a `command` source,
  `k88-tablet/tablet/weather-card.py`) formats in Python.

## Design

### Settings

| key | values | default | registry level |
|---|---|---|---|
| `clock` | `"24h"`, `"12h"` | `"24h"` | basic |
| `units` | `"metric"`, `"imperial"` | `"metric"` | basic |

Plain values, registered in `spec/registry.json` (group: a "Region" group, or the nearest
existing one), so `/settings` → System shows them as selects. An unknown value falls back to
the default, with the usual warning.

### The `units` module (one formatter)

`app/units.py` and `app/ui/js/units.js`, kept identical by `spec/units-vectors.json` (both
test suites run it, as with `template`, `expr` and the others).

A **registry of kinds**. Each kind turns a raw value, the unit the source used, and the
resolved prefs `{clock, units}` into a string. Kinds:

| kind | input | metric / 24h | imperial / 12h | variants |
|---|---|---|---|---|
| `time` | ISO string, epoch seconds, or a time object from `tz` | `19:24` | `7:24 PM` | `short` (hour labels: `19` / `7p`), `seconds` |
| `date` | as `time` | today's look (`Tue 9 Dec`) | the same (no date-order setting yet) | `long`, `short` |
| `temp` | number + from-unit `C`/`F` (default `C`) | `11°` | `52°` | `unit` (`11°C`) |
| `speed` | number + `kmh`/`mph`/`ms`/`kn` (default `kmh`) | `14 km/h` | `9 mph` | |
| `precip` | number + `mm`/`in` (default `mm`) | `2.5 mm` | `0.1 in` | |
| `distance` | number + `km`/`mi`/`m` (default `km`) | `3.2 km` | `2 mi` | |

The rules:
- **Data stays raw.** Sources return ISO times and plain numbers; only renderers call
  `units`, so rules such as `data.temp < 50` keep working.
- **An explicit format wins.** `strftime:'%H:%M'` or a clock `format` keeps exactly that. No
  format means "follow the setting".
- **Unparseable input passes through unchanged**, as filters already do.
- **Prefs resolve card → system:** a card's `options.clock` / `options.units` override the
  settings for that card. One resolver function, so adding a per-screen level later is one
  line.
- **Adding a metric** = one registry entry plus vectors; every surface below picks it up.

### Where it is used

| Surface | After |
|---|---|
| Template filters (Py + JS) | `\|time[:variant]`, `\|date[:variant]`, `\|temp[:from]`, `\|speed[:from]`, `\|precip[:from]`, `\|distance[:from]`. `strftime` without a format follows `clock` for its time part. `celsius` / `fahrenheit` stay as plain converters. |
| Template context | `settings.clock`, `settings.units` (and the card's resolved prefs) are readable in templates and `when` rules |
| Table columns | `type: "time"`, `"date"`, `"temp"`, `"speed"`, `"precip"`, `"distance"`, with `from` and `variant` |
| `clock` view | no `format` → follows `clock`; `showDate` goes through `date` |
| `calendar` view and calendar items | meeting times built from `start`/`end` through `time`; day labels through `date`. The m365 plugin keeps sending `time` for older homes. |
| `html` view | the srcdoc also gets the resolved prefs and a small `deckwall.fmt` (the same kinds). Elements marked `data-time="now"\|<iso>`, `data-temp="52" data-from="F"` (and the other kinds) are filled in, `now` ticks, and the frame redraws when a pref changes. |
| K88 weather card script | emits raw values in `data-*` attributes, no formatting of its own |
| K88 world card | `extra` uses `\|temp`; the `ui.celsius` toggle and its menu item go |

Server-side templates (webhook text, source fields) use `app/units.py` with the home node's
settings. Satellites format nothing new.

### Guard against drift

A test scans `app/ui/js/views/`, `app/ui/js/*.js`, `app/*.py` and the bundled plugins for
ad-hoc formatting: `getHours`/`getMinutes` used for display, `toLocaleTimeString`,
`toLocaleDateString`, `strftime(` outside `units` and `template`, literal `°F`/`°C`, month
or weekday name tables. Anything not on a short allow-list (with a reason per entry) fails.

### Plumbing and errors

- The settings travel in the config the client already receives. A change re-renders cards
  the way a theme change does; no reload.
- An unknown kind or bad value renders the input unchanged; an unknown setting value warns
  and uses the default.

### Testing

- `spec/units-vectors.json`, run by Python and JS.
- Unit tests for each filter, column type, the clock default, calendar times, the html
  injection, card-level override, and the guard test.
- E2E (latest Chromium and 106): flip `clock` and `units` in `/settings` and check that a
  clock card, a table `time` column and an html `data-temp` element change without a reload.

### Rollout

1. Release deckwall **v0.10.0**; auto-update installs it on the K88, libre and work.
2. Move the K88's weather card script to `data-*` output, and its world card to `|temp`.
3. Docs: `docs/config.md` (Settings, Templates, Views), `docs/USER-GUIDE.md`,
   `docs/DECISIONS.md`.

## YMGNI scope review

`ratio = (effortSavedLater × likelihood) / effortNow`, as Shaun defined it.

| Item | Cost now | Saved later | Likelihood | Call |
|---|---|---|---|---|
| Per-card override (`options.clock` / `options.units`) | small: every call already goes through one resolver | large: every call site touched again | medium | **in** |
| `speed`, `precip`, `distance` kinds | tiny each | medium | medium-high (wind and rain amounts are the next weather fields) | **in** |
| `date` kind (centralise day labels; no new setting) | small | large (date code spreads; the guard can't see it) | medium (a date-order setting becomes one line) | **in** |
| Per-screen override | trivial later (one resolver) | small | low | out |
| Rule-spec values for the settings | small | small | low | out |
| Locale languages | large | large | very low | out |

The cost, saved-later and likelihood estimates, and the in/out calls, are the orchestrator's
(Claude's), applying Shaun's rule. He approved the list ("awesome :)").

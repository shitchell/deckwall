# Card focus modes (magnify) and the overflow fade: design

Validated with Shaun on 2026-12-06. Items 6 and 7 of the 2026-12-06 list in `docs/STATUS.md`.

## The asks (verbatim)

> "fixing some of the cards to not maximize if there is no benefit / adding a thing so that maximized cards zoom (e.g.: tapping on the world clock right now just fills the whole screen with a lot of dead space and a tiny clock; wouldn't be so bad if the clock zoomed in)"

> "can you add one more todo for adding a fade at the bottom of containers where there is overflow content to be shown?"

## 1. A per-card `focus` option

Asked how a card should grow, Shaun chose **magnify** (scale the whole card like a picture) over
re-laying out each view bigger. He picked the recommended option; user rationale TBD. Claude's
reasons for recommending it: it works for every view with no per-view code (template cards are
free-form HTML that can't be resized for you), and it is one GPU transform.

| `card.focus` | A tap |
|---|---|
| `"expand"` (default) | today: the card fills the focus box and its view re-lays out |
| `"magnify"` | the card keeps its grid size and layout and is scaled up, centred, to the largest size that fits the focus box, keeping its shape |
| `false` | doesn't focus the card; long-press and other gestures still work |

The focus box is still set by `settings.focus.mode` (zoom with a margin, or fullscreen) and
`settings.focus.margin`.

**Mechanics.**
- On focus of a magnify card, `renderCard` (via `magnify.js`) measures the card's layout size as an expanded focus (the box) and in the grid, and sets `width`, `height`, `scale` and a compensated `border-radius` inline. *(Built: inline styles rather than the `--focus-*` variables first planned, as runtime values don't belong in the theme registry; layout sizes from computed style rather than `getBoundingClientRect`, which includes the focus-in animation's `scale(0.96)`; the measure is deferred to a microtask, after the grid's render, so a rotation's new placement has settled.)*
- CSS centres it (`translate: -50% -50%`); the individual `scale` property (Chromium 104+) composes with the existing focus-in keyframes on `transform`.
- The scale is recomputed on resize (rotation) from the stored size.
- `focus: false` is enforced in the `focus` action; the global tap rule is unchanged.
- `focus` is a card key validated in `app/config.py` (`"expand" | "magnify" | false`) and is not one of the `focused` overlay's keys.

**On-device checks.** Text sharpness after the animation (screenshot), and fps during focus (`?fps=1`).

**Live cards (proposed, approved).** `magnify`: world, btc, iss, load, weather, joke. Everything else stays `expand`.

## 2. The overflow fade

When a card's content goes past its bottom edge, its bottom edge fades out, so it's clear there is
more to scroll. The fade goes away once scrolled to the end. Cards whose content fits are unchanged.

**Mechanics.**
- A helper (`app/ui/js/overflow.js`) watches a scroller and toggles the class `fade-bottom` while `scrollHeight - clientHeight - scrollTop > 1`.
- It re-checks on resize of the scroller or its content (`ResizeObserver`), after each render, and on scroll (passive, one check per animation frame).
- `card.js` applies it to every `.card-body`; `logtail` applies it to its own `<pre>`, which scrolls itself.
- CSS: `-webkit-mask-image: linear-gradient(to bottom, #000 calc(100% - var(--fade-size)), transparent)`, plus the unprefixed `mask-image`.
  - **2 stops** (the Adreno 405 renders 3-stop gradients wrong).
  - **`-webkit-` prefix required:** Chromium only unprefixed `mask-image` in 120.
  - A mask (not an overlay) works on every card style, including glass over photos.
- A theme variable `--fade-size` (default `2em`; `0` turns it off), registered in `spec/registry.json`.

**On-device check.** fps on the work dashboard with `?fps=1`, before and after. If masks are expensive on the Adreno, fall back to an overlay gradient (which can't match glass).

## Testing

- Unit: the magnify scale maths; `focus: false` in the focus action; the overflow check; config validation of `focus`.
- Registry completeness covers `--fade-size`.
- E2E on Chromium 106 and the newest: a magnified card's on-screen size and centring; a long card gets `fade-bottom`, loses it at the end of a scroll, and a short card never gets it.

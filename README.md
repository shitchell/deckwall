# deckwall

A self-hosted wall dashboard: a small Python 3.8 (stdlib-only) server that runs on an old
Android tablet (Termux) or a desktop and serves a no-build browser UI of configurable cards
(including photo slideshows), driven by `when` rules and controllable over an HTTP API and
the `deckwall` CLI.

**Status:** v0 in progress. See `docs/plans/`.

## Tests

```sh
scripts/test    # Python unittest (3.8) + node --test
```

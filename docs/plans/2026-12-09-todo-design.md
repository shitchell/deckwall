# Todo providers: merged, nested todos from any node and any backend

Agreed with Shaun on 2026-12-09. Branch `feat/todo` off `main` at `313e72b` (v0.10.0 + status).

## The ask (verbatim)

The starting point, after the K88's Todo card was shown to read one file on the tablet:

> "oh, and as another todo: can we have the todo cards sort checked items to the bottom? and
> i need to figure out some easy way to update those cards :p where do they source the todo
> items from?"

Then, answering "How would you like to update todo items?":

> "can we have different todo sources? i would like if each satellite had a todo plugin that
> could merge items from different sources -- jira, a text file, a google keep note,
> whatever... each plugin should adhere to a sort of ABC that defines methods for reading and
> completing items. ideally, we could also define parents so that we could have nested
> checkboxes. to start with, i'd just have a text file on libre, a text file on the work
> laptop, and a text file on the tablet. my main dashboard would use the tablet + libre as
> sources for its todo list (merged), and the work dashboard would just use the work laptop's
> text file. configure those text files to live wherever you like, but the plugin should read
> a config to determine where any text files live. when addinxg new items in the browser for
> a card that is merging sources, i would have the card define a specific source for new todo
> items. not all todo sources need support new entries (e.g.: if we have the work laptop
> supplying jira as a source, it would be more than i card to tackle right now trying to
> figure out a sane way to add a new todo item and have it added to a board and add
> details... so something like `work:jira` would simply not be a valid target for new todo
> items. `work:text` would be -- it would add a new row to the text file). lastly: we need
> some way to remove items fro mthe list. idk if we want to start tracking timestamps
> (creation, checked, etc...) with a timer for when they get removed or just delete them from
> the source or what... i think timestamps would be ideal? but we need some way to remove
> them"

Choices made through multiple-choice questions (option text in the sections below;
rationale TBD unless his words above give it):
- **Shape:** "Core todo kind + providers".
- **Removal:** "Archive after a delay".
- **Nesting:** "Parent cascades, auto-completes".
- **Adding:** "➕ row when focused".

Sections 1–3 below, and the YMGNI table, were each approved ("looks good :)"). Scope was
decided by Shaun's YMGNI rule (`docs/DECISIONS.md`, "YMGNI replaces YAGNI").

## 1. Core: `TodoProvider`, the item model, the `text` provider

`app/todo/` in core (plugins can't share helper modules, so the shared contract lives here).

- **`TodoProvider`** (base class): `read() -> [Item]`, `set_done(id, done)`; optional
  `add(text, parent=None)` and `remove(id)`. Capability flags `can_add`, `can_remove`,
  `can_archive` decide, for example, that `work:jira` is not a valid add target.
- **`Item`**: `id`, `text`, `done`, `parent` (id or none), `created`, `done_at`, `provider`
  (`"<node>:<name>"`, e.g. `libre:text`), `url` (optional).
- **Shared rules, done by the base for every provider:**
  - **Cascade:** checking a parent checks its children; checking the last open child checks
    the parent; unchecking a child unchecks its parent.
  - **Progress:** a parent carries `2/4`-style counts.
  - **Archive:** a finished top-level tree is archived after `archiveAfter` (default `24h`)
    when the provider can archive; one that can't just stops showing it after that time.
- **Built-in `text` provider:** a markdown checklist. Two-space indentation nests. A trailing
  HTML comment holds the metadata (invisible when the markdown is rendered):
  ```
  - [ ] Move house <!-- id:k3f9 c:2026-12-09T22:00 -->
    - [x] Book van <!-- id:p01x c:2026-12-09T22:01 d:2026-12-10T08:00 -->
  ```
  - A hand-typed line without the comment works. Its id comes from its text, and the
    comment is added the next time deckwall writes the file.
  - Writes are atomic (temp file + rename).
  - Archived trees are appended to `<name>.done.md` beside the file.
- **Plugin providers** (jira, Keep, …): a plugin file exports `PROVIDER = MyProvider`, a
  subclass of the core class.
- **Per-node config**: a `todo` settings group, editable in `/settings` on each node,
  satellites included:
  ```json
  "todo": {"providers": {"text": {"kind": "text", "path": "~/todo.md"}}}
  ```
  The K88 keeps `~/deckwall-data/todo.md` (today's file, so its items carry over); libre and
  work use `~/todo.md`.

## 2. Sources, merging and routing

- On any node, `{"kind": "todo"}` with no `from` lists that node's own providers' items, each
  tagged with its `provider`.
- On the home node, `from` merges providers across nodes; `addTo` names where new items go:
  ```json
  {"id": "todo-main", "kind": "todo", "from": ["k88:text", "libre:text"], "addTo": "k88:text"}
  {"id": "todo-work", "kind": "todo", "from": ["work:text"], "addTo": "work:text"}
  ```
  A node prefix that is the home's own name means local; others go through the existing
  satellite API that `node:` sources use.
- **Routing:** every action carries the item's `provider`. `toggle`, `remove` and `add`
  with a parent go to the owning node and provider; `add` without a parent goes to `addTo`.
- **Validation on save:** `addTo` must be in `from` and name a provider with `can_add`
  (e.g. "jira can't add items").
- **Offline node:** its items stay, greyed, from the last good fetch (as `merge` does), and
  can't be toggled. If `addTo` is offline, the ➕ row says so and keeps the typed text.
- **Order:** open items first, then done; open in file order, providers in `from` order;
  done newest first. This answers "sort checked items to the bottom" for todo cards, so the
  generic sort `as: "bool"` that was first proposed is dropped (accepted with the section).
- **Dashboards:** main's Todo card reads `todo-main`; work gets a Todo card on `todo-work`.

## 3. The card, testing, rollout

- **A `todo` view** (the `list` view can't nest or host the ➕ row):
  - rows indented under their parent, with a `2/4` count;
  - done rows struck through and muted;
  - a faint provider tag per row when the source merges more than one provider;
  - **tap** (focused): toggle;
  - **long-press**: a menu with Add sub-item / Remove (only what the provider supports);
  - **➕ row** (focused): a real `<input>`, so the WebView's keyboard opens; Enter adds and
    keeps the field open;
  - item text is rendered as plain text (`textContent`), never markup.
- **Testing:** unit tests for the shared rules (cascade, auto-complete, archive timing,
  hand-typed ids) and the text format (round-trip, indentation, atomic write), routing and
  `addTo` validation; e2e on newest Chromium and 106: add, toggle, sub-item, remove, order,
  offline provider.
- **Rollout:** release deckwall v0.11.0 (auto-update); then the orchestrator configures the
  three files and providers, `todo-main`, `todo-work` and the work card, and replaces the
  K88's `todo` file source and card (its items carry over in place).

## YMGNI scope review

`ratio = (effortSavedLater × likelihood) / effortNow`. Estimates and calls are the
orchestrator's (Claude's); Shaun approved the table ("looks good :)").

| Item | Cost now | Saved later | Likelihood | Call |
|---|---|---|---|---|
| Plugin providers (`PROVIDER = …`) | small | large | high (jira was his example) | **in** |
| `url` on items (tap-to-open for jira) | tiny | small–medium | high | **in** |
| A generic `input` action (other cards can ask for text) | small (the ➕ row needs an input anyway) | medium | medium | **in** |
| Due dates and priorities | medium | medium | low–medium | out (the comment has room for more `key:value`) |
| Editing an item's text on the tablet | medium | small | low (edit the file) | out |
| Two-way sync (Keep, etc.) | large | — | not yet | out (each provider's own business) |
| Drag reordering | medium | small | low | out |

## Related, separate

- An icon set (Lucide or Font Awesome Free, bundled locally): Shaun asked during this design
  ("can we add something like fontawesome or similar to get nice icons for things? :p"). To
  be designed after this feature.

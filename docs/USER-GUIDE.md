# deckwall user guide

This guide covers installing and using deckwall, for whoever owns the screen. You don't need to be a developer to follow it.

For every config field, see [`config.md`](config.md). For the reasons behind the design, see [`DECISIONS.md`](DECISIONS.md).

Contents:
- [What you need](#what-you-need)
- [Install on a desktop or Linux box](#install-on-a-desktop-or-linux-box)
- [Install on an old Android tablet](#install-on-an-old-android-tablet)
- [First run and the demo](#first-run-and-the-demo)
- [Using the dashboard](#using-the-dashboard)
- [Todo lists](#todo-lists)
- [Photos and albums](#photos-and-albums)
- [Themes](#themes)
- [A tour of the settings page](#a-tour-of-the-settings-page)
- [Adding cards and sources](#adding-cards-and-sources)
- [Clocks and dates](#clocks-and-dates)
- [Satellites](#satellites)
- [PIN and security](#pin-and-security)
- [Backups and undo](#backups-and-undo)
- [Troubleshooting](#troubleshooting)

## What you need

| | Minimum | Notes |
|---|---|---|
| Server | Python **3.8** or newer | The server uses only Python's standard library, so there's no `pip install`. |
| Photo resizing | ImageMagick (`magick` or `convert`) | Optional, but strongly recommended on tablets. Without it, the full-size photos are sent, and an old tablet stutters decoding them. |
| Screen | Any browser as capable as **Chromium 106** (or a recent Firefox or Safari) | On Android, that means a kiosk browser running a System WebView ≥ 106. |
| Disk | A few MB for the app | Plus your photos and their resized cache. |

The server normally runs **on the screen device itself**, so the tablet works on its own. A browser on the same device opens `http://localhost:8088/`.

## Install on a desktop or Linux box

```sh
git clone <deckwall repo> ~/deckwall && cd ~/deckwall
mkdir -p ~/deckwall-data && cp -r examples/demo/config examples/demo/plugins examples/demo/todo.md ~/deckwall-data/
bin/deckwall serve --data ~/deckwall-data --port 8088 --host 127.0.0.1
```

Then open `http://127.0.0.1:8088/`.

- To use another machine's screen, bind the LAN with `--host 0.0.0.0`, which is the default. **Set a PIN first** (see [PIN and security](#pin-and-security)).
- To run it as a service, any supervisor works: a systemd user unit, or a `while true; do …; sleep 2; done` loop.
- `scripts/deploy --ssh HOST` or `scripts/deploy --local` installs the code and restarts the server for you. See [`deploy.md`](deploy.md).

## Install on an old Android tablet

deckwall's first device is an Android 6 tablet (a ZTE K88). This recipe works without root, a Play Store login or flashing.

### 1. Termux (runs the server)

Install Termux by sideloading it from its GitHub releases. Pick the build that matches your Android version:

| Android | Termux build | Python you get |
|---|---|---|
| 5 or 6 | the **`apt-android-5`** build. Its package repo is frozen. | 3.8.0, which is enough |
| 7 or newer | the normal (`apt-android-7`) build, from GitHub or F-Droid | current |

**Install every Termux add-on (Termux:Boot) from the same source as Termux.** Add-ons must be signed with the same key. A mismatched add-on fails with `INSTALL_FAILED_SHARED_USER_INCOMPATIBLE`.

Then, in Termux, install the packages: Python, ImageMagick for photo resizing, and `procps` for `pkill`/`pgrep`, which deploy uses.

```sh
pkg install python imagemagick procps
termux-setup-storage          # lets Termux read the SD card / shared storage
```

### 2. A kiosk browser

Any full-screen browser works. **Fully Kiosk Browser** (sideloaded from its website) is what the K88 uses.

- Set its **Start URL** to `http://localhost:8088/`.
- **Turn off its swipe-from-the-left-edge menu.** Fully otherwise eats deckwall's left-edge swipe (see [Troubleshooting](#troubleshooting)).
- Have it launch on boot.

Fully renders with the **Android System WebView**. If it says "Please update Android Webview", update the WebView:

- Android 5–6 tops out at **WebView 106**. Sideload `com.google.android.webview` 106.0.5249.126 (signed by Google, the same key as the system copy). Anything older than about 57 lacks CSS Grid and variables, and deckwall won't render.
- Android 7 and newer can take newer WebView releases.
- To undo the update: Settings → Apps → Android System WebView → Uninstall updates.

### 3. The Let's Encrypt root (Android older than 7.1.1)

Android versions before 7.1.1 don't trust **ISRG Root X1**, so every Let's Encrypt site shows an "SSL error" in the WebView. **deckwall itself doesn't need it**, because the server fetches all card data and Termux has its own up-to-date certificates. You only need the root for browsing other sites, or for `image` cards and links that point at Let's Encrypt hosts.

To install it:

1. Download `isrgrootx1.der` from letsencrypt.org.
2. Go to Settings → Security → Install from storage.
3. Android insists on a screen-lock PIN for any user CA.

To undo it: Settings → Security → Trusted credentials → User.

### 4. Get deckwall onto the tablet

| Method | Steps |
|---|---|
| **With a computer, over USB (recommended)** | Enable USB debugging. From a checkout on the computer, run:<br>`scripts/deploy --adb-termux --albums-root /storage/XXXX-XXXX/photos --open-fully`<br>This copies the code to `~/deckwall-app`, creates `~/deckwall-data` from the demo, starts the server and opens Fully. It needs Termux to be a debuggable build; the GitHub builds are. |
| **Start at boot** | Run `scripts/deploy --adb-termux --install-boot --boot-script <supervisor script>`. It installs Termux:Boot only when the certificates match, and adds a restart-on-crash supervisor. Open the Termux:Boot app once afterwards. Details: [`deploy.md`](deploy.md). |
| **By hand, no computer** | In Termux: `pkg install git`, `git clone` the repo to `~/deckwall-app`, copy `examples/demo/{config,plugins,todo.md}` into `~/deckwall-data`, then run `~/deckwall-app/bin/deckwall serve --data ~/deckwall-data`. For start-at-boot, put that command (with `termux-wake-lock` first) in `~/.termux/boot/deckwall`. |

**Photos on the SD card:** set `albums.root` to a folder on the card, for example `/storage/XXXX-XXXX/photos`. Each subfolder becomes an album. Deploy's `--albums-root` does this on the first deploy. Afterwards, change it in `/settings` → Photos → Advanced → Photo folder.

## First run and the demo

On a computer with the repo, `scripts/serve-demo` starts the demo at `http://127.0.0.1:8088/`, using a scratch data dir (`./data-demo`).

The demo has three dashboards:

| Dashboard | What it shows |
|---|---|
| `main` | Photos, Bitcoin, weather, a todo checklist, the ISS position, Hacker News, a dad joke |
| `work` | A load average, a log tail and a world clock |
| `photos` | A full-screen slideshow |

Settings switch to `photos` at night (23:00–06:00) and to the Daylight theme by day. Everything in it is ordinary config you can change or delete.

The data dir holds everything that is yours:

- `config/`: your cards, sources, dashboards, themes and settings, as JSON;
- `config/secrets.json`;
- `albums/` (unless `albums.root` points elsewhere);
- `plugins/` and `logs/`.

Back it up by copying the directory. Deploys never touch it.

## Using the dashboard

| To… | Do this |
|---|---|
| Look closer at a card | **Tap** it. It zooms, keeping a margin you can tap. In a focused card, taps go to its items, for example ticking a todo. |
| Go back | **Tap outside** the card, **swipe in from the left or right edge**, or press Android **Back**. |
| Switch dashboards | **Swipe left or right with two fingers** on the dashboard, but not from the very edge. |
| Open the menu (drawer) | Tap the faint **☰** in the corner, **long-press** empty space, or **swipe in from the left edge**. |
| Card actions | **Long-press** a card to enter layout edit mode; keep your finger down and drag to move the card straight away (or drag its **✥** button later). Its **⋯** button opens the card's sheet: Refresh, Focus, Hide until tomorrow, Edit card. |
| Photo-frame mode | Drawer → Photo frame, which switches to a `bare` full-screen photo dashboard. |
| Arrange the dashboard | **Long-press** a card, or Drawer → **Edit layout**. See [Arranging a dashboard](#arranging-a-dashboard). |

The drawer has:

- the dashboard list;
- a **theme quick-pick**. If your theme is set by rules (for example day and night), it asks before replacing them;
- Edit layout, Settings, Albums and Refresh (reload the page);
- the status of paired satellites.

A dashboard you pick by hand stays for 30 minutes (`screen.manualHold`). After that, the rules take over again.

### Arranging a dashboard

Each orientation (portrait, landscape) has its own layout, a grid of cells. With none, the
cards flow in order. To change it, long-press a card, or open the drawer and tap **Edit
layout**. Every change saves at once.

- **Move or resize a card:** drag its edges, or hold **✥** and drag. Tap another card to
  work on that one.
- **Show a card that isn't on the layout** (for example one you just added to the
  dashboard in Settings): tap **Cards**, then tap the card to put it in the first free
  space, or drag it to where you want it. Edit mode opens with this list already showing
  when there are such cards.
- **Take a card off the layout:** select it and tap **Remove**. It stays on the dashboard
  and goes back to the **Cards** list.
- **More room or a finer grid:** tap **Grid** and use − and + for columns and rows. New
  columns and rows are added at the right and bottom. Removing one that a card uses is
  refused, so nothing is cut off.
- **Back to automatic:** tap **Auto…** and confirm. The hand-made layout for this
  orientation is deleted. To bring it back: Settings → System → Recent changes → **Undo
  newest change**, while it is still the newest change. On an automatic
  dashboard the same button is **Create layout**, which turns what you see into a
  layout you can edit.
- **Missing** (in the **Cards** list): places for cards that were taken off the
  dashboard or deleted. Nothing shows them but they still take room; tap **Remove** to
  free it.
- **A card under the toolbar:** tap the toolbar's empty strip to move it to the other
  edge of the screen.
- **Finish:** tap **Done**, or tap empty space.

Card states:

| What you see | Meaning |
|---|---|
| Live data | All good |
| Greyed out, with a timestamp | Its source failed or its satellite is offline. You're seeing the last good value. |
| A banner at the top | The page lost the server for more than 10 seconds |

Every gesture is a rule in `settings.gestures`, so you can rebind or add any of them ([config.md → gestures](config.md#gestures-and-actions)).

## Card and row actions

What a touch does is a rule, and rules can sit at three levels. The innermost one with a matching rule wins:

1. **The row** you touched, in a list or table card: the card's `items.on`.
2. **The card**: its `on`.
3. **Everywhere**: `settings.gestures` (the defaults: a tap focuses a card, a long-press enters layout edit mode, and so on).

Row rules usually say `"when": "card.focused"`, so an unfocused card still just focuses on a tap and enters edit mode on a long-press. Once you've tapped it open, its rows take over.

**Row buttons.** A table can have an `action` column: a small button on every row, such as the Unread card's ✓ that marks a message read. Tapping the button runs its action for that row (the row dims until it's done) instead of the row's own rules ([config.md → views](config.md#views)).

**Panels.** A panel is a bottom sheet of buttons, defined in `menus/<id>.json` (`/settings` → Cards → Advanced → Menus, or `deckwall config set menus <id> @file.json`). Any rule opens one with `{"menu": "<id>"}`. Labels and titles are templates, so a row's panel can show that row (`{{item.title}}`). A `from` entry runs one of the card source's actions when the panel opens and adds one button per result, with `entry` in its templates. The card sheet itself is the menu `card` (`menus/card.json`): edit it to change what ⋯ shows.

**Row details.** Give the card an `items.detail` (a markdown template over the row) and a rule that does `"expand"`. A tap then opens the detail under the row (in a table, as a full-width row below it), and a second tap closes it. One row is open at a time unless `items.expandMany` is `true`. Open rows close when you leave the card.

**Where links open.** `settings.links.openIn` decides where `{"open": URL}` actions and links in focused cards go:

- `"local"` (the default): a full-screen viewer on this screen. Close it with ✕ or Back. Its bar also has **Send to <node>** for each online satellite, and **Open in browser**. Some sites refuse to be framed and show blank; use those buttons.
- a satellite's name, e.g. `"libre"`: the link opens in that computer's default browser, and the tablet shows `Sent to libre`.

One action can override it with `"in"`: `{"open": "{{item.url}}", "in": "libre"}`.

### Example: Jira tickets

On a focused Jira card, a tap opens the ticket and a long-press shows its panel: Open, plus one button per status it can move to now.

The panel, `menus/jira-ticket.json`:

```json
{"id": "jira-ticket", "title": "{{item.key}} {{item.title}}",
 "items": [
   {"label": "Open", "do": {"open": "{{item.url}}"}},
   {"from": {"action": "transitions", "args": {"key": "{{item.key}}"}},
    "label": "→ {{entry.name}}",
    "do": {"action": "transition", "args": {"key": "{{item.key}}", "id": "{{entry.id}}"},
           "toast": "{{item.key}} → {{entry.name}}"}}
 ]}
```

The card (Jira rows have `key`, `title`, `status` and `url`):

```json
{"id": "jira", "source": "jira-mine", "view": "list", "title": "My tickets",
 "options": {"lead": "{{item.key}}"},
 "items": {"on": [
   {"gesture": "tap", "when": "card.focused", "do": {"open": "{{item.url}}"}},
   {"gesture": "longpress", "when": "card.focused", "do": {"menu": "jira-ticket"}}
 ]}}
```

The `toast` shows only when the move succeeded; a failure toasts Jira's error. If listing the transitions fails, the panel shows the error in place of the buttons.

The `transitions` and `transition` actions run on the satellite, which holds the Jira credentials. **Both** copies of the source, the satellite's and the home node's (`"node": "libre"`), must declare them. `"refresh": false` on `transitions` skips the source refresh that normally follows an action (listing changes nothing), so the panel fills sooner:

```json
"actions": {"transitions": {"plugin": "transitions", "refresh": false}, "transition": {"plugin": "transition"}}
```

Moving tickets (and sending links to the laptop) works from the kiosk itself; from another device it needs a login (set a PIN) or an API token.

### Example: ADO builds

A tap on a failed build shows why it failed; a long-press opens the build.

```json
{"id": "builds", "source": "ado-builds", "view": "table", "title": "Builds",
 "options": {"columns": [{"key": "state", "type": "status", "label": ""}, "pipeline", "branch"]},
 "items": {
   "detail": "**{{item.failure.stage}}**\n\n{{item.failure.text}}",
   "on": [
     {"gesture": "tap", "when": "card.focused && item.failure", "do": "expand"},
     {"gesture": "longpress", "when": "card.focused", "do": {"open": "{{item.url}}"}}
   ]}}
```

Build rows have `pipeline`, `branch`, `state` and `url`; failed builds also have `failure` (`{stage, tasks, text}`, read from the build's timeline). The `when` keeps taps on green builds from doing anything. More in [config.md → gestures and actions](config.md#gestures-and-actions), [config.md → menus](config.md#menus) and [satellites.md](satellites.md).

## Todo lists

A Todo card shows a checklist that can come from several places at once: a file on the tablet, a file on your laptop, a file on your work laptop. Each device (the tablet and each satellite) has its own lists, and a card can show one device's list or several merged.

**Where the files live.** Each device's lists are set in its settings: `/settings` → **Todo** (for a satellite, pick it under **Editing:** at the top first). A list is a name (`text`) with a kind (`text`, a markdown file) and a file. A path without `~` or `/` is inside deckwall's data folder (`todo.md` = `~/deckwall-data/todo.md` on the tablet); `~/todo.md` is in your home folder. You can open the file in any editor:

```markdown
- [ ] Move house
  - [x] Book van
  - [ ] Pack books
- [ ] Call the bank
```

Two spaces in front make an item a sub-item of the one above it. Write new lines like this by hand any time; deckwall adds a small `<!-- id:… -->` comment to each line the next time it changes the file. Leave those comments alone (they are how it tells items apart, and when each was made and done). Headings, notes and blank lines are kept as you wrote them. One thing to watch: a line of three backticks starts a code block, and checklist lines inside a code block aren't items; if you forget the closing backticks, every item below disappears from the card (they are still in the file).

**Making the card.** In `/settings`, add a source of kind **Todo list**: under **From**, the lists to show, each as `<device>:<list>` (for example `k88:text` and `libre:text`), and under **Add to**, the one new items go into. Then a card with the view **Todo list** on that source. With no lists under From, the card shows every list of the device itself. Saving tells you if a list doesn't exist, or can't take new items (a read-only list, such as Jira tickets, can be shown but not added to).

**Using it.** Tap the card to open it, then:

- **tap** an item to check or uncheck it;
- type in the **➕ field** at the top and press Enter to add an item (the field stays open for the next one);
- **long-press** an item for **Add sub-item** (it asks for the text), **Open** (when the item has a link) and **Remove** (tap it twice; this deletes the item and its sub-items).

Open items come first, in the order of the lists and the files; checked items go to the bottom, the most recent first. With more than one list, each item has a faint tag saying which device it lives on. An item with sub-items shows how many are done, like `1/2`.

**Sub-items.** Checking an item checks all its sub-items, and checking the last open sub-item checks the item above it. Unchecking a sub-item unchecks the items above it. Unchecking a parent leaves its sub-items as they are; tap it again to check them all.

**Archive.** Once an item and all its sub-items have been checked for a day (`archiveAfter` in the Todo settings), they leave the list: they are moved to a file beside it, `todo.done.md` for `todo.md`, so nothing is lost.

**When a device is off.** If your laptop sleeps, its items stay on the card, greyed out, and can't be changed until it is back. If it is the one new items go into, the ➕ field says it's offline and keeps what you typed.

**Good to know:**

- If you have the file open in an editor while you use the card, reload it in the editor before you edit: saving an old copy overwrites what the card changed.
- After a tap, the item changes at once; the order, the `1/2` counts and the card's chip catch up a moment later.
- Changing a satellite's list (check, add, remove) works from the tablet's own screen; from another browser you need to be logged in, which needs a PIN (see [PIN and security](#pin-and-security)).

## Photos and albums

- **Upload:** open `/albums` from any device on the network. Create an album, then drop photos on it or use the picker, which on a phone opens the camera roll. Or use `deckwall albums put ALBUM *.jpg`.
- **SD card or USB:** copy photos straight into the albums folder. A scan picks them up within a minute (`albums.scanEvery`).
- **Download** an album as a zip from `/albums`, or with `deckwall albums get ALBUM -o album.zip`.
- **Resizing:** the server makes screen-size copies (`albums.screenMax`, 1280 px by default) and thumbnails, and caches them. Your originals are never changed.
- **How photos fit** is set in `/settings` → Photos:

  | Setting | Options |
  |---|---|
  | **Fit** | Shows the whole photo (contain) |
  | **Fill** | Covers the card and crops the edges (cover) |
  | **Empty space**, when fitting | Black, see-through, or a blurred copy of the photo |

  A slideshow or image card can override both in its own `options`. See [config.md](config.md) for the exact option names.
- **Slideshow card options:** `interval` (`20s`), crossfade `duration`, `order` (`sequential`, `shuffle` or `random`) and a `caption` template.
- **Several albums in one slideshow:** list them in the `album` source's `albums`. Add `recursive: true` to include subfolders.

## Themes

Open `/settings` → **Appearance**.

- **Pick a theme:** tap a preview tile. Every connected screen switches.
- **Built-in themes:**

  | Theme | Look |
  |---|---|
  | Midnight | dark |
  | Daylight | light |
  | Glass | frosted cards over a gradient |
  | High contrast | |

  You can't edit these directly. Use **Edit a copy**.
- **The theme editor** shows every variable by a plain name (the CSS variable name is the small grey text), grouped as:
  - Background, Cards, Text and fonts, Accent and status;
  - Shape and spacing, Motion, Glass.

  Basic settings show first, and the rest are under **Advanced**. A live preview updates as you edit. **Save** pushes the theme to every screen, and **Revert** drops unsaved edits.
- **Background:** a colour, a gradient, or an image (**pick from album**, or a URL), with fit, dim and blur.
- **Card styles:** solid, tonal, outlined or **glass**.
  - Glass is translucent with a blur behind it. On a slow device, set *Glass blur* to `0px` to keep the look without the cost.
  - Glass cards showing photos are drawn solid, because nothing is visible behind them.
- **Themes by time of day:** set the theme to rules in `settings.theme`. For example: `["midnight", {"when": "time.hour in 7..18", "value": "daylight"}]`. A dashboard can also force its own theme.
- **Gradients on old tablet GPUs:** use **2 stops, or 4 or more**, never exactly 3. The K88's GPU (Adreno 405) draws a 3-colour gradient's first part in the middle colour, so it looks wrong or flat. `#000 0, transparent 45%` also counts as 3 stops, because of the implied end.

## A tour of the settings page

`/settings` works from any browser on the network. The sections run down the left (along the top on a phone). Each shows its common settings and tasks, with an **Advanced** fold for the rest.

| Section | Up front (basic) | Under Advanced |
|---|---|---|
| Appearance | Theme picker and editor | Theme rules, menu-button corner and style, chrome styles |
| Dashboards | Default dashboard | Manual-choice hold time, message overlay time and history, the dashboard editor (a form), "why is this active?" |
| Cards | Focused card size | Zoomed card margin, the card and menu editors (forms) |
| Data sources | Source list and **Test** (raw response next to the picked value) | Interval override rules, time limit, the source editor (a form) |
| Photos | **How photos fit**, **empty space when fitting** | Photo folder, resized-photo folder, sizes, quality, scan interval |
| Gestures | Long-press time, swipe distance | Gesture rules |
| Nodes | Pair a satellite, node status | Discovery, device name and role |
| Security | Set or clear the PIN | Session length, API tokens |
| System | **Clock** (24-hour or 12-hour), **Units** (metric or imperial), backups and **Undo** | Logs, plugins and their errors, port, upload limit, extra host names, frame-rate overlay |

Changes save as you make them. Each save shows a toast with **Undo**.

Every editor (sources, cards, dashboards, menus, webhooks, themes) is a form. Its **JSON** tab is an optional "Edit as JSON" view, kept in step with the form, for pasting or bulk edits; nothing needs it. **New** with an id that already exists opens that one instead of starting an empty copy over it.

## Adding cards and sources

A **source** fetches data. A **card** shows it. A **dashboard** places cards. For example, to add a weather card:

1. **Add the source.** In `/settings` → Data sources → Advanced, or `deckwall config set sources weather @weather.json`:
   ```json
   {"id": "weather", "kind": "http", "every": "10m",
    "request": {"url": "https://api.open-meteo.com/v1/forecast?latitude=14.6&longitude=121.0&current=temperature_2m"},
    "pick": "$.current.{temp: temperature_2m}"}
   ```
   Press **Test** to see the raw response next to the picked result.
2. **Add the card:**
   ```json
   {"id": "weather", "source": "weather", "view": "bignum", "title": "Manila",
    "options": {"unit": "°C"}, "style": [{"when": "data.temp > 32", "--card-bg": "#6b2a1d"}]}
   ```
   `bignum` wants a number or `{value, unit, label}`. With the `pick` above, use `"view": "template"` with `"template": "{{data.temp}}°C"`, or pick a bare number: `"pick": "$.current.temperature_2m"`.
   To drop the title bar (a clock or a photo that needs every pixel), turn off the card's **Show the title**, or set `"showTitle": false`. The title still names the card in its menu and in settings. Rules work: `[false, {"when": "card.focused", "value": true}]` shows it only while the card is focused ([config.md → cards](config.md#cards)).
3. **Put it on a dashboard:** in Settings → Dashboards → Advanced, pick the dashboard, add `weather` to its **Cards** and **Save**. On a dashboard with a grid layout, give it a place on the screen: open edit mode (long-press a card, or the drawer's **Edit layout**), then tap `weather` in the **Cards** tray (it goes to the first free spot) or drag it onto the grid. See [Arranging a dashboard](#arranging-a-dashboard).

**Other source kinds:**

| Kind | What it does |
|---|---|
| `command` | Runs a shell command, e.g. `cat /proc/loadavg` |
| `file` | Reads a file. A markdown checklist becomes a tickable todo list. |
| `static` | A fixed value |
| `album` | Photos |
| `plugin` | A Python plugin, for logic or several API calls |

Credentials go in **secrets**, never in config. Set one with `deckwall secret set jira_token` (the value comes from stdin) or in `/settings`, and reference it as `{{secret:jira_token}}`. More in [config.md](config.md#sources).

## Update cues

Any card with a source can play a sound, highlight what changed, or show a toast when its data changes: a new Jira ticket, a build that went red, a Claude session waiting on you.

- **Set it up** in `/settings` → Cards → Advanced, in the card's form. Its **Update cues** section has a **Basic | Advanced** switch.
  - **Basic:** pick when it fires (new rows, changed rows, or any change), optionally which fields count, a sound (`chime`, `ping`, `pop` or `alert`; **▶** previews it), a highlight (tint, dot, pulse, or changed fields only) and how long it lasts, and an optional toast such as `{{row.name}} is new`.
  - **Advanced:** a list of rules, each with a **When** expression and the same sound, highlight and toast, for things Basic can't say, e.g. "only when a session's state changed to idle": `row.state == 'idle' && 'state' in change.fields`. Switching to Advanced fills in the rule Basic stands for.
  - The card's **Save** stores the cues with the rest of the card (`cues` in its JSON); **Remove cues** takes them out.
- **When you're not looking** (another dashboard, or the screen off), the sound still plays, and the highlight waits until the card shows (for up to an hour).
- **No false alarms:** nothing fires when a screen loads or reconnects, or right after you edit the card.
- **Global settings** (Dashboards): **Update cues** on/off (a rule, so quiet hours work: off from 22:00 to 07:00), **Cue volume**, and under Advanced the quiet time after a sound and how long off-screen highlights are kept.

Details and every option: [config.md](config.md#update-cues).

## Clocks and dates

- **24-hour or 12-hour, metric or imperial:** Settings → System → **Clock** and **Units**
  (defaults: 24-hour and metric). Every built-in card follows them at once, without a
  reload: clock cards, calendar meeting times, table time and temperature columns,
  `|time` and `|temp` in titles and templates, and html cards.
  - **One card different:** in the card's editor, under Advanced, set its own Clock or
    Units ("System setting" follows the system). A `stack` section can set its own too.
  - **An explicit format is kept:** `strftime:'%H:%M'` or a clock card's `format` stays
    exactly as written. Leave the format out to follow the setting.
  - **In your own text:** `{{ now | time }}`, `{{ data.temp | temp }}` (a °C number) or
    `{{ data.temp | temp:F }}` (a °F one), `{{ data.wind | speed }}`. Keep the source's
    numbers raw and let the card format them. See [config](config.md#templates).
  - **html cards:** mark elements and the frame fills them in,
    `<span data-temp="52" data-from="F"></span>` or `<b data-time="now"></b>`; scripts
    can call `units.format('temp', 52, 'F')`. See [config](config.md#views).
  - **Satellites** don't have these settings: format on the home's cards, not in a
    satellite source's fields.
- **A world clock card:**
  ```json
  {"id": "world", "view": "clock", "title": "World clock",
   "options": {"showLocal": true, "showDate": true,
               "zones": [{"label": "Manila", "tz": "Asia/Manila"}, {"label": "Taipei", "tz": "Asia/Taipei"}]}}
  ```
  Each row shows the time, plus hints like `+13h` and `tomorrow`.
- **Dates in any text:** `{{ now | strftime:'%a %d %b, %H:%M' }}` works in titles, chips and `template` cards.
  - For another zone: `{{ now | tz:'Asia/Manila' | strftime:'%H:%M %Z' }}`.
  - Cards that show the time refresh themselves each minute, or each second if the format has `%S`.
- **On the server side** (source URLs, webhooks), use fixed offsets like `tz:'+08:00'`. Zone names such as `Asia/Manila` only work in the browser. On the server they render blank, never as a wrong time.

## Satellites

A satellite is a second copy of deckwall running on another computer, for example your work laptop. It fetches data the tablet shouldn't hold credentials for, such as Jira or Azure DevOps, and the tablet only ever sees the results.

1. On the laptop, run `bin/deckwall serve --role satellite --data ~/deckwall-satellite --port 8090`. Note the **node token** it prints once.
2. Give it its credentials with `deckwall secret set …`, and add its sources (`examples/satellite-work/` has Jira and ADO ready-made).
3. On the tablet, go to `/settings` → Nodes → pair, giving a name, `http://<laptop IP>:8090` and the token.
4. Add sources on the tablet with `"node": "<name>"` and the same id.

When the laptop sleeps or leaves the network, those cards go grey and recover on their own. Full guide: [`satellites.md`](satellites.md).

**Calendar.** The work satellite's Microsoft 365 plugin can list your Outlook meetings for the day, week or month, with or without the ones that have already ended; show them as a list for the day, one group per day for the week, or a month grid (the `calendar` view). Tap the card to focus it, then tap a meeting to see its organizer, invitees and agenda notes, with a Join (Teams) or Open in Outlook link; a long-press on a meeting opens it straight away. Setup and the three cards: [satellites.md → Outlook calendar](satellites.md#outlook-calendar) and [config.md → Calendar cards](config.md#calendar-cards).

## PIN and security

- **With no PIN, anyone on your network can change anything**, including command sources, which run shell commands. That's fine on a network that's only yours. Otherwise, set a PIN in `/settings` → Security.
- With a PIN, the settings and albums pages ask for it once per browser (sessions last a year). The kiosk screen itself never needs it. The CLI uses `deckwall login --server http://tablet:8088`.
- Satellites always require their token.
- Pages from other websites can't reach deckwall, even from inside your network: the Host and Origin checks block them.
- Secrets can be written but never read back.
- Wrong PINs are throttled: after 5 tries, a lockout starts at 30 s and grows to 15 min.

## Backups and undo

Every change made through the settings page, the CLI or the API is backed up. The last 100 are kept.

To undo the most recent change, use any of:

- the toast's **Undo**;
- `/settings` → System → Backups;
- `deckwall config undo`.

Repeat to go further back. Hand edits to the JSON files aren't backed up, so copy the data dir first.

## Troubleshooting

| Problem | What to do |
|---|---|
| **A card is blank** | Check it has a `source` that exists and is on a visible dashboard (sources are only polled while shown). Check the view matches the data shape (`bignum` wants a number). `/settings` → Data sources → **Test** shows the raw and picked value. A `pick` that matches nothing gives `null`. |
| **A card is grey, with a time** | Its source is failing, and you're seeing the last good value. Test it in `/settings`. The error says what went wrong, with secrets removed. If the source runs on a satellite, check the satellite is up: `/settings` → Nodes, or the drawer. |
| **An error state on a satellite card** | `HTTP 401` means bad credentials. An HTML sign-in page from ADO means a wrong or expired PAT. `missing secret 'x'` means a secret isn't set. |
| **The left-edge swipe does nothing (Fully Kiosk)** | Fully uses left-edge swipes for its own menu. Turn that off in Fully's settings, or use the right-edge swipe, the ☰ icon or Android Back. |
| **The server doesn't start at boot (Android)** | Open the **Termux:Boot** app once (it only runs at boot after a first launch). Check `~/deckwall-boot.log` in Termux. Re-running `scripts/deploy --adb-termux` starts the server either way. Also check Fully's Start URL is `http://localhost:8088/`. |
| **"SSL error" in the browser on old Android** | Install the Let's Encrypt root ([above](#3-the-lets-encrypt-root-android-older-than-711)). This never affects deckwall's own cards. |
| **The page looks unstyled or broken on a tablet** | The WebView is too old: update it (Android 5–6: up to 106). |
| **A gradient looks wrong or flat on the tablet** | Use 2 or 4+ colour stops, not 3 ([Themes](#themes)). |
| **Photos stutter or the slideshow is slow** | Install ImageMagick, so photos get resized. Lower `--glass-blur` or `--bg-blur`. Add `?fps=1` to the dashboard URL to see the frame rate. |
| **Upload fails** | Only JPEG, PNG, GIF, WebP and BMP files are accepted (HEIC is not: convert those first). Uploads larger than `server.maxBodyMB` (64) are refused. |
| **"Misdirected request" (421)** | You reached the server by a name it doesn't know. Use its IP, or add the name to `settings.server.allowedHosts`. |
| **I broke the config** | Run `deckwall config undo`, or `/settings` → System → Backups. Files that aren't valid JSON are ignored and listed in `/settings`. |
| **Logs** | `/settings` → System → Logs, or `DATA/logs/server.log`. On the tablet, there's also `~/deckwall-boot.log`. |

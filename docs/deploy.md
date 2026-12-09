# Deploying deckwall

`scripts/deploy` ships the code to a device, seeds a data dir the first time, and
restarts the server. **Verified on the K88 (Android 6.0.1, Termux apt-android-5,
Python 3.8.0) on 2026-12-04**, including `--install-boot` and `--worktree`. For a
first-time Android install (Termux, Python, Fully Kiosk), start with
[`USER-GUIDE.md`](USER-GUIDE.md#install-on-an-old-android-tablet). Every mode runs the **same target-side script**; only the transport
differs:

| Mode | Transport | Typical target |
|---|---|---|
| `--adb-termux` | `adb push` + `run-as com.termux` | an Android tablet running a debuggable Termux (the K88) |
| `--ssh HOST` | `ssh HOST bash -s` | a desktop or a satellite node |
| `--local` | `bash` on this machine | testing, or a node on this machine |

```sh
scripts/deploy --adb-termux --albums-root /storage/542D-2B58/k88 --open-fully   # the K88
scripts/deploy --ssh libre --port 8090 --data-dir '~/.local/share/deckwall-satellite'
scripts/deploy --local --app-dir /tmp/dw-app --data-dir /tmp/dw-data --port 8099
scripts/deploy --adb-termux --print-adb-steps --albums-root /storage/542D-2B58/k88  # dry run
scripts/deploy --adb-termux --worktree    # ship uncommitted changes (measure on the device before committing)
```

The usual K88 redeploy is just `scripts/deploy --adb-termux` (add `--worktree` for
uncommitted work). It stops the boot supervisor, swaps the code, and starts the
supervisor again, so the server stays supervised.

## Options

| Option | Default | Meaning |
|---|---|---|
| `--app-dir DIR` | `~/deckwall-app` | where the code goes (`~` is the **target's** home) |
| `--data-dir DIR` | `~/deckwall-data` | the data dir (`--data` of `deckwall serve`) |
| `--port N` | `8088` | server port; also where the health check looks |
| `--albums-root PATH` | unset | written to `albums.root` in the seeded settings (first deploy only) |
| `--ref REF` | `HEAD` | git ref to ship (`git archive REF`) |
| `--worktree` | off | ship the working tree instead (tracked + untracked, not ignored files) |
| `--no-restart` | off | install the code and seed, but leave the running server alone |
| `--serial S` | | adb device serial |
| `--open-fully` | off | adb: point Fully Kiosk at `http://localhost:PORT/` afterwards |
| `--print-adb-steps` | | adb: print the host commands and the Termux script; run nothing |
| `--install-boot --boot-script FILE` | | adb: install Termux:Boot and the boot supervisor (below) |

The target needs `bash`, `tar`, `python3` (3.8+, or set `PY`), `pkill`/`pgrep`
(Termux: `pkg install procps`) and `nohup`.

## What a deploy does (on the target)

1. **Install.** The archive is extracted into `APP.new.<pid>` beside the app dir, then
   swapped in by rename (`APP` → `APP.old`, `APP.new` → `APP`, remove `APP.old`). A
   failed extract leaves the old code in place. It also deletes `APP.trial.json`, so a
   self-update's crash-loop guard never rolls deployed code back
   ([Auto-update](#health-and-rollback)).
2. **Seed, once.** If the data dir does **not exist**, it is created from
   `examples/demo` (`config/`, `plugins/`, `todo.md`) and `--albums-root` is written to
   `settings.albums.root`. If it exists, it is never written to: no seed, no merge, no
   albums-root change. Change settings on a live device through the API or settings UI.
3. **Stop.** adb mode only: `pkill -f "python serve.py"` (the old K88 POC) and the boot
   supervisor (`pkill -f .termux/boot/deckwall`, else it would restart the old server).
   Then every mode stops `app serve --data DATA` and waits for it to exit (`kill -9`
   after 10 s).
4. **Start.** It refuses to start if something still listens on the port. adb and ssh
   modes: if `~/.termux/boot/deckwall` exists, it starts that supervisor; otherwise it runs
   `nohup APP/bin/deckwall serve --data DATA --port PORT`, logging to `APP.log` and
   writing the pid to `APP.pid`.
5. **Verify.** It polls `http://127.0.0.1:PORT/api/health` **from the target** for up
   to 30 s. It accepts only `ok: true` with `uptime < 120 s`, so a leftover server can't
   pass. On failure it prints the tail of `APP.log` and exits non-zero.

## ssh to Termux (the K88 without USB)

The K88 also runs Termux's `sshd` (port 8022, keys only, started by the boot supervisor),
so a deploy needs no cable:

```sh
DECKWALL_SSH=~/projects/k88-tablet/tablet/ssh scripts/deploy --ssh k88 [--worktree]
# or, from k88-tablet: tablet/deploy [--worktree]
```

- `$DECKWALL_SSH` replaces `ssh` (it may carry flags). k88-tablet's `tablet/ssh` finds the
  tablet on the LAN by its discovery broadcast (node name `k88`), since its IP is DHCP.
- The archive goes to the target's `$TMPDIR` (Termux has no `/tmp`).
- The boot supervisor restarts the server, as over adb.
- Screens reload by themselves once they reconnect, when the UI code changed (the
  snapshot's `ui` fingerprint, see `docs/api.md`). `POST /api/screen/reload` forces it.

## adb + Termux (the K88)

The K88 runs the GitHub `apt-android-5` Termux build, which is **debuggable**, so
`adb shell run-as com.termux` gets a shell as the Termux user without root. This is
the same technique as `k88-tablet/tablet/tx`:

- Android 6 `adbd` has no `adb shell -T`, and stdin is echoed through a pty. So the
  script is **pushed as a file** to `/data/local/tmp` (made `chmod 644` so the Termux
  uid can read it) and run with `run-as com.termux /system/bin/sh -c 'LD_LIBRARY_PATH=…
  exec …/bash /data/local/tmp/deckwall-deploy.sh'`.
- The android-5 build needs `LD_LIBRARY_PATH`, or bash fails with
  `libandroid-support.so not found`. `run-as` also provides none of Termux's
  environment, so the script starts with the same `export …` line as `tx`
  (`HOME=/data/data/com.termux/files/home`, `PREFIX`, `PATH`, `TMPDIR`,
  `LD_PRELOAD=libtermux-exec.so`).
- `adb shell` doesn't return the remote exit status, so the command ends with
  `echo __rc=$?` and the host parses it.
- Running a script file also keeps the `pkill -f` patterns out of any process's
  command line. A `bash -c "…pkill -f pattern…"` would match, and kill, itself.

The archive (`/data/local/tmp/deckwall-app.tar.gz`) and the script are removed
afterwards.

### Start at boot (`--install-boot`)

```sh
scripts/deploy --adb-termux --install-boot --boot-script ~/projects/k88-tablet/tablet/deckwall-boot.sh
```

Termux:Boot works only if it is signed with the **same key** as the installed Termux.
The script:

1. downloads the newest `termux/termux-boot` GitHub release APK;
2. pulls the installed Termux APK (`adb shell pm path com.termux`, then `adb pull`);
3. compares the signing-certificate SHA-256s (via `apksigner`, then `keytool`, then
   `openssl` on the v1 signature block, whichever is available).

On the K88 they **matched** (2026-12-04), and Termux:Boot is installed.

**Only if they match**, it runs `adb install`, launches `com.termux.boot/.BootActivity`
once (Termux:Boot only receives `BOOT_COMPLETED` after its first launch), and copies the
boot script to `~/.termux/boot/deckwall` (mode 700). If they differ, or can't be read,
it installs nothing and exits non-zero.

The boot script (device-specific, kept in the `k88-tablet` repo) takes
`termux-wake-lock`, then runs a restart-on-crash loop around
`bin/deckwall serve --data ~/deckwall-data --port 8088`. It logs to
`~/deckwall-boot.log` (rotated at 1 MB) and backs off up to 60 s when the server
crash-loops. It uses a pidfile, so only one supervisor runs. Its paths must match
deploy's defaults.

**Fallback if the certificates differ:** don't install a mismatched Termux:Boot
(it shares Termux's uid, so Android refuses it with
`INSTALL_FAILED_SHARED_USER_INCOMPATIBLE`). Options, in order:

- Use Fully Kiosk's "Run on boot" plus a Termux `RUN_COMMAND` intent that starts the
  boot script. This needs `allow-external-apps = true` in `~/.termux/termux.properties`.
  Untested.
- After each reboot, re-run `scripts/deploy --adb-termux`. It starts the server
  directly when no supervisor is installed.

### Fully Kiosk

`--open-fully` runs
`am start -a android.intent.action.VIEW -d http://localhost:8088/ -n de.ozerov.fully/.MainActivity`.
This loads the page once. Change these by hand in Fully's settings:

| Setting | Value | Why |
|---|---|---|
| Web Content Settings → **Start URL** | `http://localhost:8088/` | so Fully opens deckwall after a reboot or a crash |
| the setting that opens **Fully's menu by swiping from the left edge** (its location varies by Fully version; Kiosk mode also disables it) | off | Fully takes left-edge swipes at least 29 px in for its own menu, so deckwall's left-edge swipe (drawer, and Back from a focused card) never reaches the page. Until it's off, use the right-edge swipe, the ☰ icon or Android Back. |

Fully runs in the system WebView, so its engine is the sideloaded **WebView 106**.

## Android findings

- **No hard links.** Termux's Python on Android has no `os.link` (Android forbids
  hard links), so album uploads fall back to `os.rename` after an existence check
  (commit 859f5a5). Code must not assume `os.link`, git, or ImageMagick ≥ 7.1 on the
  device.
- **The test suite runs on the device.** Ship the tests (`--worktree` includes them),
  then `tablet/tx 'cd ~/deckwall-app && python -m unittest discover -s tests -t .'`
  from the `k88-tablet` repo.
- **Termux env over `run-as`.** See the section above; `k88-tablet/tablet/tx` wraps it
  for interactive use.
- **`termux-wake-lock` can fail when the supervisor is started via `run-as`** (by a
  deploy). That is harmless: the lock taken at boot by Termux:Boot stays held.

## Logs on the device

| Log | Path (Termux home) | Read with |
|---|---|---|
| Supervisor (start/exit/restart lines + server stdout/stderr) | `~/deckwall-boot.log` (rotated at 1 MB to `.1`) | `tablet/tx 'tail -50 ~/deckwall-boot.log'` |
| Server log | `~/deckwall-data/logs/server.log` (1 MB × 3) | `tablet/tx 'tail -50 ~/deckwall-data/logs/server.log'`, or `/settings` → System → Logs |
| Deploy without a supervisor | `~/deckwall-app.log` | `tablet/tx 'tail ~/deckwall-app.log'` |

## Troubleshooting

- `pkill/pgrep missing`: `pkg install procps` in Termux.
- `port N is still in use`: something other than this data dir's server holds the
  port (e.g. a server started with a different `--data`). Find it with
  `ss -ltnp` / `pgrep -af serve`.
- Health check failed: the script prints the tail of `APP.log`. With the supervisor,
  read `~/deckwall-boot.log`. The server's own log is `DATA/logs/server.log`.
- **Dashboard blank or "server unreachable" banner after a reboot:** check the
  supervisor is running (`tablet/tx 'pgrep -af deckwall'`) and read
  `~/deckwall-boot.log`. If Termux:Boot never ran, open the Termux:Boot app once (it
  only receives `BOOT_COMPLETED` after a first launch), or re-run
  `scripts/deploy --adb-termux`.
- **Fully shows its own menu on a left-edge swipe:** see [Fully Kiosk](#fully-kiosk).
- **Fully shows an old page after a deploy:** use the drawer's Refresh, or re-run
  with `--open-fully`.
- **`adb: no devices`:** USB debugging must be on and the laptop authorised; the K88's
  serial is `b89fd8ef`.

## Releases

`scripts/release` cuts a release in one command. Nodes update from these releases (see
[Auto-update](#auto-update)).

```sh
scripts/release --dry-run          # print every step, change nothing
scripts/release                    # patch: 0.3.0 -> 0.3.1
scripts/release minor              # 0.3.0 -> 0.4.0 (also: major, or an exact X.Y.Z)
```

It needs a clean tree on `main`, push access to `origin`, and `gh` logged in to the
`shitchell/deckwall` repo. In order, it:

1. refuses a dirty tree, or a branch other than `main`;
2. runs `git fetch --tags origin`, and refuses when `main` is behind `origin/main`;
3. checks that `gh repo view --json nameWithOwner` is `shitchell/deckwall` (the repo
   nodes update from), and refuses otherwise;
4. bumps `VERSION` in `app/__init__.py`;
5. writes release notes from the commit subjects since the last `v*` tag (all history for
   the first release), grouped by conventional prefix (`feat`, `fix`, `perf`, `refactor`,
   `docs`, `test`, `build`/`ci`/`chore`, then the rest; `release:` and `backup:` commits
   are left out), and prepends them to `CHANGELOG.md` (created on the first release);
6. runs `scripts/test`; if it fails, it restores `VERSION` and `CHANGELOG.md` and stops;
7. commits `release: vX.Y.Z` (through your `git`) and tags `vX.Y.Z` (annotated, with the
   notes as its message);
8. builds the assets **before pushing anything**: `deckwall-X.Y.Z.tar.gz`
   (`git archive --prefix=deckwall-X.Y.Z/ vX.Y.Z | gzip -n`) and
   `deckwall-X.Y.Z.tar.gz.sha256` (`sha256sum` format);
9. pushes the commit and the tag together (`--atomic`);
10. runs `gh release create vX.Y.Z --repo shitchell/deckwall --notes-file <notes>` with
    the two assets.

**If a step fails from the commit on**, it prints the remaining steps as exact commands
to finish by hand (run them from the repo root) and keeps its temp dir (the notes, the
tarball and its checksum), whose path it prints.

`--dry-run` runs the fetch (it only updates remote-tracking refs, so the behind check is
current), the read-only git commands and the `gh` checks, and prints every other step as
a `+ command` line.

## Auto-update

Every node (home or satellite) checks GitHub for a newer release and, by default,
installs it and restarts itself. The data dir is never touched, apart from the plugin
refresh below and the updater's own `DATA/update/`.

### Settings

| Setting | Default | Meaning |
|---|---|---|
| `update.mode` | `auto` | `auto`: install verified releases, restart, roll back on a crash loop. `notify`: only report it. `off`: never check |
| `update.every` | `6h` | how often to check (at least 10 min; the first check comes once the server is healthy, 2 min after start) |
| `update.prerelease` | `false` | also install releases marked as pre-releases (or with a `-pre` version) |

### Where updates come from

The source is **pinned in code**, not a setting: releases of `shitchell/deckwall`
(`DEFAULT_REPO` in `app/updater.py`) from `https://api.github.com`. Whoever picks the
repo picks the code a node installs, so no API route, settings write
(`PATCH`/`PUT /api/config/settings`, the settings page) or CLI command can change it.
An `update.repo` in `settings.json` is an unknown setting: it is kept like any unknown
key, reported as `unknown setting 'update.repo'`, and ignored.

Only the machine itself can override it, through the server's environment (read once,
at startup):

| Variable | Default | Meaning |
|---|---|---|
| `DECKWALL_UPDATE_REPO` | `shitchell/deckwall` | another GitHub `owner/name` (a fork); anything else is ignored with a log warning |
| `DECKWALL_UPDATE_API` | `https://api.github.com` | another GitHub API base (a mirror, or the tests' local stub) |

For a systemd unit, `Environment=DECKWALL_UPDATE_REPO=owner/name`; on the K88, an
`export` in the boot script.

**Pinned download paths.** At install time the release is fetched again from the API
(`/repos/<repo>/releases/tags/<tag>`); URLs remembered from the check
(`DATA/update/state.json`) are never used. The tarball and its checksum must then be
files of **that release**:

- the asset and its `.sha256` must each be one file directly under
  `https://github.com/<repo>/releases/download/<tag>/` (compared case-insensitively;
  no query, `..`, `%`-escapes, other ports or user info), and the checksum is the
  `.sha256` of the same release;
- the tag tarball (manual installs only, below) must be exactly
  `https://api.github.com/repos/<repo>/tarball/<tag>`;
- redirects are followed only to GitHub's download CDN, `https` on port 443:
  `objects.githubusercontent.com`, `release-assets.githubusercontent.com` and
  `codeload.github.com` (tag tarballs). These hosts are never accepted as a first URL.
  API answers may only redirect within the API's own origin.

Anything else (an asset on another host, or on `github.com` under another repo or tag)
is refused before anything is fetched from it. With `DECKWALL_UPDATE_API` set, the same
paths are pinned on that base's origin instead of `github.com`, and redirects may stay
on it.

**Verified installs only, automatically.** A release needs a `.tar.gz` asset **and** its
`.sha256` (what `scripts/release` publishes) to be installed by `auto` mode. Without
them the status says so and nothing is installed. Only an explicit **Update now** (the
settings button, `deckwall update apply`, `POST /api/update/apply`) then falls back to
GitHub's tag tarball, and the status says `UNVERIFIED`: no checksum was checked; only
TLS to GitHub vouches for it.

`/settings` → System shows the version, the latest release, the state and reason, and
**Check now** / **Update now**; on a home node also each paired satellite's status, with
its own check and update buttons. The CLI: `deckwall update status|check|apply [--node
NAME]`. The API: `GET /api/update`, `POST /api/update/check`, `POST /api/update/apply`
(see [`api.md`](api.md#updates)). Manual checks run at most every 30 s (more often, the
current status comes back without asking GitHub), and a check never waits for another
check or an install.

Who can trigger an install: a satellite needs its node token; a home node needs the
kiosk (a loopback client) or a login/API token. So **any app on the tablet itself** can
trigger one through loopback. It can only install the pinned repo's latest release, the
one `auto` mode would install anyway.

### What a check and an update do

1. **Check**: `GET https://api.github.com/repos/shitchell/deckwall/releases`,
   unauthenticated, with `User-Agent: deckwall/<version>` and the last `ETag` (a `304`
   doesn't count against GitHub's 60-requests-an-hour limit). The highest semver release
   wins; drafts never count, pre-releases only with `update.prerelease`. A failure is
   logged and shown, and retried at the next interval; a rate limit waits for its reset
   time.
2. **Refuse** while this version is still on trial (below): no install, automatic or
   manual, until it is healthy. Otherwise an install during a trial would replace the
   known-good `APP.prev` with the unproven version.
3. **Download**: re-fetch the release, then its `.tar.gz` asset and `.sha256` (pinned as
   above); the hash must match.
4. **Stage**: extracted into `APP.new` beside the code dir. Every entry must sit under
   one top-level dir (`deckwall-X.Y.Z/` for a release asset); only regular files and
   directories; no links, devices, absolute paths or `..`; at most 5000 entries and
   200 MB. Then checked with the **same Python** the server runs on: `bin/deckwall`
   exists, `app/__init__.py` has the release's version, every `.py` compiles
   (`python -m compileall -q`, which covers `app/__main__.py` and lazily imported
   modules), `app`, `app.cli`, `app.server` and `app.bootguard` import from the staging
   dir, and `python -m app --help` runs.
5. **Trial file, then swap**: write `APP.trial.json`, then rename an older `APP.prev`
   away whole (`APP.prev.old.<pid>`), `APP` → `APP.prev`, `APP.new` → `APP`, and delete
   the old one. If the swap fails, the trial file is removed and the old code stays.
   Then the server exits with status **75**, and the supervisor starts it again on the
   new code.

### Health and rollback

The two supervisors (systemd, the tablet's boot script) only re-run the same command, so
the rollback runs at startup, inside the new code, before anything else:

- `app/__main__.py` calls `app/bootguard.py` first when the command is `serve`. It is
  stdlib only, reads nothing from the app but `app.VERSION`, and never raises.
- `APP.trial.json` (`{version, from, starts, applied_at}`) is written just before the
  swap, with `starts: 0`. Each start of that version adds one. (If the process dies
  between the write and the swap, the old code finds a trial for another version and
  drops it.)
- After **120 s** of serving, the server deletes the trial file: the update is healthy.
- A **second start while the trial file exists** means the new version exited before it
  became healthy (a crash, a crash loop, a failed start). The guard renames `APP` to
  `APP.failed`, renames `APP.prev` back to `APP`, deletes the broken copy, writes the
  reason to `APP.rollback.json`, and re-executes the same command (same pid) on the
  restored code. If there is no `APP.prev`, it records that and carries on. If an old
  `APP.failed` can't be removed, it uses `APP.failed.<pid>.<time>` instead and prints a
  warning to remove it by hand.
- A clean stop by a signal during the window resets the count, so restarting a node by
  hand isn't a crash. A trial file for another version (a deploy replaced the code) is
  dropped, and `scripts/deploy` deletes it anyway.
- A rolled-back version is never installed automatically again (the status shows
  `rolled-back` with the reason); a newer release is, and **Update now** can still
  install it.

**What the trial does not cover:**

- **Only the first 120 s.** A version that starts fine and fails later (an hour in, or
  in a code path that runs once a day) is not rolled back. Fix forward with a new
  release, or reinstall the old one with `scripts/deploy --ref vX.Y.Z`.
- **False rollbacks.** Anything that ends the process without a clean signal inside the
  window counts as a crash: a power loss or reboot, the kernel's OOM killer, `kill -9`,
  a `systemctl kill`. The next start then rolls back a version that was fine. Its
  status shows `rolled-back`, and **Update now** reinstalls it.

The files beside the code dir, e.g. for `~/deckwall-app`:

| Path | What |
|---|---|
| `~/deckwall-app.prev/` | the code before the last update |
| `~/deckwall-app.new/` | staging (only during an install) |
| `~/deckwall-app.trial.json` | present while a new version is on trial |
| `~/deckwall-app.rollback.json` | the last rollback and why |
| `~/deckwall-app.prev.old.<pid>/`, `~/deckwall-app.failed*/` | short-lived (a crash can leave one; removed at the next swap or rollback) |

### Recovering from a crash mid-swap

Each swap (and each rollback) is two renames. If the machine dies between them, there is
**no `APP` dir**, and `APP.prev` holds the complete copy that ran before (the renames
are ordered so that `APP.prev` is never a half-deleted copy). Nothing can start until
`APP.prev` is moved back, so every supervisor should run this one line before starting
the server:

```sh
[ -d "$APP" ] || { [ -d "$APP.prev" ] && mv "$APP.prev" "$APP"; }
```

- **The K88's boot script** (`~/.termux/boot/deckwall`, kept in the k88-tablet repo):
  put it inside the restart loop, before the `bin/deckwall serve` line, with
  `APP="$HOME/deckwall-app"` as the script already sets it.
- **systemd**: an `ExecStartPre=` in the unit (it runs before every start, including
  restarts). For `~/deckwall-app`:
  ```ini
  ExecStartPre=/bin/sh -c '[ -d "%h/deckwall-app" ] || { [ -d "%h/deckwall-app.prev" ] && mv "%h/deckwall-app.prev" "%h/deckwall-app"; }'
  ```
  The `-c` script exits 0 when `APP` exists, so it never blocks a normal start; when both
  are missing, it fails and systemd shows why.
- **Any other supervisor** (runit, s6, supervisord, a `while true` loop, cron's
  `@reboot`): run the same line before each start of `bin/deckwall serve`, with `APP` set
  to the code dir.

The restored copy then starts normally: the trial file left behind names the version
that was being installed, so the old code drops it as stale.

### Plugin copies

Plugins in `DATA/plugins/` are copies of `examples/*/plugins/*.py`. After a version
change (once the new version is healthy), each copy that is **byte-identical** to a copy
some earlier version shipped is replaced by the new version's copy of the same example
file. A copy you changed is never touched, and neither is a symlinked plugin. The
shipped hashes are kept in `DATA/update/plugins-shipped.json` (recorded at each version
change, and from `APP.prev`), so this works even without `APP.prev`. The status lists
what was refreshed (`plugins_refreshed`).

### What a node needs

- **An installed copy, not a git checkout.** A code dir with `.git` (a directory, or a
  worktree's `.git` file) is never replaced: the status says "can't update itself"
  (`blocked_code: git-checkout`). Its parent dir must be writable (the updater creates
  `APP.new` and `APP.prev` beside it; else `not-writable`).
- **A supervisor that restarts on a non-zero exit**, with the recovery line above.
  systemd with `Restart=on-failure` (or `always`) restarts on 75; the K88's boot script
  restarts on any exit (after 2 s when the server ran for a minute or more). A server
  started by hand (`nohup`) just stops after an update.
- **HTTPS to `api.github.com` and GitHub's download hosts** from the server's Python.
  The fetch uses the same urllib client as the `http` source; on Termux, its own CA
  bundle.
- **On the K88**, nothing but the recovery line: `scripts/deploy` already installs
  `~/deckwall-app` as a plain copy, and its boot script runs
  `~/deckwall-app/bin/deckwall`, which picks up the new code on its next loop.

### Moving a node from a dev checkout to an installed copy

A satellite that runs from a repo checkout (e.g. `~/projects/deckwall`) never updates
itself. To move it to an installed copy:

```sh
# 1. Install a copy (from the checkout's HEAD; or --ssh HOST for another machine).
#    --no-restart: systemd, not deploy, runs this server.
scripts/deploy --local --app-dir ~/deckwall-app \
    --data-dir ~/.local/share/deckwall-satellite --port 8090 --no-restart
# 2. Point the unit at it: WorkingDirectory=%h/deckwall-app,
#    ExecStart=%h/deckwall-app/bin/deckwall serve --role satellite ...,
#    and the ExecStartPre= recovery line above.
systemctl --user edit --full deckwall-satellite
systemctl --user daemon-reload && systemctl --user restart deckwall-satellite
# 3. Check: can_apply should be true.
bin/deckwall update status --server http://127.0.0.1:8090    # needs the node token ($DECKWALL_TOKEN)
```

The checkout stays as it is, for development; push releases from it with
`scripts/release`.

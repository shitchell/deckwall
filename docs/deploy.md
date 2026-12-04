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
   failed extract leaves the old code in place.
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
  (commit 8864e86). Code must not assume `os.link`, git, or ImageMagick ≥ 7.1 on the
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

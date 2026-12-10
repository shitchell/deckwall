#!/usr/bin/env bash
# Run every e2e script on every Chromium build, one at a time, and print a summary.
#
#   tests/e2e/run-all.sh                 # all scripts, both builds
#   tests/e2e/run-all.sh screenshot      # only scripts whose name matches
#
# Builds: the newest Playwright Chromium, plus Chromium 106 (the K88 WebView's engine)
# at ~/.cache/deckwall/c106 when present. CHROMIUM_PATH=<chrome> runs that build only.
# Each run's output goes to tests/e2e/out/logs/<script>-<build>.log. Exits non-zero
# if any run failed. Runs are sequential so perf-glass's fps numbers aren't skewed.
set -u
HERE=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
LOGS="$HERE/out/logs"
mkdir -p "$LOGS"

SCRIPTS=(screenshot chrome-touch theme-editor perf-glass cues counters table-focus table-drop unread calendar overflow-fade magnify edit-layout settings-forms settings-satellite units todo)
if [ $# -gt 0 ]; then
    want=()
    for s in "${SCRIPTS[@]}"; do for p in "$@"; do [[ $s == *"$p"* ]] && want+=("$s"); done; done
    SCRIPTS=("${want[@]}")
fi

newest() {
    local d
    for d in $(ls -d "$HOME"/.cache/ms-playwright/chromium-* 2>/dev/null | sort -t- -k2 -n -r); do
        for sub in chrome-linux64 chrome-linux; do
            [ -x "$d/$sub/chrome" ] && { echo "$d/$sub/chrome"; return; }
        done
    done
}

BUILDS=()
if [ -n "${CHROMIUM_PATH:-}" ]; then
    BUILDS+=("custom=$CHROMIUM_PATH")
else
    n=$(newest) && [ -n "$n" ] && BUILDS+=("newest=$n")
    c106="$HOME/.cache/deckwall/c106/chrome-linux/chrome"
    [ -x "$c106" ] && BUILDS+=("c106=$c106")
fi
[ ${#BUILDS[@]} -gt 0 ] || { echo "no Chromium found" >&2; exit 2; }

rows=()
fail=0
for b in "${BUILDS[@]}"; do
    name=${b%%=*}
    exe=${b#*=}
    for s in "${SCRIPTS[@]}"; do
        log="$LOGS/$s-$name.log"
        printf '== %-13s %-7s ... ' "$s" "$name"
        start=$SECONDS
        CHROMIUM_PATH="$exe" SHOT_TAG="$name" node "$HERE/$s.mjs" >"$log" 2>&1
        rc=$?
        ok=$(grep -c '^ok ' "$log")
        bad=$(grep -c '^FAIL' "$log")
        if [ $rc -eq 0 ]; then st=PASS; else st=FAIL; fail=1; fi
        echo "$st ($ok ok, $bad failed, $((SECONDS - start))s)"
        [ $rc -eq 0 ] || grep -E '^FAIL|Error' "$log" | head -5 | sed 's/^/     /'
        rows+=("$(printf '%-13s %-7s %-4s %4s ok %3s failed  %s' "$s" "$name" "$st" "$ok" "$bad" "$log")")
    done
done

echo
echo "summary:"
printf '  %s\n' "${rows[@]}"
grep -h "^perf " "$LOGS"/perf-glass-*.log 2>/dev/null | sed "s/^/  /"
[ $fail -eq 0 ] && echo "all e2e runs passed" || echo "SOME e2e runs FAILED"
exit $fail

#!/bin/bash
# SessionStart hook: system validation
set -f

notifications=()
CACHE_DIR="$HOME/.claude/cache/skills/session-hook"
mkdir -p "$CACHE_DIR"

# ── Liveness stamp ───────────────────────────────────
# Unconditional, and FIRST, so it records "this script started" no matter which
# branch below exits early. session-alerts.json cannot serve this purpose: the 6h
# dedup near the bottom exits BEFORE that file is rewritten, so its ts goes stale
# during perfectly healthy operation. statusline.js reads this stamp and flags it
# when it goes cold - the only check on this script that lives OUTSIDE this
# script. That matters because if this dies silently the per-session preflight
# disappears with it, and a broken check prints exactly what a passing one
# prints (nothing).
date +%s > "$CACHE_DIR/last-run.txt"
if [ ! -t 0 ]; then INPUT=$(cat 2>/dev/null || true); else INPUT=""; fi

# ── Save Running CC Version ──────────────────────────
# Records the running build and raises no alert. The write must stay - other
# hooks and scripts read cc-seen-version.txt as the current version; INDEX.md's
# Session-Hook Cache Contract names them, so the list is not restated here.
CC_SEEN="$CACHE_DIR/cc-seen-version.txt"
cc_current=$(claude --version 2>/dev/null | awk '{print $1}')
[ -n "$cc_current" ] && printf '%s' "$cc_current" > "$CC_SEEN"

# ── Hook Syntax Check ──────────────────────────────────
bad_hooks=()
# Validate every hook script under hooks/ — the .js logic files that the thin .sh
# wrappers delegate to are not named in settings.json, so glob those in too,
# unioned with whatever settings.json references directly. rinnegan/ is walked
# too: rinnegan-session.sh executes its steps from there at every SessionStart,
# each as `node x.js >/dev/null 2>&1 && touch x.stamp`, so a syntax error there
# is silent - the script dies, its stderr is discarded, and the only symptom is
# a sentinel count one lower than EXPECTED with no name attached.
# node_modules is excluded (thousands of dependency files, none of them ours).
# Paths pass as args so MSYS path-converts them for node fs; walk emits the ~ form
# to dedupe vs settings.
hook_scripts=$(node -e "
const fs=require('fs');
const settings=process.argv[1], hooksDir=process.argv[2], rinneganDir=process.argv[3];
const r=new Set();
const x=(o)=>{if(!o)return;if(typeof o==='string'){const m=o.match(/(?:bash|node)\s+(~?[\w.\/-]+\.(?:sh|js))(?![\w])/);if(m)r.add(m[1]);return}if(Array.isArray(o))return o.forEach(x);if(typeof o==='object')Object.values(o).forEach(x)};
try{const s=JSON.parse(fs.readFileSync(settings,'utf8'));x(s.hooks);x(s.statusLine)}catch{}
const SKIPD=new Set(['node_modules','digests','sessions','runs']);const walk=(d)=>{let out=[];try{for(const e of fs.readdirSync(d,{withFileTypes:true})){const p=d+'/'+e.name;if(e.isDirectory()){if(SKIPD.has(e.name))continue;out=out.concat(walk(p))}else if((e.name.endsWith('.sh')||e.name.endsWith('.js'))&&!e.name.endsWith('.test.js'))out.push(p)}}catch{}return out};
for(const f of walk(hooksDir))r.add('~/.claude/hooks'+f.slice(hooksDir.length));
for(const f of walk(rinneganDir))r.add('~/.claude/rinnegan'+f.slice(rinneganDir.length));
console.log([...r].join('\n'))
" "$HOME/.claude/settings.json" "$HOME/.claude/hooks" "$HOME/.claude/rinnegan" 2>/dev/null)

# ── Sweep mtime gate ──────────────────────────────
# The sweep spawns one bash -n / node --check per file and re-ran on EVERY
# SessionStart, compact restarts included, where
# nothing on disk had changed since the pass minutes earlier. Only files modified
# since the last CLEAN sweep are re-checked now.
# The stamp is written only when bad_hooks is empty, so a hook that is broken and
# left unmodified keeps re-alerting instead of being cached as good - the failure
# mode a naive "touch it every run" gate would introduce.
# settings.json newer than the stamp invalidates it wholesale: registering an
# already-existing script from outside hooks/ changes WHAT must be checked without
# changing that script's own mtime.
SWEEP_STAMP="$CACHE_DIR/hook-sweep.stamp"
if [ -f "$SWEEP_STAMP" ] && [ "$HOME/.claude/settings.json" -nt "$SWEEP_STAMP" ]; then
    rm -f "$SWEEP_STAMP"
fi

while IFS= read -r script; do
    [ -z "$script" ] && continue
    resolved="${script/#\~/$HOME}"
    [ -f "$resolved" ] || continue
    [ -f "$SWEEP_STAMP" ] && [ "$SWEEP_STAMP" -nt "$resolved" ] && continue
    case "$resolved" in
        *.sh) bash -n "$resolved" 2>/dev/null || bad_hooks+=("$(basename "$resolved")") ;;
        *.js) node --check "$resolved" 2>/dev/null || bad_hooks+=("$(basename "$resolved")") ;;
    esac
done <<< "$hook_scripts"
# An empty discovery list is never normal, and must not be read as a clean sweep.
# The walk above returns EVERY script on every run; the mtime gate skips them one at a
# time INSIDE the loop, so a warm run checks 0 files with the list still full. Empty
# therefore means the walk itself failed (node gone, a directory moved, a bad edit to
# that one-liner), and the old bare `else` then stamped a sweep that never ran. That
# also poisons later runs: the gate above skips every file older than the stamp, so an
# already-broken hook stays unchecked until someone happens to edit it again.
# Same silent-pass shape the smoke block below fixes - a check that prints nothing on
# success must not also print nothing when it did not run. HEALTH: so it bypasses the
# 6h dedup and re-nags every session until the sweep is running again.
if [ -z "$hook_scripts" ]; then
    notifications+=("HEALTH: hook discovery returned nothing - syntax sweep did not run")
elif [ ${#bad_hooks[@]} -gt 0 ]; then
    notifications+=("Hook syntax: ${bad_hooks[*]}")
else
    touch "$SWEEP_STAMP"
fi

# ── Guard Self-Coverage ───────────────────────────────
# The script reports findings by PRINTING, and its clean run once printed nothing, so its
# own failure needed a channel of its own. BROKEN covers the routes it can see from inside (an
# unreadable guard-files.js, a renamed SELF_MOD_PATTERNS, an empty parse or walk, any
# throw); the two branches here cover the two it cannot - the file being gone, and node
# failing to run it at all. Measured before this: all of those exited 0 with 0 bytes,
# byte-identical to healthy. Same shape as the smoke preflight below, for the same
# reason - this is the only automated proof the guards still protect themselves, and
# under bypassPermissions there is no permission prompt behind them.
SELF_COV="$HOME/.claude/hooks/guard-self-coverage.js"
if [ ! -f "$SELF_COV" ]; then
    notifications+=("HEALTH: guard self-coverage missing - ~/.claude/hooks/guard-self-coverage.js not found")
else
    self_coverage=$(node "$SELF_COV" 2>/dev/null)
    sc_rc=$?
    if [ "$sc_rc" -ne 0 ]; then
        notifications+=("HEALTH: guard self-coverage crashed (exit $sc_rc) - run it by hand")
    elif [[ "$self_coverage" != *CHECKED$'\t'* && "$self_coverage" != *BROKEN$'\t'* ]]; then
        # Exit 0 is not a verdict: an emptied file exits 0 with 0 bytes, exactly like the
        # old clean run. The script prints CHECKED on every completed run.
        notifications+=("HEALTH: guard self-coverage gave no verdict (exit 0, no CHECKED line) - run it by hand")
    fi
    while IFS=$'\t' read -r kind list; do
        [ -z "$list" ] && continue
        case "$kind" in
            UNPROTECTED) notifications+=("Unguarded hooks (not in SELF_MOD_PATTERNS): $list") ;;
            STALE) notifications+=("Stale SELF_MOD entries (no such file): $list") ;;
            BROKEN) notifications+=("HEALTH: guard self-coverage broken - $list") ;;
        esac
    done <<< "$self_coverage"
fi

# ── Critical Preflight Smoke (Tier 1 health check) ─────
# Run smoke.js's CRITICAL hot-path tests (that array is the roster) with real
# payloads so a runtime-broken-but-syntax-valid script surfaces before work
# begins. Skipped on compaction-triggered restarts (already checked at startup).
src=$(printf '%s' "$INPUT" | sed -n 's/.*"source"[[:space:]]*:[[:space:]]*"\([^"]*\)".*/\1/p')
# The preflight's HEALTH lines are displayed from session-alerts.json, which this script
# rewrites on every source, so a compact restart replays them from this file rather than
# dropping them. Its own file, not session-alerts.json: the other HEALTH checks still run
# on compact, and copying their old lines forward would show them twice or revive a fixed one.
PREFLIGHT_FILE="$CACHE_DIR/preflight-alerts.txt"
if [ "$src" = "compact" ]; then
    if [ -f "$PREFLIGHT_FILE" ]; then
        while IFS= read -r pline; do
            [ -n "$pline" ] && notifications+=("$pline")
        done < "$PREFLIGHT_FILE"
    fi
else
    pre_n=${#notifications[@]}
    SMOKE="$HOME/.claude/scripts/audit/smoke.js"
    # Both alert branches below exist because this preflight is the only
    # per-session proof the guards still work, and under bypassPermissions the
    # guards are the whole safety net. A missing file and a crash-before-print
    # were previously indistinguishable from a clean run: all three silent.
    # The crash branch prints a fixed line rather than smoke.js stderr - that
    # stream also carries node warnings, and a stack trace in an alert that
    # bypasses the 6h mute would reprint in full at every session start.
    if [ ! -f "$SMOKE" ]; then
        notifications+=("HEALTH: smoke preflight missing - ~/.claude/scripts/audit/smoke.js not found")
    else
        smoke_out=$(node "$SMOKE" --critical --failures 2>/dev/null)
        smoke_rc=$?
        if [ "$smoke_rc" -ne 0 ] && [ -n "$smoke_out" ]; then
            while IFS= read -r sline; do
                [ -z "$sline" ] && continue
                notifications+=("HEALTH: $sline")
            done <<< "$smoke_out"
        elif [ "$smoke_rc" -ne 0 ]; then
            notifications+=("HEALTH: smoke preflight crashed (exit $smoke_rc, no output) - run smoke.js --critical by hand")
        elif [[ "$smoke_out" != *"smoke tests passed."* ]]; then
            # Exit 0 is not a verdict: an emptied smoke.js, or one that never reaches
            # main(), exits 0 with nothing printed. A real pass always prints this line.
            notifications+=("HEALTH: smoke preflight gave no verdict (exit 0, no pass line) - run smoke.js --critical by hand")
        fi
    fi
    mkdir -p "$CACHE_DIR"
    if [ ${#notifications[@]} -gt "$pre_n" ]; then
        printf '%s\n' "${notifications[@]:pre_n}" > "$PREFLIGHT_FILE"
    else
        : > "$PREFLIGHT_FILE"
    fi
fi

# ── Uncommitted Work Scan ──────────────────────────────
# Skipped on compaction restarts for the same reason the preflight above is: the same
# repos were scanned minutes ago and the answer has not moved. It is also one of the
# two expensive blocks here, beside the preflight - two git calls per repo, so it grows with ~/projects/
# with nothing measuring it. The
# preflight it sits beside is the only per-session proof the guards work and IS gated;
# paying more than that on every restart for a reminder was the wrong way round.
if [ "$src" != "compact" ]; then
    set +f
    uncommitted=()
    for projdir in "$HOME"/.claude/ "$HOME"/projects/*/; do
        [ -d "$projdir/.git" ] || continue
        proj=$(basename "$projdir")

        dirty=$(git -C "$projdir" status --porcelain 2>/dev/null | wc -l | tr -d ' ')
        unpushed=$(git -C "$projdir" log @{u}..HEAD --oneline 2>/dev/null | wc -l | tr -d ' ')

        count=$(( dirty + unpushed ))
        [ "$count" -gt 0 ] && uncommitted+=("$proj ($count)")
    done
    set -f
    if [ ${#uncommitted[@]} -gt 0 ]; then
        IFS=','; notifications+=("Uncommitted: ${uncommitted[*]}"); unset IFS
    fi
else
    # Skipping the scan must not also erase its answer. The statusline renders from
    # session-alerts.json, and this script REWRITES that file near the bottom, so merely
    # not appending the line deletes a standing reminder at every compaction restart
    # (measured 2026-09-19: it did). Carry the previous run's line forward instead - it is
    # minutes old and the repos have not moved. This is the difference between this block
    # and the preflight above, which is skipped with nothing to preserve: a check whose
    # output is DISPLAYED persistently cannot be gated by silence, only by reuse.
    prev_unc=$(node -e "try{const a=JSON.parse(require('fs').readFileSync(process.argv[1],'utf8')).alerts||[];const u=a.find(x=>String(x).indexOf('Uncommitted:')===0);if(u)console.log(u)}catch{}" "$CACHE_DIR/session-alerts.json" 2>/dev/null)
    [ -n "$prev_unc" ] && notifications+=("$prev_unc")
fi

# ── Security advisories ─────────────────────────────────
# --alerts reads security-check.js's cache only and starts its own detached daily refresh,
# so session start never waits on the network. Runs on every source, compact included,
# because this script rewrites session-alerts.json: skipping the line on compact would erase a standing alert.
SEC_CHECK="$HOME/.claude/hooks/security-check.js"
if [ ! -f "$SEC_CHECK" ]; then
    notifications+=("HEALTH: security check missing - ~/.claude/hooks/security-check.js not found")
else
    sec_out=$(node "$SEC_CHECK" --alerts 2>/dev/null)
    # CHECKED is its last line on every completed run; a crash or an emptied file prints none.
    [ "${sec_out##*$'\n'}" = "CHECKED" ] || notifications+=("HEALTH: security check gave no verdict - run security-check.js --alerts by hand")
    while IFS= read -r sline; do
        [ -n "$sline" ] && [ "$sline" != "CHECKED" ] && notifications+=("$sline")
    done <<< "$sec_out"
fi

# ── Setup update (starter installs) ───────────────────────
# update-check.js counts HEAD..upstream from local refs and starts its own detached daily fetch;
# with no `upstream` remote (the owner's own setup) it prints nothing. Runs on every source,
# compact included, for the same reason as the security lines above.
UPD_CHECK="$HOME/.claude/scripts/update-check.js"
if [ -f "$UPD_CHECK" ]; then
    while IFS= read -r uline; do
        [ -n "$uline" ] && notifications+=("$uline")
    done <<< "$(node "$UPD_CHECK" --alerts 2>/dev/null)"
fi

# ── New Claude model ───────────────────────────────────
# model-check.js --alerts reads its saved list only; a daily cron line fetches it. Runs on every
# source, compact included, for the same reason as the security lines above.
MODEL_CHECK="$HOME/.claude/scripts/model-check.js"
if [ -f "$MODEL_CHECK" ]; then
    while IFS= read -r mline; do
        [ -n "$mline" ] && notifications+=("$mline")
    done <<< "$(node "$MODEL_CHECK" --alerts 2>/dev/null)"
fi

# ── Dedup: suppress if alerts unchanged within 6h ─────────
SEEN_HASH="$CACHE_DIR/last-seen-hash.txt"
# A raw tab or color code makes session-alerts.json invalid, which blanks every alert on screen.
notifications=("${notifications[@]//[[:cntrl:]]/ }")
if [ ${#notifications[@]} -gt 0 ]; then
    curr=$(printf '%s\n' "${notifications[@]}" | sort | md5sum | cut -d' ' -f1)
    has_health=false
    for n in "${notifications[@]}"; do
        case "$n" in HEALTH:*) has_health=true; break ;; esac
    done
    # HEALTH (Tier 1 preflight) alerts bypass the 6h mute - a broken hot-path
    # script must re-print every session until fixed, not just light the statusline.
    if [ -f "$SEEN_HASH" ] && ! $has_health; then
        seen=$(cat "$SEEN_HASH")
        age=$(node -e "try{const s=require('fs').statSync(process.argv[1]);console.log(Math.floor((Date.now()-s.mtimeMs)/3600000))}catch{console.log(999)}" "$SEEN_HASH" 2>/dev/null)
        if [ "$seen" = "$curr" ] && [ "${age:-999}" -lt 6 ]; then
            exit 0
        fi
    fi
    printf '%s' "$curr" > "$SEEN_HASH"
fi

# ── Output ──────────────────────────────────────────────
ALERT_FILE="$CACHE_DIR/session-alerts.json"
if [ ${#notifications[@]} -eq 0 ]; then
    # Forget the fingerprint when there is nothing to show. The dedup above mutes a
    # repeat by exiting BEFORE the alert file is rewritten, which is only sound while
    # that file still holds what the fingerprint describes. This branch empties it, so a
    # fingerprint left standing describes a display that no longer exists: the same alert
    # set returning within 6h is then muted against an EMPTY statusline and stays
    # invisible until the hash ages out. Measured by emptying the file by hand and
    # re-running with two live alerts - the hook printed nothing and left the file [].
    rm -f "$SEEN_HASH"
    printf '{"alerts":[],"ts":"%s"}' "$(date +%s)" > "$ALERT_FILE"
    exit 0
fi

msg="→ session notifications:"
for n in "${notifications[@]}"; do
    msg+=$'\n'"  ● $n"
done

# Save to cache for statusline persistence
json_arr="["
first=true
for n in "${notifications[@]}"; do
    escaped=$(printf '%s' "$n" | sed 's/\\/\\\\/g; s/"/\\"/g')
    $first || json_arr+=","
    json_arr+="\"$escaped\""
    first=false
done
json_arr+="]"
printf '{"alerts":%s,"ts":"%s"}' "$json_arr" "$(date +%s)" > "$ALERT_FILE"

printf '%s' "$msg"
exit 0

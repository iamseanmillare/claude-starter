#!/bin/bash
# rinnegan-session.sh — SessionStart hook
# Runs lint + build-index, prepares reactive recall for prompts

RINNEGAN_DIR="$HOME/.claude/rinnegan"
CACHE_DIR="$HOME/.claude/cache/rinnegan"
SENTINEL_DIR="$CACHE_DIR/sentinels"
mkdir -p "$CACHE_DIR"

# Session ID: prefer CC's real, per-session session_id from the hook payload on
# stdin (immune to concurrent sessions clobbering a shared file); fall back to a
# generated id only if it is missing. Exported so child scripts inherit it.
# Guarded on stdin being a pipe, matching session-notify.sh. A bare `cat` blocks
# forever when stdin is a terminal, so running this hook by hand to test it hangs
# rather than running - free in the hook path, where stdin is always a pipe.
if [ ! -t 0 ]; then INPUT=$(cat 2>/dev/null || true); else INPUT=""; fi
SESSION_ID=$(printf '%s' "$INPUT" | sed -n 's/.*"session_id"[[:space:]]*:[[:space:]]*"\([^"]*\)".*/\1/p' | tr -cd 'A-Za-z0-9_-')
[ -z "$SESSION_ID" ] && SESSION_ID=$(node -e "console.log(Date.now().toString(36)+Math.random().toString(36).slice(2,6))")
export RINNEGAN_SESSION_ID="$SESSION_ID"
# No shared session-id.txt: one file for every open window handed readers another window's id.
mkdir -p "$CACHE_DIR/journal"
SESSION_CACHE="$CACHE_DIR/sessions/$SESSION_ID"
mkdir -p "$SESSION_CACHE"

# Clean up stale session dirs (older than 24h) and old journal files (older than 30d)
find "$CACHE_DIR/sessions" -mindepth 1 -maxdepth 1 -type d -mmin +1440 -exec rm -rf {} + 2>/dev/null
find "$CACHE_DIR/journal" -name "*.jsonl" -mtime +30 -delete 2>/dev/null
# A write killed before its rename leaves its whole draft (shared/atomic-write.js names it .tmp.<pid>)
find "$CACHE_DIR" -maxdepth 1 -type f -name "*.tmp.*" -mmin +60 -delete 2>/dev/null

# Liveness heartbeat: record that CC fired SessionStart on the current CC version, and
# with which payload shape. Gated on the per-version marker so a warm session does not
# spawn node just to have it exit on its own fast path (same gate as rinnegan-prompt.sh).
# $INPUT is piped in: without it heartbeat.js records shape:null, and the payload's
# "source" field is what both compact gates below and in session-notify.sh branch on - a
# rename there would silently disable both with no recorded shape for smoke.js
# hook_liveness to compare against. A function because the compact gate exits before the end of the file.
hb() {
    local hb_ver hb_seen
    hb_ver=$(cat "$HOME/.claude/cache/skills/session-hook/cc-seen-version.txt" 2>/dev/null)
    hb_seen="$HOME/.claude/cache/hooks/heartbeats/SessionStart@$hb_ver.seen"
    [ -f "$hb_seen" ] || printf '%s' "$INPUT" | node "$HOME/.claude/hooks/heartbeat.js" SessionStart 2>/dev/null
}

# ── Compact restart gate ──────────────────────────────
# A compaction restart re-fires SessionStart minutes after the last full run, against
# data nothing has touched since: every step below would rebuild indexes that are already
# current. session-notify.sh skips its two expensive
# blocks on this same signal, and this chain was the ungated half.
# The exit MUST come before Step 0's wipe. This script clears the sentinel board and its
# steps re-sign it; skipping the work while still wiping would leave an empty board and
# render "died mid-chain" on the statusline at every compaction.
# Gated on expected.txt so only a COMPLETE board is carried forward - an absent board
# (fresh install) or one from a killed run still gets a full rebuild rather than being
# frozen in place. The session-identity setup above stays outside the gate: the prompt
# hook resolves its handoff through sessions/<id> and that dir has to exist either way.
# Skipping handoff.js here is a second gain, not a loss - re-injecting a "where we left
# off" note into a conversation that just compacted is noise.
SRC=$(printf '%s' "$INPUT" | sed -n 's/.*"source"[[:space:]]*:[[:space:]]*"\([^"]*\)".*/\1/p')
if [ "$SRC" = "compact" ] && [ -f "$SENTINEL_DIR/expected.txt" ]; then
    hb
    exit 0
fi

# Step 0: Clear sentinels for new session
rm -rf "$SENTINEL_DIR"
mkdir -p "$SENTINEL_DIR"

# Step 0.5: Generate handoff. handoff.js reads digests/ directly and picks the most
# recent sessions for this project. Digests come only from /digest.
# Skipped on a resumed or forked chat, which already holds its history: the prompt hook would print
# the rebuilt note again. The stamp still lands, so the board stays complete.
[ "$SRC" = "resume" ] || [ "$SRC" = "fork" ] || node "$RINNEGAN_DIR/handoff.js" >/dev/null 2>&1 && touch "$SENTINEL_DIR/handoff.stamp"

# Step 0.8: Sync ~/projects/ folders → projects.json (auto-add new, detect renames)
node "$RINNEGAN_DIR/sync-projects.js" >/dev/null 2>&1 && touch "$SENTINEL_DIR/sync-projects.stamp"

# Step 0.9: Tag untagged entries with their project (context tags)
node "$RINNEGAN_DIR/classify.js" --batch-auto >/dev/null 2>&1 && touch "$SENTINEL_DIR/batch-classify.stamp"

# Step 2: Lint (health check, caches result; --fix rewrites data files for the safe repairs)
node "$RINNEGAN_DIR/lint.js" --fix --quiet >/dev/null 2>&1 && touch "$SENTINEL_DIR/lint.stamp"

# Step 3: Surfaced-keys is now session-scoped (no global cleanup needed)

# Step 5: Build trigger + graph indexes for reactive recall
node "$RINNEGAN_DIR/build-index.js" >/dev/null 2>&1 && touch "$SENTINEL_DIR/build-index.stamp"

# Step 5c: Refresh the semantic embeddings index in the background: with many changed
# entries it outlasts this hook's timeout, which killed the steps after it. The stamp says
# the LAST background build did not fail; a failed one leaves it missing at the next start.
node "$RINNEGAN_DIR/build-embeddings.js" --background >/dev/null 2>&1 && touch "$SENTINEL_DIR/build-embeddings.stamp"

# Step 6: Health-check the prompt-phase recall path with synthetic input. --probe runs the
# whole matching path but writes nothing: without it the fake prompt ran inside the real
# session, hiding its matches from every real prompt that session and adding a false hit.
TEST_PROMPT='{"prompt":"rinnegan health check"}'
echo "$TEST_PROMPT" | node "$RINNEGAN_DIR/reactive.js" --probe >/dev/null 2>&1 && touch "$SENTINEL_DIR/reactive.stamp"

# ── Self-healing sentinel target ────────────────────────
# Derive the expected stamp count from THIS script's own unconditional
# touch ...stamp lines, so adding a future SessionStart step auto-updates the
# target (no manual bump in two files).
SELF="$HOME/.claude/hooks/rinnegan-session.sh"
EXPECTED=$(grep -cE 'touch "\$SENTINEL_DIR/[a-z-]+\.stamp"' "$SELF")
echo "$EXPECTED" > "$SENTINEL_DIR/expected.txt"

hb

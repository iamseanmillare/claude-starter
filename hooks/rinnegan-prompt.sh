#!/bin/bash
# rinnegan-prompt.sh — UserPromptSubmit hook
# First prompt: the handoff note. Every prompt: reactive recall + journal logging.

CACHE_DIR="$HOME/.claude/cache/rinnegan"
SENTINEL_DIR="$CACHE_DIR/sentinels"

# Resolve session-scoped cache dir from CC's real per-session session_id (carried
# on the hook payload). Capture stdin once so we can both read the id and forward
# the payload to the dispatcher. No shared-file fallback: one file for every open
# window would hand this window another window's handoff note.
if [ ! -t 0 ]; then INPUT=$(cat 2>/dev/null || true); else INPUT=""; fi
SESSION_ID=$(printf '%s' "$INPUT" | sed -n 's/.*"session_id"[[:space:]]*:[[:space:]]*"\([^"]*\)".*/\1/p' | tr -cd 'A-Za-z0-9_-')
# Only this session's own folder. Falling back to the shared cache/rinnegan/ level printed any
# note left there (a by-hand handoff.js run writes one) into a window whose folder was missing:
# no id, or a folder pruned after 24h. No folder means no note.
HANDOFF=""
if [ -n "$SESSION_ID" ] && [ -d "$CACHE_DIR/sessions/$SESSION_ID" ]; then
    HANDOFF="$CACHE_DIR/sessions/$SESSION_ID/session-handoff.txt"
fi

# Handoff injection (first prompt only) — the "where we left off" note
if [ -n "$HANDOFF" ] && [ -f "$HANDOFF" ]; then
    cat "$HANDOFF"
    rm -f "$HANDOFF"
fi

# Single dispatch: reactive recall + journal logging
# The dispatcher's stdout IS the recall block injected into this prompt, so a crash here
# silently stops reactive recall for the rest of the session. The stamp is gated on its
# real exit code and REMOVED on failure. Two reasons it has to be a removal, not just a
# skipped touch: SessionStart (rinnegan-session.sh's reactive health check) has already touched it from
# its synthetic health check, so declining to touch would leave that passing value in
# place; and this hook runs on every prompt, so the stamp tracks the latest dispatch
# rather than a one-off probe. Measured 2026-09-04: with prompt-dispatch.js moved aside,
# the previous unconditional touch still reported "Systems OK 15/15".
# Pipeline exit status is the LAST command (node), which is the one being tested.
if printf '%s' "$INPUT" | node "$HOME/.claude/rinnegan/prompt-dispatch.js" 2>/dev/null; then
    touch "$SENTINEL_DIR/reactive.stamp" 2>/dev/null
else
    rm -f "$SENTINEL_DIR/reactive.stamp"
fi

# Liveness heartbeat (gated: spawn node only once per CC version).
HB_VER=$(cat "$HOME/.claude/cache/skills/session-hook/cc-seen-version.txt" 2>/dev/null)
[ -f "$HOME/.claude/cache/hooks/heartbeats/UserPromptSubmit@$HB_VER.seen" ] || printf '%s' "$INPUT" | node "$HOME/.claude/hooks/heartbeat.js" UserPromptSubmit 2>/dev/null

exit 0

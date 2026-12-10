#!/usr/bin/env bash
# PostToolUseFailure hook: surfaces a saved fix for the error, counts the failure
# toward the spiral threshold. Writes no knowledge.

INPUT=$(cat)

# Solution recall feeds the spiral counter, which prints ONE envelope carrying both. Plain
# stdout from this event is kept in the transcript but never reaches the model, and two
# outputs side by side are not one JSON object, so the fix text has to ride in the envelope.
SOLUTION=$(printf '%s' "$INPUT" | node ~/.claude/hooks/solution-recall.js 2>/dev/null)
# The spiral counter is per session; the id rides on the payload (same parse as rinnegan-session.sh).
SID=$(printf '%s' "$INPUT" | sed -n 's/.*"session_id"[[:space:]]*:[[:space:]]*"\([^"]*\)".*/\1/p' | tr -cd 'A-Za-z0-9_-')
printf '%s' "$SOLUTION" | node ~/.claude/hooks/error-cache/spiral-check.js fail-increment "$SID" 2>/dev/null
exit 0

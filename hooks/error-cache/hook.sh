#!/usr/bin/env bash
# PreToolUse hook: checks error cache for known platform issues before Bash commands.
# Silent when no match (zero token cost). Blocks command and returns fix when match found.
# Also runs spiral detection for debugging-pattern commands.

INPUT=$(cat)

# Fast-exit: a plain `node <script>` line runs a file, so no rule pattern can apply to it.
# The first argument must not be a flag: `node -e "..."` carries its program
# inline, where rules such as `backticks-in-double-quoted-node-e` must see it.
# The line must be plain by guard.js's isPlainNode (quote-aware: no unquoted ; & | or newline,
# no $( or backtick), so a command chained after it is never exempted.
PLAIN=$(printf '%s' "$INPUT" | node -e "
try {
  const d = JSON.parse(require('fs').readFileSync(0, 'utf8'));
  const c = (d.tool_input && d.tool_input.command) || (d.toolInput && d.toolInput.command) || '';
  const { isPlainNode } = require(require('os').homedir() + '/.claude/hooks/guard.js');
  console.log(isPlainNode(c) && /^node\\s+[^-\\s]/.test(c) ? 'yes' : '');
} catch {
  console.log('');
}
")

if [ "$PLAIN" = "yes" ]; then
  exit 0
fi

# Error-cache check
RESULT=$(printf '%s' "$INPUT" | node ~/.claude/hooks/error-cache/hook-check.js)
if [ -n "$RESULT" ]; then
  echo "$RESULT" >&2
  exit 2
fi

# Spiral detection: pipe stdin JSON directly (spiral-check.js extracts command internally)
printf '%s' "$INPUT" | node ~/.claude/hooks/error-cache/spiral-check.js increment
SPIRAL_EXIT=$?
if [ "$SPIRAL_EXIT" -eq 2 ]; then
  exit 2
fi

exit 0

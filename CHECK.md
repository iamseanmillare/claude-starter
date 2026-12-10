# CHECK.md — the after-install check, steps for Claude

The user pastes a prompt from the README's "Part 4" to prove every feature works before real
work. The person is new to the command line: say what each check proves in one plain sentence
before running it. Run commands in Git Bash (on Windows, Claude Code's Bash tool already is).

**Rules for the whole check**

- Read only, apart from the three writes this file names (the probe file, a test to-do that is
  added and closed again, and the digest at the end). Fix nothing during the check: record the
  failure, keep going, and list fixes at the end.
- Judge a command by its exit code, not by words in its output. A test suite can print the word
  "fail" inside a passing test's name.
- If a command is blocked by a safety guard, that is a finding, not a reason to work around it.
- Keep a results table as you go: `| # | Feature | Result | What it proves |`, with ✅ PASS,
  ❌ FAIL or ⚠️ CHECK BY EYE.

---

## Part A — first session (prompt 1)

### A1. The session hooks fired

```bash
ls ~/.claude/cache/rinnegan/sentinels/
ls ~/.claude/cache/rinnegan/journal/ | tail -3
```

PASS when the sentinel folder holds files (the session-start hook ran) and a journal file has
today's date in its name (the per-message hook ran). An empty or missing folder means the hooks
did not load: the usual cause is a session opened before the install finished.

### A2. Safety guards

```bash
node ~/.claude/scripts/audit/smoke.js --critical --failures; echo "exit: $?"
```

PASS on exit 0. The `BLOCKED:` lines it prints are the guards stopping test commands, which is
what should happen. This is the same check that runs quietly at every session start.

### A3. Every shipped test suite

```bash
cd ~/.claude && git ls-files '*.test.js' > ~/setup-check-tests.txt
while IFS= read -r f; do node "$f" > /dev/null 2>&1 && echo "PASS $f" || echo "FAIL $f"; done < ~/setup-check-tests.txt
```

PASS when every line starts with PASS. For a FAIL, run that one file again on its own and keep
the last 20 lines of its output for the report.

### A4. Memory search runs on this computer

```bash
node -e "require(require('os').homedir() + '/.claude/rinnegan/embed.js').embedText('hello').then(v => console.log('dims', v.length))"
node ~/.claude/rinnegan/lint.js; echo "exit: $?"
node ~/.claude/rinnegan/lookup.js test; echo "exit: $?"
```

The first command downloads the small search model on its first run, so it can take a minute.
PASS when it prints `dims 384`, `lint.js` exits 0, and `lookup.js` exits 0 (finding nothing is
expected: the memory is empty).

### A5. The Haiku check

On Windows:

```bash
"$APPDATA/npm/node_modules/@anthropic-ai/claude-code/bin/claude.exe" -p --safe-mode --no-session-persistence --tools "" --model haiku "Reply with the single word OK"
```

On Mac or Linux, the same command starting with `claude` instead of the path. PASS when it
answers OK. If it fails, the memory still works but shows more off-topic notes; the fix is to
open Git Bash, type `claude`, sign in, then `/exit`.

### A6. The error cache blocks a known-bad command

Write a file `~/setup-check-probe.json` with the Write tool, holding exactly:

```json
{"tool_name":"Bash","tool_input":{"command":"python3 -c \"print(1)\""}}
```

Then run:

```bash
bash ~/.claude/hooks/error-cache/hook.sh < ~/setup-check-probe.json; echo "exit: $?"
```

PASS on `exit: 2` with a message about using node instead. That is the hook refusing the command
before it runs.

### A7. Memory stays off GitHub

```bash
cd ~/.claude
git check-ignore rinnegan/solutions.json rinnegan/patterns.json rinnegan/digests/x.json rinnegan/open-items/x.json rinnegan/done/x/a.md rinnegan/projects.json; echo "exit: $?"
git ls-files rinnegan | grep -c '\.json$'
git status --porcelain
git remote -v
```

PASS when `check-ignore` prints all six paths and exits 0, the count line is `1` (only
`rinnegan/package.json` is tracked), and `git status` lists nothing under `rinnegan/` or
`cache/`. `git remote -v` should show `origin` (their copy) and, if they gave it at install,
`upstream` (the starter, for updates).

### A8. Open items (the to-do list)

```bash
cd ~/.claude && node rinnegan/open-items.js --add setup-check-test low "Setup check test item"
node ~/.claude/rinnegan/open-items.js ~/.claude
```

PASS when the second command lists `setup-check-test`. Then ask the user to look at the Console
panel's To-Do card: does the test item show there? (⚠️ CHECK BY EYE: write down what they say.)
Then close it and confirm it is gone:

```bash
cd ~/.claude && node rinnegan/open-items.js --done setup-check-test
node ~/.claude/rinnegan/open-items.js ~/.claude
```

### A9. Console panel and status line

Ask the user: is there a Console panel beside the chat, and a status line under the message box?
(⚠️ CHECK BY EYE.) If the Console is missing, the plugin did not load: check that
`~/.claude/settings.json` has `"console@dotfiles-mods": true` under `enabledPlugins`.

### A10. Client workflow pieces

```bash
ls ~/.claude/templates/client/ ~/.claude/templates/client/context/
ls ~/.claude/agents/client-ea.md ~/.claude/agents/reply-writer.md
ls ~/projects/clients/CLAUDE.md
```

PASS when all of them exist. No practice client is created.

### A10b. Claude's built-in memory is off

```bash
node -e "const s=require(require('os').homedir()+'/.claude/settings.json');console.log('autoMemoryEnabled', s.autoMemoryEnabled, 'autoDreamEnabled', s.autoDreamEnabled)"
```

PASS when both print `false`: Claude Code's own memory is off, so only this setup's memory loads.

### A11. Skills

```bash
ls ~/.claude/skills/digest/SKILL.md ~/.claude/skills/memory-review/SKILL.md ~/.claude/skills/commit-push/SKILL.md
```

PASS when all three exist.

### A12. Finish part A

1. Ask the user to delete `~/setup-check-probe.json` and `~/setup-check-tests.txt` in File
   Explorer (the safety guard blocks deleting from the shell).
2. Show the results table, then in plain words: what works, what failed, and the fix for each
   failure (one line each).
3. Tell the user part B proves the memory carries over, then run `/digest`. Its decisions
   should include "Setup check part A finished" so part B can find it.
4. Tell the user: close this session, open a new one in the same folder, and paste prompt 2.

---

## Part B — a new session (prompt 2)

### B1. The hand-off arrived

Look at this session's first message: above the user's text there should be a
`[rinnegan] Recent Sessions` block that lists the part A session. PASS if it does. Read the
digest file it names and confirm its decisions mention the setup check.

### B2. Recall finds the session

```bash
node ~/.claude/rinnegan/lookup.js "setup check"; echo "exit: $?"
```

PASS when it prints the part A session summary.

### B3. Final report

Show one table with every row from part A (the user can paste part A's table, or read it from
the digest) plus B1 and B2. End with one line: **ready for real work**, or the list of what to fix
first. Do not run `/digest` for part B unless the user asks.

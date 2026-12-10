# Anti-Patterns Playbook

The advice text for the loops `spiral-check.js` detects. A loop is a bad pattern across many
commands, which no single command, error or prompt reveals, so it needs a counter rather than a
rule. `spiral-check.js` counts it and prints the matching entry's **Instead:** line through
`getAdvice(id)`.

**Every entry here must be read by a detector in `spiral-check.js`.** A lesson without one does
nothing here and goes elsewhere: a command recognisable by its text → an error-cache rule in
`cache.json`; a known error message → a saved fix in `solutions.json`; a judgement call → a
Rinnegan note via `/digest`.

## debugging-spiral
**Triggers:** `WARN_THRESHOLD` (warn) and `BLOCK_THRESHOLD` (block) debugging commands with no Read between them, counted from `spiral-check.js` `DEBUG_PATTERNS` less pure reads; also the advice shown at `FAIL_BLOCK` consecutive failures
**Cost:** ~25k tokens (T346-T382 regex bug: 10 scripts; T415-T468 journalData: 20 turns)
**Example:** 10+ node -e scripts trying regex fix on build-graph-data.js before reading the corrupted output
**Instead:** Read the file/output first. Diagnose root cause, then fix once.

## read-churn

## binary-reverse-engineering
**Triggers:** `strings`, `hexdump`, `xxd` or `objdump` outside quoted text (`BINARY_RE`)
**Cost:** ~27k tokens (T session: 13 iterative scripts to grep rtk.exe)
**Example:** Hunting for hook-outdated check logic in rtk.exe binary
**Instead:** Check if tool is open-source. Fetch upstream source via gh api or WebFetch.

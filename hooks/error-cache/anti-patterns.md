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
**Example:** ten `node -e` scripts trying a regex fix before reading the corrupted output
**Instead:** Read the file/output first. Diagnose root cause, then fix once.

## read-churn
**Triggers:** **3+ spans of the same file** read through the shell (`sed -n`, `head -n`, `tail -n`, an `NR`-only `awk`). A bare `cat`, `head` or `tail` is not counted, so the whole-file read this entry recommends never trips it. **Read-tool calls are not counted** — the ledger lives in a hook registered on `Bash|PowerShell`, and the Read tool is handled by `guard-files.js`, which has no ledger. The `CLAUDE.md` rule ("three spans means you needed the whole file") covers both; this detector enforces the shell half.
**Example:** one 230-line file read in 3 shell spans when one Read covers all three
**Instead:** Plan reads upfront. **On the 2nd span of one file, read the whole file** rather than taking a 3rd — the risk is not only tokens but acting on a config/pattern list you have not finished reading.
**Bypass mode is not an exemption.** The harness may say to read with `cat`, `head` or `sed -n` instead of the Read tool. That decides *which tool*, this rule decides *how many spans*: `cat` the whole file once.
**Enforced** by `spiral-check.js` (`readTargets`, `CHURN_THRESHOLD`): warns on the 3rd shell read of one file inside its window, and never blocks.

## binary-reverse-engineering
**Triggers:** `strings`, `hexdump`, `xxd` or `objdump` outside quoted text (`BINARY_RE`)
**Example:** grepping a compiled tool's binary for logic its public source shows
**Instead:** Check if tool is open-source. Fetch upstream source via gh api or a web fetch.

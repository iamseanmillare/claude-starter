# Freshness Preflight (shared Step 0)

Run this **first** — before the skill does any of its own work — in `/digest` and
`/commit-push`. It guarantees the session operates on **consistent derived state**, so
memory reads, audits, and reviews never run against a stale index or summary.

**Idempotent by design.** Re-running finds nothing stale and no-ops, so chains are safe:
`/digest --cp` runs it once at the top; the `--cp → /commit-push` call downstream
re-runs it and finds nothing to do.

## 1. Auto-fix derived data (mechanical — always safe to rebuild)

These are pure functions of the current source JSON, so rebuilding can never be wrong — only redundant
(and the scripts self-skip when fresh):

- `node ~/.claude/rinnegan/build-index.js` — fingerprinted; rebuilds the trigger/graph
  indexes only if `solutions.json` / `patterns.json` / `ontology.json` / `references.json` changed since
  the last build. This is what guarantees `/digest`'s solution dedup hits
  a **current** index instead of a stale one.
- Then `node ~/.claude/rinnegan/build-embeddings.js`, every time. `build-index.js` prints nothing
  whether it rebuilt or skipped, so its output cannot decide this step. `build-embeddings.js` is
  incremental by content hash (its header) and embeds only new or changed entries, which is how
  SessionStart runs it too (`rinnegan-session.sh` Step 5c).

`build-index.js` prints nothing on success and `build-embeddings.js` prints its entry counts on every run, so neither output says whether it worked: **read each exit code**: a non-zero exit is the result to report,
never "indexes checked". `build-index.js` exits 1 with no output when a data file it needs is
missing, which is the normal state of a fresh clone (`qa/hooks.md` Known Limitations).

There is **no summary-rebuild step**: `handoff.js` reads `digests/` directly at SessionStart, so
no derived summary sits between a digest write and the next session to go stale.

## 2. QA staleness — detect and report, never write

Run `node ~/.claude/rinnegan/qa-update.js --detect` **from the project directory** — the one holding
the `qa/` folder, not the repo root above it:

- **`STALE: <modules>`:** surface the module names in one line and author nothing. Do **not** run
  `qa-update.js --write` here. The skill's own QA step (`shared/qa-update.md`, run by `/digest`) authors the content with full session context.
- **`OK`:** silent.
- **`NO_QA_FOLDER` on a project you know has a `qa/`:** you asked from the wrong directory. The script walks
  **up** from cwd for the nearest `qa/INDEX.md`, so from a repo root it never finds a nested project's
  `qa/`, and the answer reads as "nothing to check" rather than as a failed lookup. Re-run from the project
  directory before believing it: in `/commit-push` nothing later catches it, because Step 9 sets `QA_SKIP=1`.

**Never write here, and never guess whose edit it was.** `--detect` reads the working tree, which every
concurrent session in the repo shares, so it says *that* a module is stale, not who made it stale or whether
the change is committed. Naming the module is right in every case. A write would hide the problem: a
scaffolded `qa/<module>.md` makes the module count as fresh, so `/commit-push` Step 5 prints `OK` while
Step 9's `QA_SKIP=1` has the pre-commit check off. The constraint is a Decision in `qa/skills.md`.

## Output

One line, then proceed:

```
[preflight] indexes <checked | FAILED: <script> exit N> · QA: <OK | stale: X surfaced>
```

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
- **`NO_QA_FOLDER` on a project you know has a `qa/`:** you asked from the wrong directory. `projectRoot()`
  (`qa-update.js:53 (function projectRoot() {)`) walks **up** from cwd for the nearest `qa/INDEX.md`, so a project nested below its
  repo root is never reached from above it — the run falls back to the git root, finds no `qa/` there, and
  answers `NO_QA_FOLDER`. **That reads as "nothing to check" rather than as a failed lookup**, which is the
  dangerous direction: in `/commit-push` this step's result is what licenses Step 9's `QA_SKIP=1`, so a
  blind check leaves nothing testing staleness at all. Re-run from the project directory before believing it.

**Why there is no branching here, and why the preflight must not write.** `--detect` reads
`git status --porcelain` (`qa-update.js:87 (const s = execSync('git status --porcelain -uall')`) — the working tree, which every concurrent session in the
repo shares. It reports *that* a module is stale, never *whose* edit made it stale nor whether the
change is committed. The three cases a reader wants to tell apart — this session's work, a prior
commit, and a **concurrent session's** uncommitted work — are therefore indistinguishable from the
output, and surfacing the name is the only action correct for all three. Writing was also a laundering
path: `scaffold()` (`qa-update.js:256 (function scaffold(qaDir, module) {)`) puts `qa/<module>.md` into `git status`, `classify()`
(`qa-update.js:220 (function classify(files, mods) {)`) then counts the module as fresh, so `/commit-push` Step 5 prints `OK` while
Step 9's `QA_SKIP=1` disarms the pre-commit QA check (`git-hooks/qa-checks.js`) — no layer left checking. The constraint is a Decision in `qa/skills.md`.

## Output

One line, then proceed:

```
[preflight] indexes <checked | FAILED: <script> exit N> · QA: <OK | stale: X surfaced>
```

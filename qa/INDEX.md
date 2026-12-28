# QA — `~/.claude/` (dotfiles repo)

QA specs for the dotfiles codebase. One file per module. Four required sections, which
`qa-update.js` scaffolds: **Key Files** (the file→module map it reads), **Features** (`- [ ]`
testable behaviors), **Decisions** (the constraint behind a choice), and **Known Limitations**
(what is known hard). A fifth, **Mechanisms**, is optional and holds verified formulas and
thresholds; add it to a module whose behaviour turns on numbers. No other section exists — a log of
past incidents is a digest, not a section here.

Feature lines may carry inline risk tags: `[sec]` (security boundary — secrets, untrusted input,
guard/permission/file-write logic) and `[hot]` (runs on a hot path — every Bash call / prompt /
session start). `/security-review` scrutinizes `[sec]` items; refactors must not regress `[hot]` perf.

Kept fresh by `/digest` (it authors into the affected module after a code
session) and guarded by `qa-update.js --detect` (commit-push Step 5 + `git-hooks/pre-commit` Check 8).

## Present tense only

A module file records what the code does **now**. The test for any line: **if someone changes this
code tomorrow, would this line stop them breaking something?** Keep it if yes. A story with a rule
inside it shortens to the rule; a pure story goes.

The rules that follow are the list; do not restate how many there are:

- **No tombstones.** A removed feature is simply absent — not listed, not struck through, not marked
  RETIRED. Keeping it as a `[x]` or a `~~strikethrough~~` reads as current state to anyone skimming.
- **No superseded readings.** Delete the old value rather than parking it beside the new one; a chain
  (`640, was 629, was 616…`) is how these files accumulate numbers nobody re-measures.
- **No running counts.** Write the command that regenerates one, or let a table's rows *be* the count.
  This binds hardest in `## Mechanisms`, the one section a reader is told to trust over their memory.
- **No runtimes.** A measured duration is a reading from one machine on one day, and nothing
  re-measures it. Write what makes the step slow (a process spawn, a model load, a walk over files)
  and the command that times it. A timeout or interval the code sets is named by its constant or
  cited at the line that sets it, never copied as a value: the copy goes wrong the day the constant
  changes. A Decision may keep the measurement its choice was made on until that line is next
  edited; the pre-commit check below blocks a runtime on any added line, so the edit is the moment
  to restate it as a constraint.
- **No vague claims.** A line names what *decides* the thing it describes — the clock, the counter,
  the mtime, the exit code, the sort order — never a plausible paraphrase of it. `previous`, `latest`,
  `usually`, `roughly` are the tell: each stands in for the mechanism that actually picks. The test is
  whether a reader could confirm or refute the line from the code it names, without measuring
  something the line never mentions; if settling it needs a fresh investigation, it is not a spec, it
  is a guess in spec clothing — and it is believed anyway, which is what makes it expensive.
  `skills/shared/qa-update.md` carries the worked do-not-write/write examples.
- **No dates and no events.** Never write when something changed, who changed it, or what it was
  before — not as a parenthetical date, not as "was re-scoped to", not as a recovery record. If the
  code computes `1 + 2`, the line is `1 + 2`; it is never "changed from `1 + 1` on `<date>`". The
  reason a thing is the way it is belongs here as a **constraint** ("mapping this file would make
  every edit raise `STALE: hooks`"), never as an **event** ("on `<date>` we decided not to map it").
  The constraint form is shorter and it tells the next reader what breaks. A pre-commit check
  (`git-hooks/pre-commit`) rejects a staged `qa/` line containing a date or a runtime, so this rule and **No runtimes** are enforced
  rather than remembered; it scans added lines only, so it also forces any line you touch to be
  cleaned as you pass through it.

**History is not lost by any of this.** `rinnegan/digests/` and git own the past; these files own the
present. The failure this prevents is not stale prose but **false claims**, and a spec that a
refactor cannot trust is worse than no spec, because it is consulted.

## Modules

- [rinnegan](rinnegan/INDEX.md) — knowledge brain, split into pieces: recall, search, sessions, data, qa-tooling
- [hooks](hooks.md) — guard hooks, statusline, session hooks
- [error-cache](error-cache.md) — saved-fix recall on a failed command, debugging-spiral detection, PreToolUse command rules
- [scripts](scripts.md) — install/update utility scripts
- [skills](skills.md) — slash-command skills
- [config](config/INDEX.md) — harness configuration, split into pieces: console, plugins, agents, instructions, settings

## How the map works

`qa-update.js` reads each module's **Key Files** section as the file→module manifest — no hardcoded
paths. A changed file outside `qa/`, code or not, with no matching module is reported `unmapped` for classification.

**A spec too big to read whole becomes a folder.** `qa/<module>/INDEX.md` lists its pieces the way
this file lists modules, and each `qa/<module>/<piece>.md` is a spec of its own, named by its path
(`rinnegan/recall`) and carrying all the sections above. A piece that outgrows one file splits the
same way, one level down. Name the folder without `.md`. An `INDEX.md` routes and holds no rules:
`qa-update.js` skips it, so a rule written there never goes stale. List the folder here as
`[name](name/INDEX.md)`. Split when `qa-update.js --audit` prints `OVERSIZED:`, along the code's own
boundaries. The threshold is the Read cap `settings.json` sets (`CLAUDE_CODE_FILE_READ_MAX_OUTPUT_TOKENS`),
so a spec under it stays one file even past the tool's default cap.

A Key Files bullet may open with **`(generated)`** to mark machine-written state — a file some
script rewrites on its own, carrying no authored behaviour to record. Its globs still map (so
`--audit` checks the file exists and never calls it an orphan), but a change to it cannot raise
`STALE`; it is reported on a `skipped generated:` line instead, so the skip is never silent. The
marker is anchored at the bullet, so prose using the word is not a marker. A bullet opening with **`(no spec)`** carves a hand-written doc
out of a catch-all when no spec should own it (a file map another check verifies): it raises no
`STALE`, is not `unmapped`, and is reported on a `no spec:` line. Use `(generated)` only for files a
script owns end to end: a *hand* edit to one stops raising staleness too. Live example:
`rinnegan/projects.json`, rewritten by `sync-projects.js` on SessionStart.

Most top-level docs **do** map. `CLAUDE.md` and `README.md` are Key Files
of [config/instructions](config/instructions.md) and `settings.json` of [config/settings](config/settings.md), so editing any of them raises `STALE` for that piece. Genuinely unmapped, and
therefore never raising staleness: `INDEX.md`, `docs/system-map/index.html`, and every
`skills/**/SKILL.md` that the Key Files of [skills](skills.md) does not list. `INDEX.md` is covered
by the map checks instead (module 1g plus the commit-time warning in `git-hooks/qa-checks.js`).
The standing risk is a file that is both unmapped by QA and uncovered by every map check, measured
once: `WORKFLOWS.md` was exactly that, and its two runtime diagrams drifted for months before anyone
looked (see [skills](skills.md) Decisions). The system-map page is unmapped **by standing decision**: it is a hand-maintained narrative of
the whole system rather than a spec of one module, and mapping it would make every edit to the
page raise `STALE: hooks`. The owner has ruled that trade out. Do not propose mapping it again,
and do not cite the `WORKFLOWS.md` risk above to reopen it: here that risk is known and accepted.
Skill prompts are unmapped **by decision, not by
oversight**: they are self-describing and a bad edit surfaces in the skill's own output, so
[skills](skills.md) tracks skill *code* only (its Key Files bullet carries the reasoning).

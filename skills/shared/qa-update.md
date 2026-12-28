# Shared step: Update QA docs

Referenced by `/digest`. Run this **after** writing the digest JSON, for
code-change sessions. It keeps each project's `qa/<module>.md` in sync with the code that changed
this session. The authoring runs on the host skill's model (opus).

## 1. Find affected modules (deterministic — let the script decide)

Run the spine; it maps the session's changed files to qa modules and scaffolds any missing
sections:

```
node ~/.claude/rinnegan/qa-update.js --write <files_touched...>
```

Pass the session's `files_touched` (the same list captured for the digest). With no file args it
falls back to the working-tree git changes. Read the output:

- `affected: <modules>` — the `qa/<module>.md` files to update. **`(none)` → no module to author yet, but still do step 3 for any `unmapped:` file; if step 3 adds one to a module, run this command again and carry on with what it lists. Otherwise stop.** A
  module that is a piece of a split spec is named by its path (`rinnegan/recall` is
  `qa/rinnegan/recall.md`).
- `oversized: <specs>` — a spec past the Read tool's cap, so a read of it is cut off. Run
  each `to-do:` command printed under it, from the project folder. `added` → tell the user the spec
  is due to become a folder (`~/.claude/qa/INDEX.md`, "How the map works") and is on the to-do list.
  Refused as already in the list → say nothing. Refused for another reason → tell the user the spec
  is too big and why it was not listed. Do not split it unasked.
- `unmapped: <files>` — changed files outside `qa/`, code or not, in no module's Key Files (see step 3).
- `NO_QA_FOLDER` — project has no `qa/` and **the script has already confirmed it is a codebase
  the user has not opted out of**. Do not silently skip: surface the scaffold offer now, as its own
  line ("No qa/ folder — want me to scaffold `qa/INDEX.md` + one module file per area?"), and build
  it only on user approval (same 4-section format `/commit-push` describes). This is the
  digest-time catch — new projects get the offer here even if no commit ever runs;
  `/commit-push` re-surfaces it at commit time as backstop.
  - **If the user declines, record it** — set `"qa": "declined"` on that project's entry in
    `rinnegan/projects.json` — so the offer never returns. Without it the same question repeats
    every session and becomes noise the user learns to skip past.
- `QA_NA: <reason>` — the offer was **suppressed on purpose**; say nothing and move on. Two
  reasons, both decided by the script rather than by judgement (`qa-update.js`, the branch above
  `NO_QA_FOLDER`): `no code files` (a docs or notes directory, nothing to spec) and
  `declined in projects.json` (already asked, already answered). The reason is always printed
  rather than the check going silent, so a suppressed offer never looks like a passing one.
  `--audit` is exempt and still reports `NO_QA_FOLDER`, since it is asked a direct structural
  question rather than whether to prompt.

There is **no hardcoded "skip config/rinnegan" rule** — the manifest decides per project. If a
changed file maps to a module, it counts; if it doesn't, it's unmapped. Non-code sessions naturally
produce an empty `affected` list.

## 2. Author into each affected module (judgment — needs the model)

**Present tense only. No dates, no events.** This is the rule that breaks most often, because you
arrive here holding a session's worth of history and the natural way to write it down is as a story.
Do not. You are writing the spec of the system as it stands after this session, for a reader who was
not here and does not care when anything changed.

- Never write a date in any form — not `(2026-09-19)`, not `09-09-26`, not "this session", not "as
  of today". The digest you just wrote **is** the dated record; repeating it here creates a second
  copy that nobody re-measures.
- Never write what something *used to* do. Overwrite the old line, do not park the new value beside
  it. `640, was 629` is the failure shape.
- Never write a measured runtime (`~2.2s`, `931ms`, `16.3s vs 1.3s`). It is a reading from one
  machine on one day that nothing re-measures. Write what makes the step slow and the command that
  times it, and name a timeout or interval by its constant (`SEMANTIC_TIMEOUT_MS`), never its value:

  | do not write | write |
  |---|---|
  | "The call measures ~2.2s against the 2500ms cap." | "Each call loads the model in a new process, capped at `SEMANTIC_TIMEOUT_MS`; time it with `time node rinnegan/semantic.js "<q>" --json --no-refresh`." |
- A **Decision** is a constraint, not an event. Write what breaks if someone changes it, not when it
  was chosen:

  | do not write | write |
  |---|---|
  | "On 2026-09-19 we decided not to map the system-map page." | "The system-map page maps to no module: mapping it would make every page edit raise `STALE: hooks`." |
  | "The churn threshold was raised to 3 this session." | "The churn threshold is 3. Below that, normal iteration reads as a spiral." |

- There is no section for past incidents. If what you have is "this went wrong once and here is how
  we recovered", that is digest content and it stays in the digest.

A pre-commit check rejects any added line of a `qa/` spec, at any depth, containing a date or a runtime, so a violation here surfaces
as a blocked commit later in the same session rather than as silent drift.

**Specific enough to be checked, or it does not go in.** Dateless and present-tense is necessary and
not sufficient — a line can satisfy both and still be worthless, because confirming it means going
away and re-deriving it. Before you keep a line, ask **what decides this**: a clock, a counter, an
mtime, an exit code, a matcher, a sort order. Name that, not the plausible paraphrase of it.
Relational and hedging words are the tell — `previous`, `next`, `latest`, `usually`, `roughly`,
`recent`, `typically` — because each one stands in for the mechanism that actually picks:

| do not write | write |
|---|---|
| "the value a session reads is the previous session's answer" | "a session reads the last fetch that completed; a fetch is only spawned once the file is already >6h old" |
| "the cache refreshes regularly" | "the cache refreshes on the first session start that finds it older than 6h" |
| "the newest snapshot wins" | "snapshots sort on `vcmp`, so the highest version wins, not the newest mtime" |

The test to apply to the line you just wrote: **could a reader confirm or refute it from the code it
names, without measuring something the line never mentions?** If settling it takes a fresh
investigation, the line has failed at the only job this file has — an unverifiable spec still gets
consulted and believed.

For each `affected` module, open `qa/<module>.md` and update the sections from what the code does
**now** — not from what happened:

- **Key Files** — add any new file you created in this module (path + one-line purpose). A new
  piece of a split spec is also listed in its folder's `INDEX.md`, or module 1l reports it unlisted.
- **Features** — add a `- [ ]` line per new behavior with how to test it; update the wording of
  existing features whose behavior changed this session. Prefix the line with `[sec]` if it is a
  security boundary (secrets / untrusted input / guard / permission / file-write safety) and/or
  `[hot]` if it runs on a hot path (every Bash call / prompt / session start). These tags let
  `/security-review` and refactors target the risky / perf-critical surface — tag only what truly
  qualifies (most lines get neither).
- **Decisions** — choices the user made that outlive this session (not your suggestions), each
  written as the constraint it imposes. If a decision was reversed this session, edit the line to the
  decision that now stands; do not append the reversal.
- **Known Limitations** — what is known hard, stated as a present fact ("X cannot handle Y"), never
  as the story of finding it out.
- **Mechanisms** (only where the module has one) — verified formulas and thresholds, as they compute
  now. Replace a superseded number; never chain it.

Only touch modules in the `affected` list. Do not invent entries for code you did not change.

## 3. Classify unmapped files

For each `unmapped:` file, decide which module it belongs to and add it to that module's **Key
Files** section (path + one-line purpose). This is what makes the map self-heal — next session the
file maps automatically. Leave unmapped the pure top-level docs (README, INDEX) and whatever the project's `qa/INDEX.md` leaves unmapped on purpose (in `~/.claude`: the system-map page and any `SKILL.md` not already listed).

## 4. Have the change reviewed

Only when step 1 printed a non-empty `affected` list. Spawn one `qa-reviewer` agent in the
foreground (skill-called reviews have standing approval). Its brief names only the project root and
the change: the uncommitted diff, plus `<first commit this session>^..HEAD` if the session already
committed. When the tree holds another session's uncommitted edits, also name the files to leave out. Never pass your summary of the change or what you expect it to find; an unanchored read is
the point of the step.

For each finding, open its `file:line` yourself before acting on it:

- **Confirmed spec drift or a broken spec rule** (`qa/INDEX.md`): fix the `qa/` line now.
- **Confirmed code defect** in this session's own change: fix it if the fix is small and the user
  already asked for that code; otherwise add it to the open-items list (`open-items.js --add`, with
  a `check`).
- **Not confirmed**: drop it. Nothing records it.

Tell the user in one line what the review found and what was fixed or filed. If the Agent tool is
unavailable, say the review did not run; never review inline in its place.

## Notes

- Keep entries concise; this file is read during `/code-review` to flag regressions, so noise costs.
- `qa-update.js --detect` (used by `/commit-push` and the commit hook) reads these same Key Files —
  an accurate Key Files section is what makes staleness detection correct.

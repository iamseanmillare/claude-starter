# Shared step: Done list

Read by the main session for any build over 50 lines (`CLAUDE.md`, Code changes). It writes down
what "done" means before the code exists, and has something that did not build the work check it.

## 1. Find where the lines will end up

From the project folder, run `node ~/.claude/rinnegan/qa-update.js --detect`. It searches up from
the folder it runs in, so run it from the project, never from a parent (`qa/skills.md` Decisions):

| Output | Case | Do |
|---|---|---|
| `OK` or `STALE: …` | The project has `qa/` | Find the module whose `## Key Files` names the files the build touches (route through `qa/INDEX.md`). Read it before drafting. A build that adds new files names the module it will add them to |
| `NO_QA_FOLDER`, or `QA_NA: no code files` | No `qa/` yet. A new build reports no code files because the code does not exist yet | In the plan, offer to create `qa/INDEX.md` plus one module for this build, in the four-section format `/commit-push` describes. On yes, create them before building, with Key Files filled and Features empty. On no, set `"qa": "declined"` on the project's `rinnegan/projects.json` entry, as `skills/shared/qa-update.md` step 1 does |
| `QA_NA: declined in projects.json` | No `qa/`, by the user's choice | The done list is the only record. Skip the offer |

## 2. Draft the lines into the plan

Each line is a `- [ ]` Feature line written to `skills/shared/qa-update.md` step 2: present tense,
names what decides the behaviour, and ends with `(test: …)`: something a checker can run or see
(a command and its exit code or output, or a Playwright step and the state it asserts). A line no
one can test without your explanation is not ready. Cover the behaviour the user asked for, not the
internals. The user approves the plan and the lines together; that approval is the 50-line
confirmation, not a second gate.

## 3. Save the list and its open item

Get the list tag: `node ~/.claude/rinnegan/open-items.js <absolute project folder>` prints it as
`project`. Write the approved lines to `~/.claude/rinnegan/done/<list tag>/<slug>.md`:

```
# <task title>

project: <list tag>
module: <qa/<module>.md, a new one, or "none (declined)">
reach: <how a checker reaches the work: a URL with the command that serves it, or "files and commands only">

- [ ] <line> (test: …)
```

Then add the open item that carries it across sessions, from the project folder:
`node ~/.claude/rinnegan/open-items.js --add done-<slug> medium "<task title> passes its done list" 'test ! -e ~/.claude/rinnegan/done/<list tag>/<slug>.md'`.
Its check passes once the file is deleted (step 5), so the item closes itself.

## 4. Check, repair, re-check

When the build is ready, start what `reach` needs (a dev server in the background), then spawn
`done-checker` with only: the list file's path, the `reach` details, and a fresh scratch folder,
all as absolute paths (a subagent's Glob does not expand `~`).
Never pass your summary of the build or what you expect to pass: the checker reads the code and
the running app itself.

- **PASS** on every line: go to step 5.
- **FAIL** lines: fix each from its steps to reproduce, expected and actual. Re-run `done-checker`
  on the failed lines only, named in the brief. A line it could not check is a FAIL.
- **Two failed rounds** on the same line: stop, summarize what failed and what was tried, ask the
  user (`CLAUDE.md`, 2 failed attempts). Changing a line to make it pass needs the user's yes.

Stop what you started for `reach`.

## 5. Record and delete

- Module exists: write the passed lines into its `## Features` following
  `skills/shared/qa-update.md` step 2, adding the build's new files to `## Key Files`. Tag `[sec]`
  or `[hot]` where they qualify.
- `none (declined)`: nothing to write; the digest records the work.

Then delete the list file. The open item's check now passes and Console drops it.

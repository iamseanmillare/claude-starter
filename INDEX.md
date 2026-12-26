# Index

Quick-reference for finding files, paths, and entry points. Read this instead of scanning the filesystem.

## Directory Map

```
~/.claude/                              GIT REPO (remote: dotfiles)
├── CLAUDE.md                           Claude Code project instructions (always-on; carries triggers, not detail)
├── settings.json                       hooks + permissions config
├── .gitignore                          gitignore for this repo
├── INDEX.md                            THIS FILE — file map + paths
├── docs/
│   └── system-map/                     Dotfiles System Map: index.html. Gitignored, local only. Open index.html in a browser and edit it in place
├── hooks/                              all hook scripts
│   ├── session-notify.sh               SessionStart: syntax sweep, guard self-coverage, critical preflight smoke, uncommitted-work scan, security alerts
│   ├── rinnegan-session.sh             SessionStart: lint + build-index + embeddings + health check
│   ├── rinnegan-prompt.sh              UserPromptSubmit: handoff note (first prompt) + reactive recall + journal
│   ├── statusline-router.sh            statusLine runtime router
│   ├── guard.js                         PreToolUse: bash safety (registered directly in settings.json)
│   ├── guard.test.js                    guard.js test suite
│   ├── guard-files.js                   PreToolUse: file write safety (registered directly in settings.json)
│   ├── guard-files.test.js              guard-files.js test suite
│   ├── guard-web.js                     PreToolUse: web fetch safety (registered directly in settings.json)
│   ├── guard-web.test.js                guard-web.js test suite
│   ├── session-chain.test.js            sentinel contract: every stamp must be gated on its step (reads hook source, not runtime)
│   ├── spec-reminder.js                 PreToolUse: before an edit, name the qa spec that covers the file, once per spec per session (never blocks; uses qa-update.js's matcher)
│   ├── spec-reminder.test.js            spec-reminder.js test suite (throwaway HOME)
│   ├── guard-self-coverage.js           SessionStart: bidirectional SELF_MOD check (unprotected hooks + stale entries)
│   ├── security-check.js                SessionStart: SECURITY alerts from a cached daily check (Node releases, OSV for every installed package incl. indirect, Python, global npm and CLIs, Ubuntu update health, CISA exploited list); refresh runs detached
│   ├── solution-recall.js               called by post-failure.sh: recall matching solutions from solutions.json, Haiku keeps only fixes for this failure
│   ├── solution-recall.test.js          solution-recall.js test suite (Haiku check stubbed)
│   ├── heartbeat.js                     per-event liveness heartbeat (records {version,event,payload shape}, keeps one .seen per event); called by the SessionStart/UserPromptSubmit hooks and guard.js (PreToolUse), read by smoke.js hook_liveness
│   ├── statusline.js                    statusLine implementation (Node)
│   └── error-cache/                    error-cache hook scripts
│       ├── CLAUDE.md                   operation filters + connections
│       ├── hook.sh
│       ├── hook-check.js
│       ├── post-failure.sh           PostToolUseFailure (Bash + PowerShell): saved-fix recall + spiral fail counter, sent as one envelope; writes no knowledge
│       ├── spiral-check.js           debugging spiral detection (counter + thresholds)
│       └── anti-patterns.md          advice text for the loops spiral-check.js detects (one entry per getAdvice id)
├── scripts/                            utility scripts
│   ├── safe-install.sh                 pre/post install validator
│   ├── update-check.js                 starter installs: UPDATE: line when the upstream starter is ahead (local refs; detached daily fetch into cache/update-check/); read by session-notify.sh and Console; + its .test.js
│   ├── thumb/                          image shrinker for Console's Files tab: thumb.js (sharp, pinned in package.json; `npm install` here after a fresh clone)
│   └── audit/                          audit + wiring tools (no skill front-end; called by hooks and by hand)
│       ├── audit-collect.js            directory-map + call-graph + citation collector (spawned by git-hooks/qa-checks.js on ~/.claude commits)
│       ├── call-graph.js               derived invocation map — `--who-calls <file>`, `--baseline`
│       ├── citation-check.js           module 1r: every `<file>:<line>` in the docs must resolve (missing file, past EOF, blank line)
│       ├── mksb.js                     builds an audit sandbox HOME from tracked files (`fresh` | `full`); deletes only a folder it built
│       ├── ref-alignment.js            INDEX hook-chain vs settings.json cross-check
│       ├── rinnegan-health.js          rinnegan data-health counts (`solutions` and `quality` sub-commands)
│       ├── security-test.js            guard block/allow path suite
│       ├── smoke.js                    functional smoke suite (`--critical` at every SessionStart; full suite by hand)
│       ├── model-alias.js              model alias equivalence + effective default model, for smoke.js
│   ├── reply-writer.md                 read-only drafter of replies and nudges for one ~/projects/clients/ folder, in the client's style from profile.md; never sends
│   ├── client-ea.md                    read-only executive assistant for one ~/projects/clients/ folder: checks a to-do (task mode) or a new filing (filed mode, plus housekeeping) against decisions.md, logs and status.md; a records review (review mode) traces every to-do's history and proposes cleanups
│   ├── instructions-auditor.md         read-only editor: audits skill and agent instruction files against the repo, other instructions and past transcripts; proposes patches
│   ├── qa-reviewer.md                  read-only reviewer: checks a diff against the qa/ spec that owns it (Features, Mechanisms, Decisions, Limitations, [sec]/[hot]) and runs shell/regex changes on real data
│   ├── done-checker.md                 independent checker for a build's done list (skills/shared/done-list.md): Playwright or commands per line, PASS or FAIL with evidence; writes only to its scratch folder
│   └── memory-verifier.md              read-only checker for /memory-review: one verdict per rinnegan entry with evidence (verify mode), or a fresh re-judgement of proposed changes (check mode)
├── mods/                               local plugin catalog "dotfiles-mods" (settings.json extraKnownMarketplaces, path ~/.claude/mods); plugins are read from here, so an edit + /reload-plugins applies it
│   ├── .claude-plugin/marketplace.json catalog: lists each mod and its folder
│   ├── taste-skill/                    skills (Leonxlnx/taste-skill v2.6.0 compact release, MIT, release and sums in its README): /taste-skill:design-taste-frontend builds new sites and dashboards from a style catalog and checks them in headless Chrome; /taste-skill:taste-copywriting writes interface copy
│   └── console/                        mod: "Console" panel, opened at session start, three tabs. Runs: this session's subagents, background commands, skills and connector calls, from the transcript. Main: the project's open items (read-only, from rinnegan/open-items/, in Critical/High/Medium/Low/Pending cards, plus live Health problems, plus this client's context/status.md lines in a client folder), every other project's open items and every other client's status.md lines, its pending git work (Staged/Changed/Untracked, unpushed) plus dirty repos in ~/.claude + ~/projects/*, and Health (Server, System, Hooks, Preflight, Security from session-alerts.json); Files: the home folder one folder at a time, with a read-only preview; /console reopens it
├── rinnegan/                           knowledge brain — full file map: rinnegan/INDEX.md
├── skills/                             skill source (no cache here); model + effort pins live in each SKILL.md frontmatter
│   ├── commit-push/                    SKILL.md (/commit-push — QA check, commit, push)
│   ├── digest/                         SKILL.md (/digest — session summary from live context; starts /memory-review when due)
│   ├── memory-review/                  SKILL.md (/memory-review — weekly review: verifier agents judge, a checker re-judges, the user approves one sheet, rinnegan/review.js applies)
│   ├── shared/qa-update.md             shared QA-authoring spec (read inline by /digest)
│   ├── shared/freshness-preflight.md   shared Step-0 preflight (read by digest, commit-push)
│   ├── shared/done-list.md             done list for a build over 50 lines (CLAUDE.md, Code changes): lines drafted into the plan, saved in rinnegan/done/, checked by done-checker, written into qa/ on PASS
│   ├── synced/                      Claude Code's vendored copy of the bundled skills, keyed to the account — gitignored, not authored here. Every hand-written skill is a sibling of it, never inside it
│   └── .trash/                      bundled-skill copies Claude Code parks when it updates them — gitignored, rebuilt by Claude Code
├── qa/                                 per-module QA specs (Key Files / Features / Decisions / Limitations)
│   ├── INDEX.md                        module list + how qa-update.js maps changed files
│   ├── <module>.md                     one per module — the list lives in qa/INDEX.md (verified against disk by scripts/audit/audit-collect.js)
│   └── <module>/                       a module too big for one file: its INDEX.md lists the pieces, each <piece>.md a spec
│   ├── bashrc                          → ~/.bashrc
│   ├── bash_profile                    → ~/.bash_profile
│   ├── gitconfig                       → ~/.gitconfig
│   ├── tmux.conf                       → ~/.tmux.conf (mouse scrolling)
│   ├── settings.json                   → VS Code User/settings.json
│   ├── keybindings.json                → VS Code User/keybindings.json
│   ├── extensions.txt                  extension install list
├── git-hooks/                          git hook scripts, global via core.hooksPath: pre-commit (its Check 8 runs qa-checks.js: stale qa/ spec block, QA_SKIP=1; ~/.claude INDEX/call-graph/citation warning, INDEX_SKIP=1), prepare-commit-msg
└── README.md                           repo documentation
```

CC-runtime dirs (not tracked, managed by Claude Code):
`backups/ bridge-spawn/ cache/ cc-plugin-buddy/ daemon/ debug/ dev-mods/ downloads/ feedback/ file-history/ ide/ image-cache/ jobs/ logs/ paste-cache/ plans/ plugins/ projects/ remote/ rm-guard/ session-env/ sessions/ shell-snapshots/ state/ tasks/ telemetry/ todos/ uploads/ usage-data/` + `daemon.*` `daemon*.log` `*.synced-at` `mcp-refresh-*.lock*` + `*.json` runtime caches.

## Hook Chain

```
SessionStart       → session-notify.sh ‖ rinnegan-session.sh   (parallel — two registered entries, started together)
UserPromptSubmit   → rinnegan-prompt.sh (handoff note + reactive recall + journal)
PreToolUse (Bash)  → guard.js → error-cache/hook.sh   (Bash + PowerShell)
PreToolUse (R/W/E) → guard-files.js
PreToolUse (W/E/NB) → spec-reminder.js   (reminder only, never blocks)
PreToolUse (Web)   → guard-web.js
PostToolUseFailure → error-cache/post-failure.sh (Bash + PowerShell)
statusLine         → statusline-router.sh → statusline.js
```

`→` = same `settings.json` hook group, so they run in order. `‖` = separate group objects on
one event, so no order is implied. `scripts/audit/ref-alignment.js` Check 3 derives the expected
separator from `settings.json` and flags a mismatch; rows it cannot adjudicate are named in that
script's `SEPARATOR_EXEMPT` with the reason. The `statusLine` arrow is an invocation, not a chain.

## Project Mapping

## Cache Convention

All transient data → `~/.claude/cache/<category>/<name>/`. Categories: `skills/`, `hooks/`, `agents/` (future), `plugins/` (future).
Scripts resolve via: `path.join(os.homedir(), '.claude', 'cache', ...)`

`cache/hooks/patches/` holds patch scripts for guarded files that the user runs; each takes its target as a required argument and is deleted by `/digest` when the open item tracking it closes (`qa/config/settings.md`, guarded-file Decision).

### Session-Hook Cache Contract

`cache/skills/session-hook/` is written by `session-notify.sh` and read by `statusline.js`, `heartbeat.js`, `rinnegan-prompt.sh`, `rinnegan-session.sh`, `runtime-meta.js`, `smoke.js` and the Console mod (`mods/console/hooks/register.tsx`, reads `session-alerts.json`) (regenerate: `git grep -l session-hook -- hooks rinnegan scripts mods`). The folder keeps its name because its callers hard-code the path; no skill owns it.

| File | Owner | Schema / Purpose |
|------|-------|------------------|
| `cc-seen-version.txt` | hook | Last known Claude Code version (plain text) |
| `session-alerts.json` | hook | Current alerts for statusline |
| `last-seen-hash.txt` | hook | Dedup hash (suppress repeats <6h) |
| `last-run.txt` | hook | Liveness stamp (unix epoch), written first and unconditionally so it records the run whichever branch exits early. `statusline.js` flags it when cold — the only check on `session-notify.sh` that lives outside `session-notify.sh` |
| `hook-sweep.stamp` | hook | Empty file; the mtime is the payload. Marks the last **clean** syntax sweep so only files modified since are re-checked, and is deliberately not written while any hook is broken |
| `preflight-alerts.txt` | hook | The `HEALTH:` lines the last full run's smoke preflight raised, one per line, empty after a clean preflight. A `source:compact` run skips the preflight and reads this file back, so its alerts stay on screen |

The table is the full roster. A file in that directory that is not a row here is an orphan
from a removed check, and deleting it is the fix. A row whose file has no writer and no reader
is the same defect pointing the other way, and goes the same way.

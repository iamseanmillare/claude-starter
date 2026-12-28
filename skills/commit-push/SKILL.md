---
name: commit-push
model: sonnet
effort: low
description: "Commit, push, and optionally comment on the commit."
user_invocable: true
---

# Commit-Push Skill

Commit, push, and optionally comment on the commit.

Arguments are passed as: $ARGUMENTS

## Workflow

For each target project:

0. **Freshness preflight:** run the shared preflight
   (**`~/.claude/skills/shared/freshness-preflight.md`**) so derived state is consistent before staging.
   Idempotent — if an upstream `/digest --cp` chain already ran it, this no-ops.
1. `git -C <project_path> status` and `git -C <project_path> diff` to see changes.
2. Check for unpushed commits: `git -C <project_path> log @{u}..HEAD --oneline 2>/dev/null`.
3. If nothing to commit AND nothing to push, skip silently.
4. If uncommitted changes exist, show the user what will be committed.
5. **QA audit — always runs, even when the preflight or `/digest` already ran `--detect`** (the tree may have changed since). Run `node ~/.claude/rinnegan/qa-update.js --detect` **from `<project_path>`**, the directory being committed, not the repo root. No `--staged` flag: nothing is staged yet, so it would read an empty index and always answer `OK`.
   - **Read the printed outcome, not the exit code.** `STALE` exits 1 by design. This step is advisory: the commit goes ahead either way (see Rules).
   - **`NO_QA_FOLDER` on a project you know has a `qa/` means you ran it from the wrong place.** The script searches upward from the current directory, so from a repo root it never finds a nested project's `qa/`. Re-run from `<project_path>`. Nothing later catches this, because Step 9's `QA_SKIP=1` turns off the pre-commit QA check.

   | Outcome | Do |
   |---|---|
   | `OK` | Say nothing |
   | `QA_NA: <reason>` | Say nothing: the script suppressed the offer on purpose |
   | `NO_QA_FOLDER` | Offer, in one line, to scaffold `qa/INDEX.md` plus one file per module (4 sections: Key Files, Features as `- [ ]`, Decisions, Known Limitations) and to add the code-review cross-reference rule to `CLAUDE.md`: `[qa] no qa/ folder — want me to scaffold module specs after this commit?` Create neither during the commit flow. If the user declines, set `"qa": "declined"` on that project in `rinnegan/projects.json` so it is never asked again |
   | `STALE: <modules>` | Name the modules and recommend `/digest --cp`, never bare `/digest`, which refreshes the specs but commits nothing: `[qa] STALE: hooks — run /digest --cp instead, so code and spec land together; committing now splits them across two commits.` |
   | `oversized: <specs>`, printed under `OK` or `STALE` | Run each `to-do:` command printed under it, from `<project_path>`. `added` → say so: `[qa] qa/portal.md is too big to read whole; splitting it is on the to-do list`. Refused as already in the list → say nothing. Refused for another reason → say the spec is too big and why it was not listed. Never split a spec here |

   - **The `NO_QA_FOLDER` and `STALE` lines always reach the user**, each as a standalone line before committing.
   - **`STALE` inside `/digest --cp` is a finding.** The spec refresh ran on the digest's `files_touched` and this check reads the whole working tree, so the two lists disagree: a changed file was missing from `files_touched`, the tree changed after the digest, or another session left uncommitted work. Re-running reuses the same list. Name the module, then find the file, or look for it on the digest's own `unmapped:` line.
6. **Account check** (always runs, plain git only: the GitHub CLI `gh` is not part of this setup): run it **before step 1**. If `git -C <project_path> rev-parse --git-dir` fails (the folder is not saved with git, like a new client folder) or `git -C <project_path> remote get-url origin` fails (saved locally, not on GitHub), nothing is changed yet: tell the user in one plain sentence that this folder is not saved on GitHub, and ask whether they want to save it there. On **no**: stop here and say their memory is already saved by `/digest`; this skill does nothing else. On **yes**: ask them to create an empty **private** repo on github.com (no README) and paste its address; then `git -C <project_path> init` (only when it was not a git folder), `git -C <project_path> remote add origin <address>`, and carry on from step 1. When the first push has no upstream, step 11 sets it. Commits use git's own `user.name` and `user.email`; when either is unset, stop and ask the user for them and set them with `git config --global`, never invent them. Pushing signs in through Git Credential Manager, which opens a browser the first time.
7. Stage all modified/untracked files (but warn about .env or credential files — never stage those).
   - **Foreign changes → scope the commit.** If `git status --porcelain` lists files this flow did not change (another open session shares the working tree), stage only your own paths and commit them in Step 9 with `--only <paths>`. `--only` takes each named file whole from the working tree, so when a file also holds another session's hunks, use a private index instead, prefixing each command with `GIT_INDEX_FILE=<scratch>/idx` (not exported): `git read-tree HEAD`, add your own files, put in each shared file as HEAD plus only your hunks (`git hash-object -w`, `git update-index --cacheinfo`, same file mode), run Step 8 on it, and commit without `--only`, stopping if HEAD moved since `read-tree`. Then `git reset -q HEAD -- <committed paths>` on the real index. A bare `git commit` commits the whole shared index, including anything another session stages in between (`solutions.json` `git_add_paths_then_bare_commit_is_not_a_scoped_commit`). Then check `git show --stat HEAD` against the files you meant to commit.
8. **Credential scan:** Grep staged files for secret patterns (`API_KEY=`, `SECRET=`, `TOKEN=`, `PASSWORD=`, `aws_access_key_id`, `private_key`). Exclude `.example`, `.sample`, `.template`, `.lock`, `.md` files. If any match, **abort** — unstage the offending files, list them, and stop. Do not commit.
   - **Put the patterns in a file and pass `grep -f <file>`** against a saved `git diff --cached` of added lines. A `(A|B|C)` alternation typed inline can trip the error-cache `pipe-then-and-echo` rule, which reads every `|` on the command line as a pipe, so the scan is blocked before it runs. Read grep's exit code: 1 means no match.
9. **Draft the commit message, then commit.** Use two `-m` flags (title + body), or `-F <file>` when the body is long/multi-section. No AI mentions, no Co-Authored-By.
   - **Title:** lowercase, concise summary of the headline change.
   - **Account for every changed file.** First run `git -C <path> diff --cached --stat` and treat that list as a checklist: every file (or tight group of related files) must be represented by at least one bullet. Nothing is silently dropped — including refactors, renames, and "incidental" edits.
   - **Group by area** when the diff spans multiple subsystems: a short plain-text header per area (e.g. `Rinnegan — semantic search`, `Hooks`, `Docs / config`) followed by `- ` bullets. For a small single-area commit, a flat bullet list is fine.
   - **Never collapse substance into "docs update" / "misc".** If a file gained a whole new section, a refactor, or roughly >50 lines, give it its own bullet that names *what* changed — not just the filename. (A new spec section, an extracted shared module, a genericized config file each earn their own line.)
   - **Name the mechanism, not just the file.** Prefer `build-index.js: de-duplicated — now imports helpers from shared/extract-text.js` over `update build-index.js`. For bug-fix bullets, fold in the root cause.
   - **Counts where they convey scale:** line deltas or test counts (e.g. `+6 smoke tests -> 34 total`, `qa/hooks.md +173`).
   - Wrap body lines at ~72 chars so they read cleanly in narrow GitHub/CLI views.
   - **Self-check before committing:** does every file in the `--stat` list map to a bullet, and is nothing material hidden under a generic catch-all? If not, expand it before proceeding.
   - **Commit:** `QA_SKIP=1 git commit -F <msg>` (`--only <paths>` when Step 7 used it, never with a private index; see Rules).
10. **Pre-push validation:** find and run the project's tests. Check these in order and run the **first** that matches:
   - `scripts` in `package.json` (test / lint / typecheck), or a `Makefile` with `lint`/`test` targets.
   - **Bare test files with no runner:** if none of the above matched, list them with **`git ls-files --cached --others --exclude-standard '*.test.js' '*.test.mjs'`** and run each with `node <file>`.
     - Use that command, never a list of directory globs (a suite one folder deeper is skipped unseen) and never `ls` (here it appends `*` to executable files, so each run dies with `MODULE_NOT_FOUND`).
     - **Judge each suite by its exit code**, not by searching for `FAIL`: a passing test can have "fail" in its name. `MODULE_NOT_FOUND` for the test file itself means the runner never found it, not that the suite is broken.
     - `~/.claude` has no `package.json` and always lands here. Its guard suites (`hooks/guard*.test.js`) are the only safety net under `bypassPermissions`, so never skip this step for it.
   - If it fails, **abort the push** — the commit stays local so nothing is lost. Report what failed.
   - **If nothing matched, say so** (`[pre-push] no tests found`): a skipped check must never look like a passing one.
11. Push. If no upstream is set, use `git push -u origin <branch>` to set it. If there were only unpushed commits (no new changes to commit), go straight to the listing below; it covers them too.
   - **List what the push will send, immediately before pushing:** `git log @{u}..HEAD --format='%h %ad %s' --date=format:%H:%M:%S`. A push sends every local commit, so a commit another session made between your commit and your push goes out with yours. Any commit this flow did not create → stop and tell the user before pushing. After pushing, the range the push prints must end at your own commit (`solutions.json` `push_publishes_concurrent_session_commit`).
12. **If `--comment <text>` is provided:** this needs the GitHub CLI (`gh`), which this setup does not install. If `gh --version` fails, skip the comment and tell the user it was skipped and why; otherwise post it with `gh api repos/{owner}/{repo}/commits/{sha}/comments -f body="<text>"`.

## Argument parsing

- **No arguments:** commit + push the current project only
- **`--project all`:** scan `~/projects/*/` **plus `~/.claude`** for git repos with uncommitted changes OR unpushed commits, commit + push each. A glob of `~/projects/*/` alone leaves `~/.claude` out. Skip `~/projects/claude-starter`: it is public, and only a preview and the user's yes (Step 11) may publish it.
- **`--project <name>, <name>`:** commit + push only the listed projects (matched to `~/projects/<name>/`)
- **`--comment <text>`:** post a GitHub commit comment after pushing (applies to each project that was pushed)
- Flags can be combined: `/commit-push --project ninmu --comment "weekly update"`

## Rules

- **Issue every step of this flow through the Bash tool, never the PowerShell tool.** Step 9's `QA_SKIP=1 git commit …` only works in a POSIX shell
- Never modify `CLAUDE.md`, `settings.json`, or any config files during the commit flow (exceptions: Step 6's repo-local identity stamp, and Step 5's `"qa": "declined"` flag in `rinnegan/projects.json` after the user declines) — only commit what already exists
- On 403 or other sign-in errors, do not retry: tell the user to push once more and sign in to GitHub in the browser window Git Credential Manager opens (if no window appears, open Windows Credential Manager and remove the `git:https://github.com` entry, then push again)
- Never force-push. If push fails due to remote divergence, stop and tell the user — do not use `--force` or `--force-with-lease` automatically
- The QA audit (`qa-update.js --detect`) is advisory only — never create the `qa/` folder, run `/digest`, or edit `CLAUDE.md` during the commit flow; surface the recommendation and let the user trigger it separately
- Run the commit with a `QA_SKIP=1` prefix (e.g. `QA_SKIP=1 git commit ...`) — **Step 5 already ran the QA staleness check**, so the pre-commit QA check (`git-hooks/qa-checks.js`, run by `git-hooks/pre-commit`) must not re-block. It reads `QA_SKIP` from the environment, so the same text inside the commit message does nothing. Only in the commit-push flow, and only safe while Step 5 reads the working tree: never add `--staged` there.

# rinnegan/sessions

> Sessions: digests, how tag-digest.js files them, and the session-start handoff list.

## Key Files

- `rinnegan/runtime-meta.js` — session runtime fields for digests. `reasoning_effort` resolves overrides → `settings.json` `modelSettings[<model>].effortLevel` (where `/effort` saves) → top-level `effortLevel`; the model comes from the statusline's `current-model.json` cache
- `rinnegan/handoff.js` — the session-start Recent Sessions index and Open items block
- `rinnegan/client-status.js` — the one reader of a client's `context/status.md`, for the session-start client block and Console's client to-dos (`--items`)
- `rinnegan/open-items.js` — the one reader of each project's open-items list, and its two between-digest writes, `--add` and `--done`
- `rinnegan/open-items.test.js` — the `--add` and `--done` contract, run on a copy of the script in a temp tree
- (generated) `rinnegan/open-items/` — each project's open-items list. Its items are data `/digest` rewrites at every reconcile, so a change to them is not a spec change; the `(generated)` marker keeps them out of staleness while `--audit` still checks the folder
- (generated) `rinnegan/done/` — each build's approved done list while it is open, written and deleted by the main session following `skills/shared/done-list.md` (specced in `qa/skills.md`). Lists are data, so a change to one is not a spec change
- `rinnegan/tag-digest.js`, `rinnegan/tag-digest.test.js` — files each digest as a session reference

## Features

- [ ] Digests are written by **one** writer, `/digest` (`source: "skill"`); older files also carry `source: "replay"` from the retired `/replay --digest`. Every auto digest (`source: "auto"`, or no `source` field) sits in `digests/archive/`, and every reader lists `digests/` non-recursively, so none of them sees one. The session references built from those files are `status: "archived"` with `source` re-pointed into `archive/` (test: `grep -c 'digest\.js' hooks/rinnegan-session.sh` → 0 invocations; no file directly in `digests/` has `source` `auto` or none)
- [ ] `tag-digest.js` writes the session reference and nothing else: no link fields on it, and `ontology.json` and `patterns.json` are left byte-identical (test: `node rinnegan/tag-digest.test.js` → all PASS)
- [ ] `tag-digest.js` sets a session reference's `source` to the digest file it was handed (`sourceFor()`), never to a path rebuilt from the digest's `date`: a session that runs past midnight keeps its first day's file name on a `/digest` re-run while `date` moves on, so the rebuilt path named a file that did not exist and the reference never got its later decisions (test: `tag-digest.test.js` "the source names the digest file it was tagged from…"; every live session reference's `source` exists on disk)
- [ ] `tag-digest.js` treats `source: "replay"` as a manual digest alongside `"skill"` (both are model-authored from live context), so older `/replay --digest` files take the manual gate; the reference records `found_via: "/replay --digest"`
- [ ] `handoff.js:pickSessions()` keeps **one digest per `session_id`**, and the newest file wins: files are read newest first, ordered by the filename's date and then by write time (`mtimeMs`), because the rest of the name is a random session id that cannot order two sessions on one day, and the first one seen for a session is kept. Files are grouped by session id *before* the `SESSION_COUNT` cutoff, so a session with two digest files on different days cannot appear twice and evict an older session
- [ ] `handoff.js:pickSessions()` reads `digests/` **top level only** (a non-recursive `readdirSync`), which is what keeps `digests/archive/` out of every seat (test: every file `pickSessions()` returns across all project tags sits directly under `digests/`)
- [ ] `handoff.js:pickSessions()` gives seats to **primary-project sessions first**: a digest that names the tag only in `secondary_projects` fills a seat only when fewer than `SESSION_COUNT` digests have it as `project`, so a session whose one incidental edit touched this project cannot evict real work here. The result stays newest first (test: `pickSessions()` over every project tag — each shows a secondary seat only where the whole corpus has fewer than three primaries)
- [ ] `handoff.js:renderSessions()` renders an **index, not the digests**: a header, one instruction line, then per session its date label, its headline (capped at `HEADLINE_MAX`) and the absolute path of its digest file (`d._file`). The model reads the digest files with the Read tool, which the hook-output cap does not govern, so every field arrives whole. The index is bounded by `SESSION_COUNT × (HEADLINE_MAX + path)` (test: render every project tag → every listed path exists and the largest index is far under the hook cap)
- [ ] `handoff.js:renderOpenItems()` appends an `Open items (<tag>, n)` block after Recent Sessions, one line per item, most urgent first by `PRIORITY_ORDER` (a missing priority reads as medium), with its priority and state (`working in a session` for a marked item), its `id`, its text capped at `ITEM_MAX`, its `waiting` and its `check`; the header names the `--working <id>` command, so the model sees how to mark an item where the items are listed; a project with open items but no digest still gets the block, and one with neither writes no note (test: `node -e "var h=require('./rinnegan/handoff.js');console.log(h.renderOpenItems('dotfiles',require('./rinnegan/open-items').load('dotfiles')))"`)
- [ ] `handoff.js` has **exactly one** path from `digests/` to the injected text, and `pickSessions()` / `renderSessions()` are exported (side effects behind `require.main === module`) so the selection is testable without running the SessionStart script
- [ ] `open-items.js --add <id> <priority> "<goal>" ["<check>"] [--waiting "<what>"]` adds one `todo` item (with `waiting` when given), dated today, to the list `listOf()` names for the folder (a company's when the project names one) through `shared/atomic-write.js`, and prints `added <list>:<id>`. It refuses, exit 1 and `nothing written`, a folder with no project, an id that is not kebab-case or already in the list, a priority outside `PRIORITIES`, an empty goal, and a list file it cannot parse (test: `node rinnegan/open-items.test.js`)
- [ ] `open-items.js --done <id>` deletes that item from the list `listOf()` names for the folder through `shared/atomic-write.js` and prints `done <list>:<id>`; an item with a `check` is deleted only when the check, run with `bash -c` from the cwd and capped by `CHECK_TIMEOUT_MS`, exits 0 (user's call: close an item as soon as it is finished, before `/digest`). It refuses, exit 1 and `nothing written`, a folder with no project, an id not in the list, a list file that is missing, cannot parse or has no items array, and a failing or timed-out check. Console ticks the deleted item for the rest of the session through `console.finished` (test: `node rinnegan/open-items.test.js`)

## Mechanisms

The exact math behind each scoring/threshold decision. Every entry cites the `file:line` it was
read from. **Read the relevant mechanism before explaining, tuning, or reasoning about why an entry
did or did not surface** — the numbers here are non-obvious and several are counter-intuitive.
If code and this section disagree, the code wins and this section is the bug.

### Budgets
| What | Value | Source |
|------|-------|--------|
| Session handoff index | headline capped per session | `handoff.js:102 (var HEADLINE_MAX = 300;)` |
| Whole first-prompt note | hook cap minus recall `BUDGET` minus headroom | `handoff.js:noteBudget()` |
| Hook output | 10,000 chars per string, no setting raises it | Claude Code, documented in code.claude.com/docs/en/hooks.md |

**The hook-output cap binds the index, never the digests.** Claude Code caps each hook's plain stdout
at 10,000 characters and, past it, replaces the whole output with a file path and a short preview. The
note shares `rinnegan-prompt.sh`'s stdout with the recall block, whose own cap is `BUDGET`, so `fitNote()` trims the note to what the cap leaves after recall. The digests reach the model as Read tool results, which the hook cap does not govern.

## Decisions

Each decision states the constraint behind the choice. The measurements it was made on live in the
digest of the session that made it (`lookup.js "<topic>"` finds the session reference) and in `bench/runs/`.

- **Session-start injection was removed outright, not tuned** (user's call). `CLAUDE.md` is already loaded whole every session, so injection was a second always-on channel whose contents were picked by a scoring formula rather than by the user
- **Corrections reach memory only through `/digest`.** A per-prompt correction detector fired mostly on the ordinary phrases "instead of" and "rather than", and its entries filled recall slots without ever recurring. `/digest` sees the whole session rather than one prompt
- **No script adjusts memory entries from a digest (user's call).** A word-overlap matcher between digest topics and entries reinforced generic concepts and penalised unrelated patterns that shared a word. Do not rebuild it on topics, files or word overlap: entries change through `/digest` or by hand, and `_hits` comes only from recall, `lookup.js` and `solution-recall.js` showing an entry
- **Digest quality gating keys off authorship, not the `source` string's exact value.** `"replay"` and `"skill"` both take the manual threshold
- **There is no automatic digest writer (user's call).** Sessions without `/digest` are deliberate side sessions the user does not want in memory, so a safety-net writer recovered exactly what was being discarded on purpose. Its existing output stays in `digests/archive/`, which no reader lists. **A session started from another one is not a side session (user's call):** it is part of its parent's work, so the parent's `/digest` "Linked Sessions" step records it (`qa/skills.md`); one `/digest` in the home session covers the sessions it started
- **A verification guard that greps for a symbol fires on its own replacement comment.** Anchor on the invocation (`/^\s*node .*\/digest\.js/m`), not the bare name, because the bare form fails exactly when the change is well documented
- **A picker and its renderer belong in one file.** Two readers of the same data (a pre-built summary and a fallback scan) made a missing summary silently produce a worse handoff, and nothing tested the difference. Fix the reader rather than pruning `digests/`. A date bound on the filename would make the scan cheaper and becomes the lever once the archive outgrows the window
- **The handoff is delivered as an index plus a Read, not as rendered text (user's call).** Three digests routinely exceed the 10,000-char hook cap, so rendering forces a lossy trim; pointing at the files keeps every field for one Read each. An MCP server was rejected as a server to run for what the Read tool already does. The instruction to read lives twice: in the index's own second line and in `CLAUDE.md`'s Rinnegan section
- **`SESSION_COUNT` stays at 3.** Five put the median index near the delivery ceiling, and the two extra sessions render last, so they are exactly what a truncation removes
- **The archived auto digests stay on disk (user's call).** `rinnegan/digests/` is gitignored, so a delete has no undo, and archived session references still cite them as their `source`
- **`handoff.js` has no test suite, and that is accepted (user's call).** A behaviour suite calls `pickSessions()` once per project and each call reopens every candidate digest, which also rules it out of the SessionStart preflight
- **`--add` and `--done` are the only writes besides `/digest` (user's call).** They note or close an item the user asks for between digests without the full digest. Rewording stays `/digest`'s. Closing an item is the judgement the old per-session batch got wrong, so `--done` runs only on the user's word and refuses while the item's `check` fails; an item with no check is closed on the user's word alone, as `/digest` would close it after reading the code. An added item is verified at the next digest like any other. A second writer brings the lost-edit risk two digests already share (`qa/skills.md` Known Limitations); the add is one read and one atomic write, so the window is small and the list is in git

## Known Limitations

- **The open-items list is reconciled only at a `/digest`.** A session that ends without one leaves the list as it was, apart from items the user asked to note with `open-items.js --add` or close with `--done`: work it finished still shows as open, and other work it left adds nothing (its uncommitted files still show under Console's Git changes). Each item is verified at the next digest, not at session start. Console runs each item's `check` after every turn and ticks the items whose check passes as done, in this project's To-Do and in every other session's Other projects box, so a finished item with a check reads as finished at once everywhere; the file still holds it until `/digest` deletes it, and the handoff note still lists it. An item with no `check` stays open until a digest or a `--done`, which is why `/digest` gives every new item a `check` unless its work leaves nothing on disk to test
- **The full handoff depends on the model reading the files.** The index guarantees only the headlines; decisions and rejected proposals arrive when the model Reads the listed digests, which the index line and `CLAUDE.md` instruct but nothing enforces

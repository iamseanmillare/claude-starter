# Rinnegan Index

File map for `~/.claude/rinnegan/`. If you need X, go to Y.

## Files

```
rinnegan/
├── CLAUDE.md                   full spec — quality gate, entry fields, tracking fields, session lifecycle, playbook
├── INDEX.md                    THIS FILE
├── README.md                   user-facing overview
│
├── ontology.json               concepts, user profile, cross-domain aliases
├── patterns.json               solution patterns, feedback, gotchas
├── references.json             external system pointers, examples
├── solutions.json              error→fix knowledge base (captured by /digest)
├── projects.json               cwd patterns → project tags (read via shared/detect-project.js; also by classify.js, lint.js)
│
├── lookup.js                   search engine — keyword, then semantic; single, batch, tag filter; 10 in full, the rest named
├── lookup.test.js              search per data file, flags, bad invocations exit 1, retired entries, read-only (no _hits), result limit (sandbox USERPROFILE)
├── semantic.js                 meaning-based search — embeds query + cosine ranking (--score-keys scores named entries for the gate); client of semantic-server.js, answers in-process when none runs
├── semantic-server.js          background search service — keeps model, index and data loaded; Unix socket cache/rinnegan/semantic.sock; started by semantic.js, exits after IDLE_MS unused
├── semantic-server.test.js     service answers byte-identical to in-process, self-starts, replaces a dead socket, runs once, skips a redirected HOME, idles out
├── embed.js                    local sentence embeddings (Transformers.js, Xenova/multi-qa-MiniLM-L6)
├── build-embeddings.js         builds the embeddings index (cache/rinnegan/embeddings.json); incremental, --force, --background (session start)
├── build-embeddings.test.js    --background contract: marker, running build left alone, failed build reported (throwaway HOME)
├── reactive.js                 per-prompt recall — trigger match + semantic fallback + Haiku check (closeness gate when it fails) + project scoping (follows no links)
├── build-index.js              builds trigger-index.json + graph-index.json
├── classify.js                 adds project (context) tags an entry's text names
├── classify.test.js            untagged live entries get tags; retired and session entries do not; no link field is written (sandbox USERPROFILE)
├── lint.js                     health audit for damage only (stray top-level keys, field shape, project tags)
├── lint.test.js                stray top-level key suite: reported as error, moved under --fix only when safe (sandbox USERPROFILE)
├── stats.js                    count/depth/priority overview
├── prompt-journal.js           per-turn logger — raw prompt + structured metadata to JSONL
├── journal-analytics.js        journal stats, search, session list, prompting insights
├── qa-update.js                refresh qa/ module specs from digests; --detect guards stale commits
│
├── tag-digest.js               tags digests as rinnegan references (selective, quality-gated)
├── tag-digest.test.js          writes the session reference only: no link fields, other files untouched (sandbox USERPROFILE)
├── handoff.js                  reads digests/ → picks last 3 for this project → "where we left off" sticky note, plus the project's open items and, in a client folder, client-status.js's block
├── client-status.js          reads a client's context/status.md (~/projects/clients/<client>/) → its tasks, overdue and due-soon items, stale waits; handoff.js appends it in a client folder; --items gives Console every client's lines with priorities
├── client-status.test.js     --check suite: planted faults in a throwaway HOME
├── open-items.js               the one reader of open-items/<project>.json (handoff.js and the Console mod use it); --add and --done, its two between-digest writes
├── open-items.test.js          the --add contract, on a copy of the script in a temp tree
├── merge.js                    merge two entries into one (union fields, delete source)
├── review.js                   memory review data side: status, collect batches, validate verdicts, approval sheet, apply (the review's only writer)
├── review.test.js              review.js contract: scope, refused verdicts, checker blind to reasons, sheet rows, backup, field lock, changed-entry skip (throwaway HOME)
├── reactive.test.js            suite: recall, labels, no links, retired entries skipped, per-session dedup, _hits/_last_hit writes, fail-soft (sandbox USERPROFILE)
├── build-index.test.js         suite: output verification, atomic publish, fingerprint invalidation (sandbox USERPROFILE)
├── qa-update.test.js           suite: the (generated) Key Files marker — skipped-not-unmapped, per-pattern not per-module, audit still checks it (temp qa/ dir)
├── sync-projects.js            syncs ~/projects/ folders → projects.json
├── sync-projects.test.js       projects.json stays whole when an in-place write is cut short (sandbox USERPROFILE)
├── prompt-dispatch.js          unified UserPromptSubmit handler (reactive recall + journal)
├── runtime-meta.js             runtime metadata (model, effort, CLI version) for prompt-journal.js, tag-digest.js and the digest skills
│
├── bench/                      recall benchmark — does a change make ANSWERS better, or only
│   │                           different? Saved fixes become questions whose answer is known,
│   │                           every version answers them in isolated headless runs, a separate
│   │                           model grades blind.
│   ├── README.md               how to run one, and the ways this harness produced a wrong answer
│   ├── seal.js                 hook for levels.js's sealed cases: refuses real folders, logs each tool call
│   ├── landlock.py             runs a sealed case's shell command so the kernel lets it touch only the test folder
│   ├── cases/<name>/<case>/    case.json + files/: saved test cases of a skill or agent, made-up data only (tracked)
│   ├── reply-writer-cases.js   its made-up client folder, cases, known answers and the samples that test the judges
│   ├── gate.js                 closeness-gate comparison; newer shape, adds 60 real past prompts
│   ├── check.js                the Haiku check, scored against gate.js's graded notes
│   ├── fixes.js                fix suggestions on failed commands: today vs local model vs Haiku
│   ├── instructions-auditor.js the instructions-auditor agent on skill/agent files: clean, two-planted-error and repeat arms, blind grading, cost beside a session's
│   ├── qa-reviewer.js          the qa-reviewer agent on past code+spec commits: real, planted-error and repeat arms, blind grading, cost beside a session's
│   ├── lifecycle.js            recall exams picked by LIFE_SET (proof, decisions, dated, slots), Haiku on: one build against another on the same questions
│   ├── cleanup.js              memory review exam: live data vs the same data with the review's applied changes undone (REVIEW_BACKUP picks the review)
│   ├── retag.js                stricter second pass over the drafted tool labels (the ones written to the live data)
│   ├── chunk.js                long entries embedded whole vs windowed; questions written from the truncated tails
│   ├── models.js               embedding-model bake-off, ranking only, no API calls
│   ├── rescore.js              re-marks a models.js bake-off against a multi-label answer key
│   └── runs/                   questions, answers, grades, blocks (gitignored — derived from the
│                               gitignored memory files; costly to regenerate, resume-safe, keep it)
│
├── shared/                     shared modules used across scripts
│   ├── detect-project.js       cwd → project tag + aliases (single source of truth)
│   ├── stemmer.js              lightweight word stemmer for trigger/keyword matching
│   ├── stop-words.js           stop-word set for tokenizing
│   ├── atomic-write.js         atomic JSON writes (temp + rename, retries a busy rename)
│   ├── atomic-write.test.js    tests for the rename retry + draft cleanup
│   ├── file-lock.js            lockfile helpers (lockedAppend)
│   ├── fingerprint.js          index fingerprint for rebuild detection
│   ├── detect-tech.js          detect project tech stack
│   └── extract-text.js         entry → searchable text (single source for the embeddings)
│
├── digests/                    session memory — one JSON per session, written ONLY by /digest
│                               (gitignored, local). There is no automatic writer.
│   └── archive/                old auto-digest output; no script reads it
├── open-items/                 one living open-items list per project tag (tracked); /digest reconciles it in place, open-items.js --add adds one and --done closes one
├── done/                       <list tag>/<slug>.md: a build's approved done list until every line passes (tracked; skills/shared/done-list.md writes and deletes it, its open item closes on deletion)
├── node_modules/               semantic-search deps (@huggingface/transformers + onnxruntime)
├── package.json                npm manifest (semantic-search dependency)
├── .npmrc                      npm setting: skip onnxruntime-node's Linux CUDA download (crashes under the tar override)
├── package-lock.json           dependency lock
└── project-files-folder-standard.md   project structure reference
```

## If you need...

| Need | Go to |
|------|-------|
| How entries are structured | `CLAUDE.md` → "Entry Fields" |
| When to save knowledge | `CLAUDE.md` → "When to Save" + "Quality Gate" |
| How session start and recall work | `CLAUDE.md` → "Playbook" |
| Why it is built this way | `qa/rinnegan/INDEX.md` → the piece → "Decisions" |
| Search for an entry | `lookup.js "<query>"` (keyword, then semantic) |
| Semantic / meaning search only | `semantic.js "<query>"` |
| Rebuild the embeddings index | `build-embeddings.js --force` |
| Check system health | `lint.js` |
| Run a manual lookup | `lookup.js --brief "<query>"` |
| Tag a new entry with its project | `classify.js <key> <file>` |
| Refresh a qa/ module spec | `qa-update.js` |
| Journal stats today | `journal-analytics.js` |
| Journal stats this week | `journal-analytics.js --week` |
| Search journal | `journal-analytics.js --search <term>` |
| List sessions | `journal-analytics.js --sessions` |
| Prompting insights | `journal-analytics.js --prompting` |
| Merge two entries | `merge.js <source> <target>` |
| Memory review state | `review.js status` (the `/memory-review` skill runs the rest) |
| Preview a merge | `merge.js <source> <target> --dry-run` |

## Cache (transient, gitignored)

```
~/.claude/cache/rinnegan/
├── trigger-index.json          keyword → [entry keys] (built by build-index.js)
├── graph-index.json            entry key → {file, name, type, context} (built by build-index.js)
├── embeddings.json             sentence-embedding vectors per entry (built by build-embeddings.js)
├── embeddings-build.pid        pid of the running background index build; left behind only by a failed one
├── models/                     cached embedding model (Transformers.js / onnxruntime)
├── lint.json                   cached health check result
├── detected-tech.json          detected project tech stack
├── project-folders.json        scanned ~/projects/ folders (sync-projects.js)
├── index-fingerprint.txt       fingerprint to detect when indexes need a rebuild
├── semantic.sock               local socket of semantic-server.js (present while it runs)
├── sentinels/                  session health stamps (one per rinnegan-session.sh step; reactive.stamp is also re-touched or removed on every prompt)
├── sessions/                   per-session state (surfaced-keys.txt; session-handoff.txt, written by handoff.js and deleted by rinnegan-prompt.sh once injected; reactive.stamp, touched or removed by prompt-dispatch.js on every prompt and read by the Console mod's Health check)
├── journal/                    per-session JSONL turn logs (<date>_<sessionId>.jsonl)
├── review/                     a memory review under way: scope.json, batches/, verdicts/, check-batches/, checks/, sheet.md, pending.json (removed by review.js apply)
├── memory-review-due.txt       next due date (journal-analytics.js --review-done)
└── memory-review-last.txt      date of the last applied review (review.js apply); collect's 'changed since'
```

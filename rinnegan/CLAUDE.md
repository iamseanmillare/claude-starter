# Rinnegan — Operational Rules

Knowledge brain for all sessions. Grepped on-demand, not pre-loaded. For file routing see `INDEX.md`. For design rationale and verified thresholds see `qa/rinnegan/INDEX.md`, which routes to the piece that owns the code (Decisions, Mechanisms).

## Data Files

| File | Contents |
|------|----------|
| `ontology.json` | Concepts, user profile, cross-domain aliases |
| `patterns.json` | Solution patterns, behavioral feedback, platform gotchas |
| `references.json` | Real-world examples, external system pointers |
| `solutions.json` | Error → fix knowledge base. Captured by `/digest`'s `bugs_fixed` (a failed command keeps its `error_signature`), recalled by the PostToolUseFailure hook and by trigger match |
| `projects.json` | Maps working directories to project tags for session injection |

**Counts are not stored anywhere — enumerate the container.** `node ~/.claude/rinnegan/stats.js`
prints them. There is no `_meta.count`. `_meta.updated` is read by `stats.js`.

**Nesting rule:** Entries live inside the nested container object — `ontology.concepts.{key}`, `patterns.patterns.{key}`, `references.references.{key}`, `solutions.solutions.{key}`. Never add entries at the top level of the JSON file. Scripts only read the nested level. `lint.js` reports any other top-level key as an error, and its `--fix` (run at every SessionStart) moves an entry-shaped object into the container unless the key already exists there.

## When to Save

| What you learn | File | Type |
|---|---|---|
| User's role, expertise, preferences | ontology.json | concept (type: "profile") |
| Behavioral correction ("don't X, do Y") | patterns.json | pattern (type: "feedback") |
| External system pointer (URL, tool, dashboard) | references.json | reference |
| New concept, tool, or term | ontology.json | concept |
| Reusable solution or gotcha | patterns.json | pattern |
| A specific error and the fix that resolved it | solutions.json | solution (`error_signature` + `trigger`) |
| Real-world example or incident | references.json | reference |
| Alias for existing concept | ontology.json | add to concept's `aliases` |

## Quality Gate

All must pass before adding:
- Seen 3+ times (or user-requested)
- Unique to this workflow (not universal knowledge)
- Stable (not changing weekly — applies to new entries, not updates to existing ones)
- Non-obvious (would surprise a newcomer)

## Depth Levels

| Level | Meaning |
|-------|---------|
| awareness | Know it exists |
| understanding | Can explain it |
| fluency | Can apply it without reference |
| mastery | Can teach it and handle edge cases |

## No Links

Entries do not point at each other. Recall reaches an entry by its own trigger words or by meaning, and nothing reads a `related_*` or `used_by_*` field, so do not add one.

## Staleness Classification

| Classify | When | Action |
|----------|------|--------|
| **[remove]** | The thing it references is gone AND the knowledge has no future value. | Delete from JSON. |
| **[stale]** | The thing it references changed/gone BUT the underlying insight is still reusable. | Keep entry, update content to reflect current state. |

## Entry Fields

### Tracking Fields (auto-managed)

| Field | Type | Set by | Purpose |
|-------|------|--------|---------|
| `_hits` | integer | reactive.js, solution-recall.js | Incremented each time recall shows the entry: a reactive surface, or (solutions only) a PostToolUseFailure recall. `lookup.js` is read-only. |
| `_last_hit` | date string | reactive.js, solution-recall.js | Date recall last showed the entry. |
| `context` | string array | manual | Project tags for injection filtering. Must match projects.json. |
| `status` | string | the writing skill, by hand, lint.js | `active` (live), `resolved` (skipped), `archived` (ignored), `promoted` (in CLAUDE.md). Nothing retires an entry on a timer: resolved/archived is set by hand or in the weekly memory review. `promoted` is set by hand only, with a `promoted_to` naming the file the rule went to; no script sets or clears it. |
| `proof` | string | `/digest` (solutions) | How the fix was shown to work: a red-green test, Playwright, or seen working live. Filled means the failure hook, recall and `lookup.js` label the fix `[proven]`; empty means nobody checked it. Never filled by a script or guessed. |
| `check` | string | manual | Shell command whose exit 0 means the root cause is fixed. Nothing runs it automatically; it tells the memory review how to test whether the entry is still needed. |
| `_resolved_date` | date string | by hand | Date the status changed to `resolved`. |
| `tools` | string array | `/digest`, by hand | Tools, platforms, libraries or shells the note involves, lowercase (`airtable`, `claude-code`, `node`). A project's **community** is the tools at least 2 of its own live notes list here. |
| `teaches` | string array | same | Subset of `tools` the note is mainly about: how that tool behaves, a bug or limit in it, the right way to use it, useful in a different project. A note teaching a tool in the current project's community skips the cross-project penalty. Usually empty; never on a session summary. |

There is no confidence score and no decay. Measured on sandbox copies of the brain, restoring
everything decay had put away left useless notes on real prompts within noise and let "what did we
decide" questions reach the session summary 19 of 20 times instead of 0 (`qa/rinnegan/data.md` Decisions).
Notes leave only by a human call.

### Optional Pattern Fields

| Field | Type | Purpose |
|-------|------|---------|
| `snippet` | string | Reusable code fragment, printed by `lookup.js`. |

### Project Context

Entries have a `context` array (e.g. `["dotfiles", "automation"]`). Managed in `projects.json`, which maps cwd patterns to project tags. Two readers. `reactive.js` `evalEntry()` treats a tag mismatch as a **penalty, not an exclusion**
(`×1.5` on match, `×0.6` otherwise), so a cross-project entry still surfaces if it clears
`CROSS_PROJECT_MIN`, and `general` / `all` act as **wildcards** matching any project. An entry
from another project whose `teaches` names a tool in this project's community is scored `×1.0`
(like an untagged entry) instead of `×0.6`, and Haiku judges it in the same call.
`hooks/solution-recall.js` adds a ranking bonus on an exact tag match only, with no wildcards.

When adding new entries, set `context` from where the knowledge applies, using project names from
`projects.json`. `general` reaches every project.

## Error-Cache Bridge

When a rinnegan pattern has a concrete command-level trigger (regex-matchable), also add it to error-cache (`~/.claude/cache/hooks/error-cache/cache.json`) for automated PreToolUse prevention.

## Playbook

- **Session start:** Automatic via SessionStart hook (handoff → sync-projects → batch-classify → lint → build-index → build-embeddings → reactive → heartbeat)
  - That is the **shell** chain `rinnegan-session.sh` runs. Scripts also call each other directly, which this list does not show, so for the full picture use the derived map rather than this line: `node ~/.claude/scripts/audit/call-graph.js --who-calls <file>`
  - `handoff.js` reads `digests/` directly rather than a pre-built summary. Digests are written **only** by `/digest`
- **Mid-session recall:** `lookup.js "<keyword>"` — use before debugging, new topics, architectural decisions
- **Correction capture:** Corrections reach memory through `/digest` only. There is no automatic prompt-scanning capture.
- **After saving entry:** `classify.js <key> <file>` — adds the project tags the entry's text names
- **Maintenance:** `classify.js --audit` lists entries with no project tag
- **End of session:** save new entries inline during the session. Nothing judges staleness automatically; the weekly memory review does

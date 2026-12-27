---
name: memory-review
model: opus
effort: low
description: "Weekly memory review: read-only agents check rinnegan entries against current files, a second agent re-checks every proposed change, the user approves one sheet, and review.js applies it. Started by /digest when due, or by hand ('run the memory review')."
user_invocable: true
---

# Memory Review

Arguments are passed as: $ARGUMENTS

Keeps memory true. Agents judge, the user decides, `rinnegan/review.js` is the only writer. **Nothing leaves memory without the user's approval** (`rinnegan/CLAUDE.md`: notes leave only by a human call). Never edit the four data files (`rinnegan/patterns.json`, `ontology.json`, `references.json`, `solutions.json`) yourself during a review.

`--full` reviews every live entry. Without it, `review.js collect` takes the entries added or changed since the last review plus the most shown (and, on a month's first review, every tool lesson), and does a full review when no review is on record.

## Step 0: Where it stands

Run `node ~/.claude/rinnegan/review.js status`, then go to the step its first word names:

| Status | Step |
|---|---|
| `due` or `not-due <date>` | 1 (`not-due` only when the user asked by hand; tell them it was not due) |
| `incomplete <files>` | 2 or 3, running only the batches whose files are named; `incomplete flagged` → the end of 2 (run `flagged`); `incomplete sheet` → 4 |
| `pending <sheet> <rows>` | 5 |

## Step 1: Collect

`node ~/.claude/rinnegan/review.js collect` (add `--full` when asked). It prints the scope and writes `~/.claude/cache/rinnegan/review/batches/NN.json`. Tell the user the scope line in one sentence. If it prints `Nothing to review`, stop there: it has already set the next due date.

Also run `node ~/.claude/rinnegan/journal-analytics.js --shown` and read its `Picked by:` line. If `gate` or `words` picked a large share of prompts, the Haiku recall check is failing: tell the user before anything is archived, because recall that shows the wrong notes makes good entries look useless.

## Step 2: Verify (parallel, read-only)

Spawn one `memory-verifier` agent per batch file, in one message so they run together, no more at once than `CLAUDE_CODE_MAX_CONCURRENT_SUBAGENTS` allows; start each remaining batch as one returns, including any refused for the limit. Brief each with exactly: `Verify mode. Batch: ~/.claude/cache/rinnegan/review/batches/NN.json. Return one verdict per entry.`

As each agent returns, save its fenced `json` block **verbatim** with the Write tool to `~/.claude/cache/rinnegan/review/verdicts/NN.json` (same `NN` as its batch). Do not edit a verdict, add one, or fill in for a missing one.

When every batch has a file, run `node ~/.claude/rinnegan/review.js flagged`. If it exits 1 it names each problem by key, and by file when the fault is inside one file (a missing verdict or a duplicate clash names keys only; find their batch in `batches/`): re-run only those batches with a fresh agent, adding the problem lines to the brief, and save over the old file. A batch that fails twice: stop and tell the user which batch and why.

## Step 3: Second opinion (parallel, read-only)

`flagged` writes `~/.claude/cache/rinnegan/review/check-batches/NN.json`. Spawn one `memory-verifier` per file with `model: opus` and `effort: high` (the agent file's medium is for verify mode), under the same limit, briefed: `Check mode. Batch: ~/.claude/cache/rinnegan/review/check-batches/NN.json. Judge each proposed action from scratch.` Never pass it the first agent's reasons. Save each reply's fenced `json` block verbatim to `~/.claude/cache/rinnegan/review/checks/NN.json`. No check-batch files means nothing was flagged: go straight to step 4.

## Step 4: Sheet

`node ~/.claude/rinnegan/review.js sheet`. On exit 1, re-run each batch holding a named key (check batches for "Checks need fixing", verdict batches for "Verdicts need fixing"), whole, with a fresh agent, and save its reply's `json` block over the old file. Never ask the earlier agent for a missing row and never merge rows into a saved file. It writes `~/.claude/cache/rinnegan/review/sheet.md`. With no numbered rows there is nothing to approve: show the outcome table, run `review.js apply` to record the review, and stop. Otherwise show the user the outcome table from the top of the sheet and the sheet's path, and ask for the decision: "approve all", "approve all except 3, 7", or "also 12" to add a row the agents disagreed on.

If the session is ending before the user answers, leave it: the sheet waits, and the open item `/digest` added brings it back.

## Step 5: Apply (only on the user's words)

Turn the reply into flags: rows they exclude → `--skip 3,7`; disagreed rows they add → `--also 12`. Run `node ~/.claude/rinnegan/review.js apply <flags> --dry-run` and check that it lists exactly what they approved. Then run it without `--dry-run`. It backs up the four data files to `~/.claude/backups/rinnegan-pre-review-<date>/` with a verbatim record of every change, applies them, rebuilds the index, checks the index shows archived entries as retired and deleted ones gone and that `lint.js` errors did not rise, sets the next due date, and clears the review folder. If any step after the first write fails, it puts all four files back from the backup and exits 1 with the cause; the sheet stays pending. Tell the user the cause; do not retry more than once without them.

Report: how many entries were archived, corrected and deleted, any rows skipped with the reason (`changed since the review read it` means another session edited the entry, so it was left as it is), and the backup path.

## Rules

- A verdict, a check, and the approval each come from their own source: the verifier, the checker, the user. Never stand in for any of them.
- "Approve" means the numbered rows on the sheet. Anything else the user wants changed is a separate request, done by hand after the review.
- To start over, the user deletes `~/.claude/cache/rinnegan/review/`. Never delete it yourself unless they say so.

# Rinnegan: Claude's memory

Claude normally forgets everything when a conversation ends. Rinnegan is the part of this setup
that remembers for it. It saves what you worked on, what you decided, the fixes that worked and
the things you still have to do, and it hands the right piece back when it matters.

It has four jobs:

- **Remember your preferences.** "Explain things simply", "always ask before sending an email".
- **Not repeat mistakes.** A fix that worked once is offered again when the same error comes back.
- **Know your projects.** Notes from the folder you are working in rank ahead of other projects' notes.
- **Pick up where you left off.** A new session starts with a list of your last few sessions in that folder.

Your memory starts empty. It fills up as you use it, so the first week it will have little to say.

![How your Claude remembers: download, Claude installs it, first session, then every session you work, type /digest, and the next session picks up where you left off; about once a week a review you approve](workflow.svg)

---

## Your daily routine

| When | What you do | What Rinnegan does |
|---|---|---|
| You open a session | Nothing | Tidies and re-indexes the memory, and works out which project folder you are in |
| Your first message | Nothing | Shows a list of your recent sessions in this folder and your open items |
| Every message | Nothing | Looks for saved notes that fit what you asked and shows Claude only those |
| A command fails | Nothing | Shows a saved fix for that error, if one fits |
| You finish | Type **`/digest`** | Saves a summary of the session, the decisions, the fixes and what is still open |

**The one habit that matters is `/digest`.** Nothing is saved automatically. A session you close
without `/digest` leaves nothing in memory. That is on purpose: a quick side question usually
does not need remembering. If the work mattered, digest it. Running `/digest` again in the same
session updates the summary rather than adding a second one.

---

## What you will see

These lines appear above your message in the chat. They are written for Claude, but you can read
them too.

- **`[rinnegan] Recent Sessions`**: on the first message of a session, the last few sessions in
  this folder, one line each. Claude reads the full summaries before carrying on earlier work.
- **`[rinnegan] Open items`**: your to-do list for this project (more below).
- **`[rinnegan] Recall`**: notes that fit what you just asked. A note already shown in this
  session is not shown again.
- **After a failed command**: a saved fix for that error. A fix marked `[proven]` was shown to
  work when it was saved; one without the mark was never checked.

---

## Open items (your to-do list)

Each project keeps one list of things still to do. It shows in the Console's To-Do card and at
the start of every session in that folder.

- **Add one:** ask Claude, for example "add an open item: renew the domain before March, high
  priority".
- **Close one:** tell Claude it is done.
- **At `/digest`:** Claude checks every item on the list, removes the finished ones and adds
  what this session left open. It does not keep piling up near-duplicate items.

An item can be `pending` when it waits on someone else or a date; it then says what it waits on.

---

## Teaching it something

Just tell Claude: "remember that I always want short emails" or "remember this fix". Claude saves
it as a note.

Not everything is worth saving. Before saving on its own, Claude checks that the thing is:

1. seen more than once (or you asked),
2. specific to how you work (not general knowledge),
3. stable (not changing every week),
4. not obvious.

Fixes are also saved by `/digest` when a session solved a real error.

---

## Asking it what it knows

Ask in plain words: "what did we decide about the pricing page?" or "have we seen this error
before?". Claude searches the memory and answers from it.

The search works two ways. First by words, then by meaning, so "the login keeps failing" still
finds a note saved as "authentication error". The meaning search uses a small AI model that runs
on your own computer: it downloads once on first use and after that works offline.

---

## The weekly memory review

Notes can go out of date. About once a week, `/digest` tells you a memory review is due. You can
also start one by typing `/memory-review`.

1. Helper agents check each recent or often-shown note against your current files. They only read.
2. A second agent re-checks every change the first ones propose.
3. You get one sheet: keep, fix or archive, one row per note.
4. Only what you approve is changed. **Nothing leaves memory without your yes.**

---

## What it costs

- **Your Claude plan, a little.** On a message where some notes look like they fit, Rinnegan makes
  one quick call to Claude's smallest model (Haiku) to keep only the notes about the same problem.
  It goes through the Claude command-line tool, which the installer sets up and tests for you.
  The same happens when a failed command matches a saved fix. To turn this off, add
  `"RINNEGAN_HAIKU_CHECK": "0"` under `"env"` in `~/.claude/settings.json`; recall then decides
  by closeness alone and shows more off-topic notes.
- **`/digest` and the memory review** run on a larger model, because they need to get the
  details right.
- **Disk space** for the local search model, kept under `~/.claude/cache/rinnegan/models/`.

---

## Where your memory lives

Everything is in `~/.claude/rinnegan/` and `~/.claude/cache/rinnegan/` on your computer, and **none of it goes to GitHub**. Your copy of this setup ignores every memory file from the start, so even a commit of everything you changed leaves them out.

| What | Where | Goes to your GitHub copy? |
|---|---|---|
| Notes: preferences, lessons, pointers, fixes | `rinnegan/ontology.json`, `patterns.json`, `references.json`, `solutions.json` | No |
| Session summaries from `/digest` | `rinnegan/digests/` | No |
| A log of your messages (kept 30 days, used for the memory review) | `cache/rinnegan/journal/` | No |
| Search indexes and the local model | `cache/rinnegan/` | No |
| Open items (your to-dos) | `rinnegan/open-items/` | No |
| Build checklists | `rinnegan/done/` | No |
| Which folder belongs to which project | `rinnegan/projects.json` (the installer writes it) | No |

Updating the starter never touches any of these (see `UPDATE.md`). The flip side: they exist only on this computer, so back up your `~/.claude/rinnegan/` folder if you want to keep your memory when you change computers.

---

## Projects

Rinnegan tags every note with the project it came from, using the folder you worked in. A folder
directly under `~/projects/` gets its own project name automatically at the next session start
(all client folders inside `~/projects/clients/` share one). When you work in one project, notes
from other projects only show up if they fit very well, so a website project's notes stay out of
your client work. A note tagged `general` applies everywhere.

A lesson about how a tool behaves (say, a quirk of a website builder) can still reach another
project that uses the same tool.

---

## If something seems wrong

Ask Claude to run these, or paste them into Git Bash yourself.

| Problem | Run |
|---|---|
| General health check | `node ~/.claude/rinnegan/lint.js` |
| Search does not work, or "cannot find module" | `cd ~/.claude/rinnegan && npm install --no-fund --no-audit` |
| Check search finds anything at all | `node ~/.claude/rinnegan/lookup.js test` |
| How much is stored | `node ~/.claude/rinnegan/stats.js` |
| Search memory yourself | `node ~/.claude/rinnegan/lookup.js "your words"` |
| Is the memory review due? | `node ~/.claude/rinnegan/review.js status` |

**"It doesn't remember anything."** Check that you ran `/digest` at the end of the sessions you
expected it to remember. Early on, with an empty memory, there is simply little to recall.

**"It shows notes that don't fit."** Tell Claude which one. If a note keeps showing up without
helping, the next memory review is where it gets fixed or archived.

---

## For the curious

- [INDEX.md](INDEX.md): every file in this folder and what it does.
- [CLAUDE.md](CLAUDE.md): the rules Claude follows when saving and reading notes.
- `~/.claude/qa/rinnegan/`: why it is built this way, and the exact numbers recall uses.

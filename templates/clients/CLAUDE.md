# Clients

One folder per client, named after the client in kebab-case. Each project or brand
the client has is a subfolder. This folder holds client and project information
only: no rates, pay, or how a client was won.

## Client folder

```
{client}/
├── profile.md        # who they are, contacts, what each project is, how they work (required)
├── context/          # created when the first email, chat or meeting is filed
│   ├── status.md     # what is happening now: open tasks, waiting on, open questions
│   ├── decisions.md  # confirmed decisions only, each linked to its log file
│   ├── decisions-archive.md  # finished decisions moved out by a records review; kept, not binding
│   └── log/          # YYYY-MM-DD-<email|chat|meeting|note>-<topic>.md, one per event
└── {project}/        # the work itself
    ├── profile.md    # facts for this project only (setup, contacts, its own writing rules); read it when the work belongs to it
    ├── CLAUDE.md     # only if the project has non-obvious rules; it overrides this file
    └── files/        # attachments: screenshots, PDFs, exports
```

A new client starts with `profile.md` and one project folder. Add nothing else until it is needed.

**Give every new client its own memory.** Folders directly in `~/projects/` get a memory project name on their own, but a folder in `~/projects/clients/` does not, so without this step every client shares one to-do list and one recent-sessions list. Right after creating `~/projects/clients/<slug>/`, add its entry (replace `<slug>` and `<Client Name>`; the write is atomic because `projects.json` is read on every message):

```bash
node -e "const p=require('path'),o=require('os'),fs=require('fs');const f=p.join(o.homedir(),'.claude/rinnegan/projects.json');const d=JSON.parse(fs.readFileSync(f,'utf8'));d.projects['<slug>']={patterns:['/<slug>'],parent:'clients',description:'<Client Name> (client)'};require(p.join(o.homedir(),'.claude/rinnegan/shared/atomic-write.js'))(f,d);console.log('added <slug>')"
```

Then give the client its own sidebar section: when the Code-tab sidebar tools are available (`create_section`, `move_sessions`), create a section named `<Client Name>` and file this session in it; otherwise tell the user they can say "Make a sidebar section called <Client Name> and put this session in it" in a Desktop session.

Renaming a client folder: change the `/<slug>` pattern of its entry the same way, in the same step. The pattern is the folder name alone: `/clients/<slug>` would tie with the `clients` entry and lose.

## profile.md

Facts that stay true without anyone touching them: who the client is, contacts,
what each project is, how they communicate. Anything that changes week to week
goes in `context/status.md`, not here. When an engagement ends, add
`**Status:** Completed` under the title and keep the folder.

## Filing communication

When the user pastes an email, chat or meeting notes:

1. Write one `context/log/` file for the event:
   - Header: date, channel, who, which project
   - **What happened**
   - **What the user replied** (or what was sent)
   - **Decisions**: mark anything not yet agreed as *Proposed*
   - **Action items**, each with an owner
   - **Original**: the pasted text, unedited
2. Copy confirmed decisions into `decisions.md`, each linked to its log file. A decision that
   reverses an earlier one replaces that line; the log keeps the history, and a reversal is always
   added. Add any other only when someone doing later work would get it wrong without the line: a
   standing rule, who approves or owns something, a name, amount, date or wording others must follow,
   or a choice someone could undo by mistake. A one-off choice that is over once done (a moved meeting,
   how a fix was made) stays in the log only. Unsure: add it.
3. Update `status.md`: close finished tasks, add new ones, update waiting-on.
4. Run the `client-ea` agent in filed mode on the new log file, and apply the
   `status.md` changes it lists once checked, merges of related to-dos included. A fix that removes or rewrites a `decisions.md` line,
   changes `profile.md` or deletes a to-do the user did not name as done: show him the old and new text
   and apply it only on his yes. A merge that keeps every part is not a deletion: apply it and name it in the closing message.

`context/` is never tracked in git.

## status.md format

Sessions and `~/.claude/rinnegan/client-status.js` read it by its labels, so keep them:

- One `## <project>` heading per project, then bold labels on their own line with `- ` bullets under them.
- A to-do is one short line, at most 250 characters without its links: the place, then the action, then any `(after: …)`, `(due …)` and the log
  link. Steps, IDs and background go in the log file, not the bullet.
- **Related to-dos are one bullet**, so the list stays short. Merge two in the same project when they are done in one
  sitting in the same tool for the same place, or when they serve the same place or goal and have the same
  `(due …)` or none. The same date alone is not enough. The merged bullet names every part and keeps the earliest `(due …)`,
  the higher label (`To do` over `Next builds`) and every log link.
  - Never merge a blocked task with one the user can do now, or a repeating task with a one-off. Two `Parked` tasks
    merge only when they wait on the same person.
  - No merge that would pass 250 characters by dropping a part, a limit or an `(after: …)`.
  - Before merging, copy each old bullet, word for word, under `## Merged to-dos` in the log file being filed.
  - In a `Parked` merge, link the new log as `[merged](log/...)`, not with a date, so the wait keeps its age.
  - When one part is done, remove only that part from the bullet.
- The user's own work goes under `**To do**`, `**In progress**` or `**Next builds**`. Someone
  else's goes under `**Parked**` (a label starting `**Waiting on` is still read). `**Parked**` and `**Keep in mind**` are not tasks.
- A deadline is written `(due YYYY-MM-DD)` in the bullet. A bullet links its log file as
  `[YYYY-MM-DD](log/...)`; that date is how long a wait has been open.
- A finished task is deleted from the file, not ticked.

## Executive assistant

`client-ea` is a read-only agent that checks work against this client's records. It reads
only the named client's folder and reports; the main session decides and edits.

- **Before starting a to-do** from `status.md`, run it in task mode with the client folder,
  the to-do, and the user's instruction for it. Act on its verdict: on "stop and ask", ask the user
  before doing the work. On "proceed with care", say in the closing message how each condition was met.
  Run it before anything sent, published, deleted, paid for, shared, or changed in a client's live
  system, and before any build. Skip it for a question, a read, a private draft, or an edit to our own
  files that can be undone. A reply goes to `reply-writer` instead, below. Unsure: run it.
- **After filing** an email, chat or meeting, run it in filed mode (step 4 above).

A session opened in a client folder starts with its tasks, overdue and due-soon items, and waits
older than a week, from `client-status.js`: only that project's in a project folder whose name a
`## <project>` heading carries, every project's in the client's top folder.
Console's To-Do shows the same lines in its priority cards (overdue critical, due within a
week high, Next builds low, the rest medium), and every other client's under Other projects.

## Replying

`reply-writer` is a read-only agent that drafts replies and follow-up nudges for one client, in
The user's voice and the style set in that client's `profile.md` "How to write to them" section.

- **A reply or a nudge** goes to `reply-writer` with the client folder and the email or Waiting on
  item. Its decision check stands in for `client-ea`'s task check, so don't run both for a reply.
- Show the user its whole report: any ⚠️ Clash, the draft, Facts used and Check before sending. Show the draft
  as a `>` quote, never a code block: a code block does not wrap, so long lines are cut off. Inside the
  quote, end every line that is followed by another line with `\`, or Markdown joins them. The same goes
  for any other text the user will paste somewhere (a chat app, a web form). Put the block in the final message
  of the turn, never only in text written before a tool call (the app collapses that), and never point
  to "the block above". Fill
  every `[CONFIRM: …]` with the user before anything goes out.
- A reply goes on the email's own thread, never as a new email, and reply-all: everyone on the thread's
  To and Cc stays on it (except the user).
- Send only after the user says "send" for that exact draft: give the user the draft ready to copy into their own mail app.

## Working across clients

- Confirm which client and project before making changes when it is ambiguous.
- Don't cross-reference client data between folders without explicit instruction.

## Writing style

Applies to every message drafted on the user's behalf.

- Order: context, key information, what you need from them, sign-off.
- Plain words, short sentences. No filler, no selling, no jargon. Sound like a capable person, not a template.
- Be direct: no apologies and no remarks about being late ("Sorry this is a day late", "I am sorry about that")
  unless the user asks for one. Open with the answer.
- Bullets list separate items under a heading line, with blank lines between blocks:

  ```
  Main topic:
  • item
  • item
  ```

  Each bullet stands on its own. Never use bullets to continue a sentence or split one thought,
  and never a single bullet. If it reads as a sentence, write it as a sentence.
- Make the ask explicit: who does what, by when, on its own line near the end.
- Keep facts exact: never change dates, numbers or promises, and never describe planned work as done.
- Say each thing once. Don't repeat the subject line or an earlier paragraph.
- No decorative emoji, and no exclamation marks unless genuinely excited.
- "Hi [name]," and sign off "Best regards".
- Before showing a draft: someone should know what to do within 30 seconds of reading it.
- A client's own tone rules in their `profile.md` override these

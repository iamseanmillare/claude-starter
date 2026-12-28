# Claude Starter

A ready-made setup for Claude Desktop's **Code** tab. It gives Claude:

- **A memory of its own (Rinnegan).** At the end of a session you type `/digest`. Claude saves what happened, what was decided and what is still open. The next session starts with that note, and Claude recalls past fixes and lessons when they matter. See [How Claude remembers](#how-claude-remembers-rinnegan) below.
- **A client workflow.** One folder per client with their profile, a to-do list (`status.md`), confirmed decisions and a log of every email, chat and meeting. Two helpers come with it: one checks a task against what the client already agreed, the other drafts replies in your voice.
- **Safety guards.** These block risky commands (deleting folders, leaking passwords, sending data to strange websites) before they run, so you can let Claude work without approving every step (Bypass permissions).
- **A Console panel** beside the chat that shows your open tasks, what Claude is running and your files.

You don't need to know how to code. Claude does the setup; you click through a few installers first.

https://github.com/user-attachments/assets/32fa3ea0-d288-4703-b909-f862a835efa1

*A 75-second walkthrough: picking the right folder, Bypass permissions, a new client and `/digest`. Press play above, or [download the video](media/claude-starter-tutorial.mp4).*

---

## Contents

1. [Before you start](#before-you-start)
2. [How Claude remembers (Rinnegan)](#how-claude-remembers-rinnegan) and [how well it works](#how-well-recall-works-measured)
3. [Install](#install-about-15-minutes): three installers, your own copy, Claude does the rest
4. [Check everything works](#part-4-check-everything-works-about-10-minutes) before real work
5. [Everyday use](#everyday-use): a normal session, your first week, all the commands
6. [Organise your folders](#organise-your-folders) so the memory files things in the right place
7. [Where your files live](#where-your-files-live) and what stays private
8. [Saving changes to your setup](#saving-changes-to-your-setup)
9. [Updates](#updates)
10. [If something goes wrong](#if-something-goes-wrong)
11. [Starting over](#starting-over)

---

## Before you start

You need:

- **A Windows computer.** These steps are written for Windows.
- **A Claude plan that includes Claude Code** (Pro or Max), so the **Code** tab works in Claude Desktop.
- **A free GitHub account** (https://github.com). Your own private copy of this setup lives there.
- **About 30 minutes and an internet connection.** The first run downloads a few things.

---

## How Claude remembers (Rinnegan)

Out of the box, Claude forgets everything when you close a chat. Rinnegan gives it a notebook.
You don't have to manage it: you work as usual, and at the end you type `/digest`. Claude writes
down what you did, what you decided and what is still to do. Next time, it opens that page first.

![How your Claude remembers: download, Claude installs it, first session, then every session you work, type /digest, and the next session picks up where you left off; about once a week a review you approve](rinnegan/workflow.svg)

What to expect along the way:

- **The first few days feel ordinary.** The notebook starts empty, so there is little to recall yet. That's normal.
- **Then it starts to help.** When you ask about something you've worked on before, Claude brings up the note that fits, like a past fix or a decision you made.
- **`/digest` is the only habit.** Forget it and that session simply isn't remembered. Nothing breaks.
- **You stay in charge.** About once a week Claude asks to tidy its notes. Nothing is changed or removed without your yes.
- **It stays private.** Your notes, summaries and to-dos live only on your computer. Your GitHub copy is set to ignore them, so they are never uploaded.

**Claude's built-in memory stays off.** Claude Code has its own simpler memory that loads every
note into every session. This setup switches it off (`"autoMemoryEnabled": false` in
`~/.claude/settings.json`) so the two never compete, and the [setup check](#part-4-check-everything-works-about-10-minutes)
confirms it. Leave it off.

### How well recall works (measured)

Each change to how Claude recalls notes was tested with and without the change before it shipped,
in three ways. **Known-answer questions:** saved fixes were turned into questions with a right
answer, Claude answered them in separate runs, and a second model graded the answers without knowing
which version wrote them. **Real prompts:** past prompts were replayed, and the notes each version
showed were graded as useful or not. **Replayed failures:** past failed commands were run back
through the fix picker. Running the same version twice set the noise floor, so a difference of a few
questions was not counted as a result.

| Change | What was measured | Before → after |
|---|---|---|
| Stop following links between notes (Sept 2026) | The right saved fix reached Claude, of 48 questions | 23 → 35 |
| A meaning check on word matches (Sept 2026) | Notes shown on real prompts that were no use | 60% → 23% |
| A small, fast Claude model (Haiku) picks what is shown (Oct 2026) | Useless notes on 56 real prompts | 41 → about 12 |
| Haiku picks the saved fix shown after a failed command (Oct 2026) | Wrong fixes shown, replaying 72 past failures | 44 → 0 |
| The weekly review archives outdated notes (Nov 2026) | Answers that leaned on outdated advice, of 46 questions about the archived topics | 29 → 6 |

These were measured on the author's own setup, with months of notes in it. Yours starts empty, so
your numbers will differ, and the first few days there is little to recall at all. The test scripts
are not part of this starter: they cost real usage to run and read the author's private notes.

Want the details? Read the [full Rinnegan guide](rinnegan/README.md).

---

## Install (about 15 minutes)

### Part 1: three installers (you do these)

1. **Git for Windows**: https://git-scm.com/download/win
   Run the installer and click **Next** on every screen. Keep the defaults, especially "Git Bash".
2. **Node.js (LTS)**: https://nodejs.org
   Download the button marked **LTS**, run it and click **Next** on every screen.
3. **Claude Desktop**: https://claude.ai/download
   Install it, sign in and click the **Code** tab at the top.

Restart your computer once all three are installed.

### Part 2: your own copy on GitHub

1. Sign in to https://github.com (or create a free account).
2. On this page, click the green **Use this template** button, then **Create a new repository**.
3. Name it `claude-setup`, choose **Private**, and click **Create repository**.
4. Copy the address of your new repo from the browser bar, for example `https://github.com/your-name/claude-setup`.

Your copy is yours. It never changes unless you decide to take an update (see [Updates](#updates)).

### Part 3: let Claude do the rest

In Claude Desktop's **Code** tab, open any folder (your Documents folder is fine), then paste this prompt. Put your repo address where it says to:

```text
Set up my Claude workspace from my GitHub repo: PASTE-YOUR-REPO-ADDRESS-HERE

1. Clone it into a temporary folder and read INSTALL.md in it.
2. Follow INSTALL.md step by step. On GitHub my repo says "generated from <owner>/<repo>"
   under its name: that is the starter repo, use it as the upstream address.
3. Keep everything Claude Desktop already put in my .claude folder. The installer backs up
   anything it replaces; tell me where the backup is.
4. When you're done, explain in plain words what works and what doesn't, and what I should
   do next.

Ask me before doing anything not in INSTALL.md.
```

Claude may ask you to approve some commands. Read what each one does, then approve it. If GitHub asks you to sign in, a browser window opens: sign in there.

What the installer does, so nothing surprises you:

| Step | What happens |
|---|---|
| Checks | Node, Git and Git Bash are installed |
| Backup | Moves any file it would replace into `~/.claude/starter-backup-<date>/` |
| Your copy | Puts your GitHub copy into `~/.claude`, the folder Claude reads its setup from |
| Memory | Creates your empty memory files and the safety rules |
| Commit checks | Points Git at the checks that run before each save to GitHub |
| Search | Downloads the search packages (takes a few minutes) |
| Claude tool | Installs the Claude command-line tool if it is missing and sends one test message. The memory uses it to choose which notes fit. If the test fails, it tells you how to sign in. |
| Clients | Creates `~/projects/clients/`, where your client folders go |

When it's finished, **close the session and open a new one** so everything loads.

### Part 4: check everything works (about 10 minutes)

Before real work, let Claude test every feature. It takes two sessions, because the last test is
whether Claude remembers the first one.

**Prompt 1.** In the new session, paste:

```text
Run the after-install check. Follow ~/.claude/CHECK.md, part A, step by step. Tell me in one
plain sentence what each check proves before you run it, fix nothing during the check, and
show me a results table at the end.
```

Claude will ask you to look at two things on screen (the Console panel and its To-Do card). At
the end it runs `/digest` and tells you to close the session.

**Prompt 2.** Open a new session in the same folder and paste:

```text
Finish the after-install check. Follow ~/.claude/CHECK.md, part B, and give me the final report.
```

The report ends with **ready for real work**, or a short list of what to fix first. If something
failed, paste this: *"Fix the first failed check from the setup report, then run that check
again."* You can run the check again any time something feels off.

---

## Everyday use

### A normal working session

1. In the **Code** tab, pick **Local**, then **Open folder…** and choose the folder of the work (a client's folder for client work). Step by step: [Starting a session in the right folder](FOLDERS.md#starting-a-session-in-the-right-folder).
2. Work as usual. Claude shows notes from earlier sessions when they fit.
3. Finish with **`/digest`**. That's how the next session knows what happened.

### Your first week

- **Add a client.** Say: *"Start a new client folder for Acme Co from the template."* Claude copies `~/.claude/templates/client/` to `~/projects/clients/acme-co/`, gives Acme Co its own memory (its own notes, to-dos and recent sessions), and fills in `profile.md` with you.
- **File an email, chat or meeting.** Open a session in that client's folder and paste it: *"File this email."* Claude writes the log, updates decisions and the to-do list, then checks nothing contradicts what was agreed.
- **Draft a reply.** Say: *"Draft a reply to this."* Claude shows you the draft. Nothing is sent until you say "send".
- **End every working session with `/digest`.** Skip it and the next session starts with nothing from this one.
- **When Claude says the memory review is due** (about once a week), let it run. You approve every change.

### Commands and prompts

| Type or say | What it does |
|---|---|
| `/digest` | Saves this session to memory. Run it at the end of every session that mattered. |
| `/memory-review` | Checks the memory is still true and asks you before changing anything. `/digest` starts it when it is due. |
| `/commit-push` | Saves changes to your setup (not your memory) to your GitHub copy. See [Saving changes](#saving-changes-to-your-setup). |
| `/taste-skill:design-taste-frontend` | Designs and builds a new website or dashboard, then checks it in your browser (needs Chrome or Edge) |
| `/taste-skill:taste-copywriting` | Writes or edits the words on a website or app |
| *"Add an open item: …"* / *"That's done"* | Adds to or closes your to-do list (shown in the Console's To-Do card) |
| *"What did we decide about …?"* | Claude searches the memory and answers from it |
| *"Start a new client folder for … from the template."* | Creates a client folder |
| *"File this email."* / *"Draft a reply to this."* | Client work, in that client's folder |

### The helpers Claude can call on

You don't call these yourself; Claude uses them when the work needs them.

| Helper | Job |
|---|---|
| Client assistant (`client-ea`) | Before a task, checks it against what the client already agreed and flags anything more urgent |
| Reply writer (`reply-writer`) | Drafts replies in your voice and the client's style. It never sends anything. |
| Memory checker (`memory-verifier`) | Checks notes against your current files during the memory review |
| Done checker (`done-checker`) | Tests a finished piece of work against its agreed checklist |
| QA reviewer (`qa-reviewer`) | Reviews changes to this setup against its specs |

---

## Organise your folders

The memory files everything by **the folder you open the Code tab in**. Put each piece of work in
its own folder and the right notes, to-dos and recent sessions show up by themselves.

```text
~/projects/
├── clients/
│   ├── acme-co/          one folder per client, made from the template
│   └── bright-bakery/
├── my-blog/              your own projects sit directly in ~/projects/
└── ARCHIVED/             finished projects you want out of the way
~/.claude/                the setup itself: don't keep work here
```

Five rules:

1. **Open the Code tab in the folder of the work**, such as `~/projects/clients/acme-co` ([how](FOLDERS.md#starting-a-session-in-the-right-folder)). Not Documents, not Desktop.
2. **One folder per client or project.** Clients go in `~/projects/clients/`, your own projects directly in `~/projects/`.
3. **Make clients with Claude** (*"Start a new client folder for … from the template"*), so each client gets its own memory.
4. **Name folders in lowercase with dashes**, like `bright-bakery`.
5. **Finish with `/digest` in that same folder.**

Examples, renaming, archiving and attachments: see [FOLDERS.md](FOLDERS.md).

---

## Where your files live

| Folder | What's in it | On GitHub? |
|---|---|---|
| `~/.claude/` | This setup: hooks, skills, helpers, settings | Yes, in your private copy |
| `~/.claude/rinnegan/` (notes, summaries, to-dos) | Your memory | **No**, it stays on this computer |
| `~/.claude/cache/` | Search indexes, the search model, logs | No |
| `~/projects/clients/` | Your client folders | No (unless you put one on GitHub yourself) |

`~` means your user folder, for example `C:\Users\your-name`.

**Back up your memory.** Because it never goes to GitHub, it exists only on this computer. To keep it
when you change computers, copy the `~/.claude/rinnegan/` folder somewhere safe (a USB stick or
your cloud drive).

---

## Saving changes to your setup

If you or Claude change the setup itself (a skill, a rule, a setting), type `/commit-push` to save
it to your GitHub copy. The first time, Git may ask for your name and email; Claude will tell you
how to set them. Your memory is never included.

If you run it (or `/digest --cp`) in a folder that is not on GitHub yet, such as a new client
folder, Claude asks first whether you want to save that folder there. Say no and nothing happens:
your memory was already saved by `/digest`. Say yes and Claude walks you through making a private
repo for it.

---

## Updates

Whoever set this up for you may improve the starter later. **You decide** whether to take an update. Nothing changes on its own.

**You are told when one is waiting.** Once a day, in the background, your setup checks the starter for new changes. When there are some, the Console panel and the note at the start of a session say so, for example *Setup update: 2 setup changes waiting (newest: "...") - say "update my setup"*. Say that, and Claude explains the update in plain words and merges it only if you say yes. The note goes away once you have taken it.

To check by hand, paste this into the Code tab:

```text
Check whether the starter repo has updates for my Claude setup. Follow UPDATE.md in
~/.claude. Show me in plain words what changed and only merge it if I say yes. Never touch
my memory files or my client folders.
```

Updates never touch your memory or your client folders. If you'd rather keep your setup as it is,
just don't run it. After taking an update, open a new session so it loads.

---

## If something goes wrong

First, paste the error into the Code tab and say: *"This came up, what does it mean and how do I fix it?"*

| What you see | Try this |
|---|---|
| No Console panel, or Claude doesn't mention earlier sessions | Close the session and open a new one: the setup loads when a session starts |
| The check says "Haiku did not answer" | Open Git Bash, type `claude`, sign in with the same Claude account, then type `/exit` |
| "Cannot find module" from a memory command | Paste: *"Run npm install in ~/.claude/rinnegan."* |
| An update stops with "refusing to merge unrelated histories" | Paste: *"In ~/.claude, run git fetch upstream, then follow the newest update steps: git show upstream/main:UPDATE.md"* |
| The first search is slow | Normal: the search model downloads once, then works offline |
| A command is "BLOCKED" | A safety guard stopped it. Ask Claude why, and for a safer way to do the same thing. |
| `/commit-push` asks for your name and email, or GitHub asks you to sign in | Normal the first time. Give the name and email you want on your saves, and sign in to GitHub in the browser window that opens. |
| Something still seems broken | Run the [after-install check](#part-4-check-everything-works-about-10-minutes) again: its report names what failed |

**Tell the setup's author.** When a file of the setup itself fails, Claude says so and suggests `/report-problem`. Type it, whether Claude fixed the problem or not. Claude writes a short report (what you were doing, the error, and the fix if it found one), removes your name, folders, passwords and client names, and shows you the exact text. Nothing is sent unless you say yes: then it gives you a link to a ready-filled report on the starter's GitHub page, and you press **Submit**. Reports there are public, so read it first. The author checks every report, and fixes reach everyone through an update. When a known fix exists for an error you hit, Claude shows it to you straight away.

The installer's backup (`~/.claude/starter-backup-<date>`) holds everything it moved, so nothing you had is lost.

---

## Starting over

To go back to how Claude was before:

1. Copy your memory (`~/.claude/rinnegan/`) somewhere safe if you want to keep it.
2. Paste: *"Restore my .claude folder from the starter backup and remove the starter's files. Show me each step before you do it."*
3. Open a new session.

---

This starter is MIT licensed: see [LICENSE](LICENSE). The taste-skill plugin in `mods/taste-skill/` is by
[Leonxlnx](https://github.com/Leonxlnx/taste-skill), also MIT licensed: see [its licence](mods/taste-skill/LICENSE).

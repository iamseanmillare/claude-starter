# Claude Starter

A ready-made setup for Claude Desktop's **Code** tab. It gives Claude:

- **A memory of its own (Rinnegan).** At the end of a session you type `/digest`. Claude saves what happened, what was decided and what is still open. The next session starts with that note, and Claude recalls past fixes and lessons when they matter. See [How Claude remembers](#how-claude-remembers-rinnegan) below.
- **A client workflow.** One folder per client with their profile, a to-do list (`status.md`), confirmed decisions and a log of every email, chat and meeting. Two helpers come with it: one checks a task against what the client already agreed, the other drafts replies in your voice.
- **Safety guards.** These block risky commands (deleting folders, leaking passwords) before they run.
- **A Console panel** beside the chat that shows your open tasks, what Claude is running and your files.

You don't need to know how to code. Claude does the setup; you click through a few installers first.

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

Your copy is yours. It never changes unless you decide to take an update (see below).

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

Claude may ask you to approve some commands. Read what each one does, then approve it. When it's finished, **close the session and open a new one** so everything loads.

---

## Your first week

- **Add a client.** Say: *"Start a new client folder for Acme Co from the template."* Claude copies `~/.claude/templates/client/` to `~/projects/clients/acme-co/` and fills in `profile.md` with you.
- **File an email, chat or meeting.** Open a session in that client's folder and paste it: *"File this email."* Claude writes the log, updates decisions and the to-do list, then checks nothing contradicts what was agreed.
- **Draft a reply.** Say: *"Draft a reply to this."* Claude shows you the draft. Nothing is sent until you say "send".
- **End every working session with `/digest`.** That's how Claude remembers. Skip it and the next session starts with nothing from this one.
- **Once a week, type `/memory-review`.** Claude checks its memories are still true and asks you before changing any.

---

## Updates

Whoever set this up for you may improve the starter later. **You decide** whether to take an update. Nothing changes on its own.

To check for one, paste this into the Code tab:

```text
Check whether the starter repo has updates for my Claude setup. Follow UPDATE.md in
~/.claude. Show me in plain words what changed and only merge it if I say yes. Never touch
my memory files or my client folders.
```

If you'd rather keep your setup as it is, just don't run it.

---

## If something goes wrong

Paste the error into the Code tab and say: *"This came up, what does it mean and how do I fix it?"* The installer's backup (`~/.claude/starter-backup-<date>`) holds everything it moved, so nothing you had is lost.

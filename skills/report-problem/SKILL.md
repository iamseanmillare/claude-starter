---
name: report-problem
description: "Report a problem with this setup itself (an install step, a hook, one of its scripts or skills) to the setup's author, as a GitHub issue the user reviews and submits. Two kinds: 'Fixed it' (Claude fixed it here and the fix can help others) and 'Need help' (it is still broken). Personal details are removed and the exact text is shown before any link. Use when a setup file fails, when the failed-command note suggests /report-problem, or when the user asks to report or share a setup problem. Not for errors in the user's own projects."
---

# Report a problem with the setup

The setup's author fixes the setup for everyone from these reports. Nothing is sent by this skill:
it ends with a link the user opens and submits themselves, and only after they have read the text.

## 1. Is it the setup?

Only problems in the setup's own files count: `~/.claude/hooks/`, `git-hooks/`, `agents/`, `mods/`, `skills/`, `scripts/`,
`rinnegan/`, `install.js`, `settings.json`, or an install or update step. An error in the user's
own project (anything under `~/projects/`) is not a setup problem: say so in one sentence and stop.

## 2. Gather the facts

From this session (ask the user only for what is missing):

- **What they were doing**, in one or two plain sentences.
- **The error**: the failing command and its exact error text, cut to the lines that matter.
- **Fixed or not.** If Claude fixed it in this session, the kind is **Fixed it**, and the report
  says exactly what changed: the file, the old and new text or the command run, and why it worked.
  Otherwise the kind is **Need help**, with what was tried.
- **Setup version and computer**: `git -C ~/.claude log -1 --format=%h` and the operating system
  and version.

Never include file contents beyond the lines that show the problem, and never anything from the
user's memory (`rinnegan/*.json`, digests, to-dos) or from `~/projects/`.

## 3. Remove personal details

Write the report as plain text to a scratch file and run it through the cleaner:

```bash
node ~/.claude/scripts/report-clean.js < <scratch>/report.txt > <scratch>/clean.txt
```

It replaces secrets with `<secret>`, email addresses with `<email>`, the home folder with `~`,
the user's names with `<user>` and their project and client names with `<project>`. Then read the
cleaned text yourself: remove anything else that identifies a person, a client or a company.

## 4. Show it and ask

Show the user the **whole cleaned report**, exactly as it would be sent, then ask one question:
send this to the setup's author as a public GitHub issue? Say that it will be public. Change
anything they ask, and show it again. On **no**: stop; nothing is sent.

## 5. Give the link

On **yes**, write the cleaned parts, exactly as shown, to `<scratch>/report.json` with the Write
tool: `{ "kind": "fixed" or "help", "title": "<short title>", "what": "...", "error": "...",
"fix": "..." (Fixed it) or "tried": "..." (Need help), "setup": "..." }`. Then build the link:

```bash
node ~/.claude/scripts/report-link.js <scratch>/report.json
```

It uses the setup's repo (the `upstream` remote of `~/.claude`). If it says there is no upstream
remote, ask the user for the starter repo address (it says "generated from" under their own
repo's name on GitHub) and run it again with `--repo <address>`.

Give the user the link. Opening it shows the form already filled in. They need to be signed in to
GitHub, and they press **Submit new issue** themselves. Tell them the author reviews every report,
and that a fix reaches everyone through a setup update.

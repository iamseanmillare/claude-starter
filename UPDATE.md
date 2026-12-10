# UPDATE.md — steps for Claude

The user decides whether to take an update. Never merge without their yes for this update.

These are never touched by an update: the memory files (`rinnegan/*.json` data,
`rinnegan/digests/`, `rinnegan/open-items/`), anything under `~/projects/`, and Claude Desktop's
own files in `~/.claude`. Git ignores the memory files and digests, and the starter ships no open
items, so a merge cannot change them. If a step
below would touch one of these, stop and ask.

## 1. Is there an update?

```bash
cd ~/.claude
git remote get-url upstream || echo "no upstream"
git fetch upstream
git log --oneline HEAD..upstream/main
```

- No `upstream` remote: ask the user for the starter repo address ("generated from" under their
  repo's name on GitHub), then `git remote add upstream <address>` and fetch again.
- No commits listed: tell the user they are up to date, and stop.

## 2. Explain it

Read `git diff HEAD...upstream/main --stat` and the commit messages. Tell the user in plain words
what the update changes and what it means for how they work (a new skill, a fixed guard). Leave
out file names unless they ask. Then ask: take it, or skip it?

## 3. Merge on their yes

```bash
git status --porcelain    # their own changes: commit them first, with their OK
git merge upstream/main
```

On a conflict, the file both they and the starter changed: show the two versions in plain words
and ask which to keep. Never pick for them.

## 4. Finish

```bash
cd ~/.claude/rinnegan && npm install --no-fund --no-audit
git -C ~/.claude push origin
```

Push only with their OK. Tell them to open a new session so the changes load.

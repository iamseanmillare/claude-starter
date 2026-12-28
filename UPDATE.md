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
node scripts/update-check.js --link
git log --oneline HEAD..upstream/main
```

- No `upstream` remote: ask the user for the starter repo address ("generated from" under their
  repo's name on GitHub), then `git remote add upstream <address>` and fetch again.
- The `--link` line prints `linked`: carry on. A copy made with "Use this template" shares no
  history with the starter, and this joins the two without changing any of the user's files or
  commits.
- It prints a `usage:` line or "Cannot find module": this setup is older than the link step. The
  starter's newest copy of the script can do it, but that is new code, so read it first
  (`git show upstream/main:scripts/update-check.js`), tell the user in plain words what it does,
  and run it only on their yes. Then run the `git log` line again:

  ```bash
  mkdir -p cache
  git show upstream/main:scripts/update-check.js > cache/link-starter.js
  node cache/link-starter.js --link
  ```

- It prints any other reason: tell the user the update can't be merged safely, give the reason in
  plain words, and stop. Never use `--allow-unrelated-histories`: it turns every file they or the
  starter changed into a conflict.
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

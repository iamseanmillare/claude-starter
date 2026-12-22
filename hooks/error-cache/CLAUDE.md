# Error Cache

## Adding Entries

Required fields: `match` (regex), `error` (what fails), `fix` (what to do), `tags` (array).

Optional: `shells` (array of `bash` / `powershell`; absent means every shell) limits a rule to the shells whose syntax it was written against, and `hook-check.js` skips it on any other; give a gated rule a `shells_reason`.

Tags are ad-hoc — include the tool/command (`git`, `node`, `bash`), operation context (`commit`, `pipe`, `scaffold`), and `false-positive` if it catches a guard overreach.

## Regex Escaping

When writing `match` values via a **double-quoted** `node -e`, bash turns `\\` into `\` before node sees the program, so regex backslashes (`\s`, `\b`, `\w`) are lost; the `doubled-backslash-in-node-e` rule blocks that shape. A single-quoted program or `node <file>` keeps them intact on Linux (re-measure on Windows: `qa/error-cache.md`). `String.fromCharCode(92)` produces a literal backslash in every form:

```js
var BS = String.fromCharCode(92);
data["entry-name"].match = "curl" + BS + "s+.*&&";  // produces curl\s+.*&&
```

Always verify after write: `new RegExp(data["entry-name"].match).test("sample input")`.

## Connections

- **Rinnegan bridge:** Repeated cache hits or platform gotchas with deeper context → candidate for rinnegan pattern (see `~/.claude/rinnegan/CLAUDE.md` Error-Cache Bridge). Rinnegan patterns with regex-matchable triggers → candidate for error-cache entry.

## Manual Lookup

Search cache entries by key name, tag, or `fix` text — prints `[key] fix` for each match:

```sh
node -e 'const c=require(require("os").homedir()+"/.claude/cache/hooks/error-cache/cache.json");const k=process.argv[1].toLowerCase();for(const[n,e]of Object.entries(c))if((n+" "+(e.tags||[]).join(" ")+" "+(e.fix||"")).toLowerCase().includes(k))console.log("["+n+"] "+e.fix)' <keyword>
```

> Don't use `hook-check.js` for manual lookup: it's a stdin-only PreToolUse hook that `JSON.parse`s a
> hook payload from fd 0 and matches the command regex — it has no keyword-argument mode and crashes on
> bare args.

## Trigger Log

`hook-check.js` appends every match to `~/.claude/cache/hooks/error-cache/trigger-log.jsonl` with timestamps, rule keys, command hashes, the project tag and the shell (`bash` or `powershell`). Auto-trims when the file exceeds ~100KB (keeps last 500 entries within 30 days). No script reads it; it is for checking a rule's false positives by hand.

## PostToolUseFailure

`post-failure.sh` runs on every Bash or PowerShell failure: `solution-recall.js` (shows a matching `solutions.json` fix), and `spiral-check.js fail-increment`. It writes no knowledge; a failure becomes a solution only through `/digest`.

## Cache Location

`~/.claude/cache/hooks/error-cache/cache.json`

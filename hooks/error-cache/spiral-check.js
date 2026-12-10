// Spiral detection: counts consecutive Bash calls without a Read.
// Called from hook.sh (PreToolUse Bash|PowerShell), guard-files.js (PreToolUse Read) and
// post-failure.sh (PostToolUseFailure).
//
// Usage:
//   echo '<json>' | node spiral-check.js increment           — reads command + session_id from stdin JSON; numbers every command, counts debugging ones
//   node spiral-check.js reset <session_id>                  — resets bash counter (Read happened). Fail counter untouched.
//   echo '<fix text>' | node spiral-check.js fail-increment <session_id> — counts a failure; prints one envelope with the fix and any warning
//
// Exit codes: 0 = allow, 2 = block (spiral detected)
// A BLOCKING message goes to stderr, which the harness renders on exit 2. A WARN-ONLY
// message goes to stdout as a hookSpecificOutput.additionalContext envelope — the only
// channel that reaches model context without changing the exit code. A warning written
// to stderr beside exit 0 is emitted into nothing.

const fs = require('fs');
const path = require('path');
const os = require('os');

// One counter per Claude session. A single shared file let one window's debugging push
// another toward a block, and one window's reads count toward another's churn warning.
// With no session id the old shared file is used, so a caller that passes none still works.
const COUNTER_DIR = path.join(os.homedir(), '.claude', 'cache', 'hooks', 'spiral');
const SHARED_FILE = path.join(os.homedir(), '.claude', 'cache', 'hooks', 'spiral-counter.json');
const SESSION_TTL_MS = 24 * 60 * 60 * 1000;
let COUNTER_FILE = SHARED_FILE;
function useSession(sid) {
  const clean = String(sid || '').replace(/[^A-Za-z0-9_-]/g, '');
  if (clean) COUNTER_FILE = path.join(COUNTER_DIR, clean + '.json');
}
const ANTI_PATTERNS_FILE = path.join(__dirname, 'anti-patterns.md');

const WARN_THRESHOLD = 8;
const BLOCK_THRESHOLD = 12;
const FAIL_WARN = 3;
const FAIL_BLOCK = 5;

const BINARY_RE = /\b(strings|hexdump|xxd|objdump)\b/;
// BINARY_RE scans the whole command string, so a binary tool's NAME inside quoted
// text - an echo label, a grep pattern, a heredoc - matched as if the tool had been
// invoked. On 2026-08-30 `echo "--- distinct API Error strings ---"` was hard-blocked
// with "Binary analysis. Check if tool is open-source", unactionable advice for a grep
// over .jsonl files, and BINARY_RE blocks on the FIRST hit rather than accumulating, so
// there is no warning stage to notice it was wrong. Quoted spans are text, never a
// command, so they are dropped before the binary test. Only that test uses this:
// DEBUG_PATTERNS still scans the raw command, because `bash -c "node -e ..."` is a real
// debugging call. Dropping a span can only under-detect an advisory, never over-block.
function stripQuoted(cmd) {
  var noSingle = cmd.split(String.fromCharCode(39)).filter(function (s, i) { return i % 2 === 0; }).join(' ');
  return noSingle.split('"').filter(function (s, i) { return i % 2 === 0; }).join(' ');
}
// `cat` counts only beside a debugging verb (`cat f | head -n 5`): a bare `cat` is not in
// DEBUG_PATTERNS, so `increment` returns before the churn ledger - the whole-file read is the remedy.
const BASH_READ = /\b(sed\s+-n|tail\s+-n|head\s+-n|cat)\b/;
// An `awk` whose program is ONLY an NR selector is a line-range read - the exact
// equivalent of `sed -n 'x,yp'` - not computation. Until 2026-09-03 every awk was
// excluded as a debugging verb, which made read-churn unreachable through this
// spelling: five spans of ENVIRONMENT.md in one session produced no warning,
// because the two awk spans never reached the churn ledger while the sed span did.
// Deliberately narrow - any awk doing real work still counts as debugging.
const NR_ONLY_AWK = /\bawk\s+(['"])\s*NR\s*(?:==|>=|<=|>|<)\s*\d+(?:\s*&&\s*NR\s*(?:==|>=|<=|>|<)\s*\d+)?\s*(?:\{\s*print(?:\s+\$0)?\s*\}\s*)?\1/;

// Patterns that look like debugging (not normal git/npm/ls commands)
const DEBUG_PATTERNS = [
  /node\s+-e\s/,
  /\bsed\s+-n\b/,
  /\btail\s+-n\b/,
  /\bhead\s+-n\b/,
  /\bawk\s+/,
  /\bgrep\s+-c\b/,
  BINARY_RE,
];

// Commands that are ONLY reading a file. Under bypassPermissions the harness
// instructs reading with cat / head / sed -n instead of the Read tool, so these are
// the sanctioned way to look at a file - yet each one incremented the same counter
// whose block message is "Read the file first". A long read-only investigation
// therefore reached BLOCK_THRESHOLD having done nothing wrong, which happened twice
// on 2026-08-29 during the session auditing this very hook.
//
// Exempt means NEUTRAL, not reset: a Bash read does not clear the counter the way
// the Read tool does (guard-files.js calls `reset`). Resetting would make spiral
// detection trivially defeatable under bypass mode - one `cat` between every pair of
// node -e calls and it could never fire again. Not counting a read, while still
// counting genuine debugging commands (node -e, awk, grep -c), keeps the detector
// intact and removes only the false pressure.
function isPureRead(cmd) {
  var nrAwk = NR_ONLY_AWK.test(cmd);
  if (!BASH_READ.test(cmd) && !nrAwk) return false;
  if (BINARY_RE.test(stripQuoted(cmd))) return false;
  // A real debugging verb alongside the read makes it not a pure read.
  if (/node\s+-e\s|\bgrep\s+-c\b/.test(cmd)) return false;
  if (/\bawk\s+/.test(cmd) && !nrAwk) return false;
  // A read piped into a transformer is processing, not reading.
  if (/\|\s*(node|awk|python)/.test(cmd)) return false;
  return true;
}

// Read-churn: the 3rd span of the SAME file. anti-patterns.md has carried this rule
// since 2026-08-27 (threshold lowered 5 -> 3, widened past the Read tool) with nothing
// implementing it, so it never fired - including during the session that violated it
// three times. This is where it becomes real, and it is why exempting reads above does
// not leave `bash-instead-of-read` inert: the advice now fires on churn, which is what
// that entry was re-scoped to mean (qa/error-cache.md Decisions, 2026-08-21).
const CHURN_THRESHOLD = 3;
const CHURN_WINDOW_MS = 30 * 60 * 1000;

// Path-shaped arguments of a read command. Deliberately conservative: a token that
// is not clearly a path is dropped rather than guessed at, because a false churn
// warning on unrelated files is the failure that gets a rule ignored.
function readTargets(cmd) {
  var out = [];
  var toks = cmd.split(/\s+/);
  for (var i = 0; i < toks.length; i++) {
    var t = toks[i].replace(/^[\"\']+|[\"\']+,?$/g, "");
    if (!t || t.charAt(0) === "-") continue;
    if (/^(cat|sed|head|tail|awk|grep|node|bash|cd|echo|ls|then|do|fi|done)$/.test(t)) continue;
    if (/^[0-9]/.test(t)) continue;
    // Must end in a real extension: drops sed ranges, flags, and bare words,
    // so an unparseable command yields no target rather than a wrong one.
    if (!/[\w-]+\.[A-Za-z]{1,6}$/.test(t)) continue;
    out.push(t.split(String.fromCharCode(92)).join("/"));
  }
  return out;
}

// Ensure cache dir exists once at startup
try { fs.mkdirSync(COUNTER_DIR, { recursive: true }); } catch {}

function readCounter() {
  try {
    return JSON.parse(fs.readFileSync(COUNTER_FILE, 'utf8'));
  } catch {
    return { bash_count: 0, fail_count: 0, last_cmd: '' };
  }
}

function writeCounter(data) {
  // A new session's first write clears counters from sessions idle past SESSION_TTL_MS.
  if (COUNTER_FILE !== SHARED_FILE && !fs.existsSync(COUNTER_FILE)) {
    try {
      const now = Date.now();
      for (const f of fs.readdirSync(COUNTER_DIR)) {
        const p = path.join(COUNTER_DIR, f);
        if (now - fs.statSync(p).mtimeMs > SESSION_TTL_MS) fs.unlinkSync(p);
      }
    } catch {}
  }
  fs.writeFileSync(COUNTER_FILE, JSON.stringify(data));
}

function getAdvice(patternId) {
  try {
    const md = fs.readFileSync(ANTI_PATTERNS_FILE, 'utf8');
    const re = new RegExp('## ' + patternId + '[\\s\\S]*?\\*\\*Instead:\\*\\* (.+)', 'm');
    const m = md.match(re);
    return m ? m[1] : '';
  } catch {
    return '';
  }
}

const [,, action, argSession] = process.argv;
useSession(argSession);

if (action === 'reset') {
  const counter = readCounter();
  counter.bash_count = 0;
  counter.last_cmd = '';
  // fail_count NOT reset — Read doesn't fix consecutive failures
  writeCounter(counter);
  process.exit(0);
}

if (action === 'fail-increment') {
  // post-failure.sh pipes solution-recall.js's output in. Plain stdout from this event never
  // reaches the model and post-failure.sh drops stderr, so the saved fix and the spiral warning
  // leave together in one hookSpecificOutput envelope, the only channel that arrives. The
  // FAIL_BLOCK tier warns harder rather than exiting 2: nothing on this path can block.
  let solution = '';
  try { solution = fs.readFileSync(0, 'utf8').trim(); } catch {}
  const counter = readCounter();
  // Consecutive means no other command ran in between. `increment` numbers every shell command
  // in `seq` before it runs, so this failure follows the last one when seq is the same number
  // (no numbered command since: a `node <file>` skips hook.sh and is never numbered) or the next.
  // A success of that unnumbered form between two failures is invisible, so they still count.
  const seq = counter.seq || 0;
  const follows = typeof counter.last_fail_seq === 'number' &&
    (seq === counter.last_fail_seq || seq === counter.last_fail_seq + 1);
  counter.fail_count = follows ? (counter.fail_count || 0) + 1 : 1;
  counter.last_fail_seq = seq;
  let warning = '';
  if (counter.fail_count >= FAIL_BLOCK) {
    warning = '[spiral] ' + counter.fail_count + ' consecutive failures. Stop and diagnose. ' + getAdvice('debugging-spiral');
  } else if (counter.fail_count >= FAIL_WARN) {
    warning = '[spiral] ' + counter.fail_count + ' consecutive failures. Read the error output before retrying.';
  }
  const context = [solution, warning].filter(Boolean).join('\n');
  if (context) {
    process.stdout.write(JSON.stringify({ hookSpecificOutput: {
      hookEventName: "PostToolUseFailure",
      additionalContext: context,
    } }) + '\n');
  }
  writeCounter(counter);
  process.exit(0);
}

if (action === 'increment') {
  // Read command from stdin (hook.sh pipes the full JSON)
  let cmd = '';
  try {
    const d = JSON.parse(fs.readFileSync(0, 'utf8'));
    cmd = (d.tool_input && d.tool_input.command) || '';
    if (!argSession) useSession(d.session_id);
  } catch {
    process.exit(0);
  }

  if (!cmd) process.exit(0);
  // Every command is numbered, debugging or not, so fail-increment can tell a real streak
  // from failures with other commands between them.
  const counter = readCounter();
  counter.seq = (counter.seq || 0) + 1;
  if (!DEBUG_PATTERNS.some(p => p.test(cmd))) { writeCounter(counter); process.exit(0); }

  const pureRead = isPureRead(cmd);

  // Churn accounting runs for every read, whether or not it counts toward the
  // spiral. Entries older than the window are dropped so a file read once an hour
  // apart never accumulates into a false positive.
  if (pureRead) {
    const now = Date.now();
    const seen = counter.reads || {};
    for (const f of Object.keys(seen)) {
      seen[f] = (seen[f] || []).filter(t => now - t < CHURN_WINDOW_MS);
      if (seen[f].length === 0) delete seen[f];
    }
    // One command is one span of each file it names, however often it names it.
    const warnings = [];
    for (const f of new Set(readTargets(cmd))) {
      seen[f] = (seen[f] || []).concat(now);
      if (seen[f].length >= CHURN_THRESHOLD) {
        warnings.push("[read-churn] " + seen[f].length + " spans of " + f + " in this session.");
        seen[f] = [now]; // this span starts the next count: warns on spans 3, 5, 7...
      }
    }
    // stdout, not stderr, and the envelope the other PreToolUse hooks use: a hook that
    // exits 0 has no other channel into model context. ONE envelope per command: Claude
    // Code parses stdout as a single JSON object, so a second one makes the whole output
    // invalid and every warning in it is dropped. Warn-only: the exit code is untouched.
    if (warnings.length) {
      process.stdout.write(JSON.stringify({ hookSpecificOutput: {
        hookEventName: "PreToolUse",
        additionalContext: warnings.join("\n") + " " + getAdvice("read-churn"),
      } }) + "\n");
    }
    counter.reads = seen;
    writeCounter(counter);
    process.exit(0); // neutral: a pure read neither increments nor resets
  }

  counter.bash_count++;
  counter.last_cmd = cmd.slice(0, 100);

  // Binary RE — BLOCK immediately
  if (BINARY_RE.test(stripQuoted(cmd))) {
    const advice = getAdvice('binary-reverse-engineering');
    process.stderr.write('[spiral] BLOCKED: Binary analysis. ' + advice + '\n');
    writeCounter(counter);
    process.exit(2);
  }

  // The blanket bash-instead-of-read advisory that stood here fired on EVERY sed /
  // tail / head, contradicting the bypass-mode instruction to read that way. Pure
  // reads now return above, so it was already unreachable for them; removed rather
  // than left as dead code that reads like a live rule. The entry stays live through
  // the read-churn warning, which targets what it was re-scoped to mean: repeat spans
  // of one file, not a single deliberate read.
  if (counter.bash_count >= BLOCK_THRESHOLD) {
    const advice = getAdvice('debugging-spiral');
    process.stderr.write('[spiral] ' + counter.bash_count + ' debugging commands without a Read. BLOCKED. ' + advice + '\n');
    writeCounter(counter);
    process.exit(2);
  }
  if (counter.bash_count >= WARN_THRESHOLD) {
    // Same channel as read-churn, for the same reason: this tier exits 0, and a hook
    // stderr line is rendered only on exit 2. The two BLOCK tiers above keep stderr.
    process.stdout.write(JSON.stringify({ hookSpecificOutput: {
      hookEventName: "PreToolUse",
      additionalContext: '[spiral] ' + counter.bash_count + ' debugging commands without stepping back. Read the file first.',
    } }) + '\n');
  }
  writeCounter(counter);
  process.exit(0);
}

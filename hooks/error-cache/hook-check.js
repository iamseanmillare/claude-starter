const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const d = JSON.parse(fs.readFileSync(0, 'utf8'));

// Which shell is this command headed for?
//
// Registered under the Bash|PowerShell PreToolUse matcher since 2026-08-27. Before that
// the Bash-only matcher was the ONLY thing keeping this script off other tools, and it
// was doing more work than it looked: measured 2026-08-27, an Edit payload carrying
// `python -c ...` in tool_input.command fired the no-python rule when fed here directly.
// The gate is explicit now so the matcher is defence in depth rather than the mechanism.
//
// Rules in cache.json are written against a specific shell's semantics, so the shell is
// also passed to the match loop below. See the `shells` field there.
const SHELL_BY_TOOL = { Bash: 'bash', PowerShell: 'powershell' };
const shell = SHELL_BY_TOOL[d.tool_name];
if (!shell) process.exit(0);

const cmd = (d.tool_input && d.tool_input.command) || '';
if (cmd === '') process.exit(0);

const cacheFile = path.join(require('os').homedir(), '.claude', 'cache', 'hooks', 'error-cache', 'cache.json');
let cache;
try { cache = JSON.parse(fs.readFileSync(cacheFile, 'utf8')); } catch (e) { process.exit(0); }

const matches = [];
for (const [key, entry] of Object.entries(cache)) {
  if (Boolean(entry.match) === false) continue;
  // `shells` absent = the rule states a machine/platform fact and holds on every shell
  // (no-python, a Node-only preference, is one). An explicit list gates a rule to
  // the shells whose semantics it was written against — bash history expansion does not
  // exist in PowerShell, so `node -e !` there is correct code and must not be blocked.
  if (Array.isArray(entry.shells) && entry.shells.indexOf(shell) === -1) continue;
  try {
    if (new RegExp(entry.match, 'i').test(cmd)) {
      matches.push({ key, fix: entry.fix });
    }
  } catch (e) {}
}

if (matches.length > 0) {
  matches.forEach(m => {
    console.log('[' + m.key + '] ' + m.fix);
  });

  // Trigger log: one line per match — powers false-positive audits via trigger-log.jsonl
  try {
    const logFile = path.join(require('os').homedir(), '.claude', 'cache', 'hooks', 'error-cache', 'trigger-log.jsonl');
    const cmdHash = crypto.createHash('sha256').update(cmd).digest('hex').slice(0, 12);
    const ts = new Date().toISOString();
    // Resolve cwd to project tag via rinnegan/projects.json
    var project = require(path.join(require('os').homedir(), '.claude', 'rinnegan', 'shared', 'detect-project'))() || 'unknown';
    const lines = matches.map(m => JSON.stringify({ ts, rule: m.key, cmd_hash: cmdHash, project: project, shell: shell }));
    fs.appendFileSync(logFile, lines.join('\n') + '\n');

    // Periodic trim when file grows past ~100KB — keep last 500 entries within 30 days
    const stat = fs.statSync(logFile);
    if (stat.size > 100000) {
      const monthAgo = new Date(Date.now() - 30 * 86400000).toISOString();
      const all = fs.readFileSync(logFile, 'utf8').split('\n').filter(l => l.length > 0);
      const kept = all.filter(l => {
        try { return JSON.parse(l).ts >= monthAgo; } catch { return false; }
      }).slice(-500);
      const tail = kept.length > 0 ? '\n' : '';
      fs.writeFileSync(logFile, kept.join('\n') + tail);
    }
  } catch (e) {}
}

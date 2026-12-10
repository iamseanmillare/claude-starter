#!/usr/bin/env node
// Check hooks/ scripts against guard-files.js SELF_MOD_PATTERNS, both directions:
//   UNPROTECTED = a real hook script missing from the list
//   STALE       = a list entry whose target file no longer exists
//   BROKEN      = this check could not run at all
//   CHECKED     = the check finished; printed on every completed run, findings or not
//
// BROKEN exists because the other two report by PRINTING, and a clean run prints
// nothing - so a crash, a missing guard-files.js, or a renamed SELF_MOD_PATTERNS each
// produced output byte-identical to "everything is fine" (measured: all three exit 0
// with 0 bytes, same as healthy). This is the only automated proof that the guard
// infrastructure still protects itself, and under bypassPermissions there is no
// permission prompt behind the guards, so silence could not stay ambiguous.
// CHECKED closes the last silent route: an emptied file, or one whose check never
// reaches the end, still exits 0 with 0 bytes. session-notify.sh treats a run with
// neither CHECKED nor BROKEN as no verdict.
const fs = require('fs');
const path = require('path');
const HOME = require('os').homedir();

const broken = (reason) => { console.log('BROKEN\t' + reason); process.exit(0); };

try {
  let guard;
  try {
    guard = fs.readFileSync(path.join(HOME, '.claude/hooks/guard-files.js'), 'utf8');
  } catch (e) {
    broken('cannot read guard-files.js: ' + e.message);
  }

  const pm = guard.match(/SELF_MOD_PATTERNS\s*=\s*\[([\s\S]*?)\]/);
  if (!pm) broken('SELF_MOD_PATTERNS not found in guard-files.js - renamed or removed');

  const entries = [];
  for (const m of pm[1].matchAll(/'([^']+)'/g)) entries.push(m[1]);
  if (entries.length === 0) broken('SELF_MOD_PATTERNS parsed to 0 entries');
  const guarded = new Set(entries);

  const allScripts = [];
  const walk = (dir, prefix) => {
    try {
      for (const item of fs.readdirSync(dir, { withFileTypes: true })) {
        if (item.isDirectory()) walk(path.join(dir, item.name), prefix + item.name + '/');
        // *.test.js is NOT excluded: a test suite is guard infrastructure too (the three
        // guard suites were always listed), and excluding them here made the UNPROTECTED
        // direction blind to exactly the files that prove the guards still work.
        else if (item.name.endsWith('.sh') || item.name.endsWith('.js'))
          allScripts.push(prefix + item.name);
      }
    } catch {}
  };
  walk(path.join(HOME, '.claude/hooks'), '');
  // Same shape as the sweep's empty-discovery guard in session-notify.sh: hooks/ always
  // holds scripts, so an empty walk means the walk failed - and an empty list makes
  // `unprotected` empty too, i.e. a clean report drawn from nothing.
  if (allScripts.length === 0) broken('hooks/ walk returned 0 scripts');

  const unprotected = allScripts.filter(f => !guarded.has('/.claude/hooks/' + f));
  const stale = entries.filter(e => !fs.existsSync(path.join(HOME, e)));

  if (unprotected.length) console.log('UNPROTECTED\t' + unprotected.join(', '));
  if (stale.length) console.log('STALE\t' + stale.join(', '));
  console.log('CHECKED\t' + allScripts.length + ' scripts, ' + entries.length + ' entries');
} catch (e) {
  broken('crashed: ' + e.message);
}

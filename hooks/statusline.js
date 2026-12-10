#!/usr/bin/env node
var fs = require('fs');
var os = require('os');
var path = require('path');
var cp = require('child_process');

var HOME = os.homedir();
var CACHE_DIR = path.join(HOME, '.claude', 'cache', 'statusline');
try { fs.mkdirSync(CACHE_DIR, { recursive: true }); } catch (e) {}

var blue = '\x1b[38;2;0;153;255m';
var orange = '\x1b[38;2;255;176;85m';
var green = '\x1b[38;2;0;175;80m';
var cyan = '\x1b[38;2;86;182;194m';
var red = '\x1b[38;2;255;85;85m';
var yellow = '\x1b[38;2;230;200;0m';
var white = '\x1b[38;2;220;220;220m';
var magenta = '\x1b[38;2;180;140;255m';
var dim = '\x1b[2m';
var reset = '\x1b[0m';
var sep = ' ' + dim + '│' + reset + ' ';

function colorForPct(pct) {
  if (pct >= 90) return red;
  if (pct >= 70) return yellow;
  if (pct >= 50) return orange;
  return green;
}

function buildBar(pct, width) {
  pct = Math.max(0, Math.min(100, pct || 0));
  var filled = Math.floor(pct * width / 100);
  var empty = width - filled;
  var c = colorForPct(pct);
  var f = ''; for (var i = 0; i < filled; i++) f += '●';
  var e = ''; for (var j = 0; j < empty; j++) e += '○';
  return c + f + dim + e + reset;
}

function formatResetTime(iso, style) {
  if (!iso || iso === 'null') return '';
  var d = new Date(iso);
  if (isNaN(d.getTime())) return '';
  var days = ['Sun','Mon','Tue','Wed','Thu','Fri','Sat'];
  var months = ['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'];
  var dn = days[d.getDay()], mo = months[d.getMonth()], dt = d.getDate();
  var h = d.getHours(), mm = String(d.getMinutes()).padStart(2, '0');
  var ap = h >= 12 ? 'pm' : 'am';
  h = h % 12 || 12;
  var t = h + ':' + mm + ap;
  if (style === 'time') return dn + ', ' + t;
  if (style === 'datetime') return dn + ', ' + mo + ' ' + dt + ', ' + t;
  return dn + ', ' + mo + ' ' + dt;
}

function getOAuthToken() {
  if (process.env.CLAUDE_CODE_OAUTH_TOKEN) return process.env.CLAUDE_CODE_OAUTH_TOKEN;
  try {
    var creds = JSON.parse(fs.readFileSync(path.join(HOME, '.claude', '.credentials.json'), 'utf8'));
    var tok = creds && creds.claudeAiOauth && creds.claudeAiOauth.accessToken;
    if (tok && tok !== 'null') return tok;
  } catch (e) {}
  return '';
}

function run(cmd, args) {
  var r = cp.spawnSync(cmd, args, { encoding: 'utf8', timeout: 6000, windowsHide: true, stdio: ['pipe','pipe','pipe'] });
  return (r.stdout || '').trim();
}

function cachedExec(cacheFile, maxAge, fetchFn) {
  try {
    var st = fs.statSync(cacheFile);
    if ((Date.now() - st.mtimeMs) / 1000 < maxAge) {
      return JSON.parse(fs.readFileSync(cacheFile, 'utf8'));
    }
  } catch (e) {}
  var data = fetchFn();
  if (data) {
    try { fs.writeFileSync(cacheFile, JSON.stringify(data)); } catch (e) {}
  } else {
    try { data = JSON.parse(fs.readFileSync(cacheFile, 'utf8')); } catch (e) {}
  }
  return data;
}

// ── Read stdin ──
var input = '';
try { input = fs.readFileSync(0, 'utf8'); } catch (e) {}
if (!input) { process.stdout.write('Claude'); process.exit(0); }

var parsed;
try { parsed = JSON.parse(input); } catch (e) {
  process.stdout.write('Claude'); process.exit(0);
}

// ── Routing ──
var hasCCFields = parsed.context_window != null || parsed.model != null;
if (!hasCCFields) {
  process.stdout.write('Claude');
  process.exit(0);
}

// ── Extract data (single parse, no jq) ──
var modelName = (parsed.model && parsed.model.display_name) || 'Claude';
// Cache live model (incl. per-session /model override) for runtime-meta.js.
// Never persist a synthetic payload: smoke.js renders this hook with a mock model
// to test that it renders at all, and that fixture would otherwise overwrite the
// live cache that runtime-meta.js (and therefore /digest) reads as ground truth.
var isSyntheticSession = /^smoke-/.test(String(parsed.session_id || ''));
try { if (parsed.model && parsed.model.id && !isSyntheticSession) fs.writeFileSync(path.join(CACHE_DIR, 'current-model.json'), JSON.stringify({ id: parsed.model.id, display_name: parsed.model.display_name || '' })); } catch (e) {}
var ctxWin = parsed.context_window || {};
var size = ctxWin.context_window_size || 200000;
if (size === 0) size = 200000;
var usage = ctxWin.current_usage || {};
var current = (usage.input_tokens || 0) + (usage.cache_creation_input_tokens || 0) + (usage.cache_read_input_tokens || 0);

var pctUsed = 0;
var pctDirect = ctxWin.used_percentage;
if (pctDirect && pctDirect !== 0 && pctDirect !== 'null') {
  pctUsed = Math.round(Number(pctDirect));
} else if (size > 0) {
  pctUsed = Math.floor(current * 100 / size);
}

function effortFromTokens(raw) {
  var t = parseInt(raw, 10);
  if (isNaN(t)) return null;
  if (t <= 0) return 'off';
  if (t >= 31999) return 'xhigh';
  if (t >= 16000) return 'high';
  if (t >= 8000) return 'medium';
  return 'low';
}
var effort = null;
// 1. Live session env (MAX_THINKING_TOKENS, incl. per-project .claude settings)
effort = effortFromTokens(process.env.MAX_THINKING_TOKENS);
// 2. Current project's .claude settings (local overrides shared)
if (!effort) {
  var efCwd = (parsed && parsed.cwd) ? parsed.cwd : process.cwd();
  ['settings.local.json', 'settings.json'].forEach(function(fn) {
    if (effort) return;
    try {
      var pj = JSON.parse(fs.readFileSync(path.join(efCwd, '.claude', fn), 'utf8'));
      if (pj && pj.env && pj.env.MAX_THINKING_TOKENS != null) {
        effort = effortFromTokens(pj.env.MAX_THINKING_TOKENS);
      }
    } catch (e) {}
  });
}
// 3. Global user default (effortLevel field, 30s cached)
if (!effort) {
  var effortCacheFile = path.join(CACHE_DIR, 'effort.txt');
  var effortCacheFresh = false;
  try {
    var efSt = fs.statSync(effortCacheFile);
    if ((Date.now() - efSt.mtimeMs) / 1000 < 30) {
      effort = fs.readFileSync(effortCacheFile, 'utf8').trim() || null;
      effortCacheFresh = true;
    }
  } catch (e) {}
  if (!effortCacheFresh) {
    try {
      var gs = JSON.parse(fs.readFileSync(path.join(HOME, '.claude', 'settings.json'), 'utf8'));
      // /effort saves per model under modelSettings[id]; top-level effortLevel is the fallback
      var ms = gs.modelSettings && parsed.model && gs.modelSettings[parsed.model.id];
      effort = (ms && ms.effortLevel) || gs.effortLevel || 'default';
      fs.writeFileSync(effortCacheFile, effort);
    } catch (e2) {}
  }
}
if (!effort) effort = 'default';

// ── Git ──
var cwd = parsed.cwd || process.cwd();
var dirname = path.basename(cwd);
var gitBranch = '', gitDirty = '';
try {
  var isGit = run('git', ['-C', cwd, 'rev-parse', '--is-inside-work-tree']);
  if (isGit === 'true') {
    gitBranch = run('git', ['-C', cwd, 'symbolic-ref', '--short', 'HEAD']);
    var porcelain = run('git', ['-C', cwd, 'status', '--porcelain']);
    if (porcelain) gitDirty = '*';
  }
} catch (e) {}

// ── Session duration ──
var sessionDuration = '';
var sessionStart = parsed.session && parsed.session.start_time;
if (sessionStart) {
  var startMs = new Date(sessionStart).getTime();
  if (!isNaN(startMs)) {
    var elapsed = Math.floor((Date.now() - startMs) / 1000);
    if (elapsed >= 3600) sessionDuration = Math.floor(elapsed / 3600) + 'h' + Math.floor((elapsed % 3600) / 60) + 'm';
    else if (elapsed >= 60) sessionDuration = Math.floor(elapsed / 60) + 'm';
    else sessionDuration = elapsed + 's';
  }
}

// ── Line 1 ──
var line1 = blue + modelName + reset;
line1 += sep + colorForPct(pctUsed) + pctUsed + '%' + reset;
line1 += sep + cyan + dirname + reset;
if (gitBranch) line1 += ' ' + green + '(' + gitBranch + red + gitDirty + green + ')' + reset;
if (sessionDuration) line1 += sep + white + sessionDuration + reset;
switch (effort) {
  case 'xhigh': line1 += sep + magenta + '● ' + effort + reset; break;
case 'high': line1 += sep + magenta + '● ' + effort + reset; break;
  case 'medium': line1 += sep + dim + '◑ ' + effort + reset; break;
  case 'low': line1 += sep + dim + '◔ ' + effort + reset; break;
  default: line1 += sep + dim + '◑ ' + effort + reset; break;
}

// ── Server line (Linux only: reads /proc) ──
var serverLine = '';
if (process.platform === 'linux') {
  try {
    var dk = fs.statfsSync('/');
    var dkTotal = dk.blocks * dk.bsize;
    var dkPct = (dk.blocks - dk.bfree) * 100 / dk.blocks;
    var mem = fs.readFileSync('/proc/meminfo', 'utf8');
    var memTotal = Number(/MemTotal:\s+(\d+)/.exec(mem)[1]);
    var memPct = Math.round((memTotal - Number(/MemAvailable:\s+(\d+)/.exec(mem)[1])) * 100 / memTotal);
    var procCount = fs.readdirSync('/proc').filter(function(f) { return /^\d+$/.test(f); }).length;
    serverLine = colorForPct(dkPct) + dkPct.toFixed(1) + '%' + reset + ' ' + dim + 'of' + reset + ' ' + white + (dkTotal / 1073741824).toFixed(2) + 'GB' + reset
      + sep + white + 'Memory: ' + reset + colorForPct(memPct) + memPct + '%' + reset
      + sep + white + 'Processes: ' + procCount + reset;
  } catch (e) {}
}

// ── Alerts ──
var alertLine = '';
try {
  var alertData = JSON.parse(fs.readFileSync(path.join(HOME, '.claude', 'cache', 'skills', 'session-hook', 'session-alerts.json'), 'utf8'));
  var alerts = alertData.alerts || [];
  if (alerts.length > 0) {
    var parts = [];
    for (var ai = 0; ai < alerts.length; ai++) {
      var item = alerts[ai];
      if (item.indexOf('Uncommitted:') === 0) {
        var body = item.slice('Uncommitted: '.length);
        var entries = body.split(',').map(function(e) { return e.trim(); }).filter(Boolean);
        var aline = '  ' + yellow + '●' + reset + ' ' + white + 'Uncommitted: ' + reset;
        var count = 0, perLine = 2;
        for (var ei = 0; ei < entries.length; ei++) {
          if (count > 0 && count === perLine) { aline += '\n    '; perLine += 3; }
          else if (count > 0) aline += ', ';
          aline += white + entries[ei] + reset;
          count++;
        }
        parts.push(aline);
      } else {
        parts.push('  ' + yellow + '●' + reset + ' ' + white + item + reset);
      }
    }
    alertLine = parts.join('\n');
  }
} catch (e) {}

// ── SessionStart liveness ──
// session-notify.sh stamps last-run.txt unconditionally as its first act. Nothing
// else can notice that script died: it is both the per-session preflight and the
// host of the uncommitted-work alert, so a silent death removes the check AND the
// nudge that would have surfaced it. Two distinct failures, two readings:
//
//   STOPPED - last-run.txt exists and has gone cold. 12h threshold, a false-alarm
//     budget rather than a detection target (a session living past 12h trips it).
//
//   NEVER RAN - last-run.txt is absent. Undecidable on its own: a fresh install and
//     a hook that has never once fired leave identical evidence, which is why absence
//     was deliberately silent before. first-seen.txt resolves it by measuring the
//     MACHINE instead of the hook - the statusline renders constantly and lives
//     outside the SessionStart chain, so its own first render is an independent
//     clock, and a full day of rendering with no pulse at all cannot be a fresh
//     install. Written here rather than by setup.sh, which is not guaranteed to run
//     on an existing machine - the marker would then be missing exactly where it is
//     needed. Rejected: comparing session_id, which flashes a false warning on any
//     render that beats SessionStart (qa/hooks.md Decisions).
if (!isSyntheticSession) {
  var lastRun = 0;
  try { lastRun = parseInt(fs.readFileSync(path.join(HOME, '.claude', 'cache', 'skills', 'session-hook', 'last-run.txt'), 'utf8').trim(), 10) || 0; } catch (e) {}

  var firstSeenFile = path.join(CACHE_DIR, 'first-seen.txt');
  var firstSeen = 0;
  try { firstSeen = parseInt(fs.readFileSync(firstSeenFile, 'utf8').trim(), 10) || 0; } catch (e) {}
  if (firstSeen === 0) {
    firstSeen = Math.floor(Date.now() / 1000);
    try { fs.writeFileSync(firstSeenFile, String(firstSeen)); } catch (e) {}
  }

  try {
    var snWarn = '';
    if (lastRun) {
      var snAgeH = Math.floor((Date.now() / 1000 - lastRun) / 3600);
      if (snAgeH >= 12) snWarn = 'session-notify stale ' + snAgeH + 'h - SessionStart checks not running';
    } else if (Math.floor((Date.now() / 1000 - firstSeen) / 3600) >= 24) {
      snWarn = 'session-notify has never run - SessionStart hook not firing';
    }
    if (snWarn) {
      var snLine = '  ' + red + '●' + reset + ' ' + white + snWarn + reset;
      alertLine = alertLine ? alertLine + '\n' + snLine : snLine;
    }
  } catch (e) {}

}

// ── Usage API (cached 60s) ──
var usageData = cachedExec(path.join(CACHE_DIR, 'usage-cache.json'), 60, function() {
  var token = getOAuthToken();
  if (!token) return null;
  var ccVer = 'unknown';
  try { ccVer = fs.readFileSync(path.join(HOME, '.claude', 'cache', 'skills', 'session-hook', 'cc-seen-version.txt'), 'utf8').trim(); } catch (e) {}
  var raw = run('curl', ['-s', '--max-time', '5',
    '-H', 'Accept: application/json', '-H', 'Content-Type: application/json',
    '-H', 'Authorization: Bearer ' + token,
    '-H', 'anthropic-beta: oauth-2025-04-20',
    '-H', 'User-Agent: claude-code/' + ccVer,
    'https://api.anthropic.com/api/oauth/usage']);
  try {
    var p = JSON.parse(raw);
    return p.five_hour ? p : null;
  } catch (e) { return null; }
});

var rateLines = '';
if (usageData && usageData.five_hour) {
  var bw = 10;
  var fhPct = Math.round(usageData.five_hour.utilization || 0);
  var fhRemaining = '';
  if (usageData.five_hour.resets_at) {
    var fhDiff = Math.floor(new Date(usageData.five_hour.resets_at).getTime() / 1000 - Date.now() / 1000);
    if (fhDiff > 0) {
      var fhH = Math.floor(fhDiff / 3600), fhM = Math.floor((fhDiff % 3600) / 60);
      fhRemaining = fhH > 0 ? fhH + 'h ' + fhM + 'm' : fhM + 'm';
    }
  }
  rateLines = white + 'current' + reset + ' ' + buildBar(fhPct, bw) + ' ' + colorForPct(fhPct) + String(fhPct).padStart(3) + '%' + reset + ' ' + dim + 'resets in' + reset + ' ' + white + fhRemaining + reset;

  if (usageData.seven_day) {
    var sdPct = Math.round(usageData.seven_day.utilization || 0);
    var sdReset = formatResetTime(usageData.seven_day.resets_at, 'datetime');
    rateLines += '\n' + white + 'weekly' + reset + '  ' + buildBar(sdPct, bw) + ' ' + colorForPct(sdPct) + String(sdPct).padStart(3) + '%' + reset + ' ' + dim + 'resets' + reset + ' ' + white + sdReset + reset;
  }
}

// ── Systems check ──
// Two readings, not one. The stamp COUNT proves the steps that ran exited 0; the
// sentinel dir's MTIME proves the chain ran at all. rinnegan-session.sh clears and
// recreates this dir at step 0 of every run, so its mtime IS that run's timestamp.
// Without the age read, last session's stamps are still on disk and still count, so a
// hook that simply stopped being invoked renders "Systems OK N/N" forever - the same
// blind spot last-run.txt closes for session-notify.sh, which is why the 12h threshold
// matches it (a false-alarm budget, not a detection target: a session living past 12h
// trips both, accepted there and accepted here).
// expected === 0 is its own signal, not a blank. expected.txt is written on the chain's
// LAST line, so a mid-chain kill leaves the dir cleared and the file absent - and the old
// `expected > 0` guard on BOTH branches made that case render nothing at all, which on a
// statusline is indistinguishable from not looking. That was the 2026-09-08 shape: killed
// by its own hook timeout, 5 stamps on disk, no expected.txt, only a smoke test noticed.
// Silent when the dir is absent entirely - that is a fresh install, not a regression, same
// call as the last-run.txt liveness read above.
var sysLine = '';
var sentinelDir = path.join(HOME, '.claude', 'cache', 'rinnegan', 'sentinels');
try {
  var sentinelAgeMs = Date.now() - fs.statSync(sentinelDir).mtimeMs;
  var sentinelAgeH = Math.floor(sentinelAgeMs / 3600000);
  // A missing expected.txt is only a death once the chain's own timeout has passed; before
  // that it is a run in progress. Read from settings.json so the two cannot drift (60s is
  // CC's default hook timeout). Every stamp bumps the dir mtime, so a chain stalled on one
  // step past this window has been killed by then anyway.
  var chainTimeoutMs = 60000;
  try {
    (JSON.parse(fs.readFileSync(path.join(HOME, '.claude', 'settings.json'), 'utf8')).hooks.SessionStart || []).forEach(function(m) {
      (m.hooks || []).forEach(function(h) { if (/rinnegan-session\.sh/.test(h.command) && h.timeout) chainTimeoutMs = h.timeout * 1000; });
    });
  } catch (e) {}
  var stamps = fs.readdirSync(sentinelDir).filter(function(f) { return f.endsWith('.stamp'); });
  var stampCount = stamps.length;
  var expected = 0;
  try { expected = parseInt(fs.readFileSync(path.join(sentinelDir, 'expected.txt'), 'utf8').trim()) || 0; } catch (e) {}
  var healthScore = 0;
  try { healthScore = JSON.parse(fs.readFileSync(path.join(HOME, '.claude', 'cache', 'rinnegan', 'lint.json'), 'utf8')).score || 0; } catch (e) {}

  if (sentinelAgeH >= 12) {
    sysLine = red + 'Systems STALE' + reset + ' ' + dim + '>' + reset + ' ' + white + sentinelAgeH + 'h' + reset + ' ' + dim + '(rinnegan-session not running)' + reset;
  } else if (expected === 0 && sentinelAgeMs < chainTimeoutMs) {
    sysLine = dim + 'Systems … > starting' + reset;
  } else if (expected === 0) {
    sysLine = yellow + 'Systems WARN' + reset + ' ' + dim + '>' + reset + ' ' + red + 'board missing' + reset + ' ' + dim + '(rinnegan-session died mid-chain)' + reset;
  } else if (stampCount >= expected) {
    sysLine = green + 'Systems OK' + reset + ' ' + dim + '>' + reset + ' ' + white + stampCount + '/' + expected + reset + ' ' + dim + '|' + reset + ' ' + white + healthScore + '/100' + reset;
  } else {
    var baseNames = [];
    try {
      var shSrc = fs.readFileSync(path.join(HOME, '.claude', 'hooks', 'rinnegan-session.sh'), 'utf8');
      var stampRe = /touch "\$SENTINEL_DIR\/([a-z-]+)\.stamp"/g, sm;
      while ((sm = stampRe.exec(shSrc))) baseNames.push(sm[1]);
    } catch (e) {}
    var stampSet = {};
    stamps.forEach(function(f) { stampSet[f.replace('.stamp', '')] = true; });
    var missing = baseNames.filter(function(n) { return !stampSet[n]; }).join(', ');
    sysLine = yellow + 'Systems WARN' + reset + ' ' + dim + '>' + reset + ' ' + red + stampCount + '/' + expected + reset + ' ' + dim + '(' + reset + red + missing + reset + dim + ')' + reset + ' ' + dim + '|' + reset + ' ' + white + healthScore + '/100' + reset;
  }
} catch (e) {}

// ── Output ──
process.stdout.write(line1);
if (serverLine) process.stdout.write('\n' + serverLine);
if (rateLines) process.stdout.write('\n\n' + rateLines);
if (alertLine) process.stdout.write('\n' + alertLine);
if (sysLine) process.stdout.write('\n' + sysLine);

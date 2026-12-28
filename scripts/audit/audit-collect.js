#!/usr/bin/env node
// audit-collect.js — Collects directory-map, call-graph and health-check data.
// Replaces multiple file reads + bash calls with a single JSON output.
//
// Usage:
//   node audit-collect.js [--modules 1g,1l,...]

const fs = require('fs');
const path = require('path');
const { execSync, execFileSync } = require('child_process');

// --- Config ---
const HOME = process.env.HOME || process.env.USERPROFILE;
const GIT_TIMEOUT_MS = 5000; // gitIgnored(): one git call per map module

// Every module a bare run executes. A module registered below but
// missing from this list still works via `--modules <id>` and is therefore easy to
// believe is running when it is not: 1n was wired into the commit-time check (which
// passes --modules explicitly) but omitted here for one commit, so the weekly audit
// — the backstop — was blind to it. Adding a module means adding it in BOTH places.
const ALL_MODULES = ['1g', '1j', '1k', '1l', '1m', '1n', '1o', '1p', '1q', '1r'];

// --- Args ---
const args = process.argv.slice(2);
const flagVal = (name) => {
  const i = args.indexOf(`--${name}`);
  return i !== -1 && i + 1 < args.length ? args[i + 1] : null;
};

const modulesArg = flagVal('modules');
const selectedModules = modulesArg ? modulesArg.split(',') : ALL_MODULES;

// --- Helpers ---
function resolvePath(p) {
  if (p.startsWith('~/')) return path.join(HOME, p.slice(2));
  if (p.startsWith('~\\')) return path.join(HOME, p.slice(2));
  return p;
}

function readFileSafe(p) {
  try { return fs.readFileSync(resolvePath(p), 'utf8'); } catch { return null; }
}

function fileExists(p) {
  try { return fs.existsSync(resolvePath(p)); } catch { return false; }
}

// The paths (relative to ~/.claude; a folder ends in /) that git ignores. A map entry git
// ignores is machine-only, so a fresh clone lacks it and its absence is not drift. A failed
// git call ignores nothing, so the check can only warn more, never hide a finding.
function gitIgnored(rels) {
  if (rels.length === 0) return new Set();
  let out = '';
  try { out = execFileSync('git', ['-C', resolvePath('~/.claude'), 'check-ignore', '--', ...rels], { encoding: 'utf8', timeout: GIT_TIMEOUT_MS }); }
  catch (e) { out = typeof e.stdout === 'string' ? e.stdout : ''; } // exit 1: none ignored
  return new Set(out.split('\n').filter(Boolean));
}

function execSafe(cmd, opts = {}) {
  try {
    return execSync(cmd, { encoding: 'utf8', timeout: 10000, stdio: ['pipe', 'pipe', 'pipe'], ...opts }).trim();
  } catch { return ''; }
}

// Generated data wearing a source extension. `rinnegan/graph-data.js` is 1.4MB of
// JSON on two lines; scanning it as source produced 88 false 1k findings in one run
// (URL fragments and prose inside entry text parsing as command refs) and one false
// 1n no-caller, because nothing "invokes" a data file.
//
// Keyed on SHAPE, not on a filename list: a list of known generated files goes stale
// the moment another one is added, which is the failure mode this audit exists to
// catch. Hand-written source does not have 2000-character lines; generated blobs do.
function isGeneratedData(content) {
  if (!content || content.length < 20000) return false;
  for (const line of content.split('\n')) if (line.length > 2000) return true;
  return false;
}

// --- Module 1g: Directory Map Check ---
function collectDirectoryMap() {
  const content = readFileSafe('~/.claude/INDEX.md');
  if (!content) return { mapFindings: [], error: 'INDEX.md not found' };

  const findings = [];
  const claudeDir = resolvePath('~/.claude');

  // Documented local-only dirs/files from INDEX.md tables
  const documentedDirs = new Set(['cache']); // cache/ is in gitignored table
  const documentedFiles = new Set();
  const documentedGlobs = []; // glob patterns like *-cache.json

  // Parse table rows from both "Local-only directories" and "Gitignored transient data"
  const tableRegex = /### (?:Local-only directories|Gitignored transient data)[^\n]*\n\n\|[^\n]+\n\|[-| ]+\n([\s\S]*?)(?=\n\n)/g;
  let tableMatch;
  while ((tableMatch = tableRegex.exec(content)) !== null) {
    for (const row of tableMatch[1].split('\n')) {
      if (!row.includes('|')) continue;
      const firstCol = row.split('|')[1];
      if (!firstCol) continue;
      const entries = firstCol.match(/`([^`]+)`/g);
      if (!entries) continue;
      for (const e of entries) {
        const name = e.replace(/`/g, '').trim();
        if (name.includes('*')) {
          documentedGlobs.push(name);
        } else if (name.endsWith('/')) {
          documentedDirs.add(name.replace(/\/$/, ''));
        } else if (name.includes('.')) {
          documentedFiles.add(name);
        }
      }
    }
  }

  // Convert glob patterns to a match function
  const matchesDocGlob = (filename) => {
    return documentedGlobs.some(glob => {
      const stripped = glob.replace(/^\*\*\//, '').replace(/\*/g, '.*');
      return new RegExp('^' + stripped + '$').test(filename);
    });
  };

  // Parse tree diagram for top-level dirs/files only (direct children of ~/.claude/)
  const treeLines = content.split('\n');
  let inTree = false;
  const documentedSkills = new Set();
  let inSkills = false;
  for (const line of treeLines) {
    if (/~\/\.claude\//.test(line) && !inTree) { inTree = true; continue; }
    if (inTree) {
      if (/^```/.test(line)) { inTree = false; continue; }
      // Top-level entries start with ├── or └── (no │ prefix = first indent level)
      const topMatch = line.match(/^[├└]──\s+([\w.-]+(?:\/)?)/);
      if (topMatch) {
        const name = topMatch[1];
        if (name.endsWith('/')) {
          documentedDirs.add(name.replace(/\/$/, ''));
        } else if (name.includes('.')) {
          documentedFiles.add(name);
        }
      }
      // Skills subdirectories (nested under skills/)
      if (/[├└]──\s+skills\//.test(line)) { inSkills = true; continue; }
      if (inSkills) {
        const m = line.match(/[├└]──\s+([\w.-]+)\//); // dots allowed: Claude Code's skills/.trash/ is listed in the tree
        if (m) {
          documentedSkills.add(m[1]);
          if (line.includes('└──')) inSkills = false;
        } else if (!/│/.test(line)) {
          inSkills = false;
        }
      }
    }
  }

  // Parse the hooks/ subtree. The top-level pass above only reads first-indent
  // entries, so every nested line was previously unverified — INDEX.md could drop
  // a hook and 1g would still report clean. One level of subdirs is enough:
  // hooks/error-cache/ is the only one, and the parser generalises if another lands.
  const documentedHookFiles = new Set();
  let inHooks = false;
  let hookSubdir = '';
  for (const line of treeLines) {
    if (/^[├└]──\s+hooks\//.test(line)) { inHooks = true; hookSubdir = ''; continue; }
    if (!inHooks) continue;
    // Any first-indent entry (or the closing fence) ends the subtree.
    if (/^[├└]──/.test(line) || /^```/.test(line)) { inHooks = false; continue; }
    const hookMatch = line.match(/^│(\s*)[├└]──\s+([\w.-]+)(\/?)/);
    if (!hookMatch) continue;
    // `│` + 3 spaces = direct child of hooks/; `│` + 7 = child of a subdir.
    const isDirectChild = hookMatch[1].length <= 4;
    if (hookMatch[3] === '/') { if (isDirectChild) hookSubdir = hookMatch[2] + '/'; continue; }
    documentedHookFiles.add((isDirectChild ? '' : hookSubdir) + hookMatch[2]);
  }

  // Parse CC-runtime dirs (may span next line after header). These are gitignored
  // + created on demand, so track them separately to exempt from the map->disk
  // existence check below — their absence is expected, not drift.
  const runtimeDirs = new Set();
  const runtimeIdx = treeLines.findIndex(l => /CC-runtime/.test(l));
  if (runtimeIdx >= 0) {
    // Collect lines from the runtime header until we hit a blank line or new section
    const runtimeBlock = treeLines.slice(runtimeIdx, runtimeIdx + 3).join(' ');
    const backtickMatches = runtimeBlock.match(/`([^`]+)`/g) || [];
    for (const bt of backtickMatches) {
      const items = bt.replace(/`/g, '').split(/\s+/);
      for (const item of items) {
        if (!item || item === '+') continue;
        if (item.includes('*')) documentedGlobs.push(item);
        else if (item.endsWith('/')) { const d = item.replace(/\/$/, ''); documentedDirs.add(d); runtimeDirs.add(d); }
        else if (item.includes('.')) documentedFiles.add(item);
      }
    }
  }

  // Actual local-only items in ~/.claude/
  try {
    for (const item of fs.readdirSync(claudeDir, { withFileTypes: true })) {
      const fullPath = path.join(claudeDir, item.name);
      try { if (fs.lstatSync(fullPath).isSymbolicLink()) continue; } catch { continue; }
      if (item.name.startsWith('.')) continue;

      if (item.isDirectory()) {
        if (!documentedDirs.has(item.name) && !matchesDocGlob(item.name)) {
          findings.push({ entry: item.name + '/', inMap: false, onDisk: true, status: 'MISSING_FROM_MAP' });
        }
      } else {
        if (item.name.endsWith('.jsonl')) continue;
        if (item.name.includes('.backup.')) continue;
        if (!documentedFiles.has(item.name) && !matchesDocGlob(item.name)) {
          findings.push({ entry: item.name, inMap: false, onDisk: true, status: 'MISSING_FROM_MAP' });
        }
      }
    }
  } catch {}

  // Documented → disk check
  // image-cache + all CC-runtime dirs are created on demand and gitignored: their
  // absence is normal, not drift, so skip them in the map->disk existence check.
  // Without this, a transient dir flip-flops between MISSING_FROM_MAP (present,
  // unlisted) and STALE_IN_MAP (listed, absent) — no list state can satisfy both.
  const transientDirs = new Set(['image-cache', ...runtimeDirs]);
  const absent = [
    ...[...documentedDirs].filter(d => !transientDirs.has(d)).map(d => d + '/'),
    ...[...documentedFiles].filter(f => !f.startsWith('.')),
  ].filter(e => !fileExists(path.join(claudeDir, e)));
  const ignored = gitIgnored(absent);
  for (const e of absent) {
    if (!ignored.has(e)) findings.push({ entry: e, inMap: true, onDisk: false, status: 'STALE_IN_MAP' });
  }

  // Skills subdirs
  try {
    const skillsDir = path.join(claudeDir, 'skills');
    const actual = fs.readdirSync(skillsDir, { withFileTypes: true })
      .filter(d => d.isDirectory()).map(d => d.name);
    for (const s of actual) {
      if (documentedSkills.size > 0 && !documentedSkills.has(s)) {
        findings.push({ entry: 'skills/' + s + '/', inMap: false, onDisk: true, status: 'MISSING_FROM_MAP' });
      }
    }
    const goneSkills = [...documentedSkills].filter(s => !fs.existsSync(path.join(skillsDir, s))).map(s => 'skills/' + s + '/');
    const ignoredSkills = gitIgnored(goneSkills);
    for (const e of goneSkills) {
      if (!ignoredSkills.has(e)) findings.push({ entry: e, inMap: true, onDisk: false, status: 'STALE_IN_MAP' });
    }
  } catch {}

  // Hooks subtree: same bidirectional set-difference as skills/ above.
  try {
    const hooksDir = path.join(claudeDir, 'hooks');
    const hooksOnDisk = new Set();
    const collectHooks = (dir, prefix) => {
      for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
        if (e.name.startsWith('.')) continue;
        if (e.isDirectory()) { collectHooks(path.join(dir, e.name), prefix + e.name + '/'); continue; }
        if (!/\.(js|sh|md)$/.test(e.name)) continue;
        hooksOnDisk.add(prefix + e.name);
      }
    };
    collectHooks(hooksDir, '');
    for (const f of hooksOnDisk) {
      if (!documentedHookFiles.has(f)) {
        findings.push({ entry: 'hooks/' + f, inMap: false, onDisk: true, status: 'MISSING_FROM_MAP' });
      }
    }
    for (const f of documentedHookFiles) {
      if (!hooksOnDisk.has(f)) {
        findings.push({ entry: 'hooks/' + f, inMap: true, onDisk: false, status: 'STALE_IN_MAP' });
      }
    }
  } catch {}

  return { mapFindings: findings };
}

// --- Module 1l: QA Index Map Check ---
// Diffs each INDEX.md's module list against the specs on disk beside it. A spec that
// outgrew one file is a folder with its own INDEX.md, listed in its parent as
// `[name](name/INDEX.md)` and checked the same way, at any depth. A folder with no INDEX.md
// is not a routed folder, so its specs count as unlisted entries of the parent.
// Pure set-difference (no fuzzy heuristics): a spec present but unlisted => MISSING_FROM_MAP;
// a listed spec whose file is gone => STALE_IN_MAP. `entry` is the path under qa/ and
// `index` names the INDEX.md that should list it.
function collectQaIndexMap() {
  const qaDir = resolvePath('~/.claude/qa');
  if (!fileExists(path.join(qaDir, 'INDEX.md'))) return { mapFindings: [], error: 'qa/INDEX.md not found' };
  const findings = [];
  const ignore = new Set(['INDEX.md', 'README.md']); // qa/ files that are never modules

  // Specs under dir that the INDEX.md in `owner` must list: its own .md files, a subfolder's
  // INDEX.md when it has one, otherwise the specs inside that subfolder.
  function entriesUnder(dir, rel) {
    const out = [];
    for (const d of fs.readdirSync(dir, { withFileTypes: true })) {
      if (d.isFile() && d.name.endsWith('.md') && !ignore.has(d.name)) out.push(rel + d.name);
      else if (d.isDirectory()) {
        if (fs.existsSync(path.join(dir, d.name, 'INDEX.md'))) out.push(rel + d.name + '/INDEX.md');
        else out.push(...entriesUnder(path.join(dir, d.name), rel + d.name + '/'));
      }
    }
    return out;
  }

  function checkIndex(dir, rel) { // rel: '' for qa/, 'rinnegan/' for qa/rinnegan/
    const index = 'qa/' + rel + 'INDEX.md';
    const content = readFileSafe(path.join(dir, 'INDEX.md')) || '';
    // Scope the link-scan to the "## Modules" section; fall back to the whole file
    // if that heading was renamed (degrades to a global scan instead of mass
    // false-positives).
    const sectionMatch = content.match(/## Modules\s*\n([\s\S]*?)(?=\n## |$)/);
    const scope = sectionMatch ? sectionMatch[1] : content;

    // Linked specs: markdown bullets like "- [name](file.md)", relative to this INDEX.md.
    const linked = new Set();
    const linkRegex = /^\s*-\s*\[[^\]]+\]\(([^)]+\.md)\)/gm;
    let m;
    while ((m = linkRegex.exec(scope)) !== null) linked.add(m[1].trim().replace(/^\.\//, ''));

    let onDiskFiles;
    try { onDiskFiles = entriesUnder(dir, ''); }
    catch { findings.push({ entry: rel || 'qa/', inMap: true, onDisk: false, status: 'STALE_IN_MAP', index }); return; }
    const onDisk = new Set(onDiskFiles);

    for (const f of onDiskFiles) {
      if (!linked.has(f)) findings.push({ entry: rel + f, inMap: false, onDisk: true, status: 'MISSING_FROM_MAP', index });
    }
    for (const f of linked) {
      if (!onDisk.has(f)) findings.push({ entry: rel + f, inMap: true, onDisk: false, status: 'STALE_IN_MAP', index });
    }
    for (const f of onDiskFiles) {
      if (f.endsWith('/INDEX.md')) { const sub = f.slice(0, -'INDEX.md'.length); checkIndex(path.join(dir, sub), rel + sub); }
    }
  }

  try { checkIndex(qaDir, ''); }
  catch { return { mapFindings: [], error: 'qa/ directory not readable' }; }
  return { mapFindings: findings };
}

// --- Module 1m: Rinnegan Index Map Check ---
// Diffs the file tree in rinnegan/INDEX.md against rinnegan/ on disk (top level
// + the shared/ subdir). Scoped to the FIRST code fence, so the separate "Cache"
// fence (which lists ~/.claude/cache/rinnegan/ files — a different directory) and
// the "If you need..." table are ignored. node_modules/ and digests/ are transient
// (gitignored, may be absent on a fresh clone): listed in the map but skipped in
// the map->disk existence check.
function collectRinneganIndexMap() {
  const content = readFileSafe('~/.claude/rinnegan/INDEX.md');
  if (!content) return { mapFindings: [], error: 'rinnegan/INDEX.md not found' };

  const rinnDir = resolvePath('~/.claude/rinnegan');
  const findings = [];
  // Listed in the map but absent on a fresh clone: gitignored, built on demand.
  const transientDirs = new Set(['node_modules', 'digests']);

  // Parse ONLY the first code fence (the rinnegan/ tree). Stop at its closing
  // fence so the later Cache fence and the prose table are never scanned.
  const mappedTop = new Set();    // top-level file + dir basenames
  const mappedShared = new Set(); // basenames nested under shared/
  let inTree = false, fenceSeen = false, curDir = null;
  for (const line of content.split('\n')) {
    if (/^```/.test(line)) {
      if (!fenceSeen) { fenceSeen = true; inTree = true; continue; }
      if (inTree) { inTree = false; break; }
    }
    if (!inTree) continue;

    // Nested entry: a tree branch preceded by │ / indent (one level deep).
    const nested = line.match(/^[│ ]+[├└]──\s+([\w.-]+\/?)/);
    if (nested) {
      if (curDir === 'shared') mappedShared.add(nested[1].replace(/\/$/, ''));
      continue;
    }
    // Top-level entry: branch char at column 0.
    const top = line.match(/^[├└]──\s+([\w.-]+\/?)/);
    if (top) {
      const raw = top[1];
      if (raw.endsWith('/')) { const d = raw.slice(0, -1); mappedTop.add(d); curDir = d; }
      else { mappedTop.add(raw); curDir = null; }
    }
  }

  // Disk -> map (top level): present on disk but unlisted.
  let topDisk;
  try {
    topDisk = fs.readdirSync(rinnDir, { withFileTypes: true });
  } catch {
    return { mapFindings: [], error: 'rinnegan/ directory not readable' };
  }
  for (const d of topDisk) {
    if (d.name.startsWith('.')) continue;
    if (!mappedTop.has(d.name)) {
      findings.push({ entry: d.name + (d.isDirectory() ? '/' : ''), inMap: false, onDisk: true, status: 'MISSING_FROM_MAP' });
    }
  }
  // Map -> disk (top level): listed but gone (skip transient dirs and what git ignores).
  const gone = [...mappedTop].filter(n => !transientDirs.has(n) && !fs.existsSync(path.join(rinnDir, n)));
  const ignored = gitIgnored(gone.map(n => 'rinnegan/' + n));
  for (const name of gone) {
    if (!ignored.has('rinnegan/' + name)) findings.push({ entry: name, inMap: true, onDisk: false, status: 'STALE_IN_MAP' });
  }

  // shared/ subdir (the only code subdir with listed children).
  let sharedFiles = null;
  try {
    sharedFiles = fs.readdirSync(path.join(rinnDir, 'shared'), { withFileTypes: true })
      .filter(f => f.isFile()).map(f => f.name);
  } catch {}
  if (sharedFiles) {
    const sharedOnDisk = new Set(sharedFiles);
    for (const f of sharedFiles) {
      if (!mappedShared.has(f)) findings.push({ entry: 'shared/' + f, inMap: false, onDisk: true, status: 'MISSING_FROM_MAP' });
    }
    for (const f of mappedShared) {
      if (!sharedOnDisk.has(f)) findings.push({ entry: 'shared/' + f, inMap: true, onDisk: false, status: 'STALE_IN_MAP' });
    }
  }

  return { mapFindings: findings };
}

// --- Module 1j: Bidirectional Coverage (orphan detection only) ---
// Guard registration + hook syntax checks are handled by session-notify.sh every
// session start. This module only finds orphaned scripts (exist on disk but not
// referenced in settings.json or called indirectly by registered scripts).
function collectBidirectionalCoverage() {
  const content = readFileSafe('~/.claude/settings.json');
  if (!content) return { allScripts: [], referenced: [], orphaned: [], error: 'settings.json not found' };

  const settings = JSON.parse(content);
  const scriptPaths = [];

  const extract = (obj) => {
    if (!obj) return;
    if (typeof obj === 'string') {
      const m = obj.match(/(bash|node)\s+(~?[\w./-]+\.(sh|js))/);
      if (m) scriptPaths.push(m[2].replace(/^~\/\.claude\//, ''));
      return;
    }
    if (Array.isArray(obj)) return obj.forEach(extract);
    if (typeof obj === 'object') Object.values(obj).forEach(extract);
  };
  extract(settings.hooks);
  extract(settings.statusLine);

  const hooksDir = resolvePath('~/.claude/hooks');
  const allScripts = [];

  const walk = (dir, prefix) => {
    try {
      for (const item of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, item.name);
        if (item.isDirectory()) walk(full, prefix + item.name + '/');
        else if ((item.name.endsWith('.sh') || item.name.endsWith('.js')) && !item.name.endsWith('.test.js')) {
          allScripts.push(prefix + item.name);
        }
      }
    } catch {}
  };
  walk(hooksDir, 'hooks/');

  const referenced = new Set(scriptPaths);
  const indirectRefs = new Set();

  const normRef = (p) => p.replace(/^\$HOME\/\.claude\//, '').replace(/^~\/\.claude\//, '');

  const traceRefs = (src) => {
    if (!src) return;
    // A shell script may call through a variable (SELF_COV="$HOME/.claude/x.js"; node "$SELF_COV"):
    // substitute each such assignment's path so the call reads as a literal one.
    const vars = new Map();
    for (const m of src.matchAll(/^\s*(?:export\s+|local\s+)?(\w+)=["']?((?:\$HOME\/\.claude\/|~\/\.claude\/)[\w./-]+\.(?:js|sh))["']?\s*$/gm)) {
      vars.set(m[1], m[2]);
    }
    if (vars.size) src = src.replace(/\$\{?(\w+)\}?/g, (s, name) => vars.get(name) ?? s);
    for (const m of src.matchAll(/(?:exec\s+node|node)\s+["']?(\$HOME\/\.claude\/[\w./-]+\.js|~?[\w./-]+\.js)["']?/g)) {
      indirectRefs.add(normRef(m[1]));
    }
    for (const m of src.matchAll(/bash\s+["']?(\$HOME\/\.claude\/[\w./-]+\.sh|~?[\w./-]+\.sh)["']?/g)) {
      indirectRefs.add(normRef(m[1]));
    }
  };

  // Pass 1: trace from registered scripts
  for (const ref of referenced) {
    traceRefs(readFileSafe('~/.claude/' + ref));
  }
  // Pass 2: trace from indirectly found scripts (2-hop)
  for (const ref of [...indirectRefs]) {
    traceRefs(readFileSafe('~/.claude/' + ref));
  }

  const allRefs = new Set([...referenced, ...indirectRefs]);
  const orphaned = allScripts.filter(f => !allRefs.has(f));
  return { allScripts, referenced: [...allRefs], orphaned };
}

// --- Module 1k: Dead Skill/Command References ---
function collectDeadSkillRefs() {
  const claudeDir = resolvePath('~/.claude');
  const findings = [];

  // Build set of valid skill/command names from disk
  const validNames = new Set();
  const skillsDir = path.join(claudeDir, 'skills');
  try {
    for (const item of fs.readdirSync(skillsDir, { withFileTypes: true })) {
      if (item.isDirectory() && fileExists(path.join(skillsDir, item.name, 'SKILL.md'))) {
        validNames.add(item.name);
      }
    }
  } catch {}
  const commandsDir = path.join(claudeDir, 'commands');
  try {
    for (const item of fs.readdirSync(commandsDir, { withFileTypes: true })) {
      if (item.isFile() && item.name.endsWith('.md')) {
        validNames.add(item.name.replace('.md', ''));
      }
    }
  } catch {}

  // Project tags from projects.json are referenced in prose with a leading "/"
  // (e.g. "/personal", "/acme") — they are project names, not skills.
  try {
    const pj = JSON.parse(fs.readFileSync(path.join(claudeDir, 'rinnegan', 'projects.json'), 'utf8'));
    for (const [key, val] of Object.entries(pj.projects || {})) {
      validNames.add(key);
      for (const pat of (val.patterns || [])) validNames.add(pat.replace(/^[/\\]+/, '').replace(/\/+$/, ''));
    }
  } catch {}

  // Built-in skills that don't have disk entries
  const builtins = new Set(['simplify', 'loop', 'schedule', 'update-config', 'keybindings-help',
    'claude-api', 'init', 'review', 'security-review', 'clear', 'compact',
    'help', 'fast', 'slow', 'bug', 'config', 'memory', 'cost', 'doctor',
    'release-notes', 'insights', 'permissions', 'login', 'logout', 'status',
    'listen', 'vim', 'model', 'effort', 'terminal-setup', 'hooks', 'mcp', 'ide', 'allowed-tools',
    'code-review', 'verify', 'run', 'fewer-permission-prompts']);

  // Scan .md and .js files in ~/.claude/ (not node_modules, cache, etc.)
  const scanDirs = [
    claudeDir,
    path.join(claudeDir, 'hooks'),
    path.join(claudeDir, 'hooks', 'error-cache'),
    path.join(claudeDir, 'rinnegan'),
    path.join(claudeDir, 'commands'),
  ];
  // Add skill dirs
  try {
    for (const item of fs.readdirSync(skillsDir, { withFileTypes: true })) {
      if (item.isDirectory()) {
        scanDirs.push(path.join(skillsDir, item.name));
        // Also scan categories/ subdirs
        const catDir = path.join(skillsDir, item.name, 'categories');
        try {
          for (const cat of fs.readdirSync(catDir, { withFileTypes: true })) {
            if (cat.isDirectory()) scanDirs.push(path.join(catDir, cat.name));
          }
        } catch {}
      }
    }
  } catch {}

  // Only "/"-prefixed tokens are skill/command refs. "$"-prefixed tokens are shell
  // variables ($null, $val, $env), never skills — excluded to kill false positives.
  const skillRefRegex = /(^|[\s`"'(|])(\/)([a-z][a-z0-9-]+)(?=[\s`"')\],.:;!?]|$)/gm;

  // A slash right after a CLOSING backtick is a prose separator, not a command ref:
  // ENVIRONMENT.md:43 writes `grep -c`/`grep -o`/the outline grep, and the tail of that
  // list parsed as a skill named "/the". Opening vs closing is decided by parity — an
  // odd number of backticks earlier on the line means this one closes a span, so the
  // slash sits outside code. Kept parity-based rather than requiring `/name` to be a
  // complete span, so a real ref written as `/digest --cp` still scans.
  const isClosingBacktick = (line, idx) => {
    let n = 0;
    for (let j = 0; j < idx; j++) if (line[j] === '`') n++;
    return n % 2 === 1;
  };

  for (const dir of scanDirs) {
    let items;
    try { items = fs.readdirSync(dir, { withFileTypes: true }); } catch { continue; }
    for (const item of items) {
      if (!item.isFile()) continue;
      if (!item.name.endsWith('.md') && !item.name.endsWith('.js')) continue;
      const filePath = path.join(dir, item.name);
      const content = readFileSafe(filePath);
      if (!content) continue;
      if (isGeneratedData(content)) continue;

      const lines = content.split('\n');
      let inCodeBlock = false;
      for (let i = 0; i < lines.length; i++) {
        const line = lines[i];
        if (line.trim().startsWith('```')) { inCodeBlock = !inCodeBlock; continue; }
        // Skip code blocks in .md files (examples often reference hypothetical commands)
        if (inCodeBlock && item.name.endsWith('.md')) continue;
        // In .js files, only match inside comments
        if (item.name.endsWith('.js') && !/\/\/|\/\*|\*/.test(line)) continue;

        skillRefRegex.lastIndex = 0;
        let m;
        while ((m = skillRefRegex.exec(line)) !== null) {
          const prefix = m[2];
          const name = m[3];
          if (m[1] === '`' && isClosingBacktick(line, m.index)) continue;
          // Skip if it's a valid skill, command, or known builtin
          if (validNames.has(name) || builtins.has(name)) continue;
          // Skip filesystem paths (e.g. /dev/null, /etc/passwd, /usr/bin)
          if (/^(dev|etc|usr|bin|tmp|var|home|opt|proc|sys|mnt|c|Users)$/.test(name)) continue;

          const relPath = filePath.replace(claudeDir, '~/.claude').replace(/\\/g, '/');
          findings.push({
            file: relPath,
            line: i + 1,
            ref: prefix + name,
            context: line.trim().substring(0, 100)
          });
        }
      }
    }
  }

  return { deadSkillRefs: findings };
}

// --- Module 1o: Skill/Script Map ---
// Every skill has two halves: instructions (SKILL.md, English) and tools (its .js scripts).
// Modules 1g/1l/1m all check "a tree in a doc vs files on disk", which is the class that
// rarely drifts. Nothing checked "prose in a doc vs behavior in code", which drifts every
// release — and that gap let specs/claude-audit.md describe a nonexistent program for
// months while every audit reported clean. This closes it for skills.
//
// Findings:
//   MISSING_SCRIPT  doc names a .js that is not on disk        (instructions point at nothing)
//   UNKNOWN_FLAG    doc passes a flag the script never parses  (instructions are wrong)
//   ORPHAN_SCRIPT   .js on disk that no doc names and no       (tool nobody can reach, or a
//                   sibling script requires                     doc that forgot to mention it)
function collectSkillScriptMap() {
  const claudeDir = resolvePath('~/.claude');
  const skillsDir = path.join(claudeDir, 'skills');
  const findings = [];

  let skillNames = [];
  try {
    skillNames = fs.readdirSync(skillsDir, { withFileTypes: true })
      .filter(d => d.isDirectory() && fileExists(path.join(skillsDir, d.name, 'SKILL.md')))
      .map(d => d.name);
  } catch {
    return { skillsChecked: 0, invocationsChecked: 0, outsideResolved: 0, skillScriptFindings: [] };
  }

  // Index every script under skills/, by basename, so a doc reference resolves whether it
  // was written as a full path, a `~/` path, or a bare filename.
  const byBasename = {};
  const allScripts = [];
  for (const s of skillNames) {
    for (const sub of ['scripts', '.']) {
      const dir = sub === '.' ? path.join(skillsDir, s) : path.join(skillsDir, s, sub);
      let entries = [];
      try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { continue; }
      for (const e of entries) {
        if (!e.isFile() || !e.name.endsWith('.js')) continue;
        const abs = path.join(dir, e.name);
        const rel = 'skills/' + path.relative(skillsDir, abs).replace(/\\/g, '/');
        const rec = { skill: s, name: e.name, abs, rel };
        allScripts.push(rec);
        (byBasename[e.name] = byBasename[e.name] || []).push(rec);
      }
    }
  }

  const sourceCache = {};
  const sourceOf = (abs) => {
    if (!(abs in sourceCache)) sourceCache[abs] = readFileSafe(abs) || '';
    return sourceCache[abs];
  };

  // Scripts owned by OTHER subsystems that a SKILL.md may legitimately invoke. Without
  // this, every `rinnegan/qa-update.js` reference in a skill reads as missing. Git's own list, so no
  // folder is a blind spot; a test case's files/ holds made-up copies, which prove nothing exists.
  const foreignBasenames = new Set();
  try {
    const out = require('child_process').execFileSync('git', ['-C', claudeDir, 'ls-files', '-z', '--cached', '--others', '--exclude-standard'],
      { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
    for (const f of out.split('\0')) {
      if (f.endsWith('.js') && !/^rinnegan\/bench\/cases\/.*\/files\//.test(f) && fileExists(path.join(claudeDir, f))) foreignBasenames.add(f.split('/').pop());
    }
  } catch {}

  const named = new Set();          // scripts some SKILL.md mentions
  let invocationsChecked = 0;

  // A doc reference looks like `foo.js`, `scripts/foo.js`, or `~/.claude/skills/x/scripts/foo.js`.
  // The trailing guard is load-bearing: without it `.js` matches the head of `.json`, and
  // every `settings.json` / `patterns.json` mention reads as a missing script.
  const jsRef = /([~\w./\\-]*[\w-]+\.js)(?![\w])/g;

  // A doc that NARRATES a deletion is not a doc that invokes a dead script. This repo
  // writes a retirement note on every removal ("`build-summary.js` was deleted 2026-08-28
  // and `handoff.js` now reads digests/ directly"), so without this every deletion leaves
  // a permanent weekly MISSING_SCRIPT finding — 4 of them after the 2026-08-28 pass, which
  // is the alarm fatigue the audit exists to prevent. Only the past-tense/gerund forms
  // match, so an infinitive ("run foo.js to remove stale entries") is untouched. Suppresses
  // the MISSING branch only; ORPHAN and UNKNOWN_FLAG are unaffected.
  const RETIREMENT_RE = /\b(remov|delet|retir)(ed|es|ing)\b|\bno longer (exists|used|present|produced)\b/i;

  // A skill that drives tools outside ~/.claude names their folder with a `~/` path. An
  // unresolved reference is tried as that path itself, then by basename inside the folders
  // the SKILL.md names (OUTSIDE_DEPTH levels down), so `tick.js` finds the client's
  // masterlist/tick.js. Found there counts as outsideResolved; its flags are not checked.
  const OUTSIDE_DEPTH = 4;
  let outsideResolved = 0;
  const outsideIndex = {};
  const jsUnder = (root) => {
    if (outsideIndex[root]) return outsideIndex[root];
    const names = new Set();
    const walk = (d, depth) => {
      let es = [];
      try { es = fs.readdirSync(d, { withFileTypes: true }); } catch { return; }
      for (const e of es) {
        if (e.isDirectory()) { if (depth < OUTSIDE_DEPTH && e.name !== 'node_modules' && !e.name.startsWith('.')) walk(path.join(d, e.name), depth + 1); }
        else if (e.name.endsWith('.js')) names.add(e.name);
      }
    };
    walk(root, 0);
    return (outsideIndex[root] = names);
  };

  for (const s of skillNames) {
    const mdPath = path.join(skillsDir, s, 'SKILL.md');
    const md = readFileSafe(mdPath);
    if (!md) continue;
    const lines = md.split('\n');
    const outsideRoots = [...new Set((md.match(/~\/[\w./-]+/g) || []).map(p => {
      const abs = resolvePath(p.replace(/[.,]+$/, ''));
      try { return fs.statSync(abs).isDirectory() ? abs : path.dirname(abs); } catch { return null; }
    }).filter(d => d && d !== claudeDir && !d.startsWith(claudeDir + path.sep)))];
    const foundOutside = (token, base) =>
      (token.startsWith('~/') && fileExists(token)) || outsideRoots.some(r => jsUnder(r).has(base));

    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];

      // Resolve every script token on the line first, keeping its column, so a flag can be
      // attributed to the NEAREST PRECEDING script. A line like
      //   `run audit-collect.js`, then `smoke.js --failures`
      // has two commands on it; blindly giving every later flag to the first token invents
      // findings against a script that never saw them.
      const tokens = [];
      jsRef.lastIndex = 0;
      let m;
      while ((m = jsRef.exec(line)) !== null) {
        const token = m[1].replace(/\\/g, '/');
        if (/node_modules/.test(token)) continue;
        const base = token.split('/').pop();
        // Globs and bare extensions are prose, not invocations: `*.test.js` in a sentence
        // about test discovery matched as a script named ".test.js".
        if (base.startsWith('.') || token.includes('*')) continue;
        const candidates = byBasename[base] || [];
        let hit = null;
        if (candidates.length) {
          const inPath = candidates.find(c => token.includes('/' + c.skill + '/'));
          hit = inPath || candidates.find(c => c.skill === s) || candidates[0];
        }
        tokens.push({ token, base, hit, end: m.index + m[1].length });

        if (hit) {
          named.add(hit.rel);
          invocationsChecked++;
        } else if (foundOutside(token, base)) {
          outsideResolved++;
        } else if (!foreignBasenames.has(base) && !/^(rinnegan|hooks|scripts)\//.test(token) && !RETIREMENT_RE.test(line)) {
          findings.push({
            type: 'MISSING_SCRIPT', skill: s,
            doc: `skills/${s}/SKILL.md`, line: i + 1, ref: token,
            detail: `SKILL.md names ${token} but no such script exists anywhere in ~/.claude`
          });
        }
      }

      if (!tokens.length) continue;

      const flagRe = /--[a-z][\w-]*/gi;
      flagRe.lastIndex = 0;
      const seen = new Set();
      let fm;
      while ((fm = flagRe.exec(line)) !== null) {
        // Nearest preceding script token owns this flag.
        let owner = null;
        for (const t of tokens) if (t.end <= fm.index) owner = t;
        if (!owner || !owner.hit) continue;
        // A backtick between them means they are separate code spans, so the flag belongs
        // to whatever the second span invokes (often a slash command, not this script).
        if (line.slice(owner.end, fm.index).includes('`')) continue;
        const key = owner.hit.rel + fm[0];
        if (seen.has(key)) continue;
        seen.add(key);
        if (!sourceOf(owner.hit.abs).includes(fm[0])) {
          findings.push({
            type: 'UNKNOWN_FLAG', skill: s,
            doc: `skills/${s}/SKILL.md`, line: i + 1, ref: `${owner.hit.rel} ${fm[0]}`,
            detail: `SKILL.md passes ${fm[0]} to ${owner.hit.name}, which never parses it`
          });
        }
      }
    }
  }

  // Orphan detection must consider the WHOLE doc surface, not just SKILL.md. Skills split
  // instructions across sub-docs (design/phases/*.md), and
  // scanning only SKILL.md reported design/scaffold.js as unreachable when phases/setup.md
  // invokes it. Findings still come only from SKILL.md — that is the instruction surface —
  // but "is anything reaching this script" is a question about every doc in the skill.
  const walkMd = (dir, out = []) => {
    let entries = [];
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return out; }
    for (const e of entries) {
      const full = path.join(dir, e.name);
      if (e.isDirectory()) { if (e.name !== 'node_modules') walkMd(full, out); }
      else if (e.name.endsWith('.md') && e.name !== 'SKILL.md') out.push(full);
    }
    return out;
  };
  for (const s of skillNames) {
    for (const mdFile of walkMd(path.join(skillsDir, s))) {
      const txt = readFileSafe(mdFile) || '';
      jsRef.lastIndex = 0;
      let m2;
      while ((m2 = jsRef.exec(txt)) !== null) {
        const tok = m2[1].replace(/\\/g, '/');
        const base = tok.split('/').pop();
        if (base.startsWith('.') || tok.includes('*')) continue;
        for (const c of (byBasename[base] || [])) {
          if (tok.includes('/' + c.skill + '/') || c.skill === s) { named.add(c.rel); break; }
        }
      }
    }
  }

  // Accepted orphans, each with its reason beside it. Listed here rather than in a
  // baseline file so the reason travels with the exception.
  const KNOWN_ORPHANS = new Set([]);

  // Orphans: no doc names it and no sibling script requires it. Tests are excluded —
  // they are invoked by the pre-push test discovery, not by a SKILL.md.
  for (const rec of allScripts) {
    if (named.has(rec.rel) || rec.name.endsWith('.test.js') || KNOWN_ORPHANS.has(rec.rel)) continue;
    const stem = rec.name.replace(/\.js$/, '');
    const requiredBySibling = allScripts.some(o =>
      o.abs !== rec.abs && new RegExp(`require\\(['"\`][^'"\`]*${stem}['"\`]\\)`).test(sourceOf(o.abs)));
    if (requiredBySibling) continue;
    findings.push({
      type: 'ORPHAN_SCRIPT', skill: rec.skill,
      doc: `skills/${rec.skill}/SKILL.md`, line: null, ref: rec.rel,
      detail: `${rec.rel} exists but no SKILL.md names it and no sibling script requires it`
    });
  }

  return { skillsChecked: skillNames.length, invocationsChecked, outsideResolved, skillScriptFindings: findings };
}

// --- Module 1p: Rule Enforcement Map ---
// Which written rules are actually ENFORCED by code, and which are only advice.
//
// 1o checks that a script a doc names exists; this checks that a rule a doc claims is
// hooked has a detector. The gap it closes is specific: module 4b decides a rule is
// "already hooked" if it finds the concept in anti-patterns.md, and skips any rule
// tagged `hook-enforced`. But anti-patterns.md is a lookup table, not a rule engine —
// spiral-check.js calls getAdvice(id) only for a pattern its own JS already detected,
// so an entry with no detector is inert prose. Measured 2026-08-29: 18 of 21 entries.
// `read-churn` was one of them, which is why a threshold carefully lowered 5 -> 3 on
// 2026-08-27 changed nothing — and 4b, the module whose job is finding unenforced
// rules, was counting it as enforced.
//
// Two outputs, deliberately different in weight:
//   live / advisory   a METRIC, not an issue. An advisory entry is prose with no
//                     detector (qa/error-cache.md Decisions), a candidate for hooking
//                     rather than a defect. 4b reads `live` instead of grepping the file.
//   CLAIMED_NOT_ENFORCED  an ISSUE. A doc carrying `*(hook-enforced: <key>)*` for a key
//                     no hook implements is a lie that 4b acts on by skipping the rule.
function collectRuleEnforcement() {
  const claudeDir = resolvePath('~/.claude');
  const apFile = path.join(claudeDir, 'hooks', 'error-cache', 'anti-patterns.md');
  const apText = readFileSafe(apFile);
  if (!apText) return { total: 0, live: [], advisory: [], enforcementFindings: [], error: 'anti-patterns.md not found' };

  // Every hook source that could hold a detector.
  const sources = [];
  const walk = (dir) => {
    let entries = [];
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const e of entries) {
      const full = path.join(dir, e.name);
      if (e.isDirectory()) { if (e.name !== 'node_modules') walk(full); }
      else if (/\.(js|sh)$/.test(e.name)) sources.push(readFileSafe(full) || '');
    }
  };
  walk(path.join(claudeDir, 'hooks'));
  const cacheJson = readFileSafe(path.join(claudeDir, 'cache', 'hooks', 'error-cache', 'cache.json')) || '';

  // A rule key is enforced if some hook source names it (spiral-check's pattern ids) or
  // it is a live error-cache entry. Both are the real firing mechanisms.
  const isEnforced = (key) =>
    sources.some(src => src.includes(key)) || cacheJson.includes('"' + key + '"');

  const ids = (apText.match(/^## (.+)$/gm) || []).map(s => s.slice(3).trim());
  const live = ids.filter(isEnforced);
  const advisory = ids.filter(id => !isEnforced(id));

  // Docs that CLAIM enforcement. The tag convention is `*(hook-enforced: error-cache
  // \`<key>\`)*` and 4b skips any rule carrying it, so an unbacked tag silently removes
  // a rule from the one module that would have proposed hooking it.
  const findings = [];
  // `ENVIRONMENT.md` was retired 2026-09-14 and its rules deleted, not relocated, so the
  // list is back to the two surviving instruction files. Do not leave a dead name in here:
  // readFileSafe returns '' for a missing file and the loop `continue`s, so a stale entry
  // drops its share of the check silently instead of erroring.
  for (const rel of ['CLAUDE.md']) {
    const txt = readFileSafe(path.join(claudeDir, rel));
    if (!txt) continue;
    const lines = txt.split('\n');
    for (let i = 0; i < lines.length; i++) {
      const tag = lines[i].match(/hook-enforced:([^)]*)/i);
      if (!tag) continue;
      const keys = (tag[1].match(/`([^`]+)`/g) || []).map(k => k.replace(/`/g, '').trim());
      for (const key of keys) {
        if (isEnforced(key)) continue;
        findings.push({
          type: 'CLAIMED_NOT_ENFORCED', file: rel, line: i + 1, ref: key,
          detail: `${rel}:${i + 1} is tagged hook-enforced by "${key}", but no hook source or cache.json entry implements it — 4b skips this rule on the strength of that tag`
        });
      }
    }
  }

  return { total: ids.length, live, advisory, enforcementFindings: findings };
}

// --- 1q: Skill Frontmatter ---
// A SKILL.md whose YAML frontmatter fails to parse loads with EMPTY metadata: the skill
// keeps existing as a file and silently stops being offered, with no startup error and no
// entry anywhere. Every other module here reads file contents and cross-references; none
// of them asks the runtime whether it could actually parse what it read, so this failure
// was invisible to the whole audit.
//
// `claude plugin validate <dir>` (CC 2.1.233+) is the authority — it validates the skills,
// agents and commands in a directory and exits 1 on a hard error. Deliberately NOT
// --strict: that also fails on unrecognized fields the runtime tolerates, and a check that
// cries wolf gets ignored (same reasoning as the stale-rule limitation in
// qa/error-cache.md). Findings here are things that actually break at load time.
//
// The CLI being absent is reported as a FINDING, never as a clean pass. A skipped check and
// a passing check must not look the same from the outside — that indistinguishability is
// what hid the smoke-preflight fail-opens and the unwired graph builder.
function collectSkillFrontmatter() {
  const claudeDir = resolvePath('~/.claude');

  let skillCount = 0;
  const countSkills = (dir) => {
    let entries = [];
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const e of entries) {
      if (e.isDirectory()) { if (e.name !== 'node_modules') countSkills(path.join(dir, e.name)); }
      else if (e.name === 'SKILL.md') skillCount++;
    }
  };
  countSkills(path.join(claudeDir, 'skills'));

  let out = '';
  let code = null;
  try {
    out = execSync(`claude plugin validate "${claudeDir}"`, {
      encoding: 'utf8', timeout: 60000, stdio: ['pipe', 'pipe', 'pipe'],
    });
    code = 0;
  } catch (err) {
    // Exit 1 carrying findings on stdout is the normal failure path, so the output matters
    // more than the throw. err.status is null when the binary could not be spawned at all.
    out = String(err.stdout || '') + String(err.stderr || '');
    code = typeof err.status === 'number' ? err.status : null;
  }

  if (code === null) {
    return {
      skillsScanned: skillCount, exitCode: null,
      frontmatterFindings: [{
        type: 'CHECK_UNAVAILABLE', file: 'claude plugin validate', ref: 'cli',
        detail: 'claude plugin validate could not be run, so skill/agent/command frontmatter is UNCHECKED — this is not a clean result. Verify the claude CLI is on PATH and at least CC 2.1.233',
      }],
    };
  }

  // Each error block is attributed to the component path printed above it.
  const findings = [];
  let current = null;
  for (const line of out.split('\n')) {
    const target = line.match(/Validating (?:skill|agent|command):\s*(.+?)\s*$/);
    if (target) { current = target[1]; continue; }
    const err = line.match(/^\s*❯\s*(.+?):\s*(.+?)\s*$/);
    if (err) {
      findings.push({
        type: 'INVALID_FRONTMATTER', file: current || claudeDir, ref: err[1],
        detail: `${current || claudeDir}: ${err[1]} — ${err[2]}`,
      });
    }
  }

  // A non-zero exit whose output shape we failed to recognise must still surface, or a
  // reformatted CLI turns a real failure into a silent clean run.
  if (code !== 0 && findings.length === 0) {
    findings.push({
      type: 'INVALID_FRONTMATTER', file: claudeDir, ref: 'unparsed-output',
      detail: `claude plugin validate exited ${code} but no finding line was recognised in its output — run it directly to see why: claude plugin validate ~/.claude`,
    });
  }

  return { skillsScanned: skillCount, exitCode: code, frontmatterFindings: findings };
}

// --- Main ---
function main() {
  // Full collection
  const report = {
    date: new Date().toISOString().slice(0, 10),
    modules: {},
    totalIssues: 0
  };

  if (selectedModules.includes('1g')) {
    report.modules['1g'] = { name: 'Directory Map', ...collectDirectoryMap() };
  }

  if (selectedModules.includes('1l')) {
    report.modules['1l'] = { name: 'QA Index Map', ...collectQaIndexMap() };
  }

  if (selectedModules.includes('1m')) {
    report.modules['1m'] = { name: 'Rinnegan Index Map', ...collectRinneganIndexMap() };
  }

  if (selectedModules.includes('1j')) {
    report.modules['1j'] = { name: 'Bidirectional Coverage', ...collectBidirectionalCoverage() };
  }

  if (selectedModules.includes('1k')) {
    report.modules['1k'] = { name: 'Dead Skill/Command Refs', ...collectDeadSkillRefs() };
  }

  if (selectedModules.includes('1n')) {
    report.modules['1n'] = { name: 'Call Graph', ...require('./call-graph').collectCallGraph() };
  }

  if (selectedModules.includes('1o')) {
    report.modules['1o'] = { name: 'Skill/Script Map', ...collectSkillScriptMap() };
  }

  if (selectedModules.includes('1p')) {
    report.modules['1p'] = { name: 'Rule Enforcement Map', ...collectRuleEnforcement() };
  }

  if (selectedModules.includes('1q')) {
    report.modules['1q'] = { name: 'Skill Frontmatter', ...collectSkillFrontmatter() };
  }

  if (selectedModules.includes('1r')) {
    report.modules['1r'] = { name: 'Citation Integrity', ...require('./citation-check').collectCitations() };
  }

  // Count total issues
  let issues = 0;
  for (const mod of Object.values(report.modules)) {
    if (mod.mapFindings) issues += mod.mapFindings.length;
    if (mod.orphaned) issues += mod.orphaned.length;
    if (mod.deadSkillRefs) issues += mod.deadSkillRefs.length;
    if (mod.callGraphFindings) issues += mod.callGraphFindings.length;
    if (mod.skillScriptFindings) issues += mod.skillScriptFindings.length;
    // 1p's live/advisory split is a metric, not an issue — an advisory anti-pattern is a
    // candidate for hooking, not a defect. Only an unbacked hook-enforced claim counts.
    if (mod.enforcementFindings) issues += mod.enforcementFindings.length;
    // 1q: both types count. INVALID_FRONTMATTER is a skill that silently stopped loading;
    // CHECK_UNAVAILABLE is the check itself not running, which must never read as clean.
    if (mod.frontmatterFindings) issues += mod.frontmatterFindings.length;
    // 1r: every type counts. A pointer that cannot resolve is a false claim about where
    // a mechanism lives, and CHECK_UNAVAILABLE must not read as clean either.
    if (mod.citationFindings) issues += mod.citationFindings.length;
  }
  report.totalIssues = issues;
  console.log(JSON.stringify(report));
}

try {
  main();
} catch (err) {
  process.stderr.write('ERROR: ' + err.message + '\n');
  process.exit(1);
}

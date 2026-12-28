#!/usr/bin/env node
'use strict';
/**
 * qa-update.js — QA staleness spine.
 *
 * Maps changed files to qa/<module>.md via each module's "Key Files" section,
 * detects when a module's code changed but its QA file did not, and scaffolds
 * the 4 required sections. There is NO hardcoded file->module map: the manifest
 * IS the Key Files sections, so it is per-project and self-healing.
 *
 * Usage:
 *   node qa-update.js --detect [--staged]   # print STALE/OK/NO_QA_FOLDER; exit 1 if stale
 *   node qa-update.js --write [file ...]     # ensure affected modules' files+sections exist; print plan
 *   node qa-update.js --audit                # structural audit: dead Key Files + orphan code; exit 1 if any
 *
 * --detect reads `git status --porcelain` (or `git diff --cached` with --staged).
 * --write uses the given files, or the same git changes when none are passed.
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execSync } = require('child_process');

const SECTIONS = ['Key Files', 'Features', 'Decisions', 'Known Limitations'];

/**
 * A Key Files bullet opening with `(generated)` marks machine-written state.
 * Anchored at the bullet so prose mentioning the word ("the generated output builder")
 * is not a marker. See loadModules/classify for what the flag buys.
 */
const GENERATED_RE = /^\s*[-*]\s*\(generated\)\s/i;
/**
 * A Key Files bullet opening with `(no spec)` carves a file out of a catch-all: a doc no spec
 * should own, such as a file map another check verifies. It raises no STALE and is not unmapped;
 * callers print it on a `no spec:` line, so the skip is never silent.
 */
const NOSPEC_RE = /^\s*[-*]\s*\(no spec\)\s/i;

function gitRoot() {
  try {
    return execSync('git rev-parse --show-toplevel', { encoding: 'utf8' }).trim();
  } catch {
    return process.cwd();
  }
}

/**
 * The dir that OWNS the qa/ folder — not necessarily the git root.
 * A project can sit many levels below its repo root (e.g. a client project inside a
 * personal monorepo), in which case gitRoot()/qa does not exist and every --detect
 * silently returned NO_QA_FOLDER, so the staleness guard never ran for that project.
 * Walk up from cwd for the nearest qa/INDEX.md; fall back to the git root.
 */
function projectRoot() {
  let dir = process.cwd();
  for (;;) {
    if (fs.existsSync(path.join(dir, 'qa', 'INDEX.md'))) return dir;
    const up = path.dirname(dir);
    if (up === dir) break;
    dir = up;
  }
  return gitRoot();
}

/**
 * git status --porcelain / diff --name-only always emit REPO-ROOT-relative paths,
 * ignoring cwd (unlike plain `git status`, which honours status.relativePaths).
 * Module globs in qa/*.md are written relative to the project, so strip the
 * repo prefix or nothing ever matches. The reads below use -z: without it git quotes a name
 * holding an accent or a quote ("\303\251.js"), which matches no glob, so its spec never went stale.
 */
function repoPrefix(root) {
  try {
    return execSync('git rev-parse --show-prefix', { cwd: root, encoding: 'utf8' }).trim();
  } catch {
    return '';
  }
}

function changedFiles(root, staged) {
  const out = [];
  const prefix = repoPrefix(root);
  const rel = (p) => (prefix && p.startsWith(prefix) ? p.slice(prefix.length) : p);
  if (staged) {
    const s = execSync('git diff --cached --name-only -z', { cwd: root, encoding: 'utf8' });
    return s.split('\0').filter(Boolean).map(rel);
  }
  const s = execSync('git status --porcelain -z -uall', { cwd: root, encoding: 'utf8' }).split('\0');
  for (let i = 0; i < s.length; i++) {
    if (!s[i]) continue;
    out.push(rel(s[i].slice(3)));           // strip "XY " status prefix
    if (/[RC]/.test(s[i].slice(0, 2))) i++; // a rename or copy: the next entry is the old path
  }
  return out;
}

/**
 * Explicit `--write <file ...>` args arrive in whatever form the caller held them:
 * a digest's files_touched uses the `~/.claude/...` form, and a shell glob expands to
 * an absolute Windows path. classify() matches module globs that are ROOT-RELATIVE, so
 * an absolute arg matched nothing and the run printed `affected: (none)` with every file
 * under `unmapped:` - byte-identical to a session that genuinely touched no mapped code.
 * That is how the QA step in /digest could no-op while reporting
 * success. Measured 2026-08-30: the same four files gave `(none)` as absolute paths and
 * `error-cache, hooks, rinnegan, skills` as relative ones. Comparison is case-insensitive
 * because the drive letter's case varies between Git Bash and node on Windows.
 */
function toRepoRel(p, root) {
  const BS = String.fromCharCode(92);
  let s = String(p).split(BS).join('/');
  const home = (process.env.USERPROFILE || process.env.HOME || '').split(BS).join('/');
  if (home && s.startsWith('~/')) s = home + s.slice(1);
  const r = root.split(BS).join('/').replace(/[/]$/, '');
  if (s.toLowerCase().startsWith(r.toLowerCase() + '/')) s = s.slice(r.length + 1);
  return s;
}

function globToRe(glob) {
  if (glob.endsWith('/')) glob += '**'; // dir entry -> match everything under it
  let re = glob.replace(/[.+^${}()|[\]\\]/g, '\\$&'); // escape regex specials (not *)
  re = re.replace(/\*\*/g, '\u0000');             // ** -> placeholder
  re = re.replace(/\*/g, '[^/]*');                     // * -> any non-slash
  re = re.replace(/\u0000/g, '.*');               // ** -> any incl. slash
  return new RegExp('^' + re + '$');
}

function literalPrefixLen(glob) {
  const i = glob.indexOf('*');
  return i === -1 ? glob.length : i;
}

/** Every spec file under qa/, at any depth, as qa-relative paths with `/`. A spec that
 *  outgrows one file becomes a folder whose INDEX.md routes to its pieces; an INDEX.md at
 *  any level is routing, never a module. A folder is walked even when its name ends in .md. */
function specFiles(qaDir) {
  const out = [];
  (function walk(dir, rel) {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const r = rel ? rel + '/' + e.name : e.name;
      if (e.isDirectory()) walk(path.join(dir, e.name), r);
      else if (e.name.endsWith('.md') && e.name !== 'INDEX.md') out.push(r);
    }
  })(qaDir, '');
  return out.sort();
}

/** The Read tool cuts a file off past this many tokens, and the reader believes it read it all. */
const DEFAULT_READ_CAP = 25000;
/** Bytes per token of a qa spec as the Read tool counts it (line-number prefixes included),
 *  measured where a spec's read was cut off at the cap. Low on purpose: it errs toward alarming. */
const BYTES_PER_TOKEN = 2.2;
function readCap() {
  return Number(process.env.CLAUDE_CODE_FILE_READ_MAX_OUTPUT_TOKENS) || DEFAULT_READ_CAP;
}
/** Specs whose estimated tokens exceed the cap: each is due to become a folder. */
function oversized(mods, cap) {
  return mods.map((m) => ({ module: m.module, tokens: Math.round(m.bytes / BYTES_PER_TOKEN) }))
    .filter((o) => o.tokens > cap);
}
/** The command that puts an oversized spec's split on the project's to-do list. The id is the
 *  project folder plus the spec's path: a company's projects share one list, and open-items.js
 *  refuses an id already in it, so each spec is added once. Null when the path holds anything but
 *  plain characters: the line is run as printed, and its check again by Console and --done. */
function splitTodo(module, qaDir) {
  const file = path.join(qaDir, module + '.md').replace(os.homedir() + path.sep, '~/');
  if (!/^[\w.\/~-]+$/.test(file)) return null;
  const project = path.basename(path.dirname(qaDir));
  const id = `split-qa-${project}-${module}`.toLowerCase().replace(/[^a-z0-9]+/g, '-');
  return `node ~/.claude/rinnegan/open-items.js --add ${id} medium "${project}: qa/${module}.md is split into a folder of smaller specs" 'test ! -e ${file}'`;
}

/** Parse every spec (see specFiles) into [{ module, bytes, patterns:[{glob,re,spec}] }];
 *  a module is named by its path under qa/ without `.md` (`hooks`, `rinnegan/recall`). */
function loadModules(qaDir) {
  const mods = [];
  for (const f of specFiles(qaDir)) {
    const module = f.replace(/\.md$/, '');
    const text = fs.readFileSync(path.join(qaDir, f), 'utf8');
    const patterns = [];
    let inKey = false;
    for (const line of text.split('\n')) {
      const h = line.match(/^##\s+(.*)/);
      if (h) { inKey = /key files/i.test(h[1]); continue; }
      if (!inKey) continue;
      // Extract every backtick path on the line — supports both bullet lists
      // (- `path`) and the table format (| Layer | `path` |). Filter to
      // path-like tokens so type/function names in the same cell are skipped.
      // On bullets, drop the description after the dash separator first, so inline
      // code in prose (e.g. `core.hooksPath`, `.git/hooks/`) is not mis-read as a
      // glob. Table rows (| ... |) are left intact.
      const generated = GENERATED_RE.test(line);
      const nospec = NOSPEC_RE.test(line);
      let scan = line;
      if (/^\s*[-*]\s/.test(line)) {
        const sep = line.match(/\s[—–]\s|\s-\s/);
        if (sep) scan = line.slice(0, sep.index);
      }
      const spans = scan.match(/`([^`]+)`/g) || [];
      for (const span of spans) {
        const glob = span.slice(1, -1).trim();
        if (!glob.includes('/') && !glob.includes('*') && !/\.\w+$/.test(glob)) continue;
        patterns.push({ glob, re: globToRe(glob), spec: literalPrefixLen(glob), generated, nospec });
      }
    }
    mods.push({ module, bytes: Buffer.byteLength(text), patterns });
  }
  return mods;
}

/** Most-specific (longest literal prefix) matching pattern, or null. */
function bestPattern(file, mods) {
  let best = null;
  for (const mod of mods) {
    for (const p of mod.patterns) {
      if (p.re.test(file) && (!best || p.spec > best.spec)) {
        best = { module: mod.module, spec: p.spec, generated: p.generated === true, nospec: p.nospec === true };
      }
    }
  }
  return best;
}

/** Most-specific (longest literal prefix) matching module, or null. */
function matchModule(file, mods) {
  const best = bestPattern(file, mods);
  return best ? best.module : null;
}

/** Pure core: split files into changed code-modules vs touched qa files; compute stale set. */
function classify(files, mods) {
  const codeModules = new Set();
  const qaTouched = new Set();
  const unmapped = [];
  const skipped = [];
  const nospec = [];
  for (let f of files) {
    f = f.replace(/\\/g, '/');
    if (f.startsWith('qa/')) {
      const mm = f.match(/^qa\/(.+)\.md$/);
      if (mm) qaTouched.add(mm[1]);
      continue;
    }
    const best = bestPattern(f, mods);
    // Machine-written state (`(generated)` in Key Files) is mapped but carries no
    // authored behaviour, so it cannot make a module stale. It is NOT unmapped — it is a
    // real Key File, and auditCheck still checks it exists and never calls it an orphan.
    // Callers report `skipped` out loud: a skipped check and a passing check must not
    // look the same from the outside.
    if (best && best.generated) skipped.push(f);
    else if (best && best.nospec) nospec.push(f);
    else if (best) codeModules.add(best.module);
    else unmapped.push(f);
  }
  const stale = [...codeModules].filter((m) => !qaTouched.has(m)).sort();
  return {
    stale,
    unmapped,
    skipped: skipped.sort(),
    nospec: nospec.sort(),
    codeModules: [...codeModules].sort(),
    qaTouched: [...qaTouched].sort()
  };
}

/** Ensure a module file exists and carries the 4 required section headings. */
function scaffold(qaDir, module) {
  const fp = path.join(qaDir, module + '.md');
  let text = fs.existsSync(fp) ? fs.readFileSync(fp, 'utf8') : `# ${module}\n`;
  let changed = !fs.existsSync(fp);
  for (const s of SECTIONS) {
    const re = new RegExp('^##\\s+' + s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'mi');
    if (!re.test(text)) { text += `\n## ${s}\n`; changed = true; }
  }
  if (changed) fs.writeFileSync(fp, text);
  return changed;
}

const SKIP_DIRS = new Set(['.git', 'node_modules', 'cache', 'backups', 'downloads', 'logs',
  'sessions', 'shell-snapshots', 'file-history', 'ide', 'image-cache', 'paste-cache',
  'plugins', 'projects', 'usage-data', 'session-env', 'debug', 'plans', 'worktrees',
  '.next', 'dist', 'build', 'out', 'coverage']);

/** All files on disk under root, skipping .git and CC-runtime/ignored dirs. Uses disk
 *  (not git) so gitignored data files (ontology.json) and untracked new files still count
 *  as "present" — the dead check asks "does the file exist", not "is it tracked". */
function diskFiles(root) {
  const out = [];
  (function walk(dir, rel) {
    let entries;
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const e of entries) {
      const r = rel ? rel + '/' + e.name : e.name;
      if (e.isDirectory()) {
        if (!SKIP_DIRS.has(e.name)) walk(path.join(dir, e.name), r);
      } else {
        out.push(r);
      }
    }
  })(root, '');
  return out;
}

const CODE_RE = /\.(js|mjs|cjs|sh)$/;

/** Languages that make a directory a codebase worth speccing. Wider than CODE_RE, which
 *  answers "can this file be orphaned from a module" for THIS repo's own audit; this one
 *  answers "is there code here at all" for any project. */
const CODEBASE_RE = /\.(js|mjs|cjs|ts|tsx|jsx|sh|py|go|rs|java|rb|php|swift|kt|cs|vue|svelte|sql)$/i;

/** True as soon as ONE code file is found — never walks the whole tree on a real codebase.
 *  `--detect` runs from the pre-commit check (git-hooks/qa-checks.js), and this only executes when qa/ is
 *  absent, so the walk is bounded to projects that have no spec to check anyway. */
function hasCode(root) {
  const stack = [root];
  while (stack.length) {
    // The dir is carried on the stack rather than read back off the Dirent: `parentPath`
    // only exists on newer Node and `path` is deprecated, so neither is safe to depend on.
    const dir = stack.pop();
    let entries;
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { continue; }
    for (const e of entries) {
      if (e.isDirectory()) {
        if (!SKIP_DIRS.has(e.name) && e.name[0] !== '.') stack.push(path.join(dir, e.name));
      } else if (CODEBASE_RE.test(e.name)) {
        return true;
      }
    }
  }
  return false;
}

/** The project's own `qa` field in projects.json, or null. `"declined"` means the user was
 *  offered a qa/ scaffold for this project and said no; the offer must not return. */
function qaPreference(root) {
  try {
    const detect = require('./shared/detect-project');
    const tag = detect(root);
    if (!tag) return null;
    const file = path.join(__dirname, 'projects.json');
    const projs = JSON.parse(fs.readFileSync(file, 'utf8')).projects || {};
    return (projs[tag] && projs[tag].qa) || null;
  } catch { return null; }
}

/** Structural audit: Key Files entries matching no file on disk (dead), and code files
 *  mapping to no module (orphan). */
function auditCheck(files, mods, root) {
  const dead = [];
  for (const mod of mods) {
    for (const p of mod.patterns) {
      if (files.some((f) => p.re.test(f))) continue;
      // SKIP_DIRS (cache/, logs/, ...) is never walked, so a literal glob pointing inside
      // one is absent from `files` while existing on disk. Ask disk directly before
      // calling it dead. Wildcard globs keep the walk-based check.
      if (!/[*?[]/.test(p.glob) && fs.existsSync(path.join(root, p.glob))) continue;
      dead.push({ module: mod.module, glob: p.glob });
    }
  }
  const orphan = [];
  for (const f of files) {
    if (f.startsWith('qa/') || !CODE_RE.test(f)) continue;
    if (!matchModule(f, mods)) orphan.push(f);
  }
  return { dead, orphan };
}

/** Drop the files git ignores. An ignored file is not the repo's code (a fresh clone lacks it),
 *  so it is never an orphan. git check-ignore exits 1 when it ignores none; when git cannot
 *  answer at all (not a repo, no git), every file is kept, so a broken check over-reports. */
function notIgnored(files, root) {
  if (!files.length) return files;
  let out;
  try {
    out = execSync('git check-ignore -z --stdin', { cwd: root, input: files.join('\0') + '\0', encoding: 'utf8', stdio: ['pipe', 'pipe', 'ignore'] });
  } catch (e) {
    if (e.status !== 1) return files;
    out = '';
  }
  const ignored = new Set(out.split('\0').filter(Boolean));
  return files.filter((f) => !ignored.has(f));
}

function main() {
  const args = process.argv.slice(2);
  const mode = args.includes('--detect') ? 'detect'
    : args.includes('--write') ? 'write'
    : args.includes('--audit') ? 'audit'
    : null;
  const staged = args.includes('--staged');
  if (!mode) {
    console.error('usage: qa-update.js --detect [--staged] | --write [file ...] | --audit');
    process.exit(2);
  }

  const root = projectRoot();
  const qaDir = path.join(root, 'qa');
  if (!fs.existsSync(path.join(qaDir, 'INDEX.md'))) {
    // No qa/ here. Three outcomes, never silence: a skipped check and a passing check must
    // not look the same from the outside, so a suppressed offer still prints its reason.
    // `--audit` is exempt — it is asked a direct structural question, not whether to nag.
    if (mode !== 'audit') {
      const pref = qaPreference(root);
      if (pref === 'declined') { console.log('QA_NA: declined in projects.json'); process.exit(0); }
      if (!hasCode(root)) { console.log('QA_NA: no code files'); process.exit(0); }
    }
    console.log('NO_QA_FOLDER');
    process.exit(0);
  }

  const mods = loadModules(qaDir);

  const over = oversized(mods, readCap());

  if (mode === 'audit') {
    const { dead, orphan: found } = auditCheck(diskFiles(root), mods, root);
    const orphan = notIgnored(found, root);
    dead.forEach((d) => console.log(`DEAD: ${d.module}: ${d.glob}`));
    orphan.forEach((f) => console.log(`ORPHAN: ${f}`));
    over.forEach((o) => console.log(`OVERSIZED: qa/${o.module}.md ~${o.tokens} tokens, read cap ${readCap()}: split it into a folder`));
    console.log(`AUDIT: ${dead.length} dead, ${orphan.length} orphan, ${over.length} oversized`);
    process.exit(dead.length || orphan.length || over.length ? 1 : 0);
  }

  let files;
  if (mode === 'write') {
    const explicit = args.filter((a) => !a.startsWith('--')).map((a) => toRepoRel(a, root));
    files = explicit.length ? explicit : changedFiles(root, staged);
  } else {
    files = changedFiles(root, staged);
  }

  const { stale, unmapped, skipped, nospec, codeModules } = classify(files, mods);
  const notes = () => {
    if (unmapped.length) console.log('unmapped: ' + unmapped.join(', '));
    if (skipped.length) console.log('skipped generated: ' + skipped.join(', '));
    if (nospec.length) console.log('no spec: ' + nospec.join(', '));
    // Warn only: a spec past the cap still gates commits, but a Read of it is cut off
    if (over.length) console.log('oversized: ' + over.map((o) => 'qa/' + o.module + '.md ~' + o.tokens + ' tokens').join(', ') + ' (read cap ' + readCap() + ')');
    over.forEach((o) => {
      const cmd = splitTodo(o.module, qaDir);
      console.log(cmd ? '  to-do: ' + cmd : '  not listed, tell the user: the path of qa/' + o.module + '.md holds a space or a shell character');
    });
  };

  if (mode === 'detect') {
    if (stale.length) {
      console.log('STALE: ' + stale.join(', '));
      notes();
      process.exit(1);
    }
    console.log('OK');
    notes();
    process.exit(0);
  }

  // write: scaffold affected module sections, report the authoring plan
  for (const m of codeModules) scaffold(qaDir, m);
  console.log('affected: ' + (codeModules.join(', ') || '(none)'));
  notes();
  process.exit(0);
}

if (require.main === module) main();
module.exports = { toRepoRel, globToRe, literalPrefixLen, loadModules, bestPattern, matchModule, classify, scaffold, diskFiles, auditCheck, notIgnored, oversized, readCap, splitTodo };
